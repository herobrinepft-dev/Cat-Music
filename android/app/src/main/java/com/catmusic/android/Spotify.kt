package com.catmusic.android

import android.content.Context
import android.util.Base64
import fi.iki.elonen.NanoHTTPD
import okhttp3.FormBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.security.SecureRandom
import java.text.Normalizer
import java.util.concurrent.Executors
import java.util.concurrent.Future

/**
 * Connexion a Spotify — port de `catmusic/spotify.py`.
 *
 * Spotify ne fournit pas l'audio : on lit la liste des titres puis on retrouve
 * chaque morceau sur YouTube. Deux sources pour la liste :
 *  - l'API Web (connexion OAuth PKCE, sans secret) : playlists de l'utilisateur
 *    et titres likes. Depuis fevrier 2026, seules les playlists dont on est
 *    proprietaire ou collaborateur exposent leur contenu ;
 *  - la page publique « embed » : playlists publiques, albums, titres (100 max).
 *
 * L'adresse de retour est la meme que sur le bureau : une seule application
 * Spotify suffit pour les deux versions de Cat Music.
 */
private const val SP_API = "https://api.spotify.com/v1"
private const val SP_AUTH = "https://accounts.spotify.com/authorize"
private const val SP_TOKEN = "https://accounts.spotify.com/api/token"
const val SPOTIFY_REDIRECT_PORT = 8975
const val SPOTIFY_REDIRECT_URI = "http://127.0.0.1:$SPOTIFY_REDIRECT_PORT/callback"
private const val SP_SCOPES = "playlist-read-private playlist-read-collaborative user-library-read"
private const val LOGIN_TIMEOUT_MS = 5 * 60 * 1000L

private val LINK_RE = Regex(
    """(?:open\.spotify\.com/(?:intl-[a-z]{2}(?:-[a-z]{2})?/)?(?:embed/)?|spotify:)(playlist|album|track)[/:]([A-Za-z0-9]{22})"""
)
private val ID_RE = Regex("""^[A-Za-z0-9]{22}$""")

private val VARIANT_WORDS = listOf(
    "live", "cover", "karaoke", "instrumental", "remix", "sped up", "slowed",
    "nightcore", "8d", "reverb", "acoustic", "acapella", "a cappella", "tutorial",
    "lesson", "reaction", "piano version", "bass boosted", "bass", "1 hour", "10 hours",
    "listening party", "interview", "teaser", "snippet", "trailer", "making of",
    "behind the scenes", "dance challenge", "choreography"
)

/** ('playlist' | 'album' | 'track', identifiant) depuis un lien Spotify. */
fun parseSpotifyLink(text: String?): Pair<String, String>? {
    val value = text?.trim().orEmpty()
    LINK_RE.find(value)?.let { return it.groupValues[1] to it.groupValues[2] }
    if (ID_RE.matches(value)) return "playlist" to value
    return null
}

fun isSpotifyLink(text: String?): Boolean =
    parseSpotifyLink(text) != null && !ID_RE.matches(text?.trim().orEmpty())

/** Minuscules, sans accents ni ponctuation : sert aux comparaisons. */
fun normalizeText(text: String?): String {
    if (text.isNullOrBlank()) return ""
    val stripped = Normalizer.normalize(text.lowercase(), Normalizer.Form.NFKD)
        .replace(Regex("""\p{Mn}+"""), "")
    return stripped.replace(Regex("""[^a-z0-9]+"""), " ").trim()
}

/** Retire « - Remastered 2011 », « (feat. X) »... qui genent la recherche. */
fun cleanSpotifyTitle(title: String): String {
    var out = Regex("""\s+-\s+.*\b(remaster(ed)?|version|edit|mono|stereo|mix)\b.*$""", RegexOption.IGNORE_CASE)
        .replace(title, "")
    out = Regex("""[\(\[]\s*(feat\.?|ft\.?|with)\s[^\)\]]*[\)\]]""", RegexOption.IGNORE_CASE).replace(out, "")
    out = Regex("""[\(\[][^\)\]]*remaster[^\)\]]*[\)\]]""", RegexOption.IGNORE_CASE).replace(out, "")
    return out.replace(Regex("""\s{2,}"""), " ").trim(' ', '-')
}

class SpotifyClient(
    private val context: Context,
    private val onAuth: (Boolean, String) -> Unit
) {
    private val lock = Any()
    private val configFile = File(context.filesDir, "spotify.json")
    private var config: JSONObject = load()
    @Volatile private var loginServer: NanoHTTPD? = null
    private val http get() = Extractor.http

    private fun load(): JSONObject =
        runCatching { JSONObject(configFile.readText()) }.getOrElse { JSONObject() }

    private fun save() = synchronized(lock) {
        runCatching { configFile.writeText(config.toString()) }
            .onFailure { logw("Configuration Spotify non enregistrée", it) }
    }

    val clientId: String get() = config.str("client_id")
    val connected: Boolean get() = config.str("refresh_token").isNotBlank()

    fun status(): JSONObject = jsonOf(
        "configured" to clientId.isNotBlank(),
        "client_id" to clientId,
        "connected" to connected,
        "user" to (config.optJSONObject("user") ?: JSONObject.NULL),
        "redirect_uri" to SPOTIFY_REDIRECT_URI,
        "logging_in" to (loginServer != null)
    )

    fun setClientId(raw: String) {
        val id = raw.trim()
        if (id.isNotEmpty() && !Regex("""[0-9a-fA-F]{32}""").matches(id)) {
            throw CatError("Client ID invalide : il comporte 32 caractères (chiffres et lettres a-f).", "bad_client_id")
        }
        synchronized(lock) {
            if (id != clientId) {
                config = if (id.isEmpty()) JSONObject() else jsonOf("client_id" to id)
                save()
            }
        }
    }

    fun logout() = synchronized(lock) {
        config = if (clientId.isEmpty()) JSONObject() else jsonOf("client_id" to clientId)
        save()
    }

    // ------------------------------------------------------------ connexion
    /** Demarre l'ecoute du retour OAuth et renvoie l'adresse a ouvrir. */
    fun beginLogin(): String {
        if (clientId.isBlank()) {
            throw CatError("Renseignez d'abord le Client ID de votre application Spotify.", "no_client_id")
        }
        cancelLogin()
        val random = SecureRandom()
        val verifierBytes = ByteArray(64).also { random.nextBytes(it) }
        val flags = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP
        val verifier = Base64.encodeToString(verifierBytes, flags).take(96)
        val challenge = Base64.encodeToString(
            MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()), flags
        )
        val state = Base64.encodeToString(ByteArray(16).also { random.nextBytes(it) }, flags)

        val server = object : NanoHTTPD("127.0.0.1", SPOTIFY_REDIRECT_PORT) {
            override fun serve(session: IHTTPSession): Response {
                if (session.uri != "/callback") {
                    return newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "Introuvable")
                }
                val params = session.parms ?: emptyMap()
                var success = false
                val message: String = when {
                    params["state"] != state -> "Réponse inattendue (état invalide). Recommencez la connexion."
                    params["error"] != null ->
                        if (params["error"] == "access_denied") "Connexion refusée."
                        else "Spotify a renvoyé une erreur : ${params["error"]}"
                    else -> try {
                        exchangeCode(params["code"].orEmpty(), verifier)
                        success = true
                        val name = config.optJSONObject("user")?.str("name").orEmpty()
                        "Connecté à Spotify" + (if (name.isNotBlank()) " en tant que $name" else "") + "."
                    } catch (exc: CatError) {
                        exc.reason
                    }
                }
                Background.run {
                    Thread.sleep(800)          // laisse partir la page avant d'arreter le serveur
                    finishLogin(this, success, message)
                }
                return newFixedLengthResponse(Response.Status.OK, "text/html; charset=utf-8", page(success, message))
            }
        }
        try {
            server.start(NanoHTTPD.SOCKET_READ_TIMEOUT, true)
        } catch (exc: Exception) {
            throw CatError("Le port $SPOTIFY_REDIRECT_PORT est déjà utilisé. Réessayez dans un instant.", "port_busy")
        }
        loginServer = server
        Background.run {
            Thread.sleep(LOGIN_TIMEOUT_MS)
            if (loginServer === server) finishLogin(server, false, "Délai de connexion dépassé. Recommencez.")
        }
        return SP_AUTH.toHttpUrl().newBuilder()
            .addQueryParameter("client_id", clientId)
            .addQueryParameter("response_type", "code")
            .addQueryParameter("redirect_uri", SPOTIFY_REDIRECT_URI)
            .addQueryParameter("code_challenge_method", "S256")
            .addQueryParameter("code_challenge", challenge)
            .addQueryParameter("scope", SP_SCOPES)
            .addQueryParameter("state", state)
            .build().toString()
    }

    fun cancelLogin() {
        val server = loginServer ?: return
        loginServer = null
        runCatching { server.stop() }
    }

    private fun finishLogin(server: NanoHTTPD, success: Boolean, message: String) {
        if (loginServer !== server) return
        loginServer = null
        runCatching { server.stop() }
        onAuth(success, message)
    }

    /** Page affichee dans le navigateur ; le bouton ramene dans l'application. */
    private fun page(success: Boolean, message: String): String {
        val color = if (success) "#2fd98b" else "#ff5c6c"
        val title = if (success) "C'est tout bon !" else "Connexion impossible"
        val back = "intent://spotify#Intent;scheme=catmusic;package=${context.packageName};end"
        return """<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Cat Music</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b14;color:#f3f2f8;font-family:system-ui,sans-serif">
<div style="text-align:center;max-width:420px;padding:24px"><div style="font-size:44px">${if (success) "&#10003;" else "&#10007;"}</div>
<h1 style="color:$color;font-size:22px">$title</h1><p style="color:#a9a7b8;line-height:1.6">${escapeHtml(message)}</p>
<a href="$back" style="display:inline-block;margin-top:12px;padding:12px 22px;border-radius:999px;background:#7c5cff;color:#fff;text-decoration:none;font-weight:600">Revenir à Cat Music</a>
</div><script>setTimeout(function(){location.href="$back"},600)</script></body></html>"""
    }

    private fun escapeHtml(text: String) =
        text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    private fun exchangeCode(code: String, verifier: String) {
        tokenRequest(
            mapOf(
                "grant_type" to "authorization_code",
                "code" to code,
                "redirect_uri" to SPOTIFY_REDIRECT_URI,
                "client_id" to clientId,
                "code_verifier" to verifier
            )
        )
        try {
            val me = get("/me")
            val images = me.optJSONArray("images")
            val image = if (images != null && images.length() > 0) images.getJSONObject(0).str("url") else ""
            synchronized(lock) {
                config.put("user", jsonOf(
                    "id" to me.str("id"),
                    "name" to me.str("display_name").ifBlank { me.str("id") },
                    "image" to image
                ))
                save()
            }
        } catch (exc: CatError) {
            logw("Profil Spotify illisible : ${exc.reason}")
        }
    }

    private fun tokenRequest(data: Map<String, String>) {
        val body = FormBody.Builder().apply { data.forEach { (k, v) -> add(k, v) } }.build()
        val response = try {
            http.newCall(Request.Builder().url(SP_TOKEN).post(body).build()).execute()
        } catch (exc: Exception) {
            throw CatError("Spotify est injoignable. Vérifiez votre connexion.", "network")
        }
        response.use {
            val text = it.body?.string().orEmpty()
            if (!it.isSuccessful) {
                if (data["grant_type"] == "refresh_token") {
                    logout()
                    throw CatError("La session Spotify a expiré : reconnectez-vous.", "expired")
                }
                val detail = runCatching { JSONObject(text).let { j -> j.str("error_description").ifBlank { j.str("error") } } }
                    .getOrDefault(text.take(120))
                throw CatError("Authentification Spotify refusée : $detail", "auth")
            }
            val payload = JSONObject(text)
            synchronized(lock) {
                config.put("access_token", payload.str("access_token"))
                config.put("expires_at", System.currentTimeMillis() / 1000.0 + payload.num("expires_in", 3600.0) - 60)
                if (payload.str("refresh_token").isNotBlank()) config.put("refresh_token", payload.str("refresh_token"))
                save()
            }
        }
    }

    private fun accessToken(): String = synchronized(lock) {
        if (!connected) throw CatError("Connectez d'abord votre compte Spotify.", "not_connected")
        if (System.currentTimeMillis() / 1000.0 >= config.num("expires_at")) {
            tokenRequest(
                mapOf(
                    "grant_type" to "refresh_token",
                    "refresh_token" to config.str("refresh_token"),
                    "client_id" to clientId
                )
            )
        }
        config.str("access_token")
    }

    // ---------------------------------------------------------------- API Web
    fun get(path: String, params: Map<String, String> = emptyMap(), retry: Boolean = true): JSONObject {
        val base = if (path.startsWith("http")) path else SP_API + path
        val url = base.toHttpUrl().newBuilder().apply {
            params.forEach { (k, v) -> addQueryParameter(k, v) }
        }.build()
        val request = Request.Builder().url(url).header("Authorization", "Bearer ${accessToken()}").build()
        val response = try {
            http.newCall(request).execute()
        } catch (exc: Exception) {
            throw CatError("Spotify est injoignable. Vérifiez votre connexion.", "network")
        }
        response.use {
            when {
                it.code == 401 && retry -> {
                    synchronized(lock) { config.put("expires_at", 0) }
                    return get(path, params, retry = false)
                }
                it.code == 429 && retry -> {
                    val wait = (it.header("Retry-After")?.toLongOrNull() ?: 2L).coerceAtMost(30L)
                    Thread.sleep(wait * 1000)
                    return get(path, params, retry = false)
                }
                it.code == 403 -> throw CatError(
                    "Spotify refuse l'accès. Le propriétaire de l'application doit avoir Spotify " +
                        "Premium et votre compte doit figurer dans « User Management ».", "forbidden"
                )
                it.code == 404 -> throw CatError("Contenu introuvable ou non accessible via l'API Spotify.", "not_found")
                !it.isSuccessful -> throw CatError("Erreur Spotify (${it.code}).", "spotify")
            }
            val text = it.body?.string().orEmpty()
            return if (text.isBlank()) JSONObject() else JSONObject(text)
        }
    }

    private fun paged(path: String, params: Map<String, String>, cap: Int = 5000): List<JSONObject> {
        val out = ArrayList<JSONObject>()
        var page: JSONObject? = get(path, params)
        while (page != null && out.size < cap) {
            page.optJSONArray("items")?.objects()?.forEach { if (out.size < cap) out.add(it) }
            val next = page.str("next")
            page = if (next.isNotBlank() && out.size < cap) get(next) else null
        }
        return out
    }

    private fun trackOf(item: JSONObject?, fallbackCover: String = ""): JSONObject? {
        if (item == null || item.bool("is_local") || item.str("type", "track") != "track") return null
        val name = item.str("name")
        if (name.isBlank()) return null
        val artists = item.optJSONArray("artists")?.objects()?.map { it.str("name") }?.filter { it.isNotBlank() }.orEmpty()
        val album = item.optJSONObject("album") ?: JSONObject()
        val images = album.optJSONArray("images")
        val cover = if (images != null && images.length() > 0) images.getJSONObject(0).str("url") else fallbackCover
        return jsonOf(
            "spotify_id" to item.str("id"),
            "title" to name,
            "artists" to artists.toJsonArray(),
            "artist" to artists.joinToString(", "),
            "album" to album.str("name"),
            "duration" to item.num("duration_ms") / 1000.0,
            "cover" to cover
        )
    }

    fun myPlaylists(): List<JSONObject> {
        val me = config.optJSONObject("user")?.str("id").orEmpty()
        return paged("/me/playlists", mapOf("limit" to "50"), cap = 1000).map { pl ->
            val owner = pl.optJSONObject("owner") ?: JSONObject()
            // Fevrier 2026 : « tracks » devient « items »
            val totals = pl.optJSONObject("items") ?: pl.optJSONObject("tracks")
            val images = pl.optJSONArray("images")
            val id = pl.str("id")
            jsonOf(
                "id" to id,
                "name" to pl.str("name").ifBlank { "Sans titre" },
                "description" to pl.str("description").replace(Regex("<[^>]+>"), ""),
                "owner" to owner.str("display_name").ifBlank { owner.str("id") },
                "owned" to (me.isNotBlank() && owner.str("id") == me),
                "collaborative" to pl.bool("collaborative"),
                "count" to (if (totals != null && totals.has("total")) totals.optInt("total") else JSONObject.NULL),
                "cover" to (if (images != null && images.length() > 0) images.getJSONObject(0).str("url") else ""),
                "url" to (pl.optJSONObject("external_urls")?.str("spotify")?.ifBlank { null }
                    ?: "https://open.spotify.com/playlist/$id")
            )
        }
    }

    fun playlistTracks(playlistId: String): List<JSONObject> =
        paged("/playlists/$playlistId/items", mapOf("limit" to "100", "additional_types" to "track"))
            .mapNotNull { entry -> trackOf(entry.optJSONObject("item") ?: entry.optJSONObject("track")) }

    fun savedTracks(): List<JSONObject> =
        paged("/me/tracks", mapOf("limit" to "50"))
            .mapNotNull { entry -> trackOf(entry.optJSONObject("track") ?: entry.optJSONObject("item")) }

    fun savedCount(): Any = runCatching { get("/me/tracks", mapOf("limit" to "1")).optInt("total") }
        .getOrDefault(JSONObject.NULL)

    // --------------------------------------------------- pages publiques
    fun public(kind: String, itemId: String): JSONObject {
        val request = Request.Builder().url("https://open.spotify.com/embed/$kind/$itemId")
            .header("User-Agent", Extractor.USER_AGENT).build()
        val html = try {
            http.newCall(request).execute().use {
                if (it.code == 404) throw CatError("Ce contenu Spotify est introuvable ou privé.", "not_found")
                it.body?.string().orEmpty()
            }
        } catch (exc: CatError) {
            throw exc
        } catch (exc: Exception) {
            throw CatError("Spotify est injoignable. Vérifiez votre connexion.", "network")
        }
        val entity = try {
            val json = Regex("""<script id="__NEXT_DATA__" type="application/json">(.*?)</script>""", RegexOption.DOT_MATCHES_ALL)
                .find(html)!!.groupValues[1]
            JSONObject(json).getJSONObject("props").getJSONObject("pageProps")
                .getJSONObject("state").getJSONObject("data").getJSONObject("entity")
        } catch (exc: Exception) {
            throw CatError(
                "Impossible de lire ce lien Spotify (playlist privée ou page modifiée). " +
                    "Connectez votre compte pour importer vos propres playlists.", "unreadable"
            )
        }
        val sources = entity.optJSONObject("coverArt")?.optJSONArray("sources")
        val cover = if (sources != null && sources.length() > 0) sources.getJSONObject(0).str("url") else ""
        val name = entity.str("name").ifBlank { entity.str("title").ifBlank { "Spotify" } }

        val rows = if (entity.str("type") == "track") {
            listOf(jsonOf(
                "uri" to entity.str("uri"), "title" to entity.str("title").ifBlank { name },
                "subtitle" to (entity.optJSONArray("artists")?.objects()?.joinToString(", ") { it.str("name") } ?: ""),
                "duration" to entity.num("duration")
            ))
        } else {
            entity.optJSONArray("trackList")?.objects().orEmpty()
        }
        val tracks = rows.filter { it.str("entityType", "track") == "track" && it.str("title").isNotBlank() }.map { row ->
            val artists = row.str("subtitle").replace(' ', ' ').split(",").map { it.trim() }.filter { it.isNotEmpty() }
            jsonOf(
                "spotify_id" to row.str("uri").substringAfterLast(':'),
                "title" to row.str("title"),
                "artists" to artists.toJsonArray(),
                "artist" to artists.joinToString(", "),
                "album" to (if (kind == "album") name else ""),
                "duration" to row.num("duration") / 1000.0,
                "cover" to (if (kind == "album") cover else "")
            )
        }
        return jsonOf(
            "name" to name, "cover" to cover, "tracks" to tracks.toJsonArray(),
            "truncated" to (kind == "playlist" && rows.size >= 100)
        )
    }
}

/** Associe un titre Spotify a sa meilleure correspondance YouTube. */
class SpotifyMatcher(private val source: MusicSource, private val db: Db) {

    private fun score(sp: JSONObject, cand: JSONObject): Double {
        val meta = cand.optJSONObject("meta") ?: JSONObject()
        val haystack = normalizeText(
            listOf(meta.str("raw_title"), cand.str("title"), cand.str("artist"), meta.str("uploader")).joinToString(" ")
        )
        val words = haystack.split(" ").toSet()
        var value = 0.0

        val titleWords = normalizeText(cleanSpotifyTitle(sp.str("title"))).split(" ").filter { it.isNotEmpty() }
        if (titleWords.isNotEmpty()) value += 40.0 * titleWords.count { it in words } / titleWords.size
        val artists = sp.optJSONArray("artists")?.strings().orEmpty()
        val mainArtist = normalizeText(artists.firstOrNull() ?: sp.str("artist"))
        if (mainArtist.isNotEmpty() && mainArtist in haystack) value += 20

        val spDur = sp.num("duration")
        val ytDur = cand.num("duration")
        if (spDur > 0 && ytDur > 0) {
            val gap = kotlin.math.abs(spDur - ytDur)
            value += when {
                gap <= 3 -> 30.0
                gap <= 8 -> 20.0
                gap <= 15 -> 8.0
                gap <= 40 -> -10.0
                else -> -40.0
            }
        }
        val uploader = meta.str("uploader").lowercase()
        if (uploader.endsWith("- topic")) value += 12
        else if (mainArtist.isNotEmpty() &&
            normalizeText(uploader).replace(" ", "").startsWith(mainArtist.replace(" ", ""))
        ) value += 8
        if ("official audio" in haystack || "audio officiel" in haystack) value += 6

        val wanted = normalizeText(sp.str("title") + " " + sp.str("album"))
        VARIANT_WORDS.forEach { word ->
            if (" $word " in " $haystack " && word !in wanted) value -= 25
        }
        return value
    }

    fun match(sp: JSONObject): JSONObject? {
        db.spotifyMatch(sp.str("spotify_id"))?.let { return it }
        val artists = sp.optJSONArray("artists")?.strings().orEmpty()
        val artist = artists.firstOrNull() ?: sp.str("artist")
        val title = cleanSpotifyTitle(sp.str("title"))
        val queries = listOf("$artist $title".trim(), "${sp.str("artist").ifBlank { artist }} $title audio".trim())
        var best: JSONObject? = null
        var bestScore = Double.NEGATIVE_INFINITY
        for (query in queries) {
            val candidates = try {
                source.search(query, 8)
            } catch (exc: CatError) {
                logd("Recherche impossible pour « $query » : ${exc.reason}")
                continue
            }
            candidates.forEach { cand ->
                val value = score(sp, cand)
                if (value > bestScore) { best = cand; bestScore = value }
            }
            if (bestScore >= 70) break
        }
        val chosen = best ?: return null
        if (bestScore < 25) return null

        val track = chosen.copy()
        track.put("title", sp.str("title"))
        track.put("artist", sp.str("artist").ifBlank { chosen.str("artist") })
        track.put("album", sp.str("album").ifBlank { chosen.str("album") })
        if (sp.str("cover").isNotBlank()) track.put("cover", sp.str("cover"))
        val meta = (chosen.optJSONObject("meta") ?: JSONObject()).copy()
        val spotifyId = sp.str("spotify_id")
        meta.put("spotify_id", spotifyId)
        meta.put("spotify_url", if (spotifyId.isNotBlank()) "https://open.spotify.com/track/$spotifyId" else "")
        meta.put("youtube_title", meta.str("raw_title").ifBlank { chosen.str("title") })
        track.put("meta", meta)
        db.upsertTrack(track)
        if (spotifyId.isNotBlank()) db.saveSpotifyMatch(spotifyId, track.str("id"))
        return db.getTrack(track.str("id")) ?: track
    }

    /** Associe les titres en parallele ; onResult est appele dans l'ordre. False = arret. */
    fun matchMany(tracks: List<JSONObject>, onResult: (Int, JSONObject, JSONObject?) -> Boolean) {
        val pool = Executors.newFixedThreadPool(4)
        try {
            val futures: List<Future<JSONObject?>> = tracks.map { sp -> pool.submit<JSONObject?> { match(sp) } }
            for ((index, future) in futures.withIndex()) {
                val result = try {
                    future.get()
                } catch (exc: Exception) {
                    logw("Correspondance échouée pour ${tracks[index].str("title")}", exc)
                    null
                }
                if (!onResult(index, tracks[index], result)) {
                    futures.drop(index + 1).forEach { it.cancel(true) }
                    return
                }
            }
        } finally {
            pool.shutdownNow()
        }
    }
}

/** Petit utilitaire : tableau JSON de chaines. */
fun JSONArray?.orEmptyStrings(): List<String> = this?.strings().orEmpty()
