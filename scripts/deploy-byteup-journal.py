#!/usr/bin/env python3
"""Add the same attribution to the VPS-only Kilim journal footer, without touching content."""
import importlib.util
import os, re, shutil, subprocess, tempfile, time
from pathlib import Path
from urllib.parse import urlparse
spec = importlib.util.spec_from_file_location("footer_deploy", "/tmp/kilim-byteup-deploy.py")
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)
files = ["lib/journal.cjs", "assets/journal.css"]
rule = "\n/* ByteUp attribution: match the existing dark journal footer. */\nfooter.kj-foot .developer-credit { color: #c9b9a5; }\nfooter.kj-foot .developer-credit a:hover, footer.kj-foot .developer-credit a:focus-visible { color: #e2be72; }\n"
root = d.ROOT
before = d.sha(root / "data/catalog.json")
source = (root/files[0]).read_bytes().decode("utf-8")
css = (root/files[1]).read_bytes().decode("utf-8")
if "developer-credit" in source:
    raise RuntimeError("Unexpected existing journal attribution, no writes")
source = d.once(source, "</head>", d.STYLE + "</head>", files[0])
source = d.once(source, "</div></footer>", d.CREDIT + "</div></footer>", files[0])
if rule in css:
    raise RuntimeError("Unexpected existing journal CSS")
css += rule
staged = dict(zip(files,[source.encode(),css.encode()]))
with tempfile.TemporaryDirectory() as tmp:
    test = Path(tmp)/"journal.cjs"
    test.write_bytes(staged[files[0]])
    subprocess.run(["node","--check",str(test)],check=True)
backup = Path(tempfile.mkdtemp(prefix="kilim-journal-byteup-backup-",dir="/root"))
changed = []
try:
    for p in files:
        dest = root/p
        b = backup/p
        b.parent.mkdir(parents=True,exist_ok=True)
        shutil.copy2(dest,b)
        st=dest.stat()
        os.chown(b,st.st_uid,st.st_gid)
        d.install(p,staged[p],dest)
        changed.append(p)
    subprocess.run(["systemctl","restart","kilim"],check=True)
    subprocess.run(["systemctl","is-active","--quiet","kilim"],check=True)
    paths = ["/journal/","/journal/vybor/","/journal/interer/","/journal/materialy/","/journal/uhod/","/journal/komnaty/","/journal/trendy/","/o-kilim/"]
    def verify(path):
        for retry in range(3):
            try:
                html=d.get("https://kilim.site"+path+"?byteup-check=20261231")
                if html.count(b"https://www.instagram.com/getbyteup.ai/")!=1 or b"/assets/developer-credit.css" not in html:
                    raise RuntimeError("Credit missing or duplicated: "+path)
                print("LIVE PASS",path,flush=True)
                return html.decode("utf-8")
            except Exception:
                if retry==2: raise
                time.sleep(2)
    home=verify(paths[0])
    extra = list(dict.fromkeys(re.findall(r'href="(/journal/[^"?#]+/)"',home)))
    article_paths=[p for p in extra if p not in paths][:3]
    for path in paths[1:]+article_paths:
        verify(path)
    print("CATALOG BEFORE",before,flush=True)
    print("CATALOG AFTER ",d.sha(root/"data/catalog.json"),flush=True)
    print("BACKUP",backup,flush=True)
    print("JOURNAL DEPLOY VERIFIED",flush=True)
except Exception:
    for p in reversed(changed):
        b=backup/p
        d.install(p,b.read_bytes(),b)
    if changed:
        subprocess.run(["systemctl","restart","kilim"],check=False)
    print("ROLLED BACK journal footer only",flush=True)
    raise
