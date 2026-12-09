package com.catmusic.android

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

/**
 * Ecran unique : une WebView qui affiche l'interface de Cat Music servie par le
 * serveur local, exactement comme la fenetre pywebview du bureau.
 */
class MainActivity : AppCompatActivity(), Host {

    private lateinit var root: FrameLayout
    private lateinit var webView: WebView
    private val api get() = CatMusicApp.instance.api

    private var customView: View? = null

    /** Marges des barres systeme, en pixels CSS ; lues par bridge.js au chargement. */
    @Volatile var safeArea = jsonOf("top" to 0, "bottom" to 0, "left" to 0, "right" to 0, "keyboard" to false)
        private set
    private var customCallback: WebChromeClient.CustomViewCallback? = null

    // Selecteurs de fichiers : l'API attend leur resultat depuis un fil d'arriere-plan
    @Volatile private var filesFuture: CompletableFuture<List<Uri>?>? = null
    @Volatile private var folderFuture: CompletableFuture<Uri?>? = null

    private val pickFiles = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        filesFuture?.complete(uris.takeIf { it.isNotEmpty() })
    }
    private val pickTree = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        folderFuture?.complete(uri)
    }
    private val askNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Bord a bord : barres systeme transparentes, icones claires (theme sombre)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT)
        )

        root = FrameLayout(this).apply { setBackgroundColor(Color.parseColor("#0b0b14")) }
        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#0b0b14"))
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        root.addView(webView)
        setContentView(root)

        // Les barres systeme deviennent une marge interieure : rien n'est masque
        // L'interface s'affiche sous les barres systeme (bord a bord) : leurs tailles
        // sont transmises a la page en variables CSS (--sat, --sab...) pour qu'elle
        // place ses propres barres juste a cote. Seul le clavier redimensionne la vue.
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val keyboard = ime.bottom > bars.bottom
            view.setPadding(0, 0, 0, if (keyboard && customView == null) ime.bottom else 0)
            val density = resources.displayMetrics.density
            safeArea = jsonOf(
                "top" to bars.top / density,
                "bottom" to (if (keyboard) 0f else bars.bottom / density),
                "left" to bars.left / density,
                "right" to bars.right / density,
                "keyboard" to keyboard
            )
            webView.evaluateJavascript("window.__catInsets && window.__catInsets($safeArea)", null)
            WindowInsetsCompat.CONSUMED
        }

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            cacheMode = WebSettings.LOAD_NO_CACHE
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = "$userAgentString CatMusicAndroid/${BuildConfig.VERSION_NAME}"
        }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        webView.addJavascriptInterface(WebBridge(
            applicationContext, api,
            insets = { safeArea.toString() },
            vibrate = { runOnUiThread { webView.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY) } }
        ), "CatAndroid")
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                val local = url.host == "127.0.0.1" || url.host == "localhost"
                if (local) return false
                openUrl(url.toString())
                return true
            }
        }
        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowCustomView(view: View, callback: CustomViewCallback) {
                if (customView != null) {
                    callback.onCustomViewHidden()
                    return
                }
                customView = view
                customCallback = callback
                root.addView(view, FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
                ))
                setFullscreen(true)
            }

            override fun onHideCustomView() {
                hideCustomView()
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (customView != null) {
                    hideCustomView()
                    return
                }
                webView.evaluateJavascript("window.__catBack ? window.__catBack() : false") { handled ->
                    if (handled != "true") moveTaskToBack(true)
                }
            }
        })

        api.host = this
        if (savedInstanceState != null) webView.restoreState(savedInstanceState)
        if (webView.url == null) webView.loadUrl(api.baseUrl + "/")

        requestNotificationPermission()
        handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    /** Retour de la page de connexion Spotify (catmusic://spotify) ou lien partage. */
    private fun handleIntent(intent: Intent?) {
        intent ?: return
        val data = intent.data
        if (intent.action == Intent.ACTION_VIEW && data?.scheme == "catmusic") {
            // La connexion est deja traitee par le mini-serveur : on revient simplement a l'ecran
            api.emit("spotify_focus")
        }
        if (intent.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            val text = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
            val link = Regex("https?://\\S+").find(text)?.value ?: return
            api.emit("shared_link", jsonOf("url" to link))
        }
    }

    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    private fun hideCustomView() {
        val view = customView ?: return
        root.removeView(view)
        customView = null
        customCallback?.onCustomViewHidden()
        customCallback = null
        setFullscreen(false)
        ViewCompat.requestApplyInsets(root)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    // La WebView n'est jamais mise en pause : la musique continue en arriere-plan.
    override fun onResume() {
        super.onResume()
        webView.resumeTimers()
    }

    override fun onDestroy() {
        if (api.host === this) api.host = null
        filesFuture?.complete(null)
        folderFuture?.complete(null)
        if (isFinishing) {
            stopService(Intent(this, PlaybackService::class.java))
        }
        root.removeView(webView)
        webView.destroy()
        super.onDestroy()
    }

    // ================================================================= Host
    override fun evaluate(script: String) {
        runOnUiThread {
            if (!isDestroyed) webView.evaluateJavascript(script, null)
        }
    }

    override fun pickAudioFiles(): List<Uri>? {
        val future = CompletableFuture<List<Uri>?>()
        filesFuture = future
        runOnUiThread { pickFiles.launch(arrayOf("audio/*")) }
        return try {
            future.get(30, TimeUnit.MINUTES)
        } catch (exc: Exception) {
            null
        }
    }

    override fun pickFolder(): Uri? {
        val future = CompletableFuture<Uri?>()
        folderFuture = future
        runOnUiThread { pickTree.launch(null) }
        return try {
            future.get(30, TimeUnit.MINUTES)
        } catch (exc: Exception) {
            null
        }
    }

    override fun openUrl(url: String) {
        runOnUiThread {
            try {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            } catch (exc: ActivityNotFoundException) {
                Toast.makeText(this, "Aucune application pour ouvrir ce lien", Toast.LENGTH_SHORT).show()
            }
        }
    }

    override fun minimize() {
        runOnUiThread { moveTaskToBack(true) }
    }

    override fun close() {
        runOnUiThread {
            stopService(Intent(this, PlaybackService::class.java))
            finishAndRemoveTask()
        }
    }

    override fun setFullscreen(enabled: Boolean) {
        runOnUiThread {
            val controller = WindowInsetsControllerCompat(window, root)
            if (enabled) {
                controller.hide(WindowInsetsCompat.Type.systemBars())
                controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                controller.show(WindowInsetsCompat.Type.systemBars())
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
    }
}
