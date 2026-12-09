"""Paroles synchronisees via l'API LRCLIB (https://lrclib.net/).

Strategie de recherche :
  1. cache SQLite ;
  2. /api/get avec artiste + titre + duree (correspondance exacte) ;
  3. /api/get sans duree, puis titre nettoye ;
  4. /api/search (texte libre) avec notation des resultats.
"""
from __future__ import annotations

import re
from typing import Any

import requests

from .config import HTTP_TIMEOUT, LRCLIB_BASE, LRCLIB_UA
from .utils import CatMusicError, get_logger, normalize

log = get_logger("lyrics")

_LRC_LINE = re.compile(r"\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]")


def parse_lrc(lrc: str) -> list[dict]:
    """Transforme un LRC en lignes [{time: secondes, text: str}] triees."""
    if not lrc:
        return []
    lines: list[dict] = []
    for raw in lrc.splitlines():
        stamps = list(_LRC_LINE.finditer(raw))
        if not stamps:
            continue
        text = _LRC_LINE.sub("", raw).strip()
        for match in stamps:
            minutes = int(match.group(1))
            seconds = int(match.group(2))
            frac = match.group(3) or "0"
            # 2 chiffres = centiemes, 3 = millisiemes
            divisor = 1000.0 if len(frac) == 3 else 100.0
            stamp = minutes * 60 + seconds + int(frac) / divisor
            lines.append({"time": round(stamp, 3), "text": text})
    lines.sort(key=lambda item: item["time"])
    # Supprime les doublons de timecode consecutifs vides
    cleaned: list[dict] = []
    for line in lines:
        if cleaned and not line["text"] and not cleaned[-1]["text"]:
            continue
        cleaned.append(line)
    return cleaned


class LyricsProvider:
    """Client LRCLIB avec cache en base."""

    def __init__(self, db=None) -> None:
        self.db = db
        self.session = requests.Session()
        self.session.headers.update({"User-Agent": LRCLIB_UA, "Accept": "application/json"})

    # ------------------------------------------------------------- requetes
    def _request(self, path: str, params: dict) -> Any:
        url = f"{LRCLIB_BASE}{path}"
        try:
            response = self.session.get(url, params=params, timeout=HTTP_TIMEOUT)
        except requests.Timeout as exc:
            raise CatMusicError("LRCLIB ne répond pas (délai dépassé)", "timeout") from exc
        except requests.RequestException as exc:
            raise CatMusicError("Impossible de joindre LRCLIB", "network") from exc
        if response.status_code == 404:
            return None
        if response.status_code == 429:
            raise CatMusicError("Trop de requêtes vers LRCLIB, patientez un instant", "rate_limit")
        if not response.ok:
            raise CatMusicError(f"LRCLIB a renvoyé une erreur {response.status_code}", "http")
        try:
            return response.json()
        except ValueError as exc:
            raise CatMusicError("Réponse LRCLIB illisible", "bad_response") from exc

    def _get_exact(self, artist: str, title: str, album: str = "", duration: float = 0) -> dict | None:
        params = {"artist_name": artist, "track_name": title}
        if album:
            params["album_name"] = album
        if duration and duration > 0:
            params["duration"] = int(round(duration))
        return self._request("/get", params)

    def _search(self, query: str = "", artist: str = "", title: str = "") -> list[dict]:
        params: dict[str, Any] = {}
        if query:
            params["q"] = query
        if artist:
            params["artist_name"] = artist
        if title:
            params["track_name"] = title
        if not params:
            return []
        data = self._request("/search", params) or []
        return data if isinstance(data, list) else []

    # ------------------------------------------------------------- notation
    @staticmethod
    def _score(candidate: dict, artist: str, title: str, duration: float) -> float:
        score = 0.0
        cand_artist = normalize(candidate.get("artistName") or "")
        cand_title = normalize(candidate.get("trackName") or "")
        want_artist, want_title = normalize(artist), normalize(title)

        if want_title and cand_title == want_title:
            score += 5
        elif want_title and (want_title in cand_title or cand_title in want_title):
            score += 2.5
        if want_artist and cand_artist == want_artist:
            score += 4
        elif want_artist and (want_artist in cand_artist or cand_artist in want_artist):
            score += 2

        cand_duration = float(candidate.get("duration") or 0)
        if duration and cand_duration:
            delta = abs(cand_duration - duration)
            if delta <= 2:
                score += 4
            elif delta <= 5:
                score += 2.5
            elif delta <= 12:
                score += 1
            else:
                score -= min(delta / 30.0, 4)
        if candidate.get("syncedLyrics"):
            score += 3
        if candidate.get("instrumental"):
            score -= 1
        return score

    @staticmethod
    def _as_result(candidate: dict, source: str = "lrclib") -> dict:
        synced = candidate.get("syncedLyrics") or ""
        plain = candidate.get("plainLyrics") or ""
        parsed = parse_lrc(synced)
        return {
            "synced": bool(parsed),
            "lines": parsed,
            "plain": plain,
            "plain_lines": [l for l in (plain.splitlines() if plain else [])],
            "instrumental": bool(candidate.get("instrumental")),
            "source": source,
            "match": {
                "artist": candidate.get("artistName") or "",
                "title": candidate.get("trackName") or "",
                "album": candidate.get("albumName") or "",
                "duration": float(candidate.get("duration") or 0),
                "id": candidate.get("id"),
            },
        }

    @staticmethod
    def _empty(message: str) -> dict:
        return {
            "synced": False, "lines": [], "plain": "", "plain_lines": [],
            "instrumental": False, "source": "", "match": None, "message": message,
        }

    # ----------------------------------------------------------------- API
    def fetch(
        self,
        artist: str,
        title: str,
        album: str = "",
        duration: float = 0,
        track_id: str = "",
        use_cache: bool = True,
    ) -> dict:
        """Recupere les paroles d'une piste ; renvoie toujours un dict."""
        artist = (artist or "").strip()
        title = (title or "").strip()
        if not title:
            return self._empty("Titre inconnu : impossible de chercher les paroles.")

        # 1. cache
        if use_cache and self.db and track_id:
            cached = self.db.get_cached_lyrics(track_id)
            if cached and (cached["synced"] or cached["plain"]):
                result = self._as_result(
                    {"syncedLyrics": cached["synced"], "plainLyrics": cached["plain"]},
                    source=cached["source"] or "cache",
                )
                result["cached"] = True
                return result

        candidates: list[dict] = []

        # 2. correspondance exacte
        try:
            for attempt in (
                {"artist": artist, "title": title, "album": album, "duration": duration},
                {"artist": artist, "title": title, "album": "", "duration": duration},
                {"artist": artist, "title": title, "album": "", "duration": 0},
            ):
                if not attempt["artist"]:
                    continue
                found = self._get_exact(**attempt)
                if found and (found.get("syncedLyrics") or found.get("plainLyrics")):
                    candidates.append(found)
                    if found.get("syncedLyrics"):
                        break
        except CatMusicError as exc:
            log.info("LRCLIB /get indisponible : %s", exc.message)

        # 3. recherche libre si rien de synchronise
        if not any(c.get("syncedLyrics") for c in candidates):
            try:
                results = self._search(artist=artist, title=title) if artist else []
                if not results:
                    results = self._search(query=f"{artist} {title}".strip())
                candidates.extend(results[:20])
            except CatMusicError as exc:
                if not candidates:
                    return self._empty(exc.message)

        usable = [c for c in candidates if c.get("syncedLyrics") or c.get("plainLyrics")]
        if not usable:
            return self._empty("Aucune parole trouvée pour ce titre sur LRCLIB.")

        best = max(usable, key=lambda c: self._score(c, artist, title, duration))
        if self._score(best, artist, title, duration) < 1.5:
            result = self._as_result(best)
            result["uncertain"] = True
            result["message"] = "Correspondance approximative : vérifiez le résultat."
        else:
            result = self._as_result(best)

        if self.db and track_id:
            try:
                self.db.cache_lyrics(
                    track_id, best.get("syncedLyrics") or "", best.get("plainLyrics") or ""
                )
            except Exception as exc:  # noqa: BLE001
                log.debug("Cache paroles impossible : %s", exc)
        return result

    def search(self, query: str, limit: int = 15) -> list[dict]:
        """Recherche manuelle de paroles (quand la synchro automatique echoue)."""
        query = (query or "").strip()
        if not query:
            return []
        results = self._search(query=query)
        out = []
        for candidate in results[:limit]:
            out.append({
                "id": candidate.get("id"),
                "artist": candidate.get("artistName") or "",
                "title": candidate.get("trackName") or "",
                "album": candidate.get("albumName") or "",
                "duration": float(candidate.get("duration") or 0),
                "has_synced": bool(candidate.get("syncedLyrics")),
                "instrumental": bool(candidate.get("instrumental")),
            })
        return out

    def by_id(self, lyrics_id: int, track_id: str = "") -> dict:
        """Recupere des paroles precises choisies manuellement."""
        data = self._request(f"/get/{int(lyrics_id)}", {})
        if not data:
            raise CatMusicError("Ces paroles ne sont plus disponibles", "not_found")
        result = self._as_result(data)
        if self.db and track_id:
            self.db.cache_lyrics(
                track_id, data.get("syncedLyrics") or "", data.get("plainLyrics") or ""
            )
        return result
