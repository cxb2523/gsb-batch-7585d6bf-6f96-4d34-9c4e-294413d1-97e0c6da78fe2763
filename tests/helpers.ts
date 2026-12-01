// Tiny zero-dependency assertion helpers for the local verification scripts.
let passed = 0;
let failed = 0;
const failures: string[] = [];

export function assert(condition: unknown, message: string): asserts condition {
  if (condition) {
    passed++;
  } else {
    failed++;
    failures.push(message);
    console.error(`  ✗ ${message}`);
  }
}

export function assertEqual<T>(actual: T, expected: T, message: string) {
  assert(actual === expected, `${message} (expected ${String(expected)}, got ${String(actual)})`);
}

export function summary() {
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.error('Failures:\n - ' + failures.join('\n - '));
    process.exitCode = 1;
  }
}

/** A minimal DOM element supporting just what TextModel.changeHtmlTextTheme uses. */
export function createFakeParentDiv(initialColor: string) {
  const input = {
    className: 'text-input',
    style: { color: initialColor },
  } as unknown as HTMLElement;

  return {
    children: [input],
    input,
  } as unknown as HTMLElement & { input: HTMLElement };
}

/** A fake 2D context recording the fill colors it is asked to paint. */
export function createFakeCanvasContext() {
  const fills: string[] = [];
  const calls: Array<{ method: string; args: unknown[] }> = [];
  return {
    fills,
    calls,
    fillStyle: '',
    fillRect(...args: number[]) {
      fills.push(this.fillStyle);
      calls.push({ method: 'fillRect', args });
    },
    drawImage(...args: unknown[]) {
      calls.push({ method: 'drawImage', args });
    },
  } as unknown as CanvasRenderingContext2D & {
    fills: string[];
    calls: Array<{ method: string; args: unknown[] }>;
  };
}
