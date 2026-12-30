#!/usr/bin/env bash
set -euo pipefail

python_bin="$1"
shift
if [ -z "${PUBLICATION_GATE_INPUTS:-}" ]; then
  echo "::error::The PUBLICATION_GATE_INPUTS secret is missing. The publication gate fails closed."
  exit 1
fi
inputs="$(mktemp "${RUNNER_TEMP:?}/publication-gate.XXXXXX")"
trap 'rm -f "$inputs"' EXIT
printf '%s\n' "$PUBLICATION_GATE_INPUTS" > "$inputs"
if [ "${1:-}" = --text ]; then
  "$python_bin" tools/publication-gate/publication_gate.py text --inputs "$inputs"
  exit
fi
args=(tree --inputs "$inputs")
if [[ "${PUBLICATION_GATE_BASE:-}" =~ [1-9a-f] ]]; then
  args+=(--base "$PUBLICATION_GATE_BASE")
fi
if [ -n "${PUBLICATION_GATE_REF:-}" ]; then
  args+=(--rev "$PUBLICATION_GATE_REF" --ref-name "$PUBLICATION_GATE_REF")
fi
for artifact in "$@"; do
  args+=(--artifact "$artifact")
done
"$python_bin" tools/publication-gate/publication_gate.py "${args[@]}"
