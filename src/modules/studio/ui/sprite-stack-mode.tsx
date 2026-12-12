import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, PointerEvent as ReactPointerEvent } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../../../../server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { t } from "../../../../i18n";
import type { Locale } from "../../../../i18n";
import { rpcApi } from "../../../rpc-api";
import type { StudioRunOutput } from "../index";

export type SpriteStackModeProps = {
  projectId: string | null;
  projectPath?: string | null;
  locale: Locale;
  defaultGateway?: "openlux" | "kie" | "fal";
  onError: (cause: unknown) => void;
  onChanged: () => void;
};

const STACK_SLICE_COUNTS = [16, 24, 32] as const;

const TEXTAREA_CLASS =
  "min-h-[4.25rem] w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

const CHECKER_STYLE = {
  backgroundImage:
    "linear-gradient(45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(-45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(148,163,184,0.22) 75%), linear-gradient(-45deg, transparent 75%, rgba(148,163,184,0.22) 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
};

type StackViewMode = "rotate" | "slice" | "explode";
type StackLight = "day" | "sunset" | "night";

const VIEW_MODES: Array<{ id: StackViewMode; label: "studioStackViewRotate" | "studioStackViewSlice" | "studioStackViewExplode" }> = [
  { id: "rotate", label: "studioStackViewRotate" },
  { id: "slice", label: "studioStackViewSlice" },
  { id: "explode", label: "studioStackViewExplode" },
];

const LIGHTS: Array<{ id: StackLight; label: "studioStackLightDay" | "studioStackLightSunset" | "studioStackLightNight" }> = [
  { id: "day", label: "studioStackLightDay" },
  { id: "sunset", label: "studioStackLightSunset" },
  { id: "night", label: "studioStackLightNight" },
];

function StackTurntableCanvas({
  slicesDataUri,
  sliceCount,
  viewMode,
  light,
  angle,
  tilt,
  sliceCut,
  spread,
}: {
  slicesDataUri: string;
  sliceCount: number;
  viewMode: StackViewMode;
  light: StackLight;
  angle: number;
  tilt: number;
  sliceCut: number;
  spread: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [slicesImg, setSlicesImg] = useState<HTMLImageElement | null>(null);

  useEffect(() => {
    setSlicesImg(null);
    const img = new Image();
    img.onload = () => setSlicesImg(img);
    img.src = slicesDataUri;
    return () => {
      img.onload = null;
    };
  }, [slicesDataUri]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !slicesImg || slicesImg.naturalWidth === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const W = 480;
    const H = 480;
    canvas.width = W;
    canvas.height = H;
    ctx.clearRect(0, 0, W, H);
    ctx.imageSmoothingEnabled = false;

    const total = Math.max(1, sliceCount);
    const srcSliceW = Math.max(1, Math.floor(slicesImg.naturalWidth / total));
    const srcSliceH = slicesImg.naturalHeight;

    const fitScale = Math.min((W * 0.62) / srcSliceW, (H * 0.42) / srcSliceH);
    const dw = Math.max(1, Math.round(srcSliceW * fitScale));
    const dh = Math.max(1, Math.round(srcSliceH * fitScale));
    const cx = Math.round(W / 2);
    const baseCy = Math.round(H * 0.56);

    const gapBase = Math.max(1.5, dh * 0.055 * tilt);
    const gap = viewMode === "explode" ? gapBase * spread : gapBase;
    const totalH = gap * (total - 1);
    const angleRad = (angle * Math.PI) / 180;
    const shear = Math.sin(angleRad) * tilt * dw * 0.28;
    const squash = 1 - 0.18 * Math.abs(Math.sin(angleRad));

    const visibleFrom = viewMode === "slice" ? Math.min(total - 1, Math.max(0, sliceCut)) : 0;

    ctx.save();
    ctx.beginPath();
    ctx.ellipse(cx, baseCy + (totalH / 2) + dh * 0.42, dw * 0.52 * squash, dh * 0.12, 0, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
    ctx.fill();
    ctx.restore();

    for (let i = visibleFrom; i < total; i += 1) {
      const depthT = total <= 1 ? 0 : i / (total - 1);
      const y = baseCy + (i - (total - 1) / 2) * gap;
      const x = cx + shear * (depthT - 0.5) * 2;
      const w = Math.max(1, Math.round(dw * squash));
      ctx.drawImage(
        slicesImg,
        i * srcSliceW,
        0,
        srcSliceW,
        srcSliceH,
        Math.round(x - w / 2),
        Math.round(y - dh / 2),
        w,
        dh,
      );
      const shade = 0.12 * (1 - depthT);
      ctx.fillStyle = `rgba(0, 0, 0, ${shade.toFixed(3)})`;
      ctx.fillRect(Math.round(x - w / 2), Math.round(y - dh / 2), w, dh);
    }

    if (viewMode === "slice") {
      const cutY = baseCy + (visibleFrom - (total - 1) / 2) * gap - dh / 2;
      ctx.save();
      ctx.strokeStyle = "rgba(239, 68, 68, 0.9)";
      ctx.lineWidth = 2;
      ctx.setLineDash([8, 5]);
      ctx.beginPath();
      ctx.moveTo(cx - dw / 2 - 14, cutY);
      ctx.lineTo(cx + dw / 2 + 14, cutY);
      ctx.stroke();
      ctx.restore();
    }

    if (light === "sunset") {
      ctx.fillStyle = "rgba(255, 140, 40, 0.13)";
      ctx.fillRect(0, 0, W, H);
    } else if (light === "night") {
      ctx.fillStyle = "rgba(8, 18, 60, 0.38)";
      ctx.fillRect(0, 0, W, H);
    }
  }, [slicesImg, sliceCount, viewMode, light, angle, tilt, sliceCut, spread]);

  return <canvas ref={canvasRef} className="size-full max-h-[52vh] w-auto" />;
}

export function SpriteStackMode({
  projectId,
  projectPath = null,
  locale,
  defaultGateway = "openlux",
  onError,
  onChanged,
}: SpriteStackModeProps) {
  const rpc = useRpc<typeof rpcContract>();
  const api = useMemo(() => rpcApi(rpc), [rpc]);

  const [busy, setBusy] = useState(false);
  const [stackPrompt, setStackPrompt] = useState("");
  const [stackStyle, setStackStyle] = useState("crisp 32-bit voxel pixel art");
  const [stackSlices, setStackSlices] = useState<number>(24);
  const [stackResult, setStackResult] = useState<StudioRunOutput | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<StackViewMode>("rotate");
  const [light, setLight] = useState<StackLight>("day");
  const [autoSpin, setAutoSpin] = useState(false);
  const [angle, setAngle] = useState(24);
  const [tilt, setTilt] = useState(1);
  const [sliceCut, setSliceCut] = useState(0);
  const [spread, setSpread] = useState(2.5);
  const [carvedSlices, setCarvedSlices] = useState<number>(24);
  const dragRef = useRef<{ x: number; angle: number } | null>(null);

  useEffect(() => {
    if (!autoSpin) return;
    const timer = window.setInterval(() => {
      setAngle((current) => (current + 2) % 360);
    }, 50);
    return () => window.clearInterval(timer);
  }, [autoSpin]);

  const effectiveSliceCount = carvedSlices;

  const runSpriteStack = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || stackPrompt.trim() === "") return;
    setBusy(true);
    try {
      const combinedPrompt = stackStyle.trim()
        ? `${stackPrompt.trim()} (${stackStyle.trim()})`
        : stackPrompt.trim();
      const result = await api.studio_run({
        mode: "sprite-stack",
        prompt: combinedPrompt,
        projectId: projectId ?? undefined,
        ...(projectPath ? { projectPath } : {}),
        gateway: defaultGateway,
        transparent: true,
        thinkingLevel: "high",
        sliceCount: stackSlices,
      });
      setStackResult(result);
      setCarvedSlices(stackSlices);
      setSliceCut(0);
      onChanged();
    } catch (cause) {
      onError(cause);
    } finally {
      setBusy(false);
    }
  };

  const copyPath = (value: string) => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopiedPath(value);
      window.setTimeout(() => setCopiedPath((cur) => (cur === value ? null : cur)), 1500);
    }).catch(() => setCopiedPath(null));
  };

  const onTurntablePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { x: event.clientX, angle };
  };

  const onTurntablePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.x;
    setAngle(((drag.angle + dx * 0.5) % 360 + 360) % 360);
  };

  const onTurntablePointerUp = () => {
    dragRef.current = null;
  };

  const quadrants: Array<{ key: "studioStackViewTop" | "studioStackViewSide" | "studioStackViewFront" | "studioStackViewBack"; position: string }> = [
    { key: "studioStackViewTop", position: "left top" },
    { key: "studioStackViewFront", position: "right top" },
    { key: "studioStackViewSide", position: "left bottom" },
    { key: "studioStackViewBack", position: "right bottom" },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <div className="flex min-h-0 w-full shrink-0 flex-col gap-4 overflow-y-auto border-b border-border bg-background p-3 lg:w-[380px] lg:border-b-0 lg:border-r">
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">{t("studioStackOrthoStep", {}, locale)}</h3>
          <div className="grid grid-cols-2 gap-1.5">
            {quadrants.map((cell) => (
              <div key={cell.key} className="relative aspect-square overflow-hidden rounded-md border border-border">
                {stackResult ? (
                  <div
                    className="size-full"
                    style={{
                      backgroundImage: `url("${stackResult.dataUri}")`,
                      backgroundSize: "200% 200%",
                      backgroundPosition: cell.position,
                      backgroundRepeat: "no-repeat",
                    }}
                  />
                ) : (
                  <div
                    className="flex size-full items-center justify-center border border-dashed border-border"
                    style={CHECKER_STYLE}
                  >
                    <span className="text-[10px] font-semibold text-muted-foreground">
                      {t(cell.key, {}, locale)}
                    </span>
                  </div>
                )}
                <span className="pointer-events-none absolute left-1 top-1 rounded bg-background/85 px-1 py-px text-[10px] font-semibold">
                  {t(cell.key, {}, locale)}
                </span>
              </div>
            ))}
          </div>
          <textarea
            className={TEXTAREA_CLASS}
            rows={2}
            value={stackPrompt}
            placeholder={t("studioStackObjectPlaceholder", {}, locale)}
            onChange={(event) => setStackPrompt(event.target.value)}
          />
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-muted-foreground">{t("studioStackStyle", {}, locale)}</span>
            <Input
              value={stackStyle}
              placeholder={t("studioStackStylePlaceholder", {}, locale)}
              onChange={(event) => setStackStyle(event.target.value)}
            />
          </label>
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">{t("studioStackCarveStep", {}, locale)}</h3>
          <div className="flex flex-col gap-1 text-xs">
            <span className="text-muted-foreground">{t("studioStackSlices", {}, locale)}</span>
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
          <form onSubmit={(e) => void runSpriteStack(e)}>
            <Button type="submit" className="w-full" disabled={busy || stackPrompt.trim() === ""}>
              {busy ? (
                <Icon name="Loading" className="size-4 animate-spin" />
              ) : (
                <Icon name="Layers" className="size-4" />
              )}
              {busy ? t("studioRunning", {}, locale) : t("studioStackGenerate", {}, locale)}
            </Button>
          </form>
          {stackResult?.warnings && stackResult.warnings.length > 0 ? (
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
        </section>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
          <div className="flex flex-wrap items-center gap-1" role="group">
            {VIEW_MODES.map((item) => (
              <Button
                key={item.id}
                type="button"
                size="sm"
                variant={viewMode === item.id ? "secondary" : "ghost"}
                className="h-7 px-2 text-xs"
                onClick={() => setViewMode(item.id)}
              >
                {t(item.label, {}, locale)}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex items-center gap-1" role="group">
              {LIGHTS.map((item) => (
                <Button
                  key={item.id}
                  type="button"
                  size="sm"
                  variant={light === item.id ? "secondary" : "ghost"}
                  className="h-7 px-2 text-xs"
                  onClick={() => setLight(item.id)}
                >
                  {t(item.label, {}, locale)}
                </Button>
              ))}
            </div>
            <Button
              type="button"
              size="sm"
              variant={autoSpin ? "secondary" : "outline"}
              className="h-7 px-2 text-xs"
              aria-pressed={autoSpin}
              onClick={() => setAutoSpin((v) => !v)}
            >
              {autoSpin ? <Icon name="Pause" className="size-3.5" /> : <Icon name="Play" className="size-3.5" />}
              {t("studioStackAutoSpin", {}, locale)}
            </Button>
            <span className="text-[11px] tabular-nums text-muted-foreground">
              {t("studioStackAngleLabel", {}, locale)} {Math.round(angle)}° · {t("studioStackTiltLabel", {}, locale)}{" "}
              {tilt.toFixed(2)}
            </span>
          </div>
        </div>

        <div
          className="relative flex min-h-[20rem] flex-1 cursor-ew-resize items-center justify-center overflow-auto bg-gradient-to-b from-muted/40 to-muted/80 p-4"
          onPointerDown={onTurntablePointerDown}
          onPointerMove={onTurntablePointerMove}
          onPointerUp={onTurntablePointerUp}
          onPointerLeave={onTurntablePointerUp}
        >
          {stackResult?.stackSlicesDataUri ? (
            <StackTurntableCanvas
              slicesDataUri={stackResult.stackSlicesDataUri}
              sliceCount={effectiveSliceCount}
              viewMode={viewMode}
              light={light}
              angle={angle}
              tilt={tilt}
              sliceCut={sliceCut}
              spread={spread}
            />
          ) : stackResult ? (
            <div className="relative mx-auto w-full max-w-lg overflow-hidden rounded-lg border border-border" style={CHECKER_STYLE}>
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
          ) : (
            <div className="flex flex-col items-center gap-2 text-center">
              <Icon name="Layers" className="size-9 text-muted-foreground/60" />
              <p className="text-sm font-medium text-muted-foreground">
                {t("studioStackEmptyCanvas", {}, locale)}
              </p>
              <p className="max-w-xs text-xs text-muted-foreground">
                {t("studioStackEmptyCanvasHint", {}, locale)}
              </p>
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-3 border-t border-border px-3 py-2 text-xs">
          <label className="flex min-w-36 flex-1 items-center gap-2">
            <span className="shrink-0 text-muted-foreground">{t("studioStackTiltLabel", {}, locale)}</span>
            <input
              type="range"
              min={0.3}
              max={1.5}
              step={0.05}
              value={tilt}
              className="w-full"
              onChange={(event) => setTilt(Number(event.target.value))}
            />
          </label>
          {viewMode === "slice" ? (
            <label className="flex min-w-36 flex-1 items-center gap-2">
              <span className="shrink-0 text-muted-foreground">{t("studioStackViewSlice", {}, locale)}</span>
              <input
                type="range"
                min={0}
                max={Math.max(0, effectiveSliceCount - 1)}
                step={1}
                value={Math.min(sliceCut, Math.max(0, effectiveSliceCount - 1))}
                className="w-full"
                onChange={(event) => setSliceCut(Number(event.target.value))}
              />
            </label>
          ) : null}
          {viewMode === "explode" ? (
            <label className="flex min-w-36 flex-1 items-center gap-2">
              <span className="shrink-0 text-muted-foreground">{t("studioStackViewExplode", {}, locale)}</span>
              <input
                type="range"
                min={1}
                max={6}
                step={0.1}
                value={spread}
                className="w-full"
                onChange={(event) => setSpread(Number(event.target.value))}
              />
            </label>
          ) : null}
        </div>

        <div className="grid shrink-0 gap-2 border-t border-border bg-background/95 px-3 py-2 sm:grid-cols-3">
          {stackResult?.stackSlicesPath ? (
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
          {stackResult?.stackNormalsDataUri ? (
            <div className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-xs">
              <div className="min-w-0">
                <div className="font-medium">normals.png</div>
                <div className="truncate text-muted-foreground">{stackResult.id}</div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 shrink-0 px-2 text-xs"
                aria-label={t("studioDownloadPng", {}, locale)}
                onClick={() => {
                  const link = document.createElement("a");
                  link.href = stackResult.stackNormalsDataUri!;
                  link.download = `normals-${stackResult.id}.png`;
                  document.body.appendChild(link);
                  link.click();
                  link.remove();
                }}
              >
                <Icon name="Download" className="size-3.5" />
                {t("studioDownloadPng", {}, locale)}
              </Button>
            </div>
          ) : null}
          {stackResult?.stackViewerPath ? (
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
      </div>
    </div>
  );
}

