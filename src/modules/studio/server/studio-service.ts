import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { CharacterMode } from "../../../characters.ts";
import { encodeWebp, imageSize, sniffImageMime, WEBP_FULL, WEBP_THUMB } from "../../../encode-webp.ts";
import { defaultResolution, parseLastChoice, resolvePickerSelection, type LastChoice } from "../../../formats.ts";
import { generationSchema, type Generation } from "../../../generation.ts";
import type { GuiMode } from "../../../gui.ts";
import { decodeRgba, encodePng } from "../../../image-io.ts";
import { atomicWrite } from "../../../journal.ts";
import { MODEL_NB3, hostPath, isHostPathAbsolute } from "../../../model.ts";
import {
  FAL_ENDPOINTS,
  KIE_MODELS,
  MODEL_IDS,
  OPENLUX_MODELS,
  modelFalOnly,
  parseModel,
  pickSecret,
  resolveRoute,
  type GatewayId,
  type ModelId,
} from "../../../models.ts";
import { filledSlots, findProfile, type PersonProfile } from "../../../profiles.ts";
import { composePrompt } from "../../../prompt.ts";
import {
  detectImageMime,
  falGenerate,
  formatUnknownError,
  kieGenerate,
  openluxGenerate,
  openluxMuseGenerate,
  withFalRetry,
  type GeneratedImage,
  type ProviderJob,
} from "../../../providers.ts";
import { isStaleHandleError, Mutex, type Limiter } from "../../../queue.ts";
import { QWEN_GENERATE_CAP, parseRefsOption, refLimit, selectRefs } from "../../../refs.ts";
import type { RobloxMode } from "../../../roblox.ts";
import { enabledFromSettings, mergeSettings, type StudioSettings } from "../../../settings.ts";
import { isNudeSlot, modelAllowsNude, sortSlots, type SlotId } from "../../../slots.ts";
import { STUDIO_GALLERY, fitGallery, generationsKey, type createGalleryStore } from "../../../store.ts";
import type { AssetGenerateRequest, GuiExport } from "../../assets/server/asset-runner.ts";
import { buildSpriteAtlas, extractAlphaMask, sliceAlphaComponents } from "../models/alpha-slice.ts";
import {
  studioParallaxInputSchema,
  studioParallaxOutputSchema,
  studioRunInputSchema,
  studioRunOutputSchema,
  studioUpscaleInputSchema,
  studioUpscaleOutputSchema,
  type StudioLayerItem,
  type StudioParallaxInput,
  type StudioParallaxOutput,
  type StudioRunInput,
  type StudioRunOutput,
  type StudioUpscaleInput,
  type StudioUpscaleOutput,
} from "../models/rpc.ts";
import {
  buildChatLayersSpec,
  buildPbrDecalSpec,
  buildSpriteStackSpec,
  buildSprites2dSpec,
  validateUpscaleRequest,
  type PbrWave2Map,
} from "../models/studio.ts";

export type StudioProviderCall = (input: {
  model: ModelId;
  gateway?: GatewayId;
  job: ProviderJob;
}) => Promise<{
  image: GeneratedImage;
  model: ModelId;
  gateway: GatewayId;
}>;

export type StudioProjectLocation = {
  /** Absolute project directory on the host when available, else local storage directory. */
  baseDir: string;
  cwd?: string;
  hostId?: string;
};

export type StudioGalleryRecord = {
  id: string;
  projectId: string;
  prompt: string;
  composedPrompt: string;
  model: ModelId;
  gateway: GatewayId;
  bytes: Buffer;
  mimeType: string;
  projectPath: string | null;
  width?: number;
  height?: number;
  mode: string;
};

export type StudioServiceDeps = {
  /** Calls the configured image provider through the shared Limiter. */
  callProvider: StudioProviderCall;
  /** Checks whether an API key is configured for the given gateway. */
  hasKey: (gateway: GatewayId) => Promise<boolean>;
  /** Persists a binary file at `targetPath` (via host file API when `cwd` is set, else local fs). */
  writeAsset: (targetPath: string, bytes: Buffer, ctx: { cwd?: string; hostId?: string }) => Promise<string>;
  /** Resolves a gallery generation id into a base64 data URI. */
  resolveGenerationDataUri: (generationId: string, projectId?: string) => Promise<string>;
  /** Resolves project directory and host metadata from projectId / projectPath. */
  resolveProjectDir: (projectId?: string, projectPath?: string | null) => Promise<StudioProjectLocation>;
  /** Persists Studio outputs into the shared Gallery store and publishes realtime updates. */
  recordGallery?: (entry: StudioGalleryRecord) => Promise<void>;
  /** Invokes host.spriteStack (scripts/sprite_stack.py) when host is available. */
  runSpriteStack?: (input: {
    orthoPath: string;
    outDir: string;
    slices: number;
    size: number;
    cwd?: string;
    hostId?: string;
  }) => Promise<{ outDir: string }>;
  /** Invokes host.parallaxVideo (scripts/parallax_video.py + ffmpeg). */
  runParallaxVideo?: (input: {
    layerPaths: string[];
    outPath: string;
    motion: StudioParallaxInput["motion"];
    duration: number;
    fps: number;
    cwd?: string;
    hostId?: string;
  }) => Promise<{ outPath: string }>;
  /** Non-fatal diagnostic logger. */
  warn?: (message: string) => void;
};

export type StudioService = {
  studioRun: (input: StudioRunInput) => Promise<StudioRunOutput>;
  studioUpscale: (input: StudioUpscaleInput) => Promise<StudioUpscaleOutput>;
  studioParallax: (input: StudioParallaxInput) => Promise<StudioParallaxOutput>;
};

type MaterializedImage = {
  bytes: Buffer;
  mimeType: string;
  dataUri: string;
  width?: number;
  height?: number;
};

function extForMime(mimeType: string): string {
  if (mimeType === "image/jpeg") return "jpg";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/svg+xml") return "svg";
  return "png";
}

function isBlockedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "127.0.0.1" || host === "0.0.0.0" || host === "::1" || host === "[::1]") return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(host)) return true;
  if (host.startsWith("169.254.")) return true;
  if (host === "2130706433" || host === "0x7f000001") return true;
  return false;
}

async function safeFetchImageBytes(url: string, fetchImpl: typeof fetch = fetch): Promise<Buffer> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Only https: image URLs can be downloaded (got "${url.slice(0, 64)}").`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`Only https: image URLs can be downloaded (got "${parsed.protocol}").`);
  }
  if (isBlockedHost(parsed.hostname)) {
    throw new Error(`Refusing to download image from blocked host "${parsed.hostname}".`);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  try {
    const response = await fetchImpl(url, { signal: ctrl.signal });
    if (!response.ok) {
      throw new Error(`Could not download image (${response.status})`);
    }
    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    if (contentType && contentType !== "application/octet-stream" && !contentType.startsWith("image/")) {
      throw new Error(`Refusing to download non-image content-type "${contentType}".`);
    }
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > 25 * 1024 * 1024) {
      throw new Error("Downloaded image exceeds 25 MB limit.");
    }
    return buf;
  } catch (error) {
    if ((error as Error)?.name === "AbortError") {
      throw new Error("Image download timed out after 20s.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function materializeImage(url: string, fallbackMime = "image/png"): Promise<MaterializedImage> {
  let bytes: Buffer;
  const dataMatch = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(url.trim());
  if (dataMatch) {
    bytes = Buffer.from(dataMatch[2]!.replace(/\s+/g, ""), "base64");
  } else {
    bytes = await safeFetchImageBytes(url);
  }
  const mimeType = detectImageMime(bytes, fallbackMime);
  const dataUri = `data:${mimeType};base64,${bytes.toString("base64")}`;
  const dims = mimeType === "image/svg+xml" ? null : await imageSize(bytes).catch(() => null);
  return {
    bytes,
    mimeType,
    dataUri,
    ...(dims ? { width: dims.width, height: dims.height } : {}),
  };
}

/** Ensures bytes written to a `.png` file are genuine PNG (converts JPEG/WebP via sharp/wasm-vips). */
async function ensurePng(image: MaterializedImage): Promise<MaterializedImage> {
  if (image.mimeType === "image/png") return image;
  const rgba = await decodeRgba(image.bytes);
  const pngBytes = await encodePng(rgba);
  return {
    bytes: pngBytes,
    mimeType: "image/png",
    dataUri: `data:image/png;base64,${pngBytes.toString("base64")}`,
    width: rgba.width,
    height: rgba.height,
  };
}

function buildLayerNames(count: number, provided?: readonly string[]): string[] {
  const cleaned = (provided ?? []).map((item) => item.trim()).filter(Boolean);
  const defaults = [
    "Background environment",
    "Far midground",
    "Midground element",
    "Main foreground subject",
    "Front accent layer",
    "Foreground overlay",
  ];
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(cleaned[i] ?? defaults[i] ?? `Layer ${i + 1}`);
  }
  return out;
}

function slugToken(value: string, fallback: string): string {
  const clean = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return clean || fallback;
}

function resolveRequestedModel(rawModel?: string): ModelId {
  if (rawModel === undefined || rawModel.trim() === "") return "nano-banana-3";
  const parsed = parseModel(rawModel);
  if (!parsed) {
    throw new Error(`Unknown model "${rawModel}". Use ${MODEL_IDS.join(", ")}.`);
  }
  return parsed;
}

export function createStudioService(deps: StudioServiceDeps): StudioService {
  async function studioRun(rawInput: StudioRunInput): Promise<StudioRunOutput> {
    const input = studioRunInputSchema.parse(rawInput);
    const started = Date.now();
    const id = randomUUID().slice(0, 8);
    const projectId = input.projectId ?? "unscoped";
    const location = await deps.resolveProjectDir(input.projectId, input.projectPath);
    const studioDir = join(location.baseDir, "image-studio", "studio", id);
    const writeCtx = { cwd: location.cwd, hostId: location.hostId };
    const requestedModel = resolveRequestedModel(input.model);
    const sourceUris = input.sourceDataUris ?? [];

    if (input.mode === "chat-layers") {
      const hasLayerRequest = Boolean((input.layerNames?.length ?? 0) > 0 || input.layerCount);
      const layerNames = hasLayerRequest
        ? buildLayerNames(input.layerCount ?? input.layerNames!.length, input.layerNames)
        : undefined;
      if (layerNames && requestedModel !== "nano-banana-3") {
        throw new Error('Layer decomposition requires model "nano-banana-3".');
      }
      const useHardMask = Boolean(input.maskDataUri) && !input.circleExtract;
      const spec = buildChatLayersSpec({
        prompt: input.prompt,
        transparent: input.transparent,
        thinkingLevel: input.thinkingLevel,
        exactSize: input.exactSize,
        layerSplit: layerNames ? { count: layerNames.length, layers: layerNames } : undefined,
        svgLayering: input.svgLayering,
        hardMask: useHardMask,
        circleExtract: input.circleExtract,
      });

      const task: ProviderJob["task"] = input.svgLayering
        ? "svg_layering"
        : layerNames
          ? "layer_decomposition"
          : undefined;

      let effectiveGateway: GatewayId | undefined = input.gateway;
      if (input.svgLayering) {
        if (effectiveGateway === "kie") {
          throw new Error("SVG layering is not supported on kie.ai. Use openlux or fal.");
        }
        if (!effectiveGateway) {
          if (await deps.hasKey("openlux")) effectiveGateway = "openlux";
          else if (await deps.hasKey("fal")) effectiveGateway = "fal";
          else {
            throw new Error(
              "SVG layering requires an OpenLux or fal.ai API key (kie.ai does not support SVG layering).",
            );
          }
        }
      } else if (input.maskDataUri && !effectiveGateway) {
        if (await deps.hasKey("openlux")) {
          effectiveGateway = "openlux";
        }
      }
      if (layerNames && sourceUris.length > 0 && (effectiveGateway === "openlux" || !effectiveGateway)) {
        if (await deps.hasKey("kie")) effectiveGateway = "kie";
        else if (await deps.hasKey("fal")) effectiveGateway = "fal";
        else {
          throw new Error("Layer decomposition is not supported on OpenLux; configure a kie.ai or fal.ai key.");
        }
      }

      const willRouteToKie =
        effectiveGateway === "kie" ||
        (!effectiveGateway && !(await deps.hasKey("openlux")) && (await deps.hasKey("kie")));
      const background: ProviderJob["background"] =
        input.maskDataUri && willRouteToKie ? "auto" : spec.transparent ? "transparent" : "auto";
      const chatWarnings: string[] = [];

      let called: Awaited<ReturnType<StudioServiceDeps["callProvider"]>>;
      if (layerNames && sourceUris.length === 0 && !input.svgLayering) {
        const baseCalled = await deps.callProvider({
          model: requestedModel,
          gateway: effectiveGateway,
          job: {
            prompt: spec.prompt,
            aspectRatio: input.aspectRatio,
            resolution: input.resolution ?? (spec.exactSize ? undefined : "2K"),
            exactSize: spec.exactSize,
            background,
            thinkingLevel: spec.thinkingLevel,
            referenceDataUris: sourceUris,
            maskDataUri: useHardMask ? input.maskDataUri : undefined,
            task: undefined,
            numLayers: undefined,
          },
        });
        const basePrimary = await materializeImage(baseCalled.image.url, baseCalled.image.mimeType);
        const decompGateway: GatewayId | undefined = (await deps.hasKey("kie"))
          ? "kie"
          : (await deps.hasKey("fal"))
            ? "fal"
            : undefined;
        if (!decompGateway) {
          chatWarnings.push("Layer decomposition requires a kie.ai or fal.ai key; returned single base image.");
          called = baseCalled;
        } else {
          called = await deps.callProvider({
            model: requestedModel,
            gateway: decompGateway,
            job: {
              prompt: spec.prompt,
              aspectRatio: input.aspectRatio,
              resolution: input.resolution ?? (spec.exactSize ? undefined : "2K"),
              exactSize: spec.exactSize,
              background,
              thinkingLevel: spec.thinkingLevel,
              referenceDataUris: [basePrimary.dataUri],
              task: "layer_decomposition",
              numLayers: layerNames.length,
            },
          });
        }
      } else {
        called = await deps.callProvider({
          model: requestedModel,
          gateway: effectiveGateway,
          job: {
            prompt: spec.prompt,
            aspectRatio: input.aspectRatio,
            resolution: input.resolution ?? (spec.exactSize ? undefined : "2K"),
            exactSize: spec.exactSize,
            background,
            thinkingLevel: spec.thinkingLevel,
            referenceDataUris: sourceUris,
            maskDataUri: useHardMask ? input.maskDataUri : undefined,
            task,
            numLayers: layerNames?.length,
          },
        });
      }

      const primary = await materializeImage(called.image.url, called.image.mimeType);
      const primaryExt = extForMime(primary.mimeType);
      const primaryPath = await deps.writeAsset(join(studioDir, `output.${primaryExt}`), primary.bytes, writeCtx);

      let svgContent: string | undefined;
      let svgPath: string | undefined;
      if (called.image.svgContent) {
        svgContent = called.image.svgContent;
        svgPath = await deps.writeAsset(
          join(studioDir, "output.svg"),
          Buffer.from(called.image.svgContent, "utf8"),
          writeCtx,
        );
      } else if (primary.mimeType === "image/svg+xml") {
        svgContent = primary.bytes.toString("utf8");
        svgPath = primaryPath;
      }

      let layers: StudioLayerItem[] | undefined;
      const extras = called.image.extraImages ?? [];
      if (extras.length > 0) {
        const allImages = [{ url: called.image.url, mimeType: called.image.mimeType }, ...extras];
        layers = [];
        for (let idx = 0; idx < allImages.length; idx++) {
          const rawItem =
            idx === 0 ? primary : await materializeImage(allImages[idx]!.url, allImages[idx]!.mimeType);
          const item = rawItem.mimeType === "image/svg+xml" ? rawItem : await ensurePng(rawItem);
          const ext = item.mimeType === "image/svg+xml" ? "svg" : "png";
          const layerPath = await deps.writeAsset(
            join(studioDir, "layers", `layer-${idx}.${ext}`),
            item.bytes,
            writeCtx,
          );
          layers.push({
            id: `layer-${idx}`,
            label: layerNames?.[idx] ?? `Layer ${idx + 1}`,
            path: layerPath,
            mimeType: item.mimeType,
            dataUri: item.dataUri,
            ...(item.width ? { width: item.width } : {}),
            ...(item.height ? { height: item.height } : {}),
          });
        }
      }

      await deps.recordGallery?.({
        id,
        projectId,
        prompt: input.prompt,
        composedPrompt: spec.prompt,
        model: called.model,
        gateway: called.gateway,
        bytes: primary.bytes,
        mimeType: primary.mimeType,
        projectPath: primaryPath,
        width: primary.width,
        height: primary.height,
        mode: input.mode,
      });

      return studioRunOutputSchema.parse({
        ok: true,
        id,
        mode: input.mode,
        model: called.model,
        gateway: called.gateway,
        path: primaryPath,
        mimeType: primary.mimeType,
        dataUri: primary.dataUri,
        ...(primary.width ? { width: primary.width } : {}),
        ...(primary.height ? { height: primary.height } : {}),
        elapsedMs: Math.max(0, Date.now() - started),
        ...(layers ? { layers } : {}),
        ...(svgContent !== undefined ? { svgContent } : {}),
        ...(svgPath !== undefined ? { svgPath } : {}),
        ...(chatWarnings.length > 0 ? { warnings: chatWarnings } : {}),
      });
    }

    if (input.mode === "sprites-2d") {
      const action = input.action?.trim() || "walk";
      const spec = buildSprites2dSpec({
        prompt: input.prompt,
        viewpoint: input.viewpoint ?? "platformer",
        action,
        frames: input.frames ?? 4,
        layout: input.layout ?? "row",
        exactSize: input.exactSize,
        thinkingLevel: input.thinkingLevel,
      });

      const called = await deps.callProvider({
        model: requestedModel,
        gateway: input.gateway,
        job: {
          prompt: spec.prompt,
          aspectRatio: input.aspectRatio ?? spec.aspectRatio,
          resolution: input.resolution ?? (spec.exactSize ? undefined : "2K"),
          exactSize: spec.exactSize,
          background: "transparent",
          thinkingLevel: spec.thinkingLevel,
          referenceDataUris: sourceUris,
        },
      });

      const rawSheet = await materializeImage(called.image.url, called.image.mimeType);
      const sheetRgba = await decodeRgba(rawSheet.bytes);
      const sheet = rawSheet.mimeType === "image/png" ? rawSheet : await ensurePng(rawSheet);
      const sheetPath = await deps.writeAsset(join(studioDir, "sheet.png"), sheet.bytes, writeCtx);
      const components = sliceAlphaComponents(sheetRgba, { threshold: 8, minPixels: 32 });
      const targetFrames = spec.frames;
      const spriteWarnings: string[] = [];
      if (components.length === 0 || components.length !== targetFrames) {
        spriteWarnings.push(`Detected ${components.length} frame(s) but requested ${targetFrames}; check sheet margins and alpha separation.`);
      }
      const padWidth = Math.max(2, String(Math.max(0, components.length - 1)).length);

      const layers: StudioLayerItem[] = [];
      for (let i = 0; i < components.length; i++) {
        const comp = components[i]!;
        const frameBytes = await encodePng(comp.image);
        const frameKey = `frame_${String(i).padStart(padWidth, "0")}`;
        const framePath = await deps.writeAsset(join(studioDir, "frames", `${frameKey}.png`), frameBytes, writeCtx);
        layers.push({
          id: frameKey,
          label: `Frame ${i + 1}`,
          path: framePath,
          mimeType: "image/png",
          dataUri: `data:image/png;base64,${frameBytes.toString("base64")}`,
          width: comp.width,
          height: comp.height,
        });
      }

      const atlas = buildSpriteAtlas(
        components,
        "sheet.png",
        { width: sheetRgba.width, height: sheetRgba.height },
        spec.fps,
        {
          animationName: slugToken(action, "default"),
          framePrefix: "frame",
        },
      );
      const atlasJson = JSON.stringify(atlas, null, 2);
      const atlasPath = await deps.writeAsset(
        join(studioDir, "atlas.json"),
        Buffer.from(`${atlasJson}\n`, "utf8"),
        writeCtx,
      );

      await deps.recordGallery?.({
        id,
        projectId,
        prompt: input.prompt,
        composedPrompt: spec.prompt,
        model: called.model,
        gateway: called.gateway,
        bytes: sheet.bytes,
        mimeType: sheet.mimeType,
        projectPath: sheetPath,
        width: sheetRgba.width,
        height: sheetRgba.height,
        mode: input.mode,
      });

      return studioRunOutputSchema.parse({
        ok: true,
        id,
        mode: input.mode,
        model: called.model,
        gateway: called.gateway,
        path: sheetPath,
        mimeType: sheet.mimeType,
        dataUri: sheet.dataUri,
        width: sheetRgba.width,
        height: sheetRgba.height,
        elapsedMs: Math.max(0, Date.now() - started),
        layers,
        atlasJson,
        atlasPath,
        ...(spriteWarnings.length > 0 ? { warnings: spriteWarnings } : {}),
      });
    }

    if (input.mode === "sprite-stack") {
      const spec = buildSpriteStackSpec({
        objectPrompt: input.prompt,
        sliceCount: input.sliceCount ?? 24,
        voxelSize: input.voxelSize ?? 64,
        thinkingLevel: input.thinkingLevel,
      });

      const called = await deps.callProvider({
        model: requestedModel,
        gateway: input.gateway,
        job: {
          prompt: spec.prompt,
          aspectRatio: "1:1",
          resolution: input.resolution ?? "2K",
          background: "transparent",
          thinkingLevel: spec.thinkingLevel,
          referenceDataUris: sourceUris,
        },
      });

      const rawOrtho = await materializeImage(called.image.url, called.image.mimeType);
      const ortho = await ensurePng(rawOrtho);
      const orthoPath = await deps.writeAsset(join(studioDir, "ortho.png"), ortho.bytes, writeCtx);

      let stackSlicesPath: string | undefined;
      let stackViewerPath: string | undefined;
      let stackSlicesDataUri: string | undefined;
      let stackNormalsDataUri: string | undefined;
      const warnings: string[] = [];
      if (deps.runSpriteStack) {
        const stackOutDir = join(studioDir, "stack");
        try {
          const stackResult = await deps.runSpriteStack({
            orthoPath,
            outDir: stackOutDir,
            slices: spec.sliceCount,
            size: spec.voxelSize,
            cwd: location.cwd,
            hostId: location.hostId,
          });
          stackSlicesPath = join(stackResult.outDir, "slices.png");
          stackViewerPath = join(stackResult.outDir, "viewer.html");
          try {
            const sliceBytes = await readFile(stackSlicesPath);
            stackSlicesDataUri = `data:image/png;base64,${sliceBytes.toString("base64")}`;
          } catch {
            // Host file may reside on a remote host; UI falls back to ortho preview + path copy.
          }
          try {
            const normalBytes = await readFile(join(stackResult.outDir, "normals.png"));
            stackNormalsDataUri = `data:image/png;base64,${normalBytes.toString("base64")}`;
          } catch {
            // Optional normals strip.
          }
        } catch (error) {
          const msg = `sprite_stack.py skipped (ortho.png saved cleanly; install Python pillow + numpy to carve 2.5D slices): ${formatUnknownError(error)}`;
          deps.warn?.(msg);
          warnings.push(msg);
        }
      } else {
        const msg = "sprite_stack.py skipped (no project host available; ortho.png saved cleanly).";
        deps.warn?.(msg);
        warnings.push(msg);
      }

      await deps.recordGallery?.({
        id,
        projectId,
        prompt: input.prompt,
        composedPrompt: spec.prompt,
        model: called.model,
        gateway: called.gateway,
        bytes: ortho.bytes,
        mimeType: ortho.mimeType,
        projectPath: orthoPath,
        width: ortho.width,
        height: ortho.height,
        mode: input.mode,
      });

      return studioRunOutputSchema.parse({
        ok: true,
        id,
        mode: input.mode,
        model: called.model,
        gateway: called.gateway,
        path: orthoPath,
        mimeType: ortho.mimeType,
        dataUri: ortho.dataUri,
        ...(ortho.width ? { width: ortho.width } : {}),
        ...(ortho.height ? { height: ortho.height } : {}),
        elapsedMs: Math.max(0, Date.now() - started),
        ...(stackSlicesPath ? { stackSlicesPath } : {}),
        ...(stackViewerPath ? { stackViewerPath } : {}),
        ...(stackSlicesDataUri ? { stackSlicesDataUri } : {}),
        ...(stackNormalsDataUri ? { stackNormalsDataUri } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
      });
    }

    // mode === "pbr-decals": empirically verified 2-wave pipeline (0.999 silhouette IoU)
    const requestedMaps: PbrWave2Map[] =
      input.pbrMaps && input.pbrMaps.length > 0 ? input.pbrMaps : ["normal", "depth", "roughness"];
    const spec = buildPbrDecalSpec({
      prompt: input.prompt,
      thinkingLevel: input.thinkingLevel,
      exactSize: input.exactSize,
      maps: requestedMaps,
    });

    // Wave 1: Albedo RGBA PNG
    const wave1 = await deps.callProvider({
      model: requestedModel,
      gateway: input.gateway,
      job: {
        prompt: spec.wave1.prompt,
        aspectRatio: input.aspectRatio ?? "1:1",
        resolution: input.resolution ?? (spec.wave1.exactSize ? undefined : "2K"),
        exactSize: spec.wave1.exactSize,
        background: "transparent",
        thinkingLevel: spec.wave1.thinkingLevel,
        referenceDataUris: sourceUris,
      },
    });
    const rawAlbedo = await materializeImage(wave1.image.url, wave1.image.mimeType);
    const albedoImg = await ensurePng(rawAlbedo);
    const albedoPath = await deps.writeAsset(join(studioDir, "albedo.png"), albedoImg.bytes, writeCtx);
    const albedoItem: StudioLayerItem = {
      id: "albedo",
      label: "Albedo",
      path: albedoPath,
      mimeType: albedoImg.mimeType,
      dataUri: albedoImg.dataUri,
      ...(albedoImg.width ? { width: albedoImg.width } : {}),
      ...(albedoImg.height ? { height: albedoImg.height } : {}),
    };

    // Free mask.png extracted directly from Albedo alpha channel
    const albedoRgba = await decodeRgba(albedoImg.bytes);
    const maskRgba = extractAlphaMask(albedoRgba);
    const maskBytes = await encodePng(maskRgba);
    const maskPath = await deps.writeAsset(join(studioDir, "mask.png"), maskBytes, writeCtx);
    const maskItem: StudioLayerItem = {
      id: "mask",
      label: "Mask (Alpha)",
      path: maskPath,
      mimeType: "image/png",
      dataUri: `data:image/png;base64,${maskBytes.toString("base64")}`,
      width: maskRgba.width,
      height: maskRgba.height,
    };

    // Wave 2: Parallel Normal / Depth / Roughness with Albedo as Image 1
    const wave2Jobs = requestedMaps
      .map((map) => ({ map, prompt: spec.wave2[map] }))
      .filter((entry): entry is { map: PbrWave2Map; prompt: string } => Boolean(entry.prompt));

    const wave2Settled = await Promise.all(
      wave2Jobs.map(async ({ map, prompt }) => {
        const res = await deps.callProvider({
          model: requestedModel,
          gateway: input.gateway,
          job: {
            prompt,
            aspectRatio: input.aspectRatio ?? "1:1",
            resolution: input.resolution ?? (spec.wave1.exactSize ? undefined : "2K"),
            exactSize: spec.wave1.exactSize,
            background: map === "normal" ? "transparent" : "opaque",
            thinkingLevel: spec.wave2.thinkingLevel,
            referenceDataUris: [albedoImg.dataUri],
          },
        });
        const rawMat = await materializeImage(res.image.url, res.image.mimeType);
        const mat = await ensurePng(rawMat);
        const mapPath = await deps.writeAsset(join(studioDir, `${map}.png`), mat.bytes, writeCtx);
        const label = map === "normal" ? "Normal (OpenGL Y+)" : map === "depth" ? "Depth / Height" : "Roughness";
        const item: StudioLayerItem = {
          id: map,
          label,
          path: mapPath,
          mimeType: mat.mimeType,
          dataUri: mat.dataUri,
          ...(mat.width ? { width: mat.width } : {}),
          ...(mat.height ? { height: mat.height } : {}),
        };
        return { map, item };
      }),
    );

    const pbrMaps: NonNullable<StudioRunOutput["pbrMaps"]> = {
      albedo: albedoItem,
      mask: maskItem,
    };
    const layers: StudioLayerItem[] = [albedoItem, maskItem];
    for (const { map, item } of wave2Settled) {
      pbrMaps[map] = item;
      layers.push(item);
    }

    await deps.recordGallery?.({
      id,
      projectId,
      prompt: input.prompt,
      composedPrompt: spec.wave1.prompt,
      model: wave1.model,
      gateway: wave1.gateway,
      bytes: albedoImg.bytes,
      mimeType: albedoImg.mimeType,
      projectPath: albedoPath,
      width: albedoRgba.width,
      height: albedoRgba.height,
      mode: input.mode,
    });

    return studioRunOutputSchema.parse({
      ok: true,
      id,
      mode: input.mode,
      model: wave1.model,
      gateway: wave1.gateway,
      path: albedoPath,
      mimeType: albedoImg.mimeType,
      dataUri: albedoImg.dataUri,
      width: albedoRgba.width,
      height: albedoRgba.height,
      elapsedMs: Math.max(0, Date.now() - started),
      layers,
      pbrMaps,
    });
  }

  async function studioUpscale(rawInput: StudioUpscaleInput): Promise<StudioUpscaleOutput> {
    const input = studioUpscaleInputSchema.parse(rawInput);
    const validation = validateUpscaleRequest({
      target: input.target,
      isPixelArt: input.isPixelArt,
    });
    if (!validation.ok) {
      throw new Error(`${validation.message} ${validation.recommendation}`);
    }

    const sourceDataUri =
      input.sourceDataUri?.trim() ||
      (input.sourceGenerationId
        ? await deps.resolveGenerationDataUri(input.sourceGenerationId, input.projectId)
        : "");
    if (!sourceDataUri) {
      throw new Error("Upscale requires sourceDataUri or sourceGenerationId.");
    }

    const id = randomUUID().slice(0, 8);
    const projectId = input.projectId ?? "unscoped";
    const location = await deps.resolveProjectDir(input.projectId, input.projectPath);
    const studioDir = join(location.baseDir, "image-studio", "studio", id);
    const writeCtx = { cwd: location.cwd, hostId: location.hostId };

    // Strictly route nano-banana-3-upscale to kie.ai (OpenLux Discounted-Banana-1 returns 503 on task: UPSCALE).
    // Only fall back to prompt-based restore when no kie.ai key is configured.
    const hasKie = await deps.hasKey("kie");
    const restorePrompt =
      "Upscale and restore Image 1 with crisp fine detail, clean edges, and sharp typography. Keep every shape, color, text character, and composition 100% identical to Image 1 without inventing new elements.";
    const called = hasKie
      ? await deps.callProvider({
          model: "nano-banana-3",
          gateway: "kie",
          job: {
            prompt: "",
            task: "upscale",
            resolution: validation.target,
            pollMs: validation.timeoutMs,
            referenceDataUris: [sourceDataUri],
          },
        })
      : await deps.callProvider({
          model: "nano-banana-3",
          job: {
            prompt: restorePrompt,
            resolution: validation.target,
            thinkingLevel: "medium",
            pollMs: validation.timeoutMs,
            referenceDataUris: [sourceDataUri],
          },
        });

    const out = await materializeImage(called.image.url, called.image.mimeType);
    const ext = extForMime(out.mimeType);
    const outPath = await deps.writeAsset(
      join(studioDir, `upscaled-${validation.target.toLowerCase()}.${ext}`),
      out.bytes,
      writeCtx,
    );

    await deps.recordGallery?.({
      id,
      projectId,
      prompt: `Upscale (${validation.target})`,
      composedPrompt: hasKie ? `Upscale (${validation.target})` : restorePrompt,
      model: called.model,
      gateway: called.gateway,
      bytes: out.bytes,
      mimeType: out.mimeType,
      projectPath: outPath,
      width: out.width,
      height: out.height,
      mode: "upscale",
    });

    return studioUpscaleOutputSchema.parse({
      ok: true,
      id,
      path: outPath,
      dataUri: out.dataUri,
      ...(out.width ? { width: out.width } : {}),
      ...(out.height ? { height: out.height } : {}),
    });
  }

  async function studioParallax(rawInput: StudioParallaxInput): Promise<StudioParallaxOutput> {
    const input = studioParallaxInputSchema.parse(rawInput);
    if (!deps.runParallaxVideo) {
      throw new Error("Parallax video renderer requires a project host with Python 3 and FFmpeg.");
    }
    const location = await deps.resolveProjectDir(input.projectId, input.projectPath);
    if (!location.hostId) {
      throw new Error("Parallax video renderer requires a project connected to a host with Python 3 and FFmpeg.");
    }
    const result = await deps.runParallaxVideo({
      layerPaths: input.layerPaths,
      outPath: input.outPath,
      motion: input.motion,
      duration: input.duration,
      fps: input.fps,
      cwd: location.cwd,
      hostId: location.hostId,
    });
    return studioParallaxOutputSchema.parse({
      ok: true,
      outPath: result.outPath,
    });
  }

  return {
    studioRun,
    studioUpscale,
    studioParallax,
  };
}

const MUSE_FALLBACK_STATUSES = new Set([400, 404, 405, 415, 422, 429]);
const THUMB_MAX_BYTES = 400 * 1024;

/** OpenLux muse-image errors that should fall back cleanly to fal.ai when a fal key exists. */
export function isMuseFallbackError(error: unknown): boolean {
  const status = Number((error as { status?: unknown } | null)?.status);
  if (Number.isFinite(status) && (status >= 500 || MUSE_FALLBACK_STATUSES.has(status))) return true;
  const text = formatUnknownError(error);
  return /\b(?:400|404|405|415|422|429|5\d\d)\b|timed out|timeout|ECONNRESET|fetch failed|upstream|network/i.test(text);
}

export type GenerationRenderInput = AssetGenerateRequest & {
  gateway?: string;
  profile?: string;
  refs?: string;
  refSlots?: SlotId[];
  refCap?: number;
  sheet?: boolean;
  seed?: number;
  pollMs?: number;
  thinkingLevel?: "minimal" | "medium" | "high";
  exactSize?: string;
  task?: ProviderJob["task"];
  maskDataUri?: string;
  numLayers?: number;
  segmentObjects?: string[];
  itemId?: string;
};

export type GenerationEngineDeps = {
  bb: BbPluginApi;
  rootDir: string;
  changedEvent: string;
  providerLimiter: Limiter;
  galleryStore: ReturnType<typeof createGalleryStore<Generation>>;
  readSettings: () => Promise<StudioSettings>;
  resolvedKeys: () => Promise<{ openlux: string | null; fal: string | null; kie: string | null }>;
  readProfileList: () => Promise<PersonProfile[]>;
  refDataUris: (
    profile: PersonProfile,
    slots: SlotId[],
  ) => Promise<{ slots: SlotId[]; uris: string[]; missing: SlotId[] }>;
  rememberChoice: (work: (last: LastChoice | null) => LastChoice | null) => Promise<void>;
  writePending: (id: string, entry: { kind: "generation"; record: Generation }) => Promise<void>;
  clearPending: (id: string) => Promise<void>;
  makeSavedAfterReload: (record: Generation, cause: unknown) => Error;
  exportGui: (
    input: AssetGenerateRequest,
    gui: NonNullable<AssetGenerateRequest["gui"]>,
    original: Buffer,
    id: string,
    projectId: string,
  ) => Promise<GuiExport>;
  addGuiGeneration: (styleId: string, record: Generation) => Promise<void>;
  trackJob: <T>(job: () => Promise<T>) => Promise<T>;
  warn: (message: string) => void;
};

export function createGenerationEngine(deps: GenerationEngineDeps) {
  const { bb, rootDir, changedEvent, providerLimiter, galleryStore, warn } = deps;

  const generationPath = (projectId: string, filename: string): string =>
    join(rootDir, "generations", projectId, filename);

  async function withDimensions(item: Generation): Promise<Generation> {
    if (item.width && item.height) return item;
    const webpName = item.filename.endsWith(".webp") ? item.filename : `${item.id}.webp`;
    for (const path of [
      generationPath(item.projectId, `${item.id}.thumb.webp`),
      generationPath(item.projectId, webpName),
      generationPath(item.projectId, item.filename),
    ]) {
      try {
        const size = await imageSize(await readFile(path));
        if (size) return { ...item, ...size };
      } catch {
        continue;
      }
    }
    return item;
  }

  function persistDimensions(projectId: string): Promise<void> {
    return galleryStore.withLock(async () => {
      const raw = await bb.storage.kv.get<unknown>(generationsKey(projectId));
      if (!Array.isArray(raw)) return;
      let changed = false;
      const next: unknown[] = [];
      for (const item of raw) {
        const parsed = generationSchema.safeParse(item);
        if (!parsed.success || (parsed.data.width && parsed.data.height)) {
          next.push(item);
          continue;
        }
        const sized = await withDimensions(parsed.data);
        if (sized.width && sized.height) changed = true;
        next.push(sized);
      }
      if (changed) await bb.storage.kv.set(generationsKey(projectId), fitGallery(next));
    });
  }

  async function readGenerations(projectId: string): Promise<Generation[]> {
    const raw = await bb.storage.kv.get<unknown>(generationsKey(projectId));
    if (!Array.isArray(raw)) return [];
    let dirty = false;
    const items: Generation[] = [];
    for (const item of raw) {
      const parsed = generationSchema.safeParse(item);
      if (!parsed.success) continue;
      const next = await withDimensions(parsed.data);
      if (next.width !== parsed.data.width || next.height !== parsed.data.height) dirty = true;
      items.push(next);
    }
    if (dirty) void persistDimensions(projectId).catch(() => undefined);
    return items;
  }

  async function readStudioGallery(seedProjectId?: string | null): Promise<Generation[]> {
    const studio = await readGenerations(STUDIO_GALLERY);
    if (studio.length > 0) return studio;
    const seeds = seedProjectId ? [seedProjectId, "unscoped"] : ["unscoped"];
    const collected: Generation[] = [];
    const seen = new Set<string>();
    for (const id of seeds) {
      for (const item of await readGenerations(id)) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        collected.push(item);
      }
    }
    if (collected.length === 0) return [];
    await galleryStore.withLock(async () => {
      const again = await bb.storage.kv.get<unknown>(generationsKey(STUDIO_GALLERY));
      if (!Array.isArray(again) || again.length === 0) {
        await bb.storage.kv.set(generationsKey(STUDIO_GALLERY), fitGallery(collected));
      }
    });
    return collected;
  }

  async function cachedWebp(
    cachePath: string,
    sourcePath: string,
    options: { maxEdge: number; quality: number },
    maxBytes = Number.POSITIVE_INFINITY,
  ): Promise<Buffer> {
    try {
      const bytes = await readFile(cachePath);
      if (sniffImageMime(bytes) === "image/webp" && bytes.length <= maxBytes) return bytes;
    } catch {
      // not cached yet
    }
    const source = await readFile(sourcePath);
    const webp = await encodeWebp(source, options);
    if (webp !== source) await writeFile(cachePath, webp);
    return webp;
  }

  const cachedThumb = (cachePath: string, sourcePath: string): Promise<Buffer> =>
    cachedWebp(cachePath, sourcePath, WEBP_THUMB, THUMB_MAX_BYTES);

  async function previewGeneration(
    item: Generation,
    variant: "thumb" | "full" | "original",
  ): Promise<{ mimeType: string; base64: string }> {
    const thumbPath = generationPath(item.projectId, `${item.id}.thumb.webp`);
    const webpName = item.filename.endsWith(".webp") ? item.filename : `${item.id}.webp`;
    const webpPath = generationPath(item.projectId, webpName);
    const sourcePath = generationPath(item.projectId, item.filename);

    if (variant === "original") {
      const raw = await readFile(sourcePath);
      return { mimeType: sniffImageMime(raw), base64: raw.toString("base64") };
    }
    if (variant === "thumb") {
      const thumb = await cachedThumb(thumbPath, sourcePath);
      return { mimeType: sniffImageMime(thumb), base64: thumb.toString("base64") };
    }
    const fullPath = webpPath === sourcePath ? generationPath(item.projectId, `${item.id}.full.webp`) : webpPath;
    const webp = await cachedWebp(fullPath, sourcePath, WEBP_FULL);
    return { mimeType: sniffImageMime(webp), base64: webp.toString("base64") };
  }

  async function sourceDataUris(
    images: string[],
    projectId: string | null,
    cwd?: string,
    hostId?: string,
  ): Promise<string[]> {
    const gallery = [
      ...(await readStudioGallery(projectId)),
      ...(projectId ? await readGenerations(projectId) : []),
    ];
    const uris: string[] = [];
    for (const image of images) {
      const ref = image.trim();
      let bytes: Buffer;
      const item = gallery.find((entry) => entry.id === ref);
      if (item) {
        bytes = await readFile(generationPath(item.projectId, item.filename));
      } else if (/^https?:\/\//i.test(ref)) {
        try {
          bytes = await safeFetchImageBytes(ref);
        } catch (error) {
          throw new Error(`Could not download the source image ${ref} (${formatUnknownError(error)})`);
        }
      } else {
        const path = isHostPathAbsolute(ref) || !cwd ? ref : hostPath(cwd, ref);
        try {
          const file = await bb.sdk.files.read({ path, hostId });
          bytes = Buffer.from(file.content, file.contentEncoding === "base64" ? "base64" : "utf8");
        } catch (error) {
          throw new Error(`Could not read the source image ${path}: ${formatUnknownError(error)}`);
        }
      }
      uris.push(`data:${sniffImageMime(bytes)};base64,${bytes.toString("base64")}`);
    }
    return uris;
  }

  async function downloadImageBytes(url: string): Promise<Buffer> {
    const dataMatch = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(url.trim());
    if (dataMatch) return Buffer.from(dataMatch[2]!.replace(/\s+/g, ""), "base64");
    return safeFetchImageBytes(url);
  }

  async function dispatchProvider(input: {
    model: ModelId;
    gateway: GatewayId;
    job: ProviderJob;
    keys: { openlux: string | null; fal: string | null; kie: string | null };
  }): Promise<{ image: GeneratedImage; gateway: GatewayId }> {
    const { model, gateway, job, keys } = input;
    const fal = FAL_ENDPOINTS[model];
    const kie = KIE_MODELS[model];
    const openluxModel = OPENLUX_MODELS[model];
    const hasRefs = job.referenceDataUris.length > 0;

    return providerLimiter.run(async () => {
      if (gateway === "openlux") {
        if (model === "muse-image") {
          try {
            const image = await openluxMuseGenerate(keys.openlux!, job);
            return { image, gateway: "openlux" as const };
          } catch (error) {
            if (keys.fal && fal && isMuseFallbackError(error)) {
              warn(`OpenLux muse-image failed (${formatUnknownError(error)}); falling back to fal.ai`);
              const image = await withFalRetry(() =>
                falGenerate(keys.fal!, hasRefs ? fal.edit : fal.generate, job),
              );
              return { image, gateway: "fal" as const };
            }
            throw error;
          }
        }
        const image = await openluxGenerate(keys.openlux!, openluxModel!, job);
        return { image, gateway: "openlux" as const };
      }
      if (gateway === "kie") {
        const image = await kieGenerate(keys.kie!, hasRefs ? kie!.edit : kie!.generate, {
          ...job,
          kieRefField: kie!.refField,
        });
        return { image, gateway: "kie" as const };
      }
      const image = await withFalRetry(() => falGenerate(keys.fal!, hasRefs ? fal!.edit : fal!.generate, job));
      return { image, gateway: "fal" as const };
    });
  }

  async function renderImage(input: GenerationRenderInput) {
    const settings = await deps.readSettings();
    const keys = await deps.resolvedKeys();
    const route = resolveRoute({
      requestedModel: input.model,
      requestedGateway: input.gateway,
      enabled: enabledFromSettings(settings),
      defaultGateway: settings.defaultGateway,
      hasOpenluxKey: Boolean(keys.openlux),
      hasFalKey: Boolean(keys.fal),
      hasKieKey: Boolean(keys.kie),
    });
    if (!route.ok) throw new Error(route.error);

    const profiles = await deps.readProfileList();
    const profile = input.profile ? findProfile(profiles, input.profile) : null;
    if (input.profile && !profile) throw new Error(`No person profile named "${input.profile}".`);

    const sources = await sourceDataUris(input.images ?? [], input.projectId, input.cwd, input.hostId);

    let refsUsed: SlotId[] = [];
    let refsDropped: SlotId[] = [];
    let refUris: string[] = [];
    if (profile) {
      const parsed = input.refSlots
        ? ({ ok: true, mode: { kind: "list", slots: input.refSlots } } as const)
        : parseRefsOption(input.refs);
      if (!parsed.ok) throw new Error(parsed.error);
      const limit = refLimit(route.model, route.gateway);
      const budget =
        Math.min(limit, input.refCap ?? (route.model === "qwen-image-2.1" ? QWEN_GENERATE_CAP : limit)) - sources.length;
      const picked = selectRefs({
        prompt: input.prompt,
        filled: filledSlots(profile),
        mode: parsed.mode,
        budget,
        model: route.model,
      });
      if (picked.rejected.length > 0) {
        throw new Error(
          `${picked.rejected.join(", ")} can only be sent to qwen-image-2.1 or wan-2.7 (bare-skin references). Pick one of them or remove ${picked.rejected.length > 1 ? "them" : "it"} from refs.`,
        );
      }
      if (picked.used.length === 0 && picked.dropped.length > 0 && budget < 1) {
        throw new Error(
          `${route.model} takes at most ${limit} images and ${sources.length} source image${sources.length === 1 ? "" : "s"} leave no room for ${profile.name}'s reference photos. Pass fewer images or pick another model.`,
        );
      }
      if (!modelAllowsNude(route.model) && picked.used.some(isNudeSlot)) {
        throw new Error(`Bare-skin references are for Qwen and Wan only; refusing to attach them to ${route.model}.`);
      }
      const loaded = await deps.refDataUris(profile, picked.used);
      refsUsed = loaded.slots;
      refsDropped = sortSlots([...picked.dropped, ...loaded.missing]);
      refUris = loaded.uris;
    }

    const composedPrompt = input.rawPrompt
      ? input.prompt
      : composePrompt({
          userPrompt: input.prompt,
          model: route.model,
          sourceCount: sources.length,
          profile: profile
            ? {
                name: profile.name,
                heightCm: profile.heightCm,
                refs: refsUsed,
                withNumbers: !(input.sheet && route.model === "qwen-image-2.1"),
              }
            : undefined,
        });

    const job: ProviderJob = {
      prompt: composedPrompt,
      aspectRatio: input.aspectRatio,
      resolution: input.exactSize ? undefined : (input.resolution ?? defaultResolution(route.model)),
      referenceDataUris: [...(input.leadUris ?? []), ...sources, ...refUris],
      seed: input.seed,
      pollMs: input.pollMs,
      background: input.background,
      thinkingLevel: route.model === MODEL_NB3 ? (input.thinkingLevel ?? settings.thinkingLevel) : input.thinkingLevel,
      exactSize: input.exactSize,
      task: input.task,
      maskDataUri: input.maskDataUri,
      numLayers: input.numLayers,
      segmentObjects: input.segmentObjects,
    };

    const dispatched = await dispatchProvider({ model: route.model, gateway: route.gateway, job, keys });
    const original = await downloadImageBytes(dispatched.image.url);
    const display = await encodeWebp(original, WEBP_FULL);
    const thumb = await encodeWebp(display, WEBP_THUMB);
    const size = (await imageSize(display)) ?? (await imageSize(original));
    return {
      original,
      display,
      thumb,
      size,
      composedPrompt,
      model: route.model,
      gateway: dispatched.gateway,
      profile,
      refsUsed,
      refsDropped,
      seed: dispatched.image.seed,
      settings,
    };
  }

  async function generateAndStore(input: GenerationRenderInput): Promise<Generation> {
    const rendered = await renderImage(input);
    const { original, display, thumb, size, settings } = rendered;
    const id = randomUUID().slice(0, 8);
    const keepPngOriginal = input.background === "transparent" && sniffImageMime(original) === "image/png";
    const displayMime = sniffImageMime(display);
    const displayExt = displayMime === "image/png" ? "png" : displayMime === "image/jpeg" ? "jpg" : "webp";
    const filename = keepPngOriginal ? `${id}.png` : `${id}.${displayExt}`;
    const projectId = input.projectId ?? "unscoped";

    await mkdir(join(rootDir, "generations", projectId), { recursive: true });
    if (keepPngOriginal) {
      await atomicWrite(generationPath(projectId, filename), original);
      await atomicWrite(generationPath(projectId, `${id}.${displayExt}`), display);
    } else {
      await atomicWrite(generationPath(projectId, filename), display);
    }
    await atomicWrite(generationPath(projectId, `${id}.thumb.webp`), thumb);

    let projectPath: string | null = null;
    let guiOut: GuiExport | null = null;
    if (input.gui) {
      guiOut = await deps.exportGui(input, input.gui, original, id, projectId);
      projectPath = guiOut.mainPath;
    } else if (input.cwd) {
      const dest = join(input.cwd, "image-studio", filename);
      const copyBytes = keepPngOriginal ? original : display;
      try {
        await bb.sdk.files.write({
          path: dest,
          rootPath: input.cwd,
          content: copyBytes.toString("base64"),
          contentEncoding: "base64",
          createParents: true,
          hostId: input.hostId,
        });
        projectPath = dest;
      } catch (error) {
        warn(`project copy skipped: ${formatUnknownError(error)}`);
      }
    }

    const record: Generation = {
      id,
      projectId,
      createdAt: new Date().toISOString(),
      prompt: input.recordPrompt ?? input.prompt,
      composedPrompt: rendered.composedPrompt,
      model: rendered.model,
      gateway: rendered.gateway,
      profileId: rendered.profile?.id ?? null,
      profileName: rendered.profile?.name ?? null,
      filename,
      mimeType: sniffImageMime(keepPngOriginal ? original : display),
      projectPath,
      width: size?.width,
      height: size?.height,
      ...(rendered.seed !== undefined ? { seed: rendered.seed } : {}),
      ...(rendered.profile ? { refsUsed: rendered.refsUsed } : {}),
      ...(rendered.refsDropped.length > 0 ? { refsDropped: rendered.refsDropped } : {}),
      ...(input.gui
        ? {
            guiStyleId: input.gui.styleId,
            ...(input.gui.section === "web" ? {} : { guiMode: input.gui.mode as GuiMode | CharacterMode | RobloxMode }),
            guiLabel: input.gui.label,
            guiRun: input.gui.run,
            guiDir: guiOut?.dir ?? null,
            ...(guiOut?.parts !== undefined ? { guiParts: guiOut.parts } : {}),
            ...(guiOut && guiOut.missing.length > 0 ? { guiMissing: guiOut.missing } : {}),
            ...(input.gui.character ? { guiCharacter: input.gui.character } : {}),
            ...(guiOut?.files?.length ? { guiFiles: guiOut.files } : {}),
          }
        : {}),
      ...(input.itemId ? { itemId: input.itemId } : {}),
    };

    try {
      await deps.writePending(id, { kind: "generation", record });
      await galleryStore.add(projectId, record);
      if (input.gui?.styleId) await deps.addGuiGeneration(input.gui.styleId, record);
      bb.realtime.publish(changedEvent, { kind: "generations", projectId });
      await deps.clearPending(id);
    } catch (error) {
      if (isStaleHandleError(error)) throw deps.makeSavedAfterReload(record, error);
      throw error;
    }

    try {
      await deps.rememberChoice((last) => {
        const remembered = parseLastChoice({
          model: record.model,
          gateway: record.gateway,
          aspectRatio: input.aspectRatio,
          resolution: input.resolution,
        });
        return (
          remembered ??
          resolvePickerSelection({
            enabled: enabledFromSettings(settings),
            defaultGateway: settings.defaultGateway,
            last,
            suggestedModel: record.model,
            suggestedGateway: record.gateway,
            suggestedAspect: input.aspectRatio,
            suggestedResolution: input.resolution,
          })
        );
      });
    } catch (error) {
      warn(`last choice not saved: ${formatUnknownError(error)}`);
    }
    return record;
  }

  const runGenerate = (input: GenerationRenderInput): Promise<Generation> =>
    deps.trackJob(() => generateAndStore(input));

  async function recordStudioGallery(entry: StudioGalleryRecord): Promise<void> {
    const projectId = entry.projectId || "unscoped";
    const ext =
      entry.mimeType === "image/jpeg"
        ? "jpg"
        : entry.mimeType === "image/webp"
          ? "webp"
          : entry.mimeType === "image/svg+xml"
            ? "svg"
            : "png";
    const filename = `${entry.id}.${ext}`;
    await mkdir(join(rootDir, "generations", projectId), { recursive: true });
    await atomicWrite(generationPath(projectId, filename), entry.bytes);
    if (entry.mimeType !== "image/svg+xml") {
      const display = await encodeWebp(entry.bytes, WEBP_FULL);
      const thumb = await encodeWebp(display, WEBP_THUMB);
      if (ext !== "webp") await atomicWrite(generationPath(projectId, `${entry.id}.webp`), display);
      await atomicWrite(generationPath(projectId, `${entry.id}.thumb.webp`), thumb);
    }
    const dims =
      entry.width && entry.height
        ? { width: entry.width, height: entry.height }
        : entry.mimeType === "image/svg+xml"
          ? null
          : await imageSize(entry.bytes).catch(() => null);
    const record: Generation = {
      id: entry.id,
      projectId,
      createdAt: new Date().toISOString(),
      prompt: entry.prompt,
      composedPrompt: entry.composedPrompt,
      model: entry.model,
      gateway: entry.gateway,
      profileId: null,
      profileName: null,
      filename,
      mimeType: entry.mimeType,
      projectPath: entry.projectPath,
      width: dims?.width,
      height: dims?.height,
      guiLabel: "studio",
    };
    await galleryStore.add(projectId, record);
    bb.realtime.publish(changedEvent, { kind: "generations", projectId });
  }

  return {
    generationPath,
    readGenerations,
    readStudioGallery,
    cachedThumb,
    previewGeneration,
    sourceDataUris,
    dispatchProvider,
    renderImage,
    runGenerate,
    recordStudioGallery,
  };
}

const ENV_CATALOG_PLUGIN_ID = "env-catalog";
const SETTINGS_KEY = "settings";
const LAST_GENERATE_KEY = "last-generate";
const LAST_GENERATE_RES_2K = "last-generate-res-default-2k";
const DEFAULT_GATEWAY_KIE = "default-gateway-kie";
const ENABLE_QWEN_21 = "enable-qwen-21";

const secretFileSchema = z.object({
  openluxApiKey: z.string().default(""),
  falApiKey: z.string().default(""),
  kieApiKey: z.string().default(""),
});

export function createSettingsVault(deps: {
  bb: BbPluginApi;
  rootDir: string;
  changedEvent: string;
  providerLimiter: Limiter;
  warn: (message: string) => void;
}) {
  const { bb, rootDir, changedEvent, providerLimiter, warn } = deps;
  const secretsFile = join(rootDir, "secrets.json");
  const lastChoiceLock = new Mutex();
  const secretLock = new Mutex();

  async function writeSettings(next: StudioSettings): Promise<void> {
    await bb.storage.kv.set(SETTINGS_KEY, next);
    bb.realtime.publish(changedEvent, { kind: "settings" });
  }

  let migrations: Promise<void> | null = null;
  function migrationsReady(): Promise<void> {
    migrations ??= (async () => {
      if ((await bb.storage.kv.get<boolean>(DEFAULT_GATEWAY_KIE)) !== true) {
        await bb.storage.kv.set(DEFAULT_GATEWAY_KIE, true);
        const raw = await bb.storage.kv.get<unknown>(SETTINGS_KEY);
        if (raw && typeof raw === "object" && (raw as Record<string, unknown>).defaultGateway === "fal") {
          await writeSettings({ ...mergeSettings(raw), defaultGateway: "kie" });
        }
        const last = parseLastChoice(await bb.storage.kv.get<unknown>(LAST_GENERATE_KEY));
        if (last && !modelFalOnly(last.model) && last.gateway === "fal") {
          await bb.storage.kv.set(LAST_GENERATE_KEY, { ...last, gateway: "kie" });
        }
      }
      if ((await bb.storage.kv.get<boolean>(ENABLE_QWEN_21)) !== true) {
        await bb.storage.kv.set(ENABLE_QWEN_21, true);
        const settings = mergeSettings(await bb.storage.kv.get<unknown>(SETTINGS_KEY));
        if (settings.qwenImage21 !== true) await writeSettings({ ...settings, qwenImage21: true });
      }
    })().catch((error) => {
      migrations = null;
      throw error;
    });
    return migrations;
  }

  async function readSettings(): Promise<StudioSettings> {
    await migrationsReady();
    const settings = mergeSettings(await bb.storage.kv.get<unknown>(SETTINGS_KEY));
    providerLimiter.setLimit(settings.concurrency);
    return settings;
  }

  async function readSecrets(): Promise<{ openluxApiKey: string; falApiKey: string; kieApiKey: string }> {
    try {
      const parsed = secretFileSchema.parse(JSON.parse(await readFile(secretsFile, "utf8")));
      return { openluxApiKey: parsed.openluxApiKey, falApiKey: parsed.falApiKey, kieApiKey: parsed.kieApiKey };
    } catch {
      return { openluxApiKey: "", falApiKey: "", kieApiKey: "" };
    }
  }

  async function setSecret(
    input: { provider: "openlux" | "fal" | "kie"; value: string } | { slot: "openluxApiKey" | "falApiKey" | "kieApiKey"; value: string },
  ): Promise<{ saved: true }> {
    return secretLock.run(async () => {
      const current = await readSecrets();
      const slot =
        "slot" in input
          ? input.slot
          : input.provider === "openlux"
            ? "openluxApiKey"
            : input.provider === "fal"
              ? "falApiKey"
              : "kieApiKey";
      current[slot] = input.value.trim();
      await mkdir(rootDir, { recursive: true });
      await atomicWrite(secretsFile, Buffer.from(JSON.stringify(current), "utf8"));
      await chmod(secretsFile, 0o600);
      bb.realtime.publish(changedEvent, { kind: "secrets" });
      return { saved: true };
    });
  }

  async function catalogKeys(): Promise<{ available: boolean; names: string[] }> {
    try {
      const record = await bb.sdk.plugins.callRpc({
        pluginId: ENV_CATALOG_PLUGIN_ID,
        method: "env_list",
        input: { kind: "secret" },
        outputSchema: z.object({ variables: z.array(z.object({ name: z.string() })) }),
      });
      return { available: true, names: record.variables.map((item) => item.name) };
    } catch {
      return { available: false, names: [] };
    }
  }

  async function resolvedKeys(): Promise<{ openlux: string | null; fal: string | null; kie: string | null }> {
    const [settings, stored] = await Promise.all([readSettings(), readSecrets()]);
    const fetchCatalog = async (name: string, label: string): Promise<string | null> => {
      if (!name) return null;
      try {
        const res = await bb.sdk.plugins.callRpc({
          pluginId: ENV_CATALOG_PLUGIN_ID,
          method: "env_get_value",
          input: { name },
          outputSchema: z.object({ value: z.string() }),
        });
        return res.value;
      } catch (error) {
        warn(`${label} catalog key: ${formatUnknownError(error)}`);
        return null;
      }
    };
    const [openluxCatalog, falCatalog, kieCatalog] = await Promise.all([
      fetchCatalog(settings.openluxKeyCatalog, "openlux"),
      fetchCatalog(settings.falKeyCatalog, "fal"),
      fetchCatalog(settings.kieKeyCatalog, "kie"),
    ]);
    return {
      openlux: pickSecret(stored.openluxApiKey, openluxCatalog),
      fal: pickSecret(stored.falApiKey, falCatalog),
      kie: pickSecret(stored.kieApiKey, kieCatalog),
    };
  }

  async function readLastUnlocked(): Promise<LastChoice | null> {
    await migrationsReady();
    const last = parseLastChoice(await bb.storage.kv.get<unknown>(LAST_GENERATE_KEY));
    if ((await bb.storage.kv.get<boolean>(LAST_GENERATE_RES_2K)) === true) return last;
    await bb.storage.kv.set(LAST_GENERATE_RES_2K, true);
    if (last?.resolution === "1K") {
      const next = { ...last, resolution: "2K" as const };
      await bb.storage.kv.set(LAST_GENERATE_KEY, next);
      return next;
    }
    return last;
  }

  const readLastGenerate = (): Promise<LastChoice | null> => lastChoiceLock.run(readLastUnlocked);
  const rememberChoice = (work: (last: LastChoice | null) => LastChoice | null): Promise<void> =>
    lastChoiceLock.run(async () => {
      const next = work(await readLastUnlocked());
      if (next) await bb.storage.kv.set(LAST_GENERATE_KEY, next);
    });

  return {
    readSettings,
    writeSettings,
    readSecrets,
    setSecret,
    catalogKeys,
    resolvedKeys,
    readLastGenerate,
    rememberChoice,
  };
}
