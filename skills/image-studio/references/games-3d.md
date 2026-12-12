# Games & 3D Production Guide (Unified `Ассеты · Игры` + `3D и UV`)

Every game folder shares **one unified Project Style** (`bb image-studio style ...`: theme, presets, `#HEX` palette, up to 6 approved references). Interface, characters, textures, 3D UV repaints, and Roblox store packs inside the same folder automatically inherit that style — **never repeat the global game style inside `prompt`**.

All structured game & 3D asset tools run immediately (no chat Send confirmation form).

---

## 1. Game Interface — `image_studio_assets` (`domain: "game-ui"`)

Default engine: **`nano-banana-3`** with native **`background: "TRANSPARENT"`** (zero green-screen halos; sliced directly by alpha bounding boxes). Fallback: `muse-image` with green-key chroma removal.

| Mode | Purpose | Prompt Rule | Output |
| --- | --- | --- | --- |
| `ideas` | 4 full-screen HUD / menu directions | Describe screen contents & layout only (English UI labels) | 4 × 16:9 `mockup.png` |
| `screen` | 1 mockup locked to the project style | Describe screen widgets & hierarchy | 16:9 `mockup.png` |
| `elements` | Cuttable UI sheet (`;`-separated list, quote text: `Play button "PLAY"`) | Request strict grid on **fully transparent RGBA background** with wide empty margins, zero divider lines, zero floor | `sheet.png` + `parts/*.png` + `manifest.json` (`states: true` adds `_normal/_hover/_pressed/_disabled`) |
| `kit` | Standard 2-sheet game UI kit | Optional extra theme notes | `parts/*.png` + `manifest.json` |

### Verified NB3 Element Sheet Prompt Pattern

```text
Create a clean [R]x[C] grid of [N] distinct front-facing 2D game UI elements on a fully transparent RGBA background with wide empty transparent margins between every element:
[Top-left: ... with text "PLAY". Top-right: ... with text "SHOP". ...]
Flat 2D game interface art, crisp edges, zero backdrop, no floor, no divider lines or cell boxes.
```

---

## 2. Game Characters for 3D — `image_studio_assets` (`domain: "character"`)

Prepares clean image-to-3D (Hunyuan3D / TRELLIS) and procedural/rigging references. **Never put held weapons or tools in `prompt`** — pass them in `equipment` so they are drawn on a separate sheet and never fuse into the character's arms.

| Mode | Result | Key Rules |
| --- | --- | --- |
| `ideas` | 4 concepts (front + back side by side) | May show `equipment` in hands to judge silhouette |
| `model` | `front.png` (clean input for image-to-3D) | Straight-on orthographic front, symmetric **A-pose** (arms 45° down, gaps between arms/torso and legs), empty open hands, clean transparent/white backdrop, nothing hanging between legs |
| `turnaround` | `sheet.png` + `views/front.png`, `views/back.png` | Pass `model` front image as `images[0]` to lock proportions |
| `equipment` | `parts/<item>.png` (side view, tip right) | Required `equipment` list (up to 8 `;`-separated items) |
| `accessories` | `parts/<item>.png` (3/4 view, hollow worn gear) | Separate helmets, pauldrons, wings, capes |

Body presets (`body`): `humanoid` (A-pose 2:3), `blocky` (Roblox R15 straight arms 3:4), `quadruped` (3/4 view, 4 legs apart, 3:2), `winged` (wings spread flat 4:3), `legless` (loose curve 1:1).

---

## 3. World Textures, Decals & VFX — `image_studio_assets` (`domain: "textures-vfx"`)

Engine-agnostic game surfaces & effects (works for Roblox, Godot, Unity, Unreal):

| Mode | Output | Prompt & Pipeline Rule |
| --- | --- | --- |
| `texture` | Seamless `color.png` + `normal.png` + optional `roughness.png` (1024/2048) | Flat overcast diffuse albedo, zero cast shadows, no unique landmarks; OpenGL Y+ green-up normal map |
| `decal` | Transparent `albedo.png` + `mask.png` + `normal.png` + `depth.png` + `roughness.png` | Uses the verified 2-wave NB3 PBR pipeline (`0.999` IoU, see [studio-nb3.md](studio-nb3.md)) |
| `skybox` | 6 seamless faces (`Ft/Rt/Bk/Lf/Up/Dn.png`, 1024) | 4:1 horizon band, no sun/moon (engine renders sky light), clean top/bottom fade |
| `vfx` | Transparent `parts/*.png` (256×256) | Pure white glow/smoke on native RGBA transparent background (tinted via engine `Color`) |
| `flipbook` | `flipbook.png` (1024, 2×2 or 4×4 loop) | Evenly spaced looping frames on transparent RGBA |

---

## 4. 3D Models, UV Repainting, Blueprints & 2.5D Stacking — `image_studio_model`

Runs host-side scripts (`host.ts`: Blender `texture_uv.py` and Python `sprite_stack.py`).

### A. `mode: "texture-uv"` (Direct UV Repaint + PBR — Empirically Verified `99.8%` Coverage / `0.992` IoU)

Default engine: **`nano-banana-3`** (`thinkingLevel: "MEDIUM"`, ~27s, 99.8% UV island retention — outperforms `muse-image`'s 93.9% on small islands). Fallback: `muse-image`.

1. Blender `prepare` bakes `guide.png`, `mask.png`, `parts.json` (with `ImageStudioUV`, `align_rotation`, no island outlines). Fill any deleted mesh holes (`bmesh.ops.holes_fill`) before calling `texture-uv`.
2. Pass `guide.png` as Image 1 (+ optional `concept` as Image 2). Set `projectConcept: true` **only** when the concept is straight-on in the mesh's exact pose.
3. **Verified NB3 UV Prompt Structure:**

```text
Image 1 is the LAYOUT: a 3D model UV texture atlas laid flat on a pure black background.
Each colored island is a surface piece of [subject] ([color/material mapping from parts.json]).
[Optional: Image 2 is the DESIGN REFERENCE: brief material notes.]
Task: repaint Image 1 as a cohesive hand-painted game texture (flat evenly lit diffuse albedo, [per-part paint notes placed by TOP/BOTTOM]).
Constraints: keep EVERY UV island — including the smallest islands along the edges — in its exact original pixel position, shape, outline, and base color; keep the pure black background completely untouched; do not add outlines, frames, text, or perspective.
```

4. Optional **`pbr: true`** runs Wave 2 from `color.png` in parallel to produce pixel-aligned `normal.png` (OpenGL Y+) and `roughness.png`, wired automatically into `Principled BSDF` in Blender `apply` (`model.blend` + `preview.png`).

### B. `mode: "blueprint"` (Orthographic Modeling Backdrops)

- Generates aligned orthographic views (`front`, `side`, `back`, `top`) + `views.json` (`baseline`, `heightPx`, `soft` parts in light blue clay). Wireframe is visual guide only — build real topology in Blender.
- Default engine: `nano-banana-3` (`1K` or `2K`, single clean sheet, no perspective or VFX).

### C. `mode: "sprite-stack"` (2.5D Voxel Slice Stacking — Empirically Verified Ortho Sheet)

1. Generate a 2×2 pixel-art orthographic turnaround sheet on **native transparent RGBA** (`nano-banana-3`, `1:1`, `background: "TRANSPARENT"`):

```text
Crisp pixel-art 2x2 orthographic projection turnaround sheet of [object], arranged in 4 equal quadrants with wide empty transparent gaps:
top-left is TOP-DOWN orthographic view, top-right is FRONT orthographic view, bottom-left is RIGHT SIDE orthographic view, bottom-right is BACK orthographic view.
Exact matching proportions across all four views, strict orthographic projection with zero perspective distortion, flat crisp pixel clusters, fully transparent background, no text labels, no divider lines.
```

2. Host script `sprite_stack.py` (Pillow + NumPy voxel carving) outputs `slices.png`, `normals.png`, `manifest.json`, and `viewer.html` (interactive HTML5 turntable viewer).

### D. `mode: "item"` (End-to-End Single 3D Prop)

Drives one prop from concept → blueprint → Blender mesh → `texture-uv` (+ PBR) → engine export (`GLB` / `FBX`, Roblox `fbxScale: 0.01`) with a tracked `item.json` manifest.

---

## 5. Appendix: Roblox Platform Pack — `image_studio_assets` (`domain: "roblox"`)

Use **only** for Roblox-specific storefront, monetization, and catalog formats (world textures, GUI, characters, and 3D UV live in sections 1–4 above and share the exact same game style!):

| Mode | Exact Roblox Spec | Moderation & Composition Rules |
| --- | --- | --- |
| `icon` | `icon.png` 512×512 | One hero filling 60–80%, readable at 150 px, 8% safe edge margin, max 5 elements |
| `thumbnail` | `thumbnail.png` 1920×1080 (`variants: 3–4`) | Keep bottom 15% clear (player count overlay); Roblox avatar proportions |
| `logo` | `logo.png` transparent RGBA ≤1024 | Quoted game title + emblem |
| `loading` | `loading.png` 1920×1080 | Calm center & bottom band for logo and progress bar |
| `badges` / `passes` / `products` | `parts/*.png` 512×512 **opaque squares** | Design centered inside a circle (Roblox masks to round and turns transparent edges black/white); consistent ring series |
| `items` | `parts/*.png` transparent RGBA (512 for ≤6, else 256) | Unified 3/4 top-down camera, readable at 64 px |
| `props` | `parts/*.png` on clean white | Clean inputs for image-to-3D |

Roblox moderation ban across all modes: no URLs, handles, QR codes, prices, `"FREE"`, third-party brands, or suggestive content.

---

## 6. Concrete Agent Tool Examples (`image_studio_assets` & `image_studio_model`)

```jsonc
// Game UI element sheet on native transparent RGBA + sliced parts/*.png
{ "tool": "image_studio_assets", "domain": "game-ui", "mode": "elements", "states": true, "prompt": "Play button \"PLAY\"; Shop button \"SHOP\"; HP bar; Gold coin icon; Inventory panel 4x3" }

// 3D character A-pose front (empty hands; weapons go in separate equipment sheet!)
{ "tool": "image_studio_assets", "domain": "character", "mode": "model", "body": "humanoid", "character": "fox-knight", "prompt": "Young fox knight in quilted leather doublet, light steel pauldrons, tall boots" }

// 3D UV repaint with Nano Banana 3 (default) + Normal & Roughness PBR maps wired in Blender
{ "tool": "image_studio_model", "mode": "texture-uv", "model": "assets/knight.glb", "pbr": true, "size": 2048, "prompt": "Hand-painted dark blued steel armor with warm gold edge wear and matte dark leather straps" }

// 2.5D sprite-stack via host Python script (slices.png + normals.png + viewer.html)
{ "tool": "image_studio_model", "mode": "sprite-stack", "sliceCount": 24, "voxelSize": 64, "prompt": "Medieval iron lantern glowing warm amber, crisp 32-bit pixel art" }
```
