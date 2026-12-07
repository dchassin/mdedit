# MANIFEST

Map of the `dchassin/mdedit` repository. Every tracked file is covered by
one row or glob below; check with `python .github/check_manifest.py`.
Update this file in the same PR that adds, moves, or deletes a file.

## Start here

1. `CLAUDE.md` — conventions and working rules
2. `mdedit/__init__.py` — package docs: syntax, promises, limits
3. `mdedit/server.py` — local server and JSON API
4. `mdedit/static/app.js` — the editor page

## Task index

- Add a menu item or toolbar button: `MENUS`, `CMD` and `TOOLBAR` in `mdedit/static/app.js`
- Change Markdown parsing or output: `mdedit/static/markdown.js`; cases in `mdedit/_test/markdown_check.js`
- Add an API route: `Handler.do_GET`/`do_POST` in `mdedit/server.py`; test in `mdedit/_test/test_server.py`
- Change GitHub behavior: `mdedit/github.py` (server) and the GitHub section of `mdedit/static/app.js`; stand-in in `mdedit/_test/mock_github.py`
- Change what happens when tabs close: `mdedit/lifecycle.py`; `tabSignal` in `mdedit/static/app.js`
- Change text color or backgrounds: `hexColor`, `colorStyle`, `divAttrs`, the SPAN/FONT case and `serializeBlocks` in `mdedit/static/markdown.js`; the colors section (`TEXT_COLORS`, `COLOR_KINDS`, `customColorDialog`) in `mdedit/static/app.js`
- Change paragraph alignment: `alignOf`/`serializeBlocks` and `RE.alignOpen`/`RE.alignLine` in `mdedit/static/markdown.js`; `setAlignment` and the Format > Align menu in `mdedit/static/app.js`
- Change equations: Markdown syntax in `mdedit/static/markdown.js` (`mathAt`, `protectDollars`); popup and palettes in `mdedit/static/equation.js`; editor integration in the Equations section of `mdedit/static/app.js`; MathJax settings in `mdedit/static/mathjax-config.js`
- Update MathJax: replace `mdedit/static/mathjax/tex-svg-full.js` and `LICENSE` from the `mathjax` npm package (version 3), and the version in `.github/workflows/validate.yaml` and `README.md`
- Add a CLI option: `mdedit/cli.py`, `mdedit/__init__.py` Syntax section, `README.md` options table
- Release: `pyproject.toml` version; see the eudoxys-package skill checklist

## Package

| Path | Purpose | Notes |
|---|---|---|
| `mdedit/__init__.py` | package docs, version, re-exports `main` | pdoc landing page |
| `mdedit/__main__.py` | `python3 -m mdedit` | |
| `mdedit/cli.py` | CLI `main()` | entry point `mdedit`; tested by `_test/test_cli.py` |
| `mdedit/server.py` | HTTP server, access control, file and GitHub routes | tested by `_test/test_server.py` |
| `mdedit/github.py` | GitHub REST API client (stdlib) | tested by `_test/test_github.py` |
| `mdedit/lifecycle.py` | open-tab tracking, stop question | tested by `_test/test_lifecycle.py` |
| `mdedit/static/index.html` | editor page shell | served at `/` |
| `mdedit/static/app.js` | editor: menus, toolbar, dialogs, GitHub, equations, find, undo | ~3400 lines; tested by `_test/test_browser.py` |
| `mdedit/static/markdown.js` | Markdown parser and serializer, including TeX math | tested by `_test/test_markdown.py` |
| `mdedit/static/equation.js` | equation editor popup, palettes, MathJax rendering | tested by `_test/test_equation.py` and `_test/test_browser.py` |
| `mdedit/static/mathjax-config.js` | MathJax settings (packages, numbering) | loaded before MathJax |
| `mdedit/static/mathjax/tex-svg-full.js` | MathJax 3.2.2, full TeX to SVG build (vendored, 2.2 MB) | third-party; don't read or edit |
| `mdedit/static/mathjax/LICENSE` | MathJax license (Apache 2.0) | third-party |
| `mdedit/static/style.css` | editor styles, light and dark | |
| `mdedit/.gitignore` | generated-output ignores | |

## Tests

| Path | Purpose | Notes |
|---|---|---|
| `mdedit/_test/README.md` | how to run the tests | |
| `mdedit/_test/conftest.py` | temporary home, `editor` server fixture | |
| `mdedit/_test/test_*.py` | tests | fast; `test_browser.py` is marked `browser` |
| `mdedit/_test/mock_github.py` | in-memory GitHub API stand-in | used by `test_github.py` |
| `mdedit/_test/markdown_check.js` | node script with Markdown cases | run by `test_markdown.py` |
| `mdedit/_test/equation_check.js` | node script rendering every palette entry | run by `test_equation.py` |

## Repository

| Path | Purpose | Notes |
|---|---|---|
| `README.md` | user guide | |
| `CLAUDE.md` | assistant guidance | |
| `MANIFEST.md` | this file | |
| `CONTRIBUTING.md` | contributor guide | approved-issue rule |
| `TODO.md` | roadmap | |
| `pyproject.toml` | packaging | version here |
| `requirements.txt` | dependencies | none at run time |
| `Makefile` | `make docs`, `make test` | |
| `LICENSE` | MIT | |
| `.gitignore` | | |
| `.gitattributes` | | |
| `.github/workflows/*.yaml` | CI: tests, docs deployment to GitHub Pages, approved-issue check, issue assignment | |
| `.github/check_manifest.py` | checks this file | run in CI |

## Don't read

`docs/` (generated), `.venv/`, `htmlcov/`, `coverage.xml`, `mdedit/static/mathjax/` (minified third-party code).
