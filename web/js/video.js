/* ============================================================
   Cat Music — mode Vidéo
   Recherche de clips, grille de miniatures et lecteur intégré.
   L'audio et la vidéo ne sortent jamais en même temps : lancer
   un clip met la musique en pause, et inversement.
   ============================================================ */
(function (global) {
  'use strict';

  const {
    $, $$, el, icon, clear, formatTime, toast, confirmDialog,
    makeSlider, emptyState, errorBanner, skeletonCards, section, debounce
  } = global.UI;

  const VideoMode = {
    state: { queue: [], cursor: -1, current: null, repeat: 'off' },
    open: false,
    hd: false,
    ffmpeg: false,
    _bound: false,
    _lastQuery: '',
    _retried: false,
    _hideTimer: null,

    /* ------------------------------------------------- mise en place */
    init(payload) {
      if (payload) {
        if (payload.state) this.state = payload.state;
        this.ffmpeg = !!payload.ffmpeg;
      }
      if (this._bound) return this;
      const video = $('#videoEl');
      if (!video) return this;
      this.video = video;
      this.bindVideo();
      this.bindControls();
      this._bound = true;
      return this;
    },

    /* ------------------------------------------- événements du média */
    bindVideo() {
      const video = this.video;

      video.addEventListener('loadstart', () => this.setLoading(true));
      video.addEventListener('canplay', () => this.setLoading(false));
      video.addEventListener('playing', () => {
        this.setLoading(false);
        this._retried = false;
        this.renderPlaying(true);
        $('#vpBigPlay').hidden = true;
      });
      video.addEventListener('pause', () => {
        this.renderPlaying(false);
        if (!video.ended && video.currentTime > 0) $('#vpBigPlay').hidden = false;
      });
      video.addEventListener('waiting', () => this.setLoading(true));
      video.addEventListener('durationchange', () => this.renderProgress());
      video.addEventListener('progress', () => this.renderBuffer());
      video.addEventListener('timeupdate', () => {
        if (!this._seeking) this.renderProgress();
        this.reportProgress();
      });
      video.addEventListener('ended', () => this.next(false));
      video.addEventListener('error', () => this.handleError());
      video.addEventListener('volumechange', () => this.renderVolume());

      // Les commandes s'effacent pendant la lecture, et reviennent au survol
      const stage = $('#vpStage');
      stage.addEventListener('pointermove', () => {
        stage.classList.add('show-controls');
        clearTimeout(this._hideTimer);
        this._hideTimer = setTimeout(() => {
          if (!video.paused) stage.classList.remove('show-controls');
        }, 2600);
      });
      stage.addEventListener('pointerleave', () => stage.classList.remove('show-controls'));
      video.addEventListener('click', () => this.toggle());
      video.addEventListener('dblclick', () => this.toggleFullscreen());
    },

    bindControls() {
      $('#vpPlay').addEventListener('click', () => this.toggle());
      $('#vpBigPlay').addEventListener('click', () => this.toggle());
      $('#vpPrev').addEventListener('click', () => this.previous());
      $('#vpNext').addEventListener('click', () => this.next(true));
      $('#vpClose').addEventListener('click', () => this.hide());
      $('#vpMute').addEventListener('click', () => {
        this.video.muted = !this.video.muted;
        this.renderVolume();
      });
      $('#vpFullscreen').addEventListener('click', () => this.toggleFullscreen());
      $('#vpFav').addEventListener('click', () => this.toggleFavorite());
      $('#vpQueueToggle').addEventListener('click', () => this.toggleQueue());
      $('#vpRetry').addEventListener('click', () => this.reload());
      $('#vpSkip').addEventListener('click', () => this.next(true));
      $('#vpQuality').addEventListener('click', () => this.toggleQuality());

      $('#vpQueueClear').addEventListener('click', async () => {
        try {
          this.apply(await global.api.clear_video_queue());
          this.renderQueue();
        } catch (err) { toast(err.message, 'error'); }
      });

      const seek = $('#vpSeek');
      makeSlider(seek, {
        onChange: (ratio, dragging) => {
          this._seeking = dragging;
          $('#vpFill').style.width = `${ratio * 100}%`;
          $('#vpTimeCurrent').textContent = formatTime(ratio * (this.video.duration || 0));
          seek.setAttribute('aria-valuenow', Math.round(ratio * 100));
        },
        onCommit: (ratio) => {
          this._seeking = false;
          const duration = this.video.duration || 0;
          if (!duration || !Number.isFinite(duration)) return;
          try { this.video.currentTime = ratio * duration; } catch (err) { /* flux non déplaçable */ }
        }
      });

      makeSlider($('#vpVol'), {
        onChange: (ratio) => {
          this.video.volume = Math.min(1, Math.max(0, ratio));
          this.video.muted = this.video.volume === 0;
        }
      });
    },

    /* ------------------------------------------------- lecture */
    apply(state) {
      if (!state) return;
      this.state = Object.assign({}, this.state, state);
      return this.state;
    },

    /** Lance un clip. `list` permet d'enchaîner toute une grille. */
    async play(video, list = null, index = 0) {
      if (!video) return;
      try {
        this.init();
        // La musique et la vidéo ne jouent jamais ensemble
        if (global.Player && !global.audioEl.paused) global.Player.pause();
        if (global.NowPlaying && global.NowPlaying.open) global.NowPlaying.hide();

        const state = await global.api.play_video(video, list, index, this.hd);
        this.apply(state);
        this.show();
        this.load();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    /** Charge dans l'élément <video> le clip courant de la file. */
    load(autoplay = true) {
      const current = this.state.current;
      if (!current) return;

      this.showError(null);
      this.setLoading(true);
      const url = this.hd && current.hd_url ? current.hd_url : current.video_url;
      // Un paramètre unique évite de rejouer un cache partiel
      this.video.src = `${url}${url.includes('?') ? '&' : '?'}_=${Date.now()}`;
      this.video.load();

      this.renderTrack();
      this.renderQueue();
      // En HD le flux est produit en direct : le déplacement est impossible
      $('#vpSeek').classList.toggle('disabled', this.hd);
      $('#vpBigPlay').hidden = true;

      if (autoplay) {
        this.video.play().catch((err) => {
          if (err && err.name === 'NotAllowedError') {
            $('#vpBigPlay').hidden = false;
            this.setLoading(false);
          }
        });
      }
    },

    reload() {
      this.showError(null);
      this.load(true);
    },

    toggle() {
      if (!this.state.current) return;
      if (this.video.paused) {
        if (global.Player && !global.audioEl.paused) global.Player.pause();
        this.video.play().catch(() => {});
      } else {
        this.video.pause();
      }
    },

    /** Appelé par le lecteur audio : la musique reprend la main. */
    pauseForAudio() {
      if (this.video && !this.video.paused) this.video.pause();
    },

    async next(manual = true) {
      try {
        const state = await global.api.next_video(manual);
        if (state.ended) {
          this.apply(state);
          this.video.pause();
          $('#vpBigPlay').hidden = false;
          this.renderQueue();
          return;
        }
        this.apply(state);
        this.load();
      } catch (err) { toast(err.message, 'error'); }
    },

    async previous() {
      try {
        // Avant 4 secondes on revient au clip précédent, sinon on recommence
        if (this.video.currentTime > 4 && !this.hd) {
          this.video.currentTime = 0;
          return;
        }
        this.apply(await global.api.previous_video());
        this.load();
      } catch (err) { toast(err.message, 'error'); }
    },

    async jump(index) {
      try {
        this.apply(await global.api.jump_video(index));
        this.load();
      } catch (err) { toast(err.message, 'error'); }
    },

    async enqueue(video, nextUp = false) {
      try {
        this.apply(await global.api.enqueue_video([video], nextUp));
        this.renderQueue();
        toast(nextUp ? 'Clip ajouté juste après' : 'Clip ajouté à la file', 'success', 1800);
      } catch (err) { toast(err.message, 'error'); }
    },

    /* --------------------------------------------------- qualité */
    async toggleQuality() {
      if (!this.ffmpeg) {
        return toast('FFmpeg est nécessaire pour la haute définition.', 'warning', 5000);
      }
      const position = this.video.currentTime || 0;
      this.hd = !this.hd;
      $('#vpQuality').classList.toggle('on', this.hd);
      $('#vpQuality').textContent = this.hd ? 'HD' : 'SD';

      try {
        this.apply(await global.api.get_video_state(this.hd));
      } catch (err) { /* l'état local suffit */ }
      this.load();

      if (this.hd) {
        toast('Haute définition : le flux est assemblé en direct, le déplacement est désactivé.',
          'info', 6000);
      } else if (position > 2) {
        // En SD on peut reprendre là où on s'était arrêté
        const resume = () => {
          try { this.video.currentTime = position; } catch (err) { /* ignoré */ }
          this.video.removeEventListener('loadedmetadata', resume);
        };
        this.video.addEventListener('loadedmetadata', resume);
      }
    },

    /* ------------------------------------------------ plein écran */
    toggleFullscreen() {
      const stage = $('#vpStage');
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      } else if (stage.requestFullscreen) {
        stage.requestFullscreen().catch(() =>
          toast('Le plein écran a été refusé par le système.', 'warning'));
      }
    },

    /* ------------------------------------------------- affichage */
    show() {
      const root = $('#videoPlayer');
      if (!root || this.open) return;
      this.open = true;
      root.hidden = false;
      requestAnimationFrame(() => root.classList.add('visible'));
      this.renderQueue();
    },

    hide() {
      const root = $('#videoPlayer');
      if (!root || !this.open) return;
      this.open = false;
      this.video.pause();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      root.classList.remove('visible');
      setTimeout(() => { if (!this.open) root.hidden = true; }, 420);
    },

    toggleQueue() {
      const root = $('#videoPlayer');
      const next = !root.classList.contains('queue-open');
      root.classList.toggle('queue-open', next);
      $('#vpQueueToggle').classList.toggle('on', next);
      if (next) this.renderQueue();
    },

    setLoading(loading) {
      $('#vpLoading').hidden = !loading;
    },

    showError(message) {
      const box = $('#vpError');
      box.hidden = !message;
      if (message) {
        $('#vpErrorText').textContent = message;
        this.setLoading(false);
      }
    },

    handleError() {
      const current = this.state.current;
      const error = this.video.error;
      // Une première erreur vient souvent d'un lien expiré : on retente une fois
      if (!this._retried && current) {
        this._retried = true;
        setTimeout(() => this.load(true), 400);
        return;
      }
      const codes = {
        1: 'Lecture interrompue.',
        2: 'Problème de réseau pendant la lecture du clip.',
        3: 'Ce clip ne peut pas être décodé par le lecteur.',
        4: 'Ce clip est indisponible ou son format n’est pas pris en charge.'
      };
      this.showError(
        (error && codes[error.code]) || 'Ce clip est indisponible.'
      );
    },

    /* ---------------------------------------------------- rendus */
    renderTrack() {
      const current = this.state.current;
      $('#vpTitle').textContent = current ? current.title : 'Clip';
      $('#vpArtist').textContent = current
        ? [current.artist, current.meta && current.meta.uploader]
          .filter((v, i, a) => v && a.indexOf(v) === i).join(' · ')
        : '';
      $('#vpFav').classList.toggle('on', !!(current && current.favorite));
      $('#vpPrev').disabled = !this.state.has_previous;
      $('#vpNext').disabled = !this.state.has_next;
      $('#vpQuality').textContent = this.hd ? 'HD' : 'SD';
      $('#vpQuality').classList.toggle('on', this.hd);
      $('#vpQuality').disabled = !this.ffmpeg;
      $('#vpQuality').title = this.ffmpeg
        ? 'Basculer entre définition standard et haute définition'
        : 'FFmpeg est nécessaire pour la haute définition';
    },

    renderPlaying(playing) {
      $('#vpPlayIcon').innerHTML = `<use href="#i-${playing ? 'pause' : 'play'}"/>`;
      $('#vpPlay').title = playing ? 'Pause' : 'Lecture';
    },

    renderProgress() {
      const duration = this.video.duration;
      const position = this.video.currentTime || 0;
      const known = Number.isFinite(duration) && duration > 0;
      const ratio = known ? Math.min(1, position / duration) : 0;
      $('#vpFill').style.width = `${ratio * 100}%`;
      $('#vpTimeCurrent').textContent = formatTime(position);
      $('#vpTimeTotal').textContent = known
        ? formatTime(duration)
        : formatTime((this.state.current && this.state.current.duration) || 0);
      $('#vpSeek').setAttribute('aria-valuenow', Math.round(ratio * 100));
    },

    renderBuffer() {
      const duration = this.video.duration;
      if (!Number.isFinite(duration) || !duration || !this.video.buffered.length) return;
      const end = this.video.buffered.end(this.video.buffered.length - 1);
      $('#vpBuffer').style.width = `${Math.min(100, (end / duration) * 100)}%`;
    },

    renderVolume() {
      const value = this.video.muted ? 0 : this.video.volume;
      $('#vpVolFill').style.width = `${value * 100}%`;
      $('#vpVol').setAttribute('aria-valuenow', Math.round(value * 100));
      $('#vpVolIcon').innerHTML = `<use href="#i-${value === 0 ? 'mute' : 'volume'}"/>`;
    },

    renderQueue() {
      const list = clear($('#vpQueueList'));
      const queue = this.state.queue || [];
      if (!queue.length) {
        list.appendChild(el('div', { class: 'vp-queue-empty', text: 'Aucun clip en attente.' }));
        return;
      }
      queue.forEach((video, index) => {
        const item = el('button', {
          class: `vq-item${index === this.state.cursor ? ' current' : ''}`,
          onclick: () => this.jump(index)
        }, [
          el('span', { class: 'vq-thumb' },
            video.thumb_url ? el('img', { src: video.thumb_url, alt: '', loading: 'lazy' }) : null),
          el('span', { class: 'vq-text' }, [
            el('span', { class: 'vq-title', text: video.title }),
            el('span', { class: 'vq-artist', text: video.artist || '' })
          ]),
          el('span', {
            class: 'vq-remove', html: icon('close'), title: 'Retirer',
            onclick: async (event) => {
              event.stopPropagation();
              try {
                this.apply(await global.api.remove_from_video_queue(index));
                this.renderQueue();
              } catch (err) { toast(err.message, 'error'); }
            }
          })
        ]);
        list.appendChild(item);
      });
    },

    reportProgress: null,   // défini plus bas (limité en fréquence)

    /* ------------------------------------------------- favoris */
    async toggleFavorite(video, button) {
      const target = video || this.state.current;
      if (!target) return;
      try {
        const result = await global.api.toggle_video_favorite(target);
        target.favorite = result.favorite;
        if (button) button.classList.toggle('on', result.favorite);
        if (this.state.current && this.state.current.id === target.id) {
          this.state.current.favorite = result.favorite;
          $('#vpFav').classList.toggle('on', result.favorite);
        }
        $$(`.vcard-fav[data-video-id="${CSS.escape(target.id)}"]`)
          .forEach((node) => node.classList.toggle('on', result.favorite));
        toast(result.favorite ? 'Clip ajouté aux favoris' : 'Clip retiré des favoris',
          'success', 1600);
      } catch (err) { toast(err.message, 'error'); }
    },

    /* =============================================================
       Rendus réutilisables de la rubrique Vidéos
       ============================================================= */
    card(video, list, index) {
      const thumb = el('div', { class: 'vcard-thumb' }, [
        video.thumb_url
          ? el('img', { src: video.thumb_url, alt: '', loading: 'lazy' })
          : el('div', { class: 'fallback', html: icon('video') }),
        el('div', { class: 'vcard-play', html: `<span>${icon('play')}</span>` }),
        video.duration
          ? el('span', { class: 'vcard-duration', text: formatTime(video.duration) })
          : null,
        el('button', {
          class: `vcard-fav${video.favorite ? ' on' : ''}`,
          dataset: { videoId: video.id },
          title: 'Mettre en favori',
          html: icon('heart'),
          onclick: (event) => {
            event.stopPropagation();
            this.toggleFavorite(video, event.currentTarget);
          }
        })
      ]);

      const card = el('button', { class: 'vcard', dataset: { videoId: video.id } }, [
        thumb,
        el('div', { class: 'vcard-text' }, [
          el('div', { class: 'vcard-title', text: video.title }),
          el('div', { class: 'vcard-artist', text: video.artist || '' })
        ])
      ]);
      card.addEventListener('click', () => this.play(video, list, index));
      card.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        global.UI.contextMenu(event, [
          { icon: 'play', label: 'Regarder', onClick: () => this.play(video, list, index) },
          { icon: 'queue', label: 'Lire ensuite', onClick: () => this.enqueue(video, true) },
          { icon: 'plus', label: 'Ajouter à la file', onClick: () => this.enqueue(video) },
          {
            icon: 'heart',
            label: video.favorite ? 'Retirer des favoris' : 'Mettre en favori',
            onClick: () => this.toggleFavorite(video)
          },
          { separator: true },
          {
            icon: 'link', label: 'Ouvrir la page d’origine',
            onClick: () => global.api.open_external(video.url)
              .catch((err) => toast(err.message, 'error'))
          }
        ]);
      });
      return card;
    },

    grid(videos) {
      const node = el('div', { class: 'vgrid' });
      videos.forEach((video, index) => node.appendChild(this.card(video, videos, index)));
      return node;
    }
  };

  VideoMode.reportProgress = global.UI.throttle(function () {
    const self = global.VideoMode;
    if (!self.state.current || !self.video || self.video.paused) return;
    global.api.report_video_progress(self.video.currentTime || 0).catch(() => {});
  }, 15000);

  global.VideoMode = VideoMode;
})(window);
