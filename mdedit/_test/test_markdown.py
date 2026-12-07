"""Tests of the Markdown engine (`static/markdown.js`), run with node

Skipped when node is not installed. The round-trip tests also need the jsdom
package; CI installs it (see `.github/workflows/validate.yaml`), locally:

    npm install --prefix /tmp/mdedit-node jsdom
    NODE_PATH=/tmp/mdedit-node/node_modules pytest mdedit/_test/test_markdown.py
"""

import json
import shutil
import subprocess
from importlib import resources
from pathlib import Path

import pytest

NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(NODE is None, reason="node is not installed")


@pytest.fixture(scope="module")
def results():
    engine = resources.files("mdedit").joinpath("static", "markdown.js")
    script = Path(__file__).with_name("markdown_check.js")
    res = subprocess.run([NODE, str(script), str(engine)], capture_output=True, text=True, check=True, timeout=60)
    return json.loads(res.stdout)


def test_parse(results):
    bad = [c for c in results["parse"] if c["got"] != c["want"]]
    assert not bad, json.dumps(bad, indent=1)


def test_roundtrip_is_stable(results):
    if results["roundtrip"] is None:
        pytest.skip("jsdom is not installed (set NODE_PATH)")
    unstable = [c for c in results["roundtrip"] if c["once"] != c["twice"]]
    assert not unstable, json.dumps(unstable, indent=1)


def test_roundtrip_keeps_meaning(results):
    """The first serialization may change style, but must render the same HTML"""
    if results["roundtrip"] is None:
        pytest.skip("jsdom is not installed (set NODE_PATH)")
    changed = [c for c in results["roundtrip"] if not c["sameHtml"]]
    # indented code becomes fenced code (same <pre>), but with no language class: allowed
    changed = [c for c in changed if "indented code" not in c["md"]]
    assert not changed, json.dumps(changed, indent=1)


def test_editor_dom_math(results):
    """Equations from the editor keep their TeX; text dollar signs never become math"""
    if results["dom"] is None:
        pytest.skip("jsdom is not installed (set NODE_PATH)")
    bad = [c for c in results["dom"] if c["got"] != c["want"] or not c["stable"]]
    assert not bad, json.dumps(bad, indent=1)


def test_editor_dom_alignment(results):
    """Aligned or shaded blocks become <div align style> groups, colored text <span style>; all read back the same"""
    if results["align"] is None:
        pytest.skip("jsdom is not installed (set NODE_PATH)")
    bad = [c for c in results["align"] if c["md"] != c["want"] or not c["stable"]]
    assert not bad, json.dumps(bad, indent=1)
