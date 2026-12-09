#!/usr/bin/env python3
"""Cat Music - point d'entree de l'application.

Usage :
    python main.py              # lancement normal
    python main.py --debug      # outils de developpement + logs verbeux
    python main.py --check      # verifie l'environnement puis quitte
"""
from __future__ import annotations

import argparse
import sys


def _setup_console() -> None:
    """Force la sortie console en UTF-8 : les consoles Windows utilisent
    sinon une page de codes historique qui abime les caracteres accentues."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError, OSError):
            pass  # flux redirige ou non reconfigurable : sans gravite


_instance_mutex = None  # garde le verrou ouvert pendant toute la session


def _acquire_single_instance() -> bool:
    """Une seule fenetre Cat Music a la fois (deux instances se disputeraient la
    base de donnees). Renvoie False si l'application est deja ouverte, apres
    avoir ramene sa fenetre au premier plan."""
    global _instance_mutex
    if sys.platform != "win32":
        return True
    try:
        import ctypes

        kernel32 = ctypes.windll.kernel32
        kernel32.CreateMutexW.restype = ctypes.c_void_p
        _instance_mutex = kernel32.CreateMutexW(None, False, "Local\\CatMusic.SingleInstance")
        if kernel32.GetLastError() != 183:  # ERROR_ALREADY_EXISTS
            return True
        user32 = ctypes.windll.user32
        hwnd = user32.FindWindowW(None, "Cat Music")
        if hwnd:
            user32.ShowWindow(hwnd, 9)  # SW_RESTORE
            user32.SetForegroundWindow(hwnd)
        return False
    except Exception:  # noqa: BLE001 - au pire, on laisse demarrer
        return True


def check_environment() -> int:
    """Verifie les dependances et affiche un rapport lisible."""
    print("Cat Music - vérification de l'environnement\n" + "-" * 44)
    status = 0

    print(f"  Python            : {sys.version.split()[0]}")
    if sys.version_info < (3, 9):
        print("    ! Python 3.9 ou supérieur est requis")
        status = 1

    for module, label in (
        ("webview", "pywebview"),
        ("yt_dlp", "yt-dlp"),
        ("requests", "requests"),
        ("mutagen", "mutagen"),
    ):
        try:
            __import__(module)
            print(f"  {label:<17} : installé")
        except ImportError:
            print(f"  {label:<17} : MANQUANT  ->  pip install -r requirements.txt")
            status = 1

    try:
        from catmusic.config import DATA_DIR, ffmpeg_path

        path = ffmpeg_path()
        print(f"  FFmpeg            : {path if path else 'introuvable (téléchargements limités)'}")
        print(f"  Données           : {DATA_DIR}")
    except Exception as exc:  # noqa: BLE001
        print(f"  Configuration     : erreur ({exc})")
        status = 1

    print("-" * 44)
    print("Environnement prêt." if status == 0 else "Corrigez les points marqués ci-dessus.")
    return status


def main() -> int:
    _setup_console()
    parser = argparse.ArgumentParser(
        prog="catmusic", description="Cat Music - lecteur de musique moderne"
    )
    parser.add_argument("--debug", action="store_true",
                        help="active les outils de développement et les logs verbeux")
    parser.add_argument("--check", action="store_true",
                        help="vérifie l'environnement et quitte")
    args = parser.parse_args()

    if args.check:
        return check_environment()

    try:
        from catmusic.app import CatMusicApp
    except ImportError as exc:
        print(f"[Cat Music] Dépendance manquante : {exc}", file=sys.stderr)
        print("Installez-les avec :  pip install -r requirements.txt", file=sys.stderr)
        return 1

    from catmusic.utils import CatMusicError, alert_user

    if not _acquire_single_instance():
        print("[Cat Music] L'application est déjà ouverte.", file=sys.stderr)
        return 0

    try:
        return CatMusicApp(debug=args.debug).run()
    except CatMusicError as exc:
        alert_user(exc.message)
        return 1
    except KeyboardInterrupt:
        print("\n[Cat Music] Interruption clavier.")
        return 0
    except Exception as exc:  # noqa: BLE001
        import traceback

        if sys.stderr is not None:
            traceback.print_exc()
        alert_user(f"Erreur inattendue : {exc}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
                                                                                                                                                                                                                                                                    