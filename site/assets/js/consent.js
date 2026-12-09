/* =====================================================================
   Cat Music — gestion du consentement aux cookies et traceurs
   ---------------------------------------------------------------------
   Conforme aux recommandations de la CNIL (lignes directrices et
   recommandation « cookies et autres traceurs ») :
   - aucun traceur non essentiel n'est depose avant un accord explicite ;
   - refuser est aussi simple qu'accepter (meme niveau, meme style) ;
   - le choix est conserve 6 mois, puis redemande ;
   - il peut etre modifie ou retire a tout moment (lien « Gerer les
     cookies » present dans le pied de chaque page) ; un retrait efface
     les donnees deja stockees par la categorie concernee.

   Ajouter un traceur soumis a consentement (ex. mesure d'audience) :
   1. activer sa categorie ci-dessous (active: true) et lister les
      cookies / cles de stockage qu'il depose (pour pouvoir les effacer) ;
   2. l'inclure dans les pages sous forme BLOQUEE :
        <script type="text/plain" data-consent="analytics" src="..."></script>
      Il ne sera execute qu'apres accord pour « analytics » ;
   3. incrementer VERSION pour redemander leur choix aux visiteurs ;
   4. mettre a jour le tableau de la page cookies.html.
   ===================================================================== */
(function () {
  "use strict";

  var KEY = "catmusic-consent";
  var VERSION = 1;
  var MAX_AGE = 182 * 24 * 3600 * 1000; // 6 mois

  var CATEGORIES = [
    {
      id: "preferences",
      active: true,
      label: "Préférences d'affichage",
      description: "Mémorise le thème de couleur que vous choisissez sur le site. Stocké uniquement dans votre navigateur, jamais transmis.",
      storage: ["catmusic-site-theme"],
      cookies: []
    },
    {
      id: "analytics",
      active: false, // aucun outil de mesure d'audience n'est utilise actuellement
      label: "Mesure d'audience",
      description: "Statistiques de fréquentation anonymisées pour améliorer le site.",
      storage: [],
      cookies: []
    }
  ];

  var listeners = [];
  var activated = {};          // categories dont des scripts ont deja ete executes
  var lastFocus = null;

  /* ------------------------------------------------------- Stockage */
  function store() { try { return window.localStorage; } catch (e) { return null; } }

  function categories() {
    return CATEGORIES.filter(function (c) {
      return c.active || document.querySelector('script[type="text/plain"][data-consent="' + c.id + '"]');
    });
  }

  function read() {
    var ls = store();
    if (!ls) return null;
    try {
      var data = JSON.parse(ls.getItem(KEY) || "null");
      if (!data || data.version !== VERSION || typeof data.date !== "number") return null;
      if (Date.now() - data.date > MAX_AGE) return null;
      return data;
    } catch (e) { return null; }
  }

  function allowed(id) {
    var data = read();
    return !!(data && data.choices && data.choices[id] === true);
  }

  function purge(cat) {
    var ls = store();
    cat.storage.forEach(function (k) { try { ls && ls.removeItem(k); } catch (e) { /* ignore */ } });
    var host = location.hostname, parts = host.split(".");
    cat.cookies.forEach(function (name) {
      var domains = [""];
      for (var i = 0; i < parts.length - 1; i++) domains.push("; domain=." + parts.slice(i).join("."));
      domains.forEach(function (d) { document.cookie = name + "=; Max-Age=0; path=/" + d; });
    });
  }

  function save(choices) {
    var previous = read();
    var clean = {};
    CATEGORIES.forEach(function (c) { clean[c.id] = choices[c.id] === true && categories().indexOf(c) >= 0; });
    var ls = store();
    try { ls && ls.setItem(KEY, JSON.stringify({ version: VERSION, date: Date.now(), choices: clean })); } catch (e) { /* ignore */ }
    apply(previous ? previous.choices : null);
  }

  /* Applique les choix : execute les scripts autorises, efface ce qui a ete refuse. */
  function apply(previousChoices) {
    var data = read();
    var reload = false;
    CATEGORIES.forEach(function (cat) {
      var ok = !!(data && data.choices[cat.id]);
      if (ok) {
        enableScripts(cat.id);
      } else {
        purge(cat);
        if (activated[cat.id] || (previousChoices && previousChoices[cat.id] && cat.cookies.length)) reload = true;
      }
    });
    render();
    listeners.forEach(function (fn) { try { fn(data); } catch (e) { /* ignore */ } });
    document.dispatchEvent(new CustomEvent("catconsent:change", { detail: data }));
    // un script deja execute ne peut pas etre « desactive » : on recharge la page sans lui
    if (reload) location.reload();
  }

  function enableScripts(id) {
    document.querySelectorAll('script[type="text/plain"][data-consent="' + id + '"]').forEach(function (old) {
      var s = document.createElement("script");
      Array.prototype.forEach.call(old.attributes, function (a) {
        if (a.name !== "type" && a.name !== "data-consent") s.setAttribute(a.name, a.value);
      });
      s.text = old.text;
      old.parentNode.replaceChild(s, old);
      activated[id] = true;
    });
  }

  function acceptAll() { var c = {}; categories().forEach(function (x) { c[x.id] = true; }); save(c); }
  function refuseAll() { save({}); }

  /* ------------------------------------------------------- Interface */
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  function itemsHtml(prefix, current) {
    var html = '<li class="consent-item"><h3>Strictement nécessaires</h3>' +
      '<p>Conservent votre choix de consentement. Toujours actifs, exemptés de consentement.</p>' +
      '<label class="switch"><input type="checkbox" checked disabled aria-label="Strictement nécessaires : toujours actifs"><i></i></label></li>';
    categories().forEach(function (c) {
      var id = prefix + "-" + c.id;
      html += '<li class="consent-item"><h3 id="' + id + '-t">' + esc(c.label) + '</h3>' +
        '<p id="' + id + '-d">' + esc(c.description) + '</p>' +
        '<label class="switch"><input type="checkbox" role="switch" data-cat="' + c.id + '"' +
        (current && current[c.id] ? " checked" : "") +
        ' aria-labelledby="' + id + '-t" aria-describedby="' + id + '-d"><i></i></label></li>';
    });
    return html;
  }

  function collect(root) {
    var c = {};
    root.querySelectorAll("input[data-cat]").forEach(function (i) { c[i.getAttribute("data-cat")] = i.checked; });
    return c;
  }

  function actionsHtml() {
    return '<div class="consent-actions">' +
      '<button type="button" class="btn btn-consent" data-consent-action="refuse">Tout refuser</button>' +
      '<button type="button" class="btn btn-consent" data-consent-action="accept">Tout accepter</button>' +
      '<button type="button" class="btn btn-primary" data-consent-action="save">Enregistrer mes choix</button>' +
      '</div>';
  }

  function onAction(root, action, after) {
    if (action === "accept") acceptAll();
    else if (action === "refuse") refuseAll();
    else if (action === "save") save(collect(root));
    if (after) after();
  }

  function cookiesUrl() {
    var link = document.querySelector('link[rel="consent-policy"]');
    return link ? link.getAttribute("href") : "cookies.html";
  }

  function showBanner() {
    if (document.querySelector(".consent-banner")) return;
    var b = document.createElement("section");
    b.className = "consent-banner";
    b.setAttribute("aria-labelledby", "consent-banner-title");
    b.innerHTML =
      '<div><h2 id="consent-banner-title">Vos choix en matière de cookies</h2>' +
      '<p>Ce site n\'utilise ni publicité ni pistage. Avec votre accord, il mémorise seulement vos préférences d\'affichage dans votre navigateur. ' +
      'Vous pouvez changer d\'avis à tout moment. <a href="' + esc(cookiesUrl()) + '">En savoir plus</a></p></div>' +
      '<div class="consent-actions">' +
      '<button type="button" class="btn btn-consent" data-consent-action="refuse">Tout refuser</button>' +
      '<button type="button" class="btn btn-consent" data-consent-open>Personnaliser</button>' +
      '<button type="button" class="btn btn-consent" data-consent-action="accept">Tout accepter</button>' +
      '</div>';
    b.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-consent-action]");
      if (btn) onAction(b, btn.getAttribute("data-consent-action"));
    });
    document.body.insertBefore(b, document.body.firstChild);
  }

  function hideBanner() {
    var b = document.querySelector(".consent-banner");
    if (b) b.remove();
  }

  function openModal(opener) {
    closeModal(true);
    lastFocus = opener || document.activeElement;
    var data = read();
    var m = document.createElement("div");
    m.className = "consent-modal";
    m.innerHTML =
      '<div class="consent-panel" role="dialog" aria-modal="true" aria-labelledby="consent-modal-title" aria-describedby="consent-modal-desc">' +
      '<h2 id="consent-modal-title">Gérer mes préférences</h2>' +
      '<p id="consent-modal-desc">Choisissez les traceurs que vous autorisez. Vous pouvez modifier ces choix à tout moment depuis le lien « Gérer les cookies » en bas de chaque page. ' +
      '<a href="' + esc(cookiesUrl()) + '">Politique cookies</a></p>' +
      '<ul class="consent-list">' + itemsHtml("cm", data ? data.choices : null) + '</ul>' +
      actionsHtml() +
      '</div>';
    m.addEventListener("click", function (e) {
      if (e.target === m) { closeModal(); return; }
      var btn = e.target.closest("[data-consent-action]");
      if (btn) onAction(m, btn.getAttribute("data-consent-action"), closeModal);
    });
    m.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { e.preventDefault(); closeModal(); }
      if (e.key !== "Tab") return;
      var f = m.querySelectorAll("a[href], button:not([disabled]), input:not([disabled])");
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    document.body.appendChild(m);
    document.body.style.overflow = "hidden";
    var firstInput = m.querySelector("input:not([disabled])") || m.querySelector("button");
    firstInput.focus();
  }

  function closeModal(silent) {
    var m = document.querySelector(".consent-modal");
    if (!m) return;
    m.remove();
    document.body.style.overflow = "";
    if (!silent && lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }

  /* Gestionnaire integre a la page cookies.html */
  function renderInline() {
    document.querySelectorAll("[data-consent-inline]").forEach(function (box) {
      var data = read();
      if (!box.dataset.ready) {
        box.dataset.ready = "1";
        box.innerHTML = '<ul class="consent-list"></ul><p class="consent-status" aria-live="polite"></p>' + actionsHtml();
        box.addEventListener("click", function (e) {
          var btn = e.target.closest("[data-consent-action]");
          if (btn) onAction(box, btn.getAttribute("data-consent-action"));
        });
      }
      box.querySelector(".consent-list").innerHTML = itemsHtml("ci", data ? data.choices : null);
      var status = box.querySelector(".consent-status");
      if (!data) {
        status.textContent = "Aucun choix enregistré : aucun traceur non essentiel n'est actif.";
      } else {
        var on = categories().filter(function (c) { return data.choices[c.id]; }).map(function (c) { return c.label; });
        var when = new Date(data.date).toLocaleString("fr-FR", { dateStyle: "long", timeStyle: "short" });
        status.textContent = "Choix enregistré le " + when + " : " +
          (on.length ? "autorisé(s) : " + on.join(", ") + "." : "tous les traceurs non essentiels sont refusés.");
      }
    });
  }

  function render() {
    if (read()) hideBanner(); else showBanner();
    renderInline();
  }

  /* --------------------------------------------------------- Demarrage */
  document.addEventListener("click", function (e) {
    var opener = e.target.closest("[data-consent-open]");
    if (opener) { e.preventDefault(); openModal(opener); }
  });

  window.CatConsent = {
    allowed: allowed,
    get: read,
    open: function () { openModal(); },
    onChange: function (fn) { listeners.push(fn); }
  };

  function start() {
    var data = read();
    if (!data) CATEGORIES.forEach(purge);   // choix absent ou expire : rien de non essentiel ne subsiste
    else CATEGORIES.forEach(function (c) { if (data.choices[c.id]) enableScripts(c.id); else purge(c); });
    render();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
