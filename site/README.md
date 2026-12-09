# Site officiel de Cat Music

Site statique en HTML, CSS et JavaScript, sans dépendance ni étape de compilation.

```
site/
├── index.html          Accueil : présentation, fonctionnalités, aperçu, versions, actualités, FAQ
├── actualites.html     Toutes les actualités (filtres par catégorie et recherche)
├── 404.html            Page introuvable (fonctionne à n'importe quelle adresse du site)
├── mentions-legales.html, cgu.html, confidentialite.html,
│   protection-des-donnees.html, cookies.html     Pages légales
├── assets/
│   ├── css/site.css    Styles (jetons de design en tête de fichier)
│   ├── js/consent.js   Consentement aux cookies et traceurs (bandeau, préférences, blocage)
│   ├── js/site.js      Comportements + liens de téléchargement (bloc « Configuration »)
│   ├── js/news.js      Contenu des actualités
│   └── img/            Logo, favicon, icônes, image de partage, captures d'écran
├── site.webmanifest, robots.txt, sitemap.xml, .nojekyll
```

## Voir le site en local

Ouvrez simplement `index.html` dans un navigateur, ou servez le dossier :

```bash
python -m http.server 8000 --directory site
# puis http://localhost:8000
```

## Mises à jour courantes

| Pour… | Modifier |
|---|---|
| Publier une nouvelle version | `VERSION` dans `assets/js/site.js`, puis les notes de version dans `index.html` (section `#notes-de-version`) |
| Ajouter une actualité | Ajouter un objet **en haut** de la liste dans `assets/js/news.js` |
| Changer l'adresse du dépôt | `REPO` dans `assets/js/site.js` |
| Remplacer une capture d'écran | `assets/img/screens/` (WebP ; PC en 1440×900, mobile en 585×1266) |

Les boutons de téléchargement mènent à la page de la dernière version GitHub tant que
`DIRECT_DOWNLOADS` vaut `false` dans `assets/js/site.js`. Après la publication d'une
Release (tag `vX.Y.Z`, qui déclenche les workflows `windows.yml` et `android.yml`),
passez-le à `true` : les boutons téléchargeront alors directement
`CatMusic-Setup.exe`, `CatMusic.exe` et `CatMusic-<version>.apk`.

## Déploiement

### GitHub Pages (automatique)

Le workflow `.github/workflows/pages.yml` publie le dossier `site/` à chaque push sur `main`
qui le modifie.

1. Sur GitHub : **Settings › Pages › Build and deployment › Source : GitHub Actions**.
2. Poussez sur `main` (ou lancez le workflow « Site web » à la main).
3. Le site est publié sur `https://herobrinepft-dev.github.io/Cat-Music/`.

GitHub Pages sur un dépôt **privé** nécessite un abonnement payant ; sur un dépôt public, c'est gratuit.

### Autre hébergeur (Netlify, Vercel, Cloudflare Pages, serveur web…)

Déposez le contenu du dossier `site/` tel quel : aucun build n'est nécessaire.

### Si l'adresse change

L'adresse `https://herobrinepft-dev.github.io/Cat-Music/` apparaît dans les balises
`canonical` et `og:` de toutes les pages, dans `robots.txt` et dans `sitemap.xml`.
La page `404.html` détecte seule si le site est servi à la racine d'un domaine ou sous
`/Cat-Music/`. Pour un autre sous-dossier, ajoutez-le à la liste `roots` de son script.

## Pages légales : à compléter avant la mise en ligne

Les pages légales décrivent le fonctionnement réel du site et de l'application.
Les informations que seul l'éditeur peut fournir sont **surlignées en orange** dans
les pages (recherchez « À compléter » dans les fichiers HTML) :

- [ ] Identité et coordonnées de l'éditeur : nom ou dénomination, statut, adresse, courriel,
      téléphone, SIREN/RCS, capital, TVA (`mentions-legales.html`). Un particulier non
      professionnel peut rester anonyme en communiquant son identité à l'hébergeur (LCEN, art. 6-III-2).
- [ ] Directeur ou directrice de la publication (`mentions-legales.html`).
- [ ] Hébergeur : nom, adresse, téléphone (`mentions-legales.html`, `confidentialite.html`),
      durée de conservation des journaux et transferts hors UE (`confidentialite.html`).
- [ ] Adresse électronique de contact et d'exercice des droits (toutes les pages).
- [ ] Délégué à la protection des données, s'il existe (`confidentialite.html`).
- [ ] Licence du logiciel (`cgu.html`, `mentions-legales.html`).
- [ ] Médiateur de la consommation, si l'éditeur est un professionnel (`cgu.html`).
- [ ] Durée de conservation des échanges par courriel (`confidentialite.html`).
- [ ] Une fois en ligne : vérifier le HTTPS et l'absence de cookie déposé par l'hébergeur (`cookies.html`).
- [ ] Auteur(s) du site (`mentions-legales.html`).

Retirez ensuite l'encadré orange « Informations à compléter » en haut de chaque page légale.
Ces textes sont un modèle soigné, pas un avis juridique : faites-les relire si l'activité
devient professionnelle ou commerciale.

## Consentement aux cookies

`assets/js/consent.js` gère le bandeau (« Tout refuser », « Personnaliser », « Tout accepter »),
le panneau de préférences (lien « Gérer les cookies » du pied de page) et le gestionnaire
intégré à `cookies.html`. Le choix est conservé 6 mois. Un retrait efface aussitôt les
données de la catégorie concernée.

Aujourd'hui, seule la mémorisation du thème du site est soumise à consentement : aucun
outil de statistiques ou de publicité n'est installé. Pour en ajouter un, suivez la marche à
suivre en tête de `consent.js` : déclarez-le **bloqué** (`<script type="text/plain"
data-consent="analytics">`) ; il ne s'exécutera qu'après accord. Mettez à jour le tableau de
`cookies.html` et la politique de confidentialité.
