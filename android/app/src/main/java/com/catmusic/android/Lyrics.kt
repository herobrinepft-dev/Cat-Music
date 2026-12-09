package com.catmusic.android

import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.text.Normalizer
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Paroles synchronisees via LRCLIB — port de `catmusic/lyrics.py`.
 *
 * Meme service, meme notation des candidats, meme cache en base : l'ecran de
 * lecture se comporte donc exactement comme sur le bureau.
 */
private const val LRCLIB_BASE = "https://lrclib.net/api"
private val LRC_LINE = Regex("""\[(\d{1,3}):(\d{2})(?:[.:](\d{2,3}))?]""")

/** Transforme un LRC en lignes [{time, text}] triees. */
fun parseLrc(lrc: String?): List<JSONObject> {
    if (lrc.isNullOrBlank()) return emptyList()
    val lines = ArrayList<JSONObject>()
    lrc.lines().forEach { raw ->
        val stamps = LRC_LINE.findAll(raw).toList()
        if (stamps.isEmpty()) return@forEach
        val text = LRC_LINE.replace(raw, "").trim()
        stamps.forEach { match ->
            val minutes = match.groupValues[1].toIntOrNull() ?: 0
            val seconds = match.groupValues[2].toIntOrNull() ?: 0
            val frac = match.groupValues[3].ifEmpty { "0" }
            // 2 chiffres = centiemes, 3 = millisiemes
            val divisor = if (frac.length == 3) 1000.0 else 100.0
            val stamp = minutes * 60 + seconds + (frac.toIntOrNull() ?: 0) / divisor
            lines.add(jsonOf("time" to (stamp * 1000).roundToInt() / 1000.0, "text" to text))
        }
    }
    lines.sortBy { it.num("time") }
    val cleaned = ArrayList<JSONObject>()
    lines.forEach { line ->
        if (cleaned.isNotEmpty() && line.str("text").isEmpty() &&
            cleaned.last().str("text").isEmpty()
        ) return@forEach
        cleaned.add(line)
    }
    return cleaned
}

private fun normalize(text: String): String {
    val stripped = Normalizer.normalize(text.lowercase(), Normalizer.Form.NFD)
        .replace(Regex("""\p{Mn}+"""), "")
    return stripped.replace(Regex("""[^a-z0-9 ]"""), " ").replace(Regex("""\s+"""), " ").trim()
}

class LyricsProvider(private val db: Db) {

    private fun request(path: String, params: Map<String, String>): Any? {
        val url = (LRCLIB_BASE + path).toHttpUrl().newBuilder().apply {
            params.forEach { (key, value) -> addQueryParameter(key, value) }
        }.build()
        val request = Request.Builder().url(url)
            .header("User-Agent", "CatMusic/$APP_VERSION (Android)")
            .build()
        val response = try {
            Extractor.http.newCall(request).execute()
        } catch (exc: Exception) {
            throw CatError("Impossible de joindre LRCLIB", "network")
        }
        response.use {
            if (it.code == 404) return null
            if (it.code == 429) throw CatError("Trop de requêtes vers LRCLIB, patientez un instant", "rate_limit")
            if (!it.isSuccessful) throw CatError("LRCLIB a renvoyé une erreur ${it.code}", "http")
            val body = it.body?.string().orEmpty().trim()
            if (body.isEmpty()) return null
            return when (body.first()) {
                '[' -> runCatching { JSONArray(body) }.getOrNull()
                '{' -> runCatching { JSONObject(body) }.getOrNull()
                else -> null
            }
        }
    }

    private fun exact(artist: String, title: String, album: String, duration: Double): JSONObject? {
        val params = linkedMapOf("artist_name" to artist, "track_name" to title)
        if (album.isNotBlank()) params["album_name"] = album
        if (duration > 0) params["duration"] = duration.roundToInt().toString()
        return request("/get", params) as? JSONObject
    }

    private fun searchRaw(query: String = "", artist: String = "", title: String = ""): List<JSONObject> {
        val params = linkedMapOf<String, String>()
        if (query.isNotBlank()) params["q"] = query
        if (artist.isNotBlank()) params["artist_name"] = artist
        if (title.isNotBlank()) params["track_name"] = title
        if (params.isEmpty()) return emptyList()
        return (request("/search", params) as? JSONArray)?.objects() ?: emptyList()
    }

    private fun score(candidate: JSONObject, artist: String, title: String, duration: Double): Double {
        var value = 0.0
        val candArtist = normalize(candidate.str("artistName"))
        val candTitle = normalize(candidate.str("trackName"))
        val wantArtist = normalize(artist)
        val wantTitle = normalize(title)

        if (wantTitle.isNotEmpty() && candTitle == wantTitle) value += 5
        else if (wantTitle.isNotEmpty() && (wantTitle in candTitle || candTitle in wantTitle)) value += 2.5
        if (wantArtist.isNotEmpty() && candArtist == wantArtist) value += 4
        else if (wantArtist.isNotEmpty() && (wantArtist in candArtist || candArtist in wantArtist)) value += 2

        val candDuration = candidate.num("duration")
        if (duration > 0 && candDuration > 0) {
            val delta = abs(candDuration - duration)
            value += when {
                delta <= 2 -> 4.0
                delta <= 5 -> 2.5
                delta <= 12 -> 1.0
                else -> -min(delta / 30.0, 4.0)
            }
        }
        if (candidate.str("syncedLyrics").isNotBlank()) value += 3
        if (candidate.bool("instrumental")) value -= 1
        return value
    }

    private fun asResult(candidate: JSONObject, source: String = "lrclib"): JSONObject {
        val synced = candidate.str("syncedLyrics")
        val plain = candidate.str("plainLyrics")
        val parsed = parseLrc(synced)
        return jsonOf(
            "synced" to parsed.isNotEmpty(),
            "lines" to parsed.toJsonArray(),
            "plain" to plain,
            "plain_lines" to (if (plain.isEmpty()) emptyList() else plain.lines()).toJsonArray(),
            "instrumental" to candidate.bool("instrumental"),
            "source" to source,
            "match" to jsonOf(
                "artist" to candidate.str("artistName"),
                "title" to candidate.str("trackName"),
                "album" to candidate.str("albumName"),
                "duration" to candidate.num("duration"),
                "id" to (if (candidate.has("id")) candidate.opt("id") else JSONObject.NULL)
            )
        )
    }

    private fun empty(message: String): JSONObject = jsonOf(
        "synced" to false, "lines" to JSONArray(), "plain" to "",
        "plain_lines" to JSONArray(), "instrumental" to false,
        "source" to "", "match" to JSONObject.NULL, "message" to message
    )

    fun fetch(
        artistRaw: String, titleRaw: String, album: String = "",
        duration: Double = 0.0, trackId: String = "", useCache: Boolean = true
    ): JSONObject {
        val artist = artistRaw.trim()
        val title = titleRaw.trim()
        if (title.isEmpty()) return empty("Titre inconnu : impossible de chercher les paroles.")

        // 1. cache
        if (useCache && trackId.isNotBlank()) {
            val cached = db.cachedLyrics(trackId)
            if (cached != null && (cached.str("synced").isNotBlank() || cached.str("plain").isNotBlank())) {
                return asResult(
                    jsonOf("syncedLyrics" to cached.str("synced"), "plainLyrics" to cached.str("plain")),
                    source = cached.str("source").ifBlank { "cache" }
                ).put("cached", true)
            }
        }

        val candidates = ArrayList<JSONObject>()

        // 2. correspondance exacte
        try {
            val attempts = listOf(
                Triple(album, duration, true),
                Triple("", duration, true),
                Triple("", 0.0, true)
            )
            for ((attemptAlbum, attemptDuration, _) in attempts) {
                if (artist.isEmpty()) continue
                val found = exact(artist, title, attemptAlbum, attemptDuration)
                if (found != null &&
                    (found.str("syncedLyrics").isNotBlank() || found.str("plainLyrics").isNotBlank())
                ) {
                    candidates.add(found)
                    if (found.str("syncedLyrics").isNotBlank()) break
                }
            }
        } catch (exc: CatError) {
            logi("LRCLIB /get indisponible : ${exc.reason}")
        }

        // 3. recherche libre si rien de synchronise
        if (candidates.none { it.str("syncedLyrics").isNotBlank() }) {
            try {
                var results = if (artist.isNotEmpty()) searchRaw(artist = artist, title = title) else emptyList()
                if (results.isEmpty()) results = searchRaw(query = "$artist $title".trim())
                candidates.addAll(results.take(20))
            } catch (exc: CatError) {
                if (candidates.isEmpty()) return empty(exc.reason)
            }
        }

        val usable = candidates.filter {
            it.str("syncedLyrics").isNotBlank() || it.str("plainLyrics").isNotBlank()
        }
        if (usable.isEmpty()) return empty("Aucune parole trouvée pour ce titre sur LRCLIB.")

        val best = usable.maxByOrNull { score(it, artist, title, duration) }!!
        val result = asResult(best)
        if (score(best, artist, title, duration) < 1.5) {
            result.put("uncertain", true)
            result.put("message", "Correspondance approximative : vérifiez le résultat.")
        }

        if (trackId.isNotBlank()) {
            runCatching {
                db.cacheLyrics(trackId, best.str("syncedLyrics"), best.str("plainLyrics"))
            }
        }
        return result
    }

    fun search(query: String, limit: Int = 15): List<JSONObject> {
        val clean = query.trim()
        if (clean.isEmpty()) return emptyList()
        return searchRaw(query = clean).take(limit).map {
            jsonOf(
                "id" to (if (it.has("id")) it.opt("id") else JSONObject.NULL),
                "artist" to it.str("artistName"),
                "title" to it.str("trackName"),
                "album" to it.str("albumName"),
                "duration" to it.num("duration"),
                "has_synced" to it.str("syncedLyrics").isNotBlank(),
                "instrumental" to it.bool("instrumental")
            )
        }
    }

    fun byId(lyricsId: Int, trackId: String = ""): JSONObject {
        val data = request("/get/$lyricsId", emptyMap()) as? JSONObject
            ?: throw CatError("Ces paroles ne sont plus disponibles", "not_found")
        val result = asResult(data)
        if (trackId.isNotBlank()) {
            runCatching { db.cacheLyrics(trackId, data.str("syncedLyrics"), data.str("plainLyrics")) }
        }
        return result
    }
}
