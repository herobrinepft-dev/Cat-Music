"""Assemblage de l'application Cat Music : serveur local + fenetre pywebview."""
from __future__ import annotations

import sys

import webview

from .api import CatMusicAPI
from .config import APP_NAME, WEB_DIR, has_ffmpeg
from .server import LocalServer
from .utils import CatMusicError, get_logger, setup_logging

log = get_logger("app")


class CatMusicApp:
    """Cycle de vie complet de l'application."""

    def __init__(self, debug: bool = False) -> None:
        setup_logging(debug)
        self.debug = debug
        self.api = CatMusicAPI()
        self.server = LocalServer(self.api)
        self.api._attach(server=self.server)
        self.window: webview.Window | None = None

    # ------------------------------------------------------------------ checks
    def preflight(self) -> None:
        """Verifications avant demarrage ; leve CatMusicError si bloquant."""
        index = WEB_DIR / "index.html"
        if not index.exists():
            raise CatMusicError(
                f"Interface introuvable : {index}\n"
                "Le dossier 'web' doit se trouver à côté de main.py.",
                "missing_ui",
            )
        if not has_ffmpeg():
            log.warning(
                "FFmpeg est introuvable. La lecture en streaming fonctionne, "
                "mais les téléchargements ne seront ni convertis ni tagués. "
                "Voir la section FFmpeg du README."
            )

    # -------------------------------------------------------------------- run
    def run(self) -> int:
        self.preflight()
        base_url = self.server.start()
        log.info("%s démarré - interface sur %s", APP_NAME, base_url)

        self.window = webview.create_window(
            title=APP_NAME,
            url=base_url,
            js_api=self.api,
            width=1360,
            height=860,
            min_size=(940, 640),
            background_color="#0b0b14",
            text_select=False,
            frameless=True,     # la barre de titre est dessinee en HTML
            easy_drag=False,    # seule la zone .pywebview-drag-region deplace
            resizable=True,
        )
        self.api._attach(window=self.window)
        self.window.events.closed += self._on_closed

        try:
            webview.start(
                self._on_started,
                debug=self.debug,
                private_mode=False,
                storage_path=None,
            )
        except Exception as exc:  # noqa: BLE001
            log.error("La fenêtre n'a pas pu démarrer : %s", exc)
            self._guess_backend_problem(exc)
            return 1
        finally:
            self.shutdown()
        return 0

    def _on_started(self) -> None:
        log.info("Interface chargée")

    def _on_closed(self) -> None:
        log.info("Fermeture demandée par l'utilisateur")

    def shutdown(self) -> None:
        try:
            self.api._player.mark_finished()
        except Exception:  # noqa: BLE001
            pass
        self.server.stop()
        try:
            self.api._db.close()
        except Exception:  # noqa: BLE001
            pass
        log.info("%s arrêté proprement", APP_NAME)

    # --------------------------------------------------------------- messages
    @staticmethod
    def _guess_backend_problem(exc: Exception) -> None:
        text = str(exc).lower()
        if sys.platform == "win32" and ("webview2" in text or "edge" in text or "clr" in text):
            print(
                "\n[Cat Music] Le moteur WebView2 semble absent.\n"
                "  Installez 'Microsoft Edge WebView2 Runtime' :\n"
                "  https://developer.microsoft.com/microsoft-edge/webview2/\n",
                file=sys.stderr,
            )
        elif sys.platform.startswith("linux"):
            print(
                "\n[Cat Music] Dependances GTK/WebKit manquantes. Sous Debian/Ubuntu :\n"
                "  sudo apt install python3-gi gir1.2-webkit2-4.1 libcairo2-dev\n",
                file=sys.stderr,
            )
