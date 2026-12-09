package com.catmusic.android

import okhttp3.OkHttpClient
import okhttp3.Request as OkRequest
import okhttp3.RequestBody.Companion.toRequestBody
import org.schabi.newpipe.extractor.NewPipe
import org.schabi.newpipe.extractor.downloader.Downloader
import org.schabi.newpipe.extractor.downloader.Request
import org.schabi.newpipe.extractor.downloader.Response
import org.schabi.newpipe.extractor.localization.ContentCountry
import org.schabi.newpipe.extractor.localization.Localization
import java.util.concurrent.TimeUnit

/**
 * Initialisation de NewPipeExtractor — la bibliotheque qui tient, cote Android,
 * le role de yt-dlp : recherche, metadonnees et adresses de flux.
 *
 * Si l'API de la bibliotheque evolue, c'est ce fichier (et lui seul) qu'il faut
 * ajuster ; la version utilisee est figee dans `app/build.gradle.kts`.
 */
object Extractor {

    const val USER_AGENT =
        "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) " +
            "Chrome/124.0 Mobile Safari/537.36"

    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .followRedirects(true)
        .retryOnConnectionFailure(true)
        .build()

    @Volatile
    private var started = false

    fun init() {
        if (started) return
        synchronized(this) {
            if (started) return
            NewPipe.init(OkHttpDownloader, Localization("fr", "FR"), ContentCountry("FR"))
            started = true
            logi("NewPipeExtractor initialisé")
        }
    }

    /** Pont entre le telechargeur attendu par NewPipe et OkHttp. */
    private object OkHttpDownloader : Downloader() {
        override fun execute(request: Request): Response {
            val builder = OkRequest.Builder().url(request.url())
                .header("User-Agent", USER_AGENT)

            request.headers().forEach { (name, values) ->
                builder.removeHeader(name)
                values.forEach { builder.addHeader(name, it) }
            }

            val method = request.httpMethod()
            // OkHttp exige un corps pour POST/PUT, et l'interdit pour GET/HEAD.
            val body = request.dataToSend()?.toRequestBody()
                ?: if (method in setOf("POST", "PUT", "PATCH")) ByteArray(0).toRequestBody() else null
            builder.method(method, body)

            http.newCall(builder.build()).execute().use { response ->
                val text = response.body?.string() ?: ""
                val headers = HashMap<String, List<String>>()
                response.headers.names().forEach { headers[it] = response.headers.values(it) }
                return Response(
                    response.code,
                    response.message,
                    headers,
                    text,
                    response.request.url.toString()
                )
            }
        }
    }

    /** Adresse de la page d'une video a partir de son identifiant. */
    fun watchUrl(videoId: String): String = "https://www.youtube.com/watch?v=$videoId"

    /** Identifiant extrait d'une adresse de video. */
    fun idFromUrl(url: String?): String {
        val value = url ?: return ""
        Regex("""[?&]v=([A-Za-z0-9_-]{6,})""").find(value)?.let { return it.groupValues[1] }
        Regex("""youtu\.be/([A-Za-z0-9_-]{6,})""").find(value)?.let { return it.groupValues[1] }
        Regex("""/shorts/([A-Za-z0-9_-]{6,})""").find(value)?.let { return it.groupValues[1] }
        return ""
    }

    /**
     * Traduit une panne d'extraction en message comprehensible, comme le fait
     * `VideoSource.explain` sur le bureau.
     */
    fun explain(error: Throwable): String {
        val text = (error.message ?: "").lowercase()
        return when {
            "age" in text || "sign in" in text || "login" in text ->
                "Cette vidéo demande une connexion : elle ne peut pas être lue ici."
            "private" in text -> "Cette vidéo est privée."
            "unavailable" in text || "removed" in text || "not available" in text ->
                "Cette vidéo n'est plus disponible."
            "geo" in text || "country" in text ->
                "Cette vidéo est bloquée dans votre pays."
            "captcha" in text ->
                "La plateforme demande une vérification : réessayez dans quelques minutes."
            "live" in text -> "Les directs ne sont pas pris en charge."
            "network" in text || "timeout" in text || "host" in text ->
                "Connexion impossible : vérifiez votre réseau."
            else -> "Lecture impossible : ${error.message ?: "source indisponible"}"
        }
    }
}
