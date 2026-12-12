import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../../../../server";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { t } from "../../../../i18n";
import type { I18nKey, Locale } from "../../../../i18n";
import { fileToBase64 } from "../../../../lib/files";
import { rpcApi } from "../../../rpc-api";
import {
  computeSpriteGridDimensions,
  type SpriteAtlas,
  type SpriteLayout,
  type SpriteViewpoint,
  type StudioLayerItem,
  type StudioRunOutput,
} from "../index";

export type GalleryItem = {
  id: string;
  projectId: string;
  prompt: string;
  width?: number;
  height?: number;
};

export type SpritesModeProps = {
  projectId: string | null;
  projectPath?: string | null;
  locale: Locale;
  defaultGateway?: "openlux" | "kie" | "fal";
  galleryItems?: GalleryItem[];
  galleryThumbs?: Record<string, string>;
  onError: (cause: unknown) => void;
  onChanged: () => void;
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

const TEXTAREA_CLASS =
  "min-h-[4.25rem] w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
const SELECT_CLASS = "h-8 rounded-md border border-input bg-background px-2 text-xs";

const CHECKER_STYLE = {
  backgroundImage:
    "linear-gradient(45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(-45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(148,163,184,0.22) 75%), linear-gradient(-45deg, transparent 75%, rgba(148,163,184,0.22) 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
};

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

function extFromMimeType(mimeType?: string): string {
  const normalized = (mimeType ?? "").toLowerCase().split(";")[0]?.trim();
  if (normalized === "image/jpeg" || normalized === "image/jpg") return "jpg";
  if (normalized === "image/webp") return "webp";
  if (normalized === "image/svg+xml") return "svg";
  return "png";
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

function SpritePlayerCanvas({
  dataUri,
  atlasJson,
  frames,
  layout,
  fps,
  playing,
  onionSkin,
  zoom2x,
}: {
  dataUri: string;
  atlasJson?: string;
  frames: number;
  layout: SpriteLayout;
  fps: number;
  playing: boolean;
  onionSkin: boolean;
  zoom2x: boolean;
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

    const frameRect = (index: number) => {
      let sx = 0;
      let sy = 0;
      let sw = imageEl.naturalWidth;
      let sh = imageEl.naturalHeight;
      if (atlasRects && atlasRects[index]) {
        const rect = atlasRects[index]!;
        sx = rect.x;
        sy = rect.y;
        sw = rect.w;
        sh = rect.h;
      } else if (layout === "row") {
        sw = Math.max(1, Math.floor(imageEl.naturalWidth / totalFrames));
        sx = sw * index;
      } else {
        const { rows, cols } = computeSpriteGridDimensions(totalFrames);
        sw = Math.max(1, Math.floor(imageEl.naturalWidth / cols));
        sh = Math.max(1, Math.floor(imageEl.naturalHeight / rows));
        sx = (index % cols) * sw;
        sy = Math.floor(index / cols) * sh;
      }
      return { sx, sy, sw, sh };
    };

    const size = zoom2x ? 384 : 192;
    canvas.width = size;
    canvas.height = size;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = false;

    const drawFrame = (index: number, alpha: number) => {
      const { sx, sy, sw, sh } = frameRect(index);
      const scale = Math.min(canvas.width / sw, canvas.height / sh);
      const dw = Math.max(1, Math.round(sw * scale));
      const dh = Math.max(1, Math.round(sh * scale));
      const dx = Math.round((canvas.width - dw) / 2);
      const dy = Math.round((canvas.height - dh) / 2);
      ctx.globalAlpha = alpha;
      ctx.drawImage(imageEl, sx, sy, sw, sh, dx, dy, dw, dh);
      ctx.globalAlpha = 1;
    };

    if (onionSkin && totalFrames > 1) {
      const prevIndex = (safeIndex - 1 + totalFrames) % totalFrames;
      drawFrame(prevIndex, 0.28);
    }
    drawFrame(safeIndex, 1);
  }, [imageEl, atlasRects, safeIndex, layout, totalFrames, onionSkin, zoom2x]);

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div
        className={`flex items-center justify-center overflow-hidden rounded-lg border border-border ${
          zoom2x ? "size-64" : "size-48"
        }`}
        style={CHECKER_STYLE}
      >
        <canvas ref={canvasRef} className={zoom2x ? "size-64" : "size-48"} />
      </div>
      <span className="text-[11px] tabular-nums text-muted-foreground">
        {safeIndex + 1} / {totalFrames}
      </span>
    </div>
  );
}

export function SpritesMode({
  projectId,
  projectPath = null,
  locale,
  defaultGateway = "openlux",
  galleryItems = [],
  galleryThumbs = {},
  onError,
  onChanged,
}: SpritesModeProps) {
  const rpc = useRpc<typeof rpcContract>();
  const api = useMemo(() => rpcApi(rpc), [rpc]);

  const [busy, setBusy] = useState(false);
  const [backdrop, setBackdrop] = useState<"checker" | "dark">("checker");
  const [spritePrompt, setSpritePrompt] = useState("");
  const [spriteRefUri, setSpriteRefUri] = useState<string | null>(null);
  const [spriteViewpoint, setSpriteViewpoint] = useState<SpriteViewpoint>("platformer");
  const [spriteAction, setSpriteAction] = useState<string>("walk");
  const [spriteFrames, setSpriteFrames] = useState<number>(4);
  const [spriteLayout, setSpriteLayout] = useState<SpriteLayout>("row");
  const [spriteExactStrip, setSpriteExactStrip] = useState(false);
  const [spriteFps, setSpriteFps] = useState(8);
  const [spritePlaying, setSpritePlaying] = useState(true);
  const [onionSkin, setOnionSkin] = useState(false);
  const [zoom2x, setZoom2x] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [galleryBusyId, setGalleryBusyId] = useState<string | null>(null);
  const [spriteResult, setSpriteResult] = useState<{
    result: StudioRunOutput;
    pngFilename: string;
    atlasFilename: string;
    frames: number;
    layout: SpriteLayout;
  } | null>(null);
  const [editedFrames, setEditedFrames] = useState<Record<string, string>>({});
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [frameEditPrompt, setFrameEditPrompt] = useState("");
  const [frameBusy, setFrameBusy] = useState(false);
  const spriteRefUpload = useRef<HTMLInputElement>(null);

  const handleSpriteRefUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const base64 = await fileToBase64(file);
    setSpriteRefUri(`data:${file.type || "image/png"};base64,${base64}`);
  };

  const pickFromGallery = async (item: GalleryItem) => {
    if (galleryBusyId) return;
    setGalleryBusyId(item.id);
    try {
      const preview = await api.generation_preview({
        id: item.id,
        projectId: item.projectId,
        variant: "full",
      });
      setSpriteRefUri(`data:${preview.mimeType};base64,${preview.base64}`);
      setGalleryOpen(false);
    } catch (cause) {
      onError(cause);
    } finally {
      setGalleryBusyId(null);
    }
  };

  const runSprites = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || spritePrompt.trim() === "") return;
    setBusy(true);
    try {
      const exactStripSize = spriteExactStrip ? `${spriteFrames * 256}x256` : undefined;
      const resolvedLayout: SpriteLayout = spriteExactStrip ? "row" : spriteLayout;
      const result = await api.studio_run({
        mode: "sprites-2d",
        prompt: spritePrompt.trim(),
        projectId: projectId ?? undefined,
        ...(projectPath ? { projectPath } : {}),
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
      setEditedFrames({});
      setSelectedFrameId(null);
      setFrameEditPrompt("");
      onChanged();
    } catch (cause) {
      onError(cause);
    } finally {
      setBusy(false);
    }
  };

  const frames: StudioLayerItem[] = useMemo(() => {
    if (!spriteResult) return [];
    const base =
      spriteResult.result.layers && spriteResult.result.layers.length > 0
        ? spriteResult.result.layers
        : [
            {
              id: "frame-0",
              label: "frame 1",
              path: spriteResult.result.path,
              mimeType: spriteResult.result.mimeType,
              dataUri: spriteResult.result.dataUri,
              width: spriteResult.result.width,
              height: spriteResult.result.height,
            } satisfies StudioLayerItem,
          ];
    return base.map((frame) =>
      editedFrames[frame.id] ? { ...frame, dataUri: editedFrames[frame.id]! } : frame,
    );
  }, [spriteResult, editedFrames]);

  const selectedFrame = frames.find((frame) => frame.id === selectedFrameId) ?? null;

  const redrawFrame = async () => {
    if (!selectedFrame || frameBusy || busy || frameEditPrompt.trim() === "") return;
    setFrameBusy(true);
    try {
      const result = await api.studio_run({
        mode: "chat-layers",
        prompt: frameEditPrompt.trim(),
        projectId: projectId ?? undefined,
        ...(projectPath ? { projectPath } : {}),
        gateway: defaultGateway,
        transparent: true,
        thinkingLevel: "high",
        sourceDataUris: [selectedFrame.dataUri],
      });
      setEditedFrames((prev) => ({ ...prev, [selectedFrame.id]: result.dataUri }));
      setFrameEditPrompt("");
      onChanged();
    } catch (cause) {
      onError(cause);
    } finally {
      setFrameBusy(false);
    }
  };

  const stageStyle =
    backdrop === "checker"
      ? { ...CHECKER_STYLE, backgroundColor: undefined }
      : undefined;
  const stageClass =
    backdrop === "checker" ? "bg-muted/30" : "bg-zinc-950";

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <div className="flex min-h-0 w-full shrink-0 flex-col gap-3 overflow-y-auto border-b border-border bg-background p-3 lg:w-[360px] lg:border-b-0 lg:border-r">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => spriteRefUpload.current?.click()}>
            <Icon name="Plus" className="size-3.5" />
            {t("studioSpritesRef", {}, locale)}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setGalleryOpen(true)}>
            <Icon name="GridView" className="size-3.5" />
            {t("studioSpritesFromGallery", {}, locale)}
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

        <label className="flex flex-col gap-1 text-xs">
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

        <label className="flex flex-col gap-1 text-xs">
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

        <div className="flex flex-col gap-1 text-xs" role="group" aria-label={t("studioSpritesFrames", {}, locale)}>
          <span className="text-muted-foreground">{t("studioSpritesFrames", {}, locale)}</span>
          <div className="flex gap-1">
            {SPRITE_FRAME_COUNTS.map((count) => (
              <Button
                key={count}
                type="button"
                size="sm"
                variant={spriteFrames === count ? "default" : "outline"}
                className="h-7 px-2.5 text-xs"
                onClick={() => setSpriteFrames(count)}
              >
                {count}
              </Button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1.5 text-xs">
          <span className="text-muted-foreground">{t("studioSpritesPreview", {}, locale)}</span>
          <div className="flex gap-1">
            {(["row", "grid"] as const).map((nextLayout) => (
              <Button
                key={nextLayout}
                type="button"
                size="sm"
                variant={spriteLayout === nextLayout && !spriteExactStrip ? "secondary" : "ghost"}
                className="h-7 px-2 text-xs"
                disabled={spriteExactStrip}
                onClick={() => setSpriteLayout(nextLayout)}
              >
                {nextLayout === "row"
                  ? t("studioSpritesLayoutRow", {}, locale)
                  : t("studioSpritesGrid", {}, locale)}
              </Button>
            ))}
          </div>
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={spriteExactStrip}
              onChange={(event) => setSpriteExactStrip(event.target.checked)}
            />
            {t("studioSpritesStrip", {}, locale)}
          </label>
        </div>

        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => void runSprites(e)}
        >
          <textarea
            className={TEXTAREA_CLASS}
            rows={3}
            value={spritePrompt}
            placeholder={t("studioSpritesPromptPlaceholder", {}, locale)}
            onChange={(event) => setSpritePrompt(event.target.value)}
          />
          <Button type="submit" disabled={busy || spritePrompt.trim() === ""}>
            {busy ? (
              <Icon name="Loading" className="size-4 animate-spin" />
            ) : (
              <Icon name="GridView" className="size-4" />
            )}
            {busy ? t("studioRunning", {}, locale) : t("studioRun", {}, locale)}
          </Button>
        </form>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
          <div className="flex flex-wrap items-center gap-1" role="group">
            {(["checker", "dark"] as const).map((bg) => (
              <Button
                key={bg}
                type="button"
                size="sm"
                variant={backdrop === bg ? "secondary" : "ghost"}
                className="h-7 px-2 text-xs"
                onClick={() => setBackdrop(bg)}
              >
                {t(bg === "checker" ? "studioBackdropChecker" : "studioBackdropDark", {}, locale)}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              disabled={!spriteResult}
              onClick={() => setSpritePlaying((v) => !v)}
            >
              <Icon name={spritePlaying ? "Pause" : "Play"} className="size-3.5" />
              {spritePlaying ? t("studioSpritesPause", {}, locale) : t("studioSpritesPlay", {}, locale)}
            </Button>
            <label className="flex items-center gap-1.5 text-xs">
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {spriteFps} {t("studioSpritesFps", {}, locale)}
              </span>
              <input
                type="range"
                min={2}
                max={24}
                value={spriteFps}
                className="w-20"
                aria-label={t("studioSpritesFps", {}, locale)}
                onChange={(event) => setSpriteFps(Number(event.target.value))}
              />
            </label>
            <Button
              type="button"
              size="sm"
              variant={zoom2x ? "secondary" : "outline"}
              className="h-7 px-2 text-xs"
              aria-pressed={zoom2x}
              onClick={() => setZoom2x((v) => !v)}
            >
              {t("studioSpritesZoom2x", {}, locale)}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={onionSkin ? "secondary" : "outline"}
              className="h-7 px-2 text-xs"
              aria-pressed={onionSkin}
              onClick={() => setOnionSkin((v) => !v)}
            >
              {t("studioSpritesOnionSkin", {}, locale)}
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={!spriteResult}
              onClick={() => {
                if (!spriteResult) return;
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
          </div>
        </div>

        <div
          className={`flex min-h-[20rem] flex-1 items-center justify-center overflow-auto p-4 ${stageClass}`}
          style={stageStyle}
        >
          {spriteResult?.result.warnings && spriteResult.result.warnings.length > 0 ? (
            <p className="mx-3 mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-700" role="status">
              {spriteResult.result.warnings.join("; ")}
            </p>
          ) : null}
          {spriteResult ? (
            <div className="flex flex-col items-center gap-3">
              <SpritePlayerCanvas
                dataUri={spriteResult.result.dataUri}
                atlasJson={spriteResult.result.atlasJson}
                frames={spriteResult.frames}
                layout={spriteResult.layout}
                fps={spriteFps}
                playing={spritePlaying}
                onionSkin={onionSkin}
                zoom2x={zoom2x}
              />
              <div className="max-h-56 overflow-auto rounded-lg border border-border/60 p-2" style={CHECKER_STYLE}>
                <img
                  src={spriteResult.result.dataUri}
                  alt={spritePrompt}
                  className="mx-auto max-h-52 w-auto object-contain"
                />
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2 text-center">
              <Icon name="GridView" className="size-9 text-muted-foreground/60" />
              <p className="text-sm font-medium text-muted-foreground">
                {t("studioSpritesEmptyCanvas", {}, locale)}
              </p>
              <p className="max-w-xs text-xs text-muted-foreground">
                {t("studioSpritesEmptyCanvasHint", {}, locale)}
              </p>
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-col gap-1.5 border-t border-border bg-background/95 px-3 py-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t("studioSpritesFramesHeading", {}, locale)}
            {frames.length > 0 ? ` (${frames.length})` : ""}
          </span>
          {frames.length > 0 ? (
            <div className="flex items-start gap-2 overflow-x-auto pb-1">
              {frames.map((frame, index) => {
                const selected = selectedFrameId === frame.id;
                return (
                  <button
                    key={frame.id}
                    type="button"
                    className={`flex shrink-0 flex-col items-center gap-1 rounded-md border p-1.5 ${
                      selected ? "border-primary bg-primary/5" : "border-border hover:border-muted-foreground"
                    }`}
                    onClick={() => setSelectedFrameId(selected ? null : frame.id)}
                  >
                    <img
                      src={frame.dataUri}
                      alt={frame.label || `frame ${index + 1}`}
                      className="size-16 rounded object-contain"
                      style={CHECKER_STYLE}
                    />
                    <span className="max-w-[5rem] truncate text-[10px] text-muted-foreground">
                      {frame.label || `#${index + 1}`}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
          {selectedFrame ? (
            <div className="flex flex-col gap-1.5 rounded-md border border-primary/40 bg-primary/5 p-2">
              <div className="flex flex-wrap items-center gap-2">
                <img
                  src={selectedFrame.dataUri}
                  alt={selectedFrame.label}
                  className="size-10 rounded object-contain"
                  style={CHECKER_STYLE}
                />
                <span className="text-xs font-medium">{selectedFrame.label}</span>
              </div>
              <div className="flex flex-col gap-1.5 sm:flex-row">
                <input
                  className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs"
                  value={frameEditPrompt}
                  placeholder={t("studioSpritesFrameEditPlaceholder", {}, locale)}
                  onChange={(event) => setFrameEditPrompt(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void redrawFrame();
                    }
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  className="h-8 shrink-0 px-2 text-xs"
                  disabled={frameBusy || busy || frameEditPrompt.trim() === ""}
                  onClick={() => void redrawFrame()}
                >
                  {frameBusy ? (
                    <Icon name="Loading" className="size-3.5 animate-spin" />
                  ) : (
                    <Icon name="Edit" className="size-3.5" />
                  )}
                  {t("studioSpritesRedrawFrame", {}, locale)}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {galleryOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={t("studioSpritesPickGalleryTitle", {}, locale)}
          onClick={() => setGalleryOpen(false)}
        >
          <Card
            className="flex max-h-[80vh] w-full max-w-2xl flex-col gap-3 p-4"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium">{t("studioSpritesPickGalleryTitle", {}, locale)}</h3>
              <Button type="button" size="icon" variant="ghost" className="size-7" onClick={() => setGalleryOpen(false)}>
                <Icon name="X" className="size-4" />
              </Button>
            </div>
            {galleryItems.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("studioSpritesEmptyCanvasHint", {}, locale)}</p>
            ) : (
              <div className="grid min-h-0 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
                {galleryItems.map((item) => {
                  const thumb = galleryThumbs[item.id];
                  const busyItem = galleryBusyId === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={busyItem}
                      className="group flex flex-col overflow-hidden rounded-md border border-border text-left hover:border-primary disabled:opacity-60"
                      title={item.prompt}
                      onClick={() => void pickFromGallery(item)}
                    >
                      {thumb ? (
                        <img src={thumb} alt={item.prompt} className="aspect-square w-full object-cover" />
                      ) : (
                        <span className="flex aspect-square w-full items-center justify-center bg-muted p-1 text-center text-[10px] text-muted-foreground">
                          {busyItem ? <Icon name="Loading" className="size-4 animate-spin" /> : item.prompt}
                        </span>
                      )}
                      <span className="truncate px-1 py-0.5 text-[10px] text-muted-foreground">
                        {item.width && item.height ? `${item.width}x${item.height} · ` : ""}
                        {(item.prompt || item.id).slice(0, 40)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      ) : null}
    </div>
  );
}
