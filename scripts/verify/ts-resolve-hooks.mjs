/**
 * Minimal ESM resolve hook that lets plain Node (type-stripping enabled by
 * default in Node 24) import the repo's idiomatic extensionless TypeScript
 * modules (e.g. `import { X } from './types'` inside src/player/*.ts).
 *
 * The React Native/Metro/Jest toolchain resolves these the normal way; this
 * hook is only used by the dependency-free Node acceptance script under
 * scripts/verify/.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve as pathResolve } from 'node:path';

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (
      error?.code === 'ERR_MODULE_NOT_FOUND' &&
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL
    ) {
      const parentPath = fileURLToPath(context.parentURL);
      const candidate = pathResolve(dirname(parentPath), `${specifier}.ts`);
      if (existsSync(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
    throw error;
  }
}
