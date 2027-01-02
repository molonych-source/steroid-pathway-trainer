"""Live check of the published site: the page loads, contacts no other service, and can reach the study server.
Only looks up codes that do not exist, so it leaves no record.
Run: python3 tools/check_live.py   (needs: pip install playwright; playwright install chromium)"""
import sys
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
U="https://molonych-source.github.io/steroid-pathway-trainer/"
OK={"molonych-source.github.io","steroid-pathway-trainer.pedsendo.workers.dev"}
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_page(); errs=[]; hosts=set()
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("request", lambda r: hosts.add(urlparse(r.url).hostname) if r.url.startswith("http") else None)
    pg.goto(U, wait_until="networkidle")
    print("title:", pg.title(), "|", pg.inner_text("#appVer"))
    ans=pg.evaluate("ST.Study.rpc('study_load',{p_code:'ZZZZ-ZZZZ'}).then(r=>r===null?'ok':'unexpected answer',e=>'FAILED '+e.message)")
    pg.goto(U+"?tester=1", wait_until="networkidle")
    tst=pg.evaluate("ST.Study.rpc('study_load',{p_code:'TEST-ZZZZ-ZZZZ'}).then(r=>r===null&&ST.Study.tester?'ok':'unexpected answer',e=>'FAILED '+e.message)")
    print("study server:", ans, "| tester database:", tst); print("other hosts:", sorted(hosts-OK)); print("js errors:", errs)
    b.close()
    sys.exit(0 if ans==tst=="ok" and hosts<=OK and not errs else 1)
