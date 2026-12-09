package com.catmusic.android

import android.content.Context
import android.content.Intent
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Environment
import android.provider.OpenableColumns
import androidx.documentfile.provider.DocumentFile
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

/** Extensions audio reconnues (comme AUDIO_EXTENSIONS dans config.py). */
val AUDIO_EXTENSIONS = setOf(
    "mp3", "m4a", "aac", "flac", "wav", "ogg", "oga", "opus", "wma", "aiff", "alac", "mp4", "webm"
)

private fun sha1(text: String): String =
    MessageDigest.getInstance("SHA-1").digest(text.toByteArray())
        .joinToString("") { "%02x".format(it) }

/**
 * Fichiers audio du telephone — equivalent de `MusicSource.local_track` et
 * `scan_folder`. Les fichiers sont designes par des adresses « content:// »
 * obtenues via le selecteur de documents d'Android : aucune permission de
 * stockage n'est necessaire.
 */
object LocalMedia {

    fun displayName(context: Context, uri: Uri): String {
        runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) return it.getString(0) ?: ""
            }
        }
        return uri.lastPathSegment?.substringAfterLast('/') ?: "piste"
    }

    fun isAudio(context: Context, uri: Uri, name: String): Boolean {
        val mime = context.contentResolver.getType(uri).orEmpty()
        return mime.startsWith("audio/") || name.substringAfterLast('.', "").lowercase() in AUDIO_EXTENSIONS
    }

    /** Garde l'acces au fichier apres redemarrage du telephone. */
    fun persist(context: Context, uri: Uri) {
        runCatching {
            context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }

    fun track(context: Context, uri: Uri): JSONObject {
        val name = displayName(context, uri)
        val digest = sha1(uri.toString()).take(16)
        val retriever = MediaMetadataRetriever()
        var title = ""
        var artist = ""
        var album = ""
        var duration = 0.0
        var cover = ""
        try {
            retriever.setDataSource(context, uri)
            title = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE).orEmpty()
            artist = (retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)
                ?: retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST)).orEmpty()
            album = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM).orEmpty()
            duration = (retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                ?.toDoubleOrNull() ?: 0.0) / 1000.0
            retriever.embeddedPicture?.let { bytes ->
                val dir = File(context.filesDir, "covers").apply { mkdirs() }
                val file = File(dir, "$digest.jpg")
                if (!file.exists()) file.writeBytes(bytes)
                cover = Uri.fromFile(file).toString()
            }
        } catch (exc: Exception) {
            logw("Métadonnées illisibles pour $name", exc)
        } finally {
            runCatching { retriever.release() }
        }
        if (title.isBlank()) {
            val (guessArtist, guessTitle) = splitArtistTitle(name.substringBeforeLast('.'), "")
            title = guessTitle
            if (artist.isBlank()) artist = guessArtist
        }
        return jsonOf(
            "id" to "local:$digest",
            "source" to "local",
            "source_id" to digest,
            "title" to title.ifBlank { name },
            "artist" to artist,
            "album" to album,
            "duration" to duration,
            "cover" to cover,
            "url" to uri.toString(),
            "file_path" to uri.toString(),
            "meta" to jsonOf("filename" to name)
        )
    }

    /** Parcourt un dossier choisi par l'utilisateur, sous-dossiers compris. */
    fun scanTree(context: Context, tree: Uri, limit: Int = 2000): List<Uri> {
        val root = DocumentFile.fromTreeUri(context, tree) ?: return emptyList()
        val found = ArrayList<Uri>()
        fun walk(dir: DocumentFile, depth: Int) {
            if (depth > 8 || found.size >= limit) return
            dir.listFiles().forEach { file ->
                if (found.size >= limit) return
                if (file.isDirectory) walk(file, depth + 1)
                else if (file.isFile) {
                    val name = file.name.orEmpty()
                    val mime = file.type.orEmpty()
                    if (mime.startsWith("audio/") || name.substringAfterLast('.', "").lowercase() in AUDIO_EXTENSIONS) {
                        found.add(file.uri)
                    }
                }
            }
        }
        walk(root, 0)
        return found
    }

    /** Le fichier existe-t-il encore ? */
    fun exists(context: Context, path: String): Boolean = if (path.startsWith("/")) File(path).exists()
    else runCatching {
        context.contentResolver.openAssetFileDescriptor(Uri.parse(path), "r")?.use { true } ?: false
    }.getOrDefault(false)
}

/**
 * Telechargement hors connexion. Sans FFmpeg sur Android, le flux audio est
 * enregistre tel quel (AAC/M4A de preference, sinon Opus/WebM) : aucune
 * conversion, donc aucune perte de qualite.
 */
object Downloads {

    fun folder(context: Context): File =
        File(context.getExternalFilesDir(Environment.DIRECTORY_MUSIC) ?: context.filesDir, "CatMusic").apply { mkdirs() }

    fun download(
        context: Context,
        source: MusicSource,
        videoId: String,
        track: JSONObject,
        onProgress: (Int) -> Unit
    ): File {
        val stream = source.resolveStream(videoId)
        val base = listOf(track.str("artist"), track.str("title"))
            .filter { it.isNotBlank() }.joinToString(" - ").ifBlank { videoId }
        val safe = base.replace(Regex("""[<>:"/\\|?*\x00-\x1f]"""), "_").trim(' ', '.').take(110)
        val target = File(folder(context), "$safe.${stream.ext}")
        val partial = File(target.path + ".part")

        // Par tranches : le serveur limite fortement le debit des telechargements d'un seul tenant.
        val chunk = 4L * 1024 * 1024
        var offset = 0L
        var total = -1L
        partial.outputStream().use { out ->
            while (total < 0 || offset < total) {
                val request = Request.Builder().url(stream.url).apply {
                    stream.headers.forEach { (k, v) -> header(k, v) }
                    header("Range", "bytes=$offset-${offset + chunk - 1}")
                }.build()
                Extractor.http.newCall(request).execute().use { response ->
                    if (response.code !in listOf(200, 206)) {
                        source.invalidate(videoId)
                        throw CatError("La source a refusé le téléchargement (${response.code})", "download")
                    }
                    if (total < 0) {
                        total = response.header("Content-Range")?.substringAfterLast('/')?.toLongOrNull()
                            ?: response.body?.contentLength()?.takeIf { it > 0 } ?: Long.MAX_VALUE
                    }
                    val body = response.body ?: throw CatError("Flux vide", "download")
                    val read = body.byteStream().use { it.copyTo(out) }
                    offset += read
                    if (response.code == 200 || read == 0L) total = offset   // pas de decoupage possible
                }
                if (total in 1 until Long.MAX_VALUE) onProgress(((offset * 100) / total).toInt().coerceIn(0, 100))
            }
        }
        if (target.exists()) target.delete()
        if (!partial.renameTo(target)) throw CatError("Enregistrement du fichier impossible", "download")
        return target
    }
}
