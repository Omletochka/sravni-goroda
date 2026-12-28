// Build-time only: npm ci && node scripts/generate-atlas.mjs
// No d3 dependency is shipped to the browser or needed by the production server.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { geoOrthographic, geoPath, geoGraticule10 } from "d3-geo";
const root = fileURLToPath(new URL("../", import.meta.url));
const land = JSON.parse(
  readFileSync(root + "scripts/atlas-source/ne_110m_land.geojson", "utf8"),
);
const layout = {
  projection: "orthographic",
  center: [90, 25],
  translate: [320, 300],
  scale: 188,
  cities: {
    moscow: { name: "Москва", coordinates: [37.6173, 55.7558] },
    tokyo: { name: "Токио", coordinates: [139.6917, 35.6895] },
  },
};
const projection = geoOrthographic()
  .rotate(layout.center.map((n) => -n))
  .translate(layout.translate)
  .scale(layout.scale)
  .precision(0.2);
const path = geoPath(projection).digits(2);
const point = (coordinates) =>
  projection(coordinates).map((n) => +n.toFixed(2));
const m = point(layout.cities.moscow.coordinates),
  t = point(layout.cities.tokyo.coordinates);
for (const c of Object.values(layout.cities)) c.svg = point(c.coordinates);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" class="atlas-globe" width="640" height="600" viewBox="0 0 640 600" fill="none" focusable="false" aria-hidden="true" data-projection="orthographic" data-center-lon="90" data-center-lat="25">
<defs><radialGradient id="atlas-halo"><stop stop-color="#a899f5" stop-opacity=".18"/><stop offset="1" stop-color="#a899f5" stop-opacity="0"/></radialGradient><linearGradient id="atlas-ocean" x1="135" y1="100" x2="500" y2="520" gradientUnits="userSpaceOnUse"><stop stop-color="#b5a6f5"/><stop offset="1" stop-color="#7060bb"/></linearGradient><clipPath id="atlas-sphere-clip"><circle cx="320" cy="300" r="188"/></clipPath></defs>
<circle cx="320" cy="300" r="290" fill="url(#atlas-halo)"/><g stroke="#9789c9" stroke-opacity=".3"><circle cx="320" cy="300" r="242" stroke-dasharray="3 10"/><circle cx="320" cy="300" r="265"/><path d="M55 300h530M320 35v530" stroke-dasharray="3 8"/></g>
<circle cx="320" cy="300" r="188" fill="url(#atlas-ocean)"/>
<g clip-path="url(#atlas-sphere-clip)"><path class="atlas-land" d="${path(land)}" fill="#ede9fa" fill-opacity=".86"/><path class="atlas-graticule" d="${path(geoGraticule10())}" stroke="#fff" stroke-opacity=".19" stroke-width=".7"/>
<path class="atlas-route" d="${path({ type: "LineString", coordinates: [layout.cities.moscow.coordinates, layout.cities.tokyo.coordinates] })}" stroke="#fff" stroke-width="2.4" stroke-dasharray="5 6"/>
</g><circle cx="320" cy="300" r="188" stroke="#d8d1fa" stroke-width="1.5"/>
<g class="atlas-leaders" stroke-width="1.2"><path d="M${m[0]} ${m[1]}L204 163" stroke="#b5a3f7"/><path d="M${t[0]} ${t[1]}L464 298" stroke="#60ced2"/></g>
<g class="atlas-marker" data-city="moscow" data-lon="37.6173" data-lat="55.7558" transform="translate(${m.join(" ")})"><circle r="15" fill="#b6a4ff" fill-opacity=".2"/><circle r="8.5" fill="#6746e8" stroke="#f4f1ff" stroke-width="3"/></g>
<g class="atlas-marker" data-city="tokyo" data-lon="139.6917" data-lat="35.6895" transform="translate(${t.join(" ")})"><circle r="15" fill="#60ced2" fill-opacity=".25"/><circle r="8.5" fill="#087f8c" stroke="#f4f1ff" stroke-width="3"/></g>
<g class="atlas-label" fill="#1d2230" font-family="Manrope, sans-serif" transform="translate(34 108) rotate(-5 88 33)"><rect width="175" height="66" rx="13" fill="#ffffff" stroke="#d6d9e4"/><circle cx="21" cy="32" r="10" fill="#b6a4ff" fill-opacity=".17"/><circle cx="21" cy="32" r="5" fill="#b6a4ff"/><text x="40" y="29" class="atlas-city-name">Москва</text><text x="40" y="47" class="atlas-coordinate" fill="#647080">55.75° N · 37.62° E</text><text x="153" y="24" class="atlas-coordinate atlas-letter" fill="#647080">A</text></g>
<g class="atlas-label" fill="#1d2230" font-family="Manrope, sans-serif" transform="translate(442 298) rotate(5 88 33)"><rect width="175" height="66" rx="13" fill="#ffffff" stroke="#d6d9e4"/><circle cx="21" cy="32" r="10" fill="#60ced2" fill-opacity=".17"/><circle cx="21" cy="32" r="5" fill="#60ced2"/><text x="40" y="29" class="atlas-city-name">Токио</text><text x="40" y="47" class="atlas-coordinate" fill="#647080">35.69° N · 139.69° E</text><text x="153" y="24" class="atlas-coordinate atlas-letter" fill="#647080">B</text></g>
<text x="320" y="32" text-anchor="middle" class="atlas-title" fill="#647080" font-family="Manrope, sans-serif" font-size="7" letter-spacing="2.7">МОСКВА — ТОКИО</text>
<g fill="#9789c9"><circle cx="72" cy="210" r="4"/><circle cx="534" cy="127" r="4"/><circle cx="490" cy="518" r="3"/></g><path d="M98 443h18m-9-9v18M520 219h20m-10-10v20" stroke="#8d7fb3" stroke-width="2"/>
</svg>`;
writeFileSync(root + "public/atlas.svg", svg + "\n");
writeFileSync(
  root + "scripts/atlas-source/layout.json",
  JSON.stringify(layout, null, 2) + "\n",
);
const file = root + "public/app.js";
let app = readFileSync(file, "utf8");
const begin = "// BEGIN GENERATED HOME ATLAS",
  end = "// END GENERATED HOME ATLAS";
const code = `${begin}\n// Generated from Natural Earth land and WGS84 city coordinates; no image request.\nfunction homeAtlas(){return ${JSON.stringify(svg)};}\n${end}\n`;
if (app.includes(begin)) {
  const start = app.indexOf(begin),
    stop = app.indexOf(end, start) + end.length;
  app = app.slice(0, start) + code.trimEnd() + app.slice(stop);
} else {
  app = app.replace("function home() {", code + "function home() {");
}
writeFileSync(file, app);
console.log("Generated orthographic globe and inline markup:", layout.cities);
