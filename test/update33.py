"""Real two-browser custom room, history and duel records. Uses ordinary forms.
BASE_URL=http://localhost:3040 BROWSER_OUTPUT=/path python test/update33.py
Creates test accounts; use a staging instance, never production.
"""
import os,json,time
from pathlib import Path
from playwright.sync_api import sync_playwright
BASE=os.environ.get('BASE_URL','http://localhost:3000').rstrip('/')
ROOT=Path(__file__).resolve().parents[1];OUT=Path(os.environ.get('BROWSER_OUTPUT',str(ROOT/'.artifacts')));OUT.mkdir(parents=True,exist_ok=True)
checks=[];errors=[];accessibility={}
def check(name,value=True):
 assert value,name
 checks.append(name)
def register(page,suffix):
 if not page.locator('#modal').evaluate('(e)=>e.open'):page.locator('#accountBtn').click()
 page.locator('[data-action=auth-register-tab]').click();page.locator('#authLogin').fill('ui33'+suffix);page.locator('#authNick').fill('Игра'+suffix);page.locator('#authPass').fill('ui-room-password-2026');page.locator('#authForm button[type=submit]').click();page.wait_for_function('()=>S.user&&S.net==="connected"')
def scan(page,name):
 result=page.evaluate('''async()=>{const r=await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}});return r.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}));}''')
 accessibility[name]=result;check('Axe '+name+' has no selected WCAG violations',not result)
with sync_playwright() as p:
 browser=p.chromium.launch();axe=(ROOT/'node_modules/axe-core/axe.min.js').read_text();ca=browser.new_context(viewport={'width':1440,'height':1000});cb=browser.new_context(viewport={'width':1440,'height':1000});cg=browser.new_context(viewport={'width':390,'height':844})
 for c in [ca,cb,cg]:c.add_init_script(axe)
 a=ca.new_page();b=cb.new_page();g=cg.new_page()
 for page in [a,b,g]:page.on('pageerror',lambda e:errors.append(str(e)))
 suffix=str(time.time_ns())[-11:];a.goto(BASE+'/#online',wait_until='networkidle');register(a,'a'+suffix)
 a.locator('[data-action=room-setup]').click();check('Room settings offer the agreed seconds and score choices',a.locator('#roomSeconds option').all_text_contents()==['15 секунд','25 секунд','40 секунд'] and a.locator('#roomTarget option').all_text_contents()==['До 5 очков','До 10 очков','До 15 очков'])
 for theme in ['dark','light']:
  a.evaluate('(t)=>UX.set("theme",t)',theme);scan(a,'room-settings-'+theme)
 a.evaluate('UX.set("theme","dark")');a.locator('[data-action=room-select-none][data-field=categories]').click();a.locator('#roomForm button[type=submit]').click();a.wait_for_selector('#roomError:not(:empty)');check('Empty selection fails without closing settings',a.locator('#roomForm').count()==1)
 a.locator('input[name=categories][value=galleries]').check();a.locator('[data-action=room-select-none][data-field=regions]').click();a.locator('input[name=regions][value="Азия"]').check();a.locator('#roomSeconds').select_option('15');a.locator('#roomTarget').select_option('5');a.screenshot(path=str(OUT/'33-room-settings.png'),full_page=True);a.locator('#roomForm button[type=submit]').click();a.wait_for_selector('#roomLink');link=a.locator('#roomLink').input_value();check('Creator receives an absolute shareable room link',link.startswith(BASE+'/#online?room='))
 check('Host waiting screen shows exact chosen rules','15 сек. на ответ' in a.locator('main').inner_text() and 'До 5 очков' in a.locator('main').inner_text() and 'Галереи' in a.locator('main').inner_text())
 a.reload(wait_until='networkidle');a.wait_for_selector('#roomLink');check('Owner room survives browser reload',a.locator('#roomLink').input_value()==link)
 for theme in ['dark','light']:
  a.evaluate('(t)=>UX.set("theme",t)',theme);scan(a,'room-wait-'+theme)
 a.evaluate('UX.set("theme","dark")');a.screenshot(path=str(OUT/'33-room-wait.png'),full_page=True)
 b.goto(link,wait_until='networkidle');b.wait_for_selector('.room-wait h2');check('Anonymous recipient can preview host and rules before registration','приглашает сыграть' in b.locator('main').inner_text() and '15 сек. на ответ' in b.locator('main').inner_text());check('No match is started merely by opening the link',a.evaluate('S.match===null'))
 for theme in ['dark','light']:
  b.evaluate('(t)=>UX.set("theme",t)',theme);scan(b,'room-preview-'+theme)
 b.evaluate('UX.set("theme","dark")');b.locator('main [data-action=account]').click();register(b,'b'+suffix);b.wait_for_selector('[data-action=room-join]');check('Invitation survives account creation and requires explicit join',b.url==link and a.evaluate('S.match===null'));b.locator('[data-action=room-join]').click();a.wait_for_function('()=>S.match?.source==="room"');b.wait_for_function('()=>S.match?.source==="room"')
 check('Both clients share one custom match with exact settings',a.evaluate('S.match.id')==b.evaluate('S.match.id') and a.evaluate('S.match.roundSec===15&&S.match.targetScore===5&&S.match.settings.categories.join(",")==="galleries"&&S.match.settings.regions.join(",")==="Азия"'))
 check('Question timer is fifteen seconds on the server',a.evaluate('S.match.deadline-S.match.startAt===15000'))
 g.goto(link,wait_until='networkidle');g.wait_for_function('()=>document.querySelector("main").textContent.includes("Комната закрыта")');check('Third client cannot reuse consumed invitation',not g.locator('[data-action=room-join]').count());check('History API requires account',cg.request.get(BASE+'/api/history').status==401)
 cities={c['id']:c for c in json.loads((ROOT/'public/cities.json').read_text())['cities']}
 for round in range(1,6):
  for page in [a,b]:page.wait_for_function('(n)=>S.match?.round===n&&S.match.phase==="round"',arg=round);page.wait_for_function('()=>document.getElementById("answerSubmit")&&!document.getElementById("answerSubmit").disabled')
  city=a.evaluate('S.match.question.city.id');key=a.evaluate('S.match.question.category.key');check('Round '+str(round)+' respects selected city region and category',key=='galleries' and cities[city]['region']=='Азия');real=cities[city]['stats'][key];step=a.evaluate('S.match.question.step');a.locator('#answerInput').fill(str(real));a.locator('#answerForm button[type=submit]').click();a.wait_for_function('()=>S.match.myAnswer!==null')
  if round==2:
   a.reload(wait_until='networkidle');a.wait_for_function('()=>S.net==="connected"&&S.match?.round===2');check('Refresh restores accepted answer and custom settings',a.evaluate('(n)=>S.match.myAnswer===n&&S.match.roundSec===15&&S.match.targetScore===5',real))
  b.locator('#answerInput').fill(str(step if real==0 else 0));b.locator('#answerForm button[type=submit]').click();a.wait_for_function('(n)=>S.match?.scores[S.user.id]===n',arg=round);b.wait_for_function('()=>S.match?.phase!=="round"')
  if round<5:
   a.locator('[data-action=ready-round]').click();a.wait_for_function('()=>S.match.ready.includes(S.user.id)');check('Custom round '+str(round)+' waits for both players',a.evaluate('S.match.phase==="result"'));b.locator('[data-action=ready-round]').click()
 check('Custom match finishes at five, not standard ten',a.evaluate('S.match.phase==="finished"&&S.match.scores[S.user.id]===5'))
 for page,outcome in [(a,'Победа'),(b,'Поражение')]:
  page.locator('#accountBtn').click();page.locator('[data-action=history]').first.click();page.wait_for_selector('.history-card');check(outcome+' is shown from the correct profile perspective',page.locator('.history-outcome').first.inner_text()==outcome);check(outcome+' record retains source and custom rules','Комната по ссылке' in page.locator('.history-card').first.inner_text() and '15 сек. на ответ' in page.locator('.history-card').first.inner_text());
 for theme in ['dark','light']:
  a.evaluate('(t)=>UX.set("theme",t)',theme);scan(a,'history-'+theme)
 a.evaluate('UX.set("theme","dark")');a.screenshot(path=str(OUT/'33-history.png'),full_page=True);a.set_viewport_size({'width':390,'height':844});check('History dialog fits mobile',a.evaluate('document.documentElement.scrollWidth===innerWidth'));a.screenshot(path=str(OUT/'33-history-mobile.png'),full_page=True);a.locator('#modalClose').click();a.set_viewport_size({'width':1440,'height':1000});a.reload(wait_until='networkidle');a.wait_for_function('()=>S.net==="connected"');a.locator('#accountBtn').click();a.locator('[data-action=history]').first.click();a.wait_for_selector('.history-card');check('History persists after a fresh page load',a.locator('.history-card').count()==1);a.locator('#modalClose').click()
 # Logged-in solo record and current streak are server-backed and always visible.
 a.goto(BASE+'/#solo',wait_until='networkidle');a.wait_for_selector('#duelStreak');check('Duel counters are visible before the first pair',a.locator('#duelBest').count()==1 and a.locator('#duelStreak').inner_text()=='0');a.locator('[data-action=solo-next]').click();a.wait_for_function('()=>S.solo!==null');q=a.evaluate('S.solo');values=[cities[c['id']]['stats'][q['category']['key']] for c in q['pair']];correct=0 if values[0]>values[1] else 1;a.locator('[data-action=solo-answer][data-choice="'+str(correct)+'"]').click();a.wait_for_function('()=>S.solo?.answered');check('Correct answer updates large series and record to one',a.locator('#duelStreak').inner_text()=='1' and a.locator('#duelBest').inner_text()=='1')
 for theme in ['dark','light']:
  a.evaluate('(t)=>UX.set("theme",t)',theme);scan(a,'duel-record-'+theme)
 a.evaluate('UX.set("theme","dark")');a.screenshot(path=str(OUT/'33-duel-record.png'),full_page=True);a.reload(wait_until='networkidle');a.wait_for_selector('#duelBest');check('Server record and active series survive refresh',a.locator('#duelBest').inner_text()=='1' and a.locator('#duelStreak').inner_text()=='1')
 # Guest record remains local and does not get uploaded to the ranked account record.
 g.goto(BASE+'/#solo',wait_until='networkidle');g.locator('[data-action=solo-next]').click();g.wait_for_function('()=>S.solo!==null');choice=g.evaluate('()=>S.solo.pair[0].stats[S.solo.category.key]>S.solo.pair[1].stats[S.solo.category.key]?0:1');g.locator('[data-action=solo-answer][data-choice="'+str(choice)+'"]').click();g.wait_for_selector('#duelNext');check('Guest also gets a visible browser-local record',g.locator('#duelBest').inner_text()=='1' and 'В этом браузере' in g.locator('main').inner_text() or g.locator('#duelBest').inner_text()=='1' and 'Новый рекорд!' in g.locator('main').inner_text());g.locator('#duelNext').click();g.wait_for_function('()=>S.solo&&!S.solo.answered');wrong=g.evaluate('()=>S.solo.pair[0].stats[S.solo.category.key]>S.solo.pair[1].stats[S.solo.category.key]?1:0');g.locator('[data-action=solo-answer][data-choice="'+str(wrong)+'"]').click();g.wait_for_selector('#duelNext');check('Wrong answer resets series but keeps record',g.locator('#duelStreak').inner_text()=='0' and g.locator('#duelBest').inner_text()=='1');g.reload(wait_until='networkidle');g.wait_for_selector('#duelBest');check('Guest record survives reload without becoming a server score',g.locator('#duelBest').inner_text()=='1' and g.evaluate('S.user===null'));g.screenshot(path=str(OUT/'33-duel-mobile.png'),full_page=True)
 check('No unhandled JavaScript errors',not errors);browser.close()
report={'result':'PASS','total_assertions':len(checks),'assertions':checks,'errors':errors,'accessibility':accessibility}
(OUT/'update33-results.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));print(json.dumps(report,ensure_ascii=False,indent=2))
