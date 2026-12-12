import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent, PointerEvent as ReactPointerEvent } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../../../../server";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { t } from "../../../../i18n";
import type { I18nKey, Locale } from "../../../../i18n";
import { fileToBase64 } from "../../../../lib/files";
import { rpcApi } from "../../../rpc-api";
import {
  computeSpriteGridDimensions,
  parseExactSize,
  type PbrWave2Map,
  type SpriteAtlas,
  type SpriteLayout,
  type SpriteViewpoint,
  type StudioLayerItem,
  type StudioMode,
  type StudioRunInput,
  type StudioRunOutput,
  type ThinkingLevel,
} from "../index";

export type StudioInitialImage = {
  id?: string;
  dataUri: string;
  prompt?: string;
  projectPath?: string | null;
};

type BackdropMode = "studio" | "checker" | "dark";
type PbrMapKey = "albedo" | "mask" | "normal" | "depth" | "roughness";

type ChatTurn = {
  id: string;
  prompt: string;
  result: StudioRunOutput;
  hadMask: boolean;
};

type SpriteRunRecord = {
  result: StudioRunOutput;
  pngFilename: string;
  atlasFilename: string;
  frames: number;
  layout: SpriteLayout;
};

const SPRITE_ACTIONS = ["walk", "jump", "run", "idle", "attack"] as const;
const SPRITE_ACTION_LABEL: Record<(typeof SPRITE_ACTIONS)[number], I18nKey> = {
  walk: "studioSpriteActionWalk",
  jump: "studioSpriteActionJump",
  run: "studioSpriteActionRun",
  idle: "studioSpriteActionIdle",
  attack: "studioSpriteActionAttack",
};
const SPRITE_FRAME_COUNTS = [4, 6, 8] as const;
const STACK_SLICE_COUNTS = [16, 24, 32] as const;
const STUDIO_QUICK_ASPECTS = ["auto", "1:1", "16:9", "9:16", "4:5", "3:4", "4:3"] as const;
const STUDIO_EXTRA_ASPECTS = ["5:4", "3:2", "2:3", "21:9", "4:1", "1:4", "8:1", "1:8"] as const;
const STUDIO_RESOLUTIONS = ["1K", "2K", "4K", "8K"] as const;
type StudioResolution = (typeof STUDIO_RESOLUTIONS)[number];
const BRUSH_SIZES = [
  { id: "sm", label: "S", px: 20 },
  { id: "md", label: "M", px: 44 },
  { id: "lg", label: "L", px: 88 },
] as const;

const TEXTAREA_CLASS =
  "min-h-[4.25rem] w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
const SELECT_CLASS = "h-8 rounded-md border border-input bg-background px-2 text-xs";

const CHECKER_STYLE = {
  backgroundImage:
    "linear-gradient(45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(-45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(148,163,184,0.22) 75%), linear-gradient(-45deg, transparent 75%, rgba(148,163,184,0.22) 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
};

function backdropClassAndStyle(mode: BackdropMode): { className: string; style?: Record<string, string> } {
  if (mode === "checker") return { className: "bg-muted/30", style: CHECKER_STYLE };
  if (mode === "dark") return { className: "bg-zinc-950" };
  return { className: "bg-gradient-to-b from-muted/40 to-muted/80" };
}

function triggerDownload(href: string, filename: string): void {
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function downloadTextFile(content: string, mimeType: string, filename: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  triggerDownload(url, filename);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function deriveSiblingPath(path: string, filename: string): string {
  const normalized = path.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  if (idx < 0) return filename;
  return `${normalized.slice(0, idx)}/${filename}`;
}

function extFromMimeType(mimeType?: string): string {
  const normalized = (mimeType ?? "").toLowerCase().split(";")[0]?.trim();
  if (normalized === "image/jpeg" || normalized === "image/jpg") return "jpg";
  if (normalized === "image/webp") return "webp";
  if (normalized === "image/svg+xml") return "svg";
  return "png";
}

function mimeFromDataUri(dataUri?: string | null): string | undefined {
  if (!dataUri) return undefined;
  const match = /^data:([^;,]+)/i.exec(dataUri);
  return match?.[1];
}

function patchAtlasImageFilename(rawAtlasJson: string, imageFilename: string): string {
  try {
    const parsed = JSON.parse(rawAtlasJson) as Record<string, unknown>;
    if (parsed && typeof parsed === "object") {
      const meta =
        parsed.meta && typeof parsed.meta === "object"
          ? { ...(parsed.meta as Record<string, unknown>), image: imageFilename }
          : { image: imageFilename };
      return JSON.stringify({ ...parsed, meta }, null, 2);
    }
  } catch {
    return rawAtlasJson;
  }
  return rawAtlasJson;
}

function parseAtlasSafe(raw?: string): SpriteAtlas | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SpriteAtlas;
    if (parsed && typeof parsed === "object" && parsed.frames && typeof parsed.frames === "object") {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

function SpritePreviewCanvas({
  dataUri,
  atlasJson,
  frames,
  layout,
  fps,
  playing,
}: {
  dataUri: string;
  atlasJson?: string;
  frames: number;
  layout: SpriteLayout;
  fps: number;
  playing: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [frameIndex, setFrameIndex] = useState(0);
  const [imageEl, setImageEl] = useState<HTMLImageElement | null>(null);

  const atlasRects = useMemo(() => {
    const parsed = parseAtlasSafe(atlasJson);
    if (!parsed) return null;
    const entries = Object.values(parsed.frames);
    if (entries.length === 0) return null;
    return entries.map((entry) => entry.frame);
  }, [atlasJson]);

  const totalFrames = atlasRects?.length ?? Math.max(1, frames);
  const safeIndex = totalFrames > 0 ? frameIndex % totalFrames : 0;

  useEffect(() => {
    setFrameIndex(0);
  }, [totalFrames]);

  useEffect(() => {
    setFrameIndex(0);
    const img = new Image();
    img.onload = () => setImageEl(img);
    img.src = dataUri;
    return () => {
      img.onload = null;
    };
  }, [dataUri]);

  useEffect(() => {
    if (!playing || totalFrames <= 1) return;
    const intervalMs = Math.max(30, Math.round(1000 / Math.max(1, fps)));
    const timer = window.setInterval(() => {
      setFrameIndex((current) => (current + 1) % totalFrames);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [playing, fps, totalFrames]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !imageEl) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let sx = 0;
    let sy = 0;
    let sw = imageEl.naturalWidth;
    let sh = imageEl.naturalHeight;

    if (atlasRects && atlasRects[safeIndex]) {
      const rect = atlasRects[safeIndex]!;
      sx = rect.x;
      sy = rect.y;
      sw = rect.w;
      sh = rect.h;
    } else if (layout === "row") {
      sw = Math.max(1, Math.floor(imageEl.naturalWidth / totalFrames));
      sx = sw * safeIndex;
    } else {
      const { rows, cols } = computeSpriteGridDimensions(totalFrames);
      sw = Math.max(1, Math.floor(imageEl.naturalWidth / cols));
      sh = Math.max(1, Math.floor(imageEl.naturalHeight / rows));
      sx = (safeIndex % cols) * sw;
      sy = Math.floor(safeIndex / cols) * sh;
    }

    canvas.width = 192;
    canvas.height = 192;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = false;
    const scale = Math.min(canvas.width / sw, canvas.height / sh);
    const dw = Math.max(1, Math.round(sw * scale));
    const dh = Math.max(1, Math.round(sh * scale));
    const dx = Math.round((canvas.width - dw) / 2);
    const dy = Math.round((canvas.height - dh) / 2);
    ctx.drawImage(imageEl, sx, sy, sw, sh, dx, dy, dw, dh);
  }, [imageEl, atlasRects, safeIndex, layout, totalFrames]);

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div
        className="flex size-48 items-center justify-center overflow-hidden rounded-lg border border-border"
        style={CHECKER_STYLE}
      >
        <canvas ref={canvasRef} className="size-48" />
      </div>
      <span className="text-[11px] tabular-nums text-muted-foreground">
        {safeIndex + 1} / {totalFrames}
      </span>
    </div>
  );
}

export function StudioPanel({
  projectId,
  projectPath = null,
  locale,
  defaultThinkingLevel = "medium",
  defaultGateway = "openlux",
  initialImage = null,
  onClearInitialImage,
  onError,
  onChanged,
}: {
  projectId: string | null;
  projectPath?: string | null;
  locale: Locale;
  defaultThinkingLevel?: ThinkingLevel;
  defaultGateway?: "openlux" | "kie" | "fal";
  initialImage?: StudioInitialImage | null;
  onClearInitialImage?: () => void;
  onError: (cause: unknown) => void;
  onChanged: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const api = useMemo(() => rpcApi(rpc), [rpc]);

  const [mode, setMode] = useState<StudioMode>("chat-layers");
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // ---- Chat & Layers state ----
  const [backdrop, setBackdrop] = useState<BackdropMode>("checker");
  const [chatPrompt, setChatPrompt] = useState("");
  const [transparent, setTransparent] = useState(true);
  const [layerSplitEnabled, setLayerSplitEnabled] = useState(false);
  const [layerCount, setLayerCount] = useState<number>(4);
  const [svgLayering, setSvgLayering] = useState(false);
  const [circleExtract, setCircleExtract] = useState(false);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>(defaultThinkingLevel);
  const [aspectRatio, setAspectRatio] = useState<string>("auto");
  const [resolution, setResolution] = useState<StudioResolution>("2K");
  const [exactSizeInput, setExactSizeInput] = useState("");
  const [baseImage, setBaseImage] = useState<StudioInitialImage | null>(initialImage);
  const [chatHistory, setChatHistory] = useState<ChatTurn[]>([]);
  const [activeResult, setActiveResult] = useState<StudioRunOutput | null>(null);
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [hiddenLayerIds, setHiddenLayerIds] = useState<ReadonlySet<string>>(new Set());

  // ---- Mask Brush Overlay state ----
  const [maskBrushActive, setMaskBrushActive] = useState(false);
  const [brushSizeId, setBrushSizeId] = useState<(typeof BRUSH_SIZES)[number]["id"]>("md");
  const [hasMaskStrokes, setHasMaskStrokes] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 1024, h: 1024 });
  const maskCanvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const baseUploadRef = useRef<HTMLInputElement>(null);

  // ---- 2D Sprites state ----
  const [spritePrompt, setSpritePrompt] = useState("");
  const [spriteRefUri, setSpriteRefUri] = useState<string | null>(null);
  const [spriteViewpoint, setSpriteViewpoint] = useState<SpriteViewpoint>("platformer");
  const [spriteAction, setSpriteAction] = useState<string>("walk");
  const [spriteFrames, setSpriteFrames] = useState<number>(4);
  const [spriteLayout, setSpriteLayout] = useState<SpriteLayout>("row");
  const [spriteExactStrip, setSpriteExactStrip] = useState(false);
  const [spriteFps, setSpriteFps] = useState(8);
  const [spritePlaying, setSpritePlaying] = useState(true);
  const [spriteResult, setSpriteResult] = useState<SpriteRunRecord | null>(null);
  const spriteRefUpload = useRef<HTMLInputElement>(null);

  // ---- 2.5D Stacking state ----
  const [stackPrompt, setStackPrompt] = useState("");
  const [stackStyle, setStackStyle] = useState("crisp 32-bit voxel pixel art");
  const [stackSlices, setStackSlices] = useState<number>(24);
  const [stackResult, setStackResult] = useState<StudioRunOutput | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  // ---- PBR Decals state ----
  const [pbrPrompt, setPbrPrompt] = useState("");
  const [pbrSelectedMaps, setPbrSelectedMaps] = useState<PbrWave2Map[]>(["normal", "depth", "roughness"]);
  const [pbrResult, setPbrResult] = useState<StudioRunOutput | null>(null);
  const [activePbrMap, setActivePbrMap] = useState<PbrMapKey>("albedo");

  useEffect(() => {
    setThinkingLevel(defaultThinkingLevel);
  }, [defaultThinkingLevel]);

  const clearMask = useCallback(() => {
    const canvas = maskCanvasRef.current;
    if (canvas) {
      canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    }
    setHasMaskStrokes(false);
    setCircleExtract(false);
  }, []);

  // Load image sent from Gallery ("Open in Studio")
  useEffect(() => {
    if (!initialImage) return;
    setMode("chat-layers");
    setBaseImage(initialImage);
    setActiveResult(null);
    setSelectedLayerId(null);
    setHiddenLayerIds(new Set());
    clearMask();
    onClearInitialImage?.();
  }, [initialImage, onClearInitialImage, clearMask]);

  const kieMaskConflict = defaultGateway === "kie" && hasMaskStrokes;

  useEffect(() => {
    if (kieMaskConflict && transparent) {
      setTransparent(false);
    }
  }, [kieMaskConflict, transparent]);

  const activeLayerItem = useMemo(() => {
    if (selectedLayerId && activeResult?.layers) {
      return activeResult.layers.find((item) => item.id === selectedLayerId) ?? null;
    }
    return null;
  }, [activeResult, selectedLayerId]);

  const activeCanvasDataUri = useMemo(() => {
    if (activeLayerItem) return activeLayerItem.dataUri;
    return activeResult?.dataUri ?? baseImage?.dataUri ?? null;
  }, [activeLayerItem, activeResult, baseImage]);

  const activeCanvasMimeType = useMemo(() => {
    if (activeLayerItem) return activeLayerItem.mimeType;
    return activeResult?.mimeType ?? mimeFromDataUri(activeCanvasDataUri);
  }, [activeLayerItem, activeResult, activeCanvasDataUri]);

  const visibleLayers = useMemo(() => {
    if (!activeResult?.layers || activeResult.layers.length === 0) return [];
    return activeResult.layers.filter((layer) => !hiddenLayerIds.has(layer.id));
  }, [activeResult, hiddenLayerIds]);

  const showStackedLayers =
    selectedLayerId === null && Boolean(activeResult?.layers && activeResult.layers.length > 0);

  const exportBinaryMaskDataUri = useCallback((): string | undefined => {
    if (!hasMaskStrokes) return undefined;
    const srcCanvas = maskCanvasRef.current;
    if (!srcCanvas || srcCanvas.width === 0 || srcCanvas.height === 0) return undefined;
    const srcCtx = srcCanvas.getContext("2d");
    if (!srcCtx) return undefined;

    const out = document.createElement("canvas");
    out.width = srcCanvas.width;
    out.height = srcCanvas.height;
    const outCtx = out.getContext("2d");
    if (!outCtx) return undefined;

    const srcData = srcCtx.getImageData(0, 0, srcCanvas.width, srcCanvas.height);
    const dstData = outCtx.createImageData(srcCanvas.width, srcCanvas.height);
    let paintedPixels = 0;
    for (let i = 0; i < srcData.data.length; i += 4) {
      const alpha = srcData.data[i + 3] ?? 0;
      const v = alpha > 16 ? 255 : 0;
      if (v === 255) paintedPixels += 1;
      dstData.data[i] = v;
      dstData.data[i + 1] = v;
      dstData.data[i + 2] = v;
      dstData.data[i + 3] = 255;
    }
    if (paintedPixels === 0) return undefined;
    outCtx.putImageData(dstData, 0, 0);
    return out.toDataURL("image/png");
  }, [hasMaskStrokes]);

  const brushRadiusPx = useMemo(() => {
    const base = BRUSH_SIZES.find((item) => item.id === brushSizeId)?.px ?? 44;
    const scale = Math.max(0.5, Math.max(naturalSize.w, naturalSize.h) / 1024);
    return Math.round(base * scale);
  }, [brushSizeId, naturalSize]);

  const canvasCoords = (event: ReactPointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / Math.max(1, rect.width)) * canvas.width;
    const y = ((event.clientY - rect.top) / Math.max(1, rect.height)) * canvas.height;
    return { x, y };
  };

  const paintStroke = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const canvas = maskCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = brushRadiusPx;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
    ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(to.x, to.y, brushRadiusPx / 2, 0, Math.PI * 2);
    ctx.fill();
    setHasMaskStrokes(true);
  };

  const onMaskPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!maskBrushActive) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drawingRef.current = true;
    const pt = canvasCoords(event);
    lastPointRef.current = pt;
    paintStroke(pt, pt);
  };

  const onMaskPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!maskBrushActive || !drawingRef.current) return;
    event.preventDefault();
    const pt = canvasCoords(event);
    paintStroke(lastPointRef.current ?? pt, pt);
    lastPointRef.current = pt;
  };

  const onMaskPointerUp = () => {
    drawingRef.current = false;
    lastPointRef.current = null;
  };

  const exactSizeTrimmed = exactSizeInput.trim();
  const hasExactSize = exactSizeTrimmed !== "";
  const exactSizeInvalid = hasExactSize && parseExactSize(exactSizeTrimmed) === null;

  const selectAspectRatio = (next: string) => {
    setAspectRatio(next);
    if (exactSizeInput !== "") setExactSizeInput("");
  };

  const selectResolution = (next: StudioResolution) => {
    setResolution(next);
    if (exactSizeInput !== "") setExactSizeInput("");
  };

  const handleBaseUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const base64 = await fileToBase64(file);
    const dataUri = `data:${file.type || "image/png"};base64,${base64}`;
    setBaseImage({ dataUri, prompt: file.name });
    setActiveResult(null);
    setSelectedLayerId(null);
    clearMask();
  };

  const handleSpriteRefUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const base64 = await fileToBase64(file);
    setSpriteRefUri(`data:${file.type || "image/png"};base64,${base64}`);
  };

  const effectiveProjectPath = projectPath ?? baseImage?.projectPath ?? undefined;

  const runChatLayers = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || chatPrompt.trim() === "" || exactSizeInvalid) return;
    setBusy(true);
    setStatusMessage(null);
    try {
      const maskDataUri = exportBinaryMaskDataUri();
      const sourceUri = activeCanvasDataUri ?? undefined;
      const effectiveTransparent = maskDataUri && defaultGateway === "kie" ? false : transparent;
      const input: StudioRunInput = {
        mode: "chat-layers",
        prompt: chatPrompt.trim(),
        projectId: projectId ?? undefined,
        ...(effectiveProjectPath ? { projectPath: effectiveProjectPath } : {}),
        gateway: defaultGateway,
        transparent: effectiveTransparent,
        thinkingLevel,
        ...(hasExactSize
          ? { exactSize: exactSizeTrimmed }
          : {
              ...(aspectRatio !== "auto" ? { aspectRatio } : {}),
              resolution,
            }),
        ...(sourceUri ? { sourceDataUris: [sourceUri] } : {}),
        ...(maskDataUri ? { maskDataUri } : {}),
        ...(layerSplitEnabled ? { layerCount } : {}),
        ...(svgLayering ? { svgLayering: true } : {}),
        ...(circleExtract ? { circleExtract: true } : {}),
      };
      const result = await api.studio_run(input);
      setActiveResult(result);
      setSelectedLayerId(null);
      setHiddenLayerIds(new Set());
      setChatHistory((prev) => [
        { id: result.id, prompt: chatPrompt.trim(), result, hadMask: Boolean(maskDataUri) },
        ...prev,
      ]);
      setChatPrompt("");
      clearMask();
      onChanged();
    } catch (cause) {
      onError(cause);
    } finally {
      setBusy(false);
    }
  };

  const runUpscale = async (target: "2K" | "4K") => {
    const sourceDataUri = activeCanvasDataUri;
    if (busy || !sourceDataUri) return;
    setBusy(true);
    setStatusMessage(null);
    try {
      const upscaled = await api.studio_upscale({
        projectId: projectId ?? undefined,
        ...(effectiveProjectPath ? { projectPath: effectiveProjectPath } : {}),
        sourceGenerationId: activeResult?.id ?? baseImage?.id,
        sourceDataUri,
        target,
      });
      const updatedResult: StudioRunOutput = activeResult
        ? {
            ...activeResult,
            id: upscaled.id,
            path: upscaled.path,
            dataUri: upscaled.dataUri,
            width: upscaled.width ?? activeResult.width,
            height: upscaled.height ?? activeResult.height,
          }
        : {
            ok: true,
            id: upscaled.id,
            mode: "chat-layers",
            model: "nano-banana-3-upscale",
            gateway: "kie",
            path: upscaled.path,
            mimeType: "image/png",
            dataUri: upscaled.dataUri,
            width: upscaled.width,
            height: upscaled.height,
            elapsedMs: 0,
          };
      setActiveResult(updatedResult);
      setSelectedLayerId(null);
      clearMask();
      onChanged();
    } catch (cause) {
      onError(cause);
    } finally {
      setBusy(false);
    }
  };

  const runParallax = async () => {
    const layers = (activeResult?.layers ?? []).filter((layer) => !hiddenLayerIds.has(layer.id));
    if (busy || layers.length < 2) return;
    setBusy(true);
    setStatusMessage(null);
    try {
      const layerPaths = layers.map((layer) => layer.path);
      const outPath = deriveSiblingPath(layerPaths[0]!, `parallax-${activeResult?.id ?? "studio"}.mp4`);
      const res = await api.studio_parallax({
        projectId: projectId ?? undefined,
        ...(effectiveProjectPath ? { projectPath: effectiveProjectPath } : {}),
        layerPaths,
        outPath,
        motion: "pan-right",
        duration: 4,
        fps: 60,
      });
      setStatusMessage(t("studioParallaxSaved", { path: res.outPath }, locale));
    } catch (cause) {
      onError(cause);
    } finally {
      setBusy(false);
    }
  };

  const runSprites = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || spritePrompt.trim() === "") return;
    setBusy(true);
    setStatusMessage(null);
    try {
      const exactStripSize = spriteExactStrip ? `${spriteFrames * 256}x256` : undefined;
      const resolvedLayout: SpriteLayout = spriteExactStrip ? "row" : spriteLayout;
      const result = await api.studio_run({
        mode: "sprites-2d",
        prompt: spritePrompt.trim(),
        projectId: projectId ?? undefined,
        gateway: defaultGateway,
        transparent: true,
        thinkingLevel: "high",
        viewpoint: spriteViewpoint,
        action: spriteAction,
        frames: spriteFrames,
        layout: resolvedLayout,
        ...(exactStripSize ? { exactSize: exactStripSize } : {}),
        ...(spriteRefUri ? { sourceDataUris: [spriteRefUri] } : {}),
      });
      const ext = extFromMimeType(result.mimeType);
      const slugAction = spriteAction.replace(/[^a-z0-9_-]+/gi, "-").toLowerCase() || "sprite";
      setSpriteResult({
        result,
        pngFilename: `sprites-${slugAction}-${result.id}.${ext}`,
        atlasFilename: `sprites-${slugAction}-${result.id}.json`,
        frames: spriteFrames,
        layout: resolvedLayout,
      });
      onChanged();
    } catch (cause) {
      onError(cause);
    } finally {
      setBusy(false);
    }
  };

  const runSpriteStack = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || stackPrompt.trim() === "") return;
    setBusy(true);
    setStatusMessage(null);
    try {
      const combinedPrompt = stackStyle.trim()
        ? `${stackPrompt.trim()} (${stackStyle.trim()})`
        : stackPrompt.trim();
      const result = await api.studio_run({
        mode: "sprite-stack",
        prompt: combinedPrompt,
        projectId: projectId ?? undefined,
        gateway: defaultGateway,
        transparent: true,
        thinkingLevel: "high",
        sliceCount: stackSlices,
      });
      setStackResult(result);
      onChanged();
    } catch (cause) {
      onError(cause);
    } finally {
      setBusy(false);
    }
  };

  const togglePbrMap = (map: PbrWave2Map) => {
    setPbrSelectedMaps((current) => {
      if (current.includes(map)) {
        return current.length === 1 ? current : current.filter((item) => item !== map);
      }
      return [...current, map];
    });
  };

  const runPbrDecals = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || pbrPrompt.trim() === "") return;
    setBusy(true);
    setStatusMessage(null);
    try {
      const result = await api.studio_run({
        mode: "pbr-decals",
        prompt: pbrPrompt.trim(),
        projectId: projectId ?? undefined,
        gateway: defaultGateway,
        transparent: true,
        thinkingLevel: "high",
        pbrMaps: pbrSelectedMaps,
      });
      setPbrResult(result);
      setActivePbrMap("albedo");
      onChanged();
    } catch (cause) {
      onError(cause);
    } finally {
      setBusy(false);
    }
  };

  const pbrEntries = useMemo<Array<{ key: PbrMapKey; label: I18nKey; item: StudioLayerItem }>>(() => {
    if (!pbrResult) return [];
    const maps = pbrResult.pbrMaps;
    const out: Array<{ key: PbrMapKey; label: I18nKey; item: StudioLayerItem }> = [];
    if (maps?.albedo) {
      out.push({ key: "albedo", label: "studioPbrAlbedo", item: maps.albedo });
    } else {
      out.push({
        key: "albedo",
        label: "studioPbrAlbedo",
        item: {
          id: pbrResult.id,
          label: "albedo",
          path: pbrResult.path,
          mimeType: pbrResult.mimeType,
          dataUri: pbrResult.dataUri,
          width: pbrResult.width,
          height: pbrResult.height,
        },
      });
    }
    if (maps?.mask) out.push({ key: "mask", label: "studioPbrMask", item: maps.mask });
    if (maps?.normal) out.push({ key: "normal", label: "studioPbrNormal", item: maps.normal });
    if (maps?.depth) out.push({ key: "depth", label: "studioPbrDepth", item: maps.depth });
    if (maps?.roughness) out.push({ key: "roughness", label: "studioPbrRoughness", item: maps.roughness });
    return out;
  }, [pbrResult]);

  const activePbrEntry = pbrEntries.find((entry) => entry.key === activePbrMap) ?? pbrEntries[0] ?? null;

  const copyPath = (value: string) => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopiedPath(value);
      window.setTimeout(() => setCopiedPath((cur) => (cur === value ? null : cur)), 1500);
    });
  };

  const modeTabs: Array<{ id: StudioMode; icon: string; label: I18nKey }> = [
    { id: "chat-layers", icon: "MessageSquare", label: "studioModeChat" },
    { id: "sprites-2d", icon: "GridView", label: "studioModeSprites" },
    { id: "sprite-stack", icon: "Layers", label: "studioModeStack" },
    { id: "pbr-decals", icon: "Palette", label: "studioModePbr" },
  ];

  const backdropSurface = backdropClassAndStyle(backdrop);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Studio sub-mode switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2 md:px-4">
        <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label={t("tabStudio", {}, locale)}>
          {modeTabs.map((item) => (
            <Button
              key={item.id}
              type="button"
              size="sm"
              role="tab"
              aria-selected={mode === item.id}
              variant={mode === item.id ? "default" : "ghost"}
              onClick={() => setMode(item.id)}
            >
              <Icon name={item.icon} className="size-3.5" />
              {t(item.label, {}, locale)}
            </Button>
          ))}
        </div>
        {statusMessage ? (
          <span className="truncate text-xs text-muted-foreground" role="status">
            {statusMessage}
          </span>
        ) : null}
      </div>

      {/* Mode 1: Chat & Layers */}
      {mode === "chat-layers" ? (
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          {/* Center canvas + bottom layer strip */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col border-b border-border lg:border-b-0 lg:border-r">
            {/* Canvas toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
              <div className="flex flex-wrap items-center gap-1" role="group">
                {(["studio", "checker", "dark"] as const).map((bg) => (
                  <Button
                    key={bg}
                    type="button"
                    size="sm"
                    variant={backdrop === bg ? "secondary" : "ghost"}
                    className="h-7 px-2 text-xs"
                    onClick={() => setBackdrop(bg)}
                  >
                    {t(
                      bg === "studio"
                        ? "studioBackdropStudio"
                        : bg === "checker"
                          ? "studioBackdropChecker"
                          : "studioBackdropDark",
                      {},
                      locale,
                    )}
                  </Button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant={maskBrushActive ? "default" : "outline"}
                  className="h-7 px-2 text-xs"
                  disabled={!activeCanvasDataUri}
                  onClick={() => setMaskBrushActive((v) => !v)}
                >
                  <Icon name="Edit" className="size-3.5" />
                  {t("studioMaskBrush", {}, locale)}
                </Button>
                {maskBrushActive && activeCanvasDataUri ? (
                  <>
                    <div className="flex items-center gap-0.5 rounded-md border border-border p-0.5">
                      {BRUSH_SIZES.map((sz) => (
                        <Button
                          key={sz.id}
                          type="button"
                          size="sm"
                          variant={brushSizeId === sz.id ? "secondary" : "ghost"}
                          className="h-6 px-1.5 text-[11px]"
                          onClick={() => setBrushSizeId(sz.id)}
                        >
                          {sz.label}
                        </Button>
                      ))}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      disabled={!hasMaskStrokes}
                      onClick={clearMask}
                    >
                      <Icon name="Clean" className="size-3.5" />
                      {t("studioMaskClear", {}, locale)}
                    </Button>
                  </>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-xs"
                  onClick={() => baseUploadRef.current?.click()}
                >
                  <Icon name="Plus" className="size-3.5" />
                  {t("studioUploadBase", {}, locale)}
                </Button>
                <input
                  ref={baseUploadRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(event) => void handleBaseUpload(event).catch(onError)}
                />
                {activeCanvasDataUri ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => {
                      setBaseImage(null);
                      setActiveResult(null);
                      setSelectedLayerId(null);
                      setMaskBrushActive(false);
                      clearMask();
                    }}
                  >
                    <Icon name="Trash2" className="size-3.5" />
                  </Button>
                ) : null}
              </div>
            </div>

            {/* Interactive image canvas + mask overlay */}
            <div
              className={`relative flex min-h-[18rem] flex-1 items-center justify-center overflow-auto p-4 ${backdropSurface.className}`}
              style={backdropSurface.style}
            >
              {activeCanvasDataUri ? (
                <div className="relative inline-flex max-h-full max-w-full items-center justify-center">
                  {showStackedLayers ? (
                    <>
                      <img
                        src={activeResult!.dataUri}
                        alt=""
                        aria-hidden="true"
                        className="pointer-events-none block max-h-[56vh] max-w-full select-none rounded-md object-contain opacity-0"
                        draggable={false}
                        onLoad={(event) => {
                          const img = event.currentTarget;
                          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                            setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
                          }
                        }}
                      />
                      {visibleLayers.map((layer) => (
                        <img
                          key={layer.id}
                          src={layer.dataUri}
                          alt={layer.label}
                          draggable={false}
                          className="pointer-events-none absolute inset-0 size-full select-none rounded-md object-contain"
                        />
                      ))}
                    </>
                  ) : (
                    <img
                      src={activeCanvasDataUri}
                      alt={activeResult?.id ?? baseImage?.prompt ?? "Studio canvas"}
                      className="block max-h-[56vh] max-w-full select-none rounded-md object-contain shadow-sm"
                      draggable={false}
                      onLoad={(event) => {
                        const img = event.currentTarget;
                        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                          setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
                        }
                      }}
                    />
                  )}
                  <canvas
                    ref={maskCanvasRef}
                    width={naturalSize.w}
                    height={naturalSize.h}
                    className={`absolute inset-0 size-full rounded-md ${
                      maskBrushActive ? "cursor-crosshair touch-none" : "pointer-events-none"
                    }`}
                    onPointerDown={onMaskPointerDown}
                    onPointerMove={onMaskPointerMove}
                    onPointerUp={onMaskPointerUp}
                    onPointerLeave={onMaskPointerUp}
                  />
                  {hasMaskStrokes ? (
                    <span className="pointer-events-none absolute left-2 top-2 rounded bg-primary/90 px-2 py-0.5 text-[11px] font-medium text-primary-foreground">
                      {t("studioMaskReady", {}, locale)}
                    </span>
                  ) : null}
                </div>
              ) : (
                <div className="flex flex-col items-center gap-2 text-center">
                  <Icon name="Palette" className="size-9 text-muted-foreground/60" />
                  <p className="text-sm font-medium text-muted-foreground">{t("studioCanvasEmpty", {}, locale)}</p>
                  <p className="max-w-xs text-xs text-muted-foreground">
                    {t("studioCanvasEmptyHint", {}, locale)}
                  </p>
                </div>
              )}
              {maskBrushActive && activeCanvasDataUri ? (
                <div className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-background/90 px-3 py-1 text-[11px] text-foreground shadow">
                  {t("studioMaskActiveHint", {}, locale)}
                </div>
              ) : null}
            </div>

            {/* Bottom layer strip */}
            <div className="flex shrink-0 flex-col gap-1.5 border-t border-border bg-background/95 px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  {t("studioLayersHeading", {}, locale)}
                  {activeResult?.layers && activeResult.layers.length > 0
                    ? ` (${activeResult.layers.length})`
                    : ""}
                </span>
                {activeResult?.width && activeResult?.height ? (
                  <span className="text-[11px] tabular-nums text-muted-foreground">
                    {activeResult.width}×{activeResult.height} · {activeResult.model} · {activeResult.gateway}
                  </span>
                ) : null}
              </div>
              {activeResult?.layers && activeResult.layers.length > 0 ? (
                <div className="flex items-center gap-2 overflow-x-auto pb-1">
                  <button
                    type="button"
                    className={`flex shrink-0 items-center gap-2 rounded-md border px-2 py-1 text-xs ${
                      selectedLayerId === null
                        ? "border-primary bg-primary/10 text-foreground"
                        : "border-border bg-muted/30 text-muted-foreground hover:text-foreground"
                    }`}
                    onClick={() => {
                      setSelectedLayerId(null);
                      clearMask();
                    }}
                  >
                    <img
                      src={activeResult.dataUri}
                      alt={t("studioAllLayers", {}, locale)}
                      className="size-9 rounded object-cover"
                      style={CHECKER_STYLE}
                    />
                    <span>{t("studioAllLayers", {}, locale)}</span>
                  </button>
                  {activeResult.layers.map((layer) => {
                    const selected = selectedLayerId === layer.id;
                    const hidden = hiddenLayerIds.has(layer.id);
                    return (
                      <div
                        key={layer.id}
                        className={`flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-1 text-xs ${
                          selected
                            ? "border-primary bg-primary/10"
                            : "border-border bg-muted/30"
                        } ${hidden ? "opacity-50" : ""}`}
                      >
                        <button
                          type="button"
                          className="flex items-center gap-2 text-left"
                          onClick={() => {
                            setSelectedLayerId(selected ? null : layer.id);
                            clearMask();
                          }}
                        >
                          <img
                            src={layer.dataUri}
                            alt={layer.label}
                            className="size-9 rounded object-cover"
                            style={CHECKER_STYLE}
                          />
                          <span className="max-w-[7rem] truncate">{layer.label}</span>
                        </button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-6"
                          aria-pressed={!hidden}
                          aria-label={
                            hidden
                              ? t("studioLayerShow", { label: layer.label }, locale)
                              : t("studioLayerHide", { label: layer.label }, locale)
                          }
                          onClick={() => {
                            setHiddenLayerIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(layer.id)) next.delete(layer.id);
                              else next.add(layer.id);
                              return next;
                            });
                          }}
                        >
                          <Icon name={hidden ? "EyeOff" : "Eye"} className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-6"
                          aria-label={t("studioDownloadPng", {}, locale)}
                          onClick={() =>
                            triggerDownload(
                              layer.dataUri,
                              `${layer.label || layer.id}.${extFromMimeType(layer.mimeType)}`,
                            )
                          }
                        >
                          <Icon name="Download" className="size-3.5" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">{t("studioLayersEmpty", {}, locale)}</p>
              )}
            </div>
          </div>

          {/* Right sidebar: history + composer + actions */}
          <div className="flex min-h-0 w-full shrink-0 flex-col bg-background lg:w-[22rem] xl:w-[25rem]">
            {/* Conversational edit history */}
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {chatHistory.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                  {t("studioHistoryEmpty", {}, locale)}
                </div>
              ) : (
                <ul className="flex flex-col gap-2">
                  {chatHistory.map((turn) => {
                    const active = activeResult?.id === turn.result.id;
                    return (
                      <li key={turn.id}>
                        <button
                          type="button"
                          className={`flex w-full items-start gap-2.5 rounded-lg border p-2 text-left transition-colors ${
                            active
                              ? "border-primary bg-primary/5"
                              : "border-border hover:bg-muted/40"
                          }`}
                          onClick={() => {
                            setActiveResult(turn.result);
                            setSelectedLayerId(null);
                            setHiddenLayerIds(new Set());
                            clearMask();
                          }}
                        >
                          <img
                            src={turn.result.dataUri}
                            alt={turn.prompt}
                            className="size-12 shrink-0 rounded object-cover"
                            style={CHECKER_STYLE}
                          />
                          <div className="min-w-0 flex-1">
                            <p className="line-clamp-2 text-xs font-medium text-foreground">{turn.prompt}</p>
                            <p className="mt-1 text-[11px] text-muted-foreground">
                              {turn.result.model} · {(turn.result.elapsedMs / 1000).toFixed(1)}s
                              {turn.hadMask ? ` · ${t("studioMaskReady", {}, locale)}` : ""}
                              {turn.result.layers?.length ? ` · ${turn.result.layers.length}L` : ""}
                              {turn.result.svgContent ? " · SVG" : ""}
                            </p>
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Action buttons: Upscale / Parallax / Download */}
            <div className="flex flex-wrap items-center gap-1.5 border-t border-border px-3 py-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs"
                disabled={busy || !activeCanvasDataUri}
                onClick={() => void runUpscale("2K")}
              >
                <Icon name="ZoomIn" className="size-3.5" />
                {t("studioUpscale2k", {}, locale)}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs"
                disabled={busy || !activeCanvasDataUri}
                onClick={() => void runUpscale("4K")}
              >
                <Icon name="ZoomIn" className="size-3.5" />
                {t("studioUpscale4k", {}, locale)}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs"
                disabled={busy || visibleLayers.length < 2}
                onClick={() => void runParallax()}
              >
                <Icon name="Play" className="size-3.5" />
                {t("studioParallax", {}, locale)}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs"
                disabled={!activeCanvasDataUri}
                onClick={() => {
                  if (activeCanvasDataUri) {
                    const ext = extFromMimeType(activeCanvasMimeType);
                    const baseName = activeLayerItem
                      ? `${activeLayerItem.label || activeLayerItem.id}`
                      : (activeResult?.id ?? "studio-image");
                    triggerDownload(activeCanvasDataUri, `${baseName}.${ext}`);
                  }
                }}
              >
                <Icon name="Download" className="size-3.5" />
                {t("studioDownloadPng", {}, locale)}
              </Button>
              {activeResult?.svgContent ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-xs"
                  onClick={() =>
                    downloadTextFile(
                      activeResult.svgContent!,
                      "image/svg+xml",
                      `${activeResult.id}.svg`,
                    )
                  }
                >
                  <Icon name="Download" className="size-3.5" />
                  {t("studioDownloadSvg", {}, locale)}
                </Button>
              ) : null}
            </div>

            {/* Prompt composer & toggles */}
            <form className="flex flex-col gap-2 border-t border-border p-3" onSubmit={(e) => void runChatLayers(e)}>
              <div className="flex flex-wrap gap-1.5">
                <span
                  className="inline-flex"
                  title={kieMaskConflict ? t("studioKieMaskTransparentWarning", {}, locale) : undefined}
                >
                  <Button
                    type="button"
                    size="sm"
                    variant={transparent && !kieMaskConflict ? "secondary" : "outline"}
                    className="h-7 px-2 text-xs"
                    aria-pressed={transparent && !kieMaskConflict}
                    disabled={kieMaskConflict}
                    onClick={() => setTransparent((v) => !v)}
                  >
                    {transparent && !kieMaskConflict ? <Icon name="Check" className="size-3" /> : null}
                    {t("studioTransparent", {}, locale)}
                  </Button>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant={layerSplitEnabled ? "secondary" : "outline"}
                  className="h-7 px-2 text-xs"
                  aria-pressed={layerSplitEnabled}
                  onClick={() => setLayerSplitEnabled((v) => !v)}
                >
                  {layerSplitEnabled ? <Icon name="Check" className="size-3" /> : null}
                  {t("studioLayerSplit", {}, locale)}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={svgLayering ? "secondary" : "outline"}
                  className="h-7 px-2 text-xs"
                  aria-pressed={svgLayering}
                  onClick={() => setSvgLayering((v) => !v)}
                >
                  {svgLayering ? <Icon name="Check" className="size-3" /> : null}
                  {t("studioVectorSvg", {}, locale)}
                </Button>
                {hasMaskStrokes ? (
                  <Button
                    type="button"
                    size="sm"
                    variant={circleExtract ? "secondary" : "outline"}
                    className="h-7 px-2 text-xs"
                    aria-pressed={circleExtract}
                    onClick={() => setCircleExtract((v) => !v)}
                  >
                    {circleExtract ? <Icon name="Check" className="size-3" /> : null}
                    {t("studioCircleExtract", {}, locale)}
                  </Button>
                ) : null}
              </div>
              {kieMaskConflict ? (
                <div
                  role="status"
                  className="flex items-start gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300"
                >
                  <Icon name="AlertTriangle" className="mt-0.5 size-3.5 shrink-0" />
                  <span>{t("studioKieMaskTransparentWarning", {}, locale)}</span>
                </div>
              ) : null}

              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-muted-foreground">{t("studioAspectRatio", {}, locale)}</span>
                  {hasExactSize ? (
                    <span className="text-[10px] text-amber-600 dark:text-amber-400">
                      {t("studioExactSizeOverrides", {}, locale)}
                    </span>
                  ) : null}
                </div>
                <div
                  role="group"
                  aria-label={t("studioAspectRatio", {}, locale)}
                  className={`flex flex-wrap items-center gap-1 ${hasExactSize ? "opacity-55" : ""}`}
                >
                  {STUDIO_QUICK_ASPECTS.map((ratio) => {
                    const active = !hasExactSize && aspectRatio === ratio;
                    return (
                      <Button
                        key={ratio}
                        type="button"
                        size="sm"
                        variant={active ? "secondary" : "outline"}
                        className="h-7 px-2 text-xs tabular-nums"
                        aria-pressed={active}
                        onClick={() => selectAspectRatio(ratio)}
                      >
                        {ratio === "auto" ? t("studioAspectAuto", {}, locale) : ratio}
                      </Button>
                    );
                  })}
                  <select
                    className={`${SELECT_CLASS} h-7 min-w-[4.5rem] px-1.5 text-xs`}
                    aria-label={t("studioAspectMore", {}, locale)}
                    value={
                      !hasExactSize && (STUDIO_EXTRA_ASPECTS as readonly string[]).includes(aspectRatio)
                        ? aspectRatio
                        : ""
                    }
                    onChange={(event) => {
                      if (event.target.value) selectAspectRatio(event.target.value);
                    }}
                  >
                    <option value="">{t("studioAspectMore", {}, locale)}</option>
                    {STUDIO_EXTRA_ASPECTS.map((ratio) => (
                      <option key={ratio} value={ratio}>
                        {ratio}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className={`flex flex-col gap-1 ${hasExactSize ? "opacity-55" : ""}`}>
                  <span className="text-[11px] text-muted-foreground">{t("studioResolution", {}, locale)}</span>
                  <select
                    className={SELECT_CLASS}
                    value={resolution}
                    onChange={(event) => selectResolution(event.target.value as StudioResolution)}
                  >
                    {STUDIO_RESOLUTIONS.map((res) => (
                      <option key={res} value={res}>
                        {res}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-muted-foreground">{t("studioThinking", {}, locale)}</span>
                  <select
                    className={SELECT_CLASS}
                    value={thinkingLevel}
                    onChange={(event) => setThinkingLevel(event.target.value as ThinkingLevel)}
                  >
                    <option value="minimal">{t("thinkingMinimal", {}, locale)}</option>
                    <option value="medium">{t("thinkingMedium", {}, locale)}</option>
                    <option value="high">{t("thinkingHigh", {}, locale)}</option>
                  </select>
                </label>
              </div>

              <div className={layerSplitEnabled ? "grid grid-cols-2 gap-2" : "flex flex-col gap-1"}>
                {layerSplitEnabled ? (
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-muted-foreground">{t("studioLayerCount", {}, locale)}</span>
                    <select
                      className={SELECT_CLASS}
                      value={layerCount}
                      onChange={(event) => setLayerCount(Number(event.target.value))}
                    >
                      {[3, 4, 5, 6].map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-muted-foreground">{t("studioExactSize", {}, locale)}</span>
                  <div className="relative flex items-center">
                    <Input
                      className="h-8 pr-7 text-xs"
                      value={exactSizeInput}
                      placeholder={t("studioExactSizePlaceholder", {}, locale)}
                      onChange={(event) => setExactSizeInput(event.target.value)}
                    />
                    {exactSizeInput !== "" ? (
                      <button
                        type="button"
                        className="absolute right-1.5 inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                        aria-label={t("studioClearExactSize", {}, locale)}
                        onClick={() => setExactSizeInput("")}
                      >
                        <Icon name="X" className="size-3" />
                      </button>
                    ) : null}
                  </div>
                </label>
              </div>
              {exactSizeInvalid ? (
                <p className="text-[11px] text-destructive">{t("studioExactSizeInvalid", {}, locale)}</p>
              ) : null}

              <textarea
                className={TEXTAREA_CLASS}
                rows={3}
                value={chatPrompt}
                placeholder={t("studioPromptPlaceholder", {}, locale)}
                aria-label={t("prompt", {}, locale)}
                onChange={(event) => setChatPrompt(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void runChatLayers(event);
                  }
                }}
              />
              <Button type="submit" disabled={busy || chatPrompt.trim() === "" || exactSizeInvalid}>
                {busy ? (
                  <Icon name="Loading" className="size-4 animate-spin" />
                ) : (
                  <Icon name="Sent" className="size-4" />
                )}
                {busy ? t("studioRunning", {}, locale) : t("studioRun", {}, locale)}
              </Button>
            </form>
          </div>
        </div>
      ) : null}

      {/* Mode 2: 2D Sprites */}
      {mode === "sprites-2d" ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mx-auto flex max-w-5xl flex-col gap-4">
            <Card className="p-4">
              <form className="flex flex-col gap-3" onSubmit={(e) => void runSprites(e)}>
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => spriteRefUpload.current?.click()}
                    >
                      <Icon name="Plus" className="size-3.5" />
                      {t("studioSpritesRef", {}, locale)}
                    </Button>
                    <input
                      ref={spriteRefUpload}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(event) => void handleSpriteRefUpload(event).catch(onError)}
                    />
                    {spriteRefUri ? (
                      <div className="relative size-10 overflow-hidden rounded border border-border">
                        <img src={spriteRefUri} alt="" className="size-full object-cover" />
                        <button
                          type="button"
                          className="absolute right-0 top-0 bg-background/85 p-0.5"
                          aria-label={t("removePhoto", {}, locale)}
                          onClick={() => setSpriteRefUri(null)}
                        >
                          <Icon name="X" className="size-3" />
                        </button>
                      </div>
                    ) : null}
                  </div>

                  <label className="flex items-center gap-1.5 text-xs">
                    <span className="text-muted-foreground">{t("studioSpritesViewpoint", {}, locale)}</span>
                    <select
                      className={SELECT_CLASS}
                      value={spriteViewpoint}
                      onChange={(event) => setSpriteViewpoint(event.target.value as SpriteViewpoint)}
                    >
                      <option value="platformer">{t("studioSpritesViewPlatformer", {}, locale)}</option>
                      <option value="isometric">{t("studioSpritesViewIsometric", {}, locale)}</option>
                      <option value="top-down">{t("studioSpritesViewTopDown", {}, locale)}</option>
                    </select>
                  </label>

                  <label className="flex items-center gap-1.5 text-xs">
                    <span className="text-muted-foreground">{t("studioSpritesAction", {}, locale)}</span>
                    <select
                      className={SELECT_CLASS}
                      value={spriteAction}
                      onChange={(event) => setSpriteAction(event.target.value)}
                    >
                      {SPRITE_ACTIONS.map((action) => (
                        <option key={action} value={action}>
                          {t(SPRITE_ACTION_LABEL[action], {}, locale)}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div
                    className="flex items-center gap-1.5 text-xs"
                    role="group"
                    aria-label={t("studioSpritesFrames", {}, locale)}
                  >
                    <span className="text-muted-foreground">{t("studioSpritesFrames", {}, locale)}</span>
                    <div className="flex gap-1">
                      {SPRITE_FRAME_COUNTS.map((count) => (
                        <Button
                          key={count}
                          type="button"
                          size="sm"
                          variant={spriteFrames === count ? "default" : "outline"}
                          className="h-7 px-2 text-xs"
                          onClick={() => setSpriteFrames(count)}
                        >
                          {count}
                        </Button>
                      ))}
                    </div>
                  </div>

                  <label className="flex items-center gap-1.5 text-xs">
                    <input
                      type="checkbox"
                      checked={spriteExactStrip}
                      onChange={(event) => setSpriteExactStrip(event.target.checked)}
                    />
                    {t("studioSpritesStrip", {}, locale)}
                  </label>

                  {!spriteExactStrip ? (
                    <div className="flex gap-1">
                      {(["row", "grid"] as const).map((nextLayout) => (
                        <Button
                          key={nextLayout}
                          type="button"
                          size="sm"
                          variant={spriteLayout === nextLayout ? "secondary" : "ghost"}
                          className="h-7 px-2 text-xs"
                          onClick={() => setSpriteLayout(nextLayout)}
                        >
                          {nextLayout === "row"
                            ? t("studioSpritesLayoutRow", {}, locale)
                            : t("studioSpritesGrid", {}, locale)}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                </div>

                <textarea
                  className={TEXTAREA_CLASS}
                  rows={2}
                  value={spritePrompt}
                  placeholder={t("studioSpritesPromptPlaceholder", {}, locale)}
                  onChange={(event) => setSpritePrompt(event.target.value)}
                />

                <div className="flex justify-end">
                  <Button type="submit" disabled={busy || spritePrompt.trim() === ""}>
                    {busy ? (
                      <Icon name="Loading" className="size-4 animate-spin" />
                    ) : (
                      <Icon name="GridView" className="size-4" />
                    )}
                    {busy ? t("studioRunning", {}, locale) : t("studioRun", {}, locale)}
                  </Button>
                </div>
              </form>
            </Card>

            {spriteResult ? (
              <div className="grid gap-4 md:grid-cols-[16rem_1fr]">
                <Card className="flex flex-col items-center gap-3 p-4">
                  <h3 className="text-xs font-medium text-muted-foreground">
                    {t("studioSpritesPreview", {}, locale)}
                  </h3>
                  <SpritePreviewCanvas
                    dataUri={spriteResult.result.dataUri}
                    atlasJson={spriteResult.result.atlasJson}
                    frames={spriteResult.frames}
                    layout={spriteResult.layout}
                    fps={spriteFps}
                    playing={spritePlaying}
                  />
                  <div className="flex w-full items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs"
                      onClick={() => setSpritePlaying((v) => !v)}
                    >
                      <Icon name={spritePlaying ? "Pause" : "Play"} className="size-3.5" />
                      {spritePlaying
                        ? t("studioSpritesPause", {}, locale)
                        : t("studioSpritesPlay", {}, locale)}
                    </Button>
                    <label className="flex min-w-0 flex-1 items-center gap-1.5 text-xs">
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        {spriteFps} {t("studioSpritesFps", {}, locale)}
                      </span>
                      <input
                        type="range"
                        min={2}
                        max={24}
                        value={spriteFps}
                        className="w-full"
                        onChange={(event) => setSpriteFps(Number(event.target.value))}
                      />
                    </label>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    className="w-full"
                    onClick={() => {
                      triggerDownload(spriteResult.result.dataUri, spriteResult.pngFilename);
                      if (spriteResult.result.atlasJson) {
                        const patchedAtlas = patchAtlasImageFilename(
                          spriteResult.result.atlasJson,
                          spriteResult.pngFilename,
                        );
                        window.setTimeout(() => {
                          downloadTextFile(patchedAtlas, "application/json", spriteResult.atlasFilename);
                        }, 150);
                      }
                    }}
                  >
                    <Icon name="Download" className="size-3.5" />
                    {t("studioSpritesExport", {}, locale)}
                  </Button>
                </Card>

                <Card className="flex flex-col gap-3 p-4">
                  <div className="overflow-auto rounded-lg border border-border p-3" style={CHECKER_STYLE}>
                    <img
                      src={spriteResult.result.dataUri}
                      alt={spritePrompt}
                      className="mx-auto max-h-72 w-auto object-contain"
                    />
                  </div>
                  {spriteResult.result.layers && spriteResult.result.layers.length > 0 ? (
                    <div className="flex gap-2 overflow-x-auto pb-1">
                      {spriteResult.result.layers.map((frame) => (
                        <div
                          key={frame.id}
                          className="flex shrink-0 flex-col items-center gap-1 rounded border border-border p-1"
                        >
                          <img
                            src={frame.dataUri}
                            alt={frame.label}
                            className="size-16 rounded object-contain"
                            style={CHECKER_STYLE}
                          />
                          <span className="text-[10px] text-muted-foreground">{frame.label}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {spriteResult.result.atlasPath ? (
                    <p className="break-all text-xs text-muted-foreground">{spriteResult.result.atlasPath}</p>
                  ) : null}
                </Card>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Mode 3: 2.5D Sprite-Stacking */}
      {mode === "sprite-stack" ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mx-auto flex max-w-4xl flex-col gap-4">
            <Card className="p-4">
              <form className="flex flex-col gap-3" onSubmit={(e) => void runSpriteStack(e)}>
                <textarea
                  className={TEXTAREA_CLASS}
                  rows={2}
                  value={stackPrompt}
                  placeholder={t("studioStackObjectPlaceholder", {}, locale)}
                  onChange={(event) => setStackPrompt(event.target.value)}
                />
                <div className="flex flex-wrap items-end gap-3">
                  <label className="flex min-w-[12rem] flex-1 flex-col gap-1">
                    <span className="text-xs text-muted-foreground">{t("studioStackStyle", {}, locale)}</span>
                    <Input
                      value={stackStyle}
                      placeholder={t("studioStackStylePlaceholder", {}, locale)}
                      onChange={(event) => setStackStyle(event.target.value)}
                    />
                  </label>
                  <div className="flex flex-col gap-1">
                    <span className="text-xs text-muted-foreground">{t("studioStackSlices", {}, locale)}</span>
                    <div className="flex gap-1">
                      {STACK_SLICE_COUNTS.map((count) => (
                        <Button
                          key={count}
                          type="button"
                          size="sm"
                          variant={stackSlices === count ? "default" : "outline"}
                          onClick={() => setStackSlices(count)}
                        >
                          {count}
                        </Button>
                      ))}
                    </div>
                  </div>
                  <Button type="submit" disabled={busy || stackPrompt.trim() === ""}>
                    {busy ? (
                      <Icon name="Loading" className="size-4 animate-spin" />
                    ) : (
                      <Icon name="Layers" className="size-4" />
                    )}
                    {busy ? t("studioRunning", {}, locale) : t("studioStackGenerate", {}, locale)}
                  </Button>
                </div>
              </form>
            </Card>

            {stackResult ? (
              <Card className="flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-medium">{t("studioStackOrthoLabels", {}, locale)}</h3>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      triggerDownload(
                        stackResult.dataUri,
                        `ortho-2x2-${stackResult.id}.${extFromMimeType(stackResult.mimeType)}`,
                      )
                    }
                  >
                    <Icon name="Download" className="size-3.5" />
                    {t("studioDownloadPng", {}, locale)}
                  </Button>
                </div>
                {stackResult.warnings && stackResult.warnings.length > 0 ? (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
                  >
                    <Icon name="AlertTriangle" className="mt-0.5 size-4 shrink-0" />
                    <div className="flex flex-col gap-0.5">
                      <span className="font-medium">{t("studioStackWarningsTitle", {}, locale)}</span>
                      {stackResult.warnings.map((warning, idx) => (
                        <span key={idx}>{warning}</span>
                      ))}
                    </div>
                  </div>
                ) : null}
                <div className="relative mx-auto max-w-lg overflow-hidden rounded-lg border border-border" style={CHECKER_STYLE}>
                  <img src={stackResult.dataUri} alt={stackPrompt} className="block h-auto w-full" />
                  <span className="pointer-events-none absolute left-2 top-2 rounded bg-background/85 px-1.5 py-0.5 text-[10px] font-semibold">
                    {t("studioStackViewTop", {}, locale)}
                  </span>
                  <span className="pointer-events-none absolute right-2 top-2 rounded bg-background/85 px-1.5 py-0.5 text-[10px] font-semibold">
                    {t("studioStackViewFront", {}, locale)}
                  </span>
                  <span className="pointer-events-none absolute bottom-2 left-2 rounded bg-background/85 px-1.5 py-0.5 text-[10px] font-semibold">
                    {t("studioStackViewSide", {}, locale)}
                  </span>
                  <span className="pointer-events-none absolute bottom-2 right-2 rounded bg-background/85 px-1.5 py-0.5 text-[10px] font-semibold">
                    {t("studioStackViewBack", {}, locale)}
                  </span>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {stackResult.stackSlicesPath ? (
                    <div className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium">{t("studioStackSlicesFile", {}, locale)}</div>
                        <div className="truncate text-muted-foreground">{stackResult.stackSlicesPath}</div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 shrink-0 px-2 text-xs"
                        aria-label={t("studioStackCopyPath", {}, locale)}
                        onClick={() => copyPath(stackResult.stackSlicesPath!)}
                      >
                        <Icon name="Copy" className="size-3.5" />
                        {copiedPath === stackResult.stackSlicesPath
                          ? t("studioStackCopied", {}, locale)
                          : t("studioStackCopyPath", {}, locale)}
                      </Button>
                    </div>
                  ) : null}
                  {stackResult.stackViewerPath ? (
                    <div className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium">{t("studioStackViewerFile", {}, locale)}</div>
                        <div className="truncate text-muted-foreground">{stackResult.stackViewerPath}</div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 shrink-0 px-2 text-xs"
                        aria-label={t("studioStackCopyViewerPath", {}, locale)}
                        onClick={() => copyPath(stackResult.stackViewerPath!)}
                      >
                        <Icon name="Copy" className="size-3.5" />
                        {copiedPath === stackResult.stackViewerPath
                          ? t("studioStackCopied", {}, locale)
                          : t("studioStackCopyPath", {}, locale)}
                      </Button>
                    </div>
                  ) : null}
                </div>
              </Card>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Mode 4: PBR Decals */}
      {mode === "pbr-decals" ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mx-auto flex max-w-5xl flex-col gap-4">
            <Card className="p-4">
              <form className="flex flex-col gap-3" onSubmit={(e) => void runPbrDecals(e)}>
                <textarea
                  className={TEXTAREA_CLASS}
                  rows={2}
                  value={pbrPrompt}
                  placeholder={t("studioPbrPromptPlaceholder", {}, locale)}
                  onChange={(event) => setPbrPrompt(event.target.value)}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-muted-foreground">{t("studioPbrSelectMaps", {}, locale)}:</span>
                    {(["normal", "depth", "roughness"] as const).map((mapKey) => (
                      <label key={mapKey} className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={pbrSelectedMaps.includes(mapKey)}
                          onChange={() => togglePbrMap(mapKey)}
                        />
                        {t(
                          mapKey === "normal"
                            ? "studioPbrNormal"
                            : mapKey === "depth"
                              ? "studioPbrDepth"
                              : "studioPbrRoughness",
                          {},
                          locale,
                        )}
                      </label>
                    ))}
                  </div>
                  <Button type="submit" disabled={busy || pbrPrompt.trim() === ""}>
                    {busy ? (
                      <Icon name="Loading" className="size-4 animate-spin" />
                    ) : (
                      <Icon name="Palette" className="size-4" />
                    )}
                    {busy
                      ? t("studioRunning", {}, locale)
                      : t("studioPbrGenerate", { count: 2 + pbrSelectedMaps.length }, locale)}
                  </Button>
                </div>
              </form>
            </Card>

            {pbrResult && pbrEntries.length > 0 ? (
              <Card className="flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1" role="tablist">
                    {pbrEntries.map((entry) => (
                      <Button
                        key={entry.key}
                        type="button"
                        size="sm"
                        role="tab"
                        aria-selected={activePbrEntry?.key === entry.key}
                        variant={activePbrEntry?.key === entry.key ? "default" : "outline"}
                        onClick={() => setActivePbrMap(entry.key)}
                      >
                        {t(entry.label, {}, locale)}
                      </Button>
                    ))}
                  </div>
                  <div className="flex gap-1.5">
                    {activePbrEntry ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          triggerDownload(
                            activePbrEntry.item.dataUri,
                            `pbr-${activePbrEntry.key}-${pbrResult.id}.${extFromMimeType(activePbrEntry.item.mimeType)}`,
                          )
                        }
                      >
                        <Icon name="Download" className="size-3.5" />
                        {t("studioPbrDownloadOne", {}, locale)}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => {
                        pbrEntries.forEach((entry, index) => {
                          const ext = extFromMimeType(entry.item.mimeType);
                          window.setTimeout(() => {
                            triggerDownload(entry.item.dataUri, `pbr-${entry.key}-${pbrResult.id}.${ext}`);
                          }, index * 150);
                        });
                      }}
                    >
                      <Icon name="Download" className="size-3.5" />
                      {t("studioPbrDownloadAll", {}, locale)}
                    </Button>
                  </div>
                </div>

                {activePbrEntry ? (
                  <div
                    className="flex min-h-[18rem] items-center justify-center rounded-lg border border-border p-4"
                    style={activePbrEntry.key === "albedo" ? CHECKER_STYLE : undefined}
                  >
                    <img
                      src={activePbrEntry.item.dataUri}
                      alt={t(activePbrEntry.label, {}, locale)}
                      className="max-h-[26rem] w-auto rounded object-contain"
                    />
                  </div>
                ) : null}

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                  {pbrEntries.map((entry) => (
                    <button
                      key={entry.key}
                      type="button"
                      className={`flex flex-col overflow-hidden rounded-md border p-1 text-left ${
                        activePbrEntry?.key === entry.key
                          ? "border-primary ring-1 ring-primary"
                          : "border-border hover:border-muted-foreground"
                      }`}
                      onClick={() => setActivePbrMap(entry.key)}
                    >
                      <img
                        src={entry.item.dataUri}
                        alt={t(entry.label, {}, locale)}
                        className="aspect-square w-full rounded object-cover"
                        style={entry.key === "albedo" ? CHECKER_STYLE : undefined}
                      />
                      <span className="mt-1 truncate px-0.5 text-[11px] font-medium">
                        {t(entry.label, {}, locale)}
                      </span>
                    </button>
                  ))}
                </div>
              </Card>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
