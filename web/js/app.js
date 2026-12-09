/* ============================================================
   Cat Music — chef d'orchestre de l'interface
   Démarrage, navigation, panneau latéral, file d'attente,
   raccourcis clavier, import de fichiers, notifications.
   ============================================================ */
(function (global) {
  'use strict';

  const {
    $, $$, el, icon, clear, formatTime, plural, toast, modal, closeModal,
    confirmDialog, promptDialog, contextMenu, artNode, emptyState, debounce
  } = global.UI;

  const App = {
    app: { name: 'Cat Music', version: '1.0.0' },
    settings: {},
    themes: [],
    view: 'home',
    params: {},
    history: [],
    paneTab: 'lyrics',
    paneOpen: false,
    playlists: [],
    maximized: false,
    fullscreen: false,
    _npShown: false,

    /* ============================================ démarrage */
    async boot() {
      const status = $('#splashStatus');
      const setStatus = (text) => { if (status) status.textContent = text; };

      try {
        setStatus('Connexion au moteur Python…');
        await global.api.ready();

        setStatus('Chargement de vos données…');
        const data = await global.api.bootstrap();

        this.app = data.app;
        this.settings = data.settings;
        this.themes = data.themes;

        this.applyTheme(this.settings.theme);
        $('#brandVersion').textContent = `v${this.app.version}`;
        $('#ffmpegBadge').hidden = !!this.app.ffmpeg;

        setStatus('Préparation du lecteur…');
        global.Player.init(data.player);
        global.Lyrics.init();

        // Effets audio : le catalogue vient de Python, l'état est restauré
        if (data.effects) {
          global.Effects.init(data.effects.catalogue, data.effects.state);
          global.Effects.onChange(() => this.updateEffectsIndicator());
        }
        if (data.window) {
          this.maximized = !!data.window.maximized;
          this.fullscreen = !!data.window.fullscreen;
        }

        global.NowPlaying.init();
        global.VideoMode.init(data.video);

        this.bindNav();
        this.bindTopbar();
        this.bindTitlebar();
        this.bindPane();
        this.bindKeyboard();
        this.bindDragAndDrop();
        this.bindPlayerEvents();
        this.updateEffectsIndicator();
        this.updateWindowChrome();
        this.updateTitlebarNow();

        await this.loadPlaylistNav();
        this.go('home');

        // Affichage de l'application
        $('#app').hidden = false;
        const splash = $('#splash');
        splash.classList.add('hide');
        setTimeout(() => splash.remove(), 500);

        if (!this.app.ffmpeg) {
          toast('FFmpeg introuvable : les téléchargements ne seront pas convertis.', 'warning', 7000);
        }
      } catch (err) {
        console.error(err);
        setStatus('');
        const splash = $('#splash');
        clear(splash);
        splash.appendChild(el('div', { class: 'empty' }, [
          el('div', { class: 'empty-icon', html: icon('close') }),
          el('h3', { text: 'Cat Music n’a pas pu démarrer' }),
          el('p', { text: err.message || String(err) }),
          el('p', {
            class: 'muted',
            text: 'Vérifiez la console (python main.py --debug) et le fichier de journal.'
          }),
          el('button', {
            class: 'primary-btn', text: 'Réessayer',
            onclick: () => global.location.reload()
          })
        ]));
      }
    },

    /* ============================================ thème */
    applyTheme(themeId) {
      const theme = this.themes.find((t) => t.id === themeId) || this.themes[0];
      if (!theme) return;
      document.documentElement.dataset.theme = theme.id;
      this.settings.theme = theme.id;
    },

    async setSetting(key, value) {
      try {
        this.settings = await global.api.set_setting(key, value);
        return this.settings;
      } catch (err) {
        toast(err.message, 'error');
        throw err;
      }
    },

    /* ============================================ navigation */
    bindNav() {
      $$('.nav-item', $('#nav')).forEach((button) => {
        button.addEventListener('click', () => this.go(button.dataset.view));
      });
      $$('.sidebar-foot .nav-item').forEach((button) => {
        button.addEventListener('click', () => this.go(button.dataset.view));
      });
      $('#btnNewPlaylist').addEventListener('click', () => this.createPlaylist());
      $('#btnBack').addEventListener('click', () => this.back());
    },

    go(view, params = {}, { push = true } = {}) {
      const target = global.Views[view];
      if (!target) return;

      if (push && (this.view !== view || JSON.stringify(this.params) !== JSON.stringify(params))) {
        this.history.push({ view: this.view, params: this.params });
        if (this.history.length > 40) this.history.shift();
      }
      this.view = view;
      this.params = params;

      // État actif de la navigation
      $$('.nav-item').forEach((button) =>
        button.classList.toggle('active', button.dataset.view === view));
      $$('.pl-item').forEach((button) =>
        button.classList.toggle('active',
          view === 'playlist' && String(params.id) === button.dataset.id));

      $('#btnBack').disabled = !this.history.length;
      this.updateModeSwitch(view);

      const host = clear($('#viewHost'));
      host.scrollTop = 0;
      try {
        target.render(host, params);
      } catch (err) {
        console.error(err);
        host.appendChild(el('div', { class: 'view' }, [
          global.UI.errorBanner(`Erreur d’affichage : ${err.message}`, () => this.go(view, params, { push: false }))
        ]));
      }
    },

    /** Reflete la rubrique courante sur la bascule Musique / Video. */
    updateModeSwitch(view) {
      const node = $('#btnModeSwitch');
      if (!node) return;
      const video = view === 'videos';
      $$('.mode-opt', node).forEach((option) =>
        option.classList.toggle('active', (option.dataset.mode === 'video') === video));
      node.title = video ? 'Revenir au mode Musique' : 'Passer au mode Video';
    },

    back() {
      const previous = this.history.pop();
      if (!previous) return;
      this.go(previous.view, previous.params, { push: false });
    },

    /** Recharge la vue courante si elle fait partie des vues listées. */
    refreshIfView(views) {
      if (views.includes(this.view)) this.go(this.view, this.params, { push: false });
    },

    /* ============================================ barre du haut */
    /* ============================================ barre de titre */
    bindTitlebar() {
      const bar = $('#titlebar');
      if (!bar) return;

      $('#winMinimize').addEventListener('click', async () => {
        try { await global.api.window_minimize(); }
        catch (err) { toast(err.message, 'error'); }
      });

      $('#winMaximize').addEventListener('click', () => this.toggleMaximize());

      $('#winClose').addEventListener('click', async () => {
        try { await global.api.window_close(); }
        catch (err) { toast(err.message, 'error'); }
      });

      // Double-clic sur la zone de déplacement : agrandir / restaurer
      const drag = $('#titlebarDrag');
      if (drag) {
        drag.addEventListener('dblclick', (event) => {
          if (event.target.closest('.win-btn')) return;
          this.toggleMaximize();
        });
      }
    },

    async toggleMaximize() {
      try {
        const state = await global.api.window_toggle_maximize();
        this.maximized = !!state.maximized;
        this.updateWindowChrome();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async toggleFullscreen() {
      try {
        const state = await global.api.window_toggle_fullscreen();
        this.fullscreen = !!state.fullscreen;
        if ('maximized' in state) this.maximized = !!state.maximized;
        this.updateWindowChrome();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    /** Reflète l'état de la fenêtre : icône agrandir/restaurer, plein écran. */
    updateWindowChrome() {
      const use = $('#winMaxIcon use');
      if (use) use.setAttribute('href', this.maximized ? '#i-restore' : '#i-max');
      const button = $('#winMaximize');
      if (button) {
        const label = this.maximized ? 'Restaurer' : 'Agrandir';
        button.title = label;
        button.setAttribute('aria-label', label);
      }
      $('#app').classList.toggle('is-fullscreen', this.fullscreen);
    },

    /** Pastille d'activité sur le bouton « Effets audio » de la barre de lecture. */
    updateEffectsIndicator() {
      const button = $('#btnEffects');
      if (!button || !global.Effects) return;
      const active = global.Effects.isActive();
      button.classList.toggle('on', active);
      const summary = active ? global.Effects.summary() : '';
      button.title = active ? `Effets audio — ${summary}` : 'Effets audio';
    },

    /** Titre « en lecture » affiché au centre de la barre de titre. */
    updateTitlebarNow() {
      const node = $('#titlebarNow');
      if (!node) return;
      const track = global.Player.state.current;
      node.textContent = track ? `${track.title} — ${track.artist || 'Artiste inconnu'}` : '';
    },

    bindTopbar() {
      const input = $('#globalSearch');
      const run = debounce(() => {
        const query = input.value.trim();
        if (query.length < 2) return;
        this.go('search', { query });
      }, 480);

      input.addEventListener('input', run);
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          const query = input.value.trim();
          if (query) this.go('search', { query });
        }
        if (event.key === 'Escape') { input.value = ''; input.blur(); }
      });

      $('#btnImportFiles').addEventListener('click', () => this.importFiles());
      $('#btnImportUrl').addEventListener('click', () => this.importUrl());

      const fx = $('#btnEffects');
      if (fx) fx.addEventListener('click', () => this.go('effects'));

      // Écran de lecture : bouton dédié, ou clic sur la pochette / le titre
      const mode = $('#btnModeSwitch');
      if (mode) {
        mode.addEventListener('click', () => {
          // La bascule mene d'un cote a l'autre : musique <-> videos
          const goingToVideo = this.view !== 'videos';
          this.go(goingToVideo ? 'videos' : 'home');
        });
      }

      const open = $('#btnNowPlaying');
      if (open) open.addEventListener('click', () => global.NowPlaying.toggle());
      const cover = $('#pbCover');
      if (cover) {
        cover.style.cursor = 'pointer';
        cover.title = 'Écran de lecture (N)';
        cover.addEventListener('click', () => {
          if (global.Player.state.current) global.NowPlaying.show();
        });
      }
    },

    /* ============================================ playlists (barre latérale) */
    async loadPlaylistNav() {
      const host = $('#playlistNav');
      try {
        this.playlists = await global.api.get_playlists();
      } catch (err) {
        return;
      }
      clear(host);

      if (!this.playlists.length) {
        host.appendChild(el('button', {
          class: 'pl-item',
          onclick: () => this.createPlaylist()
        }, [
          el('div', { class: 'pl-thumb', html: icon('plus') }),
          el('div', { class: 'pl-meta' }, [
            el('b', { text: 'Créer une playlist' }),
            el('small', { text: 'Rangez vos titres' })
          ])
        ]));
        return;
      }

      this.playlists.forEach((playlist) => {
        const item = el('button', {
          class: `pl-item${this.view === 'playlist' && String(this.params.id) === String(playlist.id) ? ' active' : ''}`,
          dataset: { id: String(playlist.id) },
          onclick: () => this.go('playlist', { id: playlist.id })
        }, [
          artNode(playlist.cover_url, 'list', 'pl-thumb'),
          el('div', { class: 'pl-meta' }, [
            el('b', { text: playlist.name }),
            el('small', { text: plural(playlist.count || 0, 'titre') })
          ])
        ]);
        item.addEventListener('contextmenu', (event) => contextMenu(event, [
          { label: 'Lire', icon: 'play', onClick: () => global.Player.playPlaylist(playlist.id) },
          { label: 'Lire en aléatoire', icon: 'shuffle', onClick: () => global.Player.playPlaylist(playlist.id, 0, true) },
          { separator: true },
          { label: 'Ouvrir', icon: 'list', onClick: () => this.go('playlist', { id: playlist.id }) },
          {
            label: 'Renommer', icon: 'edit',
            onClick: async () => {
              const name = await promptDialog({
                title: 'Renommer la playlist', label: 'Nom',
                value: playlist.name, confirmLabel: 'Enregistrer'
              });
              if (!name) return;
              try {
                await global.api.update_playlist(playlist.id, name, null);
                this.loadPlaylistNav();
                this.refreshIfView(['playlist']);
              } catch (err) { toast(err.message, 'error'); }
            }
          },
          { separator: true },
          {
            label: 'Supprimer', icon: 'trash', danger: true,
            onClick: async () => {
              const confirmed = await confirmDialog({
                title: 'Supprimer la playlist ?',
                message: `« ${playlist.name} » sera définitivement supprimée.`,
                confirmLabel: 'Supprimer', danger: true
              });
              if (!confirmed) return;
              try {
                await global.api.delete_playlist(playlist.id);
                await this.loadPlaylistNav();
                if (this.view === 'playlist' && String(this.params.id) === String(playlist.id)) {
                  this.go('home');
                }
              } catch (err) { toast(err.message, 'error'); }
            }
          }
        ]));
        host.appendChild(item);
      });
    },

    async createPlaylist() {
      const name = await promptDialog({
        title: 'Nouvelle playlist',
        subtitle: 'Donnez-lui un nom, vous pourrez la remplir ensuite.',
        label: 'Nom de la playlist',
        placeholder: 'Mes coups de cœur',
        confirmLabel: 'Créer'
      });
      if (!name) return;
      try {
        const playlist = await global.api.create_playlist(name);
        await this.loadPlaylistNav();
        this.go('playlist', { id: playlist.id });
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    /* ============================================ panneau droit */
    bindPane() {
      $$('.pane-tab').forEach((tab) => {
        tab.addEventListener('click', () => this.openPane(tab.dataset.pane));
      });
      $('#btnClosePane').addEventListener('click', () => this.closePane());
      $('#btnLyricsPane').addEventListener('click', () => this.togglePane('lyrics'));
      $('#btnQueuePane').addEventListener('click', () => this.togglePane('queue'));

      $('#btnQueueClear').addEventListener('click', async () => {
        const confirmed = await confirmDialog({
          title: 'Vider la file d’attente ?',
          message: 'La lecture en cours sera arrêtée.',
          confirmLabel: 'Vider', danger: true
        });
        if (!confirmed) return;
        try {
          global.audioEl.pause();
          global.Player.applyState(await global.api.clear_queue(), { autoplay: false });
          this.renderQueue();
        } catch (err) { toast(err.message, 'error'); }
      });

      $('#btnQueueToPlaylist').addEventListener('click', async () => {
        if (!global.Player.state.queue.length) {
          return toast('La file d’attente est vide.', 'info');
        }
        const name = await promptDialog({
          title: 'Enregistrer la file d’attente',
          subtitle: `${plural(global.Player.state.queue.length, 'titre')} seront enregistrés.`,
          label: 'Nom de la playlist',
          placeholder: 'Ma sélection',
          confirmLabel: 'Enregistrer'
        });
        if (!name) return;
        try {
          const playlist = await global.api.playlist_from_queue(name);
          await this.loadPlaylistNav();
          this.go('playlist', { id: playlist.id });
        } catch (err) { toast(err.message, 'error'); }
      });
    },

    openPane(tab) {
      this.paneTab = tab || this.paneTab;
      this.paneOpen = true;
      $('#rightpane').hidden = false;
      $('#app').classList.add('pane-open');

      $$('.pane-tab').forEach((node) =>
        node.classList.toggle('active', node.dataset.pane === this.paneTab));
      $('#paneLyrics').hidden = this.paneTab !== 'lyrics';
      $('#paneQueue').hidden = this.paneTab !== 'queue';
      $('#btnLyricsPane').classList.toggle('on', this.paneTab === 'lyrics');
      $('#btnQueuePane').classList.toggle('on', this.paneTab === 'queue');

      if (this.paneTab === 'queue') this.renderQueue();
      if (this.paneTab === 'lyrics') {
        const current = global.Player.state.current;
        if (current) global.Lyrics.load(current);
        else global.Lyrics.renderEmpty();
      }
    },

    closePane() {
      this.paneOpen = false;
      $('#rightpane').hidden = true;
      $('#app').classList.remove('pane-open');
      $('#btnLyricsPane').classList.remove('on');
      $('#btnQueuePane').classList.remove('on');
    },

    togglePane(tab) {
      if (this.paneOpen && this.paneTab === tab) this.closePane();
      else this.openPane(tab);
    },

    /* ============================================ file d'attente */
    renderQueue() {
      const host = clear($('#queueList'));
      const state = global.Player.state;
      const context = state.context && state.context.name
        ? `Lecture : ${state.context.name}`
        : 'File d’attente';
      $('#queueContext').textContent = `${context} · ${plural(state.queue.length, 'titre')}`;

      if (!state.queue.length) {
        host.appendChild(emptyState({
          icon: 'queue',
          title: 'File d’attente vide',
          message: 'Lancez une musique ou ajoutez des titres avec « Lire ensuite ».'
        }));
        return;
      }

      state.queue.forEach((track, index) => {
        if (index === state.cursor) {
          host.appendChild(el('div', { class: 'queue-group', text: 'En lecture' }));
        } else if (index === state.cursor + 1) {
          host.appendChild(el('div', { class: 'queue-group', text: 'À suivre' }));
        }

        const item = el('div', {
          class: `q-item${index === state.cursor ? ' current' : ''}`,
          draggable: 'true',
          dataset: { pos: String(index) }
        }, [
          artNode(track.cover_url, 'cat', 'q-art'),
          el('div', { class: 'q-text' }, [
            el('div', { class: 'q-title', text: track.title || 'Sans titre' }),
            el('div', { class: 'q-artist', text: track.artist || 'Artiste inconnu' })
          ]),
          el('span', { class: 'q-artist nowrap', text: formatTime(track.duration) }),
          el('button', {
            class: 'icon-btn sm', title: 'Retirer de la file', html: icon('close'),
            onclick: async (event) => {
              event.stopPropagation();
              try {
                global.Player.applyState(await global.api.remove_from_queue(index), { autoplay: false });
                this.renderQueue();
              } catch (err) { toast(err.message, 'error'); }
            }
          })
        ]);

        item.addEventListener('click', (event) => {
          if (event.target.closest('button')) return;
          global.Player.jumpTo(index);
        });
        item.addEventListener('contextmenu', (event) =>
          global.Actions.menu(event, track));

        // Réorganisation par glisser-déposer
        item.addEventListener('dragstart', (event) => {
          item.classList.add('dragging');
          event.dataTransfer.setData('text/plain', String(index));
          event.dataTransfer.effectAllowed = 'move';
        });
        item.addEventListener('dragend', () => item.classList.remove('dragging'));
        item.addEventListener('dragover', (event) => {
          event.preventDefault();
          item.classList.add('drop-target');
        });
        item.addEventListener('dragleave', () => item.classList.remove('drop-target'));
        item.addEventListener('drop', async (event) => {
          event.preventDefault();
          item.classList.remove('drop-target');
          const from = Number(event.dataTransfer.getData('text/plain'));
          if (Number.isNaN(from) || from === index) return;
          try {
            global.Player.applyState(await global.api.move_in_queue(from, index), { autoplay: false });
            this.renderQueue();
          } catch (err) { toast(err.message, 'error'); }
        });

        host.appendChild(item);
      });

      const currentNode = $('.q-item.current', host);
      if (currentNode) currentNode.scrollIntoView({ block: 'nearest' });
    },

    /* ============================================ événements du lecteur */
    bindPlayerEvents() {
      global.Player.on('state', () => {
        if (this.paneOpen && this.paneTab === 'queue') this.renderQueue();
      });
      global.Player.on('track', (track) => {
        this.updateTitlebarNow();
        // L'écran de lecture s'ouvre de lui-même au premier morceau de la session
        if (track && !this._npShown && this.settings.now_playing_auto !== '0') {
          this._npShown = true;
          global.NowPlaying.show();
        }
        // Met à jour les marqueurs « en lecture » des listes affichées
        const currentId = global.Player.state.current && global.Player.state.current.id;
        $$('.track').forEach((row) => {
          const isCurrent = !!currentId && row.dataset.trackId === currentId;
          row.classList.toggle('playing', isCurrent);
        });
        if (this.view === 'history') {
          // L'historique se met à jour en arrière-plan
          setTimeout(() => this.refreshIfView(['history']), 1200);
        }
      });
      global.Player.on('playing', (playing) => {
        $$('.track.playing').forEach((row) => row.classList.toggle('paused', !playing));
      });
      global.Player.on('favorite', ({ trackId, favorite }) => {
        $$(`.track[data-track-id="${CSS.escape(trackId)}"] .icon-btn.fav`).forEach((button) =>
          button.classList.toggle('on', favorite));
      });
    },

    /* ============================================ raccourcis clavier */
    bindKeyboard() {
      document.addEventListener('keydown', (event) => {
        const target = event.target;
        const typing = target && (
          target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable
        );
        const modalOpen = !$('#modalHost').hidden;

        // Raccourcis disponibles même pendant la saisie
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
          event.preventDefault();
          this.go('search', this.params.query ? { query: this.params.query } : {});
          $('#globalSearch').focus();
          $('#globalSearch').select();
          return;
        }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n' && !typing) {
          event.preventDefault();
          this.createPlaylist();
          return;
        }
        if (event.key === 'Escape' && !modalOpen) {
          if (document.activeElement === $('#globalSearch')) $('#globalSearch').blur();
          else if (global.VideoMode.open) global.VideoMode.hide();
          else if (global.NowPlaying.open) global.NowPlaying.hide();
          else if (this.paneOpen) this.closePane();
          return;
        }
        if (typing || modalOpen) return;

        if (event.key === 'F11') {
          event.preventDefault(); return void this.toggleFullscreen();
        }
        if ((event.ctrlKey || event.metaKey) && event.key === 'ArrowRight') {
          event.preventDefault(); return void global.Player.next(true);
        }
        if ((event.ctrlKey || event.metaKey) && event.key === 'ArrowLeft') {
          event.preventDefault(); return void global.Player.previous();
        }
        if (event.ctrlKey || event.metaKey || event.altKey) return;

        // Lecteur de clips ouvert : les touches pilotent la video
        if (global.VideoMode.open) {
          const video = global.VideoMode.video;
          switch (event.key) {
            case ' ':
              event.preventDefault(); global.VideoMode.toggle(); return;
            case 'ArrowRight':
              event.preventDefault(); video.currentTime += 5; return;
            case 'ArrowLeft':
              event.preventDefault(); video.currentTime -= 5; return;
            case 'ArrowUp':
              event.preventDefault();
              video.volume = Math.min(1, video.volume + 0.05); return;
            case 'ArrowDown':
              event.preventDefault();
              video.volume = Math.max(0, video.volume - 0.05); return;
            default: break;
          }
          switch (event.key.toLowerCase()) {
            case 'f': event.preventDefault(); global.VideoMode.toggleFullscreen(); return;
            case 'm': video.muted = !video.muted; return;
            default: return;
          }
        }

        switch (event.key) {
          case ' ':
            event.preventDefault(); global.Player.toggle(); break;
          case 'ArrowRight':
            event.preventDefault(); global.Player.skip(5); break;
          case 'ArrowLeft':
            event.preventDefault(); global.Player.skip(-5); break;
          case 'ArrowUp':
            event.preventDefault();
            global.Player.setVolume(Math.min(1, global.Player.state.volume + 0.05)); break;
          case 'ArrowDown':
            event.preventDefault();
            global.Player.setVolume(Math.max(0, global.Player.state.volume - 0.05)); break;
          default: break;
        }

        switch (event.key.toLowerCase()) {
          case 'm': global.Player.toggleMute(); break;
          case 's': global.Player.toggleShuffle(); break;
          case 'r': global.Player.toggleRepeat(); break;
          case 'f': global.Player.toggleFavorite(); break;
          case 'l': this.togglePane('lyrics'); break;
          case 'q': this.togglePane('queue'); break;
          case 'e': this.go('effects'); break;
          case 'n': global.NowPlaying.toggle(); break;
          case 'v': this.go('videos'); break;
          default: break;
        }
      });
    },

    /* ============================================ import de fichiers */
    async importFiles() {
      try {
        const result = await global.api.pick_files();
        if (result.cancelled) return;
        this.afterImport(result);
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async importFolder() {
      try {
        const result = await global.api.pick_folder();
        if (result.cancelled) return;
        this.afterImport(result);
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    afterImport(result) {
      const imported = result.imported || [];
      if (!imported.length && !(result.errors || []).length) {
        return toast('Aucun fichier audio trouvé.', 'info');
      }
      if ((result.errors || []).length) {
        const list = result.errors.slice(0, 8)
          .map((error) => `• ${error.path.split(/[\\/]/).pop()} — ${error.error}`)
          .join('\n');
        modal({
          title: 'Import partiellement terminé',
          subtitle: `${plural(imported.length, 'fichier importé', 'fichiers importés')}, ${result.errors.length} ignoré(s).`,
          body: el('pre', {
            style: 'white-space:pre-wrap;font-size:12.5px;color:var(--text-3);margin:0;user-select:text',
            text: list
          }),
          actions: [el('button', { class: 'primary-btn', text: 'Fermer', onclick: () => closeModal() })]
        });
      }
      if (imported.length) this.go('library');
    },

    async importUrl(prefilled) {
      // Lien deja connu (partage depuis une autre application Android) : pas de saisie
      const url = typeof prefilled === 'string' && prefilled ? prefilled : await promptDialog({
        title: 'Importer depuis une URL',
        subtitle: 'Collez le lien d’une piste ou d’une playlist (YouTube, Spotify…).',
        label: 'URL',
        placeholder: 'https://…',
        confirmLabel: 'Importer'
      });
      if (!url) return;

      const dismiss = toast('Analyse du lien…', 'info', 0);
      try {
        const tracks = await global.api.import_url(url);
        if (dismiss) dismiss();
        if (tracks && tracks.spotify_job) {
          // Lien Spotify : l'import se poursuit en arrière-plan, suivi dans la vue dédiée
          global.Spotify.onProgress(tracks.spotify_job);
          return this.go('spotify');
        }
        if (!tracks.length) return toast('Aucune piste trouvée à cette adresse.', 'warning');
        this.go('library');
        const confirmed = await confirmDialog({
          title: `${plural(tracks.length, 'piste importée', 'pistes importées')}`,
          message: 'Souhaitez-vous lancer la lecture maintenant ?',
          confirmLabel: 'Lire'
        });
        if (confirmed) global.Actions.play(tracks, 0, { type: 'import', name: 'Import' });
      } catch (err) {
        if (dismiss) dismiss();
        toast(err.message, 'error', 6000);
      }
    },

    /* ============================================ glisser-déposer */
    bindDragAndDrop() {
      const overlay = $('#dropOverlay');
      let depth = 0;

      window.addEventListener('dragenter', (event) => {
        if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return;
        depth += 1;
        overlay.hidden = false;
      });
      window.addEventListener('dragover', (event) => event.preventDefault());
      window.addEventListener('dragleave', () => {
        depth = Math.max(0, depth - 1);
        if (!depth) overlay.hidden = true;
      });
      window.addEventListener('drop', async (event) => {
        event.preventDefault();
        depth = 0;
        overlay.hidden = true;

        const files = Array.from((event.dataTransfer && event.dataTransfer.files) || []);
        if (!files.length) return;

        // pywebview expose le chemin réel du fichier déposé
        const paths = files.map((file) => file.path || file.name).filter(Boolean);
        const absolute = paths.filter((path) => /[\\/]/.test(path));
        if (!absolute.length) {
          return toast(
            'Glisser-déposer indisponible ici. Utilisez le bouton « Importer ».',
            'warning', 5000
          );
        }
        try {
          this.afterImport(await global.api.import_paths(absolute));
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    },

    /* ============================================ événements Python */
    onPythonEvent(message) {
      if (!message || !message.event) return;
      const payload = message.payload || {};

      switch (message.event) {
        case 'notification':
          if (this.settings.notifications === '0' && payload.kind === 'info') return;
          toast(payload.message, payload.kind || 'info');
          break;

        case 'download_progress': {
          const node = $(`.track[data-job-id="${CSS.escape(payload.track_id || '')}"] .track-artist`);
          if (node) node.textContent = `Téléchargement… ${payload.percent || 0} %`;
          break;
        }

        case 'download_done':
          this.refreshIfView(['downloads', 'library']);
          break;

        case 'download_error':
          this.refreshIfView(['downloads']);
          break;

        // Python envoie déjà la notification ; on rafraîchit les vues
        case 'export_done':
          this.refreshIfView(['downloads', 'library']);
          break;

        case 'export_error':
          break;

        case 'playlists_changed':
          this.loadPlaylistNav();
          break;

        case 'spotify_progress':
          global.Spotify.onProgress(payload);
          break;

        case 'spotify_done':
          global.Spotify.onDone(payload);
          if (this.view === 'playlist' && String(this.params.id) === String(payload.playlist_id)) {
            this.refreshIfView(['playlist']);
          }
          break;

        case 'spotify_auth':
          global.Spotify.onAuth(payload);
          break;

        default:
          break;
      }
    }
  };

  global.CatMusic = App;   // nom attendu par les événements venus de Python
  global.App = App;

  let booted = false;
  const start = () => {
    if (booted) return;
    booted = true;
    App.boot();
  };
  document.addEventListener('DOMContentLoaded', start);
  if (document.readyState !== 'loading') start();
})(window);
