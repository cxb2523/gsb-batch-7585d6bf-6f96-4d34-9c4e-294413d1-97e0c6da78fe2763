import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPublicDemoCmsState } from '../../src/core/cms/demo-seed';
import { shouldUsePublicDemoDb } from '../../src/core/cms/store';
import type { AuthUser } from '../../src/core/auth';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC_ROOT = path.join(REPO_ROOT, 'src');
const DIST_ROOT = path.join(REPO_ROOT, 'dist');

const EXTERNAL_HOSTS = [
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
  'googletagmanager.com',
  'google-analytics.com',
  'plausible.io',
] as const;

const PERSONAL_NAMES = ['José', 'Cremades'] as const;

const ATTRIBUTION_FILES = [
  'LICENSE',
  'NOTICE',
  'README.md',
  'package.json',
  path.join('public', 'llms.txt'),
] as const;

const SOURCE_EXTENSIONS = new Set(['.astro', '.vue', '.ts', '.css']);

const DEMO_SECRET_TOKENS = ['enc:v1:', 'env:'] as const;
const DEMO_SECRET_WORDS = ['password', 'apikey'] as const;

interface ScannedFile {
  path: string;
  content: string;
}

async function collectFiles(
  directory: string,
  extensions: ReadonlySet<string>,
  skipDirectories: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const collected = await Promise.all(
    entries.map(async (entry): Promise<string[]> => {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (skipDirectories.has(entry.name)) return [];
        return collectFiles(fullPath, extensions, skipDirectories);
      }
      if (entry.isFile() && extensions.has(path.extname(entry.name))) {
        return [fullPath];
      }
      return [];
    }),
  );

  return collected.flat();
}

async function readScannedFiles(files: string[]): Promise<ScannedFile[]> {
  return Promise.all(
    files.map(async (filePath) => ({
      path: filePath,
      content: await readFile(filePath, 'utf8'),
    })),
  );
}

function findOccurrences(files: ScannedFile[], needle: string): string[] {
  const needleLower = needle.toLowerCase();
  return files
    .filter((file) => file.content.toLowerCase().includes(needleLower))
    .map((file) => path.relative(REPO_ROOT, file.path));
}

async function readSourceFiles(): Promise<ScannedFile[]> {
  return readScannedFiles(await collectFiles(SRC_ROOT, SOURCE_EXTENSIONS));
}

const MANAGED_ENV_KEYS = ['ISOPULSE_PUBLIC_LANDING', 'ISOPULSE_PUBLIC_DEMO'] as const;

type ManagedEnvKey = (typeof MANAGED_ENV_KEYS)[number];

let envSnapshot: Partial<Record<ManagedEnvKey, string>> = {};

beforeEach(() => {
  envSnapshot = {};
  for (const key of MANAGED_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) envSnapshot[key] = value;
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of MANAGED_ENV_KEYS) {
    delete process.env[key];
    const value = envSnapshot[key];
    if (value !== undefined) process.env[key] = value;
  }
  envSnapshot = {};
});

describe('zero external CDN, font and tracker dependencies in src/', () => {
  it.each(EXTERNAL_HOSTS)('does not reference %s', async (host) => {
    const files = await readSourceFiles();
    expect(findOccurrences(files, host)).toEqual([]);
  });

  it('scans a meaningful number of source files', async () => {
    const files = await readSourceFiles();
    expect(files.length).toBeGreaterThan(20);
    expect(files.some((file) => file.path.endsWith('.astro'))).toBe(true);
    expect(files.some((file) => file.path.endsWith('.ts'))).toBe(true);
  });
});

describe('attribution and personal data hygiene', () => {
  it('keeps Cuti27 attribution in every required file', async () => {
    const contents = await Promise.all(
      ATTRIBUTION_FILES.map(async (relative) => ({
        relative,
        content: await readFile(path.join(REPO_ROOT, relative), 'utf8'),
      })),
    );
    for (const { relative, content } of contents) {
      expect(content, `${relative} must credit Cuti27`).toContain('Cuti27');
    }
  });

  it.each(PERSONAL_NAMES)('never leaks the personal name %s', async (name) => {
    const files = [
      ...(await readScannedFiles(
        ATTRIBUTION_FILES.map((relative) => path.join(REPO_ROOT, relative)),
      )),
      ...(await readSourceFiles()),
    ];
    expect(findOccurrences(files, name)).toEqual([]);
  });
});

describe('public demo seed contains no secrets', () => {
  it('serializes without encrypted, env or credential tokens', () => {
    const serialized = JSON.stringify(createPublicDemoCmsState());
    const lowered = serialized.toLowerCase();

    for (const token of DEMO_SECRET_TOKENS) {
      expect(serialized.includes(token), `demo seed must not contain ${token}`).toBe(false);
    }
    for (const word of DEMO_SECRET_WORDS) {
      expect(lowered.includes(word), `demo seed must not contain ${word}`).toBe(false);
    }
  });

  it('does not expose credential-shaped fields on demo projects', () => {
    const state = createPublicDemoCmsState();
    for (const project of state.projects) {
      expect(Object.keys(project)).not.toContain('password');
      expect(Object.keys(project)).not.toContain('apiKey');
      expect(JSON.stringify(project)).not.toMatch(/secret|token/i);
    }
  });
});

describe('strict public demo / instance isolation', () => {
  const user: AuthUser = {
    id: 'usr-demo-test',
    username: 'operator',
    displayName: 'Operator',
    role: 'admin',
  };

  it('uses the public demo database for anonymous visitors when enabled', () => {
    process.env.ISOPULSE_PUBLIC_LANDING = 'true';
    expect(shouldUsePublicDemoDb(true, null)).toBe(true);
    expect(shouldUsePublicDemoDb(false, null)).toBe(false);
  });

  it('leaves the demo database as soon as a user is authenticated', () => {
    process.env.ISOPULSE_PUBLIC_LANDING = 'true';
    expect(shouldUsePublicDemoDb(true, user)).toBe(false);
    expect(shouldUsePublicDemoDb(false, user)).toBe(false);
  });

  it('honours ISOPULSE_PUBLIC_DEMO as well', () => {
    process.env.ISOPULSE_PUBLIC_DEMO = 'true';
    expect(shouldUsePublicDemoDb(true, null)).toBe(true);
    expect(shouldUsePublicDemoDb(true, user)).toBe(false);
  });

  it('never uses the demo database when public mode is disabled', () => {
    expect(shouldUsePublicDemoDb(true, null)).toBe(false);
    process.env.ISOPULSE_PUBLIC_LANDING = 'false';
    expect(shouldUsePublicDemoDb(true, null)).toBe(false);
  });
});

describe('built bundle audit', () => {
  it('ships no external font, CDN or tracker URLs in dist HTML/CSS', async () => {
    if (!existsSync(DIST_ROOT)) {
      return;
    }

    const bundleFiles = await collectFiles(
      DIST_ROOT,
      new Set(['.html', '.css']),
      new Set(['node_modules']),
    );
    expect(bundleFiles.length).toBeGreaterThan(0);

    const scanned = await readScannedFiles(bundleFiles);
    for (const host of EXTERNAL_HOSTS) {
      const offenders = findOccurrences(scanned, host);
      expect(offenders, `${host} leaked into the built bundle`).toEqual([]);
    }
  });
});
