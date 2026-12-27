"""Extract preamble metadata, custom macros, theorem definitions, labels,
citations, and \\input/\\include graphs across single or multi-file LaTeX projects.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any


_COMMENT_RE = re.compile(r"(?<!\\)((?:\\\\)*)%[^\n]*")
_FILE_META_CACHE: dict[Path, tuple[int, int, dict[str, Any]]] = {}
_BIB_CACHE: dict[Path, tuple[int, int, dict[str, dict[str, Any]]]] = {}


def strip_comments(tex: str) -> str:
    """Remove unescaped % line comments while preserving line count (single-pass C regex)."""
    if "%" not in tex:
        return tex
    return _COMMENT_RE.sub(r"\1", tex)


def _read_balanced(text: str, pos: int, open_ch: str = "{", close_ch: str = "}") -> tuple[str, int] | None:
    """Read a balanced delimited group starting at text[pos] == open_ch."""
    n = len(text)
    if pos >= n or text[pos] != open_ch:
        return None
    depth = 0
    i = pos
    while i < n:
        ch = text[i]
        if ch == "\\":
            i += 2
            continue
        if ch == open_ch:
            depth += 1
        elif ch == close_ch:
            depth -= 1
            if depth == 0:
                return text[pos + 1 : i], i + 1
        i += 1
    return None


def _skip_ws(text: str, pos: int) -> int:
    n = len(text)
    while pos < n and text[pos] in " \t\r\n":
        pos += 1
    return pos


def extract_macros(tex: str, *, _clean: str | None = None) -> list[dict[str, Any]]:
    """Extract \\newcommand, \\renewcommand, \\providecommand, \\DeclareMathOperator, and simple \\def."""
    clean = _clean if _clean is not None else strip_comments(tex)
    macros: list[dict[str, Any]] = []
    seen: dict[str, int] = {}

    def record(name: str, args: int, default_arg: str | None, body: str) -> None:
        if not name.startswith("\\"):
            return
        # Skip low-level LaTeX kernel macros with @ that KaTeX cannot handle
        if "@" in name or "@" in body:
            return
        entry = {
            "name": name,
            "args": args,
            "defaultArg": default_arg,
            "body": body.strip(),
        }
        if name in seen:
            macros[seen[name]] = entry
        else:
            seen[name] = len(macros)
            macros.append(entry)

    # 1. \newcommand / \renewcommand / \providecommand
    cmd_re = re.compile(r"\\(?:re|provide)?newcommand\*?")
    pos = 0
    while True:
        m = cmd_re.search(clean, pos)
        if not m:
            break
        i = _skip_ws(clean, m.end())
        # Name can be {\foo} or \foo
        if i < len(clean) and clean[i] == "{":
            res = _read_balanced(clean, i)
            if not res:
                pos = m.end()
                continue
            name, i = res[0].strip(), res[1]
        elif i < len(clean) and clean[i] == "\\":
            nm = re.match(r"\\[A-Za-z@]+|\\.", clean[i:])
            if not nm:
                pos = m.end()
                continue
            name = nm.group(0)
            i += len(name)
        else:
            pos = m.end()
            continue

        i = _skip_ws(clean, i)
        num_args = 0
        default_arg = None
        if i < len(clean) and clean[i] == "[":
            res = _read_balanced(clean, i, "[", "]")
            if res and res[0].strip().isdigit():
                num_args = int(res[0].strip())
                i = _skip_ws(clean, res[1])
                if i < len(clean) and clean[i] == "[":
                    res_def = _read_balanced(clean, i, "[", "]")
                    if res_def:
                        default_arg = res_def[0]
                        i = _skip_ws(clean, res_def[1])

        if i < len(clean) and clean[i] == "{":
            res_body = _read_balanced(clean, i)
            if res_body:
                body, i = res_body
                record(name, num_args, default_arg, body)
                pos = i
                continue
        pos = m.end()

    # 2. \DeclareMathOperator(*)?{\op}{text}
    op_re = re.compile(r"\\DeclareMathOperator(\*?)")
    pos = 0
    while True:
        m = op_re.search(clean, pos)
        if not m:
            break
        starred = bool(m.group(1))
        i = _skip_ws(clean, m.end())
        r1 = _read_balanced(clean, i)
        if not r1:
            pos = m.end()
            continue
        name, i = r1[0].strip(), _skip_ws(clean, r1[1])
        r2 = _read_balanced(clean, i)
        if not r2:
            pos = m.end()
            continue
        op_text, i = r2
        op_cmd = r"\operatorname*" if starred else r"\operatorname"
        record(name, 0, None, f"{op_cmd}{{{op_text}}}")
        pos = i

    # 3. Simple \def\name{body} or \def\name#1{body}
    def_re = re.compile(r"\\def\s*(\\[A-Za-z]+)((?:#[1-9])*)\s*\{")
    pos = 0
    while True:
        m = def_re.search(clean, pos)
        if not m:
            break
        name = m.group(1)
        arg_spec = m.group(2)
        num_args = len(re.findall(r"#[1-9]", arg_spec))
        brace_pos = m.end() - 1
        res_body = _read_balanced(clean, brace_pos)
        if res_body:
            body, i = res_body
            record(name, num_args, None, body)
            pos = i
        else:
            pos = m.end()

    return macros


def extract_newtheorems(tex: str, *, _clean: str | None = None) -> list[dict[str, Any]]:
    """Extract \\newtheorem definitions including shared counters and parent numbering."""
    clean = _clean if _clean is not None else strip_comments(tex)
    result: list[dict[str, Any]] = []
    # \newtheorem(*)?{env}[shared]{Title}[within]
    pattern = re.compile(
        r"\\newtheorem(\*?)\s*\{([^}]+)\}\s*(?:\[([^\]]+)\])?\s*\{([^}]+)\}\s*(?:\[([^\]]+)\])?"
    )
    for m in pattern.finditer(clean):
        result.append(
            {
                "env": m.group(2).strip(),
                "title": m.group(4).strip(),
                "starred": bool(m.group(1)),
                "shared": m.group(3).strip() if m.group(3) else None,
                "within": m.group(5).strip() if m.group(5) else None,
            }
        )
    return result


def extract_inputs(tex: str, *, _clean: str | None = None) -> list[str]:
    """Extract \\input{...} and \\include{...} targets in order."""
    clean = _clean if _clean is not None else strip_comments(tex)
    targets = []
    for m in re.finditer(r"\\(?:input|include)\s*\{([^}]+)\}", clean):
        t = m.group(1).strip()
        if t:
            targets.append(t)
    return targets


def extract_labels_in_file(tex: str, rel_path: str, *, _clean: str | None = None) -> list[dict[str, Any]]:
    """Extract \\label{...} with approximate line number and surrounding context."""
    clean = _clean if _clean is not None else strip_comments(tex)
    raw_lines = tex.splitlines()
    clean_lines = clean.splitlines()
    labels: list[dict[str, Any]] = []
    current_env = "document"
    env_stack: list[str] = []
    last_section = ""

    env_begin_re = re.compile(r"\\begin\{([^}]+)\}")
    env_end_re = re.compile(r"\\end\{([^}]+)\}")
    sec_re = re.compile(r"\\(?:sub)*section\*?(?:\[[^\]]*\])?\{([^}]+)\}")
    label_re = re.compile(r"\\label\{([^}]+)\}")

    for idx, line in enumerate(clean_lines, start=1):
        if "\\" not in line:
            continue
        sm = sec_re.search(line)
        if sm:
            last_section = sm.group(1).strip()
        for bm in env_begin_re.finditer(line):
            env_stack.append(bm.group(1).strip())
        current_env = env_stack[-1] if env_stack else "document"

        for lm in label_re.finditer(line):
            key = lm.group(1).strip()
            snippet_lines = raw_lines[max(0, idx - 2) : min(len(raw_lines), idx + 5)]
            labels.append(
                {
                    "key": key,
                    "file": rel_path,
                    "line": idx,
                    "env": current_env,
                    "section": last_section,
                    "preview": "\n".join(snippet_lines).strip()[:450],
                }
            )

        for em in env_end_re.finditer(line):
            name = em.group(1).strip()
            if env_stack and env_stack[-1] == name:
                env_stack.pop()
    return labels


def extract_bibitems(tex: str, rel_path: str) -> dict[str, dict[str, Any]]:
    """Extract \\bibitem[opt]{key} entries from thebibliography."""
    items: dict[str, dict[str, Any]] = {}
    m_bib = re.search(r"\\begin\{thebibliography\}.*?\\end\{thebibliography\}", tex, re.S)
    if not m_bib:
        return items
    block = m_bib.group(0)
    # Find line offset
    start_line = tex[: m_bib.start()].count("\n") + 1
    pattern = re.compile(r"\\bibitem(?:\[([^\]]*)\])?\{([^}]+)\}")
    matches = list(pattern.finditer(block))
    for i, m in enumerate(matches):
        key = m.group(2).strip()
        label_opt = m.group(1).strip() if m.group(1) else None
        body_start = m.end()
        body_end = matches[i + 1].start() if i + 1 < len(matches) else block.rfind(r"\end{thebibliography}")
        body = re.sub(r"\s+", " ", strip_comments(block[body_start:body_end])).strip()
        line_no = start_line + block[: m.start()].count("\n")
        items[key] = {
            "key": key,
            "index": i + 1,
            "label": label_opt or str(i + 1),
            "text": body,
            "file": rel_path,
            "line": line_no,
        }
    return items


def parse_bibtex_file(bib_path: Path, rel_path: str) -> dict[str, dict[str, Any]]:
    """Lightweight .bib parser for \\cite hover previews (cached by mtime_ns + size)."""
    try:
        st = bib_path.stat()
        cached = _BIB_CACHE.get(bib_path)
        if cached and cached[0] == st.st_mtime_ns and cached[1] == st.st_size:
            return cached[2]
        text = bib_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return {}
    entries: dict[str, dict[str, Any]] = {}
    entry_re = re.compile(r"@(\w+)\s*\{\s*([^,\s]+)\s*,", re.I)
    for idx, m in enumerate(entry_re.finditer(text), start=1):
        entry_type = m.group(1).lower()
        if entry_type in {"comment", "preamble", "string"}:
            continue
        key = m.group(2).strip()
        brace_start = text.find("{", m.start())
        res = _read_balanced(text, brace_start)
        if not res:
            continue
        body = res[0]
        fields: dict[str, str] = {}
        for fm in re.finditer(r"(\w+)\s*=\s*(?:\{((?:[^{}]|\{[^{}]*\})*)\}|\"([^\"]*)\"|(\d+))", body):
            fname = fm.group(1).lower()
            fval = fm.group(2) or fm.group(3) or fm.group(4) or ""
            fields[fname] = re.sub(r"\s+", " ", fval).strip()
        author = fields.get("author", "")
        title = fields.get("title", "")
        venue = fields.get("journal") or fields.get("booktitle") or fields.get("publisher") or ""
        year = fields.get("year", "")
        summary_parts = [p for p in [author, f'"{title}"' if title else "", venue, year] if p]
        entries[key] = {
            "key": key,
            "index": idx,
            "label": key,
            "text": ", ".join(summary_parts) or key,
            "file": rel_path,
            "line": text[: m.start()].count("\n") + 1,
        }
    _BIB_CACHE[bib_path] = (st.st_mtime_ns, st.st_size, entries)
    return entries


def resolve_input_path(base_file: Path, target: str) -> Path | None:
    """Resolve a \\input or \\include target relative to base_file's directory."""
    candidates = [
        base_file.parent / target,
        base_file.parent / f"{target}.tex",
    ]
    for c in candidates:
        if c.is_file():
            return c.resolve()
    return None


def find_project_root_tex(target_file: Path, workspace_root: Path) -> Path:
    """If target_file lacks \\documentclass, search siblings/parent folders for a main .tex that inputs it."""
    try:
        content = target_file.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return target_file
    if re.search(r"\\documentclass", strip_comments(content)):
        return target_file

    # Search same folder and up to 2 ancestor folders (staying within workspace_root)
    search_dirs: list[Path] = []
    cur = target_file.parent.resolve()
    ws = workspace_root.resolve()
    for _ in range(3):
        search_dirs.append(cur)
        if cur == ws or cur.parent == cur:
            break
        cur = cur.parent

    target_resolved = target_file.resolve()
    fallback_main: Path | None = None
    for d in search_dirs:
        try:
            tex_files = list(d.glob("*.tex"))
        except OSError:
            continue
        for cand in tex_files:
            if cand.resolve() == target_resolved:
                continue
            try:
                ctext = cand.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            if not re.search(r"\\documentclass", strip_comments(ctext)):
                continue
            if fallback_main is None:
                fallback_main = cand
            for inp in extract_inputs(ctext):
                resolved = resolve_input_path(cand, inp)
                if resolved and resolved == target_resolved:
                    return cand.resolve()
    return fallback_main.resolve() if fallback_main else target_file


def _parse_single_tex_meta(rf: Path, rel: str) -> dict[str, Any]:
    """Parse & cache per-file macros, theorems, inputs, labels, bibitems, and bib refs."""
    st = rf.stat()
    cached = _FILE_META_CACHE.get(rf)
    if cached and cached[0] == st.st_mtime_ns and cached[1] == st.st_size and cached[2].get("rel") == rel:
        return cached[2]
    text = rf.read_text(encoding="utf-8", errors="replace")
    clean = strip_comments(text)
    bib_refs: list[str] = []
    for bm in re.finditer(r"\\(?:bibliography|addbibresource)\{([^}]+)\}", clean):
        for raw_b in bm.group(1).split(","):
            bname = raw_b.strip()
            if bname:
                bib_refs.append(bname)
    meta = {
        "rel": rel,
        "inputs": extract_inputs(text, _clean=clean),
        "macros": extract_macros(text, _clean=clean),
        "newtheorems": extract_newtheorems(text, _clean=clean),
        "labels": extract_labels_in_file(text, rel, _clean=clean),
        "bibitems": extract_bibitems(text, rel),
        "bib_refs": bib_refs,
    }
    _FILE_META_CACHE[rf] = (st.st_mtime_ns, st.st_size, meta)
    return meta


def collect_project_context(target_file: Path, workspace_root: Path, main: str | None = None) -> dict[str, Any]:
    """Collect shared macros, newtheorems, labels, bibitems, and project file list (cached per-file)."""
    ws = workspace_root.resolve()
    target_file = target_file.resolve()
    main_file = ws / main if main else find_project_root_tex(target_file, ws)

    def to_rel(p: Path) -> str:
        try:
            return p.resolve().relative_to(ws).as_posix()
        except ValueError:
            return p.as_posix()

    visited: list[tuple[Path, dict[str, Any]]] = []
    seen_set: set[Path] = set()

    def walk(f: Path) -> None:
        rf = f.resolve()
        if (not rf.is_relative_to(ws) or rf in seen_set or not rf.is_file()
                or ".tex-annotator" in rf.relative_to(ws).as_posix().lower().split("/")):
            return
        seen_set.add(rf)
        try:
            meta = _parse_single_tex_meta(rf, to_rel(rf))
        except OSError:
            return
        visited.append((rf, meta))
        for inp in meta["inputs"]:
            child = resolve_input_path(rf, inp)
            if child:
                walk(child)

    walk(main_file)
    if target_file not in seen_set:
        walk(target_file)

    macros: list[dict[str, Any]] = []
    macro_idx: dict[str, int] = {}
    newtheorems: list[dict[str, Any]] = []
    thm_seen: set[str] = set()
    labels: list[dict[str, Any]] = []
    bibitems: dict[str, dict[str, Any]] = {}

    for f, meta in visited:
        for mc in meta["macros"]:
            if mc["name"] in macro_idx:
                macros[macro_idx[mc["name"]]] = mc
            else:
                macro_idx[mc["name"]] = len(macros)
                macros.append(mc)
        for nt in meta["newtheorems"]:
            if nt["env"] not in thm_seen:
                thm_seen.add(nt["env"])
                newtheorems.append(nt)
        labels.extend(meta["labels"])
        bibitems.update(meta["bibitems"])

        for bname in meta["bib_refs"]:
            bcand = f.parent / (bname if bname.endswith(".bib") else f"{bname}.bib")
            resolved = bcand.resolve()
            if (resolved.is_relative_to(ws) and bcand.is_file()
                    and ".tex-annotator" not in resolved.relative_to(ws).as_posix().lower().split("/")):
                bibitems.update(parse_bibtex_file(bcand, to_rel(bcand)))

    # Also check sibling .bib files in main_file's folder if none explicitly referenced
    if not bibitems:
        for bf in main_file.parent.glob("*.bib"):
            bibitems.update(parse_bibtex_file(bf, to_rel(bf)))

    return {
        "mainFile": to_rel(main_file),
        "projectFiles": [to_rel(p) for p, _ in visited],
        "macros": macros,
        "newtheorems": newtheorems,
        "labels": labels,
        "bibitems": bibitems,
    }
