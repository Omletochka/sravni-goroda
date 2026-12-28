'use strict';
const{test}=require('node:test');const assert=require('node:assert/strict');const{Client}=require('pg');const{WebSocket}=require('ws');const{createApplication}=require('../server');
const url=process.env.PG_TEST_URL;
test('PostgreSQL: real storage, singleton protection, restart, persisted sessions and match', {skip:!url},async()=>{
 if(!new URL(url).pathname.endsWith('_test'))throw new Error('Use a dedicated database ending in _test: this test clears its game table.');
 const db=new Client({connectionString:url});await db.connect();await db.query('DROP TABLE IF EXISTS city_game_state');
 let svc=await createApplication({databaseUrl:url,game:{countdownMs:0,roundMs:30000}}),address=await svc.listen(0,'127.0.0.1');let base='http://127.0.0.1:'+address.port;
 const sockets=[];
 async function request(path,method,body,cookie){const r=await fetch(base+path,{method,headers:{Origin:base,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:body?JSON.stringify(body):undefined});return{status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function socket(cookie){const s=new WebSocket(base.replace('http','ws')+'/ws',{headers:{Origin:base,Cookie:cookie}}),frames=[];s.on('message',d=>frames.push(JSON.parse(d)));await new Promise((r,j)=>{s.once('open',r);s.once('error',j)});sockets.push(s);return{s,frames};}
 async function wait(c,predicate){for(let i=0;i<300;i++){const m=[...c.frames].reverse().find(predicate);if(m)return m;await new Promise(r=>setTimeout(r,10));}throw new Error('PG WebSocket timeout');}
 try{
  assert.equal(svc.storage,'postgres');await assert.rejects(createApplication({databaseUrl:url}),/Another game server/);
  const a=await request('/api/auth/register','POST',{login:'pga',nickname:'ПервыйPG',password:'postgres-test-only'}),b=await request('/api/auth/register','POST',{login:'pgb',nickname:'ВторойPG',password:'postgres-test-only'});assert.equal(a.status,201);assert.equal(b.status,201);
  const wa=await socket(a.cookie),wb=await socket(b.cookie);await wait(wa,m=>m.type==='state');await wait(wb,m=>m.type==='state');
  wa.s.send(JSON.stringify({type:'queue_join'}));await wait(wa,m=>m.queued);wb.s.send(JSON.stringify({type:'queue_join'}));const m=(await wait(wa,m=>m.match)).match;
  wa.s.send(JSON.stringify({type:'answer',matchId:m.id,round:1,value:0}));await wait(wa,m=>m.match?.myAnswer===0);
  for(const s of sockets)s.terminate();await svc.close();svc=await createApplication({databaseUrl:url,game:{countdownMs:0,roundMs:30000}});address=await svc.listen(0,'127.0.0.1');base='http://127.0.0.1:'+address.port;
  const me=await request('/api/me','GET',undefined,a.cookie);assert.equal(me.body.user.id,a.body.user.id);
  const back=await socket(a.cookie),restored=(await wait(back,m=>m.match)).match;assert.equal(restored.id,m.id);assert.equal(restored.myAnswer,0);assert.equal(restored.round,1);
  const rows=await db.query('SELECT payload FROM city_game_state WHERE id=1');assert.equal(Object.keys(rows.rows[0].payload.users).length,2);assert.ok(rows.rows[0].payload.users[a.body.user.id].passwordHash.startsWith('$argon2id$'));
 }finally{for(const s of sockets)s.terminate();await svc.close();await db.end();}
});
