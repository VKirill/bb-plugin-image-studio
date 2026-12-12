# Studio & Nano Banana 3 — Verified Production Guide

Empirically verified on `gemini-nano-banana-3` (OpenLux `Discounted-Banana-1`, `kie.ai`, `fal.ai`).

## 1. Gateway Endpoints & Parameters

| Feature | OpenLux (`v1beta` REST) | `kie.ai` (`POST /api/v1/jobs/createTask`) | `fal.ai` (`queue.fal.run`) |
| --- | --- | --- | --- |
| Base generate / edit | `POST /v1beta/models/gemini-nano-banana-3:generateContent` | `model: "nano-banana-3"` | `google/nano-banana-3` |
| Native RGBA alpha | `generationConfig.imageConfig.background: "TRANSPARENT"` | `input.background: "transparent"` | `input.background: "transparent"` |
| Resolution / Exact px | `imageConfig.imageSize`: `"1K" \| "2K" \| "4K" \| "8K"` **OR exact `"WIDTHxHEIGHT"`** (verified: `"512x512"`, `"1200x630"` in ~9s!) | `input.resolution`: `"1K" \| "2K" \| "4K" \| "8K"` | `input.resolution`: `"1K" \| "2K" \| "4K" \| "8K"` |
| Aspect ratios (14) | `1:1, 16:9, 9:16, 4:3, 3:4, 2:3, 3:2, 4:5, 5:4, 1:4, 4:1, 1:8, 8:1, 21:9` | Same + `"auto"` | Same |
| Thinking depth | `generationConfig.thinkingConfig.thinkingLevel`: `"MINIMAL" \| "MEDIUM" \| "HIGH"` *(Note: `"LOW"` returns HTTP 400!)* | Managed server-side | `input.thinking_level`: `"minimal" \| "medium" \| "high"` |
| Hard mask inpaint | `parts[].imageMetadata.referenceType`: `"BASE_IMAGE"` + `"MASK"` (binary PNG: white=edit, black=keep) | `mask_url` (not with `transparent`) | `mask_url` / base + mask |
| Layer decomposition | Prompt-driven on base endpoint (returns 3–6 parts) | `model: "nano-banana-3-layer-decomposition"` (`num_layers: 3..6`) | `google/nano-banana-3/layer-decomposition` |
| Vector SVG layers | `imageConfig.task: "SVG_LAYERING"` (`parts[0]` = `image/svg+xml`, `parts[1]` = PNG) | Not exposed yet (use OpenLux or fal) | `google/nano-banana-3/svg-layering` |
| Object cutout | Prompt-driven with `background: "TRANSPARENT"` | `model: "nano-banana-3-segment"` | `google/nano-banana-3/segment` |
| Upscale | `task: "UPSCALE"` returns 503 on `Discounted-Banana-1` — **route upscale to `kie.ai` (`nano-banana-3-upscale`)** or prompt-restore at `2K`/`4K` | `model: "nano-banana-3-upscale"` (`2K`/`4K`/`8K`) | `imageSize` / upscale |

### Verified Runtime Rules

- **Allowed `thinkingLevel` values:** ONLY `"MINIMAL"`, `"MEDIUM"`, `"HIGH"` (`"LOW"` returns HTTP 400 on `gemini-nano-banana-3`!).
  - `"MINIMAL"`: fastest (~7–12s) for drafts, simple sprites, and quick edits.
  - `"MEDIUM"` (default): ~19–36s, best balance for UV repainting (`99.8%` island coverage) and multi-ref edits.
  - `"HIGH"`: complex UI grids, dense typography, PBR maps, and `SVG_LAYERING`, with retry on `502`/`503`/`504`/`429` (150s timeout for 1K–4K; 300s+ for 8K).
- **Never combine `thinkingBudget` with `thinkingLevel`:** Gemini 3 rejects payloads containing both.
- **Response parsing (`OpenLux`):** `candidates[0].content.parts` may start with `thought: true` text parts — ignore them and inspect `inlineData.mimeType` (`image/png`, `image/jpeg`, `image/svg+xml`). Never assume opaque outputs are PNG.
- **Reference image cap:** up to 14 images (`source pictures + profile refs`).
- **Upscale (`task: "UPSCALE"`):** fast 2K/4K/8K upsampling that preserves original art & text, **but ruins pixel art** (never use AI upscale on pixel-art sprites — integer nearest-neighbor scale instead!).
- **Hard Mask Inpaint (`BASE_IMAGE` + `MASK`):** pass 1 base image + 1 binary PNG mask (white = edit zone, black = preserved; max 2K input). Works cleanly on OpenLux while preserving RGBA alpha (`24.8s`).
- **Doodle / Circle Markup:** drawing circles or arrows + handwritten notes directly on an input image lets NB3 extract circled objects (clean background plate + separate RGBA cutouts) or execute the sketched edit.

---

## 2. Core Prompt Structure (Not Tag Soup)

Never write diffusion tag soup (`masterpiece, 8k, trending on ArtStation`, `(word:1.3)`). Write a structured design brief in fixed order:

```text
Subject: [what / who, materials, exact #HEX colors on named parts].
Composition: [shot size, camera angle, lens or orthographic projection].
Action: [what is happening (create) OR the single edit (edit)].
Location: [setting, surfaces — OMIT floors/backdrops when background is TRANSPARENT].
Style: [photograph / hand-painted game art / flat vector], [light source and direction].
Text: [quoted "exact strings" with placement and weight — omit if none].
Constraints: [what must stay identical on edits; explicit layout locks].
```

### Iterative Chat Edits (The "Keep Clause")

One turn = **one focused edit**. Always name what changes **and** what stays identical:

```text
Action: place a tiny navy-blue wizard hat with a gold band tilted slightly on top of the fox's head.
Constraints: keep the fox's face, ears, eyes, orange fur, sitting pose, dark outline style, and fully transparent RGBA background completely identical.
```

Verified: with `background: "TRANSPARENT"`, iterative edits preserve die-cut outlines and native 4-channel alpha (77.3% transparent in 19.4s).

---

## 3. Studio Mode Recipes (All Empirically Verified)

Canonical RPC `studio_run` modes are `chat-layers`, `sprites-2d`, `sprite-stack`, `pbr-decals`. CLI shorthands map as: `layers` → `chat-layers`, `sprites` → `sprites-2d`, `stack` → `sprite-stack`, `pbr` → `pbr-decals` (`svg` CLI also maps to `chat-layers` with `svgLayering: true`).

### A. Native Transparent Cutouts (`transparent: true`)

- Always pass `background: "TRANSPARENT"` (`output_format: "png"`).
- **Ban floor/wall words** in the prompt — floors fight clean alpha edges.
- Specify contact shadow only when desired (`soft semi-transparent contact shadow underneath`), else request `zero cast shadow, no floor plane`.

### B. Layer Decomposition (`mode: "chat-layers"`, CLI: `layers`)

- Name **every** layer explicitly; unnamed objects stay baked into the background.
- Prompt formula:

```text
Decompose the scene into [3..6] aligned, full-canvas independent layers:
1) Background environment (reconstruct hidden areas behind foreground objects cleanly).
2) [Midground element] on a fully transparent RGBA background.
3) [Foreground element] on a fully transparent RGBA background.
Constraints: exact 1:1 pixel alignment across all layers; identical camera, lighting, and perspective.
```

### C. PBR Decals & Material Maps (`mode: "pbr-decals"`, CLI: `pbr` — Verified `0.999` Silhouette IoU)

Always generate in **two waves** (never ask for 4 tiny quadrants in one image — you lose 75% resolution):

1. **Wave 1 — Albedo (RGBA PNG, `background: "TRANSPARENT"`):**

```text
Isolated top-down orthographic game decal of [material & subject], centered with generous transparent margin on all sides.
Flat diffuse albedo lighting: even overcast top light, zero directional cast shadows, zero specular glare.
Fully transparent RGBA background, no floor plane.
```

2. **Wave 2 — 3 parallel edits passing `albedo.png` as Image 1** (plus free `mask.png` extracted directly from `albedo.png` alpha channel):

- **Normal Map (OpenGL Y+ green-up):**
```text
Generate a pixel-aligned OpenGL tangent-space RGB surface normal map from Image 1. Flat facing surfaces must be neutral normal-map lavender-blue (#8080FF), raised bevels and ridges encode X in red and Y+ up in green, cracks slope inward. Strip all diffuse color, moss, dirt, and lighting completely.
Constraints: preserve the exact 1:1 pixel silhouette, grooves, cracks, and canvas alignment of Image 1 with zero shift or scaling.
```

- **Depth / Height Map (grayscale):**
```text
Generate a pixel-aligned grayscale height/depth map from Image 1. Pure black (#000000) for empty background and deepest carved grooves/cracks, mid-gray for flat face, bright white (#FFFFFF) for highest raised rim and thickest relief. Pure monochrome grayscale only, zero color, zero cast shadows.
Constraints: preserve the exact 1:1 pixel silhouette, grooves, cracks, and canvas alignment of Image 1 with zero shift or scaling.
```

- **Roughness Map (grayscale):**
```text
Generate a pixel-aligned grayscale PBR roughness map from Image 1. Darker grays (#303030–#606060) for smooth worn polished areas, brighter grays (#B0B0B0–#F0F0F0) for dry matte dust/moss/cracks, pure black (#000000) outside the silhouette. Pure monochrome grayscale only.
Constraints: preserve the exact 1:1 pixel silhouette and alignment of Image 1 with zero shift or scaling.
```

### D. 2D Sprite Animation Strip (`mode: "sprites-2d"`, CLI: `sprites` — Verified `1344×756` RGBA)

- Pass `aspectRatio: "16:9"` (for 4–6 frames in 1 row) or `"1:1"` (for 2×2 / 3×3 sheets) with `background: "TRANSPARENT"`.
- Prompt formula:

```text
2D [side-view platformer | top-down | isometric] game sprite sheet of [character + outfit]: [N]-frame [walk | run | jump | idle | attack] cycle arranged in one single horizontal row of [N] evenly spaced frames from left to right, facing right.
Consistent character height, proportions, and ground baseline across all [N] frames, crisp outlines, [art style].
Fully transparent RGBA background, wide empty margins between frames, no grid lines, no text, no ground floor.
```

### E. Editable Vector Graphics (`mode: "chat-layers" + `svgLayering`, CLI: `svg` — Verified `SVG_LAYERING`)

- Pass `imageConfig.task: "SVG_LAYERING"` (OpenLux) or `google/nano-banana-3/svg-layering` (fal).
- **Critical distinction (empirically verified):**
  - **From text prompt alone:** generates **true scalable vector paths** (`<polygon>`, `<path>`, `<rect>`) with semantic `<g id="...">` groups and live `<text>` nodes (`1.6–480 KB`).
  - **From an existing raster image:** decomposes into an **SVG container of stacked RGBA PNG layers** (`2.8–12.6 MB`, great for moving layers/shadows/text, NOT scalable vector paths — and exceeds 131K tokens on pixel art!).
- Request clean flat vector geometry, explicit `#HEX` brand colors, and short quoted `"TEXT"` labels.
