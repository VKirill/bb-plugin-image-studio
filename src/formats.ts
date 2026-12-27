import { z } from "zod";
import { modelAllowedGateways, parseModel, type EnabledModels, type GatewayId, type ModelId } from "./models.ts";

export type { GatewayId, ModelId };

export const GENERATE_PICKER_ID = "generate-picker";

export const ASPECT_RATIOS = ["1:1", "4:5", "3:4", "2:3", "9:16", "3:2", "4:3", "16:9", "21:9"] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export const RESOLUTION_VALUES = ["1K", "2K", "4K", "8K"] as const;
export const RESOLUTIONS = RESOLUTION_VALUES;
export type Resolution = (typeof RESOLUTION_VALUES)[number];

export const GATEWAY_VALUES = ["openlux", "kie", "fal"] as const;

export const MODEL_VALUES = [
  "nano-banana-3",
  "nano-banana-2",
  "nano-banana-2.1",
  "nano-banana-pro",
  "muse-image-2",
  "muse-image",
  "gpt-image-2.5-flare",
  "gpt-image-2.5-sunburst",
  "flux-2-pro",
  "seedream-5",
  "grok-imagine",
  "qwen-image-2.1",
  "wan-2.7",
] as const;

export const lastChoiceSchema = z.object({
  model: z.enum(MODEL_VALUES),
  gateway: z.enum(GATEWAY_VALUES),
  aspectRatio: z.enum(ASPECT_RATIOS).optional(),
  resolution: z.enum(RESOLUTION_VALUES),
});
export type LastChoice = z.infer<typeof lastChoiceSchema>;

export const DEFAULT_LAST_CHOICE: LastChoice = {
  model: "nano-banana-3",
  gateway: "openlux",
  aspectRatio: "4:5",
  resolution: "2K",
};

export function aspectLabel(width: number, height: number): string {
  if (width <= 0 || height <= 0) return "";
  const ratio = width / height;
  let best: AspectRatio = "1:1";
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const label of ASPECT_RATIOS) {
    const [w, h] = label.split(":").map(Number);
    if (!w || !h) continue;
    const diff = Math.abs(ratio - w / h);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = label;
    }
  }
  return best;
}

export function parseLastChoice(raw: unknown): LastChoice | null {
  let value = raw;
  if (value && typeof value === "object" && "model" in value) {
    const model = (value as { model?: unknown }).model;
    if (model === "gpt-image" || model === "gpt-image-1.5") {
      value = { ...(value as object), model: "gpt-image-2.5-flare" };
    }
  }
  const parsed = lastChoiceSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function modelUsesResolution(model: ModelId): boolean {
  return model.startsWith("nano-banana") || model.startsWith("gpt-image") || model === "qwen-image-2.1";
}

/** Size sent when the caller named none: 2K for every model that takes a resolution field, else the provider's own. */
export function defaultResolution(model: ModelId): "2K" | undefined {
  return modelUsesResolution(model) || model === "wan-2.7" || model === "muse-image-2" ? "2K" : undefined;
}

export function gptImageSize(aspect?: string): "square_hd" | "portrait_4_3" | "portrait_16_9" | "landscape_4_3" | "landscape_16_9" {
  if (!aspect || aspect === "1:1") return "square_hd";
  if (aspect === "9:16") return "portrait_16_9";
  if (aspect === "4:5" || aspect === "3:4" || aspect === "2:3") return "portrait_4_3";
  if (aspect === "16:9" || aspect === "21:9") return "landscape_16_9";
  return "landscape_4_3";
}

export function gptImageQuality(resolution?: string): "medium" | "high" | "xhigh" {
  if (resolution === "1K") return "medium";
  if (resolution === "4K") return "xhigh";
  return "high";
}

function parseAspect(value: string | undefined): AspectRatio | null {
  if (!value) return null;
  return (ASPECT_RATIOS as readonly string[]).includes(value) ? (value as AspectRatio) : null;
}

function parseResolution(value: string | undefined): Resolution | null {
  if (!value) return null;
  const normalized = value.trim().toUpperCase();
  return (RESOLUTIONS as readonly string[]).includes(normalized) ? (normalized as Resolution) : null;
}

function parseSuggestedModel(value: string | undefined): ModelId | null {
  return parseModel(value);
}

function parseSuggestedGateway(value: string | undefined): GatewayId | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "openlux" || normalized === "openlux.ai") return "openlux";
  if (normalized === "kie" || normalized === "kie.ai") return "kie";
  if (normalized === "fal" || normalized === "fal.ai") return "fal";
  return null;
}

export type PickerEnabled = EnabledModels;

function availableModels(enabled: PickerEnabled): ModelId[] {
  return MODEL_VALUES.filter((id) => enabled[id]);
}

export function resolvePickerSelection(input: {
  enabled: PickerEnabled;
  defaultGateway: GatewayId;
  last: LastChoice | null;
  suggestedModel?: string;
  suggestedGateway?: string;
  suggestedAspect?: string;
  suggestedResolution?: string;
}): LastChoice {
  const available = availableModels(input.enabled);
  const suggestedModel = parseSuggestedModel(input.suggestedModel);
  const lastModel = input.last && available.includes(input.last.model) ? input.last.model : null;
  const model: ModelId =
    (suggestedModel && available.includes(suggestedModel) ? suggestedModel : null) ??
    lastModel ??
    available[0] ??
    DEFAULT_LAST_CHOICE.model;

  const allowed = modelAllowedGateways(model);
  const suggestedGateway = parseSuggestedGateway(input.suggestedGateway);
  let gateway: GatewayId;
  if (allowed.length === 1) {
    gateway = allowed[0]!;
  } else if (suggestedGateway && allowed.includes(suggestedGateway)) {
    gateway = suggestedGateway;
  } else if (allowed.includes(input.defaultGateway)) {
    gateway = input.defaultGateway;
  } else if (model === "muse-image") {
    gateway = "fal";
  } else {
    gateway = allowed[0]!;
  }

  const aspectRatio =
    parseAspect(input.suggestedAspect) ??
    parseAspect(input.last?.aspectRatio) ??
    DEFAULT_LAST_CHOICE.aspectRatio;

  const resolution =
    parseResolution(input.suggestedResolution) ??
    (input.last && parseResolution(input.last.resolution)) ??
    DEFAULT_LAST_CHOICE.resolution;

  return { model, gateway, aspectRatio, resolution };
}

export const pickerPayloadSchema = z.object({
  prompt: z.string(),
  profileName: z.string().nullable(),
  sourceImages: z.array(z.string()).default([]),
  models: z.array(
    z.object({
      id: z.enum(MODEL_VALUES),
      enabled: z.boolean(),
    }),
  ),
  selected: lastChoiceSchema,
  locale: z.enum(["en", "ru"]).optional(),
});
export type PickerPayload = z.infer<typeof pickerPayloadSchema>;

export const pickerResponseSchema = lastChoiceSchema;
export type PickerResponse = LastChoice;
