"""Pont Python <-> JavaScript expose a pywebview (window.pywebview.api).

Toutes les methodes publiques renvoient {ok, data, error, code} grace au
decorateur api_safe : aucune exception ne traverse le pont.
"""
from __future__ import annotations

import json
import os
import random
import sys
import time
import urllib.parse
import webbrowser
from pathlib import Path

from . import __version__
from .config import (
    APP_NAME,
    AUDIO_EXTENSIONS,
    DATA_DIR,
    DEFAULT_SETTINGS,
    DOWNLOAD_DIR,
    LOG_PATH,
    ffmpeg_path,
    has_ffmpeg,
)
from . import effects as fx
from .database import Database
from .lyrics import LyricsProvider
from .player import QueuePlayer
from .sources import MusicSource
from .spotify import Matcher, SpotifyClient, is_spotify_link, parse_link
from .video import VideoQueue, VideoSource
from .utils import CatMusicError, api_safe, fail, get_logger, ok, run_async

log = get_logger("api")

THEMES = [
    {"id": "midnight", "name": "Minuit", "accent": "#7c5cff", "swatch": ["#0b0b14", "#7c5cff"]},
    {"id": "nebula", "name": "Nébuleuse", "accent": "#ff5c8a", "swatch": ["#120b1c", "#ff5c8a"]},
    {"id": "forest", "name": "Forêt", "accent": "#2fd98b", "swatch": ["#07140f", "#2fd98b"]},
    {"id": "ember", "name": "Braise", "accent": "#ff8a3d", "swatch": ["#1a0f08", "#ff8a3d"]},
    {"id": "ocean", "name": "Océan", "accent": "#36c6ff", "swatch": ["#06121c", "#36c6ff"]},
    {"id": "paper", "name": "Papier (clair)", "accent": "#6b4bff", "swatch": ["#f6f5f9", "#6b4bff"]},
]

# Graines utilisees pour les recommandations quand l'historique est vide
SEED_MOODS = [
    ("Pour se concentrer", "lofi hip hop beats to study"),
    ("Hits du moment", "top hits 2026 musique"),
    ("Classiques pop", "greatest pop hits classics"),
    ("Chill électro", "chill electronic music mix"),
    ("Rock essentiel", "best rock songs of all time"),
    ("Jazz feutré", "smooth jazz relaxing"),
    ("Rap FR", "rap francais nouveautes"),
    ("Variété française", "chanson francaise classiques"),
]


class CatMusicAPI:
    """API applicative. `window` est injectee apres la creation de la fenetre."""

    def __init__(self) -> None:
        self._db = Database()
        if self._db.recovered_from:
            import threading

            from .utils import alert_user

            message = ("Votre bibliothèque Cat Music était endommagée : elle a été réparée "
                       "automatiquement et tout ce qui était lisible a été conservé.\n\n"
                       f"Une copie de l'ancienne version a été gardée :\n{self._db.recovered_from}")
            threading.Thread(target=alert_user, args=(message,), daemon=True).start()
        settings = self._db.get_settings()
        self._source = MusicSource(quality=settings.get("audio_quality", "best"))
        self._lyrics = LyricsProvider(self._db)
        self._player = QueuePlayer(self._db)
        self._video = VideoSource()
        self._videos = VideoQueue()
        self._spotify = SpotifyClient(on_auth=self._on_spotify_auth)
        self._matcher = Matcher(self._source, self._db)
        self._sp_job: dict | None = None
        self._sp_cancel = False
        self._window = None
        self._server = None
        self._downloads: dict[str, dict] = {}
        self._maximized = False
        self._fullscreen = False

    # Les attributs internes sont prefixes par « _ » a dessein : pywebview
    # parcourt dir(js_api) et descend recursivement dans tout attribut non
    # appelable, ce qui partait en recursion infinie sur l'objet fenetre.
    # Les noms prives sont ignores, seules les methodes d'API sont exposees.
    def _attach(self, window=None, server=None) -> None:
        """Relie l'API a la fenetre et au serveur (appel interne uniquement)."""
        if window is not None:
            self._window = window
        if server is not None:
            self._server = server

    # =================================================================== base
    def _base(self) -> str:
        return self._server.base_url if self._server else ""

    def _audio_url(self, track: dict) -> str:
        """URL locale a donner a l'element <audio>."""
        if not track:
            return ""
        if track.get("file_path"):
            return f"{self._base()}/local?id={urllib.parse.quote(track['id'])}"
        return f"{self._base()}/stream?id={urllib.parse.quote(track['id'])}"

    def _cover_url(self, cover: str) -> str:
        if not cover:
            return ""
        return f"{self._base()}/cover?url={urllib.parse.quote(cover, safe='')}"

    def _video_url(self, video: dict, hd: bool = False, height: int = 1080) -> str:
        """URL locale a donner a l'element <video>."""
        if not video or not video.get("id"):
            return ""
        ident = urllib.parse.quote(video["id"])
        if hd:
            return f"{self._base()}/videohd?id={ident}&height={int(height)}"
        return f"{self._base()}/video?id={ident}"

    def _decorate_video(self, video: dict | None, hd: bool = False) -> dict | None:
        """Ajoute les URLs utilisables par l'interface video."""
        if not video:
            return None
        out = dict(video)
        out["thumb_url"] = self._cover_url(video.get("thumbnail") or "")
        out["video_url"] = self._video_url(video, hd=hd)
        out["hd_url"] = self._video_url(video, hd=True)
        return out

    def _decorate_videos(self, videos: list[dict]) -> list[dict]:
        return [self._decorate_video(v) for v in videos if v]

    def _video_payload(self, state: dict | None = None, hd: bool = False) -> dict:
        state = dict(state or self._videos.state())
        state["queue"] = self._decorate_videos(state.get("queue") or [])
        state["current"] = self._decorate_video(state.get("current"), hd=hd)
        return state

    def _decorate(self, track: dict | None) -> dict | None:
        """Ajoute les URLs utilisables par l'interface."""
        if not track:
            return None
        out = dict(track)
        out["cover_url"] = self._cover_url(track.get("cover") or "")
        out["audio_url"] = self._audio_url(track)
        out["is_local"] = bool(track.get("file_path"))
        return out

    def _decorate_many(self, tracks: list[dict]) -> list[dict]:
        return [self._decorate(t) for t in tracks if t]

    def emit(self, event: str, payload=None) -> None:
        """Envoie un evenement a l'interface (notifications, progression...)."""
        if not self._window:
            return
        try:
            data = json.dumps({"event": event, "payload": payload}, ensure_ascii=False)
            self._window.evaluate_js(
                f"window.CatMusic && window.CatMusic.onPythonEvent({data})"
            )
        except Exception as exc:  # noqa: BLE001
            log.debug("Emission d'evenement impossible (%s) : %s", event, exc)

    def notify(self, message: str, kind: str = "info") -> None:
        self.emit("notification", {"message": message, "kind": kind})

    # ============================================================== demarrage
    @api_safe
    def bootstrap(self) -> dict:
        """Donnees necessaires au premier rendu de l'interface."""
        settings = self._db.get_settings()
        return ok({
            "app": {
                "name": APP_NAME,
                "version": __version__,
                "base_url": self._base(),
                "data_dir": str(DATA_DIR),
                "download_dir": str(DOWNLOAD_DIR),
                "log_path": str(LOG_PATH),
                "ffmpeg": has_ffmpeg(),
                "ffmpeg_path": ffmpeg_path() or "",
            },
            "settings": settings,
            "themes": THEMES,
            "player": self._player_payload(),
            "stats": self._db.stats(),
            "effects": {
                "catalogue": fx.catalogue(),
                "state": fx.sanitize(settings.get("effects")),
            },
            "window": {"maximized": self._maximized, "fullscreen": self._fullscreen},
            "video": {
                "state": self._video_payload(),
                "ffmpeg": has_ffmpeg(),
            },
        })

    @api_safe
    def get_settings(self) -> dict:
        return ok(self._db.get_settings())

    @api_safe
    def set_setting(self, key: str, value) -> dict:
        if key not in DEFAULT_SETTINGS:
            raise CatMusicError(f"Paramètre inconnu : {key}", "bad_setting")
        self._db.set_setting(key, value)
        if key == "audio_quality":
            self._source.set_quality(str(value))
        if key == "volume":
            self._player.set_volume(value)
        return ok(self._db.get_settings())

    @api_safe
    def reset_settings(self) -> dict:
        for key, value in DEFAULT_SETTINGS.items():
            self._db.set_setting(key, value)
        return ok(self._db.get_settings())

    # ================================================================ accueil
    @api_safe
    def get_home(self) -> dict:
        """Accueil : reprise d'ecoute, recent, top titres/artistes, playlists."""
        history = self._db.history(limit=18)
        stats = self._db.stats()
        return ok({
            "greeting": self._greeting(),
            "recent": self._decorate_many(history),
            "resume": self._decorate(history[0]) if history else None,
            "most_played": self._decorate_many(self._db.most_played(limit=12)),
            "favorites": self._decorate_many(self._db.favorites()[:12]),
            "playlists": self._playlists_decorated()[:8],
            "top_artists": [
                {**a, "cover_url": self._cover_url(a.get("cover") or "")}
                for a in self._db.top_artists(limit=8)
            ],
            "stats": stats,
            "has_data": bool(history or stats["tracks"]),
        })

    @staticmethod
    def _greeting() -> str:
        hour = time.localtime().tm_hour
        if hour < 6:
            return "Bonne nuit"
        if hour < 12:
            return "Bonjour"
        if hour < 18:
            return "Bon après-midi"
        return "Bonsoir"

    @api_safe
    def get_recommendations(self, limit: int = 12) -> dict:
        """Recommandations : basees sur les artistes ecoutes, sinon sur des ambiances."""
        artists = [a["artist"] for a in self._db.top_artists(limit=5) if a.get("artist")]
        sections: list[dict] = []
        try:
            if artists:
                known = {t["id"] for t in self._db.library(limit=500)}
                for artist in artists[:2]:
                    tracks = self._source.search(f"{artist} meilleurs titres", limit=limit)
                    fresh = [t for t in tracks if t["id"] not in known] or tracks
                    if fresh:
                        sections.append({
                            "title": f"Parce que vous écoutez {artist}",
                            "subtitle": "Recommandé pour vous",
                            "tracks": self._decorate_many(fresh[:limit]),
                        })
            missing = max(3 - len(sections), 1)
            for name, query in random.sample(SEED_MOODS, k=min(missing, len(SEED_MOODS))):
                tracks = self._source.search(query, limit=limit)
                if tracks:
                    sections.append({
                        "title": name,
                        "subtitle": "À découvrir",
                        "tracks": self._decorate_many(tracks[:limit]),
                    })
        except CatMusicError as exc:
            if not sections:
                return fail(exc.message, exc.code)
        return ok(sections)

    # =============================================================== recherche
    @api_safe
    def search(self, query: str, limit: int = 24, use_cache: bool = True) -> dict:
        query = (query or "").strip()
        if not query:
            return ok({"query": "", "tracks": [], "local": []})

        key = f"{query.lower()}|{limit}"
        tracks = self._db.get_cached_search(key) if use_cache else None
        if tracks is None:
            tracks = self._source.search(query, limit=limit)
            self._db.cache_search(key, tracks)

        local = self._db.library(limit=50, search=query)
        return ok({
            "query": query,
            "tracks": self._decorate_many(tracks),
            "local": self._decorate_many(local),
        })

    @api_safe
    def search_artist(self, artist: str, limit: int = 20) -> dict:
        tracks = self._source.search_artist(artist, limit=limit)
        return ok({"artist": artist, "tracks": self._decorate_many(tracks)})

    # ============================================================ bibliotheque
    @api_safe
    def get_library(self, search: str = "", limit: int = 500, offset: int = 0) -> dict:
        tracks = self._db.library(limit=limit, offset=offset, search=search)
        return ok({"tracks": self._decorate_many(tracks), "stats": self._db.stats()})

    @api_safe
    def get_favorites(self) -> dict:
        return ok(self._decorate_many(self._db.favorites()))

    @api_safe
    def get_history(self, limit: int = 120) -> dict:
        return ok(self._decorate_many(self._db.history(limit=limit)))

    @api_safe
    def clear_history(self) -> dict:
        self._db.clear_history()
        self.notify("Historique effacé", "info")
        return ok(True)

    @api_safe
    def toggle_favorite(self, track) -> dict:
        if isinstance(track, dict):
            track_id = self._db.upsert_track(track)
        else:
            track_id = str(track)
        is_fav = self._db.toggle_favorite(track_id)
        return ok({"track_id": track_id, "favorite": is_fav})

    @api_safe
    def save_track(self, track: dict) -> dict:
        """Ajoute une piste a la bibliotheque locale."""
        track_id = self._db.upsert_track(track)
        self.notify("Ajouté à la bibliothèque", "success")
        return ok(self._decorate(self._db.get_track(track_id)))

    @api_safe
    def delete_track(self, track_id: str, delete_file: bool = False) -> dict:
        track = self._db.get_track(track_id)
        if not track:
            raise CatMusicError("Piste introuvable", "not_found")
        if delete_file and track.get("file_path"):
            path = Path(track["file_path"])
            try:
                if path.exists() and DOWNLOAD_DIR.resolve() in path.resolve().parents:
                    path.unlink()
            except OSError as exc:
                log.warning("Suppression du fichier impossible : %s", exc)
        self._db.delete_track(track_id)
        return ok(True)

    # ================================================================ playlists
    def _playlists_decorated(self) -> list[dict]:
        out = []
        for playlist in self._db.playlists():
            item = dict(playlist)
            item["cover_url"] = self._cover_url(playlist.get("cover") or "")
            out.append(item)
        return out

    @api_safe
    def get_playlists(self) -> dict:
        return ok(self._playlists_decorated())

    @api_safe
    def get_playlist(self, playlist_id) -> dict:
        playlist = self._db.get_playlist(int(playlist_id))
        playlist["tracks"] = self._decorate_many(playlist["tracks"])
        playlist["cover_url"] = self._cover_url(playlist.get("cover") or "")
        playlist["spotify"] = self._db.spotify_link(int(playlist_id))
        return ok(playlist)

    @api_safe
    def create_playlist(self, name: str, description: str = "") -> dict:
        playlist = self._db.create_playlist(name, description)
        self.notify(f"Playlist « {playlist['name']} » créée", "success")
        return ok(playlist)

    @api_safe
    def update_playlist(self, playlist_id, name=None, description=None) -> dict:
        fields = {}
        if name is not None:
            fields["name"] = name
        if description is not None:
            fields["description"] = description
        playlist = self._db.update_playlist(int(playlist_id), **fields)
        self.notify("Playlist mise à jour", "success")
        return ok(playlist)

    @api_safe
    def delete_playlist(self, playlist_id) -> dict:
        self._db.delete_playlist(int(playlist_id))
        self.notify("Playlist supprimée", "info")
        return ok(True)

    @api_safe
    def add_to_playlist(self, playlist_id, track: dict) -> dict:
        playlist = self._db.add_to_playlist(int(playlist_id), track)
        self.notify(f"Ajoute a « {playlist['name']} »", "success")
        playlist["tracks"] = self._decorate_many(playlist["tracks"])
        return ok(playlist)

    @api_safe
    def add_many_to_playlist(self, playlist_id, tracks: list) -> dict:
        added, skipped = 0, 0
        for track in tracks or []:
            try:
                self._db.add_to_playlist(int(playlist_id), track)
                added += 1
            except CatMusicError:
                skipped += 1
        playlist = self._db.get_playlist(int(playlist_id))
        playlist["tracks"] = self._decorate_many(playlist["tracks"])
        suffix = f", {skipped} doublon(s) ignoré(s)" if skipped else ""
        self.notify(f"{added} piste(s) ajoutée(s){suffix}", "success" if added else "info")
        return ok(playlist)

    @api_safe
    def remove_from_playlist(self, playlist_id, track_id: str) -> dict:
        playlist = self._db.remove_from_playlist(int(playlist_id), track_id)
        playlist["tracks"] = self._decorate_many(playlist["tracks"])
        return ok(playlist)

    @api_safe
    def reorder_playlist(self, playlist_id, track_ids: list) -> dict:
        playlist = self._db.reorder_playlist(int(playlist_id), track_ids or [])
        playlist["tracks"] = self._decorate_many(playlist["tracks"])
        return ok(playlist)

    @api_safe
    def playlist_from_queue(self, name: str) -> dict:
        state = self._player.state()
        if not state["queue"]:
            raise CatMusicError("La file d'attente est vide", "empty")
        playlist = self._db.create_playlist(name)
        for track in state["queue"]:
            try:
                self._db.add_to_playlist(playlist["id"], track)
            except CatMusicError:
                continue
        self.notify(f"Playlist « {name} » créée depuis la file", "success")
        return ok(self._db.get_playlist(playlist["id"]))

    # ================================================================= Spotify
    def _on_spotify_auth(self, success: bool, message: str) -> None:
        self.emit("spotify_auth", {"ok": success, "message": message})
        self.notify(message, "success" if success else "error")

    def _spotify_links(self) -> list[dict]:
        out = []
        for link in self._db.spotify_links():
            try:
                playlist = self._db.get_playlist(link["playlist_id"])
            except CatMusicError:
                continue
            item = dict(link)
            item["playlist_name"] = playlist["name"]
            item["count"] = playlist["count"]
            item["cover_url"] = self._cover_url(playlist.get("cover") or "")
            out.append(item)
        return out

    @api_safe
    def spotify_status(self) -> dict:
        status = self._spotify.status()
        if status.get("user"):
            status["user"] = dict(status["user"])
            status["user"]["image_url"] = self._cover_url(status["user"].get("image") or "")
        status["links"] = self._spotify_links()
        status["job"] = self._sp_job
        return ok(status)

    @api_safe
    def spotify_set_client_id(self, client_id: str) -> dict:
        self._spotify.set_client_id(client_id)
        return self.spotify_status()

    @api_safe
    def spotify_login(self) -> dict:
        """Ouvre la page d'autorisation Spotify dans le navigateur."""
        url = self._spotify.begin_login()
        try:
            webbrowser.open(url)
        except Exception as exc:  # noqa: BLE001
            log.warning("Ouverture du navigateur impossible : %s", exc)
        return ok({"url": url})

    @api_safe
    def spotify_cancel_login(self) -> dict:
        self._spotify.cancel_login()
        return ok(True)

    @api_safe
    def spotify_logout(self) -> dict:
        self._spotify.logout()
        self.notify("Compte Spotify déconnecté", "info")
        return self.spotify_status()

    @api_safe
    def spotify_playlists(self) -> dict:
        """Playlists du compte connecte (plus les titres likes en tete)."""
        playlists = self._spotify.my_playlists()
        liked = {
            "id": "liked", "name": "Titres likés", "owner": "Vous", "owned": True,
            "description": "Les titres enregistrés dans votre bibliothèque Spotify",
            "count": self._spotify.saved_count(), "cover": "", "liked": True,
            "url": "https://open.spotify.com/collection/tracks",
        }
        out = []
        for item in [liked, *playlists]:
            source = "liked" if item["id"] == "liked" else f"playlist:{item['id']}"
            link = self._db.spotify_link_by_source(source)
            if link:
                try:
                    self._db.get_playlist(link["playlist_id"])
                except CatMusicError:
                    link = None
            item = dict(item)
            item["linked_playlist"] = link["playlist_id"] if link else None
            item["cover_url"] = self._cover_url(item.get("cover") or "")
            out.append(item)
        return ok(out)

    @api_safe
    def spotify_import(self, target: str) -> dict:
        """Importe « liked », un identifiant de playlist ou un lien Spotify."""
        return ok({"job": self._start_spotify_import(target)})

    @api_safe
    def spotify_sync(self, playlist_id) -> dict:
        link = self._db.spotify_link(int(playlist_id))
        if not link:
            raise CatMusicError("Cette playlist n'est pas liée à Spotify", "not_linked")
        source = link["source"]
        target = "liked" if source == "liked" else f"spotify:{source}"
        return ok({"job": self._start_spotify_import(target)})

    @api_safe
    def spotify_cancel(self) -> dict:
        self._sp_cancel = True
        return ok(True)

    def _fetch_spotify(self, target: str) -> dict:
        """Liste des titres a importer : {source, name, url, cover, tracks}."""
        target = (target or "").strip()
        if target == "liked":
            return {
                "source": "liked", "name": "Titres likés (Spotify)",
                "url": "https://open.spotify.com/collection/tracks", "cover": "",
                "tracks": self._spotify.saved_tracks(), "truncated": False,
            }
        parsed = parse_link(target)
        if not parsed:
            raise CatMusicError("Lien Spotify non reconnu (playlist, album ou titre attendu).",
                                "bad_url")
        kind, item_id = parsed
        url = f"https://open.spotify.com/{kind}/{item_id}"

        # Playlist et compte connecte : l'API donne la liste complete, mais
        # seulement pour les playlists dont on est proprietaire ou collaborateur.
        if kind == "playlist" and self._spotify.connected:
            try:
                tracks = self._spotify.playlist_tracks(item_id)
                if tracks:
                    meta = {}
                    try:
                        meta = self._spotify.get(f"/playlists/{item_id}",
                                                 {"fields": "name,images"})
                    except CatMusicError:
                        pass
                    images = meta.get("images") or []
                    return {
                        "source": f"playlist:{item_id}",
                        "name": meta.get("name") or "Playlist Spotify", "url": url,
                        "cover": images[0]["url"] if images else "",
                        "tracks": tracks, "truncated": False,
                    }
            except CatMusicError as exc:
                if exc.code in ("expired", "network"):
                    raise
                log.info("API Spotify indisponible pour %s (%s) : page publique", item_id, exc)

        public = self._spotify.public(kind, item_id)
        return {
            "source": f"{kind}:{item_id}", "name": public["name"], "url": url,
            "cover": public["cover"], "tracks": public["tracks"],
            "truncated": public["truncated"],
        }

    def _start_spotify_import(self, target: str) -> dict:
        if self._sp_job and self._sp_job.get("status") == "running":
            raise CatMusicError("Un import Spotify est déjà en cours", "busy")
        job = {
            "id": f"sp{int(time.time() * 1000)}", "status": "running", "stage": "fetch",
            "name": "", "done": 0, "total": 0, "matched": 0, "current": "",
            "playlist_id": None,
        }
        self._sp_job = job
        self._sp_cancel = False

        def progress() -> None:
            self.emit("spotify_progress", dict(job))

        def worker() -> None:
            try:
                data = self._fetch_spotify(target)
                tracks = data["tracks"]
                if not tracks:
                    raise CatMusicError("Aucun titre à importer dans ce contenu Spotify", "empty")
                job.update(stage="match", name=data["name"], total=len(tracks))

                link = self._db.spotify_link_by_source(data["source"])
                playlist_id = None
                if link:
                    try:
                        playlist_id = self._db.get_playlist(link["playlist_id"])["id"]
                    except CatMusicError:
                        playlist_id = None
                fresh = playlist_id is None
                if fresh:
                    playlist_id = self._db.create_playlist(
                        data["name"], "Importée depuis Spotify", data.get("cover") or ""
                    )["id"]
                elif data.get("cover"):
                    self._db.update_playlist(playlist_id, cover=data["cover"])
                job["playlist_id"] = playlist_id
                progress()
                self.emit("playlists_changed", {})

                found: list[str] = []
                missing: list[dict] = []
                last_flush = [time.time()]

                def on_result(index: int, sp: dict, track: dict | None) -> bool:
                    if track:
                        found.append(track["id"])
                    else:
                        missing.append({"title": sp["title"], "artist": sp.get("artist", "")})
                    job.update(done=index + 1, matched=len(found),
                               current=f"{sp.get('artist', '')} — {sp['title']}")
                    progress()
                    # Une nouvelle playlist se remplit sous les yeux de l'utilisateur
                    if fresh and time.time() - last_flush[0] > 2:
                        self._db.set_playlist_tracks(playlist_id, found)
                        last_flush[0] = time.time()
                    return not self._sp_cancel

                self._matcher.match_many(tracks, on_result)
                cancelled = self._sp_cancel
                if found or fresh:
                    self._db.set_playlist_tracks(playlist_id, found)
                self._db.save_spotify_link(playlist_id, data["source"], data["name"],
                                           data["url"], len(tracks), missing)
                job.update(status="cancelled" if cancelled else "done", stage="done")
                self.emit("spotify_done", {**job, "missing": missing,
                                           "truncated": data.get("truncated", False)})
                note = f" ({len(missing)} introuvable(s))" if missing else ""
                verb = "Import interrompu" if cancelled else ("Playlist importée" if fresh
                                                              else "Playlist synchronisée")
                self.notify(f"{verb} : « {data['name']} », {len(found)} titre(s){note}",
                            "warning" if cancelled else "success")
                if data.get("truncated"):
                    self.notify("Page publique Spotify : seuls les 100 premiers titres sont "
                                "lisibles. Connectez votre compte pour vos propres playlists.",
                                "warning")
            except CatMusicError as exc:
                job.update(status="error", stage="done", error=exc.message)
                self.emit("spotify_done", dict(job))
                self.notify(exc.message, "error")
            except Exception as exc:  # noqa: BLE001
                log.exception("Import Spotify en echec")
                job.update(status="error", stage="done", error=str(exc))
                self.emit("spotify_done", dict(job))
                self.notify(f"Import Spotify impossible : {exc}", "error")
            finally:
                self.emit("playlists_changed", {})

        run_async(worker)
        return dict(job)

    # =================================================================== lecture
    def _prefetch_next(self) -> None:
        """Resout a l'avance le flux de la piste suivante.

        La resolution yt-dlp prend quelques secondes : en la faisant pendant
        la lecture en cours, le passage a la piste suivante est immediat.
        """
        try:
            order, cursor = self._player.order, self._player.cursor
            if cursor < 0 or cursor + 1 >= len(order):
                return
            nxt = self._player.queue[order[cursor + 1]]
        except (IndexError, TypeError):
            return
        if not nxt or nxt.get("file_path") or not str(nxt.get("id", "")).startswith("yt:"):
            return
        video_id = nxt["id"].split(":", 1)[-1]

        def worker() -> None:
            try:
                self._source.resolve_stream(video_id)
                log.debug("Flux preresolu : %s", nxt.get("title"))
            except CatMusicError:
                pass  # la piste suivante sera retentee au moment voulu

        run_async(worker)

    def _player_payload(self) -> dict:
        state = self._player.state()
        state["current"] = self._decorate(state["current"])
        state["queue"] = self._decorate_many(state["queue"])
        return state

    @api_safe
    def get_player_state(self) -> dict:
        return ok(self._player_payload())

    @api_safe
    def play(self, tracks, start: int = 0, context: dict = None) -> dict:
        """Lance la lecture d'une piste ou d'une liste de pistes."""
        if isinstance(tracks, dict):
            tracks = [tracks]
        tracks = [t for t in (tracks or []) if t]
        if not tracks:
            raise CatMusicError("Aucune piste à lire", "empty")
        current = self._player.set_queue(tracks, start=start, context=context or {})
        if not current:
            raise CatMusicError("Impossible de démarrer la lecture", "empty")
        self._db.upsert_track(current)
        self._player.position = 0.0
        self._player.mark_started()
        self._prefetch_next()
        return ok(self._player_payload())

    @api_safe
    def play_playlist(self, playlist_id, start: int = 0, shuffle: bool = False) -> dict:
        playlist = self._db.get_playlist(int(playlist_id))
        if not playlist["tracks"]:
            raise CatMusicError("Cette playlist est vide", "empty")
        if shuffle:
            self._player.set_shuffle(True)
        self._player.set_queue(
            playlist["tracks"], start=start,
            context={"type": "playlist", "id": playlist["id"], "name": playlist["name"]},
        )
        self._player.position = 0.0
        self._player.mark_started()
        self._prefetch_next()
        return ok(self._player_payload())

    @api_safe
    def next_track(self, manual: bool = True) -> dict:
        self._player.mark_finished()
        track = self._player.next(manual=manual)
        if not track:
            self._player.playing = False
            return ok({**self._player_payload(), "ended": True})
        self._db.upsert_track(track)
        self._player.position = 0.0
        self._player.mark_started()
        self._prefetch_next()
        return ok(self._player_payload())

    @api_safe
    def previous_track(self) -> dict:
        track = self._player.previous()
        if not track:
            return ok(self._player_payload())
        self._player.position = 0.0
        self._player.mark_started()
        self._prefetch_next()
        return ok(self._player_payload())

    @api_safe
    def jump_to(self, order_pos) -> dict:
        self._player.mark_finished()
        track = self._player.jump(int(order_pos))
        if not track:
            raise CatMusicError("Position invalide dans la file", "bad_index")
        self._db.upsert_track(track)
        self._player.position = 0.0
        self._player.mark_started()
        self._prefetch_next()
        return ok(self._player_payload())

    @api_safe
    def enqueue(self, tracks, next_up: bool = False) -> dict:
        if isinstance(tracks, dict):
            tracks = [tracks]
        clean = [t for t in (tracks or []) if t]
        added = self._player.enqueue(clean, next_up=bool(next_up))
        for track in clean:
            try:
                self._db.upsert_track(track)
            except CatMusicError:
                continue
        self.notify(f"{added} piste(s) ajoutée(s) à la file", "success")
        return ok(self._player_payload())

    @api_safe
    def remove_from_queue(self, order_pos) -> dict:
        order_pos = int(order_pos)
        if not (0 <= order_pos < len(self._player.order)):
            raise CatMusicError("Position invalide", "bad_index")
        self._player.remove_at(self._player.order[order_pos])
        return ok(self._player_payload())

    @api_safe
    def move_in_queue(self, from_pos, to_pos) -> dict:
        self._player.move(int(from_pos), int(to_pos))
        return ok(self._player_payload())

    @api_safe
    def clear_queue(self) -> dict:
        self._player.clear()
        return ok(self._player_payload())

    @api_safe
    def set_playing(self, playing: bool) -> dict:
        self._player.playing = bool(playing)
        if playing:
            self._player.mark_started()
        return ok({"playing": self._player.playing})

    @api_safe
    def report_progress(self, position: float, finished: bool = False) -> dict:
        """L'interface remonte la position courante (paroles, historique)."""
        try:
            self._player.position = max(0.0, float(position or 0))
        except (TypeError, ValueError):
            pass
        if finished:
            self._player.mark_finished()
        return ok({"position": self._player.position})

    @api_safe
    def toggle_shuffle(self) -> dict:
        enabled = self._player.set_shuffle(not self._player.shuffle)
        return ok({"shuffle": enabled, "player": self._player_payload()})

    @api_safe
    def toggle_repeat(self) -> dict:
        return ok({"repeat": self._player.cycle_repeat()})

    @api_safe
    def set_volume(self, volume) -> dict:
        return ok({"volume": self._player.set_volume(volume)})

    @api_safe
    def get_stream_info(self, track_id: str) -> dict:
        """Diagnostic : informations sur le flux resolu."""
        if str(track_id).startswith("local:"):
            track = self._db.get_track(track_id)
            if not track:
                raise CatMusicError("Piste locale introuvable", "not_found")
            return ok({"local": True, "path": track["file_path"],
                       "audio_url": self._audio_url(track)})
        stream = self._source.resolve_stream(str(track_id).split(":", 1)[-1])
        return ok({
            "local": False, "ext": stream["ext"], "mime": stream["mime"],
            "abr": stream["abr"], "filesize": stream["filesize"],
            "duration": stream["duration"],
        })

    # ==================================================================== paroles
    @api_safe
    def get_lyrics(self, track: dict, refresh: bool = False) -> dict:
        if not track:
            raise CatMusicError("Aucune piste en cours", "empty")
        result = self._lyrics.fetch(
            artist=track.get("artist") or "",
            title=track.get("title") or "",
            album=track.get("album") or "",
            duration=float(track.get("duration") or 0),
            track_id=track.get("id") or "",
            use_cache=not refresh,
        )
        return ok(result)

    @api_safe
    def search_lyrics(self, query: str) -> dict:
        return ok(self._lyrics.search(query))

    @api_safe
    def pick_lyrics(self, lyrics_id, track_id: str = "") -> dict:
        return ok(self._lyrics.by_id(int(lyrics_id), track_id=track_id))

    # ================================================= fichiers locaux / import
    @api_safe
    def pick_files(self) -> dict:
        """Ouvre le selecteur de fichiers audio et importe la selection."""
        if not self._window:
            raise CatMusicError("Fenêtre indisponible", "no_window")
        import webview

        selection = self._window.create_file_dialog(
            webview.OPEN_DIALOG,
            allow_multiple=True,
            file_types=(
                "Fichiers audio (*.mp3;*.m4a;*.flac;*.wav;*.ogg;*.opus;*.aac;*.wma)",
                "Tous les fichiers (*.*)",
            ),
        )
        if not selection:
            return ok({"imported": [], "errors": [], "cancelled": True})
        return ok(self._import_paths(list(selection)))

    @api_safe
    def pick_folder(self) -> dict:
        """Ouvre le selecteur de dossier et importe tous les fichiers audio."""
        if not self._window:
            raise CatMusicError("Fenêtre indisponible", "no_window")
        import webview

        selection = self._window.create_file_dialog(webview.FOLDER_DIALOG)
        if not selection:
            return ok({"imported": [], "errors": [], "cancelled": True})
        folder = selection[0] if isinstance(selection, (list, tuple)) else selection
        tracks = self._source.scan_folder(folder)
        imported = []
        for track in tracks:
            self._db.upsert_track(track)
            imported.append(self._decorate(track))
        self.notify(f"{len(imported)} fichier(s) importé(s)", "success")
        return ok({"imported": imported, "errors": [], "folder": str(folder)})

    def _import_paths(self, paths: list) -> dict:
        imported, errors = [], []
        for raw in paths:
            try:
                track = self._source.local_track(raw)
                self._db.upsert_track(track)
                imported.append(self._decorate(track))
            except CatMusicError as exc:
                errors.append({"path": str(raw), "error": exc.message})
            except Exception as exc:  # noqa: BLE001
                errors.append({"path": str(raw), "error": str(exc)})
        if imported:
            self.notify(f"{len(imported)} fichier(s) importé(s)", "success")
        if errors:
            self.notify(f"{len(errors)} fichier(s) ignoré(s)", "warning")
        return {"imported": imported, "errors": errors}

    @api_safe
    def import_paths(self, paths: list) -> dict:
        """Importe des chemins (glisser-deposer depuis l'interface)."""
        return ok(self._import_paths(paths or []))

    @api_safe
    def import_url(self, url: str) -> dict:
        """Importe une URL (piste ou playlist) dans la bibliotheque."""
        if is_spotify_link(url):
            # Les liens Spotify passent par l'import dedie (correspondance YouTube)
            return ok({"spotify_job": self._start_spotify_import(url)})
        tracks = self._source.import_url(url)
        for track in tracks:
            self._db.upsert_track(track)
        self.notify(f"{len(tracks)} piste(s) importée(s)", "success")
        return ok(self._decorate_many(tracks))

    @api_safe
    def rescan_local(self) -> dict:
        """Verifie que les fichiers locaux existent toujours."""
        locals_ = self._db.local_tracks()
        missing = [
            self._decorate(t) for t in locals_ if not Path(t["file_path"]).exists()
        ]
        return ok({"missing": missing, "checked": len(locals_)})

    # ============================================================ telechargement
    @api_safe
    def download_track(self, track: dict) -> dict:
        """Telecharge une piste en arriere-plan (audio seul)."""
        if not track or not track.get("id"):
            raise CatMusicError("Piste invalide", "bad_track")
        if track.get("file_path"):
            raise CatMusicError("Cette piste est déjà disponible hors connexion", "already")
        if not has_ffmpeg():
            self.notify("FFmpeg introuvable : le fichier ne sera pas converti.", "warning")

        track_id = track["id"]
        video_id = track_id.split(":", 1)[-1]
        if self._downloads.get(track_id, {}).get("status") == "downloading":
            raise CatMusicError("Téléchargement déjà en cours", "busy")
        self._downloads[track_id] = {"status": "downloading", "percent": 0}
        audio_format = self._db.get_settings().get("download_format", "m4a")

        def worker() -> None:
            def progress(data: dict) -> None:
                self._downloads[track_id] = {
                    "status": "downloading", "percent": data.get("percent", 0)
                }
                self.emit("download_progress", {"track_id": track_id, **data})

            try:
                result = self._source.download(video_id, audio_format, on_progress=progress)
                merged = {**track, **{k: v for k, v in result.items() if v}}
                merged["id"] = track_id
                self._db.upsert_track(merged)
                self._downloads[track_id] = {"status": "done", "percent": 100}
                self.emit("download_done", {
                    "track_id": track_id,
                    "track": self._decorate(self._db.get_track(track_id)),
                })
                self.notify(
                    f"« {merged.get('title')} » disponible hors connexion", "success"
                )
            except CatMusicError as exc:
                self._downloads[track_id] = {"status": "error", "error": exc.message}
                self.emit("download_error", {"track_id": track_id, "error": exc.message})
                self.notify(f"Téléchargement échoué : {exc.message}", "error")
            except Exception as exc:  # noqa: BLE001
                self._downloads[track_id] = {"status": "error", "error": str(exc)}
                self.emit("download_error", {"track_id": track_id, "error": str(exc)})
                self.notify(f"Téléchargement échoué : {exc}", "error")

        run_async(worker)
        return ok({"track_id": track_id, "status": "downloading"})

    @api_safe
    def get_downloads(self) -> dict:
        return ok({
            "jobs": self._downloads,
            "tracks": self._decorate_many(self._db.local_tracks()),
            "folder": str(DOWNLOAD_DIR),
        })

    # ======================================================================= divers
    @api_safe
    def open_folder(self, which: str = "data") -> dict:
        path = str(DOWNLOAD_DIR if which == "downloads" else DATA_DIR)
        try:
            if os.name == "nt":
                os.startfile(path)  # noqa: S606
            elif sys.platform == "darwin":
                os.system(f'open "{path}"')  # noqa: S605
            else:
                os.system(f'xdg-open "{path}"')  # noqa: S605
        except Exception as exc:  # noqa: BLE001
            raise CatMusicError(f"Ouverture impossible : {exc}", "os") from exc
        return ok(path)

    @api_safe
    def open_external(self, url: str) -> dict:
        """Ouvre une adresse web dans le navigateur du systeme.

        Reserve aux liens http(s) : c'est une action volontaire de
        l'utilisateur (voir la page d'origine d'un clip, par exemple).
        """
        address = str(url or "").strip()
        if not address.startswith(("http://", "https://")):
            raise CatMusicError("Adresse invalide", "bad_url")
        try:
            webbrowser.open(address)
        except Exception as exc:  # noqa: BLE001
            raise CatMusicError(f"Ouverture impossible : {exc}", "os") from exc
        return ok(address)

    @api_safe
    def get_diagnostics(self) -> dict:
        """Etat de l'environnement, affiche dans les parametres."""
        return ok({
            "python": sys.version.split()[0],
            "platform": sys.platform,
            "ffmpeg": has_ffmpeg(),
            "ffmpeg_path": ffmpeg_path() or "Introuvable",
            "server": self._base(),
            "data_dir": str(DATA_DIR),
            "download_dir": str(DOWNLOAD_DIR),
            "log_path": str(LOG_PATH),
            "db_path": self._db.path,
            "formats": sorted(AUDIO_EXTENSIONS),
            "stats": self._db.stats(),
        })

    # ============================================================ fenetre
    @api_safe
    def window_minimize(self) -> dict:
        """Reduit la fenetre dans la barre des taches."""
        if not self._window:
            raise CatMusicError("Fenêtre indisponible", "no_window")
        self._window.minimize()
        return ok({"minimized": True})

    @api_safe
    def window_toggle_maximize(self) -> dict:
        """Agrandit la fenetre ou lui rend sa taille precedente."""
        if not self._window:
            raise CatMusicError("Fenêtre indisponible", "no_window")
        if self._maximized:
            self._window.restore()
            self._maximized = False
        else:
            self._window.maximize()
            self._maximized = True
        self._db.set_setting("window_maximized", "1" if self._maximized else "0")
        return ok({"maximized": self._maximized})

    @api_safe
    def window_toggle_fullscreen(self) -> dict:
        """Bascule en plein ecran."""
        if not self._window:
            raise CatMusicError("Fenêtre indisponible", "no_window")
        self._window.toggle_fullscreen()
        self._fullscreen = not self._fullscreen
        return ok({"fullscreen": self._fullscreen})

    @api_safe
    def window_close(self) -> dict:
        """Ferme proprement l'application."""
        if not self._window:
            raise CatMusicError("Fenêtre indisponible", "no_window")
        try:
            self._player.mark_finished()
        except Exception:  # noqa: BLE001
            pass
        self._window.destroy()
        return ok(True)

    @api_safe
    def window_state(self) -> dict:
        return ok({"maximized": self._maximized, "fullscreen": self._fullscreen})

    # ====================================================== effets audio
    @api_safe
    def get_effects(self) -> dict:
        """Catalogue des effets et etat enregistre."""
        settings = self._db.get_settings()
        return ok({
            "catalogue": fx.catalogue(),
            "state": fx.sanitize(settings.get("effects")),
        })

    @api_safe
    def set_effects(self, state: dict) -> dict:
        """Enregistre l'etat des effets (valide et borne cote Python)."""
        clean = fx.sanitize(state)
        self._db.set_setting("effects", json.dumps(clean, ensure_ascii=False))
        return ok({
            "state": clean,
            "active": fx.active_summary(clean),
            "speed": fx.speed_factor(clean),
        })

    @api_safe
    def apply_effect_preset(self, preset_id: str) -> dict:
        """Applique un prereglage complet."""
        state = fx.preset_state(str(preset_id))
        self._db.set_setting("effects", json.dumps(state, ensure_ascii=False))
        preset = next((p for p in fx.PRESETS if p["id"] == preset_id), None)
        if preset and preset_id != "normal":
            self.notify(f"Préréglage « {preset['name']} » appliqué", "success")
        return ok({
            "state": state,
            "active": fx.active_summary(state),
            "speed": fx.speed_factor(state),
        })

    @api_safe
    def reset_effects(self) -> dict:
        """Desactive tous les effets."""
        state = fx.default_state()
        self._db.set_setting("effects", json.dumps(state, ensure_ascii=False))
        self.notify("Tous les effets ont été réinitialisés", "info")
        return ok({"state": state, "active": [], "speed": 1.0})

    @api_safe
    def preview_effects_chain(self, state: dict = None) -> dict:
        """Chaine FFmpeg correspondant a l'etat (diagnostic et export)."""
        if state is None:
            state = self._db.get_settings().get("effects")
        clean = fx.sanitize(state)
        return ok({
            "chain": fx.ffmpeg_filter_chain(clean),
            "active": fx.active_summary(clean),
            "speed": fx.speed_factor(clean),
        })

    @api_safe
    def export_with_effects(self, track: dict, state: dict = None) -> dict:
        """Grave les effets dans un fichier audio, avec les filtres FFmpeg.

        Le traitement temps reel reste non destructif : cette methode cree
        une copie supplementaire, elle ne modifie jamais l'original.
        """
        if not has_ffmpeg():
            raise CatMusicError(
                "FFmpeg est requis pour exporter un fichier avec effets.", "no_ffmpeg"
            )
        if not track or not track.get("id"):
            raise CatMusicError("Piste invalide", "bad_track")
        if state is None:
            state = self._db.get_settings().get("effects")
        clean = fx.sanitize(state)
        chain = fx.ffmpeg_filter_chain(clean)
        if not chain:
            raise CatMusicError("Aucun effet actif à exporter", "no_effects")

        track_id = track["id"]
        source_track = self._db.get_track(track_id) or track
        job_key = f"export:{track_id}"
        if self._downloads.get(job_key, {}).get("status") == "downloading":
            raise CatMusicError("Export déjà en cours", "busy")
        self._downloads[job_key] = {"status": "downloading", "percent": 0}

        def worker() -> None:
            try:
                path = self._source.export_effects(
                    source_track, chain, fx.active_summary(clean)
                )
                exported = dict(source_track)
                exported["id"] = f"local:fx{abs(hash(path)) & 0xFFFFFF:x}"
                exported["source"] = "local"
                exported["file_path"] = path
                suffix = " + ".join(fx.active_summary(clean)[:2]) or "effets"
                exported["title"] = f"{source_track.get('title', 'Piste')} ({suffix})"
                self._db.upsert_track(exported)
                self._downloads[job_key] = {"status": "done", "percent": 100}
                self.emit("export_done", {
                    "track_id": track_id,
                    "track": self._decorate(self._db.get_track(exported["id"])),
                })
                self.notify(f"Export terminé : {exported['title']}", "success")
            except CatMusicError as exc:
                self._downloads[job_key] = {"status": "error", "error": exc.message}
                self.emit("export_error", {"track_id": track_id, "error": exc.message})
                self.notify(f"Export échoué : {exc.message}", "error")
            except Exception as exc:  # noqa: BLE001
                self._downloads[job_key] = {"status": "error", "error": str(exc)}
                self.emit("export_error", {"track_id": track_id, "error": str(exc)})
                self.notify(f"Export échoué : {exc}", "error")

        run_async(worker)
        return ok({"track_id": track_id, "status": "exporting", "chain": chain})

    # ====================================================== mode Video
    def _prefetch_video(self, offset: int = 0) -> None:
        """Resout a l'avance le flux d'un clip de la file.

        Sans cela, le premier octet n'arrive qu'apres l'interrogation de
        yt-dlp (plusieurs secondes) : le lecteur resterait noir. On prepare
        donc le clip courant et le suivant en arriere-plan.
        """
        items = self._videos.items
        index = self._videos.cursor + offset
        if not (0 <= index < len(items)):
            return
        video_id = str(items[index].get("id") or "").split(":", 1)[-1]
        if not video_id:
            return

        def worker() -> None:
            try:
                self._video.resolve_stream(video_id)
            except Exception as exc:  # noqa: BLE001
                log.debug("Prechargement video %s impossible : %s", video_id, exc)

        run_async(worker)

    def _prefetch_around(self) -> None:
        self._prefetch_video(0)
        self._prefetch_video(1)

    @api_safe
    def search_videos(self, query: str, limit: int = 24) -> dict:
        """Recherche de clips musicaux."""
        query = (query or "").strip()
        if len(query) < 2:
            raise CatMusicError("Saisissez au moins deux caractères", "bad_query")
        videos = self._video.search(query, limit=limit)
        if not videos:
            raise CatMusicError("Aucun clip trouvé pour cette recherche", "empty")
        self._db.decorate_videos(videos)
        return ok({"query": query, "videos": self._decorate_videos(videos)})

    @api_safe
    def get_video_home(self) -> dict:
        """Page d'accueil du mode Video : revus recemment, favoris, suggestions."""
        recent = self._db.recent_videos(12)
        favorites = self._db.video_favorites()[:12]
        suggestions = []
        for artist in self._db.top_artists(4):
            name = (artist.get("artist") or "").strip()
            if name:
                suggestions.append({"artist": name, "plays": artist.get("plays", 0)})
        return ok({
            "recent": self._decorate_videos(recent),
            "favorites": self._decorate_videos(favorites),
            "suggestions": suggestions,
            "has_data": bool(recent or favorites),
            "ffmpeg": has_ffmpeg(),
        })

    @api_safe
    def get_artist_clips(self, artist: str, limit: int = 12) -> dict:
        """Clips d'un artiste, pour les suggestions de l'accueil video."""
        artist = (artist or "").strip()
        if not artist:
            raise CatMusicError("Artiste manquant", "bad_query")
        videos = self._video.search_clips(artist, limit=limit)
        self._db.decorate_videos(videos)
        return ok({"artist": artist, "videos": self._decorate_videos(videos)})

    @api_safe
    def get_video_info(self, video_id: str) -> dict:
        """Details d'un clip, sans le lire."""
        raw = str(video_id or "").split(":", 1)[-1]
        if not raw:
            raise CatMusicError("Identifiant de clip manquant", "bad_video")
        info = self._video.get_info(raw)
        video = self._video.to_video(info)
        self._db.decorate_videos([video])
        return ok(self._decorate_video(video))

    @api_safe
    def play_video(self, video: dict, videos: list = None, index: int = 0,
                   hd: bool = False) -> dict:
        """Lance un clip, seul ou dans une liste.

        La lecture audio en cours est mise en pause par l'interface : les deux
        ne doivent jamais sortir en meme temps.
        """
        items = videos if isinstance(videos, list) and videos else ([video] if video else [])
        items = [v for v in items if v and v.get("id")]
        if not items:
            raise CatMusicError("Aucun clip à lire", "bad_video")
        start = max(0, min(int(index or 0), len(items) - 1))
        for item in items:
            self._db.upsert_video(item)
        state = self._videos.set_list(items, start)

        current = self._videos.current()
        if current:
            self._db.add_video_history(current["id"], 0)
        self._prefetch_around()
        return ok(self._video_payload(state, hd=bool(hd)))

    @api_safe
    def get_video_state(self, hd: bool = False) -> dict:
        return ok(self._video_payload(hd=bool(hd)))

    @api_safe
    def get_video_stream(self, video_id: str, hd: bool = False) -> dict:
        """Verifie qu'un clip est lisible et renvoie ses informations de flux."""
        raw = str(video_id or "").split(":", 1)[-1]
        stream = self._video.resolve_stream(raw)
        video = stream["video"]
        self._db.upsert_video(video)
        self._db.decorate_videos([video])
        return ok({
            "video": self._decorate_video(video, hd=bool(hd)),
            "width": stream["width"],
            "height": stream["height"],
            "max_height": stream["max_height"],
            "mime": stream["mime"],
            "duration": stream["duration"],
            "hd_available": stream["hd_available"],
            "filesize": stream["filesize"],
        })

    @api_safe
    def next_video(self, manual: bool = True) -> dict:
        state = self._videos.next(bool(manual))
        if not state.get("ended"):
            current = self._videos.current()
            if current:
                self._db.add_video_history(current["id"], 0)
        self._prefetch_around()
        payload = self._video_payload(state)
        payload["ended"] = bool(state.get("ended"))
        return ok(payload)

    @api_safe
    def previous_video(self) -> dict:
        state = self._videos.previous()
        current = self._videos.current()
        if current:
            self._db.add_video_history(current["id"], 0)
        self._prefetch_around()
        return ok(self._video_payload(state))

    @api_safe
    def jump_video(self, index: int) -> dict:
        state = self._videos.jump(int(index))
        current = self._videos.current()
        if current:
            self._db.add_video_history(current["id"], 0)
        self._prefetch_around()
        return ok(self._video_payload(state))

    @api_safe
    def enqueue_video(self, videos, next_up: bool = False) -> dict:
        items = videos if isinstance(videos, list) else [videos]
        items = [v for v in items if v and v.get("id")]
        if not items:
            raise CatMusicError("Aucun clip à ajouter", "bad_video")
        for item in items:
            self._db.upsert_video(item)
        state = self._videos.enqueue(items, bool(next_up))
        return ok(self._video_payload(state))

    @api_safe
    def remove_from_video_queue(self, index: int) -> dict:
        return ok(self._video_payload(self._videos.remove_at(int(index))))

    @api_safe
    def clear_video_queue(self) -> dict:
        return ok(self._video_payload(self._videos.clear()))

    @api_safe
    def toggle_video_repeat(self) -> dict:
        return ok({"repeat": self._videos.cycle_repeat()})

    @api_safe
    def report_video_progress(self, seconds: float) -> dict:
        """Enregistre l'avancement du clip en cours dans l'historique."""
        current = self._videos.current()
        if not current:
            return ok({"seconds": 0})
        self._db.add_video_history(current["id"], float(seconds or 0))
        return ok({"seconds": float(seconds or 0)})

    @api_safe
    def toggle_video_favorite(self, video: dict) -> dict:
        if not video or not video.get("id"):
            raise CatMusicError("Clip invalide", "bad_video")
        self._db.upsert_video(video)
        favorite = self._db.toggle_video_favorite(video["id"])
        return ok({"video_id": video["id"], "favorite": favorite})

    @api_safe
    def get_video_favorites(self) -> dict:
        return ok(self._decorate_videos(self._db.video_favorites()))

    @api_safe
    def get_video_history(self, limit: int = 100) -> dict:
        return ok(self._decorate_videos(self._db.video_history(int(limit or 100))))

    @api_safe
    def clear_video_history(self) -> dict:
        self._db.clear_video_history()
        self.notify("Historique des clips effacé", "info")
        return ok(True)

    @api_safe
    def shutdown(self) -> dict:
        self._player.mark_finished()
        self._db.close()
        return ok(True)
