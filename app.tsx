import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { definePluginApp, useBbContext, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon, preloadExtendedIcons } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { GeneratePickerForm, GeneratePickerInteraction, type PickerChoice } from "./generate-picker";
import { detectLocale, t } from "./i18n";
import type { I18nKey, Locale } from "./i18n";
import type { PersonProfile } from "./src/profiles";
import { slotLabelKey, type SlotId } from "./src/slots";
import { DEFAULT_SHEET_SLOTS } from "./src/sheet";
import { aspectLabel, DEFAULT_LAST_CHOICE, GENERATE_PICKER_ID, type AspectRatio, type LastChoice } from "./src/formats";
import { MODEL_IDS, modelAllowedGateways, type GatewayId, type ModelId } from "./src/models";
import type { GuiStyle } from "./src/gui";
import { enabledFromSettings, type StudioSettings } from "./src/settings";
import { mapParallel } from "./src/queue";
import { rpcApi } from "./src/rpc-api";
import { fileToBase64 } from "./lib/files";
import { GuiPanel, type GuiItem } from "./gui-panel";
import { ModelPanel } from "./model-panel";
import { WebPanel } from "./web-panel";
import { stylesForAppTab } from "./src/model";
import { StudioPanel, type StudioInitialImage } from "./src/modules/studio/ui/studio-panel";
import { PeoplePanel, type SheetApi } from "./src/modules/people/ui/people-panel";
import { SettingsPanel } from "./src/modules/settings/ui/settings-panel";

type Tab = "studio" | "gallery" | "assets" | "people" | "settings";
type AssetDomain = "games" | "model" | "web";
type GameSubTab = "gui" | "characters" | "roblox";
type GalleryFilter = "all" | "studio" | "games" | "model" | "web";
type UiLocale = "auto" | "en" | "ru";
type PhotoSlotId = SlotId;

type GenerationItem = {
  id: string;
  projectId: string;
  prompt: string;
  model: string;
  gateway: string;
  profileName: string | null;
  createdAt: string;
  width?: number;
  height?: number;
  projectPath: string | null;
  guiStyleId?: string | null;
  guiMode?: GuiItem["guiMode"];
  guiLabel?: string;
  guiParts?: number;
  guiMissing?: string[];
  guiDir?: string | null;
  itemId?: string;
};

function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground"
    >
      {children}
    </div>
  );
}

function resolveLocale(mode: UiLocale): Locale {
  return mode === "en" || mode === "ru" ? mode : detectLocale();
}

function galleryItemCategory(
  item: GenerationItem,
  styleSectionById: ReadonlyMap<string, GuiStyle["section"]>,
): Exclude<GalleryFilter, "all"> {
  if (item.itemId) return "model";
  const section = item.guiStyleId ? styleSectionById.get(item.guiStyleId) : undefined;
  if (section === "model") return "model";
  if (section === "web") return "web";
  if (section === "gui" || section === "characters" || section === "roblox") return "games";
  if (item.guiMode) return "games";
  return "studio";
}

const PREVIEW_PARALLEL = 6;

/** Fetches each missing preview once, a few at a time, so a long gallery cannot flood the browser with requests. */
function fetchPreviews(
  requested: Set<string>,
  jobs: Array<{ id: string; load: () => Promise<{ mimeType: string; base64: string }> }>,
  store: (id: string, url: string) => void,
): void {
  const todo = jobs.filter((job) => !requested.has(job.id));
  for (const job of todo) requested.add(job.id);
  void mapParallel(todo, PREVIEW_PARALLEL, async (job) => {
    try {
      const file = await job.load();
      store(job.id, `data:${file.mimeType};base64,${file.base64}`);
    } catch {
      // A failed preview stays a placeholder until the panel reopens.
    }
  });
}

function PhotoViewer({
  items,
  index,
  thumbs,
  fullPreviews,
  locale,
  onIndex,
  onClose,
  onOpenInStudio,
}: {
  items: GenerationItem[];
  index: number;
  thumbs: Record<string, string>;
  fullPreviews: Record<string, string>;
  locale: Locale;
  onIndex: (index: number) => void;
  onClose: () => void;
  onOpenInStudio?: (item: GenerationItem) => void;
}) {
  const item = items[index];
  const src = item ? (fullPreviews[item.id] ?? thumbs[item.id]) : undefined;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        onIndex(index === 0 ? items.length - 1 : index - 1);
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        onIndex(index === items.length - 1 ? 0 : index + 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, items.length, onIndex]);

  if (!item) return null;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        hideCloseButton
        className="max-h-[92vh] w-[min(96vw,56rem)] max-w-[min(96vw,56rem)] gap-0 overflow-hidden p-0"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
          <DialogTitle className="truncate text-sm font-medium">
            {t("photoOf", { current: index + 1, total: items.length }, locale)}
          </DialogTitle>
          <DialogDescription className="sr-only">{item.prompt}</DialogDescription>
          <div className="flex items-center gap-1.5">
            {onOpenInStudio ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => {
                  onOpenInStudio(item);
                  onClose();
                }}
              >
                <Icon name="AiContentGenerator01" className="size-3.5" />
                {t("galleryOpenInStudio", {}, locale)}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0" aria-label={t("closeViewer", {}, locale)} onClick={onClose}>
              <Icon name="X" className="size-4" />
            </Button>
          </div>
        </div>
        <div className="relative flex min-h-[16rem] flex-1 items-center justify-center bg-muted">
          {src ? (
            <img src={src} alt={item.prompt} className="max-h-[min(70vh,36rem)] w-full object-contain" />
          ) : (
            <div className="text-sm text-muted-foreground">{t("loading", {}, locale)}</div>
          )}
          {items.length > 1 ? (
            <>
              <Button
                type="button"
                variant="secondary"
                size="icon"
                className="absolute left-2 top-1/2 size-8 -translate-y-1/2"
                aria-label={t("previousPhoto", {}, locale)}
                onClick={() => onIndex(index === 0 ? items.length - 1 : index - 1)}
              >
                <Icon name="ChevronLeft" className="size-4" />
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="icon"
                className="absolute right-2 top-1/2 size-8 -translate-y-1/2"
                aria-label={t("nextPhoto", {}, locale)}
                onClick={() => onIndex(index === items.length - 1 ? 0 : index + 1)}
              >
                <Icon name="ChevronRight" className="size-4" />
              </Button>
            </>
          ) : null}
        </div>
        <div className="border-t border-border px-3 py-2">
          <p className="line-clamp-2 text-sm">{item.prompt}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {item.model} · {item.gateway}
            {item.width && item.height ? ` · ${item.width}×${item.height} (${aspectLabel(item.width, item.height)})` : ""}
            {item.profileName ? ` · ${item.profileName}` : ""}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function StudioPage({ initialView = "studio" }: { initialView?: Tab }) {
  const rpc = useRpc<typeof rpcContract>();
  const api = useMemo(() => rpcApi(rpc), [rpc]);
  const { projectId } = useBbContext();
  const [tab, setTab] = useState<Tab>(initialView);
  const [assetDomain, setAssetDomain] = useState<AssetDomain>("games");
  const [gameSubTab, setGameSubTab] = useState<GameSubTab>("roblox");
  const [galleryFilter, setGalleryFilter] = useState<GalleryFilter>("all");
  const [gallerySearch, setGallerySearch] = useState("");
  const [transparentRgba, setTransparentRgba] = useState(false);
  const [studioInitialImage, setStudioInitialImage] = useState<StudioInitialImage | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<StudioSettings | null>(null);
  const [catalog, setCatalog] = useState<{ available: boolean; names: string[] }>({
    available: false,
    names: [],
  });
  const [secrets, setSecrets] = useState({
    openluxConfigured: false,
    falConfigured: false,
    kieConfigured: false,
  });
  const [profiles, setProfiles] = useState<PersonProfile[]>([]);
  const [generations, setGenerations] = useState<GenerationItem[]>([]);
  const [guiStyles, setGuiStyles] = useState<GuiStyle[]>([]);
  const [guiVersion, setGuiVersion] = useState(0);
  const [guiViewer, setGuiViewer] = useState<{ items: GuiItem[]; index: number; thumbs: Record<string, string> } | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [fullPreviews, setFullPreviews] = useState<Record<string, string>>({});
  const [photoPreviews, setPhotoPreviews] = useState<Record<string, string>>({});
  const [openProfileId, setOpenProfileId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState<ModelId>(DEFAULT_LAST_CHOICE.model);
  const [gateway, setGateway] = useState<GatewayId>(DEFAULT_LAST_CHOICE.gateway);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio | undefined>(DEFAULT_LAST_CHOICE.aspectRatio);
  const [resolution, setResolution] = useState<LastChoice["resolution"]>(DEFAULT_LAST_CHOICE.resolution);
  const [profileId, setProfileId] = useState("");
  const [blenderDraft, setBlenderDraft] = useState("");
  const primedChoice = useRef(false);
  const [busy, setBusy] = useState(false);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [modelTargetItemId, setModelTargetItemId] = useState<string | null>(null);

  const locale = useMemo(() => resolveLocale(settings?.uiLocale ?? "auto"), [settings?.uiLocale]);

  useEffect(() => {
    void preloadExtendedIcons();
  }, []);

  const report = useCallback((cause: unknown) => {
    setError(cause instanceof Error ? cause.message : String(cause));
  }, []);

  const load = useCallback(() => {
    api
      .snapshot({ projectId: projectId ?? null })
      .then((snap) => {
        setSettings(snap.settings);
        setBlenderDraft(snap.settings.blenderPath);
        setCatalog(snap.catalog);
        setSecrets(snap.secrets);
        setProfiles(snap.profiles);
        setGenerations(snap.generations);
        setGuiStyles(snap.guiStyles);
        setGuiVersion((value) => value + 1);
        if (!primedChoice.current && snap.lastGenerate) {
          primedChoice.current = true;
          setModel(snap.lastGenerate.model);
          setGateway(snap.lastGenerate.gateway);
          setAspectRatio(snap.lastGenerate.aspectRatio ?? DEFAULT_LAST_CHOICE.aspectRatio);
          setResolution(snap.lastGenerate.resolution);
        }
        setError(null);
      }, report);
  }, [api, projectId, report]);

  useEffect(() => {
    load();
  }, [load]);
  useRealtime("image-studio-changed", load);

  const styleSectionById = useMemo(
    () => new Map(guiStyles.map((style) => [style.id, style.section])),
    [guiStyles],
  );

  const filteredGenerations = useMemo(() => {
    const query = gallerySearch.trim().toLowerCase();
    return generations.filter((item) => {
      if (galleryFilter !== "all" && galleryItemCategory(item, styleSectionById) !== galleryFilter) {
        return false;
      }
      if (!query) return true;
      const haystack = [item.prompt, item.model, item.gateway, item.profileName ?? "", item.guiLabel ?? ""]
        .join(" ")
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [generations, galleryFilter, gallerySearch, styleSectionById]);

  const requestedThumbs = useRef(new Set<string>());
  useEffect(() => {
    if (tab !== "gallery" && tab !== "studio") return;
    fetchPreviews(
      requestedThumbs.current,
      generations.map((item) => ({
        id: item.id,
        load: () => api.generation_preview({ id: item.id, projectId: item.projectId, variant: "thumb" }),
      })),
      (id, url) => setThumbs((current) => ({ ...current, [id]: url })),
    );
  }, [generations, api, tab]);

  useEffect(() => {
    if (viewerIndex === null) return;
    const item = filteredGenerations[viewerIndex];
    if (!item || fullPreviews[item.id]) return;
    void api
      .generation_preview({ id: item.id, projectId: item.projectId, variant: "full" })
      .then((file) => {
        setFullPreviews((current) => ({
          ...current,
          [item.id]: `data:${file.mimeType};base64,${file.base64}`,
        }));
      })
      .catch(() => undefined);
  }, [fullPreviews, filteredGenerations, api, viewerIndex]);

  useEffect(() => {
    const item = guiViewer?.items[guiViewer.index];
    if (!item || fullPreviews[item.id]) return;
    void api
      .generation_preview({ id: item.id, projectId: item.projectId, variant: "full" })
      .then((file) => setFullPreviews((current) => ({ ...current, [item.id]: `data:${file.mimeType};base64,${file.base64}` })))
      .catch(() => undefined);
  }, [fullPreviews, api, guiViewer]);

  const activeProfileId = useMemo(
    () => (openProfileId && profiles.some((p) => p.id === openProfileId) ? openProfileId : (profiles[0]?.id ?? null)),
    [openProfileId, profiles],
  );

  const requestedPhotos = useRef(new Set<string>());
  useEffect(() => {
    if (tab !== "people") return;
    const openId = activeProfileId;
    const jobs = profiles.flatMap((profile) =>
      (profile.id === openId
        ? [...Object.values(profile.refs), ...Object.values(profile.candidates)]
        : [profile.refs["face-front"] ?? profile.refs["face-34-left"] ?? profile.refs["face-34-right"]]
      )
        .filter((photo): photo is NonNullable<typeof photo> => Boolean(photo))
        .map((photo) => ({
          id: photo.id,
          load: () => api.profile_photo_preview({ profileId: profile.id, photoId: photo.id }),
        })),
    );
    fetchPreviews(requestedPhotos.current, jobs, (id, url) =>
      setPhotoPreviews((current) => ({ ...current, [id]: url })),
    );
  }, [profiles, api, tab, openProfileId]);

  const saveSettings = (patch: Partial<StudioSettings>) => {
    setSettings((current) => (current ? { ...current, ...patch } : current));
    api.update_settings(patch).then(load, report);
  };

  const openInStudio = useCallback(
    async (item: { id: string; projectId: string; prompt: string; projectPath?: string | null }) => {
      try {
        const file = await api.generation_preview({
          id: item.id,
          projectId: item.projectId,
          variant: "original",
        });
        const dataUri = `data:${file.mimeType};base64,${file.base64}`;
        setStudioInitialImage({
          id: item.id,
          dataUri,
          prompt: item.prompt,
          projectPath: item.projectPath ?? null,
        });
        setTab("studio");
      } catch (cause) {
        report(cause);
      }
    },
    [api, report],
  );

  const consumeModelTargetItemId = useCallback(() => {
    setModelTargetItemId(null);
  }, []);

  const saveProviderKey = useCallback(
    (provider: "openlux" | "kie" | "fal") => async (value: string) => {
      try {
        await api.set_secret({ provider, value });
        load();
      } catch (cause) {
        report(cause);
        throw cause;
      }
    },
    [api, load, report],
  );

  const uploadPhoto = async (targetId: string, slot: PhotoSlotId, file: File) => {
    await api.add_photo({
      profileId: targetId,
      slot,
      filename: file.name,
      mimeType: file.type as "image/jpeg" | "image/png" | "image/webp",
      base64: await fileToBase64(file),
    });
    load();
  };

  const [sheetBusy, setSheetBusy] = useState<ReadonlySet<string>>(new Set());
  const [sheetProgress, setSheetProgress] = useState<SheetApi["progress"]>(null);

  const markSheet = (key: string, on: boolean) => {
    setSheetBusy((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const sheetOne = async (targetId: string, slot: SlotId, customPrompt: string) => {
    const key = `${targetId}:${slot}`;
    markSheet(key, true);
    try {
      await api.sheet_slot({
        profileId: targetId,
        slot,
        ...(customPrompt.trim() !== "" ? { prompt: customPrompt.trim() } : {}),
      });
      setError(null);
    } finally {
      markSheet(key, false);
      load();
    }
  };

  const sheetApi: SheetApi = {
    busy: sheetBusy,
    progress: sheetProgress,
    slot: (targetId, slot, customPrompt) => sheetOne(targetId, slot, customPrompt).catch(report),
    accept: (targetId, slot) =>
      api.sheet_accept({ profileId: targetId, slot }).then(() => load(), report),
    discard: (targetId, slot) =>
      api.sheet_discard({ profileId: targetId, slot }).then(() => load(), report),
    build: async (targetId) => {
      const target = profiles.find((item) => item.id === targetId);
      if (!target) return;
      const todo = DEFAULT_SHEET_SLOTS.filter((slot) => !target.refs[slot] && !target.candidates[slot]);
      if (todo.length === 0) return;
      const failures: string[] = [];
      let done = 0;
      setSheetProgress({ profileId: targetId, done: 0, total: todo.length });
      // Slots build in parallel, as many as the "parallel generations" setting allows; the server queue enforces it.
      await mapParallel(todo, settings?.concurrency ?? 8, async (slot) => {
        try {
          await sheetOne(targetId, slot, "");
        } catch (cause) {
          failures.push(
            t(
              "buildSheetFailed",
              { slot: t(slotLabelKey(slot) as I18nKey, {}, locale), error: cause instanceof Error ? cause.message : String(cause) },
              locale,
            ),
          );
        }
        done += 1;
        setSheetProgress({ profileId: targetId, done, total: todo.length });
      });
      setSheetProgress(null);
      if (failures.length > 0) {
        setError(failures.slice(0, 3).join(" | ") + (failures.length > 3 ? ` (+${failures.length - 3})` : ""));
      } else {
        setError(null);
      }
    },
  };

  const allowedGateways = modelAllowedGateways(model);
  const activeGateway: GatewayId = allowedGateways.includes(gateway)
    ? gateway
    : (allowedGateways[0] ?? "openlux");

  const navItems: Array<{
    id: Tab;
    icon: "AiContentGenerator01" | "GridView" | "Layers" | "UserRound" | "Settings";
    label: string;
    badge?: string | number;
    badgeAccent?: boolean;
  }> = [
    {
      id: "studio",
      icon: "AiContentGenerator01",
      label: t("tabStudio", {}, locale),
      badge: t("tabStudioBadge", {}, locale),
      badgeAccent: true,
    },
    {
      id: "gallery",
      icon: "GridView",
      label: t("tabGallery", {}, locale),
      badge: generations.length > 0 ? generations.length : undefined,
    },
    {
      id: "assets",
      icon: "Layers",
      label: t("tabAssets", {}, locale),
      badge: t("tabAssetsBadge", {}, locale),
    },
    {
      id: "people",
      icon: "UserRound",
      label: t("tabPeople", {}, locale),
      badge: profiles.length > 0 ? profiles.length : undefined,
    },
    {
      id: "settings",
      icon: "Settings",
      label: t("tabSettings", {}, locale),
    },
  ];

  const pickerValue: PickerChoice = {
    model,
    gateway: activeGateway,
    aspectRatio,
    resolution,
  };
  const pickerEnabled = settings
    ? enabledFromSettings(settings)
    : Object.fromEntries(
        MODEL_IDS.map((id) => [
          id,
          id === "nano-banana-3" || id === "nano-banana-2" || id === "nano-banana-2.1" || id === "nano-banana-pro" || id === "muse-image-2" || id === "muse-image",
        ]),
      );
  const onPickerChange = (next: PickerChoice) => {
    setModel(next.model);
    setGateway(next.gateway);
    setAspectRatio(next.aspectRatio);
    setResolution(next.resolution);
  };

  const galleryFilterTabs: Array<{ id: GalleryFilter; label: I18nKey }> = [
    { id: "all", label: "galleryFilterAll" },
    { id: "studio", label: "galleryFilterStudio" },
    { id: "games", label: "galleryFilterGames" },
    { id: "model", label: "galleryFilterModel" },
    { id: "web", label: "galleryFilterWeb" },
  ];

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      {/* Unified Top Header (brand mark + title, project chip, segmented RU | EN switcher; no balance) */}
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-background px-3 py-2 md:px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <Icon name="Palette" className="size-4" />
          </span>
          <span className="truncate text-sm font-semibold tracking-tight">{t("pluginTitle", {}, locale)}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="hidden items-center gap-1.5 rounded-full border border-border bg-muted/50 px-2.5 py-1 text-xs text-muted-foreground sm:inline-flex">
            <Icon name="Folder" className="size-3.5 shrink-0" />
            <span className="max-w-[12rem] truncate">
              {projectId ? t("projectChipLabel", { name: projectId }, locale) : t("projectChipNone", {}, locale)}
            </span>
          </span>
          <div
            className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5"
            role="group"
            aria-label={t("language", {}, locale)}
          >
            {(["ru", "en"] as const).map((lang) => {
              const active = locale === lang;
              return (
                <button
                  key={lang}
                  type="button"
                  aria-pressed={active}
                  className={`rounded px-2 py-0.5 text-xs font-medium uppercase transition-colors ${
                    active
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                  onClick={() => saveSettings({ uiLocale: lang })}
                >
                  {lang}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row">
        {/* 5 Unified Sidebar Tabs */}
        <nav
          className="order-last flex shrink-0 items-stretch justify-around gap-0.5 border-t border-border bg-background px-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] pt-1 md:order-first md:w-[13rem] md:flex-col md:justify-start md:gap-1 md:border-r md:border-t-0 md:p-2"
          aria-label={t("pluginTitle", {}, locale)}
        >
          {navItems.map((item) => (
            <Button
              key={item.id}
              type="button"
              variant={tab === item.id ? "secondary" : "ghost"}
              size="sm"
              className="h-11 min-h-11 min-w-0 flex-1 flex-col gap-0.5 px-1 text-center text-[11px] font-medium leading-tight md:h-9 md:min-h-9 md:w-full md:flex-none md:flex-row md:justify-start md:gap-2 md:px-2.5 md:text-left md:text-sm md:leading-normal"
              onClick={() => setTab(item.id)}
            >
              <Icon name={item.icon} className="size-4 shrink-0" />
              <span className="max-w-full truncate md:flex-1">{item.label}</span>
              {item.badge !== undefined ? (
                <span
                  className={`hidden shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums md:inline-flex ${
                    item.badgeAccent
                      ? "bg-primary/15 text-primary"
                      : "bg-muted text-muted-foreground"
                  }`}
                >
                  {item.badge}
                </span>
              ) : null}
            </Button>
          ))}
        </nav>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {error ? (
            <div role="alert" className="flex items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive md:px-4">
              <span className="min-w-0 truncate">
                {t("error", {}, locale)}: {error}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-6 shrink-0"
                aria-label={t("closeViewer", {}, locale)}
                onClick={() => setError(null)}
              >
                <Icon name="X" className="size-3.5" />
              </Button>
            </div>
          ) : null}

          <div className={tab === "studio" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
            <StudioPanel
              projectId={projectId ?? null}
              locale={locale}
              defaultThinkingLevel={settings?.thinkingLevel ?? "medium"}
              defaultGateway={settings?.defaultGateway ?? "openlux"}
              initialImage={studioInitialImage}
              onClearInitialImage={() => setStudioInitialImage(null)}
              onError={report}
              onChanged={load}
              galleryItems={generations}
              galleryThumbs={thumbs}
            />
          </div>

          {tab === "gallery" ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2 md:px-4">
                <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label={t("tabGallery", {}, locale)}>
                  {galleryFilterTabs.map((pill) => (
                    <Button
                      key={pill.id}
                      type="button"
                      size="sm"
                      role="tab"
                      aria-selected={galleryFilter === pill.id}
                      variant={galleryFilter === pill.id ? "secondary" : "ghost"}
                      className="h-7 px-2.5 text-xs"
                      onClick={() => setGalleryFilter(pill.id)}
                    >
                      {t(pill.label, {}, locale)}
                    </Button>
                  ))}
                </div>
                <div className="relative w-full sm:w-56">
                  <Icon name="Search" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    className="h-8 pl-8 text-xs"
                    value={gallerySearch}
                    placeholder={t("gallerySearchPlaceholder", {}, locale)}
                    aria-label={t("gallerySearchPlaceholder", {}, locale)}
                    onChange={(event) => setGallerySearch(event.target.value)}
                  />
                </div>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                {generations.length === 0 ? (
                  <div className="flex h-full min-h-[16rem] flex-col items-center justify-center gap-2 px-4 text-center">
                    <Icon name="GridView" className="size-8 text-muted-foreground" />
                    <p className="text-sm text-muted-foreground">{t("galleryEmpty", {}, locale)}</p>
                    <p className="max-w-sm text-xs text-muted-foreground">{t("galleryEmptyHint", {}, locale)}</p>
                  </div>
                ) : filteredGenerations.length === 0 ? (
                  <div className="p-4">
                    <EmptyState>{t("galleryNoMatches", {}, locale)}</EmptyState>
                  </div>
                ) : (
                  <ul className="columns-2 gap-2 p-2 sm:columns-3 sm:p-3 lg:columns-4 xl:columns-5">
                    {filteredGenerations.map((item, index) => {
                      const ratio =
                        item.width && item.height
                          ? `${item.width} / ${item.height}`
                          : undefined;
                      const label =
                        item.width && item.height ? aspectLabel(item.width, item.height) : null;
                      return (
                        <li key={item.id} className="group relative mb-2 break-inside-avoid">
                          <button
                            type="button"
                            className="relative block w-full overflow-hidden rounded-md bg-muted text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={() => setViewerIndex(index)}
                          >
                            {thumbs[item.id] ? (
                              <img
                                src={thumbs[item.id]}
                                alt={item.prompt}
                                loading="lazy"
                                width={item.width}
                                height={item.height}
                                className="block h-auto w-full"
                                style={ratio ? { aspectRatio: ratio } : undefined}
                              />
                            ) : (
                              <span
                                className="block w-full bg-muted"
                                style={{ aspectRatio: ratio ?? "1 / 1" }}
                              >
                                <span className="sr-only">{t("loading", {}, locale)}</span>
                              </span>
                            )}
                            {label ? (
                              <span className="pointer-events-none absolute bottom-1 left-1 rounded bg-background/85 px-1 py-0.5 text-[10px] font-medium tabular-nums text-foreground">
                                {label}
                              </span>
                            ) : null}
                          </button>
                          <button
                            type="button"
                            className="absolute left-1.5 top-1.5 z-10 inline-flex items-center gap-1 rounded-md bg-background/90 px-2 py-1 text-[11px] font-medium text-foreground shadow-sm transition-opacity md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                            onClick={(event) => {
                              event.stopPropagation();
                              void openInStudio(item);
                            }}
                          >
                            <Icon name="AiContentGenerator01" className="size-3.5" />
                            <span>{t("galleryOpenInStudio", {}, locale)}</span>
                          </button>
                          {item.itemId ? (
                            <button
                              type="button"
                              className="absolute right-1.5 top-1.5 z-10 rounded bg-background/90 px-1.5 py-0.5 text-[10px] font-medium text-foreground shadow hover:bg-background"
                              onClick={(e) => {
                                e.stopPropagation();
                                setModelTargetItemId(item.itemId!);
                                setAssetDomain("model");
                                setTab("assets");
                              }}
                            >
                              {t("modelItemBadge", { id: item.itemId }, locale)}
                            </button>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
              <form
                className="flex shrink-0 flex-col gap-2 border-t border-border bg-background p-2 md:p-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (prompt.trim() === "" || busy) return;
                  setBusy(true);
                  const run =
                    transparentRgba && !profileId
                      ? api.studio_run({
                          mode: "chat-layers",
                          prompt: prompt.trim(),
                          projectId: projectId ?? undefined,
                          model,
                          gateway: activeGateway,
                          aspectRatio,
                          resolution,
                          transparent: true,
                          thinkingLevel: settings?.thinkingLevel ?? "medium",
                        })
                      : api.generate({
                          projectId: projectId ?? null,
                          prompt: prompt.trim(),
                          model,
                          gateway: activeGateway,
                          profile: profileId || undefined,
                          aspectRatio,
                          resolution: model === "muse-image" || model === "muse-image-2" ? undefined : resolution,
                        });
                  run
                    .then(() => {
                      setPrompt("");
                      load();
                    }, report)
                    .finally(() => setBusy(false));
                }}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Input
                    className="min-w-0 flex-1"
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    placeholder={t("prompt", {}, locale)}
                    aria-label={t("prompt", {}, locale)}
                  />
                  <Button
                    type="submit"
                    size="icon"
                    className="size-11 shrink-0 md:hidden"
                    disabled={busy || prompt.trim() === ""}
                    aria-label={busy ? t("generating", {}, locale) : t("generate", {}, locale)}
                  >
                    <Icon name="Palette" className="size-4" />
                  </Button>
                  <Button type="submit" className="hidden shrink-0 md:inline-flex" disabled={busy || prompt.trim() === ""}>
                    {busy ? t("generating", {}, locale) : t("generate", {}, locale)}
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <select
                    className="h-11 rounded-md border border-input bg-background px-2 text-sm md:h-8"
                    value={profileId}
                    aria-label={t("profile", {}, locale)}
                    onChange={(event) => setProfileId(event.target.value)}
                  >
                    <option value="">{t("profileNone", {}, locale)}</option>
                    {profiles.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.name}
                      </option>
                    ))}
                  </select>
                  <label
                    className={`flex items-center gap-1.5 text-xs ${
                      profileId !== "" ? "cursor-not-allowed text-muted-foreground opacity-60" : ""
                    }`}
                    title={profileId !== "" ? t("galleryTransparentProfileDisabled", {}, locale) : undefined}
                  >
                    <input
                      type="checkbox"
                      checked={profileId !== "" ? false : transparentRgba}
                      disabled={profileId !== ""}
                      onChange={(event) => setTransparentRgba(event.target.checked)}
                    />
                    {t("galleryTransparentRgba", {}, locale)}
                  </label>
                  {profileId !== "" ? (
                    <span className="text-[11px] text-muted-foreground">
                      {t("galleryTransparentProfileDisabled", {}, locale)}
                    </span>
                  ) : null}
                </div>
                <details className="md:hidden">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
                    <Icon name="SlidersHorizontal" className="size-4 shrink-0" />
                    {t("generateOptions", {}, locale)}
                  </summary>
                  <div className="pt-2">
                    <GeneratePickerForm
                      showAspect
                      compact
                      value={pickerValue}
                      locale={locale}
                      enabledModels={pickerEnabled}
                      busy={busy}
                      onChange={onPickerChange}
                    />
                  </div>
                </details>
                <div className="hidden md:block">
                  <GeneratePickerForm
                    showAspect
                    value={pickerValue}
                    locale={locale}
                    enabledModels={pickerEnabled}
                    busy={busy}
                    onChange={onPickerChange}
                  />
                </div>
              </form>
              {viewerIndex !== null ? (
                <PhotoViewer
                  items={filteredGenerations}
                  index={viewerIndex}
                  thumbs={thumbs}
                  fullPreviews={fullPreviews}
                  locale={locale}
                  onIndex={setViewerIndex}
                  onClose={() => setViewerIndex(null)}
                  onOpenInStudio={(item) => void openInStudio(item)}
                />
              ) : null}
            </>
          ) : tab === "assets" ? (
            <>
              {/* Unified Assets Domain Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background px-3 py-2 md:px-4">
                <div
                  className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5"
                  role="tablist"
                  aria-label={t("tabAssets", {}, locale)}
                >
                  {(
                    [
                      { id: "games", icon: "Puzzle", label: "assetsDomainGames" },
                      { id: "model", icon: "Palette", label: "assetsDomainModel" },
                      { id: "web", icon: "Globe", label: "assetsDomainWeb" },
                    ] as const
                  ).map((domain) => (
                    <Button
                      key={domain.id}
                      type="button"
                      size="sm"
                      role="tab"
                      aria-selected={assetDomain === domain.id}
                      variant={assetDomain === domain.id ? "default" : "ghost"}
                      className="h-7 px-2.5 text-xs"
                      onClick={() => setAssetDomain(domain.id)}
                    >
                      <Icon name={domain.icon} className="size-3.5" />
                      {t(domain.label, {}, locale)}
                    </Button>
                  ))}
                </div>
              </div>

              <div className={assetDomain === "games" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                <div className="flex flex-wrap items-center gap-1 border-b border-border bg-muted/20 px-3 py-1.5 md:px-4" role="tablist">
                  {(
                    [
                      { id: "gui", label: "assetsGameTabGui" },
                      { id: "characters", label: "assetsGameTabCharacters" },
                      { id: "roblox", label: "assetsGameTabRoblox" },
                    ] as const
                  ).map((sub) => (
                    <Button
                      key={sub.id}
                      type="button"
                      size="sm"
                      role="tab"
                      aria-selected={gameSubTab === sub.id}
                      variant={gameSubTab === sub.id ? "secondary" : "ghost"}
                      className="h-7 px-2.5 text-xs"
                      onClick={() => setGameSubTab(sub.id)}
                    >
                      {t(sub.label, {}, locale)}
                    </Button>
                  ))}
                </div>
                <GuiPanel
                  key={gameSubTab}
                  section={gameSubTab}
                  api={api}
                  projectId={projectId ?? null}
                  styles={stylesForAppTab(guiStyles, gameSubTab)}
                  allStyles={guiStyles}
                  version={guiVersion}
                  locale={locale}
                  onError={report}
                  onChanged={load}
                  onOpen={(items, index, guiThumbs) => setGuiViewer({ items, index, thumbs: guiThumbs })}
                  onOpenInStudio={(item) => void openInStudio(item)}
                  onOpenModel={(itemId) => {
                    if (itemId) setModelTargetItemId(itemId);
                    setTab("assets");
                    setAssetDomain("model");
                  }}
                />
              </div>

              <div className={assetDomain === "model" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                <ModelPanel
                  api={api}
                  projectId={projectId ?? null}
                  styles={stylesForAppTab(guiStyles, "model")}
                  version={guiVersion}
                  locale={locale}
                  initialItemId={modelTargetItemId}
                  onConsumeInitialItemId={consumeModelTargetItemId}
                  onError={report}
                  onChanged={load}
                  onOpenInStudio={(img) => {
                    setStudioInitialImage(img);
                    setTab("studio");
                  }}
                />
              </div>

              <div className={assetDomain === "web" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                <WebPanel
                  api={api}
                  projectId={projectId ?? null}
                  styles={guiStyles.filter((item) => item.section === "web")}
                  version={guiVersion}
                  locale={locale}
                  onError={report}
                  onChanged={load}
                  onOpen={(items, index, webThumbs) => setGuiViewer({ items, index, thumbs: webThumbs })}
                  onOpenInStudio={(item) => void openInStudio(item)}
                />
              </div>

              {guiViewer ? (
                <PhotoViewer
                  items={guiViewer.items}
                  index={guiViewer.index}
                  thumbs={guiViewer.thumbs}
                  fullPreviews={fullPreviews}
                  locale={locale}
                  onIndex={(index) => setGuiViewer({ ...guiViewer, index })}
                  onClose={() => setGuiViewer(null)}
                  onOpenInStudio={(item) => void openInStudio(item)}
                />
              ) : null}
            </>
          ) : tab === "people" ? (
            <PeoplePanel
              profiles={profiles}
              photoPreviews={photoPreviews}
              locale={locale}
              selectedProfileId={activeProfileId}
              onSelectProfile={setOpenProfileId}
              onSaveProfile={async (input) => {
                const saved = await api.save_profile(input);
                setOpenProfileId(saved.id);
                load();
              }}
              onDeleteProfile={async (id) => {
                await api.delete_profile({ id });
                if (openProfileId === id) setOpenProfileId(null);
                load();
              }}
              onUploadPhoto={uploadPhoto}
              onRemovePhoto={async (id, photoId) => {
                await api.remove_photo({ profileId: id, photoId });
                load();
              }}
              onError={report}
              sheet={sheetApi}
            />
          ) : tab === "settings" && settings ? (
            <SettingsPanel
              settings={settings}
              secrets={secrets}
              catalog={catalog}
              locale={locale}
              blenderDraft={blenderDraft}
              onBlenderDraftChange={setBlenderDraft}
              onSaveSettings={saveSettings}
              onSaveProviderKey={saveProviderKey}
              onError={report}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function StudioNavPanel() {
  return <StudioPage initialView="studio" />;
}

function SettingsHome() {
  return <StudioPage initialView="settings" />;
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "studio",
    title: t("pluginTitle"),
    icon: "Palette",
    path: "studio",
    component: StudioNavPanel,
  });
  app.slots.settingsSection({
    id: "studio-settings",
    title: t("settingsTitle"),
    description: t("settingsHint"),
    component: SettingsHome,
  });
  app.slots.pendingInteraction({
    id: GENERATE_PICKER_ID,
    component: GeneratePickerInteraction,
  });
});
