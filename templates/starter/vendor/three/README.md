# Vendored Three.js r170

Copied unchanged from the npm package `three@0.170.0` (MIT, see `LICENSE`), so scenes render without internet:

- `build/three.module.min.js`
- the parts of `examples/jsm/` that the starter uses or the references mention, with everything they import:
  post-processing (EffectComposer, RenderPass, UnrealBloomPass, OutputPass, ShaderPass, BokehPass), RoomEnvironment,
  GLTFLoader and RGBELoader.

Need another addon? Copy it (and the relative files it imports) from the same version into `examples/jsm/`:

```bash
npm pack three@0.170.0 && tar xzf three-0.170.0.tgz
cp package/examples/jsm/loaders/FBXLoader.js vendor/three/examples/jsm/loaders/
```

Or map just that file to the CDN in the import map (a longer key wins over `three/addons/`):

```json
"three/addons/loaders/FBXLoader.js": "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/loaders/FBXLoader.js"
```
