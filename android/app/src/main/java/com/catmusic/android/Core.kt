package com.catmusic.android

import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * Socle commun : journalisation, erreurs applicatives, enveloppe de reponse et
 * petites aides JSON.
 *
 * L'interface web attend exactement la meme enveloppe que du cote Python :
 * `{ok: true, data: ...}` ou `{ok: false, error: "...", code: "..."}`.
 */

const val TAG = "CatMusic"
const val APP_NAME = "Cat Music"
const val APP_VERSION = "1.0.0"

fun logd(message: String) = Log.d(TAG, message)
fun logi(message: String) = Log.i(TAG, message)
fun logw(message: String, error: Throwable? = null) = Log.w(TAG, message, error)
fun loge(message: String, error: Throwable? = null) = Log.e(TAG, message, error)

/** Erreur metier : son message est affiche tel quel dans l'interface. */
class CatError(val reason: String, val code: String = "error") : Exception(reason)

/** Fil d'execution d'arriere-plan partage (resolutions reseau, telechargements). */
object Background {
    private val pool = Executors.newFixedThreadPool(4)
    fun run(block: () -> Unit) = pool.execute {
        try {
            block()
        } catch (exc: Throwable) {
            logw("Tache d'arriere-plan interrompue : ${exc.message}", exc)
        }
    }
}

// --------------------------------------------------------------- enveloppe
fun ok(data: Any? = null): JSONObject = JSONObject()
    .put("ok", true)
    .put("data", data ?: JSONObject.NULL)

fun fail(message: String, code: String = "error"): JSONObject = JSONObject()
    .put("ok", false)
    .put("error", message)
    .put("code", code)

/** Execute un appel d'API en transformant toute exception en reponse d'erreur. */
inline fun safeCall(name: String, block: () -> JSONObject): JSONObject = try {
    block()
} catch (exc: CatError) {
    logw("$name : ${exc.reason}")
    fail(exc.reason, exc.code)
} catch (exc: Throwable) {
    loge("$name a echoue", exc)
    fail(exc.message ?: "Erreur inattendue", "internal")
}

// ------------------------------------------------------------------- JSON
fun jsonOf(vararg pairs: Pair<String, Any?>): JSONObject {
    val obj = JSONObject()
    pairs.forEach { (key, value) -> obj.put(key, value ?: JSONObject.NULL) }
    return obj
}

fun List<*>.toJsonArray(): JSONArray {
    val array = JSONArray()
    forEach { array.put(it ?: JSONObject.NULL) }
    return array
}

fun JSONArray.objects(): List<JSONObject> =
    (0 until length()).mapNotNull { optJSONObject(it) }

fun JSONArray.strings(): List<String> =
    (0 until length()).mapNotNull { optString(it, null) }

fun JSONObject.str(key: String, fallback: String = ""): String {
    if (!has(key) || isNull(key)) return fallback
    return optString(key, fallback) ?: fallback
}

fun JSONObject.num(key: String, fallback: Double = 0.0): Double {
    if (!has(key) || isNull(key)) return fallback
    return optDouble(key, fallback).let { if (it.isNaN()) fallback else it }
}

fun JSONObject.int(key: String, fallback: Int = 0): Int = num(key, fallback.toDouble()).toInt()

fun JSONObject.bool(key: String, fallback: Boolean = false): Boolean {
    if (!has(key) || isNull(key)) return fallback
    return when (val value = opt(key)) {
        is Boolean -> value
        is Number -> value.toDouble() != 0.0
        is String -> value == "1" || value.equals("true", ignoreCase = true)
        else -> fallback
    }
}

/** Copie profonde d'un objet JSON (les etats renvoyes ne doivent pas etre partages). */
fun JSONObject.copy(): JSONObject = JSONObject(toString())

/** Decoupe « Artiste - Titre » comme le fait la version de bureau. */
fun splitArtistTitle(rawTitle: String, uploader: String): Pair<String, String> {
    var text = rawTitle.trim()
    // Retire les mentions habituelles des clips
    val noise = Regex(
        """\s*[\(\[][^\)\]]*(official|clip|video|audio|lyrics?|hd|4k|mv|visualizer|paroles)[^\)\]]*[\)\]]""",
        RegexOption.IGNORE_CASE
    )
    text = noise.replace(text, "").trim()
    for (separator in listOf(" - ", " – ", " — ", " | ", " ~ ")) {
        val index = text.indexOf(separator)
        if (index > 0) {
            val artist = text.substring(0, index).trim()
            val title = text.substring(index + separator.length).trim()
            if (artist.isNotEmpty() && title.isNotEmpty()) return artist to title
        }
    }
    val cleanUploader = uploader.replace(Regex("""\s*-\s*Topic$""", RegexOption.IGNORE_CASE), "").trim()
    return cleanUploader to text
}

/** Miniature deterministe d'une video (evite de dependre de l'extracteur). */
fun thumbnailFor(videoId: String): String =
    if (videoId.isBlank()) "" else "https://i.ytimg.com/vi/$videoId/hqdefault.jpg"

/** Retire le prefixe « yt: » ou « ytv: » d'un identifiant Cat Music. */
fun bareId(identifier: String?): String {
    val value = identifier ?: return ""
    val index = value.indexOf(':')
    return if (index >= 0) value.substring(index + 1) else value
}
