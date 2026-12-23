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
window.updateIdle = () => !busy;
const dialog = $('dialog');

function render() {
  const q = $('#search').value.trim().toLowerCase();
  let rows = projects.filter(
    (p) =>
      (filter === 'archive' ? p.archived : !p.archived) &&
      (p.name + ' ' + p.main).toLowerCase().includes(q)
  );
  rows.sort(
    (a, b) =>
      (filter === 'all' ? Number(!!b.pinned) - Number(!!a.pinned) : 0) ||
      a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
  );
  $('#heading').textContent = filter === 'all' ? '全部项目' : '已归档';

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
      : '这里暂时没有项目';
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
    find('small').textContent = p.main + (p.imported ? '  ·  导入项目' : '');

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
    find('.pin').hidden = filter === 'archive';
    find('.pin').setAttribute('aria-pressed', String(!!p.pinned));
    find('.pin').textContent = p.pinned ? '★' : '☆';
    find('.pin').title = p.pinned ? '取消置顶' : '置顶';
    find('.archive').textContent = p.archived ? '还原' : '归档';
    for (const action of ['open', 'pin', 'archive']) {
      find('.' + action).onclick = () => send({ action, id: p.id });
    }
    find('.rename').onclick = () => show('rename', p.name, p.id);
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
      ? '默认复制主文件所在目录及子目录中的 TeX 文件、参考文献、图片、PDF、旧版批注等。请确认这是项目专用目录。修改保存在项目目录中，原文件保持不变。'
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
