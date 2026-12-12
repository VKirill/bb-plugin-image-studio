import { useEffect, useMemo, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Icon, preloadExtendedIcons } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { t } from "../../../../i18n";
import type { I18nKey, Locale } from "../../../../i18n";
import type { PersonProfile } from "../../../profiles";
import { SLOT_GROUPS, slotLabelKey, type SlotGroup, type SlotId } from "../../../slots";
import { DEFAULT_SHEET_SLOTS, isSheetSlot, sheetPrompt } from "../../../sheet";

export type SheetApi = {
  busy: ReadonlySet<string>;
  progress: { profileId: string; done: number; total: number } | null;
  slot: (profileId: string, slot: SlotId, customPrompt: string) => void;
  accept: (profileId: string, slot: SlotId) => void;
  discard: (profileId: string, slot: SlotId) => void;
  build: (profileId: string) => void;
};

export type PeoplePanelProps = {
  profiles: PersonProfile[];
  photoPreviews: Record<string, string>;
  locale: Locale;
  selectedProfileId: string | null;
  onSelectProfile: (id: string | null) => void;
  onSaveProfile: (input: { id?: string; name: string; heightCm?: number | null }) => Promise<void>;
  onDeleteProfile: (id: string) => Promise<void>;
  onUploadPhoto: (profileId: string, slot: SlotId, file: File) => Promise<void>;
  onRemovePhoto: (profileId: string, photoId: string) => Promise<void>;
  onError?: (cause: unknown) => void;
  sheet: SheetApi;
};

/** The three face slots one multi-file pick fills, in order. */
const FACE_PICK_SLOTS: readonly SlotId[] = ["face-front", "face-34-left", "face-34-right"];

const SHEET_GROUP_ORDER: ReadonlyArray<{ group: SlotGroup; title: I18nKey }> = [
  { group: "face", title: "sheetFace" },
  { group: "body", title: "sheetBody" },
  { group: "details", title: "sheetDetails" },
];

const ALL_SHEET_SLOTS: readonly SlotId[] = SHEET_GROUP_ORDER.flatMap(({ group }) => SLOT_GROUPS[group]);
const SPIN_CLASS = "animate-spin";
const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function imageFiles(list: FileList | null, max: number): File[] {
  return Array.from(list ?? []).filter((file) => IMAGE_TYPES.has(file.type)).slice(0, max);
}

function parseHeight(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Math.round(Number(trimmed));
  if (!Number.isFinite(parsed)) return null;
  return Math.min(230, Math.max(120, parsed));
}

function InfoBanner({ locale }: { locale: Locale }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
      <Icon name="Info" className="mt-0.5 size-4 shrink-0 text-primary" />
      {/* Pencil key peoplePhotoFirstBanner; closest existing key is peopleAutoSlotBanner. */}
      <span>{t("peopleAutoSlotBanner", {}, locale)}</span>
    </div>
  );
}

function SlotCard({
  profileId,
  slot,
  label,
  preview,
  loading,
  candidate,
  busy,
  promptOpen,
  promptValue,
  locale,
  multiple,
  onPick,
  onClear,
  onGenerate,
  onTogglePrompt,
  onPromptChange,
}: {
  profileId: string;
  slot: SlotId;
  label: string;
  preview: string | null;
  loading?: boolean;
  candidate?: boolean;
  busy?: boolean;
  promptOpen: boolean;
  promptValue: string;
  locale: Locale;
  multiple?: boolean;
  onPick: (files: File[]) => void;
  onClear?: () => void;
  onGenerate: () => void;
  onTogglePrompt: () => void;
  onPromptChange: (value: string) => void;
}) {
  const generated = isSheetSlot(slot);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="relative">
        <label
          aria-label={preview ? label : label + ": " + t("uploadPhoto", {}, locale)}
          className={
            "relative flex aspect-square w-full cursor-pointer items-center justify-center overflow-hidden rounded-md border bg-muted/40 hover:bg-muted " +
            (candidate
              ? "border-solid border-primary ring-1 ring-primary"
              : preview || loading
                ? "border-solid border-border"
                : "border-dashed border-border") +
            (loading && !preview ? " animate-pulse" : "")
          }
        >
          {preview ? (
            <img src={preview} alt={label} decoding="async" className="size-full object-cover" />
          ) : loading ? null : (
            <Icon name="Plus" className="size-5 text-muted-foreground" />
          )}
          {candidate ? (
            <span className="pointer-events-none absolute bottom-1 left-1 rounded bg-background/85 px-1 py-0.5 text-[10px] font-medium">
              {t("sheetCandidate", {}, locale)}
            </span>
          ) : null}
          {busy ? (
            <span className="absolute inset-0 flex items-center justify-center bg-background/60">
              <Icon name="Loading" className={"size-5 " + SPIN_CLASS} />
            </span>
          ) : null}
          <input
            type="file"
            accept={IMAGE_ACCEPT}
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
            <Icon name="Trash2" className="size-3.5" />
          </Button>
        ) : null}
        {generated ? (
          <div className="absolute bottom-1 right-1 flex gap-1">
            <Button
              type="button"
              size="icon"
              variant="secondary"
              className="size-7 shrink-0"
              disabled={busy}
              aria-label={label + ": " + t("sheetGenerate", {}, locale)}
              onClick={(event) => {
                event.preventDefault();
                onGenerate();
              }}
            >
              <Icon name="ArrowReloadHorizontal" className="size-3.5" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="secondary"
              className={"size-7 shrink-0" + (promptValue.trim() !== "" ? " text-primary" : "")}
              disabled={busy}
              aria-label={label + ": " + t("editPrompt", {}, locale)}
              aria-expanded={promptOpen}
              onClick={(event) => {
                event.preventDefault();
                onTogglePrompt();
              }}
            >
              <Icon name="Edit" className="size-3.5" />
            </Button>
          </div>
        ) : null}
      </div>
      <span className="truncate text-xs text-muted-foreground" title={generated ? undefined : t("sheetUploadOnly", {}, locale)}>
        {label}
      </span>
      {generated && promptOpen ? (
        <div className="flex flex-col gap-1">
          <textarea
            className="min-h-16 w-full rounded-md border border-input bg-background p-1.5 text-xs"
            value={promptValue}
            placeholder={sheetPrompt(slot)}
            aria-label={label + ": " + t("sheetPrompt", {}, locale)}
            onChange={(event) => onPromptChange(event.target.value)}
          />
          <p className="text-[11px] text-muted-foreground">{t("sheetPromptHint", {}, locale)}</p>
        </div>
      ) : null}
      <span className="hidden">{profileId}</span>
    </div>
  );
}

function CreateProfileCard({
  locale,
  saving,
  onSave,
  onCancel,
}: {
  locale: Locale;
  saving: boolean;
  onSave: (input: { name: string; heightCm?: number | null }) => void;
  onCancel: (() => void) | null;
}) {
  const [name, setName] = useState("");
  const [height, setHeight] = useState("");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (name.trim() === "" || saving) return;
    onSave({ name: name.trim(), heightCm: parseHeight(height) });
  };
  return (
    <Card className="p-4">
      <form className="flex flex-col gap-3" onSubmit={submit}>
        <label className="flex min-w-0 flex-col gap-1">
          {/* Pencil key personName; closest existing key is name. */}
          <span className="text-xs text-muted-foreground">{t("name", {}, locale)}</span>
          <Input value={name} onChange={(event) => setName(event.target.value)} required autoFocus />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          {/* Pencil keys personHeight / personHeightHint; closest existing keys below. */}
          <span className="text-xs text-muted-foreground">{t("heightOptional", {}, locale)}</span>
          <Input
            type="number"
            min={120}
            max={230}
            placeholder="170"
            value={height}
            onChange={(event) => setHeight(event.target.value)}
          />
          <span className="text-[11px] text-muted-foreground">{t("heightHelper", {}, locale)}</span>
        </label>
        <InfoBanner locale={locale} />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" disabled={saving || name.trim() === ""}>
            {saving ? <Icon name="Loading" className={"size-4 " + SPIN_CLASS} /> : null}
            {t("addPerson", {}, locale)}
          </Button>
          {onCancel ? (
            <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
              {t("cancelGenerate", {}, locale)}
            </Button>
          ) : null}
        </div>
      </form>
    </Card>
  );
}

function ActiveProfileView({
  active,
  photoPreviews,
  locale,
  sheet,
  onSaveProfile,
  onDeleteProfile,
  onUploadPhoto,
  onRemovePhoto,
  onError,
}: {
  active: PersonProfile;
  photoPreviews: Record<string, string>;
  locale: Locale;
  sheet: SheetApi;
  onSaveProfile: PeoplePanelProps["onSaveProfile"];
  onDeleteProfile: PeoplePanelProps["onDeleteProfile"];
  onUploadPhoto: PeoplePanelProps["onUploadPhoto"];
  onRemovePhoto: PeoplePanelProps["onRemovePhoto"];
  onError?: PeoplePanelProps["onError"];
}) {
  const [name, setName] = useState(active.name);
  const [height, setHeight] = useState(active.heightCm != null ? String(active.heightCm) : "");
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [prompts, setPrompts] = useState<Partial<Record<SlotId, string>>>({});
  const [promptOpen, setPromptOpen] = useState<SlotId | null>(null);

  const previewFor = (slot: SlotId): { shown: string | null; loading: boolean; candidate: boolean } => {
    const candidate = active.candidates[slot];
    if (candidate) {
      const shown = candidate ? (photoPreviews[candidate.id] ?? null) : null;
      return { shown, loading: !shown, candidate: true };
    }
    const ref = active.refs[slot];
    if (!ref) return { shown: null, loading: false, candidate: false };
    const shown = photoPreviews[ref.id] ?? null;
    return { shown, loading: !shown, candidate: false };
  };

  const uploadToSlot = (slot: SlotId, files: File[]) => {
    if (files.length === 0) return;
    if (FACE_PICK_SLOTS.includes(slot)) {
      const empty = FACE_PICK_SLOTS.filter((face) => !active.refs[face] && !active.candidates[face]);
      const targets = empty.length > 0 ? empty : [...FACE_PICK_SLOTS];
      void (async () => {
        const queue = files.slice(0, targets.length);
        for (let index = 0; index < queue.length; index += 1) {
          await onUploadPhoto(active.id, targets[index]!, queue[index]!);
        }
      })().catch((cause) => onError?.(cause));
      return;
    }
    const first = files[0];
    if (first) void onUploadPhoto(active.id, slot, first).catch((cause) => onError?.(cause));
  };

  const submitParams = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (name.trim() === "" || saving) return;
    setSaving(true);
    void Promise.resolve(onSaveProfile({ id: active.id, name: name.trim(), heightCm: parseHeight(height) }))
      .catch((cause) => onError?.(cause))
      .finally(() => setSaving(false));
  };

  const slotBusy = (slot: SlotId) => sheet.busy.has(active.id + ":" + slot);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[320px_1fr]">
      <Card className="h-fit p-4">
        <form className="flex flex-col gap-3" onSubmit={submitParams}>
          <h2 className="text-sm font-medium">{t("peopleProfileParams", {}, locale)}</h2>
          <label className="flex min-w-0 flex-col gap-1">
            <span className="text-xs text-muted-foreground">{t("name", {}, locale)}</span>
            <Input value={name} onChange={(event) => setName(event.target.value)} required />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className="text-xs text-muted-foreground">{t("heightOptional", {}, locale)}</span>
            <Input
              type="number"
              min={120}
              max={230}
              placeholder="170"
              value={height}
              onChange={(event) => setHeight(event.target.value)}
            />
            <span className="text-[11px] text-muted-foreground">{t("heightHelper", {}, locale)}</span>
          </label>
          <InfoBanner locale={locale} />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={saving || name.trim() === ""}>
              {t("saveChanges", {}, locale)}
            </Button>
            {confirmDelete ? (
              <>
                <span className="text-xs text-muted-foreground">
                  {t("deletePersonConfirm", { name: active.name }, locale)}
                </span>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => void onDeleteProfile(active.id).catch((cause) => onError?.(cause))}
                >
                  {t("deletePerson", {}, locale)}
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                  {t("cancelGenerate", {}, locale)}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive"
                onClick={() => setConfirmDelete(true)}
              >
                {t("deletePerson", {}, locale)}
              </Button>
            )}
          </div>
          <label className="flex flex-col gap-1 border-t border-border pt-3">
            <span className="text-xs text-muted-foreground">{t("addPhotos", {}, locale)}</span>
            <span className="text-[11px] text-muted-foreground">{t("addPhotosHint", {}, locale)}</span>
            <Button type="button" variant="outline" size="sm" asChild>
              <span>
                <Icon name="UserRoundPlus" className="size-4" />
                {t("addPhotos", {}, locale)}
              </span>
            </Button>
            <input
              type="file"
              accept={IMAGE_ACCEPT}
              multiple
              className="sr-only"
              onChange={(event: ChangeEvent<HTMLInputElement>) => {
                const files = imageFiles(event.target.files, 3);
                event.target.value = "";
                if (files.length > 0) uploadToSlot("face-front", files);
              }}
            />
          </label>
        </form>
      </Card>

      <div className="flex min-w-0 flex-1 flex-col gap-4">
        {SHEET_GROUP_ORDER.map(({ group, title }) => {
          const slots = SLOT_GROUPS[group];
          const filled = slots.filter((slot) => active.refs[slot]).length;
          return (
            <section key={group} className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-xs font-medium">{t(title, {}, locale)}</h3>
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums text-muted-foreground">
                  {filled} / {slots.length}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
                {slots.map((slot) => {
                  const { shown, loading, candidate } = previewFor(slot);
                  const label = t(slotLabelKey(slot) as I18nKey, {}, locale);
                  const busy = slotBusy(slot);
                  const ref = active.refs[slot];
                  return (
                    <div key={slot} className="flex min-w-0 flex-col gap-1">
                      <SlotCard
                        profileId={active.id}
                        slot={slot}
                        label={label}
                        preview={shown}
                        loading={loading}
                        candidate={candidate}
                        busy={busy}
                        promptOpen={promptOpen === slot}
                        promptValue={prompts[slot] ?? ""}
                        locale={locale}
                        multiple={FACE_PICK_SLOTS.includes(slot)}
                        onPick={(files) => uploadToSlot(slot, files)}
                        onClear={
                          ref && !candidate
                            ? () => void onRemovePhoto(active.id, ref.id).catch((cause) => onError?.(cause))
                            : undefined
                        }
                        onGenerate={() => sheet.slot(active.id, slot, prompts[slot] ?? "")}
                        onTogglePrompt={() => setPromptOpen((current) => (current === slot ? null : slot))}
                        onPromptChange={(value) => setPrompts((current) => ({ ...current, [slot]: value }))}
                      />
                      {candidate ? (
                        <div className="flex gap-1">
                          <Button
                            type="button"
                            size="sm"
                            className="h-7 min-w-0 flex-1 px-1 text-xs"
                            disabled={busy}
                            onClick={() => sheet.accept(active.id, slot)}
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
                            onClick={() => sheet.discard(active.id, slot)}
                          >
                            <Icon name="X" className="size-3.5" />
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

export function PeoplePanel({
  profiles,
  photoPreviews,
  locale,
  selectedProfileId,
  onSelectProfile,
  onSaveProfile,
  onDeleteProfile,
  onUploadPhoto,
  onRemovePhoto,
  onError,
  sheet,
}: PeoplePanelProps) {
  const [creating, setCreating] = useState(false);
  const [savingNew, setSavingNew] = useState(false);

  useEffect(() => {
    void preloadExtendedIcons();
  }, []);

  const active: PersonProfile | null = useMemo(() => {
    if (selectedProfileId) return profiles.find((profile) => profile.id === selectedProfileId) ?? null;
    return profiles[0] ?? null;
  }, [profiles, selectedProfileId]);

  const showCreate = creating || profiles.length === 0;
  const missing = useMemo(
    () =>
      active
        ? DEFAULT_SHEET_SLOTS.filter((slot) => !active.refs[slot] && !active.candidates[slot])
        : [],
    [active],
  );
  const building = Boolean(active && sheet.progress?.profileId === active.id);

  const createProfile = (input: { name: string; heightCm?: number | null }) => {
    setSavingNew(true);
    void Promise.resolve(onSaveProfile(input))
      .then(() => setCreating(false))
      .catch((cause) => onError?.(cause))
      .finally(() => setSavingNew(false));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {profiles.map((profile) => {
            const filled = ALL_SHEET_SLOTS.filter((slot) => profile.refs[slot]).length;
            const isActive = active?.id === profile.id;
            return (
              <Button
                key={profile.id}
                type="button"
                size="sm"
                variant={isActive ? "default" : "secondary"}
                aria-pressed={isActive}
                className="h-7 max-w-44 px-2.5 text-xs"
                onClick={() => {
                  setCreating(false);
                  onSelectProfile(profile.id);
                }}
              >
                <span className="truncate">
                  {profile.name} ({filled}/{ALL_SHEET_SLOTS.length})
                </span>
              </Button>
            );
          })}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2.5 text-xs"
            onClick={() => setCreating(true)}
          >
            <Icon name="Plus" className="size-3.5" />
            {t("peopleNewProfileBtn", {}, locale)}
          </Button>
        </div>
        {active && !showCreate ? (
          missing.length > 0 ? (
            <Button type="button" size="sm" disabled={building} onClick={() => sheet.build(active.id)}>
              {building && sheet.progress ? (
                <>
                  <Icon name="Loading" className={"size-3.5 " + SPIN_CLASS} />
                  {t("buildSheetProgress", { done: sheet.progress.done, total: sheet.progress.total }, locale)}
                </>
              ) : (
                <>
                  <Icon name="Plus" className="size-3.5" />
                  {t("peopleMissingSlotsBtn", { count: missing.length }, locale)}
                </>
              )}
            </Button>
          ) : (
            <span className="rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground">
              {t("peopleAllSlotsReady", {}, locale)}
            </span>
          )
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {showCreate ? (
          <div className="mx-auto flex w-full max-w-md flex-col gap-3">
            {profiles.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("peopleSelectProfileHint", {}, locale)}</p>
            ) : null}
            <CreateProfileCard
              locale={locale}
              saving={savingNew}
              onSave={createProfile}
              onCancel={profiles.length > 0 ? () => setCreating(false) : null}
            />
          </div>
        ) : active ? (
          <ActiveProfileView
            key={active.id}
            active={active}
            photoPreviews={photoPreviews}
            locale={locale}
            sheet={sheet}
            onSaveProfile={onSaveProfile}
            onDeleteProfile={onDeleteProfile}
            onUploadPhoto={onUploadPhoto}
            onRemovePhoto={onRemovePhoto}
            onError={onError}
          />
        ) : (
          <p className="text-sm text-muted-foreground">{t("peopleSelectProfileHint", {}, locale)}</p>
        )}
      </div>
    </div>
  );
}
