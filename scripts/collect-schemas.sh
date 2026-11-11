#!/bin/bash
# Collects module configuration schemas from a branch (default config-schema, or master) of every
# module checkout under a directory, into one directory named like the installed files
# (/usr/share/smartmet/config-schema/<module>.json). Working trees are not touched.
#
#   scripts/collect-schemas.sh <directory of checkouts> <output directory> [branch]
set -eu
hub=${1:?directory of module checkouts}
out=${2:?output directory}
branch=${3:-config-schema}
mkdir -p "$out"
count=0
while IFS= read -r gitdir; do
  repo=$(dirname "$gitdir")
  for ref in "$branch" HEAD; do
    if text=$(git -C "$repo" show "$ref:cnf/config-schema.json" 2>/dev/null); then
      module=$(printf '%s' "$text" | python3 -c 'import json,sys; print(json.load(sys.stdin)["module"])')
      printf '%s\n' "$text" > "$out/$module.json"
      echo "$module <- ${repo#$hub/} ($ref)"
      count=$((count + 1))
      break
    fi
  done
done < <(find "$hub" -maxdepth 4 -name .git -type d -not -path '*/node_modules/*' | sort)
echo "$count schema(s) in $out"
