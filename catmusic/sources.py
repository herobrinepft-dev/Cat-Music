"""Sources musicales : recherche, metadonnees et flux audio via yt-dlp.

Gere aussi l'import de fichiers audio locaux (tags via mutagen) et le
telechargement de pistes en audio seul avec FFmpeg.
"""
from __future__ import annotations

import hashlib
import json
import threading
import time
from pathlib import Path
from typing import Any, Callable

from yt_dlp import YoutubeDL
from yt_dlp.utils import DownloadError, ExtractorError

from .config import (
    AUDIO_EXTENSIONS,
    DOWNLOAD_DIR,
    USER_AGENT,
    ffmpeg_path,
    has_ffmpeg,
)
from .utils import CatMusicError, get_logger, safe_filename, split_artist_title

log = get_logger("sources")

_QUALITY_FORMATS = {
    "best": "bestaudio[acodec!=none]/bestaudio/best",
    "medium": "bestaudio[abr<=129]/bestaudio[acodec!=none]/bestaudio/best",
    "low": "worstaudio[acodec!=none]/worstaudio/bestaudio/best",
}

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


def _duration_ok(seconds: Any) -> bool:
    """Ecarte les contenus trop longs (podcasts de plusieurs heures, lives)."""
    try:
        value = float(seconds or 0)
    except (TypeError, ValueError):
        return False
    return 0 < value <= 3 * 3600


def _best_thumbnail(info: dict) -> str:
    """Choisit la meilleure pochette disponible."""
    thumbs = info.get("thumbnails") or []
    best, best_score = info.get("thumbnail") or "", -1
    for thumb in thumbs:
        url = thumb.get("url")
        if not url:
            continue
        score = (thumb.get("width") or 0) * (thumb.get("height") or 0) or thumb.get("preference", 0)
        if score > best_score:
            best, best_score = url, score
    vid = info.get("id")
    if not best and vid:
        best = f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
    return best


class MusicSource:
    """Facade autour de yt-dlp, avec cache memoire des flux resolus."""

    def __init__(self, quality: str = "best") -> None:
        self.quality = quality if quality in _QUALITY_FORMATS else "best"
        self._stream_cache: dict[str, dict] = {}
        self._lock = threading.RLock()

    def set_quality(self, quality: str) -> None:
        if quality in _QUALITY_FORMATS and quality != self.quality:
            self.quality = quality
            with self._lock:
                self._stream_cache.clear()

    # ----------------------------------------------------------------- outils
    def _ydl(self, **extra: Any) -> YoutubeDL:
        opts = dict(_BASE_OPTS)
        opts["format"] = _QUALITY_FORMATS[self.quality]
        ffmpeg = ffmpeg_path()
        if ffmpeg:
            opts["ffmpeg_location"] = ffmpeg
        opts.update(extra)
        return YoutubeDL(opts)

    @staticmethod
    def _to_track(info: dict) -> dict:
        """Convertit une entree yt-dlp en piste Cat Music."""
        vid = info.get("id") or ""
        raw_title = info.get("title") or "Sans titre"
        uploader = info.get("uploader") or info.get("channel") or info.get("artist") or ""
        artist = info.get("artist") or info.get("creator") or ""
        title = info.get("track") or ""
        if not artist or not title:
            guess_artist, guess_title = split_artist_title(raw_title, uploader)
            artist = artist or guess_artist or uploader
            title = title or guess_title or raw_title
        return {
            "id": f"yt:{vid}",
            "source": "youtube",
            "source_id": vid,
            "title": title,
            "artist": artist,
            "album": info.get("album") or "",
            "duration": float(info.get("duration") or 0),
            "cover": _best_thumbnail(info),
            "url": info.get("webpage_url") or (f"https://www.youtube.com/watch?v={vid}" if vid else ""),
            "file_path": "",
            "meta": {
                "uploader": uploader,
                "raw_title": raw_title,
                "view_count": info.get("view_count") or 0,
                "release_year": info.get("release_year") or "",
            },
        }

    # -------------------------------------------------------------- recherche
    def search(self, query: str, limit: int = 20) -> list[dict]:
        """Recherche des pistes. Leve CatMusicError en cas d'echec reseau."""
        query = (query or "").strip()
        if not query:
            return []
        limit = max(1, min(int(limit or 20), 50))
        target = f"ytsearch{limit + 8}:{query}"
        try:
            with self._ydl(extract_flat="in_playlist", skip_download=True) as ydl:
                info = ydl.extract_info(target, download=False)
        except (DownloadError, ExtractorError) as exc:
            log.warning("Recherche echouee pour %r : %s", query, exc)
            raise CatMusicError(
                "Recherche impossible. Vérifiez votre connexion Internet.", "network"
            ) from exc
        except Exception as exc:  # noqa: BLE001
            raise CatMusicError(f"Recherche impossible : {exc}", "network") from exc

        entries = (info or {}).get("entries") or []
        tracks, seen = [], set()
        for entry in entries:
            if not entry or entry.get("id") in seen:
                continue
            if entry.get("live_status") in ("is_live", "is_upcoming"):
                continue
            if not _duration_ok(entry.get("duration")):
                continue
            seen.add(entry.get("id"))
            tracks.append(self._to_track(entry))
            if len(tracks) >= limit:
                break
        return tracks

    def search_artist(self, artist: str, limit: int = 12) -> list[dict]:
        return self.search(f"{artist} musique", limit=limit)

    # ------------------------------------------------------------ metadonnees
    def get_info(self, video_id: str) -> dict:
        """Metadonnees completes d'une piste distante."""
        url = video_id if video_id.startswith("http") else f"https://www.youtube.com/watch?v={video_id}"
        try:
            with self._ydl(skip_download=True) as ydl:
                info = ydl.extract_info(url, download=False)
        except (DownloadError, ExtractorError) as exc:
            raise CatMusicError(self._explain(exc), "unavailable") from exc
        if not info:
            raise CatMusicError("Source indisponible", "unavailable")
        if info.get("_type") == "playlist":
            entries = [e for e in (info.get("entries") or []) if e]
            if not entries:
                raise CatMusicError("Cette source ne contient aucune piste", "empty")
            info = entries[0]
        return info

    def import_url(self, url: str, limit: int = 100) -> list[dict]:
        """Importe une URL : piste unique ou playlist complete."""
        url = (url or "").strip()
        if not url.startswith("http"):
            raise CatMusicError("URL invalide", "bad_url")
        try:
            with self._ydl(extract_flat="in_playlist", skip_download=True,
                           playlistend=limit) as ydl:
                info = ydl.extract_info(url, download=False)
        except (DownloadError, ExtractorError) as exc:
            raise CatMusicError(self._explain(exc), "unavailable") from exc
        if not info:
            raise CatMusicError("Impossible de lire cette URL", "unavailable")
        if info.get("_type") == "playlist":
            tracks = [
                self._to_track(e)
                for e in (info.get("entries") or [])
                if e and _duration_ok(e.get("duration"))
            ]
            if not tracks:
                raise CatMusicError("Aucune piste exploitable dans cette playlist", "empty")
            return tracks
        return [self._to_track(info)]

    # -------------------------------------------------------- flux audio
    def resolve_stream(self, video_id: str) -> dict:
        """Renvoie {url, headers, ext, expires_at, ...} pour la lecture."""
        key = f"{self.quality}:{video_id}"
        with self._lock:
            cached = self._stream_cache.get(key)
            if cached and cached["expires_at"] > time.time() + 60:
                return cached

        info = self.get_info(video_id)
        chosen = self._pick_audio_format(info)
        if not chosen or not chosen.get("url"):
            raise CatMusicError("Aucun flux audio disponible pour cette piste", "no_audio")

        headers = dict(_BASE_OPTS["http_headers"])
        headers.update(info.get("http_headers") or {})
        headers.update(chosen.get("http_headers") or {})
        stream = {
            "url": chosen["url"],
            "headers": headers,
            "ext": chosen.get("ext") or "m4a",
            "mime": self._mime_for(chosen),
            "abr": chosen.get("abr") or 0,
            "filesize": chosen.get("filesize") or chosen.get("filesize_approx") or 0,
            "duration": float(info.get("duration") or 0),
            "expires_at": time.time() + 1800,
            "track": self._to_track(info),
        }
        with self._lock:
            self._stream_cache[key] = stream
        return stream

    @staticmethod
    def _pick_audio_format(info: dict) -> dict | None:
        """Prefere un flux audio seul lisible nativement (m4a/opus/mp3)."""
        formats = [f for f in (info.get("formats") or []) if f.get("url")]
        audio_only = [
            f for f in formats
            if f.get("acodec") not in (None, "none") and f.get("vcodec") in (None, "none")
        ]
        pool = audio_only or [f for f in formats if f.get("acodec") not in (None, "none")]
        if not pool:
            return info.get("requested_formats", [None])[0] or (
                info if info.get("url") else None
            )

        def rank(fmt: dict) -> tuple:
            ext = (fmt.get("ext") or "").lower()
            # m4a lit nativement partout ; webm/opus ensuite
            native = {"m4a": 3, "mp4": 3, "mp3": 2, "webm": 1, "opus": 1}.get(ext, 0)
            return (native, float(fmt.get("abr") or 0))

        pool.sort(key=rank, reverse=True)
        return pool[0]

    @staticmethod
    def _mime_for(fmt: dict) -> str:
        ext = (fmt.get("ext") or "").lower()
        return {
            "m4a": "audio/mp4", "mp4": "audio/mp4", "mp3": "audio/mpeg",
            "webm": "audio/webm", "opus": "audio/ogg", "ogg": "audio/ogg",
            "flac": "audio/flac", "wav": "audio/wav", "aac": "audio/aac",
        }.get(ext, "audio/mpeg")

    def invalidate(self, video_id: str) -> None:
        with self._lock:
            for key in [k for k in self._stream_cache if k.endswith(f":{video_id}")]:
                self._stream_cache.pop(key, None)

    # ------------------------------------------------------- telechargement
    def download(
        self,
        video_id: str,
        audio_format: str = "m4a",
        on_progress: Callable[[dict], None] | None = None,
    ) -> dict:
        """Telecharge une piste en audio seul. Necessite FFmpeg pour convertir."""
        url = f"https://www.youtube.com/watch?v={video_id}"
        template = str(DOWNLOAD_DIR / "%(title).120s-%(id)s.%(ext)s")
        opts: dict[str, Any] = {"outtmpl": template, "noplaylist": True}

        if on_progress:
            def hook(data: dict) -> None:
                try:
                    total = data.get("total_bytes") or data.get("total_bytes_estimate") or 0
                    done = data.get("downloaded_bytes") or 0
                    on_progress({
                        "status": data.get("status"),
                        "percent": round(done / total * 100, 1) if total else 0,
                        "video_id": video_id,
                    })
                except Exception:  # noqa: BLE001 - le hook ne doit jamais casser
                    pass
            opts["progress_hooks"] = [hook]

        if has_ffmpeg():
            opts["postprocessors"] = [{
                "key": "FFmpegExtractAudio",
                "preferredcodec": audio_format or "m4a",
                "preferredquality": "0",
            }, {"key": "FFmpegMetadata"}, {"key": "EmbedThumbnail", "already_have_thumbnail": False}]
            opts["writethumbnail"] = True
        else:
            log.warning("FFmpeg absent : telechargement sans conversion ni tags")

        try:
            with self._ydl(**opts) as ydl:
                info = ydl.extract_info(url, download=True)
        except (DownloadError, ExtractorError) as exc:
            raise CatMusicError(self._explain(exc), "download_failed") from exc
        if not info:
            raise CatMusicError("Téléchargement impossible", "download_failed")

        path = self._downloaded_path(info, audio_format)
        track = self._to_track(info)
        track["file_path"] = str(path) if path else ""
        track["id"] = f"yt:{info.get('id')}"
        return track

    @staticmethod
    def _downloaded_path(info: dict, audio_format: str) -> Path | None:
        candidates: list[str] = []
        for entry in info.get("requested_downloads") or []:
            if entry.get("filepath"):
                candidates.append(entry["filepath"])
        if info.get("filepath"):
            candidates.append(info["filepath"])
        if info.get("_filename"):
            candidates.append(info["_filename"])
        for raw in candidates:
            p = Path(raw)
            if p.exists():
                return p
            converted = p.with_suffix(f".{audio_format}")
            if converted.exists():
                return converted
        # Dernier recours : le fichier le plus recent du dossier
        files = [f for f in DOWNLOAD_DIR.glob("*") if f.suffix.lower() in AUDIO_EXTENSIONS]
        return max(files, key=lambda f: f.stat().st_mtime) if files else None

    # ---------------------------------------------- export avec effets
    def export_effects(self, track: dict, filter_chain: str,
                       active: list[str] | None = None) -> str:
        """Applique une chaine de filtres FFmpeg et ecrit un nouveau fichier.

        La source peut etre un fichier local ou un flux distant ; l'original
        n'est jamais modifie.
        """
        import subprocess

        CRLF = chr(13) + chr(10)
        ffmpeg = ffmpeg_path()
        if not ffmpeg:
            raise CatMusicError("FFmpeg est introuvable", "no_ffmpeg")
        if not filter_chain:
            raise CatMusicError("Aucun effet à appliquer", "no_effects")

        source = track.get("file_path") or ""
        headers: dict[str, str] = {}
        if source and Path(source).exists():
            input_url = str(Path(source).resolve())
        else:
            video_id = str(track.get("id", "")).split(":", 1)[-1]
            if not video_id:
                raise CatMusicError("Source introuvable pour cette piste", "not_found")
            stream = self.resolve_stream(video_id)
            input_url = stream["url"]
            headers = stream["headers"]

        suffix = " - ".join(filter(None, [
            safe_filename(track.get("artist") or ""),
            safe_filename(track.get("title") or "piste"),
        ])) or "piste"
        tag = safe_filename(" + ".join(active or [])[:40]) or "effets"
        out_path = DOWNLOAD_DIR / f"{suffix} [{tag}].m4a"
        counter = 1
        while out_path.exists():
            out_path = DOWNLOAD_DIR / f"{suffix} [{tag}] ({counter}).m4a"
            counter += 1

        cmd = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error"]
        if headers:
            blob = "".join("{}: {}".format(k, v) + CRLF for k, v in headers.items())
            cmd += ["-headers", blob]
        cmd += ["-i", input_url, "-vn", "-af", filter_chain,
                "-c:a", "aac", "-b:a", "256k", str(out_path)]

        log.info("Export avec effets : %s", filter_chain)
        try:
            result = subprocess.run(
                cmd, capture_output=True, text=True, timeout=900,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except subprocess.TimeoutExpired as exc:
            raise CatMusicError("L'export a pris trop de temps", "timeout") from exc
        except OSError as exc:
            raise CatMusicError(f"FFmpeg n'a pas pu démarrer : {exc}", "ffmpeg") from exc

        if result.returncode != 0 or not out_path.exists():
            detail = (result.stderr or "").strip().splitlines()
            message = detail[-1][:160] if detail else "cause inconnue"
            raise CatMusicError(f"FFmpeg a échoué : {message}", "ffmpeg")
        if out_path.stat().st_size < 1024:
            out_path.unlink(missing_ok=True)
            raise CatMusicError("Le fichier exporté est vide", "ffmpeg")
        return str(out_path)

    # ------------------------------------------------------- fichiers locaux
    @staticmethod
    def local_track(path: str | Path) -> dict:
        """Construit une piste depuis un fichier audio local (tags mutagen)."""
        p = Path(path)
        if not p.exists() or not p.is_file():
            raise CatMusicError(f"Fichier introuvable : {p.name}", "not_found")
        if p.suffix.lower() not in AUDIO_EXTENSIONS:
            raise CatMusicError(f"Format audio non pris en charge : {p.suffix}", "bad_format")

        digest = hashlib.sha1(str(p.resolve()).encode("utf-8", "ignore")).hexdigest()[:16]
        title, artist, album, duration, cover = p.stem, "", "", 0.0, ""

        try:
            from mutagen import File as MutagenFile

            audio = MutagenFile(str(p))
            if audio is not None:
                if getattr(audio, "info", None) is not None:
                    duration = float(getattr(audio.info, "length", 0) or 0)
                tags = audio.tags or {}

                def first(*keys: str) -> str:
                    for key in keys:
                        try:
                            value = tags.get(key)
                        except Exception:  # noqa: BLE001
                            value = None
                        if value:
                            if isinstance(value, list):
                                value = value[0]
                            text = str(getattr(value, "text", value))
                            if isinstance(getattr(value, "text", None), list) and value.text:
                                text = str(value.text[0])
                            if text.strip():
                                return text.strip()
                    return ""

                title = first("TIT2", "title", "\xa9nam") or title
                artist = first("TPE1", "artist", "\xa9ART", "albumartist", "TPE2")
                album = first("TALB", "album", "\xa9alb")
                cover = _extract_embedded_cover(audio, digest)
        except Exception as exc:  # noqa: BLE001 - tags corrompus, on continue
            log.debug("Lecture des tags impossible pour %s : %s", p.name, exc)

        if not artist:
            artist, title = split_artist_title(p.stem) or ("", p.stem)
            title = title or p.stem

        return {
            "id": f"local:{digest}",
            "source": "local",
            "source_id": digest,
            "title": title or p.stem,
            "artist": artist,
            "album": album,
            "duration": duration,
            "cover": cover,
            "url": p.as_uri(),
            "file_path": str(p.resolve()),
            "meta": {"filename": p.name, "size": p.stat().st_size},
        }

    def scan_folder(self, folder: str | Path, recursive: bool = True) -> list[dict]:
        """Scanne un dossier a la recherche de fichiers audio."""
        root = Path(folder)
        if not root.exists() or not root.is_dir():
            raise CatMusicError("Dossier introuvable", "not_found")
        pattern = "**/*" if recursive else "*"
        tracks = []
        for path in sorted(root.glob(pattern)):
            if path.is_file() and path.suffix.lower() in AUDIO_EXTENSIONS:
                try:
                    tracks.append(self.local_track(path))
                except CatMusicError:
                    continue
        return tracks

    # ------------------------------------------------------------- messages
    @staticmethod
    def _explain(exc: Exception) -> str:
        """Traduit une erreur yt-dlp en message lisible."""
        text = str(exc).lower()
        if "private" in text:
            return "Cette piste est privée et ne peut pas être lue."
        if "age" in text and "confirm" in text:
            return "Cette piste est soumise à une restriction d'âge."
        if "not available" in text or "unavailable" in text or "removed" in text:
            return "Cette source n'est plus disponible."
        if "geo" in text or "country" in text:
            return "Cette piste n'est pas disponible dans votre pays."
        if "sign in" in text or "bot" in text or "cookies" in text:
            return "La source demande une vérification. Réessayez dans un instant."
        if "timed out" in text or "timeout" in text or "connection" in text or "resolve" in text:
            return "Problème de connexion. Vérifiez votre accès Internet."
        if "copyright" in text:
            return "Cette piste a été retirée pour des raisons de droits d'auteur."
        return "Source indisponible. Essayez une autre version de ce titre."


def _extract_embedded_cover(audio: Any, digest: str) -> str:
    """Extrait la pochette integree vers le cache et renvoie son chemin."""
    from .config import COVER_CACHE_DIR

    data, mime = None, "image/jpeg"
    try:
        tags = audio.tags
        if tags is None:
            return ""
        # ID3 (MP3)
        if hasattr(tags, "getall"):
            pics = tags.getall("APIC")
            if pics:
                data, mime = pics[0].data, pics[0].mime or mime
        # MP4 / M4A
        if data is None and "covr" in getattr(tags, "keys", lambda: [])():
            covr = tags["covr"]
            if covr:
                data = bytes(covr[0])
        # FLAC / OGG
        if data is None and getattr(audio, "pictures", None):
            pic = audio.pictures[0]
            data, mime = pic.data, pic.mime or mime
    except Exception:  # noqa: BLE001
        return ""

    if not data:
        return ""
    ext = ".png" if "png" in mime else ".jpg"
    out = COVER_CACHE_DIR / f"{digest}{ext}"
    try:
        if not out.exists():
            out.write_bytes(data)
        return str(out)
    except OSError:
        return ""
