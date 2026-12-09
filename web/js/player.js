/* ============================================================
   Cat Music — moteur de lecture
   L'élément <audio> lit le flux servi par le serveur local Python.
   Python reste la source de vérité pour la file d'attente ;
   ce module pilote la lecture, la barre de progression, le volume.
   ============================================================ */
(function (global) {
  'use strict';

  const { $, el, icon, formatTime, toast, makeSlider, throttle } = global.UI;

  const audio = $('#audio');

  const Player = {
    state: {
      queue: [], cursor: -1, current: null,
      shuffle: false, repeat: 'off', volume: 0.8,
      playing: false, context: {}, has_next: false, has_previous: false
    },
    muted: false,
    lastVolume: 0.8,
    loading: false,
    seeking: false,
    _retries: 0,
    _listeners: {},

    /* ------------------------------------------------ événements */
    on(event, handler) {
      (this._listeners[event] = this._listeners[event] || []).push(handler);
      return this;
    },
    emit(event, payload) {
      (this._listeners[event] || []).forEach((handler) => {
        try { handler(payload); } catch (err) { console.error(err); }
      });
    },

    /* ------------------------------------------------ initialisation */
    init(initialState) {
      this.applyState(initialState || this.state, { autoplay: false });
      this.bindAudio();
      this.bindControls();
      this.setVolume(this.state.volume, false);
      return this;
    },

    bindAudio() {
      audio.addEventListener('loadstart', () => this.setLoading(true));
      audio.addEventListener('canplay', () => this.setLoading(false));
      audio.addEventListener('playing', () => {
        this.setLoading(false);
        this._retries = 0;
        this.setPlayingUI(true);
      });
      audio.addEventListener('pause', () => this.setPlayingUI(false));
      audio.addEventListener('waiting', () => this.setLoading(true));

      audio.addEventListener('durationchange', () => this.renderProgress());
      audio.addEventListener('timeupdate', () => {
        if (!this.seeking) this.renderProgress();
        this.emit('time', audio.currentTime);
        this.reportProgress();
      });
      audio.addEventListener('progress', () => this.renderBuffer());

      audio.addEventListener('ended', () => {
        this.setPlayingUI(false);
        this.reportProgress(true);
        if (this.state.repeat === 'one') {
          audio.currentTime = 0;
          this.play();
        } else {
          this.next(false);
        }
      });

      audio.addEventListener('error', () => this.handleAudioError());
    },

    bindControls() {
      $('#btnPlay').addEventListener('click', () => this.toggle());
      $('#btnNext').addEventListener('click', () => this.next(true));
      $('#btnPrev').addEventListener('click', () => this.previous());
      $('#btnShuffle').addEventListener('click', () => this.toggleShuffle());
      $('#btnRepeat').addEventListener('click', () => this.toggleRepeat());
      $('#btnMute').addEventListener('click', () => this.toggleMute());
      $('#btnFav').addEventListener('click', () => this.toggleFavorite());

      const seek = $('#seek');
      makeSlider(seek, {
        onChange: (ratio, dragging) => {
          this.seeking = dragging;
          const duration = this.duration();
          $('#seekFill').style.width = `${ratio * 100}%`;
          $('#timeCurrent').textContent = formatTime(ratio * duration);
          seek.setAttribute('aria-valuenow', Math.round(ratio * 100));
        },
        onCommit: (ratio) => {
          this.seeking = false;
          this.seekTo(ratio * this.duration());
        }
      });

      const vol = $('#volSlider');
      makeSlider(vol, {
        onChange: (ratio) => this.setVolume(ratio, false),
        onCommit: (ratio) => this.setVolume(ratio, true)
      });
    },

    /* ------------------------------------------------ état / rendu */
    duration() {
      if (Number.isFinite(audio.duration) && audio.duration > 0) return audio.duration;
      const current = this.state.current;
      return current && current.duration ? Number(current.duration) : 0;
    },

    applyState(state, { autoplay = true } = {}) {
      if (!state) return;
      const previousId = this.state.current && this.state.current.id;
      this.state = Object.assign({}, this.state, state);
      const current = this.state.current;

      this.renderTrackInfo();
      this.renderModes();
      this.emit('state', this.state);

      if (!current) {
        audio.removeAttribute('src');
        audio.load();
        this.setPlayingUI(false);
        return;
      }
      if (current.id !== previousId || !audio.src) {
        this.loadCurrent({ autoplay });
      }
    },

    loadCurrent({ autoplay = true } = {}) {
      const current = this.state.current;
      if (!current || !current.audio_url) return;
      this._retries = 0;
      this.setLoading(true);
      // Un paramètre unique évite toute réutilisation d'un cache partiel
      audio.src = `${current.audio_url}${current.audio_url.includes('?') ? '&' : '?'}_=${Date.now()}`;
      audio.load();
      this.emit('track', current);
      if (autoplay) this.play();
    },

    renderTrackInfo() {
      const current = this.state.current;
      const cover = $('#pbCover');
      const img = $('#pbCoverImg');

      $('#pbTitle').textContent = current ? (current.title || 'Sans titre') : 'Rien en lecture';
      $('#pbArtist').textContent = current ? (current.artist || 'Artiste inconnu') : 'Cat Music';
      $('#btnFav').classList.toggle('on', !!(current && current.favorite));
      $('#btnFav').disabled = !current;

      if (current && current.cover_url) {
        img.hidden = false;
        if (img.getAttribute('src') !== current.cover_url) img.src = current.cover_url;
        img.onerror = () => { img.hidden = true; };
      } else {
        img.hidden = true;
        img.removeAttribute('src');
      }
      cover.classList.toggle('spin', !!current && this.state.playing);

      $('#btnPrev').disabled = !current;
      $('#btnNext').disabled = !current;
      $('#timeTotal').textContent = formatTime(this.duration());
      document.title = current ? `${current.title} — ${current.artist || 'Cat Music'}` : 'Cat Music';
    },

    renderModes() {
      $('#btnShuffle').classList.toggle('on', !!this.state.shuffle);
      const repeat = $('#btnRepeat');
      repeat.classList.toggle('on', this.state.repeat !== 'off');
      repeat.classList.toggle('one', this.state.repeat === 'one');
      repeat.title = {
        off: 'Répétition désactivée (R)',
        all: 'Répéter la file (R)',
        one: 'Répéter le morceau (R)'
      }[this.state.repeat] || 'Répétition (R)';
    },

    renderProgress() {
      const duration = this.duration();
      const position = audio.currentTime || 0;
      const ratio = duration ? Math.min(1, position / duration) : 0;
      $('#seekFill').style.width = `${ratio * 100}%`;
      $('#timeCurrent').textContent = formatTime(position);
      $('#timeTotal').textContent = formatTime(duration);
      $('#seek').setAttribute('aria-valuenow', Math.round(ratio * 100));
    },

    renderBuffer() {
      const duration = this.duration();
      if (!duration || !audio.buffered.length) return;
      const end = audio.buffered.end(audio.buffered.length - 1);
      $('#seekBuffer').style.width = `${Math.min(100, (end / duration) * 100)}%`;
    },

    setLoading(loading) {
      this.loading = loading;
      $('#btnPlay').classList.toggle('loading', loading);
      $('#playSpinner').hidden = !loading;
      this.emit('loading', loading);
    },

    setPlayingUI(playing) {
      this.state.playing = playing;
      $('#playIcon').innerHTML = `<use href="#i-${playing ? 'pause' : 'play'}"/>`;
      $('#btnPlay').title = playing ? 'Pause (Espace)' : 'Lecture (Espace)';
      $('#pbCover').classList.toggle('spin', playing && !!this.state.current);
      this.emit('playing', playing);
      global.api.set_playing(playing).catch(() => {});
    },

    /* ------------------------------------------------ commandes */
    async play() {
      if (!this.state.current) return;
      try {
        // Le graphe d'effets doit exister avant la lecture, et le contexte
        // audio ne peut sortir de l'état « suspended » que sur un geste.
        if (global.Effects) {
          if (global.Effects.isActive()) global.Effects.ensureGraph();
          global.Effects.resume();
        }
        // Un clip en cours doit se taire : jamais deux sons en meme temps
        if (global.VideoMode) global.VideoMode.pauseForAudio();
        await audio.play();
      } catch (err) {
        if (err && err.name === 'NotAllowedError') {
          toast('Cliquez sur lecture pour démarrer le son.', 'info');
        } else if (err && err.name !== 'AbortError') {
          this.handleAudioError(err);
        }
      }
    },

    pause() { audio.pause(); },

    toggle() {
      if (!this.state.current) {
        toast('Choisissez une musique pour commencer.', 'info');
        return;
      }
      if (audio.paused) this.play(); else this.pause();
    },

    seekTo(seconds) {
      const duration = this.duration();
      if (!duration) return;
      const target = Math.min(Math.max(0, seconds), Math.max(0, duration - 0.3));
      try {
        audio.currentTime = target;
        this.renderProgress();
        this.emit('seek', target);
      } catch (err) {
        toast('Impossible de se déplacer dans cette piste.', 'warning');
      }
    },

    skip(delta) { this.seekTo((audio.currentTime || 0) + delta); },

    async next(manual = true) {
      try {
        const state = await global.api.next_track(manual);
        if (state && state.ended) {
          this.applyState(state, { autoplay: false });
          this.setPlayingUI(false);
          toast('Fin de la file d’attente.', 'info');
          return;
        }
        this.applyState(state, { autoplay: true });
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async previous() {
      // Au-delà de 3 s, on revient simplement au début du morceau
      if ((audio.currentTime || 0) > 3 && this.state.current) {
        this.seekTo(0);
        return;
      }
      try {
        this.applyState(await global.api.previous_track(), { autoplay: true });
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async playTracks(tracks, start = 0, context = null) {
      const list = Array.isArray(tracks) ? tracks : [tracks];
      if (!list.length) return;
      try {
        this.setLoading(true);
        this.applyState(await global.api.play(list, start, context || {}), { autoplay: true });
      } catch (err) {
        this.setLoading(false);
        toast(err.message, 'error');
      }
    },

    async playPlaylist(playlistId, start = 0, shuffle = false) {
      try {
        this.setLoading(true);
        this.applyState(await global.api.play_playlist(playlistId, start, shuffle), { autoplay: true });
      } catch (err) {
        this.setLoading(false);
        toast(err.message, 'error');
      }
    },

    async jumpTo(orderPos) {
      try {
        this.applyState(await global.api.jump_to(orderPos), { autoplay: true });
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async enqueue(tracks, nextUp = false) {
      try {
        this.applyState(await global.api.enqueue(tracks, nextUp), { autoplay: false });
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async toggleShuffle() {
      try {
        const result = await global.api.toggle_shuffle();
        this.state.shuffle = result.shuffle;
        if (result.player) {
          this.state.queue = result.player.queue;
          this.state.cursor = result.player.cursor;
          this.emit('state', this.state);
        }
        this.renderModes();
        toast(result.shuffle ? 'Lecture aléatoire activée' : 'Lecture aléatoire désactivée', 'info', 1800);
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async toggleRepeat() {
      try {
        const result = await global.api.toggle_repeat();
        this.state.repeat = result.repeat;
        this.renderModes();
        toast({
          off: 'Répétition désactivée',
          all: 'Répéter la file d’attente',
          one: 'Répéter ce morceau'
        }[result.repeat], 'info', 1800);
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    setVolume(ratio, persist = true) {
      const value = Math.min(1, Math.max(0, Number(ratio) || 0));
      this.state.volume = value;
      audio.volume = value;
      if (value > 0) { this.muted = false; this.lastVolume = value; }
      audio.muted = this.muted;

      $('#volFill').style.width = `${value * 100}%`;
      $('#volSlider').setAttribute('aria-valuenow', Math.round(value * 100));
      $('#volIcon').innerHTML = `<use href="#i-${(this.muted || value === 0) ? 'mute' : 'volume'}"/>`;
      this.emit('volume', value);
      if (persist) this.persistVolume(value);
    },

    persistVolume: throttle((value) => {
      global.api.set_volume(value).catch(() => {});
    }, 500),

    toggleMute() {
      if (this.muted || audio.volume === 0) {
        this.muted = false;
        this.setVolume(this.lastVolume || 0.8);
      } else {
        this.lastVolume = audio.volume || 0.8;
        this.muted = true;
        audio.muted = true;
        $('#volIcon').innerHTML = '<use href="#i-mute"/>';
      }
    },

    async toggleFavorite() {
      const current = this.state.current;
      if (!current) return;
      try {
        const result = await global.api.toggle_favorite(current);
        current.favorite = result.favorite;
        $('#btnFav').classList.toggle('on', result.favorite);
        this.emit('favorite', { trackId: result.track_id, favorite: result.favorite });
        toast(result.favorite ? 'Ajouté aux favoris' : 'Retiré des favoris', 'success', 1800);
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    /* ------------------------------------------------ remontée position */
    reportProgress: throttle(function (finished) {
      global.api.report_progress(audio.currentTime || 0, !!finished).catch(() => {});
    }, 4000),

    /* ------------------------------------------------ erreurs */
    handleAudioError(err) {
      this.setLoading(false);
      const current = this.state.current;
      if (!current) return;

      const code = audio.error ? audio.error.code : 0;
      // 1 = abandon, souvent provoqué par un changement de piste : on ignore
      if (code === 1 || (err && err.name === 'AbortError')) return;

      if (this._retries < 2) {
        this._retries += 1;
        const position = audio.currentTime || 0;
        console.warn('Relecture du flux (tentative %d)', this._retries);
        setTimeout(() => {
          audio.src = `${current.audio_url}${current.audio_url.includes('?') ? '&' : '?'}_=${Date.now()}`;
          audio.load();
          const resume = () => {
            audio.removeEventListener('canplay', resume);
            if (position > 1) { try { audio.currentTime = position; } catch (e) {} }
            this.play();
          };
          audio.addEventListener('canplay', resume);
        }, 600 * this._retries);
        return;
      }

      const label = current.is_local
        ? 'Fichier local illisible (déplacé ou format non pris en charge).'
        : 'Flux audio indisponible pour cette piste.';
      toast(`${label} Passage à la suivante…`, 'error', 5000);
      this._retries = 0;
      if (this.state.has_next) setTimeout(() => this.next(true), 900);
    }
  };

  global.Player = Player;
  global.audioEl = audio;
})(window);
