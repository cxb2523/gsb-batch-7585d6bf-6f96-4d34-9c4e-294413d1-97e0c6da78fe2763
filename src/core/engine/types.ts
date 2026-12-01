import type { NodeStatus, NodeType, SelectedEntity, TopologyNode } from '../telemetry/types';
import type { LayoutPositionsPatch } from '../cms/types';
import type { ResolvedTheme } from '../theme';

export type EdgeLayer = 'traffic' | 'database' | 'storage';

function isStorageNode(node: TopologyNode | undefined): boolean {
  if (!node) return false;
  if (node.type === 'storage') return true;
  if (node.categoryIds?.some((id) => /storage|blob/i.test(id))) return true;
  return /storage|blob/i.test(node.label);
}

function isDatabaseNode(node: TopologyNode | undefined): boolean {
  if (!node) return false;
  if (node.type === 'db' || node.type === 'cache') return true;
  return node.categoryIds?.some((id) => /base-de-datos|database|cache|\bdb\b/i.test(id)) ?? false;
}

/** Classifies a link into Traffic, Database or Storage for visual layering and filtering. */
export function classifyEdgeLayer(
  from: TopologyNode | undefined,
  to: TopologyNode | undefined,
): EdgeLayer {
  if (isStorageNode(from) || isStorageNode(to)) return 'storage';
  if (isDatabaseNode(from) || isDatabaseNode(to)) return 'database';
  return 'traffic';
}

/**
 * Public callbacks emitted by the pure Three.js engine.
 * The engine never imports Vue nor reads reactive state.
 */
export interface EngineCallbacks {
  onSelect?: (entity: SelectedEntity) => void;
  onHover?: (entity: SelectedEntity) => void;
  onLayoutChange?: (patch: LayoutPositionsPatch) => void;
}

/** Node status plus the absence of data. */
export type NodeVisualStatus = NodeStatus | 'unknown';

/** Minimal node footprint used by the edge router. */
export interface NodeLayout {
  x: number;
  z: number;
  width: number;
  depth: number;
}

/**
 * Design tokens from DESIGN.md. Kept as numeric hex so they can be fed
 * straight into Three.js colors without runtime string parsing.
 */
export const ENGINE_COLORS = {
  canvas: 0x0c0d0e,
  grid: 0x25282e,
  gridCross: 0x464c56,
  groupPlate: 0x15171a,
  groupBorder: 0x38bdf8,
  groupLabel: 0x565c66,

  nodeBody: 0x22252a,
  nodeAccent: 0x2a2e35,
  nodeDetail: 0x17191c,
  nodeEdge: 0x38bdf8,

  edgeBase: 0x2e3238,
  edgeEmphasis: 0x38bdf8,
  edgeDegraded: 0xe5a00d,
  edgeCritical: 0xe5484d,

  packetNominal: 0x38bdf8,
  packetHealthy: 0x34d399,
  packetDegraded: 0xe5a00d,
  packetCritical: 0xe5484d,

  selection: 0x38bdf8,
  selectionAlert: 0xff5500,

  ledHealthy: 0x34d399,
  ledDegraded: 0xe5a00d,
  ledDown: 0xe5484d,
  ledUnknown: 0x717882,
} as const;

/** Numeric color tokens consumed by every engine subsystem. */
export interface EnginePalette {
  isLight?: boolean;
  canvas: number;
  grid: number;
  gridCross: number;
  groupPlate: number;
  groupBorder: number;
  nodeBody: number;
  nodeAccent: number;
  nodeDetail: number;
  nodeEdge: number;
  nodeTypeEdgeColors?: Record<NodeType, number>;
  edgeBase: number;
  edgeEmphasis: number;
  edgeDegraded: number;
  edgeCritical: number;
  packetNominal: number;
  packetDegraded: number;
  packetCritical: number;
  selection: number;
  selectionAlert: number;
  ledHealthy: number;
  ledDegraded: number;
  ledDown: number;
  ledUnknown: number;
}

/**
 * Per-theme engine palettes. Dark keeps the original design tokens verbatim;
 * light keeps clean soft-neutral volumes with luminous soft-neon edges.
 */
export const ENGINE_THEMES: Record<ResolvedTheme, EnginePalette> = {
  dark: ENGINE_COLORS,
  light: {
    isLight: true,
    canvas: 0xf7f8fa,
    grid: 0xcbd5e1,
    gridCross: 0x64748b,
    groupPlate: 0xeef2f7,
    groupBorder: 0x38bdf8,

    nodeBody: 0xeef2f6,
    nodeAccent: 0xe2e8f0,
    nodeDetail: 0xcbd5e1,
    nodeEdge: 0x60a5fa,

    nodeTypeEdgeColors: {
      internet: 0xa78bfa,
      cdn: 0xfb923c,
      lb: 0x818cf8,
      frontend: 0x38bdf8,
      server: 0x60a5fa,
      db: 0x34d399,
      cache: 0xfb7185,
      storage: 0x22d3ee,
    },

    edgeBase: 0x94a3b8,
    edgeEmphasis: 0x0284c7,
    edgeDegraded: 0xf59e0b,
    edgeCritical: 0xf43f5e,

    packetNominal: 0x38bdf8,
    packetDegraded: 0xf59e0b,
    packetCritical: 0xf43f5e,

    selection: 0x0284c7,
    selectionAlert: 0xff5500,

    ledHealthy: 0x10b981,
    ledDegraded: 0xf59e0b,
    ledDown: 0xf43f5e,
    ledUnknown: 0x94a3b8,
  },
};

/** Safely parses a `#RRGGBB` string into a numeric color, or `null`. */
export function parseHexColor(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  return Number.parseInt(match[1], 16);
}

/** Semantic LED colors. Body color never changes. */
export const STATUS_COLORS: Record<NodeVisualStatus, number> = {
  healthy: ENGINE_COLORS.ledHealthy,
  degraded: ENGINE_COLORS.ledDegraded,
  down: ENGINE_COLORS.ledDown,
  unknown: ENGINE_COLORS.ledUnknown,
};

/** Edge tint thresholds, as specified by the design rules. */
export const EDGE_ERROR_THRESHOLDS = {
  degraded: 0.05,
  critical: 0.15,
} as const;

/** Shared world-space constants. */
export const ISO_LAYOUT = {
  platformHeight: 0.08,
  edgeHeight: 0.17,
  reticleHeight: 0.09,
} as const;

export const MATTE_MATERIAL = {
  roughness: 0.85,
  metalness: 0.08,
} as const;
