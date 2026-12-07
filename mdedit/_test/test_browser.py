"""Smoke test of the editor page in a headless browser

Skipped unless playwright and a Chromium browser are available:

    pip install playwright && playwright install chromium
    pytest -m browser

Set `MDEDIT_TEST_CHROME` to use an installed Chrome instead of playwright's
Chromium (for example `/usr/bin/google-chrome`).
"""

import os
import time

import pytest

pytestmark = pytest.mark.browser
sync_api = pytest.importorskip("playwright.sync_api")


def wait_for_title(page, test, timeout=5.0):
    """Poll the page title (the page's CSP forbids playwright's wait_for_function)"""
    end = time.time() + timeout
    while time.time() < end:
        if test(page.title()):
            return
        page.wait_for_timeout(50)
    raise AssertionError(f"title stayed {page.title()!r}")


@pytest.fixture(scope="module")
def browser():
    with sync_api.sync_playwright() as pw:
        try:
            exe = os.environ.get("MDEDIT_TEST_CHROME")
            b = pw.chromium.launch(executable_path=exe, args=["--no-sandbox"]) if exe else pw.chromium.launch()
        except Exception as err:  # pylint: disable=broad-exception-caught
            pytest.skip(f"no browser: {err}")
        yield b
        b.close()


def test_type_format_and_save(editor, browser, tmp_path):
    doc = tmp_path / "doc.md"
    doc.write_text("# Start\n", encoding="utf-8")
    c = editor(path=doc)
    errors = []
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(c.url)
    page.wait_for_selector("#editor h1")
    assert page.title() == "doc.md — mdedit"
    page.evaluate("document.querySelector('#editor').focus()")
    page.keyboard.press("Control+End")
    page.keyboard.press("Enter")
    page.keyboard.type("## Added")
    page.keyboard.press("Enter")
    page.keyboard.type("Some **bold** text.")
    page.keyboard.press("Enter")
    page.keyboard.type("- item")
    wait_for_title(page, lambda t: t.startswith("• "))  # unsaved changes
    page.keyboard.press("Control+s")
    wait_for_title(page, lambda t: not t.startswith("•"))
    assert doc.read_text(encoding="utf-8") == "# Start\n\n## Added\n\nSome **bold** text.\n\n- item\n"
    # menus open and list their items
    page.click('.menu-title:has-text("Format")')
    assert page.is_visible('.menu-item:has-text("Strikethrough")')
    page.keyboard.press("Escape")
    assert not errors
