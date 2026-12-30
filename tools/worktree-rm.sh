#!/usr/bin/env bash
set -euo pipefail

SLUG="${1:?Usage: $0 <worktree-slug>}"
WT_DIR=".claude/worktrees/${SLUG}"

if [ ! -d "$WT_DIR" ]; then
    echo "Not found: $WT_DIR"
    exit 1
fi

BRANCH=$(git -C "$WT_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")

git worktree remove --force "$WT_DIR"
git worktree prune

echo "Removed worktree: $WT_DIR"

if [ -n "$BRANCH" ] && [ "$BRANCH" != "main" ]; then
    if git branch --merged main | grep -q "^\s*${BRANCH}$"; then
        git branch -d "$BRANCH" 2>/dev/null && echo "Deleted merged branch: $BRANCH"
    else
        echo "Branch '$BRANCH' not merged to main — kept. Delete manually with: git branch -D $BRANCH"
    fi
fi
