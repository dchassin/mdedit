"""Tests of the local server: access control, files, static assets and quitting"""

import json
import time

from mdedit import server


def test_page_needs_token(editor):
    c = editor()
    status, _, body = c.request("GET", "/", cookie=False)
    assert status == 403
    assert b"needs its access link" in body


def test_token_link_sets_port_cookie_and_redirects(editor):
    c = editor()
    status, headers, _ = c.request("GET", f"/?token={c.token}", cookie=False)
    assert status == 303
    assert headers["Location"] == "/"
    assert headers["Set-Cookie"].startswith(f"mdedit_{c.port}={c.token};")
    assert "HttpOnly" in headers["Set-Cookie"] and "SameSite=Strict" in headers["Set-Cookie"]


def test_blank_window_link_keeps_blank(editor):
    c = editor()
    status, headers, _ = c.request("GET", f"/?token={c.token}&blank=1", cookie=False)
    assert status == 303 and headers["Location"] == "/?blank=1"


def test_stale_cookie_does_not_hide_valid_link(editor):
    """A cookie left by an earlier session must not block this session's link"""
    c = editor()
    stale = f"mdedit_token=OLD; mdedit_{c.port}=ALSO_OLD"
    status, _, _ = c.request("GET", f"/?token={c.token}", cookie=stale)
    assert status == 303


def test_cookie_opens_page(editor):
    c = editor()
    status, headers, body = c.request("GET", "/")
    assert status == 200 and headers["Content-Type"].startswith("text/html")
    assert b"/static/app.js" in body


def test_api_rejects_missing_or_wrong_credentials(editor):
    c = editor()
    assert c.api("/api/state", cookie=False)[0] == 401
    assert c.api("/api/state", cookie=f"mdedit_{c.port}=wrong")[0] == 401
    assert c.api("/api/state")[0] == 200


def test_bad_host_refused(editor):
    """DNS rebinding: requests must name a loopback host"""
    c = editor()
    status, _, _ = c.request("GET", "/api/state", headers={"Host": "evil.example"})
    assert status == 403


def test_cross_site_posts_refused(editor):
    c = editor()
    assert c.api("/api/list", {}, headers={"Origin": "https://evil.example"})[0] == 403
    status, _, _ = c.request("POST", "/api/list", headers={"Content-Type": "text/plain"})
    assert status == 415


def test_static_files_and_traversal(editor):
    c = editor()
    for name, ctype in (("app.js", "javascript"), ("markdown.js", "javascript"), ("style.css", "text/css")):
        status, headers, body = c.request("GET", f"/static/{name}", cookie=False)
        assert status == 200 and ctype in headers["Content-Type"] and body
    assert c.request("GET", "/static/../server.py", cookie=False)[0] == 404
    assert c.request("GET", "/static/missing.js", cookie=False)[0] == 404


def test_static_subfolder_and_traversal(editor):
    """MathJax lives in static/mathjax/; nothing outside static/ is reachable"""
    c = editor()
    status, headers, body = c.request("GET", "/static/mathjax/tex-svg-full.js", cookie=False)
    assert status == 200 and "javascript" in headers["Content-Type"] and len(body) > 1_000_000
    for bad in ("/static/mathjax/../../server.py", "/static/mathjax/..%2F..%2Fserver.py", "/static/./app.js",
                "/static/.hidden", "/static/mathjax/.x", "/static//app.js", "/static/mathjax/", "/static/%2e%2e/cli.py"):
        assert c.request("GET", bad, cookie=False)[0] == 404, bad


def test_state_reports_initial_file(editor, tmp_path):
    doc = tmp_path / "doc.md"
    doc.write_text("# Title\n", encoding="utf-8")
    c = editor(path=doc)
    status, state = c.api("/api/state")
    assert status == 200
    assert state["path"] == str(doc) and state["content"] == "# Title\n" and state["mtime"]
    assert state["version"] and state["initialUrl"] is None
    _, blank = c.api("/api/state?blank=1")
    assert blank["path"] is None and blank["content"] == ""


def test_missing_initial_file_is_empty(editor, tmp_path):
    c = editor(path=tmp_path / "new.md")
    _, state = c.api("/api/state")
    assert state["content"] == "" and state["mtime"] is None


def test_save_open_and_recent(editor, tmp_path):
    c = editor()
    target = tmp_path / "sub" / "notes.md"
    status, res = c.api("/api/save", {"path": str(target), "content": "Hello\n"})
    assert status == 200 and res["ok"]
    assert target.read_text(encoding="utf-8") == "Hello\n"
    assert res["recent"][0] == str(target)
    status, opened = c.api("/api/open", {"path": str(target)})
    assert status == 200 and opened["content"] == "Hello\n" and opened["mtime"] == res["mtime"]


def test_save_detects_external_change(editor, tmp_path):
    c = editor()
    target = tmp_path / "a.md"
    _, first = c.api("/api/save", {"path": str(target), "content": "one\n"})
    time.sleep(0.05)
    target.write_text("changed elsewhere\n", encoding="utf-8")
    status, res = c.api("/api/save", {"path": str(target), "content": "two\n", "mtime": first["mtime"] - 10})
    assert status == 409 and res["conflict"]
    assert target.read_text(encoding="utf-8") == "changed elsewhere\n"
    status, _ = c.api("/api/save", {"path": str(target), "content": "two\n", "mtime": first["mtime"] - 10, "force": True})
    assert status == 200 and target.read_text(encoding="utf-8") == "two\n"


def test_save_keeps_permissions(editor, tmp_path):
    c = editor()
    target = tmp_path / "p.md"
    target.write_text("x", encoding="utf-8")
    target.chmod(0o640)
    c.api("/api/save", {"path": str(target), "content": "y"})
    assert target.stat().st_mode & 0o777 == 0o640


def test_open_errors(editor, tmp_path):
    c = editor()
    assert c.api("/api/open", {"path": str(tmp_path / "missing.md")})[0] == 404
    binary = tmp_path / "bin.md"
    binary.write_bytes(b"\xff\xfe\x00bad")
    assert c.api("/api/open", {"path": str(binary)})[0] == 400


def test_list_folders_first_hidden_optional(editor, tmp_path):
    (tmp_path / "zdir").mkdir()
    (tmp_path / "b.md").write_text("b", encoding="utf-8")
    (tmp_path / "A.txt").write_text("a", encoding="utf-8")
    (tmp_path / ".hidden.md").write_text("h", encoding="utf-8")
    c = editor()
    _, res = c.api("/api/list", {"path": str(tmp_path)})
    names = [e["name"] for e in res["entries"]]
    kinds = [e["dir"] for e in res["entries"]]
    assert kinds == sorted(kinds, reverse=True)  # folders first
    assert "zdir" in names and names.index("A.txt") < names.index("b.md") and ".hidden.md" not in names
    assert res["parent"] == str(tmp_path.parent)
    _, res = c.api("/api/list", {"path": str(tmp_path), "hidden": True})
    assert ".hidden.md" in [e["name"] for e in res["entries"]]


def test_file_endpoint_serves_images_only(editor, tmp_path):
    png = tmp_path / "pic.png"
    png.write_bytes(b"\x89PNG\r\n\x1a\nfake")
    secret = tmp_path / "secret.txt"
    secret.write_text("secret", encoding="utf-8")
    c = editor()
    status, headers, body = c.request("GET", f"/api/file?path={png}")
    assert status == 200 and headers["Content-Type"] == "image/png" and body.startswith(b"\x89PNG")
    assert c.request("GET", f"/api/file?path={secret}")[0] == 404
    assert c.request("GET", f"/api/file?path={png}", cookie=False)[0] == 401


def test_export_and_stat(editor, tmp_path):
    c = editor()
    out = tmp_path / "out.html"
    assert c.api("/api/stat", {"path": str(out)})[1]["missing"]
    assert c.api("/api/export", {"path": str(out), "content": "<p>x</p>"})[0] == 200
    assert out.read_text(encoding="utf-8") == "<p>x</p>"
    assert c.api("/api/stat", {"path": str(out)})[1]["size"] == 8


def test_quit_stops_server(editor):
    c = editor()
    assert c.api("/api/quit", {})[0] == 200
    c.thread.join(timeout=5)
    assert not c.thread.is_alive()


def test_tab_events_reach_monitor(editor):
    c = editor()
    c.api("/api/tab", {"event": "hello", "id": "t1", "dirty": True})
    assert c.state.monitor.open_tabs() == 1
    c.api("/api/tab", {"event": "bye", "id": "t1"})
    assert c.state.monitor.open_tabs() == 0


def test_recent_list_is_bounded(config_home):
    for i in range(server.MAX_RECENT + 5):
        server.add_recent(f"/tmp/file{i}.md")
    recent = server.load_recent()
    assert len(recent) == server.MAX_RECENT and recent[0] == f"/tmp/file{server.MAX_RECENT + 4}.md"


def test_recent_key_is_json():
    key = server.recent_key({"owner": "o", "repo": "r", "branch": "feature/x", "path": "a/b.md"})
    assert key.startswith("gh:") and json.loads(key[3:])["branch"] == "feature/x"
