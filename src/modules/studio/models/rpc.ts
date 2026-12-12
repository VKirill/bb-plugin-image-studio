import { z } from "zod";
import { exactSizeSchema, studioModeSchema, thinkingLevelSchema, upscaleTargetSchema } from "./studio.ts";

export const studioRunInputSchema = z.object({
  mode: studioModeSchema,
  prompt: z.string().trim().min(1).max(4000),
  projectId: z.string().optional(),
  projectPath: z.string().optional().nullable(),
  model: z.string().optional(),
  gateway: z.enum(["openlux", "kie", "fal"]).optional(),
  aspectRatio: z.string().optional(),
  resolution: z.enum(["1K", "2K", "4K", "8K"]).optional(),
  exactSize: exactSizeSchema.optional(),
  transparent: z.boolean().default(true),
  thinkingLevel: thinkingLevelSchema.default("medium"),
  sourceDataUris: z.array(z.string()).max(14).optional(),
  maskDataUri: z.string().optional(),
  layerCount: z.number().int().min(3).max(6).optional(),
  layerNames: z.array(z.string()).max(6).optional(),
  svgLayering: z.boolean().optional(),
  circleExtract: z.boolean().optional(),
  viewpoint: z.enum(["platformer", "isometric", "top-down"]).optional(),
  action: z.string().optional(),
  frames: z.number().int().min(2).max(16).optional(),
  layout: z.enum(["row", "grid"]).optional(),
  sliceCount: z.number().int().min(8).max(64).optional(),
  voxelSize: z.number().int().min(16).max(256).optional(),
  pbrMaps: z.array(z.enum(["normal", "depth", "roughness"])).optional(),
});
export type StudioRunInput = z.infer<typeof studioRunInputSchema>;

export const studioLayerItemSchema = z.object({
  id: z.string(),
  label: z.string(),
  path: z.string(),
  mimeType: z.string(),
  dataUri: z.string(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});
export type StudioLayerItem = z.infer<typeof studioLayerItemSchema>;

export const studioRunOutputSchema = z.object({
  ok: z.literal(true),
  id: z.string(),
  mode: studioModeSchema,
  model: z.string(),
  gateway: z.string(),
  path: z.string(),
  mimeType: z.string(),
  dataUri: z.string(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  elapsedMs: z.number().int().nonnegative(),
  layers: z.array(studioLayerItemSchema).optional(),
  svgContent: z.string().optional(),
  svgPath: z.string().optional(),
  atlasJson: z.string().optional(),
  atlasPath: z.string().optional(),
  pbrMaps: z
    .object({
      albedo: studioLayerItemSchema,
      mask: studioLayerItemSchema.optional(),
      normal: studioLayerItemSchema.optional(),
      depth: studioLayerItemSchema.optional(),
      roughness: studioLayerItemSchema.optional(),
    })
    .optional(),
  stackViewerPath: z.string().optional(),
  stackSlicesPath: z.string().optional(),
  stackSlicesDataUri: z.string().optional(),
  stackNormalsDataUri: z.string().optional(),
  warnings: z.array(z.string()).optional(),
});
export type StudioRunOutput = z.infer<typeof studioRunOutputSchema>;

export const studioUpscaleInputSchema = z.object({
  projectId: z.string().optional(),
  projectPath: z.string().optional().nullable(),
  sourceGenerationId: z.string().optional(),
  sourceDataUri: z.string().optional(),
  target: upscaleTargetSchema.default("2K"),
  isPixelArt: z.boolean().optional(),
});
export type StudioUpscaleInput = z.infer<typeof studioUpscaleInputSchema>;

export const studioUpscaleOutputSchema = z.object({
  ok: z.literal(true),
  id: z.string(),
  path: z.string(),
  dataUri: z.string(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});
export type StudioUpscaleOutput = z.infer<typeof studioUpscaleOutputSchema>;

export const studioParallaxInputSchema = z.object({
  projectId: z.string().optional(),
  projectPath: z.string().optional().nullable(),
  layerPaths: z.array(z.string().min(1)).min(2).max(6),
  outPath: z.string().min(1),
  motion: z.enum(["pan-right", "pan-left", "dolly-in", "dolly-out", "orbit"]).default("pan-right"),
  duration: z.number().min(1).max(15).default(4),
  fps: z.number().int().min(24).max(60).default(60),
});
export type StudioParallaxInput = z.infer<typeof studioParallaxInputSchema>;

export const studioParallaxOutputSchema = z.object({
  ok: z.literal(true),
  outPath: z.string(),
});
export type StudioParallaxOutput = z.infer<typeof studioParallaxOutputSchema>;
