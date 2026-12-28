"""UI regression for v3. Uses real CSP; mocked OSM responses avoid automated tile traffic.
Run against a staging server: BASE_URL=http://localhost:3010 python test/design.py
"""
import os,json,base64
from pathlib import Path
from playwright.sync_api import sync_playwright
BASE=os.environ.get('BASE_URL','http://localhost:3000').rstrip('/')
OUT=Path(os.environ.get('BROWSER_OUTPUT',str(Path(__file__).resolve().parents[1]/'.artifacts')));OUT.mkdir(parents=True,exist_ok=True)
checks=[];errors=[]
def check(name,value=True):
 assert value,name
 checks.append(name)
png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j/hoAAAAASUVORK5CYII=')
with sync_playwright() as p:
 b=p.chromium.launch();ctx=b.new_context(viewport={'width':1440,'height':1000},color_scheme='light');page=ctx.new_page()
 ctx.add_init_script('''(()=>{window.__tones=0;const A=window.AudioContext;if(A)window.AudioContext=class extends A{createOscillator(){const o=super.createOscillator(),start=o.start.bind(o);o.start=(...a)=>{window.__tones++;return start(...a)};return o}};})();''')
 page.on('pageerror',lambda e:errors.append(str(e)))
 response=page.goto(BASE,wait_until='networkidle');page.wait_for_selector('.hero')
 check('Referrer policy permits genuine cross-origin origin identification',response.headers.get('referrer-policy')=='strict-origin-when-cross-origin')
 check('Dark theme is the default even on a light operating system',page.locator('html').get_attribute('data-theme')=='dark')
 check('Sound is enabled by default but no audio plays before interaction',page.evaluate('UX.prefs.sound && window.__tones === 0'))
 page.locator('#themeBtn').click();check('Theme button enables light mode',page.locator('html').get_attribute('data-theme')=='light')
 page.reload(wait_until='networkidle');check('Light mode persists after reload',page.locator('html').get_attribute('data-theme')=='light');page.locator('#themeBtn').click()
 page.screenshot(path=str(OUT/'v3-home-dark.png'),full_page=True)
 for theme in ['dark','light']:
  if page.locator('html').get_attribute('data-theme')!=theme:page.locator('#themeBtn').click()
  for route in ['home','compare','solo','online']:
   page.goto(BASE+'/#'+route,wait_until='networkidle');page.wait_for_selector('h1')
   check(theme+' '+route+' has no horizontal overflow at 1440px',page.evaluate('document.documentElement.scrollWidth===innerWidth'))
   check(theme+' '+route+' has a themed page background',page.evaluate('getComputedStyle(document.documentElement).colorScheme')==theme)
  page.goto(BASE+'/#compare',wait_until='networkidle');page.wait_for_selector('.metric');page.screenshot(path=str(OUT/('v3-compare-'+theme+'.png')),full_page=True)
  for width in [320,390,768]:
   page.set_viewport_size({'width':width,'height':850})
   for route in ['home','compare','online']:
    page.goto(BASE+'/#'+route,wait_until='networkidle');page.wait_for_selector('h1')
    check(theme+' '+route+' fits '+str(width)+'px',page.evaluate('document.documentElement.scrollWidth===innerWidth'))
   if width==390:page.screenshot(path=str(OUT/('v3-online-mobile-'+theme+'.png')),full_page=True)
  page.set_viewport_size({'width':1440,'height':1000})
 page.goto(BASE+'/#compare',wait_until='networkidle');before=page.locator('#cityA').input_value();second=page.locator('#cityB').input_value();page.locator('[data-action=swap-cities]').click()
 check('Swap updates selected cities',page.locator('#cityA').input_value()==second and page.locator('#cityB').input_value()==before)
 # Map HTTP failure: valid error-image response must not be displayed as a map.
 requests=[]
 def tile(route):
  requests.append(route.request.all_headers());route.fulfill(status=403,body=png,headers={'Content-Type':'image/png','Access-Control-Allow-Origin':'*','Cache-Control':'max-age=3600'})
 page.route('https://tile.openstreetmap.org/**',tile)
 page.locator('[data-action=compare-tab][data-tab=map]').click();page.wait_for_selector('.map-status')
 check('OSM requests contain the real site Referer',bool(requests) and all(r.get('referer')==BASE+'/' for r in requests))
 check('403 PNG tiles are removed instead of showing repeated access-blocked images',page.locator('.leaflet-tile-pane img').count()==0)
 check('Unavailable tiles retain two city markers and coordinate links',page.locator('.leaflet-interactive').count()==2 and page.locator('.map-fallback a').count()==2)
 page.locator('[data-action=map-expand]').click();check('Map can expand',page.locator('.map-expanded').count()==1)
 page.screenshot(path=str(OUT/'v3-map-failure-graceful.png'),full_page=True)
 # Normal (mock) tile success exercises CORS/blob/CSP pipeline without public tile downloads.
 page.unroute('https://tile.openstreetmap.org/**');page.route('https://tile.openstreetmap.org/**',lambda r:r.fulfill(status=200,body=png,headers={'Content-Type':'image/png','Access-Control-Allow-Origin':'*','Cache-Control':'max-age=3600'}))
 page.locator('[data-action=compare-tab][data-tab=cards]').click();page.locator('[data-action=compare-tab][data-tab=map]').click();page.wait_for_selector('.leaflet-tile-loaded')
 check('Successful tile response decodes through real CSP',page.locator('.leaflet-tile-loaded').count()>0 and page.locator('.map-status').count()==0)
 page.locator('#preferencesBtn').click();page.locator('input[name=themeChoice][value=dark]').check();page.locator('#reduceMotion').check();page.locator('#modalClose').click()
 check('Reduced motion persists and is applied',page.locator('html').get_attribute('data-motion')=='reduced')
 
 if not page.evaluate('UX.prefs.sound'):page.locator('#soundBtn').click()
 page.wait_for_timeout(250)
 check('Sound can be enabled explicitly',page.evaluate('UX.prefs.sound'))
 page.locator('#preferencesBtn').click();page.locator('[data-action=sound-preview]').click();page.wait_for_timeout(100)
 check('Audio preview produces native synthesized tones',page.evaluate('window.__tones>0'))
 page.screenshot(path=str(OUT/'v3-preferences-dark.png'),full_page=True)
 page.locator('#modalClose').click()
 # Feedback observer only reacts to new state transitions, never to repeated snapshots.
 page.evaluate('''()=>{UX.sync({id:'qa-fx',round:1,phase:'round',myAnswer:null},'qa',true);}''')
 baseline=page.evaluate('window.__tones')
 page.evaluate('''()=>{for(let i=0;i<8;i++)UX.sync({id:'qa-fx',round:1,phase:'round',myAnswer:4},'qa');}''')
 check('One accepted-answer transition creates one tone, repeated snapshots do not replay it',page.evaluate('window.__tones')==baseline+1)
 baseline=page.evaluate('window.__tones');page.evaluate('''()=>{UX.sync({id:'qa-fx',round:1,phase:'finished',myAnswer:4,winnerId:'qa',result:{winnerId:'qa'}},'qa',true);}''')
 check('Restoring a finished match does not replay a victory sound',page.evaluate('window.__tones')==baseline)
 other=ctx.new_page();other.goto(BASE,wait_until='networkidle');other.bring_to_front();baseline=page.evaluate('window.__tones');page.evaluate('UX.play("final")')
 check('Unfocused duplicate tab cannot play game sounds',page.evaluate('window.__tones')==baseline)
 other.close();page.bring_to_front()
 page.evaluate('UX.set("volume",0)');baseline=page.evaluate('window.__tones');page.locator('#preferencesBtn').click();page.locator('[data-action=sound-preview]').click()
 check('Zero volume creates no tones',page.evaluate('window.__tones')==baseline)
 page.locator('#soundEnabled').uncheck();page.locator('#modalClose').click();page.reload(wait_until='networkidle')
 check('Sound off and reduced-motion preferences survive reload',page.evaluate('!UX.prefs.sound && UX.prefs.motion==="reduced"'))
 # OS reduced motion cannot be overridden by the decorative-effects toggle.
 page.emulate_media(reduced_motion='reduce');page.evaluate('UX.set("motion","system")');check('System reduced-motion setting is respected',page.locator('html').get_attribute('data-motion')=='reduced')
 darkctx=b.new_context(color_scheme='dark');darkpage=darkctx.new_page();darkpage.goto(BASE,wait_until='networkidle');darkpage.wait_for_selector('.hero');check('Untouched profile also opens dark on a dark operating system',darkpage.locator('html').get_attribute('data-theme')=='dark');darkctx.close()
 # Additional axe scans cover both themes and the newly introduced settings dialog.
 axe=(Path(__file__).resolve().parents[1]/'node_modules/axe-core/axe.min.js').read_text();ac=b.new_context(bypass_csp=True,viewport={'width':1280,'height':960});ap=ac.new_page();violations={}
 for theme in ['light','dark']:
  if ap.locator('#modal').count() and ap.locator('#modal').evaluate('(e)=>e.open'):ap.locator('#modalClose').click()
  for route in ['home','compare','solo','online']:
   ap.goto(BASE+'/#'+route,wait_until='networkidle');ap.wait_for_selector('h1');ap.evaluate('(v)=>UX.set("theme",v)',theme)
   ap.add_script_tag(content=axe)
   violations[theme+'-'+route]=ap.evaluate('''async()=>{const r=await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}});return r.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}));}''')
  for dialog in ['settings','login','registration']:
   if ap.locator('#modal').evaluate('(e)=>e.open'):ap.locator('#modalClose').click()
   ap.locator('#preferencesBtn' if dialog=='settings' else '#accountBtn').click()
   if dialog=='registration':ap.locator('[data-action=auth-register-tab]').click()
   violations[theme+'-'+dialog]=ap.evaluate('''async()=>{const r=await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}});return r.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}));}''')
 (OUT/'accessibility-v3.json').write_text(json.dumps(violations,ensure_ascii=False,indent=2))
 check('Both themes and account/settings dialogs have no selected WCAG axe violations',not any(violations.values()))
 check('No unhandled JavaScript errors during design tests',not errors)
 b.close()
report={'result':'PASS','total_assertions':len(checks),'assertions':checks,'errors':errors,'map_testing':'Mocked 200/403 image responses; no automated OSM tile downloads'}
(OUT/'design-results.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));print(json.dumps(report,ensure_ascii=False,indent=2))
