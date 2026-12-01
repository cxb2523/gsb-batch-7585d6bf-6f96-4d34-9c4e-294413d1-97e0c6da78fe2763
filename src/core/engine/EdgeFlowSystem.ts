import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { TelemetryReadView, TopologySchema } from '../telemetry/types';
import {
  classifyEdgeLayer,
  EDGE_ERROR_THRESHOLDS,
  ENGINE_THEMES,
  ISO_LAYOUT,
  type EdgeLayer,
  type EnginePalette,
  type NodeLayout,
} from './types';

const EDGE_WIDTH_PX = 1.8;
const MAX_PACKETS_PER_EDGE = 9;
const HEARTBEAT_PACKET_SPEED = 0.45;
const PACKET_GAP_Y = 0.05;
const CORNER_CHAMFER = 0.16;
const LANE_OFFSET = 0.18;
const GOLDEN_RATIO_FRACTION = 0.6180339887498949;

const UP = new THREE.Vector3(0, 1, 0);

interface RouteSegment {
  readonly start: THREE.Vector3;
  readonly dir: THREE.Vector3;
  readonly length: number;
  readonly offset: number;
}

interface Route {
  readonly points: THREE.Vector3[];
  readonly segments: RouteSegment[];
  readonly length: number;
}

interface EdgeVisual {
  readonly id: string;
  readonly fromId: string;
  readonly toId: string;
  readonly layer: EdgeLayer;
  readonly lane: number;
  readonly material: LineMaterial;
  readonly line: Line2;
  readonly hitMeshes: THREE.Mesh[];
  route: Route;
  visible: boolean;
  phase: number;
  rps: number;
  errorRate: number;
  colorHex: number;
  opacity: number;
  linewidth: number;
}

/**
 * Removes duplicate points and collinear intermediate points so a straight
 * link stays a single segment instead of a fake elbow.
 */
function simplifyRoute(points: THREE.Vector3[]): THREE.Vector3[] {
  const clean: THREE.Vector3[] = [];
  for (const point of points) {
    const last = clean[clean.length - 1];
    if (last && last.distanceToSquared(point) < 1e-8) continue;
    clean.push(point);
  }

  if (clean.length <= 2) return clean;

  const result: THREE.Vector3[] = [clean[0]];
  for (let i = 1; i < clean.length - 1; i += 1) {
    const a = result[result.length - 1];
    const b = clean[i];
    const c = clean[i + 1];
    const ab = b.clone().sub(a);
    const bc = c.clone().sub(b);
    const cross = ab.x * bc.z - ab.z * bc.x;
    const dot = ab.x * bc.x + ab.z * bc.z;
    if (Math.abs(cross) < 1e-6 && dot > 0) continue;
    result.push(b);
  }
  result.push(clean[clean.length - 1]);
  return result;
}

/** Inserts short 45-degree chamfers at right-angle corners. */
function chamferRoute(points: THREE.Vector3[]): THREE.Vector3[] {
  if (points.length <= 2) return points;

  const result: THREE.Vector3[] = [points[0]];
  for (let i = 1; i < points.length - 1; i += 1) {
    const previous = points[i - 1];
    const corner = points[i];
    const next = points[i + 1];

    const incoming = corner.clone().sub(previous);
    const outgoing = next.clone().sub(corner);
    const incomingLength = incoming.length();
    const outgoingLength = outgoing.length();

    if (incomingLength < 1e-5 || outgoingLength < 1e-5) {
      result.push(corner);
      continue;
    }

    const amount = Math.min(CORNER_CHAMFER, incomingLength * 0.35, outgoingLength * 0.35);

    result.push(corner.clone().addScaledVector(incoming, -amount / incomingLength));
    result.push(corner.clone().addScaledVector(outgoing, amount / outgoingLength));
  }
  result.push(points[points.length - 1]);
  return result;
}

function buildSegments(points: THREE.Vector3[]): Route {
  const segments: RouteSegment[] = [];
  let total = 0;

  for (let i = 0; i < points.length - 1; i += 1) {
    const start = points[i].clone();
    const direction = points[i + 1].clone().sub(start);
    const length = direction.length();
    if (length < 1e-5) continue;

    direction.multiplyScalar(1 / length);
    segments.push({ start, dir: direction, length, offset: total });
    total += length;
  }

  return { points, segments, length: total };
}

/**
 * Computes shared PCB-style bus trunk X coordinates for edges that fan out from
 * the same source into a group or fan in from a group into the same target.
 */
function computeBusTrunks(
  edges: Array<{ id: string; from: string; to: string }>,
  layouts: Map<string, NodeLayout>,
  groupByNodeId: Map<string, string>,
): Map<string, number> {
  const trunks = new Map<string, number>();

  // Group fan-out bundles: (fromId -> targetGroupId)
  const fanOut = new Map<string, Array<{ id: string; from: NodeLayout; to: NodeLayout }>>();
  // Group fan-in bundles: (sourceGroupId -> toId)
  const fanIn = new Map<string, Array<{ id: string; from: NodeLayout; to: NodeLayout }>>();

  for (const edge of edges) {
    const from = layouts.get(edge.from);
    const to = layouts.get(edge.to);
    if (!from || !to) continue;

    const toGroup = groupByNodeId.get(edge.to) || '__ungrouped__';
    const fromGroup = groupByNodeId.get(edge.from) || '__ungrouped__';

    const outKey = `${edge.from}=>${toGroup}`;
    const outList = fanOut.get(outKey) ?? [];
    outList.push({ id: edge.id, from, to });
    fanOut.set(outKey, outList);

    const inKey = `${fromGroup}=>${edge.to}`;
    const inList = fanIn.get(inKey) ?? [];
    inList.push({ id: edge.id, from, to });
    fanIn.set(inKey, inList);
  }

  for (const bundle of fanOut.values()) {
    if (bundle.length < 2) continue;
    const from = bundle[0].from;
    const avgDx = bundle.reduce((sum, item) => sum + (item.to.x - from.x), 0) / bundle.length;
    if (Math.abs(avgDx) < 1.5) continue;
    const sign = Math.sign(avgDx);
    const nearestEdgeX =
      sign > 0
        ? Math.min(...bundle.map((item) => item.to.x - item.to.width / 2))
        : Math.max(...bundle.map((item) => item.to.x + item.to.width / 2));
    const startEdgeX = from.x + (from.width / 2) * sign;
    const trunkX = startEdgeX + (nearestEdgeX - startEdgeX) * 0.62;
    for (const item of bundle) trunks.set(item.id, trunkX);
  }

  for (const bundle of fanIn.values()) {
    if (bundle.length < 2) continue;
    const to = bundle[0].to;
    const avgDx = bundle.reduce((sum, item) => sum + (to.x - item.from.x), 0) / bundle.length;
    if (Math.abs(avgDx) < 1.5) continue;
    const sign = Math.sign(avgDx);
    const nearestSourceX =
      sign > 0
        ? Math.max(...bundle.map((item) => item.from.x + item.from.width / 2))
        : Math.min(...bundle.map((item) => item.from.x - item.from.width / 2));
    const endEdgeX = to.x - (to.width / 2) * sign;
    const trunkX = nearestSourceX + (endEdgeX - nearestSourceX) * 0.52;
    for (const item of bundle) {
      if (!trunks.has(item.id)) trunks.set(item.id, trunkX);
    }
  }

  return trunks;
}

/**
 * Builds a strict 90-degree orthogonal path on the X/Z plane (with optional
 * 45-degree chamfers and shared PCB bus trunks) from one node footprint to another.
 */
function buildRoute(
  from: NodeLayout,
  to: NodeLayout,
  lane: number,
  layer: EdgeLayer,
  trunkX?: number,
): Route {
  const y =
    layer === 'storage'
      ? ISO_LAYOUT.edgeHeight - 0.035
      : layer === 'database'
        ? ISO_LAYOUT.edgeHeight - 0.015
        : ISO_LAYOUT.edgeHeight;
  const start = new THREE.Vector3(from.x, y, from.z);
  const end = new THREE.Vector3(to.x, y, to.z);

  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const points: THREE.Vector3[] = [];

  if (trunkX !== undefined && Math.abs(dx) > 1e-4) {
    const sign = Math.sign(dx);
    start.x += (from.width / 2) * sign;
    end.x -= (to.width / 2) * sign;
    points.push(
      start,
      new THREE.Vector3(trunkX, y, start.z),
      new THREE.Vector3(trunkX, y, end.z),
      end,
    );
  } else if (Math.abs(dx) >= Math.abs(dz) && Math.abs(dx) > 1e-4) {
    const sign = Math.sign(dx);
    start.x += (from.width / 2) * sign;
    end.x -= (to.width / 2) * sign;

    const midX = (start.x + end.x) / 2 + lane;
    points.push(start, new THREE.Vector3(midX, y, start.z), new THREE.Vector3(midX, y, end.z), end);
  } else if (Math.abs(dz) > 1e-4) {
    const sign = Math.sign(dz);
    start.z += (from.depth / 2) * sign;
    end.z -= (to.depth / 2) * sign;

    const midZ = (start.z + end.z) / 2 + lane;
    points.push(start, new THREE.Vector3(start.x, y, midZ), new THREE.Vector3(end.x, y, midZ), end);
  } else {
    points.push(start, end);
  }

  return buildSegments(chamferRoute(simplifyRoute(points)));
}

export class EdgeFlowSystem {
  readonly group: THREE.Group;

  private readonly scene: THREE.Scene;
  private readonly edges: EdgeVisual[] = [];
  private readonly groupByNodeId = new Map<string, string>();
  private readonly hitGeometry: THREE.BoxGeometry;
  private readonly hitMaterial: THREE.MeshBasicMaterial;
  private readonly packetMesh: THREE.InstancedMesh;
  private readonly packetCapacity: number;

  private hoveredIds = new Set<string>();
  private selectedId: string | null = null;
  private focusedNodeId: string | null = null;
  private visibleNodeIds: Set<string> | null = null;
  private visibleLayers: Set<EdgeLayer> = new Set(['traffic', 'database', 'storage']);

  private readonly matrix = new THREE.Matrix4();
  private readonly packetPosition = new THREE.Vector3();
  private readonly packetQuaternion = new THREE.Quaternion();
  private readonly packetScale = new THREE.Vector3(1, 1, 1);
  private readonly nominalColor = new THREE.Color(ENGINE_THEMES.dark.packetNominal);
  private readonly degradedColor = new THREE.Color(ENGINE_THEMES.dark.packetDegraded);
  private readonly criticalColor = new THREE.Color(ENGINE_THEMES.dark.packetCritical);
  private palette: EnginePalette = ENGINE_THEMES.dark;

  constructor(
    scene: THREE.Scene,
    topology: TopologySchema,
    layouts: Map<string, NodeLayout>,
    palette: EnginePalette = ENGINE_THEMES.dark,
  ) {
    this.scene = scene;
    this.palette = palette;
    this.nominalColor.setHex(palette.packetNominal);
    this.degradedColor.setHex(palette.packetDegraded);
    this.criticalColor.setHex(palette.packetCritical);
    this.group = new THREE.Group();
    this.group.name = 'edge-flow';
    scene.add(this.group);

    this.hitGeometry = new THREE.BoxGeometry(1, 1, 1);
    this.hitMaterial = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
      toneMapped: false,
    });

    const nodeById = new Map(topology.nodes.map((node) => [node.id, node]));
    for (const node of topology.nodes) {
      this.groupByNodeId.set(node.id, node.groupId);
    }
    const trunks = computeBusTrunks(topology.edges, layouts, this.groupByNodeId);

    topology.edges.forEach((edge, index) => {
      const from = layouts.get(edge.from);
      const to = layouts.get(edge.to);
      if (!from || !to) return;

      const layer = classifyEdgeLayer(nodeById.get(edge.from), nodeById.get(edge.to));
      const lane = index % 2 === 0 ? LANE_OFFSET : -LANE_OFFSET;
      const route = buildRoute(from, to, lane, layer, trunks.get(edge.id));
      if (route.length <= 0) return;

      const isDashed = layer === 'storage';
      const material = new LineMaterial({
        color: this.palette.edgeBase,
        resolution: new THREE.Vector2(1, 1),
        worldUnits: false,
        transparent: true,
        opacity: 0.55,
        dashed: isDashed,
        dashScale: 1,
        dashSize: 0.3,
        gapSize: 0.22,
      });
      material.uniforms.linewidth.value = EDGE_WIDTH_PX;
      material.toneMapped = false;

      const line = new Line2(this.createLineGeometry(route), material);
      if (isDashed) line.computeLineDistances();
      line.name = `edge:${edge.id}`;
      this.group.add(line);

      const visual: EdgeVisual = {
        id: edge.id,
        fromId: edge.from,
        toId: edge.to,
        layer,
        lane,
        material,
        line,
        hitMeshes: [],
        route,
        visible: true,
        phase: 0,
        rps: 0,
        errorRate: 0,
        colorHex: -1,
        opacity: -1,
        linewidth: -1,
      };

      this.applyEdgeColor(visual);
      this.rebuildHitMeshes(visual);
      this.edges.push(visual);
    });

    this.packetCapacity = Math.max(128, this.edges.length * MAX_PACKETS_PER_EDGE);
    const packetGeometry = new THREE.BoxGeometry(0.06, 0.04, 0.24);
    const packetMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    });

    this.packetMesh = new THREE.InstancedMesh(packetGeometry, packetMaterial, this.packetCapacity);
    this.packetMesh.name = 'edge-packets';
    this.packetMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.packetMesh.frustumCulled = false;
    this.packetMesh.count = 0;

    // Allocate the instance color buffer once so setColorAt never re-creates it.
    for (let i = 0; i < this.packetCapacity; i += 1) {
      this.packetMesh.setColorAt(i, this.nominalColor);
    }
    this.packetMesh.instanceColor?.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.packetMesh);
  }

  setResolution(width: number, height: number): void {
    for (const edge of this.edges) {
      edge.material.resolution.set(width, height);
    }
  }

  /** Re-tints links and packets for the active engine palette. */
  setTheme(palette: EnginePalette): void {
    this.palette = palette;
    this.nominalColor.setHex(palette.packetNominal);
    this.degradedColor.setHex(palette.packetDegraded);
    this.criticalColor.setHex(palette.packetCritical);

    for (const edge of this.edges) {
      // Force a repaint even when the previous hex matches the new palette.
      edge.colorHex = -1;
      edge.material.color.setHex(palette.edgeBase);
      this.applyEdgeColor(edge);
    }

    if (this.packetMesh.instanceColor) {
      this.packetMesh.instanceColor.needsUpdate = true;
    }
  }

  getHitMeshes(): THREE.Object3D[] {
    const meshes: THREE.Object3D[] = [];
    for (const edge of this.edges) {
      if (!edge.visible) continue;
      for (const hit of edge.hitMeshes) {
        if (hit.visible) meshes.push(hit);
      }
    }
    return meshes;
  }

  /**
   * Hides links whose endpoints are not both part of the visible node set.
   * `null` restores every link.
   */
  setVisibleNodes(visibleNodeIds: Set<string> | null): void {
    this.visibleNodeIds = visibleNodeIds === null ? null : new Set(visibleNodeIds);
    for (const edge of this.edges) this.applyVisibility(edge);
  }

  /** Toggles visibility of Traffic / Database / Storage edge layers. */
  setVisibleLayers(layers: Set<EdgeLayer>): void {
    this.visibleLayers = new Set(layers);
    for (const edge of this.edges) this.applyVisibility(edge);
  }

  /** Highlights links connected to the hovered/selected node and dims all others. */
  setFocusedNode(nodeId: string | null): void {
    if (this.focusedNodeId === nodeId) return;
    this.focusedNodeId = nodeId;
    this.applyColors();
  }

  /** Rebuilds every orthogonal route after nodes or groups have moved. */
  rebuildRoutes(layouts: Map<string, NodeLayout>): void {
    const trunks = computeBusTrunks(
      this.edges.map((e) => ({ id: e.id, from: e.fromId, to: e.toId })),
      layouts,
      this.groupByNodeId,
    );

    for (const edge of this.edges) {
      const from = layouts.get(edge.fromId);
      const to = layouts.get(edge.toId);

      if (!from || !to) {
        edge.route = { points: [], segments: [], length: 0 };
        edge.line.visible = false;
        for (const hit of edge.hitMeshes) hit.visible = false;
        continue;
      }

      const route = buildRoute(from, to, edge.lane, edge.layer, trunks.get(edge.id));
      edge.route = route;

      const nextGeometry = this.createLineGeometry(route);
      edge.line.geometry.dispose();
      edge.line.geometry = nextGeometry;
      if (edge.layer === 'storage') edge.line.computeLineDistances();

      this.rebuildHitMeshes(edge);
      this.applyVisibility(edge);

      if (edge.route.length > 0) edge.phase %= edge.route.length;
    }
  }

  setHoveredEdges(edgeIds: Set<string>): void {
    if (
      edgeIds.size === this.hoveredIds.size &&
      Array.from(edgeIds).every((id) => this.hoveredIds.has(id))
    ) {
      return;
    }
    this.hoveredIds = new Set(edgeIds);
    this.applyColors();
  }

  setSelected(edgeId: string | null): void {
    if (this.selectedId === edgeId) return;
    this.selectedId = edgeId;
    this.applyColors();
  }

  /**
   * Synchronously reads telemetry (no Vue reactivity), tints links and moves
   * every data packet through a single InstancedMesh.
   */
  update(telemetry: TelemetryReadView, deltaSeconds: number): void {
    let instanceIndex = 0;
    const delta = THREE.MathUtils.clamp(deltaSeconds, 0, 0.1);

    for (const edge of this.edges) {
      if (!edge.visible) continue;

      const state = telemetry.getEdgeState(edge.id);
      const rps = Math.max(0, state?.rps?.value ?? 0);
      const errorRate = THREE.MathUtils.clamp(state?.errorRate?.value ?? 0, 0, 1);
      const origin = state?.rps?.origin ?? state?.errorRate?.origin ?? null;

      edge.rps = rps;
      edge.errorRate = errorRate;
      this.applyEdgeColor(edge);

      // When a node or edge is focused, keep packets only on the highlighted links
      if (this.hasActiveFocus() && !this.isEdgeHighlighted(edge)) continue;
      if (edge.route.length <= 0) continue;

      // A heartbeat-only edge has no measured traffic: keep one slow, subtle
      // pulse so healthy links feel alive without impersonating real traffic.
      const heartbeatOnly = rps === 0 && origin === 'heartbeat';
      if (rps <= 0 && !heartbeatOnly) continue;

      const packetCount = heartbeatOnly
        ? 1
        : Math.min(MAX_PACKETS_PER_EDGE, Math.max(1, Math.round(1 + Math.log10(1 + rps) * 3)));
      const speed = heartbeatOnly
        ? HEARTBEAT_PACKET_SPEED
        : Math.min(4.2, 0.9 + Math.log2(1 + rps) * 0.38);
      edge.phase = (edge.phase + speed * delta) % edge.route.length;

      const spacing = edge.route.length / packetCount;
      for (let i = 0; i < packetCount; i += 1) {
        if (instanceIndex >= this.packetCapacity) break;

        const distance = (edge.phase + i * spacing) % edge.route.length;
        if (!this.sampleRoute(edge.route, distance)) continue;

        this.matrix.compose(this.packetPosition, this.packetQuaternion, this.packetScale);
        this.packetMesh.setMatrixAt(instanceIndex, this.matrix);

        const isError = errorRate > 0 && (i * GOLDEN_RATIO_FRACTION) % 1 < errorRate;
        const color = isError
          ? errorRate >= EDGE_ERROR_THRESHOLDS.critical
            ? this.criticalColor
            : this.degradedColor
          : this.nominalColor;
        this.packetMesh.setColorAt(instanceIndex, color);

        instanceIndex += 1;
      }
    }

    this.packetMesh.count = instanceIndex;
    this.packetMesh.instanceMatrix.needsUpdate = true;
    if (this.packetMesh.instanceColor) {
      this.packetMesh.instanceColor.needsUpdate = true;
    }
  }

  dispose(): void {
    this.group.traverse((object) => {
      if ('geometry' in object && object.geometry instanceof THREE.BufferGeometry) {
        object.geometry.dispose();
      }
      if ('material' in object && object.material) {
        const material = object.material;
        const materials = Array.isArray(material) ? material : [material];
        for (const item of materials) {
          if (item instanceof THREE.Material) item.dispose();
        }
      }
    });

    this.scene.remove(this.group);
    this.hitGeometry.dispose();
    this.hitMaterial.dispose();
    this.edges.length = 0;
  }

  private createLineGeometry(route: Route): LineGeometry {
    const geometry = new LineGeometry();
    const positions: number[] = [];
    for (const point of route.points) {
      positions.push(point.x, point.y, point.z);
    }
    geometry.setPositions(positions);
    return geometry;
  }

  private rebuildHitMeshes(edge: EdgeVisual): void {
    for (const hit of edge.hitMeshes) this.group.remove(hit);
    edge.hitMeshes.length = 0;

    // Invisible, slightly thicker pick volumes along the path keep edge
    // hit-testing reliable regardless of line width.
    for (const segment of edge.route.segments) {
      const hit = new THREE.Mesh(this.hitGeometry, this.hitMaterial);
      hit.position.copy(segment.start).addScaledVector(segment.dir, segment.length / 2);
      hit.position.y += 0.01;
      hit.rotation.y = Math.atan2(segment.dir.x, segment.dir.z);
      hit.scale.set(0.34, 0.34, segment.length + 0.08);
      hit.userData.edgeId = edge.id;
      hit.visible = edge.visible;
      this.group.add(hit);
      edge.hitMeshes.push(hit);
    }
  }

  private applyVisibility(edge: EdgeVisual): void {
    const layerVisible = this.visibleLayers.has(edge.layer);
    const nodesVisible =
      this.visibleNodeIds === null ||
      (this.visibleNodeIds.has(edge.fromId) && this.visibleNodeIds.has(edge.toId));
    const visible = layerVisible && nodesVisible;

    edge.visible = visible;
    edge.line.visible = visible;
    for (const hit of edge.hitMeshes) hit.visible = visible;
  }

  private sampleRoute(route: Route, distance: number): boolean {
    const segments = route.segments;
    if (segments.length === 0) return false;

    let normalized = distance % route.length;
    if (normalized < 0) normalized += route.length;

    let chosen = segments[segments.length - 1];
    for (const segment of segments) {
      if (normalized <= segment.offset + segment.length) {
        chosen = segment;
        break;
      }
    }

    const local = THREE.MathUtils.clamp(normalized - chosen.offset, 0, chosen.length);

    this.packetPosition.copy(chosen.start).addScaledVector(chosen.dir, local);
    this.packetPosition.y += PACKET_GAP_Y;
    this.packetQuaternion.setFromAxisAngle(UP, Math.atan2(chosen.dir.x, chosen.dir.z));
    return true;
  }

  private hasActiveFocus(): boolean {
    return this.focusedNodeId !== null || this.selectedId !== null || this.hoveredIds.size > 0;
  }

  private isEdgeHighlighted(edge: EdgeVisual): boolean {
    if (edge.id === this.selectedId || this.hoveredIds.has(edge.id)) return true;
    if (
      this.focusedNodeId !== null &&
      (edge.fromId === this.focusedNodeId || edge.toId === this.focusedNodeId)
    ) {
      return true;
    }
    return false;
  }

  private applyColors(): void {
    for (const edge of this.edges) this.applyEdgeColor(edge);
  }

  private applyEdgeColor(edge: EdgeVisual): void {
    const focused = this.hasActiveFocus();
    const highlighted = this.isEdgeHighlighted(edge);

    let hex: number = this.palette.edgeBase;
    if (edge.errorRate >= EDGE_ERROR_THRESHOLDS.critical) {
      hex = this.palette.edgeCritical;
    } else if (edge.errorRate >= EDGE_ERROR_THRESHOLDS.degraded) {
      hex = this.palette.edgeDegraded;
    } else if (highlighted) {
      hex = this.palette.edgeEmphasis;
    }

    let opacity: number;
    let linewidth: number;
    if (highlighted) {
      opacity = 1;
      linewidth = 2.4;
    } else if (focused) {
      opacity = 0.1;
      linewidth = 1.2;
    } else if (edge.layer === 'storage') {
      opacity = 0.28;
      linewidth = 1.4;
    } else if (edge.layer === 'database') {
      opacity = 0.44;
      linewidth = 1.65;
    } else {
      opacity = 0.6;
      linewidth = EDGE_WIDTH_PX;
    }

    if (hex !== edge.colorHex) {
      edge.colorHex = hex;
      edge.material.color.setHex(hex);
    }
    if (opacity !== edge.opacity) {
      edge.opacity = opacity;
      edge.material.opacity = opacity;
    }
    if (linewidth !== edge.linewidth) {
      edge.linewidth = linewidth;
      edge.material.uniforms.linewidth.value = linewidth;
    }
  }
}
