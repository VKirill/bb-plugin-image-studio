import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FAL_ENDPOINTS,
  GATEWAY_IDS,
  KIE_MODELS,
  MODEL_IDS,
  OPENLUX_MODELS,
  filterModelCatalog,
  modelAllowedGateways,
  modelFalOnly,
  modelKieOnly,
  parseModel,
  pickSecret,
  resolveRoute,
  type EnabledModels,
} from "../src/models.ts";

function enabled(overrides: Partial<EnabledModels> = {}): EnabledModels {
  return {
    "nano-banana-3": true,
    "nano-banana-2": true,
    "nano-banana-2.1": true,
    "nano-banana-pro": true,
    "muse-image-2": true,
    "muse-image": true,
    "gpt-image-2.5-flare": false,
    "gpt-image-2.5-sunburst": false,
    "flux-2-pro": false,
    "seedream-5": false,
    "grok-imagine": false,
    "qwen-image-2.1": false,
    "wan-2.7": true,
    ...overrides,
  };
}

const enabledAll = enabled();

test("manual key wins over catalog", () => {
  assert.equal(pickSecret("  typed  ", "CATALOG"), "typed");
  assert.equal(pickSecret("", "CATALOG"), "CATALOG");
  assert.equal(pickSecret("", null), null);
});

test("muse image requires fal", () => {
  const route = resolveRoute({
    requestedModel: "muse-image",
    enabled: enabledAll,
    defaultGateway: "kie",
    hasFalKey: true,
    hasKieKey: true,
  });
  assert.deepEqual(route, { ok: true, model: "muse-image", gateway: "fal" });
});

test("disabled model is rejected", () => {
  const route = resolveRoute({
    requestedModel: "nano-banana-2",
    enabled: enabled({ "nano-banana-2": false }),
    defaultGateway: "fal",
    hasFalKey: true,
    hasKieKey: true,
  });
  assert.equal(route.ok, false);
});

test("muse plus kie is rejected", () => {
  const route = resolveRoute({
    requestedModel: "muse-image",
    requestedGateway: "kie",
    enabled: enabledAll,
    defaultGateway: "kie",
    hasFalKey: true,
    hasKieKey: true,
  });
  assert.equal(route.ok, false);
  if (!route.ok) assert.match(route.error, /OpenLux or fal\.ai only/);
});

test("banana uses kie when that is the preferred gateway", () => {
  const route = resolveRoute({
    requestedModel: "nano-banana-2",
    enabled: enabledAll,
    defaultGateway: "kie",
    hasFalKey: true,
    hasKieKey: true,
  });
  assert.deepEqual(route, { ok: true, model: "nano-banana-2", gateway: "kie" });
});

test("falls back to fal when kie key is missing", () => {
  const route = resolveRoute({
    requestedModel: "nano-banana-2",
    enabled: enabledAll,
    defaultGateway: "kie",
    hasFalKey: true,
    hasKieKey: false,
  });
  assert.deepEqual(route, { ok: true, model: "nano-banana-2", gateway: "fal" });
});

test("falls back to kie when fal key is missing", () => {
  const route = resolveRoute({
    requestedModel: "nano-banana-pro",
    enabled: enabledAll,
    defaultGateway: "fal",
    hasFalKey: false,
    hasKieKey: true,
  });
  assert.deepEqual(route, { ok: true, model: "nano-banana-pro", gateway: "kie" });
});

test("gpt image 2.5 flare uses kie when that is preferred", () => {
  const on = enabled({ "gpt-image-2.5-flare": true });
  const route = resolveRoute({
    requestedModel: "gpt",
    enabled: on,
    defaultGateway: "kie",
    hasFalKey: true,
    hasKieKey: true,
  });
  assert.deepEqual(route, { ok: true, model: "gpt-image-2.5-flare", gateway: "kie" });
});

test("legacy gpt-image-1.5 name maps to flare", () => {
  const on = enabled({ "gpt-image-2.5-flare": true });
  const route = resolveRoute({
    requestedModel: "gpt-image-1.5",
    enabled: on,
    defaultGateway: "fal",
    hasFalKey: true,
    hasKieKey: false,
  });
  assert.deepEqual(route, { ok: true, model: "gpt-image-2.5-flare", gateway: "fal" });
});

test("catalog search matches flare aliases", () => {
  const ids = filterModelCatalog("flare", (id) => id);
  assert.deepEqual(ids, ["gpt-image-2.5-flare"]);
});

test("qwen image 2.1 uses kie even when fal is preferred", () => {
  const on = enabled({ "qwen-image-2.1": true });
  const route = resolveRoute({
    requestedModel: "qwen",
    enabled: on,
    defaultGateway: "fal",
    hasFalKey: true,
    hasKieKey: true,
  });
  assert.deepEqual(route, { ok: true, model: "qwen-image-2.1", gateway: "kie" });
});

test("qwen plus fal is rejected", () => {
  const on = enabled({ "qwen-image-2.1": true });
  const route = resolveRoute({
    requestedModel: "qwen-image-2.1",
    requestedGateway: "fal",
    enabled: on,
    defaultGateway: "kie",
    hasFalKey: true,
    hasKieKey: true,
  });
  assert.equal(route.ok, false);
  if (!route.ok) assert.match(route.error, /kie\.ai only/);
});

test("nano banana 2.1: aliases, endpoints and kie fields", () => {
  for (const alias of ["nano-banana-2.1", "nano-banana-2-1", "nb2.1", "nb21", "NB 2.1", "banana 2.1", "Nano Banana 2.1"]) {
    assert.equal(parseModel(alias), "nano-banana-2.1", alias);
  }
  assert.equal(parseModel("nb2"), "nano-banana-2");
  assert.equal(parseModel("nano-banana-2"), "nano-banana-2");
  assert.deepEqual(FAL_ENDPOINTS["nano-banana-2.1"], {
    generate: "google/nano-banana-2.1",
    edit: "google/nano-banana-2.1/edit",
  });
  assert.deepEqual(KIE_MODELS["nano-banana-2.1"], {
    generate: "nano-banana-2-1",
    edit: "nano-banana-2-1",
    refField: "image_input",
  });
});

test("nano banana 2.1 routes on both gateways and honors the toggle", () => {
  const base = { requestedModel: "nb2.1", defaultGateway: "kie" as const, hasFalKey: true, hasKieKey: true };
  assert.deepEqual(resolveRoute({ ...base, enabled: enabled() }), { ok: true, model: "nano-banana-2.1", gateway: "kie" });
  assert.deepEqual(resolveRoute({ ...base, requestedGateway: "fal", enabled: enabled() }), {
    ok: true,
    model: "nano-banana-2.1",
    gateway: "fal",
  });
  assert.equal(resolveRoute({ ...base, enabled: enabled({ "nano-banana-2.1": false }) }).ok, false);
});

test("the model catalog finds nano banana 2.1 by name", () => {
  const found = filterModelCatalog("2.1", (id) => id);
  assert.ok(found.includes("nano-banana-2.1"));
  assert.ok(found.includes("qwen-image-2.1"));
});

test("nano banana 3 is first in MODEL_IDS and openlux is first in GATEWAY_IDS", () => {
  assert.equal(MODEL_IDS[0], "nano-banana-3");
  assert.deepEqual(GATEWAY_IDS, ["openlux", "kie", "fal"]);
  assert.deepEqual(OPENLUX_MODELS, {
    "nano-banana-3": "gemini-nano-banana-3",
    "muse-image": "muse-image",
  });
  assert.deepEqual(FAL_ENDPOINTS["nano-banana-3"], {
    generate: "google/nano-banana-3",
    edit: "google/nano-banana-3",
  });
  assert.deepEqual(KIE_MODELS["nano-banana-3"], {
    generate: "nano-banana-3",
    edit: "nano-banana-3",
    refField: "image_input",
  });
  for (const alias of ["nano-banana-3", "nb3", "NB 3", "banana 3", "Nano Banana 3", "gemini-nano-banana-3"]) {
    assert.equal(parseModel(alias), "nano-banana-3", alias);
  }
});

test("modelAllowedGateways and backwards-compatible modelFalOnly / modelKieOnly", () => {
  assert.deepEqual(modelAllowedGateways("nano-banana-3"), ["openlux", "kie", "fal"]);
  assert.deepEqual(modelAllowedGateways("muse-image"), ["openlux", "fal"]);
  assert.deepEqual(modelAllowedGateways("qwen-image-2.1"), ["kie"]);
  assert.deepEqual(modelAllowedGateways("nano-banana-2.1"), ["kie", "fal"]);
  assert.equal(modelFalOnly("muse-image"), false);
  assert.equal(modelKieOnly("qwen-image-2.1"), true);
  assert.equal(modelKieOnly("nano-banana-3"), false);
});

test("nano-banana-3 routes openlux -> kie -> fal and muse-image routes openlux -> fal", () => {
  assert.deepEqual(
    resolveRoute({
      requestedModel: "nb3",
      enabled: enabledAll,
      defaultGateway: "openlux",
      hasOpenluxKey: true,
      hasKieKey: true,
      hasFalKey: true,
    }),
    { ok: true, model: "nano-banana-3", gateway: "openlux" },
  );
  assert.deepEqual(
    resolveRoute({
      requestedModel: "nb3",
      enabled: enabledAll,
      defaultGateway: "openlux",
      hasOpenluxKey: false,
      hasKieKey: true,
      hasFalKey: true,
    }),
    { ok: true, model: "nano-banana-3", gateway: "kie" },
  );
  assert.deepEqual(
    resolveRoute({
      requestedModel: "nb3",
      enabled: enabledAll,
      defaultGateway: "openlux",
      hasOpenluxKey: false,
      hasKieKey: false,
      hasFalKey: true,
    }),
    { ok: true, model: "nano-banana-3", gateway: "fal" },
  );
  // Muse prefers openlux -> fal even when defaultGateway is kie (muse never uses kie).
  assert.deepEqual(
    resolveRoute({
      requestedModel: "muse-image",
      enabled: enabledAll,
      defaultGateway: "kie",
      hasOpenluxKey: true,
      hasKieKey: true,
      hasFalKey: true,
    }),
    { ok: true, model: "muse-image", gateway: "openlux" },
  );
  assert.deepEqual(
    resolveRoute({
      requestedModel: "muse-image",
      enabled: enabledAll,
      defaultGateway: "openlux",
      hasOpenluxKey: false,
      hasKieKey: true,
      hasFalKey: true,
    }),
    { ok: true, model: "muse-image", gateway: "fal" },
  );
  // Non-OpenLux models reject explicit openlux gateway and fall back cleanly when defaultGateway is openlux.
  const badOpenlux = resolveRoute({
    requestedModel: "nano-banana-2",
    requestedGateway: "openlux",
    enabled: enabledAll,
    defaultGateway: "openlux",
    hasOpenluxKey: true,
    hasKieKey: true,
    hasFalKey: true,
  });
  assert.equal(badOpenlux.ok, false);
  assert.deepEqual(
    resolveRoute({
      requestedModel: "nano-banana-2",
      enabled: enabledAll,
      defaultGateway: "openlux",
      hasOpenluxKey: true,
      hasKieKey: true,
      hasFalKey: true,
    }),
    { ok: true, model: "nano-banana-2", gateway: "kie" },
  );
});

test("muse image 2: aliases, kie + fal endpoints, catalog search, and routing", () => {
  for (const alias of [
    "muse-image-2",
    "muse-2",
    "muse2",
    "Muse 2",
    "Muse Image 2",
    "meta muse 2",
    "meta/muse-image-2",
  ]) {
    assert.equal(parseModel(alias), "muse-image-2", alias);
  }
  assert.equal(parseModel("muse"), "muse-image");
  assert.equal(parseModel("muse-image"), "muse-image");
  assert.deepEqual(FAL_ENDPOINTS["muse-image-2"], {
    generate: "meta/muse-image-2",
    edit: "meta/muse-image-2/edit",
  });
  assert.deepEqual(KIE_MODELS["muse-image-2"], {
    generate: "muse/image-2-0",
    edit: "muse/image-2-0",
    refField: "images",
  });
  assert.equal(OPENLUX_MODELS["muse-image-2"], undefined);
  assert.deepEqual(modelAllowedGateways("muse-image-2"), ["kie", "fal"]);
  assert.equal(modelFalOnly("muse-image-2"), false);
  assert.equal(modelKieOnly("muse-image-2"), false);
  assert.deepEqual(filterModelCatalog("muse 2", (id) => id), ["muse-image-2"]);

  assert.deepEqual(
    resolveRoute({
      requestedModel: "muse-image-2",
      enabled: enabledAll,
      defaultGateway: "openlux",
      hasOpenluxKey: true,
      hasKieKey: true,
      hasFalKey: true,
    }),
    { ok: true, model: "muse-image-2", gateway: "kie" },
  );
  assert.deepEqual(
    resolveRoute({
      requestedModel: "muse-image-2",
      enabled: enabledAll,
      defaultGateway: "kie",
      hasOpenluxKey: true,
      hasKieKey: true,
      hasFalKey: true,
    }),
    { ok: true, model: "muse-image-2", gateway: "kie" },
  );
  assert.deepEqual(
    resolveRoute({
      requestedModel: "muse-image-2",
      enabled: enabledAll,
      defaultGateway: "fal",
      hasOpenluxKey: true,
      hasKieKey: true,
      hasFalKey: true,
    }),
    { ok: true, model: "muse-image-2", gateway: "fal" },
  );
  assert.deepEqual(
    resolveRoute({
      requestedModel: "muse-image-2",
      enabled: enabledAll,
      defaultGateway: "openlux",
      hasOpenluxKey: true,
      hasKieKey: false,
      hasFalKey: true,
    }),
    { ok: true, model: "muse-image-2", gateway: "fal" },
  );
  assert.deepEqual(
    resolveRoute({
      requestedModel: "muse-image-2",
      requestedGateway: "fal",
      enabled: enabledAll,
      defaultGateway: "kie",
      hasOpenluxKey: true,
      hasKieKey: true,
      hasFalKey: true,
    }),
    { ok: true, model: "muse-image-2", gateway: "fal" },
  );

  const rejectedOpenlux = resolveRoute({
    requestedModel: "muse-image-2",
    requestedGateway: "openlux",
    enabled: enabledAll,
    defaultGateway: "openlux",
    hasOpenluxKey: true,
    hasKieKey: true,
    hasFalKey: true,
  });
  assert.equal(rejectedOpenlux.ok, false);
  if (!rejectedOpenlux.ok) assert.match(rejectedOpenlux.error, /kie\.ai or fal\.ai only/);

  const missingKeys = resolveRoute({
    requestedModel: "muse-image-2",
    enabled: enabledAll,
    defaultGateway: "openlux",
    hasOpenluxKey: true,
    hasKieKey: false,
    hasFalKey: false,
  });
  assert.equal(missingKeys.ok, false);
  if (!missingKeys.ok) assert.match(missingKeys.error, /kie\.ai or fal\.ai/);

  const disabled = resolveRoute({
    requestedModel: "muse-image-2",
    enabled: enabled({ "muse-image-2": false }),
    defaultGateway: "kie",
    hasFalKey: true,
    hasKieKey: true,
  });
  assert.equal(disabled.ok, false);
});
