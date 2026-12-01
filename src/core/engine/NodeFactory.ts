import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { NodeType, TopologyNode } from '../telemetry/types';
import {
  ENGINE_THEMES,
  MATTE_MATERIAL,
  parseHexColor,
  type EnginePalette,
  type NodeVisualStatus,
} from './types';

export interface NodeVisual {
  readonly id: string;
  readonly type: NodeType;
  readonly group: THREE.Group;
  readonly labelObject: CSS2DObject;
  readonly labelElement: HTMLDivElement;
  readonly pickMeshes: THREE.Mesh[];
  readonly footprint: { readonly width: number; readonly depth: number };
  readonly height: number;
  setStatus(status: NodeVisualStatus): void;
  setEmphasis(hovered: boolean, selected: boolean): void;
  setTheme(palette: EnginePalette): void;
  setResolution(width: number, height: number): void;
}

export interface SelectionReticle {
  readonly group: THREE.Group;
  readonly material: THREE.LineBasicMaterial;
}

const EDGE_THRESHOLD = 30;

function matte(color: number): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: MATTE_MATERIAL.roughness,
    metalness: MATTE_MATERIAL.metalness,
  });
}

/**
 * Softens/brightens a custom node color into a clean luminous edge outline
 * (soft neon, never overpowering) while keeping the node body neutral.
 */
function resolveEdgeColor(
  type: NodeType,
  customHex: number | null,
  palette: EnginePalette,
): number {
  if (customHex !== null) {
    if (!palette.isLight) return customHex;
    const color = new THREE.Color(customHex);
    const hsl = { h: 0, s: 0, l: 0 };
    color.getHSL(hsl);
    if (hsl.s > 0.08 && hsl.l < 0.52) {
      color.setHSL(hsl.h, Math.min(0.88, Math.max(hsl.s * 1.45, 0.65)), 0.58);
      return color.getHex();
    }
    return customHex;
  }
  return palette.nodeTypeEdgeColors?.[type] ?? palette.nodeEdge;
}

function statusColor(palette: EnginePalette, status: NodeVisualStatus): number {
  switch (status) {
    case 'healthy':
      return palette.ledHealthy;
    case 'degraded':
      return palette.ledDegraded;
    case 'down':
      return palette.ledDown;
    default:
      return palette.ledUnknown;
  }
}

export function createNode(
  node: TopologyNode,
  palette: EnginePalette = ENGINE_THEMES.dark,
): NodeVisual {
  const group = new THREE.Group();
  group.name = `node:${node.id}`;
  group.userData.nodeId = node.id;

  const pickMeshes: THREE.Mesh[] = [];

  const customColorHex = parseHexColor(node.color);
  let currentPalette = palette;

  const bodyMaterial = matte(palette.nodeBody);
  const accentMaterial = matte(palette.nodeAccent);
  const detailMaterial = matte(palette.nodeDetail);

  const edgeMaterial = new LineMaterial({
    color: resolveEdgeColor(node.type, customColorHex, palette),
    resolution: new THREE.Vector2(1, 1),
    worldUnits: false,
    transparent: true,
    opacity: palette.isLight ? 0.88 : 0.8,
  });
  edgeMaterial.uniforms.linewidth.value = 1.85;
  edgeMaterial.toneMapped = false;

  const ledMaterial = new THREE.MeshBasicMaterial({
    color: statusColor(palette, 'unknown'),
    toneMapped: false,
  });

  const addVolume = (
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    withEdges = true,
    edgeThreshold = EDGE_THRESHOLD,
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.userData.nodeId = node.id;
    group.add(mesh);
    pickMeshes.push(mesh);

    if (withEdges) {
      const edgesGeom = new THREE.EdgesGeometry(geometry, edgeThreshold);
      const lineSegGeom = new LineSegmentsGeometry().fromEdgesGeometry(edgesGeom);
      edgesGeom.dispose();
      const outline = new LineSegments2(lineSegGeom, edgeMaterial);
      outline.renderOrder = 2;
      mesh.add(outline);
    }
    return mesh;
  };

  const box = (
    width: number,
    height: number,
    depth: number,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    withEdges = true,
  ): THREE.Mesh =>
    addVolume(new THREE.BoxGeometry(width, height, depth), material, x, y, z, withEdges);

  const disc = (radius: number, height: number, material: THREE.Material, y: number): THREE.Mesh =>
    addVolume(new THREE.CylinderGeometry(radius, radius, height, 20), material, 0, y, 0);

  let footprintWidth = 1;
  let footprintDepth = 1;
  let height = 0.5;
  let ledWidth = 0.2;
  let ledTopY = height;
  let ledX = 0;
  let ledZ = 0;

  switch (node.type) {
    case 'internet': {
      // Geodesic CAD globe seated over a slim circular pedestal with an equatorial ring.
      addVolume(new THREE.CylinderGeometry(0.44, 0.5, 0.08, 16), accentMaterial, 0, 0.04, 0);
      addVolume(new THREE.IcosahedronGeometry(0.42, 1), bodyMaterial, 0, 0.54, 0, true, 8);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.022, 6, 24), accentMaterial);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(0, 0.54, 0);
      ring.userData.nodeId = node.id;
      group.add(ring);
      pickMeshes.push(ring);

      footprintWidth = 1.04;
      footprintDepth = 1.04;
      height = 0.98;
      ledWidth = 0.22;
      ledTopY = 0.97;
      ledX = 0;
      ledZ = 0;
      break;
    }

    case 'cdn': {
      // Low hexagonal prism with front vent bars.
      addVolume(new THREE.CylinderGeometry(0.56, 0.6, 0.22, 6), bodyMaterial, 0, 0.11, 0);
      for (const x of [-0.17, 0, 0.17]) {
        box(0.1, 0.055, 0.05, accentMaterial, x, 0.095, 0.525, false);
      }
      addVolume(new THREE.CylinderGeometry(0.34, 0.38, 0.07, 6), accentMaterial, 0, 0.255, 0);
      footprintWidth = 1.2;
      footprintDepth = 1.2;
      height = 0.29;
      ledWidth = 0.2;
      ledTopY = 0.29;
      ledX = 0;
      ledZ = 0.21;
      break;
    }

    case 'lb': {
      // Wide rectangular block with two symmetric top modules.
      box(1.5, 0.34, 0.7, bodyMaterial, 0, 0.17, 0);
      box(0.52, 0.18, 0.38, accentMaterial, -0.38, 0.43, 0);
      box(0.52, 0.18, 0.38, accentMaterial, 0.38, 0.43, 0);
      box(1.12, 0.022, 0.02, detailMaterial, 0, 0.09, 0.356, false);
      footprintWidth = 1.5;
      footprintDepth = 0.7;
      height = 0.52;
      ledWidth = 0.2;
      ledTopY = 0.34;
      ledX = 0;
      ledZ = 0.27;
      break;
    }

    case 'server': {
      // Sober vertical tower, 1 : 1.6 : 1, with horizontal notch bands.
      box(0.7, 1.12, 0.7, bodyMaterial, 0, 0.56, 0);
      box(0.6, 0.04, 0.6, accentMaterial, 0, 1.14, 0);
      for (const y of [0.34, 0.58, 0.82]) {
        box(0.716, 0.028, 0.014, detailMaterial, 0, y, 0.355, false);
      }
      footprintWidth = 0.7;
      footprintDepth = 0.7;
      height = 1.16;
      ledWidth = 0.2;
      ledTopY = 1.16;
      ledX = 0;
      ledZ = 0.22;
      break;
    }

    case 'db': {
      // Three stacked cylindrical discs with a slight vertical gap.
      disc(0.55, 0.18, bodyMaterial, 0.09);
      disc(0.55, 0.18, accentMaterial, 0.33);
      disc(0.55, 0.18, bodyMaterial, 0.57);
      footprintWidth = 1.1;
      footprintDepth = 1.1;
      height = 0.66;
      ledWidth = 0.2;
      ledTopY = 0.66;
      ledX = 0;
      ledZ = 0.26;
      break;
    }

    case 'cache': {
      // Compact cube slightly elevated on a thin pedestal base.
      box(0.74, 0.08, 0.74, accentMaterial, 0, 0.04, 0);
      box(0.58, 0.58, 0.58, bodyMaterial, 0, 0.44, 0);
      footprintWidth = 0.74;
      footprintDepth = 0.74;
      height = 0.73;
      ledWidth = 0.18;
      ledTopY = 0.73;
      ledX = 0;
      ledZ = 0.19;
      break;
    }

    case 'frontend': {
      // Slim architectural display: thin plinth plus an upright wide blade.
      box(0.84, 0.1, 0.56, accentMaterial, 0, 0.05, 0);
      box(0.78, 0.62, 0.14, bodyMaterial, 0, 0.41, -0.05);
      // Recessed front screen band sunk into the blade face.
      box(0.66, 0.46, 0.02, detailMaterial, 0, 0.41, 0.025, false);
      footprintWidth = 0.84;
      footprintDepth = 0.56;
      height = 0.75;
      ledWidth = 0.52;
      ledTopY = 0.72;
      ledX = 0;
      ledZ = -0.05;
      break;
    }

    case 'storage': {
      // Flat object-storage tray with a 2x2 grid of modular drive cubes.
      box(1.12, 0.08, 1.12, accentMaterial, 0, 0.04, 0);
      const cubeOffset = 0.24;
      const cubeY = 0.08 + 0.36 / 2;
      for (const x of [-cubeOffset, cubeOffset]) {
        for (const z of [-cubeOffset, cubeOffset]) {
          box(0.42, 0.36, 0.42, bodyMaterial, x, cubeY, z);
        }
      }
      footprintWidth = 1.12;
      footprintDepth = 1.12;
      height = 0.47;
      ledWidth = 0.38;
      ledTopY = 0.44;
      ledX = 0;
      ledZ = cubeOffset;
      break;
    }
  }

  // Single physical status LED: a thin bar sitting on the top edge.
  const led = box(ledWidth, 0.06, 0.06, ledMaterial, ledX, ledTopY + 0.03, ledZ, false);
  led.userData.nodeId = node.id;

  const labelElement = document.createElement('div');
  labelElement.className = 'iso-node-label';
  labelElement.textContent = node.label;
  const labelObject = new CSS2DObject(labelElement);
  labelObject.position.set(0, height + 0.3, 0);
  group.add(labelObject);

  let currentStatus: NodeVisualStatus | null = null;
  let emphasized = false;

  const visual: NodeVisual = {
    id: node.id,
    type: node.type,
    group,
    labelObject,
    labelElement,
    pickMeshes,
    footprint: { width: footprintWidth, depth: footprintDepth },
    height,
    setStatus(status: NodeVisualStatus): void {
      if (currentStatus === status) return;
      currentStatus = status;
      ledMaterial.color.setHex(statusColor(currentPalette, status));
    },
    setEmphasis(hovered: boolean, selected: boolean): void {
      const next = hovered || selected;
      if (emphasized === next) return;
      emphasized = next;
      edgeMaterial.color.setHex(
        next
          ? currentPalette.edgeEmphasis
          : resolveEdgeColor(node.type, customColorHex, currentPalette),
      );
      edgeMaterial.opacity = next ? 1 : currentPalette.isLight ? 0.88 : 0.8;
      edgeMaterial.uniforms.linewidth.value = next ? 2.3 : 1.85;
    },
    setTheme(nextPalette: EnginePalette): void {
      currentPalette = nextPalette;
      bodyMaterial.color.setHex(nextPalette.nodeBody);
      accentMaterial.color.setHex(nextPalette.nodeAccent);
      detailMaterial.color.setHex(nextPalette.nodeDetail);
      edgeMaterial.color.setHex(
        emphasized
          ? nextPalette.edgeEmphasis
          : resolveEdgeColor(node.type, customColorHex, nextPalette),
      );
      edgeMaterial.opacity = emphasized ? 1 : nextPalette.isLight ? 0.88 : 0.8;
      ledMaterial.color.setHex(statusColor(nextPalette, currentStatus ?? 'unknown'));
    },
    setResolution(viewportWidth: number, viewportHeight: number): void {
      edgeMaterial.resolution.set(viewportWidth, viewportHeight);
    },
  };

  visual.setStatus('unknown');
  return visual;
}

/**
 * Thin square bracket frame (four corners) used as the ground selection
 * reticle. Geometry is a unit square so it can be scaled to any footprint.
 */
export function createSelectionReticle(
  palette: EnginePalette = ENGINE_THEMES.dark,
): SelectionReticle {
  const half = 0.5;
  const arm = 0.3;
  const corners: Array<[number, number]> = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];

  const positions: number[] = [];
  for (const [sx, sz] of corners) {
    // Arm along X.
    positions.push(sx * half, 0, sz * half, sx * (half - arm), 0, sz * half);
    // Arm along Z.
    positions.push(sx * half, 0, sz * half, sx * half, 0, sz * (half - arm));
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));

  const material = new THREE.LineBasicMaterial({
    color: palette.selection,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    toneMapped: false,
  });

  const group = new THREE.Group();
  group.name = 'selection-reticle';
  group.add(new THREE.LineSegments(geometry, material));
  group.visible = false;

  return { group, material };
}
