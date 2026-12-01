// ESM loader used by the local theme/undo-redo verification scripts.
// It does three things:
//   1. resolves the "@/..." path alias to the repository root (same mapping as
//      tsconfig.json "paths"),
//   2. serves a lightweight stub for browser-only bare packages (react,
//      lucide-react) so the framework-free model/service classes can be
//      imported in plain Node,
//   3. transpiles TypeScript (.ts/.tsx, including `enum` which Node's
//      strip-only mode rejects) with esbuild's transform() and returns the
//      result as an ES module.
//
// esbuild is installed in the sibling ../test-tools workspace so the
// application's own dependency tree and package.json stay untouched.
import { fileURLToPath, pathToFileURL } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '..',
  '..',
  'test-tools',
  'node_modules',
  'esbuild'
));

const repoRoot = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const stubPath = pathToFileURL(path.join(repoRoot, 'tests', 'vendor-stub.js')).href;
const tsConfig = { format: 'esm', loader: 'ts', sourcemap: 'inline', target: 'es2022' };
const tsxConfig = { format: 'esm', loader: 'tsx', sourcemap: 'inline', target: 'es2022' };

export async function resolve(specifier, context, nextResolve) {
  // 1. "@/..." alias -> repository root
  if (specifier.startsWith('@/')) {
    const relative = specifier.slice(2);
    const candidates = [
      path.join(repoRoot, `${relative}.ts`),
      path.join(repoRoot, `${relative}.tsx`),
      path.join(repoRoot, relative, 'index.ts'),
      path.join(repoRoot, relative, 'index.tsx'),
      path.join(repoRoot, relative),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
  }

  // 2. browser-only bare packages -> stub
  if (specifier === 'react' || specifier === 'lucide-react') {
    return { url: stubPath, shortCircuit: true };
  }

  // 3. extensionless relative imports -> try .ts/.tsx
  if (
    (specifier.startsWith('./') || specifier.startsWith('../')) &&
    !/\.[a-zA-Z0-9]+$/.test(specifier) &&
    context.parentURL
  ) {
    const parentDir = path.dirname(fileURLToPath(context.parentURL));
    const candidates = [
      path.join(parentDir, `${specifier}.ts`),
      path.join(parentDir, `${specifier}.tsx`),
      path.join(parentDir, specifier, 'index.ts'),
      path.join(parentDir, specifier, 'index.tsx'),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
  }

  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  // 3. transpile TypeScript sources
  if (url.startsWith('file:') && (url.endsWith('.ts') || url.endsWith('.tsx'))) {
    const filePath = fileURLToPath(url);
    const source = readFileSync(filePath, 'utf8');
    const config = url.endsWith('.tsx') ? tsxConfig : tsConfig;
    const result = await esbuild.transform(source, { ...config, sourcefile: filePath });
    return { format: 'module', source: result.code, shortCircuit: true };
  }

  return nextLoad(url, context);
}
