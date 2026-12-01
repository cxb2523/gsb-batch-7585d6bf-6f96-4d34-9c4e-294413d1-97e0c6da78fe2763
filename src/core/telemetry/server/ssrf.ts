import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const DEFAULT_TIMEOUT_MS = 3000;
const MAX_REDIRECTS = 2;

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'tcp:']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const BLOCKED_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
]);

export interface SsrfValidationResult {
  ok: boolean;
  url: URL | null;
  hostname: string;
  addresses: string[];
  error: string | null;
}

export type SafeFetchInit = RequestInit & { timeoutMs?: number };

function stripBrackets(hostname: string): string {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

function normalizeHostname(hostname: string): string {
  return stripBrackets(hostname).trim().toLowerCase().replace(/\.$/, '');
}

function parseIPv4(input: string): number[] | null {
  const parts = input.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets;
}

function ipv4ToUint32(ip: string): number | null {
  const octets = parseIPv4(ip);
  if (!octets) return null;
  const [a = 0, b = 0, c = 0, d = 0] = octets;
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

function expandIPv6(input: string): number[] | null {
  let ip = stripBrackets(input).trim().toLowerCase();
  const zoneIndex = ip.indexOf('%');
  if (zoneIndex >= 0) ip = ip.slice(0, zoneIndex);
  if (ip.length === 0) return null;

  let working = ip;
  const lastColon = working.lastIndexOf(':');
  const tailToken = lastColon >= 0 ? working.slice(lastColon + 1) : '';
  if (tailToken.includes('.')) {
    const v4 = parseIPv4(tailToken);
    if (!v4) return null;
    const [a = 0, b = 0, c = 0, d = 0] = v4;
    const high = (a * 256 + b).toString(16);
    const low = (c * 256 + d).toString(16);
    working = `${working.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const doubleColonIndex = working.indexOf('::');
  if (doubleColonIndex !== working.lastIndexOf('::')) return null;

  const hasDoubleColon = doubleColonIndex >= 0;
  const headPart = hasDoubleColon ? working.slice(0, doubleColonIndex) : working;
  const tailPart = hasDoubleColon ? working.slice(doubleColonIndex + 2) : '';

  const head = headPart.length === 0 ? [] : headPart.split(':');
  const tail = tailPart.length === 0 ? [] : tailPart.split(':');
  if (head.some((group) => group.length === 0) || tail.some((group) => group.length === 0)) {
    return null;
  }

  const missing = 8 - head.length - tail.length;
  if (hasDoubleColon ? missing < 0 : missing !== 0) return null;

  const tokens = [...head, ...Array.from({ length: missing }, () => '0'), ...tail];
  const groups: number[] = [];
  for (const token of tokens) {
    if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
    groups.push(Number.parseInt(token, 16));
  }
  return groups.length === 8 ? groups : null;
}

function ipv6ToBytes(groups: number[]): number[] {
  const bytes: number[] = [];
  for (const group of groups) {
    bytes.push((group >> 8) & 0xff, group & 0xff);
  }
  return bytes;
}

function mappedIpv4FromGroups(groups: number[]): string | null {
  if (groups.length !== 8) return null;
  for (let index = 0; index < 5; index += 1) {
    if ((groups[index] ?? 1) !== 0) return null;
  }
  if ((groups[5] ?? 1) !== 0xffff) return null;
  const high = groups[6] ?? 0;
  const low = groups[7] ?? 0;
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

function isEc2Metadata(groups: number[]): boolean {
  return (
    groups[0] === 0xfd00 &&
    groups[1] === 0x0ec2 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    groups[6] === 0 &&
    groups[7] === 0x0254
  );
}

/**
 * Cloud metadata and link-local targets are never allowed, even for homelab
 * deployments that intentionally probe private LAN and Tailscale addresses.
 */
function isAlwaysBlockedIp(ip: string): boolean {
  const version = isIP(ip);

  if (version === 4) {
    const octets = parseIPv4(ip);
    if (!octets) return false;
    const [a = 0, b = 0, c = 0, d = 0] = octets;
    if (a === 169 && b === 254) return true;
    // Alibaba Cloud metadata (100.100.100.200) and Oracle Cloud (192.0.0.192).
    if (a === 100 && b === 100 && c === 100 && d === 200) return true;
    return a === 192 && b === 0 && c === 0 && d === 192;
  }

  if (version === 6) {
    const groups = expandIPv6(ip);
    if (!groups) return false;

    const mapped = mappedIpv4FromGroups(groups);
    if (mapped !== null && isAlwaysBlockedIp(mapped)) return true;

    // fe80::/10 link-local
    if (((groups[0] ?? 0) & 0xffc0) === 0xfe80) return true;

    // 64:ff9b::/96 NAT64 well-known prefix: an IPv4 metadata target may be
    // encoded in the low 32 bits, so the whole translation prefix is blocked.
    const isNat64WellKnown =
      groups[0] === 0x0064 &&
      groups[1] === 0xff9b &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0;
    if (isNat64WellKnown) return true;

    // fd00:ec2::254 (AWS IMDSv6)
    return isEc2Metadata(groups);
  }

  return false;
}

function isPrivateIp(ip: string): boolean {
  const version = isIP(ip);

  if (version === 4) {
    const octets = parseIPv4(ip);
    if (!octets) return false;
    const [a = 0, b = 0] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    // Tailscale / CGNAT 100.64.0.0/10
    if (a === 100 && b >= 64 && b <= 127) return true;
    // Benchmarking 198.18.0.0/15
    return a === 198 && (b === 18 || b === 19);
  }

  if (version === 6) {
    const groups = expandIPv6(ip);
    if (!groups) return false;

    const mapped = mappedIpv4FromGroups(groups);
    if (mapped !== null) return isPrivateIp(mapped);

    const allZero = groups.every((group) => group === 0);
    if (allZero) return true;

    const loopback =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0 &&
      groups[6] === 0 &&
      groups[7] === 1;
    if (loopback) return true;

    // fc00::/7 unique-local
    return ((groups[0] ?? 0) & 0xfe00) === 0xfc00;
  }

  return false;
}

function matchesCidr(ip: string, cidr: string): boolean {
  const slash = cidr.indexOf('/');
  if (slash < 0) return false;

  const network = cidr.slice(0, slash);
  const bitsText = cidr.slice(slash + 1);
  if (!/^\d{1,3}$/.test(bitsText)) return false;

  const bits = Number(bitsText);
  const ipVersion = isIP(ip);
  if (ipVersion === 0 || ipVersion !== isIP(network)) return false;

  if (ipVersion === 4) {
    if (bits > 32) return false;
    const ipValue = ipv4ToUint32(ip);
    const networkValue = ipv4ToUint32(network);
    if (ipValue === null || networkValue === null) return false;
    if (bits === 0) return true;
    const mask = (0xffffffff << (32 - bits)) >>> 0;
    return (ipValue & mask) === (networkValue & mask);
  }

  if (bits > 128) return false;
  const ipGroups = expandIPv6(ip);
  const networkGroups = expandIPv6(network);
  if (!ipGroups || !networkGroups) return false;

  const ipBytes = ipv6ToBytes(ipGroups);
  const networkBytes = ipv6ToBytes(networkGroups);
  for (let bit = 0; bit < bits; bit += 1) {
    const byteIndex = Math.floor(bit / 8);
    const mask = 0x80 >> (bit % 8);
    if (((ipBytes[byteIndex] ?? 0) & mask) !== ((networkBytes[byteIndex] ?? 0) & mask)) {
      return false;
    }
  }
  return true;
}

function readAllowlist(): string[] | null {
  const raw = process.env.ISOPULSE_PROBE_ALLOWLIST;
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  const entries = raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  return entries.length > 0 ? entries : null;
}

function matchesAllowlistEntry(hostname: string, addresses: string[], entry: string): boolean {
  if (entry.startsWith('*.')) {
    const suffix = entry.slice(2);
    if (suffix.length === 0) return false;
    return hostname === suffix || hostname.endsWith(`.${suffix}`);
  }

  if (entry.includes('/')) {
    if (isIP(hostname) !== 0 && matchesCidr(hostname, entry)) return true;
    return addresses.some((address) => matchesCidr(address, entry));
  }

  if (hostname === entry || hostname.endsWith(`.${entry}`)) return true;
  if (hostname.startsWith(entry)) return true;
  return addresses.some((address) => address.toLowerCase().startsWith(entry));
}

function validateResolvedTarget(
  url: URL,
  hostname: string,
  addresses: string[],
): SsrfValidationResult {
  if (BLOCKED_HOSTNAMES.has(hostname)) {
    return {
      ok: false,
      url,
      hostname,
      addresses,
      error: `Blocked cloud metadata hostname: ${hostname}`,
    };
  }

  for (const address of addresses) {
    if (isAlwaysBlockedIp(address)) {
      return {
        ok: false,
        url,
        hostname,
        addresses,
        error: `Blocked cloud metadata / link-local address: ${address}`,
      };
    }
  }

  const allowPrivate = process.env.ISOPULSE_ALLOW_PRIVATE_PROBES !== 'false';
  if (!allowPrivate) {
    for (const address of addresses) {
      if (isPrivateIp(address)) {
        return {
          ok: false,
          url,
          hostname,
          addresses,
          error: `Private / loopback target blocked by ISOPULSE_ALLOW_PRIVATE_PROBES=false: ${address}`,
        };
      }
    }
  }

  const allowlist = readAllowlist();
  if (allowlist !== null) {
    const allowed = allowlist.some((entry) => matchesAllowlistEntry(hostname, addresses, entry));
    if (!allowed) {
      return {
        ok: false,
        url,
        hostname,
        addresses,
        error: `Target ${hostname} is not in ISOPULSE_PROBE_ALLOWLIST`,
      };
    }
  }

  return { ok: true, url, hostname, addresses, error: null };
}

/**
 * Validates an HTTP(S) or TCP probe target before any socket is opened.
 * DNS is resolved here so hostnames cannot bypass the IP-level metadata guard
 * through DNS rebinding at connect time (the caller connects to the same URL
 * immediately afterwards in one hop).
 */
export async function validateTargetUrl(rawUrl: string): Promise<SsrfValidationResult> {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return {
      ok: false,
      url: null,
      hostname: '',
      addresses: [],
      error: 'Invalid URL',
    };
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    return {
      ok: false,
      url,
      hostname: url.hostname,
      addresses: [],
      error: `Unsupported protocol: ${url.protocol}`,
    };
  }

  const hostname = normalizeHostname(url.hostname);
  if (hostname.length === 0) {
    return { ok: false, url, hostname, addresses: [], error: 'URL is missing a hostname' };
  }

  if (BLOCKED_HOSTNAMES.has(hostname)) {
    return {
      ok: false,
      url,
      hostname,
      addresses: [],
      error: `Blocked cloud metadata hostname: ${hostname}`,
    };
  }

  const literalVersion = isIP(hostname);
  if (literalVersion !== 0) {
    return validateResolvedTarget(url, hostname, [hostname]);
  }

  try {
    const records = await lookup(hostname, { all: true, verbatim: true });
    const addresses = records.map((record) => record.address);
    if (addresses.length === 0) {
      return {
        ok: false,
        url,
        hostname,
        addresses,
        error: `Unable to resolve ${hostname}`,
      };
    }
    return validateResolvedTarget(url, hostname, addresses);
  } catch {
    return {
      ok: false,
      url,
      hostname,
      addresses: [],
      error: `Unable to resolve ${hostname}`,
    };
  }
}

export async function assertSafeTargetUrl(rawUrl: string): Promise<URL> {
  const result = await validateTargetUrl(rawUrl);
  if (!result.ok || result.url === null) {
    throw new Error(result.error ?? 'Unsafe telemetry target');
  }
  return result.url;
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The body may already be consumed or locked; nothing else to dispose.
  }
}

function isRedirect(status: number): boolean {
  return REDIRECT_STATUSES.has(status);
}

/**
 * Fetch with SSRF validation on every hop, a strict 3s deadline and manual
 * redirect handling so a public URL cannot bounce the server into metadata.
 */
async function fetchWithRedirects(
  rawUrl: string,
  requestInit: RequestInit,
  timeoutMs: number,
  hop: number,
): Promise<Response> {
  const target = await assertSafeTargetUrl(rawUrl);

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  const externalSignal = requestInit.signal;
  const onExternalAbort = (): void => {
    controller.abort();
  };
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const response = await fetch(target, {
      ...requestInit,
      redirect: 'manual',
      signal: controller.signal,
    });

    if (!isRedirect(response.status) || hop >= MAX_REDIRECTS) {
      return response;
    }

    const location = response.headers.get('location');
    if (!location) return response;

    await discardBody(response);
    return await fetchWithRedirects(
      new URL(location, target).toString(),
      requestInit,
      timeoutMs,
      hop + 1,
    );
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function safeFetch(rawUrl: string, init: SafeFetchInit = {}): Promise<Response> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, ...requestInit } = init;
  return fetchWithRedirects(rawUrl, requestInit, timeoutMs, 0);
}

export { DEFAULT_TIMEOUT_MS };
