"""Tests of the equation support: palettes, MathJax files and settings

The palette test renders every palette button and template with MathJax in
node; it is skipped when node or the `mathjax` npm package (version 3) is not
available. CI installs it (see `.github/workflows/validate.yaml`), locally:

    npm install --prefix /tmp/mdedit-node mathjax@3 jsdom
    NODE_PATH=/tmp/mdedit-node/node_modules pytest mdedit/_test/test_equation.py
"""

import json
import re
import shutil
import subprocess
from importlib import resources
from pathlib import Path

import pytest

NODE = shutil.which("node")
STATIC = resources.files("mdedit").joinpath("static")


def has_mathjax():
    if NODE is None:
        return False
    res = subprocess.run([NODE, "-e", "require('mathjax')"], capture_output=True, check=False)
    return res.returncode == 0


@pytest.fixture(scope="module")
def palette_results():
    if not has_mathjax():
        pytest.skip("node or the mathjax npm package is not available (set NODE_PATH)")
    script = Path(__file__).with_name("equation_check.js")
    res = subprocess.run([NODE, str(script), str(STATIC.joinpath("equation.js"))],
                         capture_output=True, text=True, check=True, timeout=120)
    return json.loads(res.stdout)


def test_every_palette_entry_renders(palette_results):
    bad = [r for r in palette_results["results"] if r["error"]]
    assert not bad, json.dumps(bad, indent=1)
    assert len(palette_results["results"]) > 300


def test_vendored_mathjax_matches_tested_version(palette_results):
    """The palette test must use the same MathJax version as the editor"""
    head = STATIC.joinpath("mathjax", "tex-svg-full.js").read_text(encoding="utf-8")
    versions = set(re.findall(r'"(3\.\d+\.\d+)"', head[:400000]))
    assert palette_results["version"] in versions, (palette_results["version"], versions)


def test_mathjax_files_are_packaged():
    full = STATIC.joinpath("mathjax", "tex-svg-full.js")
    assert full.is_file() and len(full.read_bytes()) > 1_000_000
    assert "Apache License" in STATIC.joinpath("mathjax", "LICENSE").read_text(encoding="utf-8")


def test_page_loads_math_scripts_in_order():
    page = STATIC.joinpath("index.html").read_text(encoding="utf-8")
    order = [page.index(f'src="/static/{name}"') for name in
             ("markdown.js", "mathjax-config.js", "mathjax/tex-svg-full.js", "equation.js", "app.js")]
    assert order == sorted(order)


def test_mathjax_settings():
    """Packages that fetch files or allow raw HTML are off; errors are reported; equations are numbered"""
    cfg = STATIC.joinpath("mathjax-config.js").read_text(encoding="utf-8")
    removed = re.search(r'"\[-\]":\s*\[([^\]]*)\]', cfg).group(1)
    for name in ("require", "autoload", "html", "noerrors", "noundefined"):
        assert f'"{name}"' in removed
    assert 'tags: "ams"' in cfg and "typeset: false" in cfg
