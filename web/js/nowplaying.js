/* ============================================================
   Cat Music — écran de lecture immersif
   Ce module ne contient aucune logique de lecture : il reflète
   l'état de global.Player et renvoie chaque action vers les
   fonctions existantes (lecture, file d'attente, favoris,
   effets, paroles LRCLIB). Il se contente d'afficher.
   ============================================================ */
(function (global) {
  'use strict';

  const { $, formatTime, makeSlider } = global.UI;

  const NowPlaying = {
    open: false,
    _bound: false,
    _coverUrl: null,

    /* ------------------------------------------------- mise en place */
    init() {
      if (this._bound) return this;
      const root = $('#nowPlaying');
      if (!root) return this;
      this.root = root;

      this.bindControls();
      this.bindPlayer();
      this._bound = true;

      this.renderTrack();
      this.renderProgress();
      this.renderModes();
      this.renderVolume(global.Player.state.volume);
      this.renderPlaying(global.Player.state.playing);
      return this;
    },

    /** Chaque commande appelle la méthode déjà existante du lecteur. */
    bindControls() {
      const P = global.Player;

      $('#npPlay').addEventListener('click', () => P.toggle());
      $('#npNext').addEventListener('click', () => P.next(true));
      $('#npPrev').addEventListener('click', () => P.previous());
      $('#npShuffle').addEventListener('click', () => P.toggleShuffle());
      $('#npRepeat').addEventListener('click', () => P.toggleRepeat());
      $('#npMute').addEventListener('click', () => P.toggleMute());
      $('#npFav').addEventListener('click', () => P.toggleFavorite());
      $('#npQueue').addEventListener('click', () => {
        this.hide();
        global.App.togglePane('queue');
      });
      $('#npCollapse').addEventListener('click', () => this.hide());

      const seek = $('#npSeek');
      makeSlider(seek, {
        onChange: (ratio, dragging) => {
          P.seeking = dragging;
          $('#npSeekFill').style.width = `${ratio * 100}%`;
          $('#npTimeCurrent').textContent = formatTime(ratio * P.duration());
          seek.setAttribute('aria-valuenow', Math.round(ratio * 100));
        },
        onCommit: (ratio) => {
          P.seeking = false;
          P.seekTo(ratio * P.duration());
        }
      });

      makeSlider($('#npVol'), {
        onChange: (ratio) => P.setVolume(ratio, false),
        onCommit: (ratio) => P.setVolume(ratio, true)
      });
    },

    /** S'abonne aux événements déjà émis par le lecteur. */
    bindPlayer() {
      const P = global.Player;
      P.on('track', () => this.renderTrack());
      P.on('state', () => { this.renderTrack(); this.renderModes(); });
      P.on('playing', (playing) => this.renderPlaying(playing));
      P.on('time', () => { if (!P.seeking) this.renderProgress(); });
      P.on('seek', () => this.renderProgress());
      P.on('volume', (value) => this.renderVolume(value));
      P.on('loading', (loading) => this.renderLoading(loading));
      P.on('favorite', ({ trackId, favorite }) => {
        const current = P.state.current;
        if (current && current.id === trackId) {
          $('#npFav').classList.toggle('on', !!favorite);
        }
      });
    },

    /* ----------------------------------------------- ouverture */
    show() {
      if (!this._bound) this.init();
      if (this.open) return;
      const root = $('#nowPlaying');
      if (!root) return;

      this.open = true;
      root.hidden = false;
      // Un souffle avant d'animer : l'élément doit être dans le flux
      requestAnimationFrame(() => root.classList.add('visible'));
      document.body.classList.add('np-open');
      $('#btnNowPlaying').classList.add('on');

      this.renderTrack();
      this.renderProgress();
      this.renderModes();
      this.renderVolume(global.Player.state.volume);
      // Les paroles ont été rendues pendant que l'écran était masqué :
      // on les recale sur la ligne en cours sans animation.
      requestAnimationFrame(() => global.Lyrics.refreshScroll());
    },

    hide() {
      if (!this.open) return;
      const root = $('#nowPlaying');
      this.open = false;
      root.classList.remove('visible');
      document.body.classList.remove('np-open');
      $('#btnNowPlaying').classList.remove('on');
      setTimeout(() => { if (!this.open) root.hidden = true; }, 420);
    },

    toggle() {
      if (this.open) this.hide(); else this.show();
    },

    /* -------------------------------------------------- rendus */
    renderTrack() {
      const current = global.Player.state.current;
      const img = $('#npArtImg');

      $('#npTitle').textContent = current ? (current.title || 'Sans titre') : 'Rien en lecture';
      $('#npArtist').textContent = current ? (current.artist || 'Artiste inconnu') : 'Cat Music';
      $('#npFav').classList.toggle('on', !!(current && current.favorite));
      $('#npFav').disabled = !current;
      $('#npPrev').disabled = !current;
      $('#npNext').disabled = !current;

      const cover = current && current.cover_url ? current.cover_url : null;
      if (cover !== this._coverUrl) {
        this._coverUrl = cover;
        const backdrop = $('#npBackdrop');
        if (cover) {
          img.hidden = false;
          img.src = cover;
          img.onerror = () => { img.hidden = true; backdrop.classList.remove('on'); };
          backdrop.style.backgroundImage = `url("${cover}")`;
          backdrop.classList.add('on');
        } else {
          img.hidden = true;
          img.removeAttribute('src');
          backdrop.classList.remove('on');
          backdrop.style.backgroundImage = '';
        }
      }
      $('#npTimeTotal').textContent = formatTime(global.Player.duration());
    },

    renderProgress() {
      const audio = global.audioEl;
      const duration = global.Player.duration();
      const position = audio ? (audio.currentTime || 0) : 0;
      const ratio = duration ? Math.min(1, position / duration) : 0;

      $('#npSeekFill').style.width = `${ratio * 100}%`;
      $('#npTimeCurrent').textContent = formatTime(position);
      $('#npTimeTotal').textContent = formatTime(duration);
      $('#npSeek').setAttribute('aria-valuenow', Math.round(ratio * 100));

      if (audio && duration && audio.buffered.length) {
        const end = audio.buffered.end(audio.buffered.length - 1);
        $('#npSeekBuffer').style.width = `${Math.min(100, (end / duration) * 100)}%`;
      }
    },

    renderPlaying(playing) {
      $('#npPlayIcon').innerHTML = `<use href="#i-${playing ? 'pause' : 'play'}"/>`;
      $('#npPlay').title = playing ? 'Pause (Espace)' : 'Lecture (Espace)';
      this.root.classList.toggle('playing', !!playing);
    },

    renderLoading(loading) {
      $('#npPlay').classList.toggle('loading', !!loading);
      $('#npSpinner').hidden = !loading;
    },

    renderModes() {
      const state = global.Player.state;
      $('#npShuffle').classList.toggle('on', !!state.shuffle);
      const repeat = state.repeat || 'off';
      $('#npRepeat').classList.toggle('on', repeat !== 'off');
      $('#npRepeat').classList.toggle('one', repeat === 'one');
    },

    renderVolume(value) {
      const ratio = Math.min(1, Math.max(0, Number(value) || 0));
      const muted = global.Player.muted || ratio === 0;
      $('#npVolFill').style.width = `${ratio * 100}%`;
      $('#npVol').setAttribute('aria-valuenow', Math.round(ratio * 100));
      $('#npVolIcon').innerHTML = `<use href="#i-${muted ? 'mute' : 'volume'}"/>`;
    }
  };

  global.NowPlaying = NowPlaying;
})(window);
