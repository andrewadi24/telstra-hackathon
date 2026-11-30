#!/usr/bin/env bash
# Rebuild data/*.geojson and data/coverage_meta.json from data/raw/, then verify them.
#
#   ./scripts/coverage/build.sh
#
# Needs Python 3.11 or newer. The first run creates scripts/coverage/.venv and
# installs requirements.txt into it. Set PYTHON=/path/to/python to choose one.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
VENV="$HERE/.venv"

if [ ! -x "$VENV/bin/python" ]; then
  for candidate in ${PYTHON:-python3.14 python3.13 python3.12 python3.11 python3}; do
    if "$candidate" -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null; then
      echo "==> Creating $VENV with $candidate"
      "$candidate" -m venv "$VENV"
      break
    fi
  done
  [ -x "$VENV/bin/python" ] || { echo "Python 3.11 or newer is required." >&2; exit 1; }
fi

"$VENV/bin/python" -m pip install --quiet --disable-pip-version-check \
  --only-binary=:all: -r "$HERE/requirements.txt"
"$VENV/bin/python" "$HERE/build_coverage.py"
echo
"$VENV/bin/python" "$HERE/build_suburbs.py"
echo
"$VENV/bin/python" "$HERE/verify_coverage.py"
