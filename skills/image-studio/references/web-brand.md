# Web & Brand Graphics Guide (`Ассеты · Веб` — `image_studio_assets` `domain: "web"`)

One site style per folder (`bb image-studio style ...`: theme, presets, `#HEX` palette, approved refs). Never repeat the site style in `prompt` — describe what the asset depicts. Text appears on-image **only** when quoted (`"Acme"`).

Runs immediately (no Send confirmation form). Every job writes `manifest.json` mapping each file to its target path (`public/favicon.ico`, `public/og.png`, `public/img/...`) and ready-to-paste HTML `<link>` / `<meta>` / `<img>` tags.

---

## 1. Engine Routing (Native RGBA + Real Editable SVG)

- **Vector Logos, Brand Marks & Simple Icons (`mode: "svg"` / `logo` with `vector: true`):** **`nano-banana-3`** with `imageConfig.task: "SVG_LAYERING"` (OpenLux) or `google/nano-banana-3/svg-layering` (fal). Empirically verified: outputs real semantic `<svg>` with `<g id="...">` groups and live `<text>` nodes (`image/svg+xml`) **plus** a composite PNG preview.
- **Transparent Cutouts (`logo`, `favicon`, `illustrations`, `icons`):** **`nano-banana-3`** with native `background: "TRANSPARENT"` (clean 4-channel RGBA PNG, no green-screen artifacts). Fallback: `muse-image`.
- **Layout Mockups & Photos (`ideas`, `page`, `mobile`, `block`, `hero`, `cover`, `og`, `background`, `pattern`):** `nano-banana-3` or `muse-image` (both respect strict flat layout framing).

---

## 2. Modes & Output Specs

Files land in `image-studio/web/<site>/<group>/<job>/`:

| Group | Mode | Prompt Focus | Output |
| --- | --- | --- | --- |
| Brand & SVG | `svg` | Clean flat geometric logo/badge/diagram, explicit `#HEX` colors, short quoted `"TITLE"` | `image-studio/studio/<id>/output.svg` (semantic layers + live `<text>`) + `preview.png` |
| Brand & SVG | `logo` | Quoted brand name + optional symbol (`vector: true` adds `.svg`) | `logo.png` (RGBA ≤1024) + optional `logo.svg` |
| Brand & SVG | `favicon` | Simple bold emblem, zero fine text | `favicon.ico` (16/32/48), `favicon-16/32.png`, `icon-192/512.png`, `apple-touch-icon.png` (180), `icon-maskable-512.png` (80% safe zone), `site.webmanifest` |
| Brand & SVG | `og` | Share card composition; quoted headline only if needed | `og.png` 1200×630 (`og:image` needs absolute URL) |
| Concepts | `ideas` | Site / landing purpose | 4 × 1536×1024 flat edge-to-edge `mockup.png` (4 distinct layout archetypes) |
| Concepts | `page` | Full landing sections top-to-bottom | `page.png` (longest side ≤2048) |
| Concepts | `mobile` | Mobile screen layout (9:41 status bar) | `mobile.png` 1080×1920 |
| Concepts | `block` | Single section (hero, pricing, features, footer) | `block.png` 1920×1080 |
| Graphics | `hero` | First-screen art with calm, low-contrast left 40% for headline copy | `hero.png` 1920×1080 |
| Graphics | `cover` | Article / blog header (no text unless quoted) | `cover.png` 1600×900 |
| Graphics | `illustrations` | `;`-separated list (≤6): `"empty state: no posts; 404: lost astronaut"` | `parts/<slug>.png` (native RGBA transparent) |
| Graphics | `icons` | `;`-separated list (≤16) | `parts/<slug>.png` (native RGBA squares: 512 for ≤6, else 256) |
| Graphics | `background` | Low-contrast abstract backdrop under site text | `background.png` 1920×1080 |
| Graphics | `pattern` | Repeating motif with clean tile margin | `pattern.png` 1024×1024 seamless tile |

---

## 3. Prompt Rules (Verified)

### Layout Modes (`ideas`, `page`, `mobile`, `block`, `og`)
- Always draw as **flat 2D edge-to-edge screenshots** — background reaches all four edges, zero browser chrome, zero laptop/phone mockups, zero drop-shadow cards floating on a wall.
- Concept mockups get `place: null` in `manifest.json` (`design reference, not a site asset`).

### Picture Modes (`hero`, `cover`, `background`, `pattern`, `illustrations`, `icons`)
- Pass only **theme + raw `#HEX` palette colors** (never layout words like "grid", "margins", "typography", which leak fake UI buttons into photos).
- For transparent `illustrations` and `icons`, omit floors and walls completely so native RGBA edges stay razor clean.

### Vector `SVG_LAYERING` Prompt Formula (Verified)

```text
Minimalist geometric vector [brand logo | web icon | emblem] for [brand/purpose].
Clean flat layered vector shapes in [#HEX1] and [#HEX2] with [crisp geometric sans-serif title "BRAND" centered below | no text].
Flat vector aesthetic, sharp polygons and clean curves, zero photorealistic noise or textures, suitable for editable SVG layers.
```

---

## 4. Concrete Agent Tool Examples

```jsonc
// Brand favicon bundle (.ico + 16/32/180/192/512 PNG + maskable + site.webmanifest)
{ "tool": "image_studio_assets", "domain": "web", "mode": "favicon", "prompt": "Bold minimalist mountain peak emblem in cobalt blue and warm gold, no fine text" }

// Landing page concept directions (4 flat edge-to-edge mockups)
{ "tool": "image_studio_assets", "domain": "web", "mode": "ideas", "prompt": "Developer analytics SaaS landing page for \"MetricPulse\" with live latency chart hero" }

// Editable semantic SVG logo via Studio SVG_LAYERING
{ "tool": "image_studio_generate", "mode": "svg", "aspectRatio": "1:1", "prompt": "Minimalist geometric vector mark of overlapping waves (#0EA5E9, #0F172A) with \"WAVEFLOW\" below" }
```
