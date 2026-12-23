(() => {
  const button = document.querySelector('.update-open');
  button.querySelector('[data-version]').textContent = window.desktopVersion;
  const dialog = document.createElement('dialog');
  dialog.id = 'updates';
  dialog.setAttribute('aria-labelledby', 'update-title');
  dialog.innerHTML = `
    <header><img src="brand.png" width="44" height="44" alt="">
      <div><h2 id="update-title">软件更新</h2><small>TeX Annotator · <span id="installed"></span></small></div>
      <button id="dismiss" aria-label="关闭">×</button></header>
    <section aria-live="polite">
      <strong id="status"></strong><p id="reason" hidden></p>
      <pre id="notes" hidden></pre><progress hidden aria-label="正在处理"></progress>
    </section>
    <div class="update-actions" hidden>
      <button id="skip">跳过此版本</button><button id="later">稍后提醒</button>
      <button class="accent" id="download">更新并重启</button>
    </div>
    <label class="daily"><input type="checkbox" id="daily">启动后每天自动检查一次</label>
    <label for="mirror">下载代理前缀（可选）</label>
    <input id="mirror" type="url" placeholder="https://proxy.example.com/" maxlength="512">
    <small>留空直连 GitHub。代理仅用于下载 ZIP，版本与校验值由 GitHub 提供。</small>
    <div class="update-actions">
      <button id="save-update">保存设置</button><button class="accent" id="check">检查更新</button>
    </div>`;
  document.body.appendChild(dialog);
  const find = selector => dialog.querySelector(selector);
  const daily = find('#daily'), mirror = find('#mirror');
  const actions = find('.update-actions');
  let release, pending = '', afterSave = '';
  find('#installed').textContent = window.desktopVersion;
  window.updateSafe = () => window.updateIdle?.() === true &&
    !document.querySelector('dialog[open]:not(#updates):not(#settings),.modal-backdrop:not([hidden])');

  function lock(value) {
    dialog.querySelectorAll('input,button').forEach(el => {
      el.disabled = value && (el.id !== 'dismiss' || pending === 'download');
    });
    find('progress').hidden = !value;
  }
  function send(action, extra = {}) {
    chrome.webview.postMessage('updates:' + JSON.stringify({action, ...extra}));
  }
  function run(action, extra) {
    pending = action;
    lock(true);
    find('#status').textContent = action === 'download' ? '正在下载并校验更新包…' :
      action === 'check' ? '正在检查 GitHub 正式版…' : '正在读取或保存设置…';
    send(action, extra);
  }
  function save(next = '') {
    afterSave = next;
    run('save', {auto:daily.checked, proxy:mirror.value.trim()});
  }
  window.updateReply = (data, background = false) => {
    if (background) {
      if (pending || document.querySelector('dialog[open]')) return;
      dialog.showModal();
    }
    const action = pending;
    pending = '';
    lock(false);
    if (data.error) {
      afterSave = '';
      find('#status').textContent = data.error;
      return;
    }
    daily.checked = data.auto;
    mirror.value = data.proxy;
    if (action === 'save' && afterSave) {
      const next = afterSave;
      afterSave = '';
      run(next, next === 'download' ? {tag:release.tag,digest:release.digest} : {});
      return;
    }
    release = data;
    actions.hidden = !data.tag || !!data.downloaded;
    find('#status').textContent = data.message || (action === 'save' ? '设置已保存。' : '仅接收正式发布的版本。');
    find('#notes').textContent = data.notes || '';
    find('#notes').hidden = !data.notes;
    find('#reason').textContent = data.reason || (data.tag ? '更新前请保存所有文档。安装完成后将自动重启。' : '');
    find('#reason').hidden = !data.tag || !!data.downloaded;
    find('#download').textContent = data.reason ? '仅下载更新包' : '更新并重启';
  };
  button.onclick = () => {
    if (pending) { dialog.showModal(); return; }
    actions.hidden = find('#notes').hidden = find('#reason').hidden = true;
    dialog.showModal();
    run('settings');
  };
  dialog.oncancel = e => { if (pending === 'download') e.preventDefault(); };
  find('#dismiss').onclick = find('#later').onclick = () => dialog.close();
  find('#save-update').onclick = () => save();
  find('#check').onclick = () => save('check');
  find('#skip').onclick = () => run('skip',{tag:release.tag});
  find('#download').onclick = () => save('download');
  if (!window.desktopTesting && document.getElementById('libraryFolder')) {
    setTimeout(() => { if (!pending && !dialog.open) send('auto'); }, 3200);
  }
})();
