/**
 * LaTeX Compile & Clean Auxiliary Files Modal
 * - Covers common recipes: Auto, XeLaTeX, pdfLaTeX, LuaLaTeX, +BibTeX/+Biber, latexmk
 * - Clickable error/warning diagnostics jump straight to the exact source line
 * - Preview generated PDF in browser or system PDF viewer
 * - Safe auxiliary file preview & one-click cleanup (never touches .tex/.pdf/.bib/.json)
 */

import { api } from './api.js';
import { escapeHtml } from './tex-parser.js';

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export class CompileModal {
  constructor(rootEl, { onJumpLine, onToast }) {
    this.root = rootEl;
    this.onJumpLine = onJumpLine;
    this.onToast = onToast;
    this.recipes = [];
    this.currentFile = '';
    this.pdfRelPath = '';
    this.recommendedRecipe = 'xelatex';
    this.selectedRecipe = 'auto';
    this.isCompiling = false;
    this._render();
  }

  _render() {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="modal-backdrop" id="compile-backdrop" hidden>
        <div class="modal-dialog compile-dialog" role="dialog" aria-modal="true" aria-labelledby="compile-title">
          <div class="modal-head">
            <strong id="compile-title">编译 LaTeX</strong>
            <button class="icon-btn" id="compile-close" title="关闭">×</button>
          </div>

          <div class="compile-body">
            <!-- Section 1: Compile -->
            <section class="compile-section">
              <div class="compile-row">
                <label class="compile-label" for="compile-recipe">编译方式</label>
                <select id="compile-recipe" class="select-sm compile-select"></select>
                <label class="chk-label" title="打开子文件时自动编译所属主入口 .tex">
                  <input type="checkbox" id="compile-use-main" checked /> 编译项目主文件
                </label>
              </div>
              <label class="chk-label"><input type="checkbox" id="pdf-after-build"> 常规编译后也在 PDF Annotator 打开</label>
              <div class="compile-actions-row">
                <button class="btn btn-sm btn-primary" id="btn-run-compile">▶ 开始编译</button>
                <button class="btn btn-sm btn-ghost" id="compile-version" title="保留旧版，生成新 PDF，打开后用紫色批注提出下一轮修改要求">生成审阅 PDF ↗</button>
                <button class="btn btn-sm btn-ghost" id="btn-open-pdf-sys" disabled>打开 PDF ↗</button>
                <span id="compile-status-text" class="compile-status-text"></span>
              </div>

              <div id="compile-diags" class="compile-diags" hidden></div>

              <details id="compile-log-details" class="compile-log-details">
                <summary>编译日志</summary>
                <pre id="compile-log-pre" class="compile-log-pre">尚未执行编译。</pre>
              </details>
            </section>

            <!-- Section 2: Clean Aux Files -->
            <section class="compile-section aux-section">
              <div class="aux-head">
                <div class="aux-title-wrap">
                  <label for="aux-scope"><strong>清理辅助文件</strong></label>
                  <span class="aux-safe-hint">保留源码、PDF、参考文献库和审阅记录。</span>
                </div>
                <div class="aux-controls">
                  <select id="aux-scope" class="select-sm">
                    <option value="stem">仅与当前文件同名</option>
                    <option value="dir">当前文件夹全部辅助文件</option>
                  </select>
                  <button class="btn btn-sm btn-ghost" id="btn-clean-aux" disabled>清理所列文件…</button>
                </div>
              </div>
              <div id="aux-list-preview" class="aux-list-preview">正在扫描辅助文件...</div>
            </section>
          </div>

          <div class="modal-foot">
            <span class="export-meta" id="compile-target-hint"></span>
            <button class="btn btn-sm btn-ghost" id="compile-done">关闭</button>
          </div>
        </div>
      </div>
      <dialog class="aux-confirm" aria-labelledby="aux-confirm-title" aria-describedby="aux-confirm-note">
        <div class="aux-confirm-header">
          <span class="aux-clean-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor"
                 stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 6h18M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M5 6l1 13a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-13M10 10v7m4-7v7"/>
            </svg>
          </span>
          <div>
            <h2 id="aux-confirm-title">清理辅助文件？</h2>
            <p class="aux-confirm-scope"></p>
          </div>
        </div>
        <div class="aux-confirm-preview">
          <div class="aux-confirm-total"></div>
          <ul aria-label="待清理文件"></ul>
        </div>
        <p id="aux-confirm-note">将保留源码、PDF、参考文献库和审阅记录。<span hidden></span></p>
        <form method="dialog">
          <button type="submit" value="cancel" autofocus>取消</button>
          <button type="submit" value="clean"></button>
        </form>
      </dialog>
    `;
    this.root.appendChild(wrap);

    this.backdrop = wrap.querySelector('#compile-backdrop');
    this.recipeSel = wrap.querySelector('#compile-recipe');
    this.useMainChk = wrap.querySelector('#compile-use-main');
    this.runBtn = wrap.querySelector('#btn-run-compile');
    this.openPdfSysBtn = wrap.querySelector('#btn-open-pdf-sys');
    this.statusText = wrap.querySelector('#compile-status-text');
    this.diagsEl = wrap.querySelector('#compile-diags');
    this.logDetails = wrap.querySelector('#compile-log-details');
    this.logPre = wrap.querySelector('#compile-log-pre');
    this.auxConfirm = wrap.querySelector('.aux-confirm');
    this.auxScopeSel = wrap.querySelector('#aux-scope');
    this.cleanAuxBtn = wrap.querySelector('#btn-clean-aux');
    this.auxPreviewEl = wrap.querySelector('#aux-list-preview');
    this.targetHintEl = wrap.querySelector('#compile-target-hint');

    const close = () => this.close();
    wrap.querySelector('#compile-close').addEventListener('click', close);
    wrap.querySelector('#compile-done').addEventListener('click', close);
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) close();
    });

    this.recipeSel.addEventListener('change', () => {
      this.selectedRecipe = this.recipeSel.value;
      api.updatePrefs({ compileRecipe: this.selectedRecipe }).catch(() => {});
    });

    this.afterBuild=wrap.querySelector('#pdf-after-build');
    this.afterBuild.checked=localStorage.getItem('open-pdf-after-build')==='1';
    this.afterBuild.onchange=()=>localStorage.setItem('open-pdf-after-build',this.afterBuild.checked?'1':'0');
    this.versionBtn=wrap.querySelector('#compile-version');
    this.versionBtn.onclick=()=>this._runCompile(true);
    this.runBtn.addEventListener('click', () => this._runCompile());

    this.openPdfSysBtn.addEventListener('click', async () => {
      if (!this.pdfRelPath) return;
      try {
        await api.openPdfExternal(this.pdfRelPath);
      } catch (err) {
        this.onToast?.(`打开 PDF 失败：${err.message}`, 'error');
      }
    });

    this.auxScopeSel.addEventListener('change', () => this._refreshAux());
    this.cleanAuxBtn.addEventListener('click', () => this._cleanAux());
  }

  setRecipes(recipes, savedRecipe = 'auto') {
    this.recipes = recipes || [];
    this.selectedRecipe = savedRecipe || 'auto';
    this._populateRecipes();
  }

  _populateRecipes() {
    const rec = this.recommendedRecipe || 'xelatex';
    this.recipeSel.innerHTML = this.recipes
      .map((r) => {
        const label =
          r.id === 'auto'
            ? `智能推荐（当前推荐：${rec}）`
            : r.available
            ? r.label
            : `${r.label} [本机未安装]`;
        return `<option value="${escapeHtml(r.id)}"${!r.available ? ' disabled' : ''}>${escapeHtml(label)}</option>`;
      })
      .join('');
    this.recipeSel.value = this.selectedRecipe;
    if (!this.recipeSel.value) {
      this.recipeSel.value = 'auto';
    }
  }

  open({ currentFile, recommendedRecipe, pdfRelPath }) {
    this.currentFile = currentFile;
    this.recommendedRecipe = recommendedRecipe || 'xelatex';
    this.pdfRelPath = pdfRelPath || '';
    this._populateRecipes();
    this._syncPdfButtons();
    this.targetHintEl.textContent = `当前文件：${currentFile}`;
    this.backdrop.hidden = false;
    this.backdrop.querySelector('.compile-body').scrollTop = 0;
    this._refreshAux();
  }

  close() {
    if (this.auxConfirm.open) this.auxConfirm.close('cancel');
    this.backdrop.hidden = true;
  }

  _syncPdfButtons() {
    const hasPdf = Boolean(this.pdfRelPath);
    this.openPdfSysBtn.disabled = !hasPdf;
  }

  async _runCompile(newVersion=false) {
    if (this.isCompiling || !this.currentFile) return;
    if(this.cleaning)return;
    this.cleanAuxBtn.disabled=true;
    this.isCompiling = true;
    this.versionBtn.disabled=true;
    this.runBtn.disabled = true;
    this.runBtn.textContent = '编译中...';
    this.statusText.textContent = '正在调用本地 TeX 引擎编译，请稍候...';
    this.statusText.className = 'compile-status-text is-running';
    this.diagsEl.hidden = true;

    try {
      const res = await api.compileTex({
        path: this.currentFile,
        newVersion,recipe: this.recipeSel.value,
        useMainFile: this.useMainChk.checked,
      });
      this.pdfRelPath = res.pdfRelPath || '';
      this._syncPdfButtons();
      this.logPre.textContent = res.log || '(无日志输出)';

      if (res.ok && res.pdfRelPath) {
        this.onCompiled?.(res,newVersion,this.afterBuild.checked);
        this.statusText.textContent = `✓ 编译成功（${res.resolvedRecipe} · ${res.elapsedSeconds}s）`;
        this.statusText.className = 'compile-status-text is-ok';
        this.onToast?.(`编译成功：${res.pdfName} (${res.elapsedSeconds}s)`);
      } else {
        this.statusText.textContent = `✕ 编译失败${res.failedStep ? `：${res.failedStep}` : ''}（${res.elapsedSeconds}s）`;
        this.statusText.className = 'compile-status-text is-err';
        this.logDetails.open = true;
      }

      const diags = res.diagnostics || [];
      if (diags.length) {
        this.diagsEl.hidden = false;
        this.diagsEl.innerHTML = diags
          .map(
            (d) => `
            <button class="diag-row diag-${d.level}" ${d.line ? `data-line="${d.line}"` : ''}>
              <span class="diag-badge">${d.level === 'error' ? '错误' : '警告'}</span>
              ${d.line ? `<code class="loc-badge">L${d.line}</code>` : ''}
              <span class="diag-msg">${escapeHtml(d.message)}</span>
            </button>
          `
          )
          .join('');
        this.diagsEl.querySelectorAll('.diag-row[data-line]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this.close();
            this.onJumpLine?.(Number(btn.dataset.line));
          });
        });
      }
    } catch (err) {
      this.statusText.textContent = `✕ ${err.message}`;
      this.statusText.className = 'compile-status-text is-err';
      this.onToast?.(`编译出错：${err.message}`, 'error');
    } finally {
      this.isCompiling = false;
      this.versionBtn.disabled=false;
      this.runBtn.disabled = false;
      if(!this.backdrop.hidden)this._refreshAux();
      this.runBtn.textContent = '▶ 开始编译';
    }
  }

  async _refreshAux() {
    if (!this.currentFile) return;
    const scan=this.scan=Symbol();
    this.auxSnapshot = null;
    this.cleanAuxBtn.disabled=true;
    this.auxPreviewEl.textContent = "正在扫描辅助文件…";
    if(this.isCompiling){this.auxPreviewEl.textContent='编译结束后将重新扫描。';return}
    try {
      const res = await api.listAux(this.currentFile, this.auxScopeSel.value);
      if(scan!==this.scan||this.isCompiling)return;
      const files = res.files || [];
      this.cleanAuxBtn.disabled = files.length === 0;
      if (!files.length) {
        this.auxPreviewEl.innerHTML = '<span class="aux-empty">当前没有需要清理的辅助文件。</span>';
        return;
      }
      this.auxSnapshot = {files, totalBytes: res.totalBytes, path: this.currentFile, scope: this.auxScopeSel.value};
      const pills = files
        .map((f) => `<span class="aux-pill" title="${formatBytes(f.size)}">${escapeHtml(f.name)}</span>`)
        .join('');
      this.auxPreviewEl.innerHTML = `
        <div class="aux-summary">发现 ${files.length} 个辅助文件（共 ${formatBytes(res.totalBytes)}）：</div>
        <div class="aux-pills">${pills}</div>
      `;
    } catch (err) {
      if(scan!==this.scan)return;
      this.auxPreviewEl.innerHTML = `<span class="aux-empty">扫描失败：${escapeHtml(err.message)}</span>`;
    }
  }

  _confirmCleanup({files, totalBytes, path, scope}) {
    const dialog = this.auxConfirm;
    const slash = path.lastIndexOf('/');
    const target = scope === 'stem' ? path : path.slice(0, slash + 1) || '项目根目录';
    dialog.querySelector('.aux-confirm-scope').textContent =
      scope === 'stem' ? `仅清理与 ${target} 同名的文件` : `清理整个文件夹 · ${target}`;
    dialog.querySelector('.aux-confirm-total').textContent =
      `${files.length} 个文件 · 可释放 ${formatBytes(totalBytes)}`;
    dialog.querySelector('ul').replaceChildren(...files.map(({name, size}) => {
      const row = document.createElement('li');
      const label = document.createElement('span');
      const bytes = document.createElement('span');
      label.textContent = name;
      bytes.textContent = formatBytes(size);
      row.append(label, bytes);
      return row;
    }));
    const note = dialog.querySelector('#aux-confirm-note span');
    note.hidden = !files.some(f => /\.bbl$/i.test(f.name));
    note.textContent = '清理 .bbl 后，可能需要重新运行 BibTeX 或 Biber。';
    dialog.querySelector('[value="clean"]').textContent = `清理 ${files.length} 个文件`;
    // Escape leaves returnValue untouched, so reset it on every opening.
    dialog.returnValue = 'cancel';
    dialog.showModal();
    return new Promise(resolve => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'clean'), {once: true});
    });
  }

  async _cleanAux() {
    const snapshot = this.auxSnapshot;
    if (!snapshot || this.isCompiling || this.cleaning || this.auxConfirm.open) return;
    if (!await this._confirmCleanup(snapshot)) return;
    if (snapshot !== this.auxSnapshot || this.isCompiling || this.backdrop.hidden) return;
    this.cleaning=this.versionBtn.disabled=this.cleanAuxBtn.disabled=this.auxScopeSel.disabled=this.runBtn.disabled=true;
    try {
      const res = await api.cleanAux(snapshot.path, snapshot.scope, snapshot.files);
      if (res.errors?.length) {
        this.onToast?.(`已清理 ${res.removedCount} 个文件，另有 ${res.errors.length} 个清理失败`, 'error');
      } else if (res.removedCount > 0) {
        this.onToast?.(`已清除 ${res.removedCount} 个辅助文件（释放 ${formatBytes(res.freedBytes)}）`);
      } else {
        this.onToast?.('没有可清除的辅助文件');
      }
    } catch (err) {
      this.onToast?.(`清理失败：${err.message}`, 'error');
    } finally {
      this.cleaning=this.versionBtn.disabled=this.auxScopeSel.disabled=this.runBtn.disabled=false;
      await this._refreshAux();
    }
  }
}
