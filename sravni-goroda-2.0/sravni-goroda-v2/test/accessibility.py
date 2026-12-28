"""Automated WCAG 2 A/AA, 2.1 AA, 2.2 AA scan. Not a substitute for human testing.
Requires npm ci (axe-core dev dependency) and Python Playwright Chromium.
The accessibility-only context bypasses CSP to inject axe; browser.py tests real CSP.
"""
import os,json
from pathlib import Path
from playwright.sync_api import sync_playwright
base=os.environ.get('BASE_URL','http://localhost:3000')
root=Path(__file__).resolve().parents[1]
axe=(root/'node_modules/axe-core/axe.min.js').read_text()
results={}
with sync_playwright() as p:
 b=p.chromium.launch();ctx=b.new_context(bypass_csp=True,viewport={'width':1280,'height':960});page=ctx.new_page()
 def scan(name):
  page.add_script_tag(content=axe)
  r=page.evaluate('''async()=>{const r=await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}});return r.violations.map(v=>({id:v.id,impact:v.impact,description:v.description,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}));}''')
  results[name]=r
 for mode in ['home','compare','solo','online']:
  page.goto(base+'/#'+mode,wait_until='networkidle');page.wait_for_selector('h1');scan(mode)
 page.locator('#accountBtn').click();scan('login-dialog')
 page.locator('[data-action=auth-register-tab]').click();scan('registration-dialog')
 page.locator('#modalClose').click();page.set_viewport_size({'width':390,'height':844});page.goto(base,wait_until='networkidle');scan('mobile-home')
 b.close()
out=Path(os.environ.get('BROWSER_OUTPUT',str(Path(__file__).resolve().parents[1]/'.artifacts')));out.mkdir(parents=True,exist_ok=True);(out/'accessibility-results.json').write_text(json.dumps(results,ensure_ascii=False,indent=2));print(json.dumps(results,ensure_ascii=False,indent=2))
assert not any(results.values()),'Accessibility violations found'
