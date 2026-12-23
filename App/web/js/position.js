import {stripCommentsPreserveLines} from './tex-parser.js';

// Both offsets and DOM Range boundaries use UTF-16. Work on one block at a
// time so identical paragraphs elsewhere never compete for a match.
const symbols = {
  alpha:'α',beta:'β',gamma:'γ',delta:'δ',epsilon:'ϵ',varepsilon:'ε',zeta:'ζ',eta:'η',
  theta:'θ',iota:'ι',kappa:'κ',lambda:'λ',mu:'μ',nu:'ν',xi:'ξ',pi:'π',rho:'ρ',
  sigma:'σ',tau:'τ',phi:'ϕ',varphi:'φ',chi:'χ',psi:'ψ',omega:'ω',Gamma:'Γ',Delta:'Δ',
  Sigma:'Σ',Phi:'Φ',Psi:'Ψ',Omega:'Ω',forall:'∀',exists:'∃',neg:'¬',lnot:'¬',
  land:'∧',lor:'∨',wedge:'∧',vee:'∨',to:'→',rightarrow:'→',Rightarrow:'⇒',
  leftrightarrow:'↔',Leftrightarrow:'⇔',vdash:'⊢',models:'⊨',in:'∈',notin:'∉',
  le:'≤',leq:'≤',ge:'≥',geq:'≥',neq:'≠',times:'×',cdot:'⋅',infty:'∞',bot:'⊥',
  top:'⊤',Box:'□',Diamond:'◊',sum:'∑',subseteq:'⊆',cup:'∪',cap:'∩',equiv:'≡'
};
function tokens(text,start){
  const result=[];
  const clean=stripCommentsPreserveLines(text);
  const re=/\\(?:label|begin|end|(?:eq|auto|page)?ref|cite\w*)\s*(?:\[[^\]]*\]\s*)*\{[^}]*\}|\\([a-zA-Z]+)\*?|\\([%&#_{}$])|---|--|''|\x60\x60|./gu;
  const punctuation={'---':'—','--':'–',"''":'”','\x60\x60':'“'};
  for(const match of clean.matchAll(re)){
    const raw=match[0];
    const ch=match[2] || symbols[match[1]] || punctuation[raw] || (!/^[\\\s{}$^_~]/.test(raw) && raw);
    if(ch)result.push({ch,c:canonical(ch),start:start+match.index,end:start+match.index+raw.length});
  }
  return result;
}
const canonical=c=>c==='−'?'-':c==='’'?"'":c.normalize('NFKC');
function mapped(block,info,source){
  const src=tokens(source.slice(info.startOffset,info.endOffset),info.startOffset);
  const dst=[];
  const walk=document.createTreeWalker(block,NodeFilter.SHOW_TEXT);
  for(let node; (node=walk.nextNode());){
    const parent=node.parentElement;
    if(parent.closest('button,.block-gutter-actions,.tex-sec-num,.katex-mathml,.tex-ref,.tex-cite,.block-ann-pill,.tex-proof-header,script,style') ||
       parent.closest('[data-block-id]')!==block)continue;
    for(const m of node.data.matchAll(/\S/gu)){
      if(!/[\u200b\u2060\ufeff]/.test(m[0]))dst.push({node,offset:m.index,ch:m[0],c:canonical(m[0])});
    }
  }
  const pairs=[];
  const same=(i,j)=>i<src.length&&j<dst.length&&src[i].c===dst[j].c;
  let i=0,j=0;
  while(i<src.length && j<dst.length){
    if(!same(i,j)){
      // Resynchronize after generated numbers, labels and macro expansions.
      let best=null;
      for(let a=0;a<48&&i+a<src.length;a++){
        for(let b=0;b<48&&j+b<dst.length;b++){
          if(!same(i+a,j+b))continue;
          let run=1;
          while(run<9 && same(i+a+run,j+b+run))run++;
          const score=run*7-a-b;
          if(!best||score>best.score)best={a,b,score};
        }
      }
      if(!best){i++;j++;continue;}
      i+=best.a;j+=best.b;
    }
    pairs.push({...src[i++],...dst[j++]});
  }
  return pairs;
}
function rangeAt(node,offset,length=1){
  const range=document.createRange();
  range.setStart(node,offset);
  range.setEnd(node,Math.min(offset+length,node.length));
  return range;
}
function charAt(x,y){
  const caret=document.caretRangeFromPoint(x,y);
  if(!caret || caret.startContainer.nodeType!==3)return null;
  const node=caret.startContainer;
  let best=null;
  for(let offset=Math.max(0,caret.startOffset-2);offset<=Math.min(node.length-1,caret.startOffset+1);offset++){
    if(/[\udc00-\udfff]/.test(node.data[offset]))continue;
    const r=rangeAt(node,offset,node.data.codePointAt(offset)>65535?2:1).getBoundingClientRect();
    const distance=Math.abs(x-r.left-r.width/2)+Math.abs(y-r.top-r.height/2);
    if(!best || distance<best.distance)best={node,offset,distance};
  }
  return best;
}

// A transparent mirror uses the textarea's actual wrap width, scroll offsets,
// tab stops, font and padding. The browser's double-click word selection
// discards the pointer's original character, so do not use selectionStart.
export function mirror(ta,fn){
  const div=document.createElement('div'), style=getComputedStyle(ta), rect=ta.getBoundingClientRect();
  for(const key of ['fontFamily','fontSize','fontWeight','lineHeight','padding','whiteSpace','overflowWrap','wordBreak','tabSize','letterSpacing','textIndent','textAlign','direction','fontVariantLigatures'])div.style[key]=style[key];
  Object.assign(div.style,{position:'fixed',zIndex:2147483647,opacity:0,overflow:'hidden',boxSizing:'border-box',
    left:rect.left+ta.clientLeft+'px',top:rect.top+ta.clientTop+'px',width:ta.clientWidth+'px',height:ta.clientHeight+'px'});
  div.textContent=ta.value+'\u200b';
  document.body.append(div);
  div.scrollTop=ta.scrollTop;
  div.scrollLeft=ta.scrollLeft;
  try{return fn(div.firstChild,div.getBoundingClientRect());}finally{div.remove();}
}
export function sourceHit(ta,event){
  return mirror(ta,node=>{
    const hit=charAt(event.clientX,event.clientY);
    return hit?.node===node?hit.offset:ta.selectionStart;
  });
}
export function readerHit(event,block,parsed,text){
  window.__hydrateBlockMath?.(block);
  const info=parsed.blockMap.get(block.dataset.blockId);
  if(!info)return null;
  const pairs=mapped(block,info,text);
  const hit=charAt(event.clientX,event.clientY);
  const exact=pairs.find(p=>p.node===hit?.node && p.offset===hit.offset);
  if(exact)return exact;
  let best=null,dist=Infinity;
  for(const p of pairs){
    if(!event.target.contains(p.node) && !event.target.closest('.tex-math')?.contains(p.node))continue;
    const r=rangeAt(p.node,p.offset,p.ch.length).getBoundingClientRect();
    const d=Math.abs(event.clientX-r.left-r.width/2)+Math.abs(event.clientY-r.top-r.height/2);
    if(d<dist){dist=d;best=p;}
  }
  return best;
}
export function selectSource(editor,pair){
  const ta=editor.textarea;
  ta.focus({preventScroll:true});
  ta.setSelectionRange(pair.start,pair.end);
  mirror(ta,(node,box)=>{
    const r=rangeAt(node,pair.start).getBoundingClientRect();
    ta.scrollTop+=r.top-box.top-box.height*.42;
    if(r.left<box.left||r.right>box.right)ta.scrollLeft+=r.left-box.left-box.width*.45;
  });
  editor.gutter.scrollTop=ta.scrollTop;
  const {line,col}=editor.locationAt(pair.start);
  editor.cursorPosEl.textContent='行 '+line+', 列 '+col;
}
// KaTeX can reorder glyphs (fractions, limits, matrices). Locate the source
// interval of each formula before attempting ordinary character alignment.
function formulaAt(block,info,text,start,end){
  const nodes=block.querySelectorAll('.tex-math[data-tex]')
  if(!nodes.length)return null
  if(block.classList.contains('tex-math-block'))return nodes[0]
  const source=stripCommentsPreserveLines(text.slice(info.startOffset,info.endOffset))
  let cursor=0
  for(const node of nodes){
    if(node.closest('[data-line-start]')!==block)continue
    const raw=node.dataset.tex
    if(!raw)continue
    const at=source.indexOf(raw,cursor)
    if(at<0)continue
    cursor=at+raw.length
    const lo=info.startOffset+at,hi=lo+raw.length
    if(start>=lo && start<hi || start<lo && end>=hi && !text.slice(start,lo).trim())return node
  }
  return null
}

// Off-screen blocks acquire real heights over several frames. Never fight a user scroll.
const settling = new WeakMap()
function settleJump(reader, node, paint) {
  const token = {}
  settling.set(reader, token)
  let stable = 0
  const until = performance.now() + 320
  const controller = new AbortController()
  for (const event of ['wheel','pointerdown','keydown']) {
    reader.addEventListener(event, () => controller.abort(), {passive:true, signal:controller.signal})
  }
  function settle() {
    if (!node.isConnected || settling.get(reader) !== token || controller.signal.aborted) {
      controller.abort()
      return
    }
    const box = reader.getBoundingClientRect(), r = node.getBoundingClientRect()
    const gap = Math.max(12,Math.min(box.height*.32,(box.height-r.height)/2))
    const delta = r.top-box.top-gap
    stable = Math.abs(delta)>1 ? 0 : stable + 1
    if (Math.abs(delta)>1) {
      reader.scrollTop += delta
    }
    const pulse = reader.querySelector('.jump-pulse')
    if (!pulse || Math.abs(pulse.getBoundingClientRect().top-node.getBoundingClientRect().top)>1) paint()
    if (stable < 5 && performance.now() < until) requestAnimationFrame(settle)
    else controller.abort()
  }
  requestAnimationFrame(settle)
}
function focusFormula(reader,node){
  const display=node.classList.contains('tex-math-display')
  const box=reader.getBoundingClientRect()
  const rect=()=>display?node.getBoundingClientRect():(node.querySelector('.katex')||node).getBoundingClientRect()
  let r=rect()
  let gap=Math.max(12,Math.min(box.height*.32,(box.height-r.height)/2))
  reader.scrollTop+=r.top-box.top-gap
  // Second settle pass for content-visibility:auto off-screen block hydration
  r=rect()
  gap=Math.max(12,Math.min(box.height*.32,(box.height-r.height)/2))
  if(Math.abs(r.top-box.top-gap)>4)reader.scrollTop+=r.top-box.top-gap
  const paint=()=>{
    const actual=rect()
    const left=Math.max(box.left,actual.left),right=Math.min(box.right,actual.right)
    flashRects(reader,[{left,top:actual.top,width:Math.max(12,right-left),height:Math.min(actual.height,box.height-gap)}])
  }
  paint()
  settleJump(reader,display?node:(node.querySelector('.katex')||node),paint)
}
let timer;
export function revealReader(reader,parsed,text,pos){
  settling.delete(reader)
  const blocks=[...parsed.blockMap.values()].filter(b=>b.startOffset<=pos&&pos<b.endOffset)
    .sort((a,b)=>(a.endOffset-a.startOffset)-(b.endOffset-b.startOffset));
  for(const info of blocks){
    const el=reader.querySelector('[data-line-start][data-block-id="'+info.id+'"]');
    if(!el)continue;
    window.__hydrateBlockMath?.(el);
    const formula=formulaAt(el,info,text,pos,pos+1)
    if(formula && (formula.classList.contains('tex-math-display') || formula.querySelector('.mfrac,.mtable,.msupsub,.sqrt,.op-limits'))){
      CSS.highlights.delete('tex-position')
      focusFormula(reader,formula)
      return {node:formula,start:pos}
    }
    const pairs=mapped(el,info,text);
    const distance=p=>Math.max(0,p.start-pos,pos-p.end+1);
    const pair=pairs.reduce((best,p)=>!best||distance(p)<distance(best)?p:best,null);
    if(!pair)continue;
    const range=rangeAt(pair.node,pair.offset,pair.ch.length);
    const box=reader.getBoundingClientRect(),r=range.getBoundingClientRect();
    reader.scrollTop+=r.top-box.top-box.height*.42;
    if(r.left<box.left||r.right>box.right)pair.node.parentElement.scrollIntoView({inline:'center',block:'nearest'});
    CSS.highlights.set('tex-position',new Highlight(range));
    clearTimeout(timer);
    timer=setTimeout(()=>CSS.highlights.delete('tex-position'),2400);
    return pair;
  }
  return null;
}

// Review and outline navigation share an absolute source interval. Do not
// focus the textarea: doing so can scroll the entire workbench a second time.
// Merge overlapping glyph rects into clean per-row bars & append in one DocumentFragment
// (eliminates 1,500x synchronous scrollLeft/scrollTop layout thrashing on KaTeX spans!).
function flashRects(host,rects,dx=0,dy=0){
  host.querySelectorAll('.jump-pulse').forEach(n=>n.remove())
  if(!rects||!rects.length)return
  const box=host.getBoundingClientRect()
  const sl=host.scrollLeft,st=host.scrollTop
  const merged=[]
  for(const r of rects){
    const x=r.left-box.left+dx,y=r.top-box.top+dy,w=r.width,h=r.height
    if(w<=0||h<=0||y+h<0||y>box.height||x>box.width||x+w<0)continue
    const x1=x+w,y1=y+h
    let hit=null
    for(let k=merged.length-1;k>=0;k--){
      const m=merged[k]
      const overlapY=Math.min(y1,m.y1)-Math.max(y,m.y0)
      if(overlapY>=Math.min(h,m.y1-m.y0)*0.45||Math.abs(y-m.y0)<=5){
        hit=m;break
      }
    }
    if(hit){
      hit.x0=Math.min(hit.x0,x);hit.x1=Math.max(hit.x1,x1)
      hit.y0=Math.min(hit.y0,y);hit.y1=Math.max(hit.y1,y1)
    }else{
      merged.push({x0:x,x1,y0:y,y1})
      if(merged.length>=28)break
    }
  }
  if(!merged.length)return
  const frag=document.createDocumentFragment()
  const marks=[]
  for(const m of merged){
    const mark=document.createElement('span')
    mark.className='jump-pulse'
    mark.setAttribute('aria-hidden','true')
    mark.style.cssText=`left:${m.x0+sl}px;top:${m.y0+st}px;width:${Math.max(8,m.x1-m.x0)}px;height:${Math.max(15,m.y1-m.y0)}px`
    frag.append(mark)
    marks.push(mark)
  }
  host.append(frag)
  setTimeout(()=>{for(const mk of marks)mk.remove()},1750)
}
// A line jump has no exact end position, so mark only its first visual row.
export function flashSourceText(ta,start,end){
  const rects=end>start?mirror(ta,node=>{
    const boxes=Array.from(rangeAt(node,start,end-start).getClientRects())
    return boxes.filter(r=>r.width>0 && Math.abs(r.top-boxes[0].top)<1)
  }):[]
  pulseSource(ta,rects)
}
function pulseSource(ta,rects,dx=0,dy=0){
  flashRects(ta.parentElement,rects,dx,dy)
  ta._pulseTop=ta.scrollTop
  ta._pulseLeft=ta.scrollLeft
}
// Source offsets from the history service count Unicode code points.
export function flashAccepted(editor,changes,batch=false){
  const ta=editor.textarea,text=ta.value
  const spans=[]
  let point=0,unit=0
  for(const {pos,quote} of changes.sort((a,b)=>a.pos-b.pos)){
    if(!Number.isInteger(pos)||pos<0||typeof quote!=='string')continue
    while(point<pos&&unit<text.length){
      unit+=text.codePointAt(unit)>65535?2:1
      point++
    }
    if(point===pos&&text.startsWith(quote,unit))spans.push([unit,quote.length])
  }
  if(!spans.length||!ta.clientWidth)return
  const [start,length]=spans[0]
  if(!batch&&spans.length===1){
    showSource(editor,start,start+length,true)
    return
  }
  // For a batch keep the viewport still and measure all visible edits together.
  const rects=mirror(ta,(node,box)=>{
    const visible=[]
    for(const [at,size] of spans){
      for(const r of rangeAt(node,at,size).getClientRects()){
        if(r.bottom>box.top&&r.top<box.bottom)visible.push(r)
      }
    }
    return visible
  })
  pulseSource(ta,rects)
}
function measureLocalSource(editor,start,end,afterAccept){
  const ta=editor.textarea,val=ta.value
  const {line,col}=editor.locationAt(start)
  const lineStart=start-col+1
  // Fast O(1) path: reuse editor.lineTops and only lay out the local lines of [start..end] (~300 chars vs 80KB!)
  if(editor._measuredText===val&&editor.lineTops&&editor.lineTops.length>=line&&editor._lastMeasuredWidth===ta.clientWidth&&ta.clientWidth>0){
    const sliceEnd=Math.min(val.length,Math.max(end,start+1)+80)
    const nlEnd=val.indexOf('\n',sliceEnd)
    const segEnd=nlEnd<0?val.length:nlEnd
    const style=getComputedStyle(ta),taRect=ta.getBoundingClientRect()
    const padTop=parseFloat(style.paddingTop)||0
    const baseTop=editor.lineTops[line-1]||0
    const div=document.createElement('div')
    for(const key of ['fontFamily','fontSize','fontWeight','lineHeight','paddingLeft','paddingRight','whiteSpace','overflowWrap','wordBreak','tabSize','letterSpacing','textIndent','textAlign','direction','fontVariantLigatures'])div.style[key]=style[key]
    Object.assign(div.style,{position:'fixed',zIndex:-1,opacity:0,pointerEvents:'none',overflow:'hidden',boxSizing:'border-box',
      paddingTop:'0px',paddingBottom:'0px',left:(taRect.left+ta.clientLeft)+'px',top:'0px',width:ta.clientWidth+'px'})
    div.textContent=val.slice(lineStart,segEnd)+'\u200b'
    document.body.append(div)
    try{
      const locStart=start-lineStart
      const locLen=Math.min(div.firstChild.length-locStart,afterAccept?end-start:Math.max(1,end-start))
      const rawRects=Array.from(rangeAt(div.firstChild,locStart,Math.max(0,locLen)).getClientRects())
      const first=rawRects[0]||{top:0,bottom:editor._lineHeight||21,left:taRect.left+ta.clientLeft,width:8,height:editor._lineHeight||21}
      const absTop=padTop+baseTop+first.top
      const absBottom=padTop+baseTop+first.bottom
      const curTop=ta.scrollTop,viewH=ta.clientHeight
      const visible=afterAccept&&absTop>=curTop+4&&absBottom<=curTop+viewH-4
      const newTop=visible?curTop:Math.max(0,absTop-viewH*0.32)
      const relLeft=first.left-(taRect.left+ta.clientLeft)
      const newLeft=relLeft<ta.scrollLeft+4||relLeft>ta.scrollLeft+ta.clientWidth-12?Math.max(0,relLeft-ta.clientWidth*0.25):ta.scrollLeft
      const boxTop=taRect.top+ta.clientTop
      const projected=rawRects.slice(0,28).map(r=>({
        left:r.left-newLeft,
        top:boxTop+padTop+baseTop+r.top-newTop,
        width:r.width,height:r.height
      }))
      return {line,col,top:newTop,left:newLeft,rects:projected,dx:0,dy:0}
    }finally{div.remove()}
  }
  const selected=mirror(ta,(node,box)=>{
    const range=rangeAt(node,start,afterAccept?end-start:Math.max(1,end-start))
    const rects=Array.from(range.getClientRects())
    const r=rects[0]||range.getBoundingClientRect()
    const visible=afterAccept&&r.top>=box.top+4&&r.bottom<=box.bottom-4
    const top=visible?ta.scrollTop:ta.scrollTop+r.top-box.top-box.height*.32
    const left=r.left<box.left+4||r.left>box.right-12?ta.scrollLeft+r.left-box.left-box.width*.25:ta.scrollLeft
    return {top,left,rects,oldX:node.parentNode.scrollLeft,oldY:node.parentNode.scrollTop}
  })
  return {line,col,top:selected.top,left:selected.left,rects:selected.rects,dx:selected.oldX-selected.left,dy:selected.oldY-selected.top}
}
function showSource(editor,start,end,afterAccept=false){
  const ta=editor.textarea
  const m=measureLocalSource(editor,start,end,afterAccept)
  ta.scrollTop=m.top
  ta.scrollLeft=m.left
  editor.gutter.scrollTop=m.top
  ta.setSelectionRange(start,start)
  editor.cursorPosEl.textContent='行 '+m.line+', 列 '+m.col
  editor.flashLine(m.line,m.top)
  pulseSource(ta,m.rects,m.dx,m.dy)
}
// Paint the committed result without changing selection, layout or scroll position.
export function highlightApplied(reader,parsed,text,start,quote){
  CSS.highlights?.delete('review-applied')
  reader.querySelectorAll('.review-applied-math').forEach(node=>node.classList.remove('review-applied-math'))
  if(!parsed||start<0||!quote||!text.startsWith(quote,start))return
  const end=start+quote.length,ranges=[]
  for(const info of parsed.blockMap.values()){
    if(info.startOffset>=end||info.endOffset<=start)continue
    const block=reader.querySelector('[data-line-start][data-block-id="'+CSS.escape(info.id)+'"]')
    if(!block)continue
    window.__hydrateBlockMath?.(block)
    const formula=formulaAt(block,info,text,start,end)
    formula?.classList.add('review-applied-math')
    let range
    for(const pair of mapped(block,info,text)){
      if(pair.start>=end||pair.end<=start||formula?.contains(pair.node))continue
      if(range?.startContainer===pair.node)range.setEnd(pair.node,pair.offset+pair.ch.length)
      else{
        range=rangeAt(pair.node,pair.offset,pair.ch.length)
        ranges.push(range)
      }
    }
  }
  if(ranges.length&&CSS.highlights)CSS.highlights.set('review-applied',new Highlight(...ranges))
}

function showReader(reader,parsed,text,start,end,outline){
  settling.delete(reader)
  const blocks=[...parsed.blockMap.values()]
  let candidates=outline?[outline]:blocks.filter(b=>b.startOffset<end&&b.endOffset>start)
  candidates.sort((a,b)=>Math.max(a.startOffset,start)-Math.max(b.startOffset,start)||
    (a.endOffset-a.startOffset)-(b.endOffset-b.startOffset))
  let match,rects=[]
  for(const info of candidates){
    const block=reader.querySelector('[data-line-start][data-block-id="'+CSS.escape(info.id)+'"]')
    if(!block)continue
    window.__hydrateBlockMath?.(block)
    match??=block
    if(outline){
      const header=block.querySelector('.tex-thm-header,h2,h3,h4,h5,h6')||block
      rects=[header.getBoundingClientRect()]
      break
    }
    const formula=formulaAt(block,info,text,start,end)
    if(formula){
      focusFormula(reader,formula)
      return true
    }
    const pairs=mapped(block,info,text).filter(p=>p.start<end&&p.end>start)
    if(!pairs.length)continue
    const first=pairs[0],last=pairs.at(-1)
    const range=rangeAt(first.node,first.offset,first.ch.length)
    range.setEnd(last.node,last.offset+last.ch.length)
    rects=Array.from(range.getClientRects()).filter(r=>r.height>0&&r.width>0)
    if(rects.length)break
  }
  if(!match)return false
  if(!rects.length)rects=[(match.querySelector('.tex-thm-header,.tex-proof-header')||match).getBoundingClientRect()]
  const box=reader.getBoundingClientRect()
  if(outline){
    // Bring content-visibility:auto block into view first so real height settles
    const header=match.querySelector('.tex-thm-header,h2,h3,h4,h5,h6')||match
    const r0=header.getBoundingClientRect()
    reader.scrollTop+=r0.top-box.top-box.height*.32
    const r1=header.getBoundingClientRect()
    if(Math.abs(r1.top-box.top-box.height*.32)>4)reader.scrollTop+=r1.top-box.top-box.height*.32
    const paint=()=>flashRects(reader,[header.getBoundingClientRect()])
    paint()
    settleJump(reader,header,paint)
    return true
  }
  const previous=reader.scrollTop
  reader.scrollTop+=rects[0].top-box.top-box.height*.32
  // Precision settle pass if off-screen content-visibility blocks shifted height
  const targetRect=match.getBoundingClientRect()
  if(targetRect.bottom<box.top||targetRect.top>box.bottom){
    reader.scrollTop+=targetRect.top-box.top-box.height*.32
    flashRects(reader,[(match.querySelector('.tex-thm-header,.tex-proof-header')||match).getBoundingClientRect()])
    return true
  }
  flashRects(reader,rects,0,previous-reader.scrollTop)
  return true
}
export function jumpToSpan({reader,editor,parsed,text,start,end,outline,mode}){
  start=Math.max(0,Math.min(text.length,start))
  end=Math.min(text.length,Math.max(start+1,end))
  if(mode!=='render')showSource(editor,start,end)
  if(mode!=='source'){
    CSS.highlights.delete('tex-position')
    return showReader(reader,parsed,text,start,end,outline)
  }
  return true
}

// Keep long text laid out at its original width during a continuous resize.
// The actual panes move live. Only the text layer uses a temporary visual scale.
let preview=null
function beginResize(){
  if(preview)return
  const layers=[]
  for(const selector of ['#reader-content','.source-body','.suggestions']){
    const node=document.querySelector(selector)
    if(!node||!node.offsetWidth)continue
    const scrolling=selector==='.source-body'?node.querySelector('textarea'):
      selector==='.suggestions'?node:node.parentElement
    if(scrolling.scrollHeight<6000)continue
    const style=getComputedStyle(node)
    layers.push({node,parent:node.parentElement,width:node.getBoundingClientRect().width,
      pad:style.paddingLeft,max:parseFloat(style.maxWidth)||Infinity})
  }
  const observer=new ResizeObserver(entries=>{
    for(const entry of entries){
      const layer=layers.find(l=>l.parent===entry.target)
      if(!layer||!entry.contentRect.width)continue
      const scale=Math.min(layer.max,entry.contentRect.width)/layer.width
      layer.node.style.transform='scaleX('+scale+')'
    }
  })
  for(const {node,parent,width,pad} of layers){
    node.style.width=width+'px'
    if(node.id==='reader-content')node.style.paddingInline=pad
    node.classList.add('resize-preview')
    parent.classList.add('resize-clip')
    observer.observe(parent)
  }
  preview={layers,observer}
}
function endResize(){
  if(!preview)return
  preview.observer.disconnect()
  for(const {node,parent} of preview.layers){
    node.style.removeProperty('width')
    node.style.removeProperty('transform')
    if(node.id==='reader-content')node.style.removeProperty('padding-inline')
    node.classList.remove('resize-preview')
    parent.classList.remove('resize-clip')
  }
  preview=null
  window.dispatchEvent(new CustomEvent('tex-resize-end'))
}
// Read geometry once, then apply the newest pointer position once per frame.
export function liveResize(handle,measure){
  let drag=null
  handle.onpointerdown=e=>{
    if(e.button!==0||drag||!e.isPrimary)return
    if(e.target?.closest?.('.lg-edge-toggle')||handle.classList.contains('is-collapsed'))return
    const rect=handle.getBoundingClientRect()
    const move=measure(rect)
    handle.setPointerCapture(e.pointerId)
    beginResize()
    drag={move,id:e.pointerId,start:e.clientX,center:rect.left+rect.width/2,frame:0}
    document.body.classList.add('is-resizing')
    e.preventDefault()
  }
  handle.onpointermove=e=>{
    if(e.pointerId!==drag?.id)return
    drag.x=e.clientX
    if(!drag.frame)drag.frame=requestAnimationFrame(()=>{
      drag.frame=0
      drag.move(drag.center+drag.x-drag.start)
    })
  }
  function finish(e){
    if(!drag||e.pointerId!==drag.id)return
    const d=drag
    drag=null
    cancelAnimationFrame(d.frame)
    if(e.type==='pointerup'&&(e.clientX!==d.start||d.x!=null))d.move(d.center+e.clientX-d.start)
    endResize()
    document.body.classList.remove('is-resizing')
    if(handle.hasPointerCapture(d.id))handle.releasePointerCapture(d.id)
  }
  handle.onpointerup=handle.onpointercancel=handle.onlostpointercapture=finish
  window.addEventListener('blur',()=>{if(drag)finish({pointerId:drag.id})})
}

export function splitControl(panel,handle){
  let ratio=50
  function set(value){
    ratio=Math.max(15,Math.min(85,Number(value)||50))
    panel.style.setProperty('--reader-share',ratio+'%')
    handle.setAttribute('aria-valuenow',Math.round(ratio))
  }
  liveResize(handle,()=>{
    const {left,width}=panel.getBoundingClientRect()
    return x=>set(100*(x-left)/width)
  })
  handle.ondblclick=()=>set(50)
  handle.onkeydown=e=>{
    if(!['ArrowLeft','ArrowRight','Home','End','Enter'].includes(e.key))return
    e.preventDefault()
    set({ArrowLeft:ratio-3,ArrowRight:ratio+3,Home:15,End:85,Enter:50}[e.key])
  }
  handle.setAttribute('aria-valuemin',15)
  handle.setAttribute('aria-valuemax',85)
  return {set,get:()=>ratio}
}
