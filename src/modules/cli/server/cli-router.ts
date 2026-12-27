import { dirname, join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { MAX_BATCH, parseBatchLines, type BatchJob } from "../../../batch.ts";
import { defaultBlueprintViews } from "../../../blueprint.ts";
import {
  BODY_TYPES,
  CHARACTER_MODES,
  CHARACTER_PRESET_IDS,
  TURNAROUND_VIEWS,
  cutOnWhite,
  parseEquipment,
} from "../../../characters.ts";
import type { Generation } from "../../../generation.ts";
import {
  GUI_MAX_REFS,
  GUI_MODES,
  GUI_PRESET_IDS,
  cutSheet,
  findGuiStyle,
  guiStyleSchema,
  keyGreen,
  originName,
  originProject,
  parseElementList,
  sheetLayout,
  type GuiMode,
  type GuiStyle,
  type SheetLayout,
} from "../../../gui.ts";
import { decodeRgba, encodePng } from "../../../image-io.ts";
import {
  addEntry,
  buildAttachEntriesForTextureUvRun,
  detachEntry,
  itemSchema,
  itemSummary,
  parseItemCli,
  resolveBlueprintConceptFromItem,
  resolveTextureUvInputsFromItem,
  selectEntry,
} from "../../../item.ts";
import {
  attachConceptEntry,
  attachModelFileEntry,
  attachRunFolderEntry,
  filesFromBlueprintRunFolder,
  filesFromTextureRunFolder,
} from "../../../model-server.ts";
import {
  MODEL_CLI_REST_SKIP_FLAGS,
  hostPath,
  isHostPathAbsolute,
  modelCliProjectOrigin,
  parseModelGenerateCli,
} from "../../../model.ts";
import { MODEL_IDS, MODEL_SETTING, resolveRoute } from "../../../models.ts";
import { candidateSlots, filledSlots, findProfile, type PersonProfile } from "../../../profiles.ts";
import { formatUnknownError } from "../../../providers.ts";
import {
  EXIT_RELOADED,
  MAX_CONCURRENCY,
  clampConcurrency,
  isStaleHandleError,
  mapParallel,
} from "../../../queue.ts";
import { QWEN_GENERATE_CAP, refLimit, selectRefs } from "../../../refs.ts";
import { DECAL_ASPECTS, MAX_VARIANTS, ROBLOX_MODES, ROBLOX_PRESET_IDS } from "../../../roblox.ts";
import { enabledFromSettings, type StudioSettings } from "../../../settings.ts";
import { SHEET_SLOTS, missingSheetSlots, sheetWaves } from "../../../sheet.ts";
import { parseSlotId, sortSlots, type SlotId } from "../../../slots.ts";
import { WEB_MODES, WEB_PRESET_IDS, paletteKey } from "../../../web.ts";
import type { createAssetRunner, Section } from "../../assets/server/asset-runner.ts";
import { SECTION_WORD } from "../../assets/server/asset-runner.ts";
import type { createModelRunner } from "../../model/server/model-runner.ts";
import type { createProfileRunner } from "../../profiles/server/profile-runner.ts";
import type { StudioService } from "../../studio/server/studio-service.ts";

const paletteInputSchema = guiStyleSchema.shape.palette;
const guiModeSchema = z.enum(GUI_MODES);
const characterModeSchema = z.enum(CHARACTER_MODES);
const bodySchema = z.enum(BODY_TYPES);
const robloxModeSchema = z.enum(ROBLOX_MODES);
const webModeSchema = z.enum(WEB_MODES);

/** Flags that take NO positional argument (must never swallow the following prompt token). */
export const CLI_BOOLEAN_FLAGS = new Set([
  "--json",
  "--pbr",
  "--states",
  "--transparent",
  "--accept",
  "--dry-run",
  "--svg",
  "--pixel-art",
  "--select",
]);

const OPTIONAL_BOOL_VALUE = /^(?:true|false|1|0|yes|no)$/i;

/** Flags that expect a single following value token. */
export const CLI_VALUE_FLAGS = new Set<string>(
  [
    "--model",
    "--gateway",
    "--profile",
    "--image",
    "--aspect",
    "--resolution",
    "--refs",
    "--seed",
    "--count",
    "--batch",
    "--parallel",
    "--slots",
    "--mode",
    "--style",
    "--project",
    "--rename",
    "--name",
    "--theme",
    "--tags",
    "--palette",
    "--notes",
    "--role",
    "--sheet",
    "--elements",
    "--items",
    "--variants",
    "--frames",
    "--object",
    "--size",
    "--file",
    "--thinking",
    "--exact-size",
    "--mask",
    "--layers",
    "--viewpoint",
    "--action",
    "--layout",
    "--slices",
    "--domain",
    "--section",
    "--body",
    "--equipment",
    "--accessories",
    "--grid",
    "--fbx-scale",
    ...MODEL_CLI_REST_SKIP_FLAGS,
  ].filter((name) => !CLI_BOOLEAN_FLAGS.has(name)),
);

export function flag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("--")) return undefined;
  return next;
}

export function flags(argv: readonly string[], name: string): string[] {
  const out: string[] = [];
  argv.forEach((token, index) => {
    const value = argv[index + 1];
    if (token === name && value && !value.startsWith("--")) out.push(value);
  });
  return out;
}

/** Parses a bounded integer CLI flag, returning a clean usage error on invalid input. */
export function parseIntFlag(
  argv: readonly string[],
  name: string,
  min: number,
  max: number,
): { value?: number; error?: string } {
  const raw = flag(argv, name);
  if (raw === undefined) return {};
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) {
    return { error: `${name} takes a whole number from ${min} to ${max} (got "${raw}").` };
  }
  return { value: num };
}

/**
 * Returns free positional tokens after `command`, skipping known value flags + their values
 * while NEVER swallowing the next positional token after boolean flags (`--json`, `--pbr`,
 * `--states`, `--transparent`, `--accept`, `--dry-run`, etc.).
 */
export function restAfter(argv: readonly string[], command: string): string {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === command) continue;
    if (CLI_BOOLEAN_FLAGS.has(token)) {
      if (token === "--pbr" && argv[i + 1] !== undefined && OPTIONAL_BOOL_VALUE.test(argv[i + 1]!)) {
        i += 1;
      }
      continue;
    }
    if (CLI_VALUE_FLAGS.has(token)) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        i += 1;
      }
      continue;
    }
    if (token.startsWith("--")) continue;
    out.push(token);
  }
  return out.join(" ").trim();
}

/**
 * Finds the first positional subcommand token after `afterIdx`, skipping leading `--flag`
 * (and `--flag value`) pairs while preserving those leading flags in `rest`.
 */
export function findSubcommand(
  argv: readonly string[],
  afterIdx: number,
): { sub: string | undefined; rest: string[] } {
  const leading: string[] = [];
  for (let i = afterIdx + 1; i < argv.length; i++) {
    const token = argv[i]!;
    if (token.startsWith("--")) {
      leading.push(token);
      if (CLI_BOOLEAN_FLAGS.has(token)) {
        if (token === "--pbr" && argv[i + 1] !== undefined && OPTIONAL_BOOL_VALUE.test(argv[i + 1]!)) {
          leading.push(argv[i + 1]!);
          i += 1;
        }
        continue;
      }
      if (CLI_VALUE_FLAGS.has(token) && argv[i + 1] !== undefined && !argv[i + 1]!.startsWith("--")) {
        leading.push(argv[i + 1]!);
        i += 1;
      }
      continue;
    }
    return {
      sub: token,
      rest: [...leading, ...argv.slice(i + 1)],
    };
  }
  return { sub: undefined, rest: leading };
}

export const CLI_USAGE = [
  "Usage:",
  "  bb image-studio gen --prompt <text> [--model nano-banana-3|muse-image-2|muse-image|qwen-image-2.1|…] [--gateway openlux|kie|fal]",
  "                      [--transparent] [--thinking minimal|medium|high] [--exact-size WIDTHxHEIGHT]",
  "                      [--mode photo|chat-layers|svg|sprites-2d|sprite-stack|pbr-decals|upscale] [--mask <path>] [--svg] [--layers 3..6]",
  "                      [--profile <name>] [--refs auto|all|<slot,slot>] [--image <path|gallery id|url>]… [--aspect 1:1] [--resolution 1K|2K|4K|8K] [--count N] [--batch jobs.jsonl] [--seed N] [--json]",
  '  bb image-studio assets <game-ui|character|textures-vfx|roblox|web> --mode <mode> [--project <name>] [--items "…"] [--states] [--variants 1-4] [--image <path>]… --prompt <text> [--json]',
  "  bb image-studio model generate --mode texture-uv [--file <model.fbx|glb|blend>] [--item <id>] [--pbr] [--size 1024|2048] [--variants 1-4] [--image <concept|style>]… --prompt <style> [--json]",
  "  bb image-studio model generate --mode blueprint [--image <concept>] [--item <id>] [--views front,side,back] [--blueprint-model nano-banana-3|nano-banana-2.1|muse-image-2|muse-image] [--json]",
  "  bb image-studio model generate --mode sprite-stack [--image <ortho.png>] [--slices 8..64] [--size 16..256] --prompt <object> [--json]",
  "  bb image-studio model item list|create|show|attach|select|detach|export [--item <id>] [--step <step>] [--file <path>] [--run <dir>] [--entry <id>] [--scale <n>] [--select] [--json]",
  "  bb image-studio people list [--json]",
  "  bb image-studio people refs --profile <name> --prompt <text> [--model <id>] [--image <n>]… [--json]",
  "  bb image-studio people sheet --profile <name> [--slots a,b] [--model <id>] [--accept] [--parallel N] [--dry-run] [--json]",
  "  bb image-studio style show|set|ref|delete [--section gui|characters|roblox|web|model] [--project <name>] [--theme <text>] [--tags a,b] [--palette background=#111,…] [--notes <text>] [--image <path>] [--json]",
  "  bb image-studio models [--json]",
].join("\n");

export const CLI_COMMANDS = [
  {
    name: "gen",
    summary: "Universal generate/edit/RGBA/layers/SVG/sprites/PBR/upscale/people/batch (alias: generate)",
    usage:
      "bb image-studio gen --prompt <text> [--model nano-banana-3] [--transparent] [--thinking medium] [--exact-size 512x512] [--profile Name] [--count N] [--batch jobs.jsonl] [--json]",
  },
  {
    name: "assets",
    summary: "Structured project assets with shared folder style (game-ui, character, textures-vfx, roblox, web)",
    usage:
      "bb image-studio assets <game-ui|character|textures-vfx|roblox|web> --mode <mode> [--project <name>] --prompt <text> [--json]",
  },
  {
    name: "model",
    summary: "Host 3D pipelines: texture-uv (+ --pbr), blueprint, sprite-stack, and 3D item pipeline",
    usage: "bb image-studio model generate|item|projects|project|ref|delete …",
  },
  {
    name: "people",
    summary: "Photo-first people profiles: list, preview refs, and build reference sheets (aliases: profiles, refs, sheet)",
    usage: "bb image-studio people <list|refs|sheet> [options] [--json]",
  },
  {
    name: "style",
    summary: "Manage unified per-folder project styles (show, set, ref, delete)",
    usage: "bb image-studio style <show|set|ref|delete> [--section gui|characters|roblox|web|model] [--project <name>] …",
  },
  {
    name: "models",
    summary: "Show enabled models, thinking depth, and configured OpenLux/kie.ai/fal.ai keys",
    usage: "bb image-studio models [--json]",
  },
];

export type CliCtx = { projectId?: string | null; cwd?: string };

export type CliRouterDeps = {
  bb: BbPluginApi;
  readSettings: () => Promise<StudioSettings>;
  resolvedKeys: () => Promise<{ openlux: string | null; fal: string | null; kie: string | null }>;
  readProfileList: () => Promise<PersonProfile[]>;
  projectSource: (projectId: string | null | undefined) => Promise<{ cwd?: string; hostId?: string; name?: string }>;
  sourceDataUris: (images: string[], projectId: string | null, cwd?: string, hostId?: string) => Promise<string[]>;
  runGenerate: (input: {
    prompt: string;
    model?: string;
    gateway?: string;
    profile?: string;
    images?: string[];
    aspectRatio?: string;
    resolution?: string;
    refs?: string;
    seed?: number;
    background?: "auto" | "opaque" | "transparent";
    thinkingLevel?: "minimal" | "medium" | "high";
    exactSize?: string;
    projectId: string | null;
    cwd?: string;
    hostId?: string;
  }) => Promise<Generation>;
  saveGuiStyle: (input: {
    id?: string;
    projectId: string | null;
    origin?: string;
    section: Section;
    name: string;
    theme: string;
    tags: string[];
    palette: z.infer<typeof paletteInputSchema>;
    notes: string;
    fbxScale?: number;
  }) => Promise<GuiStyle>;
  deleteGuiStyle: (input: { id: string }) => Promise<{ removed: boolean }>;
  assetRunner: ReturnType<typeof createAssetRunner>;
  modelRunner: ReturnType<typeof createModelRunner>;
  profileRunner: ReturnType<typeof createProfileRunner>;
  studioService: StudioService;
  trackJob: <T>(job: () => Promise<T>) => Promise<T>;
  providerConcurrency: () => number;
  isReloadingError: (error: unknown) => boolean;
  isSavedAfterReload: (error: unknown) => error is Error & { record: Generation };
};

export function createCliRouter(deps: CliRouterDeps) {
  const { bb, assetRunner, modelRunner, profileRunner, studioService } = deps;

  async function resolveCliHost(ctx: CliCtx): Promise<{ cwd?: string; hostId?: string }> {
    const source = await deps.projectSource(ctx.projectId ?? null);
    return { cwd: ctx.cwd ?? source.cwd, hostId: source.hostId };
  }

  async function runGuiCommand(
    argv: string[],
    ctx: CliCtx,
    reply: (value: unknown, text: string) => { exitCode: number; stdout: string },
    section: Section = "gui",
  ) {
    const command =
      section === "gui"
        ? "gui"
        : section === "roblox"
          ? "roblox"
          : section === "web"
            ? "web"
            : argv.includes("character")
              ? "character"
              : "characters";
    const { sub } = findSubcommand(argv, argv.indexOf(command));
    const projectId = ctx.projectId ?? null;
    const { cwd, hostId } = await resolveCliHost(ctx);
    const origin = ctx.cwd ?? cwd ?? projectId ?? "unscoped";
    const projectFlag = flag(argv, "--project") ?? flag(argv, "--style");
    const word = SECTION_WORD[section];
    const presetIds: readonly string[] =
      section === "gui"
        ? GUI_PRESET_IDS
        : section === "roblox"
          ? ROBLOX_PRESET_IDS
          : section === "web"
            ? WEB_PRESET_IDS
            : CHARACTER_PRESET_IDS;
    const readStyles = async () => (await assetRunner.readGuiStyles()).filter((style) => style.section === section);
    switch (sub) {
      case "styles":
      case "projects": {
        const styles = [...(await readStyles())].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        const here = originProject(styles, origin);
        return reply(
          styles.map((style) => ({ ...style, current: style.id === here?.id })),
          styles.length === 0
            ? `No ${word} projects yet. The first ${word} generation from this folder creates one named after it.`
            : styles
                .map(
                  (style) =>
                    `${style.id === here?.id ? "* " : "  "}${style.name} (${style.id}): ${style.theme || "no theme"}; presets: ${style.tags.join(", ") || "none"}; references: ${style.refs.length}${style.origin ? `; folder: ${style.origin}` : ""}`,
                )
                .join("\n") + (here ? `\n* = where ${word} generations from this folder go` : ""),
        );
      }
      case "style":
      case "project": {
        const name =
          flag(argv, "--name") ??
          projectFlag ??
          originProject(await readStyles(), origin)?.name ??
          (origin === "unscoped" ? undefined : originName(origin));
        if (!name) return { exitCode: 1, stderr: CLI_USAGE };
        const existing = findGuiStyle(await readStyles(), name, origin);
        const palette = {
          ...(existing?.palette ?? { background: "", button: "", outline: "", highlight: "", text: "" }),
        };
        for (const pair of (flag(argv, "--palette") ?? "").split(",").filter(Boolean)) {
          const [key, value] = pair.split("=").map((part) => part.trim());
          const target = key ? paletteKey(key) : null;
          if (!target) {
            return {
              exitCode: 1,
              stderr: `Unknown palette key "${key}". Use background, button, outline, highlight, text (accent is an alias of highlight).`,
            };
          }
          (palette as Record<string, string>)[target] = value ?? "";
        }
        const tags = flag(argv, "--tags");
        const saved = await deps.saveGuiStyle({
          id: existing?.id,
          projectId,
          origin,
          section,
          name: existing && flag(argv, "--rename") ? flag(argv, "--rename")! : (existing?.name ?? name),
          theme: flag(argv, "--theme") ?? existing?.theme ?? "",
          tags:
            tags !== undefined
              ? tags
                  .split(",")
                  .map((tag) => tag.trim())
                  .filter(Boolean)
              : (existing?.tags ?? []),
          palette: paletteInputSchema.parse(palette),
          notes: flag(argv, "--notes") ?? existing?.notes ?? "",
        });
        if (existing && !existing.origin) {
          await assetRunner.withGuiStyle(existing.id, (style) => void (style.origin = origin));
        }
        return reply(
          saved,
          `${existing ? "Updated" : "Created"} ${word} project ${saved.name} (${saved.id}). Presets for --tags: ${presetIds.join(", ")}.`,
        );
      }
      case "delete": {
        if (!projectFlag) {
          return { exitCode: 1, stderr: `Name the project: bb image-studio ${command} delete --project <name>` };
        }
        const style = findGuiStyle(await readStyles(), projectFlag, origin);
        if (!style) return { exitCode: 1, stderr: `No ${word} project "${projectFlag}".` };
        await deps.deleteGuiStyle({ id: style.id });
        return reply(
          { removed: style.id },
          `Deleted ${word} project ${style.name} (${style.id}): its list and references. Files saved in folders stay.`,
        );
      }
      case "ref": {
        const image = flag(argv, "--image");
        if (!image) return { exitCode: 1, stderr: CLI_USAGE };
        const styles = await readStyles();
        const style = projectFlag ? findGuiStyle(styles, projectFlag, origin) : originProject(styles, origin);
        if (!style) {
          return {
            exitCode: 1,
            stderr: projectFlag
              ? `No ${word} project "${projectFlag}".`
              : `No ${word} project for this folder yet: generate first or pass --project.`,
          };
        }
        const role = flag(argv, "--role") === "art" ? "art" : "concept";
        const [uri] = await deps.sourceDataUris([image], projectId, cwd, hostId);
        const bytes = Buffer.from(uri!.slice(uri!.indexOf(",") + 1), "base64");
        const saved = await assetRunner.addGuiRefFile(style.id, role, bytes, image.split(/[\\/]/).pop() ?? "ref");
        return reply(
          saved,
          `Added ${role === "art" ? "an art" : "a concept"} reference to ${saved.name}: ${saved.refs.length} of ${GUI_MAX_REFS}.`,
        );
      }
      case "generate": {
        const schema =
          section === "gui"
            ? guiModeSchema
            : section === "roblox"
              ? robloxModeSchema
              : section === "web"
                ? webModeSchema
                : characterModeSchema;
        const allModes =
          section === "gui"
            ? GUI_MODES
            : section === "roblox"
              ? ROBLOX_MODES
              : section === "web"
                ? WEB_MODES
                : CHARACTER_MODES;
        const mode = schema.safeParse(flag(argv, "--mode") ?? (section === "roblox" ? "icon" : "ideas"));
        const body = bodySchema.safeParse(flag(argv, "--body") ?? "humanoid");
        if (!body.success) return { exitCode: 1, stderr: `--body takes ${BODY_TYPES.join(", ")}.` };
        if (!mode.success) return { exitCode: 1, stderr: `--mode takes ${allModes.join(", ")}.` };
        const aspect = flag(argv, "--aspect") ?? "1:1";
        if (section === "roblox" && !(DECAL_ASPECTS as readonly string[]).includes(aspect)) {
          return { exitCode: 1, stderr: `--aspect takes ${DECAL_ASPECTS.join(", ")}.` };
        }
        const prompt =
          flag(argv, "--items") ||
          flag(argv, "--prompt") ||
          restAfter(argv, "generate").replace(/^(?:gui|roblox|characters?|web)\s*/, "");
        const run = await assetRunner.runGui({
          projectId,
          styleId: projectFlag,
          section,
          mode: mode.data as GuiMode,
          prompt,
          states: argv.includes("--states"),
          images: flags(argv, "--image"),
          equipment: flag(argv, "--equipment"),
          character: flag(argv, "--name"),
          body: body.data,
          accessories: flag(argv, "--accessories"),
          variants: Math.max(1, Math.min(MAX_VARIANTS, Number(flag(argv, "--variants") ?? 1) || 1)),
          frames: Number(flag(argv, "--frames") ?? 16) || 16,
          aspect,
          cwd,
          hostId,
        });
        const out = reply({ generations: run.generations, errors: run.errors }, assetRunner.guiSummary(run));
        return run.generations.length === 0
          ? { exitCode: 1, stderr: assetRunner.guiSummary(run) || "Nothing was generated." }
          : out;
      }
      case "cut": {
        if (section === "roblox" || section === "web") break;
        const sheet = flag(argv, "--sheet");
        if (!sheet) return { exitCode: 1, stderr: CLI_USAGE };
        const path = isHostPathAbsolute(sheet) || !cwd ? sheet : hostPath(cwd, sheet);
        const file = await bb.sdk.files.read({ path, hostId });
        const bytes = Buffer.from(file.content, file.contentEncoding === "base64" ? "base64" : "utf8");
        if (section === "characters") {
          const items = parseEquipment(flag(argv, "--items"));
          const grid = flag(argv, "--grid") ?? "1x2";
          const [rows, cols] = grid.split("x").map(Number);
          if (items.length === 0 && !(rows! >= 1 && cols! >= 1)) {
            return { exitCode: 1, stderr: "--grid takes ROWSxCOLS, e.g. 1x2." };
          }
          const turnaround = items.length === 0 && (grid === "1x2" || grid === "2x1");
          const names =
            items.length > 0
              ? []
              : turnaround
                ? [...TURNAROUND_VIEWS]
                : Array.from({ length: rows! * cols! }, (_, index) => `part-${String(index + 1).padStart(2, "0")}`);
          const layout: SheetLayout =
            items.length > 0
              ? sheetLayout(items, false)
              : { rows: rows!, cols: cols!, cells: names.map((name) => ({ name, element: name })) };
          const cut = cutOnWhite(await decodeRgba(bytes), layout);
          const dir = join(path, "..", turnaround ? "views" : "parts");
          for (const part of cut.parts) {
            await bb.sdk.files.write({
              path: join(dir, `${part.name}.png`),
              content: (await encodePng(part.image)).toString("base64"),
              contentEncoding: "base64",
              createParents: true,
              hostId,
            });
          }
          return reply(
            {
              dir,
              cleanGaps: cut.clean,
              missing: cut.missing,
              parts: cut.parts.map((part) => ({ name: part.name, ...part.box })),
            },
            `${cut.parts.length} pictures in ${dir}${cut.clean ? "" : " (figures touched: cut at their narrowest point, check the edges)"}${cut.missing.length > 0 ? `\nempty: ${cut.missing.join(", ")}` : ""}`,
          );
        }
        const elements = parseElementList(flag(argv, "--elements") ?? "");
        const layout = elements.length > 0 ? sheetLayout(elements, argv.includes("--states")) : undefined;
        const cut = cutSheet(keyGreen(await decodeRgba(bytes)), layout);
        const dir = join(path, "..", "parts");
        for (const part of cut.parts) {
          await bb.sdk.files.write({
            path: join(dir, `${part.name}.png`),
            content: (await encodePng(part.image)).toString("base64"),
            contentEncoding: "base64",
            createParents: true,
            hostId,
          });
        }
        return reply(
          {
            dir,
            named: cut.named,
            missing: cut.missing,
            parts: cut.parts.map((part) => ({ name: part.name, ...part.box })),
          },
          `${cut.parts.length} parts in ${dir}${cut.named ? "" : " (numbered: the pieces did not match the list)"}${cut.missing.length > 0 ? `\nnot found: ${cut.missing.join(", ")}` : ""}`,
        );
      }
    }
    return { exitCode: 1, stderr: CLI_USAGE };
  }

  async function runModelCommand(
    argv: string[],
    ctx: CliCtx,
    reply: (value: unknown, text: string) => { exitCode: number; stdout: string },
  ) {
    const { sub } = findSubcommand(argv, argv.indexOf("model"));
    const projectId = ctx.projectId ?? null;
    const { cwd, hostId } = await resolveCliHost(ctx);
    const origin = ctx.cwd ?? cwd ?? projectId ?? "unscoped";
    const projectFlag = flag(argv, "--project") ?? flag(argv, "--style");
    const word = SECTION_WORD.model;
    const readStyles = async () => (await assetRunner.readGuiStyles()).filter((style) => style.section === "model");
    switch (sub) {
      case "projects": {
        const styles = [...(await readStyles())].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        const here = originProject(styles, origin);
        return reply(
          styles.map((style) => ({ ...style, current: style.id === here?.id })),
          styles.length === 0
            ? `No ${word} projects yet. The first texture run from this folder creates one named after it.`
            : styles
                .map(
                  (style) =>
                    `${style.id === here?.id ? "* " : "  "}${style.name} (${style.id}): ${style.theme || "no theme"}; references: ${style.refs.length}${style.origin ? `; folder: ${style.origin}` : ""}`,
                )
                .join("\n") + (here ? `\n* = where ${word} generations from this folder go` : ""),
        );
      }
      case "project": {
        const name =
          flag(argv, "--name") ??
          projectFlag ??
          originProject(await readStyles(), origin)?.name ??
          (origin === "unscoped" ? undefined : originName(origin));
        if (!name) return { exitCode: 1, stderr: CLI_USAGE };
        const existing = findGuiStyle(await readStyles(), name, origin);
        const palette = {
          ...(existing?.palette ?? { background: "", button: "", outline: "", highlight: "", text: "" }),
        };
        const tags = flag(argv, "--tags");
        const fbxScaleFlag = flag(argv, "--fbx-scale");
        const saved = await deps.saveGuiStyle({
          id: existing?.id,
          projectId,
          origin,
          section: "model",
          name: existing && flag(argv, "--rename") ? flag(argv, "--rename")! : (existing?.name ?? name),
          theme: flag(argv, "--theme") ?? existing?.theme ?? "",
          tags:
            tags !== undefined
              ? tags
                  .split(",")
                  .map((tag) => tag.trim())
                  .filter(Boolean)
              : (existing?.tags ?? []),
          palette: paletteInputSchema.parse(palette),
          notes: flag(argv, "--notes") ?? existing?.notes ?? "",
          ...(fbxScaleFlag !== undefined ? { fbxScale: Number(fbxScaleFlag) } : {}),
        });
        if (existing && !existing.origin) {
          await assetRunner.withGuiStyle(existing.id, (style) => void (style.origin = origin));
        }
        return reply(saved, `${existing ? "Updated" : "Created"} ${word} project ${saved.name} (${saved.id}).`);
      }
      case "ref": {
        const image = flag(argv, "--image");
        if (!image) return { exitCode: 1, stderr: CLI_USAGE };
        const styles = await readStyles();
        const style = projectFlag ? findGuiStyle(styles, projectFlag, origin) : originProject(styles, origin);
        if (!style) {
          return {
            exitCode: 1,
            stderr: projectFlag
              ? `No ${word} project "${projectFlag}".`
              : `No ${word} project for this folder yet: generate first or pass --project.`,
          };
        }
        const role = flag(argv, "--role") === "art" ? "art" : "concept";
        const [uri] = await deps.sourceDataUris([image], projectId, cwd, hostId);
        const bytes = Buffer.from(uri!.slice(uri!.indexOf(",") + 1), "base64");
        const saved = await assetRunner.addGuiRefFile(style.id, role, bytes, image.split(/[\\/]/).pop() ?? "ref");
        return reply(
          saved,
          `Added ${role === "art" ? "an art" : "a concept"} reference to ${saved.name}: ${saved.refs.length} of ${GUI_MAX_REFS}.`,
        );
      }
      case "delete": {
        if (!projectFlag) {
          return { exitCode: 1, stderr: `Name the project: bb image-studio model delete --project <name>` };
        }
        const style = findGuiStyle(await readStyles(), projectFlag, origin);
        if (!style) return { exitCode: 1, stderr: `No ${word} project "${projectFlag}".` };
        await deps.deleteGuiStyle({ id: style.id });
        return reply(
          { removed: style.id },
          `Deleted ${word} project ${style.name} (${style.id}): its list and references. Saved files stay.`,
        );
      }
      case "item": {
        if (!cwd || !hostId) return { exitCode: 1, stderr: "Model item needs a project folder on a host." };
        let cmd: ReturnType<typeof parseItemCli>;
        try {
          cmd = parseItemCli(argv);
        } catch (error) {
          return { exitCode: 1, stderr: formatUnknownError(error) };
        }
        const folderProject = modelCliProjectOrigin(cwd, projectId);
        const style = await assetRunner.resolveGuiProject({
          styleId: projectFlag,
          origin: cwd,
          projectId,
          name: folderProject.projectName,
          section: "model",
        });
        const game = await assetRunner.gameOf(style);
        switch (cmd.action) {
          case "list": {
            const rows = await modelRunner.readItemIndex(style.id);
            return reply(
              rows,
              rows.length === 0
                ? "No items in this model project yet."
                : rows.map((row) => `${row.name} (${row.id})`).join("\n"),
            );
          }
          case "create": {
            let item = await modelRunner.ensureItem(cwd, hostId, style, cmd.item, game?.id ?? null);
            if (cmd.name) {
              item = itemSchema.parse({ ...item, name: cmd.name, updatedAt: new Date().toISOString() });
              await modelRunner.saveItem(cwd, hostId, style, item);
            }
            return reply(item, `Created item ${item.name} (${item.id}).`);
          }
          case "show": {
            const item = await modelRunner.loadItemForShow(cwd, hostId, style, cmd.item);
            const text = itemSummary(item);
            return cmd.json ? reply(item, text) : { exitCode: 0, stdout: text };
          }
          case "select": {
            let item = await modelRunner.loadItemForShow(cwd, hostId, style, cmd.item);
            item = selectEntry(item, cmd.step, cmd.entry, "cli");
            await modelRunner.saveItem(cwd, hostId, style, item);
            return reply(item, itemSummary(item));
          }
          case "export": {
            const scaleOverride = cmd.scale !== undefined ? Number(cmd.scale) : undefined;
            const run = await modelRunner.runItemExport({
              cwd,
              hostId,
              style,
              itemId: cmd.item,
              scaleOverride,
              selectedBy: "cli",
            });
            return reply(run.doc, run.summary);
          }
          case "detach": {
            let item = await modelRunner.loadItemForShow(cwd, hostId, style, cmd.item);
            try {
              item = detachEntry(item, cmd.step, cmd.entry);
            } catch (error) {
              return { exitCode: 1, stderr: formatUnknownError(error) };
            }
            await modelRunner.saveItem(cwd, hostId, style, item);
            return reply(item, itemSummary(item));
          }
          case "attach": {
            let item = await modelRunner.ensureItem(cwd, hostId, style, cmd.item, game?.id ?? null);
            if (cmd.step === "concept") {
              const ref = cmd.image ?? cmd.file;
              if (!ref) return { exitCode: 1, stderr: "concept attach needs --image or --file." };
              item = addEntry(item, cmd.step, attachConceptEntry(ref, "attached"), {
                select: cmd.select,
                selectedBy: "cli",
              });
            } else if (cmd.step === "model") {
              if (!cmd.file) return { exitCode: 1, stderr: "model attach needs --file." };
              item = addEntry(item, cmd.step, attachModelFileEntry(cmd.file), {
                select: cmd.select,
                selectedBy: "cli",
              });
            } else if (cmd.run) {
              if (cmd.step === "texture" || cmd.step === "preview") {
                let entries;
                try {
                  const takes = await modelRunner.discoverTextureTakeFolders(cmd.run, cmd.step, cwd, hostId);
                  entries = buildAttachEntriesForTextureUvRun(cmd.run, cmd.step, takes);
                } catch (error) {
                  return { exitCode: 1, stderr: formatUnknownError(error) };
                }
                for (const entry of entries) {
                  item = addEntry(item, cmd.step, entry, {
                    select: Boolean(cmd.select && entries.length === 1),
                    selectedBy: "cli",
                  });
                }
              } else {
                const files =
                  cmd.step === "blueprint"
                    ? filesFromBlueprintRunFolder(cmd.run)
                    : filesFromTextureRunFolder(cmd.run);
                item = addEntry(item, cmd.step, attachRunFolderEntry(cmd.step, cmd.run, files), {
                  select: cmd.select,
                  selectedBy: "cli",
                });
              }
            } else {
              return { exitCode: 1, stderr: "attach needs --file, --image, or --run for this step." };
            }
            await modelRunner.saveItem(cwd, hostId, style, item);
            return reply(item, itemSummary(item));
          }
        }
        return { exitCode: 1, stderr: CLI_USAGE };
      }
      case "generate": {
        if (!cwd || !hostId) return { exitCode: 1, stderr: "Model generate needs a project folder on a host." };
        let parsed: ReturnType<typeof parseModelGenerateCli>;
        try {
          parsed = parseModelGenerateCli(argv);
        } catch (error) {
          return { exitCode: 1, stderr: formatUnknownError(error) };
        }
        const styleId = parsed.projectStyleId ?? projectFlag;
        const folderProject = modelCliProjectOrigin(cwd, projectId);
        const genOrigin = cwd ?? projectId ?? "unscoped";
        if (parsed.mode === "blueprint") {
          let conceptImage = parsed.conceptImage;
          if (parsed.itemId && !conceptImage) {
            try {
              const style = await assetRunner.resolveGuiProject({
                styleId,
                origin: genOrigin,
                projectId,
                name: folderProject.projectName,
                section: "model",
              });
              const game = await assetRunner.gameOf(style);
              const item = await modelRunner.ensureItem(cwd, hostId, style, parsed.itemId, game?.id ?? null);
              conceptImage = resolveBlueprintConceptFromItem(item);
            } catch (error) {
              return { exitCode: 1, stderr: formatUnknownError(error) };
            }
          }
          if (!conceptImage) {
            return { exitCode: 1, stderr: "Blueprint mode requires --image <concept> or --item with a concept step." };
          }
          const views = parsed.views ? defaultBlueprintViews(parsed.views) : undefined;
          const run = await modelRunner.runModelBlueprint({
            projectId,
            styleId,
            images: [conceptImage],
            views,
            style: parsed.sheetStyle,
            subject: parsed.subject,
            soft: parsed.soft,
            rigid: parsed.rigid,
            sideSeparate: parsed.sideSeparate,
            blueprintModel: parsed.blueprintModel,
            resolution: parsed.resolution,
            gateway: parsed.gateway,
            cwd,
            hostId,
            originLabel: folderProject.projectName,
            itemId: parsed.itemId,
          });
          const text = modelRunner.blueprintSummary(run);
          return !run.blueprint ? { exitCode: 1, stderr: text || "Nothing was generated." } : reply(run, text);
        }
        if (parsed.mode === "sprite-stack") {
          const slicesParsed = parseIntFlag(argv, "--slices", 8, 64);
          if (slicesParsed.error) return { exitCode: 1, stderr: slicesParsed.error };
          const sizeParsed = parseIntFlag(argv, "--size", 16, 256);
          if (sizeParsed.error) return { exitCode: 1, stderr: sizeParsed.error };
          const run = await modelRunner.runModelSpriteStack({
            projectId,
            styleId,
            prompt: parsed.prompt,
            subject: parsed.subject,
            images: parsed.images,
            sliceCount: slicesParsed.value,
            voxelSize: sizeParsed.value,
            cwd,
            hostId,
            originLabel: folderProject.projectName,
          });
          const text = modelRunner.spriteStackSummary(run);
          return !run.record ? { exitCode: 1, stderr: text || "Nothing was generated." } : reply(run, text);
        }
        let modelPath = parsed.modelPath;
        let images = [...(parsed.images ?? [])];
        if (parsed.itemId) {
          try {
            const style = await assetRunner.resolveGuiProject({
              styleId,
              origin: genOrigin,
              projectId,
              name: folderProject.projectName,
              section: "model",
            });
            const game = await assetRunner.gameOf(style);
            const item = await modelRunner.ensureItem(cwd, hostId, style, parsed.itemId, game?.id ?? null);
            const resolved = resolveTextureUvInputsFromItem(item, {
              modelPath,
              conceptImage: images[0],
            });
            modelPath = resolved.modelPath;
            if (resolved.conceptImage) images = [resolved.conceptImage, ...images.slice(1)];
          } catch (error) {
            return { exitCode: 1, stderr: formatUnknownError(error) };
          }
        }
        if (!modelPath) return { exitCode: 1, stderr: "texture-uv requires --file/--model or --item with a model step." };
        const modelFile = isHostPathAbsolute(modelPath) ? modelPath : hostPath(cwd, modelPath);
        const run = await modelRunner.runModelTextureUv({
          projectId,
          styleId,
          mode: parsed.mode,
          model: modelFile,
          object: parsed.object,
          prompt: parsed.prompt,
          parts: parsed.parts,
          images,
          size: parsed.size,
          variants: parsed.variants,
          subject: parsed.subject,
          conceptNote: parsed.conceptNote,
          projectConcept: parsed.projectConcept,
          conceptView: parsed.conceptView,
          guideFix: parsed.guideFix,
          pbr: parsed.pbr,
          cwd,
          hostId,
          originLabel: folderProject.projectName,
          itemId: parsed.itemId,
        });
        const text = modelRunner.modelSummary(run);
        return run.takes.length === 0 ? { exitCode: 1, stderr: text || "Nothing was generated." } : reply(run, text);
      }
    }
    return { exitCode: 1, stderr: CLI_USAGE };
  }

  async function runCommand(argv: string[], ctx: CliCtx): Promise<{ exitCode: number; stdout?: string; stderr?: string }> {
    const json = argv.includes("--json");
    const [command] = argv.filter((token) => token !== "--json" && !token.startsWith("--"));
    const reply = (value: unknown, text: string) => ({
      exitCode: 0,
      stdout: json ? JSON.stringify(value, null, 2) : text,
    });
    const { cwd, hostId } = await resolveCliHost(ctx);

    switch (command) {
      case undefined:
      case "help":
        return { exitCode: 0, stdout: CLI_USAGE };
      case "people": {
        const idx = argv.indexOf("people");
        const { sub, rest } = findSubcommand(argv, idx);
        const withJson = json && !rest.includes("--json") ? [...rest, "--json"] : rest;
        if (!sub || sub === "list" || sub === "profiles") {
          return runCommand(["profiles", ...withJson], ctx);
        }
        if (sub === "refs") {
          return runCommand(["refs", ...withJson], ctx);
        }
        if (sub === "sheet") {
          return runCommand(["sheet", ...withJson], ctx);
        }
        return { exitCode: 1, stderr: "Usage: bb image-studio people <list|refs|sheet> [options]" };
      }
      case "style": {
        const idx = argv.indexOf("style");
        const { sub: foundSub, rest } = findSubcommand(argv, idx);
        const sub = foundSub ?? "show";
        const rawSection = (flag(argv, "--section") ?? "gui").toLowerCase();
        const sectionMap: Record<string, Section> = {
          gui: "gui",
          "game-ui": "gui",
          character: "characters",
          characters: "characters",
          roblox: "roblox",
          "textures-vfx": "roblox",
          web: "web",
          model: "model",
        };
        const section: Section = sectionMap[rawSection] ?? "gui";
        const sectionCmd =
          section === "gui"
            ? "gui"
            : section === "characters"
              ? "character"
              : section === "roblox"
                ? "roblox"
                : section === "web"
                  ? "web"
                  : "model";
        const mappedSub = sub === "show" || sub === "list" ? "projects" : sub === "set" ? "project" : sub;
        const forwarded = [sectionCmd, mappedSub, ...rest, ...(json && !rest.includes("--json") ? ["--json"] : [])];
        return section === "model"
          ? runModelCommand(forwarded, ctx, reply)
          : runGuiCommand(forwarded, ctx, reply, section);
      }
      case "assets": {
        const idx = argv.indexOf("assets");
        const found = findSubcommand(argv, idx);
        const domainRaw = (flag(argv, "--domain") ?? found.sub ?? "").toLowerCase();
        const afterDomain = found.sub?.toLowerCase() === domainRaw ? found.rest : argv.slice(idx + 1);
        const nextSub = findSubcommand(["_", ...afterDomain], 0).sub ?? "";
        const hasSub = ["projects", "project", "ref", "delete", "generate", "cut"].includes(nextSub);
        if (domainRaw === "textures-vfx") {
          const mode = flag(argv, "--mode") ?? "texture";
          if (mode === "decal") {
            const prompt = flag(argv, "--prompt") || restAfter(argv, "assets").replace(/^textures-vfx\s*/i, "");
            if (!prompt) return { exitCode: 1, stderr: "textures-vfx decal requires --prompt." };
            const sourceUris = await deps.sourceDataUris(flags(argv, "--image"), ctx.projectId ?? null, cwd, hostId);
            const out = await deps.trackJob(() =>
              studioService.studioRun({
                mode: "pbr-decals",
                prompt,
                projectId: ctx.projectId ?? undefined,
                projectPath: cwd ?? undefined,
                transparent: true,
                thinkingLevel: "high",
                sourceDataUris: sourceUris.length > 0 ? sourceUris : undefined,
              }),
            );
            return reply(out, `Saved PBR decal maps in ${dirname(out.path)}`);
          }
          const forwarded = ["roblox", ...(hasSub ? afterDomain : ["generate", ...afterDomain])];
          return runGuiCommand(forwarded, ctx, reply, "roblox");
        }
        if (domainRaw === "web" && flag(argv, "--mode") === "svg") {
          const prompt = flag(argv, "--prompt") || restAfter(argv, "assets").replace(/^web\s*/i, "");
          if (!prompt) return { exitCode: 1, stderr: "web svg requires --prompt." };
          const sourceUris = await deps.sourceDataUris(flags(argv, "--image"), ctx.projectId ?? null, cwd, hostId);
          const out = await deps.trackJob(() =>
            studioService.studioRun({
              mode: "chat-layers",
              prompt,
              projectId: ctx.projectId ?? undefined,
              projectPath: cwd ?? undefined,
              transparent: true,
              svgLayering: true,
              thinkingLevel: "high",
              sourceDataUris: sourceUris.length > 0 ? sourceUris : undefined,
            }),
          );
          return reply(out, `Saved vector SVG: ${out.svgPath ?? out.path}`);
        }
        const domainToSection: Record<string, { section: Section; cmd: string }> = {
          "game-ui": { section: "gui", cmd: "gui" },
          gui: { section: "gui", cmd: "gui" },
          character: { section: "characters", cmd: "character" },
          characters: { section: "characters", cmd: "character" },
          roblox: { section: "roblox", cmd: "roblox" },
          web: { section: "web", cmd: "web" },
        };
        const target = domainToSection[domainRaw];
        if (!target) {
          return { exitCode: 1, stderr: "assets requires domain: game-ui, character, textures-vfx, roblox, or web." };
        }
        const forwarded = [target.cmd, ...(hasSub ? afterDomain : ["generate", ...afterDomain])];
        return runGuiCommand(forwarded, ctx, reply, target.section);
      }
      case "profiles": {
        const profiles = await deps.readProfileList();
        return reply(
          profiles.map((profile) => {
            const slots = filledSlots(profile);
            return {
              id: profile.id,
              name: profile.name,
              heightCm: profile.heightCm ?? null,
              selfies: slots.filter((slot) => slot.startsWith("face-")).length,
              manicure: slots.includes("hands"),
              slots,
              candidates: candidateSlots(profile),
            };
          }),
          profiles.length === 0
            ? "No people profiles."
            : profiles
                .map((profile) => {
                  const slots = filledSlots(profile);
                  const waiting = candidateSlots(profile);
                  return `${profile.name} (${profile.id}): ${slots.length > 0 ? slots.join(", ") : "no reference photos"}${waiting.length > 0 ? `; candidates: ${waiting.join(", ")}` : ""}`;
                })
                .join("\n"),
        );
      }
      case "refs": {
        const profileName = flag(argv, "--profile");
        const previewPrompt = flag(argv, "--prompt") || restAfter(argv, "refs");
        if (!profileName || !previewPrompt) return { exitCode: 1, stderr: CLI_USAGE };
        const profile = findProfile(await deps.readProfileList(), profileName);
        if (!profile) return { exitCode: 1, stderr: `No person profile named "${profileName}".` };
        const settings = await deps.readSettings();
        const keys = await deps.resolvedKeys();
        const route = resolveRoute({
          requestedModel: flag(argv, "--model"),
          requestedGateway: flag(argv, "--gateway"),
          enabled: enabledFromSettings(settings),
          defaultGateway: settings.defaultGateway,
          hasOpenluxKey: Boolean(keys.openlux),
          hasFalKey: Boolean(keys.fal),
          hasKieKey: Boolean(keys.kie),
        });
        if (!route.ok) return { exitCode: 1, stderr: route.error };
        const sourceCount = flags(argv, "--image").length;
        const filled = filledSlots(profile);
        const limit =
          Math.min(refLimit(route.model, route.gateway), route.model === "qwen-image-2.1" ? QWEN_GENERATE_CAP : 99) -
          sourceCount;
        const chosen = selectRefs({
          prompt: previewPrompt,
          filled,
          mode: { kind: "auto" },
          budget: limit,
          model: route.model,
        });
        return reply(
          {
            profile: profile.name,
            model: route.model,
            gateway: route.gateway,
            budget: limit,
            used: chosen.used,
            dropped: chosen.dropped,
          },
          `would send: ${chosen.used.length > 0 ? chosen.used.join(", ") : "none"}${chosen.dropped.length > 0 ? ` (left out: ${chosen.dropped.join(", ")})` : ""}`,
        );
      }
      case "sheet": {
        const profileName = flag(argv, "--profile");
        if (!profileName) return { exitCode: 1, stderr: CLI_USAGE };
        const profile = findProfile(await deps.readProfileList(), profileName);
        if (!profile) return { exitCode: 1, stderr: `No person profile named "${profileName}".` };
        const requested = flag(argv, "--slots");
        let slots: SlotId[];
        if (requested) {
          slots = [];
          for (const part of requested.split(/[\s,]+/).filter(Boolean)) {
            const slot = parseSlotId(part);
            if (!slot) {
              return { exitCode: 1, stderr: `Unknown reference slot "${part}". Use: ${SHEET_SLOTS.join(", ")}.` };
            }
            if (!slots.includes(slot)) slots.push(slot);
          }
          slots = sortSlots(slots);
        } else {
          slots = missingSheetSlots(filledSlots(profile));
        }
        if (slots.length === 0) {
          return reply({ profile: profile.name, slots: [] }, "Nothing to build: every sheet slot already has a photo.");
        }
        const modelOverride = flag(argv, "--model");
        const accept = argv.includes("--accept");
        const settings = await deps.readSettings();
        const parallelFlag = flag(argv, "--parallel");
        if (parallelFlag !== undefined && !/^\d+$/.test(parallelFlag)) {
          return { exitCode: 1, stderr: `--parallel takes a number from 1 to ${MAX_CONCURRENCY}.` };
        }
        const parallel = clampConcurrency(parallelFlag === undefined ? settings.concurrency : Number(parallelFlag));
        const waves = sheetWaves(slots);

        const plans = await Promise.all(slots.map((slot) => profileRunner.planSheetSlot(profile, slot, modelOverride)));
        if (argv.includes("--dry-run")) {
          const rows = slots.map((slot, index) => {
            const plan = plans[index]!;
            return plan.ok
              ? { slot, ok: true, model: plan.model, gateway: plan.gateway }
              : { slot, ok: false, error: plan.error };
          });
          return reply(
            {
              profile: profile.name,
              dryRun: true,
              parallel,
              waves: waves.map((wave) => ({ wave: wave.name, slots: wave.slots })),
              slots: rows,
            },
            [
              `waves: ${waves.map((wave) => `${wave.name} [${wave.slots.join(", ")}]`).join(" -> ")}, up to ${parallel} at once`,
              ...rows.map((row) => (row.ok ? `${row.slot}: ${row.model} on ${row.gateway}` : `${row.slot}: ${row.error}`)),
            ].join("\n"),
          );
        }
        const blocked = plans.flatMap((plan, index) => (plan.ok ? [] : [`${slots[index]}: ${plan.error}`]));
        if (blocked.length > 0) {
          return { exitCode: 1, stderr: `Nothing was generated.\n${blocked.join("\n")}` };
        }

        const { results, wallSeconds: wall } = await profileRunner.runSheetWaves({
          profileId: profile.id,
          slots,
          parallel,
          accept,
          modelOverride,
        });
        const failed = results.filter((item) => !item.ok);
        const out = reply(
          { profile: profile.name, accepted: accept, parallel, wallSeconds: wall, slots: results },
          results
            .map((item) =>
              item.ok
                ? `${item.slot}: ${accept ? "saved" : "candidate"} via ${item.model} on ${item.gateway} (${item.seconds}s, refs: ${item.refsUsed?.join(", ") || "none"})`
                : `${item.slot}: failed: ${item.error}`,
            )
            .join("\n") +
            `\n${results.length} slots in ${wall}s, up to ${parallel} at once.` +
            (accept
              ? ""
              : "\nCandidates wait in Image Studio > Profiles: Accept or Regenerate each slot. Use --accept to let each wave build on the previous one."),
        );
        return failed.length > 0 ? { ...out, exitCode: 1 } : out;
      }
      case "models": {
        const settings = await deps.readSettings();
        const keys = await deps.resolvedKeys();
        const payload = {
          enabled: enabledFromSettings(settings),
          defaultGateway: settings.defaultGateway,
          thinkingLevel: settings.thinkingLevel,
          openluxKey: Boolean(keys.openlux),
          falKey: Boolean(keys.fal),
          kieKey: Boolean(keys.kie),
          concurrency: settings.concurrency,
          autoApproveGenerate: settings.autoApproveGenerate,
        };
        return reply(
          payload,
          [
            ...MODEL_IDS.map((id) => `${id}: ${settings[MODEL_SETTING[id]] ? "on" : "off"}`),
            `Preferred gateway: ${settings.defaultGateway}`,
            `Thinking depth: ${settings.thinkingLevel}`,
            `OpenLux key: ${keys.openlux ? "yes" : "no"}`,
            `kie.ai key: ${keys.kie ? "yes" : "no"}`,
            `fal.ai key: ${keys.fal ? "yes" : "no"}`,
            `Parallel generations: ${settings.concurrency}`,
            `Auto-approve chat generations: ${settings.autoApproveGenerate ? "on" : "off"}`,
          ].join("\n"),
        );
      }
      case "gui":
        return runGuiCommand(argv, ctx, reply);
      case "character":
      case "characters":
        return runGuiCommand(argv, ctx, reply, "characters");
      case "roblox":
        return runGuiCommand(argv, ctx, reply, "roblox");
      case "web":
        return runGuiCommand(argv, ctx, reply, "web");
      case "model":
        return runModelCommand(argv, ctx, reply);
      case "gen":
      case "generate": {
        const studioModeFlag = flag(argv, "--mode")?.toLowerCase();
        const transparentFlag = argv.includes("--transparent");
        const svgFlag = argv.includes("--svg");
        const maskFlag = flag(argv, "--mask");
        const layersFlag = flag(argv, "--layers");
        const exactSizeFlag = flag(argv, "--exact-size");
        const thinkingFlag = flag(argv, "--thinking")?.toLowerCase() as "minimal" | "medium" | "high" | undefined;
        const cmdToken = command;

        if (studioModeFlag === "upscale") {
          const imgs = flags(argv, "--image");
          if (!imgs[0]) return { exitCode: 1, stderr: "upscale requires --image <path|gallery id>." };
          const [sourceDataUri] = await deps.sourceDataUris([imgs[0]], ctx.projectId ?? null, cwd, hostId);
          const rawTarget = (flag(argv, "--resolution")?.toUpperCase() ?? "2K");
          if (rawTarget !== "2K" && rawTarget !== "4K" && rawTarget !== "8K") {
            return { exitCode: 1, stderr: `--resolution takes one of 2K, 4K, 8K for upscale (got "${rawTarget}").` };
          }
          const target = rawTarget as "2K" | "4K" | "8K";
          const out = await deps.trackJob(() =>
            studioService.studioUpscale({
              projectId: ctx.projectId ?? undefined,
              projectPath: cwd ?? undefined,
              sourceDataUri,
              target,
              isPixelArt: argv.includes("--pixel-art"),
            }),
          );
          return reply(out, `Saved upscaled image: ${out.path}`);
        }

        const mappedStudioMode =
          studioModeFlag === "chat-layers" || studioModeFlag === "layers" || studioModeFlag === "svg"
            ? "chat-layers"
            : studioModeFlag === "sprites" || studioModeFlag === "sprites-2d"
              ? "sprites-2d"
              : studioModeFlag === "sprite-stack"
                ? "sprite-stack"
                : studioModeFlag === "pbr" || studioModeFlag === "pbr-decals"
                  ? "pbr-decals"
                  : svgFlag || maskFlag || layersFlag
                    ? "chat-layers"
                    : null;

        if (mappedStudioMode) {
          const prompt = flag(argv, "--prompt") || restAfter(argv, cmdToken);
          if (!prompt) return { exitCode: 1, stderr: CLI_USAGE };
          const sourceUris = await deps.sourceDataUris(flags(argv, "--image"), ctx.projectId ?? null, cwd, hostId);
          const maskUris = maskFlag ? await deps.sourceDataUris([maskFlag], ctx.projectId ?? null, cwd, hostId) : [];
          const gwRaw = flag(argv, "--gateway")?.toLowerCase();
          const gw = gwRaw === "openlux" || gwRaw === "kie" || gwRaw === "fal" ? gwRaw : undefined;
          const resRaw = flag(argv, "--resolution")?.toUpperCase();
          const res = resRaw === "1K" || resRaw === "2K" || resRaw === "4K" || resRaw === "8K" ? resRaw : undefined;
          const layersParsed = parseIntFlag(argv, "--layers", 3, 6);
          if (layersParsed.error) return { exitCode: 1, stderr: layersParsed.error };
          const framesParsed = parseIntFlag(argv, "--frames", 2, 16);
          if (framesParsed.error) return { exitCode: 1, stderr: framesParsed.error };
          const slicesParsed = parseIntFlag(argv, "--slices", 8, 64);
          if (slicesParsed.error) return { exitCode: 1, stderr: slicesParsed.error };
          const sizeParsed = parseIntFlag(argv, "--size", 16, 256);
          if (sizeParsed.error) return { exitCode: 1, stderr: sizeParsed.error };
          const out = await deps.trackJob(() =>
            studioService.studioRun({
              mode: mappedStudioMode,
              prompt,
              projectId: ctx.projectId ?? undefined,
              projectPath: cwd ?? undefined,
              model: flag(argv, "--model"),
              gateway: gw,
              aspectRatio: flag(argv, "--aspect"),
              resolution: res,
              exactSize: exactSizeFlag,
              transparent: transparentFlag || mappedStudioMode !== "chat-layers",
              thinkingLevel: thinkingFlag ?? "medium",
              sourceDataUris: sourceUris.length > 0 ? sourceUris : undefined,
              maskDataUri: maskUris[0],
              layerCount: layersParsed.value,
              svgLayering: svgFlag || studioModeFlag === "svg",
              viewpoint: flag(argv, "--viewpoint") as "platformer" | "isometric" | "top-down" | undefined,
              action: flag(argv, "--action"),
              frames: framesParsed.value,
              layout: flag(argv, "--layout") as "row" | "grid" | undefined,
              sliceCount: slicesParsed.value,
              voxelSize: sizeParsed.value,
            }),
          );
          return reply(out, `Saved ${out.mode} output via ${out.model} on ${out.gateway}\n${out.path}`);
        }

        const defaults = {
          model: flag(argv, "--model"),
          gateway: flag(argv, "--gateway"),
          profile: flag(argv, "--profile"),
          images: flags(argv, "--image"),
          aspectRatio: flag(argv, "--aspect"),
          resolution: flag(argv, "--resolution"),
          refs: flag(argv, "--refs"),
          seed: undefined as number | undefined,
        };
        const seedFlag = flag(argv, "--seed");
        if (seedFlag !== undefined) {
          if (!/^\d{1,10}$/.test(seedFlag)) {
            return {
              exitCode: 1,
              stderr: "--seed takes a whole number (Qwen Image 2.1 on kie and fal models).",
            };
          }
          defaults.seed = Number(seedFlag);
        }
        const countFlag = flag(argv, "--count");
        if (countFlag !== undefined && !/^\d+$/.test(countFlag)) {
          return { exitCode: 1, stderr: "--count takes a number from 1 to 20." };
        }
        const count = countFlag === undefined ? 1 : Number(countFlag);
        if (count < 1 || count > MAX_BATCH) {
          return { exitCode: 1, stderr: `--count takes a number from 1 to ${MAX_BATCH}.` };
        }
        const batchPath = flag(argv, "--batch");
        if (defaults.seed !== undefined && (count > 1 || batchPath)) {
          return {
            exitCode: 1,
            stderr: "--seed with --count or --batch would make identical images; put a seed on single batch lines instead.",
          };
        }

        let jobs: BatchJob[];
        if (batchPath) {
          let text: string;
          try {
            const absolute = isHostPathAbsolute(batchPath) || !cwd ? batchPath : hostPath(cwd, batchPath);
            const file = await bb.sdk.files.read({ path: absolute, hostId });
            text =
              file.contentEncoding === "base64" ? Buffer.from(file.content, "base64").toString("utf8") : file.content;
          } catch (error) {
            return { exitCode: 1, stderr: `Could not read the batch file ${batchPath}: ${formatUnknownError(error)}` };
          }
          const parsed = parseBatchLines(text, defaults, flag(argv, "--prompt"));
          if (!parsed.ok) return { exitCode: 1, stderr: parsed.error };
          jobs = parsed.jobs;
        } else {
          const prompt = flag(argv, "--prompt") || restAfter(argv, cmdToken);
          if (!prompt) return { exitCode: 1, stderr: CLI_USAGE };
          jobs = Array.from({ length: count }, () => ({ ...defaults, prompt }));
        }

        const line = (record: Generation) =>
          `Saved ${record.filename} via ${record.model} on ${record.gateway}${record.projectPath ? `\n${record.projectPath}` : ""}${record.refsUsed ? `\nReferences sent: ${record.refsUsed.length > 0 ? record.refsUsed.join(", ") : "none"}${record.refsDropped ? ` (left out: ${record.refsDropped.join(", ")})` : ""}` : ""}`;
        const runOne = (job: BatchJob) =>
          deps.runGenerate({
            ...job,
            ...(transparentFlag ? { background: "transparent" as const } : {}),
            ...(thinkingFlag ? { thinkingLevel: thinkingFlag } : {}),
            ...(exactSizeFlag ? { exactSize: exactSizeFlag } : {}),
            projectId: ctx.projectId ?? null,
            cwd,
            hostId,
          });

        type Row = {
          index: number;
          ok: boolean;
          record?: Generation;
          note?: string;
          error?: string;
          reloaded?: boolean;
          seconds: number;
        };
        const started = Date.now();
        const rows = await mapParallel(jobs, jobs.length, async (job, index): Promise<Row> => {
          const t0 = Date.now();
          const seconds = () => Math.round((Date.now() - t0) / 100) / 10;
          try {
            return { index: index + 1, ok: true, record: await runOne(job), seconds: seconds() };
          } catch (error) {
            if (deps.isSavedAfterReload(error)) {
              return { index: index + 1, ok: true, record: error.record, note: error.message, seconds: seconds() };
            }
            return {
              index: index + 1,
              ok: false,
              error: formatUnknownError(error),
              reloaded: isStaleHandleError(error) || deps.isReloadingError(error),
              seconds: seconds(),
            };
          }
        });
        const wall = Math.round((Date.now() - started) / 100) / 10;
        const failed = rows.filter((row) => !row.ok);
        if (jobs.length === 1 && !batchPath) {
          const only = rows[0]!;
          if (!only.ok) {
            return {
              exitCode: only.reloaded ? EXIT_RELOADED : 1,
              stderr: only.reloaded
                ? `Image Studio was reloaded while this command ran. No image from this run was saved. Run the same command again (exit code ${EXIT_RELOADED}).`
                : only.error,
            };
          }
          return reply(only.record, `${line(only.record!)}${only.note ? `\n${only.note}` : ""}`);
        }
        const out = reply(
          {
            total: rows.length,
            saved: rows.length - failed.length,
            failed: failed.length,
            wallSeconds: wall,
            limit: deps.providerConcurrency(),
            results: rows.map((row) =>
              row.ok
                ? { index: row.index, ok: true, seconds: row.seconds, note: row.note, ...row.record }
                : { index: row.index, ok: false, seconds: row.seconds, error: row.error },
            ),
          },
          [
            ...rows.map((row) =>
              row.ok
                ? `${row.index}/${rows.length} ${line(row.record!).split("\n")[0]} (${row.seconds}s)${row.note ? ` - ${row.note}` : ""}`
                : `${row.index}/${rows.length} failed: ${row.error}`,
            ),
            `${rows.length - failed.length} of ${rows.length} saved in ${wall}s, up to ${deps.providerConcurrency()} at once.`,
          ].join("\n"),
        );
        const allReloaded = failed.length > 0 && failed.every((row) => row.reloaded);
        return failed.length > 0 ? { ...out, exitCode: allReloaded ? EXIT_RELOADED : 1 } : out;
      }
    }
    return { exitCode: 1, stderr: CLI_USAGE };
  }

  return { runCommand, runGuiCommand, runModelCommand };
}
