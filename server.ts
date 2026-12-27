import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { defineRpcContract, type BbPluginApi, type PluginRpcHandlers } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { hostContract } from "./host.ts";
import { BODY_TYPES, CHARACTER_MODES, type CharacterMode } from "./src/characters.ts";
import { lastChoiceSchema } from "./src/formats.ts";
import { generationSchema, type Generation } from "./src/generation.ts";
import { GUI_MODES, guiStyleSchema, type GuiMode } from "./src/gui.ts";
import { itemIndexRowWithThumbsSchema, itemWithThumbsSchema } from "./src/item-server.ts";
import { ITEM_STEPS } from "./src/item.ts";
import { atomicWrite, createJournal } from "./src/journal.ts";
import {
  MODEL_CONCEPT_VIEWS,
  MODEL_MODES,
  hostPath,
  modelCliProjectOrigin,
  modelTakeRecordSchema,
  modelTakeWithThumbsSchema,
  snapshotGuiStyles,
} from "./src/model.ts";
import { MODEL_IDS, MODEL_SETTING, resolveRoute } from "./src/models.ts";
import {
  AGENT_CONFIGURE_INSTRUCTIONS,
  AGENT_TOOL_DESCRIPTIONS,
  createAgentTools,
  imageStudioAssetsParamsSchema,
  imageStudioGenerateParamsSchema,
  imageStudioModelParamsSchema,
} from "./src/modules/agents/server/agent-tools.ts";
import { createAssetRunner } from "./src/modules/assets/server/asset-runner.ts";
import { CLI_COMMANDS, createCliRouter } from "./src/modules/cli/server/cli-router.ts";
import { createModelRunner } from "./src/modules/model/server/model-runner.ts";
import { createProfileRunner } from "./src/modules/profiles/server/profile-runner.ts";
import {
  studioParallaxInputSchema,
  studioParallaxOutputSchema,
  studioRunInputSchema,
  studioRunOutputSchema,
  studioUpscaleInputSchema,
  studioUpscaleOutputSchema,
} from "./src/modules/studio/index.ts";
import {
  createGenerationEngine,
  createSettingsVault,
  createStudioService,
  isMuseFallbackError,
} from "./src/modules/studio/server/studio-service.ts";
import { profileSchema, type PersonProfile } from "./src/profiles.ts";
import { formatUnknownError } from "./src/providers.ts";
import { EXIT_RELOADED, Limiter, Mutex, clampConcurrency, isStaleHandleError } from "./src/queue.ts";
import { DECAL_ASPECTS, MAX_VARIANTS, ROBLOX_MODES, type RobloxMode } from "./src/roblox.ts";
import { enabledFromSettings, settingsSchema } from "./src/settings.ts";
import { SLOT_IDS, parseSlotId } from "./src/slots.ts";
import { GALLERY_MAX, createGalleryStore, createProfileStore } from "./src/store.ts";
import { WEB_MODES, type WebMode } from "./src/web.ts";

export type { Generation } from "./src/generation.js";
export { isMuseFallbackError };

const DEFAULT_BLENDER_PATH = "/Applications/Blender.app/Contents/MacOS/Blender";
const CHANGED = "image-studio-changed";

const paletteInputSchema = guiStyleSchema.shape.palette;
const bodySchema = z.enum(BODY_TYPES);
const sectionSchema = z.enum(["gui", "characters", "roblox", "model", "web"]);
const modelModeSchema = z.enum(MODEL_MODES);
const modelTextureSizeSchema = z.union([z.literal(1024), z.literal(2048)]);
const modelPartsSchema = z.union([
  z.record(z.string(), z.string()),
  z.array(z.object({ material: z.string().min(1), part: z.string().min(1) }).strict()),
]);
const modelConceptViewSchema = z.enum(MODEL_CONCEPT_VIEWS);
const blueprintViewSchema = z.enum(["front", "side", "back", "top"]);
const blueprintStyleSchema = z.enum(["clay+wire", "clean line", "clean-line"]);
const guiResultSchema = z.object({ generations: z.array(generationSchema), errors: z.array(z.string()) });
const slotInputSchema = z.enum([...SLOT_IDS, "selfie-0", "selfie-1", "selfie-2", "manicure"]);

export const rpcContract = defineRpcContract({
  snapshot: {
    input: z.object({ projectId: z.string().nullable() }),
    output: z.object({
      settings: settingsSchema,
      secrets: z.object({ openluxConfigured: z.boolean(), falConfigured: z.boolean(), kieConfigured: z.boolean() }),
      keys: z.object({ openlux: z.boolean(), fal: z.boolean(), kie: z.boolean() }),
      catalog: z.object({ available: z.boolean(), names: z.array(z.string()) }),
      profiles: z.array(profileSchema),
      generations: z.array(generationSchema),
      lastGenerate: lastChoiceSchema.nullable(),
      guiStyles: z.array(guiStyleSchema),
    }),
  },
  save_gui_style: {
    input: z.object({
      id: z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? v : undefined), z.string().min(1).optional()),
      projectId: z.string().nullable(),
      origin: z.string().optional(),
      section: sectionSchema.default("gui"),
      name: z.string().trim().min(1).max(80),
      theme: z.string().max(2000).default(""),
      tags: z.array(z.string().max(300)).max(12).default([]),
      palette: paletteInputSchema,
      notes: z.string().max(2000).default(""),
      fbxScale: z.number().positive().optional(),
    }),
    output: guiStyleSchema,
  },
  gui_generations: { input: z.object({ styleId: z.string() }), output: z.array(generationSchema) },
  game_generations: { input: z.object({ gameId: z.string() }), output: z.array(generationSchema) },
  delete_gui_style: { input: z.object({ id: z.string() }), output: z.object({ removed: z.boolean() }) },
  add_gui_ref: {
    input: z.object({
      styleId: z.string(),
      role: z.enum(["concept", "art"]).default("concept"),
      generationId: z.string().optional(),
      filename: z.string().max(120).optional(),
      mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]).optional(),
      base64: z.string().min(1).max(12_000_000).optional(),
    }),
    output: guiStyleSchema,
  },
  remove_gui_ref: { input: z.object({ styleId: z.string(), refId: z.string() }), output: guiStyleSchema },
  gui_ref_preview: {
    input: z.object({ styleId: z.string(), refId: z.string() }),
    output: z.object({ mimeType: z.string(), base64: z.string() }),
  },
  model_takes: { input: z.object({ styleId: z.string() }), output: z.array(modelTakeWithThumbsSchema) },
  model_items: { input: z.object({ styleId: z.string() }), output: z.array(itemIndexRowWithThumbsSchema) },
  model_item: { input: z.object({ styleId: z.string(), item: z.string() }), output: itemWithThumbsSchema },
  model_item_select: {
    input: z.object({ styleId: z.string(), item: z.string(), step: z.enum(ITEM_STEPS), entry: z.string() }),
    output: itemWithThumbsSchema,
  },
  model_generate: {
    input: z
      .object({
        projectId: z.string().nullable(),
        styleId: z.string().optional(),
        mode: modelModeSchema,
        model: z.string().optional(),
        object: z.string().optional(),
        prompt: z.string().trim().max(8000).default(""),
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
        blueprintModel: z.enum(["nano-banana-3", "nano-banana-2.1", "nano-banana-2-lite", "muse-image-2", "muse-image"]).optional(),
        resolution: z.enum(["1K", "2K"]).optional(),
        gateway: z.enum(["openlux", "kie", "fal"]).optional(),
        guideFix: z.enum(["on", "off"]).optional(),
        pbr: z.boolean().optional(),
        sliceCount: z.number().int().min(8).max(64).optional(),
        voxelSize: z.number().int().min(16).max(256).optional(),
        engine: z.enum(["nb3", "muse"]).optional(),
      })
      .superRefine((input, ctx) => {
        if (input.mode === "texture-uv" && !input.model?.trim()) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: "model is required for texture-uv", path: ["model"] });
        }
        if (input.mode === "blueprint" && !input.images?.[0]) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: "images[0] concept is required for blueprint", path: ["images"] });
        }
        if (input.mode === "sprite-stack" && !input.prompt.trim() && !input.images?.[0]) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: "prompt or images[0] is required for sprite-stack", path: ["prompt"] });
        }
      }),
    output: z.object({ takes: z.array(modelTakeRecordSchema), errors: z.array(z.string()) }),
  },
  gui_generate: {
    input: z.object({
      projectId: z.string().nullable(),
      styleId: z.string().optional(),
      section: sectionSchema.default("gui"),
      mode: z.enum([...new Set([...GUI_MODES, ...CHARACTER_MODES, ...ROBLOX_MODES, ...WEB_MODES])] as [string, ...string[]]),
      gameId: z.string().optional(),
      variants: z.number().int().min(1).max(MAX_VARIANTS).default(1),
      frames: z.number().int().default(16),
      aspect: z.enum(DECAL_ASPECTS).default("1:1"),
      prompt: z.string().trim().max(8000).default(""),
      states: z.boolean().default(false),
      equipment: z.string().max(2000).default(""),
      character: z.string().max(80).default(""),
      body: bodySchema.default("humanoid"),
      accessories: z.string().max(2000).default(""),
      images: z.array(z.string().min(1)).max(4).default([]),
    }),
    output: guiResultSchema,
  },
  update_settings: { input: settingsSchema.partial(), output: z.object({ saved: z.boolean() }) },
  set_secret: {
    input: z.union([
      z.object({ provider: z.enum(["openlux", "fal", "kie"]), value: z.string().min(1) }),
      z.object({ slot: z.enum(["openluxApiKey", "falApiKey", "kieApiKey"]), value: z.string().min(1) }),
    ]),
    output: z.object({ saved: z.boolean() }),
  },
  save_profile: {
    input: z.object({
      id: z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? v : undefined), z.string().min(1).optional()),
      name: z.string().trim().min(1).max(80),
      heightCm: z.number().int().min(120).max(230).optional().nullable(),
    }),
    output: profileSchema,
  },
  delete_profile: { input: z.object({ id: z.string() }), output: z.object({ removed: z.boolean() }) },
  add_photo: {
    input: z.object({
      profileId: z.string(),
      slot: slotInputSchema,
      filename: z.string().max(120),
      mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
      base64: z.string().min(1).max(12_000_000),
    }),
    output: profileSchema,
  },
  remove_photo: {
    input: z.object({ profileId: z.string(), photoId: z.string(), kind: z.enum(["selfie", "manicure"]).default("selfie") }),
    output: profileSchema,
  },
  sheet_slot: {
    input: z.object({ profileId: z.string(), slot: slotInputSchema, prompt: z.string().trim().max(2000).optional(), model: z.string().optional() }),
    output: profileSchema,
  },
  sheet_accept: { input: z.object({ profileId: z.string(), slot: slotInputSchema }), output: profileSchema },
  sheet_discard: { input: z.object({ profileId: z.string(), slot: slotInputSchema }), output: profileSchema },
  profile_photo_preview: {
    input: z.object({ profileId: z.string(), photoId: z.string() }),
    output: z.object({ mimeType: z.string(), base64: z.string() }),
  },
  generate: {
    input: z.object({
      projectId: z.string().nullable(),
      prompt: z.string().trim().min(1).max(8000),
      model: z.string().optional(),
      gateway: z.string().optional(),
      profile: z.string().optional(),
      images: z.array(z.string().min(1)).max(8).optional(),
      aspectRatio: z.string().optional(),
      resolution: z.string().optional(),
      refs: z.string().optional(),
    }),
    output: generationSchema,
  },
  generation_preview: {
    input: z.object({
      id: z.string(),
      projectId: z.string(),
      variant: z.enum(["thumb", "full", "original"]).default("thumb"),
    }),
    output: z.object({ mimeType: z.string(), base64: z.string() }),
  },
  generation_detail: {
    input: z.object({ id: z.string(), projectId: z.string() }),
    output: z.object({
      generation: generationSchema,
      profile: z.object({ id: z.string(), name: z.string(), slots: z.record(z.string(), z.string()) }).nullable(),
    }),
  },
  studio_run: { input: studioRunInputSchema, output: studioRunOutputSchema },
  studio_upscale: { input: studioUpscaleInputSchema, output: studioUpscaleOutputSchema },
  studio_parallax: { input: studioParallaxInputSchema, output: studioParallaxOutputSchema },
  test_gateways: {
    input: z.object({}).optional(),
    output: z.object({
      openlux: z.object({
        configured: z.boolean(),
        ok: z.boolean(),
        status: z.number().int().optional(),
        latencyMs: z.number().int().nonnegative(),
        detail: z.string(),
      }),
      kie: z.object({
        configured: z.boolean(),
        ok: z.boolean(),
        status: z.number().int().optional(),
        latencyMs: z.number().int().nonnegative(),
        detail: z.string(),
      }),
      fal: z.object({
        configured: z.boolean(),
        ok: z.boolean(),
        status: z.number().int().optional(),
        latencyMs: z.number().int().nonnegative(),
        detail: z.string(),
      }),
    }),
  },
});
type RpcHandlers = PluginRpcHandlers<typeof rpcContract>;

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("loaded");

  const blenderHost = bb.hosts.experimental_client({ contract: hostContract });
  const rootDir = join(bb.server.experimental_dataDir, "plugins", bb.pluginId);
  const pendingDir = join(rootDir, "pending");

  const profileStore = createProfileStore(bb.storage.kv, () => bb.realtime.publish(CHANGED, { kind: "profiles" }));
  const readProfileList = (): Promise<PersonProfile[]> => profileStore.list();
  const galleryStore = createGalleryStore<Generation>(bb.storage.kv, GALLERY_MAX);
  const settingsLock = new Mutex();
  const providerLimiter = new Limiter(clampConcurrency(undefined));

  const inFlight = new Set<Promise<unknown>>();
  let draining = false;
  const DRAIN_MS = 45_000;
  const RECOVER_EVERY_MS = 15_000;
  const RECOVER_MIN_AGE_MS = 8_000;

  class ReloadingError extends Error {
    constructor() {
      super("Image Studio is reloading. Nothing was generated or charged. Run the command again.");
    }
  }
  class SavedAfterReload extends Error {
    constructor(readonly record: Generation, cause: unknown) {
      super(
        `The plugin was reloaded while saving ${record.filename}. The image is on disk and will appear in the gallery within about ${RECOVER_EVERY_MS / 1000} seconds.`,
        { cause },
      );
    }
  }

  function trackJob<T>(job: () => Promise<T>): Promise<T> {
    if (draining) return Promise.reject(new ReloadingError());
    const running = job();
    inFlight.add(running);
    const done = () => void inFlight.delete(running);
    running.then(done, done);
    return running;
  }

  function warn(message: string): void {
    try {
      bb.log.warn(message);
    } catch {
      // stale handle
    }
  }

  const vault = createSettingsVault({ bb, rootDir, changedEvent: CHANGED, providerLimiter, warn });
  const { readSettings, writeSettings, readSecrets, catalogKeys, resolvedKeys, readLastGenerate, rememberChoice } = vault;

  // ---- host & project helpers -----------------------------------------------------

  async function projectSource(projectId: string | null | undefined): Promise<{ cwd?: string; hostId?: string; name?: string }> {
    if (!projectId) return {};
    try {
      const project = await bb.sdk.projects.get({ projectId });
      const source = project.sources[0];
      return { cwd: source?.path, hostId: source?.hostId, name: project.name };
    } catch (error) {
      warn(`project path: ${formatUnknownError(error)}`);
      return {};
    }
  }

  async function threadFolder(threadId: string, projectId: string | null): Promise<{ cwd?: string; hostId?: string }> {
    try {
      const thread = (await bb.sdk.threads.get({ threadId })) as { environmentId?: string | null };
      if (thread.environmentId) {
        const env = (await bb.sdk.environments.get({ environmentId: thread.environmentId })) as { path?: string; hostId?: string };
        if (env.path) return { cwd: env.path, hostId: env.hostId };
      }
    } catch (error) {
      warn(`thread folder: ${formatUnknownError(error)}`);
    }
    return projectSource(projectId);
  }

  async function readHostBytes(path: string, cwd: string, hostId?: string): Promise<Buffer> {
    const absolute = hostPath(cwd, path);
    const file = await bb.sdk.files.read({ path: absolute, hostId });
    return Buffer.from(file.content, file.contentEncoding === "base64" ? "base64" : "utf8");
  }

  async function writeHostBytes(path: string, cwd: string, hostId: string | undefined, bytes: Buffer): Promise<void> {
    const absolute = hostPath(cwd, path);
    await bb.sdk.files.write({
      path: absolute,
      content: bytes.toString("base64"),
      contentEncoding: "base64",
      createParents: true,
      hostId,
    });
  }

  async function runBlenderOnHost(hostId: string, args: string[], cwd?: string): Promise<void> {
    const settings = await readSettings();
    const blenderPath = settings.blenderPath.trim() || DEFAULT_BLENDER_PATH;
    try {
      await blenderHost.call("blender", { blenderPath, script: "texture_uv", args, cwd }, { hostId, timeoutMs: 12 * 60 * 1000 });
    } catch (error) {
      throw new Error(`Could not run Blender (${formatUnknownError(error)}). Set blenderPath in Image Studio settings (default ${DEFAULT_BLENDER_PATH}).`);
    }
  }

  async function runSpriteStackOnHost(hostId: string, args: string[], outDir: string, cwd?: string): Promise<{ outDir: string }> {
    const res = await blenderHost.call("spriteStack", { args, outDir, cwd }, { hostId, timeoutMs: 12 * 60 * 1000 });
    return { outDir: res.outDir };
  }

  async function runParallaxVideoOnHost(hostId: string, args: string[], outPath: string, cwd?: string): Promise<{ outPath: string }> {
    const res = await blenderHost.call("parallaxVideo", { args, outPath, cwd }, { hostId, timeoutMs: 12 * 60 * 1000 });
    return { outPath: res.outPath };
  }

  // ---- journal & modular domain services ------------------------------------------

  const journal = createJournal({
    dir: pendingDir,
    generationFile: (record) => join(rootDir, "generations", record.projectId, record.filename),
    candidateFile: (profileId, candidate) => join(rootDir, "profiles", profileId, candidate.filename),
    gallery: galleryStore,
    profiles: profileStore,
    onAdopted: (entry) => {
      bb.realtime.publish(
        CHANGED,
        entry.kind === "generation" ? { kind: "generations", projectId: entry.record.projectId } : { kind: "profiles" },
      );
    },
    warn,
  });

  const engine = createGenerationEngine({
    bb,
    rootDir,
    changedEvent: CHANGED,
    providerLimiter,
    galleryStore,
    readSettings,
    resolvedKeys,
    readProfileList,
    refDataUris: (profile, slots) => profileRunner.refDataUris(profile, slots),
    rememberChoice,
    writePending: journal.write,
    clearPending: journal.clear,
    makeSavedAfterReload: (record, cause) => new SavedAfterReload(record, cause),
    exportGui: (input, gui, original, id, projectId) => assetRunner.exportGui(input, gui, original, id, projectId),
    addGuiGeneration: (styleId, record) => assetRunner.addGuiGeneration(styleId, record),
    trackJob,
    warn,
  });

  const assetRunner = createAssetRunner({
    bb,
    rootDir,
    changedEvent: CHANGED,
    readStudioGallery: engine.readStudioGallery,
    generationPath: engine.generationPath,
    projectSource,
    cachedThumb: engine.cachedThumb,
    runGenerate: engine.runGenerate,
    canUseNb3Transparent: async () => {
      const settings = await readSettings();
      if (!settings.nanoBanana3) return false;
      const keys = await resolvedKeys();
      return Boolean(keys.openlux || keys.kie || keys.fal);
    },
    isSavedAfterReload: (err): err is SavedAfterReload => err instanceof SavedAfterReload,
    warn,
  });

  const modelRunner = createModelRunner({
    bb,
    readSettings,
    resolvedKeys,
    readGuiStyles: assetRunner.readGuiStyles,
    projectSource,
    resolveGuiProject: assetRunner.resolveGuiProject,
    gameOf: assetRunner.gameOf,
    sourceDataUris: engine.sourceDataUris,
    renderImage: engine.renderImage,
    readHostBytes,
    writeHostBytes,
    runBlenderOnHost,
    runSpriteStackOnHost,
    warn,
  });

  const profileRunner = createProfileRunner({
    rootDir,
    profileStore,
    readSettings,
    resolvedKeys,
    cachedThumb: engine.cachedThumb,
    trackJob,
    isReloadingError: (err) => err instanceof ReloadingError,
    recoverIntervalSeconds: RECOVER_EVERY_MS / 1000,
    writePending: journal.write,
    clearPending: journal.clear,
    warn,
    renderSheetImage: engine.renderImage,
  });

  const studioService = createStudioService({
    callProvider: async ({ model, gateway, job }) => {
      const settings = await readSettings();
      const keys = await resolvedKeys();
      const route = resolveRoute({
        requestedModel: model,
        requestedGateway: gateway,
        enabled: enabledFromSettings(settings),
        defaultGateway: settings.defaultGateway,
        hasOpenluxKey: Boolean(keys.openlux),
        hasFalKey: Boolean(keys.fal),
        hasKieKey: Boolean(keys.kie),
      });
      if (!route.ok) throw new Error(route.error);
      const dispatched = await engine.dispatchProvider({ model: route.model, gateway: route.gateway, job, keys });
      return { image: dispatched.image, model: route.model, gateway: dispatched.gateway };
    },
    hasKey: async (gateway) => Boolean((await resolvedKeys())[gateway]),
    writeAsset: async (targetPath, bytes, ctx) => {
      if (ctx.cwd) {
        await bb.sdk.files.write({
          path: targetPath,
          rootPath: ctx.cwd,
          content: bytes.toString("base64"),
          contentEncoding: "base64",
          createParents: true,
          hostId: ctx.hostId,
        });
        return targetPath;
      }
      await mkdir(dirname(targetPath), { recursive: true });
      await atomicWrite(targetPath, bytes);
      return targetPath;
    },
    resolveGenerationDataUri: async (generationId, projectId) => {
      const [uri] = await engine.sourceDataUris([generationId], projectId ?? null);
      if (!uri) throw new Error(`Generation "${generationId}" not found.`);
      return uri;
    },
    resolveProjectDir: async (projectId, projectPath) => {
      const source = await projectSource(projectId ?? null);
      const cwd = projectPath?.trim() || source.cwd;
      return { baseDir: cwd || join(rootDir, "generations", projectId ?? "unscoped"), cwd, hostId: source.hostId };
    },
    recordGallery: engine.recordStudioGallery,
    runSpriteStack: async ({ orthoPath, outDir, slices, size, cwd, hostId }) => {
      if (!hostId) throw new Error("No host connected to run sprite_stack.py.");
      return runSpriteStackOnHost(hostId, [orthoPath, outDir, "--slices", String(slices), "--size", String(size)], outDir, cwd);
    },
    runParallaxVideo: async ({ layerPaths, outPath, motion, duration, fps, cwd, hostId }) => {
      if (!hostId) throw new Error("No host connected to run parallax_video.py.");
      return runParallaxVideoOnHost(
        hostId,
        ["--layers", ...layerPaths, "--out", outPath, "--motion", motion, "--duration", String(duration), "--fps", String(fps)],
        outPath,
        cwd,
      );
    },
    warn,
  });

  // ---- RPC handlers (named shorthand for GitNexus) --------------------------------

  const snapshot: RpcHandlers["snapshot"] = async ({ projectId }) => {
    const [settings, secrets, catalog, profiles, generations, lastGenerate, guiStyles] = await Promise.all([
      readSettings(),
      readSecrets(),
      catalogKeys(),
      readProfileList(),
      engine.readStudioGallery(projectId),
      readLastGenerate(),
      assetRunner.readGuiStyles(),
    ]);
    const openluxConfigured = secrets.openluxApiKey.length > 0 || settings.openluxKeyCatalog.length > 0;
    const falConfigured = secrets.falApiKey.length > 0 || settings.falKeyCatalog.length > 0;
    const kieConfigured = secrets.kieApiKey.length > 0 || settings.kieKeyCatalog.length > 0;
    return {
      settings,
      secrets: { openluxConfigured, falConfigured, kieConfigured },
      keys: { openlux: openluxConfigured, fal: falConfigured, kie: kieConfigured },
      catalog,
      profiles,
      generations,
      lastGenerate,
      guiStyles: snapshotGuiStyles(guiStyles),
    };
  };

  const update_settings: RpcHandlers["update_settings"] = (patch) =>
    settingsLock.run(async () => {
      const next = { ...(await readSettings()) };
      for (const id of MODEL_IDS) {
        const key = MODEL_SETTING[id];
        if (typeof patch[key] === "boolean") next[key] = patch[key]!;
      }
      if (patch.defaultGateway !== undefined) next.defaultGateway = patch.defaultGateway;
      if (patch.openluxKeyCatalog !== undefined) next.openluxKeyCatalog = patch.openluxKeyCatalog;
      if (patch.falKeyCatalog !== undefined) next.falKeyCatalog = patch.falKeyCatalog;
      if (patch.kieKeyCatalog !== undefined) next.kieKeyCatalog = patch.kieKeyCatalog;
      if (patch.thinkingLevel !== undefined) next.thinkingLevel = patch.thinkingLevel;
      if (patch.uiLocale !== undefined) next.uiLocale = patch.uiLocale;
      if (patch.concurrency !== undefined) next.concurrency = clampConcurrency(patch.concurrency);
      if (typeof patch.autoApproveGenerate === "boolean") next.autoApproveGenerate = patch.autoApproveGenerate;
      if (patch.blenderPath !== undefined && patch.blenderPath.trim() !== "") next.blenderPath = patch.blenderPath.trim();
      await writeSettings(next);
      providerLimiter.setLimit(next.concurrency);
      return { saved: true };
    });

  const set_secret: RpcHandlers["set_secret"] = (input) => vault.setSecret(input);
  const save_profile: RpcHandlers["save_profile"] = (input) => profileRunner.saveProfile(input);
  const delete_profile: RpcHandlers["delete_profile"] = ({ id }) => profileRunner.deleteProfile(id);
  const add_photo: RpcHandlers["add_photo"] = (input) => profileRunner.addPhoto(input);
  const remove_photo: RpcHandlers["remove_photo"] = (input) => profileRunner.removePhoto(input);
  const sheet_slot: RpcHandlers["sheet_slot"] = async ({ profileId, slot: slotName, prompt, model }) => {
    const slot = parseSlotId(slotName);
    if (!slot) throw new Error(`Unknown reference slot "${slotName}".`);
    return (await profileRunner.buildSheetSlot(profileId, slot, { prompt, model })).profile;
  };
  const sheet_accept: RpcHandlers["sheet_accept"] = async ({ profileId, slot: slotName }) => {
    const slot = parseSlotId(slotName);
    if (!slot) throw new Error(`Unknown reference slot "${slotName}".`);
    return profileRunner.acceptSheetSlot(profileId, slot);
  };
  const sheet_discard: RpcHandlers["sheet_discard"] = async ({ profileId, slot: slotName }) => {
    const slot = parseSlotId(slotName);
    if (!slot) throw new Error(`Unknown reference slot "${slotName}".`);
    return profileRunner.discardSheetSlot(profileId, slot);
  };
  const profile_photo_preview: RpcHandlers["profile_photo_preview"] = (input) => profileRunner.profilePhotoPreview(input);

  const generate: RpcHandlers["generate"] = async (input) => {
    const source = await projectSource(input.projectId);
    return engine.runGenerate({ ...input, cwd: source.cwd, hostId: source.hostId });
  };

  const generation_preview: RpcHandlers["generation_preview"] = async ({ id, projectId, variant }) => {
    const items = await engine.readStudioGallery(projectId);
    let item = items.find((entry) => entry.id === id) ?? (await engine.readGenerations(projectId)).find((entry) => entry.id === id);
    for (const style of item ? [] : await assetRunner.readGuiStyles()) {
      item = (await assetRunner.readGuiGenerations(style.id)).find((entry) => entry.id === id);
      if (item) break;
    }
    if (!item) throw new Error("Generation not found");
    return engine.previewGeneration(item, variant ?? "thumb");
  };

  const generation_detail: RpcHandlers["generation_detail"] = async ({ id, projectId }) => {
    const item =
      (await engine.readStudioGallery(projectId)).find((entry) => entry.id === id) ??
      (await engine.readGenerations(projectId)).find((entry) => entry.id === id);
    if (!item) throw new Error("Generation not found");
    const person = item.profileId ? (await readProfileList()).find((entry) => entry.id === item.profileId) : undefined;
    const profile = person
      ? {
          id: person.id,
          name: person.name,
          slots: Object.fromEntries(Object.entries(person.refs).flatMap(([slot, photo]) => (photo ? [[slot, photo.id]] : []))),
        }
      : null;
    return { generation: item, profile };
  };

  const save_gui_style: RpcHandlers["save_gui_style"] = (input) => assetRunner.saveGuiStyle(input);
  const delete_gui_style: RpcHandlers["delete_gui_style"] = ({ id }) => assetRunner.deleteGuiStyle(id);
  const add_gui_ref: RpcHandlers["add_gui_ref"] = (input) => assetRunner.addGuiRef(input);
  const remove_gui_ref: RpcHandlers["remove_gui_ref"] = ({ styleId, refId }) => assetRunner.removeGuiRef(styleId, refId);
  const gui_ref_preview: RpcHandlers["gui_ref_preview"] = ({ styleId, refId }) => assetRunner.guiRefPreview(styleId, refId);
  const gui_generations: RpcHandlers["gui_generations"] = ({ styleId }) => assetRunner.readGuiGenerations(styleId);
  const game_generations: RpcHandlers["game_generations"] = ({ gameId }) => assetRunner.gameGenerations(gameId);
  const gui_generate: RpcHandlers["gui_generate"] = async (input) => {
    const source = await projectSource(input.projectId);
    const run = await assetRunner.runGui({
      ...input,
      mode: input.mode as GuiMode | CharacterMode | RobloxMode | WebMode,
      cwd: source.cwd,
      hostId: source.hostId,
      originLabel: source.name,
    });
    return { generations: run.generations, errors: run.errors };
  };

  const model_takes: RpcHandlers["model_takes"] = ({ styleId }) => modelRunner.listModelTakesWithThumbs(styleId);
  const model_items: RpcHandlers["model_items"] = ({ styleId }) => modelRunner.listModelItemsWithThumbs(styleId);
  const model_item: RpcHandlers["model_item"] = ({ styleId, item }) => modelRunner.getModelItemWithThumbs(styleId, item);
  const model_item_select: RpcHandlers["model_item_select"] = ({ styleId, item, step, entry }) =>
    modelRunner.selectModelItemWithThumbs(styleId, item, step, entry);

  const model_generate: RpcHandlers["model_generate"] = async (input) => {
    const source = await projectSource(input.projectId);
    const folderProject = modelCliProjectOrigin(source.cwd, input.projectId);
    if (input.mode === "blueprint") {
      const run = await modelRunner.runModelBlueprint({
        ...input,
        images: input.images ?? [],
        cwd: source.cwd,
        hostId: source.hostId,
        originLabel: folderProject.projectName,
      });
      return { takes: run.record ? [run.record] : [], errors: run.errors };
    }
    if (input.mode === "sprite-stack") {
      const run = await modelRunner.runModelSpriteStack({
        ...input,
        cwd: source.cwd,
        hostId: source.hostId,
        originLabel: folderProject.projectName,
      });
      return { takes: run.record ? [run.record] : [], errors: run.errors };
    }
    const run = await modelRunner.runModelTextureUv({
      ...input,
      model: input.model!,
      projectConcept: input.projectConcept ?? false,
      cwd: source.cwd,
      hostId: source.hostId,
      originLabel: folderProject.projectName,
    });
    return { takes: run.records, errors: run.errors };
  };

  const studio_run: RpcHandlers["studio_run"] = (input) => trackJob(() => studioService.studioRun(input));
  const studio_upscale: RpcHandlers["studio_upscale"] = (input) => trackJob(() => studioService.studioUpscale(input));
  const studio_parallax: RpcHandlers["studio_parallax"] = (input) => trackJob(() => studioService.studioParallax(input));
  const test_gateways: RpcHandlers["test_gateways"] = async () => {
    const keys = await resolvedKeys();
    const probeGateway = async (
      key: string | null,
      url: string,
      headers: Record<string, string>,
      acceptStatus: (code: number) => boolean,
    ) => {
      if (!key) {
        return { configured: false, ok: false, latencyMs: 0, detail: "Key not configured" };
      }
      const started = Date.now();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        const res = await fetch(url, { method: "GET", headers, signal: ctrl.signal });
        const latencyMs = Math.max(0, Date.now() - started);
        const ok = acceptStatus(res.status);
        return {
          configured: true,
          ok,
          status: res.status,
          latencyMs,
          detail: ok ? `HTTP ${res.status} (${latencyMs}ms)` : `HTTP ${res.status}`,
        };
      } catch (err) {
        return {
          configured: true,
          ok: false,
          latencyMs: Math.max(0, Date.now() - started),
          detail: formatUnknownError(err),
        };
      } finally {
        clearTimeout(timer);
      }
    };

    const [openlux, kie, fal] = await Promise.all([
      probeGateway(
        keys.openlux,
        "https://api.openlux.ai/v1/models",
        { Authorization: `Bearer ${keys.openlux}` },
        (code) => code >= 200 && code < 400,
      ),
      probeGateway(
        keys.kie,
        "https://api.kie.ai/api/v1/chat/credit",
        { Authorization: `Bearer ${keys.kie}` },
        (code) => code >= 200 && code < 400,
      ),
      probeGateway(
        keys.fal,
        "https://queue.fal.run/fal-ai/fast-sdxl/requests/00000000-0000-0000-0000-000000000000/status",
        { Authorization: `Key ${keys.fal}` },
        (code) => code !== 401 && code !== 403 && code < 500,
      ),
    ]);
    return { openlux, kie, fal };
  };

  bb.rpc.register(rpcContract, {
    snapshot,
    update_settings,
    set_secret,
    save_profile,
    delete_profile,
    add_photo,
    remove_photo,
    sheet_slot,
    sheet_accept,
    sheet_discard,
    profile_photo_preview,
    generate,
    generation_preview,
    generation_detail,
    save_gui_style,
    delete_gui_style,
    add_gui_ref,
    remove_gui_ref,
    gui_ref_preview,
    gui_generate,
    gui_generations,
    game_generations,
    model_takes,
    model_items,
    model_item,
    model_item_select,
    model_generate,
    studio_run,
    studio_upscale,
    studio_parallax,
    test_gateways,
  });

  // ---- CLI & Agent Tools wiring ---------------------------------------------------

  const cliRouter = createCliRouter({
    bb,
    readSettings,
    resolvedKeys,
    readProfileList,
    projectSource,
    sourceDataUris: engine.sourceDataUris,
    runGenerate: engine.runGenerate,
    saveGuiStyle: assetRunner.saveGuiStyle,
    deleteGuiStyle: ({ id }) => assetRunner.deleteGuiStyle(id),
    assetRunner,
    modelRunner,
    profileRunner,
    studioService,
    trackJob,
    providerConcurrency: () => providerLimiter.max,
    isReloadingError: (err) => err instanceof ReloadingError,
    isSavedAfterReload: (err): err is SavedAfterReload => err instanceof SavedAfterReload,
  });

  bb.cli.register({
    name: "image-studio",
    summary: "Generate and edit images, structured game/web assets, and 3D pipelines via OpenLux, kie.ai, or fal.ai",
    commands: CLI_COMMANDS,
    async run(argv, ctx) {
      try {
        return await cliRouter.runCommand(argv, ctx);
      } catch (error) {
        if (isStaleHandleError(error) || error instanceof ReloadingError) {
          return {
            exitCode: EXIT_RELOADED,
            stderr: `Image Studio was reloaded while this command ran. No image from this run was saved. Run the same command again (exit code ${EXIT_RELOADED}).`,
          };
        }
        return { exitCode: 1, stderr: formatUnknownError(error) };
      }
    },
  });

  const agentTools = createAgentTools({
    bb,
    readSettings,
    readLastGenerate,
    readProfileList,
    refDataUris: profileRunner.refDataUris,
    threadFolder,
    sourceDataUris: engine.sourceDataUris,
    runGenerate: engine.runGenerate,
    assetRunner,
    modelRunner,
    studioService,
    trackJob,
    isReloadingError: (err) => err instanceof ReloadingError,
    isSavedAfterReload: (err): err is SavedAfterReload => err instanceof SavedAfterReload,
    warn,
  });

  bb.agents.registerTool({
    name: "image_studio_generate",
    description: AGENT_TOOL_DESCRIPTIONS.image_studio_generate,
    presentation: { label: { pending: "Generating image", completed: "Generated image" }, icon: { glyph: "Palette" } },
    parameters: imageStudioGenerateParamsSchema,
    execute: (input, ctx) => agentTools.executeGenerate(input, ctx),
  });

  bb.agents.registerTool({
    name: "image_studio_assets",
    description: AGENT_TOOL_DESCRIPTIONS.image_studio_assets,
    presentation: { label: { pending: "Generating project assets", completed: "Generated project assets" }, icon: { glyph: "Palette" } },
    parameters: imageStudioAssetsParamsSchema,
    execute: (input, ctx) => agentTools.executeAssets(input, ctx),
  });

  bb.agents.registerTool({
    name: "image_studio_model",
    description: AGENT_TOOL_DESCRIPTIONS.image_studio_model,
    presentation: { label: { pending: "Running 3D model pipeline", completed: "Finished 3D model pipeline" }, icon: { glyph: "Palette" } },
    parameters: imageStudioModelParamsSchema,
    execute: (input, ctx) => agentTools.executeModel(input, ctx),
  });

  bb.agents.configure(() => ({
    tools: ["image_studio_generate", "image_studio_assets", "image_studio_model"],
    skills: ["image-studio"],
    instructions: AGENT_CONFIGURE_INSTRUCTIONS,
  }));

  // ---- journal recovery & graceful dispose ----------------------------------------

  const recoveryTimer = setInterval(() => {
    void journal.recover(RECOVER_MIN_AGE_MS).then(
      (adopted) => {
        if (adopted > 0) warn(`recovered ${adopted} job(s) cut off by a reload`);
      },
      () => undefined,
    );
  }, RECOVER_EVERY_MS);
  recoveryTimer.unref?.();
  void journal.recover(RECOVER_MIN_AGE_MS).catch(() => undefined);

  bb.onDispose(async () => {
    draining = true;
    clearInterval(recoveryTimer);
    if (inFlight.size > 0) {
      warn(`reload: waiting up to ${DRAIN_MS / 1000}s for ${inFlight.size} running job(s)`);
      await Promise.race([
        Promise.allSettled([...inFlight]),
        new Promise<void>((resolve) => setTimeout(resolve, DRAIN_MS).unref?.()),
      ]);
    }
    warn("disposed");
  });
}
