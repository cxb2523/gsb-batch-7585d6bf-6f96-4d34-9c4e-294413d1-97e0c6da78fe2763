---
"pixi-marrow": patch
---

Instanced views that share a pool of data textures now draw right on the first frame after the pool grows. A slot a view gave back shows no page of it to the next view.

- A pool that grows takes new pose and palette textures. Their first flush covers every texel. So what the slots hold before the grow reaches the GPU. Before, only the stretch written after the grow was uploaded, and the earlier slots drew without their bones and colors.
- Giving a slot back writes "no entry" into every slot of the skeleton in its palette texel. It forgets the page it showed too. A view that takes the slot from the free list shows nothing until it shows its own entries. Before, it could show the atlas page of the view before for a frame.
- Both notes ride the frame's one stretch per texture. A frame that wrote to a texture still uploads one range. The old textures still wait for the render that bound them to end.
