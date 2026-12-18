#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Keep the standalone backend Docker context usable without a second resolver.
case "${1:-}" in
  ""|--check) ;;
  *) echo "Usage: bash scripts/export-dependencies.sh [--check]" >&2; exit 2 ;;
esac
mode="${1:-}"
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
export_requirements() {
  local file="$1"
  shift
  echo '# Generated from uv.lock by scripts/export-dependencies.sh' > "$tmp"
  uv export --locked --no-emit-project --no-header --no-annotate "$@" >> "$tmp"
  if [[ "$mode" == --check ]]; then
    diff -q "$file" "$tmp" || { echo "Regenerate $file with bash scripts/export-dependencies.sh" >&2; exit 1; }
  else
    cat "$tmp" > "$file"
  fi
}
export_requirements backend/requirements.txt --no-dev
export_requirements backend/requirements-dev.txt --group dev
