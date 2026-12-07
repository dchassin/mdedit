"""Tests of the command line interface"""

import socket
import subprocess
import sys

import pytest

import mdedit
from mdedit.cli import main


def test_version(capsys):
    with pytest.raises(SystemExit) as err:
        main(["--version"])
    assert err.value.code == 0
    assert capsys.readouterr().out.strip() == f"mdedit {mdedit.__version__}"


def test_help_lists_options(capsys):
    with pytest.raises(SystemExit):
        main(["--help"])
    out = capsys.readouterr().out
    for option in ("--port", "--no-browser", "--on-close", "--debug", "--warning"):
        assert option in out


def test_bad_on_close_value():
    with pytest.raises(SystemExit) as err:
        main(["--on-close", "maybe"])
    assert err.value.code == 2


def test_port_in_use_is_an_error(capsys):
    with socket.socket() as busy:
        busy.bind(("127.0.0.1", 0))
        busy.listen()
        port = busy.getsockname()[1]
        assert main(["--no-browser", "--port", str(port)]) == 1
    assert "ERROR [mdedit]" in capsys.readouterr().err


def test_module_entry_point():
    res = subprocess.run([sys.executable, "-m", "mdedit", "--version"], capture_output=True, text=True, check=False)
    assert res.returncode == 0 and res.stdout.startswith("mdedit ")
