# NewPipeExtractor s'appuie sur la reflexion et sur Rhino : on garde ses classes.
-keep class org.schabi.newpipe.extractor.** { *; }
-keep class org.mozilla.javascript.** { *; }
-dontwarn org.mozilla.javascript.**
-dontwarn org.schabi.newpipe.extractor.**

# NanoHTTPD
-keep class fi.iki.elonen.** { *; }

# Methodes appelees depuis JavaScript par le pont WebView
-keepclassmembers class com.catmusic.android.WebBridge {
    public *;
}
-keepattributes JavascriptInterface, Signature, *Annotation*

# OkHttp
-dontwarn okhttp3.**
-dontwarn okio.**
