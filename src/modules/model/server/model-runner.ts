import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  assembleBlueprint,
  blueprintAspect,
  buildBackOnlyPrompt,
  buildBlueprintPrompt,
  buildSideOnlyPrompt,
  classifyViews,
  cutBlueprint,
  defaultBlueprintViews,
  findSoftAnchors,
  frontReferencePlate,
  normalizeBlueprintStyle,
  replaceBackView,
  silhouetteSimilarity,
  swapBlueprintBackSide,
  viewsJsonFromCut,
  type BlueprintStyle,
  type BlueprintViewName,
} from "../../../blueprint.ts";
import { modelFbxScale, originName, slugify, type GuiStyle } from "../../../gui.ts";
import { decodeRgba, encodePng } from "../../../image-io.ts";
import {
  buildItemExportJson,
  createItem,
  isTextureTakeFolderName,
  itemExportRelDir,
  itemIndexFromItem,
  itemRunRelPath,
  itemSchema,
  recordExportGenerated,
  requireSelectedTextureEntry,
  selectEntry,
  textureTakeDirFromEntry,
  type Item,
  type ItemSelectedBy,
  type ItemStep,
} from "../../../item.ts";
import type { ItemIndexRowWithThumbs, ItemWithThumbs } from "../../../item-server.ts";
import { encodeWebp, sniffImageMime, WEBP_THUMB } from "../../../encode-webp.ts";
import {
  buildBlenderApplyArgs,
  buildUvPbrWave2Prompts,
  itemIndexKvKey,
  parseItemIndex,
  pickTextureUvEngine,
  planModelSpriteStack,
  recordBlueprintGenerated,
  recordTextureUvGenerated,
  upsertItemIndex,
} from "../../../model-server.ts";
import {
  DEFAULT_DILATE_PX,
  MODEL_MUSE,
  MODEL_NB3,
  MODEL_TAKE_MAX,
  MODEL_TEXTURE_SIZES,
  buildTextureUvPrompt,
  cutAndDilate,
  cutConcept,
  extractGuidePalette,
  guideFix,
  hostPath,
  isHostPathAbsolute,
  mergeModelParts,
  modelTakeKvKey,
  parseModelTakeRecords,
  resolveTextureUvParts,
  subjectFromFile,
  textureUvPaletteHint,
  type GuideFixStats,
  type ModelConceptView,
  type ModelMode,
  type ModelPartsParam,
  type ModelTakeRecord,
  type ModelTakeWithThumbs,
  type ModelTextureSize,
  type TextureUvPartKind,
} from "../../../model.ts";
import { resolveRoute, type GatewayId, type ModelId } from "../../../models.ts";
import { formatUnknownError } from "../../../providers.ts";
import { Mutex } from "../../../queue.ts";
import { normalMap, resize } from "../../../raster.ts";
import { mergeGameStyle } from "../../../roblox.ts";
import { enabledFromSettings, type StudioSettings } from "../../../settings.ts";
import { fitGallery } from "../../../store.ts";

export type ModelTakeManifest = {
  mode: ModelMode;
  model: string;
  object: string;
  uvLayer: string;
  size: ModelTextureSize;
  prompt: string;
  guideFix?: GuideFixStats;
  files: {
    color: string;
    mask: string;
    guide: string;
    preview: string;
    blend: string;
    parts: string;
    normal?: string;
    roughness?: string;
  };
};

export type ModelBlueprintManifest = {
  mode: "blueprint";
  subject: string;
  style: BlueprintStyle;
  views: BlueprintViewName[];
  dir: string;
  files: {
    sheet: string;
    views: string;
    "side-sheet"?: string;
    "back-sheet"?: string;
    front?: string;
    side?: string;
    back?: string;
    top?: string;
  };
};

export type ModelRenderInput = {
  projectId: string | null;
  prompt: string;
  rawPrompt?: boolean;
  recordPrompt?: string;
  model?: string;
  gateway?: string;
  aspectRatio?: string;
  resolution?: string;
  thinkingLevel?: "minimal" | "medium" | "high";
  background?: "auto" | "opaque" | "transparent";
  pollMs?: number;
  leadUris?: string[];
  cwd?: string;
  hostId?: string;
};

export type ModelRendered = {
  original: Buffer;
  model: ModelId;
  gateway: GatewayId;
};

export type ModelRunnerDeps = {
  bb: BbPluginApi;
  readSettings: () => Promise<StudioSettings>;
  resolvedKeys: () => Promise<{ openlux: string | null; fal: string | null; kie: string | null }>;
  readGuiStyles: () => Promise<GuiStyle[]>;
  projectSource: (projectId: string | null | undefined) => Promise<{ cwd?: string; hostId?: string; name?: string }>;
  resolveGuiProject: (input: {
    styleId?: string;
    origin: string;
    projectId: string | null;
    name?: string;
    section?: "gui" | "characters" | "roblox" | "model" | "web";
    gameId?: string;
  }) => Promise<GuiStyle>;
  gameOf: (style: GuiStyle) => Promise<GuiStyle | null>;
  sourceDataUris: (images: string[], projectId: string | null, cwd?: string, hostId?: string) => Promise<string[]>;
  renderImage: (input: ModelRenderInput) => Promise<ModelRendered>;
  readHostBytes: (path: string, cwd: string, hostId?: string) => Promise<Buffer>;
  writeHostBytes: (path: string, cwd: string, hostId: string | undefined, bytes: Buffer) => Promise<void>;
  runBlenderOnHost: (hostId: string, args: string[], cwd?: string) => Promise<void>;
  runSpriteStackOnHost: (hostId: string, args: string[], outDir: string, cwd?: string) => Promise<{ outDir: string }>;
  warn: (message: string) => void;
};

export function hostRelPath(cwd: string, path: string): string {
  const normalized = path.trim().replace(/\\/g, "/");
  if (isHostPathAbsolute(normalized)) {
    const base = cwd.trim().replace(/\\/g, "/").replace(/\/$/, "");
    if (normalized.startsWith(base + "/")) return normalized.slice(base.length + 1);
    return normalized;
  }
  return normalized.replace(/^\.\//, "");
}

export function createModelRunner(deps: ModelRunnerDeps) {
  const { bb, readHostBytes, writeHostBytes, warn } = deps;
  const modelTakeLock = new Mutex();
  const itemLock = new Mutex();

  async function readModelTakes(styleId: string): Promise<ModelTakeRecord[]> {
    const raw = await bb.storage.kv.get<unknown>(modelTakeKvKey(styleId));
    return parseModelTakeRecords(raw);
  }

  function addModelTake(styleId: string, record: ModelTakeRecord): Promise<void> {
    return modelTakeLock.run(async () => {
      const list = (await readModelTakes(styleId)).filter((item) => item.id !== record.id);
      await bb.storage.kv.set(modelTakeKvKey(styleId), fitGallery([record, ...list], MODEL_TAKE_MAX));
    });
  }

  async function readItemIndex(styleId: string) {
    const raw = await bb.storage.kv.get<unknown>(itemIndexKvKey(styleId));
    return parseItemIndex(raw);
  }

  async function writeItemIndex(styleId: string, rows: ReturnType<typeof parseItemIndex>): Promise<void> {
    await bb.storage.kv.set(itemIndexKvKey(styleId), rows);
  }

  async function readItemJson(cwd: string, hostId: string, style: GuiStyle, itemId: string): Promise<Item | null> {
    const rel = join(
      "image-studio",
      "model",
      slugify(style.name, "model"),
      "items",
      slugify(itemId, "item"),
      "item.json",
    );
    try {
      const bytes = await readHostBytes(rel, cwd, hostId);
      const parsed = itemSchema.safeParse(JSON.parse(bytes.toString("utf8")));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  async function writeItemJson(cwd: string, hostId: string, style: GuiStyle, item: Item): Promise<void> {
    const slug = slugify(item.id, "item");
    const rel = join("image-studio", "model", slugify(style.name, "model"), "items", slug, "item.json");
    await writeHostBytes(rel, cwd, hostId, Buffer.from(JSON.stringify(item, null, 2)));
    const rows = await readItemIndex(style.id);
    await writeItemIndex(style.id, upsertItemIndex(rows, itemIndexFromItem(item)));
  }

  async function ensureItem(
    cwd: string,
    hostId: string,
    style: GuiStyle,
    itemId: string,
    gameId: string | null,
  ): Promise<Item> {
    return itemLock.run(async () => {
      const existing = await readItemJson(cwd, hostId, style, itemId);
      if (existing) return existing;
      const item = createItem({
        id: itemId,
        project: style.id,
        gameId,
      });
      await writeItemJson(cwd, hostId, style, item);
      return item;
    });
  }

  async function saveItem(cwd: string, hostId: string, style: GuiStyle, item: Item): Promise<Item> {
    return itemLock.run(async () => {
      await writeItemJson(cwd, hostId, style, item);
      return item;
    });
  }

  async function loadItemForShow(cwd: string, hostId: string, style: GuiStyle, itemId: string): Promise<Item> {
    const item = await readItemJson(cwd, hostId, style, itemId);
    if (!item) throw new Error(`No item "${itemId}" in project ${style.name}.`);
    return item;
  }

  async function discoverTextureTakeFolders(
    runFolder: string,
    step: "texture" | "preview",
    cwd: string,
    hostId: string,
  ): Promise<string[]> {
    const rel = hostRelPath(cwd, runFolder);
    const baseName = rel.split(/[\\/]/).pop() ?? "";
    if (isTextureTakeFolderName(baseName)) return [rel];
    const found: string[] = [];
    for (let n = 1; n <= 8; n++) {
      const takeRel = join(rel, `take-${n}`);
      const file = join(takeRel, step === "texture" ? "color.png" : "preview.png");
      try {
        await readHostBytes(file, cwd, hostId);
        found.push(takeRel);
      } catch {
        break;
      }
    }
    if (found.length > 0) return found;
    const rootFile = join(rel, step === "texture" ? "color.png" : "preview.png");
    try {
      await readHostBytes(rootFile, cwd, hostId);
      return [rel];
    } catch {
      return [];
    }
  }

  async function runItemExport(input: {
    cwd: string;
    hostId: string;
    style: GuiStyle;
    itemId: string;
    scaleOverride?: number;
    selectedBy: ItemSelectedBy;
  }): Promise<{ exportRel: string; doc: ReturnType<typeof buildItemExportJson>; summary: string }> {
    const itemSlug = slugify(input.itemId, "item");
    let item = await loadItemForShow(input.cwd, input.hostId, input.style, input.itemId);
    const textureEntry = requireSelectedTextureEntry(item);
    const takeRel = hostRelPath(input.cwd, textureTakeDirFromEntry(textureEntry));
    const takeAbs = hostPath(input.cwd, takeRel);
    const scale = input.scaleOverride ?? modelFbxScale(input.style);
    const projectSlug = slugify(input.style.name, "model");
    const exportRel = itemExportRelDir(projectSlug, itemSlug);
    const exportAbs = hostPath(input.cwd, exportRel);
    await deps.runBlenderOnHost(
      input.hostId,
      ["export", takeAbs, exportAbs, "--scale", String(scale), "--uv", "ImageStudioUV", "--name", itemSlug],
      input.cwd,
    );
    const colorSrcRel = hostRelPath(input.cwd, textureEntry.files.color ?? "");
    const colorBytes = await readHostBytes(colorSrcRel, input.cwd, input.hostId);
    // Prefer Wave 2 PBR normal map when present on disk; fall back to Sobel normalMap(color) only when absent.
    let normalBytes: Buffer | null = null;
    if (textureEntry.files.normal) {
      try {
        normalBytes = await readHostBytes(hostRelPath(input.cwd, textureEntry.files.normal), input.cwd, input.hostId);
      } catch {
        normalBytes = null;
      }
    }
    if (!normalBytes) {
      normalBytes = await encodePng(normalMap(await decodeRgba(colorBytes)));
    }
    const colorOut = join(exportRel, `${itemSlug}_color.png`);
    const normalOut = join(exportRel, `${itemSlug}_normal.png`);
    await writeHostBytes(colorOut, input.cwd, input.hostId, colorBytes);
    await writeHostBytes(normalOut, input.cwd, input.hostId, normalBytes);
    const modelFiles = item.steps.model.selected
      ? item.steps.model.entries.find((e) => e.id === item.steps.model.selected)?.files
      : undefined;
    let roughnessOut: string | undefined;
    let metalOut: string | undefined;
    for (const [key, outName] of [
      ["roughness", `${itemSlug}_roughness.png`],
      ["metal", `${itemSlug}_metal.png`],
    ] as const) {
      const src = modelFiles?.[key] ?? textureEntry.files[key];
      if (!src) continue;
      const srcRel = hostRelPath(input.cwd, src);
      try {
        const bytes = await readHostBytes(srcRel, input.cwd, input.hostId);
        const dest = join(exportRel, outName);
        await writeHostBytes(dest, input.cwd, input.hostId, bytes);
        if (key === "roughness") roughnessOut = dest;
        else metalOut = dest;
      } catch {
        // optional map missing on disk
      }
    }
    const files = {
      fbx: join(exportRel, `${itemSlug}.fbx`),
      blend: join(exportRel, `${itemSlug}.blend`),
      color: colorOut,
      normal: normalOut,
      ...(roughnessOut ? { roughness: roughnessOut } : {}),
      ...(metalOut ? { metal: metalOut } : {}),
    };
    const doc = buildItemExportJson({
      itemId: itemSlug,
      files,
      fbxScale: scale,
      uvLayer: "ImageStudioUV",
    });
    const exportJsonRel = join(exportRel, "export.json");
    await writeHostBytes(exportJsonRel, input.cwd, input.hostId, Buffer.from(JSON.stringify(doc, null, 2)));
    item = recordExportGenerated(item, exportRel, { ...files, export: exportJsonRel }, input.selectedBy);
    await saveItem(input.cwd, input.hostId, input.style, item);
    const summary = [
      `Exported ${item.name} (${itemSlug}) at FBX scale ${scale}`,
      `  ${files.fbx}`,
      `  ${files.color}`,
      `  ${files.normal}`,
      `  ${exportJsonRel}`,
    ].join("\n");
    return { exportRel, doc, summary };
  }

  async function runModelTextureUv(input: {
    projectId: string | null;
    styleId?: string;
    mode: ModelMode;
    model: string;
    object?: string;
    prompt: string;
    parts?: ModelPartsParam;
    images?: string[];
    size?: ModelTextureSize;
    variants?: number;
    subject?: string;
    conceptNote?: string;
    projectConcept?: boolean;
    conceptView?: ModelConceptView;
    guideFix?: "on" | "off";
    pbr?: boolean;
    engine?: "nb3" | "muse";
    cwd?: string;
    hostId?: string;
    originLabel?: string;
    gameId?: string;
    itemId?: string;
  }): Promise<{
    takes: ModelTakeManifest[];
    records: ModelTakeRecord[];
    errors: string[];
    style: GuiStyle;
    paletteHint: string;
  }> {
    if (!input.cwd || !input.hostId) {
      throw new Error("Texture-by-model needs a project folder on a host with Blender installed.");
    }
    const modelPath = isHostPathAbsolute(input.model) ? input.model : hostPath(input.cwd, input.model);
    const origin = input.cwd ?? input.projectId ?? "unscoped";
    const style = await deps.resolveGuiProject({
      styleId: input.styleId,
      origin,
      projectId: input.projectId,
      name: input.originLabel ?? (origin !== "unscoped" ? originName(origin) : undefined),
      section: "model",
      gameId: input.gameId,
    });
    const game = await deps.gameOf(style);
    const merged = game ? mergeGameStyle(style, game) : { style, owners: style.refs.map(() => style.id) };
    const gameTheme = merged.style.theme.trim();
    const gameArtStyle = [merged.style.notes.trim(), merged.style.tags.join(", ")].filter(Boolean).join("; ");
    const size = input.size ?? 1024;
    if (!MODEL_TEXTURE_SIZES.includes(size)) throw new Error(`size must be ${MODEL_TEXTURE_SIZES.join(" or ")}.`);
    const variants = Math.max(1, Math.min(4, input.variants ?? 1));
    const extra = (input.images ?? []).slice(0, 2);
    const hasConcept = extra.length >= 1;
    const hasStyle = extra.length >= 2;
    const projectConcept = hasConcept ? (input.projectConcept ?? false) : false;
    const errors: string[] = [];
    const takes: ModelTakeManifest[] = [];
    const records: ModelTakeRecord[] = [];
    let paletteHint = "";
    const run = randomUUID().slice(0, 8);
    const projectSlug = slugify(style.name, "model");
    const runRel = input.itemId
      ? itemRunRelPath(projectSlug, slugify(input.itemId, "item"), "texture-uv", run)
      : join("image-studio", "model", projectSlug, run);
    const runAbs = hostPath(input.cwd, runRel);
    let conceptProjUri: string | undefined;

    const settings = await deps.readSettings();
    const keys = await deps.resolvedKeys();
    const autoEngine = pickTextureUvEngine(enabledFromSettings(settings), {
      openlux: Boolean(keys.openlux),
      kie: Boolean(keys.kie),
      fal: Boolean(keys.fal),
    });
    const uvEngine = input.engine === "muse"
      ? { model: MODEL_MUSE as typeof autoEngine.model, thinkingLevel: undefined as typeof autoEngine.thinkingLevel }
      : input.engine === "nb3"
        ? { model: MODEL_NB3 as typeof autoEngine.model, thinkingLevel: "medium" as const }
        : autoEngine;
    let lastGateway: GatewayId = settings.defaultGateway;

    try {
      const prepArgs = ["prepare", modelPath, runAbs, "--size", String(size)];
      if (input.object) prepArgs.push("--object", input.object);
      if (hasConcept && projectConcept && extra[0]) {
        const [conceptUri] = await deps.sourceDataUris([extra[0]], input.projectId, input.cwd, input.hostId);
        if (conceptUri) {
          const conceptBytes = Buffer.from(conceptUri.slice(conceptUri.indexOf(",") + 1), "base64");
          const cut = cutConcept(await decodeRgba(conceptBytes));
          const conceptProjBytes = await encodePng(cut);
          await writeHostBytes(join(runRel, "concept_proj.png"), input.cwd, input.hostId, conceptProjBytes);
          prepArgs.push("--concept", hostPath(input.cwd, join(runRel, "concept_proj.png")), "--concept-view", input.conceptView ?? "front");
          conceptProjUri = `data:image/png;base64,${conceptProjBytes.toString("base64")}`;
        }
      }
      await deps.runBlenderOnHost(input.hostId, prepArgs, input.cwd);
      const partsJson = JSON.parse(
        (await readHostBytes(join(runRel, "parts.json"), input.cwd, input.hostId)).toString("utf8"),
      ) as {
        parts: Array<{ material: string; part: string; color: string; marker?: boolean; kind?: TextureUvPartKind }>;
      };
      const guideBytes = await readHostBytes(join(runRel, "guide.png"), input.cwd, input.hostId);
      const maskBytes = await readHostBytes(join(runRel, "mask.png"), input.cwd, input.hostId);
      const guideRgbaForPalette = await decodeRgba(guideBytes);
      const maskRgbaForPalette = await decodeRgba(maskBytes);
      const palette = extractGuidePalette(guideRgbaForPalette, maskRgbaForPalette);
      paletteHint = textureUvPaletteHint(palette);
      const materialParts = mergeModelParts(partsJson.parts, input.parts);
      const partList = resolveTextureUvParts(partsJson.parts, palette, input.parts);
      const mergedPartsFile = partsJson.parts.map((row, index) => ({
        material: row.material,
        part: materialParts[index]?.part ?? row.part,
        color: row.color,
        marker: row.marker,
        kind: row.kind,
      }));
      await writeHostBytes(
        join(runRel, "parts.json"),
        input.cwd,
        input.hostId,
        Buffer.from(JSON.stringify({ parts: mergedPartsFile, palette }, null, 2)),
      );
      const prepareMeta = JSON.parse(
        (await readHostBytes(join(runRel, "prepare.json"), input.cwd, input.hostId)).toString("utf8"),
      ) as {
        object: string;
        uvLayer: string;
      };
      const subjectLabel = input.subject?.trim() || subjectFromFile(modelPath);
      const guideUri = `data:image/png;base64,${guideBytes.toString("base64")}`;
      const composed = buildTextureUvPrompt({
        subject: subjectLabel,
        parts: partList,
        projected: projectConcept,
        hasConcept,
        conceptNote: input.conceptNote,
        hasStyle,
        task: input.prompt.trim(),
        theme: gameTheme || undefined,
        artStyle: gameArtStyle || undefined,
        engine: uvEngine.model,
      });
      const userUris = await deps.sourceDataUris(extra, input.projectId, input.cwd, input.hostId);
      const paintLead = [guideUri];
      if (hasConcept) paintLead.push(conceptProjUri ?? userUris[0]!);
      if (hasStyle) paintLead.push(userUris[hasConcept ? 1 : 0]!);
      const blendBytes = await readHostBytes(join(runRel, "model.blend"), input.cwd, input.hostId);
      const prepareBytes = await readHostBytes(join(runRel, "prepare.json"), input.cwd, input.hostId);
      const uvResolution = size === 2048 ? "2K" : "1K";

      for (let v = 0; v < variants; v++) {
        const takeRel = join(runRel, `take-${v + 1}`);
        const takeAbs = hostPath(input.cwd, takeRel);
        try {
          await writeHostBytes(join(takeRel, "model.blend"), input.cwd, input.hostId, blendBytes);
          await writeHostBytes(join(takeRel, "prepare.json"), input.cwd, input.hostId, prepareBytes);
          const rendered = await deps.renderImage({
            projectId: input.projectId,
            prompt: composed,
            rawPrompt: true,
            recordPrompt: input.prompt.trim(),
            model: uvEngine.model,
            aspectRatio: "1:1",
            resolution: uvEngine.model === MODEL_NB3 ? uvResolution : undefined,
            thinkingLevel: uvEngine.thinkingLevel,
            leadUris: paintLead,
            cwd: input.cwd,
            hostId: input.hostId,
          });
          lastGateway = rendered.gateway;
          const painted = await decodeRgba(rendered.original);
          const guideRgba = await decodeRgba(guideBytes);
          const maskRgba = await decodeRgba(maskBytes);
          let fitted = resize(painted, guideRgba.width, guideRgba.height);
          let guideFixStats: GuideFixStats | undefined;
          if (input.guideFix !== "off") {
            const hasMarkerPart = partList.some((p) => p.marker);
            const fixed = guideFix(fitted, guideRgba, { hue: !hasMarkerPart });
            fitted = fixed.image;
            guideFixStats = {
              darkFilled: fixed.darkFilled,
              hueFixed: fixed.hueFixed,
              maskPixels: fixed.maskPixels,
            };
          }
          const color = cutAndDilate(fitted, maskRgba, DEFAULT_DILATE_PX);
          const colorBytes = await encodePng(color);
          await writeHostBytes(join(takeRel, "color.png"), input.cwd, input.hostId, colorBytes);

          let normalRel: string | undefined;
          let roughnessRel: string | undefined;
          if (input.pbr) {
            const colorUri = `data:image/png;base64,${colorBytes.toString("base64")}`;
            const wave2Prompts = buildUvPbrWave2Prompts(subjectLabel);
            const [normalRender, roughnessRender] = await Promise.all([
              deps.renderImage({
                projectId: input.projectId,
                prompt: wave2Prompts.normal,
                rawPrompt: true,
                recordPrompt: `${input.prompt.trim()} [normal]`,
                model: uvEngine.model,
                aspectRatio: "1:1",
                resolution: uvEngine.model === MODEL_NB3 ? uvResolution : undefined,
                thinkingLevel: uvEngine.thinkingLevel,
                leadUris: [colorUri],
                cwd: input.cwd,
                hostId: input.hostId,
              }),
              deps.renderImage({
                projectId: input.projectId,
                prompt: wave2Prompts.roughness,
                rawPrompt: true,
                recordPrompt: `${input.prompt.trim()} [roughness]`,
                model: uvEngine.model,
                aspectRatio: "1:1",
                resolution: uvEngine.model === MODEL_NB3 ? uvResolution : undefined,
                thinkingLevel: uvEngine.thinkingLevel,
                leadUris: [colorUri],
                cwd: input.cwd,
                hostId: input.hostId,
              }),
            ]);
            const normalRgba = cutAndDilate(
              resize(await decodeRgba(normalRender.original), guideRgba.width, guideRgba.height),
              maskRgba,
              DEFAULT_DILATE_PX,
            );
            const roughnessRgba = cutAndDilate(
              resize(await decodeRgba(roughnessRender.original), guideRgba.width, guideRgba.height),
              maskRgba,
              DEFAULT_DILATE_PX,
            );
            normalRel = join(takeRel, "normal.png");
            roughnessRel = join(takeRel, "roughness.png");
            await writeHostBytes(normalRel, input.cwd, input.hostId, await encodePng(normalRgba));
            await writeHostBytes(roughnessRel, input.cwd, input.hostId, await encodePng(roughnessRgba));
          }

          const applyArgs = buildBlenderApplyArgs(
            takeAbs,
            hostPath(input.cwd, join(takeRel, "color.png")),
            input.pbr && normalRel && roughnessRel
              ? {
                  normal: hostPath(input.cwd, normalRel),
                  roughness: hostPath(input.cwd, roughnessRel),
                }
              : undefined,
          );
          await deps.runBlenderOnHost(input.hostId, applyArgs, input.cwd);
          const manifest: ModelTakeManifest = {
            mode: "texture-uv",
            model: modelPath,
            object: prepareMeta.object,
            uvLayer: prepareMeta.uvLayer,
            size,
            prompt: composed,
            ...(guideFixStats ? { guideFix: guideFixStats } : {}),
            files: {
              color: join(takeRel, "color.png"),
              mask: join(runRel, "mask.png"),
              guide: join(runRel, "guide.png"),
              preview: join(takeRel, "preview.png"),
              blend: join(takeRel, "model.blend"),
              parts: join(runRel, "parts.json"),
              ...(normalRel ? { normal: normalRel } : {}),
              ...(roughnessRel ? { roughness: roughnessRel } : {}),
            },
          };
          await writeHostBytes(
            join(takeRel, "manifest.json"),
            input.cwd,
            input.hostId,
            Buffer.from(JSON.stringify(manifest, null, 2)),
          );
          takes.push(manifest);
          const record: ModelTakeRecord = {
            id: `${run}-take-${v + 1}`,
            mode: "texture-uv",
            createdAt: new Date().toISOString(),
            prompt: input.prompt.trim(),
            folder: takeRel,
            ...(guideFixStats ? { guideFix: guideFixStats } : {}),
            files: {
              manifest: join(takeRel, "manifest.json"),
              guide: manifest.files.guide,
              color: manifest.files.color,
              preview: manifest.files.preview,
              mask: manifest.files.mask,
              ...(normalRel ? { normal: normalRel } : {}),
              ...(roughnessRel ? { roughness: roughnessRel } : {}),
            },
            warnings: [],
          };
          await addModelTake(style.id, record);
          records.push(record);
        } catch (error) {
          errors.push(`take-${v + 1}: ${formatUnknownError(error)}`);
        }
      }
    } catch (error) {
      errors.push(`prepare: ${formatUnknownError(error)}`);
    }
    if (input.itemId && takes.length > 0) {
      try {
        const game = await deps.gameOf(style);
        let item = await ensureItem(input.cwd, input.hostId, style, input.itemId, game?.id ?? null);
        const takeRows = takes.map((take) => ({
          takeFolder: dirname(take.files.color),
          color: take.files.color,
          preview: take.files.preview,
          manifest: join(dirname(take.files.color), "manifest.json"),
          ...(take.files.normal ? { normal: take.files.normal } : {}),
          ...(take.files.roughness ? { roughness: take.files.roughness } : {}),
        }));
        item = recordTextureUvGenerated(
          item,
          runRel,
          takeRows,
          { guide: join(runRel, "guide.png"), mask: join(runRel, "mask.png"), parts: join(runRel, "parts.json") },
          { prompt: input.prompt.trim(), model: uvEngine.model, gateway: lastGateway, priceUsd: 0.01 },
        );
        await saveItem(input.cwd, input.hostId, style, item);
      } catch (error) {
        errors.push(`item: ${formatUnknownError(error)}`);
      }
    }
    return { takes, records, errors, style, paletteHint };
  }

  async function runModelSpriteStack(input: {
    projectId: string | null;
    styleId?: string;
    prompt: string;
    subject?: string;
    images?: string[];
    sliceCount?: number;
    voxelSize?: number;
    cwd?: string;
    hostId?: string;
    originLabel?: string;
    gameId?: string;
  }): Promise<{ record: ModelTakeRecord | null; errors: string[]; warnings: string[]; style: GuiStyle }> {
    if (!input.cwd || !input.hostId) {
      throw new Error("Sprite-stack mode needs a project folder on a host.");
    }
    const origin = input.cwd ?? input.projectId ?? "unscoped";
    const style = await deps.resolveGuiProject({
      styleId: input.styleId,
      origin,
      projectId: input.projectId,
      name: input.originLabel ?? (origin !== "unscoped" ? originName(origin) : undefined),
      section: "model",
      gameId: input.gameId,
    });
    const run = randomUUID().slice(0, 8);
    const projectSlug = slugify(style.name, "model");
    const runRel = join("image-studio", "model", projectSlug, run, "sprite-stack");
    const orthoRel = join(runRel, "ortho.png");
    const orthoAbs = hostPath(input.cwd, orthoRel);
    const outRel = join(runRel, "stack");
    const outAbs = hostPath(input.cwd, outRel);
    const errors: string[] = [];
    const warnings: string[] = [];
    const subjectPrompt = input.prompt.trim() || input.subject?.trim() || "3D game prop";
    const plan = planModelSpriteStack({
      prompt: subjectPrompt,
      sliceCount: input.sliceCount,
      voxelSize: input.voxelSize,
      orthoAbsPath: orthoAbs,
      outAbsDir: outAbs,
    });

    try {
      if (input.images?.[0]) {
        const [uri] = await deps.sourceDataUris([input.images[0]], input.projectId, input.cwd, input.hostId);
        if (!uri) throw new Error(`Could not read input ortho sheet "${input.images[0]}".`);
        const bytes = Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64");
        await writeHostBytes(orthoRel, input.cwd, input.hostId, bytes);
      } else {
        const rendered = await deps.renderImage({
          projectId: input.projectId,
          prompt: plan.spec.prompt,
          rawPrompt: true,
          recordPrompt: subjectPrompt,
          model: MODEL_NB3,
          aspectRatio: "1:1",
          resolution: "2K",
          background: "transparent",
          thinkingLevel: plan.spec.thinkingLevel,
          cwd: input.cwd,
          hostId: input.hostId,
        });
        const orthoRgba = await decodeRgba(rendered.original);
        await writeHostBytes(orthoRel, input.cwd, input.hostId, await encodePng(orthoRgba));
      }

      const files: Record<string, string> = { ortho: orthoRel };
      try {
        await deps.runSpriteStackOnHost(input.hostId, plan.hostArgs, outAbs, input.cwd);
        files.slices = join(outRel, "slices.png");
        files.normals = join(outRel, "normals.png");
        files.manifest = join(outRel, "manifest.json");
        files.viewer = join(outRel, "viewer.html");
      } catch (error) {
        const note = `sprite_stack.py skipped (ortho.png saved; install Python pillow + numpy to carve 2.5D slices): ${formatUnknownError(error)}`;
        warn(note);
        warnings.push(note);
      }

      const record: ModelTakeRecord = {
        id: run,
        mode: "sprite-stack",
        createdAt: new Date().toISOString(),
        prompt: subjectPrompt,
        folder: runRel,
        files,
        warnings,
      };
      await addModelTake(style.id, record);
      return { record, errors, warnings, style };
    } catch (error) {
      errors.push(formatUnknownError(error));
      return { record: null, errors, warnings, style };
    }
  }

  async function runModelBlueprint(input: {
    projectId: string | null;
    styleId?: string;
    images: string[];
    views?: BlueprintViewName[];
    style?: string;
    subject?: string;
    soft?: string[];
    rigid?: string[];
    sideSeparate?: boolean;
    blueprintModel?: string;
    resolution?: string;
    gateway?: string;
    cwd?: string;
    hostId?: string;
    originLabel?: string;
    gameId?: string;
    itemId?: string;
  }): Promise<{
    blueprint: ModelBlueprintManifest | null;
    record: ModelTakeRecord | null;
    errors: string[];
    style: GuiStyle;
  }> {
    if (!input.cwd || !input.hostId) {
      throw new Error("Model blueprint needs a project folder on a host.");
    }
    if (!input.images[0]) throw new Error("Blueprint mode requires images[0] as the concept reference.");
    const origin = input.cwd ?? input.projectId ?? "unscoped";
    const style = await deps.resolveGuiProject({
      styleId: input.styleId,
      origin,
      projectId: input.projectId,
      name: input.originLabel ?? (origin !== "unscoped" ? originName(origin) : undefined),
      section: "model",
      gameId: input.gameId,
    });
    const viewNames = defaultBlueprintViews(input.views);
    const clayStyle = normalizeBlueprintStyle(input.style ?? "clay+wire");
    const softParts = (input.soft ?? []).map((s) => s.trim()).filter(Boolean);
    const rigidParts = (input.rigid ?? []).map((s) => s.trim()).filter(Boolean);
    const [conceptUri] = await deps.sourceDataUris([input.images[0]], input.projectId, input.cwd, input.hostId);
    if (!conceptUri) throw new Error("Could not read the concept image.");
    const subject = input.subject?.trim() || "this object";
    const run = randomUUID().slice(0, 8);
    const projectSlug = slugify(style.name, "model");
    const blueprintRel = input.itemId
      ? join(itemRunRelPath(projectSlug, slugify(input.itemId, "item"), "blueprint", run), "blueprint")
      : join("image-studio", "model", projectSlug, run, "blueprint");
    const errors: string[] = [];

    const rawModelChoice = input.blueprintModel?.trim() || "nano-banana-2.1";
    const selectedModel = rawModelChoice === "nano-banana-2-lite" ? "nano-banana-2" : rawModelChoice;
    const isMuse = selectedModel === "muse-image" || selectedModel === "muse-image-2" || selectedModel === MODEL_MUSE;
    const resolution = input.resolution ?? (isMuse ? undefined : "1K");
    const sideSeparate = input.sideSeparate ?? (isMuse ? true : false);

    try {
      const prompt = buildBlueprintPrompt({ subject, viewNames, style: clayStyle, softParts });
      const settings = await deps.readSettings();
      const keys = await deps.resolvedKeys();
      const route = resolveRoute({
        requestedModel: selectedModel,
        requestedGateway: input.gateway,
        enabled: enabledFromSettings(settings),
        defaultGateway: settings.defaultGateway,
        hasOpenluxKey: Boolean(keys.openlux),
        hasFalKey: Boolean(keys.fal),
        hasKieKey: Boolean(keys.kie),
      });
      if (!route.ok) throw new Error(route.error);

      let rendered: ModelRendered;
      try {
        rendered = await deps.renderImage({
          projectId: input.projectId,
          prompt,
          rawPrompt: true,
          recordPrompt: prompt,
          model: route.model,
          gateway: route.gateway,
          resolution,
          pollMs: 1_200_000,
          aspectRatio: blueprintAspect(viewNames.length),
          leadUris: [conceptUri],
          cwd: input.cwd,
          hostId: input.hostId,
        });
      } catch (primaryError) {
        if (!input.gateway && route.gateway === "kie" && keys.fal && !isMuse) {
          rendered = await deps.renderImage({
            projectId: input.projectId,
            prompt,
            rawPrompt: true,
            recordPrompt: prompt,
            model: route.model,
            gateway: "fal",
            resolution,
            aspectRatio: blueprintAspect(viewNames.length),
            leadUris: [conceptUri],
            cwd: input.cwd,
            hostId: input.hostId,
          });
        } else {
          throw primaryError;
        }
      }

      const sheetRgba = await decodeRgba(rendered.original);
      await writeHostBytes(join(blueprintRel, "sheet.png"), input.cwd, input.hostId, await encodePng(sheetRgba));
      let sheetCut = cutBlueprint(sheetRgba, viewNames);
      const classification = classifyViews(sheetCut.views);
      if (classification.relabeled) sheetCut = swapBlueprintBackSide(sheetCut);
      const wantsSide = viewNames.includes("side");
      const frontRaw = sheetCut.rawViews.find((v) => v.name === "front")?.image;
      let sideCut: ReturnType<typeof cutBlueprint> | null = null;
      let extraSheetBytes: Buffer | null = null;
      let extraSheetFile: "side-sheet" | "back-sheet" | null = null;
      let cut = sheetCut;
      let sideRegenerated = false;
      const assembledWarnings: string[] = [];
      let sheetSideSimilarity: number | undefined;
      const frontView = sheetCut.views.find((v) => v.name === "front");
      const sideView = sheetCut.views.find((v) => v.name === "side");
      if (frontView && sideView) sheetSideSimilarity = silhouetteSimilarity(frontView.image, sideView.image);

      const drawExtra = wantsSide && sideSeparate ? classification.drawn : null;
      if (drawExtra && frontRaw) {
        const frontPlate = frontReferencePlate(sheetRgba, frontRaw);
        const frontPlateUri = `data:image/png;base64,${(await encodePng(frontPlate)).toString("base64")}`;
        if (drawExtra === "back") {
          const backPrompt = buildBackOnlyPrompt({ subject, style: clayStyle, softParts });
          const backRendered = await deps.renderImage({
            projectId: input.projectId,
            prompt: backPrompt,
            rawPrompt: true,
            recordPrompt: backPrompt,
            model: MODEL_MUSE,
            aspectRatio: "16:9",
            leadUris: [conceptUri, frontPlateUri],
            cwd: input.cwd,
            hostId: input.hostId,
          });
          extraSheetBytes = backRendered.original;
          extraSheetFile = "back-sheet";
          const backSheet = await decodeRgba(backRendered.original);
          const backCut = cutBlueprint(backSheet, ["back"]);
          const backRaw = backCut.rawViews.find((v) => v.name === "back")?.image ?? backCut.rawViews[0]?.image;
          if (backRaw) {
            cut = replaceBackView(sheetCut, backRaw);
            sideRegenerated = true;
          } else errors.push("back regeneration: could not cut the new back sheet");
        } else if (drawExtra === "side") {
          const sidePrompt = buildSideOnlyPrompt({ subject, style: clayStyle, softParts });
          const sideRendered = await deps.renderImage({
            projectId: input.projectId,
            prompt: sidePrompt,
            rawPrompt: true,
            recordPrompt: sidePrompt,
            model: MODEL_MUSE,
            aspectRatio: "16:9",
            leadUris: [conceptUri, frontPlateUri],
            cwd: input.cwd,
            hostId: input.hostId,
          });
          extraSheetBytes = sideRendered.original;
          extraSheetFile = "side-sheet";
          const sideSheet = await decodeRgba(sideRendered.original);
          sideCut = cutBlueprint(sideSheet, ["side"]);
          const assembled = assembleBlueprint(sheetCut, sideCut, { sideSeparate: true });
          cut = assembled.cut;
          sideRegenerated = assembled.sideRegenerated;
          assembledWarnings.push(...assembled.warnings);
          sheetSideSimilarity = assembled.sheetSideSimilarity ?? sheetSideSimilarity;
        }
      }
      const { parts, warnings: softWarnings } = findSoftAnchors(cut.views, softParts, rigidParts);
      const viewsJson = viewsJsonFromCut(
        cut,
        parts,
        sideRegenerated,
        [...assembledWarnings, ...softWarnings],
        sheetSideSimilarity,
        classification,
      );
      if (extraSheetBytes && extraSheetFile) {
        await writeHostBytes(join(blueprintRel, `${extraSheetFile}.png`), input.cwd, input.hostId, extraSheetBytes);
      }
      for (const v of cut.views) {
        const bytes = await encodePng(v.image);
        await writeHostBytes(join(blueprintRel, `${v.name}.png`), input.cwd, input.hostId, bytes);
      }
      await writeHostBytes(
        join(blueprintRel, "views.json"),
        input.cwd,
        input.hostId,
        Buffer.from(JSON.stringify(viewsJson, null, 2)),
      );
      const files: ModelBlueprintManifest["files"] = {
        sheet: join(blueprintRel, "sheet.png"),
        views: join(blueprintRel, "views.json"),
        ...(extraSheetFile ? { [extraSheetFile]: join(blueprintRel, `${extraSheetFile}.png`) } : {}),
      };
      for (const name of viewNames) files[name] = join(blueprintRel, `${name}.png`);
      const blueprint = {
        mode: "blueprint" as const,
        subject,
        style: clayStyle,
        views: viewNames,
        dir: blueprintRel,
        files,
      };
      const record: ModelTakeRecord = {
        id: run,
        mode: "blueprint",
        createdAt: new Date().toISOString(),
        prompt: subject,
        folder: blueprintRel,
        files: Object.fromEntries(Object.entries(files).map(([key, value]) => [key, value])),
        warnings: viewsJson.warnings,
        sideRegenerated: viewsJson.sideRegenerated,
      };
      await addModelTake(style.id, record);
      if (input.itemId) {
        try {
          const game = await deps.gameOf(style);
          let item = await ensureItem(input.cwd, input.hostId, style, input.itemId, game?.id ?? null);
          item = recordBlueprintGenerated(item, dirname(blueprintRel), blueprint.files, {
            prompt: subject,
            model: rendered.model,
            gateway: rendered.gateway,
            priceUsd: null,
          });
          await saveItem(input.cwd, input.hostId, style, item);
        } catch (error) {
          errors.push(`item: ${formatUnknownError(error)}`);
        }
      }
      return { blueprint, record, errors, style };
    } catch (error) {
      errors.push(formatUnknownError(error));
      return { blueprint: null, record: null, errors, style };
    }
  }

  function modelSummary(run: {
    takes: ModelTakeManifest[];
    errors: string[];
    style: GuiStyle;
    paletteHint?: string;
  }): string {
    return [
      `Model project: ${run.style.name} (${run.style.id})`,
      ...run.takes.map((take) => {
        const stats = take.guideFix
          ? `\n  guideFix: dark ${take.guideFix.darkFilled}, hue ${take.guideFix.hueFixed}, mask ${take.guideFix.maskPixels}`
          : "";
        const pbr = [
          take.files.normal ? `\n  normal: ${take.files.normal}` : "",
          take.files.roughness ? `\n  roughness: ${take.files.roughness}` : "",
        ].join("");
        return `texture-uv: ${take.files.color}\n  guide: ${take.files.guide}\n  mask: ${take.files.mask}\n  preview: ${take.files.preview}${pbr}\n  manifest: ${join(dirname(take.files.color), "manifest.json")}${stats}`;
      }),
      run.paletteHint ?? "",
      ...run.errors.map((error) => `failed: ${error}`),
    ]
      .filter(Boolean)
      .join("\n");
  }

  function spriteStackSummary(run: {
    record: ModelTakeRecord | null;
    errors: string[];
    warnings: string[];
    style: GuiStyle;
  }): string {
    const lines = [`Model project: ${run.style.name} (${run.style.id})`];
    if (run.record) {
      lines.push(`sprite-stack: ${run.record.folder}/`);
      for (const [k, v] of Object.entries(run.record.files)) {
        lines.push(`  ${k}: ${v}`);
      }
    }
    for (const w of run.warnings) lines.push(`warning: ${w}`);
    for (const e of run.errors) lines.push(`failed: ${e}`);
    return lines.join("\n");
  }

  function blueprintSummary(run: {
    blueprint: ModelBlueprintManifest | null;
    errors: string[];
    style: GuiStyle;
  }): string {
    const lines = [`Model project: ${run.style.name} (${run.style.id})`];
    if (run.blueprint) {
      const b = run.blueprint;
      lines.push(
        `blueprint (${b.views.join(", ")}): ${b.dir}/`,
        `  sheet: ${b.files.sheet}`,
        `  views: ${b.files.views}`,
        ...b.views.map((v) => `  ${v}: ${b.files[v]}`),
      );
    }
    lines.push(...run.errors.map((error) => `failed: ${error}`));
    return lines.join("\n");
  }

  async function hostImageThumb(
    path: string,
    cwd: string,
    hostId?: string,
  ): Promise<{ mimeType: string; base64: string } | null> {
    try {
      const bytes = await readHostBytes(path, cwd, hostId);
      const webp = await encodeWebp(bytes, WEBP_THUMB);
      return { mimeType: sniffImageMime(webp), base64: webp.toString("base64") };
    } catch {
      return null;
    }
  }

  async function listModelTakesWithThumbs(styleId: string): Promise<ModelTakeWithThumbs[]> {
    const style = (await deps.readGuiStyles()).find((item) => item.id === styleId);
    const source = style?.projectId ? await deps.projectSource(style.projectId) : {};
    const cwd = style?.origin?.trim() || source.cwd;
    const hostId = source.hostId;
    const records = await readModelTakes(styleId);
    const thumbKeysFor = (record: ModelTakeRecord): string[] =>
      record.mode === "texture-uv"
        ? ["guide", "color", "preview", "normal", "roughness"]
        : record.mode === "sprite-stack"
          ? ["ortho", "slices", "normals"]
          : ["sheet", "front", "side", "back", "top"];
    const out: ModelTakeWithThumbs[] = [];
    for (const record of records) {
      const thumbs: Record<string, { mimeType: string; base64: string }> = {};
      if (cwd) {
        for (const key of thumbKeysFor(record)) {
          const rel = record.files[key];
          if (!rel) continue;
          const thumb = await hostImageThumb(rel, cwd, hostId);
          if (thumb) thumbs[key] = thumb;
        }
      }
      out.push({ ...record, thumbs });
    }
    return out;
  }

  async function listModelItemsWithThumbs(styleId: string): Promise<ItemIndexRowWithThumbs[]> {
    const style = (await deps.readGuiStyles()).find((item) => item.id === styleId);
    if (!style) return [];
    const source = style.projectId ? await deps.projectSource(style.projectId) : {};
    const cwd = style.origin?.trim() || source.cwd;
    const hostId = source.hostId;
    const rows = await readItemIndex(style.id);
    const out: ItemIndexRowWithThumbs[] = [];
    for (const row of rows) {
      const thumbs: Record<string, { mimeType: string; base64: string }> = {};
      if (cwd) {
        for (const [stepKey, path] of Object.entries(row.thumbnails)) {
          if (!path) continue;
          const thumb = await hostImageThumb(path, cwd, hostId);
          if (thumb) thumbs[stepKey] = thumb;
        }
      }
      out.push({ ...row, thumbs });
    }
    return out;
  }

  async function getModelItemWithThumbs(styleId: string, itemId: string): Promise<ItemWithThumbs> {
    const style = (await deps.readGuiStyles()).find((entry) => entry.id === styleId);
    if (!style) throw new Error(`Project ${styleId} not found`);
    const source = style.projectId ? await deps.projectSource(style.projectId) : {};
    const cwd = style.origin?.trim() || source.cwd;
    const hostId = source.hostId;
    if (!cwd) throw new Error(`No folder attached to project ${style.name}`);
    const item = await loadItemForShow(cwd, hostId ?? "", style, itemId);
    const thumbnails: Record<string, Record<string, { mimeType: string; base64: string }>> = {};
    for (const [stepKey, stepState] of Object.entries(item.steps)) {
      thumbnails[stepKey] = {};
      for (const entry of stepState.entries) {
        const thumbPath =
          entry.files.preview ??
          entry.files.concept ??
          entry.files.sheet ??
          entry.files.guide ??
          entry.files.color ??
          Object.values(entry.files)[0];
        if (thumbPath) {
          const thumb = await hostImageThumb(thumbPath, cwd, hostId);
          if (thumb) thumbnails[stepKey][entry.id] = thumb;
        }
      }
    }
    return { ...item, thumbnails };
  }

  async function selectModelItemWithThumbs(
    styleId: string,
    itemId: string,
    step: ItemStep,
    entry: string,
  ): Promise<ItemWithThumbs> {
    const style = (await deps.readGuiStyles()).find((s) => s.id === styleId);
    if (!style) throw new Error(`Project ${styleId} not found`);
    const source = style.projectId ? await deps.projectSource(style.projectId) : {};
    const cwd = style.origin?.trim() || source.cwd;
    const hostId = source.hostId;
    if (!cwd) throw new Error(`No folder attached to project ${style.name}`);
    let item = await loadItemForShow(cwd, hostId ?? "", style, itemId);
    item = selectEntry(item, step, entry, "user");
    await saveItem(cwd, hostId ?? "", style, item);
    return getModelItemWithThumbs(styleId, itemId);
  }

  return {
    readModelTakes,
    addModelTake,
    readItemIndex,
    readItemJson,
    ensureItem,
    saveItem,
    loadItemForShow,
    discoverTextureTakeFolders,
    runItemExport,
    runModelTextureUv,
    runModelSpriteStack,
    runModelBlueprint,
    modelSummary,
    spriteStackSummary,
    blueprintSummary,
    listModelTakesWithThumbs,
    listModelItemsWithThumbs,
    getModelItemWithThumbs,
    selectModelItemWithThumbs,
  };
}
