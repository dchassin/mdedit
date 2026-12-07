PACKAGE=mdedit

all: docs test

docs: $(SOURCE)
	test -d .venv || python3 -m venv .venv
	.venv/bin/python3 -m pip install --upgrade pip
	.venv/bin/python3 -m pip install --upgrade pdoc . -r requirements.txt
	.venv/bin/pdoc $(PACKAGE)/__init__.py -o $@ --math --mermaid

test:
	test -d .venv || python3 -m venv .venv
	.venv/bin/python3 -m pip install -e . pytest
	.venv/bin/python3 -m pytest

.PHONY: docs test
