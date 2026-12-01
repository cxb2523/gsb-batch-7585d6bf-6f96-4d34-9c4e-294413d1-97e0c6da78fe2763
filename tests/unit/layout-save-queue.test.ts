import { describe, expect, it } from 'vitest';
import {
  LayoutSaveQueue,
  mergeLayoutPatches,
  type LayoutSaveStatus,
} from '../../src/core/cms/layout-save-queue';
import type { CmsState, LayoutPositionsPatch } from '../../src/core/cms/types';

function createState(): CmsState {
  return {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    categories: [],
    projects: [],
    topology: {
      groups: [
        { id: 'g1', label: 'G1', color: '#38BDF8', bounds: [0, 0, 10, 10] },
        { id: 'g2', label: 'G2', color: '#34D399', bounds: [10, 0, 10, 10] },
      ],
      nodes: [
        { id: 'n1', label: 'N1', type: 'server', groupId: 'g1', position: [1, 1] },
        { id: 'n2', label: 'N2', type: 'server', groupId: 'g1', position: [2, 2] },
        { id: 'n3', label: 'N3', type: 'server', groupId: 'g2', position: [11, 11] },
      ],
      edges: [],
    },
  };
}

function applyPatch(state: CmsState, patch: LayoutPositionsPatch): CmsState {
  const nodePositions = new Map((patch.nodes ?? []).map((entry) => [entry.id, entry.position]));
  const groupBounds = new Map((patch.groups ?? []).map((entry) => [entry.id, entry.bounds]));

  return {
    ...state,
    topology: {
      ...state.topology,
      nodes: state.topology.nodes.map((node) => {
        const position = nodePositions.get(node.id);
        return position === undefined ? node : { ...node, position };
      }),
      groups: state.topology.groups.map((group) => {
        const bounds = groupBounds.get(group.id);
        return bounds === undefined ? group : { ...group, bounds };
      }),
    },
  };
}

function nodePosition(state: CmsState, id: string): [number, number] {
  const node = state.topology.nodes.find((entry) => entry.id === id);
  if (node === undefined) throw new Error(`missing node ${id}`);
  return node.position;
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface Harness {
  queue: LayoutSaveQueue;
  state: () => CmsState;
  statuses: LayoutSaveStatus[];
  rollbacks: CmsState[];
  sends: Array<LayoutPositionsPatch>;
}

function createHarness(initial: CmsState = createState()): Harness {
  let state = initial;
  const statuses: LayoutSaveStatus[] = [];
  const rollbacks: CmsState[] = [];
  const sends: Array<LayoutPositionsPatch> = [];
  const response = deferred<CmsState>();

  const queue = new LayoutSaveQueue(
    {
      readState: () => state,
      writeState: (next) => {
        state = next;
      },
      applyPatch,
      send: (patch) => {
        sends.push(patch);
        return response.promise;
      },
      onStatus: (status) => statuses.push(status),
      onRollback: (next) => rollbacks.push(next),
    },
    initial,
  );

  return {
    queue,
    state: () => state,
    statuses,
    rollbacks,
    sends,
  };
}

describe('mergeLayoutPatches', () => {
  it('keeps untouched entries and lets the newer patch win per id', () => {
    const merged = mergeLayoutPatches(
      {
        nodes: [{ id: 'n1', position: [1, 1] }],
        groups: [{ id: 'g1', bounds: [0, 0, 5, 5] }],
      },
      {
        nodes: [
          { id: 'n1', position: [3, 3] },
          { id: 'n2', position: [4, 4] },
        ],
      },
    );

    expect(merged.nodes).toEqual([
      { id: 'n1', position: [3, 3] },
      { id: 'n2', position: [4, 4] },
    ]);
    expect(merged.groups).toEqual([{ id: 'g1', bounds: [0, 0, 5, 5] }]);
  });
});

describe('LayoutSaveQueue', () => {
  it('keeps a single request in flight and merges drags made while saving', async () => {
    const initial = createState();
    let state = initial;
    const statuses: LayoutSaveStatus[] = [];
    const sent: LayoutPositionsPatch[] = [];
    const pendingSaves: Array<ReturnType<typeof deferred<CmsState>>> = [];

    const queue = new LayoutSaveQueue(
      {
        readState: () => state,
        writeState: (next) => {
          state = next;
        },
        applyPatch,
        send: (patch) => {
          sent.push(patch);
          const response = deferred<CmsState>();
          pendingSaves.push(response);
          return response.promise;
        },
        onStatus: (status) => statuses.push(status),
      },
      initial,
    );

    queue.enqueue({ nodes: [{ id: 'n1', position: [5, 5] }] });
    queue.enqueue({ nodes: [{ id: 'n2', position: [6, 6] }] });
    queue.enqueue({ groups: [{ id: 'g1', bounds: [1, 1, 10, 10] }] });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ nodes: [{ id: 'n1', position: [5, 5] }] });

    pendingSaves[0].resolve(createState());

    await pendingSaves[0].promise;
    await Promise.resolve();
    await Promise.resolve();

    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({
      nodes: [{ id: 'n2', position: [6, 6] }],
      groups: [{ id: 'g1', bounds: [1, 1, 10, 10] }],
    });

    pendingSaves[1].resolve(createState());
    await pendingSaves[1].promise;
    await Promise.resolve();
    await Promise.resolve();

    expect(statuses.at(-1)).toBe('saved');
  });

  it('does not let a stale server payload overwrite newer pending geometry', async () => {
    const initial = createState();
    let state = initial;
    const statuses: LayoutSaveStatus[] = [];
    const pendingSaves: Array<ReturnType<typeof deferred<CmsState>>> = [];
    const sent: LayoutPositionsPatch[] = [];

    const queue = new LayoutSaveQueue(
      {
        readState: () => state,
        writeState: (next) => {
          state = next;
        },
        applyPatch,
        send: (patch) => {
          sent.push(patch);
          const response = deferred<CmsState>();
          pendingSaves.push(response);
          return response.promise;
        },
        onStatus: (status) => statuses.push(status),
      },
      initial,
    );

    queue.enqueue({ nodes: [{ id: 'n1', position: [5, 5] }] });
    queue.enqueue({ nodes: [{ id: 'n2', position: [9, 9] }] });

    // Server responds with the OLD n2 position, as if it only knew about n1.
    const staleServerState = applyPatch(createState(), {
      nodes: [{ id: 'n1', position: [5, 5] }],
    });
    pendingSaves[0].resolve(staleServerState);
    await pendingSaves[0].promise;
    await Promise.resolve();
    await Promise.resolve();

    // Local keeps the newer n2 drag; the stale server snapshot is not adopted.
    expect(nodePosition(state, 'n1')).toEqual([5, 5]);
    expect(nodePosition(state, 'n2')).toEqual([9, 9]);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ nodes: [{ id: 'n2', position: [9, 9] }] });
  });

  it('adopts the full server payload once no newer patch is pending', async () => {
    const initial = createState();
    let state = initial;
    const pendingSaves: Array<ReturnType<typeof deferred<CmsState>>> = [];
    let serverState = createState();

    const queue = new LayoutSaveQueue(
      {
        readState: () => state,
        writeState: (next) => {
          state = next;
        },
        applyPatch,
        send: () => {
          const response = deferred<CmsState>();
          pendingSaves.push(response);
          return response.promise;
        },
      },
      initial,
    );

    queue.enqueue({ nodes: [{ id: 'n1', position: [5, 5] }] });
    serverState = { ...serverState, version: 7, updatedAt: '2026-02-02T00:00:00.000Z' };
    pendingSaves[0].resolve(serverState);
    await pendingSaves[0].promise;
    await Promise.resolve();
    await Promise.resolve();

    expect(state).toBe(serverState);
    expect(state.version).toBe(7);
  });

  it('rolls back to the last confirmed layout when a save fails', async () => {
    const initial = createState();
    let state = initial;
    const rollbacks: CmsState[] = [];
    const statuses: LayoutSaveStatus[] = [];
    const pendingSaves: Array<ReturnType<typeof deferred<CmsState>>> = [];

    const queue = new LayoutSaveQueue(
      {
        readState: () => state,
        writeState: (next) => {
          state = next;
        },
        applyPatch,
        send: () => {
          const response = deferred<CmsState>();
          pendingSaves.push(response);
          return response.promise;
        },
        onStatus: (status) => statuses.push(status),
        onRollback: (next) => rollbacks.push(next),
      },
      initial,
    );

    queue.enqueue({
      nodes: [{ id: 'n1', position: [7, 7] }],
      groups: [{ id: 'g1', bounds: [2, 2, 10, 10] }],
    });
    expect(nodePosition(state, 'n1')).toEqual([7, 7]);

    pendingSaves[0].reject(new Error('500'));
    await pendingSaves[0].promise.catch(() => undefined);
    await Promise.resolve();
    await Promise.resolve();

    expect(nodePosition(state, 'n1')).toEqual([1, 1]);
    expect(state.topology.groups[0].bounds).toEqual([0, 0, 10, 10]);
    expect(rollbacks).toHaveLength(1);
    expect(statuses.at(-1)).toBe('error');
  });

  it('discards a response that arrives after invalidate()', async () => {
    const initial = createState();
    let state = initial;
    const statuses: LayoutSaveStatus[] = [];
    const rollbacks: CmsState[] = [];
    const writes: CmsState[] = [];
    const pendingSaves: Array<ReturnType<typeof deferred<CmsState>>> = [];

    const queue = new LayoutSaveQueue(
      {
        readState: () => state,
        writeState: (next) => {
          state = next;
          writes.push(next);
        },
        applyPatch,
        send: () => {
          const response = deferred<CmsState>();
          pendingSaves.push(response);
          return response.promise;
        },
        onStatus: (status) => statuses.push(status),
        onRollback: (next) => rollbacks.push(next),
      },
      initial,
    );

    queue.enqueue({ nodes: [{ id: 'n1', position: [4, 4] }] });
    const beforeInvalidate = statuses.length;
    const writesBefore = writes.length;

    queue.invalidate();
    pendingSaves[0].reject(new Error('late failure'));
    await pendingSaves[0].promise.catch(() => undefined);
    await Promise.resolve();
    await Promise.resolve();

    expect(statuses).toHaveLength(beforeInvalidate);
    expect(writes).toHaveLength(writesBefore);
    expect(rollbacks).toHaveLength(0);
    // The local state keeps the dragged geometry; no rollback happened.
    expect(nodePosition(state, 'n1')).toEqual([4, 4]);
  });

  it('rolls a failed save back to the pre-drag coordinates even when the live state was mutated in place', async () => {
    // Mirrors the engine: it mutates the same topology objects Vue holds, so a
    // rollback must not inherit those dragged values.
    const mutable = createState();
    const readState = (): CmsState => mutable;
    const pendingSaves: Array<ReturnType<typeof deferred<CmsState>>> = [];
    const rollbacks: CmsState[] = [];

    const queue = new LayoutSaveQueue(
      {
        readState,
        writeState: () => {},
        applyPatch: (state, patch) => {
          const next = applyPatch(state, patch);
          return next;
        },
        send: () => {
          const response = deferred<CmsState>();
          pendingSaves.push(response);
          return response.promise;
        },
        onRollback: (next) => rollbacks.push(next),
      },
      mutable,
    );

    // Simulate the engine mutating the live topology in place while dragging.
    mutable.topology.nodes[0].position = [7, 7];
    queue.enqueue({ nodes: [{ id: 'n1', position: [7, 7] }] });

    pendingSaves[0].reject(new Error('boom'));
    await pendingSaves[0].promise.catch(() => undefined);
    await Promise.resolve();
    await Promise.resolve();

    expect(rollbacks).toHaveLength(1);
    expect(nodePosition(rollbacks[0], 'n1')).toEqual([1, 1]);
  });

  it('rolls back to the last confirmed save after an intermediate success', async () => {
    const initial = createState();
    let state = initial;
    const pendingSaves: Array<ReturnType<typeof deferred<CmsState>>> = [];
    const rollbacks: CmsState[] = [];

    const queue = new LayoutSaveQueue(
      {
        readState: () => state,
        writeState: (next) => {
          state = next;
        },
        applyPatch,
        send: () => {
          const response = deferred<CmsState>();
          pendingSaves.push(response);
          return response.promise;
        },
        onRollback: (next) => rollbacks.push(next),
      },
      initial,
    );

    queue.enqueue({ nodes: [{ id: 'n1', position: [5, 5] }] });
    queue.enqueue({ nodes: [{ id: 'n1', position: [8, 8] }] });

    // First save succeeds -> server confirms [5,5].
    pendingSaves[0].resolve(applyPatch(createState(), { nodes: [{ id: 'n1', position: [5, 5] }] }));
    await pendingSaves[0].promise;
    await Promise.resolve();
    await Promise.resolve();

    // Second save fails -> roll back to [5,5], not the original [1,1].
    pendingSaves[1].reject(new Error('boom'));
    await pendingSaves[1].promise.catch(() => undefined);
    await Promise.resolve();
    await Promise.resolve();

    const lastRollback = rollbacks.at(-1);
    expect(lastRollback).toBeDefined();
    if (lastRollback === undefined) throw new Error('expected a rollback');
    expect(nodePosition(lastRollback, 'n1')).toEqual([5, 5]);
  });

  it('ignores enqueues after dispose()', async () => {
    const harness = createHarness();
    harness.queue.dispose();
    harness.queue.enqueue({ nodes: [{ id: 'n1', position: [8, 8] }] });

    expect(harness.sends).toHaveLength(0);
    expect(nodePosition(harness.state(), 'n1')).toEqual([1, 1]);
  });

  it('serializes two successful saves and merges duplicate ids with last-wins', async () => {
    const initial = createState();
    let state = initial;
    const pendingSaves: Array<ReturnType<typeof deferred<CmsState>>> = [];
    const sent: LayoutPositionsPatch[] = [];
    const queue = new LayoutSaveQueue(
      {
        readState: () => state,
        writeState: (next) => {
          state = next;
        },
        applyPatch,
        send: (patch) => {
          sent.push(patch);
          const response = deferred<CmsState>();
          pendingSaves.push(response);
          return response.promise;
        },
      },
      initial,
    );

    queue.enqueue({ nodes: [{ id: 'n1', position: [2, 2] }] });
    queue.enqueue({ nodes: [{ id: 'n1', position: [3, 3] }] });
    queue.enqueue({ nodes: [{ id: 'n1', position: [4, 4] }] });

    expect(sent).toHaveLength(1);
    pendingSaves[0].resolve(applyPatch(state, {}));
    await pendingSaves[0].promise;
    await Promise.resolve();
    await Promise.resolve();

    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ nodes: [{ id: 'n1', position: [4, 4] }] });
    expect(nodePosition(state, 'n1')).toEqual([4, 4]);

    pendingSaves[1].resolve(state);
    await pendingSaves[1].promise;
    await Promise.resolve();
    await Promise.resolve();

    expect(sent).toHaveLength(2);
    expect(nodePosition(state, 'n1')).toEqual([4, 4]);
  });
});
