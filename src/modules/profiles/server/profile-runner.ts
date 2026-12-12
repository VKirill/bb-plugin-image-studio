import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sniffImageMime } from "../../../encode-webp.ts";
import { modelUsesResolution } from "../../../formats.ts";
import { atomicWrite } from "../../../journal.ts";
import { resolveRoute, type GatewayId, type ModelId } from "../../../models.ts";
import type { PersonProfile, SheetCandidate } from "../../../profiles.ts";
import { formatUnknownError } from "../../../providers.ts";
import { isStaleHandleError, mapParallel } from "../../../queue.ts";
import { enabledFromSettings, type StudioSettings } from "../../../settings.ts";
import {
  SHEET_ASPECT,
  SHEET_RESOLUTION,
  isSheetSlot,
  sheetModelFor,
  sheetPrompt,
  sheetRefCap,
  sheetRefOrder,
  sheetRouteError,
  sheetWaves,
} from "../../../sheet.ts";
import { FACE_SLOTS, SLOT_IDS, parseSlotId, type SlotId } from "../../../slots.ts";
import { attachCandidate, type ProfileStore } from "../../../store.ts";

export type SheetSlotResult = {
  slot: SlotId;
  ok: boolean;
  model?: string;
  gateway?: string;
  accepted?: boolean;
  refsUsed?: string[];
  seconds?: number;
  error?: string;
};

export type ProfileRunnerDeps = {
  rootDir: string;
  profileStore: ProfileStore;
  readSettings: () => Promise<StudioSettings>;
  resolvedKeys: () => Promise<{ openlux: string | null; fal: string | null; kie: string | null }>;
  cachedThumb: (cachePath: string, sourcePath: string) => Promise<Buffer>;
  trackJob: <T>(job: () => Promise<T>) => Promise<T>;
  isReloadingError: (error: unknown) => boolean;
  recoverIntervalSeconds: number;
  writePending: (
    id: string,
    entry: { kind: "candidate"; profileId: string; slot: SlotId; candidate: SheetCandidate },
  ) => Promise<void>;
  clearPending: (id: string) => Promise<void>;
  warn?: (message: string) => void;
  renderSheetImage: (input: {
    projectId: null;
    prompt: string;
    model: ModelId;
    profile: string;
    refSlots: SlotId[];
    refCap?: number;
    sheet: true;
    aspectRatio: string;
    resolution?: string;
  }) => Promise<{
    display: Buffer;
    model: ModelId;
    gateway: GatewayId;
    refsUsed: SlotId[];
  }>;
};

/** Pure prerequisite check for generating a reference-sheet slot (exported for unit tests). */
export function checkSheetSlotPrereq(
  profile: PersonProfile,
  slot: SlotId,
): { ok: true } | { ok: false; error: string } {
  if (!isSheetSlot(slot)) {
    return {
      ok: false,
      error: `Slot ${slot} is not generated: moles, tattoos and birthmarks must come from a real photo.`,
    };
  }
  if (!profile.refs["face-front"] && slot !== "face-front") {
    return {
      ok: false,
      error: `Add the front face photo of ${profile.name} first (slot face-front).`,
    };
  }
  if (slot === "face-front") {
    const otherFaces = FACE_SLOTS.filter((s) => s !== "face-front");
    const hasOtherFace = otherFaces.some((s) => Boolean(profile.refs[s]));
    if (!hasOtherFace) {
      return {
        ok: false,
        error: `Upload at least one other face angle photo of ${profile.name} (${otherFaces.join(", ")}) before generating face-front.`,
      };
    }
  }
  return { ok: true };
}

export function createProfileRunner(deps: ProfileRunnerDeps) {
  const { rootDir, profileStore } = deps;

  function profileDir(id: string): string {
    return join(rootDir, "profiles", id);
  }

  async function removeProfileFile(profileId: string, filename: string): Promise<void> {
    try {
      await unlink(join(profileDir(profileId), filename));
    } catch {
      // already gone
    }
    try {
      await unlink(join(profileDir(profileId), `${filename}.thumb.webp`));
    } catch {
      // no cached preview
    }
  }

  function saveProfile(input: { id?: string; name: string; heightCm?: number | null }): Promise<PersonProfile> {
    return profileStore.mutate(async (profiles) => {
      const now = new Date().toISOString();
      if (input.id) {
        const existing = profiles.find((item) => item.id === input.id);
        if (!existing) throw new Error("Profile not found");
        existing.name = input.name;
        existing.heightCm = input.heightCm ?? null;
        existing.updatedAt = now;
        return existing;
      }
      const created: PersonProfile = {
        id: randomUUID().slice(0, 8),
        name: input.name,
        heightCm: input.heightCm ?? null,
        refs: {},
        candidates: {},
        photos: [],
        manicurePhoto: null,
        createdAt: now,
        updatedAt: now,
      };
      profiles.push(created);
      return created;
    });
  }

  function deleteProfile(id: string): Promise<{ removed: boolean }> {
    return profileStore.mutate(async (profiles) => {
      const index = profiles.findIndex((item) => item.id === id);
      if (index === -1) return { removed: false };
      profiles.splice(index, 1);
      await rm(profileDir(id), { recursive: true, force: true });
      return { removed: true };
    });
  }

  async function addPhoto(input: {
    profileId: string;
    slot: string;
    filename: string;
    mimeType: "image/jpeg" | "image/png" | "image/webp";
    base64: string;
  }): Promise<PersonProfile> {
    const slot = parseSlotId(input.slot);
    if (!slot) throw new Error(`Unknown reference slot "${input.slot}".`);
    return profileStore.mutate(async (profiles) => {
      const profile = profiles.find((item) => item.id === input.profileId);
      if (!profile) throw new Error("Profile not found");
      const id = randomUUID().slice(0, 8);
      const safeName = `${id}-${input.filename.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80)}`;
      await mkdir(profileDir(profile.id), { recursive: true });
      await writeFile(join(profileDir(profile.id), safeName), Buffer.from(input.base64, "base64"));
      const previous = profile.refs[slot];
      profile.refs[slot] = { id, filename: safeName, mimeType: input.mimeType };
      if (previous) await removeProfileFile(profile.id, previous.filename);
      profile.updatedAt = new Date().toISOString();
      return profile;
    });
  }

  function removePhoto(input: { profileId: string; photoId: string }): Promise<PersonProfile> {
    return profileStore.mutate(async (profiles) => {
      const profile = profiles.find((item) => item.id === input.profileId);
      if (!profile) throw new Error("Profile not found");
      for (const slot of SLOT_IDS) {
        const photo = profile.refs[slot];
        if (photo?.id !== input.photoId) continue;
        delete profile.refs[slot];
        await removeProfileFile(profile.id, photo.filename);
      }
      profile.updatedAt = new Date().toISOString();
      return profile;
    });
  }

  async function profilePhotoPreview(input: {
    profileId: string;
    photoId: string;
  }): Promise<{ mimeType: string; base64: string }> {
    const profiles = await profileStore.list();
    const profile = profiles.find((item) => item.id === input.profileId);
    if (!profile) throw new Error("Profile not found");
    const photo =
      SLOT_IDS.map((slot) => profile.refs[slot]).find((item) => item?.id === input.photoId) ??
      SLOT_IDS.map((slot) => profile.candidates[slot]).find((item) => item?.id === input.photoId);
    if (!photo) throw new Error("Photo not found");
    const thumb = await deps.cachedThumb(
      join(profileDir(profile.id), `${photo.filename}.thumb.webp`),
      join(profileDir(profile.id), photo.filename),
    );
    return { mimeType: sniffImageMime(thumb), base64: thumb.toString("base64") };
  }

  async function planSheetSlot(
    profile: PersonProfile,
    slot: SlotId,
    modelOverride?: string,
  ): Promise<{ ok: true; model: ModelId; gateway: GatewayId } | { ok: false; error: string }> {
    const prereq = checkSheetSlotPrereq(profile, slot);
    if (!prereq.ok) return prereq;
    const settings = await deps.readSettings();
    const chosen = sheetModelFor(slot, enabledFromSettings(settings), modelOverride);
    if (!chosen.ok) return chosen;
    const keys = await deps.resolvedKeys();
    const route = resolveRoute({
      requestedModel: chosen.model,
      enabled: enabledFromSettings(settings),
      defaultGateway: settings.defaultGateway,
      hasOpenluxKey: Boolean(keys.openlux),
      hasFalKey: Boolean(keys.fal),
      hasKieKey: Boolean(keys.kie),
    });
    if (!route.ok) return { ok: false, error: sheetRouteError(slot, chosen.model, route.error) };
    return { ok: true, model: route.model, gateway: route.gateway };
  }

  async function buildSheetSlotNow(
    profileId: string,
    slot: SlotId,
    options: { prompt?: string; model?: string },
  ): Promise<{ profile: PersonProfile; model: ModelId; gateway: GatewayId }> {
    const before = (await profileStore.list()).find((item) => item.id === profileId);
    if (!before) throw new Error("Profile not found");
    const plan = await planSheetSlot(before, slot, options.model);
    if (!plan.ok) throw new Error(plan.error);

    const prompt = options.prompt && options.prompt.trim() !== "" ? options.prompt.trim() : sheetPrompt(slot);
    const rendered = await deps.renderSheetImage({
      projectId: null,
      prompt,
      model: plan.model,
      profile: before.id,
      refSlots: sheetRefOrder(slot, plan.model),
      refCap: sheetRefCap(plan.model),
      sheet: true,
      aspectRatio: SHEET_ASPECT,
      resolution: modelUsesResolution(plan.model) ? SHEET_RESOLUTION : undefined,
    });

    const id = randomUUID().slice(0, 8);
    const filename = `${id}-sheet-${slot}.webp`;
    const candidate: SheetCandidate = {
      id,
      filename,
      mimeType: sniffImageMime(rendered.display),
      model: rendered.model,
      gateway: rendered.gateway,
      prompt,
      createdAt: new Date().toISOString(),
      refsUsed: rendered.refsUsed,
    };
    await mkdir(profileDir(before.id), { recursive: true });
    await atomicWrite(join(profileDir(before.id), filename), rendered.display);
    try {
      await deps.writePending(id, { kind: "candidate", profileId, slot, candidate });
      const updated = await profileStore.mutate((profiles) => {
        const profile = profiles.find((item) => item.id === profileId);
        if (!profile) throw new Error("Profile not found");
        const previous = attachCandidate(profile, slot, candidate);
        return { profile, previous };
      });
      if (updated.previous) await removeProfileFile(profileId, updated.previous.filename);
      await deps.clearPending(id);
      return { profile: updated.profile, model: rendered.model, gateway: rendered.gateway };
    } catch (error) {
      if (isStaleHandleError(error)) {
        throw new Error(
          `The plugin was reloaded while saving the ${slot} candidate. The image is on disk and will appear in Profiles within about ${deps.recoverIntervalSeconds} seconds.`,
          { cause: error },
        );
      }
      throw error;
    }
  }

  function buildSheetSlot(
    profileId: string,
    slot: SlotId,
    options: { prompt?: string; model?: string } = {},
  ): Promise<{ profile: PersonProfile; model: ModelId; gateway: GatewayId }> {
    return deps.trackJob(() => buildSheetSlotNow(profileId, slot, options));
  }

  function acceptSheetSlot(profileId: string, slot: SlotId): Promise<PersonProfile> {
    return profileStore.mutate(async (profiles) => {
      const profile = profiles.find((item) => item.id === profileId);
      if (!profile) throw new Error("Profile not found");
      const candidate = profile.candidates[slot];
      if (!candidate) throw new Error(`Nothing to accept in slot ${slot}.`);
      const previous = profile.refs[slot];
      profile.refs[slot] = { id: candidate.id, filename: candidate.filename, mimeType: candidate.mimeType };
      delete profile.candidates[slot];
      if (previous) await removeProfileFile(profile.id, previous.filename);
      profile.updatedAt = new Date().toISOString();
      return profile;
    });
  }

  function discardSheetSlot(profileId: string, slot: SlotId): Promise<PersonProfile> {
    return profileStore.mutate(async (profiles) => {
      const profile = profiles.find((item) => item.id === profileId);
      if (!profile) throw new Error("Profile not found");
      const candidate = profile.candidates[slot];
      if (candidate) {
        delete profile.candidates[slot];
        await removeProfileFile(profile.id, candidate.filename);
        profile.updatedAt = new Date().toISOString();
      }
      return profile;
    });
  }

  async function runSheetWaves(input: {
    profileId: string;
    slots: SlotId[];
    parallel: number;
    accept: boolean;
    modelOverride?: string;
  }): Promise<{ results: SheetSlotResult[]; wallSeconds: number }> {
    const waves = sheetWaves(input.slots);
    const results: SheetSlotResult[] = [];
    const started = Date.now();
    for (const wave of waves) {
      const done = await mapParallel(wave.slots, input.parallel, async (slot): Promise<SheetSlotResult> => {
        const t0 = Date.now();
        try {
          const built = await buildSheetSlot(input.profileId, slot, { model: input.modelOverride });
          if (input.accept) await acceptSheetSlot(input.profileId, slot);
          return {
            slot,
            ok: true,
            model: built.model,
            gateway: built.gateway,
            accepted: input.accept,
            refsUsed: built.profile.candidates[slot]?.refsUsed,
            seconds: Math.round((Date.now() - t0) / 100) / 10,
          };
        } catch (error) {
          if (isStaleHandleError(error) || deps.isReloadingError(error)) throw error;
          return {
            slot,
            ok: false,
            error: formatUnknownError(error),
            seconds: Math.round((Date.now() - t0) / 100) / 10,
          };
        }
      });
      results.push(...done);
    }
    const wallSeconds = Math.round((Date.now() - started) / 100) / 10;
    return { results, wallSeconds };
  }

  async function refDataUris(
    profile: PersonProfile,
    slots: SlotId[],
  ): Promise<{ slots: SlotId[]; uris: string[]; missing: SlotId[] }> {
    const used: SlotId[] = [];
    const missing: SlotId[] = [];
    const uris: string[] = [];
    for (const slot of slots) {
      const photo = profile.refs[slot];
      if (!photo) continue;
      try {
        const bytes = await readFile(join(profileDir(profile.id), photo.filename));
        uris.push(`data:${photo.mimeType};base64,${bytes.toString("base64")}`);
        used.push(slot);
      } catch (error) {
        missing.push(slot);
        deps.warn?.(`profile photo ${slot} missing: ${formatUnknownError(error)}`);
      }
    }
    return { slots: used, uris, missing };
  }

  return {
    profileDir,
    removeProfileFile,
    refDataUris,
    saveProfile,
    deleteProfile,
    addPhoto,
    removePhoto,
    profilePhotoPreview,
    planSheetSlot,
    buildSheetSlot,
    acceptSheetSlot,
    discardSheetSlot,
    runSheetWaves,
  };
}
