# Local verification: theme → Store / undo-redo / selection / export chain

These tests verify that switching the light/dark theme keeps every place a
shape color lives in sync, with no framework or browser required.

## What is covered

`theme-chain.test.ts` (48 assertions)

1. A single theme switch recolors the Store shapes **and** every `from`/`to`
   copy in both the undo and redo stacks, plus the live HTML text editing layer.
2. The alpha (shade) of a translucent black/white color is preserved across a
   flip and back.
3. Non black/white colors (red, blue, green fill, …) never follow the theme.
4. Selection state survives a theme switch — the same instance stays selected.
5. A shape referenced simultaneously as a `from` and a `to` (and/or by the
   Store) is transformed **exactly once**, so it is never double-flipped back to
   the old color. Re-applying the same theme is idempotent.
6. Undo after a theme switch restores a historical copy whose color already
   matches the current theme; redo likewise never brings an old-theme color
   back.
7. A create → undo → theme switch → redo round trip stays themed throughout.
8. `TextModel` font colors (model copies and history) follow the theme and
   remain correct after undo/redo.
9. `ThemeService.applyThemeToShape` honors the shared `WeakSet` visited guard
   and tolerates `null`/`undefined` history entries.
10. The HTML text editing layer handles browser-normalized `rgb()` colors and
    leaves non black/white inputs untouched.

`export.test.ts` (18 assertions)

- `ExportService.getCanvasBackgroundColor` returns the theme's canvas color.
- `exportWithBackground` paints the themed background **first**, then draws the
  (already themed) canvas on top, and returns a `toDataURL()` PNG.
- `exportBlobWithBackground` produces a themed `image/png` `Blob` for clipboard
  copy; raw `getCanvasData` passes the transparent canvas through unchanged.
- The palette constants used while drawing shapes are pinned.

## How to run

The tests are plain ES modules executed by Node. TypeScript (including `enum`,
which Node's strip-only mode cannot handle) is transpiled on the fly by
`esbuild` through `tests/loader.mjs`. The loader also resolves the `@/` path
alias and stubs the browser-only `react` / `lucide-react` imports.

`esbuild` and `typescript` live in a **sibling** workspace
(`../../test-tools`, i.e. `<repo>/../test-tools`) so the application's own
`package.json` and dependency tree are not modified:

```sh
# one-time setup (only if the sibling tooling workspace is missing)
mkdir -p ../test-tools && (cd ../test-tools && npm init -y && npm install esbuild typescript)

# run everything
sh tests/run-tests.sh

# or run a single suite
node --no-warnings --loader ./tests/loader.mjs tests/theme-chain.test.ts
node --no-warnings --loader ./tests/loader.mjs tests/export.test.ts
```

A non-zero process exit code and a `N passed, M failed` summary are printed on
failure, so the runner also works in CI.

## Files

| File | Purpose |
| --- | --- |
| `loader.mjs` | ESM resolve/load hooks: `@/` alias, vendor stubs, esbuild transpile |
| `vendor-stub.js` | Runtime placeholder for `react` / `lucide-react` |
| `vendor-shims.d.ts` | Ambient type shims used only by the isolated type-check |
| `setup-globals.ts` | Minimal `HTMLElement` / `Path2D` globals for plain Node |
| `helpers.ts` | Assertion helpers and lightweight DOM/canvas doubles |
| `theme-chain.test.ts` | Store + history + selection + HTML text verification |
| `export.test.ts` | `toDataURL` / Blob export theming verification |
| `tsconfig.typecheck.json` | Strict type-check config for the framework-free layer |
