/* ============================================================
   Cat Music — connexion Spotify
   Configuration (Client ID), connexion au compte, liste des
   playlists, import par lien, suivi de l'import en cours et
   resynchronisation des playlists liées.
   L'audio vient de YouTube : chaque titre Spotify est associé
   à sa meilleure correspondance par le module Python.
   ============================================================ */
(function (global) {
  'use strict';

  const {
    $, el, icon, clear, toast, modal, closeModal, confirmDialog,
    artNode, emptyState, errorBanner, skeletonCards, section, plural, formatDate
  } = global.UI;

  const DASHBOARD = 'https://developer.spotify.com/dashboard';

  /* -----------------------------------------------------------------
     État partagé : l'import continue même si l'on quitte la vue.
     ----------------------------------------------------------------- */
  const Spotify = {
    job: null,
    missing: [],
    waitingLogin: false,

    onProgress(job) {
      if (!job) return;
      this.job = job;
      this.renderProgress();
      this.renderBadge();
    },

    onDone(payload) {
      this.job = payload;
      this.missing = payload.missing || [];
      this.renderProgress();
      this.renderBadge();
      global.App.refreshIfView(['spotify']);
    },

    onAuth(payload) {
      this.waitingLogin = false;
      if (payload && payload.ok) toast(payload.message, 'success');
      global.App.refreshIfView(['spotify']);
    },

    /** Pastille de progression sur l'entrée « Spotify » du menu. */
    renderBadge() {
      const badge = $('#spotifyBadge');
      if (!badge) return;
      const job = this.job;
      const running = job && job.status === 'running';
      badge.hidden = !running;
      if (running) {
        badge.textContent = job.total ? `${Math.floor((job.done / job.total) * 100)} %` : '…';
      }
    },

    /** Met à jour le panneau d'import s'il est affiché. */
    renderProgress() {
      const host = $('#spProgress');
      if (!host) return;
      clear(host);
      const job = this.job;
      if (!job) { host.hidden = true; return; }
      host.hidden = false;

      const running = job.status === 'running';
      const percent = job.total ? Math.round((job.done / job.total) * 100) : 0;
      let title = '';
      let detail = '';
      if (running && job.stage === 'fetch') {
        title = 'Lecture de la liste Spotify…';
      } else if (running) {
        title = `Import de « ${job.name} » — ${job.done} / ${job.total}`;
        detail = job.current ? `Recherche : ${job.current}` : '';
      } else if (job.status === 'error') {
        title = 'Import impossible';
        detail = job.error || '';
      } else {
        const lost = job.total - job.matched;
        title = `${job.status === 'cancelled' ? 'Import interrompu' : 'Import terminé'} : `
          + `« ${job.name} »`;
        detail = `${plural(job.matched, 'titre trouvé', 'titres trouvés')}`
          + (lost > 0 && job.status !== 'cancelled' ? ` · ${lost} introuvable(s) sur YouTube` : '');
      }

      host.className = `sp-progress ${job.status}`;
      host.appendChild(el('div', { class: 'sp-progress-head' }, [
        el('div', { class: 'sp-progress-text' }, [
          el('b', { text: title }),
          detail ? el('small', { class: 'truncate', text: detail }) : null
        ]),
        el('div', { class: 'sp-progress-actions' }, [
          running ? el('button', {
            class: 'ghost-btn sm', text: 'Arrêter',
            onclick: async () => {
              try { await global.api.spotify_cancel(); } catch (err) { toast(err.message, 'error'); }
            }
          }) : null,
          !running && this.missing.length ? el('button', {
            class: 'ghost-btn sm', text: 'Voir les introuvables',
            onclick: () => this.showMissing(this.missing, job.name)
          }) : null,
          job.playlist_id && job.status !== 'error' ? el('button', {
            class: running ? 'ghost-btn sm' : 'primary-btn sm',
            html: `${icon('list')}<span>Ouvrir la playlist</span>`,
            onclick: () => global.App.go('playlist', { id: job.playlist_id })
          }) : null
        ])
      ]));
      if (running) {
        host.appendChild(el('div', { class: 'sp-bar' }, [
          el('i', { style: `width:${job.stage === 'fetch' ? 4 : Math.max(2, percent)}%` })
        ]));
      }
    },

    showMissing(list, name) {
      modal({
        title: 'Titres introuvables',
        subtitle: `${plural(list.length, 'titre')} de « ${name || 'Spotify'} » n’ont pas de correspondance fiable sur YouTube.`,
        size: 'lg',
        body: el('div', { class: 'sp-missing' }, list.map((item) => el('div', { class: 'sp-missing-row' }, [
          el('div', { class: 'pl-meta' }, [
            el('b', { text: item.title }),
            el('small', { text: item.artist || '' })
          ]),
          el('button', {
            class: 'ghost-btn sm', html: `${icon('search')}<span>Chercher</span>`,
            onclick: () => {
              closeModal();
              global.App.go('search', { query: `${item.artist || ''} ${item.title}`.trim() });
            }
          })
        ]))),
        actions: [el('button', { class: 'primary-btn', text: 'Fermer', onclick: () => closeModal() })]
      });
    },

    async importTarget(target) {
      try {
        const result = await global.api.spotify_import(target);
        this.missing = [];
        this.onProgress(result.job);
      } catch (err) {
        toast(err.message, 'error', 6000);
      }
    },

    async sync(playlistId) {
      try {
        const result = await global.api.spotify_sync(playlistId);
        this.missing = [];
        this.onProgress(result.job);
        toast('Synchronisation avec Spotify lancée', 'info');
      } catch (err) {
        toast(err.message, 'error', 6000);
      }
    }
  };

  /* -----------------------------------------------------------------
     Vue « Spotify »
     ----------------------------------------------------------------- */
  const SpotifyView = {
    title: 'Spotify',
    async render(host) {
      const view = el('div', { class: 'view' });
      host.appendChild(view);

      let status;
      try {
        status = await global.api.spotify_status();
      } catch (err) {
        view.appendChild(errorBanner(err.message, () => global.App.go('spotify')));
        return;
      }
      if (status.job && (!Spotify.job || status.job.id === Spotify.job.id)) {
        Spotify.job = { ...status.job, ...(Spotify.job || {}) };
      }

      view.appendChild(el('div', { class: 'sp-hero' }, [
        el('div', { class: 'sp-hero-icon', html: icon('plug') }),
        el('div', {}, [
          el('h1', { text: 'Spotify' }),
          el('p', {
            text: 'Retrouvez vos playlists Spotify dans Cat Music. Chaque titre est associé '
              + 'automatiquement à sa version sur YouTube, qui fournit l’audio.'
          })
        ])
      ]));

      view.appendChild(el('div', { id: 'spProgress', class: 'sp-progress', hidden: true }));
      Spotify.renderProgress();
      Spotify.renderBadge();

      const grid = el('div', { class: 'settings-grid sp-grid' });
      view.appendChild(grid);
      grid.appendChild(this.linkCard());

      if (!status.configured) grid.appendChild(this.setupCard(status));
      else if (!status.connected) grid.appendChild(this.loginCard(status));
      else grid.appendChild(this.accountCard(status));

      if (status.connected) {
        const body = el('div', {}, [skeletonCards(6)]);
        view.appendChild(section('Vos playlists Spotify', {
          icon: 'list',
          subtitle: 'Depuis février 2026, Spotify ne partage le contenu que des playlists '
            + 'dont vous êtes propriétaire ou collaborateur. Les autres sont lues depuis '
            + 'leur page publique (100 premiers titres).',
          actions: [el('button', {
            class: 'ghost-btn sm', html: `${icon('refresh')}<span>Actualiser</span>`,
            onclick: () => global.App.go('spotify', {}, { push: false })
          })],
          body
        }));
        this.loadPlaylists(body);
      }

      if (status.links && status.links.length) {
        view.appendChild(this.linksSection(status.links));
      }
    },

    /* ---------------------------------------------- import par lien */
    linkCard() {
      const input = el('input', {
        type: 'text',
        placeholder: 'https://open.spotify.com/playlist/…',
        'aria-label': 'Lien Spotify'
      });
      const go = () => {
        const value = input.value.trim();
        if (!value) return input.focus();
        Spotify.importTarget(value);
        input.value = '';
      };
      input.addEventListener('keydown', (event) => { if (event.key === 'Enter') go(); });
      return el('div', { class: 'setting-card' }, [
        el('h3', { html: `${icon('link')}<span>Importer par lien</span>` }),
        el('p', { text: 'Playlist publique, album ou titre : aucun compte nécessaire.' }),
        el('div', { class: 'sp-inline' }, [
          input,
          el('button', { class: 'primary-btn', html: `${icon('download')}<span>Importer</span>`, onclick: go })
        ])
      ]);
    },

    /* ---------------------------------------- première configuration */
    setupCard(status) {
      const input = el('input', {
        type: 'text', placeholder: 'Client ID (32 caractères)',
        value: status.client_id || '', 'aria-label': 'Client ID Spotify'
      });
      const save = async () => {
        try {
          await global.api.spotify_set_client_id(input.value.trim());
          toast('Client ID enregistré', 'success');
          global.App.go('spotify', {}, { push: false });
        } catch (err) { toast(err.message, 'error', 6000); }
      };
      input.addEventListener('keydown', (event) => { if (event.key === 'Enter') save(); });

      const step = (number, content) => el('li', {}, [el('span', { class: 'sp-step-n', text: number }), el('div', {}, content)]);
      return el('div', { class: 'setting-card sp-setup' }, [
        el('h3', { html: `${icon('settings')}<span>Connecter votre compte</span>` }),
        el('p', {
          text: 'Pour lire vos playlists privées et vos titres likés, Spotify demande une '
            + 'application développeur personnelle (gratuite, 2 minutes). Le compte qui la '
            + 'crée doit être Premium.'
        }),
        el('ol', { class: 'sp-steps' }, [
          step('1', [
            el('span', { text: 'Ouvrez le ' }),
            el('a', {
              href: '#', text: 'tableau de bord Spotify for Developers',
              onclick: (event) => { event.preventDefault(); global.api.open_external(DASHBOARD); }
            }),
            el('span', { text: ' et cliquez sur « Create app ».' })
          ]),
          step('2', [
            el('span', { text: 'Dans « Redirect URIs », ajoutez exactement : ' }),
            this.copyChip(status.redirect_uri)
          ]),
          step('3', [el('span', { text: 'Cochez « Web API », acceptez les conditions puis enregistrez.' })]),
          step('4', [el('span', { text: 'Copiez le « Client ID » de l’application et collez-le ici :' })])
        ]),
        el('div', { class: 'sp-inline' }, [
          input,
          el('button', { class: 'primary-btn', text: 'Enregistrer', onclick: save })
        ])
      ]);
    },

    copyChip(text) {
      return el('button', {
        class: 'sp-copy', title: 'Copier', html: `<code>${global.UI.escapeHtml(text)}</code>${icon('check')}`,
        onclick: async (event) => {
          const node = event.currentTarget;
          try {
            await navigator.clipboard.writeText(text);
          } catch (err) {
            // Repli : sélection manuelle
            const range = document.createRange();
            range.selectNodeContents(node.querySelector('code'));
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            document.execCommand('copy');
          }
          node.classList.add('copied');
          setTimeout(() => node.classList.remove('copied'), 1600);
        }
      });
    },

    /* -------------------------------------------------- connexion */
    loginCard(status) {
      const waiting = Spotify.waitingLogin || status.logging_in;
      return el('div', { class: 'setting-card' }, [
        el('h3', { html: `${icon('plug')}<span>Compte Spotify</span>` }),
        el('p', {
          text: waiting
            ? 'Autorisez Cat Music dans la page ouverte par votre navigateur, puis revenez ici.'
            : 'Connectez-vous pour importer vos playlists et vos titres likés.'
        }),
        el('div', { class: 'sp-inline' }, waiting ? [
          el('div', { class: 'sp-spinner' }),
          el('button', {
            class: 'ghost-btn', text: 'Annuler',
            onclick: async () => {
              Spotify.waitingLogin = false;
              await global.api.spotify_cancel_login().catch(() => {});
              global.App.go('spotify', {}, { push: false });
            }
          })
        ] : [
          el('button', {
            class: 'primary-btn', html: `${icon('plug')}<span>Se connecter à Spotify</span>`,
            onclick: () => this.login()
          }),
          el('button', {
            class: 'ghost-btn', text: 'Changer de Client ID',
            onclick: () => this.resetClientId()
          })
        ])
      ]);
    },

    async login() {
      try {
        await global.api.spotify_login();
        Spotify.waitingLogin = true;
        global.App.go('spotify', {}, { push: false });
      } catch (err) {
        toast(err.message, 'error', 7000);
      }
    },

    async resetClientId() {
      const confirmed = await confirmDialog({
        title: 'Changer de Client ID ?',
        message: 'La connexion actuelle sera oubliée. Les playlists déjà importées restent dans Cat Music.',
        confirmLabel: 'Changer'
      });
      if (!confirmed) return;
      try {
        await global.api.spotify_set_client_id('');
        global.App.go('spotify', {}, { push: false });
      } catch (err) { toast(err.message, 'error'); }
    },

    accountCard(status) {
      const user = status.user || {};
      return el('div', { class: 'setting-card' }, [
        el('h3', { html: `${icon('check')}<span>Compte connecté</span>` }),
        el('div', { class: 'sp-account' }, [
          artNode(user.image_url || '', 'cat', 'sp-avatar'),
          el('div', { class: 'pl-meta' }, [
            el('b', { text: user.name || 'Compte Spotify' }),
            el('small', { text: 'Playlists et titres likés accessibles en lecture seule' })
          ]),
          el('button', {
            class: 'ghost-btn sm', text: 'Déconnecter',
            onclick: async () => {
              const confirmed = await confirmDialog({
                title: 'Déconnecter Spotify ?',
                message: 'Les playlists importées restent dans Cat Music, mais ne pourront plus être resynchronisées sans reconnexion (sauf les playlists publiques).',
                confirmLabel: 'Déconnecter'
              });
              if (!confirmed) return;
              try {
                await global.api.spotify_logout();
                global.App.go('spotify', {}, { push: false });
              } catch (err) { toast(err.message, 'error'); }
            }
          })
        ])
      ]);
    },

    /* --------------------------------------------- playlists du compte */
    async loadPlaylists(body) {
      let playlists;
      try {
        playlists = await global.api.spotify_playlists();
      } catch (err) {
        clear(body).appendChild(errorBanner(err.message, () => global.App.go('spotify', {}, { push: false })));
        return;
      }
      clear(body);
      if (!playlists.length) {
        body.appendChild(emptyState({
          icon: 'list', title: 'Aucune playlist',
          message: 'Votre compte Spotify ne contient encore aucune playlist.'
        }));
        return;
      }

      const grid = el('div', { class: 'cards' });
      playlists.forEach((pl) => {
        const readable = pl.owned || pl.collaborative;
        const art = pl.liked
          ? el('div', { class: 'card-art sp-liked-art', html: icon('heart') })
          : artNode(pl.cover_url, 'list', 'card-art');
        const parts = [];
        if (pl.count != null) parts.push(plural(pl.count, 'titre'));
        parts.push(pl.liked ? 'Votre bibliothèque' : readable ? (pl.collaborative && !pl.owned ? 'Collaborative' : 'Votre playlist') : `Suivie · ${pl.owner}`);

        const actions = pl.linked_playlist
          ? [
              el('button', {
                class: 'ghost-btn sm', html: `${icon('refresh')}<span>Synchroniser</span>`,
                onclick: (event) => { event.stopPropagation(); Spotify.sync(pl.linked_playlist); }
              }),
              el('button', {
                class: 'icon-btn sm', title: 'Ouvrir dans Cat Music', html: icon('list'),
                onclick: (event) => { event.stopPropagation(); global.App.go('playlist', { id: pl.linked_playlist }); }
              })
            ]
          : [el('button', {
              class: 'primary-btn sm', html: `${icon('download')}<span>Importer</span>`,
              onclick: (event) => {
                event.stopPropagation();
                Spotify.importTarget(pl.liked ? 'liked' : pl.url);
              }
            })];

        const card = el('div', { class: `card sp-card${pl.linked_playlist ? ' linked' : ''}` }, [
          art,
          pl.linked_playlist ? el('span', { class: 'sp-linked-tag', html: `${icon('check')}<span>Importée</span>` }) : null,
          el('div', { class: 'card-title', text: pl.name }),
          el('div', { class: 'card-sub truncate', text: parts.join(' · ') }),
          !readable && !pl.liked ? el('div', { class: 'sp-note', text: 'Page publique : 100 titres max.' }) : null,
          el('div', { class: 'sp-card-actions' }, actions)
        ]);
        grid.appendChild(card);
      });
      body.appendChild(grid);
    },

    /* ------------------------------------------------- playlists liées */
    linksSection(links) {
      const list = el('div', { class: 'sp-links' });
      links.forEach((link) => {
        const missing = link.missing || [];
        list.appendChild(el('div', { class: 'sp-link-row' }, [
          artNode(link.cover_url, 'list', 'pl-thumb'),
          el('div', { class: 'pl-meta' }, [
            el('b', { text: link.playlist_name }),
            el('small', {
              text: `${plural(link.count, 'titre')} sur ${link.total} · synchronisée ${formatDate(link.synced_at)}`
            })
          ]),
          missing.length ? el('button', {
            class: 'ghost-btn sm', text: `${missing.length} introuvable(s)`,
            onclick: () => Spotify.showMissing(missing, link.playlist_name)
          }) : null,
          el('button', {
            class: 'ghost-btn sm', html: `${icon('refresh')}<span>Synchroniser</span>`,
            onclick: () => Spotify.sync(link.playlist_id)
          }),
          el('button', {
            class: 'icon-btn sm', title: 'Ouvrir', html: icon('list'),
            onclick: () => global.App.go('playlist', { id: link.playlist_id })
          })
        ]));
      });
      return section('Playlists liées à Spotify', {
        icon: 'refresh',
        subtitle: 'Resynchronisez pour récupérer les titres ajoutés, retirés ou déplacés sur Spotify.',
        body: list
      });
    }
  };

  global.Spotify = Spotify;
  global.Views.spotify = SpotifyView;
})(window);
