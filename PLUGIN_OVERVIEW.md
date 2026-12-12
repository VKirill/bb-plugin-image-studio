## What you get

Five unified tabs in BB for end-to-end visual production powered by **Nano Banana 3**, **Muse Image**, **Qwen Image 2.1**, **Wan 2.7**, and optional models across **OpenLux**, **kie.ai**, and **fal.ai**:

- **Studio:** interactive Nano Banana 3 canvas with mask brush & circle extract, native transparent RGBA, 3–6 layer decomposition with visibility controls and 60 FPS parallax export, editable vector SVG (`SVG_LAYERING`), 2D sprite sheets with live preview & JSON atlas export, 2.5D voxel sprite-stacking (`slices.png`, `normals.png`, `manifest.json`, `viewer.html`), and 2-wave PBR decals.
- **Gallery:** project image masonry in real aspect ratios with domain filters, search, lossless **Open in Studio**, and a quick prompt bar.
- **Assets:** shared style-locked workflows for **Games** (GUI, 3D Characters, Textures/VFX & Roblox packs), **3D & UV** (Blender UV guide baking, Nano Banana 3 UV repaint + Normal/Roughness PBR maps, blueprints, tracked items), and **Web** (site mockups, logos, editable vector SVG, favicons, OG cards, illustrations, icons, seamless patterns).
- **People:** photo-first identity profiles (Name, optional Height for multi-person scale, and a 16-slot reference sheet with automatic slot selection and Build Sheet candidates — never injecting age, gender, weight, or build into prompts).
- **Settings:** OpenLux, kie.ai, and fal.ai API keys (with optional Env Catalog), gateway routing, Gemini 3 thinking depth, searchable model list, concurrency cap, Blender path, and EN/RU UI.

## How it works

Open **Image Studio** in BB's sidebar. **Nano Banana 3** and **Muse Image** route through **OpenLux** by default with automatic fallback to **kie.ai** / **fal.ai**. **Qwen Image 2.1** runs on **kie.ai**. Generated outputs stay inside the active project; people profiles are shared across projects.

In chat threads, agents use **3 unified tools** backed by the bundled `image-studio` skill: `image_studio_generate` (photos, Studio RGBA/layers/SVG/sprites/PBR, people profiles, 18+), `image_studio_assets` (Games, Roblox, Web), and `image_studio_model` (3D UV+PBR, blueprints, 2.5D sprite-stack, item pipeline).

## Requirements

BB 0.43 or later and an **OpenLux**, [kie.ai](https://kie.ai/), and/or [fal.ai](https://fal.ai/) API key. Optional: Env Catalog for encrypted key storage, Blender for 3D UV texturing, and Python `pillow` + `numpy` for 2.5D sprite-stack carving.
