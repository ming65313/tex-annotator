"""Desktop project store. One private pipe per open project."""
import sys
from pathlib import Path
APP = Path(__file__).resolve().parent
sys.path.insert(0, str(APP))
import json, os, re, shutil, time, uuid, ctypes, msvcrt
from contextlib import contextmanager
from backend.history import History
from server import AppState, PrefsStore, make_handler


PRIVATE = ".tex-annotator"
# Legacy location, used only to migrate and bridge older PDF readers.
BASE = APP / ("build/test" if os.getenv("TEX_DESKTOP_TEST") == "1" else "Data") / "Projects"
ASSETS = set(".tex .bib .bst .bbx .cbx .cls .sty .clo .cfg .def .ltx .dtx .tikz .pgf .eps .pdf .png .jpg .jpeg .svg .bmp .tif .tiff .csv .dat .tsv .bbl .ist .otf .ttf .bibtex .map .asy .mps .ps .lua .txt .xml .ins .fd .ldf .lbx".split())

def library():
    return APP.parent/"Projects" if BASE.parent == APP/"Data" else BASE.parent/"TestProjects"

def paper(meta):
    name=meta["directory"]
    if (not isinstance(name, str) or not name or Path(name).name!=name or
            name in (".","..") or name.lower()==".trash" or ":" in name or name.endswith((" ", "."))):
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

def import_record(src, folder):
    """Copy only known state files from an external portable project, never its identity."""
    previous = src.parent/PRIVATE
    if not (previous/"meta.json").is_file():
        return
    meta = checked_record(src.parent)
    if src.parent/meta["main"] != src:
        return
    if (previous/"history"/"rollback.json").exists():
        raise ValueError("原项目还有未完成的恢复操作，请先在原项目中完成恢复。")
    for name in ("layout.json", "user_prefs.json", "bounds.txt", "history/index.json"):
        source = previous/name
        if source.is_file():
            check_local(source)
            (folder/name).parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(source,folder/name)
    objects = previous/"history"/"objects"
    if objects.is_dir():
        target = folder/"history"/"objects"
        target.mkdir(parents=True,exist_ok=True)
        for obj in objects.iterdir():
            if re.fullmatch("[0-9a-f]{64}",obj.name) and obj.is_file() and not obj.is_symlink():
                shutil.copyfile(obj,target/obj.name)


def save(folder, meta):
    tmp = folder/("meta-"+uuid.uuid4().hex+".tmp")
    tmp.write_text(json.dumps(meta,ensure_ascii=False,indent=2),encoding="utf8")
    tmp.replace(folder/"meta.json")

def read(folder):
    return json.loads((folder/"meta.json").read_text(encoding="utf8"))

def trash_root():
    return library()/".trash"


def check_local(path):
    if path.is_symlink() or path.is_junction() or path.resolve() != path.absolute():
        raise ValueError("项目路径含链接或目录联接，已停止操作。")


def hidden(folder):
    # Hide the private folder in Explorer too, preserving existing attributes.
    if os.name == "nt":
        attrs = folder.stat().st_file_attributes
        if not attrs & 2:
            ctypes.windll.kernel32.SetFileAttributesW(str(folder), attrs | 2)


def init_record(root):
    folder = root/PRIVATE
    folder.mkdir()
    hidden(folder)
    return folder


@contextmanager
def library_lock():
    # Serialize library scans with rename, trash and ID allocation across processes.
    BASE.parent.mkdir(parents=True, exist_ok=True)
    with (BASE.parent/"library.lock").open("a+b") as guard:
        guard.seek(0)
        msvcrt.locking(guard.fileno(), msvcrt.LK_LOCK, 1)
        try:
            yield
        finally:
            guard.seek(0)
            msvcrt.locking(guard.fileno(), msvcrt.LK_UNLCK, 1)


def checked_record(root):
    folder = root/PRIVATE
    for path in (root, folder, folder/"meta.json", folder/"history", folder/"history"/"objects"):
        check_local(path)
    meta = read(folder)
    if not isinstance(meta,dict) or not isinstance(meta.get("id"),str) or not re.fullmatch("[0-9a-f]{12}",meta["id"]):
        raise ValueError("项目编号无效")
    if not all(isinstance(meta.get(k),str) and meta[k] for k in ("name","main","directory")):
        raise ValueError("项目信息不完整")
    main = Path(meta["main"])
    if main.is_absolute() or main.drive or ".." in main.parts or PRIVATE in main.as_posix().lower().split("/") or main.suffix.lower()!=".tex":
        raise ValueError("项目主文件路径无效")
    check_local(root/main)
    return meta


def migrate():
    # Never merge two records or recreate a deleted paper from a stale index.
    for path in BASE.glob("*/meta.json"):
        try:
            check_local(path.parent)
            check_local(path)
            old = read(path.parent)
            pid = path.parent.name
            if not re.fullmatch("[0-9a-f]{12}",pid) or old.get("id") != pid:
                continue
            root = paper(old)
            check_local(root)
            if root.is_dir() and root.name.endswith(" ["+pid[:6]+"]") and not (root/PRIVATE).exists():
                check_local(root/PRIVATE)
                path.parent.rename(root/PRIVATE)
                hidden(root/PRIVATE)
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue


def pdf_index(records, create=None):
    # A disposable location hint for the companion. Never store a project here.
    for path in BASE.glob("*/meta.json"):
        try:
            check_local(path.parent)
            check_local(path)
            hint = read(path.parent)
            if not isinstance(hint,dict) or set(hint)!={"pdfLocator","directory"} or hint["pdfLocator"] is not True:
                continue
            pid = path.parent.name
            if not re.fullmatch("[0-9a-f]{12}",pid):
                continue
            if pid not in records:
                path.unlink()
                path.parent.rmdir()
            elif hint["directory"] != records[pid][0].name:
                save(path.parent,dict(pdfLocator=True,directory=records[pid][0].name))
        except (OSError, ValueError):
            continue
    if create:
        folder = BASE/create
        check_local(folder)
        folder.mkdir(parents=True,exist_ok=True)
        path = folder/"meta.json"
        check_local(path)
        if path.exists() and read(folder).get("pdfLocator") is not True:
            raise ValueError("旧项目记录冲突，未覆盖。")
        save(folder,dict(pdfLocator=True,directory=records[create][0].name))


def scan():
    check_local(library())
    check_local(trash_root())
    check_local(BASE)
    migrate()
    records, deleted, issues = {}, {}, []
    candidates = []
    for parent, trashed in ((library(),False),(trash_root(),True)):
        for path in parent.glob("*/"+PRIVATE+"/meta.json"):
            root = path.parent.parent
            if root == trash_root():
                continue
            try:
                meta = checked_record(root)
                if trashed:
                    if root.name != meta["id"] or not meta.get("archived"):
                        raise ValueError("无效的回收站记录")
                    paper(meta)
                    deleted[root.name]=(root,meta)
                else:
                    candidates.append((root,meta))
            except (OSError, ValueError, TypeError, KeyError):
                issues.append(dict(name="项目记录异常 · "+root.name,main="请检查 .tex-annotator",time=0,warning=True,invalid=True))
    # Prefer the original folder if the user has copied a project in Explorer.
    candidates.sort(key=lambda pair:(pair[0].name!=pair[1]["directory"],pair[0].name.lower()))
    for root, meta in candidates:
        pid=meta["id"]
        duplicate=pid in records or pid in deleted
        if duplicate:
            pid=meta["id"]=uuid.uuid4().hex[:12]
            meta["name"]=meta["name"][:90]+"（副本）"
        if duplicate or meta["directory"]!=root.name:
            meta["directory"]=root.name
            save(root/PRIVATE,meta)
        records[pid]=(root,meta)
    pdf_index(records)
    return records, deleted, issues


def change_archive(req, records, deleted):
    action, pid = req["action"], req["id"]
    source = records if action=="trash" else deleted
    if pid not in source:
        raise ValueError("未找到项目，请刷新项目库。")
    root, meta = source[pid]
    if meta.get("archived") is not True or meta["name"]!=req.get("name"):
        raise ValueError("项目状态已变更，请刷新后重试。")
    entry = trash_root()/pid
    check_local(entry)
    if action == "trash":
        trash_root().mkdir(exist_ok=True)
        hidden(trash_root())
        if entry.exists():
            raise ValueError("回收站项目冲突。")
        root.rename(entry)
        del records[pid]
        pdf_index(records)
    elif action == "restoreTrash":
        dest = paper(meta)
        check_local(dest)
        if dest.exists():
            raise ValueError("原项目位置已被占用，操作已取消。")
        root.rename(dest)
    elif action == "purge" and req.get("confirm")==pid:
        if root != entry or root.resolve().parent != trash_root().resolve():
            raise ValueError("无效的回收站项目。")
        shutil.rmtree(root)
    else:
        raise ValueError("请确认永久删除。")
    return dict(id=pid)


def summary(root, meta, trashed):
    row = dict(meta, trashed=trashed, pending=0)
    row["missing"] = not (root/meta["main"]).is_file()
    try:
        folder=root/PRIVATE/"history"
        index=folder/"index.json"
        if index.exists():
            key=json.loads(index.read_bytes())["review"]
            if not re.fullmatch("[0-9a-f]{64}",key):
                raise ValueError("无效批注索引")
            rounds=json.loads((folder/"objects"/key).read_bytes())
            row["pending"]=sum(a["status"]=="pending" for r in rounds for a in r["items"])
    except (ValueError,OSError,KeyError,TypeError):
        row["warning"]=True
    return row


def command(req):
    if req["action"]=="open":
        with library_lock():
            result = library_command(req)
        # Never hold the library lock for the lifetime of an editor window.
        config, handler = result
        print(json.dumps(config),flush=True)
        for line in sys.stdin.buffer:
            req = json.loads(line)
            try:
                result = handler.handle(req)
            except Exception as exc:
                result = {"status":500,"data":{"error":str(exc)}}
            print(json.dumps(dict(seq=req["seq"],**result)),flush=True)
        return
    with library_lock():
        return library_command(req)


def library_command(req):
    action = req["action"]
    records, deleted, rows = scan()
    if action == "list":
        rows.extend(summary(root,meta,False) for root,meta in records.values())
        rows.extend(summary(root,meta,True) for root,meta in deleted.values())
        return sorted(rows,key=lambda m:(bool(m.get("pinned")),m.get("time",0) if isinstance(m.get("time"),(int,float)) else 0),reverse=True)
    name = req.get("name","").strip()
    if action in ("create","rename") and not 0<len(name)<=100:
        raise ValueError("项目名称应为 1 至 100 个字符")
    if action == "create":
        pid = uuid.uuid4().hex[:12]
        label=re.sub(r'[<>:"/\\|?*\x00-\x1f]',"_",name)[:60].rstrip(". ")
        root=library()/((label if label and label.isascii() else "Project")+" ["+pid[:6]+"]")
        root.mkdir(parents=True)
        try:
            folder=init_record(root)
            if req.get("source"):
                src = Path(req["source"]).resolve(strict=True)
                single = req.get("scope")=="single"
                copy_paper(src,root,single)
                if not single:
                    import_record(src,folder)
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
            raise
    pid = req["id"]
    if len(pid)!=12 or any(c not in "0123456789abcdef" for c in pid):
        raise ValueError("无效项目")
    if action in ("trash", "restoreTrash", "purge"):
        return change_archive(req, records, deleted)
    if pid not in records:
        raise ValueError("项目已移动或删除，请刷新项目库。")
    root, meta = records[pid]
    folder = root/PRIVATE
    if action == "pdfLocator":
        pdf_index(records, pid)
        return {"id":pid}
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
        return dict(name=meta["name"],root=str(root)),handler
    else: raise ValueError("未知操作")
    save(folder,meta)
    return meta

if __name__=="__main__":
    try:
        result=command(json.loads(sys.stdin.buffer.readline().decode("utf-8-sig")))
        if result is not None: print(json.dumps(result))
    except Exception as exc:
        print(json.dumps({"error":str(exc)}))
