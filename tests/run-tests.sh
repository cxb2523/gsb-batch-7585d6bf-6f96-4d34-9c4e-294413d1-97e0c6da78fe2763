#!/usr/bin/env sh
# Local verification for the theme -> Store / undo-redo / selection / export
# chain. Runs the framework-free test suites under tests/ with the project's
# TypeScript sources transpiled on the fly (see tests/loader.mjs).
#
# Requirements: Node.js >= 18 and esbuild installed once in the sibling
# ../test-tools workspace (`npm install esbuild` there). The application's own
# package.json / node_modules are not modified.
set -e

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)

cd "$REPO_ROOT"

echo "== theme chain (Store, undo/redo stacks, selection, HTML text) =="
node --no-warnings --loader ./tests/loader.mjs tests/theme-chain.test.ts

echo ""
echo "== export (toDataURL background + shape colors) =="
node --no-warnings --loader ./tests/loader.mjs tests/export.test.ts
