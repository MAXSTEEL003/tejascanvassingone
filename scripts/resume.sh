#!/usr/bin/env bash
# Run from the repository root. Never switch branches or stash local work.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
branch=release/tejas-production-readiness
target="refs/heads/$branch"
stop() { echo "Stopped. $*" >&2; exit 1; }

git fetch --all --quiet
remote=$(git ls-remote --exit-code origin "$target" | cut -f1)
local_branch=$(git branch --show-current)
echo "Checkout ${local_branch:-detached} $(git rev-parse HEAD)"
echo "GitHub $branch $remote"
echo "Local stashes $(git stash list --format=%H | wc -l)"
git log -3 --oneline
[[ "$local_branch" == "$branch" ]] || stop "Open $branch in Codex. Current branch preserved."
git cat-file -e "$remote^{commit}" || stop "Fetch the development branch from origin."
for state in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply sequencer BISECT_START; do
  [[ ! -e "$(git rev-parse --git-path "$state")" ]] || stop "Git operation in progress."
done
changes=$(git status --porcelain --untracked-files=normal)
[[ -z "$changes" ]] || stop "Local work or missing files. Inspect git status --short."
flags=$(git ls-files -v | grep -E '^[a-zS] ' || true)
[[ -z "$flags" ]] || stop "Check sparse checkout or hidden index changes."
git merge-base --is-ancestor HEAD "$remote" || stop "Local commits need review."
git merge --ff-only --no-overwrite-ignore "$remote"
[[ $(git rev-parse HEAD) == "$remote" ]] || stop "Checkout changed during sync."
[[ -z "$(git status --porcelain)" ]] || stop "Review local changes after sync."
echo "Ready on $branch at $remote"
