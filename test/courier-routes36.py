"""STAGING ONLY: full UI route runs with disposable accounts; never target production."""
import asyncio,json,time,os
from pathlib import Path
from playwright.async_api import async_playwright
ROOT=Path(__file__).resolve().parents[1];BASE=os.environ.get('BASE_URL','http://127.0.0.1:3066').rstrip('/');OUT=Path(os.environ.get('BROWSER_OUTPUT',str(ROOT/'.artifacts/routes36')));OUT.mkdir(parents=True,exist_ok=True);catalog=json.loads((ROOT/'lib/courier-catalog.json').read_text())
async def main():
 report={'passed':False,'routes':[],'errors':[],'assetRequests':0,'assetFailures':[]}
 async with async_playwright() as p:
  browser=await p.chromium.launch(headless=True,args=['--no-sandbox','--use-angle=swiftshader','--enable-webgl','--ignore-gpu-blocklist','--enable-unsafe-swiftshader'])
  async def suite(role,flat=False,routes=None):
   ctx=await browser.new_context(viewport={'width':1280,'height':960});await ctx.add_init_script("localStorage.setItem('sg.preferences.v3.1',JSON.stringify({sound:false}))")
   if flat:await ctx.add_init_script("HTMLCanvasElement.prototype.getContext=function(){return null;}")
   pg=await ctx.new_page();frames=[];pg.on('pageerror',lambda e:report['errors'].append(str(e)));pg.on('websocket',lambda ws:ws.on('framereceived',lambda d:frames.append(json.loads(d))))
   def response(r):
    if '/courier-scenes/' in r.url:
     report['assetRequests']+=1
     if r.status!=200:report['assetFailures'].append({'url':r.url,'status':r.status})
   pg.on('response',response)
   stamp=str(time.time_ns())[-10:];res=await ctx.request.post(BASE+'/api/auth/register',headers={'Origin':BASE},data={'login':('flat' if flat else 'route')+role+stamp,'nickname':('БотQA' if role=='navigator' else 'КурьерQA')+stamp,'password':'route-qa-only-password'});assert res.status==201
   def room():
    for f in frames[::-1]:
     if f.get('type') in ['state','courier_state']:return f.get('courier')
   async def wait(pred,timeout=40):
    end=time.monotonic()+timeout
    while time.monotonic()<end:
     r=room()
     if r and pred(r):return r
     await asyncio.sleep(.035)
    raise Exception('route UI timeout '+str(room())+' toast '+await pg.locator('#toast').inner_text())
   await pg.goto(BASE+'/couriers.html');await pg.locator('[data-do=practice]').wait_for()
   for route in routes or catalog['routes']:
    t=time.monotonic();await pg.locator('[data-do=level][data-value='+route['level']+']').click();await pg.locator('[data-do=setup-role][data-value='+role+']').click();await pg.locator('#crDestination').select_option(label=route['title']);await pg.locator('[data-do=practice]').click();r=await wait(lambda r:r['phase']=='lobby' and len(r['players'])==2 and all(p['loaded'] for p in r['players']));await pg.locator('[data-do=ready]').click();await wait(lambda r:r['phase']=='playing');transitions=0
    for to in route['path'][1:]:
     old=room()['revision'];await asyncio.sleep(.7)
     button=pg.locator('[data-do=move][data-value="'+to+'"]') if role=='courier' else pg.locator('[data-do=bot][data-value=next]');await button.click();r=await wait(lambda r:r['revision']>old and all(p['loaded'] for p in r['players']));assert r['scene']['id']==to;transitions+=1
     if r['scene'].get('marker'):
      if role=='courier':await pg.locator('[data-do=face]').click();await pg.locator('[data-do=arrival]').click();await pg.locator('#crConfirm').click()
      else:await pg.locator('[data-do=bot][data-value=confirm]').click()
      stage=r['stageIndex'];await wait(lambda r:r['stageIndex']>stage)
    r=await wait(lambda r:r['phase']=='finished');assert r['reason']=='completed';assert r['stageIndex']==len(route['stages']);entry={'route':route['id'],'role':role,'renderer':'flat-fallback' if flat else 'WebGL','transitions':transitions,'stages':r['stageIndex'],'seconds':round(time.monotonic()-t,1),'passed':True};report['routes'].append(entry);print(json.dumps(entry),flush=True);(OUT/'routes-progress.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));await pg.locator('[data-do=dismiss]').click();await pg.locator('[data-do=practice]').wait_for()
   await ctx.close()
  # All nine real UI courier routes; a separate human Navigator practice and a no-WebGL completion.
  selected=os.environ.get('ONLY_ROUTES','').split(',');
  for route in catalog['routes']:
   if not selected[0] or route['id'] in selected:await suite('courier',routes=[route])
  await suite('navigator',routes=[catalog['routes'][0]]);await suite('courier',flat=True,routes=[catalog['routes'][0]])
  await browser.close()
 report['passed']=not report['errors'] and not report['assetFailures'];(OUT/'routes.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));print('FINAL',json.dumps(report,ensure_ascii=False),flush=True);assert report['passed']
asyncio.run(main())
