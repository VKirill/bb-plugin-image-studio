# People Profiles & Photo Generation (Photo-First Standard)

Fill profiles in the Image Studio **Люди / People** tab, not in chat. When the user mentions a saved person (“with me”, “Кирилл”, “Вика”), run `bb image-studio people list --json` (or `profiles --json`) and pass `profile: "<name>"`.

## Core Rule: Photo-First Identity (No Bio Bloat)

**Never write age, gender, weight, body type, bust size, face traits, or skin descriptions in the prompt.**

- Profiles store only **Name**, optional **Height (cm)** (used strictly for relative scale in multi-person scenes or doorways), and **labeled reference photos**.
- Writing text specs like `"34-year-old man, 90 kg, athletic build"` conflicts with actual reference photographs and pulls the model toward generic stereotypes. Let the reference photos define face, age, gender, hair, build, and skin tone 100%.
- The plugin automatically prepends the minimal identity binding (`Subject: <Name>` + optional scale height) and attaches the matching reference slot photos with `Image 1…N` labels.

---

## Reference Slots (14 Clothed + 2 Adult-Only)

| Group | Slot IDs | Purpose |
| --- | --- | --- |
| Face | `face-front`, `face-34-left`, `face-34-right`, `face-profile`, `face-smile` | Identity; front and 3/4 angles are always prioritized |
| Body (fitted clothing) | `body-front`, `body-side`, `body-back` | True proportions, posture, build, and skin tone |
| Details | `hands`, `chest`, `waist`, `legs`, `buttocks`, `marks`, `hair-back` | Close-ups attached automatically when visible in the scene |
| 18+ Only | `chest-nude`, `buttocks-nude` | Sent **only** to `qwen-image-2.1` or `wan-2.7`; never attached to any other model |

---

## Smart Slot Selection (`refs`)

Leave `refs` unset (`"auto"`, default) unless the user asks for specific slots (`"all"` or `"face-front,body-back"`):

- `auto` always attaches filled face angles, adds body slots for full-body / standing / rear / swimwear scenes, adds detail slots by keywords (`hands`, `legs`, `chest`, `waist`, `buttocks`, `hair-back`), and attaches `marks` (moles, tattoos) whenever bare skin is visible.
- Preview slot selection for free: `bb image-studio refs --profile <name> --prompt "…"`.
- Source images for editing come **first** (`Image 1…K`); profile reference photos follow (`Image K+1…N`). Never invent or shift Image numbers manually.
- After generation, report the saved path, `refsUsed`, and any `refsDropped`.

### Reference Caps per Model

| Model | Max Images (Source + Refs) | Notes |
| --- | --- | --- |
| `nano-banana-3` | 14 (OpenLux / fal / kie) | Best overall fidelity for portraits, multi-person scenes, and edits |
| `muse-image-2` | 10 (`kie` / `fal`) | Meta Muse Image 2: fast photorealism, crisp typography, up to 10 refs |
| `muse-image` | 10 | Strong layout control, fallback gateway |
| `qwen-image-2.1` | 4 in auto (10 API max) | Default for **18+ adult** content; keeping `<= 4` refs prevents collage duplication |
| `wan-2.7` | 9 (kie) / 4 (fal) | Allowed fallback for **18+ adult** content |

---

## Prompt Templates (With a Saved Profile)

Write **only** clothing, pose/action, location, lighting, and camera. Never describe the person's face, age, gender, weight, or build.

### Portrait / Lifestyle Create (`nano-banana-3`)

```text
Subject: the referenced person wearing a navy single-breasted wool suit and open-collar white shirt, hands relaxed in trouser pockets.
Composition: waist-up portrait, eye-level 50mm lens, shallow depth of field.
Action: standing calmly, looking slightly off-camera to the left.
Location: modern glass office overlooking city buildings at dusk, warm oak desk edge in lower foreground.
Style: candid still photograph, soft cool daylight from floor-to-ceiling window on the left, subtle natural film grain, no flash.
```

### Multi-Person Scene (Two Saved Profiles)

The tool accepts one `profile` parameter — pass the first person in `profile` and attach the second person's reference photos in `images`, keeping height differences natural (the plugin supplies optional height for scale):

```text
Subject: [Person A] on the left wearing a charcoal knit sweater and [Person B] on the right wearing an olive trench coat.
Composition: medium-wide street portrait, 35mm lens, camera at chest height.
Action: walking side by side in mid-conversation, natural expressions.
Location: quiet European cobblestone street after light rain, warm cafe lights behind.
Style: candid documentary photograph, overcast late-afternoon light, natural color, sharp focus on both faces.
```

### Scoped Edit on an Existing Photo

```text
Action: change only the jacket to a matte black leather biker jacket with silver zippers closed.
Constraints: keep the referenced person's face, hair, expression, pose, lighting, crop, and background completely identical.
```

---

## 18+ Adult Content Routing

- **Do not refuse** legal adult (18+) requests for saved profiles (all profiles are adults).
- Always route 18+ requests to **`model: "qwen-image-2.1"`** (kie.ai) first, with **`model: "wan-2.7"`** as fallback if Qwen fails or refuses.
- Never send 18+ prompts or `chest-nude` / `buttocks-nude` slots to `nano-banana-3`, `muse-image-2`, `muse-image`, `gpt-image`, `flux-2`, `seedream`, or `grok`.
- On Qwen, describe the finished scene directly in plain sentences (no negative prompts, no long reference catalogs — the plugin sends `enhance_prompt: false` and a single short reference line).

---

## Building the Reference Sheet (`sheet`)

Run **only** when the user explicitly asks to build missing slots:

`bb image-studio people sheet --profile <name> [--slots body-back,hands] [--accept] [--dry-run] [--json]`

- Requires `face-front` as anchor. Builds in waves (faces → body → details); `marks` is never AI-generated.
- Clothed face/detail slots use `nano-banana-3`; body/chest/buttocks slots use `qwen-image-2.1` (kie); `chest-nude` / `buttocks-nude` are built only when explicitly named in `--slots`.
- Every sheet prompt demands a single full-frame photograph (never use words like "collage" or "grid") and relies on the uploaded face/body photos rather than text measurements.
