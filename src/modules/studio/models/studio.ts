import { z } from "zod";

/**
 * Pure Studio domain schemas, prompt builders, and upscale routing guards.
 * Zero I/O, zero Node built-ins, zero BB SDK runtime imports.
 */

export const STUDIO_MODES = ["chat-layers", "sprites-2d", "sprite-stack", "pbr-decals"] as const;
export const studioModeSchema = z.enum(STUDIO_MODES);
export type StudioMode = z.infer<typeof studioModeSchema>;

/** Gemini 3 / Nano Banana 3 supports ONLY minimal, medium, high ("low" returns HTTP 400). */
export const THINKING_LEVELS = ["minimal", "medium", "high"] as const;
export const thinkingLevelSchema = z.enum(THINKING_LEVELS);
export type ThinkingLevel = z.infer<typeof thinkingLevelSchema>;

export const API_THINKING_LEVELS = ["MINIMAL", "MEDIUM", "HIGH"] as const;
export const apiThinkingLevelSchema = z.enum(API_THINKING_LEVELS);
export type ApiThinkingLevel = z.infer<typeof apiThinkingLevelSchema>;

export function toApiThinkingLevel(level: ThinkingLevel): ApiThinkingLevel {
  switch (level) {
    case "minimal":
      return "MINIMAL";
    case "medium":
      return "MEDIUM";
    case "high":
      return "HIGH";
  }
}

export const EXACT_SIZE_MIN = 128;
export const EXACT_SIZE_MAX = 8192;

export type ExactDimensions = { width: number; height: number };

const EXACT_SIZE_RE = /^(\d+)x(\d+)$/;

/** Parses a `WIDTHxHEIGHT` string if both dimensions fall in `128..8192`. */
export function parseExactSize(value: string): ExactDimensions | null {
  const match = EXACT_SIZE_RE.exec(value.trim());
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return null;
  if (width < EXACT_SIZE_MIN || width > EXACT_SIZE_MAX) return null;
  if (height < EXACT_SIZE_MIN || height > EXACT_SIZE_MAX) return null;
  return { width, height };
}

export const exactSizeSchema = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    const parsed = parseExactSize(value);
    if (!parsed) {
      ctx.addIssue({
        code: "custom",
        message: `Exact size must be WIDTHxHEIGHT with each dimension in ${EXACT_SIZE_MIN}..${EXACT_SIZE_MAX} (got "${value}")`,
      });
    }
  });

export type ExactSize = z.infer<typeof exactSizeSchema>;

// ---------------------------------------------------------------------------
// 1. Chat & Layers
// ---------------------------------------------------------------------------

export const layerSplitSchema = z
  .object({
    count: z.number().int().min(3).max(6),
    layers: z.array(z.string().trim().min(1)).min(3).max(6),
  })
  .refine((value) => value.layers.length === value.count, {
    message: "layerSplit.layers length must match layerSplit.count",
    path: ["layers"],
  });

export type LayerSplit = z.infer<typeof layerSplitSchema>;

export const chatLayersInputSchema = z.object({
  prompt: z.string().trim().min(1),
  transparent: z.boolean().default(false),
  thinkingLevel: thinkingLevelSchema.default("medium"),
  exactSize: exactSizeSchema.optional(),
  layerSplit: layerSplitSchema.optional(),
  svgLayering: z.boolean().optional(),
  hardMask: z.boolean().optional(),
  circleExtract: z.boolean().optional(),
  keepClause: z.string().trim().min(1).optional(),
});

export type ChatLayersInput = z.input<typeof chatLayersInputSchema>;
export type ParsedChatLayersInput = z.infer<typeof chatLayersInputSchema>;

export const chatLayersOutputSchema = z.object({
  mode: z.literal("chat-layers"),
  prompt: z.string().min(1),
  transparent: z.boolean(),
  thinkingLevel: thinkingLevelSchema,
  apiThinkingLevel: apiThinkingLevelSchema,
  exactSize: exactSizeSchema.optional(),
  task: z.enum(["SVG_LAYERING"]).optional(),
  layerCount: z.number().int().min(3).max(6).optional(),
  outputFormat: z.enum(["png", "jpeg", "svg"]),
  referenceMode: z.enum(["none", "hard-mask", "circle-extract"]),
});

export type ChatLayersOutput = z.infer<typeof chatLayersOutputSchema>;

export function buildChatLayersPrompt(rawInput: ChatLayersInput): string {
  const input = chatLayersInputSchema.parse(rawInput);
  const lines: string[] = [];

  if (input.layerSplit) {
    const { count, layers } = input.layerSplit;
    lines.push(`Scene brief: ${input.prompt}`);
    lines.push(`Decompose the scene into ${count} aligned, full-canvas independent layers:`);
    layers.forEach((layer, idx) => {
      if (idx === 0) {
        lines.push(`1) ${layer} (reconstruct hidden areas behind foreground objects cleanly).`);
      } else {
        lines.push(`${idx + 1}) ${layer} on a fully transparent RGBA background.`);
      }
    });
    lines.push("Constraints: exact 1:1 pixel alignment across all layers; identical camera, lighting, and perspective.");
  } else {
    lines.push(input.prompt);
  }

  if (input.svgLayering) {
    lines.push(
      "Output clean flat vector geometry with semantic grouped layers, crisp scalable paths, explicit solid colors, and clean legible text.",
    );
  }

  if (input.hardMask) {
    lines.push(
      "Hard mask edit: apply the requested change strictly inside the white MASK region while leaving every black unmasked pixel untouched.",
    );
  }

  if (input.circleExtract) {
    lines.push(
      "Visual markup extraction: extract each circled object into its own isolated fully transparent RGBA cutout and reconstruct the clean background plate where objects were removed.",
    );
  }

  if (input.transparent && !input.layerSplit) {
    lines.push("Fully transparent RGBA background, zero cast shadow, no floor plane, no backdrop.");
  }

  if (input.keepClause) {
    lines.push(`Constraints: ${input.keepClause}`);
  }

  return lines.join("\n");
}

export function buildChatLayersSpec(rawInput: ChatLayersInput): ChatLayersOutput {
  const input = chatLayersInputSchema.parse(rawInput);
  const transparent = input.transparent || Boolean(input.layerSplit) || Boolean(input.circleExtract);
  const outputFormat = input.svgLayering ? "svg" : transparent ? "png" : "jpeg";
  const referenceMode = input.hardMask ? "hard-mask" : input.circleExtract ? "circle-extract" : "none";

  return chatLayersOutputSchema.parse({
    mode: "chat-layers",
    prompt: buildChatLayersPrompt(input),
    transparent,
    thinkingLevel: input.thinkingLevel,
    apiThinkingLevel: toApiThinkingLevel(input.thinkingLevel),
    exactSize: input.exactSize,
    task: input.svgLayering ? "SVG_LAYERING" : undefined,
    layerCount: input.layerSplit?.count,
    outputFormat,
    referenceMode,
  });
}

// ---------------------------------------------------------------------------
// 2. 2D Sprites & JSON Atlas (Phaser / Godot / PixiJS)
// ---------------------------------------------------------------------------

export const SPRITE_VIEWPOINTS = ["platformer", "isometric", "top-down"] as const;
export const spriteViewpointSchema = z.enum(SPRITE_VIEWPOINTS);
export type SpriteViewpoint = z.infer<typeof spriteViewpointSchema>;

export const SPRITE_LAYOUTS = ["row", "grid"] as const;
export const spriteLayoutSchema = z.enum(SPRITE_LAYOUTS);
export type SpriteLayout = z.infer<typeof spriteLayoutSchema>;

export const sprites2dInputSchema = z.object({
  prompt: z.string().trim().min(1),
  viewpoint: spriteViewpointSchema,
  action: z.string().trim().min(1),
  frames: z.number().int().min(2).max(16),
  layout: spriteLayoutSchema.default("row"),
  style: z.string().trim().min(1).optional(),
  exactSize: exactSizeSchema.optional(),
  facing: z.enum(["right", "left", "down", "up"]).optional(),
  fps: z.number().positive().max(120).default(8),
  thinkingLevel: thinkingLevelSchema.default("high"),
});

export type Sprites2dInput = z.input<typeof sprites2dInputSchema>;
export type ParsedSprites2dInput = z.infer<typeof sprites2dInputSchema>;

export const spriteRectSchema = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  w: z.number().int().positive(),
  h: z.number().int().positive(),
});

export const spriteSizeSchema = z.object({
  w: z.number().int().positive(),
  h: z.number().int().positive(),
});

export const spriteAtlasFrameSchema = z.object({
  frame: spriteRectSchema,
  rotated: z.boolean(),
  trimmed: z.boolean(),
  spriteSourceSize: spriteRectSchema,
  sourceSize: spriteSizeSchema,
  pivot: z
    .object({
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
    })
    .optional(),
});

export type SpriteAtlasFrame = z.infer<typeof spriteAtlasFrameSchema>;

/** TexturePacker JSON Hash atlas compatible with Phaser 3, PixiJS, and Godot. */
export const spriteAtlasSchema = z.object({
  frames: z.record(z.string().min(1), spriteAtlasFrameSchema),
  animations: z.record(z.string().min(1), z.array(z.string().min(1))).optional(),
  meta: z.object({
    app: z.string().min(1),
    version: z.string().min(1),
    image: z.string().min(1),
    format: z.literal("RGBA8888"),
    size: spriteSizeSchema,
    scale: z.string().min(1),
    fps: z.number().positive(),
  }),
});

export type SpriteAtlas = z.infer<typeof spriteAtlasSchema>;

export const sprites2dOutputSchema = z.object({
  mode: z.literal("sprites-2d"),
  prompt: z.string().min(1),
  aspectRatio: z.enum(["16:9", "1:1"]),
  exactSize: exactSizeSchema.optional(),
  transparent: z.literal(true),
  thinkingLevel: thinkingLevelSchema,
  apiThinkingLevel: apiThinkingLevelSchema,
  frames: z.number().int().min(2).max(16),
  layout: spriteLayoutSchema,
  fps: z.number().positive(),
  atlas: spriteAtlasSchema.optional(),
});

export type Sprites2dOutput = z.infer<typeof sprites2dOutputSchema>;

function spriteViewpointLabel(viewpoint: SpriteViewpoint): string {
  switch (viewpoint) {
    case "platformer":
      return "side-view platformer";
    case "isometric":
      return "isometric";
    case "top-down":
      return "top-down";
  }
}

export function computeSpriteGridDimensions(frames: number): { rows: number; cols: number } {
  const cols = Math.ceil(Math.sqrt(frames));
  const rows = Math.ceil(frames / cols);
  return { rows, cols };
}

export function buildSprites2dPrompt(rawInput: Sprites2dInput): string {
  const input = sprites2dInputSchema.parse(rawInput);
  const viewLabel = spriteViewpointLabel(input.viewpoint);
  const facing = input.facing ?? (input.viewpoint === "platformer" ? "right" : undefined);
  const facingClause = facing ? `, facing ${facing}` : "";

  const layoutClause =
    input.layout === "row"
      ? `arranged in one single horizontal row of ${input.frames} evenly spaced frames from left to right${facingClause}`
      : (() => {
          const { rows, cols } = computeSpriteGridDimensions(input.frames);
          return `arranged in a clean ${rows}x${cols} grid of ${input.frames} evenly spaced frames in reading order from left to right, top to bottom${facingClause}`;
        })();

  const styleClause = input.style ? `, ${input.style}` : "";

  return [
    `2D ${viewLabel} game sprite sheet of ${input.prompt}: ${input.frames}-frame ${input.action} cycle ${layoutClause}.`,
    `Consistent character height, proportions, and ground baseline across all ${input.frames} frames, crisp outlines${styleClause}.`,
    "Fully transparent RGBA background, wide empty margins between frames, no grid lines, no text, no ground floor.",
  ].join("\n");
}

export function buildSprites2dSpec(rawInput: Sprites2dInput): Sprites2dOutput {
  const input = sprites2dInputSchema.parse(rawInput);
  return sprites2dOutputSchema.parse({
    mode: "sprites-2d",
    prompt: buildSprites2dPrompt(input),
    aspectRatio: input.layout === "row" ? "16:9" : "1:1",
    exactSize: input.exactSize,
    transparent: true,
    thinkingLevel: input.thinkingLevel,
    apiThinkingLevel: toApiThinkingLevel(input.thinkingLevel),
    frames: input.frames,
    layout: input.layout,
    fps: input.fps,
  });
}

// ---------------------------------------------------------------------------
// 3. 2.5D Sprite-Stacking (2x2 Orthographic Turnaround Sheet)
// ---------------------------------------------------------------------------

export const spriteStackInputSchema = z.object({
  objectPrompt: z.string().trim().min(1),
  pixelStyle: z.string().trim().min(1).optional(),
  sliceCount: z.number().int().min(8).max(64).default(24),
  voxelSize: z.number().int().min(16).max(256).default(64),
  thinkingLevel: thinkingLevelSchema.default("high"),
});

export type SpriteStackInput = z.input<typeof spriteStackInputSchema>;
export type ParsedSpriteStackInput = z.infer<typeof spriteStackInputSchema>;

export const spriteStackOutputSchema = z.object({
  mode: z.literal("sprite-stack"),
  prompt: z.string().min(1),
  aspectRatio: z.literal("1:1"),
  transparent: z.literal(true),
  thinkingLevel: thinkingLevelSchema,
  apiThinkingLevel: apiThinkingLevelSchema,
  sliceCount: z.number().int().min(8).max(64),
  voxelSize: z.number().int().min(16).max(256),
});

export type SpriteStackOutput = z.infer<typeof spriteStackOutputSchema>;

/** Empirically verified 2x2 RGBA orthographic turnaround prompt for voxel carving. */
export function buildSpriteStackPrompt(rawInput: SpriteStackInput): string {
  const input = spriteStackInputSchema.parse(rawInput);
  const styleClause = input.pixelStyle ? ` (${input.pixelStyle})` : "";
  return [
    `Crisp pixel-art 2x2 orthographic projection turnaround sheet of ${input.objectPrompt}${styleClause}, arranged in 4 equal quadrants with wide empty transparent gaps:`,
    "top-left is TOP-DOWN orthographic view, top-right is FRONT orthographic view, bottom-left is RIGHT SIDE orthographic view, bottom-right is BACK orthographic view.",
    "Exact matching proportions across all four views, strict orthographic projection with zero perspective distortion, flat crisp pixel clusters, fully transparent background, no text labels, no divider lines.",
  ].join("\n");
}

export function buildSpriteStackSpec(rawInput: SpriteStackInput): SpriteStackOutput {
  const input = spriteStackInputSchema.parse(rawInput);
  return spriteStackOutputSchema.parse({
    mode: "sprite-stack",
    prompt: buildSpriteStackPrompt(input),
    aspectRatio: "1:1",
    transparent: true,
    thinkingLevel: input.thinkingLevel,
    apiThinkingLevel: toApiThinkingLevel(input.thinkingLevel),
    sliceCount: input.sliceCount,
    voxelSize: input.voxelSize,
  });
}

// ---------------------------------------------------------------------------
// 4. PBR Decals (2-Wave Verified at 0.999 Silhouette IoU)
// ---------------------------------------------------------------------------

export const PBR_WAVE2_MAPS = ["normal", "depth", "roughness"] as const;
export const pbrWave2MapSchema = z.enum(PBR_WAVE2_MAPS);
export type PbrWave2Map = z.infer<typeof pbrWave2MapSchema>;

export const pbrDecalsInputSchema = z.object({
  prompt: z.string().trim().min(1),
  thinkingLevel: thinkingLevelSchema.default("high"),
  exactSize: exactSizeSchema.optional(),
  maps: z.array(pbrWave2MapSchema).min(1).default(["normal", "depth", "roughness"]),
});

export type PbrDecalsInput = z.input<typeof pbrDecalsInputSchema>;
export type ParsedPbrDecalsInput = z.infer<typeof pbrDecalsInputSchema>;

export const pbrDecalsOutputSchema = z.object({
  mode: z.literal("pbr-decals"),
  wave1: z.object({
    prompt: z.string().min(1),
    transparent: z.literal(true),
    thinkingLevel: thinkingLevelSchema,
    apiThinkingLevel: apiThinkingLevelSchema,
    exactSize: exactSizeSchema.optional(),
  }),
  wave2: z.object({
    normal: z.string().min(1).optional(),
    depth: z.string().min(1).optional(),
    roughness: z.string().min(1).optional(),
    thinkingLevel: thinkingLevelSchema,
    apiThinkingLevel: apiThinkingLevelSchema,
  }),
  freeMaskFromAlpha: z.literal(true),
});

export type PbrDecalsOutput = z.infer<typeof pbrDecalsOutputSchema>;

/** Wave 1: Isolated top-down orthographic RGBA diffuse albedo decal. */
export function buildPbrAlbedoPrompt(subject: string): string {
  const clean = z.string().trim().min(1).parse(subject);
  return [
    `Isolated top-down orthographic game decal of ${clean}, centered with generous transparent margin on all sides.`,
    "Flat diffuse albedo lighting: even overcast top light, zero directional cast shadows, zero specular glare.",
    "Fully transparent RGBA background, no floor plane.",
  ].join("\n");
}

/** Wave 2: OpenGL tangent-space RGB surface normal map (Y+ green-up, #8080FF flat). */
export function buildPbrNormalPrompt(): string {
  return [
    "Generate a pixel-aligned OpenGL tangent-space RGB surface normal map from Image 1. Flat facing surfaces must be neutral normal-map lavender-blue (#8080FF), raised bevels and ridges encode X in red and Y+ up in green, cracks slope inward. Strip all diffuse color, moss, dirt, and lighting completely.",
    "Constraints: preserve the exact 1:1 pixel silhouette, grooves, cracks, and canvas alignment of Image 1 with zero shift or scaling.",
  ].join("\n");
}

/** Wave 2: Grayscale height/depth relief map (#000000 empty/grooves to #FFFFFF highest rim). */
export function buildPbrDepthPrompt(): string {
  return [
    "Generate a pixel-aligned grayscale height/depth map from Image 1. Pure black (#000000) for empty background and deepest carved grooves/cracks, mid-gray for flat face, bright white (#FFFFFF) for highest raised rim and thickest relief. Pure monochrome grayscale only, zero color, zero cast shadows.",
    "Constraints: preserve the exact 1:1 pixel silhouette, grooves, cracks, and canvas alignment of Image 1 with zero shift or scaling.",
  ].join("\n");
}

/** Wave 2: Grayscale PBR roughness map (#303030-#606060 smooth to #B0B0B0-#F0F0F0 matte). */
export function buildPbrRoughnessPrompt(): string {
  return [
    "Generate a pixel-aligned grayscale PBR roughness map from Image 1. Darker grays (#303030–#606060) for smooth worn polished areas, brighter grays (#B0B0B0–#F0F0F0) for dry matte dust/moss/cracks, pure black (#000000) outside the silhouette. Pure monochrome grayscale only.",
    "Constraints: preserve the exact 1:1 pixel silhouette and alignment of Image 1 with zero shift or scaling.",
  ].join("\n");
}

export function buildPbrDecalSpec(rawInput: PbrDecalsInput): PbrDecalsOutput {
  const input = pbrDecalsInputSchema.parse(rawInput);
  const selected = new Set(input.maps);
  const apiThinkingLevel = toApiThinkingLevel(input.thinkingLevel);

  return pbrDecalsOutputSchema.parse({
    mode: "pbr-decals",
    wave1: {
      prompt: buildPbrAlbedoPrompt(input.prompt),
      transparent: true,
      thinkingLevel: input.thinkingLevel,
      apiThinkingLevel,
      exactSize: input.exactSize,
    },
    wave2: {
      normal: selected.has("normal") ? buildPbrNormalPrompt() : undefined,
      depth: selected.has("depth") ? buildPbrDepthPrompt() : undefined,
      roughness: selected.has("roughness") ? buildPbrRoughnessPrompt() : undefined,
      thinkingLevel: input.thinkingLevel,
      apiThinkingLevel,
    },
    freeMaskFromAlpha: true,
  });
}

// ---------------------------------------------------------------------------
// 5. Upscale Routing Guard
// ---------------------------------------------------------------------------

export const UPSCALE_TARGETS = ["2K", "4K", "8K"] as const;
export const upscaleTargetSchema = z.enum(UPSCALE_TARGETS);
export type UpscaleTarget = z.infer<typeof upscaleTargetSchema>;

export const upscaleRequestSchema = z.object({
  target: upscaleTargetSchema,
  isPixelArt: z.boolean().optional(),
});

export type UpscaleRequest = z.infer<typeof upscaleRequestSchema>;

export type UpscaleValidationResult =
  | {
      ok: true;
      target: UpscaleTarget;
      provider: "kie";
      model: "nano-banana-3-upscale";
      timeoutMs: number;
      note: string;
    }
  | {
      ok: false;
      code: "PIXEL_ART_BLOCKED" | "INVALID_TARGET";
      message: string;
      recommendation: string;
    };

export const UPSCALE_TIMEOUT_MS: Record<UpscaleTarget, number> = {
  "2K": 150_000,
  "4K": 150_000,
  "8K": 300_000,
};

/**
 * Guards AI upscale requests:
 * - Blocks pixel art (AI upscaling smears sharp pixel clusters; recommend integer nearest-neighbor scaling).
 * - Routes valid 2K/4K/8K upscales to `kie` (`nano-banana-3-upscale`), since OpenLux returns 503 for `task: UPSCALE`.
 */
export function validateUpscaleRequest(request: {
  target: string;
  isPixelArt?: boolean;
}): UpscaleValidationResult {
  const parsed = upscaleRequestSchema.safeParse(request);
  if (!parsed.success) {
    return {
      ok: false,
      code: "INVALID_TARGET",
      message: `Unsupported upscale target "${String(request.target)}". Expected one of: ${UPSCALE_TARGETS.join(", ")}.`,
      recommendation: "Choose 2K, 4K, or 8K.",
    };
  }

  if (parsed.data.isPixelArt) {
    return {
      ok: false,
      code: "PIXEL_ART_BLOCKED",
      message:
        "AI upscaling is blocked for pixel art because it distorts and blurs crisp pixel clusters.",
      recommendation:
        "Use integer nearest-neighbor scaling (for example 2x, 4x, or 8x) instead of AI upscale.",
    };
  }

  const { target } = parsed.data;
  return {
    ok: true,
    target,
    provider: "kie",
    model: "nano-banana-3-upscale",
    timeoutMs: UPSCALE_TIMEOUT_MS[target],
    note: "Route via kie.ai (nano-banana-3-upscale); OpenLux Discounted-Banana-1 returns 503 for task: UPSCALE.",
  };
}
