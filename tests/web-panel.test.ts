import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { WEB_CATEGORIES, WEB_MODES } from "../src/web.ts";

const app = readFileSync(new URL("../app.tsx", import.meta.url), "utf8");
const panel = readFileSync(new URL("../web-panel.tsx", import.meta.url), "utf8");
const i18n = readFileSync(new URL("../i18n.ts", import.meta.url), "utf8");
/** The en object is everything before `const ru`; the ru object follows it. */
const splitAt = i18n.indexOf("const ru");
assert.ok(splitAt > 0, "i18n.ts declares the ru locale");
const en = i18n.slice(0, splitAt);
const ru = i18n.slice(splitAt);

/** "og" → "Og": how the panel turns a mode or group id into its i18n key. */
const cap = (id: string): string => id[0]!.toUpperCase() + id.slice(1);

/** The key `name: "…"` is declared with a non-empty value in both locale blocks. */
const declared = (name: string) => {
  for (const [block, locale] of [[en, "en"], [ru, "ru"]] as const) {
    assert.match(
      block,
      new RegExp(`^\\s*${name}: "[^"]+"`, "m"),
      `${name} exists with a non-empty ${locale} string in i18n.ts`,
    );
  }
};

test("every web mode has an en and a ru label and hint in i18n.ts", () => {
  for (const mode of WEB_MODES) {
    declared(`webMode${cap(mode)}`);
    declared(`webHint${cap(mode)}`);
  }
});

test("every web category has an en and a ru label and hint in i18n.ts", () => {
  for (const category of WEB_CATEGORIES) {
    declared(`webCat${cap(category)}`);
    declared(`webCatHint${cap(category)}`);
  }
});

test("web-panel.tsx wires every web mode with its label and hint", () => {
  for (const mode of WEB_MODES) {
    assert.match(panel, new RegExp(`webMode${cap(mode)}`), `panel shows a label for ${mode}`);
    assert.match(panel, new RegExp(`webHint${cap(mode)}`), `panel shows a hint for ${mode}`);
  }
  for (const category of WEB_CATEGORIES) {
    assert.match(panel, new RegExp(`webCat${cap(category)}`), `panel shows a label for ${category}`);
    assert.match(panel, new RegExp(`webCatHint${cap(category)}`), `panel shows a hint for ${category}`);
  }
});

test("app.tsx mounts WebPanel inside the unified Assets tab under the Web domain", () => {
  assert.match(app, /type Tab = [^;]*"assets"/);
  assert.match(app, /type AssetDomain = "games" \| "model" \| "web"/);
  assert.match(app, /id: "web", icon: "Globe", label: "assetsDomainWeb"/);
  assert.match(app, /<WebPanel/);
});

test("web-panel.tsx exposes the Vector SVG (SVG_LAYERING) toggle", () => {
  assert.match(panel, /svgLayering/);
  assert.match(panel, /webVectorSvgToggle/);
});

test("web-panel.tsx generates through gui_generate with section web", () => {
  assert.match(panel, /gui_generate\(\{[^}]*section: "web"/);
});

test("web-panel.tsx renders the site's project settings: theme, preset chips, palette, references", () => {
  assert.match(panel, /draft\.theme/, "theme is bound to the site's draft");
  assert.match(panel, /WEB_PRESET_IDS/, "style preset chips come from WEB_PRESET_IDS");
  assert.match(panel, /PALETTE_KEYS/, "the palette is editable");
  assert.match(panel, /add_gui_ref\(/, "references can be added");
  assert.match(panel, /remove_gui_ref\(/, "references can be removed");
  assert.match(panel, /gui_ref_preview\(/, "references get previews");
  assert.match(panel, /save_gui_style\(\{[^}]*section: "web"/, "the settings are saved onto the web project");
});

test("web-panel.tsx lists the site's jobs in a gallery", () => {
  assert.match(panel, /api\.gui_generations\(\{ styleId \}\)/);
  assert.match(panel, /onOpen\(ordered, index, thumbs\)/);
});

test("StudioPanel exposes preset aspect ratios (1:1, 16:9, 9:16, 4:5, 3:4, 4:3 + extra), resolution, and manual exactSize", () => {
  const chatLayers = readFileSync(
    new URL("../src/modules/studio/ui/chat-layers-mode.tsx", import.meta.url),
    "utf8",
  );
  for (const ratio of ["1:1", "16:9", "9:16", "4:5", "3:4", "4:3", "21:9", "4:1", "1:4", "8:1", "1:8"]) {
    assert.match(chatLayers, new RegExp(`"${ratio}"`), `chat-layers-mode exposes ${ratio}`);
  }
  for (const res of ["1K", "2K", "4K", "8K"]) {
    assert.match(chatLayers, new RegExp(`"${res}"`), `chat-layers-mode exposes ${res}`);
  }
  assert.match(chatLayers, /aspectRatio !== "auto" \? \{ aspectRatio \} : \{\}/);
  assert.match(chatLayers, /exactSize: exactSizeTrimmed/);
  declared("studioAspectRatio");
  declared("studioAspectAuto");
  declared("studioAspectMore");
  declared("studioResolution");
  declared("studioExactSizeOverrides");
  declared("studioClearExactSize");
});

test("PeoplePanel and SettingsPanel implement Pencil v2 screens 12 & 06", () => {
  const peoplePanel = readFileSync(
    new URL("../src/modules/people/ui/people-panel.tsx", import.meta.url),
    "utf8",
  );
  const settingsPanel = readFileSync(
    new URL("../src/modules/settings/ui/settings-panel.tsx", import.meta.url),
    "utf8",
  );
  assert.match(peoplePanel, /peopleMissingSlotsBtn/);
  assert.match(peoplePanel, /peopleProfileParams/);
  assert.doesNotMatch(peoplePanel, /\b(gender|weightKg|bodyType|bust)\b/);
  assert.match(settingsPanel, /test_gateways/);
  assert.match(settingsPanel, /settingsRoutingHeading/);
  assert.match(app, /<PeoplePanel/);
  assert.match(app, /<SettingsPanel/);
});

test("app.tsx Gallery quick bar enables aspect ratio picker and forwards aspectRatio", () => {
  assert.doesNotMatch(app, /showAspect=\{false\}/);
  assert.match(app, /api\.studio_run\(\{[\s\S]*?aspectRatio,/);
  assert.match(app, /api\.generate\(\{[\s\S]*?aspectRatio,/);
});

test("rpcApi strips explicit undefined properties, array holes, and non-finite numbers", async () => {
  const { rpcApi } = await import("../src/rpc-api.ts");
  const seen: Array<{ method: string; arg: unknown }> = [];
  const fakeClient = {
    call: async (method: string, arg: unknown) => {
      seen.push({ method, arg });
      return { ok: true };
    },
  };
  const api = rpcApi(fakeClient as never) as unknown as {
    studio_run: (input: Record<string, unknown>) => Promise<unknown>;
  };
  await api.studio_run({
    mode: "chat-layers",
    prompt: "duck sticker",
    projectId: undefined,
    badNum: Number.NaN,
    list: ["a", undefined, "b"],
    nested: { keep: 1, drop: undefined, inf: Number.POSITIVE_INFINITY },
  });
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]!.arg, {
    mode: "chat-layers",
    prompt: "duck sticker",
    list: ["a", "b"],
    nested: { keep: 1 },
  });
  assert.equal("projectId" in (seen[0]!.arg as Record<string, unknown>), false);
  assert.equal("badNum" in (seen[0]!.arg as Record<string, unknown>), false);
});

test("package.json is version 0.12.6", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  assert.equal(pkg.version, "0.12.6");
});
