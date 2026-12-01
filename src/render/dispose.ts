/**
 * GPU resource disposal for object subtrees that are owned by a race field.
 *
 * Detaching a car from the scene graph stops it being rendered, but its
 * geometries, materials and canvas textures stay alive in the renderer until
 * the page reloads. Players restart and quit back to the menu dozens of times
 * per session, and each car is built from ~40 meshes plus a canvas name tag, so
 * tearing a field down without disposal leaks real GPU memory cycle after
 * cycle.
 *
 * This only walks the subtree passed in. Every resource inside a car subtree is
 * created per car by the factory (makeCarMesh / makeShieldMesh /
 * makeNameTag); the shared track, terrain and item-box resources live outside
 * it and are never touched.
 */

import * as THREE from 'three';

export function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((node) => {
    const obj = node as THREE.Mesh & { isSprite?: boolean };

    // Sprites share one module-level quad geometry in three.js; disposing it
    // would yank the geometry out from under every other sprite. Their own
    // material (and the name-tag canvas texture) is what we release.
    if (obj.geometry && !obj.isSprite) {
      obj.geometry.dispose();
    }

    const material = obj.material as THREE.Material | THREE.Material[] | undefined;
    if (!material) return;
    const mats = Array.isArray(material) ? material : [material];
    for (const mat of mats) {
      // Material texture slots (map, emissiveMap, ...) own their GPU uploads.
      for (const value of Object.values(mat)) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      mat.dispose();
    }
  });
}
