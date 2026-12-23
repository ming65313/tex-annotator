/**
 * LaTeX Document Parser & Academic Renderer
 * - Supports math/logic papers: sections, theorems (shared counters), proofs,
 *   custom macros (\newcommand / \DeclareMathOperator / \def), \ensuremath,
 *   KaTeX math, tables (tabular/tabularx/threeparttable/booktabs), lists
 *   (enumitem labels), cross-references (\label/\ref/\eqref/\cite),
 *   bibliography, and graceful fallback for TikZ / complex packages.
 * - Preserves source line ranges & original TeX on every rendered block and math node
 *   for accurate selection & block-level annotation anchoring.
 */

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/\n/g, '&#10;');
}

/** Strip unescaped % comments while preserving exact char offsets and line breaks. */
export function stripCommentsPreserveLines(tex) {
  const lines = tex.replace(/\r\n/g, '\n').split('\n');
  return lines
    .map((line) => {
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '\\') {
          i++;
          continue;
        }
        if (line[i] === '%') {
          return line.slice(0, i) + ' '.repeat(line.length - i);
        }
      }
      return line;
    })
    .join('\n');
}

/** Build array of starting char offsets for each 1-based line. */
export function buildLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

export function offsetToLine(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  return Math.max(1, hi + 1);
}

/** Read balanced group { ... } or [ ... ] starting at pos. */
function readBalanced(str, pos, openCh = '{', closeCh = '}') {
  if (pos >= str.length || str[pos] !== openCh) return null;
  let depth = 0;
  for (let i = pos; i < str.length; i++) {
    if (str[i] === '\\') {
      i++;
      continue;
    }
    if (str[i] === openCh) depth++;
    else if (str[i] === closeCh) {
      depth--;
      if (depth === 0) {
        return { content: str.slice(pos + 1, i), end: i + 1 };
      }
    }
  }
  return null;
}

function skipWs(str, pos) {
  while (pos < str.length && /\s/.test(str[pos])) pos++;
  return pos;
}

/** Find matching \end{envName} respecting nested \begin{envName}...\end{envName}. */
function findMatchingEnd(str, startPos, envName) {
  const re = new RegExp(`\\\\(begin|end)\\{${envName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\}`, 'g');
  re.lastIndex = startPos;
  let depth = 1;
  let m;
  while ((m = re.exec(str)) !== null) {
    if (m[1] === 'begin') depth++;
    else {
      depth--;
      if (depth === 0) {
        return { bodyEnd: m.index, fullEnd: re.lastIndex };
      }
    }
  }
  return null;
}

/** Convert LaTeX text accents like Fern\'{a}ndez, Br\"{a}uner to Unicode. */
function decodeLatexAccents(s) {
  const acute = { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', c: 'ć', n: 'ń', s: 'ś', z: 'ź', A: 'Á', E: 'É', I: 'Í', O: 'Ó', U: 'Ú' };
  const grave = { a: 'à', e: 'è', i: 'ì', o: 'ò', u: 'ù', A: 'À', E: 'È', I: 'Ì', O: 'Ò', U: 'Ù' };
  const uml = { a: 'ä', e: 'ë', i: 'ï', o: 'ö', u: 'ü', y: 'ÿ', A: 'Ä', E: 'Ë', I: 'Ï', O: 'Ö', U: 'Ü' };
  const circ = { a: 'â', e: 'ê', i: 'î', o: 'ô', u: 'û', A: 'Â', E: 'Ê', I: 'Î', O: 'Ô', U: 'Û' };
  const tilde = { a: 'ã', n: 'ñ', o: 'õ', A: 'Ã', N: 'Ñ', O: 'Õ' };
  const ced = { c: 'ç', C: 'Ç', s: 'ş', S: 'Ş' };

  return s
    .replace(/\\'\{?([A-Za-z])\}?/g, (_, c) => acute[c] || c)
    .replace(/\\`\{?([A-Za-z])\}?/g, (_, c) => grave[c] || c)
    .replace(/\\"\{?([A-Za-z])\}?/g, (_, c) => uml[c] || c)
    .replace(/\\\^\{?([A-Za-z])\}?/g, (_, c) => circ[c] || c)
    .replace(/\\~\{?([A-Za-z])\}?/g, (_, c) => tilde[c] || c)
    .replace(/\\c\{([A-Za-z])\}/g, (_, c) => ced[c] || c)
    .replace(/\\ss\b/g, 'ß')
    .replace(/\\o\b/g, 'ø')
    .replace(/\\O\b/g, 'Ø')
    .replace(/\\l\b/g, 'ł')
    .replace(/\\L\b/g, 'Ł');
}

/** Build KaTeX macro dictionary & text-mode \ensuremath lookup from project.macros. */
export function buildMacroContext(projectMacros = []) {
  const katexMacros = {
    '\\bm': '\\boldsymbol',
    '\\llbracket': '[\\![',
    '\\rrbracket': ']\\!]',
    '\\coloneqq': ':=',
    '\\eqqcolon': '=:',
    '\\qedhere': '',
    '\\thmlist': '',
    '\\mbox': '\\text',
    '\\hbox': '\\text',
  };
  const ensureMathMacros = new Map();

  for (const mc of projectMacros) {
    if (!mc || !mc.name || typeof mc.body !== 'string') continue;
    let body = mc.body.trim();
    const isEnsure = body.startsWith('\\ensuremath{') && body.endsWith('}');
    if (isEnsure) {
      const inner = readBalanced(body, '\\ensuremath'.length);
      if (inner && inner.end === body.length) {
        body = inner.content;
      }
    }
    // Strip optional default arg complexity cleanly (KaTeX handles #1..#9)
    katexMacros[mc.name] = body;
    if (isEnsure && (mc.args || 0) === 0) {
      ensureMathMacros.set(mc.name, body);
    }
  }
  // Compact signature of active macro definitions for KaTeX render cache invalidation
  let sigHash = 5381;
  for (const [k, v] of Object.entries(katexMacros)) {
    const pair = k + '=' + v + ';';
    for (let i = 0; i < pair.length; i++) {
      sigHash = ((sigHash << 5) + sigHash + pair.charCodeAt(i)) >>> 0;
    }
  }
  const macroSig = sigHash.toString(36);
  Object.defineProperty(katexMacros, '__sig', { value: macroSig, enumerable: false });
  return { katexMacros, ensureMathMacros, macroSig };
}

const KATEX_CACHE = new Map();
const KATEX_CACHE_LIMIT = 15000;
let _deferMathActive = false;
let _eagerMathBudget = Infinity;

/** Render a math string with KaTeX (with in-memory cache, lazy off-screen deferral & fallbacks). */
export function renderKatex(mathTex, displayMode, katexMacros) {
  let cleaned = mathTex
    .replace(/\\label\{[^}]*\}/g, '')
    .replace(/\\nonumber\b/g, '')
    .replace(/\\notag\b/g, '')
    .replace(/\\allowdisplaybreaks(\[\d*\])?/g, '')
    .trim();

  if (!cleaned) return '';

  const katex = window.katex;
  if (!katex) {
    return `<code class="katex-unavailable">${escapeHtml(cleaned)}</code>`;
  }

  const sig = (katexMacros && katexMacros.__sig) || '0';
  const cacheKey = `${sig}|${displayMode ? 'D' : 'I'}|${cleaned}`;
  const cached = KATEX_CACHE.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  if (_deferMathActive) {
    if (_eagerMathBudget <= 0) {
      return `<span class="katex-pending" data-katex-src="${escapeAttr(cleaned)}" data-katex-d="${displayMode ? '1' : '0'}">${escapeHtml(cleaned)}</span>`;
    }
    _eagerMathBudget--;
  }

  const needsMacroClone = /\\(?:g?def|let|(?:re|provide)?newcommand)\b/.test(cleaned);
  const opts = {
    displayMode,
    throwOnError: false,
    strict: false,
    trust: true,
    macros: needsMacroClone ? { ...katexMacros } : katexMacros,
  };

  let html;
  try {
    html = katex.renderToString(cleaned, opts);
  } catch {
    // Fallback: convert align/align*/gather/gather* -> aligned/gathered
    try {
      const alt = cleaned
        .replace(/\\begin\{(align|flalign|alignat)\*?\}/g, '\\begin{aligned}')
        .replace(/\\end\{(align|flalign|alignat)\*?\}/g, '\\end{aligned}')
        .replace(/\\begin\{gather\*?\}/g, '\\begin{gathered}')
        .replace(/\\end\{gather\*?\}/g, '\\end{gathered}')
        .replace(/\\begin\{equation\*?\}/g, '')
        .replace(/\\end\{equation\*?\}/g, '');
      html = katex.renderToString(alt, opts);
    } catch {
      html = `<code class="math-fallback">${escapeHtml(cleaned)}</code>`;
    }
  }

  if (KATEX_CACHE.size >= KATEX_CACHE_LIMIT) {
    // Evict oldest ~25% entries cleanly
    let drop = KATEX_CACHE_LIMIT >> 2;
    for (const k of KATEX_CACHE.keys()) {
      KATEX_CACHE.delete(k);
      if (--drop <= 0) break;
    }
  }
  KATEX_CACHE.set(cacheKey, html);
  return html;
}

function unescapeAttrText(str) {
  return str
    .replace(/&#10;/g, '\n')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

/** Replace deferred .katex-pending spans with cached KaTeX HTML for diff parity in updateReader. */
export function expandCachedPending(html, katexMacros) {
  if (!html || !html.includes('katex-pending')) return html;
  const sig = (katexMacros && katexMacros.__sig) || '0';
  return html.replace(
    /<span class="katex-pending" data-katex-src="([^"]*)" data-katex-d="([01])">[\s\S]*?<\/span>/g,
    (full, srcAttr, d) => {
      const key = `${sig}|${d === '1' ? 'D' : 'I'}|${unescapeAttrText(srcAttr)}`;
      const cached = KATEX_CACHE.get(key);
      return cached !== undefined ? cached : full;
    }
  );
}

/** Synchronously hydrate all deferred .katex-pending formulas inside a DOM subtree. */
export function hydrateMathIn(rootEl, katexMacros) {
  if (!rootEl || !window.katex) return 0;
  const nodes = rootEl.querySelectorAll('.katex-pending');
  if (!nodes.length) return 0;
  return hydrateNodes(nodes, katexMacros);
}

function hydrateNodes(nodes, katexMacros, deadline = Infinity) {
  const prevDefer = _deferMathActive;
  _deferMathActive = false;
  let count = 0;
  try {
    for (const node of nodes) {
      if (!node.isConnected && deadline !== Infinity) continue;
      const src = node.dataset.katexSrc;
      if (src == null) continue;
      const disp = node.dataset.katexD === '1';
      node.outerHTML = renderKatex(src, disp, katexMacros || {});
      count++;
      if (deadline !== Infinity && performance.now() >= deadline) break;
    }
  } finally {
    _deferMathActive = prevDefer;
  }
  return count;
}

/** Viewport-priority + idle background KaTeX hydrator for large papers. */
export function scheduleMathHydration(readerScroll, readerContent, katexMacros) {
  if (!window.katex) return () => {};
  const pending = new Map();
  const visible = new Set();
  // Scan once, observing each top-level block only once even for dense equations.
  for (const node of readerContent.querySelectorAll('.katex-pending')) {
    let block = node;
    while (block.parentElement !== readerContent) block = block.parentElement;
    if (!pending.has(block)) pending.set(block, []);
    pending.get(block).push(node);
  }
  if (!pending.size) return () => {};

  let timer, observer;
  function pump() {
    if (document.body.classList.contains('is-resizing')) {
      timer = setTimeout(pump, 120);
      return;
    }
    const deadline = performance.now() + 6;
    while (pending.size && performance.now() < deadline) {
      const block = visible.values().next().value ?? pending.keys().next().value;
      const nodes = pending.get(block);
      // A persistent iterator resumes midway through a long paragraph.
      if (block.isConnected) {
        hydrateNodes(nodes, katexMacros, deadline);
        if (performance.now() >= deadline) break;
      }
      observer?.unobserve(block);
      visible.delete(block);
      pending.delete(block);
    }
    if (pending.size) timer = setTimeout(pump, visible.size ? 8 : 28);
    else observer?.disconnect();
  }

  for (const [block, nodes] of pending) pending.set(block, nodes.values());
  if (typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting && pending.has(entry.target)) visible.add(entry.target);
        else visible.delete(entry.target);
      }
      if (visible.size) {
        clearTimeout(timer);
        pump();
      }
    }, {root: readerScroll, rootMargin: '1200px 0px'});
    for (const block of pending.keys()) observer.observe(block);
  }
  timer = setTimeout(pump, 60);
  return () => {
    clearTimeout(timer);
    observer?.disconnect();
    pending.clear();
    visible.clear();
  };
}

/** Extract header metadata (\title, \author, \addauthor, \keywords, \date, \titlethanks). */
function extractFrontMatter(clean) {
  const grab = (cmd) => {
    const match=new RegExp('\\\\'+cmd+'(?:\\[[^\\]]*\\])?\\s*\\{').exec(clean);
    if(!match)return '';
    const r=readBalanced(clean,match.index+match[0].length-1);
    return r ? r.content.trim() : '';
  };

  const title = grab('title');
  const date = grab('date');
  const keywords = grab('keywords');
  const thanks = grab('titlethanks');

  const authors = [];
  // Support \addauthor[email]{Name}{Affiliation} (myifcolog etc.)
  const addAuthorRe = /\\addauthor(?:\[([^\]]*)\])?\s*\{/g;
  let m;
  while ((m = addAuthorRe.exec(clean)) !== null) {
    const email = (m[1] || '').trim();
    const rName = readBalanced(clean, m.index + m[0].length - 1);
    if (!rName) continue;
    const p2 = skipWs(clean, rName.end);
    const rAff = readBalanced(clean, p2);
    authors.push({
      name: rName.content.trim(),
      affiliation: rAff ? rAff.content.trim() : '',
      email,
    });
  }
  if (!authors.length) {
    const rawAuthor = grab('author');
    if (rawAuthor) {
      rawAuthor
        .split(/\\and\b/)
        .map((a) => a.trim())
        .filter(Boolean)
        .forEach((a) => authors.push({ name: a.replace(/\\thanks\{[^}]*\}/g, '').trim(), affiliation: '', email: '' }));
    }
  }
  return { title, authors, date, keywords, thanks };
}

const DEFAULT_THEOREM_MAP = {
  theorem: { title: 'Theorem', style: 'theorem', shared: null, within: 'section' },
  lemma: { title: 'Lemma', style: 'lemma', shared: null, within: 'section' },
  proposition: { title: 'Proposition', style: 'proposition', shared: null, within: 'section' },
  corollary: { title: 'Corollary', style: 'corollary', shared: null, within: 'section' },
  definition: { title: 'Definition', style: 'definition', shared: null, within: 'section' },
  example: { title: 'Example', style: 'example', shared: null, within: 'section' },
  remark: { title: 'Remark', style: 'remark', shared: null, within: 'section' },
  claim: { title: 'Claim', style: 'lemma', shared: null, within: 'section' },
  fact: { title: 'Fact', style: 'lemma', shared: null, within: 'section' },
  axiom: { title: 'Axiom', style: 'definition', shared: null, within: 'section' },
  conjecture: { title: 'Conjecture', style: 'theorem', shared: null, within: 'section' },
};

const DISPLAY_MATH_ENVS = new Set([
  'equation', 'equation*', 'align', 'align*', 'gather', 'gather*',
  'multline', 'multline*', 'flalign', 'flalign*', 'eqnarray', 'eqnarray*',
]);

const FALLBACK_ENVS = new Set([
  'tikzpicture', 'tikzcd', 'forest', 'prooftree', 'bussproofs',
  'algorithm', 'algorithmic', 'lstlisting', 'minted', 'verbatim', 'pgfpicture',
]);

/**
 * Main entry: parse a full .tex document into structured rendered HTML + outline + blockMap + labelMap.
 */
export function parseLatexDocument(rawTex, projectMeta = {}, options = {}) {
  const prevDefer = _deferMathActive;
  const prevBudget = _eagerMathBudget;
  if (Number.isFinite(options.eagerMathBudget)) {
    _deferMathActive = true;
    _eagerMathBudget = options.eagerMathBudget;
  }
  try {
  const normTex = rawTex.replace(/\r\n/g, '\n');
  const lineStarts = buildLineStarts(normTex);
  const cleanTex = stripCommentsPreserveLines(normTex);
  const macroCtx = buildMacroContext(projectMeta.macros || []);
  const frontMatter = extractFrontMatter(cleanTex);

  // Merge default & preamble \newtheorem definitions
  const thmDefs = { ...DEFAULT_THEOREM_MAP };
  for (const nt of projectMeta.newtheorems || []) {
    const baseStyle = DEFAULT_THEOREM_MAP[nt.env]?.style || 'theorem';
    thmDefs[nt.env] = {
      title: nt.title || nt.env,
      style: baseStyle,
      starred: !!nt.starred,
      shared: nt.shared || null,
      within: nt.within || null,
    };
  }

  // Locate document body
  let bodyStart = 0;
  let bodyEnd = cleanTex.length;
  const beginDoc = cleanTex.match(/\\begin\{document\}/);
  if (beginDoc) {
    bodyStart = beginDoc.index + beginDoc[0].length;
    const endDoc = cleanTex.lastIndexOf('\\end{document}');
    if (endDoc > bodyStart) bodyEnd = endDoc;
  }

  const slides = /\\documentclass(?:\s*\[[^\]]*\])?\s*\{beamer\}|\\begin\{frame\}|\\frame\s*(?:\[|\{)/.test(cleanTex);
  let frameNo=0, titleSlide=false, chapter=0;
  // Counters
  const counters = {
    section: 0,
    subsection: 0,
    subsubsection: 0,
    table: 0,
    figure: 0,
    equation: 0,
    thms: {},
  };

  function nextTheoremNumber(envName) {
    const def = thmDefs[envName];
    if (!def || def.starred) return '';
    const counterKey = def.shared || envName;
    const rootDef = thmDefs[counterKey] || def;
    counters.thms[counterKey] = (counters.thms[counterKey] || 0) + 1;
    const num = counters.thms[counterKey];
    if (rootDef.within === 'section' && counters.section > 0) {
      return `${counters.section}.${num}`;
    }
    return String(num);
  }

  function resetSectionThms() {
    for (const key of Object.keys(thmDefs)) {
      const def = thmDefs[key];
      if (!def.shared && def.within === 'section') {
        counters.thms[key] = 0;
      }
    }
  }

  const outline = [];
  const blockMap = new Map();
  const labelMap = new Map(); // key -> { display, title, blockId, line, env, preview }
  const bibMap = new Map(); // key -> { label, index, text, blockId, line }

  // Pre-seed labels & bibitems from cross-file project metadata
  for (const l of projectMeta.labels || []) {
    if (!labelMap.has(l.key)) {
      labelMap.set(l.key, {
        display: l.key,
        title: l.section || l.env || l.key,
        blockId: null,
        line: l.line,
        file: l.file,
        env: l.env,
        preview: l.preview || '',
      });
    }
  }
  for (const [k, v] of Object.entries(projectMeta.bibitems || {})) {
    bibMap.set(k, { ...v });
  }

  let blockSeq = 0;
  let currentSectionTitle = '';

  function registerBlock({ startOffset, endOffset, env, label = '', section = '' }) {
    const id = `blk_${++blockSeq}`;
    const startLine = offsetToLine(lineStarts, startOffset);
    const endLine = offsetToLine(lineStarts, Math.max(startOffset, endOffset - 1));
    const rawSlice = normTex.slice(startOffset, endOffset).trim();
    const info = {
      id,
      startOffset,
      endOffset,
      startLine,
      endLine,
      env: env || 'paragraph',
      label,
      section: section || currentSectionTitle,
      rawTeX: rawSlice,
    };
    blockMap.set(id, info);
    return info;
  }

  /** Render inline LaTeX text (with math, formatting, refs, cites, macros). */
  function renderInline(str, ctx = {}) {
    let out = '';
    let i = 0;
    const n = str.length;

    while (i < n) {
      // Escaped special chars
      if (str[i] === '\\') {
        // Line break \\ or \\[2pt]
        if (str[i + 1] === '\\') {
          i += 2;
          if (str[i] === '[') {
            const opt = readBalanced(str, i, '[', ']');
            if (opt) i = opt.end;
          }
          out += '<br>';
          continue;
        }
        // Inline math \( ... \)
        if (str[i + 1] === '(') {
          const close = str.indexOf('\\)', i + 2);
          if (close !== -1) {
            const rawMath = str.slice(i, close + 2);
            const inner = str.slice(i + 2, close);
            out += `<span class="tex-math tex-math-inline" data-tex="${escapeAttr(rawMath)}">${renderKatex(inner, false, macroCtx.katexMacros)}</span>`;
            i = close + 2;
            continue;
          }
        }
        // Display math \[ ... \] appearing inline
        if (str[i + 1] === '[') {
          const close = str.indexOf('\\]', i + 2);
          if (close !== -1) {
            const rawMath = str.slice(i, close + 2);
            const inner = str.slice(i + 2, close);
            out += `<div class="tex-math tex-math-display" data-tex="${escapeAttr(rawMath)}">${renderKatex(inner, true, macroCtx.katexMacros)}</div>`;
            i = close + 2;
            continue;
          }
        }
        // Single-char escaped symbols
        if ('%$&#_{}'.includes(str[i + 1])) {
          out += escapeHtml(str[i + 1]);
          i += 2;
          continue;
        }
        if (str[i + 1] === ' ' || str[i + 1] === ',' || str[i + 1] === ';') {
          out += ' ';
          i += 2;
          continue;
        }
        if (str[i + 1] === '!') {
          i += 2;
          continue;
        }
        if (str[i + 1] === '-') {
          i += 2;
          continue;
        }
        // Accents like \'{a}, \"{u}
        if ("'`\"^~".includes(str[i + 1])) {
          const accMatch = str.slice(i).match(/^\\['`"^~]\{?[A-Za-z]\}?/);
          if (accMatch) {
            out += escapeHtml(decodeLatexAccents(accMatch[0]));
            i += accMatch[0].length;
            continue;
          }
        }

        // Named command \foo
        const cm = str.slice(i).match(/^\\([A-Za-z@]+)\*?/);
        if (cm) {
          const fullCmd = cm[0];
          const cmd = cm[1];
          let next = i + fullCmd.length;

          // Ignore layout/no-op commands
          if (
            ['thmlist', 'noindent', 'centering', 'raggedright', 'arraybackslash',
             'footnotesize', 'small', 'normalsize', 'large', 'Large', 'scriptsize',
             'bfseries', 'itshape', 'rmfamily', 'sffamily', 'ttfamily', 'par',
             'newline', 'hfill', 'vfill', 'bigskip', 'medskip', 'smallskip',
             'newpage', 'clearpage', 'pagebreak', 'nobreak', 'maketitle',
             'tableofcontents', 'qedhere'].includes(cmd)
          ) {
            if (cmd === 'newline') out += '<br>';
            i = next;
            continue;
          }
          if (['vspace', 'hspace', 'setlength', 'renewcommand', 'addlinespace'].includes(cmd)) {
            if (str[next] === '[') {
              const r0 = readBalanced(str, next, '[', ']');
              if (r0) next = r0.end;
            }
            const r1 = readBalanced(str, next);
            if (r1) {
              next = r1.end;
              if (cmd === 'setlength' || cmd === 'renewcommand') {
                const r2 = readBalanced(str, skipWs(str, next));
                if (r2) next = r2.end;
              }
            }
            i = next;
            continue;
          }

          // \texorpdfstring{tex}{pdf}
          if (cmd === 'texorpdfstring') {
            const r1 = readBalanced(str, skipWs(str, next));
            if (r1) {
              const r2 = readBalanced(str, skipWs(str, r1.end));
              out += renderInline(r1.content, ctx);
              i = r2 ? r2.end : r1.end;
              continue;
            }
          }

          // Formatting commands
          if (['emph', 'textit', 'textsl'].includes(cmd)) {
            const r = readBalanced(str, skipWs(str, next));
            if (r) {
              out += `<em>${renderInline(r.content, ctx)}</em>`;
              i = r.end;
              continue;
            }
          }
          if (['textbf', 'mathbf'].includes(cmd)) {
            const r = readBalanced(str, skipWs(str, next));
            if (r) {
              out += `<strong>${renderInline(r.content, ctx)}</strong>`;
              i = r.end;
              continue;
            }
          }
          if (['texttt', 'verb'].includes(cmd)) {
            const r = readBalanced(str, skipWs(str, next));
            if (r) {
              out += `<code class="tex-tt">${escapeHtml(r.content)}</code>`;
              i = r.end;
              continue;
            }
          }
          if (['textup', 'textrm', 'text', 'mbox'].includes(cmd)) {
            const r = readBalanced(str, skipWs(str, next));
            if (r) {
              out += `<span class="tex-upright">${renderInline(r.content, ctx)}</span>`;
              i = r.end;
              continue;
            }
          }
          if (cmd === 'textsc') {
            const r = readBalanced(str, skipWs(str, next));
            if (r) {
              out += `<span class="tex-sc">${renderInline(r.content, ctx)}</span>`;
              i = r.end;
              continue;
            }
          }
          if (cmd === 'textsf') {
            const r = readBalanced(str, skipWs(str, next));
            if (r) {
              out += `<span class="tex-sf">${renderInline(r.content, ctx)}</span>`;
              i = r.end;
              continue;
            }
          }
          if (cmd === 'underline') {
            const r = readBalanced(str, skipWs(str, next));
            if (r) {
              out += `<u>${renderInline(r.content, ctx)}</u>`;
              i = r.end;
              continue;
            }
          }
          if (cmd === 'textcolor') {
            const rCol = readBalanced(str, skipWs(str, next));
            if (rCol) {
              const rTxt = readBalanced(str, skipWs(str, rCol.end));
              if (rTxt) {
                out += `<span class="tex-colored">${renderInline(rTxt.content, ctx)}</span>`;
                i = rTxt.end;
                continue;
              }
            }
          }
          if (cmd === 'url') {
            const r = readBalanced(str, skipWs(str, next));
            if (r) {
              const href = r.content.trim();
              out += `<a class="tex-url" href="${escapeAttr(href)}" target="_blank" rel="noopener">${escapeHtml(href)}</a>`;
              i = r.end;
              continue;
            }
          }
          if (cmd === 'href') {
            const rUrl = readBalanced(str, skipWs(str, next));
            if (rUrl) {
              const rTxt = readBalanced(str, skipWs(str, rUrl.end));
              if (rTxt) {
                out += `<a class="tex-url" href="${escapeAttr(rUrl.content.trim())}" target="_blank" rel="noopener">${renderInline(rTxt.content, ctx)}</a>`;
                i = rTxt.end;
                continue;
              }
            }
          }
          if (cmd === 'footnote') {
            const r = readBalanced(str, skipWs(str, next));
            if (r) {
              out += `<span class="tex-footnote" title="${escapeAttr(r.content)}"><sup>*</sup><span class="tex-footnote-pop">${renderInline(r.content, ctx)}</span></span>`;
              i = r.end;
              continue;
            }
          }
          if (cmd === 'tnote') {
            const r = readBalanced(str, skipWs(str, next));
            if (r) {
              out += `<sup class="tex-tnote">${escapeHtml(r.content)}</sup>`;
              i = r.end;
              continue;
            }
          }
          if (cmd === 'label') {
            const r = readBalanced(str, skipWs(str, next));
            if (r) {
              i = r.end;
              continue;
            }
          }
          if (cmd === 'ref' || cmd === 'eqref' || cmd === 'pageref' || cmd === 'autoref' || cmd === 'cref' || cmd === 'Cref') {
            const r = readBalanced(str, skipWs(str, next));
            if (r) {
              const key = r.content.trim();
              const isEq = cmd === 'eqref';
              out += `<a class="tex-ref" data-ref-key="${escapeAttr(key)}" data-ref-eq="${isEq ? '1' : '0'}" href="#label-${escapeAttr(key)}">${isEq ? '(' : ''}<span class="tex-ref-val">${escapeHtml(key)}</span>${isEq ? ')' : ''}</a>`;
              i = r.end;
              continue;
            }
          }
          if (cmd === 'cite' || cmd === 'citep' || cmd === 'citet' || cmd === 'nocite') {
            let optNote = '';
            let p = skipWs(str, next);
            if (str[p] === '[') {
              const ro = readBalanced(str, p, '[', ']');
              if (ro) {
                optNote = ro.content.trim();
                p = skipWs(str, ro.end);
              }
            }
            const r = readBalanced(str, p);
            if (r) {
              const keys = r.content.split(',').map((k) => k.trim()).filter(Boolean);
              const links = keys
                .map(
                  (k) =>
                    `<a class="tex-cite" data-cite-key="${escapeAttr(k)}" href="#bib-${escapeAttr(k)}">${escapeHtml(k)}</a>`
                )
                .join(', ');
              const noteHtml = optNote ? `, ${renderInline(optNote, ctx)}` : '';
              out += `<span class="tex-cite-group">[${links}${noteHtml}]</span>`;
              i = r.end;
              continue;
            }
          }

          // Text-mode \ensuremath custom macros (e.g. \LMM, \HMM, \FOLST)
          if (macroCtx.ensureMathMacros.has(fullCmd)) {
            out += `<span class="tex-math tex-math-inline" data-tex="${escapeAttr(fullCmd)}">${renderKatex(fullCmd, false, macroCtx.katexMacros)}</span>`;
            i = next;
            continue;
          }

          if (cmd === 'ensuremath') {
            const r = readBalanced(str, skipWs(str, next));
            if (r) {
              const raw = `\\ensuremath{${r.content}}`;
              out += `<span class="tex-math tex-math-inline" data-tex="${escapeAttr(raw)}">${renderKatex(r.content, false, macroCtx.katexMacros)}</span>`;
              i = r.end;
              continue;
            }
          }

          // Special text symbols
          if (cmd === 'LaTeX') { out += 'LaTeX'; i = next; continue; }
          if (cmd === 'TeX') { out += 'TeX'; i = next; continue; }
          if (cmd === 'ldots' || cmd === 'dots') { out += '…'; i = next; continue; }
          if (cmd === 'textendash') { out += '–'; i = next; continue; }
          if (cmd === 'textemdash') { out += '—'; i = next; continue; }
          if (cmd === 'S') { out += '§'; i = next; continue; }

          // Unknown command: if it takes a single brace arg, render inner; else render muted cmd
          i = next;
          if (str[i] === '{') {
            const r = readBalanced(str, i);
            if (r) {
              out += renderInline(r.content, ctx);
              i = r.end;
              continue;
            }
          }
          continue;
        }
      }

      // Display math $$ ... $$
      if (str[i] === '$' && str[i + 1] === '$') {
        let close = -1;
        for (let j = i + 2; j < n - 1; j++) {
          if (str[j] === '\\') { j++; continue; }
          if (str[j] === '$' && str[j + 1] === '$') { close = j; break; }
        }
        if (close !== -1) {
          const rawMath = str.slice(i, close + 2);
          const inner = str.slice(i + 2, close);
          out += `<div class="tex-math tex-math-display" data-tex="${escapeAttr(rawMath)}">${renderKatex(inner, true, macroCtx.katexMacros)}</div>`;
          i = close + 2;
          continue;
        }
      }

      // Inline math $ ... $
      if (str[i] === '$') {
        let close = -1;
        for (let j = i + 1; j < n; j++) {
          if (str[j] === '\\') { j++; continue; }
          if (str[j] === '$') { close = j; break; }
        }
        if (close !== -1) {
          const rawMath = str.slice(i, close + 1);
          const inner = str.slice(i + 1, close);
          out += `<span class="tex-math tex-math-inline" data-tex="${escapeAttr(rawMath)}">${renderKatex(inner, false, macroCtx.katexMacros)}</span>`;
          i = close + 1;
          continue;
        }
      }

      // Typography
      if (str.startsWith('---', i)) { out += '—'; i += 3; continue; }
      if (str.startsWith('--', i)) { out += '–'; i += 2; continue; }
      if (str.startsWith('``', i)) { out += '“'; i += 2; continue; }
      if (str.startsWith("''", i)) { out += '”'; i += 2; continue; }
      if (str[i] === '~') { out += '&nbsp;'; i++; continue; }

      // Bare braces grouping { ... }
      if (str[i] === '{') {
        const r = readBalanced(str, i);
        if (r) {
          out += renderInline(r.content, ctx);
          i = r.end;
          continue;
        }
      }
      if (str[i] === '}') {
        i++;
        continue;
      }

      // Normal character
      out += escapeHtml(str[i]);
      i++;
    }
    return out;
  }

  /** Split a tabular body on unescaped \\ outside braces, and each row on &. */
  function splitOutsideBraces(str, sep) {
    const parts = [];
    let cur = '';
    let depth = 0;
    let inMath = false;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === '\\') {
        if (sep === '\\\\' && str[i + 1] === '\\' && depth === 0 && !inMath) {
          parts.push(cur);
          cur = '';
          i++;
          // Skip optional [2pt]
          if (str[i + 1] === '[') {
            const opt = readBalanced(str, i + 1, '[', ']');
            if (opt) i = opt.end - 1;
          }
          continue;
        }
        cur += ch + (str[i + 1] || '');
        i++;
        continue;
      }
      if (ch === '$') inMath = !inMath;
      if (ch === '{') depth++;
      else if (ch === '}' && depth > 0) depth--;
      if (sep === '&' && ch === '&' && depth === 0 && !inMath) {
        parts.push(cur);
        cur = '';
        continue;
      }
      cur += ch;
    }
    if (cur.trim()) parts.push(cur);
    return parts;
  }

  /** Render table environment (supports tabular, tabularx, threeparttable, booktabs, tablenotes). */
  function renderTableEnv(body, block) {
    counters.table += 1;
    const tabNum = counters.table;
    let captionHtml = '';
    let labelKey = '';

    const capIdx = body.indexOf('\\caption');
    if (capIdx !== -1) {
      let p = capIdx + '\\caption'.length;
      p = skipWs(body, p);
      if (body[p] === '[') {
        const ro = readBalanced(body, p, '[', ']');
        if (ro) p = skipWs(body, ro.end);
      }
      const rc = readBalanced(body, p);
      if (rc) captionHtml = renderInline(rc.content);
    }
    const lm = body.match(/\\label\{([^}]+)\}/);
    if (lm) {
      labelKey = lm[1].trim();
      block.label = labelKey;
      labelMap.set(labelKey, {
        display: String(tabNum),
        title: `Table ${tabNum}`,
        blockId: block.id,
        line: block.startLine,
        env: 'table',
        preview: captionHtml || `Table ${tabNum}`,
      });
    }

    // Extract tabular or tabularx content
    let tableHtml = '';
    const tabMatch = body.match(/\\begin\{(tabularx?)\}/);
    if (tabMatch) {
      const env = tabMatch[1];
      let p = tabMatch.index + tabMatch[0].length;
      const endInfo = findMatchingEnd(body, p, env);
      if (endInfo) {
        // Skip width arg for tabularx
        p = skipWs(body, p);
        if (env === 'tabularx') {
          const rw = readBalanced(body, p);
          if (rw) p = skipWs(body, rw.end);
        }
        // Skip optional alignment [t]/[c]/[b]
        if (body[p] === '[') {
          const ra = readBalanced(body, p, '[', ']');
          if (ra) p = skipWs(body, ra.end);
        }
        // Skip column spec {...}
        const rcol = readBalanced(body, p);
        if (rcol) p = rcol.end;
        const inner = body.slice(p, endInfo.bodyEnd);
        const rawRows = splitOutsideBraces(inner, '\\\\');
        const rowsHtml = [];
        let seenMidrule = false;

        for (let rIdx = 0; rIdx < rawRows.length; rIdx++) {
          let rowStr = rawRows[rIdx];
          const hasMid = /\\midrule|\\hline/.test(rowStr);
          const isOnlyRule = !rowStr
            .replace(/\\(toprule|midrule|bottomrule|hline|cline\{[^}]*\}|addlinespace(?:\[[^\]]*\])?)/g, '')
            .trim();
          if (isOnlyRule) {
            if (hasMid) seenMidrule = true;
            continue;
          }
          const cleanedRow = rowStr
            .replace(/\\(toprule|midrule|bottomrule|hline|cline\{[^}]*\}|addlinespace(?:\[[^\]]*\])?)/g, '')
            .trim();
          const cells = splitOutsideBraces(cleanedRow, '&');
          const isHeader = rIdx === 0 || (!seenMidrule && rowsHtml.length === 0);
          const tag = isHeader ? 'th' : 'td';
          const cellsHtml = cells
            .map((cell) => {
              let c = cell.trim();
              let colspan = 1;
              const mc = c.match(/^\\multicolumn\{(\d+)\}\{[^}]*\}\{/);
              if (mc) {
                colspan = parseInt(mc[1], 10) || 1;
                const rb = readBalanced(c, mc[0].length - 1);
                if (rb) c = rb.content;
              }
              return `<${tag}${colspan > 1 ? ` colspan="${colspan}"` : ''}>${renderInline(c)}</${tag}>`;
            })
            .join('');
          rowsHtml.push(`<tr${hasMid ? ' class="row-rule-above"' : ''}>${cellsHtml}</tr>`);
          if (isHeader) seenMidrule = true;
        }
        tableHtml = `<div class="tex-table-scroll"><table class="tex-table"><tbody>${rowsHtml.join('')}</tbody></table></div>`;
      }
    }

    // Tablenotes
    let notesHtml = '';
    const tnMatch = body.match(/\\begin\{tablenotes\}(?:\[[^\]]*\])?([\s\S]*?)\\end\{tablenotes\}/);
    if (tnMatch) {
      const items = tnMatch[1].split(/\\item/).slice(1);
      const renderedNotes = items
        .map((it) => {
          let label = '';
          let rest = it.trim();
          if (rest.startsWith('[')) {
            const rb = readBalanced(rest, 0, '[', ']');
            if (rb) {
              label = rb.content;
              rest = rest.slice(rb.end).trim();
            }
          }
          return `<div class="tex-tablenote">${label ? `<sup>${escapeHtml(label)}</sup> ` : ''}${renderInline(rest)}</div>`;
        })
        .join('');
      notesHtml = `<div class="tex-tablenotes">${renderedNotes}</div>`;
    }

    const labelAttr = labelKey ? ` id="label-${escapeAttr(labelKey)}"` : '';
    return `
      <figure class="tex-block tex-table-block" data-block-id="${block.id}" data-line-start="${block.startLine}" data-line-end="${block.endLine}" data-env="table"${labelAttr}>
        <div class="block-gutter-actions">
          <button class="gutter-btn" data-action="jump-source" data-line="${block.startLine}" title="定位源码 L${block.startLine}">L${block.startLine}</button>
        </div>
        ${captionHtml ? `<figcaption class="tex-caption"><strong>Table ${tabNum}.</strong> ${captionHtml}</figcaption>` : ''}
        ${tableHtml || `<pre class="tex-fallback-code">${escapeHtml(block.rawTeX)}</pre>`}
        ${notesHtml}
      </figure>
    `;
  }

  /** Render figure environment (graceful fallback for TikZ with caption & collapsible code). */
  function renderFigureEnv(body, block) {
    counters.figure += 1;
    const figNum = counters.figure;
    let captionHtml = '';
    let labelKey = '';

    const capIdx = body.indexOf('\\caption');
    if (capIdx !== -1) {
      let p = skipWs(body, capIdx + '\\caption'.length);
      if (body[p] === '[') {
        const ro = readBalanced(body, p, '[', ']');
        if (ro) p = skipWs(body, ro.end);
      }
      const rc = readBalanced(body, p);
      if (rc) captionHtml = renderInline(rc.content);
    }
    const lm = body.match(/\\label\{([^}]+)\}/);
    if (lm) {
      labelKey = lm[1].trim();
      block.label = labelKey;
      labelMap.set(labelKey, {
        display: String(figNum),
        title: `Figure ${figNum}`,
        blockId: block.id,
        line: block.startLine,
        env: 'figure',
        preview: captionHtml || `Figure ${figNum}`,
      });
    }

    const hasTikz = /\\begin\{tikzpicture\}/.test(body);
    const badge = hasTikz ? 'TikZ 矢量图（前端降级源码卡片）' : 'Figure 图形环境';
    const labelAttr = labelKey ? ` id="label-${escapeAttr(labelKey)}"` : '';

    return `
      <figure class="tex-block tex-figure-block" data-block-id="${block.id}" data-line-start="${block.startLine}" data-line-end="${block.endLine}" data-env="figure"${labelAttr}>
        <div class="block-gutter-actions">
          <button class="gutter-btn" data-action="jump-source" data-line="${block.startLine}" title="定位源码 L${block.startLine}">L${block.startLine}</button>
        </div>
        <div class="tex-fallback-card">
          <div class="tex-fallback-header">
            <span class="tex-fallback-badge">${badge}</span>
            <span class="tex-fallback-lines">L${block.startLine}–L${block.endLine}</span>
          </div>
          <details class="tex-fallback-details">
            <summary>展开查看完整图形源码（支持划词或整块批注）</summary>
            <pre class="tex-fallback-code">${escapeHtml(block.rawTeX)}</pre>
          </details>
        </div>
        ${captionHtml ? `<figcaption class="tex-caption"><strong>Figure ${figNum}.</strong> ${captionHtml}</figcaption>` : ''}
      </figure>
    `;
  }

  /** Format an enumitem label pattern like (NB\arabic*) for 1-based idx. */
  function formatEnumLabel(pattern, idx) {
    const toRoman = (num, upper) => {
      const map = [[10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
      let res = '';
      let n = num;
      for (const [v, s] of map) { while (n >= v) { res += s; n -= v; } }
      return upper ? res.toUpperCase() : res;
    };
    const toAlpha = (num, upper) => String.fromCharCode((upper ? 64 : 96) + ((num - 1) % 26) + 1);
    return pattern
      .replace(/\\arabic\*/g, String(idx))
      .replace(/\\roman\*/g, toRoman(idx, false))
      .replace(/\\Roman\*/g, toRoman(idx, true))
      .replace(/\\alph\*/g, toAlpha(idx, false))
      .replace(/\\Alph\*/g, toAlpha(idx, true));
  }

  /** Render enumerate / itemize / description lists (supports nesting). */
  function renderListEnv(envName, body, baseOffset, block) {
    let p = skipWs(body, 0);
    let labelPattern = null;
    if (body[p] === '[') {
      const opt = readBalanced(body, p, '[', ']');
      if (opt) {
        p = opt.end;
        const lm = opt.content.match(/label\s*=\s*(?:\{([^}]+)\}|([^,\]]+))/);
        if (lm) labelPattern = (lm[1] || lm[2] || '').trim();
      }
    }

    // Split top-level \item occurrences (ignoring nested lists)
    const itemStarts = [];
    let depth = 0;
    const tokenRe = /\\begin\{(enumerate|itemize|description)\}|\\end\{(enumerate|itemize|description)\}|\\item\b/g;
    tokenRe.lastIndex = p;
    let m;
    while ((m = tokenRe.exec(body)) !== null) {
      if (m[1]) depth++;
      else if (m[2]) depth = Math.max(0, depth - 1);
      else if (depth === 0) {
        itemStarts.push(m.index);
      }
    }

    const itemsHtml = itemStarts.map((st, idx) => {
      const end = idx + 1 < itemStarts.length ? itemStarts[idx + 1] : body.length;
      let labelLength=0;
      let itemBody = body.slice(st + '\\item'.length, end);
      let customMarker = '';
      const trimmedStart = skipWs(itemBody, 0);
      if (itemBody[trimmedStart] === '[') {
        const ro = readBalanced(itemBody, trimmedStart, '[', ']');
        if (ro) {
          customMarker = renderInline(ro.content);
          labelLength=ro.end;
          itemBody = itemBody.slice(ro.end);
        }
      } else if (labelPattern) {
        customMarker = renderInline(formatEnumLabel(labelPattern, idx + 1));
      }

      const itemInnerHtml = parseBlocks(itemBody, baseOffset + st + labelLength + '\\item'.length, true);
      if (customMarker) {
        return `<li class="tex-list-item has-custom-marker"><span class="tex-item-marker">${customMarker}</span><div class="tex-item-body">${itemInnerHtml}</div></li>`;
      }
      return `<li class="tex-list-item">${itemInnerHtml}</li>`;
    });

    const tag = envName === 'enumerate' && !labelPattern ? 'ol' : 'ul';
    const cls = labelPattern || envName === 'description' ? 'tex-list tex-list-custom' : `tex-list tex-list-${envName}`;
    return `
      <${tag} class="tex-block ${cls}" data-block-id="${block.id}" data-line-start="${block.startLine}" data-line-end="${block.endLine}" data-env="${envName}">
        ${itemsHtml.join('')}
      </${tag}>
    `;
  }

  /** Render thebibliography environment cleanly. */
  function renderBibliography(body, block) {
    const pattern = /\\bibitem(?:\[([^\]]*)\])?\{([^}]+)\}/g;
    const matches = [...body.matchAll(pattern)];
    const entries = matches.map((m, idx) => {
      const opt = m[1] ? m[1].trim() : null;
      const key = m[2].trim();
      const start = m.index + m[0].length;
      const end = idx + 1 < matches.length ? matches[idx + 1].index : body.length;
      const rawEntry = body.slice(start, end).trim();
      const label = opt || String(idx + 1);
      const rendered = renderInline(rawEntry);
      bibMap.set(key, {
        key,
        index: idx + 1,
        label,
        text: rawEntry.replace(/\s+/g, ' '),
        html: rendered,
        blockId: block.id,
        line: block.startLine,
      });
      return `<li class="tex-bib-item" id="bib-${escapeAttr(key)}"><span class="tex-bib-num">[${escapeHtml(label)}]</span><span class="tex-bib-text">${rendered}</span></li>`;
    });

    outline.push({
      id: block.id,
      level: 1,
      title: 'References',
      line: block.startLine,
      kind: 'section',
    });

    return `
      <section class="tex-block tex-bib-section" data-block-id="${block.id}" data-line-start="${block.startLine}" data-line-end="${block.endLine}" data-env="thebibliography">
        <h2 class="tex-h1">References</h2>
        <ol class="tex-bib-list">${entries.join('')}</ol>
      </section>
    `;
  }

  // Keep source offsets unchanged when showing the union of overlay steps.
  function flattenSteps(text){
    const blank=m=>m.replace(/[^\n]/g,' ');
    return text.replace(/\\pause\b(?:\[\d+\])?|\\(?:only|uncover|visible|onslide|action)\*?<[^>\n]*>/g,blank)
      .replace(/(\\(?:item|alert|textbf|emph))(<[^>\n]*>)/g,(_,cmd,spec)=>cmd+blank(spec));
  }

  function slideBlock(block,kind,raw,offset){
    let body=flattenSteps(raw), at=skipWs(body,0);
    const take=(open='{',close='}')=>{
      const part=readBalanced(body,at,open,close);
      if(!part)return '';
      at=skipWs(body,part.end);
      return part.content;
    };
    take('<','>');take('[',']');take('<','>');take('[',']');
    let title='',subtitle='';
    if(kind==='frame'||kind.endsWith('block'))title=take();
    if(kind==='frame'&&title)subtitle=take();
    if(kind==='column')take();
    if(kind==='frame'){
      for(const cmd of ['frametitle','framesubtitle']){
        const m=new RegExp('\\\\'+cmd+'(?:<[^>]*>)?(?:\\[[^\\]]*\\])?\\s*\\{').exec(body);
        if(!m)continue;
        const group=readBalanced(body,m.index+m[0].length-1);
        if(!group)continue;
        if(cmd==='frametitle')title=group.content;else subtitle=group.content;
        body=body.slice(0,m.index)+body.slice(m.index,group.end).replace(/[^\n]/g,' ')+body.slice(group.end);
      }
    }
    const attrs=' data-block-id="'+block.id+'" data-line-start="'+block.startLine+'" data-line-end="'+block.endLine+'" data-env="'+kind+'"';
    const inner=(start,end)=>parseBlocks(body.slice(start,end),offset+start,true);
    if(kind==='frame'){
      const num=++frameNo, cover=/\\(?:titlepage|maketitle)\b/.test(body);
      const heading=title||(cover?frontMatter.title||'标题页':/\\tableofcontents\b/.test(body)?'目录':'');
      const plain=heading.replace(/\\[a-zA-Z]+\{([^}]*)\}/g,'$1').trim();
      outline.push({id:block.id,level:2,kind,line:block.startLine,title:'第 '+num+' 帧'+(plain?' · '+plain:'')});
      if(cover)titleSlide=true;
      body=body.replace(/\\(?:titlepage|maketitle)\b/g,m=>' '.repeat(m.length));
      const toc=/\\tableofcontents\b/.test(body)?'<ol>'+Array.from(cleanTex.matchAll(/\\section(?:\[[^\]]*\])?\{([^}]*)\}/g),m=>'<li>'+renderInline(m[1])+'</li>').join('')+'</ol>':'';
      return '<section class="tex-block deck-frame"'+attrs+'><small>FRAME '+num+'</small>'+
        (cover&&headerHtml?headerHtml:'<h3>'+renderInline(heading)+'</h3>')+
        (subtitle?'<div class="deck-sub">'+renderInline(subtitle)+'</div>':'')+toc+inner(at)+'</section>';
    }
    if(kind==='columns'){
      const cols=[...body.matchAll(/\\column(?:\[[^\]]*\])?\{[^}]*\}/g)];
      if(cols.length)return '<div class="deck-columns"'+attrs+'>'+cols.map((m,i)=>'<div>'+inner(m.index+m[0].length,cols[i+1]?.index)+'</div>').join('')+'</div>';
    }
    return '<div class="deck-'+kind+'"'+attrs+'>'+(title?'<strong>'+renderInline(title)+'</strong>':'')+inner(at)+'</div>';
  }

  /** Recursive block parser for document body and nested environments. */
  function parseBlocks(slice, baseOffset, isNested = false) {
    const chunks = [];
    let pos = 0;
    const n = slice.length;

    const emitSingleParagraph = (rawPara, pStart, pEnd) => {
      const trimmed = rawPara.trim();
      if (!trimmed) return;
      // Skip stray pure declarations like \maketitle, \label{...}, \allowdisplaybreaks
      const strippedCheck = trimmed
        .replace(/\\label\{[^}]*\}/g, '')
        .replace(/\\addcontentsline\{[^}]*\}\{[^}]*\}\{[^}]*\}/g, '')
        .replace(/\\(frontmatter|mainmatter|backmatter|maketitle|centering|noindent|thmlist|newpage|clearpage|tableofcontents)\b/g, '')
        .trim();
      if (!strippedCheck) return;

      const block = registerBlock({
        startOffset: baseOffset + pStart,
        endOffset: baseOffset + pEnd,
        env: 'paragraph',
      });
      if (isNested) {
        chunks.push(`<div class="tex-nested-p" data-block-id="${block.id}" data-line-start="${block.startLine}" data-line-end="${block.endLine}">${renderInline(trimmed)}</div>`);
      } else {
        chunks.push(`
          <div class="tex-block tex-p" data-block-id="${block.id}" data-line-start="${block.startLine}" data-line-end="${block.endLine}" data-env="paragraph">
            <div class="block-gutter-actions">
              <button class="gutter-btn" data-action="jump-source" data-line="${block.startLine}" title="定位源码 L${block.startLine}">L${block.startLine}</button>
            </div>
            <p>${renderInline(trimmed)}</p>
          </div>
        `);
      }
    };

    const flushParagraph = (rawPara, pStart, pEnd) => {
      // Also split explicit \par paragraph breaks inside a chunk
      const parRe = /\\par(?![A-Za-z])/g;
      let lastIdx = 0;
      let m;
      let hadPar = false;
      while ((m = parRe.exec(rawPara)) !== null) {
        hadPar = true;
        emitSingleParagraph(rawPara.slice(lastIdx, m.index), pStart + lastIdx, pStart + m.index);
        lastIdx = m.index + m[0].length;
      }
      if (hadPar) {
        emitSingleParagraph(rawPara.slice(lastIdx), pStart + lastIdx, pEnd);
      } else {
        emitSingleParagraph(rawPara, pStart, pEnd);
      }
    };

    let paraStart = -1;
    let paraBufEnd = 0;

    const closeParaIfOpen = () => {
      if (paraStart !== -1) {
        flushParagraph(slice.slice(paraStart, paraBufEnd), paraStart, paraBufEnd);
        paraStart = -1;
      }
    };

    // Sticky ('y') regexes avoid O(N^2) slice.slice(pos) string copying on large .tex files
    const reBlankLine = /[ \t]*\n/y;
    const reHorizWs = /[ \t]+/y;
    const reMetaCmd = /\\(title|author|date|titlerunning|authorrunning|titlethanks|keywords|addcontentsline)\b/y;
    const reSecCmd = /\\(part|chapter|section|subsection|subsubsection|paragraph)(\*?)(?:\[[^\]]*\])?\s*\{/y;
    const reLabelAt = /\\label\{([^}]+)\}/y;
    const reBeginEnv = /\\begin\{([^}]+)\}/y;
    const reInputCmd = /\\(input|include)\{([^}]+)\}/y;

    while (pos < n) {
      // A blank line ends the current paragraph (while a %-comment-only line in LaTeX does not)
      reBlankLine.lastIndex = pos;
      const blankLineMatch = reBlankLine.exec(slice);
      if (blankLineMatch) {
        const origLineSeg = normTex.slice(baseOffset + pos, baseOffset + pos + blankLineMatch[0].length);
        const isCommentOnlyLine = origLineSeg.includes('%');
        if (!isCommentOnlyLine) {
          closeParaIfOpen();
        }
        pos += blankLineMatch[0].length;
        continue;
      }

      // Skip leading horizontal spaces before checking block-level constructs
      reHorizWs.lastIndex = pos;
      const wsMatch = reHorizWs.exec(slice);
      const peekPos = wsMatch ? pos + wsMatch[0].length : pos;
      if (peekPos >= n) {
        closeParaIfOpen();
        break;
      }

      if(slides && slice.startsWith('\\frame',peekPos)){
        const match=/^\\frame\b(?:<[^>]*>)?(?:\[[^\]]*\])?\s*\{/.exec(slice.slice(peekPos));
        if(match){
          const start=peekPos+match[0].length;
          const group=readBalanced(slice,start-1);
          if(group){
            closeParaIfOpen();
            const block=registerBlock({startOffset:baseOffset+peekPos,endOffset:baseOffset+group.end,env:'frame'});
            chunks.push(slideBlock(block,'frame',group.content,baseOffset+start));
            pos=group.end;continue;
          }
        }
      }
      // 0. Skip front-matter declarations placed inside \begin{document} (already rendered in paper-header)
      reMetaCmd.lastIndex = peekPos;
      const metaCmdMatch = slice.charCodeAt(peekPos) === 92 ? reMetaCmd.exec(slice) : null;
      if (metaCmdMatch) {
        let p = skipWs(slice, peekPos + metaCmdMatch[0].length);
        const expectedArgs = metaCmdMatch[1] === 'addcontentsline' ? 3 : 1;
        let ok = true;
        for (let a = 0; a < expectedArgs; a++) {
          const rArg = readBalanced(slice, p);
          if (!rArg) { ok = false; break; }
          p = skipWs(slice, rArg.end);
        }
        if (ok) {
          closeParaIfOpen();
          pos = p;
          continue;
        }
      }

      // 1. Part / Section / Subsection / Subsubsection / Paragraph headings
      reSecCmd.lastIndex = peekPos;
      const secMatch = slice.charCodeAt(peekPos) === 92 ? reSecCmd.exec(slice) : null;
      if (secMatch) {
        closeParaIfOpen();
        const kind = secMatch[1];
        const starred = !!secMatch[2];
        const braceStart = peekPos + secMatch[0].length - 1;
        const rTitle = readBalanced(slice, braceStart);
        if (rTitle) {
          let endPos = rTitle.end;
          // Look ahead for immediate \label{...}
          let labelKey = '';
          const afterWs = skipWs(slice, endPos);
          reLabelAt.lastIndex = afterWs;
          const lm = reLabelAt.exec(slice);
          if (lm) {
            labelKey = lm[1].trim();
            endPos = afterWs + lm[0].length;
          }

          let numberPrefix = '';
          let level = 1;
          if (kind === 'chapter') {
            counters.section=counters.subsection=counters.subsubsection=0;
            if(!starred)numberPrefix=String(++chapter);
          } else if (kind === 'part') {
            level = 1;
            numberPrefix = '';
          } else if (kind === 'section') {
            level = 1;
            if (!starred) {
              counters.section += 1;
              counters.subsection = 0;
              counters.subsubsection = 0;
              resetSectionThms();
              numberPrefix = `${counters.section}`;
            }
          } else if (kind === 'subsection') {
            level = 2;
            if (!starred) {
              counters.subsection += 1;
              counters.subsubsection = 0;
              numberPrefix = `${counters.section}.${counters.subsection}`;
            }
          } else if (kind === 'subsubsection') {
            level = 3;
            if (!starred) {
              counters.subsubsection += 1;
              numberPrefix = `${counters.section}.${counters.subsection}.${counters.subsubsection}`;
            }
          } else {
            level = 4;
          }

          if(chapter && /^(sub)*section$/.test(kind)){
            if(numberPrefix)numberPrefix=chapter+'.'+numberPrefix;
            level=Math.min(3,level+1);
          }
          const renderedTitle = renderInline(rTitle.content);
          const plainTitle = rTitle.content
            .replace(/\\texorpdfstring\{([^}]*)\}\{([^}]*)\}/g, '$2')
            .replace(/\\[A-Za-z]+\{([^}]*)\}/g, '$1')
            .replace(/\$+/g, '')
            .trim();
          if (level <= 2) {
            currentSectionTitle = numberPrefix ? `${numberPrefix} ${plainTitle}` : plainTitle;
          }

          const block = registerBlock({
            startOffset: baseOffset + peekPos,
            endOffset: baseOffset + endPos,
            env: kind,
            label: labelKey,
          });

          if (labelKey) {
            labelMap.set(labelKey, {
              display: numberPrefix || plainTitle,
              title: `${numberPrefix ? numberPrefix + ' ' : ''}${plainTitle}`,
              blockId: block.id,
              line: block.startLine,
              env: kind,
              preview: renderedTitle,
            });
          }

          if (level <= 3) {
            outline.push({
              id: block.id,
              level,
              title: numberPrefix ? `${numberPrefix} ${plainTitle}` : plainTitle,
              line: block.startLine,
              kind,
            });
          }

          const tag = level === 1 ? 'h2' : level === 2 ? 'h3' : level === 3 ? 'h4' : 'h5';
          const labelAttr = labelKey ? ` id="label-${escapeAttr(labelKey)}"` : '';
          chunks.push(`
            <div class="tex-block tex-heading-block tex-level-${level}" data-block-id="${block.id}" data-line-start="${block.startLine}" data-line-end="${block.endLine}" data-env="${kind}"${labelAttr}>
              <div class="block-gutter-actions">
                <button class="gutter-btn" data-action="jump-source" data-line="${block.startLine}" title="定位源码 L${block.startLine}">L${block.startLine}</button>
              </div>
              <${tag} class="tex-h${level}">${numberPrefix ? `<span class="tex-sec-num">${numberPrefix}</span> ` : ''}${renderedTitle}</${tag}>
            </div>
          `);
          pos = endPos;
          continue;
        }
      }

      // 2. Display math \[ ... \] at block level
      if (slice.startsWith('\\[', peekPos)) {
        const close = slice.indexOf('\\]', peekPos + 2);
        if (close !== -1) {
          closeParaIfOpen();
          const endPos = close + 2;
          const inner = slice.slice(peekPos + 2, close);
          const block = registerBlock({
            startOffset: baseOffset + peekPos,
            endOffset: baseOffset + endPos,
            env: 'displaymath',
          });
          const rawMath = slice.slice(peekPos, endPos);
          chunks.push(`
            <div class="tex-block tex-math-block" data-block-id="${block.id}" data-line-start="${block.startLine}" data-line-end="${block.endLine}" data-env="displaymath">
              <div class="block-gutter-actions">
                <button class="gutter-btn" data-action="jump-source" data-line="${block.startLine}" title="定位源码 L${block.startLine}">L${block.startLine}</button>
              </div>
              <div class="tex-math tex-math-display" data-tex="${escapeAttr(rawMath)}">${renderKatex(inner, true, macroCtx.katexMacros)}</div>
            </div>
          `);
          pos = endPos;
          continue;
        }
      }

      // 3. \begin{env} ... \end{env}
      reBeginEnv.lastIndex = peekPos;
      const envMatch = slice.charCodeAt(peekPos) === 92 ? reBeginEnv.exec(slice) : null;
      if (envMatch) {
        const envName = envMatch[1].trim();
        const bodyStartLocal = peekPos + envMatch[0].length;
        const endInfo = findMatchingEnd(slice, bodyStartLocal, envName);
        if (endInfo) {
          closeParaIfOpen();
          const envBody = slice.slice(bodyStartLocal, endInfo.bodyEnd);
          const block = registerBlock({
            startOffset: baseOffset + peekPos,
            endOffset: baseOffset + endInfo.fullEnd,
            env: envName,
          });

          if(slides && ['frame','block','alertblock','exampleblock','columns','column','onlyenv','uncoverenv'].includes(envName)){
            chunks.push(slideBlock(block,envName,envBody,baseOffset+bodyStartLocal));
            pos=endInfo.fullEnd;continue;
          }
          // 3a. Abstract
          if (envName === 'abstract') {
            chunks.push(`
              <section class="tex-block tex-abstract" data-block-id="${block.id}" data-line-start="${block.startLine}" data-line-end="${block.endLine}" data-env="abstract">
                <div class="block-gutter-actions">
                  <button class="gutter-btn" data-action="jump-source" data-line="${block.startLine}" title="定位源码 L${block.startLine}">L${block.startLine}</button>
                </div>
                <div class="tex-abstract-title">Abstract</div>
                <div class="tex-abstract-body">${parseBlocks(envBody, baseOffset + bodyStartLocal, true)}</div>
              </section>
            `);
            pos = endInfo.fullEnd;
            continue;
          }

          // 3b. Theorem-like environments
          if (thmDefs[envName]) {
            const def = thmDefs[envName];
            const numStr = nextTheoremNumber(envName);
            let innerStart = 0;
            let optTitle = '';
            const sp = skipWs(envBody, 0);
            if (envBody[sp] === '[') {
              const ro = readBalanced(envBody, sp, '[', ']');
              if (ro) {
                optTitle = ro.content.trim();
                innerStart = ro.end;
              }
            }
            let innerBody = envBody.slice(innerStart);
            let labelKey = '';
            const lm = innerBody.match(/\\label\{([^}]+)\}/);
            if (lm) {
              labelKey = lm[1].trim();
              block.label = labelKey;
            }

            const headerTitle = `${def.title}${numStr ? ' ' + numStr : ''}`;
            const optHtml = optTitle ? ` <span class="tex-thm-opt">(${renderInline(optTitle)})</span>` : '';
            const innerHtml = parseBlocks(innerBody, baseOffset + bodyStartLocal + innerStart, true);

            if (labelKey) {
              labelMap.set(labelKey, {
                display: numStr || def.title,
                title: `${headerTitle}${optTitle ? ` (${optTitle})` : ''}`,
                blockId: block.id,
                line: block.startLine,
                env: envName,
                preview: innerHtml.slice(0, 800),
              });
            }

            outline.push({
              id: block.id,
              level: 3,
              title: `${headerTitle}${optTitle ? ` (${optTitle.replace(/\$[^$]*\$/g, '…')})` : ''}`,
              line: block.startLine,
              kind: 'theorem',
            });

            const labelAttr = labelKey ? ` id="label-${escapeAttr(labelKey)}"` : '';
            chunks.push(`
              <div class="tex-block tex-thm tex-thm-${def.style}" data-block-id="${block.id}" data-line-start="${block.startLine}" data-line-end="${block.endLine}" data-env="${escapeAttr(envName)}"${labelAttr}>
                <div class="block-gutter-actions">
                  <button class="gutter-btn" data-action="jump-source" data-line="${block.startLine}" title="定位源码 L${block.startLine}">L${block.startLine}</button>
                </div>
                <div class="tex-thm-header">
                  <span class="tex-thm-name">${escapeHtml(headerTitle)}.</span>${optHtml}
                  ${labelKey ? `<span class="tex-label-pill" title="\\label{${escapeAttr(labelKey)}}">#${escapeHtml(labelKey)}</span>` : ''}
                </div>
                <div class="tex-thm-body">${innerHtml}</div>
              </div>
            `);
            pos = endInfo.fullEnd;
            continue;
          }

          // 3c. Proof environment
          if (envName === 'proof') {
            let innerStart = 0;
            let proofHeading = 'Proof';
            const sp = skipWs(envBody, 0);
            if (envBody[sp] === '[') {
              const ro = readBalanced(envBody, sp, '[', ']');
              if (ro) {
                proofHeading = renderInline(ro.content.trim());
                innerStart = ro.end;
              }
            }
            const innerHtml = parseBlocks(envBody.slice(innerStart), baseOffset + bodyStartLocal + innerStart, true);
            chunks.push(`
              <div class="tex-block tex-proof" data-block-id="${block.id}" data-line-start="${block.startLine}" data-line-end="${block.endLine}" data-env="proof">
                <div class="block-gutter-actions">
                  <button class="gutter-btn" data-action="jump-source" data-line="${block.startLine}" title="定位源码 L${block.startLine}">L${block.startLine}</button>
                </div>
                <div class="tex-proof-header"><em>${proofHeading}.</em></div>
                <div class="tex-proof-body">${innerHtml}<span class="tex-qed" aria-label="QED">□</span></div>
              </div>
            `);
            pos = endInfo.fullEnd;
            continue;
          }

          // 3d. Display Math environments
          if (DISPLAY_MATH_ENVS.has(envName)) {
            const isStarred = envName.endsWith('*');
            let eqNum = '';
            if (!isStarred) {
              counters.equation += 1;
              eqNum = String(counters.equation);
            }
            let labelKey = '';
            const lm = envBody.match(/\\label\{([^}]+)\}/);
            if (lm) {
              labelKey = lm[1].trim();
              block.label = labelKey;
              labelMap.set(labelKey, {
                display: eqNum || labelKey,
                title: eqNum ? `Equation (${eqNum})` : labelKey,
                blockId: block.id,
                line: block.startLine,
                env: envName,
                preview: renderKatex(envBody, false, macroCtx.katexMacros),
              });
            }
            const katexInput =
              envName.startsWith('equation')
                ? envBody
                : envName.startsWith('gather')
                ? `\\begin{gathered}${envBody}\\end{gathered}`
                : `\\begin{aligned}${envBody}\\end{aligned}`;
            const rawMath = slice.slice(peekPos, endInfo.fullEnd);
            const labelAttr = labelKey ? ` id="label-${escapeAttr(labelKey)}"` : '';
            chunks.push(`
              <div class="tex-block tex-math-block" data-block-id="${block.id}" data-line-start="${block.startLine}" data-line-end="${block.endLine}" data-env="${escapeAttr(envName)}"${labelAttr}>
                <div class="block-gutter-actions">
                  <button class="gutter-btn" data-action="jump-source" data-line="${block.startLine}" title="定位源码 L${block.startLine}">L${block.startLine}</button>
                </div>
                <div class="tex-math-row">
                  <div class="tex-math tex-math-display" data-tex="${escapeAttr(rawMath)}">${renderKatex(katexInput, true, macroCtx.katexMacros)}</div>
                  ${eqNum ? `<span class="tex-eq-num">(${eqNum})</span>` : ''}
                </div>
              </div>
            `);
            pos = endInfo.fullEnd;
            continue;
          }

          // 3e. Table / Figure
          if (envName === 'table' || envName === 'table*') {
            chunks.push(renderTableEnv(envBody, block));
            pos = endInfo.fullEnd;
            continue;
          }
          if (envName === 'figure' || envName === 'figure*') {
            chunks.push(renderFigureEnv(envBody, block));
            pos = endInfo.fullEnd;
            continue;
          }

          // 3f. Lists
          if (envName === 'enumerate' || envName === 'itemize' || envName === 'description') {
            chunks.push(renderListEnv(envName, envBody, baseOffset + bodyStartLocal, block));
            pos = endInfo.fullEnd;
            continue;
          }

          // 3g. Bibliography
          if (envName === 'thebibliography') {
            chunks.push(renderBibliography(envBody, block));
            pos = endInfo.fullEnd;
            continue;
          }

          // 3h. Simple wrapper environments (center, quote, quotation, flushleft)
          if (['center', 'quote', 'quotation', 'flushleft', 'flushright', 'minipage'].includes(envName)) {
            chunks.push(`<div class="tex-block tex-env-${envName}" data-block-id="${block.id}" data-line-start="${block.startLine}" data-line-end="${block.endLine}">${parseBlocks(envBody, baseOffset + bodyStartLocal, true)}</div>`);
            pos = endInfo.fullEnd;
            continue;
          }

          // 3i. Graceful fallback for TikZ / complex / unknown environments
          const isKnownFallback = FALLBACK_ENVS.has(envName);
          chunks.push(`
            <div class="tex-block tex-fallback-card" data-block-id="${block.id}" data-line-start="${block.startLine}" data-line-end="${block.endLine}" data-env="${escapeAttr(envName)}">
              <div class="block-gutter-actions">
                <button class="gutter-btn" data-action="jump-source" data-line="${block.startLine}" title="定位源码 L${block.startLine}">L${block.startLine}</button>
              </div>
              <div class="tex-fallback-header">
                <span class="tex-fallback-badge">${isKnownFallback ? `环境 \\begin{${escapeHtml(envName)}}（源码卡片）` : `自定义环境 \\begin{${escapeHtml(envName)}}`}</span>
                <span class="tex-fallback-lines">L${block.startLine}–L${block.endLine}</span>
              </div>
              <pre class="tex-fallback-code">${escapeHtml(block.rawTeX)}</pre>
            </div>
          `);
          pos = endInfo.fullEnd;
          continue;
        }
      }

      // 4. \input{...} / \include{...} directive card (clickable to open child file!)
      reInputCmd.lastIndex = peekPos;
      const inpMatch = slice.charCodeAt(peekPos) === 92 ? reInputCmd.exec(slice) : null;
      if (inpMatch) {
        closeParaIfOpen();
        const target = inpMatch[2].trim();
        const endPos = peekPos + inpMatch[0].length;
        const block = registerBlock({
          startOffset: baseOffset + peekPos,
          endOffset: baseOffset + endPos,
          env: inpMatch[1],
        });
        chunks.push(`
          <div class="tex-block tex-input-card" data-block-id="${block.id}" data-line-start="${block.startLine}" data-line-end="${block.endLine}">
            <span class="tex-input-icon">↳</span>
            <span>引入子文件：<code>${escapeHtml(target)}</code></span>
            <button class="tex-input-open-btn" data-open-input="${escapeAttr(target)}">打开子文件</button>
          </div>
        `);
        pos = endPos;
        continue;
      }

      // Otherwise accumulate into current paragraph until next newline
      if (paraStart === -1) paraStart = peekPos;
      const nextNl = slice.indexOf('\n', pos);
      if (nextNl === -1) {
        paraBufEnd = n;
        pos = n;
      } else {
        paraBufEnd = nextNl + 1;
        pos = nextNl + 1;
      }
    }

    closeParaIfOpen();
    return isNested ? chunks.join('') : chunks;
  }

  // Render Front Matter header if \title exists
  let headerHtml = '';
  if (frontMatter.title) {
    const authorsHtml = frontMatter.authors
      .map(
        (a) =>
          `<div class="paper-author"><span class="paper-author-name">${renderInline(a.name)}</span>${
            a.affiliation ? `<span class="paper-author-aff">${renderInline(a.affiliation)}</span>` : ''
          }</div>`
      )
      .join('');
    headerHtml = `
      <header class="paper-header">
        <h1 class="paper-title">${renderInline(frontMatter.title)}</h1>
        ${authorsHtml ? `<div class="paper-authors">${authorsHtml}</div>` : ''}
        ${frontMatter.date ? `<div class="paper-date">${renderInline(frontMatter.date)}</div>` : ''}
        ${
          frontMatter.keywords
            ? `<div class="paper-keywords"><strong>Keywords:</strong> ${renderInline(frontMatter.keywords)}</div>`
            : ''
        }
        ${
          frontMatter.thanks
            ? `<details class="paper-thanks"><summary>基金与版本说明</summary><p>${renderInline(frontMatter.thanks)}</p></details>`
            : ''
        }
      </header>
    `;
  }

  const chunks = parseBlocks(cleanTex.slice(bodyStart, bodyEnd), bodyStart);
  if (headerHtml && !titleSlide) chunks.unshift(headerHtml);

  // Second pass: resolve \ref / \eqref and \cite display values now that labelMap & bibMap are complete
  const resolveLinks = html => html
    .replace(
      /<a class="tex-ref" data-ref-key="([^"]+)" data-ref-eq="([01])" href="#label-[^"]+">(\(?)<span class="tex-ref-val">[^<]*<\/span>(\)?)<\/a>/g,
      (_, key, isEq, lp, rp) => {
        const entry = labelMap.get(key);
        const val = entry ? entry.display : key;
        const cls = entry ? 'tex-ref resolved' : 'tex-ref unresolved';
        return `<a class="${cls}" data-ref-key="${key}" data-ref-eq="${isEq}" href="#label-${key}">${lp}<span class="tex-ref-val">${escapeHtml(val)}</span>${rp}</a>`;
      }
    )
    .replace(
      /<a class="tex-cite" data-cite-key="([^"]+)" href="#bib-[^"]+">[^<]*<\/a>/g,
      (_, key) => {
        const entry = bibMap.get(key);
        const val = entry ? entry.label : key;
        const cls = entry ? 'tex-cite resolved' : 'tex-cite unresolved';
        return `<a class="${cls}" data-cite-key="${key}" href="#bib-${key}">${escapeHtml(val)}</a>`;
      }
    );

  // Keep top-level boundaries so that editing one paragraph can retain other KaTeX trees.
  const blocks = chunks.map(chunk => resolveLinks(chunk.trim()));
  return {
    blocks,
    get html() { return blocks.join(''); },
    outline,
    blockMap,
    labelMap,
    bibMap,
    macroCtx,
    lineStarts,
  };
  } finally {
    _deferMathActive = prevDefer;
    _eagerMathBudget = prevBudget;
  }
}

/**
 * Render Markdown + LaTeX math for right-pane annotation bodies & replies.
 * Uses the active paper's custom KaTeX macros so paper notation renders directly inside notes!
 */
export function renderMarkdownWithMath(mdText, katexMacros = {}) {
  if (!mdText || !mdText.trim()) return '<p class="muted">（空批注）</p>';

  // 1. Stash fenced code blocks & math segments before escaping HTML
  const stash = [];
  const hold = (html) => {
    const token = `@@STASH_${stash.length}@@`;
    stash.push(html);
    return token;
  };

  let s = mdText.replace(/\r\n/g, '\n');

  // Fenced code blocks
  s = s.replace(/```(\w*)\n([\s\S]*?)```/g, (_, lang, code) =>
    hold(`<pre class="md-code-block"><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`)
  );

  // Display math $$...$$ or \[...\]
  s = s.replace(/\$\$([\s\S]+?)\$\$/g, (_, m) =>
    hold(`<div class="md-math-display">${renderKatex(m, true, katexMacros)}</div>`)
  );
  s = s.replace(/\\\[([\s\S]+?)\\\]/g, (_, m) =>
    hold(`<div class="md-math-display">${renderKatex(m, true, katexMacros)}</div>`)
  );

  // Inline code `...`
  s = s.replace(/`([^`\n]+)`/g, (_, code) => hold(`<code class="md-inline-code">${escapeHtml(code)}</code>`));

  // Inline math $...$ or \(...\)
  s = s.replace(/\$([^\n$]+?)\$/g, (_, m) =>
    hold(`<span class="md-math-inline">${renderKatex(m, false, katexMacros)}</span>`)
  );
  s = s.replace(/\\\((.+?)\\\)/g, (_, m) =>
    hold(`<span class="md-math-inline">${renderKatex(m, false, katexMacros)}</span>`)
  );

  // Escape remaining text
  s = escapeHtml(s);

  // Basic inline markdown formatting
  s = s
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');

  // Paragraphs, blockquotes, and lists
  const lines = s.split('\n');
  const out = [];
  let inList = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^[-*]\s+/.test(trimmed)) {
      if (!inList) {
        out.push('<ul class="md-list">');
        inList = true;
      }
      out.push(`<li>${trimmed.replace(/^[-*]\s+/, '')}</li>`);
      continue;
    }
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
    if (!trimmed) continue;
    if (trimmed.startsWith('&gt; ')) {
      out.push(`<blockquote class="md-quote">${trimmed.slice(5)}</blockquote>`);
    } else if (trimmed.startsWith('@@STASH_') && trimmed.endsWith('@@')) {
      out.push(trimmed);
    } else {
      out.push(`<p>${trimmed}</p>`);
    }
  }
  if (inList) out.push('</ul>');

  let result = out.join('');
  result = result.replace(/@@STASH_(\d+)@@/g, (_, idx) => stash[Number(idx)] || '');
  return result;
}

const SNIPPET_MATH_ENVS = new Set([
  'equation', 'equation*', 'align', 'align*', 'aligned', 'gather', 'gather*',
  'gathered', 'multline', 'multline*', 'flalign', 'flalign*', 'alignat', 'alignat*',
  'eqnarray', 'eqnarray*', 'split', 'cases', 'dcases',
]);

export function looksLikeDelimiterlessMath(s) {
  const t = s.trim();
  if (!t || /(?<!\\)\$|\\\(|\\\[|\\begin\{/.test(t)) return false;
  if (/\\(?:section|subsection|subsubsection|paragraph|emph|textbf|textit|textsc|texttt|cite\w*|ref|eqref|item|noindent)\b/.test(t)) {
    return false;
  }
  const hasMathCmd = /\\(?:frac|sum|prod|int|land|lor|neg|lnot|wedge|vee|varphi|phi|psi|chi|alpha|beta|gamma|delta|epsilon|varepsilon|theta|lambda|mu|nu|pi|rho|sigma|tau|omega|Gamma|Delta|Sigma|Phi|Psi|Omega|models|vdash|to|rightarrow|Rightarrow|leftrightarrow|Leftrightarrow|equiv|subseteq|subset|supseteq|cup|cap|in|notin|forall|exists|mathcal|mathsf|mathrm|mathbb|mathbf|boldsymbol|overline|underline|widehat|widetilde|tilde|bar|vec|cdot|times|leq|le|geq|ge|neq|emptyset|infty|top|bot|Box|Diamond|llbracket|rrbracket)\b/.test(t)
    || /&:?=/.test(t)
    || /[_^]\{[^}]+\}/.test(t);
  if (!hasMathCmd) return false;
  // Reject prose sentences that just happen to mention a macro
  const stripped = t
    .replace(/\\[a-zA-Z]+\*?(?:\{[^}]*\})?/g, ' ')
    .replace(/[{}\[\]()^_&=+\-*/,:;.|<>!~0-9\\]/g, ' ');
  const plainWords = stripped.split(/\s+/).filter(w => /^[A-Za-z]{3,}$/.test(w) || /[\u4e00-\u9fff]/.test(w));
  return plainWords.length <= 3;
}

const SNIPPET_ENV_TITLES = {
  theorem: 'Theorem', proposition: 'Proposition', lemma: 'Lemma', corollary: 'Corollary',
  definition: 'Definition', remark: 'Remark', example: 'Example', claim: 'Claim',
  fact: 'Fact', observation: 'Observation', assumption: 'Assumption', conjecture: 'Conjecture',
  proof: 'Proof', abstract: 'Abstract',
};

const SNIPPET_SILENT_ENVS = new Set([
  'itemize', 'enumerate', 'description', 'quote', 'quotation', 'center', 'flushleft',
  'flushright', 'figure', 'figure*', 'table', 'table*', 'minipage', 'frame', 'document',
]);

/**
 * Render a raw LaTeX review snippet (quote / suggest / context) with full KaTeX support.
 * Supports display math environments (align*, equation*, etc.), $$...$$, \[...\], $...$, \(...\),
 * common inline LaTeX text commands (\emph, \textbf, \textsc, \cite, \ref), clean handling of
 * matched or unpaired structural environments (\begin{proposition}, \end{proposition}, \begin{proof}),
 * and a safe fallback for legacy delimiter-less math fragments.
 */
export function renderLatexSnippet(tex, katexMacros = {}, opts = {}) {
  if (tex == null) return '';
  const raw = String(tex).replace(/\r\n?/g, '\n');
  if (!raw.trim()) return '';

  // Legacy delimiter-less math fragment fallback
  if (!opts.noFallback && looksLikeDelimiterlessMath(raw)) {
    const trimmed = raw.trim();
    const isAlign = /&/.test(trimmed) || /\\\\/.test(trimmed);
    const body = isAlign ? `\\begin{aligned}\n${trimmed}\n\\end{aligned}` : trimmed;
    const html = renderKatex(body, isAlign || trimmed.includes('\n'), katexMacros);
    return isAlign ? `<div class="tex-snip-math-display">${html}</div>` : `<span class="tex-snip-math-inline">${html}</span>`;
  }

  const clean = stripCommentsPreserveLines(raw);
  const stash = [];
  const hold = (html) => {
    const token = `\uE000SNIP_${stash.length}\uE001`;
    stash.push(html);
    return token;
  };

  // Scan cleanly in one pass so math blocks & inline math are never mangled by text transforms
  let out = '';
  let i = 0;
  const n = clean.length;

  while (i < n) {
    // 1. \begin{env} (both matched blocks and unpaired structural boundary tags in surrounding context!)
    if (clean[i] === '\\' && clean.startsWith('\\begin{', i)) {
      const envRead = readBalanced(clean, i + 6, '{', '}');
      if (envRead) {
        const envName = envRead.content.trim();
        const baseName = envName.replace(/\*$/, '');
        let afterOpen = envRead.end;
        let optTitle = '';
        const wsAfter = skipWs(clean, afterOpen);
        if (wsAfter < n && clean[wsAfter] === '[') {
          const br = readBalanced(clean, wsAfter, '[', ']');
          if (br) {
            optTitle = br.content.trim();
            afterOpen = br.end;
          }
        }
        const endMatch = findMatchingEnd(clean, envRead.end, envName);
        if (endMatch && SNIPPET_MATH_ENVS.has(envName)) {
          const fullEnv = clean.slice(i, endMatch.fullEnd);
          const inner = clean.slice(envRead.end, endMatch.bodyEnd);
          const mathSrc = (envName === 'equation' || envName === 'equation*') ? inner : fullEnv;
          out += hold(`<div class="tex-snip-math-display">${renderKatex(mathSrc, true, katexMacros)}</div>`);
          i = endMatch.fullEnd;
          continue;
        }
        if (SNIPPET_ENV_TITLES[baseName] || SNIPPET_SILENT_ENVS.has(baseName)) {
          let labelHtml = '';
          if (SNIPPET_ENV_TITLES[baseName]) {
            const titleText = baseName === 'proof'
              ? (optTitle ? renderLatexSnippet(optTitle, katexMacros, { noFallback: true }) : 'Proof.')
              : SNIPPET_ENV_TITLES[baseName] + (optTitle ? ` (${renderLatexSnippet(optTitle, katexMacros, { noFallback: true })})` : '.');
            labelHtml = `<div class="tex-snip-env">${titleText}</div>`;
          }
          if (endMatch) {
            const innerStart = afterOpen <= endMatch.bodyEnd ? afterOpen : envRead.end;
            const innerHtml = renderLatexSnippet(clean.slice(innerStart, endMatch.bodyEnd), katexMacros, { noFallback: true });
            out += hold(labelHtml + innerHtml);
            i = endMatch.fullEnd;
          } else {
            // Unpaired \begin{proof} / \begin{proposition} in context: show clean label or paragraph break
            out += hold(labelHtml || '<span class="tex-snip-para"></span>');
            i = afterOpen;
          }
          continue;
        }
        if (endMatch) {
          const innerHtml = renderLatexSnippet(clean.slice(afterOpen <= endMatch.bodyEnd ? afterOpen : envRead.end, endMatch.bodyEnd), katexMacros, { noFallback: true });
          out += hold(innerHtml);
          i = endMatch.fullEnd;
          continue;
        }
        // Unpaired unknown non-math \begin{...} -> strip cleanly instead of printing raw TeX
        if (!SNIPPET_MATH_ENVS.has(envName)) {
          out += hold('<span class="tex-snip-para"></span>');
          i = afterOpen;
          continue;
        }
      }
    }

    // 1b. Unpaired \end{env} in surrounding context (e.g. \end{proposition}, \end{proof}) -> clean break
    if (clean[i] === '\\' && clean.startsWith('\\end{', i)) {
      const envRead = readBalanced(clean, i + 4, '{', '}');
      if (envRead) {
        const envName = envRead.content.trim();
        if (!SNIPPET_MATH_ENVS.has(envName)) {
          out += hold('<span class="tex-snip-para"></span>');
          i = envRead.end;
          continue;
        }
      }
    }

    // 2. Display math $$...$$
    if (clean[i] === '$' && clean[i + 1] === '$' && (i === 0 || clean[i - 1] !== '\\')) {
      const end = clean.indexOf('$$', i + 2);
      if (end > i + 1) {
        const mathSrc = clean.slice(i + 2, end);
        out += hold(`<div class="tex-snip-math-display">${renderKatex(mathSrc, true, katexMacros)}</div>`);
        i = end + 2;
        continue;
      }
    }

    // 3. Display math \[...\]
    if (clean[i] === '\\' && clean[i + 1] === '[') {
      const end = clean.indexOf('\\]', i + 2);
      if (end > i + 1) {
        const mathSrc = clean.slice(i + 2, end);
        out += hold(`<div class="tex-snip-math-display">${renderKatex(mathSrc, true, katexMacros)}</div>`);
        i = end + 2;
        continue;
      }
    }

    // 4. Inline math \(...\)
    if (clean[i] === '\\' && clean[i + 1] === '(') {
      const end = clean.indexOf('\\)', i + 2);
      if (end > i + 1) {
        const mathSrc = clean.slice(i + 2, end);
        out += hold(`<span class="tex-snip-math-inline">${renderKatex(mathSrc, false, katexMacros)}</span>`);
        i = end + 2;
        continue;
      }
    }

    // 5. Inline math $...$
    if (clean[i] === '$' && (i === 0 || clean[i - 1] !== '\\')) {
      let j = i + 1;
      let found = -1;
      while (j < n) {
        if (clean[j] === '\\') { j += 2; continue; }
        if (clean[j] === '$') { found = j; break; }
        if (clean[j] === '\n' && clean[j + 1] === '\n') break;
        j++;
      }
      if (found > i + 1) {
        const mathSrc = clean.slice(i + 1, found);
        out += hold(`<span class="tex-snip-math-inline">${renderKatex(mathSrc, false, katexMacros)}</span>`);
        i = found + 1;
        continue;
      }
    }

    // 6. Common inline LaTeX text commands
    if (clean[i] === '\\') {
      const cmdMatch = clean.slice(i).match(/^\\([a-zA-Z]+)\*?/);
      if (cmdMatch) {
        const cmd = cmdMatch[1];
        const afterCmd = i + cmdMatch[0].length;
        // Formatting commands with 1 brace arg
        if (['emph', 'textit', 'textbf', 'textsc', 'texttt', 'underline', 'textrm', 'textsf', 'section', 'subsection', 'subsubsection', 'paragraph'].includes(cmd)) {
          const argStart = skipWs(clean, afterCmd);
          const arg = readBalanced(clean, argStart, '{', '}');
          if (arg) {
            const inner = renderLatexSnippet(arg.content, katexMacros, { noFallback: true });
            let wrapped = inner;
            if (cmd === 'emph' || cmd === 'textit') wrapped = `<em>${inner}</em>`;
            else if (cmd === 'textbf') wrapped = `<strong>${inner}</strong>`;
            else if (cmd === 'textsc') wrapped = `<span class="tex-sc">${inner}</span>`;
            else if (cmd === 'texttt') wrapped = `<code class="tex-snip-code">${inner}</code>`;
            else if (cmd === 'underline') wrapped = `<u>${inner}</u>`;
            else if (['section', 'subsection', 'subsubsection', 'paragraph'].includes(cmd)) {
              wrapped = `<strong class="tex-snip-heading">${inner}</strong> `;
            }
            out += hold(wrapped);
            i = arg.end;
            continue;
          }
        }
        // Citations \cite / \citet / \citep / \citeauthor / \citeyear
        if (/^cite/i.test(cmd)) {
          let p = skipWs(clean, afterCmd);
          const optsList = [];
          while (p < n && clean[p] === '[') {
            const br = readBalanced(clean, p, '[', ']');
            if (!br) break;
            if (br.content.trim()) optsList.push(br.content.trim());
            p = skipWs(clean, br.end);
          }
          const arg = readBalanced(clean, p, '{', '}');
          if (arg) {
            const note = optsList.length ? `, ${optsList.join(', ')}` : '';
            out += hold(`<span class="tex-snip-cite">[${escapeHtml(arg.content.trim() + note)}]</span>`);
            i = arg.end;
            continue;
          }
        }
        // Cross-references \ref / \eqref / \autoref / \cref / \pageref
        if (['ref', 'eqref', 'autoref', 'cref', 'Cref', 'pageref'].includes(cmd)) {
          const arg = readBalanced(clean, skipWs(clean, afterCmd), '{', '}');
          if (arg) {
            const txt = cmd === 'eqref' ? `(${arg.content.trim()})` : `[${arg.content.trim()}]`;
            out += hold(`<span class="tex-snip-ref">${escapeHtml(txt)}</span>`);
            i = arg.end;
            continue;
          }
        }
        // Silent metadata commands
        if (cmd === 'label') {
          const arg = readBalanced(clean, skipWs(clean, afterCmd), '{', '}');
          if (arg) { i = arg.end; continue; }
        }
        if (['noindent', 'smallskip', 'medskip', 'bigskip', 'hfill', 'qedhere', 'raggedbottom'].includes(cmd)) {
          i = afterCmd;
          continue;
        }
        if (cmd === 'item') {
          let p = skipWs(clean, afterCmd);
          let bullet = '•';
          if (p < n && clean[p] === '[') {
            const br = readBalanced(clean, p, '[', ']');
            if (br) {
              bullet = renderLatexSnippet(br.content, katexMacros, { noFallback: true });
              p = br.end;
            }
          }
          out += hold(`<span class="tex-snip-item">${bullet}</span> `);
          i = p;
          continue;
        }
        // Direct \ensuremath macro or 0-arg macro used bare in text
        const macroKey = '\\' + cmd;
        if (katexMacros && Object.prototype.hasOwnProperty.call(katexMacros, macroKey) && !/#\d/.test(String(katexMacros[macroKey]))) {
          out += hold(`<span class="tex-snip-math-inline">${renderKatex(macroKey, false, katexMacros)}</span>`);
          i = afterCmd;
          continue;
        }
      }
      // Escaped special chars & spacing commands
      if (i + 1 < n) {
        const nx = clean[i + 1];
        if ('%&#_{}$'.includes(nx)) { out += hold(escapeHtml(nx)); i += 2; continue; }
        if (nx === ',' || nx === ';' || nx === ':') { out += hold('&thinsp;'); i += 2; continue; }
        if (nx === ' ') { out += ' '; i += 2; continue; }
        if (nx === '\\') { out += hold('<br/>'); i += 2; continue; }
      }
    }

    out += clean[i];
    i++;
  }

  // Decode LaTeX accents & typography on remaining prose text, then escape HTML safely
  let prose = decodeLatexAccents(out)
    .replace(/``/g, '“')
    .replace(/''/g, '”')
    .replace(/---/g, '—')
    .replace(/--/g, '–');
  prose = escapeHtml(prose)
    .replace(/~/g, '&nbsp;')
    .replace(/\n{2,}/g, '<span class="tex-snip-para"></span>')
    .replace(/\n/g, ' ');

  return prose.replace(/\uE000SNIP_(\d+)\uE001/g, (_, idx) => stash[Number(idx)] || '');
}
