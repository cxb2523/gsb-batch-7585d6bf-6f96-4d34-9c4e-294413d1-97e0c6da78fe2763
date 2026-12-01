import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

vi.mock('node:dns/promises', () => {
  const records: Record<string, Array<{ address: string; family: number }>> = {
    'probe.cutillaslab.xyz': [{ address: '100.64.0.10', family: 4 }],
    'other.example.com': [{ address: '203.0.113.5', family: 4 }],
    'internal.example.com': [{ address: '192.168.1.50', family: 4 }],
  };

  async function lookup(hostname: string): Promise<Array<{ address: string; family: number }>> {
    const found = records[hostname];
    if (!found) {
      throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
        code: 'ENOTFOUND',
      });
    }
    return found;
  }

  return { lookup };
});

import { safeFetch, validateTargetUrl } from '../../src/core/telemetry/server/ssrf';

const MANAGED_ENV_KEYS = ['ISOPULSE_ALLOW_PRIVATE_PROBES', 'ISOPULSE_PROBE_ALLOWLIST'] as const;

type ManagedEnvKey = (typeof MANAGED_ENV_KEYS)[number];

let envSnapshot: Partial<Record<ManagedEnvKey, string>> = {};
let server: Server | null = null;

function clearManagedEnv(): void {
  for (const key of MANAGED_ENV_KEYS) {
    delete process.env[key];
  }
}

beforeEach(() => {
  envSnapshot = {};
  for (const key of MANAGED_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) envSnapshot[key] = value;
    delete process.env[key];
  }
});

afterEach(async () => {
  if (server !== null) {
    await new Promise<void>((resolve, reject) => {
      server?.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    server = null;
  }

  clearManagedEnv();
  for (const key of MANAGED_ENV_KEYS) {
    const value = envSnapshot[key];
    if (value !== undefined) process.env[key] = value;
  }
  envSnapshot = {};
});

describe('validateTargetUrl cloud metadata blocking', () => {
  const blockedTargets = [
    'http://169.254.169.254/latest/meta-data/',
    'http://169.254.170.2/',
    'http://100.100.100.200/',
    'http://[::ffff:169.254.169.254]/',
    'http://[fd00:ec2::254]/',
    'http://[fe80::1]/',
    'http://metadata.google.internal/',
  ];

  it.each(blockedTargets)('blocks %s', async (target) => {
    const result = await validateTargetUrl(target);
    expect(result.ok).toBe(false);
    expect(result.error).not.toBeNull();
  });

  it('blocks AWS IMDS even when private probes are allowed', async () => {
    process.env.ISOPULSE_ALLOW_PRIVATE_PROBES = 'true';
    const result = await validateTargetUrl('http://169.254.169.254/latest/meta-data/iam/');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('169.254.169.254');
  });

  it('blocks an IPv4-mapped IPv6 metadata literal by its embedded address', async () => {
    const result = await validateTargetUrl('http://[::ffff:169.254.169.254]/');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('metadata');
  });
});

describe('validateTargetUrl protocol enforcement', () => {
  const unsupportedTargets = [
    'file:///etc/passwd',
    'ftp://example.com',
    'gopher://127.0.0.1:6379/',
  ];

  it.each(unsupportedTargets)('rejects %s', async (target) => {
    const result = await validateTargetUrl(target);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('Unsupported protocol');
  });
});

describe('private / Tailscale probe targets', () => {
  const privateTargets = [
    'http://100.64.0.10:61208',
    'http://192.168.1.50:61208',
    'tcp://10.0.0.5:5432',
  ];

  it.each(privateTargets)('allows %s by default', async (target) => {
    const result = await validateTargetUrl(target);
    expect(result.error).toBeNull();
    expect(result.ok).toBe(true);
  });

  it.each(privateTargets)('blocks %s when ISOPULSE_ALLOW_PRIVATE_PROBES=false', async (target) => {
    process.env.ISOPULSE_ALLOW_PRIVATE_PROBES = 'false';
    const result = await validateTargetUrl(target);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('ISOPULSE_ALLOW_PRIVATE_PROBES');
  });

  it('blocks loopback when private probes are disabled', async () => {
    process.env.ISOPULSE_ALLOW_PRIVATE_PROBES = 'false';
    const result = await validateTargetUrl('http://127.0.0.1:61208');
    expect(result.ok).toBe(false);
  });
});

describe('ISOPULSE_PROBE_ALLOWLIST enforcement', () => {
  it('allows a wildcard subdomain entry for *.cutillaslab.xyz', async () => {
    process.env.ISOPULSE_PROBE_ALLOWLIST = '*.cutillaslab.xyz';
    const result = await validateTargetUrl('http://probe.cutillaslab.xyz/');
    expect(result.error).toBeNull();
    expect(result.ok).toBe(true);
    expect(result.addresses).toContain('100.64.0.10');
  });

  it('rejects hosts outside the wildcard domain', async () => {
    process.env.ISOPULSE_PROBE_ALLOWLIST = '*.cutillaslab.xyz';
    const result = await validateTargetUrl('http://other.example.com/');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('not in ISOPULSE_PROBE_ALLOWLIST');
  });

  it('allows an address inside the 100.64.0.0/10 CIDR entry', async () => {
    process.env.ISOPULSE_PROBE_ALLOWLIST = '100.64.0.0/10';
    const result = await validateTargetUrl('tcp://100.64.0.10:61208');
    expect(result.error).toBeNull();
    expect(result.ok).toBe(true);
  });

  it('rejects an unlisted public target when the allowlist is set', async () => {
    process.env.ISOPULSE_PROBE_ALLOWLIST = '100.64.0.0/10';
    const result = await validateTargetUrl('http://other.example.com/');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('not in ISOPULSE_PROBE_ALLOWLIST');
  });

  it('rejects an unlisted private target when the allowlist is set', async () => {
    process.env.ISOPULSE_PROBE_ALLOWLIST = '100.64.0.0/10';
    const result = await validateTargetUrl('http://internal.example.com/');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('not in ISOPULSE_PROBE_ALLOWLIST');
  });
});

describe('safeFetch redirect handling', () => {
  it('blocks a public/local URL that redirects to cloud metadata', async () => {
    server = createServer((request: IncomingMessage, response: ServerResponse) => {
      if (request.method === 'HEAD') {
        response.writeHead(405);
        response.end();
        return;
      }
      response.writeHead(302, {
        Location: 'http://169.254.169.254/latest/meta-data/',
      });
      response.end();
    });

    await new Promise<void>((resolve, reject) => {
      server?.once('error', reject);
      server?.listen(0, '127.0.0.1', () => resolve());
    });

    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Expected an ephemeral TCP address');
    }
    const target = `http://127.0.0.1:${address.port}/redirect`;

    await expect(safeFetch(target)).rejects.toThrow(/Blocked cloud metadata/i);
  });

  it('rejects metadata URLs before any request is made', async () => {
    await expect(safeFetch('http://169.254.169.254/latest/meta-data/')).rejects.toThrow(
      /Blocked cloud metadata/i,
    );
  });
});
