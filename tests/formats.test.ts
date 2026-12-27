import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_LAST_CHOICE,
  GATEWAY_VALUES,
  MODEL_VALUES,
  RESOLUTION_VALUES,
  aspectLabel,
  defaultResolution,
  gptImageQuality,
  gptImageSize,
  parseLastChoice,
  resolvePickerSelection,
} from "../src/formats.ts";
import type { EnabledModels } from "../src/models.ts";

function enabled(overrides: Partial<EnabledModels> = {}): EnabledModels {
  return {
    "nano-banana-3": true,
    "nano-banana-2": true,
    "nano-banana-2.1": false,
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

test("v2 defaults: nano-banana-3 on openlux, 8K resolution supported", () => {
  assert.equal(MODEL_VALUES[0], "nano-banana-3");
  assert.deepEqual([...GATEWAY_VALUES], ["openlux", "kie", "fal"]);
  assert.deepEqual([...RESOLUTION_VALUES], ["1K", "2K", "4K", "8K"]);
  assert.deepEqual(DEFAULT_LAST_CHOICE, {
    model: "nano-banana-3",
    gateway: "openlux",
    aspectRatio: "4:5",
    resolution: "2K",
  });
  assert.deepEqual(
    parseLastChoice({ model: "nano-banana-3", gateway: "openlux", aspectRatio: "16:9", resolution: "8K" }),
    { model: "nano-banana-3", gateway: "openlux", aspectRatio: "16:9", resolution: "8K" },
  );
});

test("remembered choice wins when the agent did not suggest a model", () => {
  const choice = resolvePickerSelection({
    enabled: enabledAll,
    defaultGateway: "kie",
    last: { model: "muse-image", gateway: "fal", aspectRatio: "9:16", resolution: "2K" },
  });
  assert.equal(choice.model, "muse-image");
  assert.equal(choice.aspectRatio, "9:16");
  assert.equal(choice.gateway, "fal");
});

test("muse-image uses openlux or fal and never kie", () => {
  const onOpenlux = resolvePickerSelection({
    enabled: enabledAll,
    defaultGateway: "openlux",
    last: null,
    suggestedModel: "muse-image",
  });
  assert.equal(onOpenlux.model, "muse-image");
  assert.equal(onOpenlux.gateway, "openlux");

  const forcedKieFallsBackToFal = resolvePickerSelection({
    enabled: enabledAll,
    defaultGateway: "kie",
    last: null,
    suggestedModel: "muse-image",
    suggestedGateway: "kie",
  });
  assert.equal(forcedKieFallsBackToFal.model, "muse-image");
  assert.equal(forcedKieFallsBackToFal.gateway, "fal");

  const suggestedFal = resolvePickerSelection({
    enabled: enabledAll,
    defaultGateway: "openlux",
    last: null,
    suggestedModel: "muse-image",
    suggestedGateway: "fal",
  });
  assert.equal(suggestedFal.gateway, "fal");
});

test("a named model this turn overrides the remembered one", () => {
  const choice = resolvePickerSelection({
    enabled: enabledAll,
    defaultGateway: "kie",
    last: { model: "muse-image", gateway: "fal", aspectRatio: "1:1", resolution: "1K" },
    suggestedModel: "nano-banana-pro",
    suggestedAspect: "16:9",
  });
  assert.equal(choice.model, "nano-banana-pro");
  assert.equal(choice.gateway, "kie");
  assert.equal(choice.aspectRatio, "16:9");
});

test("disabled remembered model falls back to an enabled one", () => {
  const choice = resolvePickerSelection({
    enabled: enabled({
      "nano-banana-3": false,
      "nano-banana-2": true,
      "nano-banana-pro": false,
      "muse-image": false,
    }),
    defaultGateway: "fal",
    last: { model: "muse-image", gateway: "fal", aspectRatio: "1:1", resolution: "1K" },
  });
  assert.equal(choice.model, "nano-banana-2");
});

test("nano banana 3 defaults to openlux when nothing was named", () => {
  const choice = resolvePickerSelection({
    enabled: enabledAll,
    defaultGateway: "openlux",
    last: null,
  });
  assert.equal(choice.model, "nano-banana-3");
  assert.equal(choice.gateway, "openlux");
  assert.equal(choice.resolution, "2K");
  assert.equal(choice.aspectRatio, "4:5");
});

test("nano banana 2 falls back to kie when defaultGateway is openlux (unsupported on openlux)", () => {
  const choice = resolvePickerSelection({
    enabled: enabledAll,
    defaultGateway: "openlux",
    last: null,
    suggestedModel: "nano-banana-2",
  });
  assert.equal(choice.model, "nano-banana-2");
  assert.equal(choice.gateway, "kie");
});

test("banana remembered fal still follows the kie preference", () => {
  const choice = resolvePickerSelection({
    enabled: enabledAll,
    defaultGateway: "kie",
    last: { model: "nano-banana-2", gateway: "fal", aspectRatio: "4:5", resolution: "2K" },
  });
  assert.equal(choice.model, "nano-banana-2");
  assert.equal(choice.gateway, "kie");
});

test("a named fal this turn still sends banana through fal", () => {
  const choice = resolvePickerSelection({
    enabled: enabledAll,
    defaultGateway: "kie",
    last: { model: "nano-banana-2", gateway: "kie", aspectRatio: "4:5", resolution: "2K" },
    suggestedGateway: "fal",
  });
  assert.equal(choice.gateway, "fal");
});

test("a named aspect and 8K resolution override remembered values", () => {
  const named = resolvePickerSelection({
    enabled: enabledAll,
    defaultGateway: "openlux",
    last: { model: "nano-banana-3", gateway: "openlux", aspectRatio: "4:5", resolution: "2K" },
    suggestedAspect: "16:9",
    suggestedResolution: "8K",
  });
  assert.equal(named.aspectRatio, "16:9");
  assert.equal(named.resolution, "8K");
});

test("gpt image 2.5 maps aspect to fal presets and 4K to xhigh", () => {
  assert.equal(gptImageSize("16:9"), "landscape_16_9");
  assert.equal(gptImageSize("9:16"), "portrait_16_9");
  assert.equal(gptImageSize("1:1"), "square_hd");
  assert.equal(gptImageQuality("1K"), "medium");
  assert.equal(gptImageQuality("2K"), "high");
  assert.equal(gptImageQuality("4K"), "xhigh");
});

test("named gpt image uses the preferred gateway", () => {
  const choice = resolvePickerSelection({
    enabled: enabled({ "gpt-image-2.5-flare": true }),
    defaultGateway: "kie",
    last: null,
    suggestedModel: "gpt-image",
  });
  assert.equal(choice.model, "gpt-image-2.5-flare");
  assert.equal(choice.gateway, "kie");
});

test("named qwen image stays on kie", () => {
  const choice = resolvePickerSelection({
    enabled: enabled({ "qwen-image-2.1": true }),
    defaultGateway: "fal",
    last: null,
    suggestedModel: "qwen",
    suggestedGateway: "fal",
  });
  assert.equal(choice.model, "qwen-image-2.1");
  assert.equal(choice.gateway, "kie");
});

test("aspectLabel maps pixel size to nearest named frame", () => {
  assert.equal(aspectLabel(1920, 1080), "16:9");
  assert.equal(aspectLabel(1080, 1920), "9:16");
  assert.equal(aspectLabel(1024, 1024), "1:1");
  assert.equal(aspectLabel(1080, 1350), "4:5");
});

test("suggested nano banana 3 and 2.1 aliases are understood by the picker", () => {
  for (const name of ["nano-banana-3", "nb3", "banana 3", "gemini-nano-banana-3"]) {
    const choice = resolvePickerSelection({
      enabled: enabled({ "nano-banana-3": true }),
      defaultGateway: "openlux",
      last: null,
      suggestedModel: name,
    });
    assert.equal(choice.model, "nano-banana-3", name);
  }
  for (const name of ["nano-banana-2.1", "nb2.1", "banana 2.1"]) {
    const choice = resolvePickerSelection({
      enabled: enabled({ "nano-banana-2.1": true }),
      defaultGateway: "kie",
      last: null,
      suggestedModel: name,
    });
    assert.equal(choice.model, "nano-banana-2.1", name);
  }
});

test("an unnamed size defaults to 2K for every model with a resolution field", () => {
  for (const model of [
    "nano-banana-3",
    "nano-banana-2",
    "nano-banana-2.1",
    "nano-banana-pro",
    "gpt-image-2.5-flare",
    "qwen-image-2.1",
    "wan-2.7",
    "muse-image-2",
  ] as const) {
    assert.equal(defaultResolution(model), "2K", model);
  }
  for (const model of ["muse-image", "flux-2-pro", "seedream-5", "grok-imagine"] as const) {
    assert.equal(defaultResolution(model), undefined, model);
  }
});

test("muse-image-2 picks kie by default and honors kie or fal in picker", () => {
  const fromOpenlux = resolvePickerSelection({
    enabled: enabledAll,
    defaultGateway: "openlux",
    last: null,
    suggestedModel: "muse 2",
  });
  assert.equal(fromOpenlux.model, "muse-image-2");
  assert.equal(fromOpenlux.gateway, "kie");

  const suggestedFal = resolvePickerSelection({
    enabled: enabledAll,
    defaultGateway: "openlux",
    last: null,
    suggestedModel: "muse 2",
    suggestedGateway: "fal",
  });
  assert.equal(suggestedFal.model, "muse-image-2");
  assert.equal(suggestedFal.gateway, "fal");

  const defaultFal = resolvePickerSelection({
    enabled: enabledAll,
    defaultGateway: "fal",
    last: null,
    suggestedModel: "muse-image-2",
  });
  assert.equal(defaultFal.gateway, "fal");
});
