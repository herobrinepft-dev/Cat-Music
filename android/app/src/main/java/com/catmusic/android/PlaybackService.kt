package com.catmusic.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.os.IBinder
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.media.app.NotificationCompat.MediaStyle
import okhttp3.Request
import org.json.JSONObject

/**
 * Service de premier plan qui garde le processus en vie pendant la lecture et
 * affiche la notification multimedia (ecran verrouille, casque Bluetooth...).
 *
 * Le son lui-meme est joue par l'element <audio> de la WebView : ce service ne
 * fait que refleter son etat et relayer les commandes vers JavaScript.
 */
class PlaybackService : Service() {

    private lateinit var session: MediaSessionCompat
    private var state = JSONObject()
    private var coverUrl = ""
    private var cover: Bitmap? = null
    private var foreground = false

    override fun onCreate() {
        super.onCreate()
        createChannel()
        session = MediaSessionCompat(this, "CatMusic").apply {
            setCallback(object : MediaSessionCompat.Callback() {
                override fun onPlay() = send("play")
                override fun onPause() = send("pause")
                override fun onSkipToNext() = send("next")
                override fun onSkipToPrevious() = send("previous")
                override fun onStop() = send("stop")
                override fun onSeekTo(pos: Long) {
                    CatMusicApp.instance.api.host?.evaluate(
                        "window.__catCommand && window.__catCommand('seek', ${pos / 1000.0})"
                    )
                }
            })
            setSessionActivity(openAppIntent())
            isActive = true
        }
    }

    private fun send(command: String) = CatMusicApp.instance.api.command(command)

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_UPDATE -> intent.getStringExtra(EXTRA_STATE)?.let {
                state = runCatching { JSONObject(it) }.getOrDefault(state)
            }
            ACTION_TOGGLE -> send("toggle")
            ACTION_NEXT -> send("next")
            ACTION_PREVIOUS -> send("previous")
            ACTION_STOP -> {
                send("pause")
                stopSelfCleanly()
                return START_NOT_STICKY
            }
        }
        refresh()
        return START_NOT_STICKY
    }

    private fun refresh() {
        val title = state.str("title")
        if (title.isBlank()) {
            stopSelfCleanly()
            return
        }
        val playing = state.bool("playing")
        val positionMs = (state.num("position") * 1000).toLong()
        val durationMs = (state.num("duration") * 1000).toLong()
        val speed = state.num("speed").takeIf { it > 0 } ?: 1.0

        session.setPlaybackState(
            PlaybackStateCompat.Builder()
                .setActions(
                    PlaybackStateCompat.ACTION_PLAY or PlaybackStateCompat.ACTION_PAUSE or
                        PlaybackStateCompat.ACTION_PLAY_PAUSE or PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
                        PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or PlaybackStateCompat.ACTION_STOP or
                        PlaybackStateCompat.ACTION_SEEK_TO
                )
                .setState(
                    if (playing) PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED,
                    positionMs, if (playing) speed.toFloat() else 0f
                )
                .build()
        )

        val wanted = state.str("cover")
        if (wanted != coverUrl) {
            coverUrl = wanted
            cover = null
            if (wanted.isNotBlank()) loadCover(wanted)
        }
        session.setMetadata(
            MediaMetadataCompat.Builder()
                .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
                .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, state.str("artist"))
                .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, state.str("album"))
                .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, durationMs)
                .apply { cover?.let { putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, it) } }
                .build()
        )

        val notification = buildNotification(title, playing)
        if (!foreground) {
            try {
                ServiceCompat.startForeground(
                    this, NOTIFICATION_ID, notification,
                    if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0
                )
                foreground = true
            } catch (exc: Exception) {
                // Android refuse parfois le premier plan (application en arriere-plan)
                logw("Premier plan refusé : ${exc.message}")
                getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification)
            }
        } else {
            getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification)
        }
    }

    private fun buildNotification(title: String, playing: Boolean): Notification {
        val toggleIcon = if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
        val toggleLabel = getString(if (playing) R.string.action_pause else R.string.action_play)
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(state.str("artist"))
            .setSubText(state.str("album").ifBlank { null })
            .setLargeIcon(cover)
            .setContentIntent(openAppIntent())
            .setDeleteIntent(actionIntent(ACTION_STOP))
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setOngoing(playing)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .addAction(android.R.drawable.ic_media_previous, getString(R.string.action_previous), actionIntent(ACTION_PREVIOUS))
            .addAction(toggleIcon, toggleLabel, actionIntent(ACTION_TOGGLE))
            .addAction(android.R.drawable.ic_media_next, getString(R.string.action_next), actionIntent(ACTION_NEXT))
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, getString(R.string.action_stop), actionIntent(ACTION_STOP))
            .setStyle(
                MediaStyle()
                    .setMediaSession(session.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2)
            )
            .build()
    }

    private fun loadCover(url: String) {
        Background.run {
            val bitmap = runCatching {
                Extractor.http.newCall(Request.Builder().url(url).build()).execute().use { response ->
                    if (!response.isSuccessful) null
                    else response.body?.byteStream()?.use { BitmapFactory.decodeStream(it) }
                }
            }.getOrNull() ?: return@run
            val scaled = if (bitmap.width > 512) Bitmap.createScaledBitmap(
                bitmap, 512, (512f * bitmap.height / bitmap.width).toInt(), true
            ) else bitmap
            ContextCompat.getMainExecutor(this).execute {
                if (coverUrl == url) {
                    cover = scaled
                    refresh()
                }
            }
        }
    }

    private fun openAppIntent(): PendingIntent = PendingIntent.getActivity(
        this, 0,
        Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    private fun actionIntent(action: String): PendingIntent = PendingIntent.getService(
        this, action.hashCode(),
        Intent(this, PlaybackService::class.java).setAction(action),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    private fun createChannel() {
        val manager = getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL_ID) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, getString(R.string.channel_playback), NotificationManager.IMPORTANCE_LOW)
                    .apply { setShowBadge(false) }
            )
        }
    }

    private fun stopSelfCleanly() {
        if (foreground) {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            foreground = false
        }
        stopSelf()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // Application balayee hors des recentes alors que rien ne joue : on s'arrete
        if (!state.bool("playing")) stopSelfCleanly()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        session.isActive = false
        session.release()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val CHANNEL_ID = "playback"
        private const val NOTIFICATION_ID = 7
        private const val ACTION_UPDATE = "com.catmusic.android.UPDATE"
        private const val ACTION_TOGGLE = "com.catmusic.android.TOGGLE"
        private const val ACTION_NEXT = "com.catmusic.android.NEXT"
        private const val ACTION_PREVIOUS = "com.catmusic.android.PREVIOUS"
        private const val ACTION_STOP = "com.catmusic.android.STOP"
        private const val EXTRA_STATE = "state"

        @Volatile private var lastPlaying = false

        /** Etat recu de JavaScript : demarre ou met a jour le service. */
        fun update(context: Context, state: JSONObject) {
            val hasTrack = state.str("title").isNotBlank()
            val intent = Intent(context, PlaybackService::class.java)
                .setAction(ACTION_UPDATE)
                .putExtra(EXTRA_STATE, state.toString())
            try {
                // Un service de premier plan ne peut demarrer que pendant la lecture
                if (state.bool("playing")) ContextCompat.startForegroundService(context, intent)
                else if (hasTrack || lastPlaying) context.startService(intent)
            } catch (exc: Exception) {
                logw("Notification de lecture indisponible : ${exc.message}")
            }
            lastPlaying = state.bool("playing")
        }
    }
}
