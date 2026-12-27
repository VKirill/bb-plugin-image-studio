# Active Model Catalog & Prompt Templates

Always check active gateways and enabled models with `bb image-studio models --json` when unsure. Never put aspect ratio (`16:9`) or resolution (`2K`) inside the prompt text — those are API parameters.

## 1. Gateway Routing Matrix

| Model ID | Primary Gateway | Fallback | Strengths & Role |
| --- | --- | --- | --- |
| `nano-banana-3` | **OpenLux** (`$0.0095` 1K) | `kie` (`$0.02`) → `fal` (`~$0.04`) | **Default workhorse:** portraits, edits, native RGBA transparency, layer decomposition, `SVG_LAYERING`, PBR maps (`0.999` IoU), UV repaint (`99.8%` coverage), 2D/2.5D sprites |
| `muse-image-2` | **`kie`** (`$0.005`, 1K/2K) | `fal` (`$0.01`) | Meta Muse Image 2: fast photorealism, crisp typography, multi-reference edits (up to 10 refs, `@Image1…@Image10` on kie), custom `exactSize` up to 4.6 MP |
| `muse-image` | **OpenLux** (`$0.00441`) | `fal` (`$0.01`, **never kie**) | Ultra-cheap flat illustrations, literal object/price-tag layouts, auto-fallback on OpenLux 5xx/timeout (88.2% uptime) |
| `qwen-image-2.1` | **`kie` only** | `wan-2.7` | **Default for 18+ adult content** (`nsfw_checker: false`, `enhance_prompt: false`, max 4 refs in auto) |
| `wan-2.7` | `kie` (9 refs) | `fal` (4 refs) | **Fallback for 18+ adult content**, multi-ref plain-sentence scenes |
| `nano-banana-2.1` / `nano-banana-pro` | `kie` | `fal` | Legacy Banana compatibility (OpenLux routes `nano-banana-3` and `muse-image` only) |
| `gpt-image-2.5-flare` / `sunburst` *(opt-in)* | Preferred | Alternate | Dense editorial typography, up to 16 refs |
| `flux-2-pro` *(opt-in)* | Preferred | Alternate | Analog film aesthetics, JSON multi-subject briefs (no negatives) |
| `seedream-5` *(opt-in)* | Preferred | Alternate | Native Cyrillic/multilingual posters & infographics |
| `grok-imagine` *(opt-in)* | Preferred | Alternate | Copy-space ads, physical packaging type (max 5 refs) |

---

## 2. Primary Model Prompt Templates

### Nano Banana 3 (`nano-banana-3`) — Default

Natural design brief, fixed clause order, zero tag soup. Full studio recipes (RGBA, Layers, PBR, SVG, Sprites) live in [studio-nb3.md](studio-nb3.md).

- **Create:** `Subject:` → `Composition:` → `Action:` → `Location:` → `Style:` → optional `Text: "quoted"`.
- **Edit:** `Action: [single change].` + `Constraints: keep [face / pose / clothes / background / transparent alpha] identical.`

### Muse Image 2 (`muse-image-2`) & Muse Image (`muse-image`) — Literal Scenes, Typography & Edits

`muse-image-2` routes via **kie.ai** (`muse/image-2-0`, `$0.005` at 1K/2K, up to 10 `images` referenced as `@Image1…@Image10`) and **fal.ai** (`meta/muse-image-2` & `meta/muse-image-2/edit`, `$0.01`, up to 10 refs, custom `exactSize` up to 4.6 MP); `muse-image` defaults to OpenLux with fal.ai fallback. Both plan layout literally; unmentioned details stay fixed.

- **Create:** `Scene: [named objects & materials].` / `Light: [plain source].` / `Camera: [angle].` / optional `Text: "quoted" on [object].`
- **Edit:** `Change: [single scoped instruction].` / `Keep: [everything else] unchanged.`

### Qwen Image 2.1 (`qwen-image-2.1`) — 18+ Default (`kie` only)

Describe the finished image directly (no negative prompts, no long reference lists; plugin disables `enhance_prompt`).

- **Create:** `[Shot] of [subject, materials] in [place]. Light [source]. Camera [angle]. Text: "[exact wording]".`
- **Edit:** `Change only [named part] to [new state]. Keep [the rest] the same.`

### Wan 2.7 (`wan-2.7`) — 18+ Fallback

Plain English or Chinese sentences; name `Image 1…N` explicitly on edits.

- **Create:** `[Subject and action] in [place]. Style: [photograph / illustration], [light], [mood].`
- **Edit:** `In Image 1, change [named part] to [new state]. Keep [the rest] the same.`

---

## 3. Opt-In Models (Only When Enabled in Settings)

- **GPT Image 2.5 (`flare` fast / `sunburst` dense text):** `Purpose:` → `Subject:` → `Materials:` → `Light:` → `Camera and frame:` → `Text: "once"` → `Exclude: no extra text`. Edit: `Change:` + `Keep:`.
- **FLUX.2 Pro:** Positive phrasing only (no negative prompts — write `"sharp focus throughout"`, `"empty street"`). Front-load subject (30–80 words), name camera/lens/film (`Kodak Portra 400, 50mm`), attach `#HEX` to named objects (`ceramic mug #1B6B6F`).
- **Seedream 5.0 Pro:** Photographer brief (`Subject / Camera / Light / Finish / Text`) or grid layout brief (`Format / Title / Regions / Style`). Native Cyrillic text.
- **Grok Imagine 2.0:** Close all gaps (object material + camera + empty copy band + largest-first quoted text with surface treatment). Max 4 key constraints per turn, max 5 input images.
