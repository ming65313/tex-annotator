/**
 * Global Find & Replace Bar (Ctrl+F / Ctrl+H) with Automatic Clipboard Reading
 * - Automatically reads current selection or Windows clipboard (via /api/clipboard or navigator.clipboard)
 * - Searches BOTH rendered preview DOM (marking visible hits) AND raw .tex source (including LaTeX commands/macros/labels!)
 * - Supports Case-Sensitive (Aa), Regex (.*), Prev/Next (Shift+Enter / Enter),
 *   Single Replace & Replace All (with automatic snapshot backup & Ctrl+Z undo!)
 */

import { api } from './api.js';

function sanitizeClipboardQuery(raw) {
  if (!raw) return '';
  let s = String(raw).replace(/\r\n/g, '\n').trim();
  if (!s) return '';
  const firstLine = s.split('\n').find((ln) => ln.trim().length > 0) || '';
  s = firstLine.trim();
  if (s.length > 140) s = s.slice(0, 140);
  return s;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class FindBar {
  constructor(hostEl, callbacks) {
    this.host = hostEl;
    // callbacks: { getViewMode, getReaderEl, getSourceEditor, getRawTeX, scrollPreviewToLine, onApplyReplace, onToast }
    this.cb = callbacks;
    this.isOpen = false;
    this.replaceOpen = false;
    this.caseSensitive = false;
    this.useRegex = false;
    this.matches = []; // { kind: 'dom'|'source', el?, start?, end?, line }
    this.currentIndex = -1;
    this._searchTimer = null;
    this._render();
  }

  _render() {
    this.el = document.createElement('div');
    this.el.id = 'find-bar';
    this.el.className = 'find-bar';
    this.el.hidden = true;
    this.el.innerHTML = `
      <div class="find-bar-row">
        <button type="button" class="icon-btn find-expand-btn" id="find-toggle-replace" title="展开/收起替换栏 (Ctrl+H)">▸</button>
        <input type="text" id="find-input" class="find-input" placeholder="查找正文、公式或 LaTeX 源码（打开自动读剪贴板）..." autocomplete="off" />
        <span id="find-count" class="find-count">0/0</span>
        <span id="find-mode-hint" class="find-mode-hint" hidden></span>
        <button type="button" class="btn btn-xs btn-ghost" id="find-paste-btn" title="立即重新读取剪贴板并查找">读剪贴板</button>
        <button type="button" class="btn btn-xs btn-ghost find-opt" id="find-case-btn" title="区分大小写">Aa</button>
        <button type="button" class="btn btn-xs btn-ghost find-opt" id="find-regex-btn" title="使用正则表达式">.*</button>
        <div class="find-nav-btns">
          <button type="button" class="icon-btn" id="find-prev-btn" title="上一处 (Shift+Enter)">↑</button>
          <button type="button" class="icon-btn" id="find-next-btn" title="下一处 (Enter)">↓</button>
          <button type="button" class="icon-btn" id="find-close-btn" title="关闭 (Esc)">×</button>
        </div>
      </div>
      <div class="find-bar-row replace-row" id="replace-row" hidden>
        <span class="replace-spacer"></span>
        <input type="text" id="replace-input" class="find-input" placeholder="替换为...（支持撤回 Ctrl+Z，正则模式下支持 $1）" autocomplete="off" />
        <button type="button" class="btn btn-xs btn-ghost" id="btn-replace-one" title="替换当前选中的这一处匹配">替换当前</button>
        <button type="button" class="btn btn-xs btn-primary" id="btn-replace-all" title="替换当前文档中的全部匹配">全部替换</button>
      </div>
    `;
    this.host.appendChild(this.el);

    this.toggleReplaceBtn = this.el.querySelector('#find-toggle-replace');
    this.replaceRow = this.el.querySelector('#replace-row');
    this.input = this.el.querySelector('#find-input');
    this.replaceInput = this.el.querySelector('#replace-input');
    this.countEl = this.el.querySelector('#find-count');
    this.modeHintEl = this.el.querySelector('#find-mode-hint');
    this.pasteBtn = this.el.querySelector('#find-paste-btn');
    this.caseBtn = this.el.querySelector('#find-case-btn');
    this.regexBtn = this.el.querySelector('#find-regex-btn');
    this.replaceOneBtn = this.el.querySelector('#btn-replace-one');
    this.replaceAllBtn = this.el.querySelector('#btn-replace-all');

    this.toggleReplaceBtn.addEventListener('click', () => {
      this.setReplaceOpen(!this.replaceOpen);
    });

    this.input.addEventListener('input', () => {
      clearTimeout(this._searchTimer);
      this._searchTimer = setTimeout(() => this.runSearch(true), 120);
    });

    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (e.shiftKey) this.prev();
        else this.next();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });

    this.replaceInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.replaceCurrent();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });

    this.pasteBtn.addEventListener('click', () => this.fillFromClipboard(true));

    this.caseBtn.addEventListener('click', () => {
      this.caseSensitive = !this.caseSensitive;
      this.caseBtn.classList.toggle('active', this.caseSensitive);
      this.runSearch(true);
    });

    this.regexBtn.addEventListener('click', () => {
      this.useRegex = !this.useRegex;
      this.regexBtn.classList.toggle('active', this.useRegex);
      this.runSearch(true);
    });

    this.replaceOneBtn.addEventListener('click', () => this.replaceCurrent());
    this.replaceAllBtn.addEventListener('click', () => this.replaceAll());

    this.el.querySelector('#find-prev-btn').addEventListener('click', () => this.prev());
    this.el.querySelector('#find-next-btn').addEventListener('click', () => this.next());
    this.el.querySelector('#find-close-btn').addEventListener('click', () => this.close());
  }

  setReplaceOpen(open) {
    this.replaceOpen = Boolean(open);
    this.replaceRow.hidden = !this.replaceOpen;
    this.toggleReplaceBtn.textContent = this.replaceOpen ? '▾' : '▸';
    // When Replace row is open, re-run search in exact source-match mode so Replace targets exact .tex ranges!
    if (this.isOpen && this.input.value) {
      this.runSearch(true);
    }
  }

  async _readClipboardText() {
    // 1. Prefer native backend Win32 clipboard (instant, zero browser permission prompt!)
    try {
      const res = await api.getClipboard();
      if (res && typeof res.text === 'string' && res.text.trim()) {
        return res.text;
      }
    } catch {
      // fall back to browser Clipboard API
    }
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        return await navigator.clipboard.readText();
      }
    } catch {
      // ignore permission denial
    }
    return '';
  }

  _getCurrentSelectedText() {
    const editor = this.cb.getSourceEditor?.();
    if (editor && document.activeElement === editor.textarea) {
      const s = editor.textarea.selectionStart || 0;
      const e = editor.textarea.selectionEnd || 0;
      if (e > s && e - s <= 140) {
        return editor.textarea.value.slice(s, e);
      }
    }
    const sel = window.getSelection()?.toString() || '';
    if (sel.trim() && sel.trim().length <= 140) {
      return sel;
    }
    return '';
  }

  async open({ autoReadClipboard = true, showReplace = false } = {}) {
    const selected = sanitizeClipboardQuery(this._getCurrentSelectedText());
    this.isOpen = true;
    this.el.hidden = false;
    this.replaceOpen = Boolean(showReplace);
    this.replaceRow.hidden = !this.replaceOpen;
    this.toggleReplaceBtn.textContent = this.replaceOpen ? '▾' : '▸';

    if (selected) {
      this.input.value = selected;
      this.input.focus();
      this.input.select();
      this.runSearch(true);
      return;
    }

    if (autoReadClipboard) {
      await this.fillFromClipboard(false);
    } else {
      this.input.focus();
      this.input.select();
      if (this.input.value.trim()) this.runSearch(true);
    }
  }

  async fillFromClipboard(notifyIfEmpty = false) {
    const raw = await this._readClipboardText();
    const cleaned = sanitizeClipboardQuery(raw);
    if (cleaned) {
      this.input.value = cleaned;
      this.input.focus();
      this.input.select();
      this.runSearch(true);
    } else {
      this.input.focus();
      this.input.select();
      if (notifyIfEmpty) {
        this.cb.onToast?.('剪贴板中没有文本内容');
      }
    }
  }

  close() {
    this.isOpen = false;
    this.el.hidden = true;
    this.clearHighlights();
    this.matches = [];
    this.currentIndex = -1;
    this.countEl.textContent = '0/0';
    this.modeHintEl.hidden = true;
  }

  clearHighlights() {
    const readerEl = this.cb.getReaderEl?.();
    if (!readerEl) return;
    const marks = readerEl.querySelectorAll('mark.find-hit');
    if (!marks.length) return;
    const touchedParents = new Set();
    marks.forEach((m) => {
      const p = m.parentNode;
      if (!p) return;
      touchedParents.add(p);
      while (m.firstChild) p.insertBefore(m.firstChild, m);
      p.removeChild(m);
    });
    touchedParents.forEach((p) => p.normalize());
  }

  _buildRegex(query, global = true) {
    const flags = (global ? 'g' : '') + (this.caseSensitive ? '' : 'i');
    if (this.useRegex) {
      return new RegExp(query, flags);
    }
    return new RegExp(escapeRegExp(query), flags);
  }

  _searchSource(re, rawText) {
    const hits = [];
    if (!rawText) return hits;
    const norm = rawText.replace(/\r\n/g, '\n');
    const starts = [0];
    for (let i = 0; i < norm.length; i++) {
      if (norm.charCodeAt(i) === 10) starts.push(i + 1);
    }
    const offsetToLine = (off) => {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (starts[mid] <= off) lo = mid + 1;
        else hi = mid - 1;
      }
      return Math.max(1, hi + 1);
    };

    re.lastIndex = 0;
    let m;
    while ((m = re.exec(norm)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      hits.push({
        kind: 'source',
        start: m.index,
        end: m.index + m[0].length,
        line: offsetToLine(m.index),
      });
      if (hits.length >= 1000) break;
    }
    return hits;
  }

  _searchDom(re, readerEl) {
    const hits = [];
    if (!readerEl) return hits;

    const textNodes = [];
    const walker = document.createTreeWalker(readerEl, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest('.block-gutter-actions, .katex-mathml, .katex-pending, .block-ann-pills')) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let n;
    while ((n = walker.nextNode())) {
      textNodes.push(n);
    }

    for (const node of textNodes) {
      const val = node.nodeValue;
      re.lastIndex = 0;
      const localRanges = [];
      let m;
      while ((m = re.exec(val)) !== null) {
        if (m[0].length === 0) {
          re.lastIndex++;
          continue;
        }
        localRanges.push([m.index, m.index + m[0].length]);
        if (hits.length + localRanges.length >= 600) break;
      }
      if (!localRanges.length) continue;

      const blockEl = node.parentElement?.closest?.('[data-line-start]');
      const line = blockEl ? Number(blockEl.dataset.lineStart) || 1 : 1;

      const created = [];
      for (let i = localRanges.length - 1; i >= 0; i--) {
        const [s, e] = localRanges[i];
        try {
          const range = document.createRange();
          range.setStart(node, s);
          range.setEnd(node, e);
          const mark = document.createElement('mark');
          mark.className = 'find-hit';
          range.surroundContents(mark);
          created.push(mark);
        } catch {
          // ignore edge range splits
        }
      }
      created.reverse().forEach((el) => hits.push({ kind: 'dom', el, line }));
      if (hits.length >= 600) break;
    }
    return hits;
  }

  runSearch(jumpToFirst = false, preferredIndex = 0) {
    this.clearHighlights();
    this.matches = [];
    this.currentIndex = -1;

    const query = this.input.value;
    if (!query) {
      this.countEl.textContent = '0/0';
      this.modeHintEl.hidden = true;
      return;
    }

    let re;
    try {
      re = this._buildRegex(query, true);
    } catch {
      this.countEl.textContent = '正则无效';
      this.modeHintEl.hidden = true;
      return;
    }

    const viewMode = this.cb.getViewMode?.() || 'render';
    const readerEl = this.cb.getReaderEl?.();
    const rawText = this.cb.getRawTeX?.() || '';

    // When Replace row is open OR in source/split mode, anchor matches strictly to exact .tex source ranges
    if (this.replaceOpen || viewMode === 'source' || viewMode === 'split') {
      if (viewMode !== 'source') {
        this._searchDom(re, readerEl);
      }
      this.matches = this._searchSource(re, rawText);
      this.modeHintEl.textContent = this.replaceOpen ? '源码替换' : viewMode === 'split' ? '源码+预览' : '源码';
      this.modeHintEl.hidden = false;
    } else {
      const domHits = this._searchDom(re, readerEl);
      if (domHits.length > 0) {
        this.matches = domHits;
        this.modeHintEl.textContent = '正文';
        this.modeHintEl.hidden = false;
      } else {
        this.matches = this._searchSource(re, rawText);
        this.modeHintEl.textContent = this.matches.length ? '源码位置' : '';
        this.modeHintEl.hidden = !this.matches.length;
      }
    }

    if (!this.matches.length) {
      this.countEl.textContent = '0/0';
      return;
    }

    if (jumpToFirst) {
      const targetIdx = Math.max(0, Math.min(this.matches.length - 1, preferredIndex));
      this.goTo(targetIdx);
    } else {
      this.countEl.textContent = `0/${this.matches.length}`;
    }
  }

  next() {
    if (!this.matches.length) {
      if (this.input.value) this.runSearch(true);
      return;
    }
    const idx = (this.currentIndex + 1) % this.matches.length;
    this.goTo(idx);
  }

  prev() {
    if (!this.matches.length) {
      if (this.input.value) this.runSearch(true);
      return;
    }
    const idx = (this.currentIndex - 1 + this.matches.length) % this.matches.length;
    this.goTo(idx);
  }

  goTo(idx) {
    if (!this.matches.length) return;
    const readerEl = this.cb.getReaderEl?.();
    readerEl?.querySelectorAll('mark.find-hit.is-current').forEach((m) => m.classList.remove('is-current'));

    this.currentIndex = idx;
    const hit = this.matches[idx];
    this.countEl.textContent = `${idx + 1}/${this.matches.length} (L${hit.line})`;

    const viewMode = this.cb.getViewMode?.() || 'render';
    const editor = this.cb.getSourceEditor?.();

    if (hit.kind === 'dom' && hit.el) {
      const blk = hit.el.closest?.('.tex-block');
      if (blk) window.__hydrateBlockMath?.(blk);
      hit.el.classList.add('is-current');
      hit.el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    if ((viewMode === 'source' || viewMode === 'split') && editor) {
      this._selectSourceRange(editor, hit.start, hit.end, hit.line);
    }
    if (viewMode === 'render' || viewMode === 'split') {
      this.cb.scrollPreviewToLine?.(hit.line);
    }
  }

  async replaceCurrent() {
    const query = this.input.value;
    if (!query) return;
    if (!this.matches.length || this.matches[0]?.kind !== 'source') {
      this.setReplaceOpen(true);
    }
    if (!this.matches.length) {
      this.cb.onToast?.('没有找到可替换的匹配项');
      return;
    }
    const idx = this.currentIndex >= 0 ? this.currentIndex : 0;
    const hit = this.matches[idx];
    if (!hit || hit.kind !== 'source') return;

    const rawText = (this.cb.getRawTeX?.() || '').replace(/\r\n/g, '\n');
    const replacement = this.replaceInput.value;
    let repStr = replacement;
    if (this.useRegex) {
      try {
        const singleRe = this._buildRegex(query, false);
        repStr = rawText.slice(hit.start, hit.end).replace(singleRe, replacement);
      } catch {
        this.cb.onToast?.('正则表达式无效', 'error');
        return;
      }
    }

    const nextText = rawText.slice(0, hit.start) + repStr + rawText.slice(hit.end);
    const ok = await this.cb.onApplyReplace?.(nextText, `替换 L${hit.line}`);
    if (ok) {
      this.runSearch(true, idx);
    }
  }

  async replaceAll() {
    const query = this.input.value;
    if (!query) return;
    let re;
    try {
      re = this._buildRegex(query, true);
    } catch {
      this.cb.onToast?.('正则表达式无效', 'error');
      return;
    }

    const rawText = (this.cb.getRawTeX?.() || '').replace(/\r\n/g, '\n');
    const allHits = this._searchSource(re, rawText);
    if (!allHits.length) {
      this.cb.onToast?.('没有找到可替换的匹配项');
      return;
    }

    const replacement = this.replaceInput.value;
    if (
      !confirm(
        `确认将当前文档中的全部 ${allHits.length} 处「${query}」替换为「${replacement}」吗？\n（替换前会自动备份项目，且可按 Ctrl+Z 一键撤回）`
      )
    ) {
      return;
    }

    const nextText = this.useRegex
      ? rawText.replace(re, replacement)
      : rawText.replace(re, () => replacement);
    const ok = await this.cb.onApplyReplace?.(nextText, `全部替换 (${allHits.length} 处)`);
    if (ok) {
      this.runSearch(false);
      this.cb.onToast?.(`已完成全部替换（共 ${allHits.length} 处，可按 Ctrl+Z 撤回）`);
    }
  }

  _selectSourceRange(editor, start, end, lineNo) {
    editor._renderGutter();
    const ta = editor.textarea;
    const activeEl = document.activeElement;
    const keepFocusOnBar = activeEl === this.input || activeEl === this.replaceInput;
    ta.setSelectionRange(start, end);
    const lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 21;
    const targetTop = editor.lineTops[lineNo - 1] ?? (lineNo - 1) * lineHeight;
    const halfView = Math.max(lineHeight * 4, Math.floor((ta.clientHeight || 300) * 0.35));
    const scrollTarget = Math.max(0, targetTop - halfView);
    ta.scrollTop = scrollTarget;
    editor.gutter.scrollTop = scrollTarget;
    editor.cursorPosEl.textContent = `行 ${lineNo}`;

    editor.flashLine(lineNo);
    if (keepFocusOnBar) {
      activeEl.focus();
    }
  }
}
