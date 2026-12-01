import type { TopologyGroup, TopologyNode } from '../telemetry/types';

/**
 * Spatial auto-layout helpers for MCP-driven CAD writes.
 *
 * Zones (`TopologyGroup.bounds`) are stored as `[minX, minZ, width, depth]`.
 * The placement helpers work with a centered `ZoneFrame` so that "place at the
 * right of the last zone" and "scan inside the zone" stay symmetric.
 */

export interface ZoneFrame {
  /** Center of the zone on the X axis. */
  x: number;
  /** Center of the zone on the Z axis. */
  z: number;
  width: number;
  depth: number;
}

export interface PlacedNode {
  x: number;
  z: number;
}

export interface PlacedNodeInZone extends PlacedNode {
  /** Zone with expanded bounds when the original perimeter was full. */
  updatedGroup: TopologyGroup;
}

const DEFAULT_ZONE_WIDTH = 8;
const DEFAULT_ZONE_DEPTH = 6;
const ZONE_SPACING = 2;
const EDGE_PADDING = 1.5;
const PLACEMENT_STEP = 2;
const MIN_NODE_DISTANCE = 1.8;
const MAX_ZONE_EXPANSIONS = 4;
const FREE_SEARCH_RINGS = 40;
const EPSILON = 1e-9;

/** Snaps a coordinate to the 0.5 CAD grid. */
export function snapToGrid(value: number): number {
  const snapped = Math.round(value * 2) / 2;
  // Normalize negative zero so persisted JSON never contains -0.
  return snapped === 0 ? 0 : snapped;
}

/** Converts the persisted bounds tuple into a centered frame. */
export function getZoneFrame(group: TopologyGroup): ZoneFrame {
  const [minX, minZ, width, depth] = group.bounds;
  return { x: minX + width / 2, z: minZ + depth / 2, width, depth };
}

/** Converts a centered frame back into the persisted bounds tuple. */
export function boundsFromFrame(frame: ZoneFrame): [number, number, number, number] {
  return [
    snapToGrid(frame.x - frame.width / 2),
    snapToGrid(frame.z - frame.depth / 2),
    snapToGrid(frame.width),
    snapToGrid(frame.depth),
  ];
}

function withFrame(group: TopologyGroup, frame: ZoneFrame): TopologyGroup {
  return { ...group, bounds: boundsFromFrame(frame) };
}

function isPointFree(x: number, z: number, nodes: TopologyNode[]): boolean {
  for (const node of nodes) {
    const dx = node.position[0] - x;
    const dz = node.position[1] - z;
    if (Math.hypot(dx, dz) < MIN_NODE_DISTANCE - EPSILON) return false;
  }
  return true;
}

/** Evenly spaced, grid-snapped candidate coordinates inside `[min, max]`. */
function slotPositions(min: number, max: number): number[] {
  const slots: number[] = [];
  if (max < min) return slots;

  const start = Math.ceil(min * 2) / 2;
  for (let value = start; value <= max + EPSILON; value += PLACEMENT_STEP) {
    slots.push(snapToGrid(value));
  }
  return slots;
}

function findSlotInFrame(nodes: TopologyNode[], frame: ZoneFrame): PlacedNode | null {
  const minX = frame.x - frame.width / 2 + EDGE_PADDING;
  const maxX = frame.x + frame.width / 2 - EDGE_PADDING;
  const minZ = frame.z - frame.depth / 2 + EDGE_PADDING;
  const maxZ = frame.z + frame.depth / 2 - EDGE_PADDING;

  const xs = slotPositions(minX, maxX);
  const zs = slotPositions(minZ, maxZ);

  const candidates: Array<{ x: number; z: number; distance: number }> = [];
  for (const x of xs) {
    for (const z of zs) {
      if (!isPointFree(x, z, nodes)) continue;
      candidates.push({
        x,
        z,
        distance: Math.hypot(x - frame.x, z - frame.z),
      });
    }
  }

  if (candidates.length === 0) return null;

  // Prefer the slot closest to the zone center, with a stable tie-break.
  candidates.sort(
    (left, right) => left.distance - right.distance || left.z - right.z || left.x - right.x,
  );
  const best = candidates[0];
  return { x: best.x, z: best.z };
}

function expandFrameToContain(frame: ZoneFrame, x: number, z: number): ZoneFrame {
  const halfWidth = Math.max(frame.width / 2, Math.abs(x - frame.x) + EDGE_PADDING);
  const halfDepth = Math.max(frame.depth / 2, Math.abs(z - frame.z) + EDGE_PADDING);
  return {
    x: frame.x,
    z: frame.z,
    width: snapToGrid(halfWidth * 2),
    depth: snapToGrid(halfDepth * 2),
  };
}

function centroidOf(nodes: TopologyNode[]): PlacedNode {
  let sumX = 0;
  let sumZ = 0;
  for (const node of nodes) {
    sumX += node.position[0];
    sumZ += node.position[1];
  }
  return { x: sumX / nodes.length, z: sumZ / nodes.length };
}

/**
 * Places a new zone to the right of every existing zone, leaving a two unit
 * gap between perimeters. Returns the centered frame consumed by
 * `boundsFromFrame`.
 */
export function placeZoneAuto(
  existingGroups: TopologyGroup[],
  width = DEFAULT_ZONE_WIDTH,
  depth = DEFAULT_ZONE_DEPTH,
): ZoneFrame {
  if (existingGroups.length === 0) {
    return { x: 0, z: 0, width, depth };
  }

  let rightEdge = Number.NEGATIVE_INFINITY;
  for (const group of existingGroups) {
    const [minX, , groupWidth] = group.bounds;
    rightEdge = Math.max(rightEdge, minX + groupWidth);
  }

  return {
    x: snapToGrid(rightEdge + ZONE_SPACING + width / 2),
    z: 0,
    width,
    depth,
  };
}

/**
 * Finds a collision-free slot inside a zone. When every interior slot is taken
 * the zone grows by two units per iteration (alternating width/depth) and the
 * grown group is returned so the caller can persist the new bounds.
 */
export function placeNodeInZoneAuto(nodes: TopologyNode[], group: TopologyGroup): PlacedNodeInZone {
  const original = getZoneFrame(group);
  let frame = original;

  for (let expansion = 0; expansion <= MAX_ZONE_EXPANSIONS; expansion += 1) {
    const slot = findSlotInFrame(nodes, frame);
    if (slot !== null) {
      return {
        x: slot.x,
        z: slot.z,
        updatedGroup: expansion === 0 ? group : withFrame(group, frame),
      };
    }

    frame =
      frame.width <= frame.depth
        ? { ...frame, width: frame.width + PLACEMENT_STEP }
        : { ...frame, depth: frame.depth + PLACEMENT_STEP };
  }

  // Density beyond the expansion budget: fall back to free space and grow the
  // zone around it so the persisted layout stays consistent.
  const free = placeNodeFreeAuto(nodes);
  return {
    x: free.x,
    z: free.z,
    updatedGroup: withFrame(group, expandFrameToContain(frame, free.x, free.z)),
  };
}

/**
 * Finds a collision-free coordinate around the existing nodes, spiralling
 * outward from their centroid on a 0.5-snapped grid.
 */
export function placeNodeFreeAuto(nodes: TopologyNode[]): PlacedNode {
  if (nodes.length === 0) {
    return { x: 0, z: 0 };
  }

  const center = centroidOf(nodes);

  for (let ring = 0; ring <= FREE_SEARCH_RINGS; ring += 1) {
    for (let offsetX = -ring; offsetX <= ring; offsetX += 1) {
      for (let offsetZ = -ring; offsetZ <= ring; offsetZ += 1) {
        if (Math.max(Math.abs(offsetX), Math.abs(offsetZ)) !== ring) continue;

        const x = snapToGrid(center.x + offsetX * PLACEMENT_STEP);
        const z = snapToGrid(center.z + offsetZ * PLACEMENT_STEP);
        if (isPointFree(x, z, nodes)) return { x, z };
      }
    }
  }

  const fallbackRing = FREE_SEARCH_RINGS + 1;
  return {
    x: snapToGrid(center.x + fallbackRing * PLACEMENT_STEP),
    z: snapToGrid(center.z),
  };
}
