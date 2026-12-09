# 🐾 Cat Music

**Lecteur de musique moderne** — logique en Python, interface en HTML/CSS/JavaScript,
le tout réuni dans une fenêtre native grâce à **pywebview**.

Recherche et lecture en streaming via **yt-dlp**, traitement audio avec **FFmpeg**,
paroles synchronisées depuis **LRCLIB**, et sauvegarde complète en **SQLite**.

---

## Sommaire

1. [Fonctionnalités](#fonctionnalités)
2. [Arborescence du projet](#arborescence-du-projet)
3. [Installation](#installation)
4. [Installer et configurer FFmpeg](#installer-et-configurer-ffmpeg)
5. [Utilisation](#utilisation)
6. [Écran de lecture](#écran-de-lecture)
7. [Mode Vidéo](#mode-vidéo)
8. [Effets audio](#effets-audio)
9. [Connexion Spotify](#connexion-spotify)
10. [Version Android](#version-android)
11. [Installateur Windows](#installateur-windows)
12. [Raccourcis clavier](#raccourcis-clavier)
13. [Architecture technique](#architecture-technique)
14. [Où sont stockées mes données ?](#où-sont-stockées-mes-données-)
15. [Dépannage](#dépannage)
16. [Notes et limites](#notes-et-limites)

---

## Fonctionnalités

### 🎵 Lecteur
- Lecture, pause, reprise, arrêt, piste précédente / suivante.
- Barre de progression interactive (clic et glissement, seek instantané).
- Réglage du volume, coupure du son.
- Lecture aléatoire et répétition (désactivée / un morceau / toute la file).
- File d'attente complète : réorganisation par glisser-déposer, « Lire ensuite »,
  retrait d'un titre, enregistrement de la file en playlist.
- Lecture en arrière-plan : la musique continue pendant que vous naviguez dans l'application.
- Reprise automatique sur erreur et passage au titre suivant si une source est indisponible.
- **Préchargement** du flux suivant pendant la lecture : l'enchaînement est instantané.

### 🎤 Paroles synchronisées (LRCLIB)
- Paroles affichées ligne par ligne, **mise en évidence de la ligne chantée**.
- Défilement automatique, suspendu si vous faites défiler vous-même.
- Clic sur une ligne pour se déplacer à cet instant du morceau.
- Repli sur les paroles non synchronisées quand aucune version synchronisée n'existe.
- **Recherche manuelle** pour choisir une autre version des paroles.
- Mise en cache locale : les paroles déjà consultées s'affichent instantanément.

### 📚 Bibliothèque et organisation
- Playlists : création, renommage, description, réorganisation, suppression.
- Favoris, historique d'écoute, titres les plus écoutés, artistes les plus écoutés.
- Recherche de titres et d'artistes.
- Import de fichiers audio locaux (fichier par fichier ou dossier entier, récursif),
  avec lecture des tags (titre, artiste, album, durée, pochette intégrée).
- Import depuis une URL (piste seule ou playlist complète).
- Téléchargement hors connexion avec conversion, métadonnées et pochette intégrées.
- Glisser-déposer de fichiers audio directement dans la fenêtre.

### 🌙 Écran de lecture
- Interface principale du lecteur : grande pochette carrée à gauche, titre et
  interprète en dessous, commandes épurées, progression et volume.
- Paroles synchronisées en grand à droite : ligne chantée en blanc, les autres en
  gris avec une transparence qui s'accentue avec la distance.
- Défilement automatique et fluide, clic sur une ligne pour s'y déplacer.
- Fond noir et bleu nuit nourri par la pochette floutée, transitions discrètes.

### 🎬 Mode Vidéo
- Rubrique « Vidéos » : recherche de clips par titre, artiste ou mots-clés.
- Lecture **dans l'application**, sans navigateur externe, avec lecteur intégré :
  lecture/pause, déplacement, volume, plein écran et file d'attente.
- Miniature, titre, artiste et durée de chaque clip, dans une grille animée.
- Clips favoris, historique et section « Revus récemment ».
- Bascule Musique / Vidéo d'un clic dans la barre du haut.
- La musique se met en pause pendant un clip, et inversement : jamais deux sons.

### 🎛️ Effets audio
- **12 effets** appliqués **en temps réel pendant la lecture**, sans toucher aux fichiers :
  Égaliseur 10 bandes, Bass Boost, Treble Boost, Vocal Boost, 8D Audio, 3D Audio,
  Virtualizer, Reverb, Echo, Nightcore, Slowed + Reverb et Mono.
- Page dédiée « Effets audio » : interrupteur et curseurs d'intensité par effet.
- **6 préréglages** : Normal, Bass Boost, 8D, Spatial, Nightcore, Slowed + Reverb.
- Effets cumulables, bouton « Tout réinitialiser », réglages conservés d'une session à l'autre.
- L'effet 8D **déplace réellement le son** entre les canaux (panoramique continu),
  ce n'est pas une variation de volume.
- Export facultatif d'un fichier avec les effets gravés par FFmpeg (l'original est conservé).

### 🎨 Interface
- **Fenêtre sans bordure** : la barre de titre Windows est remplacée par une barre
  dessinée en HTML/CSS, avec ses boutons réduire, agrandir/restaurer et fermer,
  et le déplacement de la fenêtre par glissement.
- Barre latérale, page d'accueil, barre de lecture fixe, panneau latéral paroles / file.
- **6 thèmes** : Minuit, Nébuleuse, Forêt, Braise, Océan et Papier (clair).
- Animations fluides, états de chargement (squelettes), notifications discrètes.
- Menus contextuels (clic droit) sur les pistes et les playlists.
- Mise en page adaptative pour les fenêtres étroites.
- Respect de la préférence système « animations réduites ».

---

## Arborescence du projet

```
Cat Music/
├── main.py                 Point d'entrée (lancement, --check, --debug)
├── requirements.txt        Dépendances Python
├── README.md               Ce guide
│
├── catmusic/               Cœur applicatif (Python)
│   ├── __init__.py         Version et nom de l'application
│   ├── config.py           Chemins, constantes, détection de FFmpeg
│   ├── utils.py            Journalisation, erreurs, formatage, helpers
│   ├── database.py         SQLite : pistes, playlists, favoris, historique…
│   ├── sources.py          yt-dlp : recherche, métadonnées, flux, téléchargement
│   ├── lyrics.py           Client LRCLIB + analyse du format LRC
│   ├── player.py           File d'attente, aléatoire, répétition
│   ├── video.py            Mode Vidéo : recherche de clips, flux, file d'attente
│   ├── effects.py          Catalogue des effets + traduction en filtres FFmpeg
│   ├── spotify.py          Spotify : connexion OAuth, playlists, correspondance YouTube
│   ├── server.py           Serveur HTTP local (interface, proxy audio, pochettes)
│   ├── api.py              Pont exposé au JavaScript (window.pywebview.api)
│   └── app.py              Assemblage : serveur + fenêtre pywebview
│
├── android/                Application Android (Kotlin, Gradle)
│   ├── app/src/main/java/…  Portage de catmusic/ : API, serveur local, base, sources…
│   └── app/src/main/assets/android/
│       ├── bridge.js       Remplace window.pywebview par le pont Kotlin
│       └── android.css     Mise en page téléphone (tiroir, onglets, mini lecteur)
│
├── packaging/windows/      Installateur Windows
│   ├── build.py            Construction complète (PyInstaller + FFmpeg + Inno Setup)
│   ├── catmusic.spec       Recette PyInstaller (CatMusic.exe)
│   ├── catmusic.iss        Script Inno Setup (installation, raccourcis, désinstallation)
│   ├── catmusic.ico        Icône de l'application
│   └── version_info.txt    Informations de version de l'exe
│
├── .github/workflows/
│   ├── android.yml         Compilation automatique de l'APK (GitHub Actions)
│   └── windows.yml         Construction automatique de l'installateur Windows
│
└── web/                    Interface (HTML / CSS / JS, sans build)
    ├── index.html          Structure et icônes SVG
    ├── mock.html           Aperçu de l'interface avec données fictives (facultatif)
    ├── css/
    │   ├── themes.css      Jetons de design et thèmes
    │   ├── style.css       Mise en page et composants
    │   ├── nowplaying.css  Écran de lecture immersif
    │   └── video.css       Mode Vidéo : grille de clips et lecteur
    └── js/
        ├── api.js          Pont vers Python (promesses, gestion d'erreurs)
        ├── ui.js           Utilitaires : DOM, toasts, modales, listes, cartes
        ├── player.js       Moteur de lecture (élément <audio>)
        ├── effects.js      Moteur d'effets temps réel (Web Audio API)
        ├── lyrics.js       Paroles synchronisées
        ├── views.js        Vues : accueil, recherche, bibliothèque, playlists…
        ├── spotify.js      Rubrique Spotify : connexion, import, synchronisation
        ├── nowplaying.js   Écran de lecture (reflet du lecteur, aucune logique)
        ├── video.js        Mode Vidéo : grille, lecteur de clips, file d'attente
        └── app.js          Navigation, raccourcis, file d'attente, import
```

---

## Installation

### Prérequis

| Composant | Version | Remarque |
|---|---|---|
| Python | 3.9 ou supérieur (3.13 recommandé) | [python.org](https://www.python.org/downloads/) |
| FFmpeg | version récente | voir la section dédiée ci-dessous |
| WebView2 | Windows uniquement | préinstallé sur Windows 10/11 à jour |

### 1. Récupérer le projet

Placez-vous dans le dossier du projet :

```bash
cd "Cat Music"
```

### 2. Créer un environnement virtuel (recommandé)

**Windows (PowerShell)**
```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
```

> Si PowerShell refuse le script :
> `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned`

**macOS / Linux**
```bash
python3 -m venv .venv
source .venv/bin/activate
```

### 3. Installer les dépendances

```bash
pip install -r requirements.txt
```

### 4. Vérifier l'environnement

```bash
python main.py --check
```

Cette commande affiche la version de Python, l'état de chaque dépendance,
le chemin de FFmpeg et le dossier de données.

### 5. Lancer Cat Music

```bash
python main.py
```

Pour afficher les outils de développement et des logs détaillés :

```bash
python main.py --debug
```

### Dépendances système supplémentaires

- **Windows** : rien de plus si WebView2 est présent. Sinon, installez le
  [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).
- **macOS** : aucune dépendance supplémentaire (WebKit est intégré).
- **Linux (Debian / Ubuntu)** :
  ```bash
  sudo apt install python3-gi python3-gi-cairo gir1.2-gtk-3.0 gir1.2-webkit2-4.1
  ```

---

## Installer et configurer FFmpeg

FFmpeg n'est **pas nécessaire pour écouter en streaming**, mais il l'est pour
convertir les téléchargements, y intégrer les métadonnées et la pochette.
Cat Music fonctionne sans lui, en signalant simplement la limitation.

### Windows

**Méthode 1 — winget (la plus simple)**
```powershell
winget install Gyan.FFmpeg
```
Fermez puis rouvrez le terminal pour que le `PATH` soit rechargé.

**Méthode 2 — Chocolatey**
```powershell
choco install ffmpeg
```

**Méthode 3 — installation manuelle**
1. Téléchargez une version « full build » sur
   [gyan.dev/ffmpeg/builds](https://www.gyan.dev/ffmpeg/builds/)
   (archive `ffmpeg-release-full.7z`).
2. Décompressez-la dans `C:\ffmpeg`.
3. Vérifiez que `C:\ffmpeg\bin\ffmpeg.exe` existe.
4. Ajoutez `C:\ffmpeg\bin` à la variable d'environnement `PATH` :
   *Paramètres → Système → Informations système → Paramètres système avancés →
   Variables d'environnement → `Path` → Modifier → Nouveau*.
5. Rouvrez le terminal.

### macOS
```bash
brew install ffmpeg
```

### Linux
```bash
sudo apt install ffmpeg        # Debian / Ubuntu
sudo dnf install ffmpeg        # Fedora
sudo pacman -S ffmpeg          # Arch
```

### Vérifier l'installation

```bash
ffmpeg -version
python main.py --check
```

### Si FFmpeg n'est pas dans le PATH

Indiquez son chemin complet par une variable d'environnement :

```powershell
# Windows (PowerShell)
$env:CATMUSIC_FFMPEG = "C:\chemin\vers\ffmpeg.exe"
python main.py
```

```bash
# macOS / Linux
export CATMUSIC_FFMPEG=/chemin/vers/ffmpeg
python main.py
```

Cat Music cherche aussi automatiquement dans `./ffmpeg/bin/`,
`C:\ffmpeg\bin\` et `C:\Program Files\ffmpeg\bin\`.

---

## Utilisation

### Premiers pas
1. **Rechercher** : `Ctrl + K`, tapez un titre ou un artiste, puis cliquez sur un résultat.
2. **Importer votre musique** : bouton « Importer » en haut à droite, ou déposez
   vos fichiers directement dans la fenêtre.
3. **Créer une playlist** : `Ctrl + N`, ou le bouton `+` à côté de « Playlists ».
4. **Afficher les paroles** : touche `L`, ou l'icône micro dans la barre de lecture.
5. **Changer de thème** : *Paramètres → Apparence*.

### Ajouter des titres à une playlist
Clic droit sur une piste → *Ajouter à une playlist…*, puis choisissez une playlist
existante ou créez-en une dans la même fenêtre.
Depuis la page de résultats, le bouton « Playlist » ajoute **tous** les résultats d'un coup.

### Écouter hors connexion
Clic droit sur une piste → *Télécharger (hors connexion)*. Le fichier est converti
par FFmpeg (format réglable dans les paramètres), taggé, puis rangé dans la
bibliothèque et visible dans la section « Hors connexion ».

### Aperçu de l'interface sans lancer l'application
Le fichier `web/mock.html` affiche l'interface complète avec des données fictives.
Servez le dossier `web/` et ouvrez `mock.html` dans un navigateur :

```bash
python -m http.server 8000 --directory web
# puis ouvrez http://127.0.0.1:8000/mock.html
# variantes : .../mock.html#effects  ·  .../mock.html?fx=8d#effects
#             .../mock.html?np=1  (écran de lecture)
#             .../mock.html#videos  ·  .../mock.html?clip=1  (mode Vidéo)
```

---

## Écran de lecture

C'est l'interface principale du lecteur : une page plein cadre, fond noir et bleu
nuit, avec le lecteur à gauche et les paroles synchronisées à droite.

**L'ouvrir**
- automatiquement au premier morceau de la session (réglable dans les paramètres) ;
- en appuyant sur `N` ;
- en cliquant sur la pochette ou sur le bouton ⤢ de la barre de lecture.

`Échap` ou la croix en haut à droite la referme et rend la main à l'application.

**Ce qu'on y trouve**

| Élément | Détail |
|---|---|
| Pochette | grande vignette carrée, ombre douce ; la même image, floutée, teinte le fond |
| Titre / interprète | sous la pochette, avec les boutons favori et file d'attente |
| Progression | barre fine cliquable et glissable, temps écoulé et durée totale |
| Commandes | aléatoire, précédent, lecture/pause, suivant, répétition |
| Volume | icône de sourdine et curseur |
| Paroles | ligne chantée en blanc, les autres en gris de plus en plus transparent, défilement automatique, clic pour se déplacer |

**Rien n'est dupliqué.** L'écran ne contient aucune logique de lecture : chaque
bouton appelle la méthode déjà existante de `Player`, et les paroles proviennent
du même chargement LRCLIB que le panneau latéral — le moteur de paroles alimente
simplement deux affichages. Fermer l'écran rend la barre de lecture habituelle,
avec la file d'attente, les effets, les playlists et les favoris inchangés.

---

## Mode Vidéo

Cat Music lit aussi les clips. Ouvrez **« Vidéos »** dans la barre latérale,
appuyez sur `V`, ou utilisez la bascule **Musique / Vidéo** en haut à droite.

**Comment ça marche**
1. Cherchez un clip (titre, artiste, mots-clés) — yt-dlp interroge la source.
2. Cliquez sur une miniature : le lecteur s'ouvre **dans l'application**.
3. Clic droit sur une miniature pour l'ajouter à la file, la mettre en favori ou
   ouvrir sa page d'origine.

La musique en cours se met en pause automatiquement, et relancer la musique
coupe le clip : il n'y a jamais deux sons en même temps.

### Deux qualités, deux compromis

| | SD (par défaut) | HD (bouton `SD`/`HD`) |
|---|---|---|
| Source | format **muxé** : image et son dans un seul fichier | pistes séparées, assemblées par **FFmpeg** (`-c copy`) |
| Définition | ce que la source propose en muxé (souvent 360p) | jusqu'à 1080p |
| Déplacement | oui, requêtes Range relayées par le serveur local | non : le flux est produit en direct |
| FFmpeg requis | non | oui |

Les plateformes ne distribuent les hautes définitions qu'en flux séparés, que la
balise `<video>` ne sait pas recombiner seule. FFmpeg les remultiplexe à la volée
**sans réencoder** : le coût processeur est négligeable, mais le fichier n'existe
pas à l'avance, donc on ne peut pas s'y déplacer. Le bouton de qualité laisse le
choix ; sans FFmpeg, il est désactivé et la lecture SD reste disponible.

### Ce qui est conservé

Les clips ont leur propre file d'attente, leurs favoris et leur historique,
rangés dans trois tables distinctes (`videos`, `video_favorites`,
`video_history`). Rien n'est mélangé avec la musique : playlists, favoris
audio, historique d'écoute, effets et paroles sont inchangés.

---

## Effets audio

Ouvrez **« Effets audio »** dans la barre latérale (ou appuyez sur `E`, ou cliquez
sur l'icône d'effets dans la barre de lecture). Une pastille s'allume sur cette
icône dès qu'un effet est actif.

### Deux chaînes de traitement, deux usages

| | Temps réel (écoute) | Export fichier |
|---|---|---|
| Moteur | **Web Audio API** dans la fenêtre | **FFmpeg** (`-af`) |
| Quand | pendant la lecture, instantanément | à la demande, bouton « Exporter avec les effets » |
| Fichier d'origine | jamais modifié | jamais modifié (une copie est créée) |
| Déplacement dans le morceau | conservé | — |

Le traitement d'écoute est **forcément** fait par Web Audio : faire transiter le
flux par FFmpeg imposerait un réencodage complet à chaque changement de réglage,
donc des coupures et la perte du seek. FFmpeg reste utilisé pour l'export, où la
qualité prime sur la latence. Les deux chaînes partent du **même catalogue**
(`catmusic/effects.py`), avec les mêmes identifiants, bornes et valeurs par défaut.

### Les effets

| Effet | Réglages | Traitement temps réel |
|---|---|---|
| Égaliseur | 10 bandes de 32 Hz à 16 kHz, ±12 dB | filtres biquad *peaking* en série |
| Bass Boost | intensité, fréquence | filtre *low-shelf* |
| Treble Boost | intensité, fréquence | filtre *high-shelf* |
| Vocal Boost | intensité, centre | cloche centrée sur la voix |
| 8D Audio | vitesse de rotation, rayon, profondeur | `PannerNode` HRTF dont la position tourne réellement autour de l'auditeur |
| 3D Audio | largeur, élévation, distance | spatialisation HRTF fixe + élargissement |
| Virtualizer | largeur stéréo | matrice milieu/côtés |
| Reverb | niveau, longueur, amortissement | convolution sur réponse impulsionnelle générée |
| Echo | niveau, délai, répétitions | ligne de retard rebouclée |
| Nightcore | vitesse | accélération avec montée de hauteur |
| Slowed + Reverb | vitesse, réverbération | ralentissement + réverbération |
| Mono | dosage | fusion progressive des canaux |

Un limiteur est placé en fin de chaîne : même avec tous les effets poussés au
maximum, le signal reste sous le seuil de saturation.

### Ajouter un nouvel effet

1. Ajouter une entrée dans `EFFECTS` (`catmusic/effects.py`) : identifiant, nom,
   icône, description et paramètres avec leurs bornes.
2. Ajouter sa traduction FFmpeg dans `_FFMPEG_BUILDERS` du même fichier.
3. Ajouter son nœud Web Audio dans `web/js/effects.js` (`build()` puis `apply()`).

L'interface, les préréglages, la validation des valeurs et la persistance suivent
automatiquement : il n'y a rien à modifier dans les vues.

---

## Connexion Spotify

La rubrique **Spotify** du menu importe vos playlists Spotify dans Cat Music.
Spotify ne fournit pas l'audio aux applications tierces : Cat Music lit la liste
des titres (titre, artistes, album, durée, pochette) puis retrouve chaque morceau
sur YouTube. La correspondance compare titre, artiste et durée, et écarte les
versions live, remix, cover, karaoké, etc. Les titres sans correspondance fiable
sont listés (**Voir les introuvables**) avec un bouton de recherche manuelle.

### Sans compte : import par lien

Collez le lien d'une **playlist publique**, d'un **album** ou d'un **titre** dans
*Spotify → Importer par lien* (ou dans le bouton **URL** de la barre du haut).
Cette méthode lit la page publique de Spotify : elle se limite aux **100 premiers
titres** d'une playlist.

### Avec votre compte : playlists privées et titres likés

Spotify exige une application développeur personnelle (gratuite) :

1. Ouvrez le [tableau de bord Spotify for Developers](https://developer.spotify.com/dashboard)
   et cliquez sur **Create app**.
2. Dans **Redirect URIs**, ajoutez exactement `http://127.0.0.1:8975/callback`.
3. Cochez **Web API**, acceptez les conditions et enregistrez.
4. Copiez le **Client ID** dans *Cat Music → Spotify*, puis cliquez sur
   **Se connecter à Spotify** : l'autorisation s'ouvre dans votre navigateur.

Aucun mot de passe ni « Client Secret » n'est demandé (flux OAuth PKCE). Seules
des autorisations de lecture sont demandées.

> **Règles de Spotify (depuis février 2026)** : le compte propriétaire de
> l'application doit être **Premium** ; l'application est limitée à son
> propriétaire et à **5 autres comptes**, à ajouter dans *User Management* ;
> l'API ne donne le contenu que des playlists dont vous êtes **propriétaire ou
> collaborateur**. Les playlists que vous suivez seulement sont importées depuis
> leur page publique (100 titres max).

### Synchroniser

Une playlist importée reste **liée** à Spotify : le bouton **Synchroniser** (page de
la playlist ou rubrique Spotify) récupère les ajouts, suppressions et changements
d'ordre. Les correspondances déjà trouvées sont mémorisées, donc une
resynchronisation ne prend que quelques secondes. Importer à nouveau la même
playlist la met à jour au lieu de la dupliquer.

---

## Version Android

Le dossier `android/` contient une application Android native qui réutilise
**la même interface** que la version de bureau : le dossier `web/` est intégré
tel quel à l'APK et affiché dans une WebView. La partie Python est réécrite en
Kotlin avec les mêmes noms de méthodes ; l'interface ne voit aucune différence.

| Bureau (Python)            | Android (Kotlin)                                  |
|----------------------------|---------------------------------------------------|
| pywebview                  | WebView + `bridge.js` (objet `CatAndroid`)        |
| `server.py`                | `LocalServer.kt` (NanoHTTPD sur 127.0.0.1)        |
| yt-dlp                     | NewPipeExtractor                                  |
| `api.py`, `database.py`…   | `Api.kt`, `Db.kt`… (mêmes méthodes, même SQLite)  |
| —                          | `PlaybackService.kt` : notification et écran verrouillé |

Sur téléphone, la barre latérale devient un tiroir (bouton ☰ ou onglet
« Plus »), une barre d'onglets apparaît en bas et un appui sur le mini lecteur
ouvre l'écran de lecture. Le bouton Retour d'Android ferme dans l'ordre la
fenêtre ouverte, le menu, le tiroir, l'écran de lecture, puis revient à la vue
précédente. On peut aussi **partager** un lien YouTube ou Spotify vers Cat Music
depuis une autre application.

### Récupérer l'APK compilé par GitHub

Le workflow `.github/workflows/android.yml` compile l'application à chaque push
touchant `android/` ou `web/`, à chaque pull request, et à la demande (onglet
**Actions → Android → Run workflow**).

- **Artefact** : ouvrez l'exécution dans l'onglet *Actions* et téléchargez
  `CatMusic-android-…`. Il contient `CatMusic-…-debug.apk`, installable
  directement (autorisez l'installation d'applications inconnues).
- **Release** : poussez un tag `v*` (par exemple `git tag v1.1.0 && git push
  origin v1.1.0`). Une Release GitHub est créée avec les APK et la version
  `1.1.0`. Le `versionCode` est le numéro d'exécution du workflow, donc toujours
  croissant.

### Signer l'APK release

Sans configuration, l'APK release est produit **non signé** (Android refuse de
l'installer : utilisez l'APK debug). Pour une version signée :

1. Créez une clé, une seule fois, et gardez-la précieusement (elle sera
   nécessaire pour toutes les mises à jour) :
   ```bash
   keytool -genkeypair -v -keystore catmusic.jks -alias catmusic \
           -keyalg RSA -keysize 2048 -validity 10000
   ```
2. Dans **Settings → Secrets and variables → Actions** du dépôt, ajoutez :

   | Secret                       | Valeur                                           |
   |------------------------------|--------------------------------------------------|
   | `ANDROID_KEYSTORE_BASE64`    | le fichier encodé : `base64 -w0 catmusic.jks` (PowerShell : `[Convert]::ToBase64String([IO.File]::ReadAllBytes("catmusic.jks"))`) |
   | `ANDROID_KEYSTORE_PASSWORD`  | mot de passe du keystore                         |
   | `ANDROID_KEY_ALIAS`          | `catmusic`                                       |
   | `ANDROID_KEY_PASSWORD`       | mot de passe de la clé                           |

Ne versionnez jamais le fichier `.jks` : il est exclu par `.gitignore`.

### Compiler sur votre ordinateur

Prérequis : JDK 17 et le SDK Android (installé par Android Studio, ou par les
*command-line tools* avec la plateforme `android-36`).

```bash
cd android
./gradlew assembleDebug          # Windows : gradlew.bat assembleDebug
# APK : android/app/build/outputs/apk/debug/app-debug.apk
```

Le chemin du SDK se donne par la variable `ANDROID_HOME` ou par un fichier
`android/local.properties` (`sdk.dir=…`, non versionné). Pour signer en local,
créez `android/keystore.properties` (non versionné) :

```properties
storeFile=C:/chemin/vers/catmusic.jks
storePassword=…
keyAlias=catmusic
keyPassword=…
```

Android Studio ouvre directement le dossier `android/`.

### Différences avec la version de bureau

- **Pas de FFmpeg** : le mode Vidéo est limité à la qualité standard (flux
  audio + vidéo combinés, souvent 360p) et l'export avec effets n'existe pas. Les
  effets audio restent appliqués en direct pendant l'écoute.
- **Téléchargements** : enregistrés dans `Musique/CatMusic` au format d'origine
  (souvent `.m4a`), sans conversion.
- **Import de fichiers** : par le sélecteur Android (fichiers ou dossier entier) ;
  le glisser-déposer n'existe pas.
- **Spotify** : même fonctionnement. L'adresse de redirection
  `http://127.0.0.1:8975/callback` déclarée dans votre application Spotify sert
  aux deux versions ; après l'autorisation, le navigateur vous renvoie dans Cat
  Music.
- **NewPipeExtractor** évolue avec YouTube : si la recherche ou la lecture cesse
  de fonctionner, mettez à jour sa version dans `android/app/build.gradle.kts`.

---

## Installateur Windows

Cat Music est distribué sous deux formes, sans Python à installer :

- **`CatMusic.exe`** : un exécutable **autonome** (PyInstaller `--onefile`).
  Un seul fichier d'environ 100 Mo qui contient tout (Python, interface,
  yt-dlp, FFmpeg). Aucun dossier `_internal` : on le copie où l'on veut et on
  double-clique dessus.
- **`CatMusic-Setup.exe`** : l'installateur, qui installe ce même exe
  avec raccourcis et désinstallation.

Le **premier lancement** prend une quinzaine de secondes : FFmpeg est
décompressé une fois pour toutes dans `%LOCALAPPDATA%\CatMusic\ffmpeg`. Les
lancements suivants prennent environ 3 secondes, le temps que l'exe se
décompresse dans un dossier temporaire (supprimé à la fermeture).

### Ce que fait l'installateur

- copie `CatMusic.exe` dans `C:\Program Files\Cat Music` (ou, au choix, pour
  l'utilisateur courant seulement, sans droits administrateur) ;
- crée un dossier **Cat Music** dans le menu Démarrer (application +
  désinstallation) et, si la case est cochée, un raccourci sur le **Bureau** ;
- **FFmpeg** est inclus dans l'exe : téléchargements convertis, clips en HD
  et export avec effets fonctionnent immédiatement ;
- installe **Microsoft WebView2** si le PC ne l'a pas encore (rare : il est
  fourni avec Windows 11 et Windows 10 à jour) ;
- s'enregistre dans **Paramètres → Applications** ; une nouvelle version
  s'installe par-dessus l'ancienne et ferme Cat Music s'il est ouvert.

La désinstallation retire le programme, les raccourcis et la copie de FFmpeg,
puis **demande** s'il
faut aussi effacer vos données (`%APPDATA%\CatMusic` : bibliothèque, playlists,
réglages, musiques hors connexion). Répondre « Non » les conserve pour une
réinstallation.

### Récupérer l'installateur construit par GitHub

Le workflow `.github/workflows/windows.yml` construit l'installateur à chaque
modification de l'application, et à la demande (**Actions → Windows → Run
workflow**). Téléchargez l'artefact `CatMusic-Windows` : il contient
l'installateur et l'exe autonome. Sur un tag `v*`, les deux sont ajoutés à la
Release GitHub, à côté de l'APK Android.

### Le construire sur votre PC

Prérequis : Python 3.10+, les dépendances, PyInstaller et
[Inno Setup](https://jrsoftware.org/isdl.php) (`winget install JRSoftware.InnoSetup`).

```powershell
pip install -r requirements.txt pyinstaller
python packaging/windows/build.py
# -> build\windows\dist\CatMusic.exe          (exe autonome)
# -> build\windows\CatMusic-Setup.exe     (installateur)
```

Le script télécharge FFmpeg et le programme d'installation de WebView2 la
première fois (conservés dans `build\windows\cache`). Options utiles :

| Option                    | Effet                                                    |
|---------------------------|----------------------------------------------------------|
| `--no-installer`          | s'arrête à l'exe autonome `build\windows\dist\CatMusic.exe` (Inno Setup inutile) |
| `--ffmpeg-dir C:\ffmpeg\bin` | intègre votre propre FFmpeg au lieu de le télécharger |
| `--no-ffmpeg`             | n'intègre pas FFmpeg (exe d'environ 30 Mo, démarrage plus rapide ; FFmpeg est alors cherché sur le PC) |
| `--iscc chemin\ISCC.exe`  | indique où se trouve Inno Setup                          |

La version affichée vient de `__version__` dans `catmusic/__init__.py`.

> **Windows SmartScreen** : l'exe et l'installateur n'étant pas signés numériquement,
> Windows peut afficher « Windows a protégé votre ordinateur ». Cliquez sur
> **Informations complémentaires → Exécuter quand même**. Seul un certificat de
> signature de code (payant) supprime cet avertissement.

---

## Raccourcis clavier

| Raccourci | Action |
|---|---|
| `Espace` | Lecture / pause |
| `Ctrl + →` / `Ctrl + ←` | Piste suivante / précédente |
| `→` / `←` | Avancer / reculer de 5 secondes |
| `↑` / `↓` | Monter / baisser le volume |
| `M` | Couper le son |
| `S` | Lecture aléatoire |
| `R` | Mode de répétition |
| `F` | Ajouter / retirer des favoris |
| `L` | Panneau des paroles |
| `Q` | File d'attente |
| `E` | Page des effets audio |
| `N` | Ouvrir / fermer l'écran de lecture |
| `V` | Rubrique Vidéos |
| `F11` | Plein écran |
| `Ctrl + K` | Recherche |
| `Ctrl + N` | Nouvelle playlist |
| `Échap` | Fermer la fenêtre active ou le panneau |

Pendant la lecture d'un clip, les touches pilotent la vidéo : `Espace` (lecture /
pause), `←` `→` (±5 s), `↑` `↓` (volume), `M` (sourdine), `F` (plein écran),
`Échap` (fermer le lecteur).

Les raccourcis sont inactifs pendant la saisie dans un champ de texte.

---

## Architecture technique

```
┌──────────────────────────────────────────────────────────┐
│  Fenêtre pywebview (WebView2 / WebKit / GTK)             │
│  ┌────────────────────────────────────────────────────┐  │
│  │  Interface : HTML + CSS + JavaScript               │  │
│  │  <audio> ──── lit ───► http://127.0.0.1:<port>/…   │  │
│  └───────────────┬────────────────────────────────────┘  │
│                  │ window.pywebview.api (pont JSON)       │
└──────────────────┼───────────────────────────────────────┘
                   ▼
        ┌──────────────────────┐
        │  CatMusicAPI         │  playlists, favoris, lecture, paroles…
        └───┬────────┬─────┬───┘
            │        │     │
      ┌─────▼──┐ ┌───▼──┐ ┌▼────────┐   ┌──────────────────┐
      │ SQLite │ │yt-dlp│ │ LRCLIB  │   │ Serveur HTTP     │
      │  (db)  │ │FFmpeg│ │(paroles)│   │ local (threads)  │
      └────────┘ └──────┘ └─────────┘   └──────────────────┘
```

Le serveur local expose quatre routes de média : `/stream` (audio distant),
`/local` (fichier audio), `/video` (clip progressif, Range relayé) et
`/videohd` (clip haute définition assemblé en direct par FFmpeg).

**Pourquoi un serveur HTTP local ?**
Un élément `<audio>` ne peut pas lire directement l'URL d'un flux distant :
en-têtes requis, CORS, signatures temporaires. Le serveur local sert de relais et
**retransmet les requêtes Range**, ce qui rend possible le déplacement dans le
morceau, la barre de progression et donc la synchronisation des paroles.
Il sert aussi l'interface, les fichiers audio locaux et met en cache les pochettes.

**Répartition des responsabilités**
- *Python* : file d'attente (source de vérité), persistance, réseau, conversions,
  catalogue des effets et commandes de fenêtre.
- *JavaScript* : rendu, interactions, lecture audio et traitement des effets en temps réel.

**Fenêtre sans bordure**
La fenêtre est créée avec `frameless=True`. La zone de déplacement porte la classe
`pywebview-drag-region`, reconnue nativement par pywebview ; les boutons appellent
`window_minimize`, `window_toggle_maximize` et `window_close` côté Python. L'état
agrandi est mémorisé dans les paramètres, et `F11` bascule en plein écran.

**Gestion des erreurs**
Toute méthode exposée renvoie `{ok, data, error, code}` : aucune exception ne
traverse le pont. Les URL de flux expirées sont automatiquement renouvelées, et
une piste illisible déclenche deux tentatives avant de passer à la suivante.

---

## Où sont stockées mes données ?

| Système | Emplacement |
|---|---|
| Windows | `%APPDATA%\CatMusic\` |
| macOS | `~/Library/Application Support/CatMusic/` |
| Linux | `~/.local/share/CatMusic/` |

Contenu : `catmusic.db` (base SQLite), `downloads/` (titres hors connexion),
`cache/` (pochettes et paroles), `catmusic.log` (journal), `spotify.json`
(Client ID et jetons de connexion Spotify : supprimez-le pour tout oublier).
*Paramètres → Dossier de données → Ouvrir* y accède directement.

Pour changer ces emplacements :

```bash
set CATMUSIC_DATA_DIR=D:\MaMusique\CatMusic        # Windows
export CATMUSIC_DOWNLOAD_DIR=~/Musique/CatMusic    # macOS / Linux
```

---

## Dépannage

**« Le pont Python n'a pas répondu »**
L'interface a été ouverte dans un navigateur classique. Lancez l'application avec
`python main.py` — seule la fenêtre pywebview expose le pont.

**La fenêtre reste noire / ne s'ouvre pas (Windows)**
Installez le [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/),
puis relancez.

**« Source indisponible » sur une piste**
La source est privée, supprimée, soumise à une limite d'âge ou indisponible dans
votre pays. Essayez une autre version du titre. Pensez aussi à mettre yt-dlp à jour :
```bash
pip install -U yt-dlp
```

**Le premier titre met quelques secondes à démarrer**
C'est normal : l'extraction du flux prend environ 5 à 10 secondes. Les titres
suivants sont immédiats, car Cat Music précharge le flux de la piste suivante.

**Les téléchargements ne sont pas convertis**
FFmpeg est introuvable : voir la section
[Installer et configurer FFmpeg](#installer-et-configurer-ffmpeg).

**Aucune parole trouvée**
LRCLIB est une base collaborative : tous les titres n'y figurent pas. Utilisez
l'icône loupe du panneau des paroles pour chercher une autre version.

**Un fichier local ne se lit plus**
Il a été déplacé ou renommé. *Hors connexion → Vérifier* liste les fichiers manquants.

**Consulter le journal**
Le fichier `catmusic.log` du dossier de données contient le détail des erreurs.
`python main.py --debug` affiche en plus les outils de développement.

---

## Notes et limites

- **Usage personnel.** Respectez le droit d'auteur et les conditions d'utilisation
  des services dont vous tirez les flux. Téléchargez uniquement des contenus que
  vous avez le droit de copier.
- **Les paroles** proviennent de LRCLIB, base communautaire : leur couverture et
  leur exactitude varient selon les titres.
- **Les recommandations** reposent sur vos artistes les plus écoutés et, à défaut,
  sur une sélection d'ambiances ; il ne s'agit pas d'un moteur de recommandation
  algorithmique.
- **Connexion requise** pour la recherche, le streaming et les paroles. Les titres
  importés ou téléchargés restent lisibles hors connexion.
- yt-dlp doit être tenu à jour : les sources modifient régulièrement leur
  fonctionnement.
- **Effets audio** : le traitement d'écoute passe par la Web Audio API du moteur
  de rendu (WebView2 sur Windows, WebKit ailleurs). Si elle est indisponible, la
  lecture se poursuit normalement, sans effets, et un avertissement s'affiche.
  Nightcore et Slowed sont exclusifs l'un de l'autre : tous deux pilotent la vitesse.
- **Mode Vidéo** : la définition standard dépend de ce que la source distribue en
  format muxé, souvent 360p ; la haute définition passe par FFmpeg et interdit le
  déplacement dans le clip. Les directs ne sont pas pris en charge. Regardez
  uniquement des contenus que les conditions d'utilisation des plateformes
  autorisent à lire ainsi.
- **Fenêtre sans bordure** : les boutons de fenêtre sont dessinés par l'application ;
  l'accrochage aux bords (Snap) de Windows reste assuré par le système lors du
  glissement de la barre de titre.

---

🐾 **Cat Music** — fait pour écouter, pas pour configurer.
