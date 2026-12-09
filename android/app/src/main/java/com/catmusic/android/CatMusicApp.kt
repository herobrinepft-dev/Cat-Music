package com.catmusic.android

import android.app.Application

/**
 * Point de depart du processus : l'API et le serveur local vivent ici, et non
 * dans l'activite, pour survivre a une rotation ou a la fermeture de l'ecran
 * pendant que la musique continue.
 */
class CatMusicApp : Application() {

    lateinit var api: Api
        private set
    lateinit var server: LocalServer
        private set

    override fun onCreate() {
        super.onCreate()
        instance = this
        Extractor.init()
        api = Api(this)
        server = LocalServer(this) { api }
        server.start(SOCKET_TIMEOUT, true)
        api.baseUrl = server.baseUrl
        logi("Serveur local prêt sur ${server.baseUrl}")
    }

    companion object {
        private const val SOCKET_TIMEOUT = 60_000

        lateinit var instance: CatMusicApp
            private set
    }
}
