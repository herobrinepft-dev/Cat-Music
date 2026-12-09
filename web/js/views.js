/* ============================================================
   Cat Music — vues de l'application
   Chaque vue expose render(host, params) et dessine son contenu.
   ============================================================ */
(function (global) {
  'use strict';

  const {
    $, $$, el, icon, clear, formatTime, formatLongDuration, formatDate, plural,
    toast, modal, closeModal, confirmDialog, promptDialog, contextMenu,
    artNode, trackCard, trackRow, tracklist, emptyState, errorBanner,
    skeletonCards, skeletonRows, section, debounce
  } = global.UI;

  /* =================================================================
     Actions partagées entre les vues
     ================================================================= */
  const Actions = {
    play(tracks, start = 0, context = null) {
      global.Player.playTracks(tracks, start, context);
    },

    async toggleFavorite(track, button) {
      try {
        const result = await global.api.toggle_favorite(track);
        track.favorite = result.favorite;
        if (button) button.classList.toggle('on', result.favorite);
        if (global.Player.state.current && global.Player.state.current.id === track.id) {
          global.Player.state.current.favorite = result.favorite;
          $('#btnFav').classList.toggle('on', result.favorite);
        }
        global.App.refreshIfView(['favorites']);
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async download(track) {
      try {
        await global.api.download_track(track);
        toast(`Téléchargement de « ${track.title} » lancé`, 'info');
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    /** Menu contextuel complet d'une piste. */
    menu(event, track, extra = []) {
      const inQueue = global.Player.state.queue.some((t) => t && t.id === track.id);
      contextMenu(event, [
        { label: 'Lire maintenant', icon: 'play', onClick: () => Actions.play(track) },
        { label: 'Lire ensuite', icon: 'queue', onClick: () => global.Player.enqueue(track, true) },
        { label: "Ajouter à la file d'attente", icon: 'list', onClick: () => global.Player.enqueue(track, false) },
        { separator: true },
        {
          label: track.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris',
          icon: 'heart',
          onClick: () => Actions.toggleFavorite(track)
        },
        { label: 'Ajouter à une playlist…', icon: 'plus', onClick: () => Actions.pickPlaylist(track) },
        !track.is_local
          ? { label: 'Télécharger (hors connexion)', icon: 'download', onClick: () => Actions.download(track) }
          : null,
        { label: 'Ajouter à la bibliothèque', icon: 'library', onClick: () => Actions.save(track) },
        ...extra,
        { separator: true },
        { label: 'Voir les paroles', icon: 'mic', onClick: () => { Actions.play(track); global.App.openPane('lyrics'); } },
        {
          label: `Explorer « ${(track.artist || '').slice(0, 24) || 'cet artiste' } »`,
          icon: 'search',
          onClick: () => global.App.go('search', { query: track.artist || track.title })
        },
        inQueue ? { separator: true } : null,
        { label: 'Informations sur le flux', icon: 'sparkle', onClick: () => Actions.streamInfo(track) }
      ]);
    },

    async save(track) {
      try {
        await global.api.save_track(track);
        global.App.refreshIfView(['library']);
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async streamInfo(track) {
      const body = el('div', { class: 'diag' }, [el('div', { text: 'Analyse du flux…' })]);
      modal({ title: track.title || 'Piste', subtitle: track.artist || '', body });
      try {
        const info = await global.api.get_stream_info(track.id);
        clear(body);
        const rows = info.local
          ? [['Type', 'Fichier local'], ['Chemin', info.path]]
          : [
              ['Type', 'Flux distant'],
              ['Format', info.ext], ['Type MIME', info.mime],
              ['Débit', info.abr ? `${Math.round(info.abr)} kbit/s` : 'inconnu'],
              ['Taille', info.filesize ? `${(info.filesize / 1048576).toFixed(1)} Mo` : 'inconnue'],
              ['Durée', formatTime(info.duration)]
            ];
        rows.forEach(([label, value]) => {
          body.appendChild(el('div', { class: 'diag-row' }, [
            el('b', { text: label }), el('span', { text: String(value) })
          ]));
        });
      } catch (err) {
        clear(body).appendChild(el('div', { class: 'inline-error' }, [
          el('div', { text: err.message })
        ]));
      }
    },

    /** Sélecteur « ajouter à une playlist ». */
    async pickPlaylist(track, tracks = null) {
      const items = tracks || [track];
      let playlists = [];
      try {
        playlists = await global.api.get_playlists();
      } catch (err) {
        return toast(err.message, 'error');
      }

      const list = el('div', { class: 'pick-list' });
      const fill = () => {
        clear(list);
        if (!playlists.length) {
          list.appendChild(el('div', {
            class: 'lyrics-state',
            text: 'Aucune playlist pour le moment. Créez-en une ci-dessous.'
          }));
        }
        playlists.forEach((playlist) => {
          list.appendChild(el('button', { class: 'pick-item', onclick: () => add(playlist) }, [
            artNode(playlist.cover_url, 'list', 'pl-thumb'),
            el('div', { class: 'pick-item-text' }, [
              el('b', { class: 'truncate', text: playlist.name }),
              el('small', { text: plural(playlist.count || 0, 'titre') })
            ]),
            el('span', { class: 'check', html: icon('check') })
          ]));
        });
      };

      const add = async (playlist) => {
        try {
          if (items.length === 1) await global.api.add_to_playlist(playlist.id, items[0]);
          else await global.api.add_many_to_playlist(playlist.id, items);
          closeModal();
          global.App.loadPlaylistNav();
          global.App.refreshIfView(['playlist']);
        } catch (err) {
          toast(err.message, 'error');
        }
      };

      fill();
      modal({
        title: items.length > 1 ? `Ajouter ${plural(items.length, 'titre')}` : 'Ajouter à une playlist',
        subtitle: items.length === 1 ? (items[0].title || '') : 'Choisissez une playlist de destination.',
        body: list,
        actions: [
          el('button', {
            class: 'ghost-btn',
            html: `${icon('plus')}<span>Nouvelle playlist</span>`,
            onclick: async () => {
              const name = await promptDialog({
                title: 'Nouvelle playlist',
                label: 'Nom de la playlist',
                placeholder: 'Mes coups de cœur',
                confirmLabel: 'Créer'
              });
              if (!name) return;
              try {
                const created = await global.api.create_playlist(name);
                global.App.loadPlaylistNav();
                await add(created);
              } catch (err) {
                toast(err.message, 'error');
              }
            }
          }),
          el('button', { class: 'ghost-btn', text: 'Fermer', onclick: () => closeModal() })
        ]
      });
    }
  };

  /** Options standard d'une liste de pistes. */
  function trackOpts(tracks, { context = null, showAlbum = true, extraMenu = null, extraColumn } = {}) {
    const extras = (track) => {
      if (typeof extraMenu === 'function') return extraMenu(track) || [];
      return Array.isArray(extraMenu) ? extraMenu : [];
    };
    return {
      showAlbum,
      onPlay: (track, index) => Actions.play(tracks, index, context),
      onMenu: (event, track) => Actions.menu(event, track, extras(track)),
      onToggleFavorite: Actions.toggleFavorite,
      isPlaying: global.Player.state.playing,
      extraColumn
    };
  }

  /** Construit une liste en marquant la piste en cours. */
  function renderTracks(tracks, opts = {}) {
    const currentId = global.Player.state.current && global.Player.state.current.id;
    const wrap = el('div', { class: 'tracklist' });
    wrap.appendChild(global.UI.tracklistHeader(opts));
    tracks.forEach((track, index) => {
      wrap.appendChild(trackRow(track, index, Object.assign({}, opts, {
        isCurrent: !!currentId && track.id === currentId,
        isPlaying: global.Player.state.playing
      })));
    });
    return wrap;
  }

  /* =================================================================
     Vue : Accueil
     ================================================================= */
  const HomeView = {
    title: 'Accueil',
    async render(host) {
      host.appendChild(el('div', { class: 'view' }, [
        el('div', { class: 'hero' }, [el('div', { class: 'hero-inner' }, [
          el('h1', { text: 'Chargement…' })
        ])]),
        skeletonCards(6)
      ]));

      let home;
      try {
        home = await global.api.get_home();
      } catch (err) {
        clear(host).appendChild(el('div', { class: 'view' }, [
          errorBanner(err.message, () => global.App.go('home'))
        ]));
        return;
      }

      const view = el('div', { class: 'view' });
      const stats = home.stats || {};

      // --- Bannière
      view.appendChild(el('div', { class: 'hero' }, [
        el('div', { class: 'hero-inner' }, [
          el('h1', { text: `${home.greeting} 🐾` }),
          el('p', {
            text: home.has_data
              ? 'Reprenez votre écoute ou découvrez de nouvelles pistes recommandées pour vous.'
              : 'Bienvenue sur Cat Music. Cherchez un titre, importez vos fichiers audio et composez vos playlists.'
          }),
          el('div', { class: 'hero-stats' }, [
            el('div', { class: 'hero-stat' }, [
              el('b', { text: String(stats.tracks || 0) }), el('span', { text: 'pistes' })
            ]),
            el('div', { class: 'hero-stat' }, [
              el('b', { text: String(stats.playlists || 0) }), el('span', { text: 'playlists' })
            ]),
            el('div', { class: 'hero-stat' }, [
              el('b', { text: String(stats.favorites || 0) }), el('span', { text: 'favoris' })
            ]),
            el('div', { class: 'hero-stat' }, [
              el('b', { text: formatLongDuration(stats.seconds_listened) }),
              el('span', { text: 'écoutées' })
            ])
          ]),
          el('div', { class: 'detail-actions' }, [
            home.resume
              ? el('button', {
                  class: 'primary-btn',
                  html: `${icon('play')}<span>Reprendre « ${global.UI.escapeHtml((home.resume.title || '').slice(0, 30))} »</span>`,
                  onclick: () => Actions.play(home.recent, 0, { type: 'history', name: 'Reprise' })
                })
              : el('button', {
                  class: 'primary-btn',
                  html: `${icon('search')}<span>Rechercher une musique</span>`,
                  onclick: () => global.App.go('search')
                }),
            el('button', {
              class: 'ghost-btn',
              html: `${icon('folder')}<span>Importer mes fichiers</span>`,
              onclick: () => global.App.importFiles()
            })
          ])
        ])
      ]));

      // --- Écoutés récemment
      if (home.recent && home.recent.length) {
        const rail = el('div', { class: 'rail' });
        home.recent.forEach((track, index) => {
          rail.appendChild(trackCard(track, {
            onPlay: () => Actions.play(home.recent, index, { type: 'history', name: 'Écouté récemment' }),
            onMenu: (event, t) => Actions.menu(event, t),
            subtitle: formatDate(track.played_at)
          }));
        });
        view.appendChild(section('Écouté récemment', {
          icon: 'clock',
          actions: [el('button', {
            class: 'ghost-btn sm', text: 'Tout voir',
            onclick: () => global.App.go('history')
          })],
          body: rail
        }));
      }

      // --- Les plus écoutés
      if (home.most_played && home.most_played.length > 2) {
        const rail = el('div', { class: 'rail' });
        home.most_played.forEach((track, index) => {
          rail.appendChild(trackCard(track, {
            onPlay: () => Actions.play(home.most_played, index, { type: 'top', name: 'Vos tops' }),
            onMenu: (event, t) => Actions.menu(event, t),
            badge: `${track.plays} ×`
          }));
        });
        view.appendChild(section('Vos titres les plus écoutés', { icon: 'sparkle', body: rail }));
      }

      // --- Playlists
      if (home.playlists && home.playlists.length) {
        const grid = el('div', { class: 'cards' });
        home.playlists.forEach((playlist) => {
          const art = artNode(playlist.cover_url, 'list', 'card-art');
          art.appendChild(el('button', {
            class: 'card-play', html: icon('play'), title: 'Lire la playlist',
            onclick: (event) => { event.stopPropagation(); global.Player.playPlaylist(playlist.id); }
          }));
          const card = el('button', { class: 'card' }, [
            art,
            el('div', { class: 'card-title', text: playlist.name }),
            el('div', { class: 'card-sub', text: plural(playlist.count || 0, 'titre') })
          ]);
          card.addEventListener('click', () => global.App.go('playlist', { id: playlist.id }));
          grid.appendChild(card);
        });
        view.appendChild(section('Vos playlists', {
          icon: 'list',
          actions: [el('button', {
            class: 'ghost-btn sm', html: `${icon('plus')}<span>Créer</span>`,
            onclick: () => global.App.createPlaylist()
          })],
          body: grid
        }));
      }

      // --- Favoris
      if (home.favorites && home.favorites.length) {
        const rail = el('div', { class: 'rail' });
        home.favorites.forEach((track, index) => {
          rail.appendChild(trackCard(track, {
            onPlay: () => Actions.play(home.favorites, index, { type: 'favorites', name: 'Favoris' }),
            onMenu: (event, t) => Actions.menu(event, t)
          }));
        });
        view.appendChild(section('Vos favoris', {
          icon: 'heart',
          actions: [el('button', {
            class: 'ghost-btn sm', text: 'Tout voir', onclick: () => global.App.go('favorites')
          })],
          body: rail
        }));
      }

      // --- Artistes
      if (home.top_artists && home.top_artists.length > 1) {
        const grid = el('div', { class: 'cards' });
        home.top_artists.forEach((artist) => {
          const art = artNode(artist.cover_url, 'cat', 'card-art round');
          const card = el('button', { class: 'card' }, [
            art,
            el('div', { class: 'card-title', text: artist.artist }),
            el('div', { class: 'card-sub', text: plural(artist.plays, 'écoute') })
          ]);
          card.addEventListener('click', () => global.App.go('search', { query: artist.artist }));
          grid.appendChild(card);
        });
        view.appendChild(section('Vos artistes', { icon: 'cat', body: grid }));
      }

      // --- Recommandations (chargées après coup)
      const recoHost = el('div');
      view.appendChild(recoHost);
      clear(host).appendChild(view);
      this.loadRecommendations(recoHost);
    },

    async loadRecommendations(host) {
      host.appendChild(section('Recommandé pour vous', {
        icon: 'sparkle', subtitle: 'Chargement des suggestions…', body: skeletonCards(6)
      }));
      try {
        const sections = await global.api.get_recommendations(12);
        clear(host);
        if (!sections || !sections.length) return;
        sections.forEach((item) => {
          const rail = el('div', { class: 'rail' });
          item.tracks.forEach((track, index) => {
            rail.appendChild(trackCard(track, {
              onPlay: () => Actions.play(item.tracks, index, { type: 'reco', name: item.title }),
              onMenu: (event, t) => Actions.menu(event, t)
            }));
          });
          host.appendChild(section(item.title, {
            icon: 'sparkle', subtitle: item.subtitle, body: rail
          }));
        });
      } catch (err) {
        clear(host).appendChild(section('Recommandé pour vous', {
          icon: 'sparkle',
          body: errorBanner(
            `Recommandations indisponibles : ${err.message}`,
            () => { clear(host); this.loadRecommendations(host); }
          )
        }));
      }
    }
  };

  /* =================================================================
     Vue : Recherche
     ================================================================= */
  const SearchView = {
    title: 'Rechercher',
    lastQuery: '',

    async render(host, params = {}) {
      const query = (params.query || '').trim();
      const view = el('div', { class: 'view' });
      host.appendChild(view);
      this.host = view;

      if (!query) {
        view.appendChild(emptyState({
          icon: 'search',
          title: 'Que voulez-vous écouter ?',
          message: 'Tapez le nom d’un titre, d’un artiste ou d’un album dans la barre de recherche en haut.'
        }));
        const suggestions = ['Daft Punk', 'lofi hip hop', 'Stromae', 'jazz relaxant', 'rock 80s', 'piano classique'];
        const row = el('div', { class: 'row wrap', style: 'justify-content:center;margin-top:-16px' });
        suggestions.forEach((text) => {
          row.appendChild(el('button', {
            class: 'ghost-btn sm', text,
            onclick: () => global.App.go('search', { query: text })
          }));
        });
        view.appendChild(row);
        return;
      }

      this.lastQuery = query;
      view.appendChild(section(`Résultats pour « ${query} »`, {
        icon: 'search', subtitle: 'Recherche en cours…', body: skeletonRows(8)
      }));

      let result;
      try {
        result = await global.api.search(query, 24);
      } catch (err) {
        clear(view).appendChild(errorBanner(err.message, () => global.App.go('search', { query })));
        return;
      }
      if (this.lastQuery !== query) return;   // une recherche plus récente a pris la main

      clear(view);

      if (result.local && result.local.length) {
        view.appendChild(section('Dans votre bibliothèque', {
          icon: 'library',
          body: renderTracks(result.local, trackOpts(result.local, {
            context: { type: 'search', name: query },
            extraMenu: () => []
          }))
        }));
      }

      if (!result.tracks.length) {
        view.appendChild(emptyState({
          icon: 'search',
          title: 'Aucun résultat',
          message: `Rien trouvé pour « ${query} ». Vérifiez l’orthographe ou essayez d’autres mots-clés.`
        }));
        return;
      }

      const tracks = result.tracks;
      view.appendChild(section(`Résultats pour « ${query} »`, {
        icon: 'search',
        subtitle: plural(tracks.length, 'résultat'),
        actions: [
          el('button', {
            class: 'primary-btn sm',
            html: `${icon('play')}<span>Tout lire</span>`,
            onclick: () => Actions.play(tracks, 0, { type: 'search', name: query })
          }),
          el('button', {
            class: 'ghost-btn sm',
            html: `${icon('queue')}<span>À la file</span>`,
            onclick: () => global.Player.enqueue(tracks, false)
          }),
          el('button', {
            class: 'ghost-btn sm',
            html: `${icon('plus')}<span>Playlist</span>`,
            onclick: () => Actions.pickPlaylist(null, tracks)
          })
        ],
        body: renderTracks(tracks, trackOpts(tracks, {
          context: { type: 'search', name: query },
          showAlbum: true,
          extraColumn: undefined,
          extraMenu: () => []
        }))
      }));
    }
  };

  /* =================================================================
     Vue : Bibliothèque
     ================================================================= */
  const LibraryView = {
    title: 'Bibliothèque',
    filter: '',

    async render(host) {
      const view = el('div', { class: 'view' });
      host.appendChild(view);
      view.appendChild(skeletonRows(10));

      let data;
      try {
        data = await global.api.get_library('', 500, 0);
      } catch (err) {
        clear(view).appendChild(errorBanner(err.message, () => global.App.go('library')));
        return;
      }

      clear(view);
      const tracks = data.tracks || [];

      if (!tracks.length) {
        view.appendChild(emptyState({
          icon: 'library',
          title: 'Votre bibliothèque est vide',
          message: 'Importez vos fichiers audio, téléchargez des titres ou ajoutez des pistes trouvées par la recherche.',
          action: el('div', { class: 'row', style: 'margin-top:8px' }, [
            el('button', {
              class: 'primary-btn',
              html: `${icon('folder')}<span>Importer des fichiers</span>`,
              onclick: () => global.App.importFiles()
            }),
            el('button', {
              class: 'ghost-btn',
              html: `${icon('search')}<span>Rechercher</span>`,
              onclick: () => global.App.go('search')
            })
          ])
        }));
        return;
      }

      const listHost = el('div');
      const filterInput = el('input', {
        type: 'search', placeholder: 'Filtrer la bibliothèque…', style: 'width:260px'
      });

      const draw = (items) => {
        clear(listHost);
        if (!items.length) {
          listHost.appendChild(emptyState({
            icon: 'search', title: 'Aucune correspondance',
            message: 'Aucune piste de votre bibliothèque ne correspond à ce filtre.'
          }));
          return;
        }
        listHost.appendChild(renderTracks(items, trackOpts(items, {
          context: { type: 'library', name: 'Bibliothèque' },
          extraMenu: (track) => [{
            label: 'Retirer de la bibliothèque',
            icon: 'trash',
            danger: true,
            onClick: async () => {
              const confirmed = await confirmDialog({
                title: 'Retirer cette piste ?',
                message: `« ${track.title} » sera retirée de votre bibliothèque, de vos playlists et de vos favoris.`,
                confirmLabel: 'Retirer',
                danger: true
              });
              if (!confirmed) return;
              try {
                await global.api.delete_track(track.id, false);
                global.App.go('library');
                global.App.loadPlaylistNav();
              } catch (err) { toast(err.message, 'error'); }
            }
          }]
        })));
      };

      filterInput.addEventListener('input', debounce(() => {
        const needle = filterInput.value.trim().toLowerCase();
        draw(!needle ? tracks : tracks.filter((t) =>
          `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(needle)
        ));
      }, 180));

      view.appendChild(section('Votre bibliothèque', {
        icon: 'library',
        subtitle: `${plural(tracks.length, 'piste')} · ${plural(data.stats.favorites || 0, 'favori')}`,
        actions: [
          filterInput,
          el('button', {
            class: 'primary-btn sm',
            html: `${icon('play')}<span>Tout lire</span>`,
            onclick: () => Actions.play(tracks, 0, { type: 'library', name: 'Bibliothèque' })
          }),
          el('button', {
            class: 'ghost-btn sm',
            html: `${icon('shuffle')}<span>Aléatoire</span>`,
            onclick: async () => {
              if (!global.Player.state.shuffle) await global.api.toggle_shuffle();
              Actions.play(tracks, Math.floor(Math.random() * tracks.length),
                { type: 'library', name: 'Bibliothèque' });
            }
          })
        ],
        body: listHost
      }));
      draw(tracks);
    }
  };

  /* =================================================================
     Vue : Favoris
     ================================================================= */
  const FavoritesView = {
    title: 'Favoris',
    async render(host) {
      const view = el('div', { class: 'view' });
      host.appendChild(view);
      view.appendChild(skeletonRows(8));

      let tracks;
      try {
        tracks = await global.api.get_favorites();
      } catch (err) {
        clear(view).appendChild(errorBanner(err.message, () => global.App.go('favorites')));
        return;
      }
      clear(view);

      if (!tracks.length) {
        view.appendChild(emptyState({
          icon: 'heart',
          title: 'Aucun favori',
          message: 'Appuyez sur le cœur d’une piste (ou la touche F pendant la lecture) pour l’ajouter ici.'
        }));
        return;
      }

      view.appendChild(el('div', { class: 'detail-head' }, [
        artNode(tracks[0].cover_url, 'heart', 'detail-art'),
        el('div', { class: 'detail-info' }, [
          el('div', { class: 'detail-kind', text: 'Collection' }),
          el('h1', { text: 'Titres favoris' }),
          el('div', {
            class: 'detail-meta',
            text: `${plural(tracks.length, 'titre')} · ${formatLongDuration(tracks.reduce((sum, t) => sum + (t.duration || 0), 0))}`
          }),
          el('div', { class: 'detail-actions' }, [
            el('button', {
              class: 'primary-btn',
              html: `${icon('play')}<span>Lire</span>`,
              onclick: () => Actions.play(tracks, 0, { type: 'favorites', name: 'Favoris' })
            }),
            el('button', {
              class: 'ghost-btn',
              html: `${icon('shuffle')}<span>Aléatoire</span>`,
              onclick: async () => {
                if (!global.Player.state.shuffle) await global.api.toggle_shuffle();
                Actions.play(tracks, Math.floor(Math.random() * tracks.length),
                  { type: 'favorites', name: 'Favoris' });
              }
            }),
            el('button', {
              class: 'ghost-btn',
              html: `${icon('plus')}<span>En playlist</span>`,
              onclick: () => Actions.pickPlaylist(null, tracks)
            })
          ])
        ])
      ]));

      view.appendChild(renderTracks(tracks, trackOpts(tracks, {
        context: { type: 'favorites', name: 'Favoris' },
        extraMenu: () => []
      })));
    }
  };

  /* =================================================================
     Vue : Historique
     ================================================================= */
  const HistoryView = {
    title: 'Historique',
    async render(host) {
      const view = el('div', { class: 'view' });
      host.appendChild(view);
      view.appendChild(skeletonRows(10));

      let tracks;
      try {
        tracks = await global.api.get_history(150);
      } catch (err) {
        clear(view).appendChild(errorBanner(err.message, () => global.App.go('history')));
        return;
      }
      clear(view);

      if (!tracks.length) {
        view.appendChild(emptyState({
          icon: 'clock',
          title: 'Aucune écoute enregistrée',
          message: 'Votre historique se remplira au fil de vos écoutes.'
        }));
        return;
      }

      view.appendChild(section('Historique d’écoute', {
        icon: 'clock',
        subtitle: plural(tracks.length, 'titre'),
        actions: [
          el('button', {
            class: 'primary-btn sm',
            html: `${icon('play')}<span>Tout lire</span>`,
            onclick: () => Actions.play(tracks, 0, { type: 'history', name: 'Historique' })
          }),
          el('button', {
            class: 'ghost-btn sm danger',
            html: `${icon('trash')}<span>Effacer</span>`,
            onclick: async () => {
              const confirmed = await confirmDialog({
                title: 'Effacer l’historique ?',
                message: 'Toutes vos écoutes enregistrées seront supprimées. Vos playlists et favoris sont conservés.',
                confirmLabel: 'Effacer',
                danger: true
              });
              if (!confirmed) return;
              try {
                await global.api.clear_history();
                global.App.go('history');
              } catch (err) { toast(err.message, 'error'); }
            }
          })
        ],
        body: renderTracks(tracks, trackOpts(tracks, {
          context: { type: 'history', name: 'Historique' },
          extraMenu: () => []
        }))
      }));
    }
  };

  /* =================================================================
     Vue : Détail d'une playlist
     ================================================================= */
  const PlaylistView = {
    title: 'Playlist',
    async render(host, params = {}) {
      const playlistId = Number(params.id);
      const view = el('div', { class: 'view' });
      host.appendChild(view);
      view.appendChild(skeletonRows(8));

      let playlist;
      try {
        playlist = await global.api.get_playlist(playlistId);
      } catch (err) {
        clear(view).appendChild(errorBanner(err.message, () => global.App.go('home')));
        return;
      }
      clear(view);

      const tracks = playlist.tracks || [];

      view.appendChild(el('div', { class: 'detail-head' }, [
        artNode(playlist.cover_url, 'list', 'detail-art'),
        el('div', { class: 'detail-info' }, [
          el('div', {
            class: 'detail-kind',
            text: playlist.spotify ? 'Playlist · liée à Spotify' : 'Playlist'
          }),
          el('h1', { text: playlist.name }),
          playlist.description ? el('p', { class: 'detail-desc', text: playlist.description }) : null,
          el('div', {
            class: 'detail-meta',
            text: `${plural(tracks.length, 'titre')}` +
                  (tracks.length ? ` · ${formatLongDuration(playlist.total_duration)}` : '') +
                  ` · modifiée ${formatDate(playlist.updated_at)}`
          }),
          el('div', { class: 'detail-actions' }, [
            el('button', {
              class: 'primary-btn',
              html: `${icon('play')}<span>Lire</span>`,
              disabled: !tracks.length,
              onclick: () => global.Player.playPlaylist(playlist.id, 0, false)
            }),
            el('button', {
              class: 'ghost-btn',
              html: `${icon('shuffle')}<span>Aléatoire</span>`,
              disabled: !tracks.length,
              onclick: () => global.Player.playPlaylist(playlist.id, 0, true)
            }),
            playlist.spotify ? el('button', {
              class: 'ghost-btn',
              html: `${icon('refresh')}<span>Synchroniser</span>`,
              title: `Dernière synchronisation avec Spotify : ${formatDate(playlist.spotify.synced_at)}`,
              onclick: () => global.Spotify.sync(playlist.id)
            }) : null,
            el('button', {
              class: 'ghost-btn',
              html: `${icon('edit')}<span>Renommer</span>`,
              onclick: () => this.rename(playlist)
            }),
            el('button', {
              class: 'icon-btn',
              title: 'Plus d’options',
              html: icon('more'),
              onclick: (event) => contextMenu(event, [
                {
                  label: 'Modifier la description', icon: 'edit',
                  onClick: () => this.editDescription(playlist)
                },
                {
                  label: "Ajouter à la file d'attente", icon: 'queue',
                  onClick: () => global.Player.enqueue(tracks, false)
                },
                ...(playlist.spotify && playlist.spotify.missing && playlist.spotify.missing.length ? [{
                  label: `Titres introuvables (${playlist.spotify.missing.length})`, icon: 'search',
                  onClick: () => global.Spotify.showMissing(playlist.spotify.missing, playlist.name)
                }] : []),
                ...(playlist.spotify && playlist.spotify.url ? [{
                  label: 'Ouvrir dans Spotify', icon: 'link',
                  onClick: () => global.api.open_external(playlist.spotify.url)
                }] : []),
                { separator: true },
                {
                  label: 'Supprimer la playlist', icon: 'trash', danger: true,
                  onClick: () => this.remove(playlist)
                }
              ])
            })
          ])
        ])
      ]));

      if (!tracks.length) {
        view.appendChild(emptyState({
          icon: 'list',
          title: 'Cette playlist est vide',
          message: 'Recherchez des titres puis utilisez « Ajouter à une playlist » pour les ranger ici.',
          action: el('button', {
            class: 'primary-btn',
            html: `${icon('search')}<span>Chercher des titres</span>`,
            onclick: () => global.App.go('search')
          })
        }));
        return;
      }

      view.appendChild(renderTracks(tracks, trackOpts(tracks, {
        context: { type: 'playlist', id: playlist.id, name: playlist.name },
        extraMenu: (track) => [{
          label: 'Retirer de cette playlist',
          icon: 'close',
          onClick: async () => {
            try {
              await global.api.remove_from_playlist(playlist.id, track.id);
              toast('Titre retiré de la playlist', 'success', 1800);
              global.App.go('playlist', { id: playlist.id });
              global.App.loadPlaylistNav();
            } catch (err) { toast(err.message, 'error'); }
          }
        }]
      })));
    },

    async rename(playlist) {
      const name = await promptDialog({
        title: 'Renommer la playlist',
        label: 'Nom',
        value: playlist.name,
        confirmLabel: 'Enregistrer'
      });
      if (!name || name === playlist.name) return;
      try {
        await global.api.update_playlist(playlist.id, name, null);
        global.App.go('playlist', { id: playlist.id });
        global.App.loadPlaylistNav();
      } catch (err) { toast(err.message, 'error'); }
    },

    async editDescription(playlist) {
      const description = await promptDialog({
        title: 'Description de la playlist',
        subtitle: 'Décrivez l’ambiance, l’occasion, l’humeur…',
        label: 'Description',
        value: playlist.description || '',
        multiline: true,
        confirmLabel: 'Enregistrer'
      });
      if (description == null) return;
      try {
        await global.api.update_playlist(playlist.id, null, description);
        global.App.go('playlist', { id: playlist.id });
      } catch (err) { toast(err.message, 'error'); }
    },

    async remove(playlist) {
      const confirmed = await confirmDialog({
        title: 'Supprimer la playlist ?',
        message: `« ${playlist.name} » sera définitivement supprimée. Les pistes restent dans votre bibliothèque.`,
        confirmLabel: 'Supprimer',
        danger: true
      });
      if (!confirmed) return;
      try {
        await global.api.delete_playlist(playlist.id);
        global.App.loadPlaylistNav();
        global.App.go('home');
      } catch (err) { toast(err.message, 'error'); }
    }
  };

  /* =================================================================
     Vue : Hors connexion (téléchargements)
     ================================================================= */
  const DownloadsView = {
    title: 'Hors connexion',
    async render(host) {
      const view = el('div', { class: 'view' });
      host.appendChild(view);
      view.appendChild(skeletonRows(6));

      let data;
      try {
        data = await global.api.get_downloads();
      } catch (err) {
        clear(view).appendChild(errorBanner(err.message, () => global.App.go('downloads')));
        return;
      }
      clear(view);

      const tracks = data.tracks || [];
      const jobs = Object.entries(data.jobs || {}).filter(([, job]) => job.status === 'downloading');

      if (jobs.length) {
        const list = el('div', { class: 'tracklist' });
        jobs.forEach(([trackId, job]) => {
          list.appendChild(el('div', { class: 'track', dataset: { jobId: trackId } }, [
            el('div', { class: 'track-index', html: '<div class="eq"><i></i><i></i><i></i></div>' }),
            el('div', { class: 'track-main' }, [
              el('div', { class: 'track-text' }, [
                el('div', { class: 'track-title', text: trackId }),
                el('div', { class: 'track-artist', text: `Téléchargement… ${job.percent || 0} %` })
              ])
            ]),
            el('div', {}), el('div', {}), el('div', {})
          ]));
        });
        view.appendChild(section('En cours', { icon: 'download', body: list }));
      }

      if (!tracks.length) {
        view.appendChild(emptyState({
          icon: 'download',
          title: 'Aucun titre hors connexion',
          message: 'Téléchargez une piste depuis son menu « … » ou importez vos propres fichiers audio pour les écouter sans Internet.',
          action: el('div', { class: 'row', style: 'margin-top:8px' }, [
            el('button', {
              class: 'primary-btn',
              html: `${icon('folder')}<span>Importer des fichiers</span>`,
              onclick: () => global.App.importFiles()
            }),
            el('button', {
              class: 'ghost-btn',
              html: `${icon('folder')}<span>Ouvrir le dossier</span>`,
              onclick: () => global.api.open_folder('downloads').catch((e) => toast(e.message, 'error'))
            })
          ])
        }));
        return;
      }

      view.appendChild(section('Disponible hors connexion', {
        icon: 'download',
        subtitle: `${plural(tracks.length, 'piste')} · ${data.folder}`,
        actions: [
          el('button', {
            class: 'primary-btn sm',
            html: `${icon('play')}<span>Tout lire</span>`,
            onclick: () => Actions.play(tracks, 0, { type: 'offline', name: 'Hors connexion' })
          }),
          el('button', {
            class: 'ghost-btn sm',
            html: `${icon('refresh')}<span>Vérifier</span>`,
            onclick: async () => {
              try {
                const result = await global.api.rescan_local();
                toast(
                  result.missing.length
                    ? `${plural(result.missing.length, 'fichier manquant', 'fichiers manquants')} sur ${result.checked}`
                    : `${plural(result.checked, 'fichier')} vérifié(s), tout est en place`,
                  result.missing.length ? 'warning' : 'success'
                );
              } catch (err) { toast(err.message, 'error'); }
            }
          }),
          el('button', {
            class: 'ghost-btn sm',
            html: `${icon('folder')}<span>Dossier</span>`,
            onclick: () => global.api.open_folder('downloads').catch((e) => toast(e.message, 'error'))
          })
        ],
        body: renderTracks(tracks, trackOpts(tracks, {
          context: { type: 'offline', name: 'Hors connexion' },
          extraMenu: (track) => [{
            label: 'Supprimer le fichier',
            icon: 'trash',
            danger: true,
            onClick: async () => {
              const confirmed = await confirmDialog({
                title: 'Supprimer le fichier ?',
                message: `Le fichier audio de « ${track.title} » sera supprimé du disque s’il a été téléchargé par Cat Music.`,
                confirmLabel: 'Supprimer',
                danger: true
              });
              if (!confirmed) return;
              try {
                await global.api.delete_track(track.id, true);
                global.App.go('downloads');
              } catch (err) { toast(err.message, 'error'); }
            }
          }]
        }))
      }));
    }
  };

  /* =================================================================
     Vue : Paramètres
     ================================================================= */
  const SettingsView = {
    title: 'Paramètres',
    async render(host) {
      const view = el('div', { class: 'view' });
      host.appendChild(view);

      const settings = global.App.settings || {};
      const themes = global.App.themes || [];
      const grid = el('div', { class: 'settings-grid' });

      /* --- Apparence --- */
      const themeGrid = el('div', { class: 'themes' });
      themes.forEach((theme) => {
        const chip = el('button', {
          class: `theme-chip${settings.theme === theme.id ? ' active' : ''}`,
          dataset: { theme: theme.id }
        }, [
          el('div', {
            class: 'theme-swatch',
            style: `background:linear-gradient(135deg,${theme.swatch[0]},${theme.swatch[1]})`
          }, [el('i', { style: `background:${theme.accent}` })]),
          el('span', { text: theme.name })
        ]);
        chip.addEventListener('click', async () => {
          await global.App.setSetting('theme', theme.id);
          global.App.applyTheme(theme.id);
          $$('.theme-chip', themeGrid).forEach((node) =>
            node.classList.toggle('active', node.dataset.theme === theme.id));
        });
        themeGrid.appendChild(chip);
      });

      grid.appendChild(el('div', { class: 'setting-card' }, [
        el('h3', { html: `${icon('sparkle')}<span>Apparence</span>` }),
        el('p', { text: 'Choisissez l’ambiance visuelle de Cat Music.' }),
        themeGrid
      ]));

      /* --- Lecture --- */
      const qualitySeg = el('div', { class: 'seg' });
      [['best', 'Maximale'], ['medium', 'Équilibrée'], ['low', 'Économe']].forEach(([value, label]) => {
        const button = el('button', {
          class: settings.audio_quality === value ? 'on' : '', text: label
        });
        button.addEventListener('click', async () => {
          await global.App.setSetting('audio_quality', value);
          $$('button', qualitySeg).forEach((b) => b.classList.remove('on'));
          button.classList.add('on');
          toast('Qualité appliquée à la prochaine piste', 'info');
        });
        qualitySeg.appendChild(button);
      });

      const formatSeg = el('div', { class: 'seg' });
      [['m4a', 'M4A'], ['mp3', 'MP3'], ['opus', 'Opus'], ['flac', 'FLAC']].forEach(([value, label]) => {
        const button = el('button', {
          class: settings.download_format === value ? 'on' : '', text: label
        });
        button.addEventListener('click', async () => {
          await global.App.setSetting('download_format', value);
          $$('button', formatSeg).forEach((b) => b.classList.remove('on'));
          button.classList.add('on');
        });
        formatSeg.appendChild(button);
      });

      grid.appendChild(el('div', { class: 'setting-card' }, [
        el('h3', { html: `${icon('play')}<span>Lecture et audio</span>` }),
        el('p', { text: 'Qualité du flux et format des téléchargements.' }),
        this.row('Qualité audio', 'Le débit demandé aux sources compatibles.', qualitySeg),
        this.row('Format de téléchargement', 'Conversion réalisée par FFmpeg.', formatSeg),
        this.switchRow('Paroles automatiques', 'Charger les paroles dès le début d’une piste.',
          settings.lyrics_enabled === '1', (value) => global.App.setSetting('lyrics_enabled', value ? '1' : '0')),
        this.switchRow('Écran de lecture automatique',
          'Ouvrir l’écran immersif au premier morceau de la session (touche N à tout moment).',
          settings.now_playing_auto !== '0',
          (value) => global.App.setSetting('now_playing_auto', value ? '1' : '0')),
        this.switchRow('Notifications', 'Afficher les messages d’information en bas à droite.',
          settings.notifications === '1', (value) => global.App.setSetting('notifications', value ? '1' : '0'))
      ]));

      /* --- Bibliothèque --- */
      grid.appendChild(el('div', { class: 'setting-card' }, [
        el('h3', { html: `${icon('library')}<span>Bibliothèque et fichiers</span>` }),
        el('p', { text: 'Importez votre musique et gérez les emplacements de stockage.' }),
        this.row('Importer des fichiers', 'Sélectionnez un ou plusieurs fichiers audio.',
          el('button', {
            class: 'ghost-btn sm', html: `${icon('folder')}<span>Choisir…</span>`,
            onclick: () => global.App.importFiles()
          })),
        this.row('Importer un dossier', 'Analyse récursive d’un dossier de musique.',
          el('button', {
            class: 'ghost-btn sm', html: `${icon('folder')}<span>Choisir…</span>`,
            onclick: () => global.App.importFolder()
          })),
        this.row('Importer depuis une URL', 'Piste ou playlist d’une source compatible.',
          el('button', {
            class: 'ghost-btn sm', html: `${icon('link')}<span>Coller une URL</span>`,
            onclick: () => global.App.importUrl()
          })),
        this.row('Dossier de données', 'Base SQLite, cache et téléchargements.',
          el('button', {
            class: 'ghost-btn sm', html: `${icon('folder')}<span>Ouvrir</span>`,
            onclick: () => global.api.open_folder('data').catch((e) => toast(e.message, 'error'))
          }))
      ]));

      /* --- Raccourcis --- */
      const shortcuts = [
        ['Espace', 'Lecture / pause'], ['Ctrl + →', 'Piste suivante'],
        ['Ctrl + ←', 'Piste précédente'], ['→ / ←', 'Avancer / reculer de 5 s'],
        ['↑ / ↓', 'Volume'], ['M', 'Couper le son'], ['S', 'Lecture aléatoire'],
        ['R', 'Répétition'], ['F', 'Favori'], ['L', 'Panneau des paroles'],
        ['Q', 'File d’attente'], ['Ctrl + K', 'Recherche'], ['Ctrl + N', 'Nouvelle playlist'],
        ['Échap', 'Fermer les fenêtres']
      ];
      const shortcutList = el('div', { class: 'diag' });
      shortcuts.forEach(([keys, label]) => {
        shortcutList.appendChild(el('div', { class: 'diag-row' }, [
          el('b', { text: keys }), el('span', { text: label })
        ]));
      });
      grid.appendChild(el('div', { class: 'setting-card' }, [
        el('h3', { html: `${icon('settings')}<span>Raccourcis clavier</span>` }),
        el('p', { text: 'Utilisables partout, sauf lorsque vous écrivez dans un champ de saisie.' }),
        shortcutList
      ]));

      /* --- Diagnostic --- */
      const diagHost = el('div', { class: 'diag' }, [el('div', { text: 'Chargement…' })]);
      grid.appendChild(el('div', { class: 'setting-card' }, [
        el('h3', { html: `${icon('sparkle')}<span>Diagnostic</span>` }),
        el('p', { text: 'État de l’environnement technique de Cat Music.' }),
        diagHost,
        el('div', { class: 'modal-actions' }, [
          el('button', {
            class: 'ghost-btn sm danger',
            html: `${icon('refresh')}<span>Réinitialiser les paramètres</span>`,
            onclick: async () => {
              const confirmed = await confirmDialog({
                title: 'Réinitialiser les paramètres ?',
                message: 'Thème, volume et préférences reviendront à leurs valeurs par défaut. Vos playlists, favoris et historique sont conservés.',
                confirmLabel: 'Réinitialiser',
                danger: true
              });
              if (!confirmed) return;
              try {
                global.App.settings = await global.api.reset_settings();
                global.App.applyTheme(global.App.settings.theme);
                global.App.go('settings');
                toast('Paramètres réinitialisés', 'success');
              } catch (err) { toast(err.message, 'error'); }
            }
          })
        ])
      ]));

      view.appendChild(section('Paramètres', { icon: 'settings', body: grid }));

      try {
        const diag = await global.api.get_diagnostics();
        clear(diagHost);
        const rows = [
          ['Version', `Cat Music ${global.App.app.version}`],
          ['Python', diag.python],
          ['Plateforme', diag.platform],
          ['FFmpeg', diag.ffmpeg
            ? el('span', { class: 'pill-ok', text: 'disponible' })
            : el('span', { class: 'pill-ko', text: 'introuvable' })],
          ['Chemin FFmpeg', diag.ffmpeg_path],
          ['Serveur local', diag.server],
          ['Base de données', diag.db_path],
          ['Téléchargements', diag.download_dir],
          ['Journal', diag.log_path],
          ['Écoutes', `${diag.stats.plays} lectures · ${formatLongDuration(diag.stats.seconds_listened)}`]
        ];
        rows.forEach(([label, value]) => {
          diagHost.appendChild(el('div', { class: 'diag-row' }, [
            el('b', { text: label }),
            typeof value === 'string' ? el('span', { text: value }) : value
          ]));
        });
        if (!diag.ffmpeg) {
          diagHost.appendChild(el('div', { class: 'inline-error', style: 'margin-top:12px' }, [
            el('div', {
              class: 'toast-msg',
              text: 'FFmpeg est introuvable : la lecture en streaming fonctionne, mais les téléchargements ne seront ni convertis ni tagués. Voir la section FFmpeg du guide d’installation.'
            })
          ]));
        }
      } catch (err) {
        clear(diagHost).appendChild(el('div', { text: err.message }));
      }
    },

    row(title, description, control) {
      return el('div', { class: 'setting-row' }, [
        el('div', { class: 'setting-row-text' }, [
          el('b', { text: title }), el('small', { text: description })
        ]),
        control
      ]);
    },

    switchRow(title, description, initial, onChange) {
      const toggle = el('button', {
        class: `switch${initial ? ' on' : ''}`,
        role: 'switch',
        'aria-checked': initial ? 'true' : 'false',
        'aria-label': title
      });
      toggle.addEventListener('click', async () => {
        const next = !toggle.classList.contains('on');
        toggle.classList.toggle('on', next);
        toggle.setAttribute('aria-checked', next ? 'true' : 'false');
        try { await onChange(next); } catch (err) { toast(err.message, 'error'); }
      });
      return this.row(title, description, toggle);
    }
  };

  /* =================================================================
     Vue : Effets audio
     Le catalogue vient de Python (catmusic/effects.py) : ajouter un
     effet là-bas suffit pour qu'il apparaisse ici.
     ================================================================= */
  const EffectsView = {
    title: 'Effets audio',

    async render(host) {
      const FX = global.Effects;
      const view = el('div', { class: 'view' });
      host.appendChild(view);

      if (!FX.catalogue) {
        try {
          const data = await global.api.get_effects();
          FX.init(data.catalogue, data.state);
        } catch (err) {
          view.appendChild(errorBanner(err.message, () => global.App.go('effects')));
          return;
        }
      }

      const cat = FX.catalogue;

      /* ---------------------------------------------- en-tête */
      view.appendChild(el('div', { class: 'detail-head' }, [
        el('div', { class: 'detail-art fx-hero', html: icon('fx', 'fallback') }),
        el('div', { class: 'detail-info' }, [
          el('div', { class: 'detail-kind', text: 'Traitement audio' }),
          el('h1', { text: 'Effets audio' }),
          el('div', { class: 'detail-meta', text:
            'Traitement en temps réel pendant la lecture : aucun fichier n’est modifié. '
            + 'Les effets se combinent librement.' }),
          el('div', { class: 'detail-actions' }, [
            el('button', {
              class: 'ghost-btn', html: icon('refresh') + '<span>Tout réinitialiser</span>',
              onclick: async () => { await FX.reset(); refresh(); toast('Effets réinitialisés'); }
            }),
            el('button', {
              class: 'ghost-btn', html: icon('download') + '<span>Exporter avec les effets</span>',
              onclick: () => exportCurrent()
            })
          ])
        ])
      ]));

      /* ------------------------------------------- barre d'état */
      const activeBar = el('div', { class: 'fx-active-bar', hidden: true });
      view.appendChild(activeBar);

      /* ------------------------------------------- préréglages */
      const presetRow = el('div', { class: 'fx-presets' });
      cat.presets.forEach((preset) => {
        presetRow.appendChild(el('button', {
          class: 'fx-preset', dataset: { preset: preset.id },
          onclick: async () => {
            await FX.applyPreset(preset.id);
            refresh();
            toast(`Préréglage «\u00a0${preset.name}\u00a0» appliqué`);
          }
        }, [
          el('span', { class: 'fx-preset-icon', html: icon(preset.icon) }),
          el('span', { class: 'fx-preset-text' }, [
            el('b', { text: preset.name }),
            el('small', { text: preset.description })
          ])
        ]));
      });
      view.appendChild(section('Préréglages', {
        icon: 'sparkle',
        subtitle: 'Un point de départ ; chaque réglage reste modifiable ensuite.',
        body: presetRow
      }));

      /* ----------------------------------------------- effets */
      const grid = el('div', { class: 'fx-grid' });
      const cards = {};
      cat.effects.forEach((effect) => {
        cards[effect.id] = buildCard(effect);
        grid.appendChild(cards[effect.id].node);
      });
      view.appendChild(section('Effets', {
        icon: 'fx',
        subtitle: `${cat.effects.length} effets activables indépendamment, cumulables entre eux.`,
        body: grid
      }));

      /* ------------------------------------------- construction */
      function buildCard(effect) {
        const toggle = el('button', {
          class: 'switch', role: 'switch', 'aria-label': effect.name,
          onclick: async () => {
            await FX.toggle(effect.id, !FX.state.enabled[effect.id]);
            refresh();
          }
        });

        const params = el('div', { class: 'fx-params' });
        const controls = {};

        const makeInput = (spec, value) => {
          const input = el('input', {
            type: 'range', min: spec.min, max: spec.max, step: spec.step,
            'aria-label': spec.label,
            oninput: (ev) => {
              value.textContent = fmt(ev.target.value, spec);
              FX.setParam(effect.id, spec.key, ev.target.value);
              markCustom();
            }
          });
          controls[spec.key] = { input, value, spec };
          return input;
        };

        if (effect.id === 'equalizer') {
          const strip = el('div', { class: 'fx-eq' });
          effect.params.forEach((spec) => {
            const value = el('b');
            strip.appendChild(el('div', { class: 'fx-eq-band' }, [
              value, makeInput(spec, value), el('label', { text: spec.label })
            ]));
          });
          params.appendChild(strip);
        } else {
          effect.params.forEach((spec) => {
            const value = el('b');
            params.appendChild(el('div', { class: 'fx-param' }, [
              el('div', { class: 'fx-param-head' }, [
                el('span', { text: spec.label }), value
              ]),
              makeInput(spec, value)
            ]));
          });
        }

        const node = el('div', { class: 'fx-card', dataset: { effect: effect.id } }, [
          el('div', { class: 'fx-card-head' }, [
            el('span', { class: 'fx-icon', html: icon(effect.icon) }),
            el('span', { class: 'fx-card-title' }, [
              el('b', { text: effect.name }),
              el('small', { text: effect.description })
            ]),
            toggle
          ]),
          params
        ]);
        return { node, toggle, controls };
      }

      function fmt(raw, spec) {
        const num = Number(raw);
        const decimals = spec.step < 0.1 ? 2 : (spec.step < 1 ? 1 : 0);
        let text = num.toFixed(decimals);
        if (text.indexOf('.') >= 0) text = text.replace(/0+$/, '').replace(/\.$/, '');
        const sign = spec.unit === 'dB' && num > 0 ? '+' : '';
        return `${sign}${text}${spec.unit ? ' ' + spec.unit : ''}`;
      }

      function markCustom() {
        $$('.fx-preset', presetRow).forEach((b) => b.classList.remove('active'));
      }

      /* ------------------------------------- synchronisation UI */
      function refresh() {
        const st = FX.state;
        cat.effects.forEach((effect) => {
          const card = cards[effect.id];
          const on = !!st.enabled[effect.id];
          card.node.classList.toggle('on', on);
          card.toggle.classList.toggle('on', on);
          card.toggle.setAttribute('aria-checked', on ? 'true' : 'false');
          Object.entries(card.controls).forEach(([key, ctl]) => {
            const val = st.params[effect.id] && st.params[effect.id][key] != null
              ? st.params[effect.id][key] : ctl.spec.default;
            ctl.input.value = val;
            ctl.input.disabled = !on;
            ctl.value.textContent = fmt(val, ctl.spec);
          });
        });

        $$('.fx-preset', presetRow).forEach((b) => {
          b.classList.toggle('active', b.dataset.preset === st.preset);
        });

        const names = FX.summary();
        activeBar.hidden = !names;
        if (names) {
          clear(activeBar);
          activeBar.appendChild(el('span', { html: icon('fx') }));
          activeBar.appendChild(el('span', { class: 'grow', html:
            `<b>${plural(FX.activeIds().length, 'effet actif', 'effets actifs')}</b>`
            + ` — ${global.UI.escapeHtml(names)}` }));
        }
      }

      /* -------------------------------------- export via FFmpeg */
      async function exportCurrent() {
        const track = global.Player.state.current;
        if (!track) return toast('Lancez une piste pour l’exporter avec les effets', 'error');
        if (!FX.isActive()) return toast('Activez au moins un effet', 'error');
        let chain = '';
        try {
          chain = (await global.api.preview_effects_chain()).chain || '';
        } catch (err) { /* l'aperçu de la chaîne n'est pas indispensable */ }
        const ok = await confirmDialog({
          title: 'Exporter avec les effets',
          message: `Un nouveau fichier audio de «\u00a0${track.title}\u00a0» sera créé dans vos `
            + `téléchargements, avec les effets appliqués définitivement par FFmpeg. `
            + `La piste d’origine n’est pas modifiée.`
            + (chain ? `\nChaîne FFmpeg : ${chain}` : ''),
          confirmLabel: 'Exporter'
        });
        if (!ok) return;
        try {
          toast('Export en cours…');
          await global.api.export_with_effects(track);
        } catch (err) {
          toast(err.message, 'error');
        }
      }

      refresh();
      FX.onChange(() => { if (document.body.contains(view)) refresh(); });
    }
  };

  /* =================================================================
     Vue : Vidéos (mode Vidéo)
     La vue ne fait que dessiner ; la lecture et la file sont gérées
     par global.VideoMode, qui parle à Python.
     ================================================================= */
  const VideosView = {
    title: 'Vidéos',

    async render(host, params = {}) {
      const VM = global.VideoMode;
      const view = el('div', { class: 'view' });
      host.appendChild(view);

      /* --------------------------------------------- en-tête + recherche */
      const input = el('input', {
        type: 'search',
        placeholder: 'Rechercher un clip : titre, artiste, mots-clés…',
        autocomplete: 'off',
        spellcheck: 'false',
        value: params.query || VM._lastQuery || ''
      });
      const results = el('div', { class: 'vresults' });

      const run = async (query) => {
        query = (query || '').trim();
        if (query.length < 2) return;
        VM._lastQuery = query;
        clear(results).appendChild(section(`Résultats pour « ${query} »`, {
          icon: 'video', body: skeletonCards(8)
        }));
        try {
          const data = await global.api.search_videos(query);
          clear(results).appendChild(section(`Résultats pour « ${query} »`, {
            icon: 'video',
            subtitle: `${data.videos.length} clips — clic pour regarder, clic droit pour plus d’options.`,
            body: VM.grid(data.videos)
          }));
        } catch (err) {
          clear(results).appendChild(
            err.code === 'empty'
              ? emptyState({
                  icon: 'video', title: 'Aucun clip trouvé',
                  message: 'Essayez un autre titre ou ajoutez le nom de l’artiste.'
                })
              : errorBanner(err.message, () => run(query))
          );
        }
      };

      const debounced = debounce(() => run(input.value), 620);
      input.addEventListener('input', debounced);
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); run(input.value); }
      });

      view.appendChild(el('div', { class: 'vhero' }, [
        el('h1', { html: `${icon('video')}<span>Vidéos</span>` }),
        el('p', {
          text: 'Regardez des clips musicaux sans quitter Cat Music. '
            + 'La musique se met en pause automatiquement pendant la lecture d’un clip.'
        }),
        el('div', { class: 'vsearch' }, [
          el('div', { html: icon('search') }),
          input,
          el('button', {
            class: 'primary-btn sm', text: 'Chercher',
            onclick: () => run(input.value)
          })
        ])
      ]));

      view.appendChild(results);

      /* ------------------------------------------------------ accueil */
      const home = el('div');
      view.appendChild(home);
      home.appendChild(skeletonCards(6));

      let data;
      try {
        data = await global.api.get_video_home();
      } catch (err) {
        clear(home).appendChild(errorBanner(err.message, () => global.App.go('videos')));
        return;
      }
      clear(home);

      if (data.recent.length) {
        home.appendChild(section('Revus récemment', {
          icon: 'clock',
          actions: [el('button', {
            class: 'ghost-btn sm', text: 'Effacer',
            onclick: async () => {
              const ok = await confirmDialog({
                title: 'Effacer l’historique des clips',
                message: 'Les clips regardés seront retirés de cette liste.',
                confirmLabel: 'Effacer', danger: true
              });
              if (!ok) return;
              await global.api.clear_video_history();
              global.App.go('videos', {}, { push: false });
            }
          })],
          body: VM.grid(data.recent)
        }));
      }

      if (data.favorites.length) {
        home.appendChild(section('Clips favoris', {
          icon: 'heart', body: VM.grid(data.favorites)
        }));
      }

      if (data.suggestions.length) {
        const chips = el('div', { class: 'vchips' });
        data.suggestions.forEach((item) => {
          chips.appendChild(el('button', {
            class: 'vchip',
            html: `${icon('sparkle')}<span>Clips de ${global.UI.escapeHtml(item.artist)}</span>`,
            onclick: () => { input.value = item.artist; run(`${item.artist} clip officiel`); }
          }));
        });
        home.appendChild(section('À partir de vos écoutes', {
          icon: 'sparkle',
          subtitle: 'Les artistes que vous écoutez le plus, côté image.',
          body: chips
        }));
      }

      if (!data.has_data && !data.suggestions.length) {
        home.appendChild(emptyState({
          icon: 'video',
          title: 'Aucun clip pour le moment',
          message: 'Cherchez un titre ci-dessus pour regarder votre premier clip.'
        }));
      }

      if (!data.ffmpeg) {
        home.appendChild(el('div', {
          class: 'lyrics-note',
          text: 'FFmpeg est absent : les clips restent lisibles en définition standard, '
            + 'mais la haute définition n’est pas disponible.'
        }));
      }

      if (params.query) run(params.query);
    }
  };

  global.Views = {
    home: HomeView,
    search: SearchView,
    library: LibraryView,
    favorites: FavoritesView,
    history: HistoryView,
    playlist: PlaylistView,
    downloads: DownloadsView,
    videos: VideosView,
    effects: EffectsView,
    settings: SettingsView
  };
  global.Actions = Actions;
  global.renderTracks = renderTracks;
})(window);
