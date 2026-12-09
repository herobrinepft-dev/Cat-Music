"""Etat du lecteur : file d'attente, aleatoire, repetition, piste courante.

La lecture audio elle-meme est assuree par l'element <audio> de l'interface
(flux servi par le serveur local). Ce module est la source de verite de
l'ordre de lecture, cote Python, et persiste l'etat utile.
"""
from __future__ import annotations

import random
import threading
import time

from .utils import get_logger

log = get_logger("player")

REPEAT_MODES = ("off", "one", "all")


class QueuePlayer:
    """File d'attente avec lecture aleatoire et repetition."""

    def __init__(self, db=None) -> None:
        self.db = db
        self._lock = threading.RLock()
        self.queue: list[dict] = []        # ordre d'origine
        self.order: list[int] = []         # indices de lecture (melanges ou non)
        self.cursor: int = -1              # position dans self.order
        self.shuffle: bool = False
        self.repeat: str = "off"
        self.volume: float = 0.8
        self.position: float = 0.0         # secondes, remontees par l'interface
        self.playing: bool = False
        self.context: dict = {}            # {type: 'playlist'|'search'|..., id, name}
        self._started_at: float = 0.0

        if db:
            settings = db.get_settings()
            self.shuffle = settings.get("shuffle") == "1"
            self.repeat = settings.get("repeat", "off")
            try:
                self.volume = max(0.0, min(float(settings.get("volume", 0.8)), 1.0))
            except (TypeError, ValueError):
                self.volume = 0.8

    # -------------------------------------------------------------- lecture
    def _rebuild_order(self, keep_current: bool = True) -> None:
        """Recalcule l'ordre de lecture selon le mode aleatoire."""
        current = self.current_index
        indices = list(range(len(self.queue)))
        if self.shuffle:
            random.shuffle(indices)
            if keep_current and current is not None and current in indices:
                indices.remove(current)
                indices.insert(0, current)
                self.cursor = 0
            else:
                self.cursor = 0 if indices else -1
        else:
            self.order = indices
            if keep_current and current is not None:
                self.cursor = current
            else:
                self.cursor = 0 if indices else -1
            return
        self.order = indices

    @property
    def current_index(self) -> int | None:
        """Index dans self.queue de la piste en cours."""
        if 0 <= self.cursor < len(self.order):
            index = self.order[self.cursor]
            if 0 <= index < len(self.queue):
                return index
        return None

    @property
    def current(self) -> dict | None:
        index = self.current_index
        return self.queue[index] if index is not None else None

    # ---------------------------------------------------------------- file
    def set_queue(self, tracks: list[dict], start: int = 0, context: dict | None = None) -> dict | None:
        """Remplace la file d'attente et demarre a l'index demande."""
        with self._lock:
            self.queue = [dict(t) for t in tracks if t]
            self.context = context or {}
            self._rebuild_order(keep_current=False)
            if not self.queue:
                self.cursor = -1
                return None
            start = max(0, min(int(start or 0), len(self.queue) - 1))
            if self.shuffle:
                # la piste choisie passe en tete de l'ordre melange
                if start in self.order:
                    self.order.remove(start)
                self.order.insert(0, start)
                self.cursor = 0
            else:
                self.cursor = start
            return self.current

    def enqueue(self, tracks: list[dict], next_up: bool = False) -> int:
        """Ajoute des pistes a la file (a la suite ou juste apres la courante)."""
        with self._lock:
            added = 0
            for track in tracks:
                if not track:
                    continue
                self.queue.append(dict(track))
                new_index = len(self.queue) - 1
                if next_up and self.cursor >= 0:
                    self.order.insert(self.cursor + 1 + added, new_index)
                else:
                    self.order.append(new_index)
                added += 1
            if self.cursor < 0 and self.order:
                self.cursor = 0
            return added

    def remove_at(self, index: int) -> bool:
        """Retire une piste de la file par son index dans self.queue."""
        with self._lock:
            if not (0 <= index < len(self.queue)):
                return False
            current = self.current_index
            self.queue.pop(index)
            new_order = []
            for value in self.order:
                if value == index:
                    continue
                new_order.append(value - 1 if value > index else value)
            self.order = new_order
            if current is not None and current != index:
                target = current - 1 if current > index else current
                if target in self.order:
                    self.cursor = self.order.index(target)
            else:
                self.cursor = min(self.cursor, len(self.order) - 1)
            return True

    def move(self, from_pos: int, to_pos: int) -> bool:
        """Deplace une piste dans l'ordre de lecture affiche."""
        with self._lock:
            if not (0 <= from_pos < len(self.order)) or not (0 <= to_pos < len(self.order)):
                return False
            current = self.current_index
            value = self.order.pop(from_pos)
            self.order.insert(to_pos, value)
            if current is not None and current in self.order:
                self.cursor = self.order.index(current)
            return True

    def clear(self) -> None:
        with self._lock:
            self.queue, self.order, self.cursor = [], [], -1
            self.context = {}
            self.playing = False
            self.position = 0.0

    # --------------------------------------------------------- navigation
    def next(self, manual: bool = False) -> dict | None:
        """Piste suivante. `manual` ignore la repetition d'un seul morceau."""
        with self._lock:
            if not self.order:
                return None
            if self.repeat == "one" and not manual:
                return self.current
            if self.cursor + 1 < len(self.order):
                self.cursor += 1
                return self.current
            if self.repeat == "all" or (manual and self.order):
                if self.shuffle:
                    self._rebuild_order(keep_current=False)
                self.cursor = 0
                return self.current
            return None  # fin de la file

    def previous(self) -> dict | None:
        with self._lock:
            if not self.order:
                return None
            # Si on est a plus de 3 s du debut, on revient au debut de la piste
            if self.position > 3:
                return self.current
            if self.cursor > 0:
                self.cursor -= 1
            elif self.repeat == "all":
                self.cursor = len(self.order) - 1
            return self.current

    def jump(self, order_pos: int) -> dict | None:
        with self._lock:
            if 0 <= order_pos < len(self.order):
                self.cursor = order_pos
                return self.current
            return None

    def jump_to_track(self, track_id: str) -> dict | None:
        with self._lock:
            for pos, index in enumerate(self.order):
                if self.queue[index].get("id") == track_id:
                    self.cursor = pos
                    return self.current
            return None

    # ------------------------------------------------------------- reglages
    def set_shuffle(self, enabled: bool) -> bool:
        with self._lock:
            self.shuffle = bool(enabled)
            self._rebuild_order(keep_current=True)
            if self.db:
                self.db.set_setting("shuffle", "1" if self.shuffle else "0")
            return self.shuffle

    def cycle_repeat(self) -> str:
        with self._lock:
            index = REPEAT_MODES.index(self.repeat) if self.repeat in REPEAT_MODES else 0
            self.repeat = REPEAT_MODES[(index + 1) % len(REPEAT_MODES)]
            if self.db:
                self.db.set_setting("repeat", self.repeat)
            return self.repeat

    def set_repeat(self, mode: str) -> str:
        with self._lock:
            if mode in REPEAT_MODES:
                self.repeat = mode
                if self.db:
                    self.db.set_setting("repeat", mode)
            return self.repeat

    def set_volume(self, volume: float) -> float:
        with self._lock:
            try:
                self.volume = max(0.0, min(float(volume), 1.0))
            except (TypeError, ValueError):
                pass
            if self.db:
                self.db.set_setting("volume", f"{self.volume:.3f}")
            return self.volume

    # --------------------------------------------------------------- etat
    def mark_started(self) -> None:
        self._started_at = time.time()
        self.playing = True

    def mark_finished(self) -> None:
        """Enregistre l'ecoute dans l'historique si elle est significative."""
        track = self.current
        if not track or not self.db or not self._started_at:
            return
        listened = max(self.position, time.time() - self._started_at)
        duration = float(track.get("duration") or 0)
        if listened >= 20 or (duration and listened >= duration * 0.4):
            try:
                self.db.add_history(track["id"], listened)
            except Exception as exc:  # noqa: BLE001
                log.debug("Historique non enregistre : %s", exc)
        self._started_at = 0.0

    def state(self) -> dict:
        """Etat complet, consomme par l'interface."""
        with self._lock:
            visible = [self.queue[i] for i in self.order if 0 <= i < len(self.queue)]
            return {
                "queue": visible,
                "cursor": self.cursor,
                "current": self.current,
                "shuffle": self.shuffle,
                "repeat": self.repeat,
                "volume": self.volume,
                "position": self.position,
                "playing": self.playing,
                "context": self.context,
                "has_next": self.cursor + 1 < len(self.order) or self.repeat == "all",
                "has_previous": self.cursor > 0 or self.repeat == "all",
            }
