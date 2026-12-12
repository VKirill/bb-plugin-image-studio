import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent, PointerEvent as ReactPointerEvent } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../../../../server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { t } from "../../../../i18n";
import type { Locale } from "../../../../i18n";
import { fileToBase64 } from "../../../../lib/files";
import { rpcApi } from "../../../rpc-api";
import { parseExactSize, type StudioRunInput, type StudioRunOutput, type ThinkingLevel } from "../index";

export type StudioInitialImage = {
  id?: string;
  dataUri: string;
  prompt?: string;
  projectPath?: string | null;
};

export type ChatLayersModeProps = {
  projectId: string | null;
  projectPath?: string | null;
  locale: Locale;
  defaultThinkingLevel?: ThinkingLevel;
  defaultGateway?: "openlux" | "kie" | "fal";
  initialImage?: StudioInitialImage | null;
  onClearInitialImage?: () => void;
  onError: (cause: unknown) => void;
  onChanged: () => void;
};

type BackdropMode = "studio" | "checker" | "dark";

type ChatTurn = {
  id: string;
  prompt: string;
  result: StudioRunOutput;
  hadMask: boolean;
};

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

export function ChatLayersMode({
  projectId,
  projectPath = null,
  locale,
  defaultThinkingLevel = "medium",
  defaultGateway = "openlux",
  initialImage = null,
  onClearInitialImage,
  onError,
  onChanged,
}: ChatLayersModeProps) {
  const rpc = useRpc<typeof rpcContract>();
  const api = useMemo(() => rpcApi(rpc), [rpc]);

  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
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

  const [maskBrushActive, setMaskBrushActive] = useState(false);
  const [brushSizeId, setBrushSizeId] = useState<(typeof BRUSH_SIZES)[number]["id"]>("md");
  const [hasMaskStrokes, setHasMaskStrokes] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 1024, h: 1024 });
  const maskCanvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const baseUploadRef = useRef<HTMLInputElement>(null);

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

  useEffect(() => {
    if (!initialImage) return;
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
      const mimeType = (/^data:([^;]+);/.exec(upscaled.dataUri)?.[1] ?? "image/png");
      const updatedResult: StudioRunOutput = activeResult
        ? {
            ...activeResult,
            id: upscaled.id,
            path: upscaled.path,
            mimeType,
            dataUri: upscaled.dataUri,
            width: upscaled.width ?? activeResult.width,
            height: upscaled.height ?? activeResult.height,
            layers: undefined,
            svgContent: undefined,
            svgPath: undefined,
          }
        : {
            ok: true,
            id: upscaled.id,
            mode: "chat-layers",
            model: "nano-banana-3-upscale",
            gateway: "kie",
            path: upscaled.path,
            mimeType,
            dataUri: upscaled.dataUri,
            width: upscaled.width,
            height: upscaled.height,
            elapsedMs: 0,
            layers: undefined,
            svgContent: undefined,
            svgPath: undefined,
          };
      setActiveResult(updatedResult);
      setSelectedLayerId(null);
      setHiddenLayerIds(new Set());
      setChatHistory((prev) => [
        {
          id: upscaled.id,
          prompt: t(target === "4K" ? "studioUpscale4k" : "studioUpscale2k", {}, locale),
          result: updatedResult,
          hadMask: false,
        },
        ...prev,
      ]);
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

  const backdropSurface = backdropClassAndStyle(backdrop);

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col border-b border-border lg:border-b-0 lg:border-r">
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
        {activeResult?.warnings && activeResult.warnings.length > 0 ? (
          <p className="mx-3 mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-700" role="status">
            {activeResult.warnings.join("; ")}
          </p>
        ) : null}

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
                      setNaturalSize((prev) => {
                        if (prev.w !== img.naturalWidth || prev.h !== img.naturalHeight) {
                          setHasMaskStrokes(false);
                          setCircleExtract(false);
                          return { w: img.naturalWidth, h: img.naturalHeight };
                        }
                        return prev;
                      });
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
                {activeResult.width}x{activeResult.height} · {activeResult.model} · {activeResult.gateway}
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
                      selected ? "border-primary bg-primary/10" : "border-border bg-muted/30"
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
        {statusMessage ? (
          <p className="shrink-0 truncate border-t border-border px-3 py-1.5 text-xs text-muted-foreground" role="status">
            {statusMessage}
          </p>
        ) : null}
      </div>

      <div className="flex min-h-0 w-full shrink-0 flex-col bg-background lg:w-[22rem] xl:w-[25rem]">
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
                        active ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40"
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
                downloadTextFile(activeResult.svgContent!, "image/svg+xml", `${activeResult.id}.svg`)
              }
            >
              <Icon name="Download" className="size-3.5" />
              {t("studioDownloadSvg", {}, locale)}
            </Button>
          ) : null}
        </div>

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
  );
}
