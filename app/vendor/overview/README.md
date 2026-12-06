# Overview map

`overview.geojson` is the coarse map the application shows outside installed
map tiles: land areas, national borders and country names in German and
English.

Source: [Natural Earth](https://www.naturalearthdata.com) Admin 0 Countries,
1:110 million (`ne_110m_admin_0_countries.geojson` from
[natural-earth-vector](https://github.com/nvkelso/natural-earth-vector)),
public domain. Country boundaries and names are taken over unchanged from
Natural Earth.

Regenerate with:

```bash
node scripts/build-overview.mjs ne_110m_admin_0_countries.geojson
```
