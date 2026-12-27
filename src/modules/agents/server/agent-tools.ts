import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { BODY_TYPES, type CharacterMode } from "../../../characters.ts";
import {
  GENERATE_PICKER_ID,
  modelUsesResolution,
  pickerResponseSchema,
  resolvePickerSelection,
  type LastChoice,
} from "../../../formats.ts";
import type { Generation } from "../../../generation.ts";
import type { GuiMode } from "../../../gui.ts";
import {
  ITEM_STEPS,
  addEntry,
  buildAttachEntriesForTextureUvRun,
  detachEntry,
  itemSchema,
  itemSummary,
  resolveBlueprintConceptFromItem,
  resolveTextureUvInputsFromItem,
  selectEntry,
} from "../../../item.ts";
import {
  attachConceptEntry,
  attachModelFileEntry,
  attachRunFolderEntry,
  filesFromBlueprintRunFolder,
  filesFromTextureRunFolder,
} from "../../../model-server.ts";
import { MODEL_CONCEPT_VIEWS } from "../../../model.ts";
import { MODEL_IDS, modelEnabled, type GatewayId, type ModelId } from "../../../models.ts";
import { filledSlots, findProfile, type PersonProfile } from "../../../profiles.ts";
import { composePrompt } from "../../../prompt.ts";
import { formatUnknownError } from "../../../providers.ts";
import { isStaleHandleError } from "../../../queue.ts";
import { QWEN_GENERATE_CAP, parseRefsOption, refLimit, selectRefs } from "../../../refs.ts";
import { DECAL_ASPECTS, MAX_VARIANTS, type RobloxMode } from "../../../roblox.ts";
import { enabledFromSettings, type StudioSettings } from "../../../settings.ts";
import { isNudeSlot, modelAllowsNude, type SlotId } from "../../../slots.ts";
import type { WebMode } from "../../../web.ts";
import type { createAssetRunner, Section } from "../../assets/server/asset-runner.ts";
import type { createModelRunner } from "../../model/server/model-runner.ts";
import type { StudioService } from "../../studio/server/studio-service.ts";

const bodySchema = z.enum(BODY_TYPES);
const modelTextureSizeSchema = z.union([z.literal(1024), z.literal(2048)]);
const modelPartsSchema = z.union([
  z.record(z.string(), z.string()),
  z.array(z.object({ material: z.string().min(1), part: z.string().min(1) }).strict()),
]);
const modelConceptViewSchema = z.enum(MODEL_CONCEPT_VIEWS);
const blueprintViewSchema = z.enum(["front", "side", "back", "top"]);
const blueprintStyleSchema = z.enum(["clay+wire", "clean line", "clean-line"]);
const imageStudioModelModeSchema = z.enum(["texture-uv", "blueprint", "sprite-stack", "item"]);

export const imageStudioGenerateParamsSchema = z.object({
  prompt: z.string().min(1),
  profile: z.string().optional(),
  images: z.array(z.string().min(1)).max(14).optional(),
  model: z.string().optional(),
  gateway: z.enum(["openlux", "kie", "fal"]).optional(),
  aspectRatio: z.string().optional(),
  resolution: z.string().optional(),
  refs: z.string().optional(),
  transparent: z.boolean().optional(),
  thinkingLevel: z.enum(["minimal", "medium", "high"]).optional(),
  exactSize: z.string().optional(),
  mode: z
    .enum([
      "photo",
      "chat-layers",
      "layers",
      "svg",
      "sprites",
      "sprites-2d",
      "sprite-stack",
      "pbr",
      "pbr-decals",
      "upscale",
    ])
    .optional(),
  mask: z.string().optional(),
  svgLayering: z.boolean().optional(),
  layerCount: z.number().int().min(3).max(6).optional(),
  layerNames: z.array(z.string()).max(6).optional(),
  viewpoint: z.enum(["platformer", "isometric", "top-down"]).optional(),
  action: z.string().optional(),
  frames: z.number().int().min(2).max(16).optional(),
  layout: z.enum(["row", "grid"]).optional(),
  sliceCount: z.number().int().min(8).max(64).optional(),
  voxelSize: z.number().int().min(16).max(256).optional(),
  pbrMaps: z.array(z.enum(["normal", "depth", "roughness"])).optional(),
  isPixelArt: z.boolean().optional(),
});

export const imageStudioAssetsParamsSchema = z.object({
  domain: z.enum(["game-ui", "character", "textures-vfx", "roblox", "web"]),
  mode: z.string().min(1),
  prompt: z.string().default(""),
  items: z.string().optional(),
  equipment: z.string().optional(),
  accessories: z.string().optional(),
  name: z.string().optional(),
  body: bodySchema.optional(),
  states: z.boolean().optional(),
  variants: z.number().int().min(1).max(MAX_VARIANTS).optional(),
  frames: z.number().int().optional(),
  aspect: z.enum(DECAL_ASPECTS).optional(),
  vector: z.boolean().optional(),
  project: z.string().optional(),
  images: z.array(z.string().min(1)).max(4).optional(),
});

export const imageStudioModelParamsSchema = z
  .object({
    mode: imageStudioModelModeSchema,
    model: z.string().optional(),
    object: z.string().optional(),
    prompt: z.string().default(""),
    parts: modelPartsSchema.optional(),
    images: z.array(z.string().min(1)).max(2).optional(),
    size: modelTextureSizeSchema.optional(),
    variants: z.number().int().min(1).max(MAX_VARIANTS).optional(),
    subject: z.string().max(120).optional(),
    conceptNote: z.string().max(500).optional(),
    projectConcept: z.boolean().optional(),
    conceptView: modelConceptViewSchema.optional(),
    views: z.array(blueprintViewSchema).optional(),
    style: blueprintStyleSchema.optional(),
    soft: z.array(z.string().min(1)).optional(),
    rigid: z.array(z.string().min(1)).optional(),
    sideSeparate: z.boolean().optional(),
    blueprintModel: z.enum(["nano-banana-3", "nano-banana-2.1", "nano-banana-2", "muse-image-2", "muse-image"]).optional(),
    resolution: z.enum(["1K", "2K"]).optional(),
    gateway: z.enum(["openlux", "kie", "fal"]).optional(),
    guideFix: z.enum(["on", "off"]).optional(),
    pbr: z.boolean().optional(),
    sliceCount: z.number().int().min(8).max(64).optional(),
    voxelSize: z.number().int().min(16).max(256).optional(),
    project: z.string().optional(),
    item: z.string().optional(),
    action: z.enum(["create", "list", "show", "attach", "select", "detach", "export"]).optional(),
    step: z.enum(ITEM_STEPS).optional(),
    file: z.string().optional(),
    image: z.string().optional(),
    run: z.string().optional(),
    entry: z.string().optional(),
    name: z.string().optional(),
    select: z.boolean().optional(),
    scale: z.string().optional(),
  })
  .superRefine((input, ctx) => {
    if (input.mode === "texture-uv" && !input.model?.trim() && !input.item?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "model or item is required for texture-uv",
        path: ["model"],
      });
    }
    if (input.mode === "blueprint" && !input.images?.[0] && !input.item?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "images[0] concept or item is required for blueprint",
        path: ["images"],
      });
    }
    if (input.mode === "sprite-stack" && !input.prompt.trim() && !input.images?.[0] && !input.item?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "prompt, images[0], or item is required for sprite-stack",
        path: ["prompt"],
      });
    }
    if (input.mode === "item" && !input.action) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "action is required for mode item",
        path: ["action"],
      });
    }
  });

export const AGENT_TOOL_DESCRIPTIONS = {
  image_studio_generate:
    "Generate or edit images via Nano Banana 3, Muse, Qwen (18+) or others: photos, RGBA cutouts, layers, vector SVG, 2D sprites, PBR decals, upscale, and saved people profiles.",
  image_studio_assets:
    "Generate structured project assets with shared folder style: domain game-ui, character (3D A-pose/turnaround/equipment), textures-vfx, roblox pack, or web graphics/SVG.",
  image_studio_model:
    "Run host 3D pipelines: texture-uv (NB3 UV repaint + optional PBR normal/roughness + Blender apply), blueprint, sprite-stack (2.5D voxel slices), or item pipeline.",
} as const;

export const AGENT_CONFIGURE_INSTRUCTIONS =
  "Read the image-studio skill before generating or editing images. Route by target: image_studio_generate for photos, edits, RGBA cutouts, layers, SVG, 2D sprites, PBR decals, upscales, and people profiles (opens Send picker unless auto-approve is on; never write bio/body text for profiles); image_studio_assets for structured project assets with shared folder style (domain: game-ui, character, textures-vfx, roblox, web); image_studio_model for host 3D pipelines (texture-uv + optional pbr, blueprint, sprite-stack, item). Assets and model tools run at once without the Send form.";

export type AgentToolContext = {
  threadId: string;
  projectId?: string | null;
  signal?: AbortSignal;
};

export type AgentToolsDeps = {
  bb: BbPluginApi;
  readSettings: () => Promise<StudioSettings>;
  readLastGenerate: () => Promise<LastChoice | null>;
  readProfileList: () => Promise<PersonProfile[]>;
  refDataUris: (
    profile: PersonProfile,
    slots: SlotId[],
  ) => Promise<{ slots: SlotId[]; uris: string[]; missing: SlotId[] }>;
  threadFolder: (threadId: string, projectId: string | null) => Promise<{ cwd?: string; hostId?: string }>;
  sourceDataUris: (images: string[], projectId: string | null, cwd?: string, hostId?: string) => Promise<string[]>;
  runGenerate: (input: {
    projectId: string | null;
    prompt: string;
    model?: string;
    gateway?: string;
    profile?: string;
    images?: string[];
    refs?: string;
    aspectRatio?: string;
    resolution?: string;
    background?: "auto" | "opaque" | "transparent";
    thinkingLevel?: "minimal" | "medium" | "high";
    exactSize?: string;
    cwd?: string;
    hostId?: string;
  }) => Promise<Generation>;
  assetRunner: ReturnType<typeof createAssetRunner>;
  modelRunner: ReturnType<typeof createModelRunner>;
  studioService: StudioService;
  trackJob: <T>(job: () => Promise<T>) => Promise<T>;
  isReloadingError: (error: unknown) => boolean;
  isSavedAfterReload: (error: unknown) => error is Error & { record: Generation };
  warn: (message: string) => void;
};

export function createAgentTools(deps: AgentToolsDeps) {
  const { bb, assetRunner, modelRunner, studioService, warn } = deps;

  async function resolveProfileForStudio(input: {
    profile: PersonProfile;
    prompt: string;
    model: ModelId;
    gateway: GatewayId;
    refs?: string;
    sourceCount: number;
  }): Promise<{ prompt: string; uris: string[]; refsUsed: SlotId[] }> {
    const parsed = parseRefsOption(input.refs);
    if (!parsed.ok) throw new Error(parsed.error);
    const limit = refLimit(input.model, input.gateway);
    const budget =
      Math.min(limit, input.model === "qwen-image-2.1" ? QWEN_GENERATE_CAP : limit) - input.sourceCount;
    const picked = selectRefs({
      prompt: input.prompt,
      filled: filledSlots(input.profile),
      mode: parsed.mode,
      budget,
      model: input.model,
    });
    if (picked.rejected.length > 0) {
      throw new Error(
        `${picked.rejected.join(", ")} can only be sent to qwen-image-2.1 or wan-2.7 (bare-skin references). Pick one of them or remove ${picked.rejected.length > 1 ? "them" : "it"} from refs.`,
      );
    }
    if (!modelAllowsNude(input.model) && picked.used.some(isNudeSlot)) {
      throw new Error(`Bare-skin references are for Qwen and Wan only; refusing to attach them to ${input.model}.`);
    }
    const loaded = await deps.refDataUris(input.profile, picked.used);
    const composed = composePrompt({
      userPrompt: input.prompt,
      model: input.model,
      sourceCount: input.sourceCount,
      profile: {
        name: input.profile.name,
        heightCm: input.profile.heightCm,
        refs: loaded.slots,
        withNumbers: true,
      },
    });
    return { prompt: composed, uris: loaded.uris, refsUsed: loaded.slots };
  }

  async function executeGenerate(input: z.infer<typeof imageStudioGenerateParamsSchema>, ctx: AgentToolContext) {
    const settings = await deps.readSettings();
    const last = await deps.readLastGenerate();
    const selected = resolvePickerSelection({
      enabled: enabledFromSettings(settings),
      defaultGateway: settings.defaultGateway,
      last,
      suggestedModel: input.model,
      suggestedGateway: input.gateway,
      suggestedAspect: input.aspectRatio,
      suggestedResolution: input.resolution,
    });
    const profiles = await deps.readProfileList();
    const profile = input.profile ? findProfile(profiles, input.profile) : null;
    if (input.profile && !profile) {
      return { content: [{ type: "text" as const, text: `No person profile named "${input.profile}".` }], isError: true };
    }
    let choiceData: LastChoice = selected;
    if (!settings.autoApproveGenerate) {
      let result;
      try {
        result = await bb.ui.requestInput(
          {
            threadId: ctx.threadId,
            rendererId: GENERATE_PICKER_ID,
            title: "Generate image",
            payload: JSON.parse(
              JSON.stringify({
                prompt: input.prompt,
                profileName: profile?.name ?? null,
                sourceImages: input.images ?? [],
                models: MODEL_IDS.map((id) => ({
                  id,
                  enabled: modelEnabled(id, enabledFromSettings(settings)),
                })),
                selected,
                locale: settings.uiLocale === "auto" ? undefined : settings.uiLocale,
              }),
            ),
          },
          { signal: ctx.signal },
        );
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Could not show the generate buttons (${formatUnknownError(error)}). Only one prompt can wait at a time.`,
            },
          ],
          isError: true,
        };
      }
      if (result.outcome === "cancelled") {
        return {
          content: [
            {
              type: "text" as const,
              text:
                result.reason === "timeout"
                  ? "The generate form timed out. Ask the user again if they still want the image."
                  : "The user cancelled the generate form. Do not generate.",
            },
          ],
          isError: true,
        };
      }
      const choice = pickerResponseSchema.safeParse(result.value);
      if (!choice.success) {
        return { content: [{ type: "text" as const, text: "The generate form returned an invalid choice." }], isError: true };
      }
      choiceData = choice.data;
    }

    const folder = await deps.threadFolder(ctx.threadId, ctx.projectId || null);
    const cwd = folder.cwd;
    const hostId = folder.hostId;

    try {
      if (input.mode === "upscale") {
        const sourceImg = input.images?.[0];
        if (!sourceImg) {
          return { content: [{ type: "text" as const, text: "Upscale mode requires images[0]." }], isError: true };
        }
        const [sourceDataUri] = await deps.sourceDataUris([sourceImg], ctx.projectId || null, cwd, hostId);
        // Confirmed picker choice takes precedence over the agent's initial suggestion.
        const rawTarget = (choiceData.resolution ?? input.resolution ?? "2K").toUpperCase();
        if (rawTarget !== "2K" && rawTarget !== "4K" && rawTarget !== "8K") {
          return { content: [{ type: "text" as const, text: `Upscale target must be one of "2K", "4K", "8K" (got "${rawTarget}").` }], isError: true };
        }
        const target = rawTarget;
        const out = await deps.trackJob(() =>
          studioService.studioUpscale({
            projectId: ctx.projectId || undefined,
            projectPath: cwd,
            sourceDataUri,
            target,
            isPixelArt: input.isPixelArt,
          }),
        );
        return [
          `Saved upscaled image (${target}): ${out.path}`,
          out.width && out.height ? `${out.width}×${out.height}` : null,
        ]
          .filter(Boolean)
          .join("\n");
      }

      const mappedStudioMode =
        input.mode === "chat-layers" || input.mode === "layers" || input.mode === "svg"
          ? "chat-layers"
          : input.mode === "sprites" || input.mode === "sprites-2d"
            ? "sprites-2d"
            : input.mode === "sprite-stack"
              ? "sprite-stack"
              : input.mode === "pbr" || input.mode === "pbr-decals"
                ? "pbr-decals"
                : input.svgLayering || input.mask || input.layerCount
                  ? "chat-layers"
                  : null;

      if (mappedStudioMode) {
        const sourceUris = await deps.sourceDataUris(input.images ?? [], ctx.projectId || null, cwd, hostId);
        const maskUris = input.mask
          ? input.mask.startsWith("data:")
            ? [input.mask]
            : await deps.sourceDataUris([input.mask], ctx.projectId || null, cwd, hostId)
          : [];
        let effectivePrompt = input.prompt;
        let combinedUris = sourceUris;
        let refsUsed: SlotId[] | undefined;
        if (profile) {
          const resolvedProfile = await resolveProfileForStudio({
            profile,
            prompt: input.prompt,
            model: choiceData.model,
            gateway: choiceData.gateway,
            refs: input.refs,
            sourceCount: sourceUris.length,
          });
          effectivePrompt = resolvedProfile.prompt;
          combinedUris = [...sourceUris, ...resolvedProfile.uris];
          refsUsed = resolvedProfile.refsUsed;
        }
        // Confirmed picker edits MUST override the agent's initial suggestion.
        const rawRes = choiceData.resolution?.toUpperCase();
        const resolution = rawRes === "1K" || rawRes === "2K" || rawRes === "4K" || rawRes === "8K" ? rawRes : undefined;
        const out = await deps.trackJob(() =>
          studioService.studioRun({
            mode: mappedStudioMode,
            prompt: effectivePrompt,
            projectId: ctx.projectId || undefined,
            projectPath: cwd,
            model: choiceData.model,
            gateway: choiceData.gateway,
            aspectRatio: choiceData.aspectRatio,
            resolution: input.exactSize ? undefined : resolution,
            exactSize: input.exactSize,
            transparent: input.transparent ?? mappedStudioMode !== "chat-layers",
            thinkingLevel: input.thinkingLevel ?? settings.thinkingLevel,
            sourceDataUris: combinedUris.length > 0 ? combinedUris : undefined,
            maskDataUri: maskUris[0],
            layerCount: input.layerCount,
            layerNames: input.layerNames,
            svgLayering: input.svgLayering || input.mode === "svg",
            viewpoint: input.viewpoint,
            action: input.action,
            frames: input.frames,
            layout: input.layout,
            sliceCount: input.sliceCount,
            voxelSize: input.voxelSize,
            pbrMaps: input.pbrMaps,
          }),
        );
        return [
          `Saved ${out.mode} output via ${out.model} on ${out.gateway}`,
          out.width && out.height ? `${out.width}×${out.height}` : null,
          out.path,
          refsUsed ? `References sent: ${refsUsed.length > 0 ? refsUsed.join(", ") : "none"}` : null,
          out.svgPath ? `SVG: ${out.svgPath}` : null,
          out.atlasPath ? `Atlas: ${out.atlasPath}` : null,
          out.stackSlicesPath ? `Slices: ${out.stackSlicesPath}` : null,
          out.stackViewerPath ? `Viewer: ${out.stackViewerPath}` : null,
          out.layers?.length ? `Layers (${out.layers.length}): ${out.layers.map((l) => l.path).join(", ")}` : null,
          out.warnings?.length ? `Warnings: ${out.warnings.join("; ")}` : null,
        ]
          .filter(Boolean)
          .join("\n");
      }

      const record = await deps.runGenerate({
        projectId: ctx.projectId || null,
        prompt: input.prompt,
        model: choiceData.model,
        gateway: choiceData.gateway,
        profile: profile?.name ?? input.profile,
        images: input.images,
        refs: input.refs,
        aspectRatio: choiceData.aspectRatio,
        resolution: input.exactSize ? undefined : modelUsesResolution(choiceData.model) ? choiceData.resolution : undefined,
        background: input.transparent ? "transparent" : undefined,
        thinkingLevel: input.thinkingLevel,
        exactSize: input.exactSize,
        cwd,
        hostId,
      });
      return [
        `Saved ${record.filename} via ${record.model} on ${record.gateway}`,
        record.width && record.height ? `${record.width}×${record.height}` : null,
        modelUsesResolution(choiceData.model) ? `size ${choiceData.resolution}` : null,
        record.projectPath ? record.projectPath : null,
        record.refsUsed
          ? `References sent: ${record.refsUsed.length > 0 ? record.refsUsed.join(", ") : "none"}${record.refsDropped ? ` (left out: ${record.refsDropped.join(", ")})` : ""}`
          : null,
      ]
        .filter(Boolean)
        .join("\n");
    } catch (error) {
      if (deps.isSavedAfterReload(error)) {
        return `${error.message}\nSaved ${error.record.filename} via ${error.record.model} on ${error.record.gateway}`;
      }
      if (isStaleHandleError(error) || deps.isReloadingError(error)) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Image Studio was reloaded while this ran and nothing was saved. Call image_studio_generate again.",
            },
          ],
          isError: true,
        };
      }
      return { content: [{ type: "text" as const, text: formatUnknownError(error) }], isError: true };
    }
  }

  async function executeAssets(input: z.infer<typeof imageStudioAssetsParamsSchema>, ctx: AgentToolContext) {
    try {
      const folder = await deps.threadFolder(ctx.threadId, ctx.projectId || null);
      const effectivePrompt = input.items?.trim() ? input.items : input.prompt;

      if (input.domain === "textures-vfx") {
        if (input.mode === "decal") {
          const sourceUris = await deps.sourceDataUris(input.images ?? [], ctx.projectId || null, folder.cwd, folder.hostId);
          const out = await deps.trackJob(() =>
            studioService.studioRun({
              mode: "pbr-decals",
              prompt: effectivePrompt || "game surface decal",
              projectId: ctx.projectId || undefined,
              projectPath: folder.cwd,
              transparent: true,
              thinkingLevel: "high",
              sourceDataUris: sourceUris.length > 0 ? sourceUris : undefined,
            }),
          );
          return [
            `Saved PBR decal maps via ${out.model} on ${out.gateway}`,
            ...(out.layers ?? []).map((l) => `  ${l.id}: ${l.path}`),
          ].join("\n");
        }
        const allowed = ["texture", "skybox", "vfx", "flipbook"];
        if (!allowed.includes(input.mode)) {
          return {
            content: [
              {
                type: "text" as const,
                text: `textures-vfx modes: texture, decal, skybox, vfx, flipbook (got "${input.mode}").`,
              },
            ],
            isError: true,
          };
        }
        const run = await assetRunner.runGui({
          projectId: ctx.projectId || null,
          styleId: input.project,
          section: "roblox",
          mode: input.mode as RobloxMode,
          prompt: effectivePrompt,
          states: false,
          images: input.images,
          variants: input.variants,
          frames: input.frames,
          aspect: input.aspect,
          ...folder,
        });
        const text = assetRunner.guiSummary(run);
        return run.generations.length === 0
          ? { content: [{ type: "text" as const, text: text || "Nothing was generated." }], isError: true }
          : text;
      }

      if (input.domain === "web" && input.mode === "svg") {
        const sourceUris = await deps.sourceDataUris(input.images ?? [], ctx.projectId || null, folder.cwd, folder.hostId);
        const out = await deps.trackJob(() =>
          studioService.studioRun({
            mode: "chat-layers",
            prompt: effectivePrompt || "minimalist geometric vector brand logo",
            projectId: ctx.projectId || undefined,
            projectPath: folder.cwd,
            transparent: true,
            svgLayering: true,
            thinkingLevel: "high",
            sourceDataUris: sourceUris.length > 0 ? sourceUris : undefined,
          }),
        );
        return [
          `Saved vector SVG via ${out.model} on ${out.gateway}`,
          out.svgPath ? `SVG: ${out.svgPath}` : null,
          `Preview: ${out.path}`,
        ]
          .filter(Boolean)
          .join("\n");
      }

      const section: Section =
        input.domain === "game-ui"
          ? "gui"
          : input.domain === "character"
            ? "characters"
            : input.domain === "roblox"
              ? "roblox"
              : "web";

      const run = await assetRunner.runGui({
        projectId: ctx.projectId || null,
        styleId: input.project,
        section,
        mode: input.mode as GuiMode | CharacterMode | RobloxMode | WebMode,
        prompt: effectivePrompt,
        states: input.states ?? false,
        images: input.images,
        equipment: input.equipment,
        character: input.name,
        body: input.body,
        accessories: input.accessories,
        variants: input.variants,
        frames: input.frames,
        aspect: input.aspect,
        ...folder,
      });

      let extraSvg = "";
      if (input.domain === "web" && input.mode === "logo" && input.vector && effectivePrompt.trim()) {
        try {
          const svgOut = await deps.trackJob(() =>
            studioService.studioRun({
              mode: "chat-layers",
              prompt: effectivePrompt,
              projectId: ctx.projectId || undefined,
              projectPath: folder.cwd,
              transparent: true,
              svgLayering: true,
              thinkingLevel: "high",
            }),
          );
          extraSvg = `\nVector SVG: ${svgOut.svgPath ?? svgOut.path}`;
        } catch (svgError) {
          warn(`web logo vector SVG skipped: ${formatUnknownError(svgError)}`);
        }
      }

      const text = assetRunner.guiSummary(run) + extraSvg;
      return run.generations.length === 0
        ? { content: [{ type: "text" as const, text: text || "Nothing was generated." }], isError: true }
        : text;
    } catch (error) {
      if (isStaleHandleError(error) || deps.isReloadingError(error)) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Image Studio was reloaded while this ran and nothing was saved. Call image_studio_assets again.",
            },
          ],
          isError: true,
        };
      }
      return { content: [{ type: "text" as const, text: formatUnknownError(error) }], isError: true };
    }
  }

  async function executeModel(input: z.infer<typeof imageStudioModelParamsSchema>, ctx: AgentToolContext) {
    try {
      const folder = await deps.threadFolder(ctx.threadId, ctx.projectId || null);

      if (input.mode === "item") {
        if (!folder.cwd || !folder.hostId) {
          return { content: [{ type: "text" as const, text: "Items need a project folder on a host." }], isError: true };
        }
        const style = await assetRunner.resolveGuiProject({
          styleId: input.project,
          origin: folder.cwd,
          projectId: ctx.projectId || null,
          section: "model",
        });
        const game = await assetRunner.gameOf(style);
        if (input.action === "list") {
          const rows = await modelRunner.readItemIndex(style.id);
          return rows.length === 0
            ? "No items in this model project yet."
            : rows.map((row) => `${row.name} (${row.id})`).join("\n");
        }
        if (!input.item) {
          return { content: [{ type: "text" as const, text: "item id is required." }], isError: true };
        }
        if (input.action === "create") {
          let item = await modelRunner.ensureItem(folder.cwd, folder.hostId, style, input.item, game?.id ?? null);
          if (input.name) {
            item = itemSchema.parse({ ...item, name: input.name, updatedAt: new Date().toISOString() });
            await modelRunner.saveItem(folder.cwd, folder.hostId, style, item);
          }
          return itemSummary(item);
        }
        if (input.action === "show") {
          const item = await modelRunner.loadItemForShow(folder.cwd, folder.hostId, style, input.item);
          return itemSummary(item);
        }
        if (input.action === "select") {
          if (!input.step || !input.entry) {
            return { content: [{ type: "text" as const, text: "select needs step and entry." }], isError: true };
          }
          let item = await modelRunner.loadItemForShow(folder.cwd, folder.hostId, style, input.item);
          item = selectEntry(item, input.step, input.entry, "agent");
          await modelRunner.saveItem(folder.cwd, folder.hostId, style, item);
          return itemSummary(item);
        }
        if (input.action === "detach") {
          if (!input.step || !input.entry) {
            return { content: [{ type: "text" as const, text: "detach needs step and entry." }], isError: true };
          }
          let item = await modelRunner.loadItemForShow(folder.cwd, folder.hostId, style, input.item);
          try {
            item = detachEntry(item, input.step, input.entry);
          } catch (error) {
            return { content: [{ type: "text" as const, text: formatUnknownError(error) }], isError: true };
          }
          await modelRunner.saveItem(folder.cwd, folder.hostId, style, item);
          return itemSummary(item);
        }
        if (input.action === "export") {
          const scaleOverride = input.scale !== undefined ? Number(input.scale) : undefined;
          const run = await modelRunner.runItemExport({
            cwd: folder.cwd,
            hostId: folder.hostId,
            style,
            itemId: input.item,
            scaleOverride,
            selectedBy: "agent",
          });
          return run.summary;
        }
        if (input.action === "attach") {
          if (!input.step) {
            return { content: [{ type: "text" as const, text: "attach needs step." }], isError: true };
          }
          let item = await modelRunner.ensureItem(folder.cwd, folder.hostId, style, input.item, game?.id ?? null);
          if (input.step === "concept") {
            const ref = input.image ?? input.file;
            if (!ref) {
              return { content: [{ type: "text" as const, text: "concept attach needs image or file." }], isError: true };
            }
            item = addEntry(item, input.step, attachConceptEntry(ref, "attached"), {
              select: input.select,
              selectedBy: "agent",
            });
          } else if (input.step === "model") {
            if (!input.file) {
              return { content: [{ type: "text" as const, text: "model attach needs file." }], isError: true };
            }
            item = addEntry(item, input.step, attachModelFileEntry(input.file), {
              select: input.select,
              selectedBy: "agent",
            });
          } else if (input.run) {
            if (input.step === "texture" || input.step === "preview") {
              const takes = await modelRunner.discoverTextureTakeFolders(input.run, input.step, folder.cwd, folder.hostId);
              const entries = buildAttachEntriesForTextureUvRun(input.run, input.step, takes);
              for (const entry of entries) {
                item = addEntry(item, input.step, entry, {
                  select: Boolean(input.select && entries.length === 1),
                  selectedBy: "agent",
                });
              }
            } else {
              const files =
                input.step === "blueprint"
                  ? filesFromBlueprintRunFolder(input.run)
                  : filesFromTextureRunFolder(input.run);
              item = addEntry(item, input.step, attachRunFolderEntry(input.step, input.run, files), {
                select: input.select,
                selectedBy: "agent",
              });
            }
          } else {
            return { content: [{ type: "text" as const, text: "attach needs file, image, or run." }], isError: true };
          }
          await modelRunner.saveItem(folder.cwd, folder.hostId, style, item);
          return itemSummary(item);
        }
        return { content: [{ type: "text" as const, text: "Unknown item action." }], isError: true };
      }

      if (input.mode === "sprite-stack") {
        const run = await modelRunner.runModelSpriteStack({
          projectId: ctx.projectId || null,
          styleId: input.project,
          prompt: input.prompt,
          subject: input.subject,
          images: input.images,
          sliceCount: input.sliceCount,
          voxelSize: input.voxelSize,
          ...folder,
        });
        const text = modelRunner.spriteStackSummary(run);
        return !run.record
          ? { content: [{ type: "text" as const, text: text || "Nothing was generated." }], isError: true }
          : text;
      }

      if (input.mode === "blueprint") {
        let images = input.images ?? [];
        if (input.item && !images[0] && folder.cwd && folder.hostId) {
          const style = await assetRunner.resolveGuiProject({
            styleId: input.project,
            origin: folder.cwd,
            projectId: ctx.projectId || null,
            section: "model",
          });
          const game = await assetRunner.gameOf(style);
          const item = await modelRunner.ensureItem(folder.cwd, folder.hostId, style, input.item, game?.id ?? null);
          images = [resolveBlueprintConceptFromItem(item)];
        }
        const run = await modelRunner.runModelBlueprint({
          projectId: ctx.projectId || null,
          styleId: input.project,
          images,
          views: input.views,
          style: input.style,
          subject: input.subject,
          soft: input.soft,
          rigid: input.rigid,
          sideSeparate: input.sideSeparate,
          blueprintModel: input.blueprintModel,
          resolution: input.resolution,
          gateway: input.gateway,
          itemId: input.item,
          ...folder,
        });
        const text = modelRunner.blueprintSummary(run);
        return !run.blueprint
          ? { content: [{ type: "text" as const, text: text || "Nothing was generated." }], isError: true }
          : text;
      }

      let modelPath = input.model;
      let images = input.images ?? [];
      if (input.item && folder.cwd && folder.hostId) {
        const style = await assetRunner.resolveGuiProject({
          styleId: input.project,
          origin: folder.cwd,
          projectId: ctx.projectId || null,
          section: "model",
        });
        const game = await assetRunner.gameOf(style);
        const item = await modelRunner.ensureItem(folder.cwd, folder.hostId, style, input.item, game?.id ?? null);
        const resolved = resolveTextureUvInputsFromItem(item, { modelPath, conceptImage: images[0] });
        modelPath = resolved.modelPath;
        if (resolved.conceptImage) images = [resolved.conceptImage, ...images.slice(1)];
      }
      if (!modelPath?.trim()) {
        return { content: [{ type: "text" as const, text: "texture-uv needs model or item with a model step." }], isError: true };
      }
      const run = await modelRunner.runModelTextureUv({
        projectId: ctx.projectId || null,
        styleId: input.project,
        mode: input.mode,
        model: modelPath,
        object: input.object,
        prompt: input.prompt,
        parts: input.parts,
        images,
        size: input.size,
        variants: input.variants,
        subject: input.subject,
        conceptNote: input.conceptNote,
        projectConcept: input.projectConcept,
        conceptView: input.conceptView,
        guideFix: input.guideFix,
        pbr: input.pbr,
        itemId: input.item,
        ...folder,
      });
      const text = modelRunner.modelSummary(run);
      return run.takes.length === 0
        ? { content: [{ type: "text" as const, text: text || "Nothing was generated." }], isError: true }
        : text;
    } catch (error) {
      if (isStaleHandleError(error) || deps.isReloadingError(error)) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Image Studio was reloaded while this ran and nothing was saved. Call image_studio_model again.",
            },
          ],
          isError: true,
        };
      }
      return { content: [{ type: "text" as const, text: formatUnknownError(error) }], isError: true };
    }
  }

  return {
    executeGenerate,
    executeAssets,
    executeModel,
  };
}
