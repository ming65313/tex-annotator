"""Persistent user preferences (default .tex file, last opened .tex file, compile recipe)."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

DEFAULT_PREFS: dict[str, Any] = {
    "defaultFile": "",
    "lastFile": "",
    "lastRoot": "",
    "compileRecipe": "auto",
}


class PrefsStore:
    def __init__(self, app_dir: Path):
        self.path = app_dir.resolve() / "user_prefs.json"

    def load(self) -> dict[str, Any]:
        if not self.path.is_file():
            return dict(DEFAULT_PREFS)
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                return dict(DEFAULT_PREFS)
            merged = dict(DEFAULT_PREFS)
            merged.update(data)
            return merged
        except Exception:
            return dict(DEFAULT_PREFS)

    def save(self, prefs: dict[str, Any]) -> dict[str, Any]:
        merged = dict(DEFAULT_PREFS)
        merged.update(prefs)
        tmp = self.path.with_name(self.path.name + ".tmp")
        tmp.write_text(json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.path)
        return merged

    def update(self, **kwargs: Any) -> dict[str, Any]:
        cur = self.load()
        cur.update(kwargs)
        return self.save(cur)

    def resolve_startup_file(self) -> tuple[Path | None, str]:
        """Return (target_tex_path, source) where source is 'default' | 'last' | 'none'."""
        prefs = self.load()
        root = self.path.parent.parent if self.path.parent.name == ".tex-annotator" else self.path.parent
        df = (prefs.get("defaultFile") or "").strip()
        if df:
            p = root / df
            if p.is_file():
                return p.resolve(), "default"
        lf = (prefs.get("lastFile") or "").strip()
        if lf:
            p = root / lf
            if p.is_file():
                return p.resolve(), "last"
        return None, "none"
