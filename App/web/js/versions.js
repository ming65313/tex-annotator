import {api} from './api.js'
import {popup} from './review.js'
import {escapeHtml as esc,parseLatexDocument} from './tex-parser.js'

function parsed(text,context){
  const div=document.createElement('article')
  div.className='reader-paper history-paper'
  div.innerHTML=parseLatexDocument(text,context).html
  div.querySelectorAll('.block-gutter-actions,button').forEach(n=>n.remove())
  div.querySelectorAll('[id]').forEach(n=>n.removeAttribute('id'))
  return div
}
function renderDiff(data){
  const [old,now]=[data.left,data.right].map((t,i)=>parsed(t,data.contexts[i]))
  const norm=n=>n.innerHTML.replace(/data-(block-id|line-start|line-end)="[^"]*"/g,'').trim()
  const a=Array.from(old.children),b=Array.from(now.children)
  const x=a.map(norm),y=b.map(norm)
  const out=document.createElement('article')
  out.className='reader-paper history-paper'
  let i=0,j=0
  const push=(node,cls)=>{
    if(cls){node.classList.add(cls,'change');node.title=cls==='removed'?'原版本内容':'对照版本内容'}
    out.append(node)
  }
  while(i<a.length||j<b.length){
    if(i<a.length&&j<b.length&&x[i]===y[j]){push(b[j++]);i++;continue}
    const ai=j<b.length?x.indexOf(y[j],i):-1
    const bj=i<a.length?y.indexOf(x[i],j):-1
    if(ai>=0&&(bj<0||ai-i<=bj-j)){while(i<ai)push(a[i++],'removed')}
    else if(bj>=0){while(j<bj)push(b[j++],'added')}
    else{if(i<a.length)push(a[i++],'removed');if(j<b.length)push(b[j++],'added')}
  }
  return out
}
export async function versions(file,run,toast){
  const d=popup('<header><h2>版本历史</h2><button class="primary save">＋ 保存版本</button><button data-close>×</button></header><div class="version-body"><aside></aside><main><div class="version-bar"><select class="baseline" title="查看版本"></select> 对比 <select class="target" title="对照版本"></select><select class="files"></select></div><div class="version-bar modes"><button data-mode="source">源码对比</button><button data-mode="preview">版本预览</button><button data-mode="render">正文差异</button><button class="prev" title="上一处差异">↑</button><button class="next" title="下一处差异">↓</button></div><div class="summary"></div><div class="version-view"></div><footer><button class="drop warning" hidden>删除版本</button><button class="fork">另存为新项目</button><button class="primary restore">恢复整个项目</button></footer></main></div>','versions')
  const $=s=>d.querySelector(s),view=$('.version-view'),left=$('.baseline'),right=$('.target'),files=$('.files')
  let mode='source',data,cursor=-1,seq=0
  const work=(action,opts={})=>api.work({action,file,...opts})
  const label=v=>(v.number?'V'+v.number+' · ':'')+v.name
  function display(){
    if(!data)return
    cursor=-1
    view.replaceChildren()
    view.scrollTop=0
    const {lines,changed,reviewChanged}=data
    const plus=lines.filter(l=>l[0]!=='equal'&&l[3]).length,minus=lines.filter(l=>l[0]!=='equal'&&l[1]).length
    $('.summary').textContent=changed.length+' 个文件有变化'+(reviewChanged?' · 审阅记录已变化':'')+'　当前文件  +'+plus+' / −'+minus+' 行'+(mode==='render'?'　红色为原段落，绿色为对照段落':'')
    d.querySelectorAll('[data-mode]').forEach(b=>b.classList.toggle('chosen',b.dataset.mode===mode))
    if(data.left===null||data.right===null){view.textContent='二进制附件仅显示文件变更状态。';return}
    if(mode==='source'){
      const grid=document.createElement('div')
      grid.className='code-grid'
      grid.innerHTML=lines.map(([tag,i,x,j,y],k)=>{
        const delta=tag!=='equal'
        const changed=delta&&(!k||lines[k-1][0]==='equal')
        return '<div class="code-row '+(changed?'change':'')+'"><pre class="'+(delta&&i?'removed':'')+'"><b>'+(i||'')+'</b>'+esc(x)+'</pre><pre class="'+(delta&&j?'added':'')+'"><b>'+(j||'')+'</b>'+esc(y)+'</pre></div>'
      }).join('')
      view.append(grid)
    }else if(!data.file.toLowerCase().endsWith('.tex')){
      const pre=document.createElement('pre');pre.textContent=data.left;view.append(pre)
    }else if(mode==='preview')view.append(parsed(data.left,data.contexts[0]))
    else view.append(renderDiff(data))
  }
  async function compare(rel){
    const token=++seq
    view.textContent='正在读取版本…'
    $('.drop').hidden=!left.selectedOptions[0]?.dataset.removable
    $('.restore').disabled=$('.fork').disabled=true
    $('aside').querySelectorAll('[data-id]').forEach(b=>b.classList.toggle('chosen',b.dataset.id===left.value))
    try{
      const res=await work('compare',{left:left.value,right:right.value,file:rel||''})
      if(token!==seq)return
      data=res
      files.replaceChildren(...data.files.map(f=>new Option((data.changed.includes(f)?'● ':'')+f,f,false,f===data.file)))
      display()
      $('.restore').disabled=left.value==='now'
      $('.fork').disabled=false
    }catch(e){view.textContent=e.message}
  }
  async function list(){
    const {versions,auto,pdfs=[],warning}=await work('history')
    if(warning)toast(warning,'error')
    $('aside').replaceChildren()
    const current={id:'now',name:'当前项目'}
    for(const sel of [left,right]){
      sel.replaceChildren(...[current,...versions,...auto].map(v=>{
        const opt=new Option(label(v)+(v.time&&!v.number?' · '+new Date(v.time*1000).toLocaleString('zh-CN'):''),v.id)
        if(v.number>1)opt.dataset.removable='yes'
        return opt
      }))
    }
    const entry=(v,parent)=>{
      const btn=document.createElement('button')
      btn.dataset.id=v.id
      btn.textContent=label(v)
      if(v.time){
        const date=document.createElement('small')
        date.textContent=new Date(v.time*1000).toLocaleString('zh-CN')
        btn.append(date)
      }
      btn.onclick=()=>{left.value=v.id;if(left.value===right.value)right.value=v.id==='now'?versions[0].id:'now';compare()}
      parent.append(btn)
    }
    entry(current,$('aside'))
    for(const v of [...versions,...pdfs].sort((a,b)=>b.time-a.time)){
      if(!v.pdf){entry(v,$('aside'));continue}
      const b=document.createElement('button')
      b.className='history-pdf'
      b.textContent='打开 PDF ↗ · '+v.entry
      const detail=document.createElement('small')
      detail.textContent=new Date(v.time*1000).toLocaleString('zh-CN')+' · '+v.notes+' 条批注'
      b.append(detail)
      b.onclick=async()=>{
        try{await work('openPdfVersion',{pdf:v.pdf});d.close()}
        catch(err){toast(err.message,'error')}
      }
      $('aside').append(b)
    }
    const group=name=>{
      const det=document.createElement('details'),s=document.createElement('summary')
      s.textContent=name;det.append(s);$('aside').append(det);return det
    }
    const backups=group('自动备份 · '+auto.length)
    auto.forEach(v=>entry(v,backups))
    left.value=versions[0].id;right.value='now'
    await compare(file)
  }
  left.onchange=right.onchange=()=>compare()
  files.onchange=()=>compare(files.value)
  d.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{mode=b.dataset.mode;display()})
  function jump(step){
    const nodes=view.querySelectorAll('.change')
    if(!nodes.length)return
    cursor=cursor<0?(step>0?0:nodes.length-1):(cursor+step+nodes.length)%nodes.length
    nodes[cursor].scrollIntoView({block:'center'})
  }
  $('.prev').onclick=()=>jump(-1);$('.next').onclick=()=>jump(1)
  $('.drop').onclick=async()=>{
    if(confirm('从时间线删除这个正式版本？当前工作文件保持不变。')&&await run('dropVersion',{version:left.value}))await list()
  }
  $('.save').onclick=async()=>{
    const name=prompt('版本名称','手动保存')
    if(name?.trim()&&await run('version',{name:name.trim()}))await list()
  }
  $('.restore').onclick=async()=>{
    const id=left.value
    const preview=await work('compare',{left:id,right:'now',file})
    const msg='恢复到「'+left.selectedOptions[0].textContent+'」？\n将恢复整个项目和审阅进度，当前版本会先保留。目标版本以外的项目文件会从工作目录移出。\n变更文件 '+preview.changed.length+' 个\n'+preview.changed.slice(0,10).join('\n')
    if(confirm(msg)&&await run('restore',{version:id,expected:preview.fingerprint})){d.close();toast('项目和审阅进度已恢复')}
  }
  $('.fork').onclick=async()=>{
    const name=prompt('新项目名称',left.selectedOptions[0].textContent+' 新项目')
    if(name?.trim()&&await run('fork',{version:left.value,name:name.trim()})){d.close();toast('已另存为新项目，请在项目库打开');chrome.webview.postMessage('home')}
  }
  try{await list()}catch(e){view.textContent=e.message}
}
