"""Regression checks run entirely in a temporary desktop workspace."""
from pathlib import Path
import sys, tempfile, subprocess, shutil, json
sys.path.insert(0,str(Path(__file__).parent.resolve()))
import desktop as d

from backend.annotations import create_annotation

with tempfile.TemporaryDirectory(dir=d.APP/"build") as temp:
    t=Path(temp)
    script=d.APP/"scripts"/"ai_annotate.py"
    d.APP=t/"app"
    d.BASE=d.APP/"Data"/"Projects"
    src=t/"中文 论文"
    (src/"sections").mkdir(parents=True)
    f=src/"main.tex"
    f.write_text("\\documentclass{article}\n\\begin{document}\nAlpha test.\n\\input{sections/test}\n\\end{document}\n",encoding="utf8")
    (src/"sections/test.tex").write_text("Section body.")
    (src/"refs.bib").write_text("")
    (src/".tex-annotator-snapshots").mkdir()
    (src/".tex-annotator-snapshots"/"old.tex").write_text("old")
    create_annotation(f,"main.tex",{"body":"已导入","anchorType":"file"})
    def before():
        return {p:p.read_bytes() for p in src.rglob("*") if p.is_file()}
    original=before()
    def new(scope):
        m=d.command(dict(action="create",name="项目甲",source=str(f),scope=scope))
        folder=d.paper(m)/d.PRIVATE
        paper=d.paper(m)
        state=d.AppState(paper,prefs=d.PrefsStore(folder))
        state.project=m
        return paper,d.make_handler(state)(),m["id"]
    a,h,key=new("folder")
    b,other,_=new("single")
    assert (a/"refs.bib").exists() and not (b/"refs.bib").exists()
    assert not (a/".tex-annotator-snapshots").exists()
    assert d.command(dict(action="list"))[0]["pending"]==0
    def call(method,url,**kw):
        res=h.handle(dict(method=method,url="/api/"+url,body=kw))
        assert res["status"]<400,res
        return res["data"]
    doc=call("GET","file?path=main.tex")
    assert len(doc["project"]["projectFiles"])==2 and len(doc["annotations"])==0
    call("PUT","file",path="main.tex",content=doc["content"].replace("Alpha","Beta"))
    assert "Beta" in (a/"main.tex").read_text() and (b/"main.tex").read_bytes()==original[f]
    assert h.handle(dict(method="GET",url="/api/file?path=../meta.json"))["status"]==403
    def work(action,**opts):
        return call("POST","work",action=action,file="main.tex",**opts)
    from backend.history import History
    history=History(a/d.PRIVATE,a,d.read(a/d.PRIVATE))
    assert not d.BASE.exists()
    assert h.handle(dict(method="GET",url="/api/file?path=.tex-annotator/meta.json"))["status"]==403
    assert not any(d.PRIVATE in name for name in history.files())
    rid=work("new",name="测试轮次")["id"]
    with history.lock(cli=True):
        ids=history.append(rid,"main.tex",[dict(action="replace",quote="Beta test.",suggest="Gamma test.",body="AI 核验")])
    result=work("review")
    assert result["items"][0]["status"]=="pending"
    assert work("accept",ids=ids,round=rid,revision=result["revision"])["done"]
    assert "Gamma" in (a/"main.tex").read_text()
    v=work("history")["versions"][0]["id"]
    work("undo")
    assert work("review")["items"][0]["status"]=="pending" and "Beta" in (a/"main.tex").read_text()
    work("redo")
    assert work("review")["items"][0]["status"]=="accepted"
    (a/"refs.bib").write_text("changed")
    (a/"sections/test.tex").unlink()
    (a/"extra.tex").write_text("new")
    assert len(work("compare",left=v,right="now")["changed"])==3
    work("new",name="下一轮")
    work("restore",version=v)
    assert not (a/"extra.tex").exists() and (a/"sections/test.tex").is_file() and not (a/"refs.bib").read_bytes()
    restored,=work("review")["items"]
    assert restored["batch"]==rid and restored["roundNumber"]==1 and restored["status"]=="accepted"
    fork=work("fork",version=v,name="分支")
    assert (d.paper(fork)/"main.tex").read_bytes()==(a/"main.tex").read_bytes()
    assert (d.paper(fork)/d.PRIVATE/"history"/"index.json").is_file()
    assert len(work("legacyNotes")["notes"])==1
    # Confirm overlap, stale revisions and partial matches never change any file.
    def expect_error(fn):
        try:fn()
        except ValueError:return
        raise AssertionError("expected rejection")
    def submit(items):
        new_id=work("new",name="审阅测试")["id"]
        with history.lock(cli=True):
            ids=history.append(new_id,"main.tex",items)
        return dict(ids=ids,round=new_id,revision=work("review")["revision"])
    def proposal(quote,suggest="Rewritten",action="replace"):
        return dict(quote=quote,suggest=suggest,body="测试理由",action=action)
    def check_pending(batch):
        rows=work("review")["items"]
        assert {x["id"] for x in rows if x["status"]=="pending"}==set(batch["ids"])
        assert any(x["batch"]==rid and x["status"]=="accepted" for x in rows)
    batch=submit([proposal("Gamma test."),proposal("Gamma")])
    start=(a/"main.tex").read_bytes()
    expect_error(lambda:work("accept",**batch))
    assert (a/"main.tex").read_bytes()==start
    check_pending(batch)
    work("accept",**dict(batch,ids=batch["ids"][:1]),edited="Delta test.")
    expect_error(lambda:work("reject",**batch))
    assert next(x for x in work("review")["items"] if x["status"]=="pending")["anchorStatus"]=="orphaned"
    work("undo")
    work("restore",version=v)
    batch=submit([proposal("Gamma","Delta"),proposal("test."," New.","insert_after")])
    (a/"main.tex").write_bytes(start.replace(b"Gamma",b"Elsewhere"))
    expect_error(lambda:work("accept",**batch))
    assert b"New." not in (a/"main.tex").read_bytes()
    (a/"main.tex").write_bytes(start)
    assert work("accept",**batch)["done"]
    assert b"Delta test. New." in (a/"main.tex").read_bytes()
    work("undo")
    assert work("reject",**dict(batch,revision=work("review")["revision"]))["done"]
    assert (a/"main.tex").read_bytes()==start
    work("undo")
    check_pending(batch)
    from backend.history import suggestion,locate
    expect_error(lambda:suggestion(proposal("abc"),"abc abc"))
    repeat=suggestion(dict(proposal("abc"),line=2),"abc\nabc")
    assert locate(repeat,"abc") is None
    work("restore",version=v)
    for action in ("pin","rename","archive"):
        d.command(dict(action=action,id=key,name="修改名称"))
    assert d.read(a/d.PRIVATE)["archived"] and d.read(a/d.PRIVATE)["pinned"]
    if "--compile" in sys.argv:
        r=call("POST","compile",path="sections/test.tex",recipe="xelatex",useMainFile=True)
        assert r["ok"] and r["compiledFile"]=="main.tex",str(r)[-800:]
    def contents(root):
        return {p.relative_to(root): p.read_bytes() for p in root.rglob("*") if p.is_file()}
    archive = dict(id=key, name="修改名称")
    active = d.command(dict(action="create", name="仍在使用"))
    expect_error(lambda: d.command(dict(action="trash",id=active["id"],name=active["name"])))
    expect_error(lambda: d.command(dict(action="trash",id=key,name="旧名称")))
    record = a/d.PRIVATE
    snapshot = contents(a), contents(record)
    d.command(dict(archive, action="trash"))
    assert not a.exists() and not record.exists()
    assert [p["id"] for p in d.command(dict(action="list")) if p["trashed"]] == [key]
    expect_error(lambda: d.command(dict(archive, action="purge")))
    a.mkdir()
    expect_error(lambda: d.command(dict(archive, action="restoreTrash")))
    a.rmdir()
    d.command(dict(archive, action="restoreTrash"))
    assert snapshot == (contents(a), contents(record))
    d.command(dict(archive, action="trash"))
    d.command(dict(archive, action="purge", confirm=key))
    assert not (d.trash_root()/key).exists() and not a.exists() and not record.exists()
    assert d.paper(active).exists() and b.exists()
    rows=lambda:d.command(dict(action="list"))
    # Simulate a pre-migration project, including history and layout.
    old=d.paper(active)
    location=old/d.PRIVATE
    (location/"layout.json").write_text('{"file":"main.tex"}')
    backup=contents(location)
    d.BASE.mkdir(exist_ok=True, parents=True)
    legacy=d.BASE/active["id"]
    location.rename(legacy)
    assert any(r["id"]==active["id"] for r in rows())
    assert not legacy.exists() and contents(location)==backup
    # Copy the folder, then rename and remove the original entirely.
    copy=shutil.copytree(old,d.library()/"复制件")
    rows()
    dup=d.read(copy/d.PRIVATE)
    assert dup["id"]!=active["id"] and dup["directory"]==copy.name
    assert contents(copy/d.PRIVATE/"history")==contents(location/"history")
    d.command(dict(action="pdfLocator",id=active["id"]))
    assert d.read(legacy)==dict(pdfLocator=True,directory=old.name)
    bridge=History(legacy,old,d.read(legacy))
    assert bridge.base==old/d.PRIVATE/"history"
    with bridge.lock(cli=True):
        bridge.submit("PDF test",{"main.tex":[dict(action="replace",quote="Introduction",suggest="New title",body="test")]})
    assert not (legacy/"history").exists()
    assert next(row for row in rows() if row.get("id")==active["id"])["pending"]==1
    moved=old.rename(d.library()/"已改名")
    rows()
    assert d.read(legacy)["directory"]==moved.name
    assert d.read(moved/d.PRIVATE)["id"]==active["id"]
    moved.rename(t/"outside")
    assert not any(r.get("id")==active["id"] for r in rows())
    assert not legacy.exists()
    assert (t/"outside"/"main.tex").is_file()
    assert (t/"outside"/d.PRIVATE/"layout.json").is_file()
    imported=d.command(dict(action="create",name="导入副本",source=str(t/"outside"/"main.tex")))
    assert next(r for r in rows() if r.get("id")==imported["id"])["pending"]==1
    assert imported["id"]!=active["id"]
    assert contents(d.paper(imported)/d.PRIVATE/"history")==contents(t/"outside"/d.PRIVATE/"history")
    assert (d.paper(imported)/d.PRIVATE).stat().st_file_attributes & 2
    assert all(not r.get("invalid") for r in rows())
    assert not any(d.PRIVATE in n for v in json.loads((copy/d.PRIVATE/"history/index.json").read_bytes())["versions"] for n in v["snap"]["files"])
    print("PASS: self-contained storage, legacy migration, copy, rename, deletion, PDF locator, archive and restore")
    assert before()==original
    print("PASS: imports, snapshots, annotations, AI, edits, isolation, metadata, source integrity",sys.argv[1:])
