"""Disposable local/staging browser checks. Never run against the production account database."""
import asyncio,json,time,os
from pathlib import Path
from playwright.async_api import async_playwright
ROOT=Path(__file__).resolve().parents[1];BASE=os.environ.get('BASE_URL','http://127.0.0.1:3066');OUT=Path(os.environ.get('BROWSER_OUTPUT','/home/user/v36-qa/browser'));OUT.mkdir(parents=True,exist_ok=True)
async def main():
 report={'passed':False,'checks':[],'errors':[],'accessibility':[]};axe=(ROOT/'node_modules/axe-core/axe.min.js').read_text();frames={}
 async with async_playwright() as p:
  browser=await p.chromium.launch(headless=True,args=['--no-sandbox','--use-angle=swiftshader','--enable-webgl','--ignore-gpu-blocklist','--enable-unsafe-swiftshader','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream'])
  async def audit(pg,label):
   await pg.wait_for_timeout(700);await pg.evaluate(axe);v=await pg.evaluate("async()=>{const r=await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}});return r.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>n.target)}))}");report['accessibility'].append({'page':label,'violations':v});print('AUDIT',label,json.dumps(v),flush=True)
  async def page(label,auth=True):
   c=await browser.new_context(viewport={'width':1440,'height':1000},permissions=['microphone']);await c.add_init_script("localStorage.setItem('sg.preferences.v3.1',JSON.stringify({sound:false}))")
   if auth:
    stamp=str(time.time_ns())[-10:];r=await c.request.post(BASE+'/api/auth/register',headers={'Origin':BASE},data={'login':label+stamp,'nickname':label+stamp,'password':'browser36-local-qa-only'});assert r.status==201,await r.text()
   pg=await c.new_page();frames[pg]=[];pg.on('pageerror',lambda e:report['errors'].append(str(e)));pg.on('websocket',lambda ws:ws.on('framereceived',lambda d:frames[pg].append(json.loads(d))));return c,pg
  def room(pg,key):
   for f in frames[pg][::-1]:
    if f.get('type')=='state' or key=='courier' and f.get('type')=='courier_state':return f.get(key)
  async def wait(pg,key,pred,timeout=45):
   end=time.monotonic()+timeout
   while time.monotonic()<end:
    r=room(pg,key)
    if r and pred(r):return r
    await asyncio.sleep(.075)
   await pg.screenshot(path=str(OUT/'timeout.png'),full_page=True);raise RuntimeError('Timeout '+key+' '+str(room(pg,key)))
  cg,g=await page('Guest',False);await g.goto(BASE+'/#home');await g.locator('.modes .mode-card').first.wait_for();assert await g.locator('.modes .mode-card').count()==3;assert 'Дуэль' not in await g.locator('body').inner_text();await g.goto(BASE+'/#online');await g.locator('.mp-card').first.wait_for();assert await g.locator('.mp-card').count()==4;await audit(g,'multiplayer-hub-dark');await g.screenshot(path=str(OUT/'hub-desktop.png'),full_page=True);await g.set_viewport_size({'width':390,'height':844});assert await g.evaluate('document.documentElement.scrollWidth<=innerWidth+1');await g.locator('#themeBtn').click();await audit(g,'multiplayer-hub-mobile-light');await g.screenshot(path=str(OUT/'hub-mobile.png'),full_page=True);await g.locator('[data-action=bot-start]').click();await g.locator('#answerInput').wait_for();assert '#numbers' in g.url;await g.locator('#answerInput').fill('0');await g.locator('#answerForm button').click();await g.goto(BASE+'/#solo');await g.locator('[data-action=solo-next]').click();await g.locator('[data-action=solo-answer]').first.click();await g.locator('.solo-feedback').wait_for();await g.goto(BASE+'/#compare');await g.locator('h1').wait_for();report['checks'].append('Guest: 3 home sections, 4 multiplayer cards, mobile/light, number bot answer, solo answer, compare');await cg.close()
  c,a=await page('WorldBot');cat=await(await c.request.get(BASE+'/api/world/catalog')).json()
  for mode in ['capture','borders']:
   await a.goto(BASE+'/world.html?mode='+mode+'&play=bot');await a.locator('[data-act=practice]').wait_for();await audit(a,mode+'-setup');await a.locator('#botLevel').select_option('hard');await a.locator('[data-act=practice]').click();r=await wait(a,'world',lambda r:r['phase']=='playing');assert r['practice'];assert any(x['bot'] for x in r['players']);await a.locator('#worldMap .leaflet-interactive').first.wait_for();await audit(a,mode+'-bot-active');await a.screenshot(path=str(OUT/(mode+'-bot.png')),full_page=True)
   if mode=='capture':
    id=r['targets'][0];await a.locator('#worldMap [aria-label="'+cat['countries'][id]['name']+'"]').first.dispatch_event('click');await wait(a,'world',lambda r:id in r['owners']);await wait(a,'world',lambda r:any(uid!=r['mine'] for uid in r['owners'].values()),20);await a.reload();await wait(a,'world',lambda r:r['phase']=='playing' and r['captured']>=2);a.once('dialog',lambda d:d.accept());await a.locator('[data-act=leave]').click();await a.locator('[data-act=practice]').wait_for()
   else:
    # Find a legal shortest path via the obligatory checkpoint; choose every move through UI.
    def path(fr,to,r):
     seen={fr};q=[[fr]]
     while q:
      p=q.pop(0)
      if p[-1]==to:return p
      for n in cat['countries'][p[-1]]['landSteps']:
       if n not in seen and n not in r['closed']:seen.add(n);q.append(p+[n])
    sequence=path(r['start'],r['checkpoint'],r)[1:]+path(r['checkpoint'],r['finish'],r)[1:]
    for n in sequence:
     if room(a,'world')['phase']=='finished':break
     turn=room(a,'world')['turn'];await a.locator('[data-act=plan][data-country='+n+']').click();await wait(a,'world',lambda r:r['planned']==n or r['phase']=='finished');await wait(a,'world',lambda r:r['phase']=='finished' or r['turn']>turn,15)
    r=await wait(a,'world',lambda r:r['phase']=='finished');assert r['reason']=='completed';await a.locator('[data-act=dismiss]').click();await a.locator('[data-act=practice]').wait_for()
   report['checks'].append(mode+': real WS bot starts, autonomous moves, human UI interaction and history/exit');print('PASS',mode,flush=True)
  await c.close()
  # Numeric room links: both new nested links and pre-3.6 #online invitations.
  cn,n=await page('NumberA');cm,m=await page('NumberB');await n.goto(BASE+'/#numbers');await n.locator('#connection.ok').wait_for();await n.locator('[data-action=room-setup]').click();await n.locator('#roomForm button[type=submit]').click();await n.locator('#roomLink').wait_for();link=await n.locator('#roomLink').input_value();assert '#numbers?' in link;legacy=link.replace('#numbers?','#online?');await m.goto(legacy);await m.locator('[data-action=room-join]').click();await n.locator('#answerInput').wait_for();await m.locator('#answerInput').wait_for();assert '#numbers' in n.url and '#numbers' in m.url;await n.locator('#answerInput').fill('0');await n.locator('#answerSubmit').click();await n.locator('.wait-box').wait_for();report['checks'].append('Numeric humans: UI create, new #numbers link, legacy #online link joins into actual match on both sides, accepted answer');n.once('dialog',lambda d:d.accept());await n.locator('[data-action=leave-match]').click();await cn.close();await cm.close()
  # Preserve two-human creation, chat, role-specific commands, opt-in voice and reconnect.
  ca,a=await page('CourierA');cb,b=await page('CourierB');await a.goto(BASE+'/couriers.html');await a.locator('[data-do=create]').click();r=await wait(a,'courier',lambda r:r['phase']=='lobby');await b.goto(BASE+'/couriers.html#room='+r['code']);await b.locator('[data-do=join]').click();await wait(a,'courier',lambda r:len(r['players'])==2 and all(x['loaded'] for x in r['players']),60);await a.locator('[data-do=ready]').click();await b.locator('[data-do=ready]').click();await wait(a,'courier',lambda r:r['phase']=='playing');assert await a.locator('[data-do=signal][data-value=left]').count()==0;assert await b.locator('[data-do=signal][data-value=left]').count()==1;await a.locator('#crChatInput').fill('<b>Привет!</b>');await a.locator('#crChatForm button').click();await b.locator('#crChatLog').get_by_text('<b>Привет!</b>',exact=False).wait_for();assert await b.locator('#crChatLog b b').count()==0;await a.locator('[data-do=voice]').click();await b.locator('[data-do=voice]').click();await a.locator('#crVoiceStatus').get_by_text('Голос подключён',exact=False).wait_for(timeout=35000);await a.locator('[data-do=voice]').click();await a.locator('#crVoiceStatus').get_by_text('Голос выключен',exact=True).wait_for();await audit(a,'courier-human-active');await audit(b,'navigator-human-active');await a.locator('[data-do=move]').first.click();await wait(a,'courier',lambda r:r['revision']>0 and all(x['loaded'] for x in r['players']),60);await a.reload();await wait(a,'courier',lambda r:r['revision']>0 and all(x['loaded'] for x in r['players']),60);await a.set_viewport_size({'width':390,'height':844});assert await a.evaluate('document.documentElement.scrollWidth<=innerWidth+1');await audit(a,'courier-mobile');await a.screenshot(path=str(OUT/'courier-mobile.png'),full_page=True);await a.locator('[data-do=leave]').click();await a.locator('#crLeaveConfirm').click();await wait(b,'courier',lambda r:r['phase']=='finished');report['checks'].append('Courier humans: invitation, roles, text escaping, opt-in fake-device WebRTC, microphone stop, UI move/reload, mobile, leave');await ca.close();await cb.close();await browser.close()
 report['passed']=not report['errors'] and all(not x['violations'] for x in report['accessibility']);(OUT/'smoke.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));print(json.dumps(report,ensure_ascii=False,indent=2),flush=True);assert report['passed']
asyncio.run(main())
