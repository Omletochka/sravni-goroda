'use strict';
const {randomBytes,randomInt}=require('node:crypto');
const catalog=require('./world-catalog.json'),countries=catalog.countries;
const fail=(text,status=409)=>{const e=new Error(text);e.status=status;throw e;};
const MODES={capture:{title:'Захват мира',max:8},borders:{title:'Граница за границей',max:6}};
const BOT_LEVELS={easy:{label:'Спокойный',delay:8500,error:.3,skip:3},normal:{label:'Обычный',delay:5500,error:.12,skip:5},hard:{label:'Быстрый',delay:3200,error:.03,skip:0}};
const botName=(r,id)=>r.botIds?.includes(id)?'Бот · '+BOT_LEVELS[r.botLevel||'normal'].label:null;
const palette=['#68cfd5','#f3b76b','#b39af1','#ef8fa0','#96d478','#8aafff','#e0cf6e','#d09cd9'];
const sample=a=>a[randomInt(a.length)];
function init(s){s.worldRooms??={};}
function active(s,uid){return Object.values(s.worldRooms).find(r=>r.phase!=='finished'&&r.players.includes(uid)&&!r.dismissed.includes(uid)&&!r.retired?.includes(uid))||null;}
function current(s,uid){return active(s,uid)||Object.values(s.worldRooms).filter(r=>r.phase==='finished'&&r.players.includes(uid)&&!r.dismissed.includes(uid)).sort((a,b)=>b.finishedAt-a.finishedAt)[0]||null;}
function get(s,code,uid){const r=typeof code==='string'&&Object.hasOwn(s.worldRooms,code)?s.worldRooms[code]:null;if(!r||!r.players.includes(uid))fail('Комната не найдена или вы не участник.',403);return r;}
function neighbors(id,sea=false){return [...new Set([...(countries[id]?.landSteps||[]),...(sea?catalog.seaLinks.flatMap(([a,b])=>a===id?[b]:b===id?[a]:[]):[])])];}
function path(from,to,{sea=false,closed=[]}={}){const queue=[[from]],seen=new Set([from]);while(queue.length){const p=queue.shift(),v=p.at(-1);if(v===to)return p;for(const n of neighbors(v,sea))if(!seen.has(n)&&!closed.includes(n)){seen.add(n);queue.push([...p,n]);}}return null;}
function create(s,uid,msg,t){
 if(active(s,uid))fail('Сначала завершите текущую комнату.');if(!Object.hasOwn(MODES,msg.mode))fail('Неизвестный режим.',400);
 if(Object.keys(s.worldRooms).length>=1200)fail('Слишком много комнат. Попробуйте позже.',429);
 const settings=msg.settings||{};if(settings.names!==undefined&&typeof settings.names!=='boolean'||settings.sea!==undefined&&typeof settings.sea!=='boolean')fail('Некорректные правила.',400);
 const goal=[12,24,40].includes(settings.goal)?settings.goal:24,pace=[5,8,12].includes(settings.pace)?settings.pace:8;
 const code=randomBytes(12).toString('base64url'),r={code,mode:msg.mode,owner:uid,players:[uid],ready:[],phase:'lobby',settings:{goal,pace,names:settings.names!==false,sea:settings.sea===true},createdAt:t,lastActionAt:t,expiresAt:t+20*60000,dismissed:[],chat:[]};s.worldRooms[code]=r;return r;
}
function join(s,r,uid,t){if(r.practice||r.phase!=='lobby'||r.expiresAt<=t)fail('Комната закрыта.');if(r.players.includes(uid))fail('Вы уже в комнате.');if(r.players.length>=MODES[r.mode].max)fail('Комната заполнена.');if(active(s,uid))fail('Вы уже в другой комнате.');r.players.push(uid);r.dismissed=r.dismissed.filter(id=>id!==uid);r.lastActionAt=t;}
function ready(r,uid,t){if(r.phase!=='lobby'||r.expiresAt<=t)fail('Комната закрыта или игра уже началась.');r.ready=r.ready.includes(uid)?r.ready.filter(x=>x!==uid):[...r.ready,uid];r.lastActionAt=t;}
function fillTargets(r){const available=Object.keys(countries).filter(id=>!r.owners[id]&&!r.targets.includes(id));while(r.targets.length<3&&available.length){const i=randomInt(available.length);r.targets.push(available.splice(i,1)[0]);}}
function start(s,r,uid,t,online){
 if(uid!==r.owner)fail('Начинает создатель комнаты.',403);if(r.phase!=='lobby'||r.expiresAt<=t||r.players.length<2||!r.players.every(id=>online(id)&&r.ready.includes(id)))fail('Нужно от двух игроков, все в сети и готовы.');
 r.phase='playing';r.startedAt=t;r.lastActionAt=t;r.scores=Object.fromEntries(r.players.map(id=>[id,0]));r.retired=[];
 if(r.mode==='capture'){r.owners={};r.targets=[];r.cooldowns={};r.captured=0;r.deadline=t+6*60000;if(r.practice)r.botNextAt=t+BOT_LEVELS[r.botLevel].delay;r.missions=Object.fromEntries(r.players.map(id=>[id,sample(['Europe','Asia','Africa','Americas','Oceania'])]));fillTargets(r);}
 else{
  const candidates=Object.keys(countries).filter(id=>neighbors(id,r.settings.sea).length);
  let p;for(let i=0;i<300;i++){p=path(sample(candidates),sample(candidates),r.settings);if(p&&p.length>=5&&p.length<=10)break;p=null;}
  if(!p)fail('Не удалось подобрать достижимый маршрут. Попробуйте ещё.');
  r.start=p[0];r.finish=p.at(-1);r.checkpoint=p[Math.floor(p.length/2)];r.closed=[];
  const off=Object.keys(countries).filter(id=>!p.includes(id)&&neighbors(id,r.settings.sea).length);while(r.closed.length<Math.min(6,off.length)){const id=off.splice(randomInt(off.length),1)[0];if(id)r.closed.push(id);}
  if(!path(r.start,r.checkpoint,{...r.settings,closed:r.closed})||!path(r.checkpoint,r.finish,{...r.settings,closed:r.closed}))fail('Сценарий не прошёл проверку связности.');
  r.positions=Object.fromEntries(r.players.map(id=>[id,r.start]));r.paths=Object.fromEntries(r.players.map(id=>[id,[r.start]]));r.checked=[];r.plans={};r.turn=1;r.nextTick=t+r.settings.pace*1000;r.best=p.length-1;r.maxTurns=80;if(r.practice)planBots(r,t);
 }
}
function finish(s,r,reason,t,winners){if(r.phase==='finished')return;r.phase='finished';r.reason=reason;r.finishedAt=t;r.lastActionAt=t;if(!winners){const eligible=r.players.filter(id=>!r.retired?.includes(id)),max=Math.max(...eligible.map(id=>r.scores?.[id]||0));winners=eligible.filter(id=>(r.scores?.[id]||0)===max);}r.winners=winners;
 if(!r.archived&&r.startedAt){r.archived=true;for(const id of r.players){const u=s.users[id];if(!u)continue;u.worldHistory??=[];u.worldHistory.unshift({id:r.code,mode:r.mode,title:MODES[r.mode].title,finishedAt:t,durationSec:Math.max(0,Math.round((t-r.startedAt)/1000)),score:r.scores?.[id]||0,outcome:winners.includes(id)?winners.length>1?'draw':'won':'lost',reason,practice:!!r.practice,botLevel:r.botLevel||null,players:r.players.map(p=>botName(r,p)||s.users[p]?.nickname||'Игрок'),path:r.paths?.[id]||null,settings:r.settings});u.worldHistory=u.worldHistory.slice(0,50);}}
}
function claim(s,r,uid,msg,t){if(r.phase!=='playing'||r.mode!=='capture'||r.retired.includes(uid))fail('Захват недоступен.');if(!Object.hasOwn(countries,msg.country))fail('Неизвестная страна.',400);if((r.cooldowns[uid]||0)>t)fail('После ошибки действует короткая пауза.');
 if(r.owners[msg.country]||!r.targets.includes(msg.country)){r.cooldowns[uid]=t+3000;r.lastActionAt=t;return {ok:true,correct:false};}
 const chained=countries[msg.country].neighbors.some(n=>r.owners[n]===uid),mission=countries[msg.country].region===r.missions[uid];r.scores[uid]+=100+(chained?25:0)+(mission?20:0);r.owners[msg.country]=uid;r.targets=r.targets.filter(id=>id!==msg.country);r.captured++;r.lastActionAt=t;r.lastCapture={uid,country:msg.country,chained,mission};if(r.captured>=r.settings.goal)finish(s,r,'completed',t);else fillTargets(r);return {ok:true,correct:true};}
function plan(r,uid,country,t){if(r.phase!=='playing'||r.mode!=='borders'||r.retired.includes(uid))fail('Ход недоступен.');if(t>=r.nextTick)fail('Такт завершён. Дождитесь нового.');if(country!==r.positions[uid]&&(!neighbors(r.positions[uid],r.settings.sea).includes(country)||r.closed.includes(country)))fail('Можно перейти только в доступную соседнюю страну.',400);r.plans[uid]=country;r.lastActionAt=t;}
function leave(s,r,uid,t){if(r.practice&&uid===r.owner){finish(s,r,'leave',t,[]);if(!r.dismissed.includes(uid))r.dismissed.push(uid);return;}if(r.phase==='lobby'){r.players=r.players.filter(x=>x!==uid);r.ready=r.ready.filter(x=>x!==uid);if(!r.players.length){finish(s,r,'closed',t,[]);return;}if(r.owner===uid)r.owner=r.players[0];r.dismissed.push(uid);return;}
 if(r.phase==='playing'&&!r.retired.includes(uid)){r.retired.push(uid);const left=r.players.filter(id=>!r.retired.includes(id));if(left.length<=1)finish(s,r,'leave',t,left);}if(!r.dismissed.includes(uid))r.dismissed.push(uid);}
function needsTick(r,t){return r.phase==='lobby'?t>=r.expiresAt:r.phase==='playing'?(r.mode==='capture'?(t>=r.deadline||r.practice&&t>=r.botNextAt):t>=r.nextTick):t-r.finishedAt>86400000;}
function tick(s,t,online){for(const [code,r] of Object.entries(s.worldRooms)){
 if(r.phase==='finished'){if(t-r.finishedAt>86400000)delete s.worldRooms[code];continue;}
 if(r.phase==='lobby'){if(t>=r.expiresAt)finish(s,r,'expired',t,[]);continue;}
 if(r.mode==='capture'){if(t>=r.deadline)finish(s,r,'time',t);else if(r.practice&&t>=r.botNextAt){const level=BOT_LEVELS[r.botLevel],bot=r.botIds[0];if(online(r.owner)){const wrong=Math.random()<level.error,options=wrong?Object.keys(countries).filter(id=>!r.owners[id]&&!r.targets.includes(id)):r.targets;const chosen=sample(options.length?options:r.targets);if(chosen&&(r.cooldowns[bot]||0)<=t)claim(s,r,bot,{country:chosen},t);}r.botNextAt=t+level.delay;}continue;}
 if(t<r.nextTick)continue;
 if(r.practice&&!online(r.owner)){r.nextTick=t+r.settings.pace*1000;continue;}
 // Only one turn after a restart/suspension: never replay a burst of offline turns.
 for(const uid of r.players){if(r.retired.includes(uid)||!(r.botIds?.includes(uid)||online(uid)))continue;const to=r.plans[uid];if(to&&to!==r.positions[uid]&&!r.closed.includes(to)&&neighbors(r.positions[uid],r.settings.sea).includes(to)){r.positions[uid]=to;r.paths[uid].push(to);r.scores[uid]++;}if(r.positions[uid]===r.checkpoint&&!r.checked.includes(uid))r.checked.push(uid);}
 const winners=r.players.filter(id=>!r.retired.includes(id)&&r.positions[id]===r.finish&&r.checked.includes(id));
 if(winners.length)finish(s,r,'completed',t,winners);else if(r.turn>=r.maxTurns||t-r.lastActionAt>15*60000)finish(s,r,'timeout',t,[]);else{r.turn++;r.plans={};r.nextTick=t+r.settings.pace*1000;if(r.practice)planBots(r,t);}
 }}
function summary(r){return {practice:!!r.practice,botLevel:r.botLevel||null,code:r.code,mode:r.mode,title:MODES[r.mode].title,phase:r.phase,players:r.players.length,max:MODES[r.mode].max,settings:r.settings,expiresAt:r.expiresAt};}
function view(s,r,uid,online){if(!r)return null;const v={...summary(r),owner:r.owner===uid,mine:uid,players:r.players.map((id,i)=>({id,nickname:botName(r,id)||s.users[id]?.nickname||'Игрок',bot:!!r.botIds?.includes(id),ready:r.ready.includes(id),online:r.botIds?.includes(id)||online(id),color:palette[i],score:r.scores?.[id]||0,retired:r.retired?.includes(id)||false,position:r.positions?.[id],path:r.paths?.[id],checkpoint:r.checked?.includes(id)||false})),startedAt:r.startedAt,finishedAt:r.finishedAt,reason:r.reason,winners:r.winners,chat:r.chat||[]};
 if(r.mode==='capture')Object.assign(v,{owners:r.owners||{},targets:r.targets||[],captured:r.captured||0,cooldownUntil:r.cooldowns?.[uid]||0,mission:r.missions?.[uid],deadline:r.deadline,lastCapture:r.lastCapture});
 else Object.assign(v,{start:r.start,finish:r.finish,checkpoint:r.checkpoint,closed:r.closed||[],turn:r.turn,nextTick:r.nextTick,planned:r.plans?.[uid]||null,neighbors:r.positions?neighbors(r.positions[uid],r.settings.sea).filter(id=>!r.closed.includes(id)):[],best:r.best,seaLinks:r.settings.sea?catalog.seaLinks:[]});return v;}
function planBots(r,t){for(const id of r.botIds||[]){const level=BOT_LEVELS[r.botLevel],skip=level.skip&&r.turn%level.skip===0,target=r.checked.includes(id)?r.finish:r.checkpoint,p=path(r.positions[id],target,{...r.settings,closed:r.closed});const to=skip?r.positions[id]:p?.[1]||r.positions[id];plan(r,id,to,Math.min(t,r.nextTick-1));}}
function practice(s,uid,msg,t,online){if(!Object.hasOwn(BOT_LEVELS,msg.botLevel||'normal'))fail('Выберите сложность бота.',400);const r=create(s,uid,msg,t);r.practice=true;r.botLevel=msg.botLevel||'normal';r.botIds=['world-bot:'+r.code];r.players.push(...r.botIds);r.ready=[...r.players];start(s,r,uid,t,id=>r.botIds.includes(id)||online(id));return r;}
module.exports={practice,planBots,BOT_LEVELS,botName,catalog,countries,MODES,palette,init,active,current,get,neighbors,path,create,join,ready,start,claim,plan,leave,finish,tick,needsTick,summary,view,fail};
