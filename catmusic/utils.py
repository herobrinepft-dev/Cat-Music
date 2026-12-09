"""Utilitaires partages : journalisation, gestion d'erreurs, formatage."""
from __future__ import annotations

import functools
import inspect
import logging
import re
import sys
import threading
import traceback
import unicodedata
from logging.handlers import RotatingFileHandler
from typing import Any, Callable

from .config import LOG_PATH

_LOGGER_NAME = "catmusic"


def setup_logging(debug: bool = False) -> logging.Logger:
    """Configure la journalisation fichier + console (idempotent)."""
    logger = logging.getLogger(_LOGGER_NAME)
    if logger.handlers:
        return logger
    logger.setLevel(logging.DEBUG if debug else logging.INFO)
    fmt = logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s", "%H:%M:%S")

    try:
        fh = RotatingFileHandler(LOG_PATH, maxBytes=1_000_000, backupCount=2, encoding="utf-8")
        fh.setFormatter(fmt)
        logger.addHandler(fh)
    except OSError:
        pass  # le fichier de log n'est pas vital

    # L'executable Windows n'a pas de console : sys.stderr vaut alors None
    if sys.stderr is not None:
        sh = logging.StreamHandler()
        sh.setFormatter(fmt)
        logger.addHandler(sh)
    logger.propagate = False
    return logger


log = setup_logging()


def alert_user(message: str, title: str = "Cat Music") -> None:
    """Affiche une erreur bloquante : dans la console si elle existe, sinon dans
    une boite de dialogue Windows (executable installe, lance sans console)."""
    if sys.stderr is not None:
        print(message, file=sys.stderr)
        return
    if sys.platform == "win32":
        try:
            import ctypes

            ctypes.windll.user32.MessageBoxW(None, message, title, 0x10)  # MB_ICONERROR
        except Exception:  # noqa: BLE001
            pass


def get_logger(name: str) -> logging.Logger:
    return logging.getLogger(f"{_LOGGER_NAME}.{name}")


# --------------------------------------------------------------- erreurs API
class CatMusicError(Exception):
    """Erreur applicative dont le message est destine a l'utilisateur."""

    def __init__(self, message: str, code: str = "error") -> None:
        super().__init__(message)
        self.message = message
        self.code = code


def ok(data: Any = None, **extra: Any) -> dict:
    payload = {"ok": True, "data": data}
    payload.update(extra)
    return payload


def fail(message: str, code: str = "error", **extra: Any) -> dict:
    payload = {"ok": False, "error": message, "code": code, "data": None}
    payload.update(extra)
    return payload


def api_safe(func: Callable) -> Callable:
    """Decorateur : aucune exception ne doit traverser le pont pywebview.

    La signature d'origine est recopiee sur l'enveloppe : pywebview lit les
    noms des parametres avec inspect.getfullargspec pour generer les fonctions
    JavaScript. Sans cela, les arguments envoyes depuis l'interface seraient
    silencieusement ignores.
    """

    @functools.wraps(func)
    def wrapper(*args, **kwargs):
        try:
            result = func(*args, **kwargs)
            if isinstance(result, dict) and "ok" in result:
                return result
            return ok(result)
        except CatMusicError as exc:
            log.warning("%s: %s", func.__name__, exc.message)
            return fail(exc.message, exc.code)
        except Exception as exc:  # noqa: BLE001 - frontiere d'API
            log.error("%s a echoue: %s\n%s", func.__name__, exc, traceback.format_exc())
            return fail(f"Erreur interne : {exc}", "internal")

    try:
        wrapper.__signature__ = inspect.signature(func)
    except (TypeError, ValueError):  # pragma: no cover - signature exotique
        pass
    return wrapper


def run_async(func: Callable, *args: Any, **kwargs: Any) -> threading.Thread:
    """Lance une fonction dans un thread demon avec capture des erreurs."""

    def target():
        try:
            func(*args, **kwargs)
        except Exception as exc:  # noqa: BLE001
            log.error("Tache asynchrone %s: %s", getattr(func, "__name__", func), exc)

    thread = threading.Thread(target=target, daemon=True)
    thread.start()
    return thread


# -------------------------------------------------------------- formatage
def format_duration(seconds: float | int | None) -> str:
    """Formate une duree en m:ss (ou h:mm:ss)."""
    if not seconds or seconds < 0:
        return "0:00"
    seconds = int(seconds)
    h, rem = divmod(seconds, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


_PAREN_RE = re.compile(r"[\(\[]\s*(official|lyrics?|audio|video|hd|hq|mv|m/v|4k|visuali[sz]er|"
                       r"clip officiel|paroles|audio officiel|remaster(ed)?( \d{4})?)[^\)\]]*[\)\]]",
                       re.IGNORECASE)
_TAG_RE = re.compile(r"\s*[\|\-–—]\s*(official\s+)?(music\s+)?(video|audio|lyrics?)\s*$", re.IGNORECASE)


def clean_title(title: str) -> str:
    """Nettoie un titre YouTube pour la recherche de paroles."""
    if not title:
        return ""
    out = _PAREN_RE.sub(" ", title)
    out = _TAG_RE.sub("", out)
    out = re.sub(r"\s{2,}", " ", out)
    return out.strip(" -–—|·")


def split_artist_title(title: str, uploader: str = "") -> tuple[str, str]:
    """Devine (artiste, titre) depuis un titre de type "Artiste - Titre"."""
    cleaned = clean_title(title)
    for sep in (" - ", " – ", " — ", " | ", " _ "):
        if sep in cleaned:
            left, right = cleaned.split(sep, 1)
            left, right = left.strip(), right.strip()
            if left and right:
                return left, right
    artist = re.sub(r"\s*-\s*Topic$", "", uploader or "", flags=re.IGNORECASE).strip()
    return artist, cleaned


def normalize(text: str) -> str:
    """Normalise une chaine pour comparaison insensible aux accents/casse."""
    if not text:
        return ""
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


_SAFE_RE = re.compile(r'[<>:"/\|?*\x00-\x1f]')


def safe_filename(name: str, max_len: int = 120) -> str:
    """Nom de fichier valide sur toutes les plateformes."""
    name = _SAFE_RE.sub("_", (name or "piste").strip())
    name = name.rstrip(" .") or "piste"
    return name[:max_len]
