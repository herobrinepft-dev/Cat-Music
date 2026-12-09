"""Mode Video : recherche de clips et resolution des flux lisibles.

Ce module est volontairement separe de `sources.py` : la musique cherche un
flux **audio seul**, la video cherche un flux **muxe** (image + son dans le
meme fichier) que la balise <video> sait lire directement.

Deux chemins de lecture sont proposes :

* `resolve_stream()` -> un format progressif muxe. Il est servi tel quel par
  le serveur local, avec les requetes Range : le deplacement dans la video
  fonctionne, et la lecture demarre tout de suite.
* `hd_command()` -> une commande FFmpeg qui assemble a la volee la meilleure
  image et le meilleur son (les definitions elevees ne sont distribuees qu'en
  flux separes). La qualite est bien superieure, mais le flux est produit en
  direct : on ne peut pas s'y deplacer.

L'interface choisit l'un ou l'autre ; la classe ne decide rien.
"""
from __future__ import annotations

import threading
import time
from typing import Any

from yt_dlp import YoutubeDL
from yt_dlp.utils import DownloadError, ExtractorError

from .config import USER_AGENT, ffmpeg_path, has_ffmpeg
from .utils import CatMusicError, get_logger, split_artist_title

log = get_logger("video")

# Au-dela, il s'agit rarement d'un clip (concert integral, rediffusion...)
MAX_DURATION = 2 * 3600

_BASE_OPTS: dict[str, Any] = {
    "quiet": True,
    "no_warnings": True,
    "noprogress": True,
    "ignoreerrors": False,
    "nocheckcertificate": True,
    "geo_bypass": True,
    "socket_timeout": 20,
    "retries": 3,
    "extractor_retries": 2,
    "cachedir": False,
    "http_headers": {"User-Agent": USER_AGENT},
}

# Formats muxes (image + son) lisibles nativement par <video>
_PROGRESSIVE = (
    "best[vcodec!=none][acodec!=none][ext=mp4]"
    "/best[vcodec!=none][acodec!=none]"
    "/best"
)


def _thumbnail(info: dict) -> str:
    """Meilleure miniature disponible pour un clip."""
    thumbs = info.get("thumbnails") or []
    best, score_max = info.get("thumbnail") or "", -1
    for thumb in thumbs:
        url = thumb.get("url")
        if not url:
            continue
        score = (thumb.get("width") or 0) * (thumb.get("height") or 0) \
            or thumb.get("preference", 0)
        if score > score_max:
            best, score_max = url, score
    vid = info.get("id")
    if not best and vid:
        best = f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
    return best


class VideoSource:
    """Facade yt-dlp dediee aux clips, avec cache memoire des flux."""

    def __init__(self) -> None:
        self._cache: dict[str, dict] = {}
        self._lock = threading.RLock()

    # ----------------------------------------------------------------- outils
    def _ydl(self, **extra: Any) -> YoutubeDL:
        opts = dict(_BASE_OPTS)
        opts["format"] = _PROGRESSIVE
        ffmpeg = ffmpeg_path()
        if ffmpeg:
            opts["ffmpeg_location"] = ffmpeg
        opts.update(extra)
        return YoutubeDL(opts)

    @staticmethod
    def to_video(info: dict) -> dict:
        """Convertit une entree yt-dlp en clip Cat Music."""
        vid = info.get("id") or ""
        raw_title = info.get("title") or "Sans titre"
        uploader = info.get("uploader") or info.get("channel") or ""
        artist = info.get("artist") or info.get("creator") or ""
        title = info.get("track") or ""
        if not artist or not title:
            guess_artist, guess_title = split_artist_title(raw_title, uploader)
            artist = artist or guess_artist or uploader
            title = title or guess_title or raw_title
        return {
            "id": f"ytv:{vid}",
            "source": "youtube",
            "source_id": vid,
            "title": title,
            "artist": artist,
            "duration": float(info.get("duration") or 0),
            "thumbnail": _thumbnail(info),
            "url": info.get("webpage_url")
            or (f"https://www.youtube.com/watch?v={vid}" if vid else ""),
            "meta": {
                "uploader": uploader,
                "raw_title": raw_title,
                "view_count": info.get("view_count") or 0,
                "description": (info.get("description") or "")[:400],
            },
        }

    # -------------------------------------------------------------- recherche
    def search(self, query: str, limit: int = 24) -> list[dict]:
        """Recherche des clips. Leve CatMusicError si le reseau fait defaut."""
        query = (query or "").strip()
        if not query:
            return []
        limit = max(1, min(int(limit or 24), 50))
        target = f"ytsearch{limit + 10}:{query}"
        try:
            with self._ydl(extract_flat="in_playlist", skip_download=True) as ydl:
                info = ydl.extract_info(target, download=False)
        except (DownloadError, ExtractorError) as exc:
            log.warning("Recherche video echouee pour %r : %s", query, exc)
            raise CatMusicError(
                "Recherche impossible. Vérifiez votre connexion Internet.", "network"
            ) from exc
        except Exception as exc:  # noqa: BLE001
            raise CatMusicError(f"Recherche impossible : {exc}", "network") from exc

        videos, seen = [], set()
        for entry in (info or {}).get("entries") or []:
            if not entry or entry.get("id") in seen:
                continue
            if entry.get("live_status") in ("is_live", "is_upcoming"):
                continue
            duration = float(entry.get("duration") or 0)
            if duration <= 0 or duration > MAX_DURATION:
                continue
            seen.add(entry.get("id"))
            videos.append(self.to_video(entry))
            if len(videos) >= limit:
                break
        return videos

    def search_clips(self, artist: str, limit: int = 12) -> list[dict]:
        """Clips officiels d'un artiste."""
        return self.search(f"{artist} clip officiel", limit=limit)

    # ------------------------------------------------------------ metadonnees
    def get_info(self, video_id: str) -> dict:
        url = (
            video_id if str(video_id).startswith("http")
            else f"https://www.youtube.com/watch?v={video_id}"
        )
        try:
            with self._ydl(skip_download=True) as ydl:
                info = ydl.extract_info(url, download=False)
        except (DownloadError, ExtractorError) as exc:
            raise CatMusicError(self.explain(exc), "unavailable") from exc
        except Exception as exc:  # noqa: BLE001
            raise CatMusicError(f"Clip illisible : {exc}", "unavailable") from exc
        if not info:
            raise CatMusicError("Clip indisponible", "unavailable")
        if info.get("_type") == "playlist":
            entries = [e for e in (info.get("entries") or []) if e]
            if not entries:
                raise CatMusicError("Cette adresse ne contient aucun clip", "empty")
            info = entries[0]
        return info

    # ----------------------------------------------------------------- flux
    def resolve_stream(self, video_id: str) -> dict:
        """Flux progressif muxe, directement lisible par <video>."""
        with self._lock:
            cached = self._cache.get(video_id)
            if cached and cached["expires_at"] > time.time() + 60:
                return cached

        info = self.get_info(video_id)
        chosen = self._pick_progressive(info)
        if not chosen or not chosen.get("url"):
            raise CatMusicError(
                "Aucun flux vidéo lisible pour ce clip. Essayez la qualité HD.",
                "no_video",
            )

        headers = dict(_BASE_OPTS["http_headers"])
        headers.update(info.get("http_headers") or {})
        headers.update(chosen.get("http_headers") or {})
        stream = {
            "url": chosen["url"],
            "headers": headers,
            "ext": chosen.get("ext") or "mp4",
            "mime": self._mime_for(chosen),
            "width": chosen.get("width") or 0,
            "height": chosen.get("height") or 0,
            "fps": chosen.get("fps") or 0,
            "filesize": chosen.get("filesize") or chosen.get("filesize_approx") or 0,
            "duration": float(info.get("duration") or 0),
            "expires_at": time.time() + 1800,
            "video": self.to_video(info),
            "hd_available": has_ffmpeg() and bool(self._best_separate(info)),
            "max_height": self._max_height(info),
        }
        with self._lock:
            self._cache[video_id] = stream
        return stream

    @staticmethod
    def _pick_progressive(info: dict) -> dict | None:
        """Meilleur format contenant a la fois l'image et le son."""
        formats = [f for f in (info.get("formats") or []) if f.get("url")]
        muxed = [
            f for f in formats
            if f.get("vcodec") not in (None, "none")
            and f.get("acodec") not in (None, "none")
        ]
        if not muxed:
            return None

        def rank(fmt: dict) -> tuple:
            ext = (fmt.get("ext") or "").lower()
            # mp4/h264 est le seul format lu partout sans extension
            native = {"mp4": 3, "webm": 2, "mkv": 1}.get(ext, 0)
            return (native, fmt.get("height") or 0, fmt.get("tbr") or 0)

        muxed.sort(key=rank, reverse=True)
        return muxed[0]

    @staticmethod
    def _best_separate(info: dict) -> tuple[dict, dict] | None:
        """Meilleure piste image et meilleure piste son, servies separement."""
        formats = [f for f in (info.get("formats") or []) if f.get("url")]
        videos = [
            f for f in formats
            if f.get("vcodec") not in (None, "none") and f.get("acodec") in (None, "none")
        ]
        audios = [
            f for f in formats
            if f.get("acodec") not in (None, "none") and f.get("vcodec") in (None, "none")
        ]
        if not videos or not audios:
            return None
        videos.sort(key=lambda f: (f.get("height") or 0, f.get("tbr") or 0), reverse=True)
        audios.sort(key=lambda f: float(f.get("abr") or 0), reverse=True)
        return videos[0], audios[0]

    @staticmethod
    def _max_height(info: dict) -> int:
        heights = [
            int(f.get("height") or 0)
            for f in (info.get("formats") or [])
            if f.get("vcodec") not in (None, "none")
        ]
        return max(heights) if heights else 0

    @staticmethod
    def _mime_for(fmt: dict) -> str:
        ext = (fmt.get("ext") or "").lower()
        return {
            "mp4": "video/mp4", "m4v": "video/mp4", "webm": "video/webm",
            "mkv": "video/x-matroska", "mov": "video/quicktime",
        }.get(ext, "video/mp4")

    # ------------------------------------------------------- qualite superieure
    def hd_command(self, video_id: str, max_height: int = 1080) -> tuple[list[str], str]:
        """Commande FFmpeg assemblant image et son en direct.

        Les definitions elevees ne sont distribuees qu'en pistes separees :
        FFmpeg les recombine sans reencoder (`-c copy`), ce qui coute tres peu
        de processeur. Le resultat est un MP4 fragmente, lisible en direct mais
        non deplacable : le fichier n'existe pas encore quand il est envoye.
        """
        if not has_ffmpeg():
            raise CatMusicError(
                "FFmpeg est nécessaire pour la qualité supérieure.", "no_ffmpeg"
            )
        info = self.get_info(video_id)
        pair = self._best_separate(info)
        if not pair:
            raise CatMusicError(
                "Ce clip ne propose pas de pistes séparées en haute définition.",
                "no_hd",
            )
        video_fmt, audio_fmt = pair

        # On retient la meilleure definition sous le plafond demande
        candidates = [
            f for f in (info.get("formats") or [])
            if f.get("url") and f.get("vcodec") not in (None, "none")
            and f.get("acodec") in (None, "none")
            and (f.get("height") or 0) <= max_height
        ]
        if candidates:
            candidates.sort(key=lambda f: (f.get("height") or 0, f.get("tbr") or 0), reverse=True)
            video_fmt = candidates[0]

        headers = dict(_BASE_OPTS["http_headers"])
        headers.update(info.get("http_headers") or {})
        blob = "".join(f"{k}: {v}\r\n" for k, v in headers.items())

        ffmpeg = ffmpeg_path()
        command = [
            ffmpeg, "-hide_banner", "-loglevel", "error",
            "-headers", blob, "-i", video_fmt["url"],
            "-headers", blob, "-i", audio_fmt["url"],
            "-map", "0:v:0", "-map", "1:a:0",
            "-c", "copy",
            "-movflags", "frag_keyframe+empty_moov+default_base_moof",
            "-f", "mp4", "pipe:1",
        ]
        label = f"{video_fmt.get('height') or '?'}p"
        return command, label

    # ------------------------------------------------------------------ divers
    def invalidate(self, video_id: str) -> None:
        with self._lock:
            self._cache.pop(video_id, None)

    @staticmethod
    def explain(exc: Exception) -> str:
        """Traduit une erreur yt-dlp en message comprehensible."""
        text = str(exc).lower()
        if "private" in text:
            return "Ce clip est privé."
        if "age" in text and "confirm" in text:
            return "Ce clip est réservé à un public averti et ne peut pas être lu ici."
        if "removed" in text or "unavailable" in text or "not available" in text:
            return "Ce clip n'est plus disponible."
        if "copyright" in text or "blocked" in text:
            return "Ce clip est bloqué dans votre pays."
        if "sign in" in text or "login" in text:
            return "Ce clip demande une connexion au site d'origine."
        if "live" in text:
            return "Les directs ne sont pas pris en charge."
        if "network" in text or "timed out" in text or "connection" in text:
            return "Problème de réseau : vérifiez votre connexion Internet."
        return "Ce clip est indisponible."


class VideoQueue:
    """File d'attente des clips. Volontairement simple : pas d'aleatoire,
    on regarde des clips dans l'ordre choisi."""

    def __init__(self) -> None:
        self.items: list[dict] = []
        self.cursor: int = -1
        self.repeat: str = "off"      # off | one | all
        self._lock = threading.RLock()

    def _clamp(self) -> None:
        if not self.items:
            self.cursor = -1
        else:
            self.cursor = max(0, min(self.cursor, len(self.items) - 1))

    def set_list(self, videos: list[dict], start: int = 0) -> dict:
        with self._lock:
            self.items = [v for v in (videos or []) if v and v.get("id")]
            self.cursor = start if self.items else -1
            self._clamp()
            return self.state()

    def enqueue(self, videos: list[dict], next_up: bool = False) -> dict:
        with self._lock:
            fresh = [v for v in (videos or []) if v and v.get("id")]
            if not fresh:
                return self.state()
            if next_up and self.cursor >= 0:
                self.items[self.cursor + 1:self.cursor + 1] = fresh
            else:
                self.items.extend(fresh)
            if self.cursor < 0:
                self.cursor = 0
            return self.state()

    def remove_at(self, index: int) -> dict:
        with self._lock:
            if 0 <= index < len(self.items):
                self.items.pop(index)
                if index < self.cursor:
                    self.cursor -= 1
                self._clamp()
            return self.state()

    def clear(self) -> dict:
        with self._lock:
            self.items = []
            self.cursor = -1
            return self.state()

    def jump(self, index: int) -> dict:
        with self._lock:
            if 0 <= index < len(self.items):
                self.cursor = index
            return self.state()

    def next(self, manual: bool = True) -> dict:
        with self._lock:
            if not self.items:
                return self.state()
            if self.repeat == "one" and not manual:
                return self.state()
            if self.cursor + 1 < len(self.items):
                self.cursor += 1
            elif self.repeat == "all":
                self.cursor = 0
            else:
                state = self.state()
                state["ended"] = True
                return state
            return self.state()

    def previous(self) -> dict:
        with self._lock:
            if self.items and self.cursor > 0:
                self.cursor -= 1
            return self.state()

    def cycle_repeat(self) -> str:
        with self._lock:
            self.repeat = {"off": "all", "all": "one", "one": "off"}[self.repeat]
            return self.repeat

    def current(self) -> dict | None:
        with self._lock:
            if 0 <= self.cursor < len(self.items):
                return self.items[self.cursor]
            return None

    def state(self) -> dict:
        return {
            "queue": list(self.items),
            "cursor": self.cursor,
            "current": self.current(),
            "repeat": self.repeat,
            "has_next": self.cursor + 1 < len(self.items) or self.repeat == "all",
            "has_previous": self.cursor > 0,
            "ended": False,
        }
