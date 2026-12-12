import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  CHARACTER_MODEL,
  CHARACTER_MODES,
  characterJobs,
  characterSlug,
  cutOnWhite,
  mountFor,
  parseEquipment,
  type BodyType,
  type CharacterJob,
  type CharacterMode,
} from "../../../characters.ts";
import { sniffImageMime } from "../../../encode-webp.ts";
import { generationSchema, type Generation } from "../../../generation.ts";
import {
  GUI_MAX_REFS,
  GUI_MODEL,
  GUI_MODES,
  MAX_ELEMENTS,
  cutSheet,
  elementsJob,
  findGuiStyle,
  ideasJobs,
  keyGreen,
  kitJobs,
  originName,
  originProject,
  parseElementList,
  parseGuiStyles,
  screenJob,
  slugify,
  type GuiJob,
  type GuiMode,
  type GuiStyle,
  type SheetLayout,
} from "../../../gui.ts";
import { decodeRgba, encodePng, type Rgba } from "../../../image-io.ts";
import { MODEL_NB3, isHostPathAbsolute } from "../../../model.ts";
import { formatUnknownError } from "../../../providers.ts";
import { Mutex } from "../../../queue.ts";
import {
  SKYBOX_FACES,
  cover,
  fadeEdges,
  fitSquare,
  flattenRound,
  glowToAlpha,
  limit,
  normalMap,
  opaque,
  resize,
  seamless,
  skyboxFaces,
  trimAlpha,
} from "../../../raster.ts";
import {
  MODE_CATEGORY as ROBLOX_MODE_CATEGORY,
  ROBLOX_MODEL,
  ROBLOX_MODES,
  mergeGameStyle,
  planGameMigration,
  robloxJobs,
  type RobloxJob,
  type RobloxMode,
  type RobloxOutput,
} from "../../../roblox.ts";
import { fitGallery } from "../../../store.ts";
import {
  MODE_CATEGORY as WEB_MODE_CATEGORY,
  WEB_MODEL,
  WEB_MODES,
  faviconBackground,
  hexRgb,
  webJobs,
  webManifest,
  type WebJob,
  type WebMode,
  type WebOutput,
} from "../../../web.ts";
import { faviconSet } from "../../../web-favicon.ts";
import { sliceAlphaComponents } from "../../studio/index.ts";

export const GUI_STYLES_KEY = "gui-styles";
export const GUI_GEN_PREFIX = "gui-gen:";
export const GUI_GEN_MAX = 400;
const GAMES_MIGRATED_KEY = "roblox-games-migrated";

export type Section = "gui" | "characters" | "roblox" | "model" | "web";

/** "GUI project" / "Characters project": the word the CLI and the tools use for a section. */
export const SECTION_WORD: Record<Section, string> = {
  gui: "GUI",
  characters: "Characters",
  roblox: "Roblox",
  model: "Model",
  web: "Web",
};

export type GuiExport = {
  dir: string;
  mainPath: string;
  parts?: number;
  missing: string[];
  files?: string[];
};

export type GuiRenderMeta = {
  styleId: string | null;
  styleName: string | null;
  section?: Section;
  mode: GuiMode | CharacterMode | RobloxMode | WebMode;
  label: string;
  run: string;
  layout?: SheetLayout;
  /** Characters: the character's file name. */
  character?: string;
  /** Folders under image-studio/ in the project. */
  folder?: string[];
  /** Roblox / Web: what to make from the picture. */
  output?: RobloxOutput | WebOutput;
  /** True when rendered via Nano Banana 3 with native RGBA transparency. */
  nativeRgba?: boolean;
};

export type AssetGenerateRequest = {
  projectId: string | null;
  prompt: string;
  rawPrompt?: boolean;
  recordPrompt?: string;
  leadUris?: string[];
  images?: string[];
  model?: string;
  aspectRatio?: string;
  resolution?: string;
  background?: "auto" | "opaque" | "transparent";
  cwd?: string;
  hostId?: string;
  gui?: GuiRenderMeta;
};

export type AssetRunnerDeps = {
  bb: BbPluginApi;
  rootDir: string;
  changedEvent: string;
  readStudioGallery: (seedProjectId?: string | null) => Promise<Generation[]>;
  generationPath: (projectId: string, filename: string) => string;
  projectSource: (projectId: string | null | undefined) => Promise<{ cwd?: string; hostId?: string; name?: string }>;
  cachedThumb: (cachePath: string, sourcePath: string) => Promise<Buffer>;
  runGenerate: (input: AssetGenerateRequest) => Promise<Generation>;
  canUseNb3Transparent: () => Promise<boolean>;
  isSavedAfterReload: (error: unknown) => error is Error & { record: Generation };
  warn: (message: string) => void;
};

const TRANSPARENT_MODES: Partial<Record<Section, ReadonlySet<string>>> = {
  gui: new Set(["elements", "kit"]),
  web: new Set(["logo", "favicon", "illustrations", "icons"]),
  roblox: new Set(["logo", "items", "vfx"]),
};

/** Modes that produce transparent cutouts and benefit from Nano Banana 3 native RGBA when available. */
export function isTransparentAssetMode(section: Section, mode: string): boolean {
  return TRANSPARENT_MODES[section]?.has(mode) ?? false;
}

/** Replaces green-screen / black-screen chroma-key instructions with native RGBA background rules for NB3. */
export function toNativeRgbaPrompt(prompt: string): string {
  const rgbaLine =
    "Background: fully transparent RGBA background everywhere around the subject and items, zero cast shadow, no floor plane, no backdrop, wide empty transparent margins between items.";
  return prompt
    .split("\n")
    .map((line) => {
      if (/^Background:\s*(one flat solid pure green|pure black)/i.test(line.trim())) {
        return rgbaLine;
      }
      return line;
    })
    .join("\n");
}

/** True when the decoded RGBA image contains actual transparent background pixels. */
export function hasTransparency(image: Rgba): boolean {
  const total = image.width * image.height;
  if (total === 0) return false;
  let transparent = 0;
  for (let i = 3; i < image.data.length; i += 4) {
    if (image.data[i]! < 250) transparent += 1;
  }
  return transparent / total >= 0.05;
}

/** Slices a native RGBA sprite/element sheet using connected-component alpha detection. */
export function sliceNativeAlphaSheet(
  image: Rgba,
  layout?: SheetLayout,
): {
  parts: Array<{
    name: string;
    image: Rgba;
    box: { x0: number; y0: number; x1: number; y1: number };
    cell?: SheetLayout["cells"][number];
  }>;
  named: boolean;
  missing: string[];
} {
  const components = sliceAlphaComponents(image, { threshold: 8, minPixels: 32 });
  if (layout && components.length > 0 && components.length <= layout.cells.length) {
    const parts = components.map((comp, index) => {
      const cell = layout.cells[index];
      return {
        name: cell?.name ?? `part-${String(index + 1).padStart(2, "0")}`,
        image: comp.image,
        box: { x0: comp.x, y0: comp.y, x1: comp.x + comp.width, y1: comp.y + comp.height },
        cell,
      };
    });
    const missing = layout.cells.slice(components.length).map((cell) => cell.name);
    return { parts, named: true, missing };
  }
  const parts = components.map((comp, index) => ({
    name: `part-${String(index + 1).padStart(2, "0")}`,
    image: comp.image,
    box: { x0: comp.x, y0: comp.y, x1: comp.x + comp.width, y1: comp.y + comp.height },
  }));
  return { parts, named: false, missing: [] };
}

export function createAssetRunner(deps: AssetRunnerDeps) {
  const { bb, rootDir, changedEvent, warn } = deps;
  const guiLock = new Mutex();
  const guiGenLock = new Mutex();

  const readStoredStyles = async (): Promise<GuiStyle[]> =>
    parseGuiStyles(await bb.storage.kv.get<unknown>(GUI_STYLES_KEY));

  let gamesMigration: Promise<void> | null = null;
  function gamesReady(): Promise<void> {
    gamesMigration ??= migrateGames().catch((error) => {
      gamesMigration = null;
      throw error;
    });
    return gamesMigration;
  }

  async function readGuiStyles(): Promise<GuiStyle[]> {
    await gamesReady();
    return readStoredStyles();
  }

  function lockedStyles<T>(change: (styles: GuiStyle[]) => Promise<T> | T): Promise<T> {
    return guiLock.run(async () => {
      const styles = await readStoredStyles();
      const result = await change(styles);
      await bb.storage.kv.set(GUI_STYLES_KEY, styles);
      bb.realtime.publish(changedEvent, { kind: "gui" });
      return result;
    });
  }

  function withGuiStyles<T>(change: (styles: GuiStyle[]) => Promise<T> | T): Promise<T> {
    return gamesReady().then(() => lockedStyles(change));
  }

  function withGuiStyle(id: string, change: (style: GuiStyle) => Promise<void> | void): Promise<GuiStyle> {
    return withGuiStyles(async (styles) => {
      const style = styles.find((item) => item.id === id);
      if (!style) throw new Error("GUI style not found");
      await change(style);
      style.updatedAt = new Date().toISOString();
      return style;
    });
  }

  function guiDir(styleId: string): string {
    return join(rootDir, "gui", styleId);
  }

  async function readGuiGenerations(styleId: string): Promise<Generation[]> {
    const raw = await bb.storage.kv.get<unknown>(GUI_GEN_PREFIX + styleId);
    if (Array.isArray(raw)) {
      return raw.flatMap((item) => {
        const parsed = generationSchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      });
    }
    return (await deps.readStudioGallery(null)).filter((item) => item.guiStyleId === styleId);
  }

  function addGuiGeneration(styleId: string, record: Generation): Promise<void> {
    return guiGenLock.run(async () => {
      const list = (await readGuiGenerations(styleId)).filter((item) => item.id !== record.id);
      await bb.storage.kv.set(
        GUI_GEN_PREFIX + styleId,
        fitGallery([{ ...record, composedPrompt: "" }, ...list], GUI_GEN_MAX),
      );
    });
  }

  async function addGuiRefFile(
    styleId: string,
    role: "concept" | "art",
    bytes: Buffer,
    name: string,
  ): Promise<GuiStyle> {
    return withGuiStyle(styleId, async (style) => {
      if (style.refs.length >= GUI_MAX_REFS) {
        throw new Error(`A style keeps at most ${GUI_MAX_REFS} reference pictures. Remove one first.`);
      }
      const id = randomUUID().slice(0, 8);
      const mimeType = sniffImageMime(bytes);
      const ext = mimeType === "image/png" ? "png" : mimeType === "image/jpeg" ? "jpg" : "webp";
      const filename = `${id}-${slugify(name, "ref")}.${ext}`;
      await mkdir(guiDir(styleId), { recursive: true });
      await writeFile(join(guiDir(styleId), filename), bytes);
      style.refs.push({ id, filename, mimeType, role });
    });
  }

  async function guiRefUris(style: GuiStyle | null, owners?: readonly string[]): Promise<string[]> {
    if (!style) return [];
    const uris: string[] = [];
    for (const [index, ref] of style.refs.entries()) {
      const bytes = await readFile(join(guiDir(owners?.[index] ?? style.id), ref.filename));
      uris.push(`data:${ref.mimeType};base64,${bytes.toString("base64")}`);
    }
    return uris;
  }

  function blankProject(section: Section, origin: string, projectId: string, name: string): GuiStyle {
    const now = new Date().toISOString();
    return {
      id: randomUUID().slice(0, 8),
      projectId,
      origin,
      section,
      gameId: "",
      name: name.slice(0, 80),
      theme: "",
      tags: [],
      palette: { background: "", button: "", outline: "", highlight: "", text: "" },
      notes: "",
      refs: [],
      createdAt: now,
      updatedAt: now,
    };
  }

  async function gameOf(style: GuiStyle): Promise<GuiStyle | null> {
    if (style.section === "roblox") return style;
    if (!style.gameId) return null;
    return (await readGuiStyles()).find((item) => item.id === style.gameId && item.section === "roblox") ?? null;
  }

  async function migrateGames(): Promise<void> {
    if (await bb.storage.kv.get<boolean>(GAMES_MIGRATED_KEY)) return;
    await lockedStyles((styles) => {
      const plan = planGameMigration(styles, new Date().toISOString(), () => randomUUID().slice(0, 8));
      styles.push(...plan.games);
      for (const style of styles) if (plan.links[style.id]) style.gameId = plan.links[style.id]!;
    });
    await bb.storage.kv.set(GAMES_MIGRATED_KEY, true);
  }

  async function resolveGuiProject(input: {
    styleId?: string;
    origin: string;
    projectId: string | null;
    name?: string;
    section?: Section;
    gameId?: string;
  }): Promise<GuiStyle> {
    const section = input.section ?? "gui";
    const inSection = (styles: readonly GuiStyle[]) => styles.filter((style) => style.section === section);
    if (input.gameId && section !== "roblox") {
      const gameId = input.gameId;
      return withGuiStyles((styles) => {
        const game = styles.find((style) => style.id === gameId && style.section === "roblox");
        if (!game) throw new Error(`No Roblox game "${gameId}".`);
        const linked = inSection(styles)
          .filter((style) => style.gameId === game.id)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
        if (linked) return linked;
        const created = blankProject(section, game.origin, game.projectId, game.name);
        created.gameId = game.id;
        styles.push(created);
        return created;
      });
    }
    if (input.styleId) {
      const found = findGuiStyle(inSection(await readGuiStyles()), input.styleId, input.origin);
      const sectionCli =
        section === "gui"
          ? "gui"
          : section === "roblox"
            ? "roblox"
            : section === "model"
              ? "model"
              : section === "web"
                ? "web"
                : "character";
      if (!found) {
        throw new Error(`No ${SECTION_WORD[section]} project "${input.styleId}". Run bb image-studio ${sectionCli} projects.`);
      }
      return found;
    }
    return withGuiStyles((styles) => {
      const bound = originProject(inSection(styles), input.origin);
      if (bound) return bound;
      const created = blankProject(
        section,
        input.origin,
        input.projectId ?? "unscoped",
        input.name ||
          (input.origin === "unscoped" ? "" : originName(input.origin)) ||
          `${SECTION_WORD[section]} ${inSection(styles).length + 1}`,
      );
      if (section !== "roblox" && section !== "web") {
        created.gameId = originProject(styles.filter((style) => style.section === "roblox"), input.origin)?.id ?? "";
      }
      styles.push(created);
      return created;
    });
  }

  function guiJobs(mode: GuiMode, prompt: string, style: GuiStyle | null, states: boolean): GuiJob[] {
    switch (mode) {
      case "ideas":
      case "screen":
        if (!prompt) {
          throw new Error('Describe the screen or window, e.g. "settings window with tabs, sliders and toggles".');
        }
        return mode === "ideas" ? ideasJobs(prompt, style) : [screenJob(prompt, style)];
      case "elements": {
        const elements = parseElementList(prompt);
        if (elements.length === 0) {
          throw new Error('List the elements, one per line or separated by ";", e.g. "Play button; gold coin icon".');
        }
        const max = states ? 6 : MAX_ELEMENTS;
        if (elements.length > max) {
          throw new Error(
            `At most ${max} elements per sheet${states ? " with states" : ""}; got ${elements.length}. Split the list.`,
          );
        }
        return [elementsJob(elements, style, states)];
      }
      case "kit":
        return kitJobs(style).map((job) => (prompt ? { ...job, prompt: `${job.prompt}\nAlso: ${prompt}` } : job));
    }
  }

  async function exportRoblox(
    input: AssetGenerateRequest,
    gui: GuiRenderMeta,
    output: RobloxOutput,
    original: Buffer,
    dir: string,
    ext: string,
    write: (path: string, bytes: Buffer) => Promise<void>,
  ): Promise<GuiExport> {
    const mainPath = join(dir, gui.layout ? `sheet.${ext}` : `source.${ext}`);
    const image = await decodeRgba(original);
    const useNativeAlpha = Boolean(gui.nativeRgba && hasTransparency(image));
    const files: Array<{ name: string; file: string; width: number; height: number; [key: string]: unknown }> = [];
    const put = async (name: string, file: string, picture: Rgba, extra: Record<string, unknown> = {}) => {
      await write(join(dir, file), await encodePng(picture));
      files.push({ name, file, width: picture.width, height: picture.height, ...extra });
    };
    let missing: string[] = [];
    let use = "";
    switch (output.kind) {
      case "cover":
        await put(gui.mode, output.file, opaque(cover(image, output.width, output.height)));
        use =
          gui.mode === "icon"
            ? "Game icon: Creator Dashboard → the experience → Places/Icon (512×512)."
            : gui.mode === "loading"
              ? "Loading screen background: an ImageLabel in a ScreenGui under ReplicatedFirst, with the logo and the bar on top."
              : "Thumbnail: Creator Dashboard → the experience → Thumbnails (1920×1080, up to 10; upload 2–5 so Roblox can test them).";
        break;
      case "limit": {
        const picture = output.transparent
          ? trimAlpha(useNativeAlpha ? image : keyGreen(image))
          : opaque(image);
        await put(gui.mode, output.file, limit(picture, output.max));
        use =
          gui.mode === "logo"
            ? "Transparent logo for thumbnails, the loading screen and ImageLabels."
            : "Decal: upload as an Image/Decal and put it on a part (Decal or SurfaceGui ImageLabel).";
        break;
      }
      case "parts": {
        const cut = useNativeAlpha
          ? sliceNativeAlphaSheet(image, gui.layout)
          : cutSheet(output.key === "green" ? keyGreen(image) : glowToAlpha(image), gui.layout);
        missing = cut.missing;
        for (const part of cut.parts) {
          const square = output.round
            ? flattenRound(fitSquare(part.image, output.size, 0.01))
            : output.key === "black" && !useNativeAlpha
              ? fadeEdges(fitSquare(part.image, output.size))
              : fitSquare(part.image, output.size);
          await put(part.name, `parts/${part.name}.png`, square, part.cell ? { element: part.cell.element } : {});
        }
        use =
          gui.mode === "badges"
            ? "Badges: Creator Dashboard → Badges → Create (512×512, shown in a circle)."
            : gui.mode === "passes"
              ? "Game passes: Creator Dashboard → Passes → Create (512×512, shown in a circle)."
              : gui.mode === "products"
                ? "Developer products: Creator Dashboard → Developer Products → Create."
                : gui.mode === "vfx"
                  ? "Particle textures: ParticleEmitter/Beam/Trail .Texture, drawn white so the Color property tints them; LightEmission 1 for glow."
                  : "Item icons for ImageLabels/ImageButtons (transparent, 256×256).";
        break;
      }
      case "white-parts": {
        const cut = cutOnWhite(image, gui.layout!);
        missing = cut.missing;
        for (const part of cut.parts) {
          await put(part.name, `parts/${part.name}.png`, part.image, {
            element: gui.layout!.cells.find((cell) => cell.name === part.name)?.element ?? part.name,
          });
        }
        use = "Props for image-to-3D (Hunyuan3D / TRELLIS on gpu3d): each parts/*.png is one model's input picture.";
        break;
      }
      case "texture": {
        const color = resize(seamless(opaque(image)), output.size, output.size);
        await put("color", "color.png", color, { property: "SurfaceAppearance.ColorMap / MaterialVariant.ColorMap" });
        await put("normal", "normal.png", normalMap(color), {
          property: "SurfaceAppearance.NormalMap / MaterialVariant.NormalMap",
        });
        use = "A tiling material: MaterialVariant (StudsPerTile) or SurfaceAppearance; or the color alone as a Texture.";
        break;
      }
      case "skybox": {
        const faces = skyboxFaces(opaque(image), output.size);
        for (const face of SKYBOX_FACES) await put(face, `${face}.png`, faces[face], { property: `Sky.${face}` });
        use =
          "Sky object in Lighting: each file goes to the Sky property of its name. Turning right: Ft → Rt → Bk → Lf. Sun and moon come from Roblox (Sky.SunTextureId, MoonTextureId).";
        break;
      }
      case "flipbook": {
        const side = Math.min(image.width, image.height);
        const square = cover(image, side, side);
        await put("flipbook", "flipbook.png", resize(glowToAlpha(square), output.size, output.size), {
          property: `ParticleEmitter.Texture with FlipbookLayout Grid${output.grid}x${output.grid}`,
        });
        use = `ParticleEmitter: Texture = flipbook.png, FlipbookLayout = Grid${output.grid}x${output.grid}, FlipbookMode = Loop, Color tints it.`;
        break;
      }
    }
    const manifest = {
      game: gui.styleName,
      mode: gui.mode,
      label: gui.label,
      request: input.recordPrompt ?? null,
      source: mainPath.split(/[\\/]/).pop(),
      use,
      missing,
      files,
    };
    await write(join(dir, "manifest.json"), Buffer.from(JSON.stringify(manifest, null, 2)));
    const parts = output.kind === "parts" || output.kind === "white-parts" ? files.length : undefined;
    return {
      dir,
      mainPath,
      missing,
      files: files.map((file) => join(dir, file.file)),
      ...(parts !== undefined ? { parts } : {}),
    };
  }

  async function exportWeb(
    _input: AssetGenerateRequest,
    gui: GuiRenderMeta,
    output: WebOutput,
    original: Buffer,
    dir: string,
    ext: string,
    write: (path: string, bytes: Buffer) => Promise<void>,
  ): Promise<GuiExport> {
    const mainPath = join(dir, gui.layout ? `sheet.${ext}` : `source.${ext}`);
    const image = await decodeRgba(original);
    const useNativeAlpha = Boolean(gui.nativeRgba && hasTransparency(image));
    const files: Array<{ file: string; width: number; height: number }> = [];
    const put = async (file: string, picture: Rgba) => {
      await write(join(dir, file), await encodePng(picture));
      files.push({ file, width: picture.width, height: picture.height });
    };
    let missing: string[] = [];
    switch (output.kind) {
      case "cover":
        await put(output.file, opaque(cover(image, output.width, output.height)));
        break;
      case "limit":
        await put(
          output.file,
          limit(output.transparent ? trimAlpha(useNativeAlpha ? image : keyGreen(image)) : opaque(image), output.max),
        );
        break;
      case "parts": {
        const cut = useNativeAlpha
          ? sliceNativeAlphaSheet(image, gui.layout)
          : cutSheet(keyGreen(image), gui.layout);
        missing = cut.missing;
        for (const part of cut.parts) await put(`parts/${part.name}.png`, fitSquare(part.image, output.size));
        break;
      }
      case "favicon": {
        const mark = trimAlpha(useNativeAlpha ? image : keyGreen(image));
        const site = (await readGuiStyles()).find((style) => style.id === gui.styleId) ?? null;
        for (const file of await faviconSet(
          mark,
          hexRgb(output.fill),
          gui.styleName ?? "",
          hexRgb(faviconBackground(site)),
        )) {
          if ("bytes" in file) {
            await write(join(dir, file.file), file.bytes);
            files.push({ file: file.file, width: 48, height: 48 });
          } else if ("manifest" in file) {
            await write(join(dir, file.file), Buffer.from(JSON.stringify(file.manifest, null, 2)));
            files.push({ file: file.file, width: 0, height: 0 });
          } else {
            await put(file.file, file.image);
          }
        }
        break;
      }
      case "pattern":
        await put("pattern.png", resize(seamless(opaque(image)), output.size, output.size));
        break;
    }
    const manifest = webManifest({ mode: gui.mode as WebMode, site: gui.styleName ?? "" }, files);
    await write(join(dir, "manifest.json"), Buffer.from(JSON.stringify(manifest, null, 2)));
    return {
      dir,
      mainPath,
      missing,
      files: files.map((file) => join(dir, file.file)),
      ...(output.kind === "parts" ? { parts: files.length } : {}),
    };
  }

  async function exportGui(
    input: AssetGenerateRequest,
    gui: GuiRenderMeta,
    original: Buffer,
    id: string,
    projectId: string,
  ): Promise<GuiExport> {
    const characters = gui.section === "characters";
    const roblox = gui.section === "roblox";
    const web = gui.section === "web";
    const folder = `${id}-${slugify(characters ? `${gui.character ?? ""} ${gui.label}` : gui.label, gui.mode)}`;
    const styleFolder = slugify(gui.styleName ?? "", "no-style");
    const sectionFolder = characters ? "characters" : "gui";
    const base = gui.folder ?? [sectionFolder, styleFolder];
    const dir = input.cwd
      ? join(input.cwd, "image-studio", ...base, folder)
      : join(rootDir, "generations", projectId, ...base, folder);
    const write = async (path: string, bytes: Buffer): Promise<void> => {
      if (input.cwd) {
        await bb.sdk.files.write({
          path,
          rootPath: input.cwd,
          content: bytes.toString("base64"),
          contentEncoding: "base64",
          createParents: true,
          hostId: input.hostId,
        });
      } else {
        await mkdir(join(path, ".."), { recursive: true });
        await writeFile(path, bytes);
      }
    };
    const mime = sniffImageMime(original);
    const ext = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : "webp";
    const mainName = gui.layout
      ? "sheet"
      : roblox || web
        ? "source"
        : !characters
          ? "mockup"
          : gui.mode === "model"
            ? "front"
            : "idea";
    const mainPath = join(dir, `${mainName}.${ext}`);
    await write(mainPath, original);
    if (roblox && gui.output) {
      try {
        return await exportRoblox(input, gui, gui.output as RobloxOutput, original, dir, ext, write);
      } catch (error) {
        warn(`Roblox export failed: ${formatUnknownError(error)}`);
        return { dir, mainPath, missing: [] };
      }
    }
    if (web && gui.output) {
      try {
        return await exportWeb(input, gui, gui.output as WebOutput, original, dir, ext, write);
      } catch (error) {
        warn(`Web export failed: ${formatUnknownError(error)}`);
        return { dir, mainPath, missing: [] };
      }
    }
    if (!gui.layout) return { dir, mainPath, missing: [] };
    if (characters) {
      try {
        const sub = gui.mode === "turnaround" ? "views" : "parts";
        const cut = cutOnWhite(await decodeRgba(original), gui.layout);
        for (const part of cut.parts) await write(join(dir, sub, `${part.name}.png`), await encodePng(part.image));
        const manifest = {
          project: gui.styleName,
          character: gui.character ?? null,
          mode: gui.mode,
          request: input.recordPrompt ?? null,
          sheet: `sheet.${ext}`,
          grid: { rows: gui.layout.rows, cols: gui.layout.cols },
          cleanGaps: cut.clean,
          missing: cut.missing,
          [sub]: cut.parts.map((part) => ({
            name: part.name,
            file: `${sub}/${part.name}.png`,
            element: gui.layout!.cells.find((cell) => cell.name === part.name)?.element ?? part.name,
            ...(gui.mode === "accessories" || gui.mode === "equipment"
              ? {
                  mount: mountFor(
                    gui.layout!.cells.find((cell) => cell.name === part.name)?.element ?? part.name,
                    gui.mode === "equipment",
                  ),
                }
              : {}),
            x: part.box.x0,
            y: part.box.y0,
            width: part.box.x1 - part.box.x0,
            height: part.box.y1 - part.box.y0,
          })),
        };
        await write(join(dir, "manifest.json"), Buffer.from(JSON.stringify(manifest, null, 2)));
        return { dir, mainPath, parts: cut.parts.length, missing: cut.missing };
      } catch (error) {
        warn(`character sheet cut failed: ${formatUnknownError(error)}`);
        return { dir, mainPath, missing: [] };
      }
    }
    try {
      const decoded = await decodeRgba(original);
      const useNativeAlpha = Boolean(gui.nativeRgba && hasTransparency(decoded));
      const cut = useNativeAlpha
        ? sliceNativeAlphaSheet(decoded, gui.layout)
        : cutSheet(keyGreen(decoded), gui.layout);
      for (const part of cut.parts) await write(join(dir, "parts", `${part.name}.png`), await encodePng(part.image));
      const manifest = {
        style: gui.styleName,
        mode: gui.mode,
        label: gui.label,
        request: input.recordPrompt ?? null,
        sheet: `sheet.${ext}`,
        grid: { rows: gui.layout.rows, cols: gui.layout.cols },
        named: cut.named,
        missing: cut.missing,
        parts: cut.parts.map((part) => ({
          name: part.name,
          file: `parts/${part.name}.png`,
          ...(part.cell ? { element: part.cell.element, ...(part.cell.state ? { state: part.cell.state } : {}) } : {}),
          x: part.box.x0,
          y: part.box.y0,
          width: part.image.width,
          height: part.image.height,
        })),
      };
      await write(join(dir, "manifest.json"), Buffer.from(JSON.stringify(manifest, null, 2)));
      return { dir, mainPath, parts: cut.parts.length, missing: cut.missing };
    } catch (error) {
      warn(`GUI cut failed: ${formatUnknownError(error)}`);
      return { dir, mainPath, missing: [] };
    }
  }

  async function runGui(input: {
    projectId: string | null;
    styleId?: string;
    section?: Section;
    mode: GuiMode | CharacterMode | RobloxMode | WebMode;
    prompt: string;
    states: boolean;
    images?: string[];
    equipment?: string;
    character?: string;
    body?: BodyType;
    accessories?: string;
    cwd?: string;
    hostId?: string;
    originLabel?: string;
    gameId?: string;
    variants?: number;
    frames?: number;
    aspect?: string;
  }): Promise<{
    generations: Generation[];
    errors: string[];
    style: GuiStyle | null;
    jobs: Array<GuiJob | CharacterJob | RobloxJob | WebJob>;
  }> {
    const section = input.section ?? "gui";
    const modes: readonly string[] =
      section === "gui"
        ? GUI_MODES
        : section === "roblox"
          ? ROBLOX_MODES
          : section === "web"
            ? WEB_MODES
            : CHARACTER_MODES;
    if (!modes.includes(input.mode)) throw new Error(`${SECTION_WORD[section]} modes: ${modes.join(", ")}.`);
    const origin = input.cwd ?? input.projectId ?? "unscoped";
    const style = await resolveGuiProject({
      styleId: input.styleId,
      origin,
      projectId: input.projectId,
      name: input.originLabel,
      section,
      gameId: input.gameId,
    });
    const game = await gameOf(style);
    const merged =
      section !== "roblox" && game
        ? mergeGameStyle(style, game)
        : { style: style, owners: style.refs.map(() => style.id) };
    const run = randomUUID().slice(0, 8);
    const lead = await guiRefUris(merged.style, merged.owners);
    const extra = input.images ?? [];
    const character = section === "characters" ? characterSlug(input.character ?? "", input.prompt) : undefined;
    const folder = (mode: string) =>
      game
        ? [
            "roblox",
            slugify(game.name, "game"),
            section === "roblox" ? ROBLOX_MODE_CATEGORY[mode as RobloxMode] : section,
          ]
        : section === "web"
          ? ["web", slugify(style.name, "site"), WEB_MODE_CATEGORY[mode as WebMode]]
          : undefined;
    const cwd =
      game && isHostPathAbsolute(game.origin)
        ? game.origin
        : section === "web" && isHostPathAbsolute(style.origin)
          ? style.origin
          : input.cwd;

    const jobs: Array<GuiJob | CharacterJob | RobloxJob | WebJob> =
      section === "roblox"
        ? robloxJobs(
            {
              mode: input.mode as RobloxMode,
              prompt: input.prompt,
              variants: input.variants ?? 1,
              frames: input.frames ?? 16,
              aspect: input.aspect ?? "1:1",
              refCount: lead.length,
              designCount: extra.length,
            },
            style,
          )
        : section === "web"
          ? webJobs(
              {
                mode: input.mode as WebMode,
                prompt: input.prompt,
                variants: input.variants ?? 1,
                refCount: lead.length,
                designCount: extra.length,
              },
              merged.style,
            )
          : section === "characters"
            ? characterJobs(
                input.mode as CharacterMode,
                {
                  description: input.prompt.trim(),
                  body: input.body ?? "humanoid",
                  equipment: parseEquipment(input.equipment),
                  accessories: parseEquipment(input.accessories),
                  name: character!,
                  refCount: lead.length,
                  designCount: extra.length,
                },
                merged.style,
              )
            : guiJobs(input.mode as GuiMode, input.prompt.trim(), merged.style, input.states).map((job) =>
                extra.length > 0
                  ? {
                      ...job,
                      prompt: `${job.prompt}\nImages ${lead.length + 1}–${lead.length + extra.length} are extra references from the user: use them as the request says.`,
                    }
                  : job,
              );

    // Upgrade transparent cutout modes to Nano Banana 3 native RGBA when NB3 is enabled & a key exists;
    // otherwise fall back cleanly to Muse Image + chroma key.
    const useNb3Transparent = isTransparentAssetMode(section, input.mode) && (await deps.canUseNb3Transparent());
    const baseModel =
      section === "characters"
        ? CHARACTER_MODEL
        : section === "roblox"
          ? ROBLOX_MODEL
          : section === "web"
            ? WEB_MODEL
            : GUI_MODEL;
    const chosenModel = useNb3Transparent ? MODEL_NB3 : baseModel;

    const results = await Promise.allSettled(
      jobs.map((job) =>
        deps.runGenerate({
          projectId: input.projectId,
          prompt: useNb3Transparent ? toNativeRgbaPrompt(job.prompt) : job.prompt,
          rawPrompt: true,
          recordPrompt:
            input.prompt.trim() || (input.equipment ?? "").trim() || (input.accessories ?? "").trim() || job.label,
          leadUris: lead,
          images: extra,
          model: chosenModel,
          aspectRatio: job.aspectRatio,
          ...(useNb3Transparent ? { background: "transparent" as const } : {}),
          cwd,
          hostId: input.hostId,
          gui: {
            styleId: style.id,
            styleName: style.name,
            section,
            mode: input.mode,
            label: job.label,
            run,
            layout: job.layout,
            ...(character ? { character } : {}),
            ...(folder(input.mode) ? { folder: folder(input.mode) } : {}),
            ...("output" in job ? { output: job.output } : {}),
            ...(useNb3Transparent ? { nativeRgba: true } : {}),
          },
        }),
      ),
    );
    const generations: Generation[] = [];
    const errors: string[] = [];
    results.forEach((result, index) => {
      if (result.status === "fulfilled") generations.push(result.value);
      else if (deps.isSavedAfterReload(result.reason)) generations.push(result.reason.record);
      else errors.push(`${jobs[index]!.label}: ${formatUnknownError(result.reason)}`);
    });
    await withGuiStyle(style.id, () => undefined).catch(() => undefined);
    return { generations, errors, style, jobs };
  }

  function guiSummary(run: { generations: Generation[]; errors: string[]; style?: GuiStyle | null }): string {
    const sub = (record: Generation) => (record.guiMode === "turnaround" ? "views" : "parts");
    return [
      ...(run.style ? [`${SECTION_WORD[run.style.section]} project: ${run.style.name} (${run.style.id})`] : []),
      ...run.generations.map((record) =>
        [
          `${record.guiLabel}${record.guiCharacter ? ` (${record.guiCharacter})` : ""}: ${record.projectPath ?? record.filename}`,
          record.guiParts !== undefined
            ? `  ${record.guiParts} ${sub(record)} in ${record.guiDir}/${sub(record)} (manifest.json beside them)`
            : null,
          record.guiFiles?.length && record.guiParts === undefined
            ? `  ${record.guiFiles.join("\n  ")}\n  (manifest.json beside them says where each file goes)`
            : null,
          record.guiMissing?.length ? `  not found on the sheet: ${record.guiMissing.join(", ")}` : null,
        ]
          .filter(Boolean)
          .join("\n"),
      ),
      ...run.errors.map((error) => `failed: ${error}`),
    ].join("\n");
  }

  function saveGuiStyle(input: {
    id?: string;
    projectId: string | null;
    origin?: string;
    section: Section;
    name: string;
    theme: string;
    tags: string[];
    palette: GuiStyle["palette"];
    notes: string;
    fbxScale?: number;
  }): Promise<GuiStyle> {
    return withGuiStyles((styles) => {
      const now = new Date().toISOString();
      const fields = {
        name: input.name,
        theme: input.theme.trim(),
        tags: input.tags.map((tag) => tag.trim()).filter(Boolean),
        palette: input.palette,
        notes: input.notes.trim(),
      };
      if (input.id) {
        const existing = styles.find((item) => item.id === input.id);
        if (!existing) throw new Error("GUI style not found");
        Object.assign(existing, fields, { updatedAt: now });
        if (input.fbxScale !== undefined) existing.fbxScale = input.fbxScale;
        return existing;
      }
      const created: GuiStyle = {
        id: randomUUID().slice(0, 8),
        projectId: input.projectId ?? "unscoped",
        origin: input.origin ?? "",
        section: input.section,
        gameId: "",
        ...fields,
        fbxScale: input.fbxScale ?? 0.01,
        refs: [],
        createdAt: now,
        updatedAt: now,
      };
      styles.push(created);
      return created;
    });
  }

  function deleteGuiStyle(id: string): Promise<{ removed: boolean }> {
    return withGuiStyles(async (styles) => {
      const index = styles.findIndex((item) => item.id === id);
      if (index === -1) return { removed: false };
      styles.splice(index, 1);
      for (const style of styles) if (style.gameId === id) style.gameId = "";
      await rm(guiDir(id), { recursive: true, force: true });
      await bb.storage.kv.set(GUI_GEN_PREFIX + id, []);
      return { removed: true };
    });
  }

  async function addGuiRef(input: {
    styleId: string;
    role: "concept" | "art";
    generationId?: string;
    filename?: string;
    base64?: string;
  }): Promise<GuiStyle> {
    if (input.generationId) {
      const item = (await deps.readStudioGallery(null)).find((entry) => entry.id === input.generationId);
      if (!item) throw new Error("Generation not found");
      let bytes: Buffer;
      try {
        if (!item.guiMode || !item.projectPath) throw new Error("no full-size copy");
        const source = await deps.projectSource(item.projectId);
        const file = await bb.sdk.files.read({ path: item.projectPath, hostId: source.hostId });
        bytes = Buffer.from(file.content, file.contentEncoding === "base64" ? "base64" : "utf8");
      } catch {
        bytes = await readFile(deps.generationPath(item.projectId, item.filename));
      }
      return addGuiRefFile(input.styleId, input.role, bytes, item.guiLabel ?? item.id);
    }
    if (!input.base64) throw new Error("Pass a gallery picture or a file.");
    return addGuiRefFile(
      input.styleId,
      input.role,
      Buffer.from(input.base64, "base64"),
      (input.filename ?? "upload").replace(/\.[a-z0-9]+$/i, ""),
    );
  }

  function removeGuiRef(styleId: string, refId: string): Promise<GuiStyle> {
    return withGuiStyle(styleId, async (style) => {
      const ref = style.refs.find((item) => item.id === refId);
      if (!ref) return;
      style.refs = style.refs.filter((item) => item.id !== refId);
      await unlink(join(guiDir(styleId), ref.filename)).catch(() => undefined);
      await unlink(join(guiDir(styleId), `${ref.filename}.thumb.webp`)).catch(() => undefined);
    });
  }

  async function guiRefPreview(styleId: string, refId: string): Promise<{ mimeType: string; base64: string }> {
    const style = (await readGuiStyles()).find((item) => item.id === styleId);
    const ref = style?.refs.find((item) => item.id === refId);
    if (!style || !ref) throw new Error("Reference not found");
    const thumb = await deps.cachedThumb(
      join(guiDir(styleId), `${ref.filename}.thumb.webp`),
      join(guiDir(styleId), ref.filename),
    );
    return { mimeType: sniffImageMime(thumb), base64: thumb.toString("base64") };
  }

  async function gameGenerations(gameId: string): Promise<Generation[]> {
    const linked = (await readGuiStyles()).filter((style) => style.id === gameId || style.gameId === gameId);
    const lists = await Promise.all(linked.map((style) => readGuiGenerations(style.id)));
    return lists.flat().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  return {
    readGuiStyles,
    withGuiStyles,
    withGuiStyle,
    guiDir,
    readGuiGenerations,
    addGuiGeneration,
    addGuiRefFile,
    guiRefUris,
    resolveGuiProject,
    gameOf,
    guiJobs,
    exportGui,
    exportRoblox,
    exportWeb,
    runGui,
    guiSummary,
    saveGuiStyle,
    deleteGuiStyle,
    addGuiRef,
    removeGuiRef,
    guiRefPreview,
    gameGenerations,
  };
}
