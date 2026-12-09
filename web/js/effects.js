/* ============================================================
   Cat Music — moteur d'effets audio temps réel (Web Audio API)

   Le flux audio de l'élément <audio> est routé dans un graphe de
   traitement persistant. Activer ou désactiver un effet ne reconstruit
   jamais le graphe : seules des valeurs sont modulées avec des rampes
   douces, ce qui évite les coupures et les craquements.

   Ajouter un effet
   ----------------
   1. Déclarer l'effet dans catmusic/effects.py (catalogue partagé).
   2. Ajouter son nœud ici dans build(), et son application dans apply().
   3. Ajouter sa traduction FFmpeg dans effects.py pour l'export.
   ============================================================ */
(function (global) {
  'use strict';

  const RAMP = 0.045;           // durée des rampes de paramètres (s)
  const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

  const Effects = {
    ctx: null,
    nodes: {},
    built: false,
    failed: false,
    state: null,
    catalogue: null,
    _reverbKey: '',
    _listeners: [],

    /* ------------------------------------------------- initialisation */
    init(catalogue, state) {
      this.catalogue = catalogue;
      this.state = state || (catalogue && catalogue.defaults) || null;
      return this;
    },

    onChange(handler) {
      this._listeners.push(handler);
      return this;
    },

    _emit() {
      this._listeners.forEach((h) => {
        try { h(this.state); } catch (err) { console.error(err); }
      });
    },

    isActive() {
      if (!this.state) return false;
      return Object.values(this.state.enabled || {}).some(Boolean);
    },

    activeIds() {
      if (!this.state) return [];
      return Object.keys(this.state.enabled || {}).filter((k) => this.state.enabled[k]);
    },

    /* ------------------------------------------------- graphe audio */
    ensureGraph() {
      if (this.built || this.failed) return this.built;
      const audio = global.audioEl;
      if (!audio) return false;
      try {
        const Ctx = global.AudioContext || global.webkitAudioContext;
        if (!Ctx) throw new Error('Web Audio non disponible');
        this.ctx = new Ctx();
        this.build(this.ctx.createMediaElementSource(audio));
        this.built = true;
      } catch (err) {
        console.error('Moteur d’effets indisponible :', err);
        this.failed = true;
        if (global.UI) {
          global.UI.toast(
            'Les effets audio ne sont pas disponibles sur ce système. La lecture reste normale.',
            'warning', 6000
          );
        }
      }
      return this.built;
    },

    /** Construit le graphe. `sourceNode` est injectable (tests hors ligne). */
    build(sourceNode) {
      const ctx = this.ctx;
      const n = this.nodes;

      n.source = sourceNode;
      n.input = ctx.createGain();

      // --- Égaliseur 10 bandes + corrections tonales
      n.eq = EQ_FREQS.map((freq) => {
        const f = ctx.createBiquadFilter();
        f.type = 'peaking';
        f.frequency.value = freq;
        f.Q.value = 1.1;
        f.gain.value = 0;
        return f;
      });
      n.bass = ctx.createBiquadFilter();
      n.bass.type = 'lowshelf';
      n.bass.frequency.value = 110;
      n.bass.gain.value = 0;

      n.treble = ctx.createBiquadFilter();
      n.treble.type = 'highshelf';
      n.treble.frequency.value = 6000;
      n.treble.gain.value = 0;

      n.vocal = ctx.createBiquadFilter();
      n.vocal.type = 'peaking';
      n.vocal.frequency.value = 2200;
      n.vocal.Q.value = 1.4;
      n.vocal.gain.value = 0;

      // --- Étage milieu/côtés : sert à la fois au Virtualizer et au Mono
      //     largeur 1 = transparent, 0 = mono, > 1 = élargi
      n.msIn = ctx.createGain();
      n.splitter = ctx.createChannelSplitter(2);
      n.midL = ctx.createGain(); n.midL.gain.value = 0.5;
      n.midR = ctx.createGain(); n.midR.gain.value = 0.5;
      n.sideL = ctx.createGain(); n.sideL.gain.value = 0.5;
      n.sideR = ctx.createGain(); n.sideR.gain.value = -0.5;
      n.mid = ctx.createGain();
      n.side = ctx.createGain();
      n.sidePlus = ctx.createGain(); n.sidePlus.gain.value = 1;
      n.sideMinus = ctx.createGain(); n.sideMinus.gain.value = -1;
      n.merger = ctx.createChannelMerger(2);
      n.msOut = ctx.createGain();

      // --- Étage spatial : chemin direct + deux spatialiseurs HRTF
      n.spatialIn = ctx.createGain();
      n.spatialDry = ctx.createGain(); n.spatialDry.gain.value = 1;
      n.send8d = ctx.createGain(); n.send8d.gain.value = 0;
      n.send3d = ctx.createGain(); n.send3d.gain.value = 0;

      n.panner8d = this._makePanner(ctx);
      n.panner3d = this._makePanner(ctx);
      n.panner3d.positionX.value = 0;
      n.panner3d.positionY.value = 0.35;
      n.panner3d.positionZ.value = -1;

      // Oscillateurs en quadrature : trajectoire circulaire exacte autour
      // de l'auditeur (le son tourne vraiment, il ne monte pas et descend pas
      // simplement en volume).
      const cosine = ctx.createPeriodicWave(
        new Float32Array([0, 1]), new Float32Array([0, 0]), { disableNormalization: true });
      const sine = ctx.createPeriodicWave(
        new Float32Array([0, 0]), new Float32Array([0, 1]), { disableNormalization: true });
      n.oscX = ctx.createOscillator(); n.oscX.setPeriodicWave(cosine);
      n.oscZ = ctx.createOscillator(); n.oscZ.setPeriodicWave(sine);
      n.radiusX = ctx.createGain(); n.radiusX.gain.value = 0;
      n.radiusZ = ctx.createGain(); n.radiusZ.gain.value = 0;
      n.oscX.frequency.value = 0.22;
      n.oscZ.frequency.value = 0.22;
      n.oscX.connect(n.radiusX).connect(n.panner8d.positionX);
      n.oscZ.connect(n.radiusZ).connect(n.panner8d.positionZ);
      const t0 = ctx.currentTime + 0.05;
      n.oscX.start(t0);
      n.oscZ.start(t0);

      // --- Temps et espace : réverbération et écho en parallèle du direct
      n.fxIn = ctx.createGain();
      n.dry = ctx.createGain(); n.dry.gain.value = 1;

      n.convolver = ctx.createConvolver();
      n.reverbGain = ctx.createGain(); n.reverbGain.gain.value = 0;
      this._renderImpulse(2.2, 0.4);

      n.delay = ctx.createDelay(2.0);
      n.delay.delayTime.value = 0.33;
      n.feedback = ctx.createGain(); n.feedback.gain.value = 0;
      n.echoGain = ctx.createGain(); n.echoGain.gain.value = 0;

      n.master = ctx.createGain();
      n.master.gain.value = 1;
      n.limiter = ctx.createDynamicsCompressor();
      n.limiter.threshold.value = -2;
      n.limiter.knee.value = 0;
      n.limiter.ratio.value = 20;
      n.limiter.attack.value = 0.003;
      n.limiter.release.value = 0.12;

      // ------------------------------------------------ câblage
      let chain = n.source.connect(n.input);
      n.eq.forEach((filter) => { chain = chain.connect(filter); });
      chain = chain.connect(n.bass).connect(n.treble).connect(n.vocal).connect(n.msIn);

      n.msIn.connect(n.splitter);
      n.splitter.connect(n.midL, 0); n.splitter.connect(n.midR, 1);
      n.midL.connect(n.mid); n.midR.connect(n.mid);
      n.splitter.connect(n.sideL, 0); n.splitter.connect(n.sideR, 1);
      n.sideL.connect(n.side); n.sideR.connect(n.side);
      n.side.connect(n.sidePlus); n.side.connect(n.sideMinus);
      n.mid.connect(n.merger, 0, 0); n.mid.connect(n.merger, 0, 1);
      n.sidePlus.connect(n.merger, 0, 0); n.sideMinus.connect(n.merger, 0, 1);
      n.merger.connect(n.msOut).connect(n.spatialIn);

      n.spatialIn.connect(n.spatialDry).connect(n.fxIn);
      n.spatialIn.connect(n.send8d).connect(n.panner8d).connect(n.fxIn);
      n.spatialIn.connect(n.send3d).connect(n.panner3d).connect(n.fxIn);

      n.fxIn.connect(n.dry).connect(n.master);
      n.fxIn.connect(n.convolver).connect(n.reverbGain).connect(n.master);
      n.fxIn.connect(n.delay);
      n.delay.connect(n.feedback).connect(n.delay);     // boucle de répétition
      n.delay.connect(n.echoGain).connect(n.master);

      n.master.connect(n.limiter).connect(ctx.destination);

      this.apply(this.state, true);
    },

    _makePanner(ctx) {
      const p = ctx.createPanner();
      p.panningModel = 'HRTF';
      p.distanceModel = 'inverse';
      p.refDistance = 1;
      p.maxDistance = 100;
      p.rolloffFactor = 0.6;
      p.positionX.value = 0;
      p.positionY.value = 0;
      p.positionZ.value = -1;
      return p;
    },

    /** Génère une réponse impulsionnelle procédurale (aucun fichier requis). */
    _renderImpulse(decay, damping) {
      const key = `${decay.toFixed(2)}:${damping.toFixed(2)}`;
      if (key === this._reverbKey || !this.ctx) return;
      this._reverbKey = key;

      const ctx = this.ctx;
      const rate = ctx.sampleRate;
      const length = Math.max(1, Math.floor(rate * Math.min(decay, 8)));
      const buffer = ctx.createBuffer(2, length, rate);
      // amortissement = filtre passe-bas à un pôle sur la queue de réverbération
      const coeff = 1 - Math.min(0.98, Math.max(0.02, damping)) * 0.9;

      for (let channel = 0; channel < 2; channel += 1) {
        const data = buffer.getChannelData(channel);
        let last = 0;
        for (let i = 0; i < length; i += 1) {
          const noise = Math.random() * 2 - 1;
          last += coeff * (noise - last);
          data[i] = last * Math.pow(1 - i / length, 2.2);
        }
      }
      this.ctx.suspendedByUs = false;
      this.nodes.convolver.buffer = buffer;
    },

    /* ------------------------------------------------- application */
    _set(param, value, immediate) {
      if (!param) return;
      const now = this.ctx.currentTime;
      const target = Number.isFinite(value) ? value : 0;
      try {
        if (immediate) {
          param.cancelScheduledValues(now);
          param.setValueAtTime(target, now);
        } else {
          param.setTargetAtTime(target, now, RAMP);
        }
      } catch (err) {
        try { param.value = target; } catch (e) { /* ignoré */ }
      }
    },

    /** Applique un état complet au graphe. */
    apply(state, immediate = false) {
      if (state) this.state = state;
      const st = this.state;
      if (!st) return;

      // La vitesse de lecture s'applique même sans graphe audio
      this._applySpeed(st);

      if (!this.built) {
        if (this.isActive()) this.ensureGraph();
        if (!this.built) { this._emit(); return; }
      }

      const on = st.enabled || {};
      const P = st.params || {};
      const n = this.nodes;
      const val = (id, key, fallback) => {
        const group = P[id] || {};
        const v = Number(group[key]);
        return Number.isFinite(v) ? v : fallback;
      };

      // --- Égaliseur
      n.eq.forEach((filter, index) => {
        this._set(filter.gain, on.equalizer ? val('equalizer', `b${index}`, 0) : 0, immediate);
      });

      // --- Corrections tonales
      this._set(n.bass.gain, on.bass_boost ? val('bass_boost', 'gain', 8) : 0, immediate);
      this._set(n.bass.frequency, val('bass_boost', 'freq', 110), immediate);
      this._set(n.treble.gain, on.treble_boost ? val('treble_boost', 'gain', 6) : 0, immediate);
      this._set(n.treble.frequency, val('treble_boost', 'freq', 6000), immediate);
      this._set(n.vocal.gain, on.vocal_boost ? val('vocal_boost', 'gain', 6) : 0, immediate);
      this._set(n.vocal.frequency, val('vocal_boost', 'freq', 2200), immediate);

      // --- Largeur stéréo : Virtualizer élargit, Mono resserre
      let width = 1;
      if (on.virtualizer) width = val('virtualizer', 'width', 1.6);
      if (on.mono) width *= (1 - val('mono', 'amount', 1));
      this._set(n.sidePlus.gain, width, immediate);
      this._set(n.sideMinus.gain, -width, immediate);

      // --- Spatialisation
      const use8d = !!on.audio_8d;
      const use3d = !!on.audio_3d && !use8d;   // 8D prime sur 3D
      this._set(n.send8d.gain, use8d ? 1 : 0, immediate);
      this._set(n.send3d.gain, use3d ? 1 : 0, immediate);
      this._set(n.spatialDry.gain, (use8d || use3d) ? 0 : 1, immediate);

      if (use8d) {
        const speed = val('audio_8d', 'speed', 0.22);
        const radius = val('audio_8d', 'width', 0.85) * 3;
        const depth = val('audio_8d', 'depth', 0.5);
        this._set(n.oscX.frequency, speed, immediate);
        this._set(n.oscZ.frequency, speed, immediate);
        this._set(n.radiusX.gain, radius, immediate);
        this._set(n.radiusZ.gain, radius, immediate);
        this._set(n.panner8d.positionY, depth * 0.8, immediate);
      } else {
        this._set(n.radiusX.gain, 0, immediate);
        this._set(n.radiusZ.gain, 0, immediate);
      }

      if (use3d) {
        const w = val('audio_3d', 'width', 0.7);
        const elevation = val('audio_3d', 'elevation', 0.35);
        const distance = val('audio_3d', 'distance', 1.2);
        this._set(n.panner3d.positionX, w * 0.6, immediate);
        this._set(n.panner3d.positionY, elevation, immediate);
        this._set(n.panner3d.positionZ, -distance, immediate);
      }

      // --- Réverbération (y compris celle de Slowed + Reverb)
      let reverbMix = on.reverb ? val('reverb', 'mix', 0.35) : 0;
      if (on.slowed) reverbMix = Math.max(reverbMix, val('slowed', 'mix', 0.45));
      const decay = on.reverb ? val('reverb', 'decay', 2.2) : 3.0;
      const damping = on.reverb ? val('reverb', 'damping', 0.4) : 0.35;
      if (reverbMix > 0.001) this._renderImpulse(decay, damping);
      this._set(n.reverbGain.gain, reverbMix * 1.1, immediate);

      // --- Écho
      const echoMix = on.echo ? val('echo', 'mix', 0.3) : 0;
      this._set(n.echoGain.gain, echoMix, immediate);
      this._set(n.feedback.gain, on.echo ? val('echo', 'feedback', 0.35) : 0, immediate);
      this._set(n.delay.delayTime, val('echo', 'time', 0.33), immediate);

      // --- Niveau direct : compense l'ajout des départs d'effets
      const wet = Math.min(1, reverbMix * 0.8 + echoMix * 0.6);
      this._set(n.dry.gain, 1 - wet * 0.35, immediate);
      this._set(n.master.gain, Number(st.master) || 1, immediate);

      this._emit();
    },

    /** Nightcore et Slowed agissent sur la vitesse ET la hauteur. */
    _applySpeed(state) {
      const audio = global.audioEl;
      if (!audio) return;
      let rate = 1;
      const on = state.enabled || {};
      const P = state.params || {};
      if (on.nightcore) rate = Number((P.nightcore || {}).rate) || 1.25;
      else if (on.slowed) rate = Number((P.slowed || {}).rate) || 0.85;
      rate = Math.min(2, Math.max(0.5, rate));
      try {
        // La hauteur doit suivre la vitesse : c'est l'effet recherché
        audio.preservesPitch = false;
        audio.mozPreservesPitch = false;
        audio.webkitPreservesPitch = false;
      } catch (err) { /* propriété non supportée */ }
      if (Math.abs(audio.playbackRate - rate) > 0.001) {
        try { audio.playbackRate = rate; } catch (err) { /* ignoré */ }
      }
    },

    /** Le contexte se met en pause tant que l'utilisateur n'a pas agi. */
    resume() {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    },

    /* ------------------------------------------------- commandes */
    async toggle(effectId, enabled) {
      const st = this.state;
      if (!st || !(effectId in st.enabled)) return;
      st.enabled[effectId] = !!enabled;

      // Nightcore et Slowed pilotent tous deux la vitesse : exclusifs
      if (enabled && (effectId === 'nightcore' || effectId === 'slowed')) {
        const other = effectId === 'nightcore' ? 'slowed' : 'nightcore';
        st.enabled[other] = false;
      }
      st.preset = 'custom';
      if (enabled) this.ensureGraph();
      this.resume();
      this.apply(st);
      await this.persist();
    },

    async setParam(effectId, key, value) {
      const st = this.state;
      if (!st || !st.params[effectId]) return;
      st.params[effectId][key] = Number(value);
      st.preset = 'custom';
      this.apply(st);
      this.persistDebounced();
    },

    async applyPreset(presetId) {
      try {
        const result = await global.api.apply_effect_preset(presetId);
        this.state = result.state;
        if (this.isActive()) this.ensureGraph();
        this.resume();
        this.apply(this.state, false);
        return this.state;
      } catch (err) {
        global.UI.toast(err.message, 'error');
        return this.state;
      }
    },

    async reset() {
      try {
        const result = await global.api.reset_effects();
        this.state = result.state;
        this.apply(this.state, false);
        return this.state;
      } catch (err) {
        global.UI.toast(err.message, 'error');
        return this.state;
      }
    },

    async persist() {
      try {
        const result = await global.api.set_effects(this.state);
        this.state = result.state;
      } catch (err) {
        console.warn('Effets non enregistrés :', err.message);
      }
    },

    persistDebounced: null,   // défini juste après

    /** Résumé lisible pour la barre de lecture. */
    summary() {
      if (!this.catalogue || !this.state) return '';
      const names = {};
      this.catalogue.effects.forEach((e) => { names[e.id] = e.name; });
      return this.activeIds().map((id) => names[id] || id).join(' · ');
    }
  };

  Effects.persistDebounced = global.UI
    ? global.UI.debounce(() => Effects.persist(), 420)
    : () => Effects.persist();

  global.Effects = Effects;
})(window);
