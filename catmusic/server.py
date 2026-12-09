"""Serveur HTTP local : interface web, proxy de flux audio et video, pochettes.

L'element <audio> de l'interface ne peut pas lire directement une URL
googlevideo (en-tetes requis, CORS). Ce serveur sert de relais : il
retransmet les requetes Range, ce qui permet le seek, la barre de
progression et la synchronisation des paroles.
"""
from __future__ import annotations

import mimetypes
import os
import re
import socket
import subprocess
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import requests

from .config import COVER_CACHE_DIR, SERVER_HOST, SERVER_PORT, USER_AGENT, WEB_DIR
from .utils import CatMusicError, get_logger

log = get_logger("server")

mimetypes.add_type("audio/mp4", ".m4a")
mimetypes.add_type("audio/webm", ".webm")
mimetypes.add_type("audio/ogg", ".opus")
mimetypes.add_type("application/javascript", ".js")

CHUNK = 128 * 1024
_RANGE_RE = re.compile(r"bytes=(\d*)-(\d*)")


class _Handler(BaseHTTPRequestHandler):
    """Gestionnaire des routes locales."""

    protocol_version = "HTTP/1.1"
    server_version = "CatMusic/1.0"

    # ------------------------------------------------------------- utilitaires
    def log_message(self, fmt: str, *args) -> None:  # silence du log stdlib
        log.debug("%s - %s", self.address_string(), fmt % args)

    @property
    def app(self):
        return self.server.app  # type: ignore[attr-defined]

    def _send(self, status: int, body: bytes = b"", ctype: str = "text/plain; charset=utf-8",
              extra: dict | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if body and self.command != "HEAD":
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def _error(self, status: int, message: str) -> None:
        self._send(status, message.encode("utf-8"))

    # ------------------------------------------------------------------ routes
    def do_HEAD(self) -> None:  # noqa: N802
        self.do_GET()

    def do_GET(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        route = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        try:
            if route in ("/", "/index.html"):
                self._serve_file(WEB_DIR / "index.html")
            elif route == "/stream":
                self._serve_stream(query)
            elif route == "/local":
                self._serve_local(query)
            elif route == "/video":
                self._serve_video(query)
            elif route == "/videohd":
                self._serve_video_hd(query)
            elif route == "/cover":
                self._serve_cover(query)
            elif route == "/ping":
                self._send(200, b'{"ok":true}', "application/json")
            else:
                self._serve_static(route)
        except (BrokenPipeError, ConnectionResetError):
            pass  # l'utilisateur a change de piste
        except CatMusicError as exc:
            self._error(502, exc.message)
        except Exception as exc:  # noqa: BLE001
            log.error("Erreur serveur sur %s : %s", route, exc)
            self._error(500, f"Erreur interne : {exc}")

    # ------------------------------------------------------------- statiques
    def _serve_static(self, route: str) -> None:
        rel = urllib.parse.unquote(route.lstrip("/"))
        target = (WEB_DIR / rel).resolve()
        try:
            target.relative_to(WEB_DIR.resolve())  # anti-traversee de repertoire
        except ValueError:
            return self._error(403, "Accès refusé")
        if not target.exists() or not target.is_file():
            return self._error(404, "Fichier introuvable")
        self._serve_file(target)

    def _serve_file(self, path: Path, cache: bool = False) -> None:
        if not path.exists():
            return self._error(404, "Fichier introuvable")
        ctype = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        data = path.read_bytes()
        extra = {"Cache-Control": "public, max-age=86400"} if cache else None
        self._send(200, data, ctype, extra)

    # -------------------------------------------------------- audio distant
    def _serve_stream(self, query: dict) -> None:
        """Relais d'un flux audio distant, avec prise en charge du Range."""
        track_id = (query.get("id") or [""])[0]
        if not track_id:
            return self._error(400, "Paramètre 'id' manquant")
        video_id = track_id.split(":", 1)[-1]

        try:
            stream = self.app._source.resolve_stream(video_id)
        except CatMusicError as exc:
            return self._error(404, exc.message)

        headers = dict(stream["headers"])
        client_range = self.headers.get("Range")
        if client_range:
            headers["Range"] = client_range

        try:
            upstream = requests.get(
                stream["url"], headers=headers, stream=True, timeout=25, allow_redirects=True
            )
        except requests.RequestException as exc:
            # L'URL a peut-etre expire : on invalide et on retente une fois
            self.app._source.invalidate(video_id)
            try:
                stream = self.app._source.resolve_stream(video_id)
                headers = dict(stream["headers"])
                if client_range:
                    headers["Range"] = client_range
                upstream = requests.get(
                    stream["url"], headers=headers, stream=True, timeout=25, allow_redirects=True
                )
            except Exception:  # noqa: BLE001
                return self._error(504, f"Flux audio injoignable : {exc}")

        if upstream.status_code in (403, 410):
            # Signature expiree : on force une nouvelle resolution
            upstream.close()
            self.app._source.invalidate(video_id)
            try:
                stream = self.app._source.resolve_stream(video_id)
                headers = dict(stream["headers"])
                if client_range:
                    headers["Range"] = client_range
                upstream = requests.get(
                    stream["url"], headers=headers, stream=True, timeout=25
                )
            except CatMusicError as exc:
                return self._error(404, exc.message)

        if upstream.status_code >= 400:
            upstream.close()
            return self._error(upstream.status_code, "La source a refusé la requête")

        self.send_response(upstream.status_code)
        self.send_header("Content-Type", upstream.headers.get("Content-Type", stream["mime"]))
        for key in ("Content-Length", "Content-Range", "Accept-Ranges"):
            value = upstream.headers.get(key)
            if value:
                self.send_header(key, value)
        if not upstream.headers.get("Accept-Ranges"):
            self.send_header("Accept-Ranges", "bytes")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

        if self.command == "HEAD":
            upstream.close()
            return
        try:
            for chunk in upstream.iter_content(CHUNK):
                if chunk:
                    self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass  # lecture interrompue (changement de piste, seek)
        finally:
            upstream.close()

    # -------------------------------------------------------- video distante
    def _serve_video(self, query: dict) -> None:
        """Relais d'un flux video progressif, Range compris (deplacement OK)."""
        raw_id = (query.get("id") or [""])[0]
        if not raw_id:
            return self._error(400, "Paramètre 'id' manquant")
        video_id = raw_id.split(":", 1)[-1]
        source = self.app._video

        try:
            stream = source.resolve_stream(video_id)
        except CatMusicError as exc:
            return self._error(404, exc.message)

        headers = dict(stream["headers"])
        client_range = self.headers.get("Range")
        if client_range:
            headers["Range"] = client_range

        def fetch(hdrs):
            return requests.get(stream["url"], headers=hdrs, stream=True,
                                timeout=25, allow_redirects=True)

        try:
            upstream = fetch(headers)
        except requests.RequestException as exc:
            # Lien expire : on redemande une resolution avant d'abandonner
            source.invalidate(video_id)
            try:
                stream = source.resolve_stream(video_id)
                headers = dict(stream["headers"])
                if client_range:
                    headers["Range"] = client_range
                upstream = fetch(headers)
            except Exception:  # noqa: BLE001
                return self._error(504, f"Flux vidéo injoignable : {exc}")

        if upstream.status_code in (403, 410):
            upstream.close()
            source.invalidate(video_id)
            try:
                stream = source.resolve_stream(video_id)
                headers = dict(stream["headers"])
                if client_range:
                    headers["Range"] = client_range
                upstream = fetch(headers)
            except CatMusicError as exc:
                return self._error(404, exc.message)
            except requests.RequestException as exc:
                return self._error(504, f"Flux vidéo injoignable : {exc}")

        if upstream.status_code >= 400:
            upstream.close()
            return self._error(upstream.status_code, "La source a refusé la requête")

        self.send_response(upstream.status_code)
        self.send_header("Content-Type", upstream.headers.get("Content-Type", stream["mime"]))
        for key in ("Content-Length", "Content-Range", "Accept-Ranges"):
            value = upstream.headers.get(key)
            if value:
                self.send_header(key, value)
        if not upstream.headers.get("Accept-Ranges"):
            self.send_header("Accept-Ranges", "bytes")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

        if self.command == "HEAD":
            upstream.close()
            return
        try:
            for chunk in upstream.iter_content(CHUNK):
                if chunk:
                    self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass  # l'utilisateur a change de clip ou ferme le lecteur
        finally:
            upstream.close()

    def _serve_video_hd(self, query: dict) -> None:
        """Assemble image et son en direct avec FFmpeg (haute definition).

        Le fichier n'existe pas a l'avance : on ne peut donc ni annoncer sa
        taille ni honorer une requete Range. L'interface desactive le
        deplacement quand ce mode est actif.
        """
        raw_id = (query.get("id") or [""])[0]
        if not raw_id:
            return self._error(400, "Paramètre 'id' manquant")
        video_id = raw_id.split(":", 1)[-1]
        try:
            height = int((query.get("height") or ["1080"])[0])
        except (TypeError, ValueError):
            height = 1080

        try:
            command, label = self.app._video.hd_command(video_id, height)
        except CatMusicError as exc:
            return self._error(409, exc.message)

        log.info("Assemblage HD (%s) du clip %s", label, video_id)
        creation = 0x08000000 if os.name == "nt" else 0   # pas de console Windows
        try:
            process = subprocess.Popen(
                command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                creationflags=creation,
            )
        except OSError as exc:
            return self._error(500, f"FFmpeg n'a pas pu démarrer : {exc}")

        self.send_response(200)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Accept-Ranges", "none")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()

        if self.command == "HEAD":
            process.kill()
            return
        try:
            while True:
                chunk = process.stdout.read(CHUNK)
                if not chunk:
                    break
                self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass  # lecture interrompue : on arrete FFmpeg juste apres
        finally:
            try:
                process.stdout.close()
            except Exception:  # noqa: BLE001
                pass
            if process.poll() is None:
                process.kill()
            process.wait(timeout=5)

    # --------------------------------------------------------- audio local
    def _serve_local(self, query: dict) -> None:
        """Sert un fichier audio local avec prise en charge du Range."""
        track_id = (query.get("id") or [""])[0]
        raw_path = (query.get("path") or [""])[0]

        path: Path | None = None
        if track_id:
            track = self.app._db.get_track(track_id)
            if track and track.get("file_path"):
                path = Path(track["file_path"])
        elif raw_path:
            path = Path(urllib.parse.unquote(raw_path))

        if not path or not path.exists() or not path.is_file():
            return self._error(404, "Fichier audio introuvable (il a peut-être été déplacé)")

        size = path.stat().st_size
        ctype = mimetypes.guess_type(str(path))[0] or "audio/mpeg"
        start, end = 0, size - 1
        status = 200
        client_range = self.headers.get("Range")
        if client_range:
            match = _RANGE_RE.match(client_range.strip())
            if match:
                raw_start, raw_end = match.group(1), match.group(2)
                if raw_start:
                    start = min(int(raw_start), size - 1)
                    if raw_end:
                        end = min(int(raw_end), size - 1)
                elif raw_end:  # suffixe : derniers N octets
                    start = max(size - int(raw_end), 0)
                status = 206

        length = max(end - start + 1, 0)
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()

        if self.command == "HEAD":
            return
        try:
            with path.open("rb") as handle:
                handle.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = handle.read(min(CHUNK, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    # ------------------------------------------------------------ pochettes
    def _serve_cover(self, query: dict) -> None:
        """Sert une pochette : fichier local du cache ou telechargement distant."""
        raw = (query.get("url") or [""])[0]
        if not raw:
            return self._error(400, "Paramètre 'url' manquant")
        url = urllib.parse.unquote(raw)

        if not url.startswith("http"):
            path = Path(url)
            if path.exists() and path.is_file():
                return self._serve_file(path, cache=True)
            return self._error(404, "Pochette introuvable")

        name = f"{abs(hash(url)) & 0xFFFFFFFFFFFF:x}.img"
        cached = COVER_CACHE_DIR / name
        if cached.exists() and cached.stat().st_size > 0:
            data = cached.read_bytes()
            return self._send(200, data, self._image_mime(data),
                              {"Cache-Control": "public, max-age=604800"})
        try:
            response = requests.get(url, headers={"User-Agent": USER_AGENT}, timeout=15)
            if not response.ok:
                return self._error(404, "Pochette indisponible")
            data = response.content
            try:
                cached.write_bytes(data)
            except OSError:
                pass
            self._send(200, data, response.headers.get("Content-Type") or self._image_mime(data),
                       {"Cache-Control": "public, max-age=604800"})
        except requests.RequestException:
            self._error(504, "Pochette injoignable")

    @staticmethod
    def _image_mime(data: bytes) -> str:
        if data[:8] == b"\x89PNG\r\n\x1a\n":
            return "image/png"
        if data[:3] == b"GIF":
            return "image/gif"
        if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            return "image/webp"
        return "image/jpeg"


class LocalServer:
    """Serveur HTTP local lance dans un thread demon."""

    def __init__(self, app, host: str = SERVER_HOST, port: int = SERVER_PORT) -> None:
        self.app = app
        self.host = host
        self.requested_port = port
        self._httpd: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    @property
    def port(self) -> int:
        return self._httpd.server_address[1] if self._httpd else 0

    @property
    def base_url(self) -> str:
        return f"http://{self.host}:{self.port}"

    def start(self) -> str:
        if self._httpd:
            return self.base_url
        port = self.requested_port
        last_error: Exception | None = None
        for candidate in [port] if port else [0]:
            try:
                httpd = ThreadingHTTPServer((self.host, candidate), _Handler)
                break
            except OSError as exc:
                last_error = exc
                httpd = None
        else:
            httpd = None
        if httpd is None:
            # Repli : essaye une plage de ports fixes
            for candidate in range(8731, 8761):
                try:
                    httpd = ThreadingHTTPServer((self.host, candidate), _Handler)
                    break
                except OSError as exc:
                    last_error = exc
            if httpd is None:
                raise CatMusicError(
                    f"Impossible de démarrer le serveur local : {last_error}", "server"
                )

        httpd.app = self.app  # type: ignore[attr-defined]
        httpd.daemon_threads = True
        self._httpd = httpd
        self._thread = threading.Thread(target=httpd.serve_forever, daemon=True,
                                        name="catmusic-http")
        self._thread.start()
        log.info("Serveur local demarre sur %s", self.base_url)
        return self.base_url

    def stop(self) -> None:
        if self._httpd:
            try:
                self._httpd.shutdown()
                self._httpd.server_close()
            except Exception:  # noqa: BLE001
                pass
            log.info("Serveur local arrete")
            self._httpd = None


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((SERVER_HOST, 0))
        return sock.getsockname()[1]
