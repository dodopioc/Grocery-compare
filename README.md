# Comparo Courses

Application mobile (PWA, installable sur iPhone et Android) pour comparer le prix de vos courses entre magasins à partir de vos tickets de caisse.

## Fonctionnement

1. **Scanner** : choisissez le magasin (nom + ville ou adresse exacte), prenez le ticket en photo.
   Le ticket est lu directement sur le téléphone, sans internet ni clé API (PaddleOCR PP-OCRv4 via onnxruntime-web,
   environ 30 Mo téléchargés une seule fois) : chaque article est extrait avec
   son prix **au kilo** (si le ticket indique un poids, ex. `0,535 kg x 2,49 €/kg`) ou **à l'unité**.
   Vous vérifiez/corrigez les lignes, puis enregistrez.
   - Un article jamais vu devient une **nouvelle référence**.
   - Un article déjà connu reçoit un **nouveau prix** pour ce magasin et cette date.
   - L'application retient le libellé du ticket : au prochain ticket, il est reconnu automatiquement.
2. **Comparer** : recherche instantanée. Seuls les articles contenant les lettres tapées, à la suite et dans
   l'ordre, sont proposés (« cou » → Courgette, Couscous… jamais « McDonald's »). Les accents sont ignorés.
   - Article inconnu : « Cet article n'a encore jamais été ajouté à la comparaison ».
   - Article connu : une ligne par magasin avec le dernier prix, l'évolution, le min/max et le badge « Le moins cher ».
   - Touchez une ligne magasin : **graphique du prix dans le temps** + tableau de tous les achats.
   - ✏️ permet de renommer un article ou de le **fusionner** avec un autre (ex. « Courgettes bio » et « Courgette »).
3. **Tickets** : historique, détail et suppression d'un ticket.
4. **Réglages** : magasins, sauvegarde (export/import JSON), lecture IA facultative.

Les données restent **sur le téléphone** (IndexedDB). Pensez à exporter une sauvegarde de temps en temps.

### Lecture IA (facultative)

La lecture locale suffit dans la plupart des cas. Pour les photos très difficiles, dans Réglages, vous pouvez saisir votre propre clé API
Anthropic : la photo est alors lue par Claude (plus fiable, noms d'articles plus lisibles). La clé reste sur le téléphone.

## Installer sur le téléphone

L'application doit être servie en HTTPS (GitHub Pages, Netlify, etc.). Ouvrez l'adresse sur le téléphone puis :

- **iPhone (Safari)** : Partager ⬆️ → « Sur l'écran d'accueil ».
- **Android (Chrome)** : menu ⋮ → « Installer l'application ».

Elle s'ouvre ensuite en plein écran comme une application, et fonctionne hors ligne.

## Développement

Aucune étape de compilation : HTML/CSS/JS (modules ES).

```bash
python3 -m http.server 8000   # puis http://localhost:8000
npm test                      # tests de l'analyse des tickets et de la recherche
```

- `js/parser.js` — analyse du texte du ticket (poids, quantités, remises, total, date)
- `js/search.js` — recherche par préfixe / suite de lettres
- `js/db.js` — base locale, comparaison par magasin
- `js/chart.js` — graphique SVG
- `js/ocr.js` — préparation de la photo (recadrage sur le ticket), puis lecture
- `js/paddle.js` — PaddleOCR sur le téléphone : détection, découpage des lignes, reconnaissance (modèles dans `vendor/paddleocr/`)
- Tesseract.js (`vendor/tesseract/`) — lecture de secours si PaddleOCR ne peut pas tourner
- `js/ai.js` — lecture facultative via l'API Claude (SDK officiel empaqueté dans `vendor/anthropic-sdk.mjs`)
