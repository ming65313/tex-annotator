"""LaTeX compilation runner (common recipes) and safe auxiliary file cleaner."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any

# Safe LaTeX auxiliary extensions ONLY (never touches .tex, .pdf, .bib, .cls, .sty, .json)
AUX_EXTENSIONS = {
    ".aux",
    ".log",
    ".out",
    ".toc",
    ".lof",
    ".lot",
    ".bbl",
    ".blg",
    ".bcf",
    ".fls",
    ".fdb_latexmk",
    ".nav",
    ".snm",
    ".vrb",
    ".idx",
    ".ilg",
    ".ind",
    ".glo",
    ".gls",
    ".glg",
    ".xdv",
    ".thm",
    ".spl",
    ".loa",
    ".lol",
    ".dvi",
    ".brf",
    ".acn",
    ".acr",
    ".alg",
    ".ist",
}

AUX_COMPOUND_SUFFIXES = (
    ".synctex.gz",
    ".synctex(busy)",
    ".run.xml",
    ".aux.bak",
)

RECIPES: list[dict[str, Any]] = [
    {"id": "auto", "label": "智能推荐（自动识别引擎）", "needs": []},
    {"id": "xelatex", "label": "XeLaTeX（单次，适合中文/ctex）", "needs": ["xelatex"]},
    {"id": "pdflatex", "label": "pdfLaTeX（单次，适合英文期刊）", "needs": ["pdflatex"]},
    {"id": "lualatex", "label": "LuaLaTeX（单次）", "needs": ["lualatex"]},
    {"id": "xelatex_bib", "label": "XeLaTeX → BibTeX → XeLaTeX ×2", "needs": ["xelatex", "bibtex"]},
    {"id": "pdflatex_bib", "label": "pdfLaTeX → BibTeX → pdfLaTeX ×2", "needs": ["pdflatex", "bibtex"]},
    {"id": "lualatex_bib", "label": "LuaLaTeX → BibTeX → LuaLaTeX ×2", "needs": ["lualatex", "bibtex"]},
    {"id": "xelatex_biber", "label": "XeLaTeX → Biber → XeLaTeX ×2", "needs": ["xelatex", "biber"]},
    {"id": "latexmk_xe", "label": "latexmk (XeLaTeX 全自动多轮)", "needs": ["latexmk", "xelatex"]},
    {"id": "latexmk_pdf", "label": "latexmk (pdfLaTeX 全自动多轮)", "needs": ["latexmk", "pdflatex"]},
    {"id": "latexmk_lua", "label": "latexmk (LuaLaTeX 全自动多轮)", "needs": ["latexmk", "lualatex"]},
]


_TOOLS_CACHE: dict[str, str | None] | None = None


def detect_installed_tools(force: bool = False) -> dict[str, str | None]:
    global _TOOLS_CACHE
    if _TOOLS_CACHE is not None and not force:
        return dict(_TOOLS_CACHE)
    tools = ("xelatex", "pdflatex", "lualatex", "bibtex", "biber", "latexmk")
    _TOOLS_CACHE = {t: shutil.which(t) for t in tools}
    return dict(_TOOLS_CACHE)


def get_available_recipes() -> list[dict[str, Any]]:
    tools = detect_installed_tools()
    out = []
    for r in RECIPES:
        avail = all(bool(tools.get(n)) for n in r["needs"])
        out.append({**r, "available": avail})
    return out


def detect_recommended_recipe(tex_file: Path) -> str:
    """Inspect magic comments and preamble to choose the best default recipe."""
    try:
        head = tex_file.read_text(encoding="utf-8", errors="replace")[:4000]
    except OSError:
        return "xelatex"

    tools = detect_installed_tools()

    # 1. Check % !TeX program = ...
    for line in head.splitlines()[:8]:
        m = re.match(r"^\s*%\s*!TeX\s+program\s*=\s*([A-Za-z0-9_-]+)", line, re.I)
        if m:
            prog = m.group(1).lower()
            if prog in ("xelatex", "pdflatex", "lualatex") and tools.get(prog):
                return prog

    uses_biblatex = bool(re.search(r"\\usepackage(?:\[[^\]]*\])?\{biblatex\}", head))
    uses_bibtex = bool(re.search(r"\\bibliography\{", head))
    needs_unicode = bool(
        re.search(r"\\documentclass(?:\[[^\]]*\])?\{ctex|\\usepackage(?:\[[^\]]*\])?\{(ctex|xeCJK|fontspec)\}", head)
    )

    engine = "xelatex" if needs_unicode else "pdflatex"
    if not tools.get(engine):
        for cand in ("xelatex", "pdflatex", "lualatex"):
            if tools.get(cand):
                engine = cand
                break

    if uses_biblatex and tools.get("biber") and engine == "xelatex":
        return "xelatex_biber"
    if uses_bibtex and tools.get("bibtex"):
        return f"{engine}_bib"
    return engine


def _build_steps(recipe_id: str, tex_file: Path) -> tuple[str, list[list[str]]]:
    actual_id = detect_recommended_recipe(tex_file) if recipe_id == "auto" else recipe_id
    name = tex_file.name
    stem = tex_file.stem
    flags = ["-interaction=nonstopmode", "-file-line-error", "-synctex=1"]

    if actual_id in ("xelatex", "pdflatex", "lualatex"):
        return actual_id, [[actual_id, *flags, name]]
    if actual_id == "xelatex_bib":
        return actual_id, [
            ["xelatex", *flags, name],
            ["bibtex", stem],
            ["xelatex", *flags, name],
            ["xelatex", *flags, name],
        ]
    if actual_id == "pdflatex_bib":
        return actual_id, [
            ["pdflatex", *flags, name],
            ["bibtex", stem],
            ["pdflatex", *flags, name],
            ["pdflatex", *flags, name],
        ]
    if actual_id == "lualatex_bib":
        return actual_id, [
            ["lualatex", *flags, name],
            ["bibtex", stem],
            ["lualatex", *flags, name],
            ["lualatex", *flags, name],
        ]
    if actual_id == "xelatex_biber":
        return actual_id, [
            ["xelatex", *flags, name],
            ["biber", stem],
            ["xelatex", *flags, name],
            ["xelatex", *flags, name],
        ]
    if actual_id == "latexmk_xe":
        return actual_id, [["latexmk", "-xelatex", *flags, name]]
    if actual_id == "latexmk_pdf":
        return actual_id, [["latexmk", "-pdf", *flags, name]]
    if actual_id == "latexmk_lua":
        return actual_id, [["latexmk", "-lualatex", *flags, name]]

    raise ValueError(f"Unsupported compile recipe: {recipe_id}")


def _extract_diagnostics(log_text: str) -> list[dict[str, Any]]:
    """Extract concise error and warning entries with line numbers from compiler output."""
    diags: list[dict[str, Any]] = []
    seen: set[tuple[str, int | None, str]] = set()
    lines = log_text.splitlines()

    file_line_re = re.compile(r"^(.+?\.tex):(\d+):\s*(.+)$")
    for idx, line in enumerate(lines):
        m = file_line_re.match(line.strip())
        if m:
            ln = int(m.group(2))
            msg = m.group(3).strip()
            key = ("error", ln, msg[:80])
            if key not in seen:
                seen.add(key)
                diags.append({"level": "error", "line": ln, "message": msg})
            continue
        if line.startswith("! "):
            msg = line[2:].strip()
            ln = None
            for look in range(1, 5):
                if idx + look < len(lines):
                    lm = re.match(r"^l\.(\d+)\b", lines[idx + look].strip())
                    if lm:
                        ln = int(lm.group(1))
                        break
            key = ("error", ln, msg[:80])
            if key not in seen:
                seen.add(key)
                diags.append({"level": "error", "line": ln, "message": msg})
        elif "LaTeX Warning:" in line or "Package " in line and "Warning:" in line:
            msg = line.strip()
            lm = re.search(r"input line (\d+)", msg)
            ln = int(lm.group(1)) if lm else None
            key = ("warning", ln, msg[:80])
            if key not in seen and len(diags) < 40:
                seen.add(key)
                diags.append({"level": "warning", "line": ln, "message": msg})
    return diags[:40]


def compile_tex(tex_file: Path, recipe_id: str = "auto", timeout_per_step: int = 120, new_version: bool = False) -> dict[str, Any]:
    """Run the selected LaTeX compilation recipe on tex_file."""
    tex_file = tex_file.resolve()
    if not tex_file.is_file():
        raise FileNotFoundError(f"TeX file not found: {tex_file}")

    actual_recipe, steps = _build_steps(recipe_id, tex_file)
    pdf_path = tex_file.with_suffix('.pdf')
    if new_version:
        version=1
        while True:
            stem=tex_file.stem+'_v'+str(version)
            if not any(tex_file.with_name(stem+suffix).exists() for suffix in ('.pdf','.tex','.synctex.gz','.aux','.log')):break
            version+=1
        pdf_path=tex_file.with_name(stem+'.pdf')
        for cmd in steps:
            if cmd[0] in ('bibtex','biber'):cmd[-1]=stem
            else:cmd.insert(-1,'-jobname='+stem)
    tools = detect_installed_tools()
    for cmd in steps:
        if not tools.get(cmd[0]):
            raise RuntimeError(
                f"未在系统 PATH 中找到编译工具 `{cmd[0]}`。请先安装 TeX Live / MiKTeX，或切换其他已安装的编译方式。"
            )

    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    started = time.monotonic()
    logs: list[str] = []
    ok = True
    failed_step = None

    for idx, cmd in enumerate(steps, start=1):
        logs.append(f"=== Step {idx}/{len(steps)}: {' '.join(cmd)} ===")
        try:
            proc = subprocess.run(
                cmd,
                cwd=str(tex_file.parent),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                timeout=timeout_per_step,
                creationflags=creationflags,
            )
            out_txt = (proc.stdout or b"").decode("utf-8", errors="replace")
            logs.append(out_txt.strip())
            # Note: bibtex may return non-zero if there are no \citation commands; don't abort unnecessarily
            if proc.returncode != 0 and cmd[0] != "bibtex":
                ok = False
                failed_step = f"{cmd[0]} (exit {proc.returncode})"
                break
        except subprocess.TimeoutExpired:
            ok = False
            failed_step = f"{cmd[0]} 超时（>{timeout_per_step}s）"
            logs.append(f"[ERROR] Command timed out after {timeout_per_step}s.")
            break
        except Exception as exc:
            ok = False
            failed_step = str(exc)
            logs.append(f"[ERROR] {exc}")
            break

    elapsed = round(time.monotonic() - started, 2)
    full_log = "\n".join(logs)
    pdf_exists = pdf_path.is_file()
    diags = _extract_diagnostics(full_log)

    # Keep response log compact (tail 18KB is plenty while preserving all errors)
    log_tail = full_log[-18000:] if len(full_log) > 18000 else full_log

    return {
        "ok": ok and pdf_exists,
        "recipe": recipe_id,
        "resolvedRecipe": actual_recipe,
        "elapsedSeconds": elapsed,
        "failedStep": failed_step,
        "pdfExists": pdf_exists,
        "pdfAbsPath": str(pdf_path) if pdf_exists else "",
        "pdfName": pdf_path.name if pdf_exists else "",
        "diagnostics": diags,
        "log": log_tail,
    }


def _is_aux_file(p: Path) -> bool:
    if not p.is_file():
        return False
    low = p.name.lower()
    if any(low.endswith(cs) for cs in AUX_COMPOUND_SUFFIXES):
        return True
    return p.suffix.lower() in AUX_EXTENSIONS


def list_aux_files(tex_file: Path, scope: str = "stem") -> list[dict[str, Any]]:
    """List removable LaTeX auxiliary files in tex_file's directory.
    scope='stem': only auxiliary files sharing tex_file.stem (e.g. paper.aux, paper.log)
    scope='dir':  all safe auxiliary files in tex_file.parent
    """
    tex_file = tex_file.resolve()
    folder = tex_file.parent
    stem = tex_file.stem
    found: list[dict[str, Any]] = []

    try:
        entries = sorted(folder.iterdir(), key=lambda x: x.name.lower())
    except OSError:
        return []

    for entry in entries:
        if entry.name.startswith(".") or not _is_aux_file(entry):
            continue
        if scope == "stem":
            if not (entry.name == stem or entry.name.startswith(stem + ".")):
                continue
        try:
            sz = entry.stat().st_size
        except OSError:
            sz = 0
        found.append({"name": entry.name, "size": sz, "path": str(entry)})
    return found


def clean_aux_files(tex_file: Path, scope: str = "stem", *, expected=None) -> dict[str, Any]:
    targets = list_aux_files(tex_file, scope=scope)
    if expected is not None and expected != [[item["name"], item["size"]] for item in targets]:
        raise ValueError("文件列表已变化，请核对刷新后的列表再清理。")
    removed: list[str] = []
    freed_bytes = 0
    errors: list[str] = []

    for item in targets:
        p = Path(item["path"])
        try:
            p.unlink()
            removed.append(item["name"])
            freed_bytes += int(item["size"] or 0)
        except OSError as exc:
            errors.append(f"{item['name']}: {exc}")

    return {
        "removedCount": len(removed),
        "removed": removed,
        "freedBytes": freed_bytes,
        "errors": errors,
    }
