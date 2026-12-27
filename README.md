# Image Studio for BB

[![BB Compatibility](https://img.shields.io/badge/BB-%3E%3D0.43-blue.svg)](https://getbb.app)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Generate and edit project images in BB through **OpenLux**, [kie.ai](https://kie.ai/), and [fal.ai](https://fal.ai/) with **Nano Banana 3**, **Muse Image 2**, **Muse Image**, **Qwen Image 2.1**, **Wan 2.7**, and optional models — featuring an interactive **Studio** (native RGBA transparency, layer decomposition, vector SVG, 2D sprites, 2.5D sprite-stacking, PBR decals), unified **Assets** (Games, 3D UV+PBR, Web), and **photo-first People profiles**.

[Русский](README.ru.md) · [Releases](https://github.com/VKirill/bb-plugin-image-studio/releases)

![Gallery of generated photos with the prompt form](screenshots/gallery.png)

## 5 Unified Tabs

1. **Studio** — interactive Nano Banana 3 workspace with four modes:
   - **Chat & Layers:** conversational edits, mask brush + circle extract, native transparent RGBA, 3–6 aligned RGBA layer decomposition with visibility toggles and 60 FPS parallax video export, editable vector SVG (`SVG_LAYERING`), exact pixel sizes, and 2K/4K upscaling.
   - **2D Sprites:** platformer / isometric / top-down animation sheets (4/6/8 frames, horizontal strip or grid), live animated preview with FPS control, and matched PNG + JSON atlas export.
   - **2.5D Stacking:** 2×2 orthographic pixel-art sheet (`TOP / FRONT / SIDE / BACK`) carved by host-side `sprite_stack.py` into `slices.png`, `normals.png`, `manifest.json`, and an interactive `viewer.html`.
   - **PBR Decals:** two-wave pixel-aligned PBR generator (`Albedo RGBA` + extracted `Mask` → `Normal`, `Depth`, `Roughness`).
2. **Gallery** — generated images for the current project in real aspect ratios with domain filters (`All`, `Studio`, `Games`, `3D & UV`, `Web`), search, full-resolution **Open in Studio** handoff, and a quick generation bar (with optional transparent RGBA and person profile selection).
3. **Assets** — unified style-locked production pipelines under three domain tabs:
   - **Games:** **Interface (GUI)** (mockups, transparent RGBA element sheets, UI kits), **Characters 3D** (A-pose 3D front, front/back turnarounds, separate equipment & accessories), and **Textures, VFX & Roblox Pack** (seamless textures, skyboxes, VFX particles/flipbooks, plus Roblox store/monetization/item/prop packs). See [skills/image-studio/references/games-3d.md](skills/image-studio/references/games-3d.md).
   - **3D & UV:** Blender host-side UV guide baking (`texture_uv.py`), Nano Banana 3 UV repainting with optional Normal & Roughness PBR maps wired into `Principled BSDF`, orthographic modeling blueprints, and tracked item runs.
   - **Web:** site mockups (`ideas`, `page`, `mobile`, `block`), brand assets (`logo`, favicon sets, `og` cards), content graphics (`hero`, `cover`, `illustrations`, `icons`, `background`, `pattern`), and editable **Vector SVG (`SVG_LAYERING`)** preview & download. See [skills/image-studio/references/web-brand.md](skills/image-studio/references/web-brand.md).
4. **People** — **photo-first** identity profiles storing Name, optional Height (for relative scale in multi-person scenes only), and a labeled 16-slot reference sheet (face angles, fitted-clothing body views, close-ups, plus 18+-only slots). Age, gender, weight, and build are never injected into prompts. **Build sheet** generates missing slots from `face-front` as reviewable candidates. Profiles are shared across projects.
5. **Settings** — API keys for OpenLux, kie.ai, and fal.ai (with optional Env Catalog linking), preferred gateway routing, Gemini 3 thinking depth (`MINIMAL` / `MEDIUM` / `HIGH`), searchable model enablement list, parallel queue cap (1–10), chat auto-approve toggle, Blender executable path, and EN/RU UI language.

![Person profile with photo-first reference sheet](screenshots/profiles.png)
![Settings: models, gateways, language, and API keys](screenshots/settings.png)

## Install

```sh
bb plugin install git:https://github.com/VKirill/bb-plugin-image-studio.git@^0.11.0 --yes
```

Then:

1. Open **Image Studio** in the BB sidebar.
2. In **Settings**, configure an **OpenLux**, **kie.ai**, and/or **fal.ai** key (or link variables from Env Catalog) and tick any extra opt-in models you want.
3. Optionally add a person under **People** with reference photos.
4. Work in **Studio**, **Gallery**, or **Assets**, or ask an agent in any project thread.

## For Agents & CLI

The bundled `image-studio` skill routes requests to **3 unified agent tools**:

| Tool | Purpose |
| --- | --- |
| `image_studio_generate` | Photos, edits, native RGBA, layers, vector SVG, 2D sprites, PBR decals, people profiles, and 18+ (`qwen-image-2.1` / `wan-2.7`) |
| `image_studio_assets` | Structured game UI, 3D characters, world textures/VFX, Roblox packs, and web/brand assets (runs immediately) |
| `image_studio_model` | Blender UV repaint + PBR, orthographic blueprints, 2.5D sprite-stacking, and tracked 3D item pipelines (runs immediately) |

CLI (scripts, terminals, batch jobs, and automated workers):

```sh
bb image-studio gen --prompt "…"
bb image-studio gen --prompt "…" --gateway openlux
bb image-studio gen --prompt "…" --model muse-image-2
bb image-studio gen --prompt "…" --model muse-image
bb image-studio gen --prompt "…" --profile Vika --refs auto
bb image-studio people list --json
bb image-studio people sheet --profile Vika --dry-run
bb image-studio people sheet --profile Vika --slots body-back,hands --accept
bb image-studio assets web --mode logo --prompt "…"
bb image-studio model --mode texture-uv --model prop.glb --prompt "…" --pbr
bb image-studio models --json
```

All provider calls share one concurrency queue (**Settings > Parallel generations**, default 8, range 1–10) with automatic retry/backoff on 429 and 5xx. **Nano Banana 3** and **Muse Image** default to **OpenLux** with automatic fallback (`kie` → `fal` for Nano Banana 3; `fal` only for Muse Image). **Muse Image 2** runs on `kie.ai` (`muse/image-2-0`) and `fal.ai` (`meta/muse-image-2`). **Qwen Image 2.1** runs on `kie.ai` only. Exit code `75` means a plugin reload interrupted the run before saving: rerun the command once.

## Reference Selection

`refs: auto` (default) attaches the filled profile photos relevant to the prompt (faces first, `marks` when bare skin is visible, then framing-relevant body and detail slots) within the model's reference cap. Preview the selection for free with `bb image-studio refs --profile NAME --prompt "…"`. For multi-person scenes, pass one person in `profile` and the second person's reference photos in `images`.

## Safety Fields

The plugin sends only safety flags supported by each provider endpoint: fal `safety_tolerance: "6"` on Nano Banana 2/2.1/Pro; `safety_tolerance: "5"` + `enable_safety_checker: false` on FLUX.2 Pro; `enable_safety_checker: false` on Seedream 5, GPT Image 2.5, Grok Imagine, and Wan 2.7; kie `nsfw_checker: false` on Qwen, Seedream, FLUX.2, Grok, and Wan 2.7.

## Requirements

- BB 0.43 or later
- An **OpenLux**, [kie.ai](https://kie.ai/), and/or [fal.ai](https://fal.ai/) API key
- Optional: [Env Catalog](https://github.com/VKirill/bb-plugin-env-catalog) for encrypted key storage, Blender (for `texture-uv`), and Python `pillow` + `numpy` (for 2.5D `sprite-stack` carving)

## License

MIT
