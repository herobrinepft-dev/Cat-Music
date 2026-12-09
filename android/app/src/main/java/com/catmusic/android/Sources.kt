package com.catmusic.android

import org.json.JSONObject
import org.schabi.newpipe.extractor.ServiceList
import org.schabi.newpipe.extractor.playlist.PlaylistInfo
import org.schabi.newpipe.extractor.search.SearchInfo
import org.schabi.newpipe.extractor.stream.AudioStream
import org.schabi.newpipe.extractor.stream.StreamInfo
import org.schabi.newpipe.extractor.stream.StreamInfoItem
import org.schabi.newpipe.extractor.stream.StreamType

/**
 * Flux resolu, pret a etre relaye par le serveur local.
 */
data class StreamRef(
    val url: String,
    val headers: Map<String, String>,
    val mime: String,
    val ext: String,
    val bitrate: Int,
    val duration: Double,
    val expiresAt: Long,
    val track: JSONObject
) {
    val expired: Boolean get() = System.currentTimeMillis() > expiresAt
}

/**
 * Recherche musicale et resolution des flux audio.
 *
 * Reprend le comportement de `catmusic/sources.py` : on privilegie un flux
 * **audio seul** lisible nativement par la WebView (m4a, opus puis mp3), et on
 * garde le resultat en cache une demi-heure, comme sur le bureau.
 */
class MusicSource(private var quality: String = "best") {

    private val cache = HashMap<String, StreamRef>()
    private val lock = Any()

    fun setQuality(value: String) {
        quality = value
        synchronized(lock) { cache.clear() }
    }

    private val service get() = ServiceList.YouTube

    // ------------------------------------------------------------- recherche
    fun search(query: String, limit: Int = 24): List<JSONObject> {
        Extractor.init()
        val clean = query.trim()
        if (clean.isEmpty()) return emptyList()
        val info = try {
            SearchInfo.getInfo(service, service.searchQHFactory.fromQuery(clean))
        } catch (exc: Exception) {
            throw CatError(Extractor.explain(exc), "search_failed")
        }
        val out = ArrayList<JSONObject>()
        for (item in info.relatedItems) {
            if (item !is StreamInfoItem) continue
            if (item.streamType == StreamType.LIVE_STREAM ||
                item.streamType == StreamType.AUDIO_LIVE_STREAM
            ) continue
            val duration = item.duration
            if (duration <= 0 || duration > 3600 * 2) continue
            out.add(trackFromItem(item))
            if (out.size >= limit) break
        }
        return out
    }

    fun searchArtist(artist: String, limit: Int = 20): List<JSONObject> =
        search("$artist musique", limit)

    /** Importe une adresse : video seule ou playlist (premiere page, ~100 titres). */
    fun importUrl(url: String, limit: Int = 100): List<JSONObject> {
        Extractor.init()
        val clean = url.trim()
        if (!clean.startsWith("http")) throw CatError("URL invalide", "bad_url")
        if (Regex("""[?&]list=""").containsMatchIn(clean) && Extractor.idFromUrl(clean).isBlank() ||
            clean.contains("/playlist")
        ) {
            val info = try {
                PlaylistInfo.getInfo(service, clean)
            } catch (exc: Exception) {
                throw CatError(Extractor.explain(exc), "unavailable")
            }
            val tracks = info.relatedItems.filterIsInstance<StreamInfoItem>()
                .filter { it.duration in 1..(3 * 3600) }
                .take(limit)
                .map { trackFromItem(it) }
            if (tracks.isEmpty()) throw CatError("Aucune piste exploitable dans cette playlist", "empty")
            return tracks
        }
        val videoId = Extractor.idFromUrl(clean)
        if (videoId.isBlank()) throw CatError("Lien non reconnu : seules les adresses YouTube et Spotify sont prises en charge.", "bad_url")
        return listOf(info(videoId))
    }

    private fun trackFromItem(item: StreamInfoItem): JSONObject {
        val videoId = Extractor.idFromUrl(item.url)
        val rawTitle = item.name ?: "Sans titre"
        val uploader = item.uploaderName ?: ""
        val (artist, title) = splitArtistTitle(rawTitle, uploader)
        return jsonOf(
            "id" to "yt:$videoId",
            "source" to "youtube",
            "source_id" to videoId,
            "title" to title.ifBlank { rawTitle },
            "artist" to artist.ifBlank { uploader },
            "album" to "",
            "duration" to item.duration.toDouble(),
            "cover" to thumbnailFor(videoId),
            "url" to (item.url ?: Extractor.watchUrl(videoId)),
            "file_path" to "",
            "meta" to jsonOf(
                "uploader" to uploader,
                "raw_title" to rawTitle,
                "view_count" to item.viewCount,
                "release_year" to ""
            )
        )
    }

    private fun trackFromInfo(info: StreamInfo): JSONObject {
        val videoId = info.id ?: Extractor.idFromUrl(info.url)
        val rawTitle = info.name ?: "Sans titre"
        val uploader = info.uploaderName ?: ""
        val (artist, title) = splitArtistTitle(rawTitle, uploader)
        return jsonOf(
            "id" to "yt:$videoId",
            "source" to "youtube",
            "source_id" to videoId,
            "title" to title.ifBlank { rawTitle },
            "artist" to artist.ifBlank { uploader },
            "album" to "",
            "duration" to info.duration.toDouble(),
            "cover" to thumbnailFor(videoId),
            "url" to (info.url ?: Extractor.watchUrl(videoId)),
            "file_path" to "",
            "meta" to jsonOf(
                "uploader" to uploader,
                "raw_title" to rawTitle,
                "view_count" to info.viewCount,
                "release_year" to ""
            )
        )
    }

    // ----------------------------------------------------------- resolution
    fun streamInfo(videoId: String): StreamInfo {
        Extractor.init()
        return try {
            StreamInfo.getInfo(service, Extractor.watchUrl(videoId))
        } catch (exc: Exception) {
            throw CatError(Extractor.explain(exc), "no_stream")
        }
    }

    fun info(videoId: String): JSONObject = trackFromInfo(streamInfo(videoId))

    /** Resout l'adresse d'un flux audio, avec un cache de 30 minutes. */
    fun resolveStream(videoId: String): StreamRef {
        val key = "$quality:$videoId"
        synchronized(lock) {
            cache[key]?.let { if (!it.expired) return it }
        }
        val info = streamInfo(videoId)
        val chosen = pickAudio(info.audioStreams)
            ?: throw CatError("Aucun flux audio disponible pour cette piste", "no_audio")

        val url = chosen.content ?: ""
        if (url.isBlank()) throw CatError("Aucun flux audio disponible pour cette piste", "no_audio")

        val ref = StreamRef(
            url = url,
            headers = mapOf(
                "User-Agent" to Extractor.USER_AGENT,
                "Accept" to "*/*",
                "Origin" to "https://www.youtube.com",
                "Referer" to "https://www.youtube.com/"
            ),
            mime = chosen.format?.mimeType ?: "audio/mp4",
            ext = chosen.format?.suffix ?: "m4a",
            bitrate = chosen.averageBitrate,
            duration = info.duration.toDouble(),
            expiresAt = System.currentTimeMillis() + 30 * 60 * 1000,
            track = trackFromInfo(info)
        )
        synchronized(lock) { cache[key] = ref }
        return ref
    }

    /** Oublie un flux devenu invalide (reponse 403/410 du serveur distant). */
    fun invalidate(videoId: String) {
        synchronized(lock) { cache.keys.filter { it.endsWith(":$videoId") }.forEach { cache.remove(it) } }
    }

    /**
     * Prefere un flux audio seul lisible nativement par la WebView.
     * Ordre : m4a (AAC), puis opus/webm, puis mp3 ; debit selon la qualite.
     */
    private fun pickAudio(streams: List<AudioStream>?): AudioStream? {
        val pool = streams.orEmpty().filter { !it.content.isNullOrBlank() }
        if (pool.isEmpty()) return null
        fun rank(stream: AudioStream): Int = when (stream.format?.suffix?.lowercase()) {
            "m4a" -> 0
            "mp3" -> 1
            "webm", "opus" -> 2
            else -> 3
        }
        val sorted = pool.sortedWith(compareBy({ rank(it) }, { -it.averageBitrate }))
        return when (quality) {
            // Le debit le plus faible encore acceptable
            "low" -> sorted.minByOrNull { if (it.averageBitrate > 0) it.averageBitrate else 999 }
            "medium" -> sorted.minByOrNull {
                val bitrate = if (it.averageBitrate > 0) it.averageBitrate else 128
                kotlin.math.abs(bitrate - 128)
            }
            else -> sorted.firstOrNull()
        }
    }
}
