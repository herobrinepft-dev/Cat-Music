/* =====================================================================
   Cat Music — actualites du site
   ---------------------------------------------------------------------
   Pour publier une actualite : ajoutez un objet EN HAUT de la liste.
     id       identifiant unique (sert d'ancre : actualites.html#<id>)
     date     AAAA-MM-JJ
     category "Version", "Fonctionnalité", "Android", "Windows" ou "Guide"
     icon     identifiant d'une icone du site (i-cat, i-mic, i-fx...)
     c1, c2   couleurs du degrade de la vignette
     excerpt  resume affiche sur les cartes
     content  texte complet (HTML simple : p, h3, ul/li, code, a)
   Les donnees sont dans un fichier .js (et non .json) pour que le site
   fonctionne aussi ouvert directement depuis le disque (file://).
   ===================================================================== */
window.CATMUSIC_NEWS = [
  {
    id: "installateur-windows",
    date: "2026-12-09",
    category: "Windows",
    icon: "i-windows",
    c1: "#36c6ff", c2: "#7c5cff",
    title: "Cat Music s'installe désormais en un clic sur Windows",
    excerpt: "Un vrai installateur, un exécutable autonome et une désinstallation propre : Cat Music devient une application Windows à part entière.",
    content: `
      <p>Installer Cat Music sur un PC n'a jamais été aussi simple. La version Windows est maintenant distribuée sous la forme d'un installateur classique, en français et en anglais.</p>
      <h3>Ce que fait l'installateur</h3>
      <ul>
        <li>Installe Cat Music dans <code>Program Files</code>, ou pour votre seul compte si vous préférez.</li>
        <li>Crée une entrée dans le menu Démarrer et, si vous le souhaitez, un raccourci sur le bureau.</li>
        <li>Vérifie la présence de Microsoft Edge WebView2 et l'installe si nécessaire.</li>
        <li>Ajoute un désinstalleur qui vous demande si vous voulez conserver vos playlists.</li>
      </ul>
      <h3>Un seul fichier, rien d'autre</h3>
      <p>L'application tient dans un unique fichier <code>CatMusic.exe</code> : plus de dossier annexe à côté. FFmpeg, nécessaire aux téléchargements, est intégré et préparé automatiquement au premier lancement.</p>
      <p>Vous préférez ne rien installer ? La version portable se lance directement, depuis une clé USB par exemple.</p>`
  },
  {
    id: "android-nouvelle-interface",
    date: "2026-12-08",
    category: "Android",
    icon: "i-android",
    c1: "#2fd98b", c2: "#36c6ff",
    title: "L'application Android fait peau neuve",
    excerpt: "Barre d'onglets, mini-lecteur flottant, gestes et feuilles d'options : l'interface mobile a été entièrement repensée pour le tactile.",
    content: `
      <p>La version Android de Cat Music adopte une interface pensée dès le départ pour les smartphones.</p>
      <h3>Les nouveautés</h3>
      <ul>
        <li>Affichage bord à bord : l'application profite de tout l'écran, encoche comprise.</li>
        <li>Une barre d'onglets en bas de l'écran pour passer de l'accueil à la recherche ou à la bibliothèque.</li>
        <li>Un mini-lecteur flottant avec sa barre de progression, toujours à portée de pouce.</li>
        <li>Les menus s'ouvrent en feuilles depuis le bas de l'écran.</li>
        <li>Balayez le lecteur vers le bas pour le fermer, ou le menu latéral vers la gauche.</li>
        <li>Un léger retour haptique accompagne les actions importantes.</li>
      </ul>
      <p>Le clavier ne masque plus les champs de saisie et les pochettes s'affichent sans bandes noires.</p>`
  },
  {
    id: "import-spotify",
    date: "2026-12-04",
    category: "Fonctionnalité",
    icon: "i-plug",
    c1: "#1ed760", c2: "#2fd98b",
    title: "Importez vos playlists Spotify",
    excerpt: "Collez un lien de playlist, d'album ou de titres likés : Cat Music retrouve chaque morceau et garde la playlist à jour.",
    content: `
      <p>Changer de lecteur ne veut plus dire recommencer vos playlists à zéro.</p>
      <h3>Comment ça marche</h3>
      <ul>
        <li>Copiez le lien d'une playlist ou d'un album Spotify et collez-le dans Cat Music.</li>
        <li>Chaque titre est recherché puis associé au meilleur résultat. Les correspondances sont mémorisées.</li>
        <li>Les titres introuvables sont listés : vous savez exactement ce qui manque.</li>
        <li>Un bouton permet de resynchroniser la playlist quand elle change sur Spotify.</li>
      </ul>
      <p>Pour importer vos titres likés ou vos playlists privées, connectez votre compte depuis les réglages.</p>`
  },
  {
    id: "paroles-animees",
    date: "2026-11-27",
    category: "Fonctionnalité",
    icon: "i-mic",
    c1: "#7c5cff", c2: "#ff5c8a",
    title: "Des paroles synchronisées plus vivantes",
    excerpt: "Remplissage progressif, transitions douces et saut direct vers une ligne : les paroles suivent la musique au plus près.",
    content: `
      <p>L'affichage des paroles synchronisées a été retravaillé pour être plus agréable à suivre.</p>
      <ul>
        <li>La ligne en cours se remplit progressivement, au rythme du chant.</li>
        <li>Les lignes passées s'estompent doucement et la vue se recentre automatiquement.</li>
        <li>Touchez ou cliquez sur une ligne pour reprendre la lecture à cet endroit.</li>
      </ul>
      <p>Les paroles proviennent de <a href="https://lrclib.net" rel="noopener">LRCLIB</a>, une base ouverte et collaborative. Quand aucune version synchronisée n'existe, les paroles simples s'affichent.</p>`
  },
  {
    id: "guide-effets-audio",
    date: "2026-11-20",
    category: "Guide",
    icon: "i-sliders",
    c1: "#ff8a3d", c2: "#ff3d6e",
    title: "Guide : tirer le meilleur des effets audio",
    excerpt: "Égaliseur, son 8D, Slowed + Reverb... Nos conseils pour régler Cat Music selon votre casque et vos goûts.",
    content: `
      <p>Cat Music propose 12 effets audio et un égaliseur 10 bandes. Voici quelques réglages pour bien démarrer.</p>
      <h3>Avec un casque</h3>
      <ul>
        <li>Essayez le <b>son 8D</b> : la musique tourne autour de vous. Effet garanti au casque.</li>
        <li>Le <b>Virtualizer</b> élargit la scène sonore sans trop colorer le son.</li>
      </ul>
      <h3>Avec de petites enceintes</h3>
      <ul>
        <li>Le préréglage <b>Bass Boost</b> compense le manque de graves.</li>
        <li>Le <b>Vocal Boost</b> rend les voix plus présentes dans les podcasts et les chansons.</li>
      </ul>
      <h3>Pour changer d'ambiance</h3>
      <ul>
        <li><b>Nightcore</b> accélère et fait monter le morceau dans les aigus.</li>
        <li><b>Slowed + Reverb</b> ralentit le titre et l'enveloppe d'écho, idéal le soir.</li>
      </ul>
      <p>Les effets se combinent librement : n'hésitez pas à expérimenter, un bouton remet tout à zéro.</p>`
  },
  {
    id: "cat-music-1-0",
    date: "2026-11-12",
    category: "Version",
    icon: "i-cat",
    c1: "#7c5cff", c2: "#36c6ff",
    title: "Cat Music 1.0 : bienvenue !",
    excerpt: "La première version de Cat Music est là : un lecteur de musique gratuit, sans publicité, qui respecte vos données.",
    content: `
      <p>Cat Music est né d'une idée simple : un lecteur de musique beau, rapide et gratuit, sans publicité ni compte obligatoire.</p>
      <h3>Au programme de la 1.0</h3>
      <ul>
        <li>Recherche instantanée et lecture en un clic.</li>
        <li>Playlists, favoris, file d'attente et historique.</li>
        <li>Paroles synchronisées.</li>
        <li>Égaliseur 10 bandes et 12 effets audio.</li>
        <li>Mode Vidéo pour les clips.</li>
        <li>Téléchargement pour une écoute hors-ligne.</li>
        <li>Six thèmes de couleur.</li>
      </ul>
      <p>Toutes vos données restent sur votre appareil. Bonne écoute !</p>`
  }
];
