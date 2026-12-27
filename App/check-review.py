import sys,subprocess,os,json
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
os.environ['TEX_DESKTOP_TEST']='1'
import desktop as d
m=d.command(dict(action='create',name='Test review'))
f=d.paper(m)/'main.tex'
f.write_text(f.read_text('utf8').replace(r'\section{Introduction}',
    '\\section{Start}\n\n'+('Non-ASCII 文字 😀 with $x$. '*9+'\n\n')*70+
    '\\section{Introduction}\n\n'+('Second paragraph short. \n\n'*40)+
    r'\begin{align} a &= \frac{\alpha + \beta}{1+x} \\ b &= \sum_{n=1}^{N} n^2 \end{align}'+'\n\n'+
    ('More paragraphs to keep the display far from the heading. \n\n'*30)+
    '\\section{Last}\n\n'+('Last block. \n\n'*40)),encoding='utf8')
h=d.History(f.parent/d.PRIVATE,f.parent,m)
with h.lock():
    rid=h.run(dict(action='new',name='首轮',file='main.tex'))['id']
args=[sys.executable,'-B','-X','utf8','scripts/ai_annotate.py','batch','--file',str(f),'--round',rid,'--stdin']
def batch(items):
    return subprocess.run(args,input=json.dumps(items).encode(),capture_output=True)
ok=dict(action='replace',body='检查 $x$ 和文字',quote='Introduction',suggest='Revised')
assert batch([ok,dict(body="test",quote="Introduction")]).returncode!=0
assert batch([dict(ok,action='replace',suggest='')]).returncode!=0
assert batch([dict(ok,quote='missing')]).returncode!=0
assert batch([dict(ok,quote='a')]).returncode!=0
raw=f.read_bytes()
res=batch([ok,dict(action='delete',body='冗余',quote=r'\usepackage{amsmath,amssymb,amsthm}')])
assert not res.returncode,res.stderr
assert raw==f.read_bytes()
print(m['id'])
