Testing
-------

From the repository root:

	python3 -m venv .venv
	. .venv/bin/activate
	python3 -m pip install --upgrade pip
	pip install -e . pytest
	pytest

Coverage (settings in `pyproject.toml` under `[tool.coverage.*]`):

	pip install pytest-cov
	pytest --cov --cov-report=term --cov-report=html   # report in htmlcov/

CI runs the tests with coverage on Python 3.9, 3.12 and 3.13; coverage is
informational. No credentials or downloads are needed: GitHub is replaced by
an in-memory stand-in (`mock_github.py`) and every test runs with a temporary
home folder (`conftest.py`), so your recent-files list and GitHub token are
never touched. The whole suite takes about 30 seconds, most of it in
`test_lifecycle.py`, which waits for the monitor's one-second loop.

Environment variables:

  - `NODE_PATH`: where node finds `jsdom` (Markdown round-trip tests) and `mathjax` (palette test)
  - `MDEDIT_TEST_CHROME`: Chrome executable for the browser test (default: playwright's Chromium)

test_server.py
--------------

Access control (token link, per-port cookie, stale cookies, Host and Origin
checks), file open/save/list/export, external-change conflicts, image-only
file serving, static files, quitting, and tab events. Fast; starts servers on
free ports.

	pytest mdedit/_test/test_server.py

test_github.py
--------------

GitHub sign-in (saved, session and environment tokens), URL resolution
(including branch names with `/`), folder listing, opening small and large
files, raw images, commits with the given message, conflicts, new-branch
commits, and the server's `/api/gh/*` routes. Fast; uses `mock_github.py`.

	pytest mdedit/_test/test_github.py

test_lifecycle.py
-----------------

When the server stops or keeps running after tabs close: reloads, several
tabs, ask/stop/keep modes, withdrawing the question when a tab reconnects,
silent tabs with and without unsaved changes, and dialog selection. About 20
seconds.

	pytest mdedit/_test/test_lifecycle.py

test_markdown.py
----------------

Runs `markdown_check.js` with node: parser output for fixed cases, and
round-trip stability and meaning on sample documents, and editor DOM with
equations, aligned or shaded blocks and colored or highlighted text (these
need `jsdom`). Skipped without node.

	npm install --prefix /tmp/mdedit-node jsdom
	NODE_PATH=/tmp/mdedit-node/node_modules pytest mdedit/_test/test_markdown.py

test_equation.py
----------------

Renders every palette button and template of the equation editor with MathJax
in node, checks that the vendored MathJax is the tested version, that it is
packaged, and the MathJax settings. The palette test is skipped without node
and the `mathjax` npm package.

	npm install --prefix /tmp/mdedit-node mathjax@3.2.2 jsdom
	NODE_PATH=/tmp/mdedit-node/node_modules pytest mdedit/_test/test_equation.py

test_cli.py
-----------

`--version`, `--help`, option validation, a busy port, and `python -m mdedit`.

	pytest mdedit/_test/test_cli.py

test_browser.py
---------------

Marked `browser`. Opens the editor in headless Chromium: types with Markdown
shortcuts, saves with Ctrl+S, checks the saved file and that a menu opens;
inserts an equation from the menu and the palette and by typing `$...$`,
edits one by double-click and turns it into a display equation, checks
that TeX errors appear in the popup, that equations inside a text
selection are highlighted without creating an undo step, and that Format >
Align, its shortcuts and toolbar buttons align blocks and table columns and
save `<div align>` groups, that Format > Text color applies common,
default and custom colors (including the dialog), keeps pasted black text
plain, and saves `<span style="color">`, and that Text background and
Paragraph background use the same palette and save `<span style>` and
`<div style>`. Skipped without playwright or a browser.

	pip install playwright && playwright install chromium
	pytest -m browser
