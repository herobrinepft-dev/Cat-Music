"""Couche SQLite : pistes, playlists, favoris, historique, parametres, cache."""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from typing import Any, Iterable

from .config import DB_PATH, DEFAULT_SETTINGS
from .utils import CatMusicError, get_logger

log = get_logger("db")

SCHEMA = """
CREATE TABLE IF NOT EXISTS tracks (
    id            TEXT PRIMARY KEY,          -- yt:<video_id> ou local:<hash>
    source        TEXT NOT NULL DEFAULT 'youtube',
    source_id     TEXT,
    title         TEXT NOT NULL,
    artist        TEXT DEFAULT '',
    album         TEXT DEFAULT '',
    duration      REAL DEFAULT 0,
    cover         TEXT DEFAULT '',
    url           TEXT DEFAULT '',           -- page source ou chemin local
    file_path     TEXT DEFAULT '',           -- fichier local / telecharge
    meta          TEXT DEFAULT '{}',
    added_at      REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS playlists (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL,
    description   TEXT DEFAULT '',
    cover         TEXT DEFAULT '',
    created_at    REAL NOT NULL,
    updated_at    REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS playlist_tracks (
    playlist_id   INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    track_id      TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    position      INTEGER NOT NULL,
    added_at      REAL NOT NULL,
    PRIMARY KEY (playlist_id, track_id)
);

CREATE TABLE IF NOT EXISTS favorites (
    track_id      TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    added_at      REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS history (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    track_id      TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    played_at     REAL NOT NULL,
    seconds       REAL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS settings (
    key           TEXT PRIMARY KEY,
    value         TEXT
);

CREATE TABLE IF NOT EXISTS lyrics_cache (
    track_id      TEXT PRIMARY KEY,
    synced        TEXT,
    plain         TEXT,
    source        TEXT DEFAULT 'lrclib',
    fetched_at    REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS search_cache (
    query         TEXT PRIMARY KEY,
    payload       TEXT NOT NULL,
    created_at    REAL NOT NULL
);

-- ------------------------------------------------------------- mode Video
CREATE TABLE IF NOT EXISTS videos (
    id            TEXT PRIMARY KEY,          -- ytv:<video_id>
    source        TEXT NOT NULL DEFAULT 'youtube',
    source_id     TEXT,
    title         TEXT NOT NULL,
    artist        TEXT DEFAULT '',
    duration      REAL DEFAULT 0,
    thumbnail     TEXT DEFAULT '',
    url           TEXT DEFAULT '',
    meta          TEXT DEFAULT '{}',
    added_at      REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS video_favorites (
    video_id      TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
    added_at      REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS video_history (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id      TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    watched_at    REAL NOT NULL,
    seconds       REAL DEFAULT 0
);

-- ------------------------------------------------------------- Spotify
-- Titre Spotify -> piste Cat Music retenue (evite de rechercher a nouveau)
CREATE TABLE IF NOT EXISTS spotify_matches (
    spotify_id    TEXT PRIMARY KEY,
    track_id      TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    matched_at    REAL NOT NULL
);

-- Playlist Cat Music importee depuis Spotify (pour la resynchroniser)
CREATE TABLE IF NOT EXISTS spotify_links (
    playlist_id   INTEGER PRIMARY KEY REFERENCES playlists(id) ON DELETE CASCADE,
    source        TEXT NOT NULL,             -- playlist:<id>, album:<id>, track:<id>, liked
    name          TEXT DEFAULT '',
    url           TEXT DEFAULT '',
    synced_at     REAL NOT NULL,
    total         INTEGER DEFAULT 0,
    missing       TEXT DEFAULT '[]'          -- titres sans correspondance (JSON)
);

CREATE INDEX IF NOT EXISTS idx_history_played ON history(played_at DESC);
CREATE INDEX IF NOT EXISTS idx_video_watched  ON video_history(watched_at DESC);
CREATE INDEX IF NOT EXISTS idx_videos_added   ON videos(added_at DESC);
CREATE INDEX IF NOT EXISTS idx_pl_tracks_pos  ON playlist_tracks(playlist_id, position);
CREATE INDEX IF NOT EXISTS idx_tracks_added   ON tracks(added_at DESC);
"""


def _is_corruption(exc: BaseException) -> bool:
    text = str(exc).lower()
    return "malformed" in text or "not a database" in text or "corrupt" in text


class Database:
    """Acces SQLite thread-safe (un verrou + une connexion partagee)."""

    #: Chemin de la sauvegarde faite si la base a du etre reparee (sinon None).
    recovered_from: str | None = None

    def __init__(self, path=DB_PATH) -> None:
        self.path = str(path)
        self._lock = threading.RLock()
        self._conn = self._open_with_retry()
        self._seed_settings()
        log.info("Base de donnees prete : %s", self.path)

    # ------------------------------------------------------------ ouverture
    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, check_same_thread=False, timeout=15)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA busy_timeout=15000")
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA foreign_keys=ON")
            conn.executescript(SCHEMA)
            conn.commit()
        except BaseException:
            conn.close()
            raise
        return conn

    def _open_with_retry(self, attempts: int = 5) -> sqlite3.Connection:
        """Ouvre la base en tolerant les erreurs passageres (autre instance en
        train d'ecrire, index WAL en cours de reconstruction...). Si la base est
        reellement endommagee, elle est sauvegardee puis reparee."""
        last: sqlite3.DatabaseError | None = None
        for attempt in range(attempts):
            try:
                conn = self._connect()
                # Une base peut s'ouvrir normalement et cacher des pages abimees
                # (index, historique...) qui ne plantent qu'a la lecture : on le
                # detecte des le demarrage plutot qu'au milieu de l'interface.
                if self._quick_check(conn):
                    return conn
                conn.close()
                log.error("Verification de la base : pages endommagees detectees")
                return self._recover()
            except sqlite3.DatabaseError as exc:  # inclut OperationalError
                last = exc
                log.warning("Ouverture de la base (essai %d/%d) : %s",
                            attempt + 1, attempts, exc)
                time.sleep(0.4 * (attempt + 1))
        if last is not None and _is_corruption(last) and not self._integrity_ok():
            return self._recover()
        raise CatMusicError(
            "Impossible d'ouvrir la bibliotheque Cat Music. Une autre fenetre de "
            "Cat Music est peut-etre deja ouverte : fermez-la puis reessayez.\n\n"
            f"Detail : {last}"
        )

    def _integrity_ok(self) -> bool:
        try:
            conn = sqlite3.connect(f"file:{self.path}?mode=ro", uri=True, timeout=15)
            try:
                row = conn.execute("PRAGMA integrity_check").fetchone()
                return bool(row) and row[0] == "ok"
            finally:
                conn.close()
        except sqlite3.DatabaseError:
            return False

    @staticmethod
    def _quick_check(conn: sqlite3.Connection) -> bool:
        try:
            rows = conn.execute("PRAGMA quick_check").fetchall()
            return len(rows) == 1 and rows[0][0] == "ok"
        except sqlite3.OperationalError as exc:
            if not _is_corruption(exc):
                return True  # base occupee : pas une corruption, on n'y touche pas
            return False
        except sqlite3.DatabaseError:
            return False

    def _recover(self) -> sqlite3.Connection:
        """Sauvegarde la base endommagee, puis reconstruit une base saine en y
        recopiant, table par table et au besoin ligne par ligne, tout ce qui
        reste lisible. L'original n'est remplace qu'une fois la copie terminee."""
        import os
        import shutil

        stamp = time.strftime("%Y%m%d-%H%M%S")
        backup = f"{self.path}.corrompue-{stamp}"
        for suffix in ("", "-wal", "-shm"):
            if os.path.exists(self.path + suffix):
                shutil.copy2(self.path + suffix, backup + suffix)
        log.error("Base endommagee : sauvegarde dans %s, reparation...", backup)

        fresh = f"{self.path}.reparation"
        for suffix in ("", "-wal", "-shm", "-journal"):
            try:
                os.remove(fresh + suffix)
            except FileNotFoundError:
                pass
        dst = sqlite3.connect(fresh)
        dst.executescript(SCHEMA)
        report = self._salvage(backup, dst)
        dst.commit()
        dst.close()

        for suffix in ("", "-wal", "-shm"):
            try:
                os.remove(self.path + suffix)
            except FileNotFoundError:
                pass
        os.replace(fresh, self.path)
        log.info("Reparation terminee : %s", report)
        self.recovered_from = backup
        return self._connect()

    @staticmethod
    def _salvage(source: str, dst: sqlite3.Connection, max_rows: int = 500_000) -> str:
        """Copie les donnees lisibles de `source` dans `dst` (deja cree)."""
        try:
            src = sqlite3.connect(f"file:{source}?mode=ro", uri=True, timeout=15)
        except sqlite3.DatabaseError as exc:
            return f"base illisible ({exc})"
        summary = []
        try:
            try:
                tables = [r[0] for r in src.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
            except sqlite3.DatabaseError as exc:
                return f"schema illisible ({exc})"
            for table in tables:
                try:
                    dst_cols = [r[1] for r in dst.execute(f'PRAGMA table_info("{table}")')]
                    src_cols = [r[1] for r in src.execute(f'PRAGMA table_info("{table}")')]
                except sqlite3.DatabaseError:
                    continue
                cols = [c for c in dst_cols if c in src_cols]
                if not cols:
                    continue  # table inconnue de cette version
                names = ", ".join(f'"{c}"' for c in cols)
                insert = (f'INSERT OR IGNORE INTO "{table}" ({names}) '
                          f'VALUES ({", ".join("?" for _ in cols)})')
                try:
                    rows = src.execute(f'SELECT {names} FROM "{table}"').fetchall()
                    lost = 0
                except sqlite3.DatabaseError:
                    # lecture ligne par ligne pour contourner les pages abimees
                    rows, lost = [], 0
                    try:
                        top = src.execute(f'SELECT max(rowid) FROM "{table}"').fetchone()[0] or 0
                    except sqlite3.DatabaseError:
                        top = 0
                    for rowid in range(1, min(top, max_rows) + 1):
                        try:
                            row = src.execute(f'SELECT {names} FROM "{table}" WHERE rowid=?',
                                              (rowid,)).fetchone()
                            if row is not None:
                                rows.append(row)
                        except sqlite3.DatabaseError:
                            lost += 1
                copied = 0
                for row in rows:
                    try:
                        dst.execute(insert, row)
                        copied += 1
                    except sqlite3.DatabaseError:
                        lost += 1
                summary.append(f"{table}={copied}" + (f" ({lost} perdues)" if lost else ""))
        finally:
            src.close()
        return ", ".join(summary) or "aucune donnee"

    # ------------------------------------------------------------ primitives
    def query(self, sql: str, params: Iterable = ()) -> list[dict]:
        with self._lock:
            cur = self._conn.execute(sql, tuple(params))
            return [dict(r) for r in cur.fetchall()]

    def one(self, sql: str, params: Iterable = ()) -> dict | None:
        rows = self.query(sql, params)
        return rows[0] if rows else None

    def execute(self, sql: str, params: Iterable = ()) -> sqlite3.Cursor:
        with self._lock:
            cur = self._conn.execute(sql, tuple(params))
            self._conn.commit()
            return cur

    def close(self) -> None:
        with self._lock:
            try:
                self._conn.commit()
                self._conn.close()
            except sqlite3.Error:
                pass

    # ------------------------------------------------------------ parametres
    def _seed_settings(self) -> None:
        for key, value in DEFAULT_SETTINGS.items():
            self.execute("INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)", (key, value))

    def get_settings(self) -> dict[str, str]:
        base = dict(DEFAULT_SETTINGS)
        for row in self.query("SELECT key, value FROM settings"):
            base[row["key"]] = row["value"]
        return base

    def set_setting(self, key: str, value: Any) -> None:
        if isinstance(value, bool):
            value = "1" if value else "0"
        self.execute(
            "INSERT INTO settings(key, value) VALUES(?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (str(key), str(value)),
        )

    # --------------------------------------------------------------- pistes
    def upsert_track(self, track: dict) -> str:
        """Insere ou met a jour une piste et renvoie son identifiant."""
        tid = track.get("id")
        if not tid:
            raise CatMusicError("Piste invalide (identifiant manquant)", "bad_track")
        meta = track.get("meta") or {}
        if not isinstance(meta, str):
            meta = json.dumps(meta, ensure_ascii=False)
        existing = self.one("SELECT id FROM tracks WHERE id = ?", (tid,))
        if existing:
            self.execute(
                """UPDATE tracks SET title=?, artist=?, album=?, duration=?,
                       cover=COALESCE(NULLIF(?,''), cover),
                       url=COALESCE(NULLIF(?,''), url),
                       file_path=COALESCE(NULLIF(?,''), file_path),
                       meta=? WHERE id=?""",
                (
                    track.get("title") or "Sans titre", track.get("artist") or "",
                    track.get("album") or "", float(track.get("duration") or 0),
                    track.get("cover") or "", track.get("url") or "",
                    track.get("file_path") or "", meta, tid,
                ),
            )
        else:
            self.execute(
                """INSERT INTO tracks(id, source, source_id, title, artist, album,
                       duration, cover, url, file_path, meta, added_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    tid, track.get("source") or "youtube", track.get("source_id") or "",
                    track.get("title") or "Sans titre", track.get("artist") or "",
                    track.get("album") or "", float(track.get("duration") or 0),
                    track.get("cover") or "", track.get("url") or "",
                    track.get("file_path") or "", meta, time.time(),
                ),
            )
        return tid

    def get_track(self, track_id: str) -> dict | None:
        row = self.one("SELECT * FROM tracks WHERE id = ?", (track_id,))
        return self._hydrate(row) if row else None

    def get_tracks(self, ids: list[str]) -> list[dict]:
        if not ids:
            return []
        marks = ",".join("?" * len(ids))
        rows = self.query(f"SELECT * FROM tracks WHERE id IN ({marks})", ids)
        by_id = {r["id"]: self._hydrate(r) for r in rows}
        return [by_id[i] for i in ids if i in by_id]

    def delete_track(self, track_id: str) -> None:
        self.execute("DELETE FROM tracks WHERE id = ?", (track_id,))

    def library(self, limit: int = 500, offset: int = 0, search: str = "") -> list[dict]:
        if search:
            like = f"%{search}%"
            rows = self.query(
                """SELECT * FROM tracks WHERE title LIKE ? OR artist LIKE ? OR album LIKE ?
                   ORDER BY added_at DESC LIMIT ? OFFSET ?""",
                (like, like, like, limit, offset),
            )
        else:
            rows = self.query(
                "SELECT * FROM tracks ORDER BY added_at DESC LIMIT ? OFFSET ?", (limit, offset)
            )
        return [self._hydrate(r) for r in rows]

    def local_tracks(self) -> list[dict]:
        rows = self.query(
            "SELECT * FROM tracks WHERE file_path != '' ORDER BY added_at DESC"
        )
        return [self._hydrate(r) for r in rows]

    def _hydrate(self, row: dict) -> dict:
        track = dict(row)
        try:
            track["meta"] = json.loads(track.get("meta") or "{}")
        except (ValueError, TypeError):
            track["meta"] = {}
        track["favorite"] = bool(
            self.one("SELECT 1 FROM favorites WHERE track_id = ?", (track["id"],))
        )
        return track

    # ------------------------------------------------------------- favoris
    def toggle_favorite(self, track_id: str) -> bool:
        if not self.get_track(track_id):
            raise CatMusicError("Cette piste n'existe pas dans la bibliothèque", "not_found")
        if self.one("SELECT 1 FROM favorites WHERE track_id = ?", (track_id,)):
            self.execute("DELETE FROM favorites WHERE track_id = ?", (track_id,))
            return False
        self.execute(
            "INSERT INTO favorites(track_id, added_at) VALUES(?, ?)", (track_id, time.time())
        )
        return True

    def favorites(self) -> list[dict]:
        rows = self.query(
            """SELECT t.* FROM favorites f JOIN tracks t ON t.id = f.track_id
               ORDER BY f.added_at DESC"""
        )
        return [self._hydrate(r) for r in rows]

    # ----------------------------------------------------------- historique
    def add_history(self, track_id: str, seconds: float = 0) -> None:
        self.execute(
            "INSERT INTO history(track_id, played_at, seconds) VALUES(?,?,?)",
            (track_id, time.time(), float(seconds or 0)),
        )
        # Conserve les 1000 dernieres ecoutes
        self.execute(
            "DELETE FROM history WHERE id NOT IN "
            "(SELECT id FROM history ORDER BY played_at DESC LIMIT 1000)"
        )

    def history(self, limit: int = 100) -> list[dict]:
        rows = self.query(
            """SELECT t.*, MAX(h.played_at) AS played_at, COUNT(h.id) AS plays
               FROM history h JOIN tracks t ON t.id = h.track_id
               GROUP BY t.id ORDER BY played_at DESC LIMIT ?""",
            (limit,),
        )
        out = []
        for row in rows:
            track = self._hydrate(row)
            track["played_at"] = row["played_at"]
            track["plays"] = row["plays"]
            out.append(track)
        return out

    def most_played(self, limit: int = 20) -> list[dict]:
        rows = self.query(
            """SELECT t.*, COUNT(h.id) AS plays FROM history h
               JOIN tracks t ON t.id = h.track_id
               GROUP BY t.id ORDER BY plays DESC, MAX(h.played_at) DESC LIMIT ?""",
            (limit,),
        )
        out = []
        for row in rows:
            track = self._hydrate(row)
            track["plays"] = row["plays"]
            out.append(track)
        return out

    def top_artists(self, limit: int = 8) -> list[dict]:
        return self.query(
            """SELECT t.artist AS artist, COUNT(h.id) AS plays, MAX(t.cover) AS cover
               FROM history h JOIN tracks t ON t.id = h.track_id
               WHERE t.artist != '' GROUP BY LOWER(t.artist)
               ORDER BY plays DESC LIMIT ?""",
            (limit,),
        )

    def clear_history(self) -> None:
        self.execute("DELETE FROM history")

    # ------------------------------------------------------------ playlists
    def create_playlist(self, name: str, description: str = "", cover: str = "") -> dict:
        name = (name or "").strip()
        if not name:
            raise CatMusicError("Le nom de la playlist ne peut pas être vide", "bad_name")
        now = time.time()
        cur = self.execute(
            """INSERT INTO playlists(name, description, cover, created_at, updated_at)
               VALUES(?,?,?,?,?)""",
            (name, description or "", cover or "", now, now),
        )
        return self.get_playlist(cur.lastrowid)

    def update_playlist(self, playlist_id: int, **fields) -> dict:
        allowed = {k: v for k, v in fields.items() if k in ("name", "description", "cover")}
        if "name" in allowed and not (allowed["name"] or "").strip():
            raise CatMusicError("Le nom de la playlist ne peut pas être vide", "bad_name")
        if allowed:
            sets = ", ".join(f"{k}=?" for k in allowed)
            self.execute(
                f"UPDATE playlists SET {sets}, updated_at=? WHERE id=?",
                (*allowed.values(), time.time(), playlist_id),
            )
        return self.get_playlist(playlist_id)

    def delete_playlist(self, playlist_id: int) -> None:
        self.execute("DELETE FROM playlist_tracks WHERE playlist_id = ?", (playlist_id,))
        self.execute("DELETE FROM spotify_links WHERE playlist_id = ?", (playlist_id,))
        self.execute("DELETE FROM playlists WHERE id = ?", (playlist_id,))

    def playlists(self) -> list[dict]:
        rows = self.query(
            """SELECT p.*, COUNT(pt.track_id) AS count,
                      COALESCE(SUM(t.duration), 0) AS total_duration
               FROM playlists p
               LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
               LEFT JOIN tracks t ON t.id = pt.track_id
               GROUP BY p.id ORDER BY p.updated_at DESC"""
        )
        for row in rows:
            if not row["cover"]:
                first = self.one(
                    """SELECT t.cover FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id
                       WHERE pt.playlist_id = ? AND t.cover != ''
                       ORDER BY pt.position LIMIT 1""",
                    (row["id"],),
                )
                row["cover"] = first["cover"] if first else ""
        return rows

    def get_playlist(self, playlist_id: int) -> dict:
        row = self.one("SELECT * FROM playlists WHERE id = ?", (playlist_id,))
        if not row:
            raise CatMusicError("Playlist introuvable", "not_found")
        tracks = self.query(
            """SELECT t.*, pt.position FROM playlist_tracks pt
               JOIN tracks t ON t.id = pt.track_id
               WHERE pt.playlist_id = ? ORDER BY pt.position""",
            (playlist_id,),
        )
        row["tracks"] = [self._hydrate(t) for t in tracks]
        row["count"] = len(row["tracks"])
        row["total_duration"] = sum(t.get("duration") or 0 for t in row["tracks"])
        if not row["cover"]:
            covers = [t["cover"] for t in row["tracks"] if t.get("cover")]
            row["cover"] = covers[0] if covers else ""
        return row

    def add_to_playlist(self, playlist_id: int, track: dict) -> dict:
        self.get_playlist(playlist_id)  # valide l'existence
        track_id = self.upsert_track(track)
        if self.one(
            "SELECT 1 FROM playlist_tracks WHERE playlist_id=? AND track_id=?",
            (playlist_id, track_id),
        ):
            raise CatMusicError("Cette piste est déjà dans la playlist", "duplicate")
        row = self.one(
            "SELECT COALESCE(MAX(position), -1) AS p FROM playlist_tracks WHERE playlist_id=?",
            (playlist_id,),
        )
        self.execute(
            "INSERT INTO playlist_tracks(playlist_id, track_id, position, added_at) VALUES(?,?,?,?)",
            (playlist_id, track_id, (row["p"] if row else -1) + 1, time.time()),
        )
        self.execute("UPDATE playlists SET updated_at=? WHERE id=?", (time.time(), playlist_id))
        return self.get_playlist(playlist_id)

    def remove_from_playlist(self, playlist_id: int, track_id: str) -> dict:
        self.execute(
            "DELETE FROM playlist_tracks WHERE playlist_id=? AND track_id=?",
            (playlist_id, track_id),
        )
        self._renumber(playlist_id)
        self.execute("UPDATE playlists SET updated_at=? WHERE id=?", (time.time(), playlist_id))
        return self.get_playlist(playlist_id)

    def reorder_playlist(self, playlist_id: int, track_ids: list[str]) -> dict:
        for index, tid in enumerate(track_ids):
            self.execute(
                "UPDATE playlist_tracks SET position=? WHERE playlist_id=? AND track_id=?",
                (index, playlist_id, tid),
            )
        self._renumber(playlist_id)
        return self.get_playlist(playlist_id)

    def set_playlist_tracks(self, playlist_id: int, track_ids: list[str]) -> None:
        """Remplace tout le contenu d'une playlist (doublons ignores)."""
        now = time.time()
        seen: set[str] = set()
        with self._lock:
            self._conn.execute("DELETE FROM playlist_tracks WHERE playlist_id=?", (playlist_id,))
            for tid in track_ids:
                if tid in seen:
                    continue
                seen.add(tid)
                self._conn.execute(
                    "INSERT INTO playlist_tracks(playlist_id, track_id, position, added_at)"
                    " VALUES(?,?,?,?)",
                    (playlist_id, tid, len(seen) - 1, now),
                )
            self._conn.execute("UPDATE playlists SET updated_at=? WHERE id=?", (now, playlist_id))
            self._conn.commit()

    # -------------------------------------------------------------- Spotify
    def get_spotify_match(self, spotify_id: str) -> dict | None:
        if not spotify_id:
            return None
        row = self.one(
            "SELECT t.* FROM spotify_matches m JOIN tracks t ON t.id = m.track_id"
            " WHERE m.spotify_id = ?", (spotify_id,))
        return self._hydrate(row) if row else None

    def save_spotify_match(self, spotify_id: str, track_id: str) -> None:
        self.execute(
            "INSERT INTO spotify_matches(spotify_id, track_id, matched_at) VALUES(?,?,?) "
            "ON CONFLICT(spotify_id) DO UPDATE SET track_id=excluded.track_id,"
            " matched_at=excluded.matched_at",
            (spotify_id, track_id, time.time()),
        )

    def _hydrate_link(self, row: dict | None) -> dict | None:
        if not row:
            return None
        link = dict(row)
        try:
            link["missing"] = json.loads(link.get("missing") or "[]")
        except (ValueError, TypeError):
            link["missing"] = []
        return link

    def spotify_link(self, playlist_id: int) -> dict | None:
        return self._hydrate_link(
            self.one("SELECT * FROM spotify_links WHERE playlist_id=?", (playlist_id,)))

    def spotify_link_by_source(self, source: str) -> dict | None:
        return self._hydrate_link(
            self.one("SELECT * FROM spotify_links WHERE source=?", (source,)))

    def spotify_links(self) -> list[dict]:
        rows = self.query(
            "SELECT l.* FROM spotify_links l JOIN playlists p ON p.id = l.playlist_id"
            " ORDER BY l.synced_at DESC")
        return [self._hydrate_link(r) for r in rows]

    def save_spotify_link(self, playlist_id: int, source: str, name: str, url: str,
                          total: int, missing: list) -> None:
        self.execute(
            """INSERT INTO spotify_links(playlist_id, source, name, url, synced_at, total, missing)
               VALUES(?,?,?,?,?,?,?)
               ON CONFLICT(playlist_id) DO UPDATE SET source=excluded.source,
                 name=excluded.name, url=excluded.url, synced_at=excluded.synced_at,
                 total=excluded.total, missing=excluded.missing""",
            (playlist_id, source, name, url, time.time(), total,
             json.dumps(missing, ensure_ascii=False)),
        )

    def _renumber(self, playlist_id: int) -> None:
        rows = self.query(
            "SELECT track_id FROM playlist_tracks WHERE playlist_id=? ORDER BY position",
            (playlist_id,),
        )
        for index, row in enumerate(rows):
            self.execute(
                "UPDATE playlist_tracks SET position=? WHERE playlist_id=? AND track_id=?",
                (index, playlist_id, row["track_id"]),
            )

    # ---------------------------------------------------------- cache paroles
    # ========================================================= mode Video
    def upsert_video(self, video: dict) -> str:
        """Insere ou met a jour un clip et renvoie son identifiant."""
        vid = video.get("id")
        if not vid:
            raise CatMusicError("Clip invalide (identifiant manquant)", "bad_video")
        meta = video.get("meta") or {}
        if not isinstance(meta, str):
            meta = json.dumps(meta, ensure_ascii=False)
        if self.one("SELECT id FROM videos WHERE id = ?", (vid,)):
            self.execute(
                """UPDATE videos SET title=?, artist=?, duration=?,
                       thumbnail=COALESCE(NULLIF(?,''), thumbnail),
                       url=COALESCE(NULLIF(?,''), url),
                       meta=? WHERE id=?""",
                (
                    video.get("title") or "Sans titre", video.get("artist") or "",
                    float(video.get("duration") or 0), video.get("thumbnail") or "",
                    video.get("url") or "", meta, vid,
                ),
            )
        else:
            self.execute(
                """INSERT INTO videos(id, source, source_id, title, artist,
                       duration, thumbnail, url, meta, added_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?)""",
                (
                    vid, video.get("source") or "youtube", video.get("source_id") or "",
                    video.get("title") or "Sans titre", video.get("artist") or "",
                    float(video.get("duration") or 0), video.get("thumbnail") or "",
                    video.get("url") or "", meta, time.time(),
                ),
            )
        return vid

    def _hydrate_video(self, row: dict) -> dict:
        video = dict(row)
        try:
            video["meta"] = json.loads(video.get("meta") or "{}")
        except (ValueError, TypeError):
            video["meta"] = {}
        video["favorite"] = bool(
            self.one("SELECT 1 FROM video_favorites WHERE video_id = ?", (video["id"],))
        )
        return video

    def get_video(self, video_id: str) -> dict | None:
        row = self.one("SELECT * FROM videos WHERE id = ?", (video_id,))
        return self._hydrate_video(row) if row else None

    def decorate_videos(self, videos: list[dict]) -> list[dict]:
        """Marque les clips deja connus comme favoris, sans les enregistrer."""
        known = {
            row["video_id"]
            for row in self.query("SELECT video_id FROM video_favorites")
        }
        for video in videos:
            video["favorite"] = video.get("id") in known
        return videos

    def toggle_video_favorite(self, video_id: str) -> bool:
        if not self.get_video(video_id):
            raise CatMusicError("Ce clip n'est pas connu de l'application", "not_found")
        if self.one("SELECT 1 FROM video_favorites WHERE video_id = ?", (video_id,)):
            self.execute("DELETE FROM video_favorites WHERE video_id = ?", (video_id,))
            return False
        self.execute(
            "INSERT INTO video_favorites(video_id, added_at) VALUES(?, ?)",
            (video_id, time.time()),
        )
        return True

    def video_favorites(self) -> list[dict]:
        rows = self.query(
            """SELECT v.* FROM video_favorites f JOIN videos v ON v.id = f.video_id
               ORDER BY f.added_at DESC"""
        )
        return [self._hydrate_video(r) for r in rows]

    def add_video_history(self, video_id: str, seconds: float = 0) -> None:
        if not self.one("SELECT 1 FROM videos WHERE id = ?", (video_id,)):
            return
        last = self.one(
            "SELECT id, watched_at FROM video_history WHERE video_id = ? "
            "ORDER BY watched_at DESC LIMIT 1",
            (video_id,),
        )
        now = time.time()
        # Un meme clip revu dans l'heure met a jour l'entree au lieu d'en creer une
        if last and now - float(last["watched_at"]) < 3600:
            self.execute(
                "UPDATE video_history SET watched_at = ?, seconds = ? WHERE id = ?",
                (now, float(seconds or 0), last["id"]),
            )
            return
        self.execute(
            "INSERT INTO video_history(video_id, watched_at, seconds) VALUES(?,?,?)",
            (video_id, now, float(seconds or 0)),
        )

    def video_history(self, limit: int = 100) -> list[dict]:
        rows = self.query(
            """SELECT v.*, h.watched_at, h.seconds FROM video_history h
               JOIN videos v ON v.id = h.video_id
               ORDER BY h.watched_at DESC LIMIT ?""",
            (limit,),
        )
        return [self._hydrate_video(r) for r in rows]

    def recent_videos(self, limit: int = 12) -> list[dict]:
        """Clips vus recemment, une seule fois chacun."""
        rows = self.query(
            """SELECT v.*, MAX(h.watched_at) AS watched_at FROM video_history h
               JOIN videos v ON v.id = h.video_id
               GROUP BY v.id ORDER BY watched_at DESC LIMIT ?""",
            (limit,),
        )
        return [self._hydrate_video(r) for r in rows]

    def clear_video_history(self) -> None:
        self.execute("DELETE FROM video_history")

    def delete_video(self, video_id: str) -> None:
        self.execute("DELETE FROM videos WHERE id = ?", (video_id,))

    # ------------------------------------------------------- cache paroles
    def cache_lyrics(self, track_id: str, synced: str, plain: str, source: str = "lrclib") -> None:
        self.execute(
            """INSERT INTO lyrics_cache(track_id, synced, plain, source, fetched_at)
               VALUES(?,?,?,?,?)
               ON CONFLICT(track_id) DO UPDATE SET
                 synced=excluded.synced, plain=excluded.plain,
                 source=excluded.source, fetched_at=excluded.fetched_at""",
            (track_id, synced or "", plain or "", source, time.time()),
        )

    def get_cached_lyrics(self, track_id: str) -> dict | None:
        return self.one("SELECT * FROM lyrics_cache WHERE track_id = ?", (track_id,))

    # --------------------------------------------------------- cache recherche
    def cache_search(self, query: str, payload: list, ttl: int = 3600) -> None:
        self.execute(
            """INSERT INTO search_cache(query, payload, created_at) VALUES(?,?,?)
               ON CONFLICT(query) DO UPDATE SET
                 payload=excluded.payload, created_at=excluded.created_at""",
            (query, json.dumps(payload, ensure_ascii=False), time.time()),
        )

    def get_cached_search(self, query: str, ttl: int = 3600) -> list | None:
        row = self.one("SELECT * FROM search_cache WHERE query = ?", (query,))
        if not row or (time.time() - row["created_at"]) > ttl:
            return None
        try:
            return json.loads(row["payload"])
        except ValueError:
            return None

    def stats(self) -> dict:
        def count(sql: str) -> int:
            row = self.one(sql)
            return int(row["n"]) if row else 0

        listened = self.one("SELECT COALESCE(SUM(seconds),0) AS s FROM history")
        return {
            "tracks": count("SELECT COUNT(*) AS n FROM tracks"),
            "playlists": count("SELECT COUNT(*) AS n FROM playlists"),
            "favorites": count("SELECT COUNT(*) AS n FROM favorites"),
            "plays": count("SELECT COUNT(*) AS n FROM history"),
            "seconds_listened": float(listened["s"] if listened else 0),
        }
