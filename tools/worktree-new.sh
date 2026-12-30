#!/usr/bin/env bash
set -euo pipefail

BRANCH="${1:?Usage: $0 <branch-name>}"
SLUG="${BRANCH//\//-}"
WT_BASE=".claude/worktrees"
WT_DIR="${WT_BASE}/${SLUG}"

if [ -d "$WT_DIR" ]; then
    echo "Worktree already exists: $WT_DIR"
    if [ -f "$WT_DIR/Makefile.local" ]; then
        cat "$WT_DIR/Makefile.local"
    fi
    exit 0
fi

mkdir -p "$WT_BASE"
COUNT=$(find "$WT_BASE" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | wc -l | tr -d ' ')
OFFSET=$(( (COUNT + 1) * 10 ))
API_PORT=$(( 8000 + OFFSET ))
VITE_PORT=$(( 5173 + OFFSET ))

if ! git rev-parse --verify "$BRANCH" >/dev/null 2>&1; then
    git branch "$BRANCH"
fi

git worktree add "$WT_DIR" "$BRANCH"

cat > "$WT_DIR/Makefile.local" <<EOF
API_PORT  := ${API_PORT}
VITE_PORT := ${VITE_PORT}
EOF

echo ""
echo "Worktree created: $WT_DIR"
echo "  API_PORT  = $API_PORT"
echo "  VITE_PORT = $VITE_PORT"
echo ""
echo "Next steps:"
echo "  cd $WT_DIR"
echo "  make install"
echo "  make dev"
