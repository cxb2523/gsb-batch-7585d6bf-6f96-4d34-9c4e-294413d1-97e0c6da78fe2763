---
"@canvas-tile-engine/renderer-canvas": patch
"@canvas-tile-engine/renderer-server": patch
---

Fix the static layer (`drawStaticRect`, `drawStaticCircle`, `drawStaticImage`) cache and layer lifecycle. Re-registering with the same `cacheKey` now removes the previous registration's blit callback before adding the new one and replaces its offscreen bitmap, so the two can no longer paint on top of each other. `removeDrawHandle`, `clearLayer`, and `clearAll` release the offscreen canvases of the removed static layers while leaving other cache keys untouched. A pixel-ratio change still re-records the cache once at the new ratio: on success the new bitmap replaces the old one, and on failure the old bitmap is kept and the re-record is not retried until the ratio changes again. Dynamic drawing, clipping, and layer order are unchanged.
