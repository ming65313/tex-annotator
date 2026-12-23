"""Build TeX Annotator Desktop from a clean Windows checkout."""
import argparse
import hashlib
import json
import re
import os
from pathlib import Path
import subprocess
import tarfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "App"
CACHE = APP / "build" / "deps"
VERSION = (ROOT / "VERSION").read_text(encoding="ascii").strip()
if not re.fullmatch(r"v(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})", VERSION):
    raise ValueError("Expected a two-part tag, e.g. v1.0")
RELEASE = f"TeX-Annotator-{VERSION}-win-x64"
PACKAGES = {
    "python.zip": (
        "https://www.python.org/ftp/python/3.12.9/python-3.12.9-embed-amd64.zip",
        "615861fb801e8b04c847598db4e1e46e4b046295017caa37cb5486dde72b5865"),
    "sdk.zip": (
        "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2365.46/microsoft.web.webview2.1.0.2365.46.nupkg",
        "1b0146d842344b8462520fb38ad8eff46e52031c19b955376c227bec619faefd"),
    "katex.tar.gz": (
        "https://registry.npmjs.org/katex/-/katex-0.16.11.tgz",
        "8c5494c5f7d8e8bf73ff3fe64d4bd09a340e4878b7eec9bbd9ef8d8f3e24193f"),
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def fetch(name):
    url, expected = PACKAGES[name]
    file = CACHE / name
    if not file.exists():
        print("Downloading", url, flush=True)
        with urllib.request.urlopen(url, timeout=120) as response:
            data = response.read()
        if digest(data) != expected:
            raise ValueError(f"Unexpected SHA-256 for {name}")
        file.write_bytes(data)
    if digest(file.read_bytes()) != expected:
        raise ValueError(f"Remove corrupt cache file and retry: {file}")
    return file


def dependencies():
    CACHE.mkdir(parents=True, exist_ok=True)
    files = {}
    with zipfile.ZipFile(fetch("python.zip")) as py:
        for name in py.namelist():
            files["runtime/python/" + name] = py.read(name)
    with zipfile.ZipFile(fetch("sdk.zip")) as sdk:
        for name in ["Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll"]:
            files[name] = sdk.read("lib/net45/" + name)
        files["WebView2Loader.dll"] = sdk.read("build/native/x64/WebView2Loader.dll")
        for name in ["LICENSE.txt", "NOTICE.txt"]:
            files["runtime/WebView2/" + name] = sdk.read(name)
    with tarfile.open(fetch("katex.tar.gz")) as katex:
        for member in katex:
            name = member.name.removeprefix("package/dist/")
            if name in ("katex.min.js", "katex.min.css") or (
                    name.startswith("fonts/") and name.endswith(".woff2")):
                files["web/vendor/katex/" + name] = katex.extractfile(member).read()
        files["web/vendor/katex/LICENSE"] = katex.extractfile("package/LICENSE").read()
    for name, data in files.items():
        path = APP / name
        path.parent.mkdir(parents=True, exist_ok=True)
        if not path.exists() or path.read_bytes() != data:
            path.write_bytes(data)
    return files.keys()


# Never walk a live installation. Test data, project contents and WebView profiles
# must stay out of both the public repository and the binary archive.
APP_FILES = """
TeXAnnotator.exe updates.py web/update.js web/update.css desktop.py server.py AI_ANNOTATION_GUIDE.md scripts/ai_annotate.py
backend/__init__.py backend/annotations.py backend/compiler.py backend/history.py
backend/prefs.py backend/tex_meta.py backend/workspace.py
web/brand.png web/home.html web/templates.js web/home.js web/home.css web/index.html web/styles.css web/desktop.css web/review.css web/liquid-glass.css web/liquid-glass.js
web/js/api.js web/js/app.js web/js/compile-modal.js web/js/editor.js web/js/find-bar.js
web/js/position.js web/js/review.js web/js/tex-parser.js web/js/versions.js
""".split()


def package(deps):
    paths = ["VERSION", "TeXAnnotator.exe", "LICENSE", "README.md", "docs/README.en.md",
             "docs/USER_GUIDE.md", "docs/workspace.png", "docs/split-twilight.png", "docs/BUILD.md", "CHANGELOG.md"]
    paths += ["App/" + name for name in [*APP_FILES, *deps]]
    output = ROOT / "dist" / (RELEASE + ".zip")
    output.parent.mkdir(exist_ok=True)
    tmp = output.with_suffix(".tmp")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        manifest = {}
        for name in sorted(paths):
            source = ROOT / name
            if not source.resolve().is_relative_to(ROOT):
                raise ValueError(name)
            contents = source.read_bytes()
            manifest[name] = digest(contents)
            archive.writestr("tex-annotator/" + name, contents)
        archive.writestr("tex-annotator/release-files.json", json.dumps(manifest, indent=2))
    with zipfile.ZipFile(tmp) as archive:
        if archive.testzip() or len(archive.namelist()) != len(set(paths)) + 1:
            raise ValueError("Invalid release ZIP")
    tmp.replace(output)
    output.with_suffix(".zip.sha256").write_text(
        digest(output.read_bytes()) + "  " + output.name + "\n", encoding="ascii", newline="\n")
    print(output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release", action="store_true", help="Create portable ZIP and checksum")
    args = parser.parse_args()
    if os.name != "nt":
        parser.error("Build on Windows x64")
    deps = dependencies()
    subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass",
                    "-File", str(APP / "build.ps1")], cwd=APP, check=True)
    subprocess.run([str(APP / "runtime/python/python.exe"), "-B", "-X", "utf8",
                    "verify.py"], cwd=APP, check=True)
    if args.release:
        package(deps)


if __name__ == "__main__":
    main()
