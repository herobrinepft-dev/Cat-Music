package com.catmusic.android

import android.content.Context
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject

/**
 * Objet `CatAndroid` expose a JavaScript.
 *
 * `invoke` repond immediatement ; le resultat revient plus tard par
 * `window.__catResolve(callId, reponse)`, ce qui imite les promesses de pywebview
 * sans bloquer le fil de l'interface.
 */
class WebBridge(private val context: Context, private val api: Api) {

    @JavascriptInterface
    fun invoke(callId: String, method: String, argsJson: String?) {
        api.pool.execute {
            val args = try {
                JSONArray(argsJson ?: "[]")
            } catch (exc: Exception) {
                JSONArray()
            }
            val result = try {
                api.invoke(method, args)
            } catch (exc: Throwable) {
                fail(exc.message ?: "Erreur inattendue", "internal")
            }
            api.resolve(callId, result)
        }
    }

    /** Etat de lecture envoye par le lecteur HTML5 : alimente la notification. */
    @JavascriptInterface
    fun media(json: String?) {
        val state = try {
            JSONObject(json ?: "{}")
        } catch (exc: Exception) {
            return
        }
        PlaybackService.update(context, state)
    }

    @JavascriptInterface
    fun platform(): String = "android"
}
