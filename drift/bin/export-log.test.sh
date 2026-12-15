#!/bin/sh
# Tests for export-log.py: fixture databases in a temporary XDG_DATA_HOME, run through the script's own path.
# Run directly: sh export-log.test.sh
set -eu

# shellcheck disable=SC1007 # CDPATH= is intentionally empty for this cd only.
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
EXPORT="${SCRIPT_DIR}/export-log.py"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

# md5("drift-log"), the file name Qt's LocalStorage gives the database.
DB_FILE="9029a5e84ce203ffe574e7505d35ddf8.sqlite"

tests_run=0
tests_failed=0

assert_eq() {
	tests_run=$((tests_run + 1))
	if [ "$2" != "$3" ]; then
		tests_failed=$((tests_failed + 1))
		printf 'FAIL: %s\n  expected: %s\n  actual:   %s\n' "$1" "$2" "$3" >&2
	fi
}

db_dir() {
	printf '%s/kwin/QML/OfflineStorage/Databases' "$1"
}

# fixture <data home> <journal mode>: rows "seq|line" from stdin; a literal \n in a line becomes a newline.
FIXTURE_PY='
import sqlite3, sys
con = sqlite3.connect(sys.argv[1])
con.execute("PRAGMA journal_mode=" + sys.argv[2])
con.execute("CREATE TABLE IF NOT EXISTS log(seq INTEGER PRIMARY KEY AUTOINCREMENT, bytes INTEGER NOT NULL, line TEXT NOT NULL)")
for raw in sys.stdin.read().splitlines():
    seq, line = raw.split("|", 1)
    line = line.replace("\\n", "\n")
    con.execute("INSERT INTO log(seq, bytes, line) VALUES (?, ?, ?)", (int(seq), len(line.encode()), line))
con.commit()
con.close()
'
fixture() {
	mkdir -p "$(db_dir "$1")"
	python3 -c "$FIXTURE_PY" "$(db_dir "$1")/${DB_FILE}" "$2"
}

# run_export <data home>: sets out, status, err.
run_export() {
	if out="$(XDG_DATA_HOME="$1" "$EXPORT" 2>"${TMP_DIR}/stderr")"; then status=0; else status=$?; fi
	err="$(cat "${TMP_DIR}/stderr")"
}

assert_eq "export script is executable" "yes" "$([ -x "$EXPORT" ] && echo yes || echo no)"

# Order follows seq, not insertion or text order; output is the stored lines verbatim.
H="${TMP_DIR}/order"
fixture "$H" delete <<'EOF'
3|2026-12-15T10:00:03.000Z #1 Drift 0.1.0 started
1|2026-12-15T10:00:01.000Z #1 Drift 0.1.0 started
2|2026-12-15T10:00:02.000Z #2 second
EOF
run_export "$H"
assert_eq "order: exit status" "0" "$status"
assert_eq "order: lines follow seq" "$(printf '%s\n' \
	'2026-12-15T10:00:01.000Z #1 Drift 0.1.0 started' \
	'2026-12-15T10:00:02.000Z #2 second' \
	'2026-12-15T10:00:03.000Z #1 Drift 0.1.0 started')" "$out"
assert_eq "order: one output line per entry" "3" "$(XDG_DATA_HOME="$H" "$EXPORT" | wc -l | tr -d ' ')"
assert_eq "order: every line starts with an ISO timestamp" "0" \
	"$(XDG_DATA_HOME="$H" "$EXPORT" | grep -cvE '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z ' || true)"

# Read-only: the database file and its directory are unchanged, even when the file is not writable.
chmod 0444 "$(db_dir "$H")/${DB_FILE}"
before="$(cksum "$(db_dir "$H")/${DB_FILE}") $(ls -A "$(db_dir "$H")" | tr '\n' ' ')"
run_export "$H"
after="$(cksum "$(db_dir "$H")/${DB_FILE}") $(ls -A "$(db_dir "$H")" | tr '\n' ' ')"
assert_eq "read-only: exit status on a 0444 file" "0" "$status"
assert_eq "read-only: file and directory unchanged" "$before" "$after"

# A newline inside an entry stays on that entry's line, escaped.
H="${TMP_DIR}/newline"
fixture "$H" delete <<'EOF'
1|2026-12-15T10:00:01.000Z #1 first\nsecond
EOF
run_export "$H"
assert_eq "newline: escaped on one line" '2026-12-15T10:00:01.000Z #1 first\nsecond' "$out"

# A character the output charset cannot encode is escaped, not a crash.
H="${TMP_DIR}/charset"
fixture "$H" delete <<'EOF'
1|2026-12-15T10:00:01.000Z #1 café ok
EOF
if out="$(LC_ALL=C PYTHONIOENCODING=ascii XDG_DATA_HOME="$H" "$EXPORT" 2>"${TMP_DIR}/stderr")"; then status=0; else status=$?; fi
err="$(cat "${TMP_DIR}/stderr")"
assert_eq "unencodable: exit status" "0" "$status"
assert_eq "unencodable: no error output" "" "$err"
assert_eq "unencodable: character escaped" '2026-12-15T10:00:01.000Z #1 caf\xe9 ok' "$out"

# No database: no output, success.
run_export "${TMP_DIR}/missing"
assert_eq "missing database: exit status" "0" "$status"
assert_eq "missing database: no output" "" "$out$err"

# Database without a log table: no output, success.
H="${TMP_DIR}/no-table"
mkdir -p "$(db_dir "$H")"
python3 -c 'import sqlite3, sys; sqlite3.connect(sys.argv[1]).execute("CREATE TABLE other(x)")' \
	"$(db_dir "$H")/${DB_FILE}"
run_export "$H"
assert_eq "no log table: exit status" "0" "$status"
assert_eq "no log table: no output" "" "$out$err"

# Empty XDG_DATA_HOME falls back to $HOME/.local/share.
fixture "${TMP_DIR}/home/.local/share" delete <<'EOF'
1|2026-12-15T10:00:01.000Z #1 from home
EOF
out="$(HOME="${TMP_DIR}/home" XDG_DATA_HOME='' "$EXPORT")"
assert_eq "empty XDG_DATA_HOME: uses HOME" '2026-12-15T10:00:01.000Z #1 from home' "$out"

# WAL: a writer holding an uncommitted insert does not block the export; committed rows are printed.
H="${TMP_DIR}/wal"
fixture "$H" wal <<'EOF'
1|2026-12-15T10:00:01.000Z #1 committed before
EOF
WRITER_PY='
import os, sqlite3, sys, time
con = sqlite3.connect(sys.argv[1], isolation_level=None)
con.execute("INSERT INTO log(bytes, line) VALUES (?, ?)", (len(sys.argv[2]), sys.argv[2]))
con.execute("BEGIN IMMEDIATE")
con.execute("INSERT INTO log(bytes, line) VALUES (11, ?)", ("uncommitted",))
open(sys.argv[3], "w").close()
deadline = time.time() + 10
while not os.path.exists(sys.argv[4]) and time.time() < deadline:
    time.sleep(0.05)
con.execute("ROLLBACK")
con.close()
'
python3 -c "$WRITER_PY" "$(db_dir "$H")/${DB_FILE}" '2026-12-15T10:00:02.000Z #2 committed while open' \
	"${TMP_DIR}/writer-ready" "${TMP_DIR}/writer-stop" &
writer=$!
i=0
while [ ! -e "${TMP_DIR}/writer-ready" ] && [ "$i" -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
run_export "$H"
touch "${TMP_DIR}/writer-stop"
if ! wait "$writer"; then
	echo "wal writer failed" >&2
	exit 1
fi
assert_eq "wal: exit status while a writer is open" "0" "$status"
assert_eq "wal: committed rows only" "$(printf '%s\n' \
	'2026-12-15T10:00:01.000Z #1 committed before' \
	'2026-12-15T10:00:02.000Z #2 committed while open')" "$out"

# A closed pipe (| head) ends the export quietly with success.
H="${TMP_DIR}/pipe"
seq 1 5000 | sed 's/.*/&|2026-12-15T10:00:01.000Z #& entry/' | fixture "$H" wal
(
	if XDG_DATA_HOME="$H" "$EXPORT" 2>"${TMP_DIR}/pipe-err"; then code=0; else code=$?; fi
	echo "$code" >"${TMP_DIR}/pipe-status"
) | head -n 1 >/dev/null
assert_eq "broken pipe: exit status" "0" "$(cat "${TMP_DIR}/pipe-status")"
assert_eq "broken pipe: no error output" "" "$(cat "${TMP_DIR}/pipe-err")"

# A file that is not a database: error on stderr, exit 1.
H="${TMP_DIR}/corrupt"
mkdir -p "$(db_dir "$H")"
python3 -c 'import sys; open(sys.argv[1], "wb").write(b"not a database " * 300)' "$(db_dir "$H")/${DB_FILE}"
run_export "$H"
assert_eq "corrupt: exit status" "1" "$status"
assert_eq "corrupt: message prefix" "export-log:" "$(printf '%s' "$err" | cut -c1-11)"

if [ "$tests_failed" -gt 0 ]; then
	echo "${tests_failed}/${tests_run} tests failed" >&2
	exit 1
fi
echo "${tests_run}/${tests_run} tests passed"
