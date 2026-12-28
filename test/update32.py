"""Focused globe/logo regression. Real CSP. No tile or external globe requests.
BASE_URL=http://localhost:3030 python test/update32.py
"""
import os,json
from pathlib import Path
from playwright.sync_api import sync_playwright
BASE=os.environ.get('BASE_URL','http://localhost:3000').rstrip('/')
OUT=Path(os.environ.get('BROWSER_OUTPUT',str(Path(__file__).resolve().parents[1]/'.artifacts')));OUT.mkdir(parents=True,exist_ok=True)
checks=[];errors=[];globe_requests=[];csp=[]
def check(name,value=True):
 assert value,name
 checks.append(name)
with sync_playwright() as p:
 browser=p.chromium.launch();context=browser.new_context(viewport={'width':1440,'height':1000},color_scheme='light')
 def blocked(route):
  globe_requests.append(route.request.url);route.abort()
 context.route('**/atlas.svg*',blocked)
 context.add_init_script('window.__csp=[];document.addEventListener("securitypolicyviolation",e=>window.__csp.push({directive:e.violatedDirective,blocked:e.blockedURI}));')
 page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.goto(BASE,wait_until='networkidle');page.wait_for_selector('.atlas-globe')
 check('Globe is an inline SVG rather than an image that can fail to load',page.locator('.atlas-art > svg.atlas-globe').count()==1 and page.locator('.atlas-art img').count()==0)
 check('Actual projected land is present',len(page.locator('.atlas-land').get_attribute('d'))>10000)
 check('No external image/script references exist inside globe',page.locator('.atlas-globe image,.atlas-globe script,.atlas-globe foreignObject,.atlas-globe [href]').count()==0)
 points=page.locator('.atlas-marker').evaluate_all('(nodes)=>nodes.map(n=>({city:n.dataset.city,lat:+n.dataset.lat,lon:+n.dataset.lon,point:n.transform.baseVal.consolidate().matrix})).map(n=>({city:n.city,lat:n.lat,lon:n.lon,x:n.point.e,y:n.point.f}))')
 import math
 for point in points:
  lat=math.radians(point['lat']);lon=math.radians(point['lon']-90);center=math.radians(25)
  x=320+188*math.cos(lat)*math.sin(lon);y=300-188*(math.cos(center)*math.sin(lat)-math.sin(center)*math.cos(lat)*math.cos(lon))
  check(point['city']+' marker matches its real longitude/latitude in the same orthographic projection',abs(point['x']-x)<.01 and abs(point['y']-y)<.01)
 check('Moscow and Tokyo labels are present with correct coordinates','55.75° N · 37.62° E' in page.locator('.atlas-globe').text_content() and '35.69° N · 139.69° E' in page.locator('.atlas-globe').text_content())
 check('Desktop logo image is enlarged to 72px',page.locator('.brand img').bounding_box()['width']==72)
 check('Footer logo is enlarged to 38px',page.locator('.footer-brand img').bounding_box()['width']==38)
 check('Logo retains transparent dark-theme wrapper',page.locator('.logo-wrap').evaluate('(e)=>getComputedStyle(e).backgroundColor')=='rgba(0, 0, 0, 0)')
 # Recreate the old missing-file failure: the resource is blocked, but the inline globe stays complete.
 for i in range(3):
  page.reload(wait_until='networkidle');page.wait_for_selector('.atlas-land')
  page.locator('nav [data-nav=compare]').click();page.wait_for_selector('.compare-controls');page.locator('.brand').click();page.wait_for_selector('.atlas-land')
 check('Repeated reloads and route transitions preserve globe even with atlas.svg blocked',page.locator('.atlas-marker').count()==2 and not globe_requests)
 check('Globe does not need a separate asset request',not any('atlas.svg' in u for u in page.evaluate('performance.getEntriesByType("resource").map(r=>r.name)')))
 page.screenshot(path=str(OUT/'32-home-dark.png'),full_page=True);page.locator('.atlas-globe').screenshot(path=str(OUT/'32-globe.png'))
 for theme in ['dark','light']:
  page.evaluate('(t)=>UX.set("theme",t)',theme)
  for width in [1440,1280,1024,768,390,360,320]:
   page.set_viewport_size({'width':width,'height':900});page.wait_for_timeout(50)
   check(theme+' home fits '+str(width)+'px with enlarged logo',page.evaluate('document.documentElement.scrollWidth===innerWidth'))
   globe=page.locator('.atlas-globe').bounding_box();check(theme+' globe is nonzero and has a stable 640:600 aspect ratio at '+str(width)+'px',globe['width']>100 and globe['height']>100 and abs(globe['width']/globe['height']-640/600)<.01)
   logo=page.locator('.brand img').bounding_box();account=page.locator('#accountBtn').bounding_box();brand=page.locator('.brand').bounding_box();right=page.locator('.header-right').bounding_box()
   check(theme+' brand and controls do not overlap at '+str(width)+'px',brand['x']+brand['width']<=right['x']+1 and logo['width']>=(42 if width<=360 else 50 if width<=580 else 72))
   if width==390:page.screenshot(path=str(OUT/('32-mobile-'+theme+'.png')),full_page=True)
  page.set_viewport_size({'width':1440,'height':1000})
  if theme=='light':page.screenshot(path=str(OUT/'32-home-light.png'),full_page=True)
 csp=page.evaluate('__csp');check('Inline SVG creates no CSP violations',not csp)
 check('No JavaScript page errors',not errors)
 browser.close()
report={'result':'PASS','total_assertions':len(checks),'assertions':checks,'globe_requests':globe_requests,'csp_violations':csp,'errors':errors}
(OUT/'update32-results.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));print(json.dumps(report,ensure_ascii=False,indent=2))
