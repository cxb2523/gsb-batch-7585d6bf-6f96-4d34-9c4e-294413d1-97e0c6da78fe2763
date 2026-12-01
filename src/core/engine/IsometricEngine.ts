import * as THREE from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type {
  SelectedEntity,
  TelemetryReadView,
  TopologyGroup,
  TopologyNode,
  TopologySchema,
} from '../telemetry/types';
import type { LayoutPositionsPatch, LayoutSnapshot } from '../cms/types';
import type { ResolvedTheme } from '../theme';
import {
  createNode,
  createSelectionReticle,
  type NodeVisual,
  type SelectionReticle,
} from './NodeFactory';
import { EdgeFlowSystem } from './EdgeFlowSystem';
import {
  ENGINE_THEMES,
  ISO_LAYOUT,
  MATTE_MATERIAL,
  parseHexColor,
  type EdgeLayer,
  type EngineCallbacks,
  type EnginePalette,
  type NodeLayout,
  type NodeVisualStatus,
} from './types';

const CAMERA_OFFSET = new THREE.Vector3(22, 22, 22);
const CAMERA_TARGET = new THREE.Vector3(2, 0, 0);
const BASE_VIEW_HEIGHT = 15.5;
const MIN_VIEW_WIDTH = 19.5;
const CLICK_DRAG_THRESHOLD_PX = 5;
const DRAG_GRID_STEP = 0.5;

interface LightingPreset {
  readonly hemisphere: number;
  readonly hemisphereSky: number;
  readonly hemisphereGround: number;
  readonly key: number;
}

/**
 * Softer directional/hemisphere balance in light mode keeps matte gray
 * volumes crisp against drafting paper without blowing out highlights.
 */
const LIGHTING: Record<ResolvedTheme, LightingPreset> = {
  dark: {
    hemisphere: 1.9,
    hemisphereSky: 0xe8ecef,
    hemisphereGround: 0x2c3035,
    key: 2.6,
  },
  light: {
    hemisphere: 2.0,
    hemisphereSky: 0xffffff,
    hemisphereGround: 0xcfd4dc,
    key: 2.15,
  },
};

interface GroupVisual {
  readonly id: string;
  readonly plate: THREE.Mesh;
  readonly border: Line2;
  readonly borderMaterial: LineMaterial;
  readonly hasCustomBorderColor: boolean;
  readonly customBorderHex: number | null;
  readonly labelObject: CSS2DObject;
  readonly labelElement: HTMLDivElement;
  readonly baseBounds: [number, number, number, number];
  bounds: [number, number, number, number];
  displayBounds: [number, number, number, number];
}

type DragTarget =
  | { readonly kind: 'node'; readonly id: string }
  | { readonly kind: 'group'; readonly id: string };

interface DragState {
  readonly target: DragTarget;
  readonly startWorld: THREE.Vector3;
  readonly startBounds: [number, number, number, number] | null;
  readonly startPositions: Map<string, [number, number]>;
  readonly pointerId: number;
  moved: boolean;
}

function snapToGrid(value: number): number {
  return Math.round(value / DRAG_GRID_STEP) * DRAG_GRID_STEP;
}

function sameEntity(a: SelectedEntity, b: SelectedEntity): boolean {
  if (a === null || b === null) return a === b;
  return a.kind === b.kind && a.id === b.id;
}

export class IsometricEngine {
  private readonly container: HTMLElement;
  private readonly topology: TopologySchema;
  private readonly telemetry: TelemetryReadView;
  private readonly callbacks: EngineCallbacks;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.OrthographicCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly labelRenderer: CSS2DRenderer;
  private readonly controls: MapControls;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();

  private readonly target = CAMERA_TARGET.clone();
  private readonly nodes: NodeVisual[] = [];
  private readonly nodeById = new Map<string, NodeVisual>();
  private readonly nodePickMeshes: THREE.Mesh[] = [];
  private readonly nodeStatuses = new Map<string, NodeVisualStatus>();
  private readonly nodeTopologyById = new Map<string, TopologyNode>();
  private readonly nodeGroupById = new Map<string, string>();
  private readonly labelElements: HTMLElement[] = [];

  private readonly groupVisuals: GroupVisual[] = [];
  private readonly groupById = new Map<string, GroupVisual>();
  private readonly groupPickMeshes: THREE.Mesh[] = [];
  private readonly topologyGroupById = new Map<string, TopologyGroup>();

  private layouts: Map<string, NodeLayout>;

  private readonly edges: EdgeFlowSystem;
  private readonly reticle: SelectionReticle;

  private theme: ResolvedTheme;
  private palette: EnginePalette;
  private gridMaterial: THREE.LineBasicMaterial | null = null;
  private crossMaterial: THREE.LineBasicMaterial | null = null;
  private plateMaterial: THREE.MeshStandardMaterial | null = null;
  private hemisphereLight: THREE.HemisphereLight | null = null;
  private keyLight: THREE.DirectionalLight | null = null;

  private selected: SelectedEntity = null;
  private hovered: SelectedEntity = null;
  private hoveredEdgeIds = new Set<string>();
  private pointerDown: { x: number; y: number } | null = null;

  private visibleNodeIds: Set<string> | null = null;
  private dragEnabled = false;
  private dragState: DragState | null = null;
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly dragPoint = new THREE.Vector3();

  private resizeObserver: ResizeObserver | null = null;
  private frameId: number | null = null;
  private lastTime = 0;
  private disposed = false;
  private previousContainerPosition = '';

  constructor(
    container: HTMLElement,
    topology: TopologySchema,
    telemetry: TelemetryReadView,
    callbacks: EngineCallbacks = {},
    initialTheme?: ResolvedTheme,
  ) {
    this.container = container;
    this.topology = topology;
    this.telemetry = telemetry;
    this.callbacks = callbacks;

    this.theme =
      initialTheme ??
      (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light'
        ? 'light'
        : 'dark');
    this.palette = ENGINE_THEMES[this.theme];

    this.previousContainerPosition = container.style.position;
    if (getComputedStyle(container).position === 'static') {
      container.style.position = 'relative';
    }

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    const aspect = width / height;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(this.palette.canvas);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(
      Math.min(typeof window !== 'undefined' ? window.devicePixelRatio : 1, 2),
    );
    this.renderer.setSize(width, height);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setClearColor(this.palette.canvas, 1);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.setSize(width, height);
    this.labelRenderer.domElement.style.position = 'absolute';
    this.labelRenderer.domElement.style.top = '0';
    this.labelRenderer.domElement.style.left = '0';
    this.labelRenderer.domElement.style.pointerEvents = 'none';
    this.labelRenderer.domElement.style.zIndex = '1';
    container.appendChild(this.labelRenderer.domElement);

    const viewHeight = Math.max(BASE_VIEW_HEIGHT, MIN_VIEW_WIDTH / Math.max(aspect, 0.35));
    const halfWidth = (viewHeight * aspect) / 2;
    const halfHeight = viewHeight / 2;
    this.camera = new THREE.OrthographicCamera(
      -halfWidth,
      halfWidth,
      halfHeight,
      -halfHeight,
      0.1,
      300,
    );
    this.camera.position.copy(this.target).add(CAMERA_OFFSET);
    this.camera.lookAt(this.target);

    this.controls = new MapControls(this.camera, this.renderer.domElement);
    this.controls.target.copy(this.target);
    this.controls.enableRotate = false;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minZoom = 0.25;
    this.controls.maxZoom = 3.2;
    this.controls.zoomSpeed = 0.9;
    this.controls.panSpeed = 0.8;
    this.controls.screenSpacePanning = false;
    this.controls.zoomToCursor = true;
    this.controls.update();

    this.buildLighting();
    this.buildBasePlane();
    this.buildGroupPlatforms();

    this.layouts = this.buildNodes();
    this.edges = new EdgeFlowSystem(this.scene, this.topology, this.layouts, this.palette);

    this.reticle = createSelectionReticle(this.palette);
    this.reticle.group.position.y = ISO_LAYOUT.reticleHeight;
    this.scene.add(this.reticle.group);

    this.handleResize();
    this.fitToView();
    this.syncTelemetryState();
    this.attachEvents();

    this.lastTime = performance.now();
    this.frameId = requestAnimationFrame(this.animate);
  }

  selectEntity(entity: SelectedEntity): void {
    this.commitSelection(entity, false);
  }

  /** Live-switches the whole engine between the dark and light CAD palettes. */
  setTheme(theme: ResolvedTheme): void {
    this.theme = theme;
    const palette = ENGINE_THEMES[theme];
    this.palette = palette;

    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.setHex(palette.canvas);
    } else {
      this.scene.background = new THREE.Color(palette.canvas);
    }
    this.renderer.setClearColor(palette.canvas, 1);

    this.gridMaterial?.color.setHex(palette.grid);
    this.crossMaterial?.color.setHex(palette.gridCross);
    this.plateMaterial?.color.setHex(palette.groupPlate);

    const lighting = LIGHTING[theme];
    if (this.hemisphereLight) {
      this.hemisphereLight.intensity = lighting.hemisphere;
      this.hemisphereLight.color.setHex(lighting.hemisphereSky);
      this.hemisphereLight.groundColor.setHex(lighting.hemisphereGround);
    }
    if (this.keyLight) this.keyLight.intensity = lighting.key;

    for (const group of this.groupVisuals) {
      const custom = group.hasCustomBorderColor ? group.customBorderHex : null;
      group.borderMaterial.color.setHex(custom ?? palette.groupBorder);
      group.borderMaterial.opacity = theme === 'light' ? 0.78 : 0.85;
    }

    for (const node of this.nodes) node.setTheme(palette);
    this.edges.setTheme(palette);
    this.updateReticleColor();
  }

  resetCamera(): void {
    this.fitToView();
  }

  /**
   * Centers and zooms the orthographic isometric camera to fit all currently
   * visible nodes and groups cleanly inside the viewport.
   */
  fitToView(): void {
    const box = new THREE.Box3();
    let hasContent = false;

    for (const group of this.groupVisuals) {
      if (!group.plate.visible) continue;
      const [gx, gz, gw, gd] = group.displayBounds;
      box.expandByPoint(new THREE.Vector3(gx, 0, gz));
      box.expandByPoint(new THREE.Vector3(gx + gw, ISO_LAYOUT.platformHeight, gz + gd));
      hasContent = true;
    }

    for (const node of this.nodes) {
      if (!node.group.visible) continue;
      const nx = node.group.position.x;
      const nz = node.group.position.z;
      const hw = node.footprint.width / 2 + 0.4;
      const hd = node.footprint.depth / 2 + 0.4;
      box.expandByPoint(new THREE.Vector3(nx - hw, 0, nz - hd));
      box.expandByPoint(
        new THREE.Vector3(nx + hw, ISO_LAYOUT.platformHeight + node.height + 0.6, nz + hd),
      );
      hasContent = true;
    }

    if (!hasContent) {
      this.controls.target.copy(this.target);
      this.camera.position.copy(this.target).add(CAMERA_OFFSET);
      this.camera.zoom = 1;
      this.camera.updateProjectionMatrix();
      this.camera.lookAt(this.target);
      this.controls.update();
      return;
    }

    const center = box.getCenter(new THREE.Vector3());
    this.controls.target.set(center.x, 0, center.z);
    this.camera.position.copy(this.controls.target).add(CAMERA_OFFSET);
    this.camera.lookAt(this.controls.target);
    this.camera.updateMatrixWorld(true);

    const inv = this.camera.matrixWorldInverse;
    const min = box.min;
    const max = box.max;
    const corners = [
      new THREE.Vector3(min.x, min.y, min.z),
      new THREE.Vector3(max.x, min.y, min.z),
      new THREE.Vector3(min.x, max.y, min.z),
      new THREE.Vector3(max.x, max.y, min.z),
      new THREE.Vector3(min.x, min.y, max.z),
      new THREE.Vector3(max.x, min.y, max.z),
      new THREE.Vector3(min.x, max.y, max.z),
      new THREE.Vector3(max.x, max.y, max.z),
    ];

    let minVX = Number.POSITIVE_INFINITY;
    let maxVX = Number.NEGATIVE_INFINITY;
    let minVY = Number.POSITIVE_INFINITY;
    let maxVY = Number.NEGATIVE_INFINITY;
    for (const corner of corners) {
      corner.applyMatrix4(inv);
      minVX = Math.min(minVX, corner.x);
      maxVX = Math.max(maxVX, corner.x);
      minVY = Math.min(minVY, corner.y);
      maxVY = Math.max(maxVY, corner.y);
    }

    const spanX = Math.max(3, maxVX - minVX);
    const spanY = Math.max(3, maxVY - minVY);
    const camW = Math.max(1, this.camera.right - this.camera.left);
    const camH = Math.max(1, this.camera.top - this.camera.bottom);

    const fitZoom = Math.min(camW / (spanX * 1.18), camH / (spanY * 1.24));
    this.camera.zoom = THREE.MathUtils.clamp(fitZoom, this.controls.minZoom, this.controls.maxZoom);
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  /**
   * Live filter for nodes, groups and links. `null` restores the full view.
   * Groups disappear when none of their nodes survive the filter, and large
   * groups visually shrink-to-fit around their visible child nodes while filtered.
   */
  applyFilter(visibleNodeIds: Set<string> | null): void {
    this.visibleNodeIds = visibleNodeIds === null ? null : new Set(visibleNodeIds);

    for (const node of this.nodes) {
      const visible = this.isNodeVisible(node.id);
      node.group.visible = visible;
      node.labelObject.visible = visible;
      node.labelElement.style.display = visible ? '' : 'none';
    }

    this.syncGroupVisuals();
    this.edges.setVisibleNodes(this.visibleNodeIds);

    if (this.hovered?.kind === 'node' && !this.isNodeVisible(this.hovered.id)) {
      this.setHovered(null);
    }
    if (this.selected?.kind === 'node' && !this.isNodeVisible(this.selected.id)) {
      this.commitSelection(null, true);
    }

    this.fitToView();
  }

  /**
   * Recomputes every group plate's visible size and label position from the
   * current node positions and filter. Unfiltered groups show their stored
   * bounds; filtered groups shrink-to-fit around their visible children.
   */
  private syncGroupVisuals(): void {
    const visibleSet = this.visibleNodeIds;

    for (const group of this.groupVisuals) {
      if (visibleSet === null) {
        group.plate.visible = true;
        group.border.visible = true;
        group.labelObject.visible = true;
        group.labelElement.style.display = '';
        this.applyVisualGroupBounds(group, group.bounds);
        continue;
      }

      const visibleChildren = this.topology.nodes.filter(
        (node) => node.groupId === group.id && visibleSet.has(node.id),
      );
      const visible = visibleChildren.length > 0;
      group.plate.visible = visible;
      group.border.visible = visible;
      group.labelObject.visible = visible;
      group.labelElement.style.display = visible ? '' : 'none';

      if (!visible) continue;

      const pad = 1.45;
      let minX = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let minZ = Number.POSITIVE_INFINITY;
      let maxZ = Number.NEGATIVE_INFINITY;
      for (const child of visibleChildren) {
        const layout = this.layouts.get(child.id);
        const hw = (layout?.width ?? 1) / 2 + pad;
        const hd = (layout?.depth ?? 1) / 2 + pad;
        minX = Math.min(minX, child.position[0] - hw);
        maxX = Math.max(maxX, child.position[0] + hw);
        minZ = Math.min(minZ, child.position[1] - hd);
        maxZ = Math.max(maxZ, child.position[1] + hd);
      }

      const [origX, origZ, origW, origD] = group.bounds;
      const clampedMinX = Math.max(origX, minX);
      const clampedMinZ = Math.max(origZ, minZ);
      const clampedMaxX = Math.min(origX + origW, maxX);
      const clampedMaxZ = Math.min(origZ + origD, maxZ);
      const fitW = Math.max(Math.min(origW, 2.8), clampedMaxX - clampedMinX);
      const fitD = Math.max(Math.min(origD, 2.8), clampedMaxZ - clampedMinZ);

      this.applyVisualGroupBounds(group, [clampedMinX, clampedMinZ, fitW, fitD]);
    }
  }

  /** Toggles Traffic / Database / Storage edge layers in the 3D scene. */
  setVisibleEdgeLayers(layers: Set<EdgeLayer>): void {
    this.edges.setVisibleLayers(layers);
  }

  /**
   * Repaints node positions and group bounds from an authoritative snapshot.
   * Used by save rollback so the 3D scene, edge routes, selection reticle and
   * group plates all match the restored CMS coordinates, not just Vue data.
   */
  applyLayoutSnapshot(snapshot: LayoutSnapshot): void {
    let changed = false;
    let groupsChanged = false;

    for (const entry of snapshot.nodes) {
      const node = this.nodeById.get(entry.id);
      if (!node) continue;
      const [x, z] = entry.position;
      const layout = this.layouts.get(entry.id);
      const topologyNode = this.nodeTopologyById.get(entry.id);
      if (
        Math.abs(node.group.position.x - x) < 1e-4 &&
        Math.abs(node.group.position.z - z) < 1e-4 &&
        layout !== undefined &&
        Math.abs(layout.x - x) < 1e-4 &&
        Math.abs(layout.z - z) < 1e-4
      ) {
        continue;
      }

      node.group.position.x = x;
      node.group.position.z = z;
      if (layout) {
        layout.x = x;
        layout.z = z;
      }
      if (topologyNode) topologyNode.position = [x, z];
      changed = true;
    }

    for (const entry of snapshot.groups) {
      const group = this.groupById.get(entry.id);
      if (!group) continue;
      const [x, z, width, depth] = entry.bounds;
      const [cx, cz, cw, cd] = group.bounds;
      if (
        Math.abs(cx - x) < 1e-4 &&
        Math.abs(cz - z) < 1e-4 &&
        Math.abs(cw - width) < 1e-4 &&
        Math.abs(cd - depth) < 1e-4
      ) {
        continue;
      }

      // Update both the stored bounds and the live topology object, then let
      // syncGroupVisuals re-derive any filtered shrink-to-fit display bounds.
      group.bounds = [x, z, width, depth];
      const topologyGroup = this.topologyGroupById.get(group.id);
      if (topologyGroup) topologyGroup.bounds = [x, z, width, depth];
      groupsChanged = true;
    }

    // Recompute plates whenever nodes or groups moved so that, under an active
    // filter, the shrink-to-fit plate size, border and label track the restored
    // coordinates instead of keeping the dragged layout.
    if (changed || groupsChanged) this.syncGroupVisuals();
    if (changed) {
      this.edges.rebuildRoutes(this.layouts);
      this.updateReticleTarget();
    }
  }

  /** Enables 3D dragging of nodes and group plates on the ground plane. */
  setDragEnabled(enabled: boolean): void {
    if (this.dragEnabled === enabled) return;
    this.dragEnabled = enabled;

    if (!enabled && this.dragState !== null) {
      this.finishDrag();
    }
    if (!enabled) {
      this.renderer.domElement.style.cursor = '';
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.frameId !== null) {
      cancelAnimationFrame(this.frameId);
      this.frameId = null;
    }

    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointermove', this.onPointerMove);
    canvas.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('pointercancel', this.onPointerCancel);
    canvas.removeEventListener('pointerleave', this.onPointerLeave);

    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    this.controls.dispose();
    this.edges.dispose();

    for (const element of this.labelElements) element.remove();
    this.labelElements.length = 0;

    this.scene.traverse((object) => {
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
    this.scene.clear();

    this.renderer.dispose();
    this.renderer.forceContextLoss();
    canvas.remove();
    this.labelRenderer.domElement.remove();

    this.container.style.position = this.previousContainerPosition;
    this.dragState = null;
    this.nodes.length = 0;
    this.nodePickMeshes.length = 0;
    this.nodeById.clear();
    this.nodeStatuses.clear();
    this.nodeTopologyById.clear();
    this.nodeGroupById.clear();
    this.groupVisuals.length = 0;
    this.groupPickMeshes.length = 0;
    this.groupById.clear();
    this.topologyGroupById.clear();
    this.layouts.clear();
  }

  private buildLighting(): void {
    const preset = LIGHTING[this.theme];

    const hemisphere = new THREE.HemisphereLight(
      preset.hemisphereSky,
      preset.hemisphereGround,
      preset.hemisphere,
    );
    hemisphere.name = 'studio-hemisphere';
    this.hemisphereLight = hemisphere;
    this.scene.add(hemisphere);

    const directional = new THREE.DirectionalLight(0xffffff, preset.key);
    directional.name = 'studio-key';
    this.keyLight = directional;
    directional.position.set(15, 26, 11);
    directional.target.position.set(0, 0, 0);
    this.scene.add(directional);
    this.scene.add(directional.target);
  }

  private computeBounds(): {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  } {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;

    for (const group of this.topology.groups) {
      const [x, z, width, depth] = group.bounds;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x + width);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z + depth);
    }

    if (!Number.isFinite(minX)) {
      for (const node of this.topology.nodes) {
        minX = Math.min(minX, node.position[0]);
        maxX = Math.max(maxX, node.position[0]);
        minZ = Math.min(minZ, node.position[1]);
        maxZ = Math.max(maxZ, node.position[1]);
      }
    }

    if (!Number.isFinite(minX)) {
      return { minX: -8, maxX: 12, minZ: -6, maxZ: 6 };
    }

    return { minX, maxX, minZ, maxZ };
  }

  private buildBasePlane(): void {
    const bounds = this.computeBounds();
    const padding = 6;
    const minX = Math.floor(bounds.minX - padding);
    const maxX = Math.ceil(bounds.maxX + padding);
    const minZ = Math.floor(bounds.minZ - padding);
    const maxZ = Math.ceil(bounds.maxZ + padding);

    const lines: number[] = [];
    for (let x = minX; x <= maxX; x += 1) {
      lines.push(x, 0, minZ, x, 0, maxZ);
    }
    for (let z = minZ; z <= maxZ; z += 1) {
      lines.push(minX, 0, z, maxX, 0, z);
    }

    const gridGeometry = new THREE.BufferGeometry();
    gridGeometry.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    const gridMaterial = new THREE.LineBasicMaterial({
      color: this.palette.grid,
      transparent: true,
      opacity: 0.85,
      toneMapped: false,
    });
    this.gridMaterial = gridMaterial;
    const grid = new THREE.LineSegments(gridGeometry, gridMaterial);
    grid.name = 'base-grid';
    grid.position.y = 0.002;
    this.scene.add(grid);

    // Sparse technical crosshairs at major intersections.
    const crosses: number[] = [];
    const arm = 0.14;
    for (let x = Math.ceil(minX / 4) * 4; x <= maxX; x += 4) {
      for (let z = Math.ceil(minZ / 4) * 4; z <= maxZ; z += 4) {
        crosses.push(x - arm, 0, z, x + arm, 0, z);
        crosses.push(x, 0, z - arm, x, 0, z + arm);
      }
    }

    if (crosses.length > 0) {
      const crossGeometry = new THREE.BufferGeometry();
      crossGeometry.setAttribute('position', new THREE.Float32BufferAttribute(crosses, 3));
      const crossMaterial = new THREE.LineBasicMaterial({
        color: this.palette.gridCross,
        transparent: true,
        opacity: 0.9,
        toneMapped: false,
      });
      this.crossMaterial = crossMaterial;
      const crossMesh = new THREE.LineSegments(crossGeometry, crossMaterial);
      crossMesh.name = 'base-crosshairs';
      crossMesh.position.y = 0.004;
      this.scene.add(crossMesh);
    }
  }

  private buildGroupPlatforms(): void {
    const plateMaterial = new THREE.MeshStandardMaterial({
      color: this.palette.groupPlate,
      roughness: MATTE_MATERIAL.roughness,
      metalness: MATTE_MATERIAL.metalness,
    });
    this.plateMaterial = plateMaterial;

    for (const group of this.topology.groups) {
      const [x, z, width, depth] = group.bounds;
      const centerX = x + width / 2;
      const centerZ = z + depth / 2;

      const plate = new THREE.Mesh(
        new THREE.BoxGeometry(width, ISO_LAYOUT.platformHeight, depth),
        plateMaterial,
      );
      plate.name = `group:${group.id}`;
      plate.userData.groupId = group.id;
      plate.position.set(centerX, ISO_LAYOUT.platformHeight / 2, centerZ);
      this.scene.add(plate);
      this.groupPickMeshes.push(plate);

      // Continuous thicker soft-neon perimeter border on the top face (Line2).
      const topY = ISO_LAYOUT.platformHeight + 0.004;
      const borderPoints = [
        x,
        topY,
        z,
        x + width,
        topY,
        z,
        x + width,
        topY,
        z + depth,
        x,
        topY,
        z + depth,
        x,
        topY,
        z,
      ];
      const borderGeometry = new LineGeometry();
      borderGeometry.setPositions(borderPoints);
      const parsedBorderHex = parseHexColor(group.color);
      const hasCustomBorderColor =
        parsedBorderHex !== null &&
        parsedBorderHex !== 0x2c3036 &&
        parsedBorderHex !== ENGINE_THEMES.dark.groupBorder;
      const customBorderHex = hasCustomBorderColor ? parsedBorderHex : null;

      const borderMaterial = new LineMaterial({
        color: customBorderHex ?? this.palette.groupBorder,
        resolution: new THREE.Vector2(
          Math.max(1, this.container.clientWidth),
          Math.max(1, this.container.clientHeight),
        ),
        worldUnits: false,
        transparent: true,
        opacity: this.theme === 'light' ? 0.78 : 0.85,
        depthWrite: false,
      });
      borderMaterial.uniforms.linewidth.value = 2.6;
      borderMaterial.toneMapped = false;

      const border = new Line2(borderGeometry, borderMaterial);
      border.name = `group-border:${group.id}`;
      this.scene.add(border);

      const labelElement = document.createElement('div');
      labelElement.className = 'iso-group-label';
      labelElement.textContent = group.label;
      const label = new CSS2DObject(labelElement);
      label.center.set(0, 1);
      label.position.set(x + 0.08, ISO_LAYOUT.platformHeight + 0.02, z + 0.02);
      this.scene.add(label);
      this.labelElements.push(labelElement);

      const visual: GroupVisual = {
        id: group.id,
        plate,
        border,
        borderMaterial,
        hasCustomBorderColor,
        customBorderHex,
        labelObject: label,
        labelElement,
        baseBounds: [x, z, width, depth],
        bounds: [x, z, width, depth],
        displayBounds: [x, z, width, depth],
      };
      this.groupVisuals.push(visual);
      this.groupById.set(group.id, visual);
      this.topologyGroupById.set(group.id, group);
    }
  }

  private buildNodes(): Map<string, NodeLayout> {
    const layouts = new Map<string, NodeLayout>();

    for (const node of this.topology.nodes) {
      const [x, z] = node.position;
      const visual = createNode(node, this.palette);
      visual.group.position.set(x, ISO_LAYOUT.platformHeight, z);
      this.scene.add(visual.group);

      this.nodes.push(visual);
      this.nodeById.set(node.id, visual);
      this.nodeStatuses.set(node.id, 'unknown');
      this.nodeTopologyById.set(node.id, node);
      this.nodeGroupById.set(node.id, node.groupId);

      for (const mesh of visual.pickMeshes) {
        mesh.userData.nodeId = node.id;
        this.nodePickMeshes.push(mesh);
      }
      this.labelElements.push(visual.labelElement);

      layouts.set(node.id, {
        x,
        z,
        width: visual.footprint.width,
        depth: visual.footprint.depth,
      });
    }

    return layouts;
  }

  private attachEvents(): void {
    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerCancel);
    canvas.addEventListener('pointerleave', this.onPointerLeave);

    this.resizeObserver = new ResizeObserver(this.handleResize);
    this.resizeObserver.observe(this.container);
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    this.pointerDown = { x: event.clientX, y: event.clientY };

    if (this.dragEnabled) this.startDrag(event);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (this.dragState !== null) {
      this.updateDrag(event);
      return;
    }

    this.updatePointer(event);
    const picked = this.pickAll();
    this.setHovered(picked.primary, picked.edgeIds);
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.button !== 0) return;

    if (this.dragState !== null) {
      const wasDrag = this.dragState.moved;
      this.finishDrag();
      if (wasDrag) {
        this.pointerDown = null;
        return;
      }
    }

    const down = this.pointerDown;
    this.pointerDown = null;
    if (!down) return;

    const distance = Math.hypot(event.clientX - down.x, event.clientY - down.y);
    if (distance >= CLICK_DRAG_THRESHOLD_PX) return;

    this.updatePointer(event);
    const picked = this.pickAll();
    this.setHovered(picked.primary, picked.edgeIds);
    this.commitSelection(picked.primary, true);
  };

  private readonly onPointerCancel = (): void => {
    if (this.dragState !== null) this.finishDrag();
    this.pointerDown = null;
  };

  private readonly onPointerLeave = (): void => {
    if (this.dragState !== null) return;
    this.pointerDown = null;
    this.setHovered(null);
  };

  private startDrag(event: PointerEvent): boolean {
    this.updatePointer(event);
    this.raycaster.setFromCamera(this.pointer, this.camera);

    let target: DragTarget | null = null;

    const nodeHits = this.raycaster.intersectObjects(this.getPickableNodeMeshes(), false);
    const nodeHit = nodeHits[0];
    if (nodeHit) {
      const nodeId = nodeHit.object.userData.nodeId;
      if (typeof nodeId === 'string') target = { kind: 'node', id: nodeId };
    }

    if (target === null) {
      const groupHits = this.raycaster.intersectObjects(this.getPickableGroupMeshes(), false);
      const groupHit = groupHits[0];
      if (groupHit) {
        const groupId = groupHit.object.userData.groupId;
        if (typeof groupId === 'string') target = { kind: 'group', id: groupId };
      }
    }

    if (target === null) return false;
    if (!this.raycaster.ray.intersectPlane(this.groundPlane, this.dragPoint)) {
      return false;
    }

    const startPositions = new Map<string, [number, number]>();
    let startBounds: [number, number, number, number] | null = null;

    if (target.kind === 'node') {
      const node = this.nodeById.get(target.id);
      if (!node) return false;
      startPositions.set(target.id, [node.group.position.x, node.group.position.z]);
    } else {
      const group = this.groupById.get(target.id);
      if (!group) return false;
      startBounds = [...group.bounds];
      for (const node of this.nodes) {
        if (this.nodeGroupById.get(node.id) !== target.id) continue;
        startPositions.set(node.id, [node.group.position.x, node.group.position.z]);
      }
    }

    this.dragState = {
      target,
      startWorld: this.dragPoint.clone(),
      startBounds,
      startPositions,
      pointerId: event.pointerId,
      moved: false,
    };

    this.controls.enabled = false;
    this.renderer.domElement.style.cursor = 'grabbing';
    this.renderer.domElement.setPointerCapture?.(event.pointerId);
    return true;
  }

  private updateDrag(event: PointerEvent): void {
    const drag = this.dragState;
    if (!drag) return;

    this.updatePointer(event);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    if (!this.raycaster.ray.intersectPlane(this.groundPlane, this.dragPoint)) {
      return;
    }

    const dx = snapToGrid(this.dragPoint.x - drag.startWorld.x);
    const dz = snapToGrid(this.dragPoint.z - drag.startWorld.z);
    drag.moved = dx !== 0 || dz !== 0;

    if (drag.target.kind === 'node') {
      const start = drag.startPositions.get(drag.target.id);
      if (start) this.moveNode(drag.target.id, start[0] + dx, start[1] + dz);
    } else {
      const group = this.groupById.get(drag.target.id);
      if (group && drag.startBounds) {
        this.applyGroupBounds(group, [
          drag.startBounds[0] + dx,
          drag.startBounds[1] + dz,
          drag.startBounds[2],
          drag.startBounds[3],
        ]);
      }

      for (const [nodeId, start] of drag.startPositions) {
        this.moveNode(nodeId, start[0] + dx, start[1] + dz);
      }
    }

    this.edges.rebuildRoutes(this.layouts);
  }

  private finishDrag(): void {
    const drag = this.dragState;
    if (!drag) return;

    this.dragState = null;
    this.controls.enabled = true;
    this.renderer.domElement.style.cursor = '';

    const canvas = this.renderer.domElement;
    if (canvas.hasPointerCapture?.(drag.pointerId)) {
      canvas.releasePointerCapture(drag.pointerId);
    }

    if (!drag.moved) return;

    const patch: LayoutPositionsPatch = {};
    if (drag.startPositions.size > 0) {
      const nodes: Array<{ id: string; position: [number, number] }> = [];
      for (const nodeId of drag.startPositions.keys()) {
        const node = this.nodeTopologyById.get(nodeId);
        if (!node) continue;
        nodes.push({ id: nodeId, position: [...node.position] });
      }
      if (nodes.length > 0) patch.nodes = nodes;
    }

    if (drag.target.kind === 'group') {
      const group = this.groupById.get(drag.target.id);
      if (group) {
        patch.groups = [{ id: group.id, bounds: [...group.bounds] }];
      }
    }

    this.callbacks.onLayoutChange?.(patch);
  }

  private moveNode(nodeId: string, x: number, z: number): void {
    const node = this.nodeById.get(nodeId);
    if (!node) return;

    node.group.position.x = x;
    node.group.position.z = z;

    const layout = this.layouts.get(nodeId);
    if (layout) {
      layout.x = x;
      layout.z = z;
    }

    const topologyNode = this.nodeTopologyById.get(nodeId);
    if (topologyNode) topologyNode.position = [x, z];

    if (this.selected?.kind === 'node' && this.selected.id === nodeId) {
      this.updateReticleTarget();
    }
  }

  private applyVisualGroupBounds(
    group: GroupVisual,
    bounds: [number, number, number, number],
  ): void {
    const [prevX, prevZ, prevW, prevD] = group.displayBounds;
    const [x, z, width, depth] = bounds;
    if (
      Math.abs(prevX - x) < 1e-4 &&
      Math.abs(prevZ - z) < 1e-4 &&
      Math.abs(prevW - width) < 1e-4 &&
      Math.abs(prevD - depth) < 1e-4
    ) {
      return;
    }

    group.displayBounds = [x, z, width, depth];
    group.plate.scale.set(width / group.baseBounds[2], 1, depth / group.baseBounds[3]);
    group.plate.position.set(x + width / 2, ISO_LAYOUT.platformHeight / 2, z + depth / 2);

    const topY = ISO_LAYOUT.platformHeight + 0.004;
    const nextBorderGeom = new LineGeometry();
    nextBorderGeom.setPositions([
      x,
      topY,
      z,
      x + width,
      topY,
      z,
      x + width,
      topY,
      z + depth,
      x,
      topY,
      z + depth,
      x,
      topY,
      z,
    ]);
    group.border.geometry.dispose();
    group.border.geometry = nextBorderGeom;
    group.border.position.set(0, 0, 0);

    group.labelObject.position.x = x + 0.08;
    group.labelObject.position.z = z + 0.02;
  }

  private applyGroupBounds(group: GroupVisual, bounds: [number, number, number, number]): void {
    group.bounds = bounds;
    this.applyVisualGroupBounds(group, bounds);

    const topologyGroup = this.topologyGroupById.get(group.id);
    if (topologyGroup) topologyGroup.bounds = bounds;
  }

  private getPickableNodeMeshes(): THREE.Object3D[] {
    if (this.visibleNodeIds === null) return this.nodePickMeshes;

    const meshes: THREE.Object3D[] = [];
    for (const node of this.nodes) {
      if (node.group.visible) meshes.push(...node.pickMeshes);
    }
    return meshes;
  }

  private getPickableGroupMeshes(): THREE.Object3D[] {
    return this.groupPickMeshes.filter((plate) => plate.visible);
  }

  private isNodeVisible(nodeId: string): boolean {
    return this.visibleNodeIds === null || this.visibleNodeIds.has(nodeId);
  }

  private readonly handleResize = (): void => {
    if (this.disposed) return;

    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);

    this.renderer.setSize(width, height);
    this.labelRenderer.setSize(width, height);

    const aspect = width / height;
    const viewHeight = Math.max(BASE_VIEW_HEIGHT, MIN_VIEW_WIDTH / Math.max(aspect, 0.35));
    this.camera.left = (-viewHeight * aspect) / 2;
    this.camera.right = (viewHeight * aspect) / 2;
    this.camera.top = viewHeight / 2;
    this.camera.bottom = -viewHeight / 2;
    this.camera.updateProjectionMatrix();

    this.edges.setResolution(width, height);
    for (const group of this.groupVisuals) {
      group.borderMaterial.resolution.set(width, height);
    }
    for (const node of this.nodes) {
      node.setResolution(width, height);
    }
  };

  private readonly animate = (now: number): void => {
    if (this.disposed) return;
    this.frameId = requestAnimationFrame(this.animate);

    const rawDelta = (now - this.lastTime) / 1000;
    this.lastTime = now;
    const delta = Number.isFinite(rawDelta) ? THREE.MathUtils.clamp(rawDelta, 0, 0.05) : 0;

    this.controls.update();
    this.syncTelemetryState();
    this.edges.update(this.telemetry, delta);
    if (this.reticle.group.visible) this.updateReticleColor();

    this.renderer.render(this.scene, this.camera);
    this.labelRenderer.render(this.scene, this.camera);
  };

  private updatePointer(event: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private pickAll(): { primary: SelectedEntity; edgeIds: Set<string> } {
    this.raycaster.setFromCamera(this.pointer, this.camera);

    const nodeHits = this.raycaster.intersectObjects(this.getPickableNodeMeshes(), false);
    const nodeHit = nodeHits[0];
    if (nodeHit) {
      const nodeId = nodeHit.object.userData.nodeId;
      if (typeof nodeId === 'string') {
        return { primary: { kind: 'node', id: nodeId }, edgeIds: new Set<string>() };
      }
    }

    const edgeHits = this.raycaster.intersectObjects(this.edges.getHitMeshes(), false);
    if (edgeHits.length > 0) {
      const edgeIds = new Set<string>();
      let primaryId: string | null = null;
      for (const hit of edgeHits) {
        const edgeId = hit.object.userData.edgeId;
        if (typeof edgeId === 'string') {
          if (primaryId === null) primaryId = edgeId;
          edgeIds.add(edgeId);
        }
      }
      if (primaryId !== null) {
        return { primary: { kind: 'edge', id: primaryId }, edgeIds };
      }
    }

    return { primary: null, edgeIds: new Set<string>() };
  }

  private setHovered(entity: SelectedEntity, edgeIds: Set<string> = new Set<string>()): void {
    const samePrimary = sameEntity(entity, this.hovered);
    const sameEdges =
      edgeIds.size === this.hoveredEdgeIds.size &&
      Array.from(edgeIds).every((id) => this.hoveredEdgeIds.has(id));
    if (samePrimary && sameEdges) return;

    this.hovered = entity;
    this.hoveredEdgeIds = new Set(edgeIds);
    this.applyEmphasis();
    this.renderer.domElement.style.cursor = entity ? 'pointer' : '';
    if (!samePrimary) this.callbacks.onHover?.(entity);
  }

  private commitSelection(entity: SelectedEntity, notify: boolean): void {
    if (sameEntity(entity, this.selected)) {
      if (notify) this.callbacks.onSelect?.(entity);
      return;
    }

    this.selected = entity;
    this.applyEmphasis();
    this.updateReticleTarget();
    if (notify) this.callbacks.onSelect?.(entity);
  }

  private applyEmphasis(): void {
    const hoveredNodeId = this.hovered?.kind === 'node' ? this.hovered.id : null;
    const selectedNodeId = this.selected?.kind === 'node' ? this.selected.id : null;
    const focusedNodeId = hoveredNodeId ?? selectedNodeId;

    let neighborIds: Set<string> | null = null;
    if (focusedNodeId !== null) {
      neighborIds = new Set<string>([focusedNodeId]);
      for (const edge of this.topology.edges) {
        if (edge.from === focusedNodeId) neighborIds.add(edge.to);
        else if (edge.to === focusedNodeId) neighborIds.add(edge.from);
      }
    } else if (this.hoveredEdgeIds.size > 0) {
      neighborIds = new Set<string>();
      for (const edge of this.topology.edges) {
        if (this.hoveredEdgeIds.has(edge.id)) {
          neighborIds.add(edge.from);
          neighborIds.add(edge.to);
        }
      }
    }

    for (const node of this.nodes) {
      const isHovered = node.id === hoveredNodeId;
      const isSelected = node.id === selectedNodeId;
      const isDimmed = neighborIds !== null && !neighborIds.has(node.id);
      node.setEmphasis(isHovered, isSelected);
      node.labelElement.classList.toggle('is-hovered', isHovered);
      node.labelElement.classList.toggle('is-selected', isSelected);
      node.labelElement.classList.toggle('is-dimmed', isDimmed);
    }

    this.edges.setFocusedNode(focusedNodeId);
    this.edges.setHoveredEdges(this.hoveredEdgeIds);
    this.edges.setSelected(this.selected?.kind === 'edge' ? this.selected.id : null);
  }

  private updateReticleTarget(): void {
    if (this.selected?.kind !== 'node') {
      this.reticle.group.visible = false;
      return;
    }

    const node = this.nodeById.get(this.selected.id);
    if (!node) {
      this.reticle.group.visible = false;
      return;
    }

    this.reticle.group.position.set(
      node.group.position.x,
      ISO_LAYOUT.reticleHeight,
      node.group.position.z,
    );
    this.reticle.group.scale.set(node.footprint.width + 0.55, 1, node.footprint.depth + 0.55);
    this.reticle.group.visible = true;
    this.updateReticleColor();
  }

  private updateReticleColor(): void {
    const status =
      this.selected?.kind === 'node'
        ? (this.nodeStatuses.get(this.selected.id) ?? 'unknown')
        : 'unknown';
    const alert = status === 'down' || this.telemetry.isIncidentActive();
    this.reticle.material.color.setHex(
      alert ? this.palette.selectionAlert : this.palette.selection,
    );
  }

  private syncTelemetryState(): void {
    for (const node of this.nodes) {
      const status: NodeVisualStatus =
        this.telemetry.getNodeState(node.id)?.status?.value ?? 'unknown';
      if (this.nodeStatuses.get(node.id) === status) continue;

      this.nodeStatuses.set(node.id, status);
      node.setStatus(status);

      if (this.selected?.kind === 'node' && this.selected.id === node.id) {
        this.updateReticleColor();
      }
    }
  }
}
