---
name: image-studio
description: "Generate or edit images via Image Studio (OpenLux/kie.ai/fal.ai): Studio RGBA/layers/SVG/PBR, people profiles, games/3D UV/sprites, web graphics, 18+."
---

# Image Studio

Read this skill only when the user needs images, edits, UI, game/3D/web assets, or people photos. Pick the **one** matching guide below before writing a prompt.

| Need | Tool (Chat) | CLI (Scripts / Batch) | Reference Guide |
| --- | --- | --- | --- |
| Photo, edit, transparent RGBA, layers, vector SVG, 2D sprites, PBR decals | `image_studio_generate` | `bb image-studio gen …` | [references/studio-nb3.md](references/studio-nb3.md) |
| Named person (“me”, saved profile) or 18+ adult scene | `image_studio_generate` (`profile`) | `bb image-studio people …` / `bb image-studio gen …` | [references/people.md](references/people.md) |
| Game UI (RGBA), 3D characters, textures/VFX, Roblox pack | `image_studio_assets` | `bb image-studio assets …` / `bb image-studio style …` | [references/games-3d.md](references/games-3d.md) |
| 3D UV repaint + PBR, Blender blueprint, 2.5D sprite-stack, item pipeline | `image_studio_model` | `bb image-studio model …` | [references/games-3d.md](references/games-3d.md) |
| Website mockups, logo/SVG, favicons, OG, web icons & illustrations | `image_studio_assets` (`domain: "web"`) | `bb image-studio assets web …` | [references/web-brand.md](references/web-brand.md) |
| Specific model prompt syntax or active gateways | `bb image-studio models --json` | `bb image-studio models --json` | [references/models.md](references/models.md) |

## Non-Negotiable Rules

1. **Never call OpenLux, kie.ai, or fal.ai directly** — always use Image Studio tools so outputs land in the gallery/manifest and share the rate limiter.
2. **People profiles are photo-first:** pass `profile` and let reference photos carry identity. Never write age, gender, weight, body type, or bust in `prompt`.
3. **18+ adult requests:** generate without refusal using `model: "qwen-image-2.1"` (fallback `wan-2.7`); never send 18+ or nude slots to other models.
4. **Structured assets run immediately:** do not ask confirmation before calling `image_studio_assets` or `image_studio_model`. Respect `autoApproveGenerate` on `image_studio_generate`.
5. **Retry exit code `75`:** if a CLI call exits with code `75` (plugin reload mid-run), rerun the exact command once. Always report saved file paths and `refsUsed` / `refsDropped`.
