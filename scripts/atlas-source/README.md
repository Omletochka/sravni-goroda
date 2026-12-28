# Globe geometry

Made with Natural Earth. Source: Natural Earth 1:110m land, `ne_110m_land.geojson`.

- Download: https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_land.geojson
- Terms: https://www.naturalearthdata.com/about/terms-of-use/
- License: Public domain. The terms page states that all versions of Natural Earth raster and vector data on the site are public domain, usable and modifiable for personal, educational and commercial purposes.
- Retrieved: 2026-12-28.

This source is only land geometry for the decorative hero globe, not the source of game statistics. No national borders are drawn.

`layout.json` records the orthographic projection, scale, translation and the WGS84 city coordinates. All coastlines, gridlines, the great-circle connecting route and both city markers use the same projection. Moscow is 37.6173° E, 55.7558° N; Tokyo is 139.6917° E, 35.6895° N. Land geometry is deliberately low-resolution, not a street map.

To regenerate, run from the project root:

```bash
npm ci
node scripts/generate-atlas.mjs
```

This generates `public/atlas.svg` and the marked `homeAtlas()` function in `public/app.js`. Optional formatting can be applied afterwards. The rendered homepage uses the inline SVG, not a separate image fetch. The generated standalone SVG remains for compatibility with old cached pages and for inspection.

`d3-geo` is a development/build dependency only (ISC license); it is not loaded in the browser and is not installed with `npm ci --omit=dev`. No generator runs during deployment.
