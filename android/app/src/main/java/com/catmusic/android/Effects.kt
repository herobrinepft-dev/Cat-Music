package com.catmusic.android

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Catalogue des effets audio — port fidele de `catmusic/effects.py`.
 *
 * C'est la source unique de verite : identifiants, libelles, bornes et valeurs
 * par defaut. L'interface construit la chaine temps reel en Web Audio a partir
 * de ce catalogue, exactement comme sur le bureau ; le traitement du son se
 * fait donc dans la WebView, sans FFmpeg.
 */
object Effects {

    val EQ_BANDS = listOf(32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000)

    private fun param(
        key: String, label: String, minimum: Double, maximum: Double, default: Double,
        step: Double = 0.01, unit: String = "", hint: String = ""
    ): JSONObject = jsonOf(
        "key" to key, "label" to label, "min" to minimum, "max" to maximum,
        "default" to default, "step" to step, "unit" to unit, "hint" to hint
    )

    private fun effect(
        id: String, name: String, icon: String, description: String,
        params: List<JSONObject>, exclusive: String? = null
    ): JSONObject {
        val obj = jsonOf(
            "id" to id, "name" to name, "icon" to icon,
            "description" to description, "params" to params.toJsonArray()
        )
        if (exclusive != null) obj.put("exclusive", exclusive)
        return obj
    }

    val EFFECTS: List<JSONObject> = listOf(
        effect(
            "equalizer", "Égaliseur", "sliders",
            "Égaliseur graphique 10 bandes, de 32 Hz à 16 kHz.",
            EQ_BANDS.mapIndexed { index, hz ->
                val label = if (hz >= 1000) "${hz / 1000} kHz" else "$hz Hz"
                param("b$index", label, -12.0, 12.0, 0.0, 0.5, "dB")
            }
        ),
        effect(
            "bass_boost", "Bass Boost", "bass", "Amplification des basses fréquences.",
            listOf(
                param("gain", "Intensité", 0.0, 18.0, 8.0, 0.5, "dB"),
                param("freq", "Fréquence", 40.0, 250.0, 110.0, 5.0, "Hz")
            )
        ),
        effect(
            "treble_boost", "Treble Boost", "treble", "Amplification des aigus pour plus de clarté.",
            listOf(
                param("gain", "Intensité", 0.0, 15.0, 6.0, 0.5, "dB"),
                param("freq", "Fréquence", 2000.0, 12000.0, 6000.0, 100.0, "Hz")
            )
        ),
        effect(
            "vocal_boost", "Vocal Boost", "mic",
            "Met les voix en avant et réduit légèrement les extrêmes.",
            listOf(
                param("gain", "Intensité", 0.0, 12.0, 6.0, 0.5, "dB"),
                param("freq", "Centre", 800.0, 4000.0, 2200.0, 50.0, "Hz")
            )
        ),
        effect(
            "audio_8d", "8D Audio", "rotate",
            "Le son tourne réellement autour de l'auditeur (panoramique continu).",
            listOf(
                param("speed", "Vitesse de rotation", 0.05, 1.5, 0.22, 0.01, "tr/s"),
                param("width", "Rayon", 0.2, 1.0, 0.85, 0.05),
                param("depth", "Profondeur", 0.0, 1.0, 0.5, 0.05)
            )
        ),
        effect(
            "audio_3d", "3D Audio", "cube", "Spatialisation immersive avec élévation et distance.",
            listOf(
                param("width", "Largeur", 0.0, 1.0, 0.7, 0.05),
                param("elevation", "Élévation", -1.0, 1.0, 0.35, 0.05),
                param("distance", "Distance", 0.5, 3.0, 1.2, 0.1)
            )
        ),
        effect(
            "virtualizer", "Virtualizer", "expand", "Élargissement stéréo par traitement milieu/côtés.",
            listOf(param("width", "Largeur stéréo", 0.0, 2.5, 1.6, 0.05, "×"))
        ),
        effect(
            "reverb", "Reverb", "waves", "Réverbération de salle, du petit studio à la cathédrale.",
            listOf(
                param("mix", "Niveau", 0.0, 1.0, 0.35, 0.05),
                param("decay", "Longueur", 0.3, 6.0, 2.2, 0.1, "s"),
                param("damping", "Amortissement", 0.0, 1.0, 0.4, 0.05)
            )
        ),
        effect(
            "echo", "Echo", "echo", "Répétitions rythmiques du signal.",
            listOf(
                param("mix", "Niveau", 0.0, 1.0, 0.3, 0.05),
                param("time", "Délai", 0.05, 1.2, 0.33, 0.01, "s"),
                param("feedback", "Répétitions", 0.0, 0.85, 0.35, 0.05)
            )
        ),
        effect(
            "nightcore", "Nightcore", "fast", "Accélère la lecture et monte la hauteur du son.",
            listOf(param("rate", "Vitesse", 1.0, 1.6, 1.25, 0.01, "×")),
            exclusive = "speed"
        ),
        effect(
            "slowed", "Slowed + Reverb", "slow",
            "Ralentit la lecture, baisse la hauteur et ajoute de l'espace.",
            listOf(
                param("rate", "Vitesse", 0.6, 1.0, 0.85, 0.01, "×"),
                param("mix", "Réverbération", 0.0, 1.0, 0.45, 0.05)
            ),
            exclusive = "speed"
        ),
        effect(
            "mono", "Mono", "mono", "Fusionne les canaux gauche et droit en un signal unique.",
            listOf(param("amount", "Dosage", 0.0, 1.0, 1.0, 0.05))
        )
    )

    private fun preset(
        id: String, name: String, icon: String, description: String,
        effects: Map<String, Map<String, Double>>
    ): JSONObject {
        val payload = JSONObject()
        effects.forEach { (effectId, values) ->
            val obj = JSONObject()
            values.forEach { (key, value) -> obj.put(key, value) }
            payload.put(effectId, obj)
        }
        return jsonOf(
            "id" to id, "name" to name, "icon" to icon,
            "description" to description, "effects" to payload
        )
    }

    val PRESETS: List<JSONObject> = listOf(
        preset("normal", "Normal", "check", "Aucun effet, son d'origine.", emptyMap()),
        preset(
            "bass", "Bass Boost", "bass", "Basses profondes et présentes.",
            mapOf(
                "bass_boost" to mapOf("gain" to 10.0, "freq" to 100.0),
                "equalizer" to mapOf("b0" to 5.0, "b1" to 4.0, "b2" to 2.0)
            )
        ),
        preset(
            "8d", "8D Audio", "rotate", "Le son tourne autour de votre tête.",
            mapOf(
                "audio_8d" to mapOf("speed" to 0.22, "width" to 0.9, "depth" to 0.6),
                "reverb" to mapOf("mix" to 0.25, "decay" to 2.0, "damping" to 0.4),
                "bass_boost" to mapOf("gain" to 5.0, "freq" to 110.0)
            )
        ),
        preset(
            "spatial", "Spatial", "cube", "Scène large et aérée.",
            mapOf(
                "audio_3d" to mapOf("width" to 0.8, "elevation" to 0.4, "distance" to 1.3),
                "virtualizer" to mapOf("width" to 1.8),
                "reverb" to mapOf("mix" to 0.22, "decay" to 1.8, "damping" to 0.5)
            )
        ),
        preset(
            "nightcore", "Nightcore", "fast", "Plus rapide, plus aigu.",
            mapOf(
                "nightcore" to mapOf("rate" to 1.25),
                "treble_boost" to mapOf("gain" to 4.0, "freq" to 6000.0)
            )
        ),
        preset(
            "slowed", "Slowed + Reverb", "slow", "Ralenti et enveloppant.",
            mapOf(
                "slowed" to mapOf("rate" to 0.85, "mix" to 0.5),
                "reverb" to mapOf("mix" to 0.5, "decay" to 3.2, "damping" to 0.3),
                "bass_boost" to mapOf("gain" to 4.0, "freq" to 90.0)
            )
        )
    )

    private val ORDER = listOf(
        "equalizer", "bass_boost", "treble_boost", "vocal_boost", "mono",
        "virtualizer", "audio_3d", "audio_8d", "nightcore", "slowed", "echo", "reverb"
    )

    /** Etat neutre : tous les effets desactives, parametres par defaut. */
    fun defaultState(): JSONObject {
        val enabled = JSONObject()
        val params = JSONObject()
        EFFECTS.forEach { effect ->
            val id = effect.str("id")
            enabled.put(id, false)
            val values = JSONObject()
            effect.optJSONArray("params")?.objects()?.forEach { spec ->
                values.put(spec.str("key"), spec.num("default"))
            }
            params.put(id, values)
        }
        return jsonOf(
            "enabled" to enabled, "params" to params,
            "preset" to "normal", "master" to 1.0
        )
    }

    /** Valide et borne un etat recu de l'interface ou de la base. */
    fun sanitize(raw: Any?): JSONObject {
        val state: JSONObject? = when (raw) {
            null, JSONObject.NULL -> null
            is JSONObject -> raw
            is String -> if (raw.isBlank()) null else runCatching { JSONObject(raw) }.getOrNull()
            else -> null
        }
        val base = defaultState()
        if (state == null) return base

        val enabled = state.optJSONObject("enabled") ?: JSONObject()
        val params = state.optJSONObject("params") ?: JSONObject()
        val baseEnabled = base.getJSONObject("enabled")
        val baseParams = base.getJSONObject("params")

        EFFECTS.forEach { effect ->
            val id = effect.str("id")
            baseEnabled.put(id, enabled.bool(id, false))
            val given = params.optJSONObject(id) ?: JSONObject()
            val target = baseParams.getJSONObject(id)
            effect.optJSONArray("params")?.objects()?.forEach { spec ->
                val key = spec.str("key")
                val value = given.num(key, spec.num("default"))
                target.put(key, max(spec.num("min"), min(spec.num("max"), value)))
            }
        }

        // Deux effets ne peuvent pas piloter la vitesse en meme temps
        val speedEffects = EFFECTS.filter { it.str("exclusive") == "speed" }.map { it.str("id") }
        speedEffects.filter { baseEnabled.bool(it) }.drop(1).forEach { baseEnabled.put(it, false) }

        val preset = state.str("preset")
        base.put("preset", if (PRESETS.any { it.str("id") == preset }) preset else "custom")
        base.put("master", max(0.0, min(2.0, state.num("master", 1.0))))
        return base
    }

    /** Construit un etat complet a partir d'un prereglage. */
    fun presetState(presetId: String): JSONObject {
        val preset = PRESETS.firstOrNull { it.str("id") == presetId }
            ?: throw CatError("Préréglage inconnu : $presetId", "bad_preset")
        val state = defaultState()
        val enabled = state.getJSONObject("enabled")
        val params = state.getJSONObject("params")
        val wanted = preset.optJSONObject("effects") ?: JSONObject()
        wanted.keys().forEach { effectId ->
            if (!enabled.has(effectId)) return@forEach
            enabled.put(effectId, true)
            val values = wanted.optJSONObject(effectId) ?: JSONObject()
            val target = params.optJSONObject(effectId) ?: return@forEach
            values.keys().forEach { key ->
                if (target.has(key)) target.put(key, values.num(key))
            }
        }
        state.put("preset", presetId)
        return sanitize(state)
    }

    /** Facteur de vitesse de lecture resultant (nightcore / slowed). */
    fun speedFactor(raw: Any?): Double {
        val state = sanitize(raw)
        val enabled = state.getJSONObject("enabled")
        val params = state.getJSONObject("params")
        if (enabled.bool("nightcore")) return params.getJSONObject("nightcore").num("rate", 1.0)
        if (enabled.bool("slowed")) return params.getJSONObject("slowed").num("rate", 1.0)
        return 1.0
    }

    /** Libelles des effets actifs, pour les messages de l'interface. */
    fun activeSummary(raw: Any?): List<String> {
        val state = sanitize(raw)
        val enabled = state.getJSONObject("enabled")
        val names = EFFECTS.associate { it.str("id") to it.str("name") }
        return ORDER.filter { enabled.bool(it) }.mapNotNull { names[it] }
    }

    val catalogue: JSONObject
        get() = jsonOf(
            "effects" to EFFECTS.toJsonArray(),
            "presets" to PRESETS.toJsonArray(),
            "eq_bands" to JSONArray(EQ_BANDS),
            "defaults" to defaultState()
        )

    // ------------------------------------------------------------------------
    // Traduction vers une chaine de filtres FFmpeg.
    //
    // Android n'embarque pas FFmpeg : cette chaine n'est pas appliquee ici,
    // elle reste affichee dans la page « Effets audio » a titre de diagnostic
    // et sert a garder la parite avec la version de bureau.
    // ------------------------------------------------------------------------
    private fun f(value: Double): String {
        val rounded = (value * 1000).roundToInt() / 1000.0
        return if (rounded == rounded.toLong().toDouble()) rounded.toLong().toString()
        else rounded.toString().trimEnd('0').trimEnd('.')
    }

    private fun filtersFor(effectId: String, p: JSONObject): List<String> = when (effectId) {
        "equalizer" -> EQ_BANDS.mapIndexedNotNull { index, hz ->
            val gain = p.num("b$index")
            if (abs(gain) < 0.1) null else "equalizer=f=$hz:t=q:w=1.2:g=${f(gain)}"
        }
        "bass_boost" -> listOf("bass=g=${f(p.num("gain", 8.0))}:f=${f(p.num("freq", 110.0))}:w=0.6")
        "treble_boost" -> listOf("treble=g=${f(p.num("gain", 6.0))}:f=${f(p.num("freq", 6000.0))}:w=0.6")
        "vocal_boost" -> listOf("equalizer=f=${f(p.num("freq", 2200.0))}:t=q:w=1.4:g=${f(p.num("gain", 6.0))}")
        "mono" -> {
            val amount = max(0.0, min(1.0, p.num("amount", 1.0)))
            if (amount < 0.02) emptyList() else {
                val keep = (1 - amount) + amount * 0.5
                val mix = amount * 0.5
                listOf("pan=stereo|c0=${f(keep)}*c0+${f(mix)}*c1|c1=${f(keep)}*c1+${f(mix)}*c0")
            }
        }
        "virtualizer" -> listOf("extrastereo=m=${f(max(0.0, p.num("width", 1.6)))}")
        "audio_3d" -> buildList {
            add("extrastereo=m=${f(1 + p.num("width", 0.7))}")
            val elevation = abs(p.num("elevation", 0.35))
            if (elevation > 0.05) add("treble=g=${f(elevation * 4)}:f=8000:w=0.7")
            val distance = p.num("distance", 1.2)
            if (distance > 1.05) add("aecho=0.9:0.6:${(distance * 25).toInt()}:0.2")
        }
        "audio_8d" -> buildList {
            val speed = max(0.02, p.num("speed", 0.22))
            val width = max(0.2, min(1.0, p.num("width", 0.85)))
            add("apulsator=hz=${f(speed)}:mode=sine:width=${f(width)}:amount=1")
            val depth = p.num("depth", 0.5)
            if (depth > 0.05) add("extrastereo=m=${f(1 + depth)}")
        }
        "nightcore" -> speedFilters(p.num("rate", 1.25))
        "slowed" -> buildList {
            addAll(speedFilters(p.num("rate", 0.85)))
            val mix = p.num("mix", 0.45)
            if (mix > 0.01) addAll(reverbFilters(mix, 3.0))
        }
        "echo" -> {
            val mix = max(0.0, min(1.0, p.num("mix", 0.3)))
            if (mix <= 0.01) emptyList() else {
                val delay = max(1.0, p.num("time", 0.33) * 1000).toInt()
                val feedback = max(0.0, min(0.85, p.num("feedback", 0.35)))
                listOf("aecho=0.8:${f(0.5 + feedback * 0.5)}:$delay:${f(mix)}")
            }
        }
        "reverb" -> reverbFilters(p.num("mix", 0.35), p.num("decay", 2.2))
        else -> emptyList()
    }

    private fun speedFilters(rawRate: Double): List<String> {
        val rate = max(0.5, min(2.0, rawRate))
        if (abs(rate - 1.0) < 0.005) return emptyList()
        return listOf("asetrate=44100*${f(rate)}", "aresample=44100", "aformat=sample_rates=44100")
    }

    private fun reverbFilters(rawMix: Double, decay: Double): List<String> {
        val mix = max(0.0, min(1.0, rawMix))
        if (mix <= 0.01) return emptyList()
        val delays = listOf(40, 77, 123, 181).map { max(1, (it * decay).toInt()) }
        val decays = listOf(mix * 0.7, mix * 0.5, mix * 0.35, mix * 0.22).map { f(it) }
        return listOf(
            "aecho=0.85:${f(0.6 + 0.2 * mix)}:" +
                delays.joinToString("|") + ":" + decays.joinToString("|")
        )
    }

    fun ffmpegFilterChain(raw: Any?): String {
        val state = sanitize(raw)
        val enabled = state.getJSONObject("enabled")
        val params = state.getJSONObject("params")
        val filters = ArrayList<String>()
        ORDER.filter { enabled.bool(it) }.forEach { effectId ->
            val values = params.optJSONObject(effectId) ?: JSONObject()
            filters.addAll(filtersFor(effectId, values))
        }
        val master = state.num("master", 1.0)
        if (abs(master - 1.0) > 0.01) filters.add("volume=${f(master)}")
        if (filters.isNotEmpty()) filters.add("alimiter=limit=0.95:level=disabled")
        return filters.joinToString(",")
    }
}
