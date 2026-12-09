package com.catmusic.android

import org.json.JSONObject
import kotlin.math.max
import kotlin.math.min

/**
 * File d'attente audio — port de `catmusic/player.py`.
 *
 * Le son lui-meme est produit par l'element <audio> de la WebView (c'est ce qui
 * permet aux effets Web Audio de fonctionner) : cette classe ne tient que
 * l'ordre de lecture, le mode aleatoire, la repetition et l'historique.
 */
class QueuePlayer(private val db: Db) {

    private val lock = Any()

    val queue = ArrayList<JSONObject>()      // ordre d'origine
    val order = ArrayList<Int>()             // indices de lecture (melanges ou non)
    var cursor: Int = -1
    var shuffle: Boolean = false
        private set
    var repeat: String = "off"
        private set
    var volume: Double = 0.8
        private set
    var position: Double = 0.0
    var playing: Boolean = false
    private var context: JSONObject = JSONObject()
    private var startedAt: Long = 0L

    init {
        val settings = db.settings()
        shuffle = settings.str("shuffle") == "1"
        repeat = settings.str("repeat", "off")
        volume = max(0.0, min(settings.str("volume", "0.8").toDoubleOrNull() ?: 0.8, 1.0))
    }

    private val currentIndex: Int?
        get() {
            if (cursor in order.indices) {
                val index = order[cursor]
                if (index in queue.indices) return index
            }
            return null
        }

    fun current(): JSONObject? = currentIndex?.let { queue[it] }

    private fun rebuildOrder(keepCurrent: Boolean = true) {
        val current = currentIndex
        val indices = queue.indices.toMutableList()
        if (shuffle) {
            indices.shuffle()
            if (keepCurrent && current != null && indices.remove(current)) {
                indices.add(0, current)
                cursor = 0
            } else {
                cursor = if (indices.isEmpty()) -1 else 0
            }
        } else {
            cursor = when {
                keepCurrent && current != null -> current
                indices.isEmpty() -> -1
                else -> 0
            }
        }
        order.clear()
        order.addAll(indices)
    }

    fun setQueue(tracks: List<JSONObject>, start: Int = 0, context: JSONObject? = null): JSONObject? =
        synchronized(lock) {
            queue.clear()
            queue.addAll(tracks.map { it.copy() })
            this.context = context ?: JSONObject()
            rebuildOrder(keepCurrent = false)
            if (queue.isEmpty()) {
                cursor = -1
                return null
            }
            val index = start.coerceIn(0, queue.size - 1)
            if (shuffle) {
                // la piste choisie passe en tete de l'ordre melange
                order.remove(index)
                order.add(0, index)
                cursor = 0
            } else {
                cursor = index
            }
            current()
        }

    fun enqueue(tracks: List<JSONObject>, nextUp: Boolean = false): Int = synchronized(lock) {
        var added = 0
        val fresh = tracks.filter { it.str("id").isNotBlank() }
        if (fresh.isEmpty()) return 0
        if (nextUp && cursor in order.indices) {
            var insertAt = cursor + 1
            fresh.forEach { track ->
                queue.add(track.copy())
                order.add(min(insertAt, order.size), queue.size - 1)
                insertAt += 1
                added += 1
            }
        } else {
            fresh.forEach { track ->
                queue.add(track.copy())
                order.add(queue.size - 1)
                added += 1
            }
        }
        if (cursor < 0 && order.isNotEmpty()) cursor = 0
        added
    }

    fun removeAt(queueIndex: Int): Boolean = synchronized(lock) {
        if (queueIndex !in queue.indices) return false
        val orderPos = order.indexOf(queueIndex)
        queue.removeAt(queueIndex)
        if (orderPos >= 0) {
            order.removeAt(orderPos)
            if (orderPos < cursor) cursor -= 1
        }
        for (i in order.indices) if (order[i] > queueIndex) order[i] -= 1
        if (order.isEmpty()) cursor = -1 else cursor = cursor.coerceIn(0, order.size - 1)
        true
    }

    fun move(fromPos: Int, toPos: Int): Boolean = synchronized(lock) {
        if (fromPos !in order.indices || toPos !in order.indices) return false
        val moved = order.removeAt(fromPos)
        order.add(toPos, moved)
        when {
            cursor == fromPos -> cursor = toPos
            fromPos < cursor && toPos >= cursor -> cursor -= 1
            fromPos > cursor && toPos <= cursor -> cursor += 1
        }
        true
    }

    fun clear() = synchronized(lock) {
        queue.clear()
        order.clear()
        cursor = -1
        playing = false
        position = 0.0
        context = JSONObject()
    }

    fun next(manual: Boolean = false): JSONObject? = synchronized(lock) {
        if (order.isEmpty()) return null
        if (repeat == "one" && !manual) return current()
        when {
            cursor + 1 < order.size -> cursor += 1
            repeat == "all" -> cursor = 0
            else -> return null
        }
        current()
    }

    fun previous(): JSONObject? = synchronized(lock) {
        if (order.isEmpty()) return null
        when {
            cursor > 0 -> cursor -= 1
            repeat == "all" -> cursor = order.size - 1
            else -> return current()
        }
        current()
    }

    fun jump(orderPos: Int): JSONObject? = synchronized(lock) {
        if (orderPos !in order.indices) return null
        cursor = orderPos
        current()
    }

    fun setShuffle(enabled: Boolean): Boolean = synchronized(lock) {
        shuffle = enabled
        rebuildOrder(keepCurrent = true)
        db.setSetting("shuffle", if (enabled) "1" else "0")
        shuffle
    }

    fun cycleRepeat(): String = synchronized(lock) {
        repeat = when (repeat) {
            "off" -> "all"
            "all" -> "one"
            else -> "off"
        }
        db.setSetting("repeat", repeat)
        repeat
    }

    fun setVolume(value: Any?): Double = synchronized(lock) {
        val parsed = when (value) {
            is Number -> value.toDouble()
            is String -> value.toDoubleOrNull() ?: volume
            else -> volume
        }
        volume = max(0.0, min(parsed, 1.0))
        db.setSetting("volume", volume.toString())
        volume
    }

    fun markStarted() {
        startedAt = System.currentTimeMillis()
        playing = true
    }

    /** Enregistre l'ecoute dans l'historique si elle est significative. */
    fun markFinished() {
        val track = current() ?: return
        if (startedAt == 0L) return
        val elapsed = (System.currentTimeMillis() - startedAt) / 1000.0
        val listened = max(position, elapsed)
        val duration = track.num("duration")
        if (listened >= 20 || (duration > 0 && listened >= duration * 0.4)) {
            runCatching { db.addHistory(track.str("id"), listened) }
        }
        startedAt = 0L
    }

    fun state(): JSONObject = synchronized(lock) {
        val visible = order.filter { it in queue.indices }.map { queue[it].copy() }
        jsonOf(
            "queue" to visible.toJsonArray(),
            "cursor" to cursor,
            "current" to (current()?.copy() ?: JSONObject.NULL),
            "shuffle" to shuffle,
            "repeat" to repeat,
            "volume" to volume,
            "position" to position,
            "playing" to playing,
            "context" to context,
            "has_next" to (cursor + 1 < order.size || repeat == "all"),
            "has_previous" to (cursor > 0 || repeat == "all")
        )
    }
}
