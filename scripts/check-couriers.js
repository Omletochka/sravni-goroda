'use strict';
// Offline by default. Remote checks are opt-in, sequential and stop on rate limiting.
const fs=require('node:fs'),path=require('node:path'),C=require('../lib/couriers');
async function main(){
 const checks=[];
 for(const r of C.catalog.routes){
  if(r.path[0]!==r.start||r.stages.at(-1).nodeId!==r.path.at(-1))throw Error('Invalid endpoints '+r.id);
  for(let i=1;i<r.path.length;i++){const edge=C.catalog.nodes[r.path[i-1]].neighbors.find(n=>n.id===r.path[i]);if(!edge||edge.meters>36||!r.allowed.includes(r.path[i]))throw Error('Invalid link '+r.id);}
  checks.push({route:r.id,meters:r.meters,scenes:r.path.length,stages:r.stages.length,local:'pass'});
 }
 const photos=[],remote=process.argv.includes('--remote'),all=process.argv.includes('--all');let stoppedOnRateLimit=false;
 const ids=all?Object.keys(C.catalog.nodes):[...new Set(C.catalog.routes.flatMap(r=>[r.start,...r.stages.map(s=>s.nodeId)]))];
 if(remote)for(const id of ids){
  const n=C.catalog.nodes[id];let entry={id:n.id,url:n.preview,ok:false};
  try{
   const url=new URL(n.preview);if(url.protocol!=='https:'||url.hostname!=='panoramax.openstreetmap.fr')throw Error('Unexpected source host');
   const r=await fetch(url,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(20000),headers:{'User-Agent':'SravniGoroda-CourierCheck/3.4 (manual route availability check)'}});
   entry={...entry,status:r.status,type:r.headers.get('content-type'),cors:r.headers.get('access-control-allow-origin'),ok:r.ok&&Boolean(r.headers.get('content-type')?.startsWith('image/'))};
   if(r.status===429)stoppedOnRateLimit=true;
  }catch(e){entry.error=e.message;}
  photos.push(entry);if(stoppedOnRateLimit)break;
  await new Promise(resolve=>setTimeout(resolve,1500));
 }
 const result={checkedAt:new Date().toISOString(),catalogVersion:C.catalog.version,provider:'Panoramax',routes:checks,remoteRequested:remote,scope:all?'all':'starts-and-stage-endpoints',requestedPhotoCount:remote?ids.length:0,stoppedOnRateLimit,photos,passed:!stoppedOnRateLimit&&photos.every(p=>p.ok),limitations:'Availability and graph validation are not a full manual visual review of every panorama. On HTTP 429 stop and wait; do not bypass provider limits.'};
 const arg=process.argv.indexOf('--output');if(arg>=0&&process.argv[arg+1]){const file=path.resolve(process.argv[arg+1]);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(result,null,2)+'\n');}
 console.log(JSON.stringify({routes:checks.length,photos:photos.length,stoppedOnRateLimit,passed:result.passed}));if(!result.passed)process.exitCode=1;
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
