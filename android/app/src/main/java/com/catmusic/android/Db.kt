package com.catmusic.android

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject

/**
 * Base SQLite de Cat Music.
 *
 * Le schema est repris **a l'identique** de `catmusic/database.py` : une
 * sauvegarde faite sur le bureau peut donc etre copiee sur le telephone, et
 * inversement. Les methodes renvoient directement du JSON, puisque c'est ce
 * que l'interface consomme.
 */

val DEFAULT_SETTINGS: Map<String, String> = linkedMapOf(
    "theme" to "midnight",
    "volume" to "0.8",
    "shuffle" to "0",
    "repeat" to "off",
    "accent" to "#7c5cff",
    "autoplay_related" to "1",
    "notifications" to "1",
    "audio_quality" to "best",
    "lyrics_enabled" to "1",
    "download_format" to "m4a",
    "effects" to "",
    "window_maximized" to "0",
    "now_playing_auto" to "1"
)

private const val SCHEMA = """
CREATE TABLE IF NOT EXISTS tracks (
    id            TEXT PRIMARY KEY,
    source        TEXT NOT NULL DEFAULT 'youtube',
    source_id     TEXT,
    title         TEXT NOT NULL,
    artist        TEXT DEFAULT '',
    album         TEXT DEFAULT '',
    duration      REAL DEFAULT 0,
    cover         TEXT DEFAULT '',
    url           TEXT DEFAULT '',
    file_path     TEXT DEFAULT '',
    meta          TEXT DEFAULT '{}',
    added_at      REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS playlists (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL,
    description   TEXT DEFAULT '',
    cover         TEXT DEFAULT '',
    created_at    REAL NOT NULL,
    updated_at    REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS playlist_tracks (
    playlist_id   INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    track_id      TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    position      INTEGER NOT NULL,
    added_at      REAL NOT NULL,
    PRIMARY KEY (playlist_id, track_id)
);
CREATE TABLE IF NOT EXISTS favorites (
    track_id      TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    added_at      REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS history (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    track_id      TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    played_at     REAL NOT NULL,
    seconds       REAL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS settings (
    key           TEXT PRIMARY KEY,
    value         TEXT
);
CREATE TABLE IF NOT EXISTS lyrics_cache (
    track_id      TEXT PRIMARY KEY,
    synced        TEXT,
    plain         TEXT,
    source        TEXT DEFAULT 'lrclib',
    fetched_at    REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS search_cache (
    query         TEXT PRIMARY KEY,
    payload       TEXT NOT NULL,
    created_at    REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS videos (
    id            TEXT PRIMARY KEY,
    source        TEXT NOT NULL DEFAULT 'youtube',
    source_id     TEXT,
    title         TEXT NOT NULL,
    artist        TEXT DEFAULT '',
    duration      REAL DEFAULT 0,
    thumbnail     TEXT DEFAULT '',
    url           TEXT DEFAULT '',
    meta          TEXT DEFAULT '{}',
    added_at      REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS video_favorites (
    video_id      TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
    added_at      REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS video_history (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id      TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    watched_at    REAL NOT NULL,
    seconds       REAL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS spotify_matches (
    spotify_id    TEXT PRIMARY KEY,
    track_id      TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    matched_at    REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS spotify_links (
    playlist_id   INTEGER PRIMARY KEY REFERENCES playlists(id) ON DELETE CASCADE,
    source        TEXT NOT NULL,
    name          TEXT DEFAULT '',
    url           TEXT DEFAULT '',
    synced_at     REAL NOT NULL,
    total         INTEGER DEFAULT 0,
    missing       TEXT DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_history_played ON history(played_at DESC);
CREATE INDEX IF NOT EXISTS idx_video_watched  ON video_history(watched_at DESC);
CREATE INDEX IF NOT EXISTS idx_videos_added   ON videos(added_at DESC);
CREATE INDEX IF NOT EXISTS idx_pl_tracks_pos  ON playlist_tracks(playlist_id, position);
CREATE INDEX IF NOT EXISTS idx_tracks_added   ON tracks(added_at DESC);
"""

private fun now(): Double = System.currentTimeMillis() / 1000.0

class Db(context: Context) : SQLiteOpenHelper(context, "catmusic.db", null, 2) {

    private val lock = Any()

    override fun onCreate(db: SQLiteDatabase) {
        SCHEMA.split(";").map { it.trim() }.filter { it.isNotEmpty() }
            .forEach { db.execSQL(it) }
        DEFAULT_SETTINGS.forEach { (key, value) ->
            db.execSQL("INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)", arrayOf(key, value))
        }
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        onCreate(db)   // le schema n'utilise que des CREATE ... IF NOT EXISTS
    }

    override fun onConfigure(db: SQLiteDatabase) {
        db.setForeignKeyConstraintsEnabled(true)
        db.enableWriteAheadLogging()
    }

    val path: String get() = readableDatabase.path ?: ""

    // ------------------------------------------------------------- acces brut
    private fun rows(sql: String, args: Array<out String> = emptyArray()): List<JSONObject> =
        synchronized(lock) {
            readableDatabase.rawQuery(sql, args).use { cursor ->
                val out = ArrayList<JSONObject>(cursor.count)
                while (cursor.moveToNext()) out.add(cursor.toJson())
                out
            }
        }

    private fun row(sql: String, args: Array<out String> = emptyArray()): JSONObject? =
        rows(sql, args).firstOrNull()

    private fun exec(sql: String, args: Array<out Any?> = emptyArray()) = synchronized(lock) {
        writableDatabase.execSQL(sql, args)
    }

    private fun Cursor.toJson(): JSONObject {
        val obj = JSONObject()
        for (index in 0 until columnCount) {
            val name = getColumnName(index)
            when (getType(index)) {
                Cursor.FIELD_TYPE_NULL -> obj.put(name, JSONObject.NULL)
                Cursor.FIELD_TYPE_INTEGER -> obj.put(name, getLong(index))
                Cursor.FIELD_TYPE_FLOAT -> obj.put(name, getDouble(index))
                else -> obj.put(name, getString(index) ?: "")
            }
        }
        return obj
    }

    // ------------------------------------------------------------ parametres
    fun settings(): JSONObject {
        val out = JSONObject()
        DEFAULT_SETTINGS.forEach { (key, value) -> out.put(key, value) }
        rows("SELECT key, value FROM settings").forEach {
            out.put(it.str("key"), it.str("value"))
        }
        return out
    }

    fun setting(key: String, fallback: String = ""): String =
        settings().str(key, fallback)

    fun setSetting(key: String, value: Any?) {
        val text = when (value) {
            null -> ""
            is Boolean -> if (value) "1" else "0"
            is JSONObject, is JSONArray -> value.toString()
            else -> value.toString()
        }
        exec(
            "INSERT INTO settings(key, value) VALUES(?,?) " +
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            arrayOf(key, text)
        )
    }

    // ---------------------------------------------------------------- pistes
    fun upsertTrack(track: JSONObject): String {
        val id = track.str("id")
        if (id.isBlank()) throw CatError("Piste invalide (identifiant manquant)", "bad_track")
        val meta = when (val raw = track.opt("meta")) {
            null, JSONObject.NULL -> "{}"
            is String -> raw
            else -> raw.toString()
        }
        val exists = row("SELECT id FROM tracks WHERE id = ?", arrayOf(id)) != null
        if (exists) {
            exec(
                """UPDATE tracks SET title=?, artist=?, album=?, duration=?,
                       cover=COALESCE(NULLIF(?,''), cover),
                       url=COALESCE(NULLIF(?,''), url),
                       file_path=COALESCE(NULLIF(?,''), file_path),
                       meta=? WHERE id=?""",
                arrayOf(
                    track.str("title").ifBlank { "Sans titre" }, track.str("artist"),
                    track.str("album"), track.num("duration"), track.str("cover"),
                    track.str("url"), track.str("file_path"), meta, id
                )
            )
        } else {
            exec(
                """INSERT INTO tracks(id, source, source_id, title, artist, album,
                       duration, cover, url, file_path, meta, added_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
                arrayOf(
                    id, track.str("source").ifBlank { "youtube" }, track.str("source_id"),
                    track.str("title").ifBlank { "Sans titre" }, track.str("artist"),
                    track.str("album"), track.num("duration"), track.str("cover"),
                    track.str("url"), track.str("file_path"), meta, now()
                )
            )
        }
        return id
    }

    private fun hydrate(raw: JSONObject): JSONObject {
        val track = raw.copy()
        track.put("meta", runCatching { JSONObject(track.str("meta", "{}")) }.getOrElse { JSONObject() })
        track.put(
            "favorite",
            row("SELECT 1 FROM favorites WHERE track_id = ?", arrayOf(track.str("id"))) != null
        )
        return track
    }

    fun getTrack(trackId: String): JSONObject? =
        row("SELECT * FROM tracks WHERE id = ?", arrayOf(trackId))?.let { hydrate(it) }

    fun deleteTrack(trackId: String) = exec("DELETE FROM tracks WHERE id = ?", arrayOf(trackId))

    fun library(limit: Int = 500, offset: Int = 0, search: String = ""): List<JSONObject> {
        val clean = search.trim()
        return if (clean.isEmpty()) {
            rows(
                "SELECT * FROM tracks ORDER BY added_at DESC LIMIT ? OFFSET ?",
                arrayOf(limit.toString(), offset.toString())
            )
        } else {
            val like = "%${clean.lowercase()}%"
            rows(
                """SELECT * FROM tracks
                   WHERE LOWER(title) LIKE ? OR LOWER(artist) LIKE ? OR LOWER(album) LIKE ?
                   ORDER BY added_at DESC LIMIT ? OFFSET ?""",
                arrayOf(like, like, like, limit.toString(), offset.toString())
            )
        }.map { hydrate(it) }
    }

    fun localTracks(): List<JSONObject> =
        rows("SELECT * FROM tracks WHERE file_path != '' ORDER BY added_at DESC").map { hydrate(it) }

    // --------------------------------------------------------------- favoris
    fun toggleFavorite(trackId: String): Boolean {
        getTrack(trackId) ?: throw CatError("Cette piste n'existe pas dans la bibliothèque", "not_found")
        return if (row("SELECT 1 FROM favorites WHERE track_id = ?", arrayOf(trackId)) != null) {
            exec("DELETE FROM favorites WHERE track_id = ?", arrayOf(trackId))
            false
        } else {
            exec("INSERT INTO favorites(track_id, added_at) VALUES(?,?)", arrayOf(trackId, now()))
            true
        }
    }

    fun favorites(): List<JSONObject> = rows(
        "SELECT t.* FROM favorites f JOIN tracks t ON t.id = f.track_id ORDER BY f.added_at DESC"
    ).map { hydrate(it) }

    // ------------------------------------------------------------ historique
    fun addHistory(trackId: String, seconds: Double = 0.0) {
        if (row("SELECT 1 FROM tracks WHERE id = ?", arrayOf(trackId)) == null) return
        exec(
            "INSERT INTO history(track_id, played_at, seconds) VALUES(?,?,?)",
            arrayOf(trackId, now(), seconds)
        )
        exec(
            "DELETE FROM history WHERE id NOT IN " +
                "(SELECT id FROM history ORDER BY played_at DESC LIMIT 1000)"
        )
    }

    fun history(limit: Int = 100): List<JSONObject> = rows(
        """SELECT t.*, MAX(h.played_at) AS played_at, COUNT(h.id) AS plays
           FROM history h JOIN tracks t ON t.id = h.track_id
           GROUP BY t.id ORDER BY played_at DESC LIMIT ?""",
        arrayOf(limit.toString())
    ).map { raw ->
        hydrate(raw).put("played_at", raw.num("played_at")).put("plays", raw.int("plays"))
    }

    fun mostPlayed(limit: Int = 20): List<JSONObject> = rows(
        """SELECT t.*, COUNT(h.id) AS plays FROM history h
           JOIN tracks t ON t.id = h.track_id
           GROUP BY t.id ORDER BY plays DESC, MAX(h.played_at) DESC LIMIT ?""",
        arrayOf(limit.toString())
    ).map { raw -> hydrate(raw).put("plays", raw.int("plays")) }

    fun topArtists(limit: Int = 8): List<JSONObject> = rows(
        """SELECT t.artist AS artist, COUNT(h.id) AS plays, MAX(t.cover) AS cover
           FROM history h JOIN tracks t ON t.id = h.track_id
           WHERE t.artist != '' GROUP BY LOWER(t.artist)
           ORDER BY plays DESC LIMIT ?""",
        arrayOf(limit.toString())
    )

    fun clearHistory() = exec("DELETE FROM history")

    // -------------------------------------------------------------- playlists
    fun createPlaylist(name: String, description: String = "", cover: String = ""): JSONObject {
        val clean = name.trim()
        if (clean.isEmpty()) throw CatError("Le nom de la playlist ne peut pas être vide", "bad_name")
        val stamp = now()
        val id = synchronized(lock) {
            val values = ContentValues().apply {
                put("name", clean); put("description", description); put("cover", cover)
                put("created_at", stamp); put("updated_at", stamp)
            }
            writableDatabase.insert("playlists", null, values)
        }
        return getPlaylist(id.toInt())
    }

    fun updatePlaylist(playlistId: Int, name: String?, description: String?): JSONObject {
        if (name != null && name.trim().isEmpty()) {
            throw CatError("Le nom de la playlist ne peut pas être vide", "bad_name")
        }
        if (name != null) {
            exec("UPDATE playlists SET name=?, updated_at=? WHERE id=?", arrayOf(name.trim(), now(), playlistId))
        }
        if (description != null) {
            exec("UPDATE playlists SET description=?, updated_at=? WHERE id=?", arrayOf(description, now(), playlistId))
        }
        return getPlaylist(playlistId)
    }

    fun deletePlaylist(playlistId: Int) {
        exec("DELETE FROM playlist_tracks WHERE playlist_id = ?", arrayOf(playlistId))
        exec("DELETE FROM spotify_links WHERE playlist_id = ?", arrayOf(playlistId))
        exec("DELETE FROM playlists WHERE id = ?", arrayOf(playlistId))
    }

    fun playlists(): List<JSONObject> {
        val list = rows(
            """SELECT p.*, COUNT(pt.track_id) AS count,
                      COALESCE(SUM(t.duration), 0) AS total_duration
               FROM playlists p
               LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
               LEFT JOIN tracks t ON t.id = pt.track_id
               GROUP BY p.id ORDER BY p.updated_at DESC"""
        )
        list.forEach { playlist ->
            if (playlist.str("cover").isBlank()) {
                val first = row(
                    """SELECT t.cover FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id
                       WHERE pt.playlist_id = ? AND t.cover != ''
                       ORDER BY pt.position LIMIT 1""",
                    arrayOf(playlist.str("id"))
                )
                playlist.put("cover", first?.str("cover") ?: "")
            }
        }
        return list
    }

    fun getPlaylist(playlistId: Int): JSONObject {
        val playlist = row("SELECT * FROM playlists WHERE id = ?", arrayOf(playlistId.toString()))
            ?: throw CatError("Playlist introuvable", "not_found")
        val tracks = rows(
            """SELECT t.*, pt.position FROM playlist_tracks pt
               JOIN tracks t ON t.id = pt.track_id
               WHERE pt.playlist_id = ? ORDER BY pt.position""",
            arrayOf(playlistId.toString())
        ).map { hydrate(it) }
        playlist.put("tracks", tracks.toJsonArray())
        playlist.put("count", tracks.size)
        playlist.put("total_duration", tracks.sumOf { it.num("duration") })
        if (playlist.str("cover").isBlank()) {
            playlist.put("cover", tracks.firstOrNull { it.str("cover").isNotBlank() }?.str("cover") ?: "")
        }
        return playlist
    }

    fun addToPlaylist(playlistId: Int, track: JSONObject): JSONObject {
        getPlaylist(playlistId)
        val trackId = upsertTrack(track)
        if (row(
                "SELECT 1 FROM playlist_tracks WHERE playlist_id=? AND track_id=?",
                arrayOf(playlistId.toString(), trackId)
            ) != null
        ) {
            throw CatError("Cette piste est déjà dans la playlist", "duplicate")
        }
        val last = row(
            "SELECT COALESCE(MAX(position), -1) AS p FROM playlist_tracks WHERE playlist_id=?",
            arrayOf(playlistId.toString())
        )?.int("p") ?: -1
        exec(
            "INSERT INTO playlist_tracks(playlist_id, track_id, position, added_at) VALUES(?,?,?,?)",
            arrayOf(playlistId, trackId, last + 1, now())
        )
        exec("UPDATE playlists SET updated_at=? WHERE id=?", arrayOf(now(), playlistId))
        return getPlaylist(playlistId)
    }

    fun removeFromPlaylist(playlistId: Int, trackId: String): JSONObject {
        exec(
            "DELETE FROM playlist_tracks WHERE playlist_id=? AND track_id=?",
            arrayOf(playlistId, trackId)
        )
        renumber(playlistId)
        exec("UPDATE playlists SET updated_at=? WHERE id=?", arrayOf(now(), playlistId))
        return getPlaylist(playlistId)
    }

    fun reorderPlaylist(playlistId: Int, trackIds: List<String>): JSONObject {
        trackIds.forEachIndexed { index, trackId ->
            exec(
                "UPDATE playlist_tracks SET position=? WHERE playlist_id=? AND track_id=?",
                arrayOf(index, playlistId, trackId)
            )
        }
        renumber(playlistId)
        return getPlaylist(playlistId)
    }

    fun setPlaylistCover(playlistId: Int, cover: String) =
        exec("UPDATE playlists SET cover=?, updated_at=? WHERE id=?", arrayOf(cover, now(), playlistId))

    /** Remplace tout le contenu d'une playlist (doublons ignores), en une transaction. */
    fun setPlaylistTracks(playlistId: Int, trackIds: List<String>) = synchronized(lock) {
        val db = writableDatabase
        val stamp = now()
        db.beginTransaction()
        try {
            db.execSQL("DELETE FROM playlist_tracks WHERE playlist_id=?", arrayOf<Any>(playlistId))
            trackIds.distinct().forEachIndexed { index, trackId ->
                db.execSQL(
                    "INSERT INTO playlist_tracks(playlist_id, track_id, position, added_at) VALUES(?,?,?,?)",
                    arrayOf<Any>(playlistId, trackId, index, stamp)
                )
            }
            db.execSQL("UPDATE playlists SET updated_at=? WHERE id=?", arrayOf<Any>(stamp, playlistId))
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    // -------------------------------------------------------------- Spotify
    fun spotifyMatch(spotifyId: String): JSONObject? {
        if (spotifyId.isBlank()) return null
        return row(
            "SELECT t.* FROM spotify_matches m JOIN tracks t ON t.id = m.track_id WHERE m.spotify_id = ?",
            arrayOf(spotifyId)
        )?.let { hydrate(it) }
    }

    fun saveSpotifyMatch(spotifyId: String, trackId: String) = exec(
        "INSERT INTO spotify_matches(spotify_id, track_id, matched_at) VALUES(?,?,?) " +
            "ON CONFLICT(spotify_id) DO UPDATE SET track_id=excluded.track_id, matched_at=excluded.matched_at",
        arrayOf(spotifyId, trackId, now())
    )

    private fun hydrateLink(raw: JSONObject?): JSONObject? {
        raw ?: return null
        val link = raw.copy()
        link.put("missing", runCatching { JSONArray(link.str("missing", "[]")) }.getOrElse { JSONArray() })
        return link
    }

    fun spotifyLink(playlistId: Int): JSONObject? =
        hydrateLink(row("SELECT * FROM spotify_links WHERE playlist_id=?", arrayOf(playlistId.toString())))

    fun spotifyLinkBySource(source: String): JSONObject? =
        hydrateLink(row("SELECT * FROM spotify_links WHERE source=?", arrayOf(source)))

    fun spotifyLinks(): List<JSONObject> = rows(
        "SELECT l.* FROM spotify_links l JOIN playlists p ON p.id = l.playlist_id ORDER BY l.synced_at DESC"
    ).mapNotNull { hydrateLink(it) }

    fun saveSpotifyLink(playlistId: Int, source: String, name: String, url: String, total: Int, missing: JSONArray) =
        exec(
            """INSERT INTO spotify_links(playlist_id, source, name, url, synced_at, total, missing)
               VALUES(?,?,?,?,?,?,?)
               ON CONFLICT(playlist_id) DO UPDATE SET source=excluded.source, name=excluded.name,
                 url=excluded.url, synced_at=excluded.synced_at, total=excluded.total,
                 missing=excluded.missing""",
            arrayOf(playlistId, source, name, url, now(), total, missing.toString())
        )

    private fun renumber(playlistId: Int) {
        rows(
            "SELECT track_id FROM playlist_tracks WHERE playlist_id=? ORDER BY position",
            arrayOf(playlistId.toString())
        ).forEachIndexed { index, item ->
            exec(
                "UPDATE playlist_tracks SET position=? WHERE playlist_id=? AND track_id=?",
                arrayOf(index, playlistId, item.str("track_id"))
            )
        }
    }

    // ------------------------------------------------------------ mode Video
    fun upsertVideo(video: JSONObject): String {
        val id = video.str("id")
        if (id.isBlank()) throw CatError("Clip invalide (identifiant manquant)", "bad_video")
        val meta = when (val raw = video.opt("meta")) {
            null, JSONObject.NULL -> "{}"
            is String -> raw
            else -> raw.toString()
        }
        if (row("SELECT id FROM videos WHERE id = ?", arrayOf(id)) != null) {
            exec(
                """UPDATE videos SET title=?, artist=?, duration=?,
                       thumbnail=COALESCE(NULLIF(?,''), thumbnail),
                       url=COALESCE(NULLIF(?,''), url),
                       meta=? WHERE id=?""",
                arrayOf(
                    video.str("title").ifBlank { "Sans titre" }, video.str("artist"),
                    video.num("duration"), video.str("thumbnail"), video.str("url"), meta, id
                )
            )
        } else {
            exec(
                """INSERT INTO videos(id, source, source_id, title, artist,
                       duration, thumbnail, url, meta, added_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?)""",
                arrayOf(
                    id, video.str("source").ifBlank { "youtube" }, video.str("source_id"),
                    video.str("title").ifBlank { "Sans titre" }, video.str("artist"),
                    video.num("duration"), video.str("thumbnail"), video.str("url"), meta, now()
                )
            )
        }
        return id
    }

    private fun hydrateVideo(raw: JSONObject): JSONObject {
        val video = raw.copy()
        video.put("meta", runCatching { JSONObject(video.str("meta", "{}")) }.getOrElse { JSONObject() })
        video.put(
            "favorite",
            row("SELECT 1 FROM video_favorites WHERE video_id = ?", arrayOf(video.str("id"))) != null
        )
        return video
    }

    fun getVideo(videoId: String): JSONObject? =
        row("SELECT * FROM videos WHERE id = ?", arrayOf(videoId))?.let { hydrateVideo(it) }

    /** Marque les clips deja connus comme favoris, sans les enregistrer. */
    fun decorateVideos(videos: List<JSONObject>): List<JSONObject> {
        val known = rows("SELECT video_id FROM video_favorites").map { it.str("video_id") }.toSet()
        videos.forEach { it.put("favorite", it.str("id") in known) }
        return videos
    }

    fun toggleVideoFavorite(videoId: String): Boolean {
        getVideo(videoId) ?: throw CatError("Ce clip n'est pas connu de l'application", "not_found")
        return if (row("SELECT 1 FROM video_favorites WHERE video_id = ?", arrayOf(videoId)) != null) {
            exec("DELETE FROM video_favorites WHERE video_id = ?", arrayOf(videoId))
            false
        } else {
            exec("INSERT INTO video_favorites(video_id, added_at) VALUES(?,?)", arrayOf(videoId, now()))
            true
        }
    }

    fun videoFavorites(): List<JSONObject> = rows(
        "SELECT v.* FROM video_favorites f JOIN videos v ON v.id = f.video_id ORDER BY f.added_at DESC"
    ).map { hydrateVideo(it) }

    fun addVideoHistory(videoId: String, seconds: Double = 0.0) {
        if (row("SELECT 1 FROM videos WHERE id = ?", arrayOf(videoId)) == null) return
        val last = row(
            "SELECT id, watched_at FROM video_history WHERE video_id = ? ORDER BY watched_at DESC LIMIT 1",
            arrayOf(videoId)
        )
        val stamp = now()
        // Un meme clip revu dans l'heure met a jour l'entree au lieu d'en creer une
        if (last != null && stamp - last.num("watched_at") < 3600) {
            exec(
                "UPDATE video_history SET watched_at = ?, seconds = ? WHERE id = ?",
                arrayOf(stamp, seconds, last.int("id"))
            )
            return
        }
        exec(
            "INSERT INTO video_history(video_id, watched_at, seconds) VALUES(?,?,?)",
            arrayOf(videoId, stamp, seconds)
        )
    }

    fun videoHistory(limit: Int = 100): List<JSONObject> = rows(
        """SELECT v.*, h.watched_at, h.seconds FROM video_history h
           JOIN videos v ON v.id = h.video_id
           ORDER BY h.watched_at DESC LIMIT ?""",
        arrayOf(limit.toString())
    ).map { hydrateVideo(it) }

    fun recentVideos(limit: Int = 12): List<JSONObject> = rows(
        """SELECT v.*, MAX(h.watched_at) AS watched_at FROM video_history h
           JOIN videos v ON v.id = h.video_id
           GROUP BY v.id ORDER BY watched_at DESC LIMIT ?""",
        arrayOf(limit.toString())
    ).map { hydrateVideo(it) }

    fun clearVideoHistory() = exec("DELETE FROM video_history")

    // --------------------------------------------------------- caches
    fun cacheLyrics(trackId: String, synced: String, plain: String, source: String = "lrclib") = exec(
        """INSERT INTO lyrics_cache(track_id, synced, plain, source, fetched_at)
           VALUES(?,?,?,?,?)
           ON CONFLICT(track_id) DO UPDATE SET
             synced=excluded.synced, plain=excluded.plain,
             source=excluded.source, fetched_at=excluded.fetched_at""",
        arrayOf(trackId, synced, plain, source, now())
    )

    fun cachedLyrics(trackId: String): JSONObject? =
        row("SELECT * FROM lyrics_cache WHERE track_id = ?", arrayOf(trackId))

    fun cacheSearch(query: String, payload: List<JSONObject>) = exec(
        """INSERT INTO search_cache(query, payload, created_at) VALUES(?,?,?)
           ON CONFLICT(query) DO UPDATE SET
             payload=excluded.payload, created_at=excluded.created_at""",
        arrayOf(query, payload.toJsonArray().toString(), now())
    )

    fun cachedSearch(query: String, ttlSeconds: Int = 3600): List<JSONObject>? {
        val cached = row("SELECT * FROM search_cache WHERE query = ?", arrayOf(query)) ?: return null
        if (now() - cached.num("created_at") > ttlSeconds) return null
        return runCatching { JSONArray(cached.str("payload")).objects() }.getOrNull()
    }

    fun stats(): JSONObject {
        fun count(sql: String) = row(sql)?.int("n") ?: 0
        return jsonOf(
            "tracks" to count("SELECT COUNT(*) AS n FROM tracks"),
            "playlists" to count("SELECT COUNT(*) AS n FROM playlists"),
            "favorites" to count("SELECT COUNT(*) AS n FROM favorites"),
            "plays" to count("SELECT COUNT(*) AS n FROM history"),
            "seconds_listened" to (row("SELECT COALESCE(SUM(seconds),0) AS s FROM history")?.num("s") ?: 0.0)
        )
    }
}
