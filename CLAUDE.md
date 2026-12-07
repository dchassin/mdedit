# CLAUDE.md

Guidance for Claude when working in the `dchassin/mdedit` repository.
General package conventions follow the `eudoxys-package` skill
(https://github.com/eudoxys/claude); this file records only what is specific
to this package.

## What this is

A WYSIWYG Markdown editor: a standard-library-only Python server (Python 3.9+)
that serves a browser editor (plain HTML/CSS/JavaScript, no build step) and
reads and writes Markdown files on disk or in GitHub repositories. Alpha;
unreleased (`version = "0.0.0"`).

- Docs: `README.md` (user guide) and the `mdedit` package docstring, published
  with pdoc at https://dchassin.github.io/mdedit/ (coverage report under
  `/coverage/`) by `.github/workflows/deploy-pages.yaml`
- Maintainer: David P. Chassin
- CLI entry point: `mdedit` -> `mdedit.cli:main`

## Where things are

- `MANIFEST.md`: map of every file, a task index, and what not to read.
  Read it first instead of listing folders.
- No `DESIGN.md`: the design is recorded in the `mdedit` package docstring
  (Description and "What is not promised").

## Core conventions

- **No run-time dependencies.** Server code uses only the standard library;
  the browser code loads nothing from other sites (the page CSP is
  `script-src 'self'`). Keep it that way unless the maintainer agrees. The
  one third-party library, MathJax 3.2.2, is vendored in
  `static/mathjax/` (never edit it; replace it from the npm package).
- **Security model.** The server binds to 127.0.0.1, checks the `Host`
  header, requires the session token (URL `?token=` once, then the
  `mdedit_<port>` cookie) on every API request, requires JSON bodies and a
  loopback `Origin` on POST. The GitHub token stays in the server; never
  send it to the page.
- **Markdown engine** (`static/markdown.js`) is shared by the page and the
  tests: `MD.parse(md, {resolveImage})` and `MD.serialize(domNode)`. Any change
  must keep `parse(serialize(parse(md)))` stable (see `_test/test_markdown.py`).
- **Equations** are elements with the TeX in `data-tex`:
  `span.math` (inline; `data-display="true"` for `$$` in text) and
  `div.math-display` (block; `data-fence="math"` for ```` ```math ````). The
  serializer reads only `data-tex`; inline output marks math and code spans
  (`\u0002`, `\u0003`) so `protectDollars` can escape text `$` per line.
  `equation.js` renders with MathJax (`renderAll` restarts numbering, so call
  it for the whole editor) and owns the popup; `app.js` places elements.
- **Commit messages** for GitHub saves are built in `app.js`
  (`buildCommitMessage`): `summary`, blank line, `description`, blank line,
  `File: <path>`.
- **Alignment** is `style="text-align"` on top-level P/H1-6/UL/OL/BLOCKQUOTE
  in the editor (`setAlignment` in `app.js`; left = no style). The parser
  wraps `<div align>` (and one-line `<p|hN align>`) in
  `<div data-align style>`, which `normalizeEditor` unwraps onto the blocks;
  `serializeBlocks` groups equal alignments back into `<div align>`.
- **Colors** (`COLOR_KINDS` in `app.js`: text, highlight, paragraph): text
  color uses `execCommand("foreColor")` (`<font color>`), text background
  `execCommand("hiliteColor")` (`<span style="background-color">`), paragraph
  background `style.backgroundColor` on top-level blocks. `removeColor`
  applies the marker color `#010203`, which the browser splits around the
  selection, then strips it. `markdown.js` reads/writes
  `<span style="color; background-color">` (`colorStyle`, `hexColor` keep
  only plain colors) and `<div align style="background-color">` (`divAttrs`,
  grouped with alignment in `serializeBlocks`). Paste drops black text and
  white backgrounds.
- **Tab lifecycle**: pages report `hello`/`ping`/`bye`/`freeze` to
  `/api/tab`; `lifecycle.TabMonitor` asks (dialog + terminal) whether to stop
  after the last tab closes; `--on-close` selects ask/stop/keep.

## Style

4-space indent in Python and 2-space in JavaScript; keep the house style of
the file being changed. Pylint is informational in CI.

## Build, test, docs

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install --upgrade pip && pip install -e . pytest
pytest                              # ~30 s; Markdown tests need node (+ jsdom, mathjax@3)
pytest --cov                        # with coverage (pip install pytest-cov)
MDEDIT_TEST_CHROME=/usr/bin/google-chrome pytest -m browser   # needs playwright
python .github/check_manifest.py
make docs
```

CI (`validate.yaml`) runs pylint, the manifest check and the tests on Python
3.9, 3.12 and 3.13 with node and jsdom; the browser test is skipped there.
After Validation passes on `main`, `deploy-pages.yaml` runs `make docs`, adds
that run's coverage report as `docs/coverage/`, and deploys to GitHub Pages
(`workflow_run` uses the workflow file on `main`, so changes to it can only be
tried after merge).

## Known rough edges (don't "fix" silently; mention or ask)

- The editor relies on `document.execCommand`, which browsers deprecate but
  still support; replacing it is a large change.
- Desktop dialogs for the close question (macOS osascript, Windows
  MessageBox, zenity/kdialog/Tk) are tested only through stand-ins.
- Browsers refuse `window.close()` for tabs with other pages in their
  history; File > Quit then shows a "stopped" page instead.
- `\eqref`/`\ref` to a later equation shows `(???)`: equations are typeset
  one at a time in document order and MathJax resolves only earlier labels.
- Markdown is normalized on save (bullets, reference links, table padding).

## Working rules

- Never commit tokens, `.venv/`, `docs/` (generated) or coverage output.
- When a CLI option or promised behavior changes, update the package
  docstring (`mdedit/__init__.py`), `README.md` and the tests in the same PR.
- Update `MANIFEST.md` when adding, moving, or deleting files.
- Tests must not touch the real home folder; the `config_home` fixture in
  `_test/conftest.py` handles that.
