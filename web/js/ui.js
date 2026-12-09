/* ============================================================
   Cat Music — utilitaires d'interface
   DOM, formatage, toasts, modales, menus contextuels, rendus
   réutilisables (cartes, lignes de piste, squelettes).
   ============================================================ */
(function (global) {
  'use strict';

  /* ----------------------------------------------------- DOM */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value == null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'html') node.innerHTML = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key.startsWith('on') && typeof value === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else if (value === true) node.setAttribute(key, '');
        else node.setAttribute(key, value);
      }
    }
    (Array.isArray(children) ? children : children != null ? [children] : [])
      .forEach((child) => {
        if (child == null || child === false) return;
        node.appendChild(typeof child === 'object' ? child : document.createTextNode(String(child)));
      });
    return node;
  }

  const icon = (name, cls) =>
    `<svg${cls ? ` class="${cls}"` : ''}><use href="#i-${name}"/></svg>`;

  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
    return node;
  }

  /* ------------------------------------------------ formatage */
  function formatTime(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h
      ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${m}:${String(s).padStart(2, '0')}`;
  }

  function formatLongDuration(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.round((total % 3600) / 60);
    if (!h && !m) return 'moins d’une minute';
    if (!h) return `${m} min`;
    return m ? `${h} h ${m} min` : `${h} h`;
  }

  function formatDate(timestamp) {
    if (!timestamp) return '';
    const date = new Date(Number(timestamp) * 1000);
    const now = new Date();
    const diff = (now - date) / 1000;
    if (diff < 60) return "à l’instant";
    if (diff < 3600) return `il y a ${Math.floor(diff / 60)} min`;
    if (diff < 86400) return `il y a ${Math.floor(diff / 3600)} h`;
    if (diff < 172800) return 'hier';
    if (diff < 604800) return `il y a ${Math.floor(diff / 86400)} j`;
    return date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function plural(count, singular, pluralForm) {
    const n = Number(count) || 0;
    return `${n} ${n > 1 ? (pluralForm || singular + 's') : singular}`;
  }

  /* ---------------------------------------------------- divers */
  function debounce(fn, delay) {
    let timer = null;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), delay);
    };
  }

  function throttle(fn, delay) {
    let last = 0, pending = null;
    return function (...args) {
      const now = Date.now();
      if (now - last >= delay) {
        last = now;
        fn.apply(this, args);
      } else {
        clearTimeout(pending);
        pending = setTimeout(() => {
          last = Date.now();
          fn.apply(this, args);
        }, delay - (now - last));
      }
    };
  }

  /** Position relative (0→1) d'un clic/glissement sur un rail horizontal. */
  function ratioFromEvent(event, element) {
    const rect = element.getBoundingClientRect();
    const x = (event.touches ? event.touches[0].clientX : event.clientX) - rect.left;
    return Math.min(1, Math.max(0, rect.width ? x / rect.width : 0));
  }

  /** Rend un rail (barre) glissable ; appelle onChange(ratio). */
  function makeSlider(element, { onChange, onCommit } = {}) {
    let dragging = false;

    const update = (event) => {
      const ratio = ratioFromEvent(event, element);
      if (onChange) onChange(ratio, dragging);
      return ratio;
    };

    element.addEventListener('pointerdown', (event) => {
      if (event.button != null && event.button !== 0) return;
      dragging = true;
      element.classList.add('dragging');
      element.setPointerCapture && element.setPointerCapture(event.pointerId);
      update(event);
      event.preventDefault();
    });
    element.addEventListener('pointermove', (event) => {
      if (dragging) update(event);
    });
    const stop = (event) => {
      if (!dragging) return;
      dragging = false;
      element.classList.remove('dragging');
      const ratio = ratioFromEvent(event, element);
      if (onCommit) onCommit(ratio);
    };
    element.addEventListener('pointerup', stop);
    element.addEventListener('pointercancel', stop);
    element.addEventListener('lostpointercapture', () => {
      dragging = false;
      element.classList.remove('dragging');
    });
    element.addEventListener('keydown', (event) => {
      const current = Number(element.getAttribute('aria-valuenow') || 0) / 100;
      const step = event.shiftKey ? 0.1 : 0.02;
      let next = null;
      if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = current + step;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = current - step;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = 1;
      if (next == null) return;
      event.preventDefault();
      next = Math.min(1, Math.max(0, next));
      if (onChange) onChange(next, false);
      if (onCommit) onCommit(next);
    });
    return { isDragging: () => dragging };
  }

  /* ---------------------------------------------------- toasts */
  const toastHost = () => $('#toasts');

  function toast(message, kind = 'info', timeout = 3600) {
    const host = toastHost();
    if (!host || !message) return;
    const node = el('div', { class: `toast ${kind}` }, [
      el('span', { class: 'toast-dot' }),
      el('div', { class: 'toast-msg', text: message }),
      el('button', {
        class: 'icon-btn sm', title: 'Fermer', html: icon('close'),
        onclick: () => dismiss()
      })
    ]);
    host.appendChild(node);

    let timer = null;
    const dismiss = () => {
      clearTimeout(timer);
      if (!node.parentNode) return;
      node.classList.add('out');
      setTimeout(() => node.remove(), 240);
    };
    if (timeout) timer = setTimeout(dismiss, timeout);
    // Limite le nombre de toasts visibles
    while (host.children.length > 4) host.firstChild.remove();
    return dismiss;
  }

  /* --------------------------------------------------- modales */
  let closeModalFn = null;

  function modal({ title, subtitle, body, actions, size, onOpen }) {
    const host = $('#modalHost');
    const box = $('#modal');
    if (!host || !box) return () => {};

    clear(box);
    box.className = size === 'lg' ? 'modal lg' : 'modal';
    box.appendChild(el('button', {
      class: 'icon-btn sm modal-close', title: 'Fermer (Échap)',
      html: icon('close'), onclick: () => close()
    }));
    if (title) box.appendChild(el('h2', { text: title }));
    if (subtitle) box.appendChild(el('p', { class: 'sub', text: subtitle }));
    if (body) box.appendChild(body);
    if (actions && actions.length) {
      box.appendChild(el('div', { class: 'modal-actions' }, actions));
    }
    host.hidden = false;

    const onKey = (event) => {
      if (event.key === 'Escape') { event.stopPropagation(); close(); }
    };
    const onBackdrop = (event) => {
      if (event.target.dataset.close) close();
    };
    document.addEventListener('keydown', onKey, true);
    host.addEventListener('mousedown', onBackdrop);

    function close() {
      document.removeEventListener('keydown', onKey, true);
      host.removeEventListener('mousedown', onBackdrop);
      host.hidden = true;
      clear(box);
      closeModalFn = null;
    }
    closeModalFn = close;

    if (onOpen) setTimeout(() => onOpen(box), 30);
    else {
      const firstInput = $('input, textarea', box);
      if (firstInput) setTimeout(() => firstInput.focus(), 40);
    }
    return close;
  }

  const closeModal = () => { if (closeModalFn) closeModalFn(); };

  /** Boîte de confirmation (renvoie une promesse booléenne). */
  function confirmDialog({ title, message, confirmLabel = 'Confirmer', danger = false }) {
    return new Promise((resolve) => {
      let answered = false;
      const finish = (value) => {
        if (answered) return;
        answered = true;
        close();
        resolve(value);
      };
      const close = modal({
        title,
        subtitle: message,
        actions: [
          el('button', { class: 'ghost-btn', text: 'Annuler', onclick: () => finish(false) }),
          el('button', {
            class: danger ? 'ghost-btn danger' : 'primary-btn',
            text: confirmLabel,
            onclick: () => finish(true)
          })
        ],
        onOpen: (box) => {
          const btn = box.querySelector('.modal-actions button:last-child');
          if (btn) btn.focus();
        }
      });
      // Fermeture par la croix / Échap => false
      const host = $('#modalHost');
      const observer = new MutationObserver(() => {
        if (host.hidden) { observer.disconnect(); finish(false); }
      });
      observer.observe(host, { attributes: true, attributeFilter: ['hidden'] });
    });
  }

  /** Invite de saisie simple. */
  function promptDialog({ title, subtitle, label, value = '', placeholder = '', confirmLabel = 'Valider', multiline = false }) {
    return new Promise((resolve) => {
      const input = multiline
        ? el('textarea', { placeholder })
        : el('input', { type: 'text', placeholder, value });
      if (multiline) input.value = value;

      let answered = false;
      const finish = (result) => {
        if (answered) return;
        answered = true;
        close();
        resolve(result);
      };
      const submit = () => {
        const text = input.value.trim();
        if (!text) { input.focus(); return; }
        finish(text);
      };
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && (!multiline || event.ctrlKey)) { event.preventDefault(); submit(); }
      });

      const close = modal({
        title, subtitle,
        body: el('div', { class: 'field' }, [
          label ? el('label', { text: label }) : null,
          input
        ]),
        actions: [
          el('button', { class: 'ghost-btn', text: 'Annuler', onclick: () => finish(null) }),
          el('button', { class: 'primary-btn', text: confirmLabel, onclick: submit })
        ]
      });

      const host = $('#modalHost');
      const observer = new MutationObserver(() => {
        if (host.hidden) { observer.disconnect(); finish(null); }
      });
      observer.observe(host, { attributes: true, attributeFilter: ['hidden'] });
    });
  }

  /* --------------------------------------------- menu contextuel */
  function contextMenu(event, items) {
    const menu = $('#ctxMenu');
    if (!menu) return;
    event.preventDefault();
    event.stopPropagation();
    clear(menu);

    items.filter(Boolean).forEach((item) => {
      if (item.separator) return void menu.appendChild(el('div', { class: 'ctx-sep' }));
      if (item.label && !item.onClick) {
        return void menu.appendChild(el('div', { class: 'ctx-label', text: item.label }));
      }
      menu.appendChild(el('button', {
        class: `ctx-item${item.danger ? ' danger' : ''}`,
        html: `${item.icon ? icon(item.icon) : ''}<span>${escapeHtml(item.label)}</span>`,
        onclick: (ev) => { ev.stopPropagation(); hide(); item.onClick(ev); }
      }));
    });

    menu.hidden = false;
    menu.style.left = '0px';
    menu.style.top = '0px';
    const rect = menu.getBoundingClientRect();
    const x = Math.min(event.clientX, window.innerWidth - rect.width - 10);
    const y = Math.min(event.clientY, window.innerHeight - rect.height - 10);
    menu.style.left = `${Math.max(8, x)}px`;
    menu.style.top = `${Math.max(8, y)}px`;

    function hide() {
      menu.hidden = true;
      clear(menu);
      document.removeEventListener('mousedown', onAway, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', hide);
    }
    function onAway(ev) { if (!menu.contains(ev.target)) hide(); }
    function onKey(ev) { if (ev.key === 'Escape') hide(); }
    setTimeout(() => {
      document.addEventListener('mousedown', onAway, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('blur', hide);
    }, 0);
  }

  /* --------------------------------------- rendus réutilisables */
  function artNode(coverUrl, fallbackIcon = 'cat', cls = '') {
    const wrap = el('div', { class: cls });
    if (coverUrl) {
      const img = el('img', { alt: '', loading: 'lazy', src: coverUrl });
      img.addEventListener('error', () => {
        img.remove();
        wrap.insertAdjacentHTML('beforeend', icon(fallbackIcon, 'fallback'));
      });
      wrap.appendChild(img);
    } else {
      wrap.innerHTML = icon(fallbackIcon, 'fallback');
    }
    return wrap;
  }

  /** Carte d'album / piste (grille ou rail). */
  function trackCard(track, { onPlay, onMenu, badge, subtitle } = {}) {
    const art = artNode(track.cover_url, 'cat', 'card-art');
    if (badge) art.appendChild(el('span', { class: 'card-badge', text: badge }));
    art.appendChild(el('button', {
      class: 'card-play', title: 'Lecture', html: icon('play'),
      onclick: (event) => { event.stopPropagation(); onPlay && onPlay(track); }
    }));

    const card = el('button', { class: 'card', type: 'button' }, [
      art,
      el('div', { class: 'card-title', text: track.title || 'Sans titre' }),
      el('div', { class: 'card-sub truncate', text: subtitle != null ? subtitle : (track.artist || 'Artiste inconnu') })
    ]);
    card.addEventListener('click', () => onPlay && onPlay(track));
    if (onMenu) card.addEventListener('contextmenu', (event) => onMenu(event, track));
    return card;
  }

  /** Ligne de piste pour les listes détaillées. */
  function trackRow(track, index, opts = {}) {
    const {
      onPlay, onMenu, onToggleFavorite, isCurrent, isPlaying,
      showAlbum = true, extraColumn, actions
    } = opts;

    const indexCell = el('div', { class: 'track-index' });
    if (isCurrent) {
      indexCell.innerHTML = '<div class="eq"><i></i><i></i><i></i></div>';
    } else {
      indexCell.appendChild(el('span', { class: 'num', text: String(index + 1) }));
      indexCell.appendChild(el('span', { class: 'play-mini', html: icon('play') }));
    }

    const art = artNode(track.cover_url, 'cat', 'track-art');
    const text = el('div', { class: 'track-text' }, [
      el('div', { class: 'track-title truncate', text: track.title || 'Sans titre' }),
      el('div', { class: 'track-artist truncate' }, [
        track.is_local ? el('span', { class: 'track-tag local', text: 'LOCAL' }) : null,
        document.createTextNode(track.artist || 'Artiste inconnu')
      ])
    ]);

    const actionCell = el('div', { class: 'track-actions' });
    if (onToggleFavorite) {
      actionCell.appendChild(el('button', {
        class: `icon-btn sm fav${track.favorite ? ' on' : ''}`,
        title: track.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris',
        html: icon('heart'),
        onclick: (event) => { event.stopPropagation(); onToggleFavorite(track, event.currentTarget); }
      }));
    }
    (actions || []).forEach((action) => {
      actionCell.appendChild(el('button', {
        class: 'icon-btn sm', title: action.title, html: icon(action.icon),
        onclick: (event) => { event.stopPropagation(); action.onClick(track, event); }
      }));
    });
    if (onMenu) {
      actionCell.appendChild(el('button', {
        class: 'icon-btn sm', title: 'Plus d’options', html: icon('more'),
        onclick: (event) => { event.stopPropagation(); onMenu(event, track); }
      }));
    }

    const row = el('div', {
      class: `track${isCurrent ? ' playing' : ''}${isCurrent && !isPlaying ? ' paused' : ''}`,
      dataset: { trackId: track.id || '' }
    }, [
      indexCell,
      el('div', { class: 'track-main' }, [art, text]),
      showAlbum
        ? el('div', { class: 'track-album truncate', text: extraColumn != null ? extraColumn : (track.album || '') })
        : null,
      el('div', { class: 'track-dur', text: formatTime(track.duration) }),
      actionCell
    ]);

    row.addEventListener('dblclick', () => onPlay && onPlay(track, index));
    row.addEventListener('click', (event) => {
      if (event.target.closest('button') && !event.target.closest('.play-mini')) return;
      onPlay && onPlay(track, index);
    });
    if (onMenu) row.addEventListener('contextmenu', (event) => onMenu(event, track));
    return row;
  }

  function tracklistHeader({ showAlbum = true, albumLabel = 'Album' } = {}) {
    return el('div', { class: 'tracklist-head' }, [
      el('div', { text: '#' }),
      el('div', { text: 'Titre' }),
      showAlbum ? el('div', { class: 'col-album', text: albumLabel }) : null,
      el('div', { class: 'right', text: 'Durée' }),
      el('div', {})
    ]);
  }

  /** Liste complète de pistes avec en-tête. */
  function tracklist(tracks, opts = {}) {
    const wrap = el('div', { class: 'tracklist' });
    wrap.appendChild(tracklistHeader(opts));
    tracks.forEach((track, index) => wrap.appendChild(trackRow(track, index, opts)));
    return wrap;
  }

  function emptyState({ icon: iconName = 'cat', title, message, action }) {
    return el('div', { class: 'empty' }, [
      el('div', { class: 'empty-icon', html: icon(iconName) }),
      el('h3', { text: title }),
      message ? el('p', { text: message }) : null,
      action || null
    ]);
  }

  function errorBanner(message, onRetry) {
    return el('div', { class: 'inline-error' }, [
      el('span', { html: icon('close') }),
      el('div', { class: 'toast-msg', text: message }),
      onRetry ? el('button', { class: 'ghost-btn sm', text: 'Réessayer', onclick: onRetry }) : null
    ]);
  }

  function skeletonCards(count = 6) {
    const grid = el('div', { class: 'cards' });
    for (let i = 0; i < count; i += 1) {
      grid.appendChild(el('div', { class: 'card sk-card' }, [
        el('div', { class: 'skeleton sk-art' }),
        el('div', { class: 'skeleton sk-line' }),
        el('div', { class: 'skeleton sk-line short' })
      ]));
    }
    return grid;
  }

  function skeletonRows(count = 8) {
    const wrap = el('div', { class: 'tracklist' });
    for (let i = 0; i < count; i += 1) {
      wrap.appendChild(el('div', { class: 'track' }, [
        el('div', {}),
        el('div', { class: 'track-main' }, [
          el('div', { class: 'skeleton', style: 'width:40px;height:40px;border-radius:6px' }),
          el('div', { style: 'flex:1;min-width:0' }, [
            el('div', { class: 'skeleton sk-line', style: 'width:42%' }),
            el('div', { class: 'skeleton sk-line short', style: 'width:26%;margin:0' })
          ])
        ]),
        el('div', {}), el('div', {}), el('div', {})
      ]));
    }
    return wrap;
  }

  function section(title, { subtitle, actions, icon: iconName, body } = {}) {
    return el('section', { class: 'section' }, [
      el('div', { class: 'section-head' }, [
        el('div', {}, [
          el('h2', { html: `${iconName ? icon(iconName) : ''}<span>${escapeHtml(title)}</span>` }),
          subtitle ? el('p', { text: subtitle }) : null
        ]),
        actions && actions.length ? el('div', { class: 'section-actions' }, actions) : null
      ]),
      body || null
    ]);
  }

  global.UI = {
    $, $$, el, icon, escapeHtml, clear,
    formatTime, formatLongDuration, formatDate, plural,
    debounce, throttle, ratioFromEvent, makeSlider,
    toast, modal, closeModal, confirmDialog, promptDialog, contextMenu,
    artNode, trackCard, trackRow, tracklist, tracklistHeader,
    emptyState, errorBanner, skeletonCards, skeletonRows, section
  };
})(window);
