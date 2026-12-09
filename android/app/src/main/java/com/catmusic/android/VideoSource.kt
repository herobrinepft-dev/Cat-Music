package com.catmusic.android

import org.json.JSONObject
import org.schabi.newpipe.extractor.ServiceList
import org.schabi.newpipe.extractor.search.SearchInfo
import org.schabi.newpipe.extractor.stream.StreamInfo
import org.schabi.newpipe.extractor.stream.StreamInfoItem
import org.schabi.newpipe.extractor.stream.StreamType
import org.schabi.newpipe.extractor.stream.VideoStream

/** Flux video resolu, relaye ensuite par le serveur local. */
data class VideoRef(
    val url: String,
    val headers: Map<String, String>,
    val mime: String,
    val ext: String,
    val width: Int,
    val height: Int,
    val maxHeight: Int,
    val duration: Double,
    val expiresAt: Long,
    val video: JSONObject
) {
    val expired: Boolean get() = System.currentTimeMillis() > expiresAt
}

/**
 * Recherche et lecture de clips — port de `catmusic/video.py`.
 *
 * Difference assumee avec le bureau : sans FFmpeg, seules les pistes
 * **progressives** (image et son dans le meme flux) sont lisibles. C'est ce que
 * l'element <video> sait decoder seul. Les hautes definitions, distribuees en
 * pistes separees, ne sont donc pas proposees ici.
 */
class VideoSource {

    private val cache = HashMap<String, VideoRef>()
    private val lock = Any()
    private val service get() = ServiceList.YouTube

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
            out.add(videoFromItem(item))
            if (out.size >= limit) break
        }
        return out
    }

    fun searchClips(artist: String, limit: Int = 12): List<JSONObject> =
        search("$artist clip officiel", limit)

    private fun videoFromItem(item: StreamInfoItem): JSONObject {
        val videoId = Extractor.idFromUrl(item.url)
        val rawTitle = item.name ?: "Sans titre"
        val uploader = item.uploaderName ?: ""
        val (artist, title) = splitArtistTitle(rawTitle, uploader)
        return jsonOf(
            "id" to "ytv:$videoId",
            "source" to "youtube",
            "source_id" to videoId,
            "title" to title.ifBlank { rawTitle },
            "artist" to artist.ifBlank { uploader },
            "duration" to item.duration.toDouble(),
            "thumbnail" to thumbnailFor(videoId),
            "url" to (item.url ?: Extractor.watchUrl(videoId)),
            "meta" to jsonOf(
                "uploader" to uploader,
                "raw_title" to rawTitle,
                "view_count" to item.viewCount,
                "description" to ""
            )
        )
    }

    fun videoFromInfo(info: StreamInfo): JSONObject {
        val videoId = info.id ?: Extractor.idFromUrl(info.url)
        val rawTitle = info.name ?: "Sans titre"
        val uploader = info.uploaderName ?: ""
        val (artist, title) = splitArtistTitle(rawTitle, uploader)
        return jsonOf(
            "id" to "ytv:$videoId",
            "source" to "youtube",
            "source_id" to videoId,
            "title" to title.ifBlank { rawTitle },
            "artist" to artist.ifBlank { uploader },
            "duration" to info.duration.toDouble(),
            "thumbnail" to thumbnailFor(videoId),
            "url" to (info.url ?: Extractor.watchUrl(videoId)),
            "meta" to jsonOf(
                "uploader" to uploader,
                "raw_title" to rawTitle,
                "view_count" to info.viewCount,
                "description" to (info.description?.content?.take(500) ?: "")
            )
        )
    }

    fun info(videoId: String): JSONObject = videoFromInfo(streamInfo(videoId))

    private fun streamInfo(videoId: String): StreamInfo {
        Extractor.init()
        return try {
            StreamInfo.getInfo(service, Extractor.watchUrl(videoId))
        } catch (exc: Exception) {
            throw CatError(Extractor.explain(exc), "no_video")
        }
    }

    fun resolveStream(videoId: String): VideoRef {
        synchronized(lock) { cache[videoId]?.let { if (!it.expired) return it } }
        val info = streamInfo(videoId)
        val chosen = pickProgressive(info.videoStreams)
            ?: throw CatError(
                "Aucun flux lisible pour ce clip. Essayez-en un autre : certaines " +
                    "vidéos ne proposent pas de format compatible.",
                "no_video"
            )
        val height = heightOf(chosen)
        val ref = VideoRef(
            url = chosen.content ?: "",
            headers = mapOf(
                "User-Agent" to Extractor.USER_AGENT,
                "Accept" to "*/*",
                "Origin" to "https://www.youtube.com",
                "Referer" to "https://www.youtube.com/"
            ),
            mime = chosen.format?.mimeType ?: "video/mp4",
            ext = chosen.format?.suffix ?: "mp4",
            width = (height * 16 / 9),
            height = height,
            maxHeight = maxHeight(info),
            duration = info.duration.toDouble(),
            expiresAt = System.currentTimeMillis() + 30 * 60 * 1000,
            video = videoFromInfo(info)
        )
        if (ref.url.isBlank()) throw CatError("Flux vidéo introuvable", "no_video")
        synchronized(lock) { cache[videoId] = ref }
        return ref
    }

    fun invalidate(videoId: String) = synchronized(lock) { cache.remove(videoId); Unit }

    /** Meilleur format contenant a la fois l'image et le son. */
    private fun pickProgressive(streams: List<VideoStream>?): VideoStream? {
        val muxed = streams.orEmpty().filter { !it.isVideoOnly && !it.content.isNullOrBlank() }
        if (muxed.isEmpty()) return null
        fun rank(stream: VideoStream): Int = when (stream.format?.suffix?.lowercase()) {
            "mp4" -> 0
            "webm" -> 1
            else -> 2
        }
        return muxed.sortedWith(compareBy({ rank(it) }, { -heightOf(it) })).first()
    }

    private fun heightOf(stream: VideoStream): Int =
        stream.resolution?.filter { it.isDigit() }?.toIntOrNull() ?: 0

    /** Definition maximale annoncee, toutes pistes confondues (information). */
    private fun maxHeight(info: StreamInfo): Int {
        val all = info.videoStreams.orEmpty() + info.videoOnlyStreams.orEmpty()
        return all.maxOfOrNull { heightOf(it) } ?: 0
    }
}

/**
 * File d'attente des clips. Volontairement simple : pas d'aleatoire, on
 * regarde des clips dans l'ordre choisi.
 */
class VideoQueue {

    private val lock = Any()
    val items = ArrayList<JSONObject>()
    var cursor: Int = -1
        private set
    private var repeat: String = "off"

    private fun clamp() {
        cursor = if (items.isEmpty()) -1 else cursor.coerceIn(0, items.size - 1)
    }

    private fun accept(videos: List<JSONObject>?): List<JSONObject> =
        videos.orEmpty().filter { it.str("id").isNotBlank() }

    fun setList(videos: List<JSONObject>?, start: Int = 0): JSONObject = synchronized(lock) {
        items.clear()
        items.addAll(accept(videos))
        cursor = if (items.isEmpty()) -1 else start
        clamp()
        state()
    }

    fun enqueue(videos: List<JSONObject>?, nextUp: Boolean = false): JSONObject = synchronized(lock) {
        val fresh = accept(videos)
        if (fresh.isEmpty()) return state()
        if (nextUp && cursor >= 0) items.addAll(cursor + 1, fresh) else items.addAll(fresh)
        if (cursor < 0) cursor = 0
        state()
    }

    fun removeAt(index: Int): JSONObject = synchronized(lock) {
        if (index in items.indices) {
            items.removeAt(index)
            if (index < cursor) cursor -= 1
            clamp()
        }
        state()
    }

    fun clear(): JSONObject = synchronized(lock) {
        items.clear()
        cursor = -1
        state()
    }

    fun jump(index: Int): JSONObject = synchronized(lock) {
        if (index in items.indices) cursor = index
        state()
    }

    fun next(manual: Boolean = true): JSONObject = synchronized(lock) {
        if (items.isEmpty()) return state()
        if (repeat == "one" && !manual) return state()
        when {
            cursor + 1 < items.size -> cursor += 1
            repeat == "all" -> cursor = 0
            else -> return state().put("ended", true)
        }
        state()
    }

    fun previous(): JSONObject = synchronized(lock) {
        if (items.isNotEmpty() && cursor > 0) cursor -= 1
        state()
    }

    fun cycleRepeat(): String = synchronized(lock) {
        repeat = when (repeat) {
            "off" -> "all"
            "all" -> "one"
            else -> "off"
        }
        repeat
    }

    fun current(): JSONObject? = synchronized(lock) {
        if (cursor in items.indices) items[cursor] else null
    }

    fun state(): JSONObject = jsonOf(
        "queue" to items.map { it.copy() }.toJsonArray(),
        "cursor" to cursor,
        "current" to (current()?.copy() ?: JSONObject.NULL),
        "repeat" to repeat,
        "has_next" to (cursor + 1 < items.size || repeat == "all"),
        "has_previous" to (cursor > 0),
        "ended" to false
    )
}
