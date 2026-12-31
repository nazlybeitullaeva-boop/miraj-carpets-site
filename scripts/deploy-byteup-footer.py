#!/usr/bin/env python3
"""Deploy only the already reviewed ByteUp footer markup, preserving VPS-local data/code."""
from pathlib import Path
import hashlib, os, shutil, subprocess, tempfile, time, urllib.request

ROOT = Path("/opt/kilim")
BASE = "https://raw.githubusercontent.com/nazlybeitullaeva-boop/miraj-carpets-site/30a8eb8fc0b194fb3fcf9c55296f5c5cc317c306/"
CREDIT = '<div class="developer-credit" lang="en">Designed &amp; developed by <a href="https://www.instagram.com/getbyteup.ai/" target="_blank" rel="noopener noreferrer">ByteUp <span aria-hidden="true">\u2197</span></a></div>'
STYLE = '<link rel="stylesheet" href="/assets/developer-credit.css">'
CSS = "assets/developer-credit.css"
FILES = ["index.html", "api/product.js", "lib/seo.cjs", "lib/review-page.cjs", "order.html", "payment.html"]
def once(s, old, new, path):
    if s.count(old) != 1:
        raise RuntimeError(f"{path}: expected exactly one anchor {old!r}, found {s.count(old)}")
    return s.replace(old, new, 1)
def patch(path, s):
    if 'developer-credit' in s:
        if s.count(CREDIT) == (2 if path == "lib/seo.cjs" else 1) and STYLE in s:
            return s
        raise RuntimeError(f"{path}: existing unexpected credit; refusing to overwrite")
    s = once(s, "</head>", STYLE + "</head>", path)
    if path == "index.html":
        s = once(s, "</nav></footer>", '</nav>\n<div class="developer-credit-wrap">' + CREDIT + '</div>\n</footer>', path)
    elif path == "lib/review-page.cjs":
        s = once(s, "</p></footer>", "</p>" + CREDIT + "</footer>", path)
    elif path == "lib/seo.cjs":
        if s.count("</footer>") != 2:
            raise RuntimeError(f"{path}: unexpected footer count")
        s = s.replace("</footer>", CREDIT + "</footer>")
    elif path == "api/product.js":
        s = once(s, '<div class="links">', '<footer class="links">', path)
        s = once(s, '</a></div><script type="application/ld+json">', '</a>' + CREDIT + '</footer><script type="application/ld+json">', path)
    else:
        s = once(s, "</main>", "<footer>" + CREDIT + "</footer>\n</main>", path)
    return s
def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()
def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent":"Kilim deployment smoke test", "Cache-Control":"no-cache"}), timeout=20) as res:
        return res.read()
def install(path, data, reference):
    dest = ROOT / path
    st = reference.stat()
    fd, tempname = tempfile.mkstemp(prefix=".byteup-", dir=dest.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.chmod(tempname, st.st_mode & 0o777)
        os.chown(tempname, st.st_uid, st.st_gid)
        os.replace(tempname, dest)
    finally:
        if os.path.exists(tempname):
            os.unlink(tempname)

def main():
    before = sha(ROOT / "data/catalog.json")
    print("CATALOG BEFORE", before, flush=True)
    staged = {}
    for p in FILES:
        s = (ROOT / p).read_bytes().decode("utf-8")
        staged[p] = patch(p, s).encode("utf-8")
    css = get(BASE + CSS)
    blob = hashlib.sha1(f"blob {len(css)}\0".encode() + css).hexdigest()
    if blob != "de0fbe866356cc44afe3652036183335b6787515":
        raise RuntimeError("CSS checksum mismatch")
    staged[CSS] = css
    if (ROOT / CSS).exists() and (ROOT / CSS).read_bytes() != css:
        raise RuntimeError("Existing CSS differs; refusing overwrite")
    with tempfile.TemporaryDirectory(prefix="kilim-byteup-check-") as tmp:
        for p, data in staged.items():
            f = Path(tmp) / Path(p).name
            f.write_bytes(data)
            if p.endswith((".js", ".cjs")):
                subprocess.run(["node", "--check", str(f)], check=True)
    backup = Path(tempfile.mkdtemp(prefix="kilim-byteup-backup-", dir="/root"))
    changed = []
    existed = {}
    try:
        for p, data in staged.items():
            dest = ROOT / p
            existed[p] = dest.exists()
            if dest.exists() and dest.read_bytes() == data:
                continue
            if dest.exists():
                b = backup / p
                b.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(dest, b)
                st = dest.stat()
                os.chown(b, st.st_uid, st.st_gid)
            install(p, data, dest if dest.exists() else ROOT / "index.html")
            changed.append(p)
        print("BACKUP", backup, "CHANGED", ", ".join(changed), flush=True)
        if changed:
            subprocess.run(["systemctl", "restart", "kilim"], check=True)
        subprocess.run(["systemctl", "is-active", "--quiet", "kilim"], check=True)
        for route in ["/", "/reviews", "/kovry/kollekcii/", "/kovry/kollekciya-viere/", "/kovry/iranskie-kovry/", "/catalog/kovry-opt-48492/"]:
            for retry in range(3):
                try:
                    html = get("https://kilim.site" + route + "?byteup-check=20261231")
                    if html.count(b"https://www.instagram.com/getbyteup.ai/") != 1:
                        raise RuntimeError("credit missing or duplicated")
                    if b"/assets/developer-credit.css" not in html:
                        raise RuntimeError("stylesheet not linked")
                    print("LIVE PASS", route, flush=True)
                    break
                except Exception:
                    if retry == 2:
                        raise
                    time.sleep(2)
        print("CATALOG AFTER ", sha(ROOT / "data/catalog.json"), flush=True)
        print("DEPLOY VERIFIED", flush=True)
    except Exception:
        for p in reversed(changed):
            if existed[p]:
                b = backup / p
                install(p, b.read_bytes(), b)
            else:
                (ROOT / p).unlink()
        if changed:
            subprocess.run(["systemctl", "restart", "kilim"], check=False)
        print("ROLLED BACK footer changes only", flush=True)
        raise
if __name__ == "__main__":
    main()
