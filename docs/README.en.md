# TeX Annotator

A portable LaTeX workspace for Windows x64 (`v1.1`). Review changes proposed by an external AI assistant, inspect their rendered math and surrounding context side-by-side, and decide what goes into your project. The interface and generated review instructions are in Chinese.

[中文](../README.md) · [Build instructions](BUILD.md)

![TeX Annotator v1.1 Liquid Glass workspace showing a sample review of a random walks manuscript](workspace.png)

![TeX Annotator v1.1 split view in the Twilight dark Liquid Glass theme](split-twilight.png)

## Updates

Open **设置与更新** in the library or **设置 → 检查更新** in the editor. The daily stable-release check can be disabled. Save changes in every project before installing. Source trees, Git checkouts and modified installations only download a verified ZIP. A custom HTTPS prefix applies to the ZIP only. Metadata and the SHA-256 digest come from the GitHub API.

## Highlights (v1.1)

- **Apple Liquid Glass UI & 5 Themes**: Choose from 3 daytime themes (**Amber Paper**, **Glacier Light**, **Sage Green**) and 2 dark themes (**Obsidian Dark**, **Twilight Amethyst**) shared with PDF Annotator, paired with a native frameless Windows 11 titlebar (Snap Layouts, 8-way resize, DWM hairline border) and collapsible edge-ear dividers.
- **KaTeX Review Cards & Side-by-Side Context Diff**: Pending, accepted, and rejected cards render LaTeX formulas via KaTeX by default (with one-click raw source toggle). The compact **Before / After** comparison dialog includes surrounding context, formula-level diff highlights, mode-aware auto selection (Reading → KaTeX diff, Source → LaTeX line diff, Split → KaTeX diff by default), and distinct green/orange semantics for rejected items.
- **High-Speed Long-Manuscript Engine**: Single-shot boot IPC, cached backend metadata scanning, viewport-priority incremental KaTeX hydration, keep-alive view switching, and zero-thrash annotation jumping.

## Getting started

1. Download `TeX-Annotator-v1.1-win-x64.zip` from the **v1.1** release and extract it into a writable folder. GitHub's source archives omit the binaries.
2. Run `TeXAnnotator.exe` in the top-level folder. The app uses the Windows WebView2 Runtime. Python and KaTeX are bundled. Install a local TeX distribution if you need PDF compilation.
3. Choose **新建项目** to create a project or **导入项目** to import its main TeX file. Changes stay inside the imported copy under `Projects/`.
4. Choose **双栏** for a split view. Double-click text in either pane to locate the corresponding passage in the other. Save with `Ctrl+S`.

## Reviewing changes

Choose **AI 审读** and copy the generated instructions to a trusted assistant with access to your local files and shell. No AI provider is built in. The assistant uses the bundled Python script to submit replacements, insertions, or deletions with complete math delimiters preserved.

Click a card to locate it in both panes, click **对比前后** to inspect the before/after diff with context, and choose **采纳**, **编辑后采纳**, or **拒绝**. **版本历史** compares source or rendered text and restores project files and review progress together.

## Companion PDF Annotator

Place the extracted `tex-annotator` and `pdf-annotator` folders side-by-side under the same parent directory to enable one-click review PDF generation, side-by-side reading, SyncTeX reverse jumps, and PDF-to-TeX AI suggestion workflows.

## Backups

Close all project windows and copy each entire folder under `Projects/`, including its hidden `.tex-annotator/` directory. TeX Annotator discovers portable projects when the library refreshes. Exclude that directory when sharing manuscripts because it contains private reviews and earlier drafts. The companion PDF reader has its own separate data store.

The reader approximates LaTeX layout. Check the compiled PDF for final output. Compile only projects you trust.

[MIT license](../LICENSE) for the project code. Bundled dependencies retain their own licenses.
