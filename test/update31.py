"""Focused 3.1 UI checks. Uses the real CSP and guest training; no production writes.
BASE_URL=http://localhost:3020 python test/update31.py
"""
import os,json
from pathlib import Path
from playwright.sync_api import sync_playwright
BASE=os.environ.get('BASE_URL','http://localhost:3000').rstrip('/')
OUT=Path(os.environ.get('BROWSER_OUTPUT',str(Path(__file__).resolve().parents[1]/'.artifacts')));OUT.mkdir(parents=True,exist_ok=True)
checks=[];errors=[]
def check(name,value=True):
 assert value,name
 checks.append(name)
with sync_playwright() as p:
 b=p.chromium.launch();ctx=b.new_context(viewport={'width':1440,'height':1000},color_scheme='light')
 ctx.add_init_script('''(()=>{window.__buffers=0;window.__contexts=0;const A=window.AudioContext;if(A)window.AudioContext=class extends A{constructor(...a){super(...a);window.__contexts++}createBufferSource(){const o=super.createBufferSource(),start=o.start.bind(o);o.start=(...a)=>{window.__buffers++;return start(...a)};return o}};})();''')
 page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.goto(BASE,wait_until='networkidle');page.wait_for_selector('.hero')
 check('Fresh profile uses dark mode even when OS is light',page.locator('html').get_attribute('data-theme')=='dark')
 check('Sound is enabled but browser gesture is respected',page.evaluate('UX.prefs.sound && __contexts===0'))
 check('Modes ordered Duel, Multiplayer, Manual in navigation',page.locator('nav [data-nav]').evaluate_all('(nodes)=>nodes.map(n=>n.dataset.nav).join(",")')=='solo,online,compare')
 check('Mode cards use the same order and requested names',page.locator('.mode-card h2').all_text_contents()==['Дуэль','Мультиплеер','Ручное сравнение городов'])
 check('No repeating educational/unofficial dataset note on main',not any(s in page.locator('body').inner_text().lower() for s in ['учебн','не официальный справочник','неофициальный справочник']))
 check('OSM attribution is retained',page.locator('footer a[href="https://www.openstreetmap.org/copyright"]').count()==1)
 check('Logo wrapper and footer logo have transparent dark backgrounds',page.locator('.logo-wrap').evaluate('(e)=>getComputedStyle(e).backgroundColor')=='rgba(0, 0, 0, 0)' and page.locator('.footer-brand img').evaluate('(e)=>getComputedStyle(e).backgroundColor')=='rgba(0, 0, 0, 0)')
 page.screenshot(path=str(OUT/'31-home-dark.png'),full_page=True)
 page.goto(BASE+'/#solo',wait_until='networkidle');page.locator('[data-action=solo-next]').click();page.wait_for_function('()=>S.solo!==null')
 check('Duel uses restored heading',page.locator('h1').inner_text()=='Дуэль')
 check('No skip or next button before answering',page.locator('[data-action=solo-next]').count()==0 and 'Пропустить пару' not in page.locator('body').inner_text())
 check('Duel question uses category-specific natural wording',page.locator('.question-prompt').inner_text()==page.evaluate('CityQuestions.forCategory(S.solo.category.key).duel'))
 choice=page.evaluate('()=>S.solo.pair[0].stats[S.solo.category.key]>S.solo.pair[1].stats[S.solo.category.key]?0:1')
 page.locator('[data-action=solo-answer][data-choice="'+str(choice)+'"]').click();page.wait_for_selector('#duelNext')
 rect=page.locator('#duelNext').bounding_box();shell=page.locator('.game-shell').bounding_box()
 check('Next-pair action is large and centred',rect['width']>=350 and rect['height']>=64 and abs(rect['x']+rect['width']/2-shell['x']-shell['width']/2)<2)
 check('Keyboard focus moves to the next-pair action',page.locator('#duelNext').evaluate('(e)=>document.activeElement===e'))
 page.screenshot(path=str(OUT/'31-duel-result.png'),full_page=True)
 page.set_viewport_size({'width':390,'height':844});rect=page.locator('#duelNext').bounding_box();check('Mobile next-pair action is full width and at least 64px tall',rect['width']>=330 and rect['height']>=64)
 page.screenshot(path=str(OUT/'31-duel-mobile.png'),full_page=True);page.locator('#duelNext').click();page.wait_for_function('()=>S.solo&&!S.solo.answered')
 check('Next starts a fresh unanswered question without a skip action',page.locator('[data-action=solo-next]').count()==0)
 page.set_viewport_size({'width':1440,'height':1000});page.goto(BASE+'/#online',wait_until='networkidle');page.locator('[data-action=bot-start]').click();page.wait_for_function('()=>S.bot?.phase==="round"');page.wait_for_function('()=>!document.getElementById("answerSubmit").disabled')
 expected=page.evaluate('CityQuestions.forCategory(S.bot.question.category.key).multi')
 check('Multiplayer training shows explicit object question, not generic placeholder',page.locator('#gameQuestion').inner_text()==expected and 'Какой здесь показатель?' not in page.locator('body').inner_text())
 check('Object category is readable at 20px or larger',page.locator('.pvp-question .eyebrow').evaluate('(e)=>parseFloat(getComputedStyle(e).fontSize)')>=20)
 check('Question has readable unit instructions',page.locator('#gameUnit').inner_text()==page.evaluate('CityQuestions.forCategory(S.bot.question.category.key).hint'))
 page.bring_to_front();page.locator('#answerSlider').click();page.wait_for_timeout(120);baseline=page.evaluate('__buffers');page.locator('#answerSlider').press('ArrowRight');page.wait_for_timeout(60)
 check('Moving numeric slider plays a native mechanical detent click',page.evaluate('__buffers')==baseline+1)
 baseline=page.evaluate('__buffers');page.locator('#answerSlider').dispatch_event('input');check('Unchanged value does not produce a click',page.evaluate('__buffers')==baseline)
 page.wait_for_timeout(60);count=page.evaluate('()=>{let count=0;for(let i=0;i<50;i++)if(UX.detent(1))count++;return count}')
 check('Fast slider movement is throttled instead of stacking sounds',count==1)
 page.locator('#soundBtn').click();page.wait_for_timeout(70);baseline=page.evaluate('__buffers');page.locator('#answerSlider').press('ArrowLeft');check('Mute also disables detent sounds',page.evaluate('__buffers')==baseline)
 page.locator('#soundBtn').click();page.wait_for_timeout(70);page.evaluate('UX.set("volume",0)');baseline=page.evaluate('__buffers');page.locator('#answerSlider').press('ArrowRight');check('Zero volume disables detents',page.evaluate('__buffers')==baseline)
 page.screenshot(path=str(OUT/'31-multiplayer-question.png'),full_page=True)
 page.set_viewport_size({'width':390,'height':844});check('Question and numeric entry fit mobile width',page.evaluate('document.documentElement.scrollWidth===innerWidth'));page.screenshot(path=str(OUT/'31-multiplayer-mobile.png'),full_page=True)
 # Exercise persisted preferences and an upgrade from the previous release.
 page.locator('#themeBtn').click();page.reload(wait_until='networkidle');check('Explicit light choice persists',page.locator('html').get_attribute('data-theme')=='light')
 upgrade=b.new_context(color_scheme='light');upgrade.add_init_script('localStorage.setItem("sg.preferences.v3",JSON.stringify({theme:"light",sound:false,volume:.14,motion:"reduced"}))');up=upgrade.new_page();up.goto(BASE,wait_until='networkidle');up.wait_for_selector('.hero')
 check('Upgrade adopts new dark/sound-on defaults while retaining volume and reduced motion',up.evaluate('UX.prefs.theme==="dark"&&UX.prefs.sound&&UX.prefs.volume===.14&&UX.prefs.motion==="reduced"'))
 up.locator('#soundBtn').click();up.reload(wait_until='networkidle');check('A new explicit mute selection survives reload',up.evaluate('!UX.prefs.sound'))
 check('All sixteen categories have a dedicated question',page.evaluate('CityQuestions.keys.length===16&&new Set(CityQuestions.keys.map(k=>CityQuestions.forCategory(k).multi)).size===16'))
 check('No unhandled JavaScript errors',not errors)
 b.close()
report={'result':'PASS','total_assertions':len(checks),'assertions':checks,'errors':errors}
(OUT/'update31-results.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));print(json.dumps(report,ensure_ascii=False,indent=2))
