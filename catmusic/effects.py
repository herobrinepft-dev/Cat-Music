"""Catalogue des effets audio et traduction vers les filtres FFmpeg.

Ce module est la **source unique de verite** des effets : identifiants,
libelles, parametres, bornes et valeurs par defaut. L'interface construit la
chaine temps reel (Web Audio) a partir de ce catalogue, et ce meme catalogue
sert a generer une chaine de filtres FFmpeg pour l'export d'un fichier.

Ajouter un effet
----------------
1. Ajouter une entree dans EFFECTS (id, nom, parametres).
2. Ajouter sa traduction FFmpeg dans _FFMPEG_BUILDERS (export fichier).
3. Ajouter son constructeur Web Audio dans web/js/effects.js (temps reel).
"""
from __future__ import annotations

import json
from typing import Any, Callable

from .utils import CatMusicError, get_logger

log = get_logger("effects")


def _param(key: str, label: str, minimum: float, maximum: float, default: float,
           step: float = 0.01, unit: str = "", hint: str = "") -> dict:
    return {
        "key": key, "label": label, "min": minimum, "max": maximum,
        "default": default, "step": step, "unit": unit, "hint": hint,
    }


# Bandes de l'egaliseur graphique (Hz)
EQ_BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]

EFFECTS: list[dict] = [
    {
        "id": "equalizer",
        "name": "Égaliseur",
        "icon": "sliders",
        "description": "Égaliseur graphique 10 bandes, de 32 Hz à 16 kHz.",
        "params": [
            _param(f"b{i}", f"{(f'{hz // 1000} kHz' if hz >= 1000 else f'{hz} Hz')}",
                   -12, 12, 0, 0.5, "dB")
            for i, hz in enumerate(EQ_BANDS)
        ],
    },
    {
        "id": "bass_boost",
        "name": "Bass Boost",
        "icon": "bass",
        "description": "Amplification des basses fréquences.",
        "params": [
            _param("gain", "Intensité", 0, 18, 8, 0.5, "dB"),
            _param("freq", "Fréquence", 40, 250, 110, 5, "Hz"),
        ],
    },
    {
        "id": "treble_boost",
        "name": "Treble Boost",
        "icon": "treble",
        "description": "Amplification des aigus pour plus de clarté.",
        "params": [
            _param("gain", "Intensité", 0, 15, 6, 0.5, "dB"),
            _param("freq", "Fréquence", 2000, 12000, 6000, 100, "Hz"),
        ],
    },
    {
        "id": "vocal_boost",
        "name": "Vocal Boost",
        "icon": "mic",
        "description": "Met les voix en avant et réduit légèrement les extrêmes.",
        "params": [
            _param("gain", "Intensité", 0, 12, 6, 0.5, "dB"),
            _param("freq", "Centre", 800, 4000, 2200, 50, "Hz"),
        ],
    },
    {
        "id": "audio_8d",
        "name": "8D Audio",
        "icon": "rotate",
        "description": "Le son tourne réellement autour de l'auditeur (panoramique continu).",
        "params": [
            _param("speed", "Vitesse de rotation", 0.05, 1.5, 0.22, 0.01, "tr/s"),
            _param("width", "Rayon", 0.2, 1.0, 0.85, 0.05, ""),
            _param("depth", "Profondeur", 0.0, 1.0, 0.5, 0.05, ""),
        ],
    },
    {
        "id": "audio_3d",
        "name": "3D Audio",
        "icon": "cube",
        "description": "Spatialisation immersive avec élévation et distance.",
        "params": [
            _param("width", "Largeur", 0.0, 1.0, 0.7, 0.05, ""),
            _param("elevation", "Élévation", -1.0, 1.0, 0.35, 0.05, ""),
            _param("distance", "Distance", 0.5, 3.0, 1.2, 0.1, ""),
        ],
    },
    {
        "id": "virtualizer",
        "name": "Virtualizer",
        "icon": "expand",
        "description": "Élargissement stéréo par traitement milieu/côtés.",
        "params": [_param("width", "Largeur stéréo", 0.0, 2.5, 1.6, 0.05, "×")],
    },
    {
        "id": "reverb",
        "name": "Reverb",
        "icon": "waves",
        "description": "Réverbération de salle, du petit studio à la cathédrale.",
        "params": [
            _param("mix", "Niveau", 0.0, 1.0, 0.35, 0.05, ""),
            _param("decay", "Longueur", 0.3, 6.0, 2.2, 0.1, "s"),
            _param("damping", "Amortissement", 0.0, 1.0, 0.4, 0.05, ""),
        ],
    },
    {
        "id": "echo",
        "name": "Echo",
        "icon": "echo",
        "description": "Répétitions rythmiques du signal.",
        "params": [
            _param("mix", "Niveau", 0.0, 1.0, 0.3, 0.05, ""),
            _param("time", "Délai", 0.05, 1.2, 0.33, 0.01, "s"),
            _param("feedback", "Répétitions", 0.0, 0.85, 0.35, 0.05, ""),
        ],
    },
    {
        "id": "nightcore",
        "name": "Nightcore",
        "icon": "fast",
        "description": "Accélère la lecture et monte la hauteur du son.",
        "params": [_param("rate", "Vitesse", 1.0, 1.6, 1.25, 0.01, "×")],
        "exclusive": "speed",
    },
    {
        "id": "slowed",
        "name": "Slowed + Reverb",
        "icon": "slow",
        "description": "Ralentit la lecture, baisse la hauteur et ajoute de l'espace.",
        "params": [
            _param("rate", "Vitesse", 0.6, 1.0, 0.85, 0.01, "×"),
            _param("mix", "Réverbération", 0.0, 1.0, 0.45, 0.05, ""),
        ],
        "exclusive": "speed",
    },
    {
        "id": "mono",
        "name": "Mono",
        "icon": "mono",
        "description": "Fusionne les canaux gauche et droit en un signal unique.",
        "params": [_param("amount", "Dosage", 0.0, 1.0, 1.0, 0.05, "")],
    },
]

EFFECT_IDS = [e["id"] for e in EFFECTS]

PRESETS: list[dict] = [
    {"id": "normal", "name": "Normal", "icon": "check",
     "description": "Aucun effet, son d'origine.", "effects": {}},
    {"id": "bass", "name": "Bass Boost", "icon": "bass",
     "description": "Basses profondes et présentes.",
     "effects": {"bass_boost": {"gain": 10, "freq": 100},
                 "equalizer": {"b0": 5, "b1": 4, "b2": 2}}},
    {"id": "8d", "name": "8D Audio", "icon": "rotate",
     "description": "Le son tourne autour de votre tête.",
     "effects": {"audio_8d": {"speed": 0.22, "width": 0.9, "depth": 0.6},
                 "reverb": {"mix": 0.25, "decay": 2.0, "damping": 0.4},
                 "bass_boost": {"gain": 5, "freq": 110}}},
    {"id": "spatial", "name": "Spatial", "icon": "cube",
     "description": "Scène large et aérée.",
     "effects": {"audio_3d": {"width": 0.8, "elevation": 0.4, "distance": 1.3},
                 "virtualizer": {"width": 1.8},
                 "reverb": {"mix": 0.22, "decay": 1.8, "damping": 0.5}}},
    {"id": "nightcore", "name": "Nightcore", "icon": "fast",
     "description": "Plus rapide, plus aigu.",
     "effects": {"nightcore": {"rate": 1.25},
                 "treble_boost": {"gain": 4, "freq": 6000}}},
    {"id": "slowed", "name": "Slowed + Reverb", "icon": "slow",
     "description": "Ralenti et enveloppant.",
     "effects": {"slowed": {"rate": 0.85, "mix": 0.5},
                 "reverb": {"mix": 0.5, "decay": 3.2, "damping": 0.3},
                 "bass_boost": {"gain": 4, "freq": 90}}},
]


def default_state() -> dict:
    """Etat neutre : tous les effets desactives, parametres par defaut."""
    return {
        "enabled": {effect["id"]: False for effect in EFFECTS},
        "params": {
            effect["id"]: {p["key"]: p["default"] for p in effect["params"]}
            for effect in EFFECTS
        },
        "preset": "normal",
        "master": 1.0,
    }


def sanitize(state: Any) -> dict:
    """Valide et borne un etat recu de l'interface ou de la base."""
    if isinstance(state, str):
        try:
            state = json.loads(state)
        except (ValueError, TypeError):
            state = None
    base = default_state()
    if not isinstance(state, dict):
        return base

    enabled = state.get("enabled") or {}
    params = state.get("params") or {}
    for effect in EFFECTS:
        eid = effect["id"]
        base["enabled"][eid] = bool(enabled.get(eid, False))
        given = params.get(eid) or {}
        for spec in effect["params"]:
            try:
                value = float(given.get(spec["key"], spec["default"]))
            except (TypeError, ValueError):
                value = spec["default"]
            base["params"][eid][spec["key"]] = max(spec["min"], min(spec["max"], value))

    # Deux effets ne peuvent pas piloter la vitesse en meme temps
    speed_effects = [e["id"] for e in EFFECTS if e.get("exclusive") == "speed"]
    active_speed = [eid for eid in speed_effects if base["enabled"][eid]]
    for eid in active_speed[1:]:
        base["enabled"][eid] = False

    preset = state.get("preset")
    base["preset"] = preset if any(p["id"] == preset for p in PRESETS) else "custom"
    try:
        base["master"] = max(0.0, min(2.0, float(state.get("master", 1.0))))
    except (TypeError, ValueError):
        base["master"] = 1.0
    return base


def preset_state(preset_id: str) -> dict:
    """Construit un etat complet a partir d'un prereglage."""
    preset = next((p for p in PRESETS if p["id"] == preset_id), None)
    if not preset:
        raise CatMusicError(f"Préréglage inconnu : {preset_id}", "bad_preset")
    state = default_state()
    for eid, values in (preset["effects"] or {}).items():
        if eid not in state["enabled"]:
            continue
        state["enabled"][eid] = True
        for key, value in values.items():
            if key in state["params"][eid]:
                state["params"][eid][key] = value
    state["preset"] = preset_id
    return sanitize(state)


def speed_factor(state: dict) -> float:
    """Facteur de vitesse de lecture resultant (nightcore / slowed)."""
    state = sanitize(state)
    if state["enabled"].get("nightcore"):
        return float(state["params"]["nightcore"]["rate"])
    if state["enabled"].get("slowed"):
        return float(state["params"]["slowed"]["rate"])
    return 1.0


# --------------------------------------------------------------------------
# Traduction vers les filtres FFmpeg (export d'un fichier avec effets graves)
# --------------------------------------------------------------------------
def _f(value: float, digits: int = 3) -> str:
    return f"{round(float(value), digits):g}"


def _eq_filters(p: dict) -> list[str]:
    out = []
    for index, hz in enumerate(EQ_BANDS):
        gain = float(p.get(f"b{index}", 0) or 0)
        if abs(gain) < 0.1:
            continue
        out.append(f"equalizer=f={hz}:t=q:w=1.2:g={_f(gain)}")
    return out


def _bass(p: dict) -> list[str]:
    return [f"bass=g={_f(p.get('gain', 8))}:f={_f(p.get('freq', 110))}:w=0.6"]


def _treble(p: dict) -> list[str]:
    return [f"treble=g={_f(p.get('gain', 6))}:f={_f(p.get('freq', 6000))}:w=0.6"]


def _vocal(p: dict) -> list[str]:
    return [f"equalizer=f={_f(p.get('freq', 2200))}:t=q:w=1.4:g={_f(p.get('gain', 6))}"]


def _8d(p: dict) -> list[str]:
    # apulsator module les deux canaux en opposition de phase : le son se
    # deplace reellement de gauche a droite, en continu.
    speed = max(0.02, float(p.get("speed", 0.22)))
    width = max(0.2, min(1.0, float(p.get("width", 0.85))))
    chain = [f"apulsator=hz={_f(speed)}:mode=sine:width={_f(width)}:amount=1"]
    depth = float(p.get("depth", 0.5))
    if depth > 0.05:
        chain.append(f"extrastereo=m={_f(1 + depth)}")
    return chain


def _3d(p: dict) -> list[str]:
    width = float(p.get("width", 0.7))
    chain = [f"extrastereo=m={_f(1 + width)}"]
    elevation = abs(float(p.get("elevation", 0.35)))
    if elevation > 0.05:
        chain.append(f"treble=g={_f(elevation * 4)}:f=8000:w=0.7")
    distance = float(p.get("distance", 1.2))
    if distance > 1.05:
        chain.append(f"aecho=0.9:0.6:{int(distance * 25)}:0.2")
    return chain


def _virtualizer(p: dict) -> list[str]:
    return [f"extrastereo=m={_f(max(0.0, float(p.get('width', 1.6))))}"]


def _reverb(p: dict) -> list[str]:
    mix = max(0.0, min(1.0, float(p.get("mix", 0.35))))
    if mix <= 0.01:
        return []
    decay = float(p.get("decay", 2.2))
    # Quatre reflexions reparties : approximation d'une reverberation de salle
    delays = [int(40 * decay), int(77 * decay), int(123 * decay), int(181 * decay)]
    decays = [_f(mix * 0.7), _f(mix * 0.5), _f(mix * 0.35), _f(mix * 0.22)]
    return [f"aecho=0.85:{_f(0.6 + 0.2 * mix)}:"
            f"{'|'.join(str(max(1, d)) for d in delays)}:{'|'.join(decays)}"]


def _echo(p: dict) -> list[str]:
    mix = max(0.0, min(1.0, float(p.get("mix", 0.3))))
    if mix <= 0.01:
        return []
    delay_ms = max(1, int(float(p.get("time", 0.33)) * 1000))
    feedback = max(0.0, min(0.85, float(p.get("feedback", 0.35))))
    return [f"aecho=0.8:{_f(0.5 + feedback * 0.5)}:{delay_ms}:{_f(mix)}"]


def _speed(rate: float) -> list[str]:
    """Change vitesse ET hauteur (comportement attendu pour nightcore/slowed)."""
    rate = max(0.5, min(2.0, float(rate)))
    if abs(rate - 1.0) < 0.005:
        return []
    return [f"asetrate=44100*{_f(rate)}", "aresample=44100", "aformat=sample_rates=44100"]


def _nightcore(p: dict) -> list[str]:
    return _speed(p.get("rate", 1.25))


def _slowed(p: dict) -> list[str]:
    chain = _speed(p.get("rate", 0.85))
    mix = float(p.get("mix", 0.45))
    if mix > 0.01:
        chain += _reverb({"mix": mix, "decay": 3.0})
    return chain


def _mono(p: dict) -> list[str]:
    amount = max(0.0, min(1.0, float(p.get("amount", 1.0))))
    if amount < 0.02:
        return []
    keep = (1 - amount) + amount * 0.5
    mix = amount * 0.5
    return [f"pan=stereo|c0={_f(keep)}*c0+{_f(mix)}*c1|c1={_f(keep)}*c1+{_f(mix)}*c0"]


# Ordre d'application : correction tonale, puis spatialisation, puis temps/espace
_FFMPEG_BUILDERS: dict[str, Callable[[dict], list[str]]] = {
    "equalizer": _eq_filters,
    "bass_boost": _bass,
    "treble_boost": _treble,
    "vocal_boost": _vocal,
    "mono": _mono,
    "virtualizer": _virtualizer,
    "audio_3d": _3d,
    "audio_8d": _8d,
    "nightcore": _nightcore,
    "slowed": _slowed,
    "echo": _echo,
    "reverb": _reverb,
}

_ORDER = ["equalizer", "bass_boost", "treble_boost", "vocal_boost", "mono",
          "virtualizer", "audio_3d", "audio_8d", "nightcore", "slowed",
          "echo", "reverb"]


def ffmpeg_filter_chain(state: Any) -> str:
    """Traduit un etat d'effets en chaine de filtres FFmpeg (-af).

    Renvoie une chaine vide si aucun effet n'est actif.
    """
    state = sanitize(state)
    filters: list[str] = []
    for eid in _ORDER:
        if not state["enabled"].get(eid):
            continue
        builder = _FFMPEG_BUILDERS.get(eid)
        if not builder:
            log.warning("Aucune traduction FFmpeg pour l'effet %s", eid)
            continue
        try:
            filters.extend(builder(state["params"].get(eid, {})))
        except Exception as exc:  # noqa: BLE001
            log.warning("Filtre FFmpeg ignoré pour %s : %s", eid, exc)

    master = float(state.get("master", 1.0))
    if abs(master - 1.0) > 0.01:
        filters.append(f"volume={_f(master)}")
    # Garde-fou contre la saturation apres cumul d'effets
    if filters:
        filters.append("alimiter=limit=0.95:level=disabled")
    return ",".join(filters)


def active_summary(state: Any) -> list[str]:
    """Libelles des effets actifs, pour les messages de l'interface."""
    state = sanitize(state)
    names = {e["id"]: e["name"] for e in EFFECTS}
    return [names[eid] for eid in _ORDER if state["enabled"].get(eid)]


def catalogue() -> dict:
    """Catalogue complet envoye a l'interface."""
    return {
        "effects": EFFECTS,
        "presets": PRESETS,
        "eq_bands": EQ_BANDS,
        "defaults": default_state(),
    }
