# Editor

- [x] WYSIWYG editing with File, Edit, View, Insert, Format, Table and Help menus and a toolbar (see `mdedit/static/app.js`)

- [x] Markdown parser and serializer with GFM tables, task lists and strikethrough (see `mdedit/static/markdown.js`)

- [x] Rich text, Markdown source and split views; find and replace; outline; dark theme

- [x] TeX equations with amsmath and amssymb: popup editor with palettes and live preview, numbering, `\eqref` (see `mdedit/static/equation.js`)

- [x] Paragraph alignment (left, center, right, justified) saved as `<div align>` (see `mdedit/static/app.js`)

- [x] Text color, text background and paragraph background: common colors, none and a custom color dialog, saved as `<span style>` and `<div style>` (see `mdedit/static/app.js`)

- [ ] Resolve `\eqref` to equations later in the document (now `(???)`)

- [ ] Paste and drop image files (save them next to the document and insert a relative link)

- [ ] Keep the author's Markdown style (bullet character, reference links) when saving

# Files and GitHub

- [x] Open, save, recent files and external-change detection for local files (see `mdedit/server.py`)

- [x] Open from and commit to GitHub with summary, description and file path; new-branch commits (see `mdedit/github.py`)

- [ ] Open a pull request directly from mdedit after a new-branch commit (now a link to GitHub's compare page)

# Lifecycle

- [x] File > Quit closes the tab; ask whether to stop when the last tab closes (see `mdedit/lifecycle.py`)

- [ ] Test the native close dialogs on macOS, Windows and Linux desktops (CI uses stand-ins)

# Project

- [x] Docs site: pdoc documentation and coverage report on GitHub Pages (see `.github/workflows/deploy-pages.yaml`)

- [ ] First release (`YEAR.MONTH.0`)
