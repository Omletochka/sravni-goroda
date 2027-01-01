"""Native viewport recording through visible UI controls, disposable staging accounts only."""
import asyncio,json,time,os
from pathlib import Path
from playwright.async_api import async_playwright
ROOT=Path(__file__).resolve().parents[1];OUT=Path(os.environ.get('BROWSER_OUTPUT',str(ROOT/'.artifacts/recording36')));OUT.mkdir(parents=True,exist_ok=True);BASE=os.environ.get('BASE_URL','http://127.0.0.1:3066')
async def main():
 async with async_playwright() as p:
  b=await p.chromium.launch(headless=True,args=['--no-sandbox','--use-angle=swiftshader','--enable-webgl','--ignore-gpu-blocklist','--enable-unsafe-swiftshader'])
  c=await b.new_context(viewport={'width':1440,'height':1000},record_video_dir=str(OUT/'video-raw'),record_video_size={'width':1440,'height':1000},reduced_motion='reduce')
  await c.add_init_script("localStorage.setItem('sg.preferences.v3.1',JSON.stringify({sound:false}))")
  stamp=str(time.time_ns())[-10:];r=await c.request.post(BASE+'/api/auth/register',headers={'Origin':BASE},data={'login':'video'+stamp,'nickname':'Курьер'+stamp,'password':'video-local-qa-only'});assert r.status==201, await r.text()
  pg=await c.new_page();frames=[];errors=[];pg.on('pageerror',lambda e:errors.append(str(e)));pg.on('websocket',lambda ws:ws.on('framereceived',lambda d:frames.append(json.loads(d))))
  def room():
   for f in frames[::-1]:
    if f.get('type') in ['state','courier_state']:return f.get('courier')
  async def wait(pred,timeout=45):
   end=time.monotonic()+timeout
   while time.monotonic()<end:
    r=room()
    if r and pred(r):return r
    await asyncio.sleep(.06)
   await pg.screenshot(path=str(OUT/'video-failure.png'),full_page=True)
   raise RuntimeError('Timeout '+str(room())+' '+await pg.locator('#toast').inner_text())
  await pg.goto(BASE+'/couriers.html?with=bot');await pg.locator('[data-do=practice]').wait_for();await pg.locator('#crDestination').select_option(label='Эйфелева башня');await pg.locator('#setup').scroll_into_view_if_needed();await asyncio.sleep(2);await pg.locator('[data-do=practice]').click();r=await wait(lambda r:r['phase']=='lobby' and all(p['loaded'] for p in r['players']));await pg.locator('[data-do=ready]').click();await wait(lambda r:r['phase']=='playing');await pg.locator('#crGuide').scroll_into_view_if_needed();await asyncio.sleep(2);await pg.screenshot(path=str(OUT/'courier-game.png'),full_page=True)
  transitions=0;clicks=[];started=time.monotonic()
  while room()['phase']=='playing':
   r=room();guide=r['scene']['guide'];assert guide
   if r['scene'].get('marker'):
    # UI help rotates to the object only; the actual green panorama marker is clicked.
    await pg.locator('[data-do=face]').click();await pg.locator('#crPanorama').scroll_into_view_if_needed();await asyncio.sleep(1)
    marker=pg.locator('.cr-arrival-hotspot');await marker.wait_for(state='visible');await marker.click();await pg.locator('#crConfirm').wait_for();await asyncio.sleep(1.3);stage=r['stageIndex'];await pg.locator('#crConfirm').click();await wait(lambda r:r['stageIndex']>stage);clicks.append({'stage':stage+1,'node':r['scene']['id'],'panoramaMarkerClicked':True});await asyncio.sleep(1);continue
   # Follow the visible live relative command. No server movement commands, no route jumps.
   for _ in range(8):
    text=await pg.locator('#crGuideText').inner_text()
    if text.startswith('Пройди'):break
    side='back' if 'назад' in text else 'right' if 'направо' in text else 'left'
    await pg.locator('[data-do=turn][data-value='+side+']').click();await asyncio.sleep(.55)
   else:raise RuntimeError('Cannot align '+text)
   old=r['revision'];await pg.locator('#crForward').click();await wait(lambda r:r['revision']>old and all(p['loaded'] for p in r['players']));transitions+=1;await asyncio.sleep(1.3);print('STEP',transitions,flush=True)
   if transitions>100:raise RuntimeError('Route loop')
  final=room();assert final['reason']=='completed';await pg.locator('.cr-result').scroll_into_view_if_needed();await asyncio.sleep(5);await pg.screenshot(path=str(OUT/'courier-completed.png'),full_page=True)
  report={'passed':True,'route':final['route'],'steps':transitions,'objectClicks':clicks,'stages':final['stageIndex'],'reason':final['reason'],'seconds':round(time.monotonic()-started,1),'errors':errors,'method':'Chromium viewport screen recording; all movement via visible turn/forward controls, all objects via green panorama marker and confirmation; no game API completion'}
  video=pg.video;await c.close();path=await video.path();report['video']=str(path);(OUT/'recording.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));print(json.dumps(report,ensure_ascii=False),flush=True);await b.close();assert not errors
asyncio.run(main())
