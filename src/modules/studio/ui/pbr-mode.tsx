import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../../../../server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { t } from "../../../../i18n";
import type { I18nKey, Locale } from "../../../../i18n";
import { rpcApi } from "../../../rpc-api";
import type { PbrWave2Map, StudioLayerItem, StudioRunOutput, ThinkingLevel } from "../index";

export type PbrModeProps = {
  projectId: string | null;
  projectPath?: string | null;
  locale: Locale;
  defaultGateway?: "openlux" | "kie" | "fal";
  onError: (cause: unknown) => void;
  onChanged: () => void;
};

type PbrMapKey = "albedo" | "mask" | "normal" | "depth" | "roughness";
type PbrResolution = "1K" | "2K" | "4K";
const PBR_RESOLUTIONS: PbrResolution[] = ["1K", "2K", "4K"];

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

function extFromMimeType(mimeType?: string): string {
  const normalized = (mimeType ?? "").toLowerCase().split(";")[0]?.trim();
  if (normalized === "image/jpeg" || normalized === "image/jpg") return "jpg";
  if (normalized === "image/webp") return "webp";
  if (normalized === "image/svg+xml") return "svg";
  return "png";
}

const WAVE2_MAPS: Array<{ id: PbrWave2Map; label: I18nKey }> = [
  { id: "normal", label: "studioPbrNormal" },
  { id: "depth", label: "studioPbrDepth" },
  { id: "roughness", label: "studioPbrRoughness" },
];

const ALL_MAP_KEYS: PbrMapKey[] = ["albedo", "normal", "depth", "roughness", "mask"];

const MAP_LABEL: Record<PbrMapKey, I18nKey> = {
  albedo: "studioPbrAlbedo",
  mask: "studioPbrMask",
  normal: "studioPbrNormal",
  depth: "studioPbrDepth",
  roughness: "studioPbrRoughness",
};

export function PbrMode({
  projectId,
  projectPath = null,
  locale,
  defaultGateway = "openlux",
  onError,
  onChanged,
}: PbrModeProps) {
  const rpc = useRpc<typeof rpcContract>();
  const api = useMemo(() => rpcApi(rpc), [rpc]);

  const [busy, setBusy] = useState(false);
  const [backdrop, setBackdrop] = useState<"checker" | "dark">("checker");
  const [pbrPrompt, setPbrPrompt] = useState("");
  const [pbrSelectedMaps, setPbrSelectedMaps] = useState<PbrWave2Map[]>(["normal", "depth", "roughness"]);
  const [pbrResolution, setPbrResolution] = useState<PbrResolution>("2K");
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>("high");
  const [pbrResult, setPbrResult] = useState<StudioRunOutput | null>(null);
  const [activePbrMap, setActivePbrMap] = useState<PbrMapKey>("albedo");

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
    try {
      const result = await api.studio_run({
        mode: "pbr-decals",
        prompt: pbrPrompt.trim(),
        projectId: projectId ?? undefined,
        ...(projectPath ? { projectPath } : {}),
        gateway: defaultGateway,
        transparent: true,
        thinkingLevel,
        resolution: pbrResolution,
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

  const pbrEntries = useMemo<Array<{ key: PbrMapKey; item: StudioLayerItem }>>(() => {
    if (!pbrResult) return [];
    const maps = pbrResult.pbrMaps;
    const out: Array<{ key: PbrMapKey; item: StudioLayerItem }> = [];
    if (maps?.albedo) {
      out.push({ key: "albedo", item: maps.albedo });
    } else {
      out.push({
        key: "albedo",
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
    if (maps?.normal) out.push({ key: "normal", item: maps.normal });
    if (maps?.depth) out.push({ key: "depth", item: maps.depth });
    if (maps?.roughness) out.push({ key: "roughness", item: maps.roughness });
    if (maps?.mask) out.push({ key: "mask", item: maps.mask });
    return out;
  }, [pbrResult]);

  const activePbrEntry = pbrEntries.find((entry) => entry.key === activePbrMap) ?? pbrEntries[0] ?? null;

  const mapByKey = useMemo(() => {
    const lookup = new Map<PbrMapKey, StudioLayerItem>();
    for (const entry of pbrEntries) lookup.set(entry.key, entry.item);
    return lookup;
  }, [pbrEntries]);

  const stageStyle = backdrop === "checker" ? CHECKER_STYLE : undefined;
  const stageClass = backdrop === "checker" ? "bg-muted/30" : "bg-zinc-950";

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <div className="flex min-h-0 w-full shrink-0 flex-col gap-3 overflow-y-auto border-b border-border bg-background p-3 lg:w-[380px] lg:border-b-0 lg:border-r">
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">{t("studioPbrMapsHeading", {}, locale)}</span>
          <textarea
            className={TEXTAREA_CLASS}
            rows={3}
            value={pbrPrompt}
            placeholder={t("studioPbrPromptPlaceholder", {}, locale)}
            onChange={(event) => setPbrPrompt(event.target.value)}
          />
        </label>

        <div className="flex flex-col gap-1.5 text-xs">
          <span className="text-muted-foreground">{t("studioPbrSelectMaps", {}, locale)}</span>
          <label className="flex cursor-not-allowed items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1.5">
            <input type="checkbox" checked disabled />
            <span className="font-medium">{t("studioPbrAlbedo", {}, locale)}</span>
            <span className="ml-auto text-[11px] text-muted-foreground">
              {t("studioPbrMapIncluded", {}, locale)}
            </span>
          </label>
          {WAVE2_MAPS.map((map) => (
            <label
              key={map.id}
              className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-2.5 py-1.5 hover:border-muted-foreground"
            >
              <input
                type="checkbox"
                checked={pbrSelectedMaps.includes(map.id)}
                onChange={() => togglePbrMap(map.id)}
              />
              <span>{t(map.label, {}, locale)}</span>
            </label>
          ))}
          <label className="flex cursor-not-allowed items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1.5">
            <input type="checkbox" checked disabled />
            <span className="font-medium">{t("studioPbrMask", {}, locale)}</span>
            <span className="ml-auto text-[11px] text-muted-foreground">
              {t("studioPbrMaskFree", {}, locale)}
            </span>
          </label>
        </div>

        <div className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">{t("studioPbrResolution", {}, locale)}</span>
          <div className="flex gap-1">
            {PBR_RESOLUTIONS.map((res) => (
              <Button
                key={res}
                type="button"
                size="sm"
                variant={pbrResolution === res ? "default" : "outline"}
                className="h-7 px-2.5 text-xs"
                onClick={() => setPbrResolution(res)}
              >
                {res}
              </Button>
            ))}
          </div>
        </div>

        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">{t("studioThinking", {}, locale)}</span>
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

        <form onSubmit={(e) => void runPbrDecals(e)}>
          <Button type="submit" className="w-full" disabled={busy || pbrPrompt.trim() === ""}>
            {busy ? (
              <Icon name="Loading" className="size-4 animate-spin" />
            ) : (
              <Icon name="Palette" className="size-4" />
            )}
            {busy
              ? t("studioRunning", {}, locale)
              : t("studioPbrGenerate", { count: 2 + pbrSelectedMaps.length }, locale)}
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
          <div className="flex flex-wrap items-center gap-1" role="tablist">
            {ALL_MAP_KEYS.map((key) => {
              const available = mapByKey.has(key);
              return (
                <Button
                  key={key}
                  type="button"
                  size="sm"
                  role="tab"
                  aria-selected={activePbrEntry?.key === key}
                  variant={activePbrEntry?.key === key ? "default" : "outline"}
                  className="h-7 px-2 text-xs"
                  disabled={!available}
                  onClick={() => setActivePbrMap(key)}
                >
                  {t(MAP_LABEL[key], {}, locale)}
                </Button>
              );
            })}
          </div>
          <div className="flex gap-1.5">
            {activePbrEntry ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs"
                onClick={() =>
                  triggerDownload(
                    activePbrEntry.item.dataUri,
                    `pbr-${activePbrEntry.key}-${pbrResult!.id}.${extFromMimeType(activePbrEntry.item.mimeType)}`,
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
              className="h-7 px-2 text-xs"
              disabled={pbrEntries.length === 0}
              onClick={() => {
                pbrEntries.forEach((entry, index) => {
                  const ext = extFromMimeType(entry.item.mimeType);
                  window.setTimeout(() => {
                    triggerDownload(entry.item.dataUri, `pbr-${entry.key}-${pbrResult!.id}.${ext}`);
                  }, index * 150);
                });
              }}
            >
              <Icon name="Download" className="size-3.5" />
              {t("studioPbrDownloadAll", {}, locale)}
            </Button>
          </div>
        </div>

        <div
          className={`flex min-h-[20rem] flex-1 items-center justify-center overflow-auto p-4 ${stageClass}`}
          style={stageStyle}
        >
          {activePbrEntry ? (
            <img
              src={activePbrEntry.item.dataUri}
              alt={t(MAP_LABEL[activePbrEntry.key], {}, locale)}
              className="max-h-[52vh] w-auto rounded object-contain"
            />
          ) : (
            <div className="flex flex-col items-center gap-2 text-center">
              <Icon name="Palette" className="size-9 text-muted-foreground/60" />
              <p className="text-sm font-medium text-muted-foreground">
                {t("studioPbrEmptyCanvas", {}, locale)}
              </p>
              <p className="max-w-xs text-xs text-muted-foreground">
                {t("studioPbrEmptyCanvasHint", {}, locale)}
              </p>
            </div>
          )}
        </div>

        <div className="grid shrink-0 grid-cols-2 gap-2 border-t border-border bg-background/95 px-3 py-2 sm:grid-cols-5">
          {ALL_MAP_KEYS.map((key) => {
            const item = mapByKey.get(key);
            const selected = activePbrEntry?.key === key;
            return (
              <button
                key={key}
                type="button"
                disabled={!item}
                className={`flex flex-col overflow-hidden rounded-md border p-1 text-left ${
                  selected
                    ? "border-primary ring-1 ring-primary"
                    : "border-border hover:border-muted-foreground"
                } disabled:cursor-default disabled:opacity-55`}
                onClick={() => item && setActivePbrMap(key)}
              >
                {item ? (
                  <img
                    src={item.dataUri}
                    alt={t(MAP_LABEL[key], {}, locale)}
                    className="aspect-square w-full rounded object-cover"
                    style={key === "albedo" ? CHECKER_STYLE : undefined}
                  />
                ) : (
                  <span
                    className="flex aspect-square w-full items-center justify-center rounded border border-dashed border-border text-[10px] text-muted-foreground"
                    style={CHECKER_STYLE}
                  >
                    {t(MAP_LABEL[key], {}, locale)}
                  </span>
                )}
                <span className="mt-1 truncate px-0.5 text-[11px] font-medium">
                  {t(MAP_LABEL[key], {}, locale)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
