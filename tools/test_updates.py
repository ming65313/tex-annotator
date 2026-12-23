"""Offline integration checks against an actual release ZIP, with simulated GitHub responses."""
import json
from pathlib import Path
import shutil
import sys
import tempfile
from unittest.mock import patch

base = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(base / "App"))
import updates as u


def rejects(fn):
    try:
        fn()
    except ValueError:
        return
    raise AssertionError("Expected rejection")


assert u.version("v1.10") > u.version("v1.9")
for invalid in ("v1.0.0", "1.0", "v01.0", "v1.0-beta"):
    rejects(lambda: u.version(invalid))
for path in ("App/Data/project", "../App/x", "Projects/a", "App/../Data/a", "App/CON.txt", "App/C:/x", ".git/config"):
    rejects(lambda: u.managed(base, path))
rejects(lambda: u.proxy_url("http://proxy.test"))
rejects(lambda: u.proxy_url("https://secret@proxy.test"))

tag = (base / "VERSION").read_text().strip()
archive = base / "dist" / f"TeX-Annotator-{tag}-win-x64.zip"
digest = u.hash_file(archive)
assert digest == archive.with_suffix(".zip.sha256").read_text().split()[0]
release = dict(tag_name=tag, assets=[dict(name=archive.name, digest="sha256:" + digest, state="uploaded")])
calls = []


def fake(url, limit, dest=None):
    calls.append(url)
    if dest is None:
        assert url == u.API
        return release
    assert url == f"https://mirror.test/https://github.com/{u.REPO}/releases/download/{tag}/{archive.name}"
    shutil.copyfile(archive, dest)


with tempfile.TemporaryDirectory(dir=base / "App/build") as tmp, patch.object(u, "fetch", fake):
    root = u.ROOT = Path(tmp).resolve()
    store = u.STORE = root / "App/Data/Updates"
    u.extract(archive, root, tag)
    assert not u.protected(root)
    assert not u.latest(tag).get("tag")
    # Simulate an earlier installation with a distinct file and version.
    (root / "VERSION").write_text("v0.0")
    (root / "App/web/home.html").write_text("old")
    files = json.loads((root / u.MANIFEST).read_text())
    for name in ("VERSION", "App/web/home.html"):
        files[name] = u.hash_file(root / name)
    (root / u.MANIFEST).write_text(json.dumps(files))
    assert not u.protected(root)
    for file in ["Projects/p/main.tex", "App/Data/Projects/p/meta.json", "App/Data/user_prefs.json"]:
        (root / file).parent.mkdir(parents=True, exist_ok=True)
        (root / file).write_text("keep me")
    u.command(dict(action="save", auto=True, proxy="https://mirror.test"))
    assert u.command(dict(action="auto"))["tag"] == tag
    assert not u.command(dict(action="auto"))
    u.command(dict(action="skip", tag=tag))
    with patch.object(u.time, "time", return_value=9999999999):
        assert not u.command(dict(action="auto"))
    assert u.command(dict(action="check"))["tag"] == tag
    release["prerelease"] = True
    assert not u.latest("v0.0").get("tag")
    release["prerelease"] = False
    req = dict(action="download", tag=tag, digest=digest)
    rejects(lambda: u.command(dict(req, digest="0"*64)))
    (root / ".git").mkdir()
    assert u.command(req)["downloaded"]
    (root / ".git").rmdir()
    (root / "App/web/home.html").write_text("edited")
    assert u.protected(root)
    (root / "App/web/home.html").write_text("old")
    job = store / u.command(req)["job"]

    def fail(*args):
        raise ValueError("startup failed")

    rejects(lambda: u.install(root, job, fail))
    assert (root / "App/web/home.html").read_text() == "old" and not u.protected(root)
    job = store / u.command(req)["job"]
    u.install(root, job, lambda *_: None)
    assert (root / "VERSION").read_text().strip() == tag and not u.protected(root)
    for file in ["Projects/p/main.tex", "App/Data/Projects/p/meta.json", "App/Data/user_prefs.json"]:
        assert (root / file).read_text() == "keep me"
print("PASS: release archive, versions, mirror, skip, developer safeguards, data preservation, rollback and upgrade")
