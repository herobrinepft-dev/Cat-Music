package com.catmusic.android

import android.content.Context
import android.net.Uri
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder
import java.util.Calendar
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * Ce que l'API attend de l'ecran (MainActivity). Detache quand l'ecran est
 * detruit : l'API, elle, vit aussi longtemps que l'application.
 */
interface Host {
    fun evaluate(script: String)
    fun pickAudioFiles(): List<Uri>?
    fun pickFolder(): Uri?
    fun openUrl(url: String)
    fun minimize()
    fun close()
    fun setFullscreen(enabled: Boolean)
}

private val THEMES = listOf(
    listOf("midnight", "Minuit", "#7c5cff", "#0b0b14"),
    listOf("nebula", "Nébuleuse", "#ff5c8a", "#120b1c"),
    listOf("forest", "Forêt", "#2fd98b", "#07140f"),
    listOf("ember", "Braise", "#ff8a3d", "#1a0f08"),
    listOf("ocean", "Océan", "#36c6ff", "#06121c"),
    listOf("paper", "Papier (clair)", "#6b4bff", "#f6f5f9")
).map { (id, name, accent, bg) ->
    jsonOf("id" to id, "name" to name, "accent" to accent, "swatch" to listOf(bg, accent).toJsonArray())
}

/** Graines des recommandations quand l'historique est vide (comme SEED_MOODS). */
private val SEED_MOODS = listOf(
    "Pour se concentrer" to "lofi hip hop beats to study",
    "Hits du moment" to "top hits 2026 musique",
    "Classiques pop" to "greatest pop hits classics",
    "Chill électro" to "chill electronic music mix",
    "Rock essentiel" to "best rock songs of all time",
    "Jazz feutré" to "smooth jazz relaxing",
    "Rap FR" to "rap francais nouveautes",
    "Variété française" to "chanson francaise classiques"
)

/** Arguments recus de JavaScript (tableau JSON, valeurs eventuellement nulles). */
private class Args(private val raw: JSONArray) {
    fun has(i: Int) = i < raw.length() && !raw.isNull(i)
    fun obj(i: Int): JSONObject? = if (has(i)) raw.optJSONObject(i) else null
    fun str(i: Int, fallback: String = ""): String = if (has(i)) raw.opt(i).toString() else fallback
    fun dbl(i: Int, fallback: Double = 0.0): Double = when (val v = if (has(i)) raw.opt(i) else null) {
        is Number -> v.toDouble()
        is String -> v.toDoubleOrNull() ?: fallback
        else -> fallback
    }
    fun int(i: Int, fallback: Int = 0): Int = dbl(i, fallback.toDouble()).toInt()
    fun bool(i: Int, fallback: Boolean = false): Boolean = when (val v = if (has(i)) raw.opt(i) else null) {
        is Boolean -> v
        is Number -> v.toDouble() != 0.0
        is String -> v == "1" || v.equals("true", true)
        else -> fallback
    }
    fun list(i: Int): List<JSONObject> = when (val v = if (has(i)) raw.opt(i) else null) {
        is JSONArray -> v.objects()
        is JSONObject -> listOf(v)
        else -> emptyList()
    }
    fun strings(i: Int): List<String> = (if (has(i)) raw.optJSONArray(i) else null)?.strings().orEmpty()
}

/**
 * API applicative — port de `catmusic/api.py`.
 *
 * Memes noms de methodes, memes arguments, meme enveloppe de reponse : le code
 * JavaScript de l'interface ne fait aucune difference entre le bureau et Android.
 */
class Api(private val context: Context) {

    val db = Db(context)
    val music = MusicSource(db.setting("audio_quality", "best"))
    val videoSource = VideoSource()
    private val videos = VideoQueue()
    private val lyrics = LyricsProvider(db)
    private val player = QueuePlayer(db)
    private val spotify = SpotifyClient(context) { ok, message -> onSpotifyAuth(ok, message) }
    private val matcher = SpotifyMatcher(music, db)

    @Volatile var host: Host? = null
    @Volatile var baseUrl: String = ""
    @Volatile private var fullscreen = false

    private val downloads = ConcurrentHashMap<String, JSONObject>()
    @Volatile private var spJob: JSONObject? = null
    @Volatile private var spCancel = false

    /** Appels venus de l'interface : plusieurs a la fois (une recherche ne bloque pas le reste). */
    val pool = Executors.newFixedThreadPool(6)

    // ================================================================ outils
    private fun cover(url: String): String =
        if (url.isBlank()) "" else "$baseUrl/cover?url=${URLEncoder.encode(url, "UTF-8")}"

    private fun audioUrl(track: JSONObject): String {
        val id = URLEncoder.encode(track.str("id"), "UTF-8")
        return if (track.str("file_path").isNotBlank()) "$baseUrl/local?id=$id" else "$baseUrl/stream?id=$id"
    }

    private fun decorate(track: JSONObject?): Any {
        track ?: return JSONObject.NULL
        val out = track.copy()
        out.put("cover_url", cover(track.str("cover")))
        out.put("audio_url", audioUrl(track))
        out.put("is_local", track.str("file_path").isNotBlank())
        return out
    }

    private fun decorateMany(tracks: List<JSONObject>): JSONArray =
        JSONArray().apply { tracks.forEach { put(decorate(it)) } }

    private fun videoUrl(video: JSONObject): String =
        "$baseUrl/video?id=${URLEncoder.encode(video.str("id"), "UTF-8")}"

    private fun decorateVideo(video: JSONObject?): Any {
        video ?: return JSONObject.NULL
        val out = video.copy()
        out.put("thumb_url", cover(video.str("thumbnail")))
        out.put("video_url", videoUrl(video))
        out.put("hd_url", videoUrl(video))   // pas de FFmpeg : la HD separee n'est pas proposee
        return out
    }

    private fun decorateVideos(list: List<JSONObject>) = JSONArray().apply { list.forEach { put(decorateVideo(it)) } }

    private fun videoPayload(state: JSONObject = videos.state()): JSONObject {
        val out = state.copy()
        out.put("queue", decorateVideos(state.optJSONArray("queue")?.objects().orEmpty()))
        out.put("current", decorateVideo(state.optJSONObject("current")))
        return out
    }

    private fun playerPayload(): JSONObject {
        val state = player.state()
        state.put("current", decorate(state.optJSONObject("current")))
        state.put("queue", decorateMany(state.optJSONArray("queue")?.objects().orEmpty()))
        return state
    }

    private fun playlistsDecorated(): JSONArray = JSONArray().apply {
        db.playlists().forEach { put(it.copy().put("cover_url", cover(it.str("cover")))) }
    }

    /** Envoie un evenement a l'interface (meme mecanisme que window.evaluate_js). */
    fun emit(event: String, payload: Any? = null) {
        val data = jsonOf("event" to event, "payload" to (payload ?: JSONObject()))
        host?.evaluate("window.CatMusic && window.CatMusic.onPythonEvent($data)")
    }

    fun notify(message: String, kind: String = "info") = emit("notification", jsonOf("message" to message, "kind" to kind))

    /** Renvoie le resultat d'un appel a la promesse JavaScript qui l'attend. */
    fun resolve(callId: String, result: JSONObject) {
        host?.evaluate("window.__catResolve && window.__catResolve(${JSONObject.quote(callId)}, $result)")
    }

    /** Commande venue de la notification ou des boutons du casque. */
    fun command(name: String) {
        host?.evaluate("window.__catCommand && window.__catCommand(${JSONObject.quote(name)})")
    }

    private fun greeting(): String {
        val hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY)
        return when {
            hour < 6 -> "Bonne nuit"
            hour < 12 -> "Bonjour"
            hour < 18 -> "Bon après-midi"
            else -> "Bonsoir"
        }
    }

    private fun effectsCatalogue() = jsonOf(
        "effects" to Effects.EFFECTS.toJsonArray(),
        "presets" to Effects.PRESETS.toJsonArray(),
        "eq_bands" to Effects.EQ_BANDS.toJsonArray(),
        "defaults" to Effects.defaultState()
    )

    private fun effectsResult(state: JSONObject) = jsonOf(
        "state" to state,
        "active" to Effects.activeSummary(state).toJsonArray(),
        "speed" to Effects.speedFactor(state)
    )

    private fun prefetchNext() {
        val next = synchronized(player) {
            val pos = player.cursor + 1
            if (player.cursor < 0 || pos >= player.order.size) null
            else player.queue.getOrNull(player.order[pos])
        } ?: return
        if (next.str("file_path").isNotBlank() || !next.str("id").startsWith("yt:")) return
        Background.run { runCatching { music.resolveStream(bareId(next.str("id"))) } }
    }

    private fun prefetchVideos() {
        listOf(0, 1).forEach { offset ->
            val item = videos.items.getOrNull(videos.cursor + offset) ?: return@forEach
            Background.run { runCatching { videoSource.resolveStream(bareId(item.str("id"))) } }
        }
    }

    private fun started(): JSONObject {
        player.position = 0.0
        player.markStarted()
        prefetchNext()
        return ok(playerPayload())
    }

    // ============================================================ aiguillage
    fun invoke(method: String, raw: JSONArray): JSONObject = safeCall(method) {
        val a = Args(raw)
        when (method) {
            // ------------------------------------------------------- demarrage
            "bootstrap" -> ok(jsonOf(
                "app" to jsonOf(
                    "name" to APP_NAME, "version" to BuildConfig.VERSION_NAME, "base_url" to baseUrl,
                    "data_dir" to context.filesDir.path, "download_dir" to Downloads.folder(context).path,
                    "log_path" to "", "ffmpeg" to false, "ffmpeg_path" to "", "platform" to "android"
                ),
                "settings" to db.settings(),
                "themes" to THEMES.toJsonArray(),
                "player" to playerPayload(),
                "stats" to db.stats(),
                "effects" to jsonOf("catalogue" to effectsCatalogue(), "state" to Effects.sanitize(db.setting("effects"))),
                "window" to jsonOf("maximized" to false, "fullscreen" to fullscreen),
                "video" to jsonOf("state" to videoPayload(), "ffmpeg" to false)
            ))
            "get_settings" -> ok(db.settings())
            "set_setting" -> {
                val key = a.str(0)
                if (key !in DEFAULT_SETTINGS) throw CatError("Paramètre inconnu : $key", "bad_setting")
                val value = if (a.has(1)) raw.opt(1) else ""
                db.setSetting(key, value)
                if (key == "audio_quality") music.setQuality(value.toString())
                if (key == "volume") player.setVolume(value)
                ok(db.settings())
            }
            "reset_settings" -> {
                DEFAULT_SETTINGS.forEach { (k, v) -> db.setSetting(k, v) }
                ok(db.settings())
            }

            // ---------------------------------------------------------- accueil
            "get_home" -> {
                val history = db.history(18)
                val stats = db.stats()
                ok(jsonOf(
                    "greeting" to greeting(),
                    "recent" to decorateMany(history),
                    "resume" to decorate(history.firstOrNull()),
                    "most_played" to decorateMany(db.mostPlayed(12)),
                    "favorites" to decorateMany(db.favorites().take(12)),
                    "playlists" to JSONArray(playlistsDecorated().objects().take(8)),
                    "top_artists" to JSONArray().apply {
                        db.topArtists(8).forEach { put(it.copy().put("cover_url", cover(it.str("cover")))) }
                    },
                    "stats" to stats,
                    "has_data" to (history.isNotEmpty() || stats.int("tracks") > 0)
                ))
            }
            "get_recommendations" -> {
                val limit = a.int(0, 12)
                val sections = JSONArray()
                try {
                    val artists = db.topArtists(5).map { it.str("artist") }.filter { it.isNotBlank() }
                    if (artists.isNotEmpty()) {
                        val known = db.library(500).map { it.str("id") }.toSet()
                        artists.take(2).forEach { artist ->
                            val tracks = music.search("$artist meilleurs titres", limit)
                            val fresh = tracks.filter { it.str("id") !in known }.ifEmpty { tracks }
                            if (fresh.isNotEmpty()) sections.put(jsonOf(
                                "title" to "Parce que vous écoutez $artist",
                                "subtitle" to "Recommandé pour vous",
                                "tracks" to decorateMany(fresh.take(limit))
                            ))
                        }
                    }
                    val missing = maxOf(3 - sections.length(), 1)
                    SEED_MOODS.shuffled().take(missing).forEach { (name, query) ->
                        val tracks = music.search(query, limit)
                        if (tracks.isNotEmpty()) sections.put(jsonOf(
                            "title" to name, "subtitle" to "À découvrir", "tracks" to decorateMany(tracks.take(limit))
                        ))
                    }
                } catch (exc: CatError) {
                    if (sections.length() == 0) throw exc
                }
                ok(sections)
            }

            // -------------------------------------------------------- recherche
            "search" -> {
                val query = a.str(0).trim()
                if (query.isEmpty()) return@safeCall ok(jsonOf("query" to "", "tracks" to JSONArray(), "local" to JSONArray()))
                val limit = a.int(1, 24)
                val useCache = a.bool(2, true)
                val key = "${query.lowercase()}|$limit"
                val tracks = (if (useCache) db.cachedSearch(key) else null)
                    ?: music.search(query, limit).also { db.cacheSearch(key, it) }
                ok(jsonOf(
                    "query" to query,
                    "tracks" to decorateMany(tracks),
                    "local" to decorateMany(db.library(50, 0, query))
                ))
            }
            "search_artist" -> {
                val artist = a.str(0)
                ok(jsonOf("artist" to artist, "tracks" to decorateMany(music.searchArtist(artist, a.int(1, 20)))))
            }

            // ----------------------------------------------------- bibliotheque
            "get_library" -> ok(jsonOf(
                "tracks" to decorateMany(db.library(a.int(1, 500), a.int(2, 0), a.str(0))),
                "stats" to db.stats()
            ))
            "get_favorites" -> ok(decorateMany(db.favorites()))
            "get_history" -> ok(decorateMany(db.history(a.int(0, 120))))
            "clear_history" -> { db.clearHistory(); notify("Historique effacé"); ok(true) }
            "toggle_favorite" -> {
                val trackId = a.obj(0)?.let { db.upsertTrack(it) } ?: a.str(0)
                ok(jsonOf("track_id" to trackId, "favorite" to db.toggleFavorite(trackId)))
            }
            "save_track" -> {
                val id = db.upsertTrack(a.obj(0) ?: throw CatError("Piste invalide", "bad_track"))
                notify("Ajouté à la bibliothèque", "success")
                ok(decorate(db.getTrack(id)))
            }
            "delete_track" -> {
                val trackId = a.str(0)
                val track = db.getTrack(trackId) ?: throw CatError("Piste introuvable", "not_found")
                val path = track.str("file_path")
                if (a.bool(1) && path.startsWith("/")) {
                    val file = File(path)
                    if (file.canonicalPath.startsWith(Downloads.folder(context).canonicalPath)) file.delete()
                }
                db.deleteTrack(trackId)
                ok(true)
            }

            // -------------------------------------------------------- playlists
            "get_playlists" -> ok(playlistsDecorated())
            "get_playlist" -> {
                val id = a.int(0)
                val playlist = db.getPlaylist(id)
                playlist.put("tracks", decorateMany(playlist.optJSONArray("tracks")?.objects().orEmpty()))
                playlist.put("cover_url", cover(playlist.str("cover")))
                playlist.put("spotify", db.spotifyLink(id) ?: JSONObject.NULL)
                ok(playlist)
            }
            "create_playlist" -> {
                val playlist = db.createPlaylist(a.str(0), a.str(1))
                notify("Playlist « ${playlist.str("name")} » créée", "success")
                ok(playlist)
            }
            "update_playlist" -> {
                val playlist = db.updatePlaylist(a.int(0), if (a.has(1)) a.str(1) else null, if (a.has(2)) a.str(2) else null)
                notify("Playlist mise à jour", "success")
                ok(playlist)
            }
            "delete_playlist" -> { db.deletePlaylist(a.int(0)); notify("Playlist supprimée"); ok(true) }
            "add_to_playlist" -> {
                val playlist = db.addToPlaylist(a.int(0), a.obj(1) ?: throw CatError("Piste invalide", "bad_track"))
                notify("Ajouté à « ${playlist.str("name")} »", "success")
                playlist.put("tracks", decorateMany(playlist.optJSONArray("tracks")?.objects().orEmpty()))
                ok(playlist)
            }
            "add_many_to_playlist" -> {
                val id = a.int(0)
                var added = 0
                var skipped = 0
                a.list(1).forEach { track ->
                    try { db.addToPlaylist(id, track); added++ } catch (exc: CatError) { skipped++ }
                }
                val playlist = db.getPlaylist(id)
                playlist.put("tracks", decorateMany(playlist.optJSONArray("tracks")?.objects().orEmpty()))
                val suffix = if (skipped > 0) ", $skipped doublon(s) ignoré(s)" else ""
                notify("$added piste(s) ajoutée(s)$suffix", if (added > 0) "success" else "info")
                ok(playlist)
            }
            "remove_from_playlist" -> {
                val playlist = db.removeFromPlaylist(a.int(0), a.str(1))
                playlist.put("tracks", decorateMany(playlist.optJSONArray("tracks")?.objects().orEmpty()))
                ok(playlist)
            }
            "reorder_playlist" -> {
                val playlist = db.reorderPlaylist(a.int(0), a.strings(1))
                playlist.put("tracks", decorateMany(playlist.optJSONArray("tracks")?.objects().orEmpty()))
                ok(playlist)
            }
            "playlist_from_queue" -> {
                val queue = player.state().optJSONArray("queue")?.objects().orEmpty()
                if (queue.isEmpty()) throw CatError("La file d'attente est vide", "empty")
                val name = a.str(0)
                val playlist = db.createPlaylist(name)
                val id = playlist.int("id")
                queue.forEach { runCatching { db.addToPlaylist(id, it) } }
                notify("Playlist « $name » créée depuis la file", "success")
                ok(db.getPlaylist(id))
            }

            // ----------------------------------------------------------- lecture
            "get_player_state" -> ok(playerPayload())
            "play" -> {
                val tracks = a.list(0)
                if (tracks.isEmpty()) throw CatError("Aucune piste à lire", "empty")
                val current = player.setQueue(tracks, a.int(1), a.obj(2))
                    ?: throw CatError("Impossible de démarrer la lecture", "empty")
                db.upsertTrack(current)
                started()
            }
            "play_playlist" -> {
                val playlist = db.getPlaylist(a.int(0))
                val tracks = playlist.optJSONArray("tracks")?.objects().orEmpty()
                if (tracks.isEmpty()) throw CatError("Cette playlist est vide", "empty")
                if (a.bool(2)) player.setShuffle(true)
                player.setQueue(tracks, a.int(1), jsonOf(
                    "type" to "playlist", "id" to playlist.int("id"), "name" to playlist.str("name")
                ))
                started()
            }
            "next_track" -> {
                player.markFinished()
                val track = player.next(a.bool(0, true))
                if (track == null) {
                    player.playing = false
                    ok(playerPayload().put("ended", true))
                } else {
                    db.upsertTrack(track)
                    started()
                }
            }
            "previous_track" -> if (player.previous() == null) ok(playerPayload()) else started()
            "jump_to" -> {
                player.markFinished()
                val track = player.jump(a.int(0)) ?: throw CatError("Position invalide dans la file", "bad_index")
                db.upsertTrack(track)
                started()
            }
            "enqueue" -> {
                val tracks = a.list(0)
                val added = player.enqueue(tracks, a.bool(1))
                tracks.forEach { runCatching { db.upsertTrack(it) } }
                notify("$added piste(s) ajoutée(s) à la file", "success")
                ok(playerPayload())
            }
            "remove_from_queue" -> {
                val pos = a.int(0)
                val index = player.order.getOrNull(pos) ?: throw CatError("Position invalide", "bad_index")
                player.removeAt(index)
                ok(playerPayload())
            }
            "move_in_queue" -> { player.move(a.int(0), a.int(1)); ok(playerPayload()) }
            "clear_queue" -> { player.clear(); ok(playerPayload()) }
            "set_playing" -> {
                player.playing = a.bool(0)
                if (player.playing) player.markStarted()
                ok(jsonOf("playing" to player.playing))
            }
            "report_progress" -> {
                player.position = maxOf(0.0, a.dbl(0))
                if (a.bool(1)) player.markFinished()
                ok(jsonOf("position" to player.position))
            }
            "toggle_shuffle" -> {
                val enabled = player.setShuffle(!player.shuffle)
                ok(jsonOf("shuffle" to enabled, "player" to playerPayload()))
            }
            "toggle_repeat" -> ok(jsonOf("repeat" to player.cycleRepeat()))
            "set_volume" -> ok(jsonOf("volume" to player.setVolume(if (a.has(0)) raw.opt(0) else null)))
            "get_stream_info" -> {
                val trackId = a.str(0)
                if (trackId.startsWith("local:")) {
                    val track = db.getTrack(trackId) ?: throw CatError("Piste locale introuvable", "not_found")
                    ok(jsonOf("local" to true, "path" to track.str("file_path"), "audio_url" to audioUrl(track)))
                } else {
                    val stream = music.resolveStream(bareId(trackId))
                    ok(jsonOf(
                        "local" to false, "ext" to stream.ext, "mime" to stream.mime,
                        "abr" to stream.bitrate, "filesize" to 0, "duration" to stream.duration
                    ))
                }
            }

            // ----------------------------------------------------------- paroles
            "get_lyrics" -> {
                val track = a.obj(0) ?: throw CatError("Aucune piste en cours", "empty")
                ok(lyrics.fetch(
                    track.str("artist"), track.str("title"), track.str("album"),
                    track.num("duration"), track.str("id"), useCache = !a.bool(1)
                ))
            }
            "search_lyrics" -> ok(lyrics.search(a.str(0)).toJsonArray())
            "pick_lyrics" -> ok(lyrics.byId(a.int(0), a.str(1)))

            // ---------------------------------------------- fichiers / import
            "pick_files" -> {
                val uris = (host ?: throw CatError("Écran indisponible", "no_window")).pickAudioFiles()
                    ?: return@safeCall ok(jsonOf("imported" to JSONArray(), "errors" to JSONArray(), "cancelled" to true))
                ok(importUris(uris))
            }
            "pick_folder" -> {
                val tree = (host ?: throw CatError("Écran indisponible", "no_window")).pickFolder()
                    ?: return@safeCall ok(jsonOf("imported" to JSONArray(), "errors" to JSONArray(), "cancelled" to true))
                LocalMedia.persist(context, tree)
                val result = importUris(LocalMedia.scanTree(context, tree), persistEach = false)
                ok(result.put("folder", tree.toString()))
            }
            "import_paths" -> throw CatError(
                "Le glisser-déposer n'existe pas sur Android : utilisez le bouton « Importer ».", "unsupported"
            )
            "import_url" -> {
                val url = a.str(0)
                if (isSpotifyLink(url)) return@safeCall ok(jsonOf("spotify_job" to startSpotifyImport(url)))
                val tracks = music.importUrl(url)
                tracks.forEach { db.upsertTrack(it) }
                notify("${tracks.size} piste(s) importée(s)", "success")
                ok(decorateMany(tracks))
            }
            "rescan_local" -> {
                val locals = db.localTracks()
                val missing = locals.filter { !LocalMedia.exists(context, it.str("file_path")) }
                ok(jsonOf("missing" to decorateMany(missing), "checked" to locals.size))
            }

            // --------------------------------------------------- telechargement
            "download_track" -> ok(startDownload(a.obj(0) ?: throw CatError("Piste invalide", "bad_track")))
            "get_downloads" -> ok(jsonOf(
                "jobs" to JSONObject(downloads as Map<*, *>),
                "tracks" to decorateMany(db.localTracks()),
                "folder" to Downloads.folder(context).path
            ))

            // ------------------------------------------------------------ divers
            "open_folder" -> {
                val path = if (a.str(0) == "downloads") Downloads.folder(context).path else context.filesDir.path
                notify("Dossier : $path")
                ok(path)
            }
            "open_external" -> {
                val url = a.str(0).trim()
                if (!url.startsWith("http://") && !url.startsWith("https://")) throw CatError("Adresse invalide", "bad_url")
                host?.openUrl(url)
                ok(url)
            }
            "get_diagnostics" -> ok(jsonOf(
                "python" to "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})",
                "platform" to "android",
                "ffmpeg" to false,
                "ffmpeg_path" to "Non disponible sur Android",
                "server" to baseUrl,
                "data_dir" to context.filesDir.path,
                "download_dir" to Downloads.folder(context).path,
                "log_path" to "logcat (étiquette $TAG)",
                "db_path" to db.path,
                "formats" to AUDIO_EXTENSIONS.sorted().map { ".$it" }.toJsonArray(),
                "stats" to db.stats()
            ))
            "shutdown" -> { player.markFinished(); ok(true) }

            // ------------------------------------------- fenetre (equivalents)
            "window_minimize" -> { host?.minimize(); ok(true) }
            "window_close" -> { host?.close(); ok(true) }
            "window_toggle_maximize" -> ok(jsonOf("maximized" to false, "fullscreen" to fullscreen))
            "window_toggle_fullscreen" -> {
                fullscreen = !fullscreen
                host?.setFullscreen(fullscreen)
                ok(jsonOf("fullscreen" to fullscreen, "maximized" to false))
            }
            "window_state" -> ok(jsonOf("maximized" to false, "fullscreen" to fullscreen))

            // ------------------------------------------------------------- effets
            "get_effects" -> ok(jsonOf("catalogue" to effectsCatalogue(), "state" to Effects.sanitize(db.setting("effects"))))
            "set_effects" -> {
                val clean = Effects.sanitize(if (a.has(0)) raw.opt(0) else null)
                db.setSetting("effects", clean.toString())
                ok(effectsResult(clean))
            }
            "apply_effect_preset" -> {
                val id = a.str(0)
                val state = Effects.presetState(id)
                db.setSetting("effects", state.toString())
                Effects.PRESETS.firstOrNull { it.str("id") == id }?.let {
                    if (id != "normal") notify("Préréglage « ${it.str("name")} » appliqué", "success")
                }
                ok(effectsResult(state))
            }
            "reset_effects" -> {
                val state = Effects.defaultState()
                db.setSetting("effects", state.toString())
                notify("Tous les effets ont été réinitialisés")
                ok(jsonOf("state" to state, "active" to JSONArray(), "speed" to 1.0))
            }
            "preview_effects_chain" -> {
                val clean = Effects.sanitize(if (a.has(0)) raw.opt(0) else db.setting("effects"))
                ok(effectsResult(clean).put("chain", Effects.ffmpegFilterChain(clean)))
            }
            "export_with_effects" -> throw CatError(
                "L'export avec effets demande FFmpeg, absent de la version Android. " +
                    "Les effets restent appliqués en direct pendant l'écoute.", "no_ffmpeg"
            )

            // --------------------------------------------------------- mode Video
            "search_videos" -> {
                val query = a.str(0).trim()
                if (query.length < 2) throw CatError("Saisissez au moins deux caractères", "bad_query")
                val list = videoSource.search(query, a.int(1, 24))
                if (list.isEmpty()) throw CatError("Aucun clip trouvé pour cette recherche", "empty")
                db.decorateVideos(list)
                ok(jsonOf("query" to query, "videos" to decorateVideos(list)))
            }
            "get_video_home" -> {
                val recent = db.recentVideos(12)
                val favorites = db.videoFavorites().take(12)
                val suggestions = db.topArtists(4).map { it.str("artist").trim() }.filter { it.isNotEmpty() }
                    .map { jsonOf("artist" to it) }
                ok(jsonOf(
                    "recent" to decorateVideos(recent), "favorites" to decorateVideos(favorites),
                    "suggestions" to suggestions.toJsonArray(),
                    "has_data" to (recent.isNotEmpty() || favorites.isNotEmpty()), "ffmpeg" to false
                ))
            }
            "get_artist_clips" -> {
                val artist = a.str(0).trim()
                if (artist.isEmpty()) throw CatError("Artiste manquant", "bad_query")
                val list = videoSource.searchClips(artist, a.int(1, 12))
                db.decorateVideos(list)
                ok(jsonOf("artist" to artist, "videos" to decorateVideos(list)))
            }
            "get_video_info" -> {
                val id = bareId(a.str(0))
                if (id.isBlank()) throw CatError("Identifiant de clip manquant", "bad_video")
                val video = videoSource.info(id)
                db.decorateVideos(listOf(video))
                ok(decorateVideo(video))
            }
            "play_video" -> {
                val list = a.list(1).ifEmpty { listOfNotNull(a.obj(0)) }.filter { it.str("id").isNotBlank() }
                if (list.isEmpty()) throw CatError("Aucun clip à lire", "bad_video")
                list.forEach { db.upsertVideo(it) }
                val state = videos.setList(list, a.int(2).coerceIn(0, list.size - 1))
                videos.current()?.let { db.addVideoHistory(it.str("id"), 0.0) }
                prefetchVideos()
                ok(videoPayload(state))
            }
            "get_video_state" -> ok(videoPayload())
            "get_video_stream" -> {
                val stream = videoSource.resolveStream(bareId(a.str(0)))
                val video = stream.video
                db.upsertVideo(video)
                db.decorateVideos(listOf(video))
                ok(jsonOf(
                    "video" to decorateVideo(video), "width" to stream.width, "height" to stream.height,
                    "max_height" to stream.maxHeight, "mime" to stream.mime, "duration" to stream.duration,
                    "hd_available" to false, "filesize" to 0
                ))
            }
            "next_video" -> {
                val state = videos.next(a.bool(0, true))
                if (!state.bool("ended")) videos.current()?.let { db.addVideoHistory(it.str("id"), 0.0) }
                prefetchVideos()
                ok(videoPayload(state).put("ended", state.bool("ended")))
            }
            "previous_video" -> {
                val state = videos.previous()
                videos.current()?.let { db.addVideoHistory(it.str("id"), 0.0) }
                prefetchVideos()
                ok(videoPayload(state))
            }
            "jump_video" -> {
                val state = videos.jump(a.int(0))
                videos.current()?.let { db.addVideoHistory(it.str("id"), 0.0) }
                prefetchVideos()
                ok(videoPayload(state))
            }
            "enqueue_video" -> {
                val list = a.list(0).filter { it.str("id").isNotBlank() }
                if (list.isEmpty()) throw CatError("Aucun clip à ajouter", "bad_video")
                list.forEach { db.upsertVideo(it) }
                ok(videoPayload(videos.enqueue(list, a.bool(1))))
            }
            "remove_from_video_queue" -> ok(videoPayload(videos.removeAt(a.int(0))))
            "clear_video_queue" -> ok(videoPayload(videos.clear()))
            "toggle_video_repeat" -> ok(jsonOf("repeat" to videos.cycleRepeat()))
            "report_video_progress" -> {
                val current = videos.current() ?: return@safeCall ok(jsonOf("seconds" to 0))
                db.addVideoHistory(current.str("id"), a.dbl(0))
                ok(jsonOf("seconds" to a.dbl(0)))
            }
            "toggle_video_favorite" -> {
                val video = a.obj(0)?.takeIf { it.str("id").isNotBlank() } ?: throw CatError("Clip invalide", "bad_video")
                db.upsertVideo(video)
                ok(jsonOf("video_id" to video.str("id"), "favorite" to db.toggleVideoFavorite(video.str("id"))))
            }
            "get_video_favorites" -> ok(decorateVideos(db.videoFavorites()))
            "get_video_history" -> ok(decorateVideos(db.videoHistory(a.int(0, 100))))
            "clear_video_history" -> { db.clearVideoHistory(); notify("Historique des clips effacé"); ok(true) }

            // ----------------------------------------------------------- Spotify
            "spotify_status" -> ok(spotifyStatus())
            "spotify_set_client_id" -> { spotify.setClientId(a.str(0)); ok(spotifyStatus()) }
            "spotify_login" -> {
                val url = spotify.beginLogin()
                host?.openUrl(url)
                ok(jsonOf("url" to url))
            }
            "spotify_cancel_login" -> { spotify.cancelLogin(); ok(true) }
            "spotify_logout" -> { spotify.logout(); notify("Compte Spotify déconnecté"); ok(spotifyStatus()) }
            "spotify_playlists" -> ok(spotifyPlaylists())
            "spotify_import" -> ok(jsonOf("job" to startSpotifyImport(a.str(0))))
            "spotify_sync" -> {
                val link = db.spotifyLink(a.int(0)) ?: throw CatError("Cette playlist n'est pas liée à Spotify", "not_linked")
                val source = link.str("source")
                ok(jsonOf("job" to startSpotifyImport(if (source == "liked") "liked" else "spotify:$source")))
            }
            "spotify_cancel" -> { spCancel = true; ok(true) }

            else -> fail("Méthode inconnue : $method", "no_method")
        }
    }

    // =============================================================== import
    private fun importUris(uris: List<Uri>, persistEach: Boolean = true): JSONObject {
        val imported = JSONArray()
        val errors = JSONArray()
        uris.forEach { uri ->
            try {
                if (persistEach) LocalMedia.persist(context, uri)
                val track = LocalMedia.track(context, uri)
                db.upsertTrack(track)
                imported.put(decorate(db.getTrack(track.str("id")) ?: track))
            } catch (exc: Exception) {
                errors.put(jsonOf("path" to uri.toString(), "error" to (exc.message ?: "illisible")))
            }
        }
        if (imported.length() > 0) notify("${imported.length()} fichier(s) importé(s)", "success")
        if (errors.length() > 0) notify("${errors.length()} fichier(s) ignoré(s)", "warning")
        return jsonOf("imported" to imported, "errors" to errors)
    }

    // ======================================================== telechargement
    private fun startDownload(track: JSONObject): JSONObject {
        val trackId = track.str("id")
        if (trackId.isBlank()) throw CatError("Piste invalide", "bad_track")
        if (track.str("file_path").isNotBlank()) throw CatError("Cette piste est déjà disponible hors connexion", "already")
        if (!trackId.startsWith("yt:")) throw CatError("Seules les pistes en ligne peuvent être téléchargées", "bad_track")
        if (downloads[trackId]?.str("status") == "downloading") throw CatError("Téléchargement déjà en cours", "busy")
        downloads[trackId] = jsonOf("status" to "downloading", "percent" to 0)
        Background.run {
            try {
                var last = -1
                val file = Downloads.download(context, music, bareId(trackId), track) { percent ->
                    downloads[trackId] = jsonOf("status" to "downloading", "percent" to percent)
                    if (percent != last) {
                        last = percent
                        emit("download_progress", jsonOf("track_id" to trackId, "percent" to percent))
                    }
                }
                val merged = track.copy().put("file_path", file.path)
                db.upsertTrack(merged)
                downloads[trackId] = jsonOf("status" to "done", "percent" to 100)
                emit("download_done", jsonOf("track_id" to trackId, "track" to decorate(db.getTrack(trackId))))
                notify("« ${track.str("title")} » disponible hors connexion", "success")
            } catch (exc: Exception) {
                val message = (exc as? CatError)?.reason ?: (exc.message ?: "erreur inconnue")
                downloads[trackId] = jsonOf("status" to "error", "error" to message)
                emit("download_error", jsonOf("track_id" to trackId, "error" to message))
                notify("Téléchargement échoué : $message", "error")
            }
        }
        return jsonOf("track_id" to trackId, "status" to "downloading")
    }

    // =============================================================== Spotify
    private fun onSpotifyAuth(success: Boolean, message: String) {
        emit("spotify_auth", jsonOf("ok" to success, "message" to message))
        notify(message, if (success) "success" else "error")
    }

    private fun spotifyStatus(): JSONObject {
        val status = spotify.status()
        status.optJSONObject("user")?.let { it.put("image_url", cover(it.str("image"))) }
        val links = JSONArray()
        db.spotifyLinks().forEach { link ->
            val playlist = runCatching { db.getPlaylist(link.int("playlist_id")) }.getOrNull() ?: return@forEach
            links.put(link.put("playlist_name", playlist.str("name"))
                .put("count", playlist.int("count"))
                .put("cover_url", cover(playlist.str("cover"))))
        }
        status.put("links", links)
        status.put("job", spJob ?: JSONObject.NULL)
        return status
    }

    private fun spotifyPlaylists(): JSONArray {
        val playlists = spotify.myPlaylists()
        val liked = jsonOf(
            "id" to "liked", "name" to "Titres likés", "owner" to "Vous", "owned" to true,
            "description" to "Les titres enregistrés dans votre bibliothèque Spotify",
            "count" to spotify.savedCount(), "cover" to "", "liked" to true,
            "url" to "https://open.spotify.com/collection/tracks"
        )
        val out = JSONArray()
        (listOf(liked) + playlists).forEach { item ->
            val source = if (item.str("id") == "liked") "liked" else "playlist:${item.str("id")}"
            val link = db.spotifyLinkBySource(source)?.takeIf {
                runCatching { db.getPlaylist(it.int("playlist_id")) }.isSuccess
            }
            out.put(item.copy()
                .put("linked_playlist", link?.int("playlist_id") ?: JSONObject.NULL)
                .put("cover_url", cover(item.str("cover"))))
        }
        return out
    }

    /** Liste a importer : {source, name, url, cover, tracks, truncated}. */
    private fun fetchSpotify(target: String): JSONObject {
        val clean = target.trim()
        if (clean == "liked") return jsonOf(
            "source" to "liked", "name" to "Titres likés (Spotify)",
            "url" to "https://open.spotify.com/collection/tracks", "cover" to "",
            "tracks" to spotify.savedTracks().toJsonArray(), "truncated" to false
        )
        val (kind, itemId) = parseSpotifyLink(clean)
            ?: throw CatError("Lien Spotify non reconnu (playlist, album ou titre attendu).", "bad_url")
        val url = "https://open.spotify.com/$kind/$itemId"
        if (kind == "playlist" && spotify.connected) {
            try {
                val tracks = spotify.playlistTracks(itemId)
                if (tracks.isNotEmpty()) {
                    val meta = runCatching { spotify.get("/playlists/$itemId", mapOf("fields" to "name,images")) }
                        .getOrDefault(JSONObject())
                    val images = meta.optJSONArray("images")
                    return jsonOf(
                        "source" to "playlist:$itemId", "name" to meta.str("name").ifBlank { "Playlist Spotify" },
                        "url" to url,
                        "cover" to (if (images != null && images.length() > 0) images.getJSONObject(0).str("url") else ""),
                        "tracks" to tracks.toJsonArray(), "truncated" to false
                    )
                }
            } catch (exc: CatError) {
                if (exc.code == "expired" || exc.code == "network") throw exc
                logi("API Spotify indisponible pour $itemId (${exc.reason}) : page publique")
            }
        }
        val public = spotify.public(kind, itemId)
        return public.put("source", "$kind:$itemId").put("url", url)
    }

    private fun startSpotifyImport(target: String): JSONObject {
        if (spJob?.str("status") == "running") throw CatError("Un import Spotify est déjà en cours", "busy")
        val job = jsonOf(
            "id" to "sp${System.currentTimeMillis()}", "status" to "running", "stage" to "fetch",
            "name" to "", "done" to 0, "total" to 0, "matched" to 0, "current" to "",
            "playlist_id" to JSONObject.NULL
        )
        spJob = job
        spCancel = false

        Background.run {
            try {
                val data = fetchSpotify(target)
                val tracks = data.optJSONArray("tracks")?.objects().orEmpty()
                if (tracks.isEmpty()) throw CatError("Aucun titre à importer dans ce contenu Spotify", "empty")
                val name = data.str("name")
                synchronized(job) { job.put("stage", "match").put("name", name).put("total", tracks.size) }

                val existing = db.spotifyLinkBySource(data.str("source"))?.int("playlist_id")
                    ?.takeIf { runCatching { db.getPlaylist(it) }.isSuccess }
                val fresh = existing == null
                val playlistId = existing ?: db.createPlaylist(name, "Importée depuis Spotify", data.str("cover")).int("id")
                if (!fresh && data.str("cover").isNotBlank()) db.setPlaylistCover(playlistId, data.str("cover"))
                job.put("playlist_id", playlistId)
                emit("spotify_progress", job.copy())
                emit("playlists_changed")

                val found = ArrayList<String>()
                val missing = JSONArray()
                var lastFlush = System.currentTimeMillis()
                matcher.matchMany(tracks) { index, sp, track ->
                    if (track != null) found.add(track.str("id"))
                    else missing.put(jsonOf("title" to sp.str("title"), "artist" to sp.str("artist")))
                    synchronized(job) {
                        job.put("done", index + 1).put("matched", found.size)
                            .put("current", "${sp.str("artist")} — ${sp.str("title")}")
                    }
                    emit("spotify_progress", job.copy())
                    // Une nouvelle playlist se remplit sous les yeux de l'utilisateur
                    if (fresh && System.currentTimeMillis() - lastFlush > 2000) {
                        db.setPlaylistTracks(playlistId, found)
                        lastFlush = System.currentTimeMillis()
                    }
                    !spCancel
                }
                val cancelled = spCancel
                if (found.isNotEmpty() || fresh) db.setPlaylistTracks(playlistId, found)
                db.saveSpotifyLink(playlistId, data.str("source"), name, data.str("url"), tracks.size, missing)
                job.put("status", if (cancelled) "cancelled" else "done").put("stage", "done")
                emit("spotify_done", job.copy().put("missing", missing).put("truncated", data.bool("truncated")))
                val note = if (missing.length() > 0) " (${missing.length()} introuvable(s))" else ""
                val verb = when {
                    cancelled -> "Import interrompu"
                    fresh -> "Playlist importée"
                    else -> "Playlist synchronisée"
                }
                notify("$verb : « $name », ${found.size} titre(s)$note", if (cancelled) "warning" else "success")
                if (data.bool("truncated")) notify(
                    "Page publique Spotify : seuls les 100 premiers titres sont lisibles. " +
                        "Connectez votre compte pour vos propres playlists.", "warning"
                )
            } catch (exc: Exception) {
                val message = (exc as? CatError)?.reason ?: "Import Spotify impossible : ${exc.message}"
                if (exc !is CatError) loge("Import Spotify en échec", exc)
                job.put("status", "error").put("stage", "done").put("error", message)
                emit("spotify_done", job.copy())
                notify(message, "error")
            } finally {
                emit("playlists_changed")
            }
        }
        return job.copy()
    }
}
