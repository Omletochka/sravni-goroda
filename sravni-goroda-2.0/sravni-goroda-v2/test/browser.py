"""End-to-end test against a running ORIGINAL configuration (25 seconds, 10 points).
Run: BASE_URL=http://localhost:3000 python test/browser.py
Requires: pip install playwright; python -m playwright install chromium
Creates disposable test users on the selected server. Use a staging server only.
"""
import json, os, time
from pathlib import Path
from playwright.sync_api import sync_playwright
BASE=os.environ.get('BASE_URL','http://localhost:3000').rstrip('/')
OUT=Path(os.environ.get('BROWSER_OUTPUT',str(Path(__file__).resolve().parents[1]/'.artifacts')));OUT.mkdir(parents=True,exist_ok=True)
run=str(int(time.time()))[-8:]
r={'base':BASE,'browser':'Chromium','users_created_via':'Normal registration forms','assertions':[],'errors':[]}
def check(name,value=True):
 assert value,name
 r['assertions'].append(name)
with sync_playwright() as p:
 b=p.chromium.launch()
 ca=b.new_context(viewport={'width':1440,'height':1000});cb=b.new_context(viewport={'width':1280,'height':960})
 a=ca.new_page();bb=cb.new_page();sent=[[],[]]
 for i,pg in enumerate([a,bb]):
  pg.on('pageerror',lambda e:r['errors'].append(str(e)))
  def capture(ws,i=i):
   ws.on('framesent',lambda d:sent[i].append(json.loads(d)))
  pg.on('websocket',capture)
  pg.goto(BASE,wait_until='networkidle')
  pg.wait_for_selector('.hero')
 a.screenshot(path=str(OUT/'01-home-desktop.png'),full_page=True)
 a.set_viewport_size({'width':390,'height':844});a.screenshot(path=str(OUT/'02-home-mobile.png'),full_page=True)
 check('Mobile home has no horizontal overflow',a.evaluate('document.documentElement.scrollWidth===innerWidth'))
 a.set_viewport_size({'width':1440,'height':1000})
 # Normal, visible registration flow.
 for i,pg in enumerate([a,bb]):
  pg.locator('#accountBtn').click();pg.locator('[data-action=auth-register-tab]').click()
  pg.locator('#authLogin').fill('tester'+run+str(i));pg.locator('#authNick').fill('Тестер'+run+str(i));pg.locator('#authPass').fill('test-pass-'+run)
  pg.locator('#authForm button[type=submit]').click()
  pg.wait_for_function('()=>S.user !== null && S.net === "connected"')
 check('Both users register and authenticate using ordinary forms')
 # Solo question, correct answer, persisted rank.
 a.goto(BASE+'/#solo',wait_until='networkidle');a.wait_for_selector('[data-action=solo-next]');a.locator('[data-action=solo-next]').click()
 a.wait_for_function('()=>S.solo !== null')
 choice=a.evaluate('S.solo.pair.map(c=>S.cities.find(x=>x.id===c.id).stats[S.solo.category.key]).reduce((best,v,i,arr)=>v>arr[best]?i:best,0)')
 a.locator('[data-action=solo-answer][data-choice="'+str(choice)+'"]').click();a.wait_for_function('()=>S.solo.answered')
 check('Solo answer increases server-backed streak',a.evaluate('S.solo.streak === 1 && S.user.bestDuelStreak >= 1'))
 # Manual comparison and normalized chart; share URL.
 a.goto(BASE+'/#compare',wait_until='networkidle');a.wait_for_selector('#compareForm')
 a.locator('#cityA').fill('Москва, Россия');a.locator('#cityB').fill('Санкт-Петербург, Россия');a.locator('#compareForm button[type=submit]').click()
 check('All sixteen comparison cards are rendered',a.locator('.metric').count()==16)
 a.locator('[data-action=compare-tab][data-tab=chart]').click();check('Charts use per-metric relative bars',a.locator('.chart-row').count()==16)
 a.locator('[data-action=compare-tab][data-tab=cards]').click();a.screenshot(path=str(OUT/'03-comparison.png'),full_page=True)
 a.set_viewport_size({'width':390,'height':844});check('Mobile comparison has no horizontal overflow',a.evaluate('document.documentElement.scrollWidth===innerWidth'));a.screenshot(path=str(OUT/'04-comparison-mobile.png'),full_page=True);a.set_viewport_size({'width':1440,'height':1000})
 # Online queue, same actual question and deadline.
 for pg in [a,bb]:
  pg.goto(BASE+'/#online',wait_until='networkidle');pg.wait_for_function('()=>S.net === "connected"')
 for pg in [a,bb]:pg.locator('[data-action=queue-join]').click()
 for pg in [a,bb]:pg.wait_for_function('()=>S.match !== null && S.match.phase === "round"')
 check('Queue creates a shared match',a.evaluate('S.match.id')==bb.evaluate('S.match.id'))
 check('Both players see identical city/category/deadline',a.evaluate('JSON.stringify([S.match.question,S.match.deadline])')==bb.evaluate('JSON.stringify([S.match.question,S.match.deadline])'))
 # Ten complete rounds; first player uses exact dataset value, second a different value.
 for round_no in range(1,11):
  for pg in [a,bb]:
   pg.wait_for_function('(r)=>S.match && S.match.round===r && S.match.phase==="round"',arg=round_no)
   pg.wait_for_function('()=>document.getElementById("answerSubmit") && !document.getElementById("answerSubmit").disabled')
  real=a.evaluate('S.cities.find(c=>c.id===S.match.question.city.id).stats[S.match.question.category.key]')
  wrong=bb.evaluate('(real)=>real===0?S.match.question.step:0',real)
  a.locator('#answerInput').fill(str(real));a.locator('#answerForm button[type=submit]').click();a.wait_for_function('()=>S.match.myAnswer !== null')
  if round_no==1:
   a.reload(wait_until='networkidle');a.wait_for_function('()=>S.match && S.match.myAnswer !== null')
   check('Reload restores accepted answer without repeating login',a.evaluate('S.match.myAnswer')==real)
   ca.set_offline(True);a.evaluate('S.ws.close()');bb.wait_for_function('()=>Object.keys(S.match.offline).length === 1')
   ca.set_offline(False);a.wait_for_function('()=>S.net === "connected" && Object.keys(S.match.offline).length === 0',timeout=20000)
   check('Network reconnection restores match and accepted answer',a.evaluate('S.match.myAnswer')==real)
  bb.locator('#answerInput').fill(str(wrong));bb.locator('#answerForm button[type=submit]').click()
  for pg in [a,bb]:pg.wait_for_function('()=>S.match.phase !== "round"')
  check('Round '+str(round_no)+': both clients agree on real answers and scores',a.evaluate('JSON.stringify(S.match.result)')==bb.evaluate('JSON.stringify(S.match.result)'))
  check('Round '+str(round_no)+': winner has expected score',a.evaluate('S.match.scores[S.user.id]')==round_no)
  if round_no==1:
   a.screenshot(path=str(OUT/'05-online-round-player-a.png'),full_page=True);bb.screenshot(path=str(OUT/'06-online-round-player-b.png'),full_page=True)
   a.set_viewport_size({'width':390,'height':844});check('Mobile match has no horizontal overflow',a.evaluate('document.documentElement.scrollWidth===innerWidth'));a.screenshot(path=str(OUT/'07-online-mobile.png'),full_page=True);a.set_viewport_size({'width':1440,'height':1000})
  if round_no<10:
   a.locator('[data-action=ready-round]').click();a.wait_for_function('()=>S.match.ready.includes(S.user.id)')
   check('Round '+str(round_no)+': one ready player does not advance alone',a.evaluate('S.match.round')==round_no)
   bb.locator('[data-action=ready-round]').click()
 check('Game finishes at 10 with identical winner on both clients',a.evaluate('S.match.phase === "finished" && S.match.winnerId === S.user.id') and a.evaluate('S.match.winnerId')==bb.evaluate('S.match.winnerId'))
 a.screenshot(path=str(OUT/'08-final-score.png'),full_page=True)
 check('Ten real answer messages were sent by each browser',all(len([m for m in msgs if m.get('type')=='answer'])==10 for msgs in sent))
 # Friend request from final results, acceptance, hydration in profile.
 a.locator('[data-action=friend-request]').click()
 bb.locator('#accountBtn').click();bb.locator('[data-action=friends]').click();bb.wait_for_selector('[data-action=friend-accept]');bb.locator('[data-action=friend-accept]').click()
 a.wait_for_function('()=>S.user.friends.length===1');bb.wait_for_function('()=>S.user.friends.length===1')
 check('Friend request/acceptance synchronizes across devices')
 bb.locator('#modalClose').click()
 for pg in [a,bb]:pg.locator('[data-action=dismiss-match]').click();pg.wait_for_function('()=>S.match===null')
 # Invite a friend and explicitly leave a second match.
 friend=a.evaluate('S.user.friends[0].id');a.locator('[data-action=invite][data-id="'+friend+'"]').click()
 bb.wait_for_selector('[data-action=invite-accept]');bb.locator('[data-action=invite-accept]').click()
 for pg in [a,bb]:pg.wait_for_function('()=>S.match && S.match.phase==="round"')
 check('Invitation from real UI starts a second shared match',a.evaluate('S.match.id')==bb.evaluate('S.match.id'))
 a.on('dialog',lambda d:d.accept());a.locator('[data-action=leave-match]').click()
 bb.wait_for_function('()=>S.match.phase==="finished" && S.match.endReason==="leave"')
 a.wait_for_function('()=>S.match===null')
 check('Exit button immediately completes opponent match and returns leaver to lobby')
 bb.locator('[data-action=dismiss-match]').click();bb.wait_for_function('()=>S.match===null')
 check('Previous dismissed matches do not reappear')
 # Profile save and fresh-context login (new device).
 a.locator('#accountBtn').click();a.locator('#profNick').fill('НовоеИмя'+run);a.locator('#profileForm button[type=submit]').click()
 a.wait_for_function('()=>S.user.nickname.startsWith("НовоеИмя")');a.locator('#modalClose').click()
 cc=b.new_context();fresh=cc.new_page();fresh.on('pageerror',lambda e:r['errors'].append(str(e)));fresh.goto(BASE,wait_until='networkidle');fresh.locator('#accountBtn').click()
 fresh.locator('#authLogin').fill('tester'+run+'0');fresh.locator('#authPass').fill('test-pass-'+run);fresh.locator('#authForm button[type=submit]').click();fresh.wait_for_function('()=>S.user !== null && S.net === "connected"')
 check('Existing account logs in from fresh browser without any local cache',fresh.evaluate('S.user.nickname')=='НовоеИмя'+run)
 # Separate labelled bot training, with no answer commands reaching the server.
 before=len([m for m in sent[0] if m.get('type')=='answer'])
 a.locator('[data-action=bot-start]').click();a.wait_for_function('()=>S.bot !== null');a.wait_for_function('()=>document.getElementById("answerSubmit") && !document.getElementById("answerSubmit").disabled')
 a.locator('#answerInput').fill('0');a.locator('#answerForm button[type=submit]').click();a.wait_for_function('()=>S.bot.phase==="result"',timeout=12000)
 check('Bot training is separate and clearly labelled',a.locator('h1').inner_text()=='Тренировка с компьютером' and len([m for m in sent[0] if m.get('type')=='answer'])==before)
 check('No unhandled JavaScript exceptions',not r['errors'])
 r['answer_messages']=[len([m for m in msgs if m.get('type')=='answer']) for msgs in sent]
 r['total_assertions']=len(r['assertions']);r['result']='PASS'
 b.close()
(OUT/'browser-results.json').write_text(json.dumps(r,ensure_ascii=False,indent=2))
print(json.dumps(r,ensure_ascii=False,indent=2))
