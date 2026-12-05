# basemaps-assets (included)

Fonts (glyphs) and map symbols (sprites) for the Protomaps map style, from
[protomaps/basemaps-assets](https://github.com/protomaps/basemaps-assets).
They are part of the repository so that the build requires no network access.

- `fonts/`: Noto Sans Regular, Medium and Italic as MapLibre glyphs (PBF),
  range U+0000 to U+2FFF. Noto Sans: SIL Open Font License 1.1.
- `sprites/v4/`: light and dark, each at 1x and 2x. According to the
  original repository derived from the Mapzen icons
  ([tangrams/icons](https://github.com/tangrams/icons), MIT licence,
  Copyright (c) 2015-2018 Mapzen, Copyright (c) 2019 Linux Foundation).
  Protomaps map style: code BSD-3-Clause, visual design CC0.

Only the place dots ("townspot") and, in the tile overview, the Protomaps
POI symbols are used from the sprites. The POI symbols on the main map are
drawn at runtime and are not taken from these sprites.

Refresh (requires network access): `npm run assets:fetch` in `app/`.
Existing files are kept, a complete refresh requires deleting the folder
beforehand.
