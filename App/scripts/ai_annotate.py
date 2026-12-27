"""Submit executable review suggestions to a desktop project. Never edit its source."""
import sys, json, argparse
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import desktop

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('command',choices=['list','add','batch'])
    p.add_argument('--file',required=True)
    p.add_argument('--round')
    p.add_argument('--input')
    p.add_argument('--stdin',action='store_true')
    p.add_argument('--quote')
    p.add_argument('--body')
    p.add_argument('--line',type=int)
    p.add_argument('--action',choices=['replace','delete','insert_before','insert_after'])
    p.add_argument('--suggest',default='')
    args=p.parse_args()
    f=Path(args.file).resolve(strict=True)
    with desktop.library_lock():
        records,_,_=desktop.scan()
        for root,meta in records.values():
            if f.is_relative_to(root):break
        else:raise ValueError('仅接受当前桌面版内部项目的 .tex 文件')
        rel=f.relative_to(root).as_posix()
        if f.suffix.lower()!='.tex':raise ValueError('请选择 TeX 源文件')
        h=desktop.History(root/desktop.PRIVATE,root,meta)
        h.path(rel)
    with h.lock(cli=True):
        if args.command=='list':
            groups=[r for r in h.rounds if r['file']==rel]
            result=[r for r in groups if r['id']==args.round] if args.round else [a for r in groups for a in r['items']]
        else:
            if args.command=='batch':
                raw=sys.stdin.buffer.read() if args.stdin else Path(args.input).read_bytes()
                items=json.loads(raw.decode('utf-8-sig'))
            else:
                items=[vars(args)]
            if args.round:
                result=h.append(args.round,rel,items)
            else:
                batch=h.submit('AI 审读',{rel:items})[rel]
                result=[a['id'] for a in batch['items']]
        print(json.dumps(result,ensure_ascii=False,indent=2))

if __name__=='__main__':
    try:main()
    except Exception as e:sys.exit(str(e))
