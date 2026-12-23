import {api} from './api.js'
import {escapeHtml as esc,looksLikeDelimiterlessMath,renderKatex,renderLatexSnippet,renderMarkdownWithMath} from './tex-parser.js'

const labels={replace:'替换',delete:'删除',insert_before:'新增',insert_after:'新增'}
const tabs={pending:'待处理',accepted:'已采纳',rejected:'已拒绝'}

export function popup(html,cls=''){
  const d=document.createElement('dialog')
  d.className='work-dialog '+cls
  d.innerHTML=html
  document.body.append(d)
  d.onclose=()=>d.remove()
  d.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>d.close())
  d.showModal()
  return d
}

/* ============================================================================
   LaTeX-Aware Context Extraction & Diff Helpers (Reading KaTeX & Source Diff)
   ============================================================================ */
const MATH_ENV_SET=new Set([
  'equation','equation*','align','align*','aligned','gather','gather*',
  'gathered','multline','multline*','flalign','flalign*','alignat','alignat*',
  'eqnarray','eqnarray*','split','cases','dcases'
])

function cpToUtf16(str,cpOffset){
  if(!Number.isInteger(cpOffset)||cpOffset<=0)return 0
  let cp=0,u=0
  while(cp<cpOffset&&u<str.length){
    u+=str.codePointAt(u)>65535?2:1
    cp++
  }
  return u
}

function spanTexts(a){
  const q=String(a.quote||'').replace(/\r\n?/g,'\n')
  const v=String(a.applied??a.suggest??'').replace(/\r\n?/g,'\n')
  if(a.action==='delete')return {oldSpan:q,newSpan:'',val:v}
  if(a.action==='insert_before')return {oldSpan:q,newSpan:v+q,val:v}
  if(a.action==='insert_after')return {oldSpan:q,newSpan:q+v,val:v}
  return {oldSpan:q,newSpan:v,val:v}
}

function hasBalancedMath(s){
  let dollars=0
  for(let i=0;i<s.length;i++){
    if(s[i]==='\\'){i++;continue}
    if(s[i]==='$'){
      if(s[i+1]==='$'){i++;continue}
      dollars++
    }
  }
  if(dollars%2!==0)return false
  const openP=(s.match(/\\\(/g)||[]).length,closeP=(s.match(/\\\)/g)||[]).length
  if(openP!==closeP)return false
  const openB=(s.match(/\\\[/g)||[]).length,closeB=(s.match(/\\\]/g)||[]).length
  if(openB!==closeB)return false
  // Only check balance of MATH environments (prose envs like \begin{proof}/\end{proposition} are handled cleanly in renderLatexSnippet)
  const envDepth=new Map()
  for(const m of s.matchAll(/\\(begin|end)\{([^}]+)\}/g)){
    const name=m[2].trim()
    if(!MATH_ENV_SET.has(name))continue
    const cur=(envDepth.get(name)||0)+(m[1]==='begin'?1:-1)
    if(cur<0)return false
    envDepth.set(name,cur)
  }
  for(const v of envDepth.values())if(v!==0)return false
  return true
}

function contextBudget(spanLen){
  // Adaptive context: generous for short/medium edits so user reads surrounding logic clearly,
  // tighter for massive multi-paragraph edits so the popup stays focused and compact.
  if(spanLen<180)return {maxChars:440,maxLines:7,expandCap:380}
  if(spanLen<600)return {maxChars:280,maxLines:5,expandCap:300}
  return {maxChars:140,maxLines:2,expandCap:180}
}

function trimContextBefore(fullText,spanStart,budget){
  if(spanStart<=0)return {text:'',clipped:false,startOffset:spanStart}
  let lo=Math.max(0,spanStart-budget.maxChars)
  let slice=fullText.slice(lo,spanStart)
  // Stop cleanly after \begin{document} or section headings so we stay in the current section
  const hdrRe=/\\(?:begin\{document\}|(?:sub){0,2}section\*?|chapter\*?)\{[^}]*\}\s*/g
  let lastHdrEnd=-1,m
  while((m=hdrRe.exec(slice))!==null)lastHdrEnd=m.index+m[0].length
  if(lastHdrEnd>0){lo+=lastHdrEnd;slice=fullText.slice(lo,spanStart)}
  // Keep up to budget.maxLines preceding lines
  const lines=slice.split('\n')
  if(lines.length>budget.maxLines+1){
    const drop=lines.slice(0,lines.length-(budget.maxLines+1)).join('\n').length+1
    lo+=drop
    slice=fullText.slice(lo,spanStart)
  }
  // If we cut off inside a display math block (e.g., saw \end{align*} without \begin{align*}),
  // expand backward cleanly to include its matching \begin{...} or \[!
  if(!hasBalancedMath(slice)){
    const extLo=Math.max(0,lo-budget.expandCap)
    const ext=fullText.slice(extLo,spanStart)
    // Try expanding to nearest \begin{mathEnv}, \[, $$, or $
    let rescued=false
    const candidates=[]
    for(const em of ext.matchAll(/\\begin\{([^}]+)\}|\\\[|\$\$/g)){
      if(em.index>lo-extLo)break
      if(!em[1]||MATH_ENV_SET.has(em[1].trim()))candidates.push(em.index)
    }
    for(let k=candidates.length-1;k>=0;k--){
      const cand=ext.slice(candidates[k])
      if(hasBalancedMath(cand)){
        lo=extLo+candidates[k];slice=cand;rescued=true;break
      }
    }
    if(!rescued){
      // Try inline $ expansion
      const openDollar=ext.lastIndexOf('$',lo-extLo)
      if(openDollar>=0&&(openDollar===0||ext[openDollar-1]!=='\\')&&hasBalancedMath(ext.slice(openDollar))){
        lo=extLo+openDollar;slice=ext.slice(openDollar);rescued=true
      }
    }
    if(!rescued){
      // Fallback: trim forward past the partial math fragment
      let trimmed=''
      for(let pos=slice.indexOf('\n');pos>=0;pos=slice.indexOf('\n',pos+1)){
        if(hasBalancedMath(slice.slice(pos+1))){lo+=pos+1;trimmed=slice.slice(pos+1);break}
      }
      if(!trimmed)return {text:'',clipped:false,startOffset:spanStart}
      slice=trimmed
    }
  }
  // Snap forward cleanly to sentence/word boundary only if we started mid-line AND not inside math
  if(lo>0&&fullText[lo-1]!=='\n'){
    const sent=slice.search(/(?:[.!?。！？]\s+)/)
    if(sent>0&&slice.length-sent>=36){
      const adv=slice.slice(sent).match(/^[.!?。！？]\s+/)[0].length
      const nextSlice=slice.slice(sent+adv)
      if(hasBalancedMath(nextSlice)){lo+=sent+adv;slice=nextSlice}
    }else{
      const ws=slice.search(/\s+/)
      if(ws>0&&ws<40&&hasBalancedMath(slice.slice(ws+1))){lo+=ws+1;slice=slice.slice(ws+1)}
    }
  }
  return {text:slice,clipped:lo>0&&fullText[lo-1]!=='\n',startOffset:lo}
}

function trimContextAfter(fullText,spanEnd,budget){
  if(spanEnd>=fullText.length)return {text:'',clipped:false}
  let hi=Math.min(fullText.length,spanEnd+budget.maxChars)
  let slice=fullText.slice(spanEnd,hi)
  const hdrIdx=slice.search(/\\(?:end\{document\}|(?:sub){0,2}section\*?|chapter\*?)\b/)
  if(hdrIdx>=0){hi=spanEnd+hdrIdx;slice=fullText.slice(spanEnd,hi)}
  const lines=slice.split('\n')
  if(lines.length>budget.maxLines+1){
    slice=lines.slice(0,budget.maxLines+1).join('\n')
    hi=spanEnd+slice.length
  }
  if(!hasBalancedMath(slice)){
    // Try expanding forward to close an open math block (\end{align*} / \] / $$ / $)
    const extHi=Math.min(fullText.length,hi+budget.expandCap)
    const ext=fullText.slice(spanEnd,extHi)
    let rescued=false
    for(const em of ext.matchAll(/\\end\{([^}]+)\}|\\\]|\$\$|(?<!\\)\$/g)){
      const endPos=em.index+em[0].length
      if(endPos<=slice.length)continue
      if(em[1]&&!MATH_ENV_SET.has(em[1].trim()))continue
      const cand=ext.slice(0,endPos)
      if(hasBalancedMath(cand)){slice=cand;hi=spanEnd+endPos;rescued=true;break}
    }
    if(!rescued){
      // Trim back cleanly before the unclosed math block
      const cut=slice.search(/\\begin\{(?:align|equation|gather|multline|flalign|alignat|eqnarray)\*?\}|\\\[|\$\$/)
      if(cut>=0&&hasBalancedMath(slice.slice(0,cut))){
        slice=slice.slice(0,cut);hi=spanEnd+cut
      }else{
        let ok=false
        for(let pos=slice.lastIndexOf('\n');pos>=0;pos=slice.lastIndexOf('\n',pos-1)){
          if(hasBalancedMath(slice.slice(0,pos))){slice=slice.slice(0,pos);hi=spanEnd+pos;ok=true;break}
        }
        if(!ok)return {text:'',clipped:false}
      }
    }
  }
  let clipped=hi<fullText.length&&fullText[hi]!=='\n'
  if(clipped){
    const revEnd=slice.lastIndexOf('. ')
    if(revEnd>=36&&hasBalancedMath(slice.slice(0,revEnd+1))){
      slice=slice.slice(0,revEnd+1);hi=spanEnd+slice.length;clipped=false
    }else{
      const lastWs=slice.lastIndexOf(' ')
      if(lastWs>24&&hasBalancedMath(slice.slice(0,lastWs))){slice=slice.slice(0,lastWs);hi=spanEnd+slice.length}
    }
  }
  return {text:slice,clipped}
}

function extractReviewContext(sourceText,a){
  const {oldSpan,newSpan,val}=spanTexts(a)
  const text=String(sourceText||'').replace(/\r\n?/g,'\n')
  const fallbackLine=a.location?.line||a.anchor?.startLine||a.line||1
  if(!text){
    const lb=hasBalancedMath(a.left||'')?(a.left||''):''
    const rb=hasBalancedMath(a.right||'')?(a.right||''):''
    return {oldSpan,newSpan,val,ctxBefore:lb,ctxAfter:rb,beforeClipped:!!lb,afterClipped:!!rb,startLine:fallbackLine}
  }
  const accepted=a.status==='accepted'
  const liveSpan=accepted?newSpan:oldSpan
  let pos=-1

  // 1. Try exact recorded offset
  const rawCp=accepted
    ?(Number.isInteger(a.guard?.pos)?a.guard.pos:(Number.isInteger(a.location?.pos)?a.location.pos-(a.action==='insert_after'?Array.from(oldSpan).length:0):null))
    :(Number.isInteger(a.location?.pos)?a.location.pos:a.pos)
  if(Number.isInteger(rawCp)&&rawCp>=0){
    const u=cpToUtf16(text,rawCp)
    if(liveSpan===''||text.startsWith(liveSpan,u))pos=u
  }

  // 2. Fallback: unique match or disambiguated by left/right context or nearest line
  if(pos<0&&liveSpan){
    const first=text.indexOf(liveSpan)
    if(first>=0&&text.indexOf(liveSpan,first+1)<0){
      pos=first
    }else if(first>=0){
      const leftHint=(accepted?a.guard?.left:a.left)||''
      const rightHint=(accepted?a.guard?.right:a.right)||''
      let best=-1,bestDist=Infinity
      for(let i=first;i>=0;i=text.indexOf(liveSpan,i+1)){
        const ctxMatch=(!leftHint||text.slice(0,i).endsWith(leftHint))&&(!rightHint||text.startsWith(rightHint,i+liveSpan.length))
        if(ctxMatch){best=i;break}
        const ln=text.slice(0,i).split('\n').length
        const d=Math.abs(ln-fallbackLine)
        if(d<bestDist){bestDist=d;best=i}
      }
      pos=best
    }
  }

  if(pos<0){
    const lb=hasBalancedMath(a.left||'')?(a.left||''):''
    const rb=hasBalancedMath(a.right||'')?(a.right||''):''
    return {oldSpan,newSpan,val,ctxBefore:lb,ctxAfter:rb,beforeClipped:!!lb,afterClipped:!!rb,startLine:fallbackLine}
  }

  const end=pos+liveSpan.length
  const budget=contextBudget(Math.max(oldSpan.length,newSpan.length))
  const before=trimContextBefore(text,pos,budget)
  const after=trimContextAfter(text,end,budget)
  const startLine=text.slice(0,before.startOffset).split('\n').length
  return {
    oldSpan,newSpan,val,
    ctxBefore:before.text,
    ctxAfter:after.text,
    beforeClipped:before.clipped,
    afterClipped:after.clipped,
    startLine
  }
}

/* Generic LCS Diff (capped safely for huge snippets so UI stays 120 FPS) */
function lcsDiff(a,b){
  const m=a.length,n=b.length
  if(!m&&!n)return []
  if(!m)return b.map(v=>({op:'add',val:v}))
  if(!n)return a.map(v=>({op:'del',val:v}))
  if(m*n>90000){
    // Fast prefix/suffix trim fallback for very large edits
    let p=0
    while(p<m&&p<n&&a[p]===b[p])p++
    let s=0
    while(s<m-p&&s<n-p&&a[m-1-s]===b[n-1-s])s++
    const res=[]
    for(let i=0;i<p;i++)res.push({op:'eq',val:a[i]})
    for(let i=p;i<m-s;i++)res.push({op:'del',val:a[i]})
    for(let i=p;i<n-s;i++)res.push({op:'add',val:b[i]})
    for(let i=m-s;i<m;i++)res.push({op:'eq',val:a[i]})
    return res
  }
  const dp=new Int32Array((m+1)*(n+1))
  const w=n+1
  for(let i=m-1;i>=0;i--){
    for(let j=n-1;j>=0;j--){
      dp[i*w+j]=a[i]===b[j]?dp[(i+1)*w+(j+1)]+1:Math.max(dp[(i+1)*w+j],dp[i*w+(j+1)])
    }
  }
  const out=[]
  let i=0,j=0
  while(i<m&&j<n){
    if(a[i]===b[j]){out.push({op:'eq',val:a[i]});i++;j++}
    else if(dp[(i+1)*w+j]>=dp[i*w+(j+1)]){out.push({op:'del',val:a[i++]})}
    else{out.push({op:'add',val:b[j++]})}
  }
  while(i<m)out.push({op:'del',val:a[i++]})
  while(j<n)out.push({op:'add',val:b[j++]})
  return out
}

/* Tokenize LaTeX snippet into math blocks, inline math, and prose tokens */
function tokenizeLatexReading(str){
  const tokens=[]
  const n=str.length
  let i=0
  const readGroup=(pos,o,c)=>{
    if(str[pos]!==o)return -1
    let d=0
    for(let k=pos;k<n;k++){
      if(str[k]==='\\'){k++;continue}
      if(str[k]===o)d++
      else if(str[k]===c&&--d===0)return k+1
    }
    return -1
  }
  while(i<n){
    // Display math \begin{mathEnv}...\end{mathEnv}
    if(str[i]==='\\'&&str.startsWith('\\begin{',i)){
      const ge=readGroup(i+6,'{','}')
      if(ge>0){
        const env=str.slice(i+7,ge-1).trim()
        if(MATH_ENV_SET.has(env)){
          const endTag='\\end{'+env+'}'
          const ei=str.indexOf(endTag,ge)
          if(ei>=0){
            tokens.push({kind:'dmath',raw:str.slice(i,ei+endTag.length),env,body:str.slice(ge,ei)})
            i=ei+endTag.length
            continue
          }
        }
      }
    }
    // Display $$...$$
    if(str[i]==='$'&&str[i+1]==='$'&&(i===0||str[i-1]!=='\\')){
      const ei=str.indexOf('$$',i+2)
      if(ei>i+1){
        tokens.push({kind:'dmath',raw:str.slice(i,ei+2),env:'$$',body:str.slice(i+2,ei)})
        i=ei+2;continue
      }
    }
    // Display \[...\]
    if(str[i]==='\\'&&str[i+1]==='['){
      const ei=str.indexOf('\\]',i+2)
      if(ei>i+1){
        tokens.push({kind:'dmath',raw:str.slice(i,ei+2),env:'\\[',body:str.slice(i+2,ei)})
        i=ei+2;continue
      }
    }
    // Inline \(...\)
    if(str[i]==='\\'&&str[i+1]==='('){
      const ei=str.indexOf('\\)',i+2)
      if(ei>i+1){
        tokens.push({kind:'imath',raw:str.slice(i,ei+2),body:str.slice(i+2,ei)})
        i=ei+2;continue
      }
    }
    // Inline $...$
    if(str[i]==='$'&&(i===0||str[i-1]!=='\\')){
      let j=i+1,found=-1
      while(j<n){
        if(str[j]==='\\'){j+=2;continue}
        if(str[j]==='$'){found=j;break}
        if(str[j]==='\n'&&str[j+1]==='\n')break
        j++
      }
      if(found>i+1){
        tokens.push({kind:'imath',raw:str.slice(i,found+1),body:str.slice(i+1,found)})
        i=found+1;continue
      }
    }
    // Inline LaTeX command with brace args (e.g., \emph{...}, \citet[...]{...})
    if(str[i]==='\\'){
      const cm=str.slice(i).match(/^\\[a-zA-Z]+\*?/)
      if(cm){
        let p=i+cm[0].length
        while(p<n&&str[p]==='['){
          const be=readGroup(p,'[',']')
          if(be<0)break
          p=be
        }
        if(p<n&&str[p]==='{'){
          const ge=readGroup(p,'{','}')
          if(ge>0){
            tokens.push({kind:'prose',raw:str.slice(i,ge)})
            i=ge;continue
          }
        }
        tokens.push({kind:'prose',raw:cm[0]})
        i=i+cm[0].length;continue
      }
      if(i+1<n){tokens.push({kind:'prose',raw:str.slice(i,i+2)});i+=2;continue}
    }
    // Whitespace run
    if(/\s/.test(str[i])){
      let j=i+1
      while(j<n&&/\s/.test(str[j]))j++
      tokens.push({kind:'ws',raw:str.slice(i,j)})
      i=j;continue
    }
    // Word / CJK char / punctuation
    const wm=str.slice(i).match(/^(?:[A-Za-z0-9'-]+|[\u4e00-\u9fff]|``|''|---|--|[^\s\\${}[\]])/)
    const raw=wm?wm[0]:str[i]
    tokens.push({kind:'prose',raw})
    i+=raw.length
  }
  return tokens
}

/* Surgical token-level math diff via KaTeX \htmlClass (with guaranteed safe fallback!) */
function tokenizeMathAtoms(tex){
  const rawAtoms=[]
  const n=tex.length
  let i=0
  const readBraces=(pos)=>{
    let d=0
    for(let k=pos;k<n;k++){
      if(tex[k]==='\\'){k++;continue}
      if(tex[k]==='{')d++
      else if(tex[k]==='}'&&--d===0)return k+1
    }
    return -1
  }
  while(i<n){
    if(/\s/.test(tex[i])){
      let j=i+1;while(j<n&&/\s/.test(tex[j]))j++
      rawAtoms.push(tex.slice(i,j));i=j;continue
    }
    if(tex[i]==='\\'){
      if(tex.startsWith('\\\\',i)){rawAtoms.push('\\\\');i+=2;continue}
      const m=tex.slice(i).match(/^\\(?:begin|end)\{[^}]+\}|^\\[a-zA-Z]+\*?|^\\./)
      const tok=m?m[0]:tex[i]
      rawAtoms.push(tok);i+=tok.length;continue
    }
    if(tex[i]==='{'){
      const e=readBraces(i)
      if(e>0){rawAtoms.push(tex.slice(i,e));i=e;continue}
    }
    rawAtoms.push(tex[i]);i++
  }
  // Bind subscripts/superscripts (^x / _x) onto their preceding base atom so \htmlClass never splits them
  const atoms=[]
  for(let k=0;k<rawAtoms.length;k++){
    const t=rawAtoms[k]
    if((t==='_'||t==='^')&&atoms.length&&k+1<rawAtoms.length){
      let next=rawAtoms[++k]
      while(/^\s+$/.test(next)&&k+1<rawAtoms.length)next+=rawAtoms[++k]
      atoms[atoms.length-1]+=t+next
    }else if((t==='\\mathrm'||t==='\\mathsf'||t==='\\mathcal'||t==='\\mathbb'||t==='\\mathbf'||t==='\\text'||t==='\\overline'||t==='\\widehat'||t==='\\tilde'||t==='\\hat'||t==='\\bar'||t==='\\vec')&&k+1<rawAtoms.length&&rawAtoms[k+1].startsWith('{')){
      atoms.push(t+rawAtoms[++k])
    }else{
      atoms.push(t)
    }
  }
  return atoms
}

const UNSAFE_MATH_WRAP=/^(?:&|\\\\|\\begin\{|\\end\{|\\left\b|\\right\b|\\big|\\Big|\\frac\b|\\sqrt\b|\\label\b|\\nonumber\b|\\notag\b|\\,|\\;|\\:|\\!|\s+)$/

function renderMathPairDiff(oldTok,newTok,macros,oldMathCls,newMathCls,oldWrapCls,newWrapCls){
  const display=oldTok.kind==='dmath'||newTok.kind==='dmath'
  const oldSrc=oldTok.kind==='dmath'&&oldTok.env!=='$$'&&oldTok.env!=='\\['&&oldTok.env!=='equation'&&oldTok.env!=='equation*'?oldTok.raw:oldTok.body
  const newSrc=newTok.kind==='dmath'&&newTok.env!=='$$'&&newTok.env!=='\\['&&newTok.env!=='equation'&&newTok.env!=='equation*'?newTok.raw:newTok.body

  if(window.katex){
    try{
      const a=tokenizeMathAtoms(oldSrc),b=tokenizeMathAtoms(newSrc)
      const ops=lcsDiff(a,b)
      const hasShared=ops.some(o=>o.op==='eq'&&!/^\s+$|^&|^\\\\$|^\\begin|^\\end/.test(o.val))
      if(hasShared){
        const build=(keepOp,cls)=>{
          let s='',buf=''
          const flush=()=>{
            if(!buf)return
            s+=buf.trim()?`\\htmlClass{${cls}}{${buf}}`:buf
            buf=''
          }
          for(const o of ops){
            if(o.op==='eq'){flush();s+=o.val}
            else if(o.op===keepOp){
              if(UNSAFE_MATH_WRAP.test(o.val)){flush();s+=o.val}
              else buf+=o.val
            }
          }
          flush()
          return s
        }
        const mOld=build('del',oldMathCls).replace(/\\label\{[^}]*\}/g,'').trim()
        const mNew=build('add',newMathCls).replace(/\\label\{[^}]*\}/g,'').trim()
        const opts={displayMode:display,throwOnError:true,strict:false,trust:true,macros:{...macros}}
        const hOld=window.katex.renderToString(mOld,opts)
        const hNew=window.katex.renderToString(mNew,opts)
        return display
          ?{oldHtml:`<div class="tex-snip-math-display">${hOld}</div>`,newHtml:`<div class="tex-snip-math-display">${hNew}</div>`}
          :{oldHtml:`<span class="tex-snip-math-inline">${hOld}</span>`,newHtml:`<span class="tex-snip-math-inline">${hNew}</span>`}
      }
    }catch{
      // Fall through safely to whole-formula highlight
    }
  }
  const hOld=renderKatex(oldSrc,display,macros)
  const hNew=renderKatex(newSrc,display,macros)
  return display
    ?{oldHtml:`<div class="tex-snip-math-display ${oldWrapCls}">${hOld}</div>`,newHtml:`<div class="tex-snip-math-display ${newWrapCls}">${hNew}</div>`}
    :{oldHtml:`<span class="tex-snip-math-inline ${oldWrapCls}">${hOld}</span>`,newHtml:`<span class="tex-snip-math-inline ${newWrapCls}">${hNew}</span>`}
}

/* Coalesce isolated whitespace/hyphen eq tokens trapped between adjacent changes
   so replaced phrases highlight as one clean continuous ribbon instead of choppy word chips. */
function coalesceDiffOps(ops,isBridge){
  const out=[]
  let i=0
  while(i<ops.length){
    if(ops[i].op==='eq'&&isBridge(ops[i].val)&&out.length&&out[out.length-1].op!=='eq'){
      let j=i
      while(j<ops.length&&ops[j].op==='eq'&&isBridge(ops[j].val))j++
      if(j<ops.length&&ops[j].op!=='eq'){
        // Check if both sides of the bridge share the same change polarity or are a mixed replace hunk
        const bridge=ops.slice(i,j).map(x=>x.val)
        const prevHasDel=out[out.length-1].op==='del'
        const prevHasAdd=out[out.length-1].op==='add'
        // Peek whether the upcoming non-eq run has del / add
        let k=j,nextDel=false,nextAdd=false
        while(k<ops.length&&ops[k].op!=='eq'){
          if(ops[k].op==='del')nextDel=true
          if(ops[k].op==='add')nextAdd=true
          k++
        }
        // Scan back to see if the preceding non-eq run has del / add
        let p=out.length-1,pDel=prevHasDel,pAdd=prevHasAdd
        while(p>=0&&out[p].op!=='eq'){
          if(out[p].op==='del')pDel=true
          if(out[p].op==='add')pAdd=true
          p--
        }
        if((pDel&&nextDel)||(pAdd&&nextAdd)){
          if(pDel&&nextDel)for(const v of bridge)out.push({op:'del',val:v})
          if(pAdd&&nextAdd)for(const v of bridge)out.push({op:'add',val:v})
          i=j
          continue
        }
      }
    }
    out.push(ops[i++])
  }
  return out
}

function renderReadingDiffPair(oldStr,newStr,macros,isRejected){
  const oldCls=isRejected?'cmp-hl-rej-old':'cmp-hl-old'
  const newCls=isRejected?'cmp-hl-rej-new':'cmp-hl-new'
  const oldMathCls=isRejected?'cmp-math-rej-old':'cmp-math-old'
  const newMathCls=isRejected?'cmp-math-rej-new':'cmp-math-new'

  // Legacy delimiter-less math snippet pair -> surgical KaTeX diff directly!
  if(looksLikeDelimiterlessMath(oldStr)||looksLikeDelimiterlessMath(newStr)){
    const bothNoDelim=!/\$|\\\(|\\\[|\\begin\{/.test(oldStr)&&!/\$|\\\(|\\\[|\\begin\{/.test(newStr)
    if(bothNoDelim){
      const isAlign=/&|\\\\/.test(oldStr)||/&|\\\\/.test(newStr)
      const wrap=(t)=>isAlign?`\\begin{aligned}\n${t.trim()}\n\\end{aligned}`:t.trim()
      const oTok={kind:isAlign?'dmath':'imath',env:isAlign?'aligned':'$',raw:wrap(oldStr),body:wrap(oldStr)}
      const nTok={kind:isAlign?'dmath':'imath',env:isAlign?'aligned':'$',raw:wrap(newStr),body:wrap(newStr)}
      return renderMathPairDiff(oTok,nTok,macros,oldMathCls,newMathCls,oldCls,newCls)
    }
  }

  const aToks=tokenizeLatexReading(oldStr)
  const bToks=tokenizeLatexReading(newStr)
  const rawOps=lcsDiff(aToks.map(t=>t.raw),bToks.map(t=>t.raw))

  // Re-attach token objects to diff ops, then coalesce whitespace bridges between adjacent edits
  let ai=0,bi=0
  const rawTagged=rawOps.map(o=>{
    if(o.op==='eq'){const t=aToks[ai++];bi++;return {op:'eq',val:t}}
    if(o.op==='del')return {op:'del',val:aToks[ai++]}
    return {op:'add',val:bToks[bi++]}
  })
  const tagged=coalesceDiffOps(rawTagged,t=>t.kind==='ws').map(o=>({op:o.op,tok:o.val}))

  // Render contiguous runs, pairing adjacent changed math tokens for surgical formula highlights
  let oldHtml='',newHtml=''
  const renderRun=(toks,hlCls)=>{
    if(!toks.length)return ''
    const raw=toks.map(t=>t.raw).join('')
    if(!raw.trim())return raw.includes('\n\n')?'<span class="tex-snip-para"></span>':' '
    const leadWs=/^\s/.test(raw)?' ':''
    const trailWs=/\s$/.test(raw)?' ':''
    const inner=renderLatexSnippet(raw.trim(),macros,{noFallback:true})
    if(!hlCls)return leadWs+inner+trailWs
    return `${leadWs}<span class="${hlCls}">${inner}</span>${trailWs}`
  }

  let i=0
  while(i<tagged.length){
    if(tagged[i].op==='eq'){
      const eqToks=[]
      while(i<tagged.length&&tagged[i].op==='eq')eqToks.push(tagged[i++].tok)
      const h=renderRun(eqToks,'')
      oldHtml+=h;newHtml+=h
      continue
    }
    const dels=[],adds=[]
    while(i<tagged.length&&tagged[i].op!=='eq'){
      if(tagged[i].op==='del')dels.push(tagged[i++].tok)
      else adds.push(tagged[i++].tok)
    }
    // Single math-to-math replacement (inline or display): try surgical formula-internal highlight
    const delNonWs=dels.filter(t=>t.kind!=='ws')
    const addNonWs=adds.filter(t=>t.kind!=='ws')
    if(delNonWs.length===1&&addNonWs.length===1
      &&(delNonWs[0].kind==='dmath'||delNonWs[0].kind==='imath')
      &&(addNonWs[0].kind==='dmath'||addNonWs[0].kind==='imath')){
      const leadO=dels[0].kind==='ws'?' ':''
      const trailO=dels[dels.length-1].kind==='ws'?' ':''
      const leadN=adds[0].kind==='ws'?' ':''
      const trailN=adds[adds.length-1].kind==='ws'?' ':''
      const pair=renderMathPairDiff(delNonWs[0],addNonWs[0],macros,oldMathCls,newMathCls,oldCls,newCls)
      oldHtml+=leadO+pair.oldHtml+trailO
      newHtml+=leadN+pair.newHtml+trailN
    }else{
      oldHtml+=renderRun(dels,oldCls)
      newHtml+=renderRun(adds,newCls)
    }
  }
  return {oldHtml,newHtml}
}

/* Source LaTeX Left-Right Line & Word Diff */
function tokenizeSourceInline(line){
  return line.match(/\\[a-zA-Z]+\*?|\\.|[A-Za-z0-9_]+|[\u4e00-\u9fff]|\s+|./g)||[]
}

function renderSourcePairLines(ctx,isRejected){
  const fullOld=ctx.ctxBefore+ctx.oldSpan+ctx.ctxAfter
  const fullNew=ctx.ctxBefore+ctx.newSpan+ctx.ctxAfter
  const oldLines=fullOld.split('\n')
  const newLines=fullNew.split('\n')
  const ops=lcsDiff(oldLines,newLines)

  const oldTokCls=isRejected?'cmp-tok-rej-old':'cmp-tok-old'
  const newTokCls=isRejected?'cmp-tok-rej-new':'cmp-tok-new'
  const oldRowCls=isRejected?'is-rej-old':'is-old'
  const newRowCls=isRejected?'is-rej-new':'is-new'

  const leftRows=[],rightRows=[]
  let lnL=ctx.startLine,lnR=ctx.startLine
  let i=0
  while(i<ops.length){
    if(ops[i].op==='eq'){
      const html=esc(ops[i].val)
      leftRows.push({ln:lnL++,cls:'is-ctx',sign:' ',html})
      rightRows.push({ln:lnR++,cls:'is-ctx',sign:' ',html})
      i++
      continue
    }
    const dels=[],adds=[]
    while(i<ops.length&&ops[i].op!=='eq'){
      if(ops[i].op==='del')dels.push(ops[i++].val)
      else adds.push(ops[i++].val)
    }
    const pairs=Math.max(dels.length,adds.length)
    for(let k=0;k<pairs;k++){
      const hasL=k<dels.length,hasR=k<adds.length
      if(hasL&&hasR){
        const tOps=coalesceDiffOps(lcsDiff(tokenizeSourceInline(dels[k]),tokenizeSourceInline(adds[k])),v=>/^[\s-]+$/.test(v))
        let hlL='',hlR=''
        const pushRun=(arr,cls)=>arr.length?`<span class="${cls}">${esc(arr.join(''))}</span>`:''
        let delBuf=[],addBuf=[]
        const flushBuf=()=>{
          if(delBuf.length){hlL+=pushRun(delBuf,oldTokCls);delBuf=[]}
          if(addBuf.length){hlR+=pushRun(addBuf,newTokCls);addBuf=[]}
        }
        for(const to of tOps){
          if(to.op==='eq'){flushBuf();const e=esc(to.val);hlL+=e;hlR+=e}
          else if(to.op==='del')delBuf.push(to.val)
          else addBuf.push(to.val)
        }
        flushBuf()
        leftRows.push({ln:lnL++,cls:oldRowCls,sign:isRejected?'✓':'−',html:hlL})
        rightRows.push({ln:lnR++,cls:newRowCls,sign:'+',html:hlR})
      }else if(hasL){
        leftRows.push({ln:lnL++,cls:oldRowCls,sign:isRejected?'✓':'−',html:`<span class="${oldTokCls}">${esc(dels[k])}</span>`})
        rightRows.push({ln:'',cls:'is-pad',sign:'',html:''})
      }else{
        leftRows.push({ln:'',cls:'is-pad',sign:'',html:''})
        rightRows.push({ln:lnR++,cls:newRowCls,sign:'+',html:`<span class="${newTokCls}">${esc(adds[k])}</span>`})
      }
    }
  }
  const paint=rows=>rows.map(r=>`<div class="cmp-src-row ${r.cls}"><span class="cmp-src-ln">${r.ln}</span><span class="cmp-src-sign">${r.sign}</span><span class="cmp-src-code">${r.html||'&nbsp;'}</span></div>`).join('')
  return {leftHtml:paint(leftRows),rightHtml:paint(rightRows)}
}

/* ============================================================================
   Main Review Panel Controller
   ============================================================================ */
export class Review {
  constructor(host,cb){
    this.host=host
    this.cb=cb
    this.tab='pending'
    this.order=localStorage.getItem('review-order')==='source'?'source':'round'
    this.selected=new Set()
    this.rawCards=new Set()
    this._reasonCache=new Map()
    this.data={items:[]}
    this.host.classList.add('review-pane')
    window.addEventListener('keydown',e=>{
      if(!e.altKey||e.ctrlKey||document.querySelector('dialog[open]')||this.host.offsetWidth===0)return
      const list=this.rows(),idx=list.findIndex(a=>a.id===this.active)
      if(idx<0)return
      if(['ArrowUp','ArrowDown'].includes(e.key)){
        e.preventDefault()
        if(this.held)this.advance(e.key==='ArrowDown'?1:-1)
        else this.choose(list[Math.min(list.length-1,Math.max(0,idx+(e.key==='ArrowDown'?1:-1)))])
      }else if(this.tab==='pending' && ['Enter','Backspace'].includes(e.key)){
        e.preventDefault()
        if(!e.repeat&&!this.held)this.decide(e.key==='Enter'?'accept':'reject',[this.active])
      }
    })
  }
  rows(){
    const rows=this.data.items.filter(a=>a.status===this.tab||a.id===this.held?.id)
    if(this.tab!=='pending'&&this.order==='round'){
      rows.sort((a,b)=>b.roundNumber-a.roundNumber||a.anchor.startLine-b.anchor.startLine||a.pos-b.pos)
    }
    return rows
  }
  advance(direction=1){
    if(this.held&&!this.held.id)return this.choose(this.rows()[0])
    const rows=this.rows(),at=rows.findIndex(a=>a.id===this.active)
    for(let i=1;i<rows.length;i++){
      const a=rows[(at+i*direction+rows.length)%rows.length]
      if(a.status==='pending')return this.choose(a)
    }
  }
  async load(file, preloadedData = null){
    if(file!==this.file){this.held=null;this.file=file}
    const token=this.loadToken=Symbol()
    const validPreload=preloadedData&&Array.isArray(preloadedData.items)?preloadedData:null
    const data=validPreload || await api.work({action:'review',file,projectReview:true})
    if(file!==this.file||this.loadToken!==token)return
    const pending=new Set(data.items.filter(a=>a.status==='pending').map(a=>a.id))
    const submitted=this.deciding?.ids
    const previous=submitted||new Set(this.data.items.filter(a=>a.status==='pending').map(a=>a.id))
    const changed=(submitted||this.redoing)?data.items.filter(a=>previous.has(a.id)&&a.status!=='pending'):[]
    if(this.tab==='pending'&&changed.length){
      const single=changed.length===1&&!this.deciding?.batch
      this.held={id:single?changed[0].id:null,revision:data.revision,count:changed.length,status:changed[0].status}
      this.active=this.held.id
      this.selected.clear()
    }else if(this.held?.revision!==data.revision)this.held=null
    this.data=data
    this.selected=new Set([...this.selected].filter(id=>pending.has(id)))
    if(!this.rows().some(a=>a.id===this.active))this.active=this.rows()[0]?.id
    return data
  }
  choose(a){
    if(!a||this.busy||(a.file!==this.file&&!this.cb.clean()))return
    if(a.id===this.active&&(!this.held||this.held.id===a.id))return this.cb.locate(a)
    const prevId=this.active
    const hadHeld=!!this.held
    this.held=null
    this.active=a.id
    // Fast surgical 2-card DOM swap when switching active card inside the same list (0 full-list rebuild!)
    const list=this.host.querySelector('.suggestions')
    const nextEl=!hadHeld&&list&&list.querySelector(`[data-review-id="${CSS.escape(a.id)}"]`)
    if(nextEl){
      const prevEl=prevId&&list.querySelector(`[data-review-id="${CSS.escape(prevId)}"]`)
      if(prevEl&&prevEl!==nextEl){
        const prevItem=this.data.items.find(x=>x.id===prevId)
        if(prevItem)prevEl.replaceWith(this.buildCard(prevItem,false,null))
      }
      const newCard=this.buildCard(a,true,null)
      nextEl.replaceWith(newCard)
      this.paintResult()
      const r=newCard.getBoundingClientRect(),box=list.getBoundingClientRect()
      if(r.top<box.top||r.bottom>box.bottom)list.scrollTop+=r.top-box.top-8
    }else{
      this.draw()
      const card=this.host.querySelector('.suggestion.current')
      if(card){
        const sc=card.parentElement,r=card.getBoundingClientRect(),box=sc.getBoundingClientRect()
        if(r.top<box.top||r.bottom>box.bottom)sc.scrollTop+=r.top-box.top-8
      }
    }
    this.cb.locate(a)
  }
  setData({katexMacros}){
    const same=this.drawnData===this.data && this.macros?.__sig===katexMacros.__sig
    this.macros=katexMacros
    if(!same)this.draw()
    else if(this.held)this.paintResult()
  }
  paintResult(){
    const held=this.held&&this.data.items.find(a=>a.id===this.held.id)
    this.cb.highlight(held?.file===this.file&&held?.status==='accepted'?held:null)
  }
  finish(){
    this.held=null
    this.selected.clear()
    this.active=this.rows()[0]?.id
    this.draw()
  }
  confirmBatch(action,ids){
    if(this.busy||!this.cb.clean())return
    const keys=new Set(ids)
    const targets=new Set(this.data.items.filter(a=>keys.has(a.id)).map(a=>a.file))
    const verb=action==='accept'?'采纳':'拒绝'
    const bar=this.host.querySelector('.bulk')
    bar.replaceChildren()
    const note=document.createElement('div')
    note.className='batch-note'
    note.textContent=targets.size+' 个文件，共 '+ids.length+' 条。'+(action==='accept'?'若有冲突，整批不修改。':'')
    const cancel=document.createElement('button'),ok=document.createElement('button')
    cancel.textContent='取消'
    cancel.onclick=()=>this.draw()
    ok.textContent='确认'+verb
    ok.className='primary'
    ok.onclick=()=>this.decide(action,ids,undefined,true)
    bar.append(note,cancel,ok)
    cancel.focus({preventScroll:true})
  }
  async decide(action,ids,edited,batch=false){
    if(!ids.length||this.busy||!this.cb.clean())return
    const revision=this.data.revision
    const verb=action==='accept'?'采纳':'拒绝'
    this.deciding={ids:new Set(ids),batch}
    this.busy=true
    const bar=this.host.querySelector('.bulk')
    this.host.setAttribute('aria-busy','true')
    bar.replaceChildren()
    const note=document.createElement('div')
    note.className='batch-note'
    note.setAttribute('role','status')
    note.textContent='正在'+verb+' '+ids.length+' 条建议…'
    bar.append(note)
    try{
      if(batch)await new Promise(resolve=>setTimeout(resolve,0))
      const res=await this.cb.run(action,{ids,edited,revision})
      if(!res)return
      this.cb.toast(res.done?'建议已处理完毕，已保存项目版本':'已'+verb+' · '+ids.length+' 条')
      return true
    }finally{
      this.busy=false
      this.deciding=null
      this.host.removeAttribute('aria-busy')
      if(note.isConnected)this.draw()
    }
  }
  resultActions(bar,add,pending){
    const result=this.held
    if(this.data.undo&&result.revision===this.data.revision){
      const label=result.id?'撤销':pending.length?'撤销整批':'撤销全部'
      add(bar,label,()=>this.cb.run('undo',{revision:result.revision}),'undo-result')
    }
    if(pending.length)add(bar,'下一条',()=>{
      if(result.id)this.advance()
      else this.choose(pending[0])
    },'primary next')
    else add(bar,'完成',()=>this.finish(),'primary finish')
  }
  async reopen(a){
    if(this.busy||!this.cb.clean())return
    this.busy=true
    try{
      const result=await this.cb.run('reopen',{file:a.file,round:a.batch,id:a.id,status:a.status,revision:this.data.revision})
      if(!result)return
      this.held=null
      this.tab='pending'
      this.selected.clear()
      this.active=a.id
      this.draw()
      const card=this.host.querySelector('.suggestion.current')
      if(card)card.parentElement.scrollTop+=card.getBoundingClientRect().top-card.parentElement.getBoundingClientRect().top-8
      this.cb.toast('已撤销，建议已回到待处理')
      return true
    }finally{this.busy=false}
  }
  edit(a,rebind=false){
    const d=popup('<header><h2>'+(rebind?'重新定位':'编辑后采纳')+'</h2><button data-close>×</button></header><p></p><textarea spellcheck="false"></textarea><footer><button data-close>取消</button><button class="primary">确认</button></footer>')
    d.querySelector('p').textContent=rebind?'粘贴当前文件中唯一匹配的原文。重新定位后请再次核对建议。':'修改将按原样写入，包括空格和换行。'
    const ta=d.querySelector('textarea')
    ta.value=rebind?a.quote:a.suggest
    ta.focus()
    d.querySelector('.primary').onclick=async()=>{
      if(!ta.value.trim()){ta.focus();return}
      const ok=rebind?await this.cb.run('rebind',{id:a.id,quote:ta.value,file:a.file,round:a.batch,revision:this.data.revision}):await this.decide('accept',[a.id],ta.value)
      if(ok)d.close()
    }
  }
  async guide(){
    if(!this.file?.toLowerCase().endsWith('.tex'))return this.cb.toast('请先打开 TeX 文件')
    if(!this.cb.clean())return
    const d=popup('<header><h2>AI 审读</h2><button data-close>×</button></header><p></p><textarea placeholder="审读重点（选填）" rows="3"></textarea><footer><button data-close>取消</button><button class="primary">复制审读指令</button></footer>')
    d.querySelector('p').textContent='审读 '+this.file+'，新建议将合并到项目的待处理列表。'
    d.querySelector('.primary').onclick=async()=>{
      this.held=null;this.tab='pending';this.selected.clear();this.draw()
      const command='& "'+this.cb.app()+'/runtime/python/python.exe" -B -X utf8 "'+this.cb.app()+'/scripts/ai_annotate.py" '
      const args=' --file "'+this.cb.path()+'"'
      const prompt=[
        '请只读审读 '+this.cb.path()+'。严禁直接修改 TeX、项目数据和历史版本。',
        '仅提交能由我直接采纳或拒绝的具体修改。每条只解决一个问题，给出准确原文、简明中文理由及可直接写入的完整 LaTeX。保留必要的空格、标点和换行。避免建议之间重叠。',
        '凡涉及数学公式，quote 与 suggest 必须保留完整的数学定界符（如 $...$、\\(...\\)、\\[...\\]、$$...$$ 或完整的 \\begin{align*}...\\end{align*} 等环境标签），严禁截断公式或省略 $、\\( 等定界符，以免审阅界面无法用 KaTeX 渲染或采纳后导致 LaTeX 编译失败。',
        '禁止提交单纯评价、表扬、疑问、待办事项、笼统方向或需要我自行改写的批注。尚无可靠修正的证明缺口、文献疑点和理论问题仅在聊天中报告，不要猜造证明或文献。',
        '使用 PowerShell 运行以下专用脚本。先查看当前文件已有建议，避免重复。',command+'list'+args,
        '将建议整理为 UTF-8 JSON 数组，保存在项目目录外的临时文件中。每项包括 quote（逐字原文）、line（原文起始行，从 1 开始）、body（理由）、action（replace、delete、insert_before 或 insert_after）和 suggest（删除时省略，其他必填）。引文须唯一，必要时扩展上下文。插入内容原样拼接。',
        command+'batch'+args+' --input "建议文件的实际路径.json"',
        '提交后再次 list 核对。无可执行改动时只在聊天中说明。',d.querySelector('textarea').value.trim()
      ].join('\n')
      d.close()
      try{await navigator.clipboard.writeText(prompt);this.cb.toast('已复制 AI 审读指令')}
      catch{const copy=popup('<h2>复制审读指令</h2><textarea readonly></textarea><footer><button data-close>完成</button></footer>');copy.querySelector('textarea').value=prompt;copy.querySelector('textarea').select()}
    }
  }

  /* ==========================================================================
     Compact, Theme-Consistent, Mode-Aware Left-Right Comparison Modal
     - Workbench 'render' -> reading (KaTeX)
     - Workbench 'source' -> source (LaTeX editor diff)
     - Workbench 'split'  -> defaults to reading (KaTeX)
     - Includes surrounding context from active .tex source
     - Rejected items: Before (kept) = Green, After (rejected) = Orange
     ========================================================================== */
  async compare(item){
    if(!item)return
    const wbMode=this.cb.getViewMode?.()||'render'
    let view=wbMode==='source'?'source':'reading'
    let list=this.rows()
    if(!list.some(x=>x.id===item.id))list=[item]
    let curId=item.id
    const sourceCache=new Map()

    const getSourceFor=async(file)=>{
      if(file===this.cb.getCurrentFile?.())return this.cb.getSource?.()||''
      if(sourceCache.has(file))return sourceCache.get(file)
      try{
        const res=await api.getFile(file,false)
        const txt=res?.content||''
        sourceCache.set(file,txt)
        return txt
      }catch{
        sourceCache.set(file,'')
        return ''
      }
    }

    const d=popup(`
      <header class="cmp-head">
        <div class="cmp-head-meta">
          <span class="cmp-action-badge"></span>
          <span class="cmp-status-badge"></span>
          <span class="cmp-meta-sub"></span>
        </div>
        <div class="cmp-head-ctrl">
          <div class="cmp-view-seg" role="tablist" aria-label="对比视图">
            <button type="button" data-cmp-view="reading" role="tab">阅读</button>
            <button type="button" data-cmp-view="source" role="tab">源码</button>
          </div>
          <button type="button" class="cmp-close-btn" data-close aria-label="关闭" title="关闭 (Esc)">×</button>
        </div>
      </header>
      <div class="cmp-reason-bar">
        <span class="cmp-reason-label">说明</span>
        <div class="cmp-reason-text"></div>
      </div>
      <div class="cmp-body"></div>
      <footer class="cmp-foot">
        <div class="cmp-nav-group">
          <button type="button" class="cmp-prev" title="上一条 (←)">← 上一条</button>
          <span class="cmp-pos"></span>
          <button type="button" class="cmp-next" title="下一条 (→)">下一条 →</button>
        </div>
        <div class="cmp-act-group"></div>
      </footer>
    `,'cmp-dialog')

    // Click backdrop scrim outside dialog box to close cleanly
    d.addEventListener('click',e=>{
      if(e.target===d){
        const r=d.getBoundingClientRect()
        if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close()
      }
    })

    const onKey=(e)=>{
      if(e.target?.closest?.('input,textarea,select'))return
      if(e.key==='ArrowLeft'&&list.length>1){e.preventDefault();step(-1)}
      else if(e.key==='ArrowRight'&&list.length>1){e.preventDefault();step(1)}
    }
    d.addEventListener('keydown',onKey)

    const actionBadge=d.querySelector('.cmp-action-badge')
    const statusBadge=d.querySelector('.cmp-status-badge')
    const metaSub=d.querySelector('.cmp-meta-sub')
    const reasonText=d.querySelector('.cmp-reason-text')
    const bodyEl=d.querySelector('.cmp-body')
    const posEl=d.querySelector('.cmp-pos')
    const prevBtn=d.querySelector('.cmp-prev')
    const nextBtn=d.querySelector('.cmp-next')
    const actGroup=d.querySelector('.cmp-act-group')
    const tabBtns=[...d.querySelectorAll('[data-cmp-view]')]

    const followHint=()=>{
      if(wbMode==='render')return view==='reading'?'阅读视图':'手动切换源码'
      if(wbMode==='source')return view==='source'?'源码视图':'手动切换阅读'
      return view==='reading'?'双栏 · 默认阅读':'双栏 · 源码'
    }

    const renderCurrent=async()=>{
      // Refresh item reference from latest review data if still present
      const latest=this.data.items.find(x=>x.id===curId)
      const a=latest||list.find(x=>x.id===curId)||list[0]
      if(!a){d.close();return}
      curId=a.id
      const idx=Math.max(0,list.findIndex(x=>x.id===a.id))
      const isRejected=a.status==='rejected'
      const isAccepted=a.status==='accepted'
      const isPending=a.status==='pending'
      const actLabel=labels[a.action]||'替换'
      const lineNo=a.location?.line||a.anchor?.startLine||a.line||1

      actionBadge.textContent=`${actLabel} · L${lineNo}`
      statusBadge.textContent=tabs[a.status]||a.status
      statusBadge.className='cmp-status-badge is-'+a.status
      metaSub.textContent=`${a.file} · ${followHint()}`

      tabBtns.forEach(b=>b.classList.toggle('active',b.dataset.cmpView===view))

      const cleanBody=a.origin==='PDF'?a.body.replace(/^PDF 第 \d+ 页 · /,''):a.body
      reasonText.innerHTML=renderMarkdownWithMath(cleanBody,this.macros)

      posEl.textContent=`${idx+1} / ${list.length}`
      prevBtn.disabled=list.length<=1
      nextBtn.disabled=list.length<=1

      const src=await getSourceFor(a.file)
      if(!d.open||curId!==a.id)return
      const ctx=extractReviewContext(src,a)

      const oldColCls=isRejected?'is-rej-old':'is-old'
      const newColCls=isRejected?'is-rej-new':'is-new'
      const oldTitle=isRejected?'修改前（已保留）':'修改前（原文）'
      const newTitle=isRejected?'修改后（已拒绝）':isAccepted?'修改后（已采纳）':a.action==='delete'?'删除后效果':a.action==='replace'?'修改后（建议）':'新增后效果'

      if(view==='reading'){
        const ctxBeforeHtml=ctx.ctxBefore
          ?`<span class="cmp-ctx-span">${ctx.beforeClipped?'<span class="cmp-ellipsis">…</span>':''}${renderLatexSnippet(ctx.ctxBefore,this.macros,{noFallback:true})}</span>`
          :''
        const ctxAfterHtml=ctx.ctxAfter
          ?`<span class="cmp-ctx-span">${renderLatexSnippet(ctx.ctxAfter,this.macros,{noFallback:true})}${ctx.afterClipped?'<span class="cmp-ellipsis">…</span>':''}</span>`
          :''

        let leftMain='',rightMain=''
        const oldHlCls=isRejected?'cmp-hl-rej-old':'cmp-hl-old'
        const newHlCls=isRejected?'cmp-hl-rej-new':'cmp-hl-new'

        if(a.action==='delete'){
          const lead=/^\s/.test(ctx.oldSpan)?' ':''
          const trail=/\s$/.test(ctx.oldSpan)?' ':''
          leftMain=`${lead}<span class="${oldHlCls}">${renderLatexSnippet(ctx.oldSpan.trim(),this.macros)}</span>${trail}`
          rightMain=`<span class="cmp-del-placeholder ${isRejected?'is-rej-new':''}">${isRejected?'原建议删除此处（未采用）':'此处已删除'}</span>`
        }else if(a.action==='insert_before'){
          const anchorHtml=renderLatexSnippet(ctx.oldSpan,this.macros)
          const lead=/^\s/.test(ctx.val)?' ':''
          const trail=/\s$/.test(ctx.val)?' ':''
          leftMain=`<span class="cmp-ins-anchor"></span>${anchorHtml}`
          rightMain=`${lead}<span class="${newHlCls}">${renderLatexSnippet(ctx.val.trim(),this.macros)}</span>${trail}${anchorHtml}`
        }else if(a.action==='insert_after'){
          const anchorHtml=renderLatexSnippet(ctx.oldSpan,this.macros)
          const lead=/^\s/.test(ctx.val)?' ':''
          const trail=/\s$/.test(ctx.val)?' ':''
          leftMain=`${anchorHtml}<span class="cmp-ins-anchor"></span>`
          rightMain=`${anchorHtml}${lead}<span class="${newHlCls}">${renderLatexSnippet(ctx.val.trim(),this.macros)}</span>${trail}`
        }else{
          const pair=renderReadingDiffPair(ctx.oldSpan,ctx.newSpan,this.macros,isRejected)
          leftMain=pair.oldHtml
          rightMain=pair.newHtml
        }

        const joinerB=ctx.ctxBefore&&/\s$/.test(ctx.ctxBefore)?' ':''
        const joinerA=ctx.ctxAfter&&/^\s/.test(ctx.ctxAfter)?' ':''
        const paraBreakB=ctx.ctxBefore&&/\n\s*\n\s*$/.test(ctx.ctxBefore)?'<span class="tex-snip-para"></span>':joinerB
        const paraBreakA=ctx.ctxAfter&&/^\s*\n\s*\n/.test(ctx.ctxAfter)?'<span class="tex-snip-para"></span>':joinerA

        bodyEl.innerHTML=`
          <div class="cmp-grid">
            <section class="cmp-col is-reading ${oldColCls}">
              <div class="cmp-col-head">
                <span class="cmp-col-title"><span class="cmp-dot"></span>${oldTitle}</span>
                <span class="cmp-col-hint">${isRejected?'当前正文':'原片段'}</span>
              </div>
              <div class="cmp-col-body cmp-paper-text">${ctxBeforeHtml}${paraBreakB}${leftMain}${paraBreakA}${ctxAfterHtml}</div>
            </section>
            <section class="cmp-col is-reading ${newColCls}">
              <div class="cmp-col-head">
                <span class="cmp-col-title"><span class="cmp-dot"></span>${newTitle}</span>
                <span class="cmp-col-hint">${isRejected?'未采用':'修改效果'}</span>
              </div>
              <div class="cmp-col-body cmp-paper-text">${ctxBeforeHtml}${paraBreakB}${rightMain}${paraBreakA}${ctxAfterHtml}</div>
            </section>
          </div>
        `
      }else{
        const {leftHtml,rightHtml}=renderSourcePairLines(ctx,isRejected)
        bodyEl.innerHTML=`
          <div class="cmp-grid">
            <section class="cmp-col is-source ${oldColCls}">
              <div class="cmp-col-head">
                <span class="cmp-col-title"><span class="cmp-dot"></span>${oldTitle}</span>
                <span class="cmp-col-hint">LaTeX · L${ctx.startLine}</span>
              </div>
              <div class="cmp-col-body cmp-src-body">${leftHtml}</div>
            </section>
            <section class="cmp-col is-source ${newColCls}">
              <div class="cmp-col-head">
                <span class="cmp-col-title"><span class="cmp-dot"></span>${newTitle}</span>
                <span class="cmp-col-hint">LaTeX · L${ctx.startLine}</span>
              </div>
              <div class="cmp-col-body cmp-src-body">${rightHtml}</div>
            </section>
          </div>
        `
      }

      // Sync horizontal scroll between left & right source panes for effortless visual alignment
      const panes=[...bodyEl.querySelectorAll('.cmp-col-body')]
      if(panes.length===2){
        let lock=false
        panes.forEach((p,pi)=>{
          p.onscroll=()=>{
            if(lock)return
            lock=true
            panes[1-pi].scrollTop=p.scrollTop
            lock=false
          }
        })
      }

      // Action buttons in modal footer
      actGroup.replaceChildren()
      const mk=(text,fn,cls='')=>{
        const b=document.createElement('button')
        b.type='button';b.textContent=text;b.className=cls;b.onclick=fn
        actGroup.append(b);return b
      }
      mk('定位正文',()=>{d.close();this.choose(a)})
      const conflict=isPending&&a.anchorStatus==='orphaned'
      if(isPending){
        mk('拒绝',async()=>{
          const ok=await this.decide('reject',[a.id])
          if(ok&&d.open){
            sourceCache.clear()
            list=this.data.items.filter(x=>x.status==='pending')
            if(!list.length)d.close()
            else{curId=list[Math.min(idx,list.length-1)].id;this.active=curId;renderCurrent()}
          }
        })
        if(!conflict){
          mk('采纳',async()=>{
            const ok=await this.decide('accept',[a.id])
            if(ok&&d.open){
              sourceCache.clear()
              list=this.data.items.filter(x=>x.status==='pending')
              if(!list.length)d.close()
              else{curId=list[Math.min(idx,list.length-1)].id;this.active=curId;renderCurrent()}
            }
          },'primary')
        }
      }else{
        const undo=mk(isAccepted?'撤销采纳':'撤销拒绝',async()=>{
          const ok=await this.reopen(a)
          if(ok&&d.open){
            sourceCache.clear()
            list=this.rows()
            renderCurrent()
          }
        })
        if(isAccepted&&a.anchorStatus!=='valid')undo.disabled=true
        mk('关闭',()=>d.close(),'primary')
      }
    }

    const step=(dir)=>{
      if(list.length<=1)return
      const idx=Math.max(0,list.findIndex(x=>x.id===curId))
      curId=list[(idx+dir+list.length)%list.length].id
      this.active=curId
      renderCurrent()
    }

    prevBtn.onclick=()=>step(-1)
    nextBtn.onclick=()=>step(1)
    tabBtns.forEach(b=>{
      b.onclick=()=>{
        view=b.dataset.cmpView
        renderCurrent()
      }
    })

    await renderCurrent()
  }

  reasonHtml(a){
    const sig=this.macros?.__sig||'0'
    const text=a.origin==='PDF'?a.body.replace(/^PDF 第 \d+ 页 · /,''):a.body
    const key=sig+'|'+text
    let html=this._reasonCache.get(key)
    if(html===undefined){
      html=renderMarkdownWithMath(text,this.macros)
      if(this._reasonCache.size>600)this._reasonCache.clear()
      this._reasonCache.set(key,html)
    }
    return html
  }
  buildCard(a,open,held,pending=null){
    const add=(parent,label,fn,cls='')=>{
      const b=document.createElement('button');b.textContent=label;b.className=cls;b.onclick=fn;parent.append(b);return b
    }
    const card=document.createElement('section')
    card.dataset.reviewId=a.id
    card.className='suggestion'+(open?' current':'')
    const conflict=a.status==='pending'&&a.anchorStatus==='orphaned'
    card.innerHTML='<div class="review-line"></div><div class="reason"></div>'
    const top=card.firstChild
    if(a.status==='pending'){
      const check=document.createElement('input');check.type='checkbox';check.checked=this.selected.has(a.id)
      check.onchange=()=>{if(check.checked)this.selected.add(a.id);else this.selected.delete(a.id);this.draw()}
      top.append(check)
    }
    add(top,(labels[a.action]||'替换')+' · L'+a.anchor.startLine,()=>this.choose(a),'jump').title='定位到正文和源码'
    if(a===held){
      const status=document.createElement('strong')
      status.textContent=tabs[a.status]
      status.className='result-status '+a.status
      top.append(status)
    }
    const source=document.createElement('small')
    source.className='suggestion-origin'
    const page=a.pdf?.page||a.body.match(/^PDF 第 (\d+) 页/)?.[1]
    source.textContent=(a.origin==='PDF'?'PDF 批注'+(page?' · 第 '+page+' 页':''):'AI 审读')+' · '+a.file
    const reason=card.querySelector('.reason')
    card.insertBefore(source,reason)
    reason.innerHTML=this.reasonHtml(a)
    if(this.tab!=='pending'){
      const round=document.createElement('span')
      round.className='round-number'
      round.textContent='第 '+a.roundNumber+' 轮'
      top.append(round)
    }
    card.onclick=e=>{
      if(e.target.closest('button,input,summary,a,textarea'))return
      const selection=window.getSelection()
      if(!selection.isCollapsed&&card.contains(selection.anchorNode))return
      this.choose(a)
    }
    if(conflict)add(top,'原文已变化',()=>this.edit(a,true),'warning')
    if(open){
      const showRaw=this.rawCards.has(a.id)
      const isRej=a.status==='rejected'

      // Compact snippet toolbar (KaTeX / Source switch + 1-click Before/After Compare)
      const snipBar=document.createElement('div')
      snipBar.className='snip-toolbar'
      const modeBtn=document.createElement('button')
      modeBtn.type='button'
      modeBtn.className='snip-tool-btn'
      modeBtn.textContent=showRaw?'切公式预览':'查看源码'
      modeBtn.title=showRaw?'切换回 KaTeX 公式渲染':'切换为原始 LaTeX 代码'
      modeBtn.onclick=()=>{
        if(this.rawCards.has(a.id))this.rawCards.delete(a.id)
        else this.rawCards.add(a.id)
        card.replaceWith(this.buildCard(a,true,held,pending))
      }
      const cmpBtn=document.createElement('button')
      cmpBtn.type='button'
      cmpBtn.className='snip-tool-btn cmp-trigger'
      cmpBtn.textContent='对比前后'
      cmpBtn.title='弹窗左右对比修改前与修改后（带上下文）'
      cmpBtn.onclick=()=>this.compare(a)
      snipBar.append(modeBtn,cmpBtn)
      card.append(snipBar)

      const renderBox=(label,text,cls)=>{
        const t=document.createElement('details');t.open=true;t.className='snip-details'
        const sum=document.createElement('summary')
        sum.textContent=label
        t.append(sum)
        if(showRaw){
          const pre=document.createElement('pre')
          pre.className='snip-raw '+cls
          pre.textContent=text
          pre.ondblclick=()=>this.compare(a)
          t.append(pre)
        }else{
          const box=document.createElement('div')
          box.className='snip-katex '+cls
          box.innerHTML=renderLatexSnippet(text,this.macros)
          box.ondblclick=()=>this.compare(a)
          t.append(box)
        }
        card.append(t)
      }

      renderBox(isRej?'修改前（已保留）':'修改前',a.quote,isRej?'rej-kept':'removed')
      if(a.action!=='delete'){
        const newLbl=isRej?'修改后（已拒绝）':a.action==='replace'?'修改后':'新增内容'
        renderBox(newLbl,a.applied??a.suggest,isRej?'rej-discarded':'added')
      }

      if(a.status==='pending'){
        const bar=document.createElement('div');bar.className='decision';card.append(bar)
        if(conflict)add(bar,'重新定位',()=>this.edit(a,true))
        else add(bar,'采纳',()=>this.decide('accept',[a.id]),'primary')
        add(bar,'拒绝',()=>this.decide('reject',[a.id]))
        if(!conflict&&a.action!=='delete')add(bar,'编辑后采纳',()=>this.edit(a))
      }else if(a===held){
        const bar=document.createElement('div')
        bar.className='review-result'
        card.append(bar)
        this.resultActions(bar,add,pending||this.data.items.filter(x=>x.status==='pending'))
      }else{
        const bar=document.createElement('div')
        bar.className='review-result'
        card.append(bar)
        const accepted=a.status==='accepted'
        const undo=add(bar,accepted?'撤销采纳':'撤销拒绝',()=>this.reopen(a),'reopen')
        undo.title=accepted?'仅还原这一处修改，并退回待处理':'退回待处理，保留当前正文'
        if(accepted&&a.anchorStatus!=='valid'){
          undo.disabled=true
          const hint=document.createElement('small')
          hint.textContent='无法唯一核对修改处，请在版本历史中对照。'
          bar.append(hint)
        }
      }
    }
    return card
  }
  draw(resetScroll=false){
    const h=this.host,{items}=this.data,rows=this.rows(),pending=items.filter(a=>a.status==='pending')
    const held=rows.find(a=>a.id===this.held?.id)
    this.drawnData=this.data
    this.paintResult()
    const old=resetScroll?0:h.querySelector('.suggestions')?.scrollTop||0
    const n=this.selected.size
    h.innerHTML='<div class="review-head"><div class="review-line"><strong>审阅</strong><button class="more" title="审阅记录">•••</button></div><div class="review-tabs"></div><div class="bulk"></div></div><div class="suggestions"></div>'
    const more=h.querySelector('.more')
    more.onclick=()=>this.more()
    if(this.tab!=='pending'){
      const order=document.createElement('select')
      order.className='review-order'
      order.setAttribute('aria-label','建议排序')
      order.add(new Option('轮次倒序','round'))
      order.add(new Option('正文顺序','source'))
      order.value=this.order
      order.onchange=()=>{
        this.order=order.value
        localStorage.setItem('review-order',this.order)
        this.active=this.rows()[0]?.id
        this.draw(true)
      }
      more.before(order)
    }
    const add=(parent,label,fn,cls='')=>{
      const b=document.createElement('button');b.textContent=label;b.className=cls;b.onclick=fn;parent.append(b);return b
    }
    for(const [t,label] of Object.entries(tabs))add(h.querySelector('.review-tabs'),label+(items.some(a=>a.status===t)?' '+items.filter(a=>a.status===t).length:''),()=>{this.held=null;this.tab=t;this.selected.clear();this.active=this.rows()[0]?.id;this.draw(true)},this.tab===t?'chosen':'')
    const bulk=h.querySelector('.bulk')
    const result=this.tab==='pending'&&this.held
    if(!result&&this.tab==='pending'&&pending.length){
      if(n){
        add(bulk,'取消选择 '+n,()=>{this.selected.clear();this.draw()})
        add(bulk,'采纳所选',()=>this.confirmBatch('accept',[...this.selected]),'primary')
        add(bulk,'拒绝所选',()=>this.confirmBatch('reject',[...this.selected]))
      }else{
        add(bulk,'全选',()=>{this.selected=new Set(pending.map(a=>a.id));this.draw()})
        add(bulk,'全部采纳',()=>this.confirmBatch('accept',pending.map(a=>a.id)),'subtle')
      }
    }
    const list=h.querySelector('.suggestions')
    if(result&&!result.id){
      list.innerHTML='<div class="review-empty"><strong>'+tabs[result.status]+' '+result.count+' 条建议</strong><p>'+(pending.length?'还有 '+pending.length+' 条待处理':'已保存项目版本')+'</p><div class="review-result"></div></div>'
      this.resultActions(list.querySelector('.review-result'),add,pending)
    }else if(!rows.length){
      list.innerHTML='<div class="review-empty"><strong>'+(items.length?(this.tab==='pending'?'已全部处理':'暂无记录'):'暂无建议')+'</strong><p>复制指令交给 AI，建议会自动出现在这里。</p></div>'
      add(list.firstChild,'AI 审读',()=>this.guide(),'primary')
    }
    const frag=document.createDocumentFragment()
    for(const a of rows){
      frag.append(this.buildCard(a,a.id===this.active,held,pending))
    }
    list.append(frag)
    list.scrollTop=result&&!result.id?0:old
    const actions=list.querySelector('.suggestion.current .review-result')
    if(actions){
      const area=list.getBoundingClientRect(),buttons=actions.getBoundingClientRect()
      if(buttons.bottom>area.bottom-12)list.scrollTop+=buttons.bottom-area.bottom+12
      else if(buttons.top<area.top+8)list.scrollTop+=buttons.top-area.top-8
    }
  }
  more(){
    const d=popup('<header><h2>审阅记录</h2><button data-close>×</button></header><p>Alt + Enter 采纳，Alt + Backspace 拒绝，Alt + ↑ / ↓ 切换。</p><footer><button class="old">旧版批注</button><button class="copy">复制项目审阅记录</button></footer>')
    d.querySelector('.old').onclick=async()=>{
      const {notes}=await api.work({action:'legacyNotes',file:this.file})
      const p=d.querySelector('p')
      p.style.whiteSpace='pre-wrap';p.textContent=notes.map(a=>(a.anchor?.exactTeX||'')+'\n'+a.body+'\n'+(a.suggestedTeX||'')).join('\n\n')||'没有旧版批注'
    }
    d.querySelector('.copy').onclick=async()=>{
      await navigator.clipboard.writeText(this.data.items.map(a=>[a.file,tabs[a.status],a.body,a.quote,a.applied??a.suggest].join('\n')).join('\n\n'))
      d.close();this.cb.toast('已复制审阅记录')
    }
  }
}
