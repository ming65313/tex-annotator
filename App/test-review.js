(async()=>{
 const checks=window.reviewTests=[]
 const $=s=>document.querySelector(s)
 const wait=ms=>new Promise(r=>setTimeout(r,ms))
 const until=async fn=>{for(let i=0;i<75;i++){if(fn())return;await wait(60)}throw Error('timeout '+fn)}
 window.addEventListener('unhandledrejection',e=>checks.push(String(e.reason)))
 window.confirm=()=>true
 window.alert=m=>checks.push('Alert '+m)
 try{
   await until(()=>$('.suggestion'))
   checks.push(['items',document.querySelectorAll('.suggestion').length])
   $('[data-mode="split"].seg-btn').click()
   const divider=$('#pane-divider'),ta=$('.source-textarea'),reader=$('#reader-scroll')
   const initialWidth=reader.clientWidth
   divider.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft'}))
   if(reader.clientWidth>=initialWidth)throw Error('split width')
   divider.dispatchEvent(new MouseEvent('dblclick'))
   await document.fonts.ready;await wait(180)
   const verifyJump=async(what,offset)=>{
     await wait(130)
     const inPane=(pane,node)=>{
       if(!node)return false
       const box=pane.getBoundingClientRect(),r=node.getBoundingClientRect()
       return r.top>=box.top-1&&r.top<box.bottom&&r.left>=box.left-1&&r.left<box.right
     }
     const result=[what,ta.selectionStart===offset,ta.scrollTop>0,reader.scrollTop>0,
       inPane(reader,reader.querySelector('.jump-pulse')),inPane(ta,$('#source-host .jump-pulse'))]
     checks.push(result)
     if(result.includes(false))throw Error(what+': '+ta.selectionStart+' vs '+offset)
   }
   $('[data-nav-tab=outline]').click()
   const measure=async idx=>{
     const btn=document.querySelectorAll('.outline-item')[idx]
     btn.click()
     await wait(350)
     const target=reader.querySelector('[data-block-id="'+btn.dataset.blockId+'"] h2')
     return Math.round(target.getBoundingClientRect().top-reader.getBoundingClientRect().top-reader.clientHeight*.32)
   }
   const first=await measure(2),again=await measure(2)
   checks.push(['heading offset px',first,again])
   if(Math.abs(first)>2||Math.abs(again)>2)throw Error('heading drift')
   const {revealReader,jumpToSpan}=await import('./js/position.js')
   const {parseLatexDocument}=await import('./js/tex-parser.js')
   const parsed=parseLatexDocument(ta.value,{})
   const originalText=ta.value,firstCard=$('.suggestion.current'),paper=$('#reader-content')
   const stable=paper.lastElementChild
   for(const text of [originalText.replace('Non-ASCII','Inserted paragraph.\n\nNon-ASCII'),originalText]){
     ta.value=text
     ta.dispatchEvent(new Event('input'))
     if(text!==originalText && window.updateSafe())throw Error('unsaved update guard')
     await until(()=>paper.textContent.includes('Inserted paragraph.')===(text!==originalText))
     const full=document.createElement('article')
     full.innerHTML=parseLatexDocument(text,{}).html
     if(paper.innerHTML!==full.innerHTML||stable!==paper.lastElementChild||firstCard!==$('.suggestion.current'))throw Error('incremental rendering')
   }
   checks.push('incremental')
   const pos=ta.value.indexOf('\\sum_')
   const equation=reader.querySelector('.tex-math-block .tex-math-display')
   const checkEquation=async how=>{
     await wait(180)
     const rect=equation.getBoundingClientRect(),box=reader.getBoundingClientRect()
     const pulse=reader.querySelector('.jump-pulse')?.getBoundingClientRect()
     const dy=rect.top-box.top
     checks.push([how,Math.round(dy),Math.round(pulse?.top-rect.top)])
     if(!pulse||Math.abs(pulse.top-rect.top)>2||dy<0||dy>box.height*.55)throw Error('formula offset')
   }
   reader.scrollTop=0
   revealReader(reader,parsed,ta.value,pos)
   await checkEquation('source formula')
   reader.scrollTop=0
   jumpToSpan({reader,parsed,text:ta.value,start:pos,end:pos+4,mode:'render'})
   await checkEquation('review formula')
   document.querySelectorAll('.suggestion .jump')[1].click()
   await verifyJump('locate',ta.value.indexOf('Introduction'))
   $('[data-nav-tab=outline]').click()
   document.querySelectorAll('.outline-item')[2].click()
   await verifyJump('outline',ta.value.indexOf('\\section{Last}'))
   $('.suggestion.current .reason').click()
   await verifyJump('card',ta.value.indexOf('Introduction'))
   if(reader.querySelector('[data-ann-id],.block-ann-pill'))throw Error('inline review')
   const y=reader.scrollTop,sy=ta.scrollTop
   const original=ta.value
   $('.decision button:nth-child(2)').click()
   await until(()=>$('.current .rejected'))
   if(!$('.next')||ta.value!==original||reader.scrollTop!==y||ta.scrollTop!==sy)throw Error('reject with pending')
   $('.undo-result').click()
   await until(()=>$('.decision .primary'))
   checks.push('reject-with-pending')
   $('.decision button:last-child').click()
   $('.work-dialog textarea').value='Edited'
   $('.work-dialog .primary').click()
   await until(()=>$('.undo-result')&&!$('dialog[open]'))
   if([...(CSS.highlights.get('review-applied')||[])].join('')!=='Edited')throw Error('edited result')
   $('.undo-result').click()
   await until(()=>$('.decision .primary'))
   checks.push('edit-stay')
   $('.decision .primary').click()
   await until(()=>$('.source-textarea').value.includes('Revised'))
   await until(()=>$('.review-result .next'))
   await wait(1650)
   const green=()=>[...(CSS.highlights.get('review-applied')||[])].join('')
   if(green()!=='Revised'||reader.scrollTop!==y||ta.scrollTop!==sy)throw Error('result '+[green(),y,reader.scrollTop,sy,ta.scrollTop])
   checks.push('accept-stay')
   $('#btn-undo').click()
   await until(()=>!$('.source-textarea').value.includes('Revised'))
   checks.push('undo')
   $('#btn-redo').click()
   await until(()=>$('.source-textarea').value.includes('Revised'))
   await until(()=>$('.review-result .next'))
   $('.review-result .next').click()
   if(green())throw Error('stale green')
   await wait(160)
   const ry=reader.scrollTop,rsy=ta.scrollTop
   checks.push('redo-next')
   $('.decision button:nth-child(2)').click()
   await until(()=>$('.current .rejected'))
   await wait(220)
   if(ry!==reader.scrollTop||rsy!==ta.scrollTop||!ta.value.includes('usepackage'))throw Error('reject moved '+[ry,reader.scrollTop,rsy,ta.scrollTop,ta.value.includes('usepackage')])
   checks.push('reject-stay')
   $('.undo-result').click()
   await until(()=>$('.decision'))
   $('#btn-undo').click()
   await until(()=>document.querySelectorAll('.suggestion input').length===2)
   $('.bulk .subtle').click()
   $('.bulk .batch-note ~ .primary').click()
   await until(()=>$('.review-result')&&$('.source-textarea').value.includes('Revised'))
   checks.push('accept-all')
   $('#btn-undo').click()
   await until(()=>document.querySelectorAll('.suggestion input').length===2)
   $('.bulk button').click()
   $('.bulk .primary').click()
   $('.bulk .batch-note ~ .primary').click()
   await until(()=>$('.review-result'))
   checks.push('selected')
   $('#btn-snapshots').click()
   await until(()=>$('.code-row'))
   $('.target').value=$('.target').lastElementChild.value
   $('.target').dispatchEvent(new Event('change'))
   await until(()=>$('.code-row.change'))
   checks.push('source')
   $('.modes [data-mode=preview]').click()
   checks.push(['preview',!!$('.history-paper')])
   $('.modes [data-mode=render]').click()
   checks.push(['render',!!$('.history-paper .change')])
   $('.versions [data-close]').click()
   $('#btn-ai-guide').click()
   checks.push(['guide',!!$('.work-dialog textarea')])
   $('.work-dialog [data-close]').click()
   checks.push('PASS')
 }catch(e){checks.push(String(e),e.stack)}
})()
