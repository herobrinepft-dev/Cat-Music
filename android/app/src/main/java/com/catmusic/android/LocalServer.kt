package com.catmusic.android

import android.content.Context
import android.net.Uri
import fi.iki.elonen.NanoHTTPD
import okhttp3.Request
import java.io.ByteArrayInputStream
import java.io.InputStream

/**
 * Serveur HTTP local — port de `catmusic/server.py`.
 *
 * Il joue trois roles :
 *  1. servir l'interface (le dossier `web/`, embarque tel quel dans l'APK) ;
 *  2. relayer les flux distants en respectant les requetes Range, ce qui rend
 *     la barre de progression utilisable ;
 *  3. offrir au son une origine unique, condition pour que l'API Web Audio
 *     accepte de traiter l'element <audio> (effets 8D, egaliseur, etc.).
 *
 * Il n'ecoute que sur 127.0.0.1 : rien n'est expose sur le reseau.
 */
class LocalServer(
    private val context: Context,
    private val api: () -> Api
) : NanoHTTPD("127.0.0.1", 0) {

    val baseUrl: String get() = "http://127.0.0.1:$listeningPort"

    private val assets get() = context.assets

    override fun serve(session: IHTTPSession): Response {
        val route = session.uri ?: "/"
        val params = session.parms ?: emptyMap()
        return try {
            when {
                route == "/ping" -> text("pong")
                route == "/stream" -> relayAudio(session, params["id"].orEmpty())
                route == "/local" -> serveLocal(session, params["id"].orEmpty())
                route == "/cover" -> relayCover(params["url"].orEmpty())
                route == "/video" -> relayVideo(session, params["id"].orEmpty())
                route == "/videohd" -> notImplemented(
                    "La haute définition demande FFmpeg, qui n'est pas embarqué " +
                        "dans la version Android. La lecture standard reste disponible."
                )
                else -> serveAsset(route)
            }
        } catch (exc: CatError) {
            error(Response.Status.NOT_FOUND, exc.reason)
        } catch (exc: Exception) {
            loge("Requête $route en échec", exc)
            error(Response.Status.INTERNAL_ERROR, exc.message ?: "Erreur interne")
        }
    }

    // ------------------------------------------------------- interface web
    private fun serveAsset(route: String): Response {
        val clean = route.trim('/').ifEmpty { "index.html" }
        if (clean.contains("..")) return error(Response.Status.FORBIDDEN, "Chemin refusé")

        // Fichiers propres a la version Android (pont JS et ajustements CSS)
        val path = if (clean.startsWith("__android/")) "android/" + clean.removePrefix("__android/")
        else clean

        val stream: InputStream = try {
            assets.open(path)
        } catch (exc: Exception) {
            return error(Response.Status.NOT_FOUND, "Fichier introuvable : /$clean")
        }

        // index.html recoit le pont JavaScript et la feuille de style Android
        if (path == "index.html") {
            val html = stream.bufferedReader().use { it.readText() }
            val patched = html.replace(
                "</head>",
                """  <link rel="stylesheet" href="/__android/android.css">
  <script src="/__android/bridge.js"></script>
</head>"""
            )
            val bytes = patched.toByteArray(Charsets.UTF_8)
            return newFixedLengthResponse(
                Response.Status.OK, "text/html; charset=utf-8",
                ByteArrayInputStream(bytes), bytes.size.toLong()
            ).apply { addHeader("Cache-Control", "no-store") }
        }

        return newChunkedResponse(Response.Status.OK, mimeFor(path), stream).apply {
            addHeader("Cache-Control", "no-store")
        }
    }

    private fun mimeFor(path: String): String = when (path.substringAfterLast('.', "").lowercase()) {
        "html" -> "text/html; charset=utf-8"
        "css" -> "text/css; charset=utf-8"
        "js" -> "application/javascript; charset=utf-8"
        "json" -> "application/json; charset=utf-8"
        "svg" -> "image/svg+xml"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "webp" -> "image/webp"
        "woff2" -> "font/woff2"
        "ico" -> "image/x-icon"
        else -> "application/octet-stream"
    }

    // ------------------------------------------------------------- medias
    /**
     * Relaie un flux distant en transmettant l'en-tete Range : c'est ce qui
     * permet de se deplacer dans un morceau ou un clip sans tout retelecharger.
     */
    /**
     * Relaie un flux distant en transmettant l'en-tete Range : c'est ce qui
     * permet de se deplacer dans un morceau ou un clip sans tout retelecharger.
     *
     * Les adresses de flux expirent au bout d'un moment et la source repond
     * alors 403 ou 410 ; dans ce cas on oublie le cache et on resout une
     * seconde fois, comme le fait la version de bureau.
     */
    private fun relay(
        session: IHTTPSession,
        resolve: (refresh: Boolean) -> Triple<String, Map<String, String>, String>
    ): Response {
        val range = session.headers?.get("range")

        for (attempt in 0..1) {
            val (url, headers, mime) = resolve(attempt > 0)
            val builder = Request.Builder().url(url)
            headers.forEach { (key, value) -> builder.header(key, value) }
            if (!range.isNullOrBlank()) builder.header("Range", range)

            val upstream = Extractor.http.newCall(builder.build()).execute()

            if ((upstream.code == 403 || upstream.code == 410) && attempt == 0) {
                upstream.close()
                continue                      // lien expire : on resout a nouveau
            }
            if (!upstream.isSuccessful && upstream.code != 206) {
                val code = upstream.code
                upstream.close()
                return error(Response.Status.INTERNAL_ERROR, "La source a répondu $code")
            }

            val body = upstream.body ?: run {
                upstream.close()
                return error(Response.Status.INTERNAL_ERROR, "Flux vide")
            }
            val length = body.contentLength()
            val status = if (upstream.code == 206) Response.Status.PARTIAL_CONTENT else Response.Status.OK
            val response = if (length >= 0) {
                newFixedLengthResponse(status, mime, body.byteStream(), length)
            } else {
                newChunkedResponse(status, mime, body.byteStream())
            }
            upstream.header("Content-Range")?.let { response.addHeader("Content-Range", it) }
            response.addHeader("Accept-Ranges", "bytes")
            response.addHeader("Cache-Control", "no-store")
            return response
        }
        return error(Response.Status.INTERNAL_ERROR, "Le lien du flux a expiré, relancez la lecture")
    }

    private fun relayAudio(session: IHTTPSession, rawId: String): Response {
        if (rawId.isBlank()) return error(Response.Status.BAD_REQUEST, "Identifiant manquant")
        val videoId = bareId(rawId)
        return relay(session) { refresh ->
            if (refresh) api().music.invalidate(videoId)
            val stream = api().music.resolveStream(videoId)
            Triple(stream.url, stream.headers, stream.mime)
        }
    }

    private fun relayVideo(session: IHTTPSession, rawId: String): Response {
        if (rawId.isBlank()) return error(Response.Status.BAD_REQUEST, "Identifiant manquant")
        val videoId = bareId(rawId)
        return relay(session) { refresh ->
            if (refresh) api().videoSource.invalidate(videoId)
            val stream = api().videoSource.resolveStream(videoId)
            Triple(stream.url, stream.headers, stream.mime)
        }
    }

    private fun relayCover(rawUrl: String): Response {
        // Pochette extraite d'un fichier local : uniquement depuis le dossier de l'application
        if (rawUrl.startsWith("file://")) {
            val file = java.io.File(Uri.parse(rawUrl).path ?: "")
            val root = context.filesDir.canonicalPath
            if (!file.canonicalPath.startsWith(root) || !file.isFile) {
                return error(Response.Status.FORBIDDEN, "Pochette refusée")
            }
            return newFixedLengthResponse(
                Response.Status.OK, "image/jpeg", file.inputStream(), file.length()
            ).apply { addHeader("Cache-Control", "max-age=86400") }
        }
        if (!rawUrl.startsWith("http")) return error(Response.Status.BAD_REQUEST, "Adresse invalide")
        val request = Request.Builder().url(rawUrl)
            .header("User-Agent", Extractor.USER_AGENT)
            .build()
        val upstream = Extractor.http.newCall(request).execute()
        if (!upstream.isSuccessful) {
            val code = upstream.code
            upstream.close()
            return error(Response.Status.NOT_FOUND, "Pochette indisponible ($code)")
        }
        val body = upstream.body ?: return error(Response.Status.NOT_FOUND, "Pochette vide")
        val mime = upstream.header("Content-Type") ?: "image/jpeg"
        val length = body.contentLength()
        val response = if (length >= 0) {
            newFixedLengthResponse(Response.Status.OK, mime, body.byteStream(), length)
        } else {
            newChunkedResponse(Response.Status.OK, mime, body.byteStream())
        }
        response.addHeader("Cache-Control", "max-age=86400")
        return response
    }

    /**
     * Fichier importe depuis le telephone. Le chemin stocke est une adresse
     * « content:// » obtenue par le selecteur de documents : on la relit avec
     * le fournisseur de contenu, en gerant nous-memes l'en-tete Range.
     */
    private fun serveLocal(session: IHTTPSession, rawId: String): Response {
        if (rawId.isBlank()) return error(Response.Status.BAD_REQUEST, "Identifiant manquant")
        val track = api().db.getTrack(rawId)
            ?: return error(Response.Status.NOT_FOUND, "Piste introuvable")
        val path = track.str("file_path")
        if (path.isBlank()) return error(Response.Status.NOT_FOUND, "Fichier introuvable")

        // Titre telecharge (chemin absolu) ou fichier choisi par l'utilisateur (content://)
        val uri = if (path.startsWith("/")) Uri.fromFile(java.io.File(path)) else Uri.parse(path)
        val resolver = context.contentResolver
        val mime = resolver.getType(uri) ?: when (path.substringAfterLast('.', "").lowercase()) {
            "m4a", "mp4", "aac" -> "audio/mp4"
            "webm" -> "audio/webm"
            "opus", "ogg" -> "audio/ogg"
            "flac" -> "audio/flac"
            "wav" -> "audio/wav"
            else -> "audio/mpeg"
        }
        val total = runCatching {
            resolver.openAssetFileDescriptor(uri, "r")?.use { it.length }
        }.getOrNull() ?: -1L

        val range = session.headers?.get("range")
        val match = range?.let { Regex("""bytes=(\d*)-(\d*)""").find(it) }
        if (match != null && total > 0) {
            val start = match.groupValues[1].toLongOrNull() ?: 0L
            val end = match.groupValues[2].toLongOrNull() ?: (total - 1)
            if (start >= total) {
                return error(Response.Status.RANGE_NOT_SATISFIABLE, "Plage hors fichier")
            }
            val last = minOf(end, total - 1)
            val length = last - start + 1
            val stream = resolver.openInputStream(uri)
                ?: return error(Response.Status.NOT_FOUND, "Lecture impossible")
            stream.skip(start)
            val response = newFixedLengthResponse(
                Response.Status.PARTIAL_CONTENT, mime, stream, length
            )
            response.addHeader("Content-Range", "bytes $start-$last/$total")
            response.addHeader("Accept-Ranges", "bytes")
            return response
        }

        val stream = resolver.openInputStream(uri)
            ?: return error(Response.Status.NOT_FOUND, "Lecture impossible")
        val response = if (total > 0) {
            newFixedLengthResponse(Response.Status.OK, mime, stream, total)
        } else {
            newChunkedResponse(Response.Status.OK, mime, stream)
        }
        response.addHeader("Accept-Ranges", "bytes")
        return response
    }

    // ------------------------------------------------------------- reponses
    private fun text(body: String): Response =
        newFixedLengthResponse(Response.Status.OK, "text/plain; charset=utf-8", body)

    private fun error(status: Response.Status, message: String): Response =
        newFixedLengthResponse(
            status, "application/json; charset=utf-8",
            fail(message, "http").toString()
        )

    private fun notImplemented(message: String): Response =
        error(Response.Status.NOT_IMPLEMENTED, message)
}
