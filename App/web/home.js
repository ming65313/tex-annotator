const $ = (s) => document.querySelector(s);
const send = (v) => chrome.webview.postMessage(v);

const THEME_NAMES = {
  paper: '琥珀琉璃',
  light: '冰川浅色',
  sage: '森氧青岚',
  dark: '深空夜幕',
  twilight: '紫霞星云',
};

function applyDesktopTheme(theme) {
  const next = Object.prototype.hasOwnProperty.call(THEME_NAMES, theme) ? theme : 'paper';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('tex_ann_theme', next);
  const nameEl = $('#dock-theme-name');
  if (nameEl) nameEl.textContent = THEME_NAMES[next];
  document.querySelectorAll('[data-set-theme]').forEach((btn) => {
    const active = btn.dataset.setTheme === next;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', String(active));
  });
  window.refreshLiquidSegmented?.(true);
}
window.applyDesktopTheme = applyDesktopTheme;
applyDesktopTheme(window.desktopTheme || localStorage.getItem('tex_ann_theme') || 'paper');

document.querySelectorAll('[data-set-theme]').forEach((btn) => {
  btn.onclick = () => {
    const value = btn.dataset.setTheme;
    applyDesktopTheme(value);
    send({ action: 'theme', value });
  };
});

let projects = [],
  filter = 'all',
  editing,
  kind,
  busy = false;
let archiveBusy = false;
window.updateIdle = () => !busy && !archiveBusy;
const dialog = $('dialog');

const archiveDialog = $('#archive-confirm');
const archiveCancel = $('#archive-cancel');
const archiveAccept = $('#archive-accept');
archiveCancel.onclick = () => archiveDialog.close();
archiveDialog.oncancel = e => { if (archiveBusy) e.preventDefault(); };

function archiveFinished() {
  archiveBusy = false;
  archiveAccept.disabled = archiveCancel.disabled = false;
  if (archiveDialog.open) archiveDialog.close();
}

function archiveAction(project, action) {
  if (archiveBusy || archiveDialog.open) return;
  const purge = action === 'purge';
  const restore = action === 'restoreTrash';
  $('#archive-title').textContent = purge ? '永久删除此项目？' : restore ? '还原到已归档？' : '移到回收站？';
  $('#archive-name').textContent = project.name;
  $('#archive-detail').textContent = purge
    ? '将永久删除项目库中的整个项目文件夹、批注和版本历史，无法撤销。导入前的原始文件不受影响。'
    : restore
    ? '项目文件、批注和版本历史将恢复到原位置。你可以在“已归档”中找到它。'
    : '项目文件、批注和版本历史将一起移入本应用的回收站，可随时还原。';
  if (project.missing) $('#archive-detail').textContent += ' 当前主文件缺失，其余文件和历史仍会一并处理。';
  archiveAccept.textContent = purge ? '永久删除' : restore ? '确认还原' : '移到回收站';
  archiveAccept.classList.toggle('danger', !restore);
  archiveAccept.onclick = () => {
    if (archiveBusy) return;
    archiveBusy = true;
    archiveAccept.disabled = archiveCancel.disabled = true;
    archiveAccept.textContent = '处理中…';
    send({ action, id: project.id, name: project.name, confirm: purge ? project.id : '' });
  };
  archiveDialog.showModal();
  archiveCancel.focus();
}

function render() {
  const q = $('#search').value.trim().toLowerCase();
  let rows = projects.filter(
    (p) =>
      (p.trashed ? filter === 'trash' : filter === (p.archived ? 'archive' : 'all')) &&
      (p.name + ' ' + p.main).toLowerCase().includes(q)
  );
  rows.sort(
    (a, b) =>
      (filter === 'all' ? Number(!!b.pinned) - Number(!!a.pinned) : 0) ||
      a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
  );
  $('#heading').textContent = {all:'全部项目', archive:'已归档', trash:'回收站'}[filter];
  const deleted = projects.filter(p => p.trashed).length;
  $('#trash-count').textContent = deleted;
  $('#trash-count').hidden = !deleted;

  const statsBar = $('#stats-bar');
  if (statsBar) {
    statsBar.replaceChildren();
    const pill = document.createElement('span');
    pill.className = 'stat-pill';
    pill.textContent = `共 ${rows.length} 项`;
    statsBar.append(pill);
  }

  $('#list').replaceChildren();
  if (!rows.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = q
      ? '没有匹配的项目'
      : filter === 'all'
      ? '还没有项目。请从左侧新建或导入项目。'
      : filter === 'trash' ? '回收站为空' : '这里暂时没有项目';
    $('#list').append(empty);
  }
  rows.forEach((p, idx) => {
    const row = document.createElement('div');
    row.className = 'row' + (p.pinned ? ' is-pinned' : '');
    row.style.setProperty('--row-idx', String(idx));
    row.innerHTML =
      '<button class="open"><b>TeX</b><strong></strong><small></small></button><span class="count"></span><time></time><div class="tools"><button class="pin"></button><button class="rename">改名</button><button class="archive"></button></div>';
    const find = (s) => row.querySelector(s);
    find('strong').textContent = p.name;
    find('small').textContent = (p.missing ? '主文件缺失 · ' : '') + p.main + (p.imported ? '  ·  导入项目' : '');

    const countEl = find('.count');
    countEl.textContent = p.warning ? '请检查批注' : p.pending ? `${p.pending} 待审` : '—';
    countEl.classList.toggle('has-warning', !!p.warning);
    countEl.classList.toggle('has-pending', !p.warning && !!p.pending);

    find('time').textContent = p.time
      ? new Date(p.time * 1000).toLocaleString('zh-CN', {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '—';
    find('.pin').hidden = filter !== 'all';
    find('.pin').setAttribute('aria-pressed', String(!!p.pinned));
    find('.pin').textContent = p.pinned ? '★' : '☆';
    find('.pin').title = p.pinned ? '取消置顶' : '置顶';
    find('.archive').textContent = p.archived ? '还原' : '归档';
    for (const action of ['open', 'pin', 'archive']) {
      find('.' + action).onclick = () => send({ action, id: p.id });
    }
    find('.rename').onclick = () => show('rename', p.name, p.id);
    if (p.invalid) find('.tools').hidden = true;
    if (p.invalid || p.missing || p.trashed) {
      find('.open').disabled = true;
      find('.open').onclick = null;
    }
    if (p.trashed) {
      find('.rename').remove();
      find('.archive').textContent = '还原';
      find('.archive').onclick = () => archiveAction(p, 'restoreTrash');
    }
    if (p.archived || p.trashed) {
      const remove = document.createElement('button');
      remove.className = 'remove-project';
      remove.textContent = p.trashed ? '永久删除' : '删除';
      remove.setAttribute('aria-label', remove.textContent + '「' + p.name + '」');
      remove.onclick = () => archiveAction(p, p.trashed ? 'purge' : 'trash');
      find('.tools').append(remove);
    }
    $('#list').append(row);
  });
}

function show(type, name = '', id = '', file = '') {
  $('#limited').hidden = type !== 'import';
  $('#single').checked = false;
  kind = type;
  $('#templates').hidden = type !== 'blank';
  $('#builder').hidden = true;
  editing = id;
  $('dialog h2').textContent = { rename: '重命名项目', import: '导入项目', blank: '新建项目' }[type];
  $('dialog p').textContent = file;
  $('#title').value = name;
  $('article').textContent =
    type === 'import'
      ? '默认复制项目源码、参考文献、图片和 PDF。整目录导入自包含项目的主文件时，会一并复制批注和历史。仅导入主文件时不复制项目历史。原目录保持不变。'
      : type === 'blank'
      ? '模板用于生成 main.tex。自定义模板可直接编辑或读取单个 UTF-8 的 .tex 文件，保存后可重复使用。'
      : '只更改项目库中的名称。';
  $('.primary').textContent =
    type === 'rename' ? '保存' : type === 'import' ? '导入并打开' : '创建并打开';
  dialog.showModal();
  $('#title').select();
}

function unlock() {
  busy = false;
  $('.primary').disabled = false;
  $('#cancel').disabled = false;
  $('.primary').textContent = '确认';
}

function finish() {
  if (busy && !editing) $('[data-filter=all]').click();
  unlock();
  dialog.close();
}

dialog.oncancel = (e) => {
  if (busy) e.preventDefault();
};
$('#cancel').onclick = finish;
$('form').onsubmit = (e) => {
  e.preventDefault();
  const name = $('#title').value.trim();
  if (!name || busy) return;
  const template = kind === 'blank' ? templateSource() : '';
  if (kind === 'blank' && !template) return;
  busy = true;
  $('.primary').disabled = $('#cancel').disabled = true;
  $('.primary').textContent = '处理中…';
  send({
    action: editing ? 'rename' : 'create',
    kind,
    name,
    template,
    id: editing,
    scope: $('#single').checked ? 'single' : 'folder',
  });
};

$('#libraryFolder').onclick = () => send({ action: 'libraryFolder' });
$('#create').onclick = () => show('blank');
$('#pick').onclick = () => send({ action: 'pick' });
$('#search').oninput = render;

// Quick keyboard search shortcut (/ or Ctrl+F)
window.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  const active = document.activeElement;
  const typing = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA');
  if ((e.key === '/' && !typing && !e.ctrlKey && !e.altKey) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f')) {
    e.preventDefault();
    $('#search').focus();
    $('#search').select();
  } else if (e.key === 'Escape' && active === $('#search') && $('#search').value) {
    $('#search').value = '';
    render();
  }
});

document.querySelectorAll('nav button').forEach(
  (b) =>
    (b.onclick = () => {
      $('nav .active').classList.remove('active');
      b.classList.add('active');
      $('#search').value = '';
      filter = b.dataset.filter;
      render();
    })
);

chrome.webview.addEventListener('message', ({ data }) => {
  if (Array.isArray(data)) {
    projects = data;
    render();
  } else {
    show('import', data.name, '', data.file);
  }
});
