'use strict';
const{test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const{WebSocket}=require('ws');const{createApplication}=require('../server');const G=require('../lib/game');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));const rules={categories:['museums','galleries'],regions:['Азия'],roundSec:15,targetScore:5};
async function fixture(game={},databaseUrl=''){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sg-room-'));let svc,base;const clients=[];
 async function start(){svc=await createApplication({dataDir:dir,databaseUrl,game:{countdownMs:0,reconnectMs:5000,resultIdleMs:10000,...game}});const a=await svc.listen(0,'127.0.0.1');base='http://127.0.0.1:'+a.port;}await start();
 async function req(url,method='GET',body,u){const r=await fetch(base+url,{method,headers:{Origin:base,...(body!==undefined?{'Content-Type':'application/json'}:{}),...(u?{Cookie:u.cookie}:{})},body:body!==undefined?JSON.stringify(body):undefined});return{status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function user(n){const r=await req('/api/auth/register','POST',{login:'room'+n,nickname:'Комната'+n,password:'room-test-password'});assert.equal(r.status,201);return{...r.data.user,cookie:r.cookie};}
 async function socket(u){const s=new WebSocket(base.replace('http','ws')+'/ws',{headers:{Origin:base,Cookie:u.cookie}}),frames=[];s.on('message',d=>frames.push(JSON.parse(d)));await new Promise((r,j)=>{s.once('open',r);s.once('error',j)});const c={s,frames,last:()=>[...frames].reverse().find(m=>m.type==='state'),async wait(pred){for(let i=0;i<500;i++){const m=[...frames].reverse().find(pred);if(m)return m;await sleep(5);}throw Error('timeout '+JSON.stringify(frames.slice(-2)));},async send(type,data={}){const requestId=String(Math.random());s.send(JSON.stringify({type,requestId,...data}));return this.wait(m=>m.type==='ack'&&m.requestId===requestId);}};clients.push(c);await c.wait(m=>m.type==='state');return c;}
 return{req,user,socket,dir,async restart(edit){for(const c of clients)c.s.terminate();await svc.close();if(edit)await edit(dir);await start();},async close(){for(const c of clients)c.s.terminate();await svc.close();fs.rmSync(dir,{recursive:true,force:true});}};
}

module.exports={fixture,sleep};
