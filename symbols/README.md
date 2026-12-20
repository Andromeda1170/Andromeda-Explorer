# Symbols

App and website show emoji characters with the symbol font "AE Emoji" instead
of the system emoji font. The symbols therefore look the same on every device
and do not change with system updates.

## Contents

- `noto/` Noto Emoji in the flat 2D style, only the files that app and website
  use (`emoji_u<codepoint>.svg`). Source:
  [googlefonts/noto-emoji](https://github.com/googlefonts/noto-emoji), folder `2D`.
- `own/` own symbols, file name = category key (for example `alpine_hut.svg`).
  SVG with `viewBox="0 0 128 128"`.
- `symbols.json` code point of each own symbol in the Private Use Area
  (U+E001 and following). The same code points are used in
  `app/src/core/poicats.js` and `www/scripts/nav/constants.js`.

| Code point | File | Used for |
|---|---|---|
| U+E001 | `own/alpine_hut.svg` | mountain hut |
| U+E002 | `own/apartment.svg` | holiday apartment |
| U+E003 | `own/bench.svg` | bench |
| U+E004 | `own/bicycle.svg` | bicycle service |
| U+E005 | `own/bicycle_parking.svg` | bicycle parking |
| U+E006 | `own/pool.svg` | swimming pool |
| U+E007 | `own/tram_stop.svg` | tram stop |
| U+E008 | `own/waterfall.svg` | waterfall |

## Building the font

    python3 deploy/build-symbols.py

The script writes `www/fonts/ae-emoji.ttf` and `app/public/fonts/ae-emoji.ttf`
and updates the `@font-face` block in `www/stylesheets/base.css` and
`app/src/styles.css`. Each symbol is stored as PNG (CBDT, for Chrome and
Android WebView) and as SVG (SVG table, for Firefox and Safari).
Requirements: python3-fonttools, python3-pil, rsvg-convert.

New emoji in the code: copy the matching file from the complete Noto set into
`noto/`, then build the font again. `deploy/symbols-reduce.py` lists the emoji
used in the code and moves files that are no longer used out of the project.

New own symbol: save the SVG in `own/`, add a code point to `symbols.json`,
use the character (for example `"\uE009"`) in the code, then build the font.

## Licence

Noto Emoji: Copyright Google Inc., Apache License 2.0, see `noto/LICENSE`.

Own symbols in `own/`: Apache License 2.0. `apartment.svg`, `pool.svg` and
`waterfall.svg` contain modified parts of Noto Emoji (🏠, 🏊, 🏞️).
