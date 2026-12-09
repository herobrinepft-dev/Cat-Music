/* ============================================================
   Cat Music — pont vers l'API Python (pywebview)
   Chaque méthode Python renvoie {ok, data, error, code}.
   api.<methode>() renvoie directement `data` ou lève une ApiError.
   ============================================================ */
(function (global) {
  'use strict';

  class ApiError extends Error {
    constructor(message, code) {
      super(message || 'Erreur inconnue');
      this.name = 'ApiError';
      this.code = code || 'error';
    }
  }

  let readyPromise = null;

  /* pywebview cree window.pywebview.api comme objet VIDE des l'injection, puis
     y ajoute les fonctions Python un instant plus tard (_createApi) avant de
     declencher « pywebviewready ». Se fier a la seule existence de l'objet
     fait echouer le premier appel avec « Methode Python inconnue ».
     On attend donc qu'une methode temoin soit reellement presente. */
  const WITNESS = 'bootstrap';

  /** Le pont est-il reellement utilisable ? */
  function bridgeReady() {
    return !!(global.pywebview && global.pywebview.api
      && typeof global.pywebview.api[WITNESS] === 'function');
  }

  /** Attend que les methodes Python soient posees sur window.pywebview.api. */
  function ready() {
    if (readyPromise) return readyPromise;
    readyPromise = new Promise((resolve, reject) => {
      if (bridgeReady()) return resolve(global.pywebview.api);

      let settled = false;
      const done = () => {
        if (settled) return;
        if (bridgeReady()) {
          settled = true;
          resolve(global.pywebview.api);
        }
      };
      global.addEventListener('pywebviewready', done);

      // Filet de sécurité : certaines versions déclenchent l'événement avant nos écouteurs
      const started = Date.now();
      const timer = setInterval(() => {
        if (settled) return clearInterval(timer);
        done();
        if (!settled && Date.now() - started > 20000) {
          clearInterval(timer);
          settled = true;
          reject(new ApiError(
            "Le pont Python n'a pas répondu. Relancez l'application depuis « python main.py ».",
            'no_bridge'
          ));
        }
      }, 60);
    });
    return readyPromise;
  }

  /** Attend qu'une methode precise apparaisse sur le pont (ms), sinon null. */
  function waitForMethod(method, timeout) {
    return new Promise((resolve) => {
      const started = Date.now();
      const tick = () => {
        const api = global.pywebview && global.pywebview.api;
        if (api && typeof api[method] === 'function') return resolve(api[method]);
        if (Date.now() - started > timeout) return resolve(null);
        setTimeout(tick, 50);
      };
      tick();
    });
  }

  /** Appelle une méthode Python et déballe la réponse. */
  async function call(method, ...args) {
    const bridge = await ready();
    let fn = bridge[method];
    if (typeof fn !== 'function') {
      // Methode posee apres la temoin : on laisse un court delai avant d'abandonner.
      fn = await waitForMethod(method, 4000);
    }
    if (typeof fn !== 'function') {
      throw new ApiError(`Méthode Python inconnue : ${method}`, 'no_method');
    }
    let response;
    try {
      response = await fn(...args);
    } catch (err) {
      throw new ApiError(
        (err && (err.message || err.toString())) || `Appel ${method} impossible`,
        'bridge'
      );
    }
    if (response == null) return null;
    if (typeof response === 'object' && 'ok' in response) {
      if (!response.ok) throw new ApiError(response.error, response.code);
      return response.data;
    }
    return response;
  }

  /* Liste des méthodes exposées : génère api.xxx(...) automatiquement. */
  const METHODS = [
    'bootstrap', 'get_settings', 'set_setting', 'reset_settings',
    'get_home', 'get_recommendations',
    'search', 'search_artist',
    'get_library', 'get_favorites', 'get_history', 'clear_history',
    'toggle_favorite', 'save_track', 'delete_track',
    'get_playlists', 'get_playlist', 'create_playlist', 'update_playlist',
    'delete_playlist', 'add_to_playlist', 'add_many_to_playlist',
    'remove_from_playlist', 'reorder_playlist', 'playlist_from_queue',
    'get_player_state', 'play', 'play_playlist', 'next_track', 'previous_track',
    'jump_to', 'enqueue', 'remove_from_queue', 'move_in_queue', 'clear_queue',
    'set_playing', 'report_progress', 'toggle_shuffle', 'toggle_repeat',
    'set_volume', 'get_stream_info',
    'get_lyrics', 'search_lyrics', 'pick_lyrics',
    'pick_files', 'pick_folder', 'import_paths', 'import_url', 'rescan_local',
    'download_track', 'get_downloads',
    'open_folder', 'get_diagnostics', 'shutdown',
    // fenetre sans bordure
    'window_minimize', 'window_toggle_maximize', 'window_toggle_fullscreen',
    'window_close', 'window_state',
    // effets audio
    'get_effects', 'set_effects', 'apply_effect_preset', 'reset_effects',
    'preview_effects_chain', 'export_with_effects',
    // mode Video
    'search_videos', 'get_video_home', 'get_artist_clips', 'get_video_info',
    'play_video', 'get_video_state', 'get_video_stream',
    'next_video', 'previous_video', 'jump_video', 'enqueue_video',
    'remove_from_video_queue', 'clear_video_queue', 'toggle_video_repeat',
    'report_video_progress', 'toggle_video_favorite', 'get_video_favorites',
    'get_video_history', 'clear_video_history', 'open_external',
    // Spotify
    'spotify_status', 'spotify_set_client_id', 'spotify_login', 'spotify_cancel_login',
    'spotify_logout', 'spotify_playlists', 'spotify_import', 'spotify_sync', 'spotify_cancel'
  ];

  const api = { ready, call, ApiError };
  METHODS.forEach((name) => {
    api[name] = (...args) => call(name, ...args);
  });

  global.api = api;
  global.ApiError = ApiError;
})(window);
