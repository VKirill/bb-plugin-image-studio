import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent, ReactNode } from "react";
import { definePluginApp, useBbContext, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon, preloadExtendedIcons } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { GeneratePickerForm, GeneratePickerInteraction, type PickerChoice } from "./generate-picker";
import { ModelCatalogField } from "./model-catalog";
import { detectLocale, t } from "./i18n";
import type { I18nKey, Locale } from "./i18n";
import type { PersonProfile } from "./src/profiles";
import { SLOT_GROUPS, slotLabelKey, type SlotGroup, type SlotId } from "./src/slots";
import { DEFAULT_SHEET_SLOTS, isSheetSlot, sheetPrompt } from "./src/sheet";
import { aspectLabel, DEFAULT_LAST_CHOICE, GENERATE_PICKER_ID, type AspectRatio, type LastChoice } from "./src/formats";
import { MODEL_IDS, modelAllowedGateways, type GatewayId, type ModelId } from "./src/models";
import type { GuiStyle } from "./src/gui";
import { enabledFromSettings, type StudioSettings, type ThinkingLevel } from "./src/settings";
import { MAX_CONCURRENCY, mapParallel } from "./src/queue";
import { rpcApi } from "./src/rpc-api";
import { fileToBase64 } from "./lib/files";
import { GuiPanel, type GuiItem } from "./gui-panel";
import { ModelPanel } from "./model-panel";
import { WebPanel } from "./web-panel";
import { stylesForAppTab } from "./src/model";
import { StudioPanel, type StudioInitialImage } from "./src/modules/studio/ui/studio-panel";

type Tab = "studio" | "gallery" | "assets" | "people" | "settings";
type AssetDomain = "games" | "model" | "web";
type GameSubTab = "gui" | "characters" | "roblox";
type GalleryFilter = "all" | "studio" | "games" | "model" | "web";
type UiLocale = "auto" | "en" | "ru";
type PhotoSlotId = SlotId;

/** The three face slots one multi-file pick fills, in order. */
const FACE_PICK_SLOTS: readonly SlotId[] = ["face-front", "face-34-left", "face-34-right"];
const SHEET_GROUP_ORDER: ReadonlyArray<{ group: SlotGroup; title: I18nKey }> = [
  { group: "face", title: "sheetFace" },
  { group: "body", title: "sheetBody" },
  { group: "details", title: "sheetDetails" },
];
const ALL_SHEET_SLOTS: readonly SlotId[] = SHEET_GROUP_ORDER.flatMap(({ group }) => SLOT_GROUPS[group]);
const SPIN_CLASS = "animate-spin";

type SheetApi = {
  busy: ReadonlySet<string>;
  progress: { profileId: string; done: number; total: number } | null;
  build: (profileId: string) => Promise<void>;
  slot: (profileId: string, slot: SlotId, prompt: string) => Promise<void>;
  accept: (profileId: string, slot: SlotId) => Promise<void>;
  discard: (profileId: string, slot: SlotId) => Promise<void>;
};

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function imageFiles(list: FileList | null, max: number): File[] {
  return Array.from(list ?? []).filter((file) => IMAGE_TYPES.has(file.type)).slice(0, max);
}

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

function KeyBlock({
  label,
  catalog,
  catalogName,
  configured,
  locale,
  onLink,
  onSave,
}: {
  label: string;
  catalog: { available: boolean; names: string[] };
  catalogName: string;
  configured: boolean;
  locale: Locale;
  onLink: (name: string) => void;
  onSave: (value: string) => Promise<void> | void;
}) {
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(!configured);
  const [saving, setSaving] = useState(false);
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-medium">{label}</div>
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
            configured
              ? "bg-primary/10 text-primary"
              : "bg-muted text-muted-foreground"
          }`}
        >
          {configured ? t("keySaved", {}, locale) : t("keyMissing", {}, locale)}
        </span>
      </div>
      {catalog.available ? (
        <select
          className="h-8 rounded-md border border-input bg-background px-2 text-sm"
          value={catalogName}
          onChange={(event) => onLink(event.target.value)}
        >
          <option value="">{t("catalogManual", {}, locale)}</option>
          {catalogName && !catalog.names.includes(catalogName) ? (
            <option value={catalogName}>{catalogName}</option>
          ) : null}
          {catalog.names.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      ) : (
        <p className="text-xs text-muted-foreground">{t("catalogUnavailable", {}, locale)}</p>
      )}
      {catalogName ? (
        <p className="text-xs text-muted-foreground">{t("catalogLinked", { name: catalogName }, locale)}</p>
      ) : null}
      {editing ? (
        <form
          className="flex gap-2"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            const trimmed = draft.trim();
            if (trimmed === "" || saving) return;
            setSaving(true);
            void Promise.resolve(onSave(trimmed))
              .then(() => {
                setDraft("");
                setEditing(false);
              })
              .catch(() => undefined)
              .finally(() => setSaving(false));
          }}
        >
          <Input
            type="password"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t("keyPlaceholder", {}, locale)}
            autoComplete="off"
          />
          <Button type="submit" disabled={saving || draft.trim() === ""}>
            {t("saveKey", {}, locale)}
          </Button>
        </form>
      ) : (
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setEditing(true)}>
          {t("replaceKey", {}, locale)}
        </Button>
      )}
    </div>
  );
}

function Field({
  label,
  hint,
  className,
  children,
}: {
  label: string;
  hint?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label className={`flex min-w-0 flex-col gap-1 ${className ?? ""}`}>
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
      {hint ? <span className="text-[11px] text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

function PhotoSlot({
  label,
  preview,
  loading,
  locale,
  multiple,
  candidate,
  busy,
  title,
  actions,
  onPick,
  onClear,
}: {
  label: string;
  preview: string | null;
  /** A photo exists but its thumbnail has not arrived yet. */
  loading?: boolean;
  locale: Locale;
  multiple?: boolean;
  candidate?: boolean;
  busy?: boolean;
  title?: string;
  actions?: ReactNode;
  onPick: (files: File[]) => void;
  onClear?: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1" title={title}>
      <div className="relative">
        <label
          aria-label={preview ? label : `${label}: ${t("uploadPhoto", {}, locale)}`}
          className={`relative flex aspect-square w-full cursor-pointer items-center justify-center overflow-hidden rounded-md border bg-muted/40 hover:bg-muted ${
            candidate
              ? "border-solid border-primary ring-1 ring-primary"
              : preview || loading
                ? "border-solid border-border"
                : "border-dashed border-border"
          } ${loading && !preview ? "animate-pulse" : ""}`}
        >
          {preview ? (
            <img src={preview} alt={label} decoding="async" className="size-full object-cover" />
          ) : loading ? null : (
            <Icon name="UserRoundPlus" className="size-5 text-muted-foreground" />
          )}
          {candidate ? (
            <span className="pointer-events-none absolute bottom-1 left-1 rounded bg-background/85 px-1 py-0.5 text-[10px] font-medium">
              {t("sheetCandidate", {}, locale)}
            </span>
          ) : null}
          {busy ? (
            <span className="absolute inset-0 flex items-center justify-center bg-background/60">
              <Icon name="Loading" className={`size-5 ${SPIN_CLASS}`} />
            </span>
          ) : null}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple={multiple}
            className="hidden"
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              const files = imageFiles(event.target.files, multiple ? 3 : 1);
              event.target.value = "";
              if (files.length > 0) onPick(files);
            }}
          />
        </label>
        {preview && onClear && !candidate ? (
          <Button
            type="button"
            variant="secondary"
            size="icon"
            className="absolute right-1 top-1 size-6"
            aria-label={t("removePhoto", {}, locale)}
            onClick={(event) => {
              event.preventDefault();
              onClear();
            }}
          >
            <Icon name="X" className="size-3.5" />
          </Button>
        ) : null}
        {actions ? <div className="absolute bottom-1 right-1 flex gap-1">{actions}</div> : null}
      </div>
      <span className="truncate text-xs text-muted-foreground" title={label}>
        {label}
      </span>
    </div>
  );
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

function PersonCard({
  profile,
  locale,
  previews,
  open = true,
  onToggle,
  onCancel,
  onSaved,
  onSave,
  onDelete,
  onError,
  onPhoto,
  onRemovePhoto,
  sheet,
}: {
  profile?: PersonProfile;
  locale: Locale;
  previews: Record<string, string>;
  /** Existing profiles fold to a one-line header; only the open one renders its sheet. */
  open?: boolean;
  onToggle?: () => void;
  onCancel?: () => void;
  onSaved?: (saved: PersonProfile) => void;
  onSave: (input: {
    id?: string;
    name: string;
    heightCm?: number | null;
  }) => Promise<PersonProfile>;
  onDelete?: () => void;
  onError?: (cause: unknown) => void;
  onPhoto: (profileId: string, slot: PhotoSlotId, file: File) => Promise<void>;
  onRemovePhoto: (profileId: string, photoId: string) => Promise<void>;
  sheet: SheetApi;
}) {
  const [draft, setDraft] = useState({
    name: profile?.name ?? "",
    heightCm: profile?.heightCm != null ? String(profile.heightCm) : "",
  });
  const [pending, setPending] = useState<Partial<Record<PhotoSlotId, { file: File; url: string }>>>({});
  const pendingRef = useRef(pending);
  pendingRef.current = pending;

  useEffect(() => {
    return () => {
      for (const item of Object.values(pendingRef.current)) {
        if (item) URL.revokeObjectURL(item.url);
      }
    };
  }, []);

  const previewFor = (slot: PhotoSlotId): string | null => {
    if (pending[slot]) return pending[slot]!.url;
    const photo = profile?.refs[slot];
    return photo ? previews[photo.id] ?? null : null;
  };

  const pickSlot = async (slot: PhotoSlotId, file: File) => {
    if (profile) {
      await onPhoto(profile.id, slot, file);
      return;
    }
    setPending((current) => {
      const previous = current[slot];
      if (previous) URL.revokeObjectURL(previous.url);
      return { ...current, [slot]: { file, url: URL.createObjectURL(file) } };
    });
  };

  const pickFaces = async (files: File[], start = 0) => {
    for (let index = 0; index < files.length && start + index < FACE_PICK_SLOTS.length; index += 1) {
      await pickSlot(FACE_PICK_SLOTS[start + index]!, files[index]!);
    }
  };

  const clearSlot = async (slot: PhotoSlotId) => {
    if (profile) {
      const photo = profile.refs[slot];
      if (photo) await onRemovePhoto(profile.id, photo.id);
      return;
    }
    setPending((current) => {
      const previous = current[slot];
      if (previous) URL.revokeObjectURL(previous.url);
      const next = { ...current };
      delete next[slot];
      return next;
    });
  };

  const [prompts, setPrompts] = useState<Partial<Record<SlotId, string>>>({});
  const [promptSlot, setPromptSlot] = useState<SlotId | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const hasFront = Boolean(profile?.refs["face-front"]);
  const slotBusy = (slot: SlotId) => (profile ? sheet.busy.has(`${profile.id}:${slot}`) : false);
  const building = Boolean(profile && sheet.progress?.profileId === profile.id);
  const buildable = profile
    ? DEFAULT_SHEET_SLOTS.filter((slot) => !profile.refs[slot] && !profile.candidates[slot])
    : [];
  // A new person only picks face photos; the rest of the sheet is filled once the profile exists.
  const groups = profile ? SHEET_GROUP_ORDER : SHEET_GROUP_ORDER.filter(({ group }) => group === "face");
  const filledCount = profile ? ALL_SHEET_SLOTS.filter((slot) => profile.refs[slot]).length : 0;
  const candidateCount = profile ? ALL_SHEET_SLOTS.filter((slot) => profile.candidates[slot]).length : 0;
  const avatarPhoto = profile?.refs["face-front"] ?? profile?.refs["face-34-left"] ?? profile?.refs["face-34-right"];
  const avatar = avatarPhoto ? previews[avatarPhoto.id] : undefined;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void (async () => {
      try {
        const trimmedHeight = draft.heightCm.trim();
        const parsedHeight = trimmedHeight === "" ? null : Number(trimmedHeight);
        const saved = await onSave({
          ...(profile?.id ? { id: profile.id } : {}),
          name: draft.name.trim(),
          heightCm: parsedHeight != null && Number.isFinite(parsedHeight) ? Math.round(parsedHeight) : null,
        });
        const uploads = Object.entries(pending) as Array<[PhotoSlotId, { file: File; url: string }]>;
        for (const [slot, item] of uploads) {
          await onPhoto(saved.id, slot, item.file);
          URL.revokeObjectURL(item.url);
        }
        setPending({});
        onSaved?.(saved);
      } catch (cause) {
        onError?.(cause);
      }
    })();
  };

  const header = profile ? (
    <button
      type="button"
      aria-expanded={open}
      className="flex w-full items-center gap-3 rounded-lg p-3 text-left hover:bg-muted/50"
      onClick={onToggle}
    >
      <span className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted">
        {avatar ? (
          <img src={avatar} alt="" decoding="async" className="size-full object-cover" />
        ) : (
          <Icon name="UserRound" className="size-5 text-muted-foreground" />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium">{profile.name}</span>
        <span className="truncate text-xs text-muted-foreground">
          {profile.heightCm ? `${t("personHeightMeta", { height: profile.heightCm }, locale)} · ` : ""}
          {t("sheetCount", { filled: filledCount, total: ALL_SHEET_SLOTS.length }, locale)}
        </span>
      </span>
      {building && sheet.progress ? (
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          <Icon name="Loading" className={`size-3.5 ${SPIN_CLASS}`} />
          {sheet.progress.done}/{sheet.progress.total}
        </span>
      ) : null}
      {candidateCount > 0 ? (
        <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
          {t("candidatesWaiting", { count: candidateCount }, locale)}
        </span>
      ) : null}
      <Icon
        name="ChevronDown"
        className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
      />
    </button>
  ) : (
    <div className="flex items-start justify-between gap-2 px-4 pt-4">
      <div>
        <h2 className="text-sm font-medium">{t("newPerson", {}, locale)}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{t("newPersonHint", {}, locale)}</p>
      </div>
      {onCancel ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 shrink-0"
          aria-label={t("cancelGenerate", {}, locale)}
          onClick={onCancel}
        >
          <Icon name="X" className="size-4" />
        </Button>
      ) : null}
    </div>
  );

  const fields = (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <Field label={t("name", {}, locale)} className="sm:col-span-2">
        <Input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} required />
      </Field>
      <Field label={t("heightOptional", {}, locale)} hint={t("heightHelper", {}, locale)}>
        <Input
          type="number"
          min={120}
          max={230}
          placeholder="170"
          value={draft.heightCm}
          onChange={(event) => setDraft({ ...draft, heightCm: event.target.value })}
        />
      </Field>
    </div>
  );

  const footer = (
    <div className="flex flex-wrap items-center gap-2">
      {onDelete && confirmDelete ? (
        <>
          <span className="text-xs text-muted-foreground">
            {t("deletePersonConfirm", { name: profile?.name ?? "" }, locale)}
          </span>
          <Button type="button" variant="destructive" size="sm" onClick={onDelete}>
            {t("deletePerson", {}, locale)}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
            {t("cancelGenerate", {}, locale)}
          </Button>
        </>
      ) : onDelete ? (
        <Button type="button" variant="ghost" size="sm" className="text-destructive" onClick={() => setConfirmDelete(true)}>
          {t("deletePerson", {}, locale)}
        </Button>
      ) : null}
      <span className="flex-1" />
      <Button type="submit" size="sm">
        {profile ? t("saveChanges", {}, locale) : t("addPerson", {}, locale)}
      </Button>
    </div>
  );

  const promptLabel = promptSlot ? t(slotLabelKey(promptSlot) as I18nKey, {}, locale) : "";

  return (
    <Card className="p-0">
      {header}
      {open ? (
        <form className={`flex flex-col gap-5 p-4 ${profile ? "border-t border-border" : ""}`} onSubmit={submit}>
          {profile ? null : fields}
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">{t("photos", {}, locale)}</h3>
              <div className="flex flex-wrap items-center gap-2">
                <label>
                  <span className="sr-only">{t("addPhotos", {}, locale)}</span>
                  <Button type="button" variant="outline" size="sm" asChild>
                    <span>{t("addPhotos", {}, locale)}</span>
                  </Button>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    className="sr-only"
                    onChange={(event: ChangeEvent<HTMLInputElement>) => {
                      const files = imageFiles(event.target.files, 3);
                      event.target.value = "";
                      if (files.length > 0) void pickFaces(files);
                    }}
                  />
                </label>
                {profile ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={!hasFront || building || buildable.length === 0}
                    onClick={() => void sheet.build(profile.id)}
                  >
                    <Icon name={building ? "Loading" : "Palette"} className={`size-4 ${building ? SPIN_CLASS : ""}`} />
                    {building && sheet.progress
                      ? t("buildSheetProgress", { done: sheet.progress.done, total: sheet.progress.total }, locale)
                      : buildable.length > 0
                        ? t("buildSheetCount", { count: buildable.length }, locale)
                        : t("buildSheet", {}, locale)}
                  </Button>
                ) : null}
              </div>
            </div>
            {profile ? (
              <p className="text-xs text-muted-foreground">
                {!hasFront
                  ? t("buildSheetNeedFace", {}, locale)
                  : buildable.length === 0
                    ? t("buildSheetNothing", {}, locale)
                    : t("buildSheetHint", {}, locale)}
              </p>
            ) : null}
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer select-none">{t("sheetHelp", {}, locale)}</summary>
              <p className="mt-1">{t("addPhotosHint", {}, locale)}</p>
              <p className="mt-1">{t("sheetHint", {}, locale)}</p>
            </details>
            {groups.map(({ group, title }) => {
              const slots = SLOT_GROUPS[group];
              const filled = profile ? slots.filter((slot) => profile.refs[slot]).length : 0;
              return (
                <div key={group} className="flex flex-col gap-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <h4 className="text-xs font-medium">{t(title, {}, locale)}</h4>
                    {profile ? (
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {filled}/{slots.length}
                      </span>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5">
                    {slots.map((slot) => {
                      const candidate = profile?.candidates[slot];
                      const candidatePreview = candidate ? previews[candidate.id] ?? null : null;
                      const shown = candidate ? candidatePreview : previewFor(slot);
                      const generated = isSheetSlot(slot);
                      const busy = slotBusy(slot);
                      const label = t(slotLabelKey(slot) as I18nKey, {}, locale);
                      const canGenerate = Boolean(profile && generated && hasFront);
                      const regenerate = Boolean(candidate || profile?.refs[slot]);
                      return (
                        <div key={slot} className="flex min-w-0 flex-col gap-1">
                          <PhotoSlot
                            locale={locale}
                            multiple={FACE_PICK_SLOTS.includes(slot)}
                            label={label}
                            preview={shown}
                            loading={Boolean(candidate || profile?.refs[slot]) && !shown}
                            candidate={Boolean(candidate)}
                            busy={busy}
                            title={generated ? undefined : t("sheetUploadOnly", {}, locale)}
                            onPick={(files) =>
                              FACE_PICK_SLOTS.includes(slot)
                                ? void pickFaces(files, FACE_PICK_SLOTS.indexOf(slot))
                                : void pickSlot(slot, files[0]!)
                            }
                            onClear={() => void clearSlot(slot)}
                            actions={
                              canGenerate && profile ? (
                                <>
                                  <Button
                                    type="button"
                                    size="icon"
                                    variant="secondary"
                                    className="size-7 shrink-0"
                                    disabled={busy || building}
                                    aria-label={`${label}: ${regenerate ? t("sheetRegenerate", {}, locale) : t("sheetGenerate", {}, locale)}`}
                                    onClick={() => void sheet.slot(profile.id, slot, prompts[slot] ?? "")}
                                  >
                                    <Icon name="ArrowReloadHorizontal" className="size-3.5" />
                                  </Button>
                                  <Button
                                    type="button"
                                    size="icon"
                                    variant="secondary"
                                    className={`size-7 shrink-0 ${prompts[slot]?.trim() ? "text-primary" : ""}`}
                                    disabled={busy || building}
                                    aria-label={`${label}: ${t("editPrompt", {}, locale)}`}
                                    onClick={() => setPromptSlot(slot)}
                                  >
                                    <Icon name="Edit" className="size-3.5" />
                                  </Button>
                                </>
                              ) : null
                            }
                          />
                          {profile && candidate ? (
                            <div className="flex gap-1">
                              <Button
                                type="button"
                                size="sm"
                                className="h-7 min-w-0 flex-1 px-1 text-xs"
                                disabled={busy}
                                onClick={() => void sheet.accept(profile.id, slot)}
                              >
                                <Icon name="Check" className="size-3.5" />
                                {t("sheetAccept", {}, locale)}
                              </Button>
                              <Button
                                type="button"
                                size="icon"
                                variant="outline"
                                className="size-7 shrink-0"
                                disabled={busy}
                                aria-label={t("sheetDiscard", {}, locale)}
                                onClick={() => void sheet.discard(profile.id, slot)}
                              >
                                <Icon name="X" className="size-3.5" />
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </section>
          {profile ? (
            <details className="border-t border-border pt-4">
              <summary className="cursor-pointer select-none text-sm font-medium">{t("details", {}, locale)}</summary>
              <div className="mt-3 flex flex-col gap-4">
                {fields}
                {footer}
              </div>
            </details>
          ) : (
            footer
          )}
        </form>
      ) : null}
      {profile && promptSlot ? (
        <Dialog open onOpenChange={(next) => { if (!next) setPromptSlot(null); }}>
          <DialogContent className="w-[min(96vw,32rem)] max-w-[min(96vw,32rem)]">
            <DialogTitle className="text-sm font-medium">{promptLabel}</DialogTitle>
            <DialogDescription className="text-xs">{t("sheetPromptHint", {}, locale)}</DialogDescription>
            <textarea
              className="min-h-40 w-full rounded-md border border-input bg-background p-2 text-xs"
              value={prompts[promptSlot] ?? ""}
              placeholder={sheetPrompt(promptSlot)}
              aria-label={`${promptLabel}: ${t("sheetPrompt", {}, locale)}`}
              onChange={(event) => setPrompts({ ...prompts, [promptSlot]: event.target.value })}
            />
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                disabled={slotBusy(promptSlot) || building}
                onClick={() => {
                  void sheet.slot(profile.id, promptSlot, prompts[promptSlot] ?? "");
                  setPromptSlot(null);
                }}
              >
                <Icon name="ArrowReloadHorizontal" className="size-3.5" />
                {profile.refs[promptSlot] || profile.candidates[promptSlot]
                  ? t("sheetRegenerate", {}, locale)
                  : t("sheetGenerate", {}, locale)}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </Card>
  );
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
  const [creatingPerson, setCreatingPerson] = useState(false);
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
    if (tab !== "gallery") return;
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

  const requestedPhotos = useRef(new Set<string>());
  useEffect(() => {
    if (tab !== "people") return;
    // A single profile opens by itself; with several, only the open one loads its whole sheet.
    const openId = profiles.length === 1 ? profiles[0]!.id : openProfileId;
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
    async (item: GenerationItem) => {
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
          projectPath: item.projectPath,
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
          id === "nano-banana-3" || id === "nano-banana-2" || id === "nano-banana-2.1" || id === "nano-banana-pro" || id === "muse-image",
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
                          resolution: model === "muse-image" ? undefined : resolution,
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
          ) : tab === "people" || tab === "settings" ? (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto box-border w-full max-w-3xl px-4 pb-8 pt-3 md:px-5 md:pt-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h1 className="text-xl font-medium">
                      {tab === "people" ? t("tabPeople", {}, locale) : t("tabSettings", {}, locale)}
                    </h1>
                    {tab === "people" ? (
                      <p className="mt-1 text-sm text-muted-foreground">{t("peopleHint", {}, locale)}</p>
                    ) : null}
                    {tab === "settings" ? (
                      <p className="mt-1 text-sm text-muted-foreground">{t("settingsHint", {}, locale)}</p>
                    ) : null}
                  </div>
                  {tab === "settings" ? (
                    <div className="flex items-center gap-1" role="group" aria-label={t("language", {}, locale)}>
                      {(["auto", "en", "ru"] as const).map((item) => (
                        <Button
                          key={item}
                          type="button"
                          size="sm"
                          variant={(settings?.uiLocale ?? "auto") === item ? "default" : "outline"}
                          onClick={() => saveSettings({ uiLocale: item })}
                        >
                          {item === "auto"
                            ? t("languageAuto", {}, locale)
                            : item === "en"
                              ? t("languageEn", {}, locale)
                              : t("languageRu", {}, locale)}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                  {tab === "people" && !creatingPerson ? (
                    <Button type="button" size="sm" onClick={() => setCreatingPerson(true)}>
                      <Icon name="Plus" className="size-4" />
                      {t("addPerson", {}, locale)}
                    </Button>
                  ) : null}
                </div>

                {tab === "settings" && settings ? (
                  <div className="mt-5 flex flex-col gap-5">
                    <section className="flex flex-col gap-3">
                      <h2 className="text-sm font-medium">{t("keysHeading", {}, locale)}</h2>
                      <KeyBlock
                        label={t("openluxKey", {}, locale)}
                        catalog={catalog}
                        catalogName={settings.openluxKeyCatalog}
                        configured={secrets.openluxConfigured}
                        locale={locale}
                        onLink={(name) => saveSettings({ openluxKeyCatalog: name })}
                        onSave={saveProviderKey("openlux")}
                      />
                      <KeyBlock
                        label={t("kieKey", {}, locale)}
                        catalog={catalog}
                        catalogName={settings.kieKeyCatalog}
                        configured={secrets.kieConfigured}
                        locale={locale}
                        onLink={(name) => saveSettings({ kieKeyCatalog: name })}
                        onSave={saveProviderKey("kie")}
                      />
                      <KeyBlock
                        label={t("falKey", {}, locale)}
                        catalog={catalog}
                        catalogName={settings.falKeyCatalog}
                        configured={secrets.falConfigured}
                        locale={locale}
                        onLink={(name) => saveSettings({ falKeyCatalog: name })}
                        onSave={saveProviderKey("fal")}
                      />
                    </section>

                    <section>
                      <h2 className="mb-3 text-sm font-medium">{t("modelsHeading", {}, locale)}</h2>
                      <ModelCatalogField settings={settings} locale={locale} onChange={saveSettings} />
                      <p className="mt-2 text-xs text-muted-foreground">{t("gatewayRoutingHint", {}, locale)}</p>

                      <label className="mt-4 block text-sm">
                        {t("defaultGateway", {}, locale)}
                        <select
                          className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
                          value={settings.defaultGateway}
                          onChange={(event) => {
                            const val = event.target.value;
                            saveSettings({
                              defaultGateway: val === "openlux" || val === "kie" || val === "fal" ? val : "openlux",
                            });
                          }}
                        >
                          <option value="openlux">{t("gatewayOpenlux", {}, locale)}</option>
                          <option value="kie">{t("gatewayKie", {}, locale)}</option>
                          <option value="fal">{t("gatewayFal", {}, locale)}</option>
                        </select>
                      </label>

                      <label className="mt-4 block text-sm">
                        {t("thinkingLevelLabel", {}, locale)}
                        <select
                          className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
                          value={settings.thinkingLevel}
                          onChange={(event) => {
                            const val = event.target.value as ThinkingLevel;
                            saveSettings({ thinkingLevel: val });
                          }}
                        >
                          <option value="minimal">{t("thinkingMinimal", {}, locale)}</option>
                          <option value="medium">{t("thinkingMedium", {}, locale)}</option>
                          <option value="high">{t("thinkingHigh", {}, locale)}</option>
                        </select>
                      </label>
                      <p className="mt-1 text-xs text-muted-foreground">{t("thinkingLevelHint", {}, locale)}</p>

                      <label className="mt-4 block text-sm">
                        {t("concurrencyLabel", {}, locale)}
                        <select
                          className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
                          value={settings.concurrency}
                          onChange={(event) => saveSettings({ concurrency: Number(event.target.value) })}
                        >
                          {Array.from({ length: MAX_CONCURRENCY }, (_, index) => index + 1).map((count) => (
                            <option key={count} value={count}>
                              {count}
                            </option>
                          ))}
                        </select>
                      </label>
                      <p className="mt-1 text-xs text-muted-foreground">{t("concurrencyHint", {}, locale)}</p>

                      <label className="mt-4 block text-sm">
                        {t("autoApproveGenerateLabel", {}, locale)}
                        <select
                          className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
                          value={settings.autoApproveGenerate ? "on" : "off"}
                          onChange={(event) => saveSettings({ autoApproveGenerate: event.target.value === "on" })}
                        >
                          <option value="off">{t("autoApproveGenerateOff", {}, locale)}</option>
                          <option value="on">{t("autoApproveGenerateOn", {}, locale)}</option>
                        </select>
                      </label>
                      <p className="mt-1 text-xs text-muted-foreground">{t("autoApproveGenerateHint", {}, locale)}</p>

                      <form
                        className="mt-4 flex flex-col gap-1"
                        onSubmit={(event) => {
                          event.preventDefault();
                          saveSettings({ blenderPath: blenderDraft.trim() });
                        }}
                      >
                        <span className="text-sm">{t("blenderPath", {}, locale)}</span>
                        <div className="flex gap-2">
                          <Input
                            value={blenderDraft}
                            onChange={(event) => setBlenderDraft(event.target.value)}
                            placeholder="/Applications/Blender.app/Contents/MacOS/Blender"
                          />
                          <Button type="submit" size="sm" variant="outline">
                            {t("saveChanges", {}, locale)}
                          </Button>
                        </div>
                        <p className="text-xs text-muted-foreground">{t("blenderPathHint", {}, locale)}</p>
                      </form>
                    </section>
                  </div>
                ) : null}

                {tab === "people" ? (
                  <div className="mt-5 flex flex-col gap-3">
                    <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                      <Icon name="Info" className="mt-0.5 size-4 shrink-0 text-primary" />
                      <span>{t("peopleAutoSlotBanner", {}, locale)}</span>
                    </div>
                    {creatingPerson ? (
                      <PersonCard
                        locale={locale}
                        previews={photoPreviews}
                        onError={report}
                        onCancel={() => setCreatingPerson(false)}
                        onSaved={(saved) => {
                          setCreatingPerson(false);
                          setOpenProfileId(saved.id);
                        }}
                        onSave={async (input) => {
                          const saved = await api.save_profile(input);
                          load();
                          return saved;
                        }}
                        onPhoto={uploadPhoto}
                        onRemovePhoto={async (id, photoId) => {
                          await api.remove_photo({ profileId: id, photoId });
                          load();
                        }}
                        sheet={sheetApi}
                      />
                    ) : null}
                    {profiles.length === 0 ? (
                      creatingPerson ? null : <EmptyState>{t("noPeople", {}, locale)}</EmptyState>
                    ) : (
                      <ul className="flex flex-col gap-3">
                        {profiles.map((profile) => {
                          const open = profiles.length === 1 || openProfileId === profile.id;
                          return (
                            <li key={profile.id}>
                              <PersonCard
                                profile={profile}
                                locale={locale}
                                previews={photoPreviews}
                                open={open}
                                onToggle={() => setOpenProfileId(open ? null : profile.id)}
                                onError={report}
                                onSave={(input) =>
                                  api.save_profile(input).then((saved) => {
                                    load();
                                    return saved;
                                  })
                                }
                                onDelete={() => void api.delete_profile({ id: profile.id }).then(load, report)}
                                onPhoto={uploadPhoto}
                                onRemovePhoto={async (id, photoId) => {
                                  await api.remove_photo({ profileId: id, photoId });
                                  load();
                                }}
                                sheet={sheetApi}
                              />
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                ) : null}
              </div>
            </div>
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
