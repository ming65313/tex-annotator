"""Sidecar .annotations.json storage, multi-anchor fuzzy re-anchoring, and export engine."""

from __future__ import annotations

import difflib
import hashlib
import json
import os
import re
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def _atomic_replace(tmp: Path, dest: Path, retries: int = 6) -> None:
    """Windows-safe os.replace with brief retries for transient antivirus/editor locks."""
    last_err: Exception | None = None
    for attempt in range(retries):
        try:
            os.replace(tmp, dest)
            return
        except PermissionError as exc:
            last_err = exc
            time.sleep(0.06 * (attempt + 1))
    if last_err is not None:
        raise last_err


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def sidecar_path_for(tex_file: Path) -> Path:
    return tex_file.with_name(tex_file.name + ".annotations.json")


_SIDECAR_SHA_CACHE: dict[str, tuple[int, int, str]] = {}


def sidecar_sha256(tex_file: Path) -> str:
    """Return short hash of the sidecar .annotations.json (cached by mtime_ns + size)."""
    sp = sidecar_path_for(tex_file)
    if not sp.is_file():
        return ""
    try:
        st = sp.stat()
        key = str(sp)
        cached = _SIDECAR_SHA_CACHE.get(key)
        if cached and cached[0] == st.st_mtime_ns and cached[1] == st.st_size:
            return cached[2]
        sha = hashlib.sha256(sp.read_bytes()).hexdigest()[:16]
        _SIDECAR_SHA_CACHE[key] = (st.st_mtime_ns, st.st_size, sha)
        return sha
    except OSError:
        return ""


def _tex_to_plain_excerpt(tex_snippet: str) -> str:
    """Best-effort readable excerpt from a LaTeX snippet for DOM text highlighting."""
    s = tex_snippet.replace("\r\n", "\n")
    s = s.replace("---", "—").replace("--", "–").replace("``", "“").replace("''", "”").replace("~", " ")
    s = re.sub(r"\\(?:emph|textbf|textit|textup|textrm|texttt|textsf|textsc|underline)\{([^{}]*)\}", r"\1", s)
    s = re.sub(r"\\label\{[^}]*\}", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:300]


def build_anchor_from_snippet(
    tex_content: str,
    quote_tex: str,
    hint_line: int | None = None,
) -> dict[str, Any]:
    """Locate quote_tex inside tex_content (read-only) and return a full multi-anchor dict."""
    norm_text = tex_content.replace("\r\n", "\n")
    starts = _line_starts(norm_text)
    lines = norm_text.split("\n")
    q = quote_tex.replace("\r\n", "\n").strip()

    match_start = -1
    match_end = -1
    matched_exact = q

    if q:
        # 1. Collect all exact occurrences
        hits: list[int] = []
        pos = 0
        while True:
            idx = norm_text.find(q, pos)
            if idx == -1:
                break
            hits.append(idx)
            pos = idx + 1
            if len(hits) >= 40:
                break
        if hits:
            if hint_line is not None:
                best = min(hits, key=lambda h: abs(_offset_to_line(starts, h) - hint_line))
            else:
                best = hits[0]
            match_start = best
            match_end = best + len(q)
            matched_exact = norm_text[match_start:match_end]
        else:
            # 2. Whitespace-flexible regex match
            tokens = q.split()
            if 1 <= len(tokens) <= 80:
                pattern = r"\s+".join(re.escape(t) for t in tokens)
                all_m = list(re.finditer(pattern, norm_text))
                if all_m:
                    if hint_line is not None:
                        m = min(all_m, key=lambda mm: abs(_offset_to_line(starts, mm.start()) - hint_line))
                    else:
                        m = all_m[0]
                    match_start = m.start()
                    match_end = m.end()
                    matched_exact = m.group(0)

    # 3. Fallback to hint_line if quote couldn't be found verbatim
    if match_start == -1 and hint_line is not None and 1 <= hint_line <= len(lines):
        match_start = starts[hint_line - 1]
        match_end = match_start + len(lines[hint_line - 1])
        matched_exact = lines[hint_line - 1].strip() or q

    if match_start == -1:
        raise ValueError(f"Could not locate quote in .tex file: {q[:80]!r}")

    start_line = _offset_to_line(starts, match_start)
    end_line = _offset_to_line(starts, max(match_start, match_end - 1))
    prefix = norm_text[max(0, match_start - 60) : match_start]
    suffix = norm_text[match_end : min(len(norm_text), match_end + 60)]

    # Infer enclosing section, environment, and nearest \label above start_line
    before_text = norm_text[:match_start]
    sec_matches = list(re.finditer(r"\\(?:sub)?section\*?(?:\[[^\]]*\])?\{([^}]+)\}", before_text))
    section = sec_matches[-1].group(1).strip() if sec_matches else ""

    env_stack: list[str] = []
    for em in re.finditer(r"\\(begin|end)\{([^}]+)\}", before_text):
        kind, ename = em.group(1), em.group(2).strip()
        if kind == "begin":
            env_stack.append(ename)
        elif env_stack and env_stack[-1] == ename:
            env_stack.pop()
    context_env = env_stack[-1] if env_stack and env_stack[-1] != "document" else "paragraph"

    lbl_matches = list(re.finditer(r"\\label\{([^}]+)\}", before_text[-1200:]))
    nearest_label = lbl_matches[-1].group(1).strip() if lbl_matches else ""

    return {
        "startLine": start_line,
        "endLine": end_line,
        "startOffset": match_start,
        "endOffset": match_end,
        "exactTeX": matched_exact,
        "exactText": _tex_to_plain_excerpt(matched_exact),
        "prefix": prefix,
        "suffix": suffix,
        "contextEnv": context_env,
        "nearestLabel": nearest_label,
        "section": section,
    }


def _line_starts(text: str) -> list[int]:
    starts = [0]
    for idx, ch in enumerate(text):
        if ch == "\n":
            starts.append(idx + 1)
    return starts


def _offset_to_line(starts: list[int], offset: int) -> int:
    """Convert 0-based char offset to 1-based line number."""
    lo, hi = 0, len(starts) - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        if starts[mid] <= offset:
            lo = mid + 1
        else:
            hi = mid - 1
    return max(1, hi + 1)


def _normalize_ws(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip()


def load_sidecar(tex_file: Path, rel_path: str) -> dict[str, Any]:
    sp = sidecar_path_for(tex_file)
    if not sp.is_file():
        return {
            "version": 1,
            "file": rel_path,
            "annotations": [],
        }
    try:
        data = json.loads(sp.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError("Invalid JSON root")
        data.setdefault("version", 1)
        data["file"] = rel_path
        data.setdefault("annotations", [])
        return data
    except Exception:
        return {
            "version": 1,
            "file": rel_path,
            "annotations": [],
        }


def save_sidecar(tex_file: Path, data: dict[str, Any]) -> None:
    sp = sidecar_path_for(tex_file)
    anns = data.get("annotations", [])
    if not anns and not sp.is_file():
        return
    tmp = sp.with_name(sp.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    _atomic_replace(tmp, sp)


def _score_candidate(
    text: str,
    start: int,
    end: int,
    starts: list[int],
    anchor: dict[str, Any],
) -> float:
    prefix_want = anchor.get("prefix") or ""
    suffix_want = anchor.get("suffix") or ""
    old_line = int(anchor.get("startLine") or 1)

    actual_prefix = text[max(0, start - max(60, len(prefix_want))) : start]
    actual_suffix = text[end : min(len(text), end + max(60, len(suffix_want)))]

    p_score = (
        difflib.SequenceMatcher(None, prefix_want[-60:], actual_prefix[-60:]).ratio()
        if prefix_want
        else 0.5
    )
    s_score = (
        difflib.SequenceMatcher(None, suffix_want[:60], actual_suffix[:60]).ratio()
        if suffix_want
        else 0.5
    )
    cand_line = _offset_to_line(starts, start)
    line_dist = abs(cand_line - old_line)
    prox_score = 1.0 / (1.0 + line_dist / 30.0)
    return 0.45 * p_score + 0.45 * s_score + 0.10 * prox_score


_TOKEN_RE = re.compile(r"[A-Za-z0-9\\]{3,}|[\u4e00-\u9fff]{2,}")


def _extract_tokens(s: str) -> set[str]:
    return set(_TOKEN_RE.findall(s))


def _recover_between_affixes(norm_text: str, prefix: str, suffix: str, old_start_line: int, starts: list[int]) -> tuple[int, int] | None:
    """Recover original span between prefix and suffix when an applied edit was reverted."""
    pre = prefix.replace("\r\n", "\n")
    suf = suffix.replace("\r\n", "\n")
    if not pre or not suf:
        return None

    # Find candidate suffix hits first (usually unique), disambiguated by proximity to old_start_line
    s_hits: list[int] = []
    for slen in (len(suf), 45, 30, 18):
        if slen <= 0 or len(suf) < slen:
            continue
        sub = suf[:slen]
        pos = 0
        while True:
            idx = norm_text.find(sub, pos)
            if idx == -1:
                break
            s_hits.append(idx)
            pos = idx + 1
            if len(s_hits) >= 20:
                break
        if s_hits:
            break
    if not s_hits:
        return None

    s_hits.sort(key=lambda idx: abs(_offset_to_line(starts, idx) - old_start_line))

    for s_idx in s_hits:
        win_lo = max(0, s_idx - 8000)
        for plen in (len(pre), 45, 30, 18):
            if plen <= 0 or len(pre) < plen:
                continue
            psub = pre[-plen:]
            p_idx = norm_text.rfind(psub, win_lo, s_idx)
            if p_idx != -1:
                start = p_idx + len(psub)
                if start <= s_idx:
                    return start, s_idx
    return None


def reconcile_annotations(tex_file: Path, rel_path: str, tex_content: str) -> dict[str, Any]:
    """Verify and re-anchor all annotations against the current .tex file text.

    Also detects when a previously applied AI suggestion has been reverted (e.g. by
    restoring a historical snapshot) and automatically re-opens the annotation with
    its original pre-apply anchor!
    """
    data = load_sidecar(tex_file, rel_path)
    anns = data.get("annotations", [])
    if not anns:
        return data

    # Normalize CRLF for consistent offset computation while keeping line numbers identical
    norm_text = tex_content.replace("\r\n", "\n")
    lines = norm_text.split("\n")
    starts = _line_starts(norm_text)
    changed = False

    # Lazily built once only if at least one annotation needs Level-3 fuzzy matching
    norm_lines: list[str] | None = None
    line_tokens: list[set[str]] | None = None

    for ann in anns:
        anchor = ann.get("anchor")
        if not isinstance(anchor, dict):
            continue
        exact_tex = (anchor.get("exactTeX") or "").replace("\r\n", "\n")
        old_start_line = int(anchor.get("startLine") or 1)
        old_end_line = int(anchor.get("endLine") or old_start_line)

        # Auto-reopen previously applied suggestions if the file was reverted to a pre-apply version!
        if ann.get("appliedAt"):
            sug_tex = (ann.get("suggestedTeX") or "").replace("\r\n", "\n")
            action = _normalize_suggestion_action(ann.get("suggestionAction"), sug_tex)
            orig_tex = (anchor.get("originalTeX") or "").replace("\r\n", "\n")
            reverted = False
            recovered_span: tuple[int, int] | None = None

            if action == "delete":
                target_orig = orig_tex or exact_tex
                if target_orig and target_orig in norm_text:
                    idx = norm_text.find(target_orig)
                    recovered_span = (idx, idx + len(target_orig))
                    reverted = True
            elif action in ("replace", "insert_after", "insert_before"):
                sug_still_present = bool(sug_tex and sug_tex in norm_text)
                if not sug_still_present:
                    if orig_tex and orig_tex in norm_text:
                        idx = norm_text.find(orig_tex)
                        recovered_span = (idx, idx + len(orig_tex))
                        reverted = True
                    else:
                        span = _recover_between_affixes(
                            norm_text,
                            anchor.get("prefix") or "",
                            anchor.get("suffix") or "",
                            old_start_line,
                            starts,
                        )
                        if span is not None and span[1] > span[0]:
                            cand_txt = norm_text[span[0] : span[1]]
                            if cand_txt != sug_tex:
                                recovered_span = span
                                reverted = True

            if reverted and recovered_span is not None:
                so, eo = recovered_span
                rec_tex = norm_text[so:eo]
                anchor["exactTeX"] = rec_tex
                anchor["exactText"] = _tex_to_plain_excerpt(rec_tex)
                anchor["startOffset"] = so
                anchor["endOffset"] = eo
                anchor["startLine"] = _offset_to_line(starts, so)
                anchor["endLine"] = _offset_to_line(starts, max(so, eo - 1))
                anchor["prefix"] = norm_text[max(0, so - 60) : so]
                anchor["suffix"] = norm_text[eo : min(len(norm_text), eo + 60)]
                ann["status"] = "open"
                ann["appliedAt"] = None
                ann["anchorStatus"] = "valid"
                ann["updatedAt"] = _now_iso()
                changed = True
                continue

        if not exact_tex.strip():
            # Line-only or block anchor without exactTeX
            if 1 <= old_start_line <= len(lines):
                if ann.get("anchorStatus") != "valid":
                    ann["anchorStatus"] = "valid"
                    changed = True
            else:
                if ann.get("anchorStatus") != "orphaned":
                    ann["anchorStatus"] = "orphaned"
                    changed = True
            continue

        # Level 1: Check stored exact window around old_start_line..old_end_line
        if lines and 1 <= old_start_line <= len(lines) + 2:
            l0 = max(1, min(len(lines), old_start_line - 1))
            l1 = max(l0, min(len(lines), old_end_line + 1))
            win_start = starts[l0 - 1]
            win_end = starts[l1 - 1] + len(lines[l1 - 1])
            local_idx = norm_text.find(exact_tex, win_start, win_end)
        else:
            local_idx = -1
        if local_idx != -1:
            new_sl = _offset_to_line(starts, local_idx)
            new_el = _offset_to_line(starts, local_idx + max(0, len(exact_tex) - 1))
            if (
                new_sl != old_start_line
                or new_el != old_end_line
                or anchor.get("startOffset") != local_idx
                or ann.get("anchorStatus") != "valid"
            ):
                anchor["startLine"] = new_sl
                anchor["endLine"] = new_el
                anchor["startOffset"] = local_idx
                anchor["endOffset"] = local_idx + len(exact_tex)
                ann["anchorStatus"] = "valid"
                changed = True
            continue

        # Level 2: Exact substring search across entire file, ranked by prefix/suffix + proximity
        hits: list[int] = []
        search_pos = 0
        while True:
            idx = norm_text.find(exact_tex, search_pos)
            if idx == -1:
                break
            hits.append(idx)
            search_pos = idx + 1
            if len(hits) >= 40:
                break

        if hits:
            best_idx = max(
                hits,
                key=lambda h: _score_candidate(norm_text, h, h + len(exact_tex), starts, anchor),
            )
            new_sl = _offset_to_line(starts, best_idx)
            new_el = _offset_to_line(starts, best_idx + max(0, len(exact_tex) - 1))
            anchor["startLine"] = new_sl
            anchor["endLine"] = new_el
            anchor["startOffset"] = best_idx
            anchor["endOffset"] = best_idx + len(exact_tex)
            anchor["prefix"] = norm_text[max(0, best_idx - 60) : best_idx]
            anchor["suffix"] = norm_text[best_idx + len(exact_tex) : best_idx + len(exact_tex) + 60]
            ann["anchorStatus"] = "reanchored" if new_sl != old_start_line else "valid"
            changed = True
            continue

        # Level 3: Fast token-prefiltered fuzzy search (avoids O(N) SequenceMatcher scans on large files)
        target_norm = _normalize_ws(exact_tex)
        if not target_norm:
            if ann.get("anchorStatus") != "orphaned":
                ann["anchorStatus"] = "orphaned"
                changed = True
            continue

        if norm_lines is None:
            norm_lines = [_normalize_ws(ln) for ln in lines]
            line_tokens = [_extract_tokens(ln) for ln in norm_lines]

        target_tokens = _extract_tokens(target_norm)
        span_lines = max(1, min(12, old_end_line - old_start_line + 1))

        # First check fast exact normalized containment on single lines / windows using token overlap prefilter
        candidates: list[tuple[float, int, int]] = []
        min_overlap = max(1, int(len(target_tokens) * 0.35)) if target_tokens else 0
        t_len = len(target_norm)

        for li in range(len(lines)):
            if target_tokens:
                if span_lines == 1:
                    ov = len(target_tokens & line_tokens[li])
                else:
                    merged: set[str] = set()
                    for k in range(li, min(len(lines), li + span_lines)):
                        merged.update(line_tokens[k])
                    ov = len(target_tokens & merged)
                if ov < min_overlap:
                    continue
                score_hint = ov / len(target_tokens)
            else:
                if abs(li + 1 - old_start_line) > 40:
                    continue
                score_hint = 0.5
            candidates.append((score_hint, li, min(len(lines), li + span_lines)))

        # Only run exact SequenceMatcher on the top-10 highest token-overlap windows!
        candidates.sort(key=lambda x: (-x[0], abs(x[1] + 1 - old_start_line)))
        best_ratio = 0.0
        best_range: tuple[int, int] | None = None

        for _, li, end_li in candidates[:10]:
            chunk_norm = " ".join(norm_lines[li:end_li]).strip()
            if not chunk_norm:
                continue
            if target_norm in chunk_norm:
                best_ratio = 0.94
                best_range = (li + 1, end_li)
                break
            if len(chunk_norm) > max(t_len * 4, 400):
                continue
            sm = difflib.SequenceMatcher(None, target_norm, chunk_norm)
            if sm.quick_ratio() < 0.76:
                continue
            ratio = sm.ratio()
            if ratio > best_ratio:
                best_ratio = ratio
                best_range = (li + 1, end_li)

        if best_ratio >= 0.76 and best_range is not None:
            new_sl, new_el = best_range
            anchor["startLine"] = new_sl
            anchor["endLine"] = new_el
            anchor["startOffset"] = starts[new_sl - 1]
            anchor["endOffset"] = starts[new_el - 1] + len(lines[new_el - 1])
            ann["anchorStatus"] = "reanchored"
            changed = True
        else:
            if ann.get("anchorStatus") != "orphaned":
                ann["anchorStatus"] = "orphaned"
                changed = True

    if changed:
        save_sidecar(tex_file, data)
    return data


VALID_SUGGESTION_ACTIONS = {"", "replace", "delete", "insert_after", "insert_before"}
VALID_PRIORITIES = {"high", "medium", "low"}


def _normalize_priority(val: str | None) -> str:
    p = (val or "medium").strip().lower()
    if p in ("high", "h", "p0", "p1", "高", "重要", "critical"):
        return "high"
    if p in ("low", "l", "p3", "低", "次要", "minor"):
        return "low"
    return "medium"


def _normalize_suggestion_action(action: str | None, suggested_tex: str) -> str:
    act = (action or "").strip().lower()
    if act in ("insert", "add", "append"):
        act = "insert_after"
    elif act in ("prepend",):
        act = "insert_before"
    elif act in ("remove", "del"):
        act = "delete"
    elif act in ("modify", "edit"):
        act = "replace"
    if act not in VALID_SUGGESTION_ACTIONS:
        act = ""
    if not act and suggested_tex.strip():
        act = "replace"
    return act


def create_annotation(tex_file: Path, rel_path: str, payload: dict[str, Any]) -> dict[str, Any]:
    data = load_sidecar(tex_file, rel_path)
    now = _now_iso()
    suggested = (payload.get("suggestedTeX") or "").strip()
    action = _normalize_suggestion_action(payload.get("suggestionAction"), suggested)
    priority = _normalize_priority(payload.get("priority"))
    ann = {
        "id": f"ann_{uuid.uuid4().hex[:10]}",
        "file": rel_path,
        "author": (payload.get("author") or "user").strip(),
        "status": payload.get("status") or "open",
        "priority": priority,
        "tags": list(payload.get("tags") or []),
        "color": payload.get("color") or "amber",
        "anchorType": payload.get("anchorType") or "selection",  # selection | block | source
        "anchorStatus": "valid",
        "anchor": payload.get("anchor") or {},
        "body": (payload.get("body") or "").strip(),
        "suggestionAction": action,
        "suggestedTeX": suggested,
        "appliedAt": None,
        "replies": [],
        "createdAt": now,
        "updatedAt": now,
    }
    data["annotations"].append(ann)
    save_sidecar(tex_file, data)
    return ann


def update_annotation(
    tex_file: Path, rel_path: str, ann_id: str, patch: dict[str, Any]
) -> dict[str, Any]:
    data = load_sidecar(tex_file, rel_path)
    for ann in data["annotations"]:
        if ann.get("id") == ann_id:
            for field in (
                "status",
                "priority",
                "tags",
                "color",
                "body",
                "anchor",
                "anchorStatus",
                "anchorType",
                "author",
                "suggestionAction",
                "suggestedTeX",
                "appliedAt",
            ):
                if field in patch:
                    ann[field] = _normalize_priority(patch[field]) if field == "priority" else patch[field]
            ann["updatedAt"] = _now_iso()
            save_sidecar(tex_file, data)
            return ann
    raise KeyError(f"Annotation not found: {ann_id}")


def apply_suggestion(tex_file: Path, rel_path: str, ann_id: str) -> tuple[str, dict[str, Any]]:
    """Explicitly triggered by user: apply replace / delete / insert_before / insert_after safely."""
    raw_bytes = tex_file.read_bytes()
    use_crlf = b"\r\n" in raw_bytes
    raw_text = raw_bytes.decode("utf-8", errors="replace")
    norm_text = raw_text.replace("\r\n", "\n")

    # Reconcile first to ensure anchor offsets are exact against current file
    data = reconcile_annotations(tex_file, rel_path, norm_text)
    target_ann = None
    for a in data["annotations"]:
        if a.get("id") == ann_id:
            target_ann = a
            break
    if not target_ann:
        raise KeyError(f"Annotation not found: {ann_id}")

    suggested = (target_ann.get("suggestedTeX") or "").replace("\r\n", "\n")
    action = _normalize_suggestion_action(target_ann.get("suggestionAction"), suggested)
    if not action:
        raise ValueError("This annotation does not contain an actionable suggestion.")
    if action in ("replace", "insert_after", "insert_before") and not suggested.strip():
        raise ValueError(f"Action '{action}' requires non-empty suggestedTeX.")
    if target_ann.get("anchorStatus") == "orphaned":
        raise ValueError("Anchor is orphaned; cannot safely auto-apply suggestion.")

    anc = target_ann.get("anchor") or {}
    exact = (anc.get("exactTeX") or "").replace("\r\n", "\n")
    so = anc.get("startOffset")
    eo = anc.get("endOffset")

    if not (isinstance(so, int) and isinstance(eo, int) and norm_text[so:eo] == exact and exact):
        idx = norm_text.find(exact) if exact else -1
        if idx == -1:
            raise ValueError("Original exactTeX no longer matches file content; please edit manually.")
        so, eo = idx, idx + len(exact)

    if action == "replace":
        new_norm = norm_text[:so] + suggested + norm_text[eo:]
        new_exact = suggested
        new_so, new_eo = so, so + len(suggested)
    elif action == "delete":
        # If deleting an entire standalone line (preceded by BOF/\n and followed by \n), clean up the extra newline
        del_start, del_end = so, eo
        if (del_start == 0 or norm_text[del_start - 1] == "\n") and del_end < len(norm_text) and norm_text[del_end] == "\n":
            del_end += 1
        elif del_start > 0 and norm_text[del_start - 1] == " " and del_end < len(norm_text) and norm_text[del_end] == " ":
            del_end += 1
        new_norm = norm_text[:del_start] + norm_text[del_end:]
        new_exact = exact
        new_so, new_eo = del_start, del_start
    elif action == "insert_after":
        # Smart separator: if suggested looks like a new block/paragraph or starts after a line end, insert on new line
        is_block_insert = "\n" in suggested or suggested.lstrip().startswith("\\begin{") or suggested.lstrip().startswith("\\section")
        if is_block_insert:
            sep = "\n\n" if (eo < len(norm_text) and norm_text[eo : eo + 1] == "\n") else "\n"
            inserted = sep + suggested
        else:
            needs_space = (
                exact
                and not exact[-1].isspace()
                and not suggested[0].isspace()
                and suggested[0] not in ".,;:!?)]}，。；：！？"
            )
            inserted = (" " if needs_space else "") + suggested
        new_norm = norm_text[:eo] + inserted + norm_text[eo:]
        new_exact = suggested
        new_so, new_eo = eo, eo + len(inserted)
    elif action == "insert_before":
        is_block_insert = "\n" in suggested or suggested.lstrip().startswith("\\begin{") or suggested.lstrip().startswith("\\section")
        if is_block_insert:
            sep = "\n\n" if (so == 0 or norm_text[so - 1] == "\n") else "\n"
            inserted = suggested + sep
        else:
            needs_space = (
                exact
                and not exact[0].isspace()
                and not suggested[-1].isspace()
            )
            inserted = suggested + (" " if needs_space else "")
        new_norm = norm_text[:so] + inserted + norm_text[so:]
        new_exact = suggested
        new_so, new_eo = so, so + len(inserted)
    else:
        raise ValueError(f"Unsupported action: {action}")

    out_text = new_norm.replace("\n", "\r\n") if use_crlf else new_norm
    tmp = tex_file.with_name(tex_file.name + ".tmp_apply")
    tmp.write_bytes(out_text.encode("utf-8"))
    _atomic_replace(tmp, tex_file)

    now = _now_iso()
    # Preserve pre-apply originalTeX so restoring an earlier snapshot can auto-reopen this annotation!
    if not target_ann["anchor"].get("originalTeX"):
        target_ann["anchor"]["originalTeX"] = exact
    target_ann["status"] = "resolved"
    target_ann["appliedAt"] = now
    target_ann["updatedAt"] = now
    if action != "delete":
        target_ann["anchor"]["exactTeX"] = new_exact
        target_ann["anchor"]["exactText"] = _tex_to_plain_excerpt(new_exact)
    target_ann["anchor"]["startOffset"] = new_so
    target_ann["anchor"]["endOffset"] = new_eo
    save_sidecar(tex_file, data)

    # Reconcile all annotations against updated text so sibling anchors shift cleanly
    updated_data = reconcile_annotations(tex_file, rel_path, new_norm)
    return out_text, updated_data


def delete_annotation(tex_file: Path, rel_path: str, ann_id: str) -> bool:
    data = load_sidecar(tex_file, rel_path)
    before = len(data["annotations"])
    data["annotations"] = [a for a in data["annotations"] if a.get("id") != ann_id]
    if len(data["annotations"]) == before:
        return False
    save_sidecar(tex_file, data)
    return True


def add_reply(tex_file: Path, rel_path: str, ann_id: str, body: str) -> dict[str, Any]:
    data = load_sidecar(tex_file, rel_path)
    for ann in data["annotations"]:
        if ann.get("id") == ann_id:
            reply = {
                "id": f"rep_{uuid.uuid4().hex[:8]}",
                "body": body.strip(),
                "createdAt": _now_iso(),
            }
            ann.setdefault("replies", []).append(reply)
            ann["updatedAt"] = _now_iso()
            save_sidecar(tex_file, data)
            return ann
    raise KeyError(f"Annotation not found: {ann_id}")


def export_markdown(
    annotations: list[dict[str, Any]],
    title: str,
    group_by: str = "file",
) -> str:
    status_label = {"open": "待处理", "resolved": "已解决"}
    lines: list[str] = [
        f"# 论文批注报告：{title}",
        "",
        f"- 导出时间：{_now_iso()}",
        f"- 批注总数：{len(annotations)}（待处理：{sum(1 for a in annotations if a.get('status') != 'resolved')}，已解决：{sum(1 for a in annotations if a.get('status') == 'resolved')}）",
        "",
    ]

    def sort_key(a: dict[str, Any]) -> tuple[str, int]:
        anc = a.get("anchor") or {}
        return (a.get("file") or "", int(anc.get("startLine") or 0))

    ordered = sorted(annotations, key=sort_key)

    if group_by == "tag":
        buckets: dict[str, list[dict[str, Any]]] = {}
        for a in ordered:
            tags = a.get("tags") or ["未分类"]
            for t in tags:
                buckets.setdefault(t, []).append(a)
        groups = list(buckets.items())
    else:
        buckets = {}
        for a in ordered:
            sec = (a.get("anchor") or {}).get("section") or a.get("file") or "未分组"
            key = f"{a.get('file', '')} — {sec}" if a.get("file") and sec != a.get("file") else sec
            buckets.setdefault(key, []).append(a)
        groups = list(buckets.items())

    for gname, items in groups:
        lines.append(f"## {gname}")
        lines.append("")
        for idx, a in enumerate(items, start=1):
            anc = a.get("anchor") or {}
            sl = anc.get("startLine", "?")
            el = anc.get("endLine", sl)
            loc = f"L{sl}" if sl == el else f"L{sl}-L{el}"
            tags = " / ".join(a.get("tags") or []) or "无标签"
            st = status_label.get(a.get("status", "open"), a.get("status", "open"))
            pri_map = {"high": "🔴高", "medium": "中", "low": "低"}
            pri = pri_map.get(_normalize_priority(a.get("priority")), "中")
            orphan = " ⚠️ 位置待重绑" if a.get("anchorStatus") == "orphaned" else ""
            lines.append(f"### {idx}. [{st} | 优先级:{pri}] `{a.get('file', '')}:{loc}`（{tags}）{orphan}")
            quote = (anc.get("exactTeX") or anc.get("exactText") or "").strip()
            if quote:
                lines.append("")
                lines.append("```latex")
                lines.append(quote)
                lines.append("```")
            lines.append("")
            lines.append(a.get("body") or "（无正文）")
            for rep in a.get("replies") or []:
                lines.append(f"- **追评**（{rep.get('createdAt', '')}）：{rep.get('body', '')}")
            lines.append("")
    return "\n".join(lines).strip() + "\n"


def export_ai_prompt(
    annotations: list[dict[str, Any]],
    file_contents: dict[str, str],
    only_open: bool = True,
) -> str:
    filtered = [
        a for a in annotations if (not only_open or a.get("status", "open") != "resolved")
    ]
    pri_rank = {"high": 0, "medium": 1, "low": 2}
    filtered.sort(
        key=lambda a: (
            pri_rank.get(_normalize_priority(a.get("priority")), 1),
            a.get("file") or "",
            int((a.get("anchor") or {}).get("startLine") or 0),
        )
    )

    lines: list[str] = [
        "请根据以下论文批注清单，逐条检查并修订对应的 LaTeX（.tex）源码。",
        "要求：",
        "1. 保持原有数学符号、自定义宏和排版风格一致；",
        "2. 修改前先简要说明每条修改方案，再给出精准修改；",
        "3. 如某条批注属于疑问或需确认，请先给出严谨分析再提建议。",
        "",
        f"共 {len(filtered)} 条待处理批注：",
        "",
    ]

    for idx, a in enumerate(filtered, start=1):
        fpath = a.get("file") or ""
        anc = a.get("anchor") or {}
        sl = int(anc.get("startLine") or 1)
        el = int(anc.get("endLine") or sl)
        tags = ", ".join(a.get("tags") or []) or "general"
        env = anc.get("contextEnv") or ""
        lbl = anc.get("nearestLabel") or ""

        lines.append(f"---")
        lines.append(f"### 修改项 {idx}")
        lines.append(f"- **文件**：`{fpath}`")
        lines.append(f"- **行号**：L{sl}-L{el}" + (f"（环境：`{env}`）" if env else "") + (f"（标签：`{lbl}`）" if lbl else ""))
        pri_label = {"high": "高（重点）", "medium": "中", "low": "低（可选）"}.get(
            _normalize_priority(a.get("priority")), "中"
        )
        lines.append(f"- **优先级**：{pri_label}")
        lines.append(f"- **分类**：{tags}")

        exact_tex = (anc.get("exactTeX") or "").strip()
        if exact_tex:
            lines.append(f"- **目标片段**：")
            lines.append("```latex")
            lines.append(exact_tex)
            lines.append("```")

        src = file_contents.get(fpath)
        if src:
            src_lines = src.replace("\r\n", "\n").split("\n")
            ctx_from = max(1, sl - 3)
            ctx_to = min(len(src_lines), el + 3)
            lines.append(f"- **源码上下文（L{ctx_from}-L{ctx_to}）**：")
            lines.append("```latex")
            for ln in range(ctx_from, ctx_to + 1):
                marker = ">" if sl <= ln <= el else " "
                lines.append(f"{marker} {ln:4d} | {src_lines[ln - 1]}")
            lines.append("```")

        lines.append(f"- **批注与修改意见**：")
        lines.append(a.get("body") or "")
        for rep in a.get("replies") or []:
            lines.append(f"  - 补充：{rep.get('body', '')}")
        lines.append("")

    return "\n".join(lines).strip() + "\n"


def export_tex_with_comments(
    tex_content: str,
    annotations: list[dict[str, Any]],
    style: str = "comment",
    only_open: bool = False,
) -> str:
    """Insert structured % [ANNOTATION] comments or \\todo{...} markers into a .tex copy."""
    use_crlf = "\r\n" in tex_content
    lines = tex_content.replace("\r\n", "\n").split("\n")

    by_line: dict[int, list[dict[str, Any]]] = {}
    for a in annotations:
        if only_open and a.get("status") == "resolved":
            continue
        sl = int((a.get("anchor") or {}).get("startLine") or 1)
        sl = max(1, min(len(lines), sl))
        by_line.setdefault(sl, []).append(a)

    out: list[str] = []
    for idx, line in enumerate(lines, start=1):
        if idx in by_line:
            for a in by_line[idx]:
                tags = ",".join(a.get("tags") or []) or "note"
                status = a.get("status") or "open"
                body_oneline = re.sub(r"\s+", " ", (a.get("body") or "").strip())
                quote = re.sub(r"\s+", " ", ((a.get("anchor") or {}).get("exactTeX") or "").strip())
                if style == "todo":
                    safe_body = body_oneline.replace("{", "(").replace("}", ")")
                    out.append(f"\\todo[inline]{{[{tags} | {status}] {safe_body}}}")
                else:
                    out.append(f"% [ANNOTATION {a.get('id', '')} | {tags} | {status}] {body_oneline}")
                    if quote:
                        out.append(f"%   Target: {quote[:160]}")
        out.append(line)

    sep = "\r\n" if use_crlf else "\n"
    return sep.join(out)
