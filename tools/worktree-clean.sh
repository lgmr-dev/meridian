#!/usr/bin/env bash
set -euo pipefail

DRY_RUN=false
[ "${1:-}" = "--dry-run" ] && DRY_RUN=true

WT_BASE=".claude/worktrees"
[ ! -d "$WT_BASE" ] && echo "No worktrees directory." && exit 0

CLEANED=0
for dir in "$WT_BASE"/*/; do
    [ ! -d "$dir" ] && continue
    SLUG=$(basename "$dir")
    BRANCH=$(git -C "$dir" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")
    [ -z "$BRANCH" ] && continue
    [ "$BRANCH" = "main" ] && continue

    if git branch --merged main | grep -q "^\s*${BRANCH}$"; then
        if $DRY_RUN; then
            echo "[dry-run] Would remove: $dir (branch: $BRANCH, merged)"
        else
            git worktree remove --force "$dir"
            git branch -d "$BRANCH" 2>/dev/null || true
            echo "Cleaned: $SLUG (branch: $BRANCH)"
        fi
        CLEANED=$((CLEANED + 1))
    else
        echo "Kept: $SLUG (branch: $BRANCH, not merged)"
    fi
done

git worktree prune
echo ""
echo "$CLEANED worktree(s) $($DRY_RUN && echo 'would be' || echo '') cleaned."
