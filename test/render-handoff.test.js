'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {startHandoff}=require('../lib/render-handoff');
const {createApplication}=require('../server');
const {WebSocket}=require('ws');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const base=s=>'http://127.0.0.1:'+s.server.address().port;
const logs=()=>({messages:[],log(s){this.messages.push(s);},error(s){this.messages.push(s);}});
const busy=()=>{const e=new Error('Already owned');e.code='SG_STORE_BUSY';return e;};
async function until(fn,ms=5000){const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await pause(15);}throw Error('condition timeout');}

test('Render handoff: opt-in PostgreSQL only; no fake ready DB response',async()=>{
 await assert.rejects(startHandoff({createApplication,applicationOptions:{databaseUrl:''}}),/PostgreSQL/);
 const logger=logs();let attempts=0;
 const h=await startHandoff({createApplication:async()=>{attempts++;throw busy();},applicationOptions:{databaseUrl:'not-used-by-fake'},port:0,host:'127.0.0.1',retryMs:20,waitTimeoutMs:2000,logger});
 try{
  await until(()=>h.phase==='waiting_for_database');
  const live=await fetch(base(h)+'/livez');assert.equal(live.status,200);assert.equal((await live.json()).ready,false);
  for(const path of ['/healthz','/readyz','/api/me','/api/auth/register']){const r=await fetch(base(h)+path,{method:path.includes('register')?'POST':'GET'});assert.equal(r.status,503);assert.equal((await r.json()).ready,false);assert.equal(r.headers.get('set-cookie'),null);assert.equal(r.headers.get('cache-control'),'no-store');}
  const r=await fetch(base(h)+'/');assert.equal(r.status,503);assert.match(await r.text(),/Сайт обновляется/);
  await new Promise((resolve,reject)=>{const ws=new WebSocket(base(h).replace('http','ws')+'/ws');ws.once('open',()=>{ws.terminate();reject(Error('standby accepted a WebSocket'));});ws.once('unexpected-response',(_req,res)=>{assert.equal(res.statusCode,503);res.resume();ws.terminate();resolve();});ws.on('error',()=>{});});
  assert.ok(attempts>=1);
 }finally{await h.close();}
 const count=attempts;await pause(50);assert.equal(attempts,count);await assert.rejects(h.ready);assert.equal(h.phase,'stopping');
});

test('Render handoff: bounded wait fails closed and keeps credentials out of diagnostics',async()=>{
 const logger=logs();
 const h=await startHandoff({createApplication:async()=>{throw busy();},applicationOptions:{databaseUrl:'unused-secret-url'},port:0,host:'127.0.0.1',retryMs:15,waitTimeoutMs:55,logger});
 await assert.rejects(h.ready,e=>e.code==='SG_HANDOFF_TIMEOUT');assert.equal(h.phase,'failed');assert.doesNotMatch(logger.messages.join('\n'),/unused-secret-url/);await h.close();
});

test('Render handoff: non-ownership errors are not retried or reported as live',async()=>{
 const logger=logs();let attempts=0;
 const h=await startHandoff({createApplication:async()=>{attempts++;const e=new Error('postgresql://private-password@private-host');e.code='ECONNREFUSED';throw e;},applicationOptions:{databaseUrl:'unused'},port:0,host:'127.0.0.1',logger});
 await assert.rejects(h.ready,e=>e.code==='ECONNREFUSED');assert.equal(attempts,1);assert.equal(h.phase,'failed');assert.doesNotMatch(logger.messages.join('\n'),/password|private-host|postgresql:\/\//);await h.close();
});

test('Render handoff PostgreSQL: old/new overlap, single writer, late primary save, cookie+WS recovery and a second handoff',{skip:!process.env.PG_TEST_URL},async()=>{
 const url=process.env.PG_TEST_URL;assert.ok(new URL(url).pathname.endsWith('_test'),'Use an isolated test database.');
 const {Client}=require('pg'),db=new Client({connectionString:url});await db.connect();await db.query('DROP TABLE IF EXISTS city_game_state');
 let old,a,b,ws;
 async function req(origin,path,body,cookie){const r=await fetch(origin+path,{method:body?'POST':'GET',headers:{Origin:origin,...(body?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{})},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 const register=(origin,login)=>req(origin,'/api/auth/register',{login,nickname:login,password:'handoff-test-password'});
 async function lockCount(){return Number((await db.query("SELECT count(*) AS n FROM pg_locks WHERE locktype='advisory' AND classid=1936879209 AND objid=2 AND granted")).rows[0].n);}
 try{
  old=await createApplication({databaseUrl:url});const addr=await old.listen(0,'127.0.0.1'),oldBase='http://127.0.0.1:'+addr.port;
  const first=await register(oldBase,'handoffFirst');assert.equal(first.status,201);
  // Let the original process complete its initial housekeeping before snapshot comparison.
  await pause(300);const before=(await db.query('SELECT payload, updated_at FROM city_game_state WHERE id=1')).rows[0];
  a=await startHandoff({createApplication,applicationOptions:{databaseUrl:url},port:0,host:'127.0.0.1',retryMs:35,waitTimeoutMs:10000,logger:logs()});
  b=await startHandoff({createApplication,applicationOptions:{databaseUrl:url},port:0,host:'127.0.0.1',retryMs:35,waitTimeoutMs:10000,logger:logs()});
  await until(()=>a.phase==='waiting_for_database'&&b.phase==='waiting_for_database');
  assert.equal(await lockCount(),1);
  const after=(await db.query('SELECT payload, updated_at FROM city_game_state WHERE id=1')).rows[0];assert.deepEqual(after,before,'standby must not write or initialize a blank state');
  // A state change accepted AFTER both replacements started must survive their eventual load.
  const late=await register(oldBase,'handoffLate');assert.equal(late.status,201);
  await old.close();old=null;
  const winner=await Promise.race([a.ready.then(()=>a),b.ready.then(()=>b)]),other=winner===a?b:a;
  assert.equal(await lockCount(),1);assert.equal(other.phase,'waiting_for_database');
  assert.equal((await req(base(other),'/healthz')).status,503);
  assert.equal((await req(base(winner),'/healthz')).body.version,'3.4.0-test.2');
  assert.equal((await req(base(winner),'/readyz')).status,200);
  assert.equal((await req(base(winner),'/livez')).body.ready,true);
  assert.equal((await req(base(winner),'/api/me',undefined,late.cookie)).body.user.id,late.body.user.id);
  ws=new WebSocket(base(winner).replace('http','ws')+'/ws',{headers:{Origin:base(winner),Cookie:first.cookie}});
  const frame=await new Promise((resolve,reject)=>{ws.once('error',reject);ws.on('message',data=>{const j=JSON.parse(data);if(j.type==='state')resolve(j);});});assert.equal(frame.user.id,first.body.user.id);ws.terminate();ws=null;
  const third=await register(base(winner),'handoffThird');assert.equal(third.status,201);
  await winner.close();await other.ready;assert.equal(await lockCount(),1);
  assert.equal((await req(base(other),'/api/me',undefined,third.cookie)).body.user.id,third.body.user.id);
  const final=(await db.query('SELECT payload FROM city_game_state WHERE id=1')).rows[0].payload;assert.equal(Object.keys(final.users).length,3);
 }finally{ws?.terminate();await a?.close();await b?.close();await old?.close();await db.end();}
});
