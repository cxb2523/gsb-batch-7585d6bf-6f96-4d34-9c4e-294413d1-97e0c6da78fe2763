/**
 * Controllable-delay fetch double for chapter verification.
 *
 * Routes match by URL substring and can return either an immediate response,
 * a delayed response, or a {@link Deferred} whose resolution the test controls
 * (so request completion order can be forced, e.g. en last).
 */

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: Deferred<T>['resolve'];
  let reject!: Deferred<T>['reject'];
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export interface MockResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export function vttResponse(vtt: string, status = 200): MockResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => vtt,
  };
}

export function delayedResponse(vtt: string, delayMs: number, status = 200): Promise<MockResponse> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(vttResponse(vtt, status)), delayMs);
  });
}

type RouteOutcome = MockResponse | Promise<MockResponse> | Deferred<MockResponse>;
type RouteHandler = (url: string) => RouteOutcome;

interface Route {
  match: (url: string) => boolean;
  handle: RouteHandler;
}

/** Flush microtasks / timers enough for awaited async chains to settle. */
export async function flushAsync(ms = 5): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
  // A couple of extra microtask ticks for promise chains.
  await Promise.resolve();
  await Promise.resolve();
}

export class ControlledFetch {
  /** Every URL fetched, in call order. */
  readonly calls: string[] = [];
  private readonly countsByExactUrl = new Map<string, number>();
  private readonly routes: Route[] = [];

  /** Add a route matched by `urlIncludes`; handler returns the outcome. */
  route(urlIncludes: string, handler: RouteHandler): this {
    this.routes.push({ match: (url) => url.includes(urlIncludes), handle: handler });
    return this;
  }

  /** Route that returns a fixed VTT immediately. */
  vttRoute(urlIncludes: string, vtt: string): this {
    return this.route(urlIncludes, () => vttResponse(vtt));
  }

  /** Route whose response is gated behind a deferred the test resolves. */
  gate(urlIncludes: string): Deferred<MockResponse> {
    const gate = deferred<MockResponse>();
    this.routes.push({ match: (url) => url.includes(urlIncludes), handle: () => gate });
    return gate;
  }

  /** The fetch implementation (signature-compatible with the platform fetch). */
  fetch = async (url: string): Promise<MockResponse> => {
    this.calls.push(url);
    this.countsByExactUrl.set(url, (this.countsByExactUrl.get(url) ?? 0) + 1);

    const route = this.routes.find((r) => r.match(url));
    if (!route) {
      return vttResponse('', 404);
    }
    const outcome = route.handle(url);
    if (isDeferred(outcome)) {
      return outcome.promise;
    }
    return outcome;
  };

  /** Number of fetches whose URL contains `substr`. */
  countMatching(substr: string): number {
    let total = 0;
    this.countsByExactUrl.forEach((count, url) => {
      if (url.includes(substr)) total += count;
    });
    return total;
  }

  exactCount(url: string): number {
    return this.countsByExactUrl.get(url) ?? 0;
  }

  /** Install this double as the global fetch used by production code. */
  installGlobal(): this {
    (globalThis as { fetch: unknown }).fetch = this.fetch;
    return this;
  }
}

function isDeferred<T>(value: RouteOutcome): value is Deferred<T> {
  return typeof value === 'object' && value !== null && 'promise' in value && 'resolve' in value;
}
