/* =====================================================================
   Cat Music — site officiel : comportements
   Sans dependance, compatible navigateurs recents. Chaque bloc ne
   s'active que si les elements qu'il cible existent dans la page.
   ===================================================================== */
(function () {
  "use strict";

  /* ------------------------------------------------------ Configuration
     Liens de telechargement : a mettre a jour a chaque nouvelle version. */
  var VERSION = "1.0.0";
  var REPO = "https://github.com/herobrinepft-dev/Cat-Music";
  // true une fois une Release GitHub publiee avec ces fichiers (tag vX.Y.Z) :
  // les boutons telechargent alors directement le fichier. Tant que c'est
  // false, ils menent a la page de la derniere version (jamais d'erreur 404).
  var DIRECT_DOWNLOADS = false;
  var DOWNLOAD = REPO + "/releases/latest/download/";
  var LATEST = REPO + "/releases/latest";
  var ASSETS = {
    windowsSetup: DIRECT_DOWNLOADS ? DOWNLOAD + "CatMusic-Setup.exe" : LATEST,
    windowsPortable: DIRECT_DOWNLOADS ? DOWNLOAD + "CatMusic.exe" : LATEST,
    android: DIRECT_DOWNLOADS ? DOWNLOAD + "CatMusic-" + VERSION + ".apk" : LATEST,
    releases: REPO + "/releases",
    repo: REPO,
    issues: REPO + "/issues"
  };

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var html = document.documentElement;

  /* ------------------------------------------------------ Liens & annee */
  $$("[data-asset]").forEach(function (a) {
    var url = ASSETS[a.getAttribute("data-asset")];
    if (!url) return;
    a.href = url;
    if (/^https?:/.test(url)) a.rel = "noopener";
  });
  $$("[data-version]").forEach(function (el) { el.textContent = "Version " + VERSION; });
  $$("[data-year]").forEach(function (el) { el.textContent = new Date().getFullYear(); });

  /* -------------------------------------------- Systeme du visiteur */
  (function detectPlatform() {
    var ua = navigator.userAgent || "";
    var os = /Android/i.test(ua) ? "android"
           : /Windows/i.test(ua) ? "windows"
           : /iPhone|iPad|iPod/i.test(ua) ? "ios"
           : /Mac|Linux|X11/i.test(ua) ? "source" : "";
    var card = os && $('[data-platform="' + (os === "ios" ? "none" : os) + '"]');
    if (card) {
      card.classList.add("recommended");
      var badge = $(".badge-reco", card);
      if (badge) badge.hidden = false;
    }
    var primary = $("[data-download-primary]");
    if (!primary) return;
    var label = $("[data-download-label]", primary), sub = $("[data-download-sub]", primary);
    if (os === "windows") {
      label.textContent = "Télécharger pour Windows";
      sub.textContent = "Windows 10 et 11 · gratuit";
    } else if (os === "android") {
      label.textContent = "Télécharger pour Android";
      sub.textContent = "Android 8.0+ · gratuit";
    }
  })();

  /* -------------------------- En-tete, progression, retour en haut */
  var header = $(".site-header");
  var progress = $(".scroll-progress");
  var toTop = $(".to-top");
  var ticking = false;

  function onScroll() {
    ticking = false;
    var y = window.scrollY;
    var max = document.documentElement.scrollHeight - window.innerHeight;
    if (header) header.classList.toggle("scrolled", y > 12);
    if (progress) progress.style.setProperty("--progress", max > 0 ? Math.min(1, y / max) : 0);
    if (toTop) toTop.classList.toggle("show", y > window.innerHeight * 1.2);
  }
  window.addEventListener("scroll", function () {
    if (!ticking) { ticking = true; requestAnimationFrame(onScroll); }
  }, { passive: true });
  onScroll();

  if (toTop) toTop.addEventListener("click", function () {
    window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
  });

  /* ------------------------------------------------ Menu mobile */
  var toggle = $(".nav-toggle");
  function setNav(open) {
    html.classList.toggle("nav-open", open);
    if (toggle) {
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", open ? "Fermer le menu" : "Ouvrir le menu");
    }
  }
  if (toggle) {
    toggle.addEventListener("click", function () { setNav(!html.classList.contains("nav-open")); });
    $$(".nav-links a").forEach(function (a) { a.addEventListener("click", function () { setNav(false); }); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") setNav(false); });
    document.addEventListener("click", function (e) {
      if (html.classList.contains("nav-open") && !e.target.closest(".nav")) setNav(false);
    });
    window.matchMedia("(min-width: 901px)").addEventListener("change", function (m) { if (m.matches) setNav(false); });
  }

  /* --------------------------------- Lien actif selon la section */
  var spyLinks = $$('.nav-links a[href^="#"]:not([data-nav-cta])');
  if (spyLinks.length && "IntersectionObserver" in window) {
    var byId = {};
    spyLinks.forEach(function (a) {
      var section = document.getElementById(a.getAttribute("href").slice(1));
      if (section) byId[section.id] = a;
    });
    var spy = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        spyLinks.forEach(function (a) { a.classList.remove("active"); a.removeAttribute("aria-current"); });
        var link = byId[entry.target.id];
        if (link) { link.classList.add("active"); link.setAttribute("aria-current", "true"); }
      });
    }, { rootMargin: "-45% 0px -50% 0px" });
    Object.keys(byId).forEach(function (id) { spy.observe(document.getElementById(id)); });
  }

  /* --------------------------------------- Apparitions au defilement */
  function revealAll(root) {
    var items = $$(".reveal:not(.in), [data-showcase]:not(.in)", root);
    if (!("IntersectionObserver" in window) || reduceMotion) {
      items.forEach(function (el) { el.classList.add("in"); });
      return;
    }
    items.forEach(function (el) { revealer.observe(el); });
  }
  var revealer = "IntersectionObserver" in window ? new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      entry.target.classList.add("in");
      revealer.unobserve(entry.target);
    });
  }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 }) : null;

  /* ----------------------------------------------- Compteurs */
  var counters = $$("[data-count]");
  if (counters.length && "IntersectionObserver" in window && !reduceMotion) {
    var countObs = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        countObs.unobserve(entry.target);
        var el = entry.target, end = +el.getAttribute("data-count"), suffix = el.getAttribute("data-suffix") || "";
        if (!end) return;
        var start = performance.now(), dur = 1400;
        (function step(now) {
          var t = Math.min(1, (now - start) / dur);
          el.textContent = Math.round(end * (1 - Math.pow(1 - t, 4))) + suffix;
          if (t < 1) requestAnimationFrame(step);
        })(start);
      });
    }, { threshold: 0.6 });
    counters.forEach(function (el) {
      el.textContent = "0" + (el.getAttribute("data-suffix") || "");
      countObs.observe(el);
    });
  }

  /* ---------------------------------------- Selecteur de themes */
  // Le theme n'est memorise qu'avec le consentement « preferences » (voir consent.js) ;
  // sans accord, il s'applique seulement pendant la visite.
  var THEME_KEY = "catmusic-site-theme";
  var swatches = $$("[data-theme-choice]");
  var themeNote = $("[data-theme-note]");
  function canRemember() { return !!(window.CatConsent && window.CatConsent.allowed("preferences")); }
  function persistTheme() {
    var name = html.dataset.theme || "";
    try {
      if (name && canRemember()) localStorage.setItem(THEME_KEY, name);
      else localStorage.removeItem(THEME_KEY);
    } catch (e) { /* stockage indisponible */ }
    if (themeNote) themeNote.hidden = canRemember();
  }
  function applyTheme(name) {
    if (name) html.dataset.theme = name; else delete html.dataset.theme;
    swatches.forEach(function (s) { s.setAttribute("aria-pressed", String(s.getAttribute("data-theme-choice") === (name || ""))); });
    persistTheme();
  }
  if (swatches.length) {
    applyTheme(html.dataset.theme || "");
    swatches.forEach(function (s) {
      s.addEventListener("click", function () { applyTheme(s.getAttribute("data-theme-choice")); });
    });
  }
  document.addEventListener("catconsent:change", persistTheme);

  /* ------------------------------ Halo qui suit la souris (cartes) */
  if (window.matchMedia("(hover: hover)").matches) {
    $$(".feature").forEach(function (card) {
      card.addEventListener("pointermove", function (e) {
        var r = card.getBoundingClientRect();
        card.style.setProperty("--mx", (e.clientX - r.left) + "px");
        card.style.setProperty("--my", (e.clientY - r.top) + "px");
      });
    });
  }

  /* ------------------------------------------- Barres d'effets */
  $$("[data-fx-viz]").forEach(function (box) {
    var bars = 22;
    for (var i = 0; i < bars; i++) {
      var b = document.createElement("i");
      var curve = 35 + 55 * Math.abs(Math.sin(i * 0.55 + 0.6));
      b.style.setProperty("--h", Math.round(curve));
      b.style.setProperty("--d", (i * 0.17 % 1.6).toFixed(2));
      box.appendChild(b);
    }
  });

  /* --------------------------------------------- Demo de paroles */
  $$("[data-lyrics-demo]").forEach(function (demo) {
    var lines = $$("li", demo), list = $("ol", demo), clock = $("[data-lyrics-time]", demo);
    var LINE_MS = 2600, current = -1, startAt = 0, running = false, raf = 0;

    function show(index, fill) {
      if (index !== current) {
        current = index;
        lines.forEach(function (li, i) {
          li.classList.toggle("active", i === index);
          li.classList.toggle("past", i < index);
        });
        var target = lines[index];
        var offset = Math.max(0, target.offsetTop - lines[0].offsetTop - target.offsetHeight - 10);
        list.style.transform = "translateY(" + -offset + "px)";
      }
      lines[index].style.setProperty("--fill", fill.toFixed(1) + "%");
    }
    function frame(now) {
      if (!running) return;
      var elapsed = (now - startAt) % (LINE_MS * lines.length);
      var index = Math.floor(elapsed / LINE_MS);
      show(index, Math.min(100, ((elapsed % LINE_MS) / (LINE_MS * 0.85)) * 100));
      if (clock) {
        var s = Math.floor(elapsed / 1000) + 32;
        clock.textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
      }
      raf = requestAnimationFrame(frame);
    }
    if (reduceMotion || !("IntersectionObserver" in window)) { show(1, 100); return; }
    new IntersectionObserver(function (entries) {
      var visible = entries[0].isIntersecting;
      if (visible && !running) { running = true; startAt = performance.now() - Math.max(0, current) * LINE_MS; raf = requestAnimationFrame(frame); }
      if (!visible && running) { running = false; cancelAnimationFrame(raf); }
    }).observe(demo);
    // un clic sur une ligne y saute, comme dans l'application
    lines.forEach(function (li, i) {
      li.style.cursor = "pointer";
      li.addEventListener("click", function () { startAt = performance.now() - i * LINE_MS; });
    });
  });

  /* --------------------------------------------- Galerie a onglets */
  var tabs = $$('.gallery-tab[role="tab"]');
  function selectTab(tab, focus) {
    tabs.forEach(function (t) {
      var on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      var panel = document.getElementById(t.getAttribute("aria-controls"));
      if (panel) panel.hidden = !on;
    });
    if (focus) tab.focus();
  }
  tabs.forEach(function (tab, i) {
    tab.addEventListener("click", function () { selectTab(tab); });
    tab.addEventListener("keydown", function (e) {
      var next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      selectTab(tabs[(next + tabs.length) % tabs.length], true);
    });
  });

  /* ----------------------------------------------- Visionneuse */
  var lastFocus = null;
  function closeLightbox() {
    var box = $(".lightbox");
    if (!box) return;
    box.remove();
    document.body.style.overflow = "";
    if (lastFocus) lastFocus.focus();
  }
  function openLightbox(img, opener) {
    lastFocus = opener;
    var box = document.createElement("div");
    box.className = "lightbox";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", img.alt);
    box.innerHTML = '<button class="lightbox-close" type="button" aria-label="Fermer"><svg class="icon"><use href="#i-close"/></svg></button>' +
      '<img alt=""><p class="lightbox-caption"></p>';
    $("img", box).src = img.currentSrc || img.src;
    $("img", box).alt = img.alt;
    $(".lightbox-caption", box).textContent = img.alt;
    box.addEventListener("click", function (e) { if (e.target === box || e.target.closest(".lightbox-close")) closeLightbox(); });
    document.body.appendChild(box);
    document.body.style.overflow = "hidden";
    $(".lightbox-close", box).focus();
  }
  $$("[data-zoom]").forEach(function (btn) {
    btn.addEventListener("click", function () { openLightbox($("img", btn), btn); });
  });
  document.addEventListener("keydown", function (e) {
    var box = $(".lightbox");
    if (!box) return;
    if (e.key === "Escape") closeLightbox();
    if (e.key === "Tab") { e.preventDefault(); $(".lightbox-close", box).focus(); }
  });

  /* ------------------------------------------------- Actualites */
  var NEWS = (window.CATMUSIC_NEWS || []).slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; });
  var dateFmt = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric" });

  function esc(text) {
    return String(text).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function formatDate(iso) {
    var p = iso.split("-");
    return dateFmt.format(new Date(+p[0], +p[1] - 1, +p[2]));
  }
  function icon(id) { return '<svg class="icon" aria-hidden="true"><use href="#' + esc(id) + '"/></svg>'; }
  function colors(item) { return "--c1:" + esc(item.c1) + ";--c2:" + esc(item.c2); }

  function card(item, i) {
    return '<article class="news-card card reveal" style="--i:' + i + '">' +
      '<div class="news-cover" style="' + colors(item) + '">' + icon(item.icon) + '</div>' +
      '<div class="news-body">' +
        '<div class="news-meta"><span class="tag accent">' + esc(item.category) + '</span>' +
          '<time datetime="' + esc(item.date) + '">' + formatDate(item.date) + '</time></div>' +
        '<h3><a href="actualites.html#' + esc(item.id) + '">' + esc(item.title) + '</a></h3>' +
        '<p>' + esc(item.excerpt) + '</p>' +
        '<span class="news-more" aria-hidden="true">Lire la suite ' + icon("i-arrow") + '</span>' +
      '</div></article>';
  }

  var latest = $("[data-news-latest]");
  if (latest) {
    latest.innerHTML = NEWS.slice(0, +latest.getAttribute("data-news-latest") || 3).map(card).join("");
  }

  var articles = $("[data-news-articles]");
  if (articles) {
    var filterBox = $("[data-news-filters]");
    var search = $("[data-news-search]");
    var count = $("[data-news-count]");
    var empty = $("[data-news-empty]");
    var active = "";

    var categories = NEWS.reduce(function (list, n) { if (list.indexOf(n.category) < 0) list.push(n.category); return list; }, []);
    filterBox.innerHTML = ['<button class="filter" type="button" data-cat="" aria-pressed="true">Tout</button>']
      .concat(categories.map(function (c) { return '<button class="filter" type="button" data-cat="' + esc(c) + '" aria-pressed="false">' + esc(c) + '</button>'; }))
      .join("");

    articles.innerHTML = NEWS.map(function (item) {
      return '<article class="article card reveal" id="' + esc(item.id) + '" data-cat="' + esc(item.category) + '">' +
        '<header class="article-head">' +
          '<div class="article-icon" style="' + colors(item) + '">' + icon(item.icon) + '</div>' +
          '<div><div class="news-meta"><span class="tag accent">' + esc(item.category) + '</span>' +
            '<time datetime="' + esc(item.date) + '">' + formatDate(item.date) + '</time>' +
            '<a class="muted" href="#' + esc(item.id) + '" aria-label="Lien direct vers cet article">#</a></div>' +
          '<h2>' + esc(item.title) + '</h2></div>' +
        '</header>' +
        '<div class="article-content">' + item.content + '</div>' +
      '</article>';
    }).join("");

    var normalize = function (s) { return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, ""); };
    var texts = $$(".article", articles).map(function (el) { return normalize(el.textContent); });

    function apply() {
      var q = normalize(search.value.trim());
      var shown = 0;
      $$(".article", articles).forEach(function (el, i) {
        var ok = (!active || el.getAttribute("data-cat") === active) && (!q || texts[i].indexOf(q) >= 0);
        el.hidden = !ok;
        if (ok) shown++;
      });
      empty.hidden = shown > 0;
      count.textContent = shown + (shown > 1 ? " articles" : " article");
    }
    filterBox.addEventListener("click", function (e) {
      var btn = e.target.closest(".filter");
      if (!btn) return;
      active = btn.getAttribute("data-cat");
      $$(".filter", filterBox).forEach(function (b) { b.setAttribute("aria-pressed", String(b === btn)); });
      apply();
    });
    search.addEventListener("input", apply);
    apply();

    // ouverture via un lien direct (actualites.html#id) : aller a l'article une fois genere
    if (location.hash.length > 1) {
      var target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
      if (target) {
        target.classList.add("in");
        requestAnimationFrame(function () { target.scrollIntoView({ block: "start" }); });
      }
    }
  }

  revealAll();
})();
