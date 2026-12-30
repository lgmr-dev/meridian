#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'USAGE'
usage: tools/apply-repo-safeguards.sh [owner/repo]

Applies the settings and rulesets of this repository, then reads them back.
The organization enforces the web commit sign-off, so the script only reads it.
GitHub Free has no rulesets, no secret scanning, no private vulnerability
reporting, no fork approval policy and no CodeQL for a private repository. For a
private repository, the script applies the other settings and lists what it
skipped.

Needs a GitHub CLI login with admin permission on the repository.
USAGE
}
if [[ "${1:-}" == -h || "${1:-}" == --help ]]; then
  usage
  exit 0
fi

repo="${1:-lgmr-dev/meridian}"
rulesets="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)/.github/rulesets"

put() {
  if [[ -n "${2:-}" ]]; then
    gh api -X PUT "repos/$repo/$1" --input - <<<"$2" >/dev/null
  else
    gh api -X PUT "repos/$repo/$1" >/dev/null
  fi
}

require() {
  local expected="$2" actual
  actual="$(gh api "repos/$repo$3" --jq "$4")"
  if [[ "$actual" != "$expected" ]]; then
    echo "FAIL: $1 is '$actual', expected '$expected'" >&2
    exit 1
  fi
  echo "ok: $1"
}

configured() {
  jq -S --slurpfile expected "$1" '{name, target, enforcement, bypass_actors, conditions, rules: [
    .rules[] | . as $rule
    | ([$expected[0].rules[] | select(.type == $rule.type) | .parameters // {}] | add // {}) as $keys
    | {type, parameters: (.parameters // {} | with_entries(select(.key | in($keys))))}
  ] | sort_by(.type)}'
}

apply_ruleset() {
  local file="$1" name id
  name="$(jq -r .name "$file")"
  id="$(gh api "repos/$repo/rulesets?includes_parents=false" | jq -r --arg name "$name" '.[] | select(.name == $name) | .id')"
  if [[ -n "$id" ]]; then
    gh api -X PUT "repos/$repo/rulesets/$id" --input "$file" >/dev/null
  else
    id="$(gh api -X POST "repos/$repo/rulesets" --input "$file" --jq .id)"
  fi
  if ! diff <(configured "$file" <"$file") <(gh api "repos/$repo/rulesets/$id" | configured "$file"); then
    echo "FAIL: ruleset '$name' differs from $file" >&2
    exit 1
  fi
  echo "ok: ruleset '$name'"
}

visibility="$(gh api "repos/$repo" --jq .visibility)"
echo "Applying the safeguards to $repo ($visibility)"

gh api -X PATCH "repos/$repo" --input - >/dev/null <<'JSON'
{
  "has_issues": true,
  "has_projects": false,
  "has_wiki": false,
  "has_discussions": false,
  "allow_squash_merge": true,
  "allow_merge_commit": false,
  "allow_rebase_merge": false,
  "allow_auto_merge": false,
  "delete_branch_on_merge": true,
  "squash_merge_commit_title": "COMMIT_OR_PR_TITLE",
  "squash_merge_commit_message": "COMMIT_MESSAGES"
}
JSON
put actions/permissions '{"enabled":true,"allowed_actions":"selected","sha_pinning_required":true}'
put actions/permissions/selected-actions '{"github_owned_allowed":true,"verified_allowed":false,"patterns_allowed":[]}'
put actions/permissions/workflow '{"default_workflow_permissions":"read","can_approve_pull_request_reviews":false}'
put immutable-releases
put vulnerability-alerts

require "merge settings" "true false false false true COMMIT_OR_PR_TITLE COMMIT_MESSAGES true" "" \
  '[.allow_squash_merge, .allow_merge_commit, .allow_rebase_merge, .allow_auto_merge, .delete_branch_on_merge, .squash_merge_commit_title, .squash_merge_commit_message, .web_commit_signoff_required] | map(tostring) | join(" ")'
require "Actions policy" "true selected true" /actions/permissions \
  '[.enabled, .allowed_actions, .sha_pinning_required] | map(tostring) | join(" ")'
require "allowed Actions" "true false 0" /actions/permissions/selected-actions \
  '[.github_owned_allowed, .verified_allowed, (.patterns_allowed | length)] | map(tostring) | join(" ")'
require "workflow token" "read false" /actions/permissions/workflow \
  '[.default_workflow_permissions, .can_approve_pull_request_reviews] | map(tostring) | join(" ")'
require "immutable releases" true /immutable-releases .enabled
gh api "repos/$repo/vulnerability-alerts" >/dev/null
echo "ok: Dependabot alerts"

dashboards="$(gh api --method GET "repos/$repo/issues" -f state=open -f 'creator=renovate[bot]' --jq '[.[] | select(.title == "Dependency Dashboard")] | length')"
if [[ "$dashboards" == 0 ]]; then
  put automated-security-fixes
  require "Dependabot security fixes until Renovate runs" true /automated-security-fixes .enabled
else
  gh api -X DELETE "repos/$repo/automated-security-fixes" >/dev/null
  require "Dependabot security fixes" false /automated-security-fixes .enabled
fi

if [[ "$visibility" != public ]]; then
  echo "SKIPPED until the repository is public: rulesets, secret scanning, push protection, private vulnerability reporting, fork approval, CodeQL"
  exit 0
fi

gh api -X PATCH "repos/$repo" --input - >/dev/null <<'JSON'
{
  "security_and_analysis": {
    "secret_scanning": { "status": "enabled" },
    "secret_scanning_push_protection": { "status": "enabled" }
  }
}
JSON
put private-vulnerability-reporting
put actions/permissions/fork-pr-contributor-approval '{"approval_policy":"all_external_contributors"}'
require "secret scanning" "enabled enabled" "" \
  '[.security_and_analysis.secret_scanning.status, .security_and_analysis.secret_scanning_push_protection.status] | join(" ")'
require "private vulnerability reporting" true /private-vulnerability-reporting .enabled
require "fork approval" all_external_contributors /actions/permissions/fork-pr-contributor-approval .approval_policy
apply_ruleset "$rulesets/main.json"
apply_ruleset "$rulesets/release-tags.json"

gh api -X PATCH "repos/$repo/code-scanning/default-setup" -f state=configured >/dev/null
echo "Waiting for the first CodeQL run (at most 15 minutes)"
for _ in {1..60}; do
  [[ "$(gh api "repos/$repo/code-scanning/default-setup" --jq .state)" == configured ]] && break
  sleep 15
done
require "CodeQL default setup" configured /code-scanning/default-setup .state
