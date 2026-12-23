(async()=>{
  const results=window.mapResults=[];
  try{
    const ta=document.querySelector('.source-textarea');
    document.querySelector('[data-mode=split]').click();
    document.querySelector('#btn-toggle-nav').click();
    const before=ta.value;
    const body='This is a test. '.repeat(34)+'Alpha and Alpha 后中文测试 \\textbf{special} with $x+\\alpha$ end.';
    ta.value='\\documentclass{article}\n\\begin{document}\n% test\n'+body+'\n\\end{document}';
    ta.dispatchEvent(new Event('input'));
    await new Promise(r=>setTimeout(r,540));
    const {mirror}=await import('./js/position.js');
    const box=(node,i)=>{const r=document.createRange();r.setStart(node,i);r.setEnd(node,i+1);return r.getBoundingClientRect()};
    const click=(el,r)=>el.dispatchEvent(new MouseEvent('dblclick',{clientX:r.left+r.width*.63,clientY:r.top+r.height/2,bubbles:true}));
    for(const [word,n,glyph] of [['Alpha',2,'p'],['中文',1,'文'],['special',3,'c'],['x+',0,'x'],['\\alpha',2,'α']]){
      const pos=ta.value.lastIndexOf(word)+n;
      const scroll=document.querySelector('#reader-scroll');
      const walk=document.createTreeWalker(scroll,NodeFilter.SHOW_TEXT);
      let chosen;
      for(let t;(t=walk.nextNode());){
        if(t.parentElement.closest('.katex-mathml,button'))continue;
        const j=t.data.lastIndexOf(glyph==='α'||glyph==='x'?glyph:word);
        if(j!==-1)chosen=[t,j+(glyph==='α'||glyph==='x'?0:n)];
      }
      if(!chosen){results.push([word,'missing']);continue;}
      const [node,k]=chosen;
      scroll.scrollTop+=box(node,k).top-scroll.getBoundingClientRect().top-100;
      click(node.parentElement,box(node,k));
      const actual=ta.selectionStart;
      const expected=glyph==='α'?pos-2:pos;
      const r=mirror(ta,t=>box(t,pos));
      click(ta,r);
      const h=CSS.highlights.get('tex-position')?.values().next().value;
      results.push([word,actual===expected,h?.startContainer===node&&h?.startOffset===k,actual,expected,h?.toString()]);
    }
    ta.value=before;ta.dispatchEvent(new Event('input'));
  }catch(e){results.push(String(e),e.stack)}
})()
