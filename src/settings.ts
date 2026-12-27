import { z } from "zod";
import type { EnabledModels, GatewayId } from "./models.js";
import { MODEL_IDS, MODEL_SETTING } from "./models.ts";
import { DEFAULT_CONCURRENCY, MAX_CONCURRENCY, MIN_CONCURRENCY, clampConcurrency } from "./queue.ts";

export const THINKING_LEVELS = ["minimal", "medium", "high"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export const settingsSchema = z.object({
  nanoBanana3: z.boolean(),
  nanoBanana2: z.boolean(),
  nanoBanana21: z.boolean(),
  nanoBananaPro: z.boolean(),
  museImage2: z.boolean(),
  museImage: z.boolean(),
  gptImage25Flare: z.boolean(),
  gptImage25Sunburst: z.boolean(),
  flux2Pro: z.boolean(),
  seedream5: z.boolean(),
  grokImagine: z.boolean(),
  qwenImage21: z.boolean(),
  wan27: z.boolean(),
  defaultGateway: z.enum(["openlux", "kie", "fal"]),
  openluxKeyCatalog: z.string(),
  falKeyCatalog: z.string(),
  kieKeyCatalog: z.string(),
  /** Default Gemini 3 thinking depth ("low" is invalid on Gemini 3 and returns HTTP 400). */
  thinkingLevel: z.enum(["minimal", "medium", "high"]),
  uiLocale: z.enum(["auto", "en", "ru"]),
  /** Provider calls running at once, across the panel, chat, CLI and sheet builds. */
  concurrency: z.number().int().min(MIN_CONCURRENCY).max(MAX_CONCURRENCY),
  /** When true, image_studio_generate runs immediately in chat without waiting for the Send confirmation form. */
  autoApproveGenerate: z.boolean(),
  /** Background Blender for texture-by-model (prepare/apply on the project host). */
  blenderPath: z.string(),
});

export type StudioSettings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: StudioSettings = {
  nanoBanana3: true,
  nanoBanana2: true,
  nanoBanana21: true,
  nanoBananaPro: true,
  museImage2: true,
  museImage: true,
  gptImage25Flare: false,
  gptImage25Sunburst: false,
  flux2Pro: false,
  seedream5: false,
  grokImagine: false,
  qwenImage21: true,
  wan27: true,
  defaultGateway: "openlux",
  openluxKeyCatalog: "",
  falKeyCatalog: "",
  kieKeyCatalog: "",
  thinkingLevel: "medium",
  uiLocale: "auto",
  concurrency: DEFAULT_CONCURRENCY,
  autoApproveGenerate: false,
  blenderPath: "/Applications/Blender.app/Contents/MacOS/Blender",
};

function readBool(source: Record<string, unknown>, key: string, fallback: boolean): boolean {
  return typeof source[key] === "boolean" ? (source[key] as boolean) : fallback;
}

function readText(source: Record<string, unknown>, key: string, fallback: string): string {
  const value = source[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}

export function mergeSettings(raw: unknown): StudioSettings {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    nanoBanana3: readBool(source, "nanoBanana3", DEFAULT_SETTINGS.nanoBanana3),
    nanoBanana2: readBool(source, "nanoBanana2", DEFAULT_SETTINGS.nanoBanana2),
    nanoBanana21: readBool(source, "nanoBanana21", DEFAULT_SETTINGS.nanoBanana21),
    nanoBananaPro: readBool(source, "nanoBananaPro", DEFAULT_SETTINGS.nanoBananaPro),
    museImage2: readBool(source, "museImage2", DEFAULT_SETTINGS.museImage2),
    museImage: readBool(source, "museImage", DEFAULT_SETTINGS.museImage),
    gptImage25Flare: readBool(
      source,
      "gptImage25Flare",
      readBool(source, "gptImage", DEFAULT_SETTINGS.gptImage25Flare),
    ),
    gptImage25Sunburst: readBool(source, "gptImage25Sunburst", DEFAULT_SETTINGS.gptImage25Sunburst),
    flux2Pro: readBool(source, "flux2Pro", DEFAULT_SETTINGS.flux2Pro),
    seedream5: readBool(source, "seedream5", DEFAULT_SETTINGS.seedream5),
    grokImagine: readBool(source, "grokImagine", DEFAULT_SETTINGS.grokImagine),
    qwenImage21: readBool(source, "qwenImage21", DEFAULT_SETTINGS.qwenImage21),
    wan27: readBool(source, "wan27", DEFAULT_SETTINGS.wan27),
    defaultGateway:
      source.defaultGateway === "openlux" || source.defaultGateway === "kie" || source.defaultGateway === "fal"
        ? source.defaultGateway
        : DEFAULT_SETTINGS.defaultGateway,
    openluxKeyCatalog: typeof source.openluxKeyCatalog === "string" ? source.openluxKeyCatalog : "",
    falKeyCatalog: typeof source.falKeyCatalog === "string" ? source.falKeyCatalog : "",
    kieKeyCatalog: typeof source.kieKeyCatalog === "string" ? source.kieKeyCatalog : "",
    thinkingLevel:
      source.thinkingLevel === "minimal" || source.thinkingLevel === "medium" || source.thinkingLevel === "high"
        ? source.thinkingLevel
        : DEFAULT_SETTINGS.thinkingLevel,
    uiLocale: source.uiLocale === "en" || source.uiLocale === "ru" || source.uiLocale === "auto"
      ? source.uiLocale
      : DEFAULT_SETTINGS.uiLocale,
    concurrency: clampConcurrency(source.concurrency ?? DEFAULT_SETTINGS.concurrency),
    autoApproveGenerate: readBool(source, "autoApproveGenerate", DEFAULT_SETTINGS.autoApproveGenerate),
    blenderPath: readText(source, "blenderPath", DEFAULT_SETTINGS.blenderPath),
  };
}

export function enabledFromSettings(settings: StudioSettings): EnabledModels {
  return Object.fromEntries(
    MODEL_IDS.map((id) => [id, settings[MODEL_SETTING[id]]]),
  ) as EnabledModels;
}

export function asGateway(value: string): GatewayId {
  if (value === "openlux") return "openlux";
  if (value === "fal") return "fal";
  return "kie";
}
