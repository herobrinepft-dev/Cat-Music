"""Configuration globale et chemins de l'application Cat Music."""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

APP_NAME = "Cat Music"
APP_VERSION = "1.0.0"

# ---------------------------------------------------------------- repertoires
BASE_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = BASE_DIR / "web"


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


def ffmpeg_path() -> str | None:
    """Chemin de l'executable ffmpeg, s'il est disponible."""
    override = os.environ.get("CATMUSIC_FFMPEG")
    if override and Path(override).exists():
        return override
    found = shutil.which("ffmpeg")
    if found:
        return found
    # Emplacements usuels sous Windows
    for candidate in (
        BASE_DIR / "ffmpeg" / "bin" / "ffmpeg.exe",
        Path("C:/ffmpeg/bin/ffmpeg.exe"),
        Path("C:/Program Files/ffmpeg/bin/ffmpeg.exe"),
    ):
        if candidate.exists():
            return str(candidate)
    return None


def has_ffmpeg() -> bool:
    return ffmpeg_path() is not None
