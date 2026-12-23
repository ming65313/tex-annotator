"""Desktop project store. One private pipe per open project."""
import sys
from pathlib import Path
APP = Path(__file__).resolve().parent
sys.path.insert(0, str(APP))
import json, os, shutil, time, uuid
from backend.history import History
from server import AppState, PrefsStore, make_handler


BASE = APP / ("build/test" if os.getenv("TEX_DESKTOP_TEST") == "1" else "Data") / "Projects"
ASSETS = set(".tex .bib .bst .bbx .cbx .cls .sty .clo .cfg .def .ltx .dtx .tikz .pgf .eps .pdf .png .jpg .jpeg .svg .bmp .tif .tiff .csv .dat .tsv .bbl .ist .otf .ttf .bibtex .map .asy .mps .ps .lua .txt .xml .ins .fd .ldf .lbx".split())

def library():
    return APP.parent/"Projects" if BASE.parent == APP/"Data" else BASE.parent/"TestProjects"

def paper(meta):
    name=meta["directory"]
    if not name or Path(name).name!=name or name in (".",".."):
        raise ValueError("无效的项目目录")
    return library()/name

def copy_paper(src, dest, single=False):
    if src.suffix.lower() != ".tex" or not src.is_file():
        raise ValueError("请选择有效的 .tex 主文件")
    if src.is_relative_to(APP) or src.is_relative_to(library()) or (not single and (src.parent == Path(src.anchor) or APP.is_relative_to(src.parent))):
        raise ValueError("请选择软件外的独立项目目录，或选择仅导入主文件")
    total = count = 0
    def fail(error):
        raise error
    for root, dirs, names in os.walk(src.parent, onerror=fail):
        here = Path(root)
        dirs[:] = [d for d in dirs if not d.startswith(".") and d.lower() not in
                   ("node_modules","venv","__pycache__") and (here/d).resolve() != APP
                   and not (here/d).is_symlink() and not (here/d).is_junction()]
        if single:
            dirs.clear()
            names = [n for n in names if n.lower() in (src.name.lower(),src.name.lower()+".annotations.json")]
        for name in names:
            f = here/name
            if f.is_symlink() or not (f.suffix.lower() in ASSETS or name.lower().endswith(".tex.annotations.json")):
                continue
            total += f.stat().st_size
            count += 1
            if total > 1024**3 or count > 5000:
                raise ValueError("目录超过 1 GB 或 5000 个文件，请将主文件与所需附件放进单独文件夹再导入")
            out = dest/f.relative_to(src.parent)
            out.parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(f, out)

def save(folder, meta):
    tmp = folder/"meta.tmp"
    tmp.write_text(json.dumps(meta,ensure_ascii=False,indent=2),encoding="utf8")
    tmp.replace(folder/"meta.json")

def read(folder):
    return json.loads((folder/"meta.json").read_text(encoding="utf8"))

def command(req):
    BASE.mkdir(parents=True,exist_ok=True)
    action = req["action"]
    if action == "list":
        rows = []
        for path in BASE.glob("*/meta.json"):
            try:
                meta = read(path.parent)
            except (ValueError, OSError):
                rows.append(dict(name="项目记录损坏 · "+path.parent.name, main="请检查 meta.json",
                                 id=path.parent.name,time=0,warning=True))
                continue
            meta["pending"] = 0
            try:
                idx=path.parent/'history'/'index.json'
                if idx.exists():
                    key=json.loads(idx.read_bytes())['review']
                    rounds=json.loads((idx.parent/'objects'/key).read_bytes())
                    meta['pending']=sum(a['status']=='pending' for r in rounds for a in r['items'])
            except (ValueError,OSError,KeyError):meta['warning']=True
            rows.append(meta)
        return sorted(rows,key=lambda m:(m.get("pinned",False),m["time"]),reverse=True)
    name = req.get("name","").strip()
    if action in ("create","rename") and not 0<len(name)<=100:
        raise ValueError("项目名称应为 1 至 100 个字符")
    if action == "create":
        pid = uuid.uuid4().hex[:12]
        folder = BASE/pid
        import re
        label=re.sub(r'[<>:"/\\|?*\x00-\x1f]',"_",name)[:60].rstrip(". ")
        root=library()/((label if label and label.isascii() else "Project")+" ["+pid[:6]+"]")
        root.mkdir(parents=True)
        folder.mkdir()
        try:
            if req.get("source"):
                src = Path(req["source"]).resolve(strict=True)
                copy_paper(src,root,req.get("scope")=="single")
                main = src.name
            else:
                main = "main.tex"
                (root/main).write_text(req.get("template") or "\\documentclass{article}\n\\usepackage{amsmath,amssymb,amsthm}\n\n\\begin{document}\n\n\\section{Introduction}\n\n\\end{document}\n",encoding="utf8")
            meta = dict(directory=root.name,id=pid,name=name,main=main,time=time.time(),imported=bool(req.get("source")))
            with History(folder,root,meta).lock():pass
            save(folder,meta)
            return meta
        except Exception:
            shutil.rmtree(root,ignore_errors=True)
            shutil.rmtree(folder,ignore_errors=True)
            raise
    pid = req["id"]
    if len(pid)!=12 or any(c not in "0123456789abcdef" for c in pid):
        raise ValueError("无效项目")
    folder = BASE/pid
    meta = read(folder)
    if action == "rename": meta["name"] = name
    elif action == "pin": meta["pinned"] = not meta.get("pinned")
    elif action == "archive": meta["archived"] = not meta.get("archived")
    elif action == "open":
        meta["time"] = time.time()
        root = paper(meta)
        prefs = PrefsStore(folder)
        target,kind = root/meta["main"],"main"
        if not target.is_file():
            raise ValueError("项目主文件缺失，请在项目目录中恢复文件")
        state = AppState(root,target.relative_to(root).as_posix(),kind,prefs)
        state.project = meta
        handler = make_handler(state)()
        save(folder,meta)
        print(json.dumps(dict(name=meta["name"],root=str(root))),flush=True)
        for line in sys.stdin.buffer:
            req = json.loads(line)
            try:
                result = handler.handle(req)
            except Exception as exc:
                result = {"status":500,"data":{"error":str(exc)}}
            print(json.dumps(dict(seq=req["seq"],**result)),flush=True)
        return
    else: raise ValueError("未知操作")
    save(folder,meta)
    return meta

if __name__=="__main__":
    try:
        result=command(json.loads(sys.stdin.buffer.readline().decode("utf-8-sig")))
        if result is not None: print(json.dumps(result))
    except Exception as exc:
        print(json.dumps({"error":str(exc)}))
