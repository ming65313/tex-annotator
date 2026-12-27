"""Project history. Immutable content objects and an atomically replaced index."""
from pathlib import Path
import json, hashlib, uuid, time, os, shutil, msvcrt, difflib
from contextlib import contextmanager
from bisect import bisect_right
import re

from .tex_meta import collect_project_context

def uid():
    return uuid.uuid4().hex[:16]

def encoded(x):
    return json.dumps(x,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode('utf8')

def digest(data):
    return hashlib.sha256(data).hexdigest()

def write(path,data):
    path.parent.mkdir(exist_ok=True,parents=True)
    tmp=path.with_name('.'+uid()+'.tmp')
    try:
        with tmp.open('xb') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)

class TextIndex:
    '''Shared only within one operation on one immutable source string.'''
    def __init__(self,text):
        self.sha=digest(text.encode())
        self.starts=[0]+[m.end() for m in re.finditer('\n',text)]

    def line(self,pos):
        return bisect_right(self.starts,pos)

def locate(a,text,index=None):
    if a.get('blocked'):return None
    q=a['quote']
    if not q:return None
    if a['hash']==(index.sha if index else digest(text.encode())):
        return a['pos'] if text.startswith(q,a['pos']) else None
    candidates=[]
    i=text.find(q)
    while i>=0:
        left,right=a['left'],a['right']
        j=i+len(q)
        if ((not left and i==0) or (left and text.endswith(left,0,i))) and (
            (not right and j==len(text)) or (right and text.startswith(right,j))):
            candidates.append(i)
        i=text.find(q,i+1)
    if len(candidates)==1:return candidates[0]
    # Allow a paragraph to move intact. Never select the first of several hits.
    if text.find(q)==text.rfind(q) and q in text and len(q)>=10 and not a.get('repeated'):
        i=text.index(q)
        if (a['left'] and text.endswith(a['left'][-12:],0,i)) or (a['right'] and text.startswith(a['right'][:12],i+len(q))):
            return i
    return None

def bind(a,text,pos,index=None):
    index=index or TextIndex(text)
    j=pos+len(a['quote'])
    a.update(pos=pos,left=text[max(0,pos-36):pos],right=text[j:j+36],
             line=index.line(pos),hash=index.sha,repeated=text.find(a['quote'])!=text.rfind(a['quote']))

def applied_span(a):
    value=a.get('applied',a['suggest'])
    if a['action']=='insert_after':return a['quote']+value
    if a['action']=='insert_before':return value+a['quote']
    return value

def remember_applied(a,text,pos,index):
    span=applied_span(a)
    if not text.startswith(span,pos):raise ValueError('修改位置校验失败')
    left,right=text[max(0,pos-36):pos],text[pos+len(span):pos+len(span)+36]
    key=left+span+right
    repeated=bool(key and (text.find(key)!=pos-len(left) or text.find(key,pos-len(left)+1)>=0))
    a['guard']=dict(pos=pos,hash=index.sha,left=left,right=right,repeated=repeated)
    start=pos+(len(a['quote']) if a['action']=='insert_after' else 0)
    a['location']=dict(pos=start,quote=a.get('applied',a['suggest']),line=index.line(start))

def applied_position(a,text,index):
    # An old record has the original surrounding context, but no post-edit hash.
    span=applied_span(a)
    guard=a.get('guard')
    if guard and guard['hash']==index.sha:
        pos=guard['pos']
        return pos if text.startswith(span,pos) else None
    if guard and guard.get('repeated'):return None
    ref=guard or a
    left,right=ref['left'],ref['right']
    needle=left+span+right
    if not needle:return 0 if not text else None
    at=text.find(needle)
    if at<0 or at!=text.rfind(needle):return None
    if not left and at!=0:return None
    if not right and at+len(needle)!=len(text):return None
    pos=at+len(left)
    if not guard:
        expected=a['pos']
        if a.get('location'):
            expected=a['location']['pos']-(len(a['quote']) if a['action']=='insert_after' else 0)
        if pos!=expected:return None
    return pos

def suggestion(data,text,index=None):
    index=index or TextIndex(text)
    action=data.get('action')
    if action not in ('insert_before','insert_after','replace','delete'):
        raise ValueError('必须指定 replace、delete、insert_before 或 insert_after')
    body=data.get('body','').strip()
    q=data.get('quote','').replace('\r\n','\n')
    s=data.get('suggest','').replace('\r\n','\n')
    if not q.strip() or not body:raise ValueError('需要精确原文和具体理由')
    if action=='delete':
        if s:raise ValueError('删除建议请勿填写替换文本')
    elif not s.strip() or (action=='replace' and s==q):
        raise ValueError('请给出有实际改动的完整 LaTeX')
    hits=[]
    i=text.find(q)
    while i>=0:
        if not data.get('line') or index.line(i)==int(data['line']):hits.append(i)
        if len(hits)>1:break
        i=text.find(q,i+1)
    if len(hits)!=1:raise ValueError('原文缺失、行号不符或定位不唯一，请扩展原文范围')
    a=dict(id=uid(),body=body,quote=q,suggest=s,action=action,status='pending')
    bind(a,text,hits[0],index)
    return a

def diff(a,b):
    out=[]
    x,y=a.splitlines(keepends=True),b.splitlines(keepends=True)
    for tag,i,j,k,l in difflib.SequenceMatcher(None,x,y,autojunk=False).get_opcodes():
        for n in range(max(j-i,l-k)):
            out.append([tag,i+n+1 if i+n<j else None,x[i+n] if i+n<j else '',
                        k+n+1 if k+n<l else None,y[k+n] if k+n<l else ''])
    return out

class History:
    def __init__(self,folder,root,meta):
        self.root=root.resolve()
        if meta.get("pdfLocator") is True:
            # Older PDF feedback scripts pass the disposable location hint as a record.
            pid=folder.name
            folder=self.root/".tex-annotator"
            if folder.resolve()!=folder or meta.get("directory")!=self.root.name:
                raise ValueError("PDF 关联目录已变化，请重新打开项目")
            meta=json.loads((folder/"meta.json").read_bytes())
            if meta.get("id")!=pid:
                raise ValueError("PDF 关联项目不匹配")
        self.project_id=meta['id']
        self.main=meta['main']
        self.base=folder/'history'
        self.base.mkdir(exist_ok=True,parents=True)
        self.index=self.base/'index.json'
        self.recovery=self.base/'rollback.json'
        self.cache={}
        self.undo=[]
        self.redo=[]

    def path(self,rel):
        p=self.root/rel
        if any(part.rstrip(' .').lower()=='.tex-annotator' for part in Path(rel).parts):
            raise ValueError('项目内部数据不可作为源文件')
        if not p.resolve().is_relative_to(self.root) or p.resolve()!=p or ':' in rel or '..' in Path(rel).parts or Path(rel).is_absolute():
            raise ValueError('非法项目路径')
        return p

    def put(self,raw):
        key=digest(raw)
        path=self.base/'objects'/key
        if not path.exists():write(path,raw)
        return key

    def get(self,key):
        if len(key)!=64 or not all(c in '0123456789abcdef' for c in key):raise ValueError('无效版本对象')
        raw=(self.base/'objects'/key).read_bytes()
        if digest(raw)!=key:raise ValueError('历史文件校验失败')
        return raw

    def files(self):
        result={}
        def fail(e):raise e
        if not self.root.is_dir():raise ValueError('项目目录已移动，已停止写入')
        for parent,dirs,files in os.walk(self.root,onerror=fail):
            d=Path(parent)
            dirs[:]=[v for v in dirs if v.lower() not in ('.git','.tex-annotator','.tex-annotator-snapshots','__pycache__') and not (d/v).is_symlink() and not (d/v).is_junction()]
            for name in files:
                f=d/name
                if f.is_symlink() or name.endswith(('.tmp_save','.tmp','.synctex.gz','.aux','.log','.fls','.fdb_latexmk','.toc','.out','.blg','.bcf','.run.xml')):continue
                rel=f.relative_to(self.root).as_posix()
                stat=f.stat()
                mark=(stat.st_mtime_ns,stat.st_size,stat.st_ino)
                if self.cache.get(rel,(None,))[0]!=mark:
                    self.cache[rel]=(mark,self.put(f.read_bytes()))
                result[rel]=self.cache[rel][1]
        return result

    def capture(self):
        return dict(files=self.files(),review=self.put(encoded(self.rounds)))

    def commit(self):
        self.data['review']=self.put(encoded(self.rounds))
        self.data['revision']=uid()
        write(self.index,encoded(self.data))

    @contextmanager
    def lock(self,cli=False):
        with (self.base/'lock').open('a+b') as guard:
            guard.seek(0)
            msvcrt.locking(guard.fileno(),msvcrt.LK_LOCK,1)
            try:
                if not self.index.exists():
                    if cli:raise ValueError('请先在桌面软件中打开项目')
                    self.rounds=[]
                    for name in self.files():
                        if not name.lower().endswith('.tex.annotations.json'):continue
                        f=self.root/name
                        try:
                            rel=f.relative_to(self.root).as_posix()[:-len('.annotations.json')]
                            text=self.path(rel).read_text('utf8')
                            items=[]
                            for entry in json.loads(f.read_bytes())['annotations']:
                                anchor=entry.get('anchor',{})
                                try:
                                    item=suggestion(dict(action=entry.get('suggestionAction'),suggest=entry.get('suggestedTeX') or '',
                                        quote=anchor.get('exactTeX',''),body=entry.get('body',''),line=anchor.get('startLine')),text)
                                    if entry.get('status')=='open':items.append(item)
                                except (ValueError,TypeError,AttributeError):pass
                            if items:self.rounds.append(dict(id=uid(),name='旧版待审建议',file=rel,items=items))
                        except (OSError,ValueError,KeyError,TypeError,AttributeError):pass
                    self.data=dict(versions=[],auto=[],next=1)
                    self.record('初始版本',self.capture())
                    self.commit()
                self.data=json.loads(self.index.read_bytes())
                self.rounds=json.loads(self.get(self.data['review']))
                if self.recovery.exists():
                    if cli:raise ValueError('请先在软件中完成恢复')
                    pending=json.loads(self.recovery.read_bytes())
                    if pending['revision']==self.data['revision']:
                        self.install(pending['before'],pending['after'])
                    self.recovery.unlink()
                yield
            finally:
                guard.seek(0)
                msvcrt.locking(guard.fileno(),msvcrt.LK_UNLCK,1)

    def record(self,name,snap,auto=False,dedupe=False):
        entries=self.data['auto' if auto else 'versions']
        if dedupe and entries and entries[-1]['snap']==snap:return
        v=dict(id=uid(),name=name,time=time.time(),snap=snap)
        if not auto:
            v['number']=self.data['next']
            self.data['next']+=1
        entries.append(v)
        if auto:del entries[:-50]

    def install(self,target,source):
        changed=[r for r in set(source)|set(target) if source.get(r)!=target.get(r)]
        for r in changed:
            self.path(r)
            if r in target:self.get(target[r])
        for r in changed:
            p=self.path(r)
            if r in target:write(p,self.get(target[r]))
            else:p.unlink(missing_ok=True)
            self.cache.pop(r,None)

    def transition(self,before,after,label,formal='',track=True):
        if before==after:return
        if self.files()!=before['files']:raise ValueError('文件已被外部修改，请刷新后重试')
        self.record(label+'前',before,True,True)
        if formal:self.record(formal,after)
        write(self.recovery,encoded(dict(revision=self.data['revision'],before=before['files'],after=after['files'])))
        try:
            self.install(after['files'],before['files'])
            self.rounds=json.loads(self.get(after['review']))
            self.commit()
        except Exception:
            self.install(before['files'],after['files'])
            self.recovery.unlink(missing_ok=True)
            raise
        self.recovery.unlink(missing_ok=True)
        if track:
            self.undo.append((before,after,label))
            del self.undo[:-50]
            self.redo.clear()

    def round(self,rid):
        return next((r for r in self.rounds if r['id']==rid),None)

    def submit(self,name,groups,*,pdf=None):
        # Caller holds the project lock. Validate all files against one snapshot.
        before=self.capture()
        rounds={}
        submission=uid()
        for rel,items in groups.items():
            if not rel.lower().endswith('.tex') or rel not in before['files'] or not items:
                raise ValueError('请核对建议对应的 TeX 文件')
            text=self.get(before['files'][rel]).decode('utf8').replace('\r\n','\n')
            index=TextIndex(text)
            batch=[suggestion(item,text,index) for item in items]
            if pdf:
                for a,item in zip(batch,items):
                    a['pdf']=dict(version=pdf,page=item['page'],mark=item['id'])
            keys={(a['pos'],a['quote'],a['action'],a['suggest']) for a in batch}
            if len(keys)!=len(batch):raise ValueError('同一处存在重复建议，请合并后提交')
            pending={(locate(a,text,index),a['quote'],a['action'],a['suggest']) for r in self.rounds if r['file']==rel for a in r['items'] if a['status']=='pending'}
            if keys & pending:raise ValueError('已有相同的待处理建议，请勿重复提交')
            rounds[rel]=dict(id=uid(),name=name,file=rel,items=batch,submission=submission)
        if not rounds:raise ValueError('请提交修改建议')
        self.record('提交建议前',before,auto=True,dedupe=True)
        self.rounds.extend(rounds.values())
        self.record(name+' · '+str(sum(len(g) for g in groups.values()))+' 条建议',dict(files=before['files'],review=self.put(encoded(self.rounds))))
        self.undo.clear()
        self.redo.clear()
        self.commit()
        return rounds

    def append(self,rid,rel,items):
        r=self.round(rid)
        if not r or r['file']!=rel:raise ValueError('请核对轮次编号和文件')
        if not isinstance(items,list) or not items:raise ValueError('需要非空建议列表')
        text=self.path(rel).read_text('utf8')
        index=TextIndex(text)
        batch=[suggestion(item,text,index) for item in items]
        keys=[(a['pos'],a['quote'],a['action'],a['suggest']) for a in r['items']+batch]
        if len(set(keys))!=len(keys):raise ValueError('存在重复建议，未写入本批次')
        r['items'].extend(batch)
        self.commit()
        return [a['id'] for a in batch]

    def review(self,req):
        rel=req['file']
        groups={}
        numbers={}
        for r in self.rounds:
            if not r['items']:continue
            number=numbers.setdefault(r.get('submission',r['id']),len(numbers)+1)
            if req.get('projectReview') or r['file']==rel:
                groups.setdefault(r['file'],[]).append(dict(r,number=number))
        rows=[]
        for name in sorted(groups,key=lambda f:(f!=rel,f)):
            if self.path(name).is_file():
                rows.extend(self.review_rows(name,groups[name]))
        return dict(undo=bool(self.undo and self.undo[-1][1]['review']==self.data['review']),
                    redo=bool(self.redo and self.redo[-1][0]['review']==self.data['review']),
                    items=rows,revision=self.data['revision'],count=len(self.data['versions']))

    def review_rows(self,rel,rounds):
        text=self.path(rel).read_text('utf8')
        rows=[]
        items=[dict(a,batch=r['id'],roundNumber=r['number'],origin='PDF' if r['name'].startswith('PDF ') else 'AI') for r in rounds for a in r['items']]
        index=TextIndex(text) if items else None
        for a in items:
            pos=locate(a,text,index) if a['status']!='accepted' else None
            location=a.get('location')
            if a['status']=='accepted':
                pos=applied_position(a,text,index)
                if pos is not None and a['action']=='insert_after':pos+=len(a['quote'])
                location=dict(quote=a.get('applied',a['suggest']),pos=pos,line=index.line(pos) if pos is not None else (location or a)['line'])
            a.pop('guard',None)
            if location is None:
                quote=a.get('applied',a['suggest']) if a['status']=='accepted' else a['quote']
                location=dict(quote=quote,pos=pos,line=a['line'])
            line=index.line(pos) if pos is not None else location['line']
            rows.append(dict(a,file=rel,location=location,anchorStatus='valid' if pos is not None else 'orphaned',
                anchor=dict(exactText=a['quote'],exactTeX=a['quote'],startOffset=pos,endOffset=None if pos is None else pos+len(a['quote']),
                    startLine=line,endLine=line+a['quote'].count('\n'),prefix=a['left'],suffix=a['right'])))
        rows.sort(key=lambda a:(a['anchor']['startLine'],a['pos']))
        return rows

    def decide(self,req,before):
        ids=set(req['ids'])
        groups={}
        for r in self.rounds:
            for a in r['items']:
                if a['id'] in ids and a['status']=='pending':
                    groups.setdefault(r['file'],[]).append(a)
        if not ids or sum(map(len,groups.values()))!=len(ids):raise ValueError('建议已处理，请重新选择')
        if 'edited' in req and len(ids)!=1:raise ValueError('请单独编辑一条建议')
        files=before['files'].copy()
        for rel,chosen in groups.items():
            if rel not in files:raise ValueError('找不到对应文件 '+rel)
            self.decide_file(req,before,files,rel,chosen,ids)
        done=all(a['status']!='pending' for r in self.rounds for a in r['items'] if r['file'] in files)
        self.transition(before,dict(files=files,review=self.put(encoded(self.rounds))),
                        ('采纳' if req['action']=='accept' else '拒绝')+str(len(ids))+' 条建议','完成审阅' if done else '')
        return dict(done=done)

    def decide_file(self,req,before,files,rel,chosen,ids):
        raw=self.get(before['files'][rel])
        text=raw.decode('utf8').replace('\r\n','\n')
        edits=[]
        positions={}
        if req['action']=='accept':
            index=TextIndex(text)
            for a in chosen:
                pos=locate(a,text,index)
                if pos is None:raise ValueError('原文已变化或位置不唯一，整批未改动。请重新定位或拒绝冲突项。')
                positions[a['id']]=pos
                s=req.get('edited',a['suggest'])
                if a['action']=='delete':s=''
                elif not s.strip():raise ValueError('修改内容不能为空')
                if a['action']=='insert_before':s+=a['quote']
                if a['action']=='insert_after':s=a['quote']+s
                if s==a['quote']:raise ValueError('修改内容与原文相同')
                edits.append((pos,pos+len(a['quote']),s))
                a['applied']=req.get('edited',a['suggest'])
            edits.sort()
            if any(a[1]>b[0] for a,b in zip(edits,edits[1:])):
                raise ValueError('所选建议的原文范围重叠，整批未修改。请逐条处理。')
        for a in chosen:a['status']='accepted' if edits else 'rejected'
        if edits:
            # Construct the result once; prefix sums translate old offsets after disjoint edits.
            parts,ends,deltas=[],[],[0]
            cursor=0
            for i,j,s in edits:
                parts.extend((text[cursor:i],s))
                ends.append(j)
                deltas.append(deltas[-1]+len(s)-(j-i))
                cursor=j
            parts.append(text[cursor:])
            new=''.join(parts)
            updated=TextIndex(new)
            self.rebase_reviews(rel,text,index,new,updated,edits,ends,deltas,positions)
            files[rel]=self.put((new.replace('\n','\r\n') if b'\r\n' in raw else new).encode())

    def rebase_reviews(self,rel,text,index,new,updated,edits,ends,deltas,positions,skip=None):
        for r in self.rounds:
            if r['file']!=rel:continue
            for a in r['items']:
                if a is skip:continue
                if a['id'] in positions:
                    old=positions[a['id']]
                    remember_applied(a,new,old+deltas[bisect_right(ends,old)],updated)
                    continue
                accepted=a['status']=='accepted'
                pos=applied_position(a,text,index) if accepted else locate(a,text,index)
                if pos is None:continue
                at=bisect_right(ends,pos)
                width=len(applied_span(a) if accepted else a['quote'])
                if at<len(edits) and edits[at][0]<pos+width:
                    if not accepted:a['blocked']=True
                    continue
                if accepted:remember_applied(a,new,pos+deltas[at],updated)
                else:bind(a,new,pos+deltas[at],updated)

    def reopen(self,req,before):
        if req.get('revision')!=self.data['revision']:raise ValueError('审阅记录已更新，请重新核对')
        r=self.round(req['round'])
        if not r or r['file']!=req['file']:raise ValueError('找不到原建议')
        a=next((x for x in r['items'] if x['id']==req['id']),None)
        if not a or a['status']!=req['status'] or a['status'] not in ('accepted','rejected'):
            raise ValueError('建议状态已变化，请刷新后重试')
        rel=r['file']
        files=before['files'].copy()
        label='撤销拒绝'
        if a['status']=='accepted':
            label='撤销采纳'
            raw=self.get(files[rel])
            text=raw.decode('utf8').replace('\r\n','\n')
            index=TextIndex(text)
            pos=applied_position(a,text,index)
            if pos is None:raise ValueError('修改处或上下文已变化，无法安全撤销。请在版本历史中对照。')
            end=pos+len(applied_span(a))
            new=text[:pos]+a['quote']+text[end:]
            updated=TextIndex(new)
            self.rebase_reviews(rel,text,index,new,updated,[(pos,end,a['quote'])],[end],[0,len(new)-len(text)],{},skip=a)
            # Keep all untouched bytes, including mixed line endings, as they are.
            source=raw.decode('utf8')
            def raw_offset(n):
                if '\r\n' not in source:return n
                shift=0
                for match in re.finditer('\r\n',source):
                    if match.start()-shift>=n:break
                    shift+=1
                return n+shift
            replacement=a['quote'].replace('\n','\r\n') if b'\r\n' in raw else a['quote']
            restored=source[:raw_offset(pos)]+replacement+source[raw_offset(end):]
            files[rel]=self.put(restored.encode('utf8'))
            bind(a,new,pos,updated)
            for key in ('applied','location','guard','blocked'):a.pop(key,None)
        a['status']='pending'
        self.transition(before,dict(files=files,review=self.put(encoded(self.rounds))),label)
        return dict(id=a['id'])

    def pdf_library(self):
        import sqlite3
        from contextlib import closing
        app=Path(__file__).resolve().parents[1]
        edition=app.parent.name
        suffix=edition[len('tex-annotator'):] if edition.startswith('tex-annotator') else ''
        reader=app.parent.parent/('pdf-annotator'+suffix)
        if not (reader/'PDFAnnotator.exe').is_file():reader=app.parent.parent/'pdf-annotator'
        db=reader/'Data'/'library.sqlite'
        if os.getenv('TEX_DESKTOP_TEST')=='1':db=reader/'App'/'build'/'test'/'library.sqlite'
        if not db.is_file():return reader,[]
        with closing(sqlite3.connect(db.as_uri()+'?mode=ro',uri=True,timeout=2)) as con:
            con.row_factory=sqlite3.Row
            rows=con.execute("""select v.id as pdf,v.at as time,d.entry,v.n,
                (select count(*) from marks m where m.v=v.id and m.kind='polish') as notes
                from docs d join versions v on v.doc=d.id where d.project=? and d.edition=? order by v.at desc""",
                (self.project_id,edition))
            return reader,[dict(row) for row in rows]

    def open_pdf(self,key):
        import base64,subprocess
        reader,entries=self.pdf_library()
        if not any(p['pdf']==key for p in entries):raise ValueError('未找到该项目的 PDF')
        token=base64.b64encode(encoded(dict(openVersion=key))).decode('ascii')
        exe=reader/'PDFAnnotator.exe'
        if os.getenv('TEX_DESKTOP_TEST')!='1':
            subprocess.Popen([str(exe),'link:'+token],cwd=reader)
        return dict(opened=key)

    def run(self,req):
        action=req['action']
        if action=='fileLocation':
            import subprocess
            path=self.path(req['file'])
            if not path.is_file():raise ValueError('当前文件不存在')
            subprocess.Popen(['explorer.exe','/select,',str(path)])
            return {}
        if action=='review':return self.review(req)
        if action=='legacyNotes':
            f=self.path(req['file']+'.annotations.json')
            return dict(notes=json.loads(f.read_bytes())['annotations'] if f.is_file() else [])
        if action=='openPdfVersion':return self.open_pdf(req['pdf'])
        if action=='history':
            warning=''
            try:_,pdfs=self.pdf_library()
            except Exception as exc:pdfs=[];warning='PDF 历史暂时无法读取：'+str(exc)
            def summary(v):return {k:x for k,x in v.items() if k!='snap'}
            return dict(pdfs=pdfs,warning=warning,versions=list(map(summary,self.data['versions'][::-1])),auto=list(map(summary,self.data['auto'][::-1])))
        before=self.capture()
        if action=='reopen':return self.reopen(req,before)
        def get_snap(key):
            if key=='now':return before
            v=next((v for v in self.data['versions']+self.data['auto'] if v['id']==key),None)
            if not v:raise ValueError('版本不存在')
            return v['snap']
        if action=='compare':
            a,b=get_snap(req['left']),get_snap(req['right'])
            names=sorted(set(a['files'])|set(b['files']))
            changes=[n for n in names if a['files'].get(n)!=b['files'].get(n)]
            rel=req.get('file') or next((n for n in changes if n.endswith('.tex')),self.main)
            def content(x):
                if rel not in x['files']:return ''
                if Path(rel).suffix.lower() not in ('.tex','.bib','.cls','.sty','.txt','.json','.bst','.csv','.md','.bbl'):return None
                return self.get(x['files'][rel]).decode('utf8','replace')
            x,y=content(a),content(b)
            def context(snap):
                if not rel.endswith('.tex') or rel not in snap['files']:return {}
                import tempfile
                with tempfile.TemporaryDirectory(dir=self.base) as tmp:
                    root=Path(tmp)
                    for name,key in snap['files'].items():
                        if name.lower().endswith(('.tex','.bib','.sty','.cls')):
                            self.path(name)
                            dest=root/name
                            dest.parent.mkdir(parents=True,exist_ok=True)
                            dest.write_bytes(self.get(key))
                    return collect_project_context(root/rel,root,self.main)
            return dict(fingerprint=digest(encoded(before)),files=names,changed=changes,reviewChanged=a['review']!=b['review'],file=rel,
                        left=x,right=y,contexts=[context(a),context(b)],lines=diff(x,y) if None not in (x,y) else [])
        if action=='dropVersion':
            v=next((v for v in self.data['versions'] if v['id']==req['version']),None)
            if not v or v['number']==1:raise ValueError('初始版本受保护')
            self.data['versions'].remove(v)
            self.commit()
        elif action=='version':
            self.record(req['name'].strip() or '手动版本',before)
            self.commit()
        elif action=='fork':
            return self.fork(get_snap(req['version']),req['name'])
        elif action=='restore':
            target=get_snap(req['version'])
            if req.get('expected') and req['expected']!=digest(encoded(before)):
                raise ValueError('项目自预览后发生变化。请重新核对后恢复。')
            self.record('恢复前保留',before,dedupe=True)
            self.transition(before,target,'恢复项目')
        elif action in ('undo','redo'):
            if req.get('revision') and req['revision']!=self.data['revision']:raise ValueError('审读记录已更新，请刷新后重试')
            src,dst=(self.undo,self.redo) if action=='undo' else (self.redo,self.undo)
            if not src:raise ValueError('没有可撤销的操作')
            a,b,label=src[-1]
            old,new=(b,a) if action=='undo' else (a,b)
            if before!=old:raise ValueError('项目或审读记录已变化，请使用版本历史，避免覆盖新内容')
            self.transition(old,new,label,track=False)
            dst.append(src.pop())
        elif action=='save':
            rel=req['file']
            raw=self.get(before['files'][rel])
            if req.get('sha') and digest(raw)[:16]!=req['sha']:raise ValueError('外部文件已修改，已停止覆盖')
            text=req['content'].replace('\r\n','\n')
            if b'\r\n' in raw:text=text.replace('\n','\r\n')
            files=before['files'].copy()
            files[rel]=self.put(text.encode())
            self.transition(before,dict(before,files=files),'保存源码')
        elif action=='new':
            rel=req['file']
            if not rel.lower().endswith('.tex') or rel not in before['files']:raise ValueError('请选择 TeX 文件')
            self.record('审读前 · '+req['name'],before,dedupe=True)
            self.undo.clear()
            self.redo.clear()
            r=dict(id=uid(),name=req['name'],file=rel,items=[])
            self.rounds.append(r)
            self.commit()
            return dict(id=r['id'])
        elif action in ('accept','reject','remove','rebind'):
            if req.get('revision')!=self.data['revision']:raise ValueError('审读列表已更新，请重新确认')
            if action in ('accept','reject'):return self.decide(req,before)
            r=self.round(req['round'])
            if not r or r['file']!=req['file']:raise ValueError('建议对应的文件已变化')
            if action=='remove':self.rounds.remove(r)
            else:
                a=next(a for a in r['items'] if a['id']==req['id'] and a['status']=='pending')
                text=self.path(r['file']).read_text('utf8')
                fresh=suggestion(dict(a,quote=req['quote'],line=req.get('line')),text)
                if 'pdf' in a:fresh['pdf']=a['pdf']
                fresh['id']=a['id']
                a.clear()
                a.update(fresh)
            self.transition(before,dict(before,review=self.put(encoded(self.rounds))),'删除轮次' if action=='remove' else '重新定位')
        else:raise ValueError('未知操作')
        return {}

    def fork(self,snap,name):
        from desktop import save,init_record
        pid=uid()[:12]
        dest=self.root.parent/('Project ['+pid[:6]+']')
        dest.mkdir()
        try:
            folder=init_record(dest)
            for rel,key in snap['files'].items():
                self.path(rel)
                write(dest/rel,self.get(key))
            m=dict(id=pid,name=name,main=self.main,directory=dest.name,time=time.time(),imported=False)
            clone=History(folder,dest,m)
            clone.rounds=json.loads(self.get(snap['review']))
            clone.data=dict(versions=[],auto=[],next=1)
            clone.record('从历史版本创建',clone.capture())
            clone.commit()
            save(folder,m)
            return m
        except Exception:
            shutil.rmtree(dest,ignore_errors=True)
            raise
