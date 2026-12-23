import { Review } from './review.js';
import { versions } from './versions.js';
import {liveResize,flashAccepted,highlightApplied,readerHit,selectSource,revealReader,jumpToSpan,splitControl} from './position.js';
let previewTimer;
/**
 * Main Application Controller for TeX Annotator.
 */

import { api } from './api.js';
import { escapeHtml, expandCachedPending, hydrateMathIn, parseLatexDocument, scheduleMathHydration } from './tex-parser.js';
import { TexSourceEditor } from './editor.js';
import { CompileModal } from './compile-modal.js';
import { FindBar } from './find-bar.js';
let cancelMathHydration = () => {};

const state = {
  workspaceRoot: '',
  appDir: '',
  tree: [],
  currentFile: '',
  fileData: null,
  parsedDoc: null,
  annotations: [],
  viewMode: 'render', // render | source | split
  watchTimer: null,
  lastSha: '',
  lastAnnSha: '',
  navTab: 'files', // files | outline
  theme: localStorage.getItem('tex_ann_theme') || 'paper',
  annPaneHidden: localStorage.getItem('tex_ann_right_hidden') === '1',
  isRestoringHistory: false,
  previewDirty: false,
};

// DOM references
const el = {
  app: document.getElementById('app'),
  navSidebar: document.getElementById('nav-sidebar'),
  navDivider: document.getElementById('nav-divider'),
  navToggleBtn: document.getElementById('btn-toggle-nav'),
  navContent: document.getElementById('nav-content'),
  wsPathLabel: document.getElementById('ws-path-label'),
  wsChangeBtn: document.getElementById('btn-change-ws'),
  fileTitle: document.getElementById('current-file-title'),
  projectBadge: document.getElementById('project-info-badge'),
  viewModeGroup: document.getElementById('view-mode-group'),
  undoBtn: document.getElementById('btn-undo'),
  redoBtn: document.getElementById('btn-redo'),
  findBtn: document.getElementById('btn-find'),
  compileBtn: document.getElementById('btn-compile'),
  snapshotsBtn: document.getElementById('btn-snapshots'),
  snapCountBadge: document.getElementById('snap-count-badge'),
  aiGuideBtn: document.getElementById('btn-ai-guide'),
  toggleAnnBtn: document.getElementById('btn-toggle-ann'),
  annEarBadge: document.getElementById('ann-ear-badge'),
  leftPane: document.getElementById('left-pane'),
  readerScroll: document.getElementById('reader-scroll'),
  readerContent: document.getElementById('reader-content'),
  sourceHost: document.getElementById('source-host'),
  splitHandle: document.getElementById('split-handle'),
  rightPane: document.getElementById('right-pane'),
  refTooltip: document.getElementById('ref-tooltip'),
  modalRoot: document.getElementById('modal-root'),
  toastHost: document.getElementById('toast-host'),
};

function showToast(msg, type = 'info') {
  const node = document.createElement('div');
  node.className = `toast toast-${type}`;
  node.textContent = msg;
  el.toastHost.appendChild(node);
  requestAnimationFrame(() => node.classList.add('show'));
  setTimeout(() => {
    node.classList.remove('show');
    setTimeout(() => node.remove(), 250);
  }, 3000);
}

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('tex_ann_theme', theme);
}
window.applyDesktopTheme=applyTheme;

function applyNavCollapsed(collapsed) {
  const isCollapsed = Boolean(collapsed);
  el.navSidebar.classList.toggle('collapsed', isCollapsed);
  el.navDivider.classList.toggle('is-collapsed', isCollapsed);
  el.navToggleBtn.setAttribute('aria-expanded', String(!isCollapsed));
  el.navToggleBtn.title = isCollapsed ? '展开左侧文件与大纲栏' : '收起左侧文件与大纲栏';
  if (state.viewMode !== 'render') {
    sourceEditor._scheduleGutterRender(60);
  }
}

function applyAnnPaneVisibility(hidden) {
  state.annPaneHidden = Boolean(hidden);
  localStorage.setItem('tex_ann_right_hidden', state.annPaneHidden ? '1' : '0');
  el.rightPane.classList.toggle('is-hidden', state.annPaneHidden);
  el.splitHandle.classList.remove('is-hidden');
  el.splitHandle.classList.toggle('is-collapsed', state.annPaneHidden);
  updateToggleAnnButton();
  if (state.viewMode !== 'render') {
    sourceEditor._scheduleGutterRender();
  }
}

function updateToggleAnnButton() {
  const count = annotationsPanel.data.items.filter(a=>a.status==='pending').length;
  el.toggleAnnBtn.setAttribute('aria-expanded', String(!state.annPaneHidden));
  if (state.annPaneHidden) {
    el.toggleAnnBtn.title = count > 0 ? `展开右侧审阅栏 · ${count} 条待处理 (Alt+A)` : '展开右侧审阅栏 (Alt+A)';
  } else {
    el.toggleAnnBtn.title = '收起右侧审阅栏 (Alt+A)';
  }
  if (el.annEarBadge) {
    if (count > 0) {
      el.annEarBadge.textContent = count > 99 ? '99+' : String(count);
      el.annEarBadge.hidden = false;
    } else {
      el.annEarBadge.hidden = true;
    }
  }
}

function ensureAnnPaneVisible() {
  if (state.annPaneHidden) {
    applyAnnPaneVisibility(false);
  }
}

function scrollPreviewToSourceLine(lineNo) {
  const ln = Number(lineNo) || 1;
  const candidates = [...el.readerContent.querySelectorAll('[data-line-start][data-line-end]')];
  if (!candidates.length) return;

  // Prefer the narrowest (most specific) block/nested-paragraph containing lineNo
  let best = null;
  let bestSpan = Infinity;
  for (const node of candidates) {
    const s = Number(node.dataset.lineStart);
    const e = Number(node.dataset.lineEnd);
    if (ln >= s && ln <= e) {
      const span = e - s;
      if (span <= bestSpan) {
        bestSpan = span;
        best = node;
      }
    }
  }

  // Fallback: closest line start if user double-clicked a blank line or comment
  if (!best) {
    let minDist = Infinity;
    for (const node of candidates) {
      const s = Number(node.dataset.lineStart);
      const dist = Math.abs(s - ln);
      if (dist < minDist) {
        minDist = dist;
        best = node;
      }
    }
  }

  if (best) {
    const topBlock = best.closest?.('.tex-block') || best;
    window.__hydrateBlockMath?.(topBlock);
    best.scrollIntoView({ behavior: 'smooth', block: 'center' });
    best.classList.remove('flash-focus');
    void best.offsetWidth;
    best.classList.add('flash-focus');
    setTimeout(() => best.classList.remove('flash-focus'), 1200);
  }
}

function updateSnapshotBadge(explicitCount = null) {
  const count = explicitCount !== null ? explicitCount : Number(state.fileData?.snapshotCount || 0);
  if (count > 0) {
    el.snapCountBadge.textContent = String(count);
    el.snapCountBadge.hidden = false;
  } else {
    el.snapCountBadge.hidden = true;
  }
}

const sourceEditor = new TexSourceEditor(el.sourceHost, {
  onChange(){
    state.previewDirty=true;
    clearTimeout(previewTimer);
    previewTimer=setTimeout(()=>{
      if(state.fileData && state.previewDirty && state.viewMode==='split')renderDocument();
    },350);
  },
  async onSave(newContent) {
    if (!state.currentFile || !state.fileData) return;


    if(sourceEditor.saving||!sourceEditor.isDirty())return;
    sourceEditor.saving=true;
    sourceEditor._updateDirty();
    try {
      const saved = await api.saveFile(state.currentFile, newContent,state.lastSha);
      state.fileData = saved;
      state.lastSha = saved.sha256;
      state.lastAnnSha = saved.annSha256 || '';
      sourceEditor.markSaved(saved.content);
      await loadAnnotationsForScope();

      if (state.viewMode === 'source') {
        // Preview is hidden in source-only mode: defer re-render until switching back
        state.previewDirty = true;
        annotationsPanel.setData({
          annotations: state.annotations,
          katexMacros: state.parsedDoc?.macroCtx?.katexMacros || {},
          currentFile: state.currentFile,
        });
        updateToggleAnnButton();
      } else {
        const scrollTop = el.readerScroll.scrollTop;
        renderDocument();
        el.readerScroll.scrollTop = scrollTop;
      }
      updateSnapshotBadge();
      showToast('已保存 .tex（旧版已自动备份，可按 Ctrl+Z 撤回）');
    } catch (err) {
      showToast(`保存失败：${err.message}`, 'error');
    } finally {
      sourceEditor.saving=false;
      sourceEditor._updateDirty();
    }
  },
  onDoubleClickLine(lineNo,pos) {
    if (state.viewMode === 'split') {
      if(state.previewDirty)renderDocument();
      if(!revealReader(el.readerScroll,state.parsedDoc,sourceEditor.getContent(),pos))scrollPreviewToSourceLine(lineNo);
    }
  },
});

function clean(){
  if(sourceEditor.isDirty()){showToast('请先按 Ctrl+S 保存编辑内容','error');return false}
  return true
}
async function loadAnnotationsForScope(preloadedReview = null){
  const data=await annotationsPanel.load(state.currentFile, preloadedReview)
  if(!data)return
  state.annotations=data.items.filter(a=>a.file===state.currentFile&&a.status==='pending')
  state.lastAnnSha=data.revision
  el.undoBtn.disabled=!data.undo
  el.redoBtn.disabled=!data.redo
  if(state.fileData)state.fileData.snapshotCount=data.count
  updateSnapshotBadge(data.count)
}
async function refreshReview(){
  await loadAnnotationsForScope()
  refreshHighlightsAndPanel()
  refreshTreeCounts()
}
async function run(action,options={}){
  if(!clean()||state.isRestoringHistory)return
  state.isRestoringHistory=true
  try{
    const result=await api.work({action,file:state.currentFile,...options})
    if(action==='accept'||action==='reject'){
      document.querySelectorAll('.jump-pulse').forEach(mark=>mark.remove())
    }
    if(['reject','new','version','dropVersion','fork','rebind','remove'].includes(action)){
      await refreshReview()
    }else{
      const y=el.readerScroll.scrollTop
      const sy=sourceEditor.textarea.scrollTop,sx=sourceEditor.textarea.scrollLeft
      if(['restore','undo','redo','reopen'].includes(action))await refreshTreeCounts(true)
      const accepted=action==='accept'?new Set(options.ids):null
      const single=accepted?.size===1?annotationsPanel.data.items.find(a=>accepted.has(a.id)):null
      const file=action==='restore'?state.fileData.project.mainFile:single?.file||state.currentFile
      const sameFile=file===state.currentFile
      await openFile(file,{afterAccept:action==='accept'})
      if(sameFile){
        el.readerScroll.scrollTop=y
        sourceEditor.textarea.scrollTop=sy
        sourceEditor.textarea.scrollLeft=sx
      }
      if(accepted&&state.viewMode!=='render'&&file===state.currentFile){
        const changes=annotationsPanel.data.items.filter(a=>
          accepted.has(a.id)&&a.status==='accepted'&&a.file===file&&a.location
        ).map(a=>a.location)
        flashAccepted(sourceEditor,changes,accepted.size>1)
      }
    }
    return result
  }catch(err){if(document.querySelector('dialog[open]'))alert(err.message);else showToast(err.message,'error')}
  finally{state.isRestoringHistory=false}
}
const performUndo=()=>run('undo')
async function performRedo(){
  annotationsPanel.redoing=true
  try{return await run('redo')}finally{annotationsPanel.redoing=false}
}
const annotationsPanel=new Review(el.rightPane,{
  clean,run,toast:showToast,refresh:refreshReview,app:()=>state.appDir.replaceAll('\\','/'),
  path:()=>state.fileData.absPath,
  getViewMode:()=>state.viewMode,
  getCurrentFile:()=>state.currentFile,
  getSource:()=>(sourceEditor.isDirty()?sourceEditor.getContent():state.fileData?.content||''),
  highlight(a){
    if(state.viewMode==='source')return highlightApplied(el.readerContent,null,'',-1,null)
    const pos=a?.location?.pos
    const start=Number.isInteger(pos)?reviewOffset(pos):-1
    highlightApplied(el.readerContent,state.parsedDoc,state.previewText,start,a?.location?.quote)
  },
  async locate(a){
    if(a.file!==state.currentFile){
      if(!clean())return
      await openFile(a.file)
      if(state.currentFile!==a.file)return
      a=annotationsPanel.data.items.find(x=>x.id===a.id)
      if(!a)return
    }
    locateReview(a)
  }
})
const compileModal = new CompileModal(el.modalRoot, {
  onToast: showToast,
  onJumpLine(lineNo) {
    if (state.viewMode === 'render') setViewMode('split');
    sourceEditor.jumpToLine(lineNo);
  },
});

const findBar = new FindBar(document.body, {
  getViewMode: () => state.viewMode,
  getReaderEl: () => el.readerContent,
  getSourceEditor: () => sourceEditor,
  getRawTeX: () => (sourceEditor.isDirty() ? sourceEditor.getContent() : state.fileData?.content || ''),
  scrollPreviewToLine: (lineNo) => scrollPreviewToSourceLine(lineNo),
  onToast: showToast,
  async onApplyReplace(newContent, historyLabel) {
    if (!state.currentFile || !state.fileData) return false;


    try {
      const saved = await api.saveFile(state.currentFile, newContent,state.lastSha);
      state.fileData = saved;
      state.lastSha = saved.sha256;
      state.lastAnnSha = saved.annSha256 || '';
      await loadAnnotationsForScope();

      sourceEditor.setContent(saved.content, state.annotations);
      if (state.viewMode === 'source') {
        state.previewDirty = true;
        annotationsPanel.setData({
          annotations: state.annotations,
          katexMacros: state.parsedDoc?.macroCtx?.katexMacros || {},
          currentFile: state.currentFile,
        });
      } else {
        const scrollTop = el.readerScroll.scrollTop;
        renderDocument();
        el.readerScroll.scrollTop = scrollTop;
      }
      updateSnapshotBadge();
      return true;
    } catch (err) {
      showToast(`替换失败：${err.message}`, 'error');
      return false;
    }
  },
});

function setViewMode(mode) {
  state.viewMode = mode;
  el.leftPane.dataset.mode = mode;
  el.viewModeGroup.querySelectorAll('.seg-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.mode === mode)
  );
  if (mode !== 'source' && state.previewDirty && state.fileData) {
    state.previewDirty = false;
    renderDocument();
  }
  if (mode !== 'render') {
    sourceEditor._scheduleGutterRender();
  }
}

// A newline can renumber every later block. Reuse its DOM only if the generated
// location attributes and gutter labels are the sole differences.
function updateBlockLocation(node, oldHtml, newHtml) {
  const location = /data-block-id="(blk_\d+)" data-line-start="(\d+)" data-line-end="(\d+)"|data-line="(\d+)" title="定位源码 L\4">L\4<\/button>/g;
  const changes = [];
  const next = newHtml.replace(location, (tag, id, start, end, line) => {
    changes.push({id,start,end,line});
    return line ? '<gutter>' : '<position>';
  });
  if (!changes.length || oldHtml.replace(location, (_,id) => id ? '<position>' : '<gutter>') !== next) return false;
  const targets = [node, ...node.querySelectorAll('[data-block-id],button[data-action="jump-source"]')];
  if (targets.length !== changes.length) return false;
  for (let i=0; i<targets.length; i++) {
    const el = targets[i], {id,start,end,line} = changes[i];
    if (line) {
      el.dataset.line = line;
      el.title = '定位源码 L' + line;
      el.textContent = 'L' + line;
    } else {
      el.dataset.blockId = id;
      el.dataset.lineStart = start;
      el.dataset.lineEnd = end;
    }
  }
  return true;
}

// The parser resolves numbering and references for the whole file first.
// Replace only the changed region, keeping identical sections and math DOM intact.
function updateReader(previous, parsed) {
  const reader = el.readerContent;
  const old = previous?.blocks, next = parsed.blocks;
  if (!old || reader.childNodes.length !== old.length || reader.children.length !== old.length) {
    reader.innerHTML = parsed.html;
    return;
  }
  const prevMacros = previous?.macroCtx?.katexMacros;
  const normOld = (i) => {
    const s = old[i];
    return s.includes('katex-pending') ? expandCachedPending(s, prevMacros) : s;
  };
  let start = 0, end = old.length, limit = next.length;
  while (start < end && start < limit && (old[start] === next[start] || normOld(start) === next[start])) start++;
  while (end > start && limit > start) {
    const o = old[end - 1], n = next[limit - 1];
    if (o !== n) {
      const oe = o.includes('katex-pending') ? expandCachedPending(o, prevMacros) : o;
      if (oe !== n && !updateBlockLocation(reader.children[end - 1], oe, n)) break;
    }
    end--;
    limit--;
  }
  if (start === end && start === limit) return;
  const range = document.createRange();
  range.setStart(reader, start);
  range.setEnd(reader, end);
  const content = range.createContextualFragment(next.slice(start, limit).join(''));
  if (content.childNodes.length !== limit - start) {
    reader.innerHTML = parsed.html;
    return;
  }
  range.deleteContents();
  range.insertNode(content);
}

function renderDocument() {
  if (!state.fileData) return;
  clearTimeout(previewTimer);
  const text = sourceEditor.getContent();
  const project = state.fileData.project;
  const previous = state.previewFile === state.currentFile ? state.parsedDoc : null;
  if (previous && text === state.previewText && project === state.previewProject) {
    state.previewDirty = false;
    refreshHighlightsAndPanel();
    return;
  }
  cancelMathHydration();
  const parseOpts = text.length > 20000 ? { eagerMathBudget: previous ? 18 : 70 } : {};
  const parsed = parseLatexDocument(text, project || {}, parseOpts);
  updateReader(previous, parsed);
  state.previewText = text;
  state.previewProject = project;
  state.previewFile = state.currentFile;
  state.parsedDoc = parsed;
  state.previewDirty = false;
  window.__hydrateBlockMath = (block) => hydrateMathIn(block, parsed.macroCtx?.katexMacros);
  cancelMathHydration = scheduleMathHydration(el.readerScroll, el.readerContent, parsed.macroCtx?.katexMacros);
  if (state.navTab === 'outline' &&
      JSON.stringify(previous?.outline) !== JSON.stringify(parsed.outline)) renderNavContent();
  refreshHighlightsAndPanel();
}

function refreshHighlightsOnly() {
  if (!state.parsedDoc) return;
  const fileAnns = state.annotations.filter((a) => a.file === state.currentFile);
  sourceEditor.setAnnotations(fileAnns);
}

function refreshHighlightsAndPanel() {
  refreshHighlightsOnly();
  annotationsPanel.setData({
    annotations: state.annotations,
    katexMacros: state.parsedDoc?.macroCtx?.katexMacros || {},
    currentFile: state.currentFile,
  });
  updateToggleAnnButton();
}

const divider=splitControl(el.leftPane,document.getElementById('pane-divider'))
let navigationEpoch=0
function jump(start,end,outline=null){
  navigationEpoch++
  const text=sourceEditor.getContent()
  const found=jumpToSpan({editor:sourceEditor,reader:el.readerScroll,parsed:state.parsedDoc,
    text,start,end,outline,mode:state.viewMode})
  if(!found){
    if(state.viewMode==='render'){
      setViewMode('split')
      jumpToSpan({editor:sourceEditor,text,start,end,mode:'source'})
    }
    showToast('该位置没有可见的渲染内容，已定位到源码')
  }
}
function currentPreview(){
  if(state.previewDirty||state.previewText!==sourceEditor.getContent()){
    clearTimeout(previewTimer)
    renderDocument()
  }
}
function reviewOffset(offset){
  if(!Number.isInteger(offset)||offset<=0)return 0
  const s=state.previewText||state.fileData.content.replace(/\r\n?/g,'\n')
  let cp=0,u=0
  while(cp<offset&&u<s.length){
    u+=s.codePointAt(u)>65535?2:1
    cp++
  }
  return u
}
function locateReview(a){
  currentPreview()
  const text=state.previewText
  const q=a.location?.quote??(a.status==='accepted'?(a.applied??a.suggest):a.quote)
  const offset=a.location?.pos??a.anchor?.startOffset??a.pos
  let pos=Number.isInteger(offset)?reviewOffset(offset):-1
  if(!q && a.status==='accepted' && a.action==='delete' && pos>=0){
    jump(Math.min(pos,text.length),Math.min(text.length,pos+1))
    showToast('已定位到删除处附近')
    return
  }
  if(!q||pos<0||text.slice(pos,pos+q.length)!==q||sourceEditor.isDirty()){
    const first=q?text.indexOf(q):-1
    if(first>=0&&text.lastIndexOf(q)===first)pos=first
    else{
      const hits=[]
      if(q)for(let i=first;i>=0;i=text.indexOf(q,i+1)){
        if(text.slice(0,i).endsWith(a.left||'')&&text.startsWith(a.right||'',i+q.length))hits.push(i)
      }
      if(hits.length===1)pos=hits[0]
      else{
        const line=a.location?.line||a.anchor?.startLine||a.line||1
        const prior=text.split('\n').slice(0,line-1)
        const at=Math.min(text.length,prior.join('\n').length+(prior.length?1:0))
        const lineEnd=text.indexOf('\n',at)
        jump(at,lineEnd<0?text.length:lineEnd)
        showToast(q?'原文已变化，已定位到原行附近':'原文已删除，已定位到删除处附近')
        return
      }
    }
  }
  jump(pos,pos+q.length)
}
function locateOutline(btn){
  const {blockId,line}=btn.dataset
  const title=btn.querySelector('.outline-title').textContent
  currentPreview()
  const entry=state.parsedDoc.outline.filter(o=>o.title===title)
    .sort((a,b)=>Math.abs(a.line-line)-Math.abs(b.line-line))[0]
  const info=state.parsedDoc.blockMap.get(entry?.id||blockId)
  if(!info)return
  const start=info.startOffset
  const newline=state.previewText.indexOf('\n',start)
  const end=entry?.kind==='theorem'||entry?.kind==='frame'||info.env==='thebibliography'?
    Math.min(info.endOffset,newline<0?info.endOffset:newline):info.endOffset
  el.navContent.querySelectorAll('.outline-item').forEach(item=>item.setAttribute('aria-current',String(item.dataset.blockId===info.id)))
  jump(start,end,info)
}

async function openFile(relPath, { afterAccept = false, preloaded = null } = {}) {
  if (sourceEditor.isDirty()) {
    if (!confirm('当前源码有未保存的修改，确认切换文件并丢弃未保存内容吗？')) return;
  }
  try {
    const data = preloaded || await api.getFile(relPath, true);
    const reviewData = data.reviewData || null;

    state.currentFile = data.path;
    state.fileData = data;
    state.lastSha = data.sha256;
    state.lastAnnSha = data.annSha256 || '';

    el.fileTitle.textContent = data.path;
    el.fileTitle.title = data.absPath;

    const projFiles = data.project?.projectFiles || [];
    const macroCount = (data.project?.macros || []).length;
    el.projectBadge.textContent =
      projFiles.length > 1
        ? `多文件项目 (${projFiles.length} 文件 · ${macroCount} 宏)`
        : `${data.lineCount} 行 · ${macroCount} 自定义宏`;

    await loadAnnotationsForScope(reviewData);
    sourceEditor.setContent(data.content, state.annotations);
    if(afterAccept && state.viewMode==='source' && state.previewFile===data.path && state.navTab!=='outline'){
      clearTimeout(previewTimer);
      state.previewDirty=true;
      refreshHighlightsAndPanel();
    }else renderDocument();
    if (state.navTab === "files" && !afterAccept) renderNavContent();
    refreshTreeCounts();
    updateSnapshotBadge();
    el.readerScroll.scrollTop = 0;

    startWatchingFile();
  } catch (err) {
    showToast(`打开文件失败：${err.message}`, 'error');
  }
}

function startWatchingFile() {
  if (state.watchTimer) clearInterval(state.watchTimer);
  state.watchTimer = setInterval(async () => {
    if (document.hidden || !state.currentFile || state.isRestoringHistory || document.querySelector('dialog[open]')) return;
    try {
      const file = state.currentFile;
      const st = await api.watchFile(file);
      if (state.isRestoringHistory || file !== state.currentFile) return;
      const texChanged = Boolean(st.sha256 && st.sha256 !== state.lastSha);
      const annChanged = (st.annSha256 || '') !== state.lastAnnSha;

      if (texChanged && !sourceEditor.isDirty()) {
        const scrollTop = el.readerScroll.scrollTop;
        const data = await api.getFile(file, true);
        if (state.isRestoringHistory || file !== state.currentFile || sourceEditor.isDirty()) return;
        state.fileData = data;
        state.lastSha = data.sha256;
        state.lastAnnSha = data.annSha256 || '';
        await loadAnnotationsForScope(data.reviewData || null);
        sourceEditor.setContent(data.content, state.annotations);
        renderDocument();
        el.readerScroll.scrollTop = scrollTop;
        showToast('检测到 .tex 被外部修改，已自动刷新并校准审阅');
      } else if (annChanged) {
        state.lastAnnSha = st.annSha256 || '';
        await loadAnnotationsForScope();
        refreshHighlightsAndPanel();
        refreshTreeCounts();
        showToast(`审阅已实时同步（共 ${annotationsPanel.data.items.filter(a=>a.status==="pending").length} 条）`);
      }
    } catch {
      // ignore transient watch errors
    }
  }, 2500);
}

async function refreshTreeCounts(fullReload = false) {
  if (!fullReload && state.currentFile) {
    // Fast O(1) in-place badge update without re-walking the workspace or rebuilding tree DOM
    const cnt = state.annotations.filter((a) => a.file === state.currentFile).length;
    const btn = el.navContent.querySelector(`.tree-file[data-path="${CSS.escape(state.currentFile)}"]`);
    if (btn) {
      let badge = btn.querySelector('.tree-ann-count');
      if (cnt > 0) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'tree-ann-count';
          btn.appendChild(badge);
        }
        badge.textContent = String(cnt);
      } else if (badge) {
        badge.remove();
      }
    }
    return;
  }
  try {
    const res = await api.getTree();
    state.tree = res.tree || [];
    if (state.navTab === 'files') renderNavContent();
  } catch {
    // ignore
  }
}

// Left Navigation (Files & Outline)
function renderNavContent() {
  if (state.navTab === 'files') {
    const main = state.fileData?.project?.mainFile;
    const files = [];
    function collect(nodes) {
      for (const node of nodes) {
        if (node.type === 'dir') collect(node.children);
        else files.push(node);
      }
    }
    collect(state.tree);
    files.sort((a,b) => Number(b.path===main)-Number(a.path===main));
    el.navContent.innerHTML = files.map(n =>
      '<button class="tree-file'+(n.path===state.currentFile?' active':'')+'" data-path="'+escapeHtml(n.path)+'" title="'+escapeHtml(n.path)+'">'+
      '<span class="tree-file-ext ext-tex">'+(n.path===main?'主文件':escapeHtml(n.ext.slice(1)))+'</span>'+
      '<span class="tree-file-name">'+escapeHtml(n.path)+'</span>'+
      (n.annotationCount?'<span class="tree-ann-count">'+n.annotationCount+'</span>':'')+'</button>'
    ).join('');
    el.navContent.querySelectorAll('.tree-file[data-path]').forEach((btn) => {
      btn.addEventListener('click', () => openFile(btn.dataset.path));
    });
  } else {
    const items = state.parsedDoc?.outline || [];
    if (!items.length) {
      el.navContent.innerHTML = '<div class="nav-empty">当前文档暂无章节或定理大纲</div>';
      return;
    }
    el.navContent.innerHTML = `
      <div class="outline-list">
        ${items
          .map(
            (o) => `
            <button class="outline-item level-${o.level} kind-${o.kind}" data-block-id="${escapeHtml(o.id)}" data-line="${o.line}" title="L${o.line}">
              <span class="outline-title">${escapeHtml(o.title)}</span>
              <span class="outline-line">L${o.line}</span>
            </button>
          `
          )
          .join('')}
      </div>
    `;
    el.navContent.querySelectorAll('.outline-item').forEach((btn) => {
      btn.onclick=()=>locateOutline(btn)

    });
  }
}

// Selection Floating Popover inside Reader
el.readerContent.addEventListener('dblclick', (e) => {
  if (state.viewMode !== 'split') return;
  if (e.target.closest('button, a, summary')) return;
  const targetEl = e.target.closest('[data-line-start][data-line-end]');
  if (!targetEl) return;
  const pair=readerHit(e,targetEl,state.parsedDoc,state.previewText);
  window.getSelection()?.removeAllRanges();

  if(!pair){sourceEditor.jumpToLine(targetEl.dataset.lineStart);return;}
  if(state.previewDirty){
    const before=state.previewText, after=sourceEditor.getContent();
    let prefix=0;
    while(prefix<Math.min(before.length,after.length)&&before[prefix]===after[prefix])prefix++;
    if(pair.start>=prefix){
      const diff=after.length-before.length;
      pair.start=Math.max(prefix,pair.start+diff);
      pair.end=Math.max(pair.start+1,pair.end+diff);
    }
    renderDocument();
  }
  selectSource(sourceEditor,pair);
});

el.readerContent.addEventListener('click', (e) => {
  // 3. Block gutter "L123" jump to source
  const jumpSrcBtn = e.target.closest('[data-action="jump-source"]');
  if (jumpSrcBtn) {
    if (state.viewMode === 'render') setViewMode('split');
    sourceEditor.jumpToLine(jumpSrcBtn.dataset.line);
    return;
  }

  // 4. \input{...} open child file
  const inputBtn = e.target.closest('[data-open-input]');
  if (inputBtn) {
    const target = inputBtn.dataset.openInput;
    const baseDir = state.currentFile.includes('/')
      ? state.currentFile.slice(0, state.currentFile.lastIndexOf('/') + 1)
      : '';
    const candidate = target.endsWith('.tex') ? baseDir + target : baseDir + target + '.tex';
    openFile(candidate);
    return;
  }

  // 5. \ref / \eqref click-to-jump
  const refLink = e.target.closest('.tex-ref');
  if (refLink) {
    e.preventDefault();
    const key = refLink.dataset.refKey;
    const entry = state.parsedDoc?.labelMap?.get(key);
    if (entry?.blockId) {
      const target = el.readerContent.querySelector(`[data-block-id="${CSS.escape(entry.blockId)}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('flash-focus');
        setTimeout(() => target.classList.remove('flash-focus'), 1200);
        return;
      }
    }
    if (entry?.file && entry.file !== state.currentFile) {
      openFile(entry.file);
    }
    return;
  }

  // 6. \cite click-to-jump to bibliography item
  const citeLink = e.target.closest('.tex-cite');
  if (citeLink) {
    e.preventDefault();
    const key = citeLink.dataset.citeKey;
    const target = document.getElementById(`bib-${key}`);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('flash-focus');
      setTimeout(() => target.classList.remove('flash-focus'), 1200);
    }
  }
});

// Cross-reference & Citation Hover Tooltip
let tooltipTimer = null;
el.readerContent.addEventListener('mouseover', (e) => {
  const refEl = e.target.closest('.tex-ref, .tex-cite');
  if (!refEl) return;
  clearTimeout(tooltipTimer);

  let title = '';
  let bodyHtml = '';
  if (refEl.classList.contains('tex-ref')) {
    const entry = state.parsedDoc?.labelMap?.get(refEl.dataset.refKey);
    if (!entry) return;
    title = `${entry.title || entry.display} (L${entry.line})`;
    bodyHtml = entry.preview || '';
  } else {
    const entry = state.parsedDoc?.bibMap?.get(refEl.dataset.citeKey);
    if (!entry) return;
    title = `[${entry.label}] ${entry.key}`;
    bodyHtml = entry.html || escapeHtml(entry.text || '');
  }

  el.refTooltip.innerHTML = `<div class="tooltip-title">${escapeHtml(title)}</div><div class="tooltip-body">${bodyHtml}</div>`;
  hydrateMathIn(el.refTooltip, state.parsedDoc?.macroCtx?.katexMacros);
  const r = refEl.getBoundingClientRect();
  el.refTooltip.style.left = `${Math.max(12, Math.min(window.innerWidth - 380, r.left))}px`;
  el.refTooltip.style.top = `${Math.min(window.innerHeight - 160, r.bottom + 8)}px`;
  el.refTooltip.hidden = false;
});

el.readerContent.addEventListener('mouseout', (e) => {
  if (e.target.closest('.tex-ref, .tex-cite')) {
    tooltipTimer = setTimeout(() => {
      el.refTooltip.hidden = true;
    }, 180);
  }
});

// Side panes share the same inexpensive drag preview as the reader/source split.
function sideDivider(handle,pane,left){
  const min=left?148:225,max=left?520:640;
  function set(px){
    pane.style.width=px==null?'':Math.round(Math.min(max,Math.max(min,px)))+'px';
  }
  liveResize(handle,rect=>{
    const center=rect.left+rect.width/2, width=pane.getBoundingClientRect().width;
    return x=>set(width+(left?1:-1)*(x-center));
  });
  handle.ondblclick=e=>{
    if(e.target?.closest?.('.lg-edge-toggle')||handle.classList.contains('is-collapsed'))return;
    set(null);
  };
  handle.onkeydown=e=>{
    if(e.target?.closest?.('.lg-edge-toggle')||handle.classList.contains('is-collapsed'))return;
    if(!['ArrowLeft','ArrowRight','Home','End','Enter'].includes(e.key))return;
    e.preventDefault();
    const delta=(e.key==='ArrowRight'?1:-1)*(left?1:-1)*(e.shiftKey?40:12);
    set(e.key==='Enter'?null:e.key==='Home'?min:e.key==='End'?max:pane.offsetWidth+delta);
  };
  new ResizeObserver(()=>handle.setAttribute('aria-valuenow',pane.offsetWidth)).observe(pane);
  handle.setAttribute('aria-valuemin',min);handle.setAttribute('aria-valuemax',max);
}
sideDivider(document.getElementById('nav-divider'),el.navSidebar,true);
sideDivider(el.splitHandle,el.rightPane,false);

// Divider Edge Collapse Controls
el.navToggleBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  applyNavCollapsed(!el.navSidebar.classList.contains('collapsed'));
});

document.getElementById('nav-tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-nav-tab]');
  if (!btn) return;
  state.navTab = btn.dataset.navTab;
  document.querySelectorAll('#nav-tabs .seg-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.navTab === state.navTab)
  );
  renderNavContent();
});

el.undoBtn.addEventListener('click', () => performUndo());
el.redoBtn.addEventListener('click', () => performRedo());

el.findBtn.addEventListener('click', () => {
  if (!state.currentFile) {
    showToast('请先打开一个 .tex 文件');
    return;
  }
  findBar.open({ autoReadClipboard: true, showReplace: false });
});

el.compileBtn.addEventListener('click', () => {
  if (!state.currentFile || !state.fileData) {
    showToast('请先打开一个 .tex 文件');
    return;
  }
  if (sourceEditor.isDirty()) {
    showToast('提示：源码有未保存修改，编译将针对已保存的磁盘文件');
  }
  compileModal.open({
    currentFile: state.currentFile,
    recommendedRecipe: state.fileData.recommendedRecipe,
    pdfRelPath: state.fileData.pdfRelPath,
  });
});

el.snapshotsBtn.addEventListener('click', () => {
  if (!state.currentFile) {
    showToast('请先打开一个 .tex 文件');
    return;
  }
  if(clean())versions(state.currentFile,run,showToast);
});

// Global Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z shortcut
window.addEventListener('keydown', (e) => {
  if(document.querySelector('dialog[open]'))return;
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const key = e.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;

  const active = document.activeElement;
  const inTextInput =
    active &&
    (active.tagName === 'INPUT' ||
      active.tagName === 'TEXTAREA' ||
      active.isContentEditable);

  if (inTextInput) {
    // Allow native character-level undo while typing inside any input/textarea,
    // EXCEPT when inside the source editor with zero unsaved edits (so Ctrl+Z right after Ctrl+S undoes the save!).
    const isCleanSourceTa =
      active.classList?.contains('source-textarea') && !sourceEditor.isDirty();
    if (!isCleanSourceTa) return;
  }

  if (key === 'z' && !e.shiftKey) {
    if (!el.undoBtn.disabled) {
      e.preventDefault();
      performUndo();
    }
  } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
    if (!el.redoBtn.disabled) {
      e.preventDefault();
      performRedo();
    }
  }
});

el.viewModeGroup.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-mode]');
  if (!btn) return;
  setViewMode(btn.dataset.mode);
});

el.aiGuideBtn.onclick=()=>{ensureAnnPaneVisible();annotationsPanel.guide()};
el.toggleAnnBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  applyAnnPaneVisibility(!state.annPaneHidden);
});

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const k = e.key.toLowerCase();
    if(k==='s'&&!e.shiftKey){
      e.preventDefault();
      if(!e.repeat&&!document.querySelector('dialog[open]'))sourceEditor.saveBtn.click();
      return;
    }
    if (k === 'f' || k === 'h') {
      if (!state.currentFile) return;
      e.preventDefault();
      findBar.open({ autoReadClipboard: true, showReplace: k === 'h' });
      return;
    }
  }
  if (e.key === 'F3' && findBar.isOpen) {
    e.preventDefault();
    if (e.shiftKey) findBar.prev();
    else findBar.next();
    return;
  }
  if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    applyAnnPaneVisibility(!state.annPaneHidden);
  }
});

window.updateIdle = () => window.projectReady && !sourceEditor.isDirty() && !sourceEditor.saving &&
  !state.isRestoringHistory && !annotationsPanel.busy && !document.querySelector('.compile-status-text.is-running');
window.canLeave = () => !sourceEditor.isDirty();
el.wsChangeBtn.onclick = () => chrome.webview.postMessage('folder');

window.saveLayout = () => JSON.stringify({
  font: document.getElementById('paper-font').value, mode: state.viewMode, theme: state.theme, hidden: state.annPaneHidden,
  readerShare:divider.get(),navWidth:el.navSidebar.style.width,width: el.rightPane.style.width, collapsed: el.navSidebar.classList.contains('collapsed'),
  tab: state.navTab, file: state.currentFile, y: el.readerScroll.scrollTop,
  sourceY: document.querySelector('.source-textarea')?.scrollTop || 0
});

// Re-render automatically if KaTeX finishes loading asynchronously from CDN
window.addEventListener('katex-ready', () => {
  if (state.fileData) {
    renderDocument();
  }
});

// Boot
async function boot() {
  applyTheme(window.desktopTheme || state.theme);
  applyAnnPaneVisibility(state.annPaneHidden);
  setViewMode('render');

  // Wait briefly for local/CDN KaTeX to initialize
  for (let i = 0; i < 25 && !window.katex; i++) {
    await new Promise((r) => setTimeout(r, 80));
  }

  try {
    // Single-shot boot IPC payload: config + tree + initial file + review in 1 round-trip!
    const bootRes = await api.boot();
    const cfg = bootRes.config;
    state.workspaceRoot = cfg.workspaceRoot;
    state.appDir = cfg.appDir || '';
    compileModal.setRecipes(cfg.recipes || [], cfg.prefs?.compileRecipe || 'auto');
    el.wsPathLabel.textContent = cfg.project.name;
    el.wsPathLabel.title = cfg.workspaceRoot;

    state.tree = bootRes.tree || [];
    renderNavContent();

    const initialTarget = cfg.defaultFile;
    if (initialTarget) {
      await openFile(initialTarget, { preloaded: bootRes.initialFile || null });
      const layout = window.savedLayout || {};
      if(!window.desktopTheme)applyTheme(layout.theme || state.theme);
      const font = document.getElementById('paper-font');
      font.value = layout.font || '16';
      font.oninput();
      commitFont();
      applyAnnPaneVisibility(!!layout.hidden);
      divider.set(layout.readerShare||50)
      if(layout.navWidth)el.navSidebar.style.width=layout.navWidth;
      if (layout.width) el.rightPane.style.width = layout.width;
      applyNavCollapsed(!!layout.collapsed);
      if(layout.tab==='outline') document.querySelector('[data-nav-tab="outline"]').click();
      setViewMode(layout.mode || 'render');
      await document.fonts.ready;
      if(!navigationEpoch && layout.file === state.currentFile) {
        el.readerScroll.scrollTop = layout.y;
        const source = document.querySelector('.source-textarea');
        if(source) source.scrollTop = layout.sourceY;
      }
      window.projectReady = !!state.fileData;
    }
  } catch (err) {
    showToast(`初始化失败：${err.message}`, 'error');
  }
}

const settings = document.getElementById('settings');
const preferences=document.getElementById('preferences');

document.addEventListener('keydown',event=>{
  if(event.ctrlKey && event.key===',' && !event.altKey && !event.shiftKey){
    event.preventDefault();
    if(!settings.open)preferences.click();
  }
});
preferences.onclick=()=>{
  settings.showModal();
};
const paperFont=document.getElementById('paper-font');
paperFont.oninput=()=>{
  document.getElementById('font-value').textContent=paperFont.value+' px';
  document.getElementById('font-sample').style.fontSize=paperFont.value+'px';
};
function commitFont(){
  const paper=document.getElementById('reader-content'), scroller=el.readerScroll;
  const size=paperFont.value+'px';
  if(paper.style.fontSize===size)return;
  // The modal obscures hit testing. Find the first visible block by its bounds.
  let anchor=null;
  if(scroller.scrollTop>0&&scroller.clientHeight){
    const edge=scroller.getBoundingClientRect().top+12;
    const blocks=paper.children;
    let lo=0,hi=blocks.length;
    while(lo<hi){
      const mid=(lo+hi)>>1;
      if(blocks[mid].getBoundingClientRect().bottom<=edge)lo=mid+1;
      else hi=mid;
    }
    anchor=blocks[lo];
  }
  const top=anchor?.getBoundingClientRect().top;
  paper.style.fontSize=size;
  if(anchor)scroller.scrollTop+=anchor.getBoundingClientRect().top-top;
}
paperFont.onchange=commitFont;
settings.addEventListener('close',commitFont);
boot();

// The companion keeps immutable reading editions. Only relative project paths cross the bridge.
function pdfLink(path,entry,fresh=false,locate=true){
 const line=sourceEditor.locationAt(sourceEditor.textarea.selectionStart).line
 chrome.webview.postMessage('reader:'+JSON.stringify({path,entry,fresh,line:locate?line:0,file:state.currentFile}))
}
compileModal.onCompiled=(res,fresh,send)=>{
 const entry=res.compiledFile
 localStorage.setItem('last-pdf:'+entry,res.pdfRelPath)
 if(state.currentFile===entry)state.fileData.pdfRelPath=res.pdfRelPath
 if(fresh||send){compileModal.close();pdfLink(res.pdfRelPath,entry,fresh,false)}
}
document.getElementById('pdf-link').onclick=()=>{
 if(!state.currentFile||!clean())return
 const entry=state.fileData.project?.mainFile||state.currentFile
 const path=localStorage.getItem('last-pdf:'+entry)||(entry===state.currentFile&&state.fileData.pdfRelPath)||entry.replace(/\.tex$/i,'.pdf')
 pdfLink(path,entry)
}
window.receivePdfLocation=async req=>{
 if(!window.projectReady)return false
 if(state.viewMode!=='source')setViewMode('source')
 if(req.file!==state.currentFile){
  if(!clean())return true
  await openFile(req.file)
 }
 if(state.currentFile!==req.file)return true
 sourceEditor.jumpToLine(Math.max(1,Number(req.line)||1))
 if(req.round){
  applyAnnPaneVisibility(false)
  const [rid,item]=req.round.split('@')
  annotationsPanel.tab='pending';annotationsPanel.held=null;annotationsPanel.selected.clear()
  await refreshReview()
  const target=annotationsPanel.data.items.find(a=>a.batch===rid&&(!item||a.id===item))
  if(target){
   annotationsPanel.tab=target.status
   annotationsPanel.active=null
   annotationsPanel.choose(target)
  }else showToast('该建议已移除','error')
 }
 return true
}
