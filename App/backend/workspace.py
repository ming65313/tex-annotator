"""Workspace file discovery, safe path resolution, and file read/write helpers."""

from __future__ import annotations

import hashlib
import os
import time
from pathlib import Path
from typing import Any

IGNORED_DIRS = {
    ".git",
    ".svn",
    "node_modules",
    "__pycache__",
    ".venv",
    "venv",
    ".lake",
    ".tex-annotations",
    ".tex-annotator",
    ".tex-annotator-snapshots",
    "tex-annotator",
    "tex-annotator-portable",
}

VISIBLE_EXTS = {".tex", ".bib", ".sty", ".cls"}


class WorkspaceManager:
    def __init__(self, root: Path):
        self.root = root.resolve()
        self._stat_cache: dict[str, tuple[int, int, str]] = {}

    def set_root(self, new_root: str) -> Path:
        p = Path(new_root).expanduser().resolve()
        if not p.exists() or not p.is_dir():
            raise ValueError(f"Directory does not exist: {new_root}")
        self.root = p
        return self.root

    def resolve_safe(self, rel_or_abs: str) -> Path:
        raw = rel_or_abs.strip()
        if not raw:
            raise ValueError("Empty path")
        p = Path(raw)
        if not p.is_absolute():
            p = (self.root / p).resolve()
        else:
            p = p.resolve()
        try:
            rel = p.relative_to(self.root)
            if any(part.rstrip(" .").lower() == ".tex-annotator" for part in rel.parts):
                raise PermissionError("项目内部数据不可作为源文件")
        except ValueError as exc:
            raise PermissionError(f"Path outside workspace root: {rel_or_abs}") from exc
        return p

    def to_rel(self, p: Path) -> str:
        return p.resolve().relative_to(self.root).as_posix()

    def list_tree(self, max_depth: int = 5) -> list[dict[str, Any]]:
        """Return nested folder/file tree containing relevant LaTeX files."""
        def scan(directory: Path, depth: int) -> list[dict[str, Any]]:
            if depth > max_depth:
                return []
            nodes: list[dict[str, Any]] = []
            try:
                entries = sorted(
                    directory.iterdir(),
                    key=lambda x: (not x.is_dir(), x.name.lower()),
                )
            except OSError:
                return []

            for entry in entries:
                if entry.name.startswith(".") and entry.is_dir():
                    continue
                if entry.is_dir():
                    if entry.name in IGNORED_DIRS:
                        continue
                    children = scan(entry, depth + 1)
                    if children:
                        nodes.append(
                            {
                                "type": "dir",
                                "name": entry.name,
                                "path": self.to_rel(entry),
                                "children": children,
                            }
                        )
                elif entry.is_file() and entry.suffix.lower() in VISIBLE_EXTS:
                    nodes.append(
                        {
                            "type": "file",
                            "name": entry.name,
                            "ext": entry.suffix.lower(),
                            "path": self.to_rel(entry),
                            "size": entry.stat().st_size,
                            "annotationCount": 0,
                        }
                    )
            return nodes

        return scan(self.root, 0)

    def read_file(self, rel_path: str) -> dict[str, Any]:
        p = self.resolve_safe(rel_path)
        if not p.is_file():
            raise FileNotFoundError(f"File not found: {rel_path}")
        raw_bytes = p.read_bytes()
        text = raw_bytes.decode("utf-8", errors="replace")
        stat = p.stat()
        sha = hashlib.sha256(raw_bytes).hexdigest()[:16]
        return {
            "path": self.to_rel(p),
            "absPath": str(p),
            "name": p.name,
            "content": text,
            "mtime": stat.st_mtime,
            "size": stat.st_size,
            "sha256": sha,
            "lineCount": text.count("\n") + 1,
        }

    def stat_file(self, rel_path: str) -> dict[str, Any]:
        p = self.resolve_safe(rel_path)
        if not p.is_file():
            raise FileNotFoundError(f"File not found: {rel_path}")
        stat = p.stat()
        key = str(p)
        cached = self._stat_cache.get(key)
        if cached and cached[0] == stat.st_mtime_ns and cached[1] == stat.st_size:
            sha = cached[2]
        else:
            sha = hashlib.sha256(p.read_bytes()).hexdigest()[:16]
            self._stat_cache[key] = (stat.st_mtime_ns, stat.st_size, sha)
        return {
            "path": self.to_rel(p),
            "mtime": stat.st_mtime,
            "size": stat.st_size,
            "sha256": sha,
        }

    def write_file(self, rel_path: str, content: str) -> dict[str, Any]:
        p = self.resolve_safe(rel_path)
        # Preserve CRLF if original file predominantly used CRLF
        if p.is_file():
            existing = p.read_bytes()
            if b"\r\n" in existing and "\r\n" not in content:
                content = content.replace("\n", "\r\n")
        tmp = p.with_name(p.name + ".tmp_save")
        tmp.write_bytes(content.encode("utf-8"))
        last_err: Exception | None = None
        for attempt in range(6):
            try:
                os.replace(tmp, p)
                last_err = None
                break
            except PermissionError as exc:
                last_err = exc
                time.sleep(0.06 * (attempt + 1))
        if last_err is not None:
            raise last_err
        return self.read_file(self.to_rel(p))
