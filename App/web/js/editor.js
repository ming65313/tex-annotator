import {sourceHit,flashSourceText} from './position.js';
/**
 * Lightweight TeX Source Editor with Soft-Wrap (default ON),
 * Wrapped-Line-Accurate Line Numbers (via Mirror + ResizeObserver),
 * Dirty State, Jump-to-Line, Annotated Line Indicators, and Selection-to-Annotate.
 */

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Normalize CRLF/CR to LF to match HTML <textarea>.value normalization per spec. */
function normalizeEol(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export class TexSourceEditor {
  constructor(containerEl, { onSave, onChange, onAnnotateSelection, onDoubleClickLine }) {
    this.container = containerEl;
    this.onSave = onSave;
    this.onChange = onChange;
    this.onAnnotateSelection = onAnnotateSelection;
    this.onDoubleClickLine = onDoubleClickLine;
    this.originalContent = '';
    this.annotatedLines = new Set();
    this.lineTops = [0];
    this._gutterRaf = null;
    this._gutterTimer = null;
    this._lastMeasuredWidth = 0;
    this._measuredByKey = new Map();
    this._charWidthCache = null;
    this._renderShell();
  }

  _renderShell() {
    this.container.innerHTML = `
      <div class="source-body">
        <div class="source-gutter" aria-hidden="true"></div>
        <div class="source-editor-wrap">
          <div class="source-mirror" aria-hidden="true"></div>
          <textarea class="source-textarea is-wrapped" spellcheck="false" wrap="soft"></textarea>
        </div>
      </div>
    `;

    this.dirtyDot = document.querySelector('.source-dirty-dot');
    this.cursorPosEl = document.querySelector('.source-cursor-pos');
    this.gutter = this.container.querySelector('.source-gutter');
    this.mirror = this.container.querySelector('.source-mirror');
    this.textarea = this.container.querySelector('.source-textarea');
    this.saveBtn = document.querySelector('[data-act="save"]');

    const ta = this.textarea;
    ta.addEventListener('input', () => this._clearJump());
    ta.addEventListener('scroll', () => {
      if (this._flashLabel && ta.scrollTop !== this._flashTop) this._clearLineFlash();
      if (ta._pulseTop != null && (ta.scrollTop !== ta._pulseTop || ta.scrollLeft !== ta._pulseLeft)) this._clearTextFlash();
      this.gutter.scrollTop = this.textarea.scrollTop;
    });

    this.textarea.addEventListener('input', () => {
      this._updateDirty();
      this._scheduleGutterRender(180);
      if (this.onChange) this.onChange(this.textarea.value);
    });

    const updateCursor = () => {
      const pos = this.textarea.selectionStart || 0;
      const {line, col} = this.locationAt(pos);
      const label = `行 ${line}, 列 ${col}`;
      if (this.cursorPosEl.textContent !== label) this.cursorPosEl.textContent = label;
    };
    this.textarea.addEventListener('keyup', updateCursor);
    this.textarea.addEventListener('click', updateCursor);

    this.textarea.addEventListener('dblclick', (event) => {
      const pos=sourceHit(this.textarea,event);
      const lineNo=this.locationAt(pos).line;
      this.onDoubleClickLine?.(lineNo,pos);
    });

    this.textarea.addEventListener('keydown', (e) => {
      // Tab inserts 2 spaces
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = this.textarea.selectionStart;
        const end = this.textarea.selectionEnd;
        const val = this.textarea.value;
        this.textarea.value = val.slice(0, start) + '  ' + val.slice(end);
        this.textarea.selectionStart = this.textarea.selectionEnd = start + 2;
        this.textarea.dispatchEvent(new Event('input', {bubbles:true}));
      }
    });

    this.saveBtn.addEventListener('click', () => {
      if (this.onSave) this.onSave(this.textarea.value);
    });

    // Debounced ResizeObserver avoids rebuilding gutter 60 times/sec while dragging panes
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => {
        if (document.body.classList.contains('is-resizing')) return;
        const pane = this.container.closest('#left-pane');
        if (pane && pane.dataset.mode === 'render') return;
        const w = this.textarea.clientWidth;
        if (w > 40 && w !== this._lastMeasuredWidth) {
          this._clearJump();
          this._scheduleGutterRender(100);
        }
      });
      this._resizeObserver.observe(this.textarea);
    }
    window.addEventListener('tex-resize-end', () => {
      const pane = this.container.closest('#left-pane');
      if (pane && pane.dataset.mode !== 'render') {
        this._scheduleGutterRender(20);
      }
    });
  }

  setContent(text, annotations = []) {
    this._clearJump();
    const norm = normalizeEol(text);
    this.textarea.value = norm;
    this.cursorPosEl.textContent = '行 1, 列 1';
    // Read back from textarea.value so originalContent matches any browser-normalized line endings 1-to-1
    this.originalContent = this.textarea.value;
    this._measuredByKey.clear();
    this._lastMeasuredWidth = 0;
    this.setAnnotations(annotations);
    this._scheduleGutterRender();
    this._updateDirty();
  }

  locationAt(pos) {
    const text = this.textarea.value;
    const starts = this._lineStarts;
    if (starts && text === this._measuredText) {
      let lo = 0, hi = starts.length;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        if (starts[mid] <= pos) lo = mid;
        else hi = mid;
      }
      return {line: lo + 1, col: pos - starts[lo] + 1};
    }
    // While the gutter is debounced, count newlines without allocating substrings.
    let line = 1, start = 0;
    for (let i = text.indexOf('\n'); i >= 0 && i < pos; i = text.indexOf('\n', start)) {
      line++;
      start = i + 1;
    }
    return {line, col: pos - start + 1};
  }

  getContent() {
    return this.textarea.value;
  }

  isDirty() {
    return this.textarea.value !== this.originalContent;
  }

  markSaved(newContent) {
    this.originalContent = newContent !== undefined ? normalizeEol(newContent) : this.textarea.value;
    this._updateDirty();
  }

  setAnnotations(annotations = []) {
    const next = new Set();
    for (const a of annotations) {
      if (a.anchorStatus === 'orphaned') continue;
      const sl = Number(a.anchor?.startLine);
      if (sl > 0) next.add(sl);
    }
    if (next.size === this.annotatedLines.size && [...next].every(n => this.annotatedLines.has(n))) return;
    this.annotatedLines = next;
    this._scheduleGutterRender();
  }

  _updateDirty() {
    const dirty = this.isDirty();
    this.dirtyDot.hidden = !dirty;
    this.saveBtn.disabled = !dirty || !!this.saving;
    const status=this.saving?'saving':dirty?'dirty':'saved';
    if(this.saveBtn.dataset.status!==status){
      this.saveBtn.dataset.status=status;
      this.saveBtn.querySelector('span').textContent=this.saving?'保存中':dirty?'保存':'已保存';
      this.saveBtn.title=this.saving?'正在保存':dirty?'保存当前文件 (Ctrl+S)':'所有修改已保存 (Ctrl+S)';
    }
  }

  _scheduleGutterRender(delayMs = 0) {
    if (this._gutterTimer) {
      clearTimeout(this._gutterTimer);
      this._gutterTimer = null;
    }
    if (this._gutterRaf) {
      cancelAnimationFrame(this._gutterRaf);
      this._gutterRaf = null;
    }
    const run = () => {
      this._gutterRaf = requestAnimationFrame(() => {
        this._gutterRaf = null;
        this._renderGutter();
      });
    };
    if (delayMs > 0) {
      this._gutterTimer = setTimeout(() => {
        this._gutterTimer = null;
        run();
      }, delayMs);
    } else {
      run();
    }
  }

  _getMonoMetrics() {
    const cs = getComputedStyle(this.textarea);
    const fontKey = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    if (this._charWidthCache && this._charWidthCache.key === fontKey) {
      return this._charWidthCache;
    }
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.font = fontKey;
    const charW = ctx.measureText('MMMMMMMMMM').width / 10 || 7.8;
    const padInline = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const lineHeight = parseFloat(cs.lineHeight) || 21;
    this._charWidthCache = { key: fontKey, charW, padInline, lineHeight };
    return this._charWidthCache;
  }

  _renderGutter() {
    // Skip expensive mirror measurement when source editor is inactive (Render-only mode)
    const pane = this.container.closest('#left-pane');
    if (this.container.offsetParent === null || (pane && pane.dataset.mode === 'render')) return;
    const text = this.textarea.value;
    const taWidth = this.textarea.clientWidth;
    if (text === this._measuredText && taWidth === this._lastMeasuredWidth &&
        this._paintedAnnotations === this.annotatedLines) return;
    const lines = text.split('\n');
    const { charW, padInline, lineHeight } = this._getMonoMetrics();
    const heights = new Array(lines.length);
    const tops = new Array(lines.length);

    if (taWidth > 40) {
      // Multi-width LRU cache so toggling Edit <-> Split reuses cached heights with 0ms reflow!
      const widthKey = `${taWidth}|${lineHeight}`;
      const cache = this._measuredByKey.get(widthKey) || null;
      const availW = Math.max(20, taWidth - padInline - charW * 2.5);
      const maxAsciiChars = Math.floor(availW / charW);
      const maxWideChars = Math.floor(availW / (charW * 2.15));

      const measured = new Map(), missing = [];
      for (const line of lines) {
        if (!line || measured.has(line)) continue;
        // Fast-path: lines guaranteed to fit on a single visual row skip DOM mirror entirely!
        if (line.length <= maxWideChars) {
          measured.set(line, lineHeight);
          continue;
        }
        if (line.length <= maxAsciiChars && !/[^\x20-\x7E]/.test(line)) {
          measured.set(line, lineHeight);
          continue;
        }
        const height = cache?.get(line);
        measured.set(line, height);
        if (height === undefined) missing.push(line);
      }
      if (missing.length) {
        this.mirror.style.width = taWidth + 'px';
        this.mirror.innerHTML = missing.map(line =>
          '<div class="mirror-line">' + escapeHtml(line) + '</div>').join('');
        let child = this.mirror.firstElementChild;
        for (const line of missing) {
          measured.set(line, Math.max(lineHeight, child.offsetHeight));
          child = child.nextElementSibling;
        }
        this.mirror.replaceChildren();
      }
      if (this._measuredByKey.size >= 4 && !this._measuredByKey.has(widthKey)) {
        const oldest = this._measuredByKey.keys().next().value;
        this._measuredByKey.delete(oldest);
      }
      this._measuredByKey.set(widthKey, measured);
      this._lastMeasuredWidth = taWidth;
      this._lineHeight = lineHeight;
      let acc = 0;
      for (let i = 0; i < lines.length; i++) {
        const h = measured.get(lines[i]) ?? lineHeight;
        heights[i] = h;
        tops[i] = acc;
        acc += h;
      }
    } else {
      this._lastMeasuredWidth = taWidth;
      let acc = 0;
      for (let i = 0; i < lines.length; i++) {
        heights[i] = lineHeight;
        tops[i] = acc;
        acc += lineHeight;
      }
    }

    this.lineTops = tops;
    this._lineCount = lines.length;

    // Row labels depend only on the index. Grow or trim the tail on line edits.
    while (this.gutter.childElementCount > lines.length) this.gutter.lastElementChild.remove();
    const rows = this.gutter.children;
    const parts = [];
    const starts = new Array(lines.length);
    let offset = 0;
    for (let i = 0; i < lines.length; i++) {
      starts[i] = offset;
      offset += lines[i].length + 1;
      const lineNo = i + 1;
      if (i < rows.length) {
        if (this._lineHeights[i] !== heights[i]) rows[i].style.height = heights[i] + 'px';
        if (this._paintedAnnotations !== this.annotatedLines &&
            this._paintedAnnotations.has(lineNo) !== this.annotatedLines.has(lineNo)) {
          rows[i].classList.toggle('has-ann', this.annotatedLines.has(lineNo));
        }
        continue;
      }
      const hasAnn = this.annotatedLines.has(lineNo);
      parts.push(
        `<div class="gutter-line${hasAnn ? ' has-ann' : ''}" data-line="${lineNo}" style="height:${heights[i]}px"><span>${lineNo}</span></div>`
      );
    }
    if (parts.length) this.gutter.insertAdjacentHTML('beforeend', parts.join(''));
    this._lineHeights = heights;
    this._lineStarts = starts;
    this._measuredText = text;
    this._paintedAnnotations = this.annotatedLines;
    this.gutter.scrollTop = this.textarea.scrollTop;
  }

  jumpToLine(lineNo) {
    // Ensure wrapped heights are up-to-date (especially right after switching into split/source mode)
    this._renderGutter();

    const text = this.textarea.value;
    const starts = text === this._measuredText ? this._lineStarts : null;
    const lines = starts ? null : text.split('\n');
    const target = Math.max(1, Math.min((starts || lines).length, Number(lineNo) || 1));
    const offset = starts ? starts[target - 1] : lines.slice(0, target - 1).reduce((n, l) => n + l.length + 1, 0);
    const end = starts ? (starts[target] ?? text.length + 1) - 1 : offset + lines[target - 1].length;
    this.textarea.focus({preventScroll:true});
    this.textarea.setSelectionRange(offset, offset);

    const lineHeight = parseFloat(getComputedStyle(this.textarea).lineHeight) || 21;
    const targetTop = this.lineTops[target - 1] ?? (target - 1) * lineHeight;
    const halfView = Math.max(lineHeight * 4, Math.floor((this.textarea.clientHeight || 300) * 0.35));
    const scrollTarget = Math.max(0, targetTop - halfView);
    this.textarea.scrollTop = scrollTarget;
    this.gutter.scrollTop = scrollTarget;
    this.cursorPosEl.textContent = `行 ${target}, 列 1`;

    this.flashLine(target);
    flashSourceText(this.textarea, offset, end);
  }

  _clearTextFlash() {
    const ta = this.textarea;
    if (ta._pulseTop == null) return;
    ta.parentElement.querySelectorAll('.jump-pulse').forEach(mark => mark.remove());
    ta._pulseTop = ta._pulseLeft = null;
  }

  _clearLineFlash() {
    clearTimeout(this._flashTimer);
    this._flashLabel?.classList.remove('is-jump-flash');
    this._flashLabel = null;
  }

  _clearJump() {
    this._clearLineFlash();
    this._clearTextFlash();
  }

  flashLine(lineNo, knownScrollTop = null) {
    this._clearJump();
    if (!this._lineCount || this.gutter.childElementCount !== this._lineCount) {
      cancelAnimationFrame(this._gutterRaf);
      this._gutterRaf = null;
      this._renderGutter();
    }
    const label = this.gutter.children[lineNo - 1]?.firstElementChild;
    if (!label) return;
    this._flashLabel = label;
    this._flashTop = knownScrollTop ?? this.textarea.scrollTop;
    label.classList.add('is-jump-flash');
    this._flashTimer = setTimeout(() => this._clearLineFlash(), 1200);
  }
}
