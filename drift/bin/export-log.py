#!/usr/bin/env python3
"""Print Drift's diagnostic log as text, oldest entry first, one entry per line.

Reads the LocalStorage database Drift writes while "Record a diagnostic log" is on. The database is opened
read-only, so this is safe while KWin runs. Prints nothing when there is no log. Redirect to keep a copy:
    export-log.py > drift.log
"""

import hashlib
import os
import sqlite3
import sys
import urllib.parse
from typing import TextIO

DATABASE_NAME = "drift-log"


def database_path() -> str:
    """Qt LocalStorage path for DATABASE_NAME; an empty XDG_DATA_HOME counts as unset."""
    data_home = os.environ.get("XDG_DATA_HOME") or os.path.join(
        os.path.expanduser("~"), ".local", "share"
    )
    file_name = hashlib.md5(DATABASE_NAME.encode("utf-8")).hexdigest() + ".sqlite"
    return os.path.join(
        data_home, "kwin", "QML", "OfflineStorage", "Databases", file_name
    )


def escape_line(line: str) -> str:
    """Keep one entry on one output line."""
    return line.replace("\r", "\\r").replace("\n", "\\n")


def export_log(path: str, out: TextIO) -> None:
    if not os.path.exists(path):
        return
    uri = "file:" + urllib.parse.quote(path) + "?mode=ro"
    connection = sqlite3.connect(uri, uri=True, timeout=2)
    try:
        try:
            rows = connection.execute("SELECT line FROM log ORDER BY seq")
            out.writelines(escape_line(line) + "\n" for (line,) in rows)
        except sqlite3.OperationalError as error:
            if not str(error).startswith("no such table"):
                raise
    finally:
        connection.close()


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        # A character the locale's charset cannot encode becomes \xNN instead of a traceback; UTF-8 is unaffected.
        sys.stdout.reconfigure(errors="backslashreplace")
    try:
        export_log(database_path(), sys.stdout)
        sys.stdout.flush()
    except BrokenPipeError:
        # The reader went away (for example `| head`); avoid the interpreter's flush error at exit.
        devnull = os.open(os.devnull, os.O_WRONLY)
        os.dup2(devnull, sys.stdout.fileno())
        return 0
    except sqlite3.Error as error:
        sys.stderr.write(f"export-log: {error}\n")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
