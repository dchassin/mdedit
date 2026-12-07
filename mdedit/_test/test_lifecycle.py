"""Tests of the tab monitor: when the server asks, stops, or keeps running"""

import os
import stat
import sys
import threading
import time

import pytest

from mdedit import lifecycle
from mdedit.lifecycle import TabMonitor


@pytest.fixture(autouse=True)
def short_grace(monkeypatch):
    """Shorter grace period so each test takes about two seconds"""
    monkeypatch.setattr(lifecycle, "GRACE_SECONDS", 0.5)


class Recorder:
    """Records calls of the monitor's stop callback"""

    def __init__(self):
        self.stopped = threading.Event()

    def __call__(self):
        self.stopped.set()


def make(mode, **kw):
    rec = Recorder()
    out = open(os.devnull, "w", encoding="utf-8")  # pylint: disable=consider-using-with
    mon = TabMonitor(rec, mode=mode, url_getter=lambda: "http://127.0.0.1:1/", out=out, **kw)
    return mon, rec


def test_stop_mode_stops_after_last_tab_closes():
    mon, rec = make("stop")
    mon.event("hello", "a")
    mon.event("bye", "a")
    assert rec.stopped.wait(4)


def test_reload_does_not_count_as_closing():
    mon, rec = make("stop")
    mon.event("hello", "a")
    mon.event("bye", "a")
    time.sleep(0.2)
    mon.event("hello", "a")  # the reloaded page reports again within the grace period
    assert not rec.stopped.wait(2.5)
    mon.stopping = True


def test_closing_one_of_two_tabs():
    mon, rec = make("stop")
    mon.event("hello", "a")
    mon.event("hello", "b")
    mon.event("bye", "a")
    assert not rec.stopped.wait(2.5)
    mon.event("bye", "b")
    assert rec.stopped.wait(4)


def test_keep_mode_never_stops():
    mon, rec = make("keep")
    mon.event("hello", "a")
    mon.event("bye", "a")
    assert not rec.stopped.wait(2.5)
    mon.stopping = True


def test_no_tab_ever_connected():
    mon, rec = make("stop")
    assert not rec.stopped.wait(2)
    mon.stopping = True


def test_ask_mode_uses_answer(monkeypatch):
    answers = iter([False, True])
    monkeypatch.setattr(lifecycle, "ask_yes_no", lambda cancel, out: next(answers))
    mon, rec = make("ask")
    mon.event("hello", "a")
    mon.event("bye", "a")
    assert not rec.stopped.wait(2.5)  # "Keep running"
    mon.event("hello", "a")
    mon.event("bye", "a")
    assert rec.stopped.wait(4)  # "Stop server"


def test_reconnect_while_asking_withdraws_question(monkeypatch):
    seen = {}

    def fake_ask(cancel, out):
        seen["cancelled"] = cancel.wait(5)
        return None if seen["cancelled"] else True

    monkeypatch.setattr(lifecycle, "ask_yes_no", fake_ask)
    mon, rec = make("ask")
    mon.event("hello", "a")
    mon.event("bye", "a")
    time.sleep(2)
    mon.event("hello", "b")
    assert not rec.stopped.wait(1.5)
    assert seen["cancelled"]
    mon.stopping = True


def test_silent_tab_expires_unless_dirty(monkeypatch):
    monkeypatch.setattr(lifecycle, "EXPIRE_SECONDS", 0.5)
    mon, rec = make("stop")
    mon.event("hello", "dirty", dirty=True)
    assert not rec.stopped.wait(2.5)  # unsaved changes: never dropped for silence
    mon.event("hello", "dirty", dirty=False)
    assert rec.stopped.wait(5)


def test_quit_suppresses_question():
    mon, rec = make("stop")
    mon.event("hello", "a")
    mon.stopping = True
    mon.event("bye", "a")
    assert not rec.stopped.wait(2)


def test_dialog_command_choices(monkeypatch, tmp_path):
    monkeypatch.setenv("MDEDIT_NO_DIALOG", "1")
    assert lifecycle.dialog_command("q") is None
    monkeypatch.delenv("MDEDIT_NO_DIALOG")
    if sys.platform.startswith("linux"):
        zenity = tmp_path / "zenity"
        zenity.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        zenity.chmod(zenity.stat().st_mode | stat.S_IEXEC)
        monkeypatch.setenv("PATH", str(tmp_path))
        monkeypatch.setenv("DISPLAY", ":0")
        argv, interpret = lifecycle.dialog_command("Stop?")
        assert argv[0] == "zenity" and interpret(0, "") is True and interpret(1, "") is False
        monkeypatch.delenv("DISPLAY")
        monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
        assert lifecycle.dialog_command("Stop?") is None


@pytest.mark.parametrize("code,expected", [(0, True), (1, False)])
def test_ask_yes_no_with_dialog(monkeypatch, code, expected):
    monkeypatch.setattr(lifecycle, "dialog_command",
                        lambda text: ([sys.executable, "-c", f"raise SystemExit({code})"],
                                      lambda c, o: {0: True, 1: False}.get(c)))
    monkeypatch.setattr(sys, "stdin", open(os.devnull, encoding="utf-8"))  # pylint: disable=consider-using-with
    assert lifecycle.ask_yes_no(threading.Event(), open(os.devnull, "w", encoding="utf-8")) is expected  # pylint: disable=consider-using-with


def test_ask_yes_no_without_any_way_to_ask(monkeypatch):
    monkeypatch.setattr(lifecycle, "dialog_command", lambda text: None)
    monkeypatch.setattr(sys, "stdin", open(os.devnull, encoding="utf-8"))  # pylint: disable=consider-using-with
    assert lifecycle.ask_yes_no(threading.Event()) is None
