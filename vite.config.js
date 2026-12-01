import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const takes = process.env.PULSR_TAKES === '1';
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig({
  base: '/',
  server: { port: 8137, strictPort: true },
  preview: { port: 8138, strictPort: true },
  // The page says which pulsr it is at the foot of its control list. PULSR_TAKES=1 builds
  // it with portrait and take recording on (the C and shift+C keys); without it they are left out.
  define: {
    __PULSR_VERSION__: JSON.stringify(takes ? `${version}+takes` : version),
    __PULSR_TAKES__: JSON.stringify(takes),
  },
});
