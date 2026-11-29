# basemaps-assets (included)

Fonts (glyphs) and map symbols (sprites) for the Protomaps map style, from
[protomaps/basemaps-assets](https://github.com/protomaps/basemaps-assets).
They are part of the repository so that the app build needs no internet.

- `fonts/`: Noto Sans Regular, Medium and Italic as MapLibre glyphs (PBF),
  range U+0000 to U+2FFF. Noto Sans: SIL Open Font License 1.1.
- `sprites/v4/`: light and dark, each at 1x and 2x. According to the
  original repository derived from the Mapzen icons
  ([tangrams/icons](https://github.com/tangrams/icons), MIT licence,
  Copyright (c) 2015-2018 Mapzen, Copyright (c) 2019 Linux Foundation).
  Protomaps map style: code BSD-3-Clause, visual design CC0.

Only the place dots ("townspot") and, in the tile overview, the Protomaps
POI symbols are used from the sprites. The POI symbols on the main map are
emoji drawn at runtime with the device's emoji font; they are not part of
the app.

Refresh (needs internet): `npm run assets:fetch` in `app/`. Existing files
are kept; delete the folder first for a complete refresh.
