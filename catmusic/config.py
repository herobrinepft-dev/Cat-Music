"""Configuration globale et chemins de l'application Cat Music."""
from __future__ import annotations

import os
import shutil
import sys
import threading
from pathlib import Path

APP_NAME = "Cat Music"
APP_VERSION = "1.0.0"

# ---------------------------------------------------------------- repertoires
#: Vrai dans la version installee (executable produit par PyInstaller)
FROZEN = bool(getattr(sys, "frozen", False))

if FROZEN:
    # Dossier d'installation (CatMusic.exe) et ressources embarquees (_internal)
    BASE_DIR = Path(sys.executable).resolve().parent
    RESOURCE_DIR = Path(getattr(sys, "_MEIPASS", BASE_DIR))
else:
    BASE_DIR = Path(__file__).resolve().parent.parent
    RESOURCE_DIR = BASE_DIR
WEB_DIR = RESOURCE_DIR / "web"


def _default_data_dir() -> Path:
    """Repertoire de donnees utilisateur selon la plateforme."""
    if sys.platform == "win32":
        root = os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming"
    elif sys.platform == "darwin":
        root = Path.home() / "Library" / "Application Support"
    else:
        root = os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share"
    return Path(root) / "CatMusic"


DATA_DIR = Path(os.environ.get("CATMUSIC_DATA_DIR") or _default_data_dir())
DB_PATH = DATA_DIR / "catmusic.db"
CACHE_DIR = DATA_DIR / "cache"
COVER_CACHE_DIR = CACHE_DIR / "covers"
LYRICS_CACHE_DIR = CACHE_DIR / "lyrics"
DOWNLOAD_DIR = Path(os.environ.get("CATMUSIC_DOWNLOAD_DIR") or (DATA_DIR / "downloads"))
LOG_PATH = DATA_DIR / "catmusic.log"

for _d in (DATA_DIR, CACHE_DIR, COVER_CACHE_DIR, LYRICS_CACHE_DIR, DOWNLOAD_DIR):
    _d.mkdir(parents=True, exist_ok=True)

# ---------------------------------------------------------------------- reseau
SERVER_HOST = "127.0.0.1"
SERVER_PORT = 0  # 0 = port libre choisi par le systeme

HTTP_TIMEOUT = 20
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)

LRCLIB_BASE = "https://lrclib.net/api"
LRCLIB_UA = f"CatMusic/{APP_VERSION} (https://github.com/catmusic)"

# ------------------------------------------------------------------- audio
AUDIO_EXTENSIONS = {
    ".mp3", ".m4a", ".aac", ".flac", ".wav", ".ogg", ".oga",
    ".opus", ".wma", ".aiff", ".alac", ".mp4",
}

DEFAULT_SETTINGS = {
    "theme": "midnight",
    "volume": "0.8",
    "shuffle": "0",
    "repeat": "off",          # off | one | all
    "accent": "#7c5cff",
    "autoplay_related": "1",
    "notifications": "1",
    "audio_quality": "best",  # best | medium | low
    "lyrics_enabled": "1",
    "download_format": "m4a",
    "effects": "",            # etat JSON des effets audio (vide = aucun effet)
    "window_maximized": "0",  # dernier etat de la fenetre sans bordure
    "now_playing_auto": "1",  # ouvrir l'ecran de lecture au premier morceau
}


_ffmpeg_lock = threading.Lock()
_ffmpeg_cache: list[str | None] = []


def _embedded_ffmpeg() -> str | None:
    """FFmpeg integre a CatMusic.exe (version autonome --onefile).

    Il voyage dans l'exe sous forme d'archive `ffmpeg.zip` ; on la decompresse
    une seule fois dans %LOCALAPPDATA%\\CatMusic\\ffmpeg\\<empreinte>, au lieu de
    laisser PyInstaller extraire ~200 Mo de binaires a chaque demarrage.
    """
    archive = RESOURCE_DIR / "ffmpeg.zip"
    if not FROZEN or not archive.exists():
        return None
    ident_file = RESOURCE_DIR / "ffmpeg.id"
    ident = ident_file.read_text(encoding="utf-8").strip() if ident_file.exists() else "default"
    root = Path(os.environ.get("LOCALAPPDATA") or DATA_DIR) / "CatMusic" / "ffmpeg"
    target = root / ident
    exe = target / "ffmpeg.exe"
    if exe.exists() and (target / ".complete").exists():
        return str(exe)

    import zipfile

    staging = root / f"{ident}.tmp"
    shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as zf:
        zf.extractall(staging)
    (staging / ".complete").write_text(ident, encoding="utf-8")
    shutil.rmtree(target, ignore_errors=True)
    staging.replace(target)
    # Les versions precedentes ne servent plus
    for old in root.iterdir():
        if old.name != ident:
            shutil.rmtree(old, ignore_errors=True)
    return str(exe) if exe.exists() else None


def _find_ffmpeg() -> str | None:
    override = os.environ.get("CATMUSIC_FFMPEG")
    if override and Path(override).exists():
        return override
    try:
        embedded = _embedded_ffmpeg()
    except OSError:
        embedded = None  # disque plein, droits... : on cherche ailleurs
    if embedded:
        return embedded
    found = shutil.which("ffmpeg")
    if found:
        return found
    # Emplacements usuels sous Windows
    for candidate in (
        BASE_DIR / "ffmpeg" / "ffmpeg.exe",
        BASE_DIR / "ffmpeg" / "bin" / "ffmpeg.exe",
        Path("C:/ffmpeg/bin/ffmpeg.exe"),
        Path("C:/Program Files/ffmpeg/bin/ffmpeg.exe"),
    ):
        if candidate.exists():
            return str(candidate)
    return None


def ffmpeg_path() -> str | None:
    """Chemin de l'executable ffmpeg, s'il est disponible (resultat memorise)."""
    with _ffmpeg_lock:
        if not _ffmpeg_cache:
            _ffmpeg_cache.append(_find_ffmpeg())
        return _ffmpeg_cache[0]


def has_ffmpeg() -> bool:
    return ffmpeg_path() is not None
