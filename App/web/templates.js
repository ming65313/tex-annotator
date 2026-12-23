// One complete UTF-8 main.tex per preset. Personal presets stay in the library profile.
const presets = new Map()
for(const zh of [false,true]){
  const lang=zh?'中文':'英文', title=zh?'文档标题':'Document Title', author=zh?'作者':'Author'
  const head=(cls,opts)=>{
    const doc=zh?({article:'ctexart',book:'ctexbook',beamer:'beamer'})[cls]:cls
    return (zh?'% !TeX program = xelatex\n':'')+'\\documentclass['+opts+']{'+doc+'}\n'+(zh&&cls==='beamer'?'\\usepackage[UTF8]{ctex}\n':'')
  }
  const meta='\\title{'+title+'}\n\\author{'+author+'}\n\\date{\\today}\n'
  for(const book of [false,true]){
    presets.set(lang+(book?'书籍':'论文'),head(book?'book':'article','12pt,a4paper')+String.raw`\usepackage{amsmath,amssymb,amsthm}
`+meta+String.raw`
\begin{document}
\maketitle
`+(book?'\\frontmatter\n\\tableofcontents\n\\mainmatter\n\\chapter{'+(zh?'绪论':'Introduction')+'}\n':'\\begin{abstract}\n'+(zh?'摘要内容。':'Abstract goes here.')+'\n\\end{abstract}\n')+
'\\section{'+(book?(zh?'背景':'Background'):(zh?'引言':'Introduction'))+'}\n\n\\end{document}\n')
  }
  presets.set(lang+' Beamer · 16∶9',head('beamer','aspectratio=169')+String.raw`\usetheme{Madrid}
\setbeamertemplate{navigation symbols}{}
`+meta+String.raw`
\begin{document}
\begin{frame}[plain]
  \titlepage
\end{frame}

`+'\\section{'+(zh?'引言':'Introduction')+'}\n\\begin{frame}{'+(zh?'研究问题':'Research question')+'}\n'+
'  \\begin{itemize}\n    \\item '+(zh?'研究背景':'Background')+'\n    \\item<2-> '+(zh?'主要结果':'Main result')+'\n  \\end{itemize}\n\\end{frame}\n\n\\end{document}\n')
}
presets.set('空白文档','\\documentclass{article}\n\n\\begin{document}\n\\null\n\\end{document}\n')
const templateKey='tex.personal.templates.v1'
const personal=new Map(JSON.parse(localStorage.getItem(templateKey)||'[]'))
const preset=document.querySelector('#preset')
function updateTemplates(selected){
  preset.replaceChildren()
  for(const key of [...presets.keys(),...personal.keys()])preset.add(new Option(key,key))
  if(selected)preset.value=selected
  document.querySelector('#builder').hidden=true
}
updateTemplates()
function editTemplate(){
  $('#tplBody').value=personal.get(preset.value)??presets.get(preset.value)
  $('#tplName').value=personal.has(preset.value)?preset.value:''
  $('#tplDelete').hidden=!personal.has(preset.value)
}
function templateSource(){
  const body=$('#builder').hidden?(personal.get(preset.value)??presets.get(preset.value)):$('#tplBody').value
  if(!body.trim()){alert('请填写模板源码');return ''}
  return body
}
preset.onchange=editTemplate
document.querySelector('#custom').onclick=()=>{
  const panel=$('#builder')
  if(panel.hidden)editTemplate()
  panel.hidden=!panel.hidden
}
document.querySelector('#fromFile').onclick=()=>$('#tplFile').click()
document.querySelector('#tplFile').onchange=async e=>{
  const f=e.target.files[0]
  if(!f)return
  e.target.value=''
  if(f.size>500000)return alert('请选择小于 500 KB 的单文件模板')
  $('#tplBody').value=await f.text()
  $('#tplName').value=f.name.replace(/\.tex$/i,'')
}
function persistTemplates(next,selected){
  try{localStorage.setItem(templateKey,JSON.stringify([...next]))}catch{return alert('模板保存失败，请检查可用空间')}
  personal.clear()
  next.forEach((v,k)=>personal.set(k,v))
  updateTemplates(selected)
}
document.querySelector('#tplSave').onclick=()=>{
  const name=$('#tplName').value.trim(),body=templateSource()
  if(!body)return
  if(!name||presets.has(name))return alert('请填写与内置模板不同的名称')
  if(personal.has(name)&&!confirm('覆盖模板“'+name+'”？'))return
  persistTemplates(new Map(personal).set(name,body),name)
}
document.querySelector('#tplDelete').onclick=()=>{
  if(!confirm('删除模板“'+preset.value+'”？已有项目保留。'))return
  const next=new Map(personal);next.delete(preset.value);persistTemplates(next)
}

document.querySelector('#tplName').onkeydown=e=>{
  if(e.key==='Enter'&&!e.isComposing){e.preventDefault();$('#tplSave').click()}
}
