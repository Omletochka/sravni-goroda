'use strict';
const fs=require('node:fs');const cats=require('../public/categories.json');
function validate(d){
 if(!d||!Array.isArray(d.cities)||d.cities.length<2)throw new Error('cities must contain at least two cities');
 if(typeof d.version!=='string'||!d.version||typeof d.source!=='string'||!d.source)throw new Error('Set version and source');
 if(!['unverified','imported','verified'].includes(d.status))throw new Error('status: unverified, imported or verified');
 if(d.status==='verified'&&(!/^\d{4}-\d{2}-\d{2}$/.test(d.snapshotDate||'')||!d.methodology||!d.license))throw new Error('Verified data requires snapshotDate, methodology and license. Do not mark guessed data as verified.');
 const ids=new Set();
 for(const c of d.cities){if(typeof c.id!=='string'||ids.has(c.id))throw new Error('Missing or duplicate ID');ids.add(c.id);for(const k of ['city','country','region'])if(typeof c[k]!=='string'||!c[k])throw new Error(c.id+': missing '+k);if(!Number.isFinite(c.lat)||Math.abs(c.lat)>90||!Number.isFinite(c.lon)||Math.abs(c.lon)>180)throw new Error(c.id+': invalid coordinates');
 for(const cat of cats){const v=c.stats?.[cat.key];if(v!==null&&(!Number.isFinite(v)||v<0))throw new Error(c.id+': '+cat.key+' must be a nonnegative number or explicit null');if(v!==null&&cat.key==='parkShare'&&v>100)throw new Error(c.id+': parkShare > 100');if(v!==null&&Math.abs(v*10**cat.decimals-Math.round(v*10**cat.decimals))>1e-7)throw new Error(c.id+': wrong precision for '+cat.key);}}
 for(const cat of cats)if(!d.cities.some(c=>c.stats[cat.key]!==null))throw new Error('Category has no data: '+cat.key);
 if(!cats.some(cat=>new Set(d.cities.map(c=>c.stats[cat.key]).filter(v=>v!==null)).size>=2))throw new Error('Need at least two different values for solo questions');
 return{cities:d.cities.length,categories:cats.length,version:d.version,status:d.status};
}
if(require.main===module){try{console.log(validate(JSON.parse(fs.readFileSync(process.argv[2]||'public/cities.json','utf8'))));}catch(e){console.error('Invalid dataset:',e.message);process.exit(1);}}
module.exports={validate};
