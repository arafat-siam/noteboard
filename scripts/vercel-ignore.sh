#!/usr/bin/env bash
# Vercel runs this before each build: exit 1 = build this push, exit 0 = skip it.
# Only main (the app) and redesign (design preview) are published; other branches
# (work in progress, Claude worktrees) would only use up the free plan's builds.
case "${VERCEL_GIT_COMMIT_REF:-}" in
  main|redesign) exit 1 ;;
  *) echo "Skipping branch ${VERCEL_GIT_COMMIT_REF:-unknown}"; exit 0 ;;
esac
