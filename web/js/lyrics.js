/* ============================================================
   Cat Music — paroles synchronisées (LRCLIB)
   Affiche les paroles, met en évidence la ligne chantée,
   fait défiler automatiquement et permet un choix manuel.
   ============================================================ */
(function (global) {
  'use strict';

  const { $, el, icon, clear, toast, formatTime, escapeHtml, modal, debounce } = global.UI;

  const Lyrics = {
    data: null,          // résultat renvoyé par Python
    lines: [],           // [{time, text}]
    targets: [],         // affichages alimentés : [{scroll, nodes}]
    activeIndex: -1,
    trackId: null,
    userScrolling: false,
    _scrollTimer: null,
    _requestId: 0,
    _raf: 0,             // boucle d'animation (remplissage karaoké)
    _progress: -1,       // dernière progression appliquée à la ligne active

    init() {
      // Le panneau latéral et l'écran de lecture affichent les mêmes paroles :
      // un seul chargement, un seul suivi, deux rendus.
      this.addTarget($('#lyricsScroll'));
      this.addTarget($('#npLyricsScroll'));

      $('#btnLyricsRefresh').addEventListener('click', () => {
        if (!global.Player.state.current) return;
        this.load(global.Player.state.current, true);
      });
      $('#btnLyricsSearch').addEventListener('click', () => this.openSearch());

      global.Player.on('track', (track) => this.load(track));
      global.Player.on('time', (time) => this.sync(time));
      global.Player.on('seek', (time) => {
        this.userScrolling = false;
        this.sync(time, true);
        this.updateProgress(time);
      });
      global.Player.on('playing', (playing) => (playing ? this.startLoop() : this.stopLoop()));
      if (global.Player.state.playing) this.startLoop();
      return this;
    },

    /* ------------------------------------- boucle d'animation */
    /* L'évènement « timeupdate » n'arrive que ~4 fois par seconde : trop peu
       pour un remplissage fluide. Pendant la lecture, une boucle calée sur
       l'affichage suit la position exacte du lecteur. */
    startLoop() {
      if (this._raf) return;
      const tick = () => {
        const audio = global.audioEl;
        if (!audio || audio.paused) { this._raf = 0; return; }
        if (this.lines.length) {
          this.sync(audio.currentTime);
          this.updateProgress(audio.currentTime);
        }
        this._raf = requestAnimationFrame(tick);
      };
      this._raf = requestAnimationFrame(tick);
    },

    stopLoop() {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
    },

    /** Avancement (0 → 1) de la ligne active, exposé au CSS via --p. */
    updateProgress(time) {
      const index = this.activeIndex;
      if (index < 0 || !this.lines.length) return;
      const line = this.lines[index];
      const next = this.lines[index + 1];
      const audio = global.audioEl;
      let end = next ? next.time
        : (audio && isFinite(audio.duration) ? audio.duration : line.time + 5);
      // Une ligne suivie d'un long blanc non marqué ne doit pas se remplir
      // au ralenti : on plafonne la durée des lignes chantées.
      if (line.text) end = Math.min(end, line.time + 10);
      const span = Math.max(0.2, end - line.time);
      const progress = Math.min(1, Math.max(0, (Number(time) - line.time) / span));
      if (Math.abs(progress - this._progress) < 0.002) return;
      this._progress = progress;
      const value = progress.toFixed(4);
      this.targets.forEach((target) => {
        const node = target.nodes[index];
        if (node) node.style.setProperty('--p', value);
      });
    },

    /** Index de la dernière ligne dont le temps est <= position. */
    findIndex(time) {
      const position = Number(time) || 0;
      let low = 0, high = this.lines.length - 1, found = -1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        if (this.lines[mid].time <= position + 0.15) { found = mid; low = mid + 1; }
        else high = mid - 1;
      }
      return found;
    },

    /** Prépare l'apparition en cascade d'un élément (rang = délai). */
    animateIn(node, rank) {
      node.classList.add('enter');
      node.style.setProperty('--i', Math.min(Math.max(rank, 0), 14));
      node.addEventListener('animationend', function done(event) {
        if (event.target !== node || event.animationName !== 'lyricIn') return;
        node.classList.remove('enter');
        node.removeEventListener('animationend', done);
      });
      return node;
    },

    /** Ajoute un conteneur de rendu. Sans effet s'il n'existe pas. */
    addTarget(scroll) {
      if (!scroll || this.targets.some((t) => t.scroll === scroll)) return this;
      // Détecte un défilement manuel pour suspendre le suivi automatique
      scroll.addEventListener('wheel', () => this.pauseAutoScroll(), { passive: true });
      scroll.addEventListener('touchmove', () => this.pauseAutoScroll(), { passive: true });
      this.targets.push({ scroll, nodes: [] });
      return this;
    },

    /** Vide chaque conteneur et renvoie la liste des cibles. */
    clearTargets() {
      this.targets.forEach((target) => {
        clear(target.scroll);
        target.nodes = [];
      });
      return this.targets;
    },

    pauseAutoScroll() {
      this.userScrolling = true;
      clearTimeout(this._scrollTimer);
      this._scrollTimer = setTimeout(() => { this.userScrolling = false; }, 6000);
    },

    /* --------------------------------------------- chargement */
    async load(track, refresh = false) {
      if (!track) return this.renderEmpty();
      if (!refresh && this.trackId === track.id && this.data) return;

      const requestId = ++this._requestId;
      this.trackId = track.id;
      this.data = null;
      this.lines = [];
      this.activeIndex = -1;

      $('#lyricsMeta').textContent = `${track.artist || 'Artiste inconnu'} — ${track.title || ''}`;
      this.renderLoading();

      try {
        const result = await global.api.get_lyrics(track, refresh);
        if (requestId !== this._requestId) return;   // une autre piste a pris la main
        this.data = result;
        this.render(result, track);
      } catch (err) {
        if (requestId !== this._requestId) return;
        this.renderState('close', err.message, track);
      }
    },

    /* ------------------------------------------------ rendus */
    renderEmpty() {
      this.trackId = null;
      this.data = null;
      this.lines = [];
      $('#lyricsMeta').textContent = 'Aucune piste en lecture';
      this.clearTargets().forEach((target) => {
        target.scroll.appendChild(el('div', {
          class: 'lyrics-empty',
          text: 'Lancez une musique pour afficher les paroles synchronisées.'
        }));
      });
    },

    renderLoading() {
      const largeurs = Array.from({ length: 7 },
        () => 45 + Math.round(Math.random() * 45));
      this.clearTargets().forEach((target) => {
        largeurs.forEach((largeur) => {
          target.scroll.appendChild(el('div', {
            class: 'skeleton',
            style: `height:16px;margin:16px 0;width:${largeur}%`
          }));
        });
      });
    },

    renderState(iconName, message, track) {
      this.lines = [];
      this.clearTargets().forEach((target) => {
        target.scroll.appendChild(el('div', { class: 'lyrics-state enter' }, [
          el('span', { html: icon(iconName) }),
          el('p', { text: message }),
          track ? el('button', {
            class: 'ghost-btn sm',
            html: `${icon('search')}<span>Chercher manuellement</span>`,
            onclick: () => this.openSearch()
          }) : null
        ]));
      });
    },

    render(result, track) {
      const targets = this.clearTargets();

      if (result.instrumental) {
        return this.renderState('sparkle', 'Morceau instrumental : aucune parole à afficher.', track);
      }

      if (result.synced && result.lines && result.lines.length) {
        this.lines = result.lines;
        this.activeIndex = -1;
        this._progress = -1;
        // La cascade d'apparition part de la ligne en cours : ce sont celles
        // que l'on voit en premier, même si la piste est déjà bien avancée.
        const start = Math.max(0, this.findIndex(global.audioEl.currentTime || 0));

        targets.forEach((target) => {
          if (result.uncertain) {
            target.scroll.appendChild(this.animateIn(el('div', {
              class: 'lyrics-note',
              text: result.message || 'Correspondance approximative : vérifiez le résultat.'
            }), 0));
          }

          result.lines.forEach((line, index) => {
            const node = line.text
              ? el('div', {
                  class: 'lyric-line',
                  title: `Aller à ${formatTime(line.time)}`
                }, [el('span', { class: 'lyric-text', text: line.text })])
              : el('div', {
                  class: 'lyric-gap',
                  html: '<i></i><i></i><i></i>',
                  title: `Aller à ${formatTime(line.time)}`
                });
            node.addEventListener('click', () => {
              global.Player.seekTo(line.time + 0.05);
              this.userScrolling = false;
            });
            this.animateIn(node, Math.abs(index - start));
            target.nodes.push(node);
            target.scroll.appendChild(node);
          });
        });

        const now = global.audioEl.currentTime || 0;
        this.sync(now, true);
        this.updateProgress(now);
        if (!global.audioEl.paused) this.startLoop();
        return;
      }

      // Paroles non synchronisées
      if (result.plain) {
        const textes = result.plain.split('\n');
        targets.forEach((target) => {
          target.scroll.appendChild(el('div', {
            class: 'lyrics-note',
            text: 'Paroles non synchronisées pour cette version.'
          }));
          textes.forEach((text, index) => {
            target.scroll.appendChild(this.animateIn(
              el('div', { class: 'lyric-line plain', text: text || ' ' }), index));
          });
          target.scroll.appendChild(el('div', { class: 'lyrics-state' }, [
            el('button', {
              class: 'ghost-btn sm',
              html: `${icon('search')}<span>Chercher une version synchronisée</span>`,
              onclick: () => this.openSearch()
            })
          ]));
        });
        return;
      }

      this.renderState(
        'mic',
        result.message || 'Aucune parole trouvée pour ce titre sur LRCLIB.',
        track
      );
    },

    /* ---------------------------------------- synchronisation */
    sync(time, force = false) {
      if (!this.lines.length) return;
      const found = this.findIndex(time);

      if (found === this.activeIndex && !force) return;
      this.activeIndex = found;
      this._progress = -1;

      this.targets.forEach((target) => {
        target.nodes.forEach((node, index) => {
          // Une nouvelle ligne active repart d'un remplissage vide
          if (index === found && !node.classList.contains('active')) {
            node.style.setProperty('--p', '0');
          }
          const distance = index - found;
          const ecart = Math.abs(distance);
          node.classList.toggle('active', index === found);
          node.classList.toggle('past', index < found);
          node.classList.toggle('near', distance > 0 && distance <= 2);
          // Dégradé de transparence : la ligne s'efface à mesure qu'elle s'éloigne
          for (let niveau = 1; niveau <= 4; niveau += 1) {
            node.classList.toggle(`d${niveau}`, index !== found && ecart === niveau);
          }
          node.classList.toggle('far', index !== found && ecart > 4);
        });
      });

      if (found >= 0 && !this.userScrolling) this.scrollToLine(found);
    },

    scrollToLine(index) {
      this.targets.forEach((target) => {
        const node = target.nodes[index];
        // Inutile de faire défiler un affichage masqué : il sera recalé à l'ouverture
        if (!node || !target.scroll.offsetParent) return;
        const position = node.offsetTop - target.scroll.clientHeight * 0.38
          + node.offsetHeight / 2;
        target.scroll.scrollTo({ top: Math.max(0, position), behavior: 'smooth' });
      });
    },

    /** Recale immédiatement un affichage qui vient d'être montré. */
    refreshScroll() {
      if (this.activeIndex < 0) return;
      this.targets.forEach((target) => {
        const node = target.nodes[this.activeIndex];
        if (!node || !target.scroll.offsetParent) return;
        const position = node.offsetTop - target.scroll.clientHeight * 0.38
          + node.offsetHeight / 2;
        target.scroll.scrollTop = Math.max(0, position);
      });
    },

    /* ------------------------------------ recherche manuelle */
    openSearch() {
      const current = global.Player.state.current;
      const initial = current ? `${current.artist || ''} ${current.title || ''}`.trim() : '';

      const input = el('input', {
        type: 'text',
        placeholder: 'Artiste et titre…',
        value: initial
      });
      const results = el('div', { class: 'pick-list' });

      const run = async () => {
        const query = input.value.trim();
        if (!query) return;
        clear(results).appendChild(el('div', { class: 'lyrics-state', text: 'Recherche…' }));
        try {
          const list = await global.api.search_lyrics(query);
          clear(results);
          if (!list.length) {
            results.appendChild(el('div', { class: 'lyrics-state', text: 'Aucun résultat sur LRCLIB.' }));
            return;
          }
          list.forEach((item) => {
            results.appendChild(el('button', {
              class: 'pick-item',
              onclick: () => this.applyChoice(item)
            }, [
              el('div', { class: 'pl-thumb', html: icon(item.has_synced ? 'mic' : 'list') }),
              el('div', { class: 'pick-item-text' }, [
                el('b', { class: 'truncate', text: item.title || 'Sans titre' }),
                el('small', {
                  class: 'truncate',
                  text: `${item.artist || 'Artiste inconnu'} · ${formatTime(item.duration)}` +
                        `${item.has_synced ? ' · synchronisées' : ' · texte simple'}` +
                        `${item.instrumental ? ' · instrumental' : ''}`
                })
              ]),
              el('span', { class: 'check', html: icon('check') })
            ]));
          });
        } catch (err) {
          clear(results).appendChild(el('div', { class: 'lyrics-state', text: err.message }));
        }
      };

      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); run(); }
      });
      input.addEventListener('input', debounce(run, 700));

      modal({
        title: 'Rechercher des paroles',
        subtitle: 'Les paroles proviennent de la base collaborative LRCLIB.',
        size: 'lg',
        body: el('div', {}, [
          el('div', { class: 'field' }, [el('label', { text: 'Recherche' }), input]),
          results
        ])
      });
      setTimeout(run, 120);
    },

    async applyChoice(item) {
      try {
        const result = await global.api.pick_lyrics(item.id, this.trackId || '');
        this.data = result;
        this.lines = result.lines || [];
        this.activeIndex = -1;
        global.UI.closeModal();
        this.render(result, global.Player.state.current);
        toast('Paroles mises à jour', 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    }
  };

  global.Lyrics = Lyrics;
})(window);
