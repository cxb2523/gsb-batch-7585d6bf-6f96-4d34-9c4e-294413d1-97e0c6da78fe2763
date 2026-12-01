import { describe, expect, it } from 'vitest';
import { RenderRunManager } from './runs';

describe('RenderRunManager', () => {
  it('gives each run a unique, increasing id and tracks the running state', () => {
    const runs = new RenderRunManager();
    expect(runs.running).toBe(false);

    const first = runs.start();
    const second = runs.start();
    expect(second.id).toBeGreaterThan(first.id);
    expect(runs.running).toBe(true);
    expect(first.isCurrent()).toBe(false);
    expect(second.isCurrent()).toBe(true);

    runs.end(second);
    expect(runs.running).toBe(false);
  });

  it('aborts the in-flight run when a new one starts', () => {
    const runs = new RenderRunManager();
    const first = runs.start();
    expect(first.signal.aborted).toBe(false);

    const second = runs.start();
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    expect(first.isCurrent()).toBe(false);
    expect(second.isCurrent()).toBe(true);
  });

  it('abort() cancels the current run and frees the slot (sheet close / page unload)', () => {
    const runs = new RenderRunManager();
    const run = runs.start();
    runs.abort();
    expect(run.signal.aborted).toBe(true);
    expect(runs.running).toBe(false);
    // No active run: a later start gets a fresh signal and the slot again.
    const next = runs.start();
    expect(next.signal.aborted).toBe(false);
    expect(next.isCurrent()).toBe(true);
  });

  it("a stale run's end() cannot release a newer run's slot or re-enable buttons", () => {
    const runs = new RenderRunManager();
    const first = runs.start();
    const second = runs.start(); // supersedes `first`

    runs.end(first); // late cleanup of the canceled run
    expect(runs.running).toBe(true);
    expect(second.isCurrent()).toBe(true);

    runs.end(second);
    expect(runs.running).toBe(false);
  });
});
