/* ============================================================
   Cat Music — pont Android
   Charge avant les scripts de l'interface : il remplace l'objet
   window.pywebview du bureau par des appels a CatAndroid (Kotlin),
   puis adapte l'interface au telephone (tiroir, onglets, retour).
   ============================================================ */
(function (global) {
  'use strict';

  var native = global.CatAndroid;
  if (!native) return;   // ouvert dans un navigateur ordinaire : rien a faire

  document.documentElement.classList.add('is-android');

  /* ------------------------------------------- appels vers Kotlin */
  var pending = {};
  var counter = 0;

  function call(method, args) {
    return new Promise(function (resolve, reject) {
      var id = 'c' + (++counter) + '_' + Date.now().toString(36);
      pending[id] = { resolve: resolve, reject: reject };
      try {
        native.invoke(id, method, JSON.stringify(args));
      } catch (err) {
        delete pending[id];
        reject(err);
      }
    });
  }

  global.__catResolve = function (id, result) {
    var entry = pending[id];
    if (!entry) return;
    delete pending[id];
    entry.resolve(result);
  };

  // Toute propriete demandee devient une methode distante (comme pywebview.api)
  var api = new Proxy({}, {
    get: function (target, name) {
      if (typeof name !== 'string' || name === 'then' || name === 'toJSON') return undefined;
      if (!target[name]) {
        target[name] = function () {
          return call(name, Array.prototype.slice.call(arguments));
        };
      }
      return target[name];
    },
    has: function () { return true; }
  });
  global.pywebview = { api: api, platform: 'android' };

  function announce() {
    global.dispatchEvent(new Event('pywebviewready'));
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { setTimeout(announce, 0); });
  } else {
    setTimeout(announce, 0);
  }

  /* ------------------------------- notification et boutons du casque */
  var lastTime = 0;

  function report(extra) {
    var Player = global.Player;
    if (!Player || !Player.state) return;
    var audio = document.getElementById('audio');
    var track = Player.state.current;
    var state = {
      title: track ? track.title || '' : '',
      artist: track ? track.artist || '' : '',
      album: track ? track.album || '' : '',
      cover: track ? track.cover_url || '' : '',
      id: track ? track.id || '' : '',
      playing: !!(audio && !audio.paused && track),
      position: audio ? audio.currentTime || 0 : 0,
      duration: Player.duration ? Player.duration() || 0 : 0,
      speed: audio ? audio.playbackRate || 1 : 1
    };
    if (extra) for (var key in extra) state[key] = extra[key];
    try { native.media(JSON.stringify(state)); } catch (err) { /* ecran ferme */ }
  }

  function hookPlayer() {
    var Player = global.Player;
    if (!Player || !Player.on) return false;
    Player.on('track', function () { report(); });
    Player.on('playing', function () { report(); });
    Player.on('seek', function () { report(); });
    Player.on('time', function () {
      var now = Date.now();
      if (now - lastTime > 5000) { lastTime = now; report(); }
    });
    var audio = document.getElementById('audio');
    if (audio) {
      audio.addEventListener('ratechange', function () { report(); });
      audio.addEventListener('ended', function () { report(); });
    }
    return true;
  }

  global.__catCommand = function (name, value) {
    var Player = global.Player;
    if (!Player) return;
    var audio = document.getElementById('audio');
    switch (name) {
      case 'toggle': Player.toggle(); break;
      case 'play': if (audio && audio.paused) Player.toggle(); break;
      case 'pause': Player.pause(); break;
      case 'next': Player.next(true); break;
      case 'previous': Player.previous(); break;
      case 'stop': Player.pause(); break;
      case 'seek': Player.seekTo(Number(value) || 0); break;
      default: break;
    }
  };

  /* ------------------------------------------------- bouton Retour */
  function $(selector) { return document.querySelector(selector); }

  function closeDrawer() {
    var open = document.documentElement.classList.contains('drawer-open');
    document.documentElement.classList.remove('drawer-open');
    return open;
  }

  global.__catBack = function () {
    var modal = $('#modalHost');
    if (modal && !modal.hidden && global.UI) { global.UI.closeModal(); return true; }

    var menu = $('#ctxMenu');
    if (menu && !menu.hidden) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      menu.hidden = true;
      return true;
    }
    if (closeDrawer()) return true;

    var video = global.VideoMode;
    if (video && video.open) { video.hide(); return true; }

    var np = global.NowPlaying;
    if (np && np.open) { np.hide(); return true; }

    var App = global.App;
    if (App && App.paneOpen) { App.closePane(); return true; }
    if (App && App.history && App.history.length) { App.back(); return true; }
    if (App && App.view && App.view !== 'home') { App.go('home', {}, { push: false }); return true; }
    return false;
  };

  /* --------------------------------------------- interface mobile */
  var TABS = [
    { view: 'home', icon: 'i-home', label: 'Accueil' },
    { view: 'search', icon: 'i-search', label: 'Rechercher' },
    { view: 'library', icon: 'i-library', label: 'Biblio' },
    { view: 'videos', icon: 'i-video', label: 'Vidéos' },
    { view: null, icon: 'i-queue', label: 'Plus' }
  ];

  function svg(id) {
    return '<svg><use href="#' + id + '"/></svg>';
  }

  function buildMobileUi() {
    var app = $('#app');
    if (!app || $('.cm-tabbar')) return;

    // Tiroir : voile + bouton menu dans la barre du haut
    var scrim = document.createElement('div');
    scrim.className = 'cm-scrim';
    scrim.addEventListener('click', closeDrawer);
    app.appendChild(scrim);

    var nav = $('.topbar-nav');
    if (nav) {
      var menuBtn = document.createElement('button');
      menuBtn.className = 'icon-btn cm-menu-btn';
      menuBtn.title = 'Menu';
      menuBtn.innerHTML = svg('i-queue');
      menuBtn.addEventListener('click', function () {
        document.documentElement.classList.toggle('drawer-open');
      });
      nav.insertBefore(menuBtn, nav.firstChild);
    }

    // Barre d'onglets du bas
    var bar = document.createElement('nav');
    bar.className = 'cm-tabbar';
    TABS.forEach(function (tab) {
      var button = document.createElement('button');
      button.className = 'cm-tab';
      if (tab.view) button.dataset.view = tab.view;
      button.innerHTML = svg(tab.icon) + '<span>' + tab.label + '</span>';
      button.addEventListener('click', function () {
        if (!tab.view) {
          document.documentElement.classList.toggle('drawer-open');
          return;
        }
        closeDrawer();
        if (global.NowPlaying && global.NowPlaying.open) global.NowPlaying.hide();
        if (global.App) global.App.go(tab.view);
        if (tab.view === 'search') {
          var input = $('#globalSearch');
          if (input) setTimeout(function () { input.focus(); }, 60);
        }
      });
      bar.appendChild(button);
    });
    app.appendChild(bar);

    // Le mini lecteur ouvre l'ecran de lecture
    var info = $('.pb-track');
    if (info) {
      info.addEventListener('click', function (event) {
        if (event.target.closest('button')) return;
        if (global.NowPlaying) global.NowPlaying.show();
      });
    }
  }

  function syncTabs(view) {
    Array.prototype.forEach.call(document.querySelectorAll('.cm-tab'), function (button) {
      button.classList.toggle('active', button.dataset.view === view);
    });
  }

  function hookApp() {
    var App = global.App;
    if (!App || !App.go || App.__androidHooked) return !!(App && App.__androidHooked);
    App.__androidHooked = true;

    var go = App.go;
    App.go = function (view) {
      closeDrawer();
      var result = go.apply(this, arguments);
      syncTabs(view);
      return result;
    };
    syncTabs(App.view);

    // Evenements propres a Android (lien partage, retour de Spotify)
    var onEvent = App.onPythonEvent;
    App.onPythonEvent = function (message) {
      if (message && message.event === 'shared_link') {
        App.importUrl((message.payload || {}).url);
        return;
      }
      if (message && message.event === 'spotify_focus') {
        if (App.view === 'spotify') App.go('spotify', App.params, { push: false });
        return;
      }
      return onEvent.apply(this, arguments);
    };
    return true;
  }

  document.addEventListener('DOMContentLoaded', function () {
    buildMobileUi();
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      var done = hookApp() && hookPlayer();
      if (done || tries > 200) clearInterval(timer);
    }, 50);
  });
})(window);
