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

### E. End-to-End 3D Weapon / Hero Prop Workflow (Nano Banana 3 + Blender MCP + 2K PBR UV)

Empirically verified sequence for building an intricate 3D weapon or hero prop (e.g., Viking battle axe with hanging charms/accessories) from zero to packed `.blend` + `.glb`:

| Step | Tool / Command | Why This Order |
| --- | --- | --- |
| **1. Concept Art (RGBA)** | `bb image-studio gen "<prompt>" --mode chat-layers --transparent --aspect 1:1 --resolution 1K --thinking medium` | Locks silhouette, ornament style, materials, and hanging parts. Request **straight-on orthographic side profile**, blade/tip right, generous empty margins, flat diffuse light, zero floor/hands/shadows. |
| **2. 4-View Orthographic Blueprint** | `bb image-studio gen "<prompt>" --mode chat-layers --image <concept.png> --aspect 16:9 --resolution 2K --thinking high` | Generates aligned **`SIDE L \| SIDE R \| FRONT \| BACK`** views with horizontal dashed alignment lines — reveals wedge taper (`FRONT`), back seam (`BACK`), reverse engraving (`SIDE R`), and charm drape offset before modeling. |
| **3. Interactive 3D Modeling & Native UV Seams (Blender MCP)** | Connect to live Blender via **`mcp-for-blender`** (`127.0.0.1:9876`); visually inspect 3 angles (`side`, `front`, `3/4`) and iterate | Never model blind. Start clean with `bpy.ops.wm.read_homefile(use_empty=True)` (never `read_factory_settings`, which disables the MCP addon). In Blender 5.x MCP timer callbacks use `bmesh` + `bpy.data` directly (avoid `bpy.context.active_object` / `bpy.context.screen` / `export_scene.gltf`). Assign distinct **semantic material slots** with realistic base colors (`blade_iron`, `collar_bronze`, `haft_wood`, `grip_leather`, `charm_*`) before joining. **CRITICAL UV rules:** (1) delete hidden interior shaft faces covered by collars/grips so Cycles does not bake dark AO inside overlaps and small hero islands get ~40% more texel density; (2) **never let `Smart UV Project` chop cylinders** — mark **1 single vertical seam (`e.seam = True`) on the hidden rear spine (`-X`)** for collars, hafts, grips, and pommels + `uv.unwrap(method='CONFORMAL')` so each wraps as **1 continuous horizontal rectangle** with zero front seam, while planar/sharp parts (blade faces, charms) unwrap flat; (3) verify with `blender-asset-qa/scripts/qa_check.py` (macOS: `BLENDER_EXE=/Applications/Blender.app/Contents/MacOS/Blender`). |
| **4. UV Pack & Color Guide** | `Blender --background --python blender/texture_uv.py -- prepare <model.blend> <uv_dir> --size 2048` | Preserves your clean manual `UVMap` (`layer_usable(active)`), packs islands cleanly, and bakes `guide.png` (2048×2048), `mask.png`, `parts.json` (hex → material table), and `model.blend`. Always visually inspect `guide.png` before spending tokens on Step 5. |
| **5. Two-Wave NB3 `2K` PBR Maps** | **Wave 1 (Albedo):** `--mode chat-layers --image guide.png --image concept.png --aspect 1:1 --resolution 2K --thinking medium`<br>**Wave 2 (Normal + Roughness in parallel):** `--image color.png --aspect 1:1 --resolution 2K --thinking medium` | Wave 1 maps every `#HEX` from `parts.json` to its material in `concept.png` with strict pure `#000000` background lock (~45s, pixel-locked 1:1). Wave 2 derives OpenGL Y+ `normal.png` (`#8080FF` flat, engraved runes/braids/seams in RGB) and monochrome `roughness.png` (dark = polished metal/bone, mid = iron/leather, bright = matte wood/cords/patina) directly from `color.png`. |
| **6. Apply PBR & Export `.glb`** | `Blender --background --python blender/texture_uv.py -- apply <uv_dir> color.png preview.png --normal normal.png --roughness roughness.png` (pass `<uv_dir>` folder, not `model.blend`) | Wires `Base Color` (sRGB), `Normal` (`Non-Color` → `ShaderNodeNormalMap`), and `Roughness` (`Non-Color`) into `Principled BSDF`, packs all maps into `model.blend`, and renders 4-view `preview.png`. Export final `.glb` via headless `bpy.ops.export_scene.gltf(..., export_format='GLB')` for Godot / Roblox / Unity / Unreal. |

#### Verified Prompt Templates for Steps 2 & 5

```text
# Step 2 — 4-View Orthographic Blueprint (pass Concept Art as Image 1, 16:9 2K HIGH)
Technical 4-view orthographic weapon modeling blueprint sheet based strictly on Image 1, laid out horizontally in 4 equal columns on a clean neutral light gray background (#E8EAEF) with thin horizontal dashed alignment guide lines across all four views:
Column 1: LEFT SIDE orthographic view; Column 2: RIGHT SIDE orthographic view; Column 3: FRONT orthographic view (showing blade wedge thickness and hanging charms); Column 4: BACK orthographic view (showing spine/socket seam).
Strict orthographic projection with zero perspective distortion, exact matching heights and proportions across all four views, crisp clean studio lighting, no floor shadows, no extra props.

# Step 5 Wave 1 — UV Albedo (pass guide.png as Image 1, concept.png as Image 2, 1:1 2K MEDIUM)
Image 1 is the LAYOUT: a 3D model UV texture atlas laid flat on a pure black (#000000) background.
Each colored island is a surface piece of [weapon]: [paste exact #HEX = material description from parts.json].
Image 2 is the DESIGN REFERENCE showing the exact hand-painted stylized PBR materials and ornaments.
Task: repaint Image 1 as a cohesive flat evenly lit diffuse albedo UV texture matching Image 2 (zero directional lighting or baked shadows).
Constraints: keep EVERY UV island — including the smallest islands — in its exact original pixel position, shape, outline, and material zone; keep the pure black (#000000) background completely untouched; no outlines, frames, text, or perspective.

# Step 5 Wave 2 — Normal & Roughness (pass color.png as Image 1, 1:1 2K MEDIUM, run in parallel)
Normal: Generate a pixel-aligned OpenGL tangent-space RGB surface normal map from Image 1. Flat facing surfaces must be neutral lavender-blue (#8080FF); engraved runes, knotwork, braids, wood grain, and leather seams encode X in red and Y+ up in green. Strip all diffuse color; keep pure black (#000000) background untouched; preserve exact 1:1 pixel alignment with zero shift.
Roughness: Generate a pixel-aligned grayscale PBR roughness map from Image 1. Darker grays (#353535-#555555) for polished steel edges and bone; mid grays (#707070-#909090) for hammered iron and oiled leather; brighter grays (#B0B0B0-#D8D8D8) for matte wood, cords, and recessed patina. Pure monochrome grayscale only; keep pure black (#000000) background untouched; exact 1:1 pixel alignment.
```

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
