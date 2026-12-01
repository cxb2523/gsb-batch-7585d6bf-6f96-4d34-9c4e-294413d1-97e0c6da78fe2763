import { describe, expect, it } from 'vitest';
import { snapshotLayout } from '../../src/core/cms/layout-save-queue';
import type { CmsState, LayoutPositionsPatch } from '../../src/core/cms/types';

function createState(): CmsState {
  return {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    categories: [],
    projects: [],
    topology: {
      groups: [{ id: 'g1', label: 'G1', color: '#38BDF8', bounds: [0, 0, 10, 10] }],
      nodes: [
        { id: 'n1', label: 'N1', type: 'server', groupId: 'g1', position: [1, 1] },
        { id: 'n2', label: 'N2', type: 'server', groupId: 'g1', position: [2, 2] },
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

describe('snapshotLayout', () => {
  it('copies node positions and group bounds into fresh tuples', () => {
    const state = createState();
    const snapshot = snapshotLayout(state);

    // Mutating the snapshot must not touch the source state, and vice versa.
    snapshot.nodes[0].position[0] = 99;
    snapshot.groups[0].bounds[2] = 99;

    expect(state.topology.nodes[0].position).toEqual([1, 1]);
    expect(state.topology.groups[0].bounds).toEqual([0, 0, 10, 10]);
  });

  it('restores exact pre-drag coordinates and group bounds when re-applied', () => {
    const original = createState();
    const rollback = snapshotLayout(original);

    // A drag mutates the live topology in place, exactly as the engine does.
    const dragged = createState();
    dragged.topology.nodes[0].position = [7, 7];
    dragged.topology.nodes[1].position = [8, 8];
    dragged.topology.groups[0].bounds = [3, 3, 20, 20];

    const restored = applyPatch(dragged, rollback);

    expect(restored.topology.nodes[0].position).toEqual([1, 1]);
    expect(restored.topology.nodes[1].position).toEqual([2, 2]);
    expect(restored.topology.groups[0].bounds).toEqual([0, 0, 10, 10]);
  });
});
