"""Connexion a Spotify : lecture des playlists et correspondance YouTube.

Spotify ne fournit pas l'audio de ses titres aux applications tierces :
Cat Music lit la liste des titres (titre, artistes, album, duree) puis
retrouve chaque morceau sur YouTube, qui sert de source audio.

Deux facons de lire une liste Spotify :

* l'API officielle (connexion OAuth « PKCE », sans secret) : playlists de
  l'utilisateur et titres likes. Depuis fevrier 2026, Spotify ne donne le
  contenu que des playlists dont l'utilisateur est proprietaire ou
  collaborateur, et le proprietaire de l'application doit etre Premium ;
* la page publique « embed » (sans compte) : playlists publiques, albums
  et titres partages par lien, limitee aux 100 premiers titres.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
import secrets
import threading
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Callable

import requests

from .config import DATA_DIR, HTTP_TIMEOUT, USER_AGENT
from .utils import CatMusicError, get_logger, normalize

log = get_logger("spotify")

API = "https://api.spotify.com/v1"
AUTH_URL = "https://accounts.spotify.com/authorize"
TOKEN_URL = "https://accounts.spotify.com/api/token"
EMBED_URL = "https://open.spotify.com/embed/{kind}/{id}"

# Port fixe : l'adresse de retour doit etre declaree a l'identique dans le
# tableau de bord Spotify. 127.0.0.1 est obligatoire (« localhost » refuse).
REDIRECT_PORT = 8975
REDIRECT_URI = f"http://127.0.0.1:{REDIRECT_PORT}/callback"
SCOPES = "playlist-read-private playlist-read-collaborative user-library-read"
LOGIN_TIMEOUT = 300  # secondes pour se connecter dans le navigateur

CONFIG_PATH = DATA_DIR / "spotify.json"

_LINK_RE = re.compile(
    r"(?:open\.spotify\.com/(?:intl-[a-z]{2}(?:-[a-z]{2})?/)?(?:embed/)?"
    r"|spotify:)(playlist|album|track)[/:]([A-Za-z0-9]{22})"
)
_ID_RE = re.compile(r"^[A-Za-z0-9]{22}$")

# Mots qui signalent une autre version que l'originale
_VARIANT_WORDS = (
    "live", "cover", "karaoke", "instrumental", "remix", "sped up", "slowed",
    "nightcore", "8d", "reverb", "acoustic", "acapella", "a cappella", "tutorial",
    "lesson", "reaction", "piano version", "bass boosted", "bass", "1 hour", "10 hours",
    "listening party", "interview", "teaser", "snippet", "trailer", "making of",
    "behind the scenes", "lyric prank", "dance challenge", "choreography",
)


def parse_link(text: str) -> tuple[str, str] | None:
    """('playlist' | 'album' | 'track', identifiant) depuis un lien Spotify."""
    text = (text or "").strip()
    match = _LINK_RE.search(text)
    if match:
        return match.group(1), match.group(2)
    if _ID_RE.match(text):
        return "playlist", text
    return None


def is_spotify_link(text: str) -> bool:
    return parse_link(text) is not None and not _ID_RE.match((text or "").strip())


def _clean_title(title: str) -> str:
    """Retire ce qui gene la recherche : « - Remastered 2011 », « (feat. X) »..."""
    out = re.sub(r"\s+-\s+.*\b(remaster(ed)?|version|edit|mono|stereo|mix)\b.*$", "",
                 title or "", flags=re.IGNORECASE)
    out = re.sub(r"[\(\[]\s*(feat\.?|ft\.?|with)\s[^\)\]]*[\)\]]", "", out, flags=re.IGNORECASE)
    out = re.sub(r"[\(\[][^\)\]]*remaster[^\)\]]*[\)\]]", "", out, flags=re.IGNORECASE)
    return re.sub(r"\s{2,}", " ", out).strip(" -")


def _sp_track(item: dict, fallback_cover: str = "") -> dict | None:
    """Piste de l'API Web -> description neutre."""
    if not item or item.get("is_local") or item.get("type", "track") != "track":
        return None
    if not item.get("name"):
        return None
    artists = [a.get("name") for a in item.get("artists") or [] if a and a.get("name")]
    album = item.get("album") or {}
    images = album.get("images") or []
    return {
        "spotify_id": item.get("id") or "",
        "title": item["name"],
        "artists": artists,
        "artist": ", ".join(artists),
        "album": album.get("name") or "",
        "duration": (item.get("duration_ms") or 0) / 1000,
        "cover": images[0]["url"] if images else fallback_cover,
        "isrc": ((item.get("external_ids") or {}).get("isrc") or ""),
    }


class SpotifyClient:
    """Authentification PKCE, appels a l'API Web et lecture des pages publiques."""

    def __init__(self, on_auth: Callable[[bool, str], None] | None = None) -> None:
        self._lock = threading.RLock()
        self._config = self._load()
        self._on_auth = on_auth
        self._login_server: HTTPServer | None = None
        self._session = requests.Session()
        self._session.headers["User-Agent"] = USER_AGENT

    # ------------------------------------------------------------ stockage
    @staticmethod
    def _load() -> dict:
        try:
            return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    def _save(self) -> None:
        with self._lock:
            try:
                CONFIG_PATH.write_text(json.dumps(self._config, indent=1), encoding="utf-8")
            except OSError as exc:
                log.warning("Enregistrement de la configuration Spotify impossible : %s", exc)

    @property
    def client_id(self) -> str:
        return self._config.get("client_id", "")

    @property
    def connected(self) -> bool:
        return bool(self._config.get("refresh_token"))

    def status(self) -> dict:
        return {
            "configured": bool(self.client_id),
            "client_id": self.client_id,
            "connected": self.connected,
            "user": self._config.get("user") or None,
            "redirect_uri": REDIRECT_URI,
            "logging_in": self._login_server is not None,
        }

    def set_client_id(self, client_id: str) -> None:
        client_id = (client_id or "").strip()
        if client_id and not re.fullmatch(r"[0-9a-fA-F]{32}", client_id):
            raise CatMusicError(
                "Client ID invalide : il comporte 32 caractères (chiffres et lettres a-f).",
                "bad_client_id",
            )
        with self._lock:
            if client_id != self.client_id:
                # Les jetons appartiennent a l'ancienne application
                self._config = {"client_id": client_id} if client_id else {}
                self._save()

    def logout(self) -> None:
        with self._lock:
            self._config = {"client_id": self.client_id} if self.client_id else {}
            self._save()

    # --------------------------------------------------------- connexion
    def begin_login(self) -> str:
        """Demarre l'ecoute du retour OAuth et renvoie l'adresse a ouvrir."""
        if not self.client_id:
            raise CatMusicError("Renseignez d'abord le Client ID de votre application Spotify.",
                                "no_client_id")
        self.cancel_login()

        verifier = secrets.token_urlsafe(64)[:96]
        challenge = base64.urlsafe_b64encode(
            hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
        state = secrets.token_urlsafe(16)
        client = self

        class Callback(BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):  # noqa: D401 - silence
                log.debug("callback: " + fmt, *args)

            def do_GET(self):  # noqa: N802
                parsed = urllib.parse.urlparse(self.path)
                if parsed.path != "/callback":
                    self.send_error(404)
                    return
                query = urllib.parse.parse_qs(parsed.query)
                ok, message = False, ""
                if (query.get("state") or [""])[0] != state:
                    message = "Réponse inattendue (état invalide). Recommencez la connexion."
                elif query.get("error"):
                    error = query["error"][0]
                    message = ("Connexion refusée." if error == "access_denied"
                               else f"Spotify a renvoyé une erreur : {error}")
                else:
                    try:
                        client._exchange_code((query.get("code") or [""])[0], verifier)
                        ok = True
                        name = (client._config.get("user") or {}).get("name") or ""
                        message = f"Connecté à Spotify{f' en tant que {name}' if name else ''}."
                    except CatMusicError as exc:
                        message = exc.message
                self._page(ok, message)
                threading.Thread(target=client._finish_login, args=(ok, message),
                                 daemon=True).start()

            def _page(self, ok: bool, message: str) -> None:
                color = "#2fd98b" if ok else "#ff5c6c"
                title = "C'est tout bon !" if ok else "Connexion impossible"
                body = f"""<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<title>Cat Music</title></head><body style="margin:0;height:100vh;display:grid;
place-items:center;background:#0b0b14;color:#f3f2f8;font-family:Segoe UI,system-ui,sans-serif">
<div style="text-align:center;max-width:440px;padding:24px">
<div style="font-size:44px">{'&#10003;' if ok else '&#10007;'}</div>
<h1 style="color:{color};font-size:22px">{title}</h1>
<p style="color:#a9a7b8;line-height:1.6">{message}<br>Vous pouvez fermer cet onglet
et revenir dans Cat Music.</p></div></body></html>""".encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        try:
            server = HTTPServer(("127.0.0.1", REDIRECT_PORT), Callback)
        except OSError as exc:
            raise CatMusicError(
                f"Le port {REDIRECT_PORT} est déjà utilisé : fermez l'application qui l'occupe "
                "puis réessayez.", "port_busy") from exc
        server.timeout = 1
        self._login_server = server

        def serve() -> None:
            deadline = time.time() + LOGIN_TIMEOUT
            while self._login_server is server and time.time() < deadline:
                server.handle_request()
            server.server_close()
            if self._login_server is server:  # delai depasse sans reponse
                self._login_server = None
                self._notify_auth(False, "Délai de connexion dépassé. Recommencez.")

        threading.Thread(target=serve, daemon=True, name="spotify-login").start()
        return AUTH_URL + "?" + urllib.parse.urlencode({
            "client_id": self.client_id,
            "response_type": "code",
            "redirect_uri": REDIRECT_URI,
            "code_challenge_method": "S256",
            "code_challenge": challenge,
            "scope": SCOPES,
            "state": state,
        })

    def cancel_login(self) -> None:
        self._login_server = None  # la boucle d'ecoute s'arrete d'elle-meme

    def _finish_login(self, ok: bool, message: str) -> None:
        self._login_server = None
        self._notify_auth(ok, message)

    def _notify_auth(self, ok: bool, message: str) -> None:
        if self._on_auth:
            try:
                self._on_auth(ok, message)
            except Exception as exc:  # noqa: BLE001
                log.debug("Notification de connexion impossible : %s", exc)

    def _exchange_code(self, code: str, verifier: str) -> None:
        self._token_request({
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": REDIRECT_URI,
            "client_id": self.client_id,
            "code_verifier": verifier,
        })
        try:
            me = self.get("/me")
            images = me.get("images") or []
            self._config["user"] = {
                "id": me.get("id") or "",
                "name": me.get("display_name") or me.get("id") or "",
                "image": images[0]["url"] if images else "",
            }
            self._save()
        except CatMusicError as exc:
            log.warning("Profil Spotify illisible : %s", exc)

    def _token_request(self, data: dict) -> None:
        try:
            resp = self._session.post(TOKEN_URL, data=data, timeout=HTTP_TIMEOUT)
        except requests.RequestException as exc:
            raise CatMusicError("Spotify est injoignable. Vérifiez votre connexion.",
                                "network") from exc
        if resp.status_code != 200:
            try:
                detail = resp.json().get("error_description") or resp.json().get("error")
            except ValueError:
                detail = resp.text[:120]
            if data.get("grant_type") == "refresh_token":
                self.logout()
                raise CatMusicError("La session Spotify a expiré : reconnectez-vous.", "expired")
            raise CatMusicError(f"Authentification Spotify refusée : {detail}", "auth")
        payload = resp.json()
        with self._lock:
            self._config["access_token"] = payload["access_token"]
            self._config["expires_at"] = time.time() + int(payload.get("expires_in", 3600)) - 60
            if payload.get("refresh_token"):
                self._config["refresh_token"] = payload["refresh_token"]
            self._save()

    def _access_token(self) -> str:
        with self._lock:
            if not self.connected:
                raise CatMusicError("Connectez d'abord votre compte Spotify.", "not_connected")
            if time.time() >= self._config.get("expires_at", 0):
                self._token_request({
                    "grant_type": "refresh_token",
                    "refresh_token": self._config["refresh_token"],
                    "client_id": self.client_id,
                })
            return self._config["access_token"]

    # ------------------------------------------------------------- API Web
    def get(self, path: str, params: dict | None = None, _retry: bool = True) -> dict:
        url = path if path.startswith("http") else API + path
        try:
            resp = self._session.get(
                url, params=params, timeout=HTTP_TIMEOUT,
                headers={"Authorization": f"Bearer {self._access_token()}"},
            )
        except requests.RequestException as exc:
            raise CatMusicError("Spotify est injoignable. Vérifiez votre connexion.",
                                "network") from exc

        if resp.status_code == 401 and _retry:
            with self._lock:
                self._config["expires_at"] = 0
            return self.get(path, params, _retry=False)
        if resp.status_code == 429 and _retry:
            wait = min(int(resp.headers.get("Retry-After") or 2), 30)
            time.sleep(wait)
            return self.get(path, params, _retry=False)
        if resp.status_code == 403:
            raise CatMusicError(
                "Spotify refuse l'accès. En mode développement, le propriétaire de "
                "l'application doit avoir Spotify Premium et votre compte doit figurer "
                "dans « User Management » de l'application.", "forbidden")
        if resp.status_code == 404:
            raise CatMusicError("Contenu introuvable ou non accessible via l'API Spotify.",
                                "not_found")
        if resp.status_code >= 400:
            raise CatMusicError(f"Erreur Spotify ({resp.status_code}).", "spotify")
        return resp.json() if resp.content else {}

    def _paged(self, path: str, params: dict, cap: int = 5000):
        page = self.get(path, params)
        count = 0
        while page:
            for entry in page.get("items") or []:
                yield entry
                count += 1
                if count >= cap:
                    return
            nxt = page.get("next")
            page = self.get(nxt) if nxt else None

    def my_playlists(self) -> list[dict]:
        me = (self._config.get("user") or {}).get("id", "")
        out = []
        for pl in self._paged("/me/playlists", {"limit": 50}, cap=1000):
            if not pl:
                continue
            owner = pl.get("owner") or {}
            # Fevrier 2026 : « tracks » devient « items » (seulement pour ses playlists)
            total = ((pl.get("items") or pl.get("tracks") or {}).get("total"))
            images = pl.get("images") or []
            out.append({
                "id": pl.get("id"),
                "name": pl.get("name") or "Sans titre",
                "description": re.sub(r"<[^>]+>", "", pl.get("description") or ""),
                "owner": owner.get("display_name") or owner.get("id") or "",
                "owned": bool(me) and owner.get("id") == me,
                "collaborative": bool(pl.get("collaborative")),
                "public": pl.get("public"),
                "count": total,
                "cover": images[0]["url"] if images else "",
                "url": (pl.get("external_urls") or {}).get("spotify")
                       or f"https://open.spotify.com/playlist/{pl.get('id')}",
            })
        return out

    def playlist_tracks(self, playlist_id: str) -> list[dict]:
        tracks = []
        for entry in self._paged(f"/playlists/{playlist_id}/items",
                                 {"limit": 100, "additional_types": "track"}):
            item = (entry or {}).get("item") or (entry or {}).get("track")
            track = _sp_track(item)
            if track:
                tracks.append(track)
        return tracks

    def saved_tracks(self) -> list[dict]:
        tracks = []
        for entry in self._paged("/me/tracks", {"limit": 50}):
            track = _sp_track((entry or {}).get("track") or (entry or {}).get("item"))
            if track:
                tracks.append(track)
        return tracks

    def saved_count(self) -> int | None:
        try:
            return self.get("/me/tracks", {"limit": 1}).get("total")
        except CatMusicError:
            return None

    # --------------------------------------------------- pages publiques
    def public(self, kind: str, item_id: str) -> dict:
        """Lit une playlist, un album ou un titre public sans compte."""
        try:
            resp = self._session.get(EMBED_URL.format(kind=kind, id=item_id),
                                     timeout=HTTP_TIMEOUT)
        except requests.RequestException as exc:
            raise CatMusicError("Spotify est injoignable. Vérifiez votre connexion.",
                                "network") from exc
        if resp.status_code == 404:
            raise CatMusicError("Ce contenu Spotify est introuvable ou privé.", "not_found")
        match = re.search(r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>',
                          resp.text, re.S)
        try:
            entity = json.loads(match.group(1))["props"]["pageProps"]["state"]["data"]["entity"]
        except (AttributeError, KeyError, TypeError, ValueError) as exc:
            raise CatMusicError(
                "Impossible de lire ce lien Spotify (playlist privée ou page modifiée). "
                "Connectez votre compte pour importer vos propres playlists.", "unreadable"
            ) from exc

        sources = (entity.get("coverArt") or {}).get("sources") or []
        cover = sources[0].get("url", "") if sources else ""
        name = entity.get("name") or entity.get("title") or "Spotify"

        rows = entity.get("trackList") or []
        if entity.get("type") == "track":
            rows = [{
                "uri": entity.get("uri"), "title": entity.get("title") or name,
                "subtitle": ", ".join(a.get("name", "") for a in entity.get("artists") or []),
                "duration": entity.get("duration"),
            }]
        tracks = []
        for row in rows:
            if row.get("entityType", "track") != "track" or not row.get("title"):
                continue
            artists = [a.strip() for a in (row.get("subtitle") or "").replace(" ", " ")
                       .split(",") if a.strip()]
            tracks.append({
                "spotify_id": (row.get("uri") or "").rsplit(":", 1)[-1],
                "title": row["title"],
                "artists": artists,
                "artist": ", ".join(artists),
                "album": name if kind == "album" else "",
                "duration": (row.get("duration") or 0) / 1000,
                "cover": cover if kind == "album" else "",
                "isrc": "",
            })
        return {
            "kind": kind, "id": item_id, "name": name,
            "owner": entity.get("subtitle") or "", "cover": cover, "tracks": tracks,
            "truncated": kind == "playlist" and len(rows) >= 100,
        }


class Matcher:
    """Retrouve sur YouTube l'audio correspondant a un titre Spotify."""

    def __init__(self, source, db) -> None:
        self._source = source
        self._db = db

    @staticmethod
    def _score(sp: dict, cand: dict) -> float:
        meta = cand.get("meta") or {}
        haystack = normalize(" ".join([
            meta.get("raw_title") or "", cand.get("title") or "",
            cand.get("artist") or "", meta.get("uploader") or "",
        ]))
        words = set(haystack.split())
        score = 0.0

        title_words = normalize(_clean_title(sp["title"])).split()
        if title_words:
            score += 40 * sum(w in words for w in title_words) / len(title_words)
        main_artist = normalize(sp["artists"][0] if sp.get("artists") else sp.get("artist", ""))
        if main_artist and main_artist in haystack:
            score += 20

        sp_dur, yt_dur = sp.get("duration") or 0, cand.get("duration") or 0
        if sp_dur and yt_dur:
            gap = abs(sp_dur - yt_dur)
            score += 30 if gap <= 3 else 20 if gap <= 8 else 8 if gap <= 15 else -10 if gap <= 40 else -40

        uploader = (meta.get("uploader") or "").lower()
        if uploader.endswith("- topic"):
            score += 12  # piste officielle publiee par la maison de disques
        elif main_artist and normalize(uploader).replace(" ", "").startswith(
                main_artist.replace(" ", "")):
            score += 8   # chaine officielle de l'artiste (ex. « PitbullVEVO »)
        if "official audio" in haystack or "audio officiel" in haystack:
            score += 6

        wanted = normalize(sp["title"] + " " + sp.get("album", ""))
        for word in _VARIANT_WORDS:
            if f" {word} " in f" {haystack} " and word not in wanted:
                score -= 25
        return score

    def match(self, sp: dict) -> dict | None:
        """Piste Cat Music (identifiant YouTube, infos Spotify) ou None."""
        cached = self._db.get_spotify_match(sp.get("spotify_id") or "")
        if cached:
            return cached

        artist = sp["artists"][0] if sp.get("artists") else sp.get("artist", "")
        title = _clean_title(sp["title"])
        queries = [f"{artist} {title}".strip(), f"{sp.get('artist') or artist} {title} audio".strip()]
        best, best_score = None, float("-inf")
        for query in queries:
            try:
                candidates = self._source.search(query, limit=6)
            except CatMusicError as exc:
                log.debug("Recherche impossible pour %r : %s", query, exc)
                continue
            for cand in candidates:
                score = self._score(sp, cand)
                if score > best_score:
                    best, best_score = cand, score
            # Bonne correspondance des la premiere recherche : inutile d'insister
            if best_score >= 70:
                break
        if best is None or best_score < 25:
            return None

        track = dict(best)
        track["title"] = sp["title"]
        track["artist"] = sp.get("artist") or best.get("artist", "")
        track["album"] = sp.get("album") or best.get("album", "")
        if sp.get("cover"):
            track["cover"] = sp["cover"]
        meta = dict(best.get("meta") or {})
        meta.update({
            "spotify_id": sp.get("spotify_id") or "",
            "spotify_url": f"https://open.spotify.com/track/{sp['spotify_id']}"
            if sp.get("spotify_id") else "",
            "youtube_title": (best.get("meta") or {}).get("raw_title") or best.get("title"),
        })
        track["meta"] = meta
        self._db.upsert_track(track)
        if sp.get("spotify_id"):
            self._db.save_spotify_match(sp["spotify_id"], track["id"])
        return self._db.get_track(track["id"]) or track

    def match_many(self, tracks: list[dict], on_result: Callable[[int, dict, dict | None], bool],
                   workers: int = 4) -> None:
        """Associe les titres en parallele ; on_result est appele dans l'ordre.

        on_result renvoie False pour interrompre (annulation).
        """
        with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="sp-match") as pool:
            futures = [pool.submit(self.match, sp) for sp in tracks]
            for index, (sp, future) in enumerate(zip(tracks, futures)):
                try:
                    result = future.result()
                except Exception as exc:  # noqa: BLE001
                    log.warning("Correspondance echouee pour %s : %s", sp.get("title"), exc)
                    result = None
                if on_result(index, sp, result) is False:
                    for rest in futures[index + 1:]:
                        rest.cancel()
                    return
