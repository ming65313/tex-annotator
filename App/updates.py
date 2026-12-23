"""Stable GitHub releases. Only the ZIP may pass through a user-selected mirror."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
STORE = ROOT / ("App/build/test/Updates" if os.getenv("TEX_DESKTOP_TEST") == "1" else "App/Data/Updates")
REPO = "ming65313/tex-annotator"
API = f"https://api.github.com/repos/{REPO}/releases/latest"
MANIFEST = "release-files.json"
LIMIT = 256 * 1024 * 1024


def version(tag):
    if not isinstance(tag, str) or not re.fullmatch(r"v(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})", tag):
        raise ValueError("版本号应为 v1.0 这样的两段式数字")
    return tuple(map(int, tag[1:].split(".")))


def hash_file(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def proxy_url(value):
    value = value.strip()
    if not value:
        return ""
    u = urllib.parse.urlsplit(value)
    if (u.scheme != "https" or not u.hostname or u.username is not None or
            u.query or u.fragment or "\\" in value or any(c.isspace() for c in value)):
        raise ValueError("请填写 HTTPS 下载代理前缀，不含账号、参数或片段")
    return value.rstrip("/") + "/"


def fetch(url, limit, dest=None):
    req = urllib.request.Request(url, headers={"User-Agent": "TeX-Annotator-Windows"})
    with urllib.request.urlopen(req, timeout=20) as response:
        if not response.url.startswith("https://"):
            raise ValueError("下载连接不安全")
        if dest is None:
            data = response.read(limit + 1)
            if len(data) > limit:
                raise ValueError("版本信息过大")
            return json.loads(data)
        deadline = time.monotonic() + 300
        with dest.open("wb") as output:
            while chunk := response.read(128 * 1024):
                if output.tell() + len(chunk) > limit or time.monotonic() > deadline:
                    raise ValueError("更新包过大或下载超时")
                output.write(chunk)


def latest(current):
    try:
        release = fetch(API, 2**21)
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return {"message": "仓库尚未公开或还没有正式发布版本。"}
        raise
    if release.get("draft") or release.get("prerelease"):
        return {"message": "暂无可用正式版。"}
    tag = release["tag_name"]
    if version(tag) <= version(current):
        return {"message": "当前已是最新版本。"}
    name = f"TeX-Annotator-{tag}-win-x64.zip"
    asset = next((a for a in release["assets"] if a["name"] == name and a["state"] == "uploaded"), None)
    if not asset or not re.fullmatch("sha256:[0-9a-f]{64}", asset.get("digest") or ""):
        raise ValueError("正式版尚未提供完整的 Windows 包或 GitHub SHA-256 校验值。")
    return dict(tag=tag, name=name, digest=asset["digest"][7:],
                notes=(release.get("body") or "此版本未提供更新说明。")[:12000],
                message=f"发现新版本 {tag}")


def managed(root, name):
    parts = name.split("/")
    if (not all(re.fullmatch(r"[A-Za-z0-9_.+-]+", p) and not p.endswith(".")
                and not re.fullmatch(r"(?i)(con|aux|prn|nul|com[1-9]|lpt[1-9])", p.split(".")[0])
                for p in parts)
            or not (name in {"VERSION", "LICENSE", "README.md", "CHANGELOG.md", "TeXAnnotator.exe", MANIFEST}
                    or name.startswith("docs/") or name.startswith("App/") and len(parts) > 1
                    and parts[1].lower() not in {"data", "projects", "build", ".git"})):
        raise ValueError("更新包中包含非程序路径")
    path = root
    for part in parts:
        path /= part
        if path.is_symlink() or path.is_junction():
            raise ValueError("更新路径中有符号链接或目录联接")
    return path


def inventory(root):
    files = json.loads(managed(root, MANIFEST).read_text("utf8"))
    required = {"VERSION", "App/updates.py", "TeXAnnotator.exe", "App/TeXAnnotator.exe",
                "App/web/home.html", "App/web/update.js", "App/runtime/python/python.exe"}
    if not required.issubset(files) or MANIFEST in files or len({n.lower() for n in files}) != len(files):
        raise ValueError("发布清单不完整")
    for name, digest in files.items():
        if hash_file(managed(root, name)) != digest:
            raise ValueError("程序文件已改动或损坏，请保留本地版本。")
    return files


def protected(root):
    if any((root / name).exists() for name in (".git", "App/Desktop.cs", "tools/build.py")):
        return "开发目录受保护，更新包只下载，不覆盖源码。"
    try:
        inventory(root)
    except (OSError, ValueError, TypeError):
        return "本地程序已修改或缺少发布清单，仅下载更新包。"
    return ""


def extract(archive, stage, tag):
    seen = set()
    with zipfile.ZipFile(archive) as z:
        if len(z.filelist) > 4096 or sum(i.file_size for i in z.filelist) > 4 * LIMIT:
            raise ValueError("更新包超出限制")
        for info in z.filelist:
            prefix, _, name = info.filename.partition("/")
            if prefix != "tex-annotator" or name.lower() in seen:
                raise ValueError("更新包目录异常")
            seen.add(name.lower())
            target = managed(stage, name)
            target.parent.mkdir(parents=True, exist_ok=True)
            with z.open(info) as src, target.open("xb") as out:
                shutil.copyfileobj(src, out)
    files = inventory(stage)
    if len(files) + 1 != len(seen) or (stage / "VERSION").read_text().strip() != tag:
        raise ValueError("更新清单与版本不一致")


def install(root, job, launch):
    """Run from a private runtime after the original desktop process exits."""
    stage, backup = job / "stage", job / "backup"
    if protected(root):
        raise ValueError("本地文件已改变，更新已停止。")
    old, new = inventory(root), inventory(stage)
    if version((stage / "VERSION").read_text().strip()) <= version((root / "VERSION").read_text().strip()):
        raise ValueError("禁止降级")
    changes = sorted(k for k in old.keys() | new.keys() if old.get(k) != new.get(k)) + [MANIFEST]
    for name in changes:
        target = managed(root, name)
        if name not in old and name != MANIFEST and target.exists():
            raise ValueError("新版本与本地文件冲突，已停止安装。")
        if target.exists():
            saved = backup / name
            saved.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(target, saved)
    applied = []
    try:
        for name in changes:
            target = managed(root, name)
            target.parent.mkdir(parents=True, exist_ok=True)
            if name in new or name == MANIFEST:
                os.replace(stage / name, target)
            else:
                target.unlink()
            applied.append(name)
        inventory(root)
        launch(root, job)
    except Exception:
        for name in reversed(applied):
            saved = backup / name
            target = managed(root, name)
            if saved.exists():
                os.replace(saved, target)
            else:
                target.unlink(missing_ok=True)
        raise


def restart(root, job):
    ready = job / "ready"
    proc = subprocess.Popen([root / "App/TeXAnnotator.exe"], cwd=root / "App",
                            env=dict(os.environ, TEX_UPDATE_READY=str(ready)))
    for _ in range(450):
        if ready.exists():
            return
        if proc.poll() is not None:
            break
        time.sleep(.1)
    if proc.poll() is None:
        proc.terminate()
        proc.wait(10)
    raise RuntimeError("新版本启动失败")


def apply(job, pid):
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = wintypes.HANDLE
    handle = kernel.OpenProcess(0x100000, False, pid)
    if not handle:
        return
    (job / "waiting").touch()
    if kernel.WaitForSingleObject(wintypes.HANDLE(handle), 60000) != 0 or not (job / "commit").exists():
        return
    root = job.parents[3]
    try:
        install(root, job, restart)
        shutil.rmtree(job / "backup", ignore_errors=True)
    except Exception as exc:
        (job / "failure.txt").write_text(str(exc), encoding="utf8")
        (job.parent / "notice.txt").write_text("更新未完成，请检查本地文件及更新日志。", encoding="utf8")
        if not protected(root):
            subprocess.Popen([root / "TeXAnnotator.exe"], cwd=root)


def save(path, state):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(state), encoding="utf8")
    tmp.replace(path)


def command(req):
    STORE.mkdir(parents=True, exist_ok=True)
    # Only remove completed staging jobs. Retain backups and logs on failure.
    for folder in STORE.glob("job-*"):
        if (folder / "ready").is_file() and not folder.is_junction() and not folder.is_symlink():
            if time.time() - folder.stat().st_mtime > 3600 and not (folder / "backup").exists():
                shutil.rmtree(folder, ignore_errors=True)
    path = STORE / "settings.json"
    try:
        state = json.loads(path.read_text("utf8"))
    except (OSError, ValueError):
        state = {}
    action = req["action"]
    current = (ROOT / "VERSION").read_text().strip()
    version(current)
    if action == "save":
        state.update(auto=req["auto"] is True, proxy=proxy_url(req["proxy"]))
        save(path, state)
    result = dict(current=current, auto=state.get("auto", True), proxy=state.get("proxy", ""))
    if action in ("settings", "save"):
        return result
    if action == "skip":
        version(req["tag"])
        state["skip"] = req["tag"]
        save(path, state)
        return dict(result, message="已跳过该版本，手动检查仍可查看。")
    if action == "auto":
        notice = STORE / "notice.txt"
        if notice.exists():
            result["message"] = notice.read_text("utf8")
            notice.unlink()
            return result
        if not result["auto"] or 0 <= time.time() - state.get("last", 0) < 86400:
            return {}
        state["last"] = time.time()
        save(path, state)
    if action not in ("check", "auto", "download"):
        raise ValueError("未知更新操作")
    release = latest(current)
    if action == "auto" and (not release.get("tag") or state.get("skip") == release["tag"]):
        return {}
    result.update(release)
    if not release.get("tag"):
        return result
    result["reason"] = protected(ROOT)
    if action != "download":
        return result
    if release["tag"] != req["tag"] or release["digest"] != req["digest"]:
        raise ValueError("发布内容有变化，请重新检查版本。")
    name = release["name"]
    url = f"https://github.com/{REPO}/releases/download/{release['tag']}/{name}"
    job = Path(tempfile.mkdtemp(prefix="job-", dir=STORE))
    try:
        package = job / name
        fetch(proxy_url(result["proxy"]) + url, LIMIT, package)
        if hash_file(package) != release["digest"]:
            raise ValueError("SHA-256 校验失败，未安装更新。")
        if result["reason"]:
            package.replace(STORE / name)
            shutil.rmtree(job)
            return dict(result, downloaded=True, message="已校验并保存至 App/Data/Updates。")
        extract(package, job / "stage", req["tag"])
        package.unlink()
        shutil.copytree(ROOT / "App/runtime/python", job / "python")
        shutil.copy2(ROOT / "App/updates.py", job / "apply.py")
        return dict(result, job=job.name)
    except Exception:
        shutil.rmtree(job, ignore_errors=True)
        raise


if __name__ == "__main__":
    if len(sys.argv) == 2:
        apply(Path(__file__).resolve().parent, int(sys.argv[1]))
    else:
        try:
            print(json.dumps(command(json.loads(sys.stdin.buffer.readline().decode("utf-8-sig")))))
        except urllib.error.HTTPError as exc:
            print(json.dumps({"error": f"GitHub 请求失败（HTTP {exc.code}），请稍后重试。"}))
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            print(json.dumps({"error": "网络连接失败，请检查网络或代理后重试。"}))
        except Exception as exc:
            print(json.dumps({"error": str(exc)}))
