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


def test_insert_and_edit_equations(editor, browser, tmp_path):
    doc = tmp_path / "eq.md"
    doc.write_text("Prices $1.00 and $2.00.\n\n$$\n\\begin{align} a &= b \\label{x} \\end{align}\n$$\n", encoding="utf-8")
    c = editor(path=doc)
    errors = []
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(c.url)
    page.wait_for_selector("#editor .math-display[data-rendered] svg")
    # a new inline equation from the menu, built with the palette
    page.click("#editor p")
    page.keyboard.press("End")
    page.click('.menu-title:has-text("Insert")')
    page.click('.menu-item:has-text("Inline equation")')
    page.wait_for_selector(".eq-window")
    page.click('.eq-tab:has-text("Templates")')
    page.click('.eq-sym[title="\\\\sqrt{□}"]')
    page.keyboard.type("x")
    page.wait_for_selector(".eq-preview svg")
    assert page.input_value(".eq-tex") == "\\sqrt{x}"
    page.click(".eq-ok")
    page.wait_for_selector("#editor p .math[data-rendered] svg")
    # typing $...$ makes an inline equation too
    page.keyboard.type(" and $y_1$ end")
    page.keyboard.press("Control+s")
    wait_for_title(page, lambda t: not t.startswith("•"))
    assert doc.read_text(encoding="utf-8").startswith("Prices \\$1.00 and \\$2.00.$\\sqrt{x}$ and $y_1$ end\n")
    # double-click edits; switching to display puts it on its own line
    page.dblclick("#editor p .math >> nth=0")
    page.wait_for_selector(".eq-window")
    assert page.input_value(".eq-tex") == "\\sqrt{x}"
    page.fill(".eq-tex", "\\sqrt{x^2+1}")
    page.check('input[name="eq-mode"][value="display"]')
    page.click(".eq-ok")
    page.keyboard.press("Control+s")
    wait_for_title(page, lambda t: not t.startswith("•"))
    text = doc.read_text(encoding="utf-8")
    assert "$$\n\\sqrt{x^2+1}\n$$" in text and "\\begin{align} a &= b \\label{x} \\end{align}" in text
    # an error is reported in the popup
    page.dblclick("#editor .math-display >> nth=0")
    page.fill(".eq-tex", "\\frac{1}{")
    end = time.time() + 5
    while not page.inner_text(".eq-error") and time.time() < end:
        page.wait_for_timeout(50)
    assert "TeX error" in page.inner_text(".eq-error")
    page.keyboard.press("Escape")
    assert not page.is_visible(".eq-window")
    assert not errors


def test_selection_highlights_equations(editor, browser, tmp_path):
    """Equations inside a text selection are marked (browsers do not paint the selection on them)"""
    doc = tmp_path / "sel.md"
    doc.write_text("Before $e^{i\\pi}$ and $x^2$ after.\n\n$$\n\\int_0^1 f\n$$\n\nLast $\\alpha$ line.\n", encoding="utf-8")
    c = editor(path=doc)
    page = browser.new_page(viewport={"width": 1000, "height": 600})
    page.goto(c.url)
    page.wait_for_selector("#editor .math-display[data-rendered] svg")
    marked = "[...document.querySelectorAll('#editor [data-tex]')].map(m => m.classList.contains('in-selection'))"
    assert page.evaluate(marked) == [False, False, False, False]
    first = page.locator("#editor p").first.bounding_box()
    last = page.locator("#editor p").last.bounding_box()
    page.mouse.move(first["x"] + 2, first["y"] + first["height"] / 2)
    page.mouse.down()
    page.mouse.move(last["x"] + 4, last["y"] + last["height"] / 2, steps=8)
    page.mouse.up()
    page.wait_for_timeout(100)
    assert page.evaluate(marked) == [True, True, True, False]  # the last equation is outside the selection
    color = page.evaluate("getComputedStyle(document.querySelector('#editor .math-display')).backgroundColor")
    assert color not in ("rgba(0, 0, 0, 0)", "transparent")
    # selecting is not an edit: nothing to undo, and the marks never reach the saved file
    page.click('.menu-title:has-text("Edit")')
    assert "disabled" in page.get_attribute('.menu-item:has-text("Undo")', "class")
    page.keyboard.press("Escape")
    page.mouse.click(last["x"] + last["width"] - 2, last["y"] + last["height"] / 2)
    page.wait_for_timeout(100)
    assert page.evaluate(marked) == [False, False, False, False]


def test_paragraph_alignment(editor, browser, tmp_path):
    """Format > Align, its shortcuts and toolbar buttons align blocks; saved as <div align>"""
    doc = tmp_path / "align.md"
    doc.write_text("# Title\n\nOne.\n\nTwo.\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n"
                   "<div align=\"right\">\n\nRight.\n\n</div>\n", encoding="utf-8")
    c = editor(path=doc)
    errors = []
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(c.url)
    page.wait_for_selector("#editor h1")
    aligns = "[...document.querySelectorAll('#editor > *')].map(e => e.nodeName + ':' + (e.style.textAlign || '-'))"
    assert page.evaluate(aligns) == ["H1:-", "P:-", "P:-", "TABLE:-", "P:right"]
    page.click("#editor h1")
    page.click('.menu-title:has-text("Format")')
    page.hover('.menu-item:has-text("Align")')
    page.click('.menu-item:has-text("Center")')
    page.click("#editor p >> nth=0")
    page.keyboard.press("Control+Shift+J")
    page.click("#editor p >> nth=1")
    page.click('.tb-btn[data-cmd="para-right"]')
    page.keyboard.press("End")
    page.keyboard.press("Enter")
    page.keyboard.type("Three.")  # a new paragraph keeps the alignment
    page.click("#editor p >> nth=3")
    page.keyboard.press("Control+Shift+L")  # left removes the alignment
    page.click("#editor td >> nth=1")
    page.keyboard.press("Control+Shift+E")  # in a table: the column
    assert page.evaluate(aligns) == ["H1:center", "P:justify", "P:right", "P:right", "TABLE:-", "P:-"]
    page.click('.menu-title:has-text("Format")')
    page.hover('.menu-item:has-text("Align")')
    assert page.inner_text('.menu-item:has-text("Center") .check').strip() == "●"
    page.keyboard.press("Escape")
    page.keyboard.press("Escape")
    page.keyboard.press("Control+s")
    wait_for_title(page, lambda t: not t.startswith("•"))
    assert doc.read_text(encoding="utf-8") == (
        '<div align="center">\n\n# Title\n\n</div>\n\n<div align="justify">\n\nOne.\n\n</div>\n\n'
        '<div align="right">\n\nTwo.\n\nThree.\n\n</div>\n\n| A   | B   |\n| --- | :-: |\n| 1   | 2   |\n\nRight.\n')
    assert not errors
