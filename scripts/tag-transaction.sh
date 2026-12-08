#!/bin/sh

node_executable=$1
while read -r old new ref; do
  case "$ref" in
    refs/tags/v[0-9]*) ;;
    *) continue ;;
  esac

  # Peel annotated tags and skip deleted tags or tags on another commit.
  target=$(git rev-parse --verify --quiet "$new^{commit}") || continue
  head=$(git rev-parse --verify --quiet HEAD) || continue
  [ "$target" = "$head" ] || continue

  "$node_executable" scripts/sync-version.js "${ref#refs/tags/}" || exit 1
done
