'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),W=require('../lib/world-games'),C=require('../lib/couriers');
const root=path.join(__dirname,'..'),geo=JSON.parse(fs.readFileSync(path.join(root,'public/world.geojson'),'utf8'));
if(Object.keys(W.countries).length!==195)throw Error('Expected 195 countries');
for(const [id,c] of Object.entries(W.countries)){
 if(!geo.features.some(f=>f.properties.id===id))throw Error('Missing geometry or marker '+id);
 for(const key of ['neighbors','landSteps'])for(const n of c[key])if(!W.countries[n]?.[key].includes(id))throw Error('Asymmetric edge '+id+' '+n);
}
const manifest=JSON.parse(fs.readFileSync(path.join(root,'docs/test-results/panorama-assets.json'),'utf8'));
for(const id of Object.keys(C.catalog.nodes)){
 const entry=manifest.find(x=>x.id===id),bytes=fs.readFileSync(path.join(root,'public/courier-scenes',id+'.jpg'));
 if(!entry?.ok||bytes.length!==entry.bytes||crypto.createHash('sha256').update(bytes).digest('hex')!==entry.sha256)throw Error('Missing or changed local scene '+id);
}
console.log(JSON.stringify({passed:true,countries:195,localPanoramas:manifest.length,worldDatabaseLicense:'ODbL-1.0',panoramaLicense:'CC-BY-SA-4.0'}));
