"""Desktop project operations. Requests arrive through the private project pipe."""
from __future__ import annotations


import json
import mimetypes
import os
import sys
import threading
import urllib.parse



from pathlib import Path
from typing import Any

# Ensure backend package is importable regardless of cwd
APP_DIR = Path(__file__).resolve().parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from backend.compiler import (
    clean_aux_files,
    compile_tex,
    detect_recommended_recipe,
    get_available_recipes,
    list_aux_files,
)
from backend.prefs import PrefsStore
from backend.history import History
from backend.tex_meta import collect_project_context
from backend.workspace import WorkspaceManager

SERVER_VERSION = "2026.12.07.9"
WEB_DIR = APP_DIR / "web"

class AppState:
    def __init__(
        self,
        root: Path,
        default_file: str | None = None,
        startup_source: str = "none",
        prefs: PrefsStore | None = None,
    ):
        self.ws = WorkspaceManager(root)
        self.default_file = default_file
        self.startup_source = startup_source
        self.prefs = prefs or PrefsStore(APP_DIR)
        self.lock = threading.Lock()


def _read_windows_clipboard(max_chars: int = 300) -> str:
    """Fast, zero-subprocess Win32 CF_UNICODETEXT clipboard reader."""
    if os.name != "nt":
        return ""
    import ctypes

    CF_UNICODETEXT = 13
    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32
    user32.OpenClipboard.argtypes = [ctypes.c_void_p]
    user32.OpenClipboard.restype = ctypes.c_int
    user32.GetClipboardData.argtypes = [ctypes.c_uint]
    user32.GetClipboardData.restype = ctypes.c_void_p
    user32.CloseClipboard.argtypes = []
    user32.CloseClipboard.restype = ctypes.c_int
    kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalLock.restype = ctypes.c_void_p
    kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalUnlock.restype = ctypes.c_int

    if not user32.OpenClipboard(None):
        return ""
    try:
        handle = user32.GetClipboardData(CF_UNICODETEXT)
        if not handle:
            return ""
        ptr = kernel32.GlobalLock(handle)
        if not ptr:
            return ""
        try:
            text = ctypes.wstring_at(ptr)
            return text[:max_chars] if text else ""
        finally:
            kernel32.GlobalUnlock(handle)
    except Exception:
        return ""
    finally:
        user32.CloseClipboard()


def make_handler(state: AppState):
    history=History(state.prefs.path.parent,state.ws.root,state.project)
    with history.lock():pass
    class Handler:
        def handle(self, req):
            if req['url']=='/api/work':
                with history.lock():
                    return dict(status=200,data=history.run(req['body']))
            if req['method']=='PUT' and req['url']=='/api/file':
                body=req['body']
                with history.lock():
                    history.run(dict(action='save',file=body['path'],content=body['content'],sha=body.get('sha')))
                return self.handle(dict(url='/api/file?path='+urllib.parse.quote(body['path']),method='GET'))
            self.path = req["url"]
            self.body = req.get("body", {})
            self.response = {"status": 404, "data": {"error": "Unknown request"}}
            methods = {"GET": self.do_GET, "POST": self.do_POST}
            methods[req["method"]]()
            return self.response

        def _send_json(self, payload, status=200):
            self.response = {"status": status, "data": payload}

        def _send_error_json(self, status, message):
            self._send_json({"error": message}, status)

        def _read_json_body(self):
            return self.body

        def _build_config(self) -> dict[str, Any]:
            has_local_katex = (WEB_DIR / "vendor" / "katex" / "katex.min.js").is_file()
            prefs = state.prefs.load()
            return {
                "workspaceRoot": str(state.ws.root),
                "project": state.project,
                "appDir": str(APP_DIR),
                "serverVersion": SERVER_VERSION,
                "defaultFile": state.default_file,
                "startupSource": state.startup_source,
                "prefs": prefs,
                "recipes": get_available_recipes(),
                "hasLocalKatex": has_local_katex,
            }

        def _build_tree(self) -> list[dict[str, Any]]:
            tree = state.ws.list_tree()
            with history.lock():
                def counts(nodes):
                    for node in nodes:
                        if node['type'] == 'dir':
                            counts(node['children'])
                        else:
                            node['annotationCount'] = sum(
                                a['status'] == 'pending'
                                for r in history.rounds
                                if r['file'] == node['path']
                                for a in r['items']
                            )
                counts(tree)
            return tree

        def _build_file(self, rel: str, with_review: bool = False) -> dict[str, Any]:
            info = state.ws.read_file(rel)
            file_path = state.ws.resolve_safe(rel)
            with state.lock:
                project_meta = collect_project_context(file_path, state.ws.root, state.project["main"])
                prefs = state.prefs.update(
                    lastFile=state.ws.to_rel(file_path),
                    lastRoot=".",
                )
                df = (prefs.get("defaultFile") or "").strip()
                is_default = bool(df and (state.ws.root / df).resolve() == file_path.resolve())
                rec_recipe = detect_recommended_recipe(file_path)
            project_meta["mainFile"] = state.project["main"]
            info["project"] = project_meta
            info["annotations"] = []
            info["annSha256"] = history.data["revision"]
            info["snapshotCount"] = len(history.data["versions"])
            info["isDefaultFile"] = is_default
            info["recommendedRecipe"] = rec_recipe
            pdf_cand = file_path.with_suffix(".pdf")
            info["pdfRelPath"] = state.ws.to_rel(pdf_cand) if pdf_cand.is_file() else ""
            if with_review:
                with history.lock():
                    info["reviewData"] = history.run(dict(action="review", file=info["path"], projectReview=True))
            return info

        def do_GET(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)

            try:
                if path == "/api/clipboard":
                    self._send_json({"text": _read_windows_clipboard()})
                    return

                if path == "/api/boot":
                    cfg = self._build_config()
                    tree = self._build_tree()
                    initial_file = None
                    if state.default_file:
                        try:
                            initial_file = self._build_file(state.default_file, with_review=True)
                        except Exception:
                            initial_file = None
                    self._send_json({"config": cfg, "tree": tree, "initialFile": initial_file})
                    return

                if path == "/api/config":
                    self._send_json(self._build_config())
                    return

                if path == "/api/aux":
                    rel = (qs.get("path") or [""])[0]
                    scope = (qs.get("scope") or ["stem"])[0]
                    file_path = state.ws.resolve_safe(rel)
                    items = list_aux_files(file_path, scope=scope)
                    total_bytes = sum(int(x.get("size") or 0) for x in items)
                    self._send_json({"files": items, "count": len(items), "totalBytes": total_bytes})
                    return

                if path == "/api/tree":
                    self._send_json(dict(root=str(state.ws.root), tree=self._build_tree()))
                    return

                if path == "/api/file":
                    rel = (qs.get("path") or [""])[0]
                    with_review = (qs.get("withReview") or ["0"])[0] == "1"
                    self._send_json(self._build_file(rel, with_review=with_review))
                    return

                if path == "/api/file/watch":
                    rel = (qs.get("path") or [""])[0]
                    stat_info = state.ws.stat_file(rel)
                    file_path = state.ws.resolve_safe(rel)
                    stat_info["annSha256"] = json.loads(history.index.read_bytes())["revision"]
                    self._send_json(stat_info)
                    return

                self._send_error_json(404, f"Unknown endpoint: {path}")
            except FileNotFoundError as exc:
                self._send_error_json(404, str(exc))
            except PermissionError as exc:
                self._send_error_json(403, str(exc))
            except ValueError as exc:
                self._send_error_json(400, str(exc))
            except Exception as exc:
                self._send_error_json(500, f"Internal error: {exc}")

        def do_POST(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            try:
                body = self._read_json_body()

                if path == "/api/prefs":
                    patch: dict[str, Any] = {}
                    if "defaultFile" in body:
                        raw_df = (body.get("defaultFile") or "").strip()
                        if raw_df:
                            resolved_df = state.ws.resolve_safe(raw_df)
                            patch["defaultFile"] = state.ws.to_rel(resolved_df)
                        else:
                            patch["defaultFile"] = ""
                    if "compileRecipe" in body:
                        patch["compileRecipe"] = (body.get("compileRecipe") or "auto").strip()
                    updated_prefs = state.prefs.update(**patch)
                    self._send_json({"prefs": updated_prefs})
                    return

                if path == "/api/compile":
                    rel = (body.get("path") or "").strip()
                    recipe = (body.get("recipe") or "auto").strip()
                    use_main = bool(body.get("useMainFile", True))
                    file_path = state.ws.resolve_safe(rel)
                    target_tex = file_path
                    if use_main:
                        main_rel = state.project["main"]
                        if main_rel:
                            cand = state.ws.resolve_safe(main_rel)
                            if cand.is_file():
                                target_tex = cand
                    state.prefs.update(compileRecipe=recipe)
                    result = compile_tex(target_tex, recipe_id=recipe, new_version=bool(body.get("newVersion")))
                    if result.get("pdfExists"):
                        result["pdfRelPath"] = state.ws.to_rel(Path(result["pdfAbsPath"]))
                    else:
                        result["pdfRelPath"] = ""
                    result["compiledFile"] = state.ws.to_rel(target_tex)
                    self._send_json(result)
                    return

                if path == "/api/open-pdf-external":
                    rel = (body.get("path") or "").strip()
                    pdf_path = state.ws.resolve_safe(rel)
                    if pdf_path.suffix.lower() != ".pdf" or not pdf_path.is_file():
                        self._send_error_json(404, f"PDF not found: {rel}")
                        return
                    if hasattr(os, "startfile"):
                        os.startfile(str(pdf_path))
                    self._send_json({"ok": True, "path": str(pdf_path)})
                    return

                if path == "/api/aux/clean":
                    rel = (body.get("path") or "").strip()
                    scope = (body.get("scope") or "stem").strip()
                    file_path = state.ws.resolve_safe(rel)
                    res = clean_aux_files(file_path, scope=scope, expected=body.get("expected", []))
                    self._send_json(res)
                    return

                self._send_error_json(404, "Unknown endpoint")
            except Exception as exc:
                self._send_error_json(400,str(exc))
    return Handler
