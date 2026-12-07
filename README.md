# Brewhouse

A recipe app for the Brew House controller. It stores recipes, ingredient databases, inventory and water settings
as files in this private repo, and the controller on the Pi pulls brew-day recipes from here.

```
app/                 the recipe app (installable web app: desktop, phone, tablet)
data/equipment.json  equipment profile (volumes, losses, boil-off) used for all water math
data/water.json      source water (RO), acid (88% lactic) and target water profiles
data/inventory.json  what's on hand
data/ingredients/    editable grain, hop, yeast and other-addition databases
recipes/*.json       one file per recipe (recipe + calculated brew-day data)
brewday/next.json    the recipe last sent with "Send to Brewhouse"
imports/brewfather/  raw recipes pulled from Brewfather by the GitHub Action
controller/          the Brew House controller software that runs on the Pi
```

## 1. Make two GitHub tokens

GitHub → Settings → Developer settings → **Fine-grained tokens** → Generate new token.
For both tokens, set **Repository access → Only select repositories → brewhouse**.

| Token | Used by | Permissions |
|---|---|---|
| App token | the recipe app on each computer or phone | Contents: **Read and write**, Actions: **Read and write** |
| Controller token | the Pi | Contents: **Read-only** |

Each token stays on the device you paste it into. Neither is stored in the repo.

## 2. Host the app

GitHub Pages can only serve a private repo on a paid plan. Either option works:

- **Cloudflare Pages (free):** Workers & Pages → Create → Pages → Connect to Git → pick `brewhouse`.
  Leave the framework preset at *None*, leave the build command empty, and set the output directory to `app`.
  You get a `https://<name>.pages.dev` address, and it redeploys on every push. The app holds no data and no secrets.
  Recipes are fetched straight from GitHub using your token.
- **GitHub Pages (with GitHub Pro):** Settings → Pages → Deploy from branch `main`, folder `/ (root)`. Then open `/app/`.

Open the address, go to **Settings**, enter `touristbob76/brewhouse` and the app token, and click **Save & connect**.
To install it, use the install icon in Chrome or Edge's address bar. On iPhone use Share → Add to Home Screen, and on Android use menu → Install app.

## 3. Brewfather import (optional)

1. In Brewfather: Settings → API → Generate API key with the **Read Recipes** scope. Note the User ID and key.
2. In this repo: Settings → Secrets and variables → Actions → New repository secret:
   `BREWFATHER_USER_ID` and `BREWFATHER_API_KEY`.
3. In the app: Import → **Pull from Brewfather**. A GitHub Action downloads every recipe into `imports/brewfather/`,
   and the app lists them so you can tick which ones to bring in.

BeerXML files (from Brewfather, BeerSmith, Brewer's Friend and others) can be imported directly from the Import tab.

## 4. Controller (Pi)

Copy the changed files to the Pi and restart the service. The changed files are `app.py`, `brew.py`, `controller.py` and the new `library.py`, which go next to the other `.py` files, and `index.html`, which goes in the `static/` folder. Then, in the dashboard:

1. Settings → **Recipe library**: repo `touristbob76/brewhouse`, branch `main`, and the controller token. Then Save & apply.
2. In the recipe app, open a recipe and click **Send to Brewhouse**.
3. On the controller, open Recipe and click **Load next brew**. You can also pick any recipe from the list.

This loads mash steps, mash out, strike and HLT temperatures, boil length, every timed boil addition (hops, Whirlfloc and so on),
and whirlpool time and temperature. The brew-day steps also show the strike and sparge volumes, salts, lactic acid, whirlpool additions,
pre-boil gravity and target OG. Recipes you edit by hand on the controller work exactly as before.

## How the numbers are calculated

- **Volumes:** pre-boil = (batch + trub) ÷ (1 − shrinkage) + boil-off. Total water = pre-boil + grain absorption + mash losses + deadspace.
  Strike = grain × water:grain ratio, plus deadspace. Sparge = total − strike. These numbers match the Brewer's Friend profile (6.71 gal pre-boil for a 5.25 gal batch).
- **Strike temperature:** heat balance with grain (0.4) and the mash tun's weight and specific heat.
- **Gravity, color, bitterness:** OG uses brewhouse efficiency. Color uses the Morey formula, and IBU uses Tinseth.
  Whirlpool hops are scaled by temperature, first-wort hops get +10%, and mash hops get 20%.
- **Water:** salts are entered per gallon and split between strike and sparge by volume. The "Calculate salts" button fits gypsum,
  calcium chloride, Epsom salt and canning salt to the target profile.
  Mash pH is estimated from the grist (colour and type of each malt) and the residual alkalinity, and the lactic acid needed to reach the target pH is calculated.
  It's an estimate, so check it with a pH meter.
