import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";

import {
  EXACT_SIZE_MAX,
  EXACT_SIZE_MIN,
  STUDIO_MODES,
  alphaBounds,
  buildChatLayersPrompt,
  buildChatLayersSpec,
  buildPbrAlbedoPrompt,
  buildPbrDecalSpec,
  buildPbrDepthPrompt,
  buildPbrNormalPrompt,
  buildPbrRoughnessPrompt,
  buildSpriteAtlas,
  buildSpriteStackPrompt,
  buildSpriteStackSpec,
  buildSprites2dPrompt,
  buildSprites2dSpec,
  chatLayersInputSchema,
  exactSizeSchema,
  extractAlphaMask,
  parseExactSize,
  pbrDecalsInputSchema,
  sliceAlphaComponents,
  sliceQuadrants2x2,
  spriteAtlasSchema,
  spriteStackInputSchema,
  sprites2dInputSchema,
  studioModeSchema,
  thinkingLevelSchema,
  toApiThinkingLevel,
  validateUpscaleRequest,
  type Rgba,
} from "../src/modules/studio/index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..");

function createBlankRgba(width: number, height: number): Rgba {
  return { data: new Uint8Array(width * height * 4), width, height };
}

function fillRect(
  img: Rgba,
  x0: number,
  y0: number,
  w: number,
  h: number,
  rgba: readonly [number, number, number, number],
): void {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const i = (y * img.width + x) * 4;
      img.data[i] = rgba[0];
      img.data[i + 1] = rgba[1];
      img.data[i + 2] = rgba[2];
      img.data[i + 3] = rgba[3];
    }
  }
}

function getPixel(img: Rgba, x: number, y: number): [number, number, number, number] {
  const i = (y * img.width + x) * 4;
  return [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!, img.data[i + 3]!];
}

describe("studio schemas & validators", () => {
  test("studioModeSchema accepts all 4 v2 modes and rejects unknown modes", () => {
    assert.deepEqual([...STUDIO_MODES], ["chat-layers", "sprites-2d", "sprite-stack", "pbr-decals"]);
    for (const mode of STUDIO_MODES) {
      assert.equal(studioModeSchema.parse(mode), mode);
    }
    assert.throws(() => studioModeSchema.parse("legacy"));
  });

  test("thinkingLevelSchema accepts minimal/medium/high and rejects low", () => {
    assert.equal(toApiThinkingLevel(thinkingLevelSchema.parse("minimal")), "MINIMAL");
    assert.equal(toApiThinkingLevel(thinkingLevelSchema.parse("medium")), "MEDIUM");
    assert.equal(toApiThinkingLevel(thinkingLevelSchema.parse("high")), "HIGH");
    assert.throws(() => thinkingLevelSchema.parse("low"));
    assert.throws(() => thinkingLevelSchema.parse("LOW"));
  });

  test("exactSizeSchema validates WIDTHxHEIGHT within 128..8192", () => {
    assert.equal(exactSizeSchema.parse(`${EXACT_SIZE_MIN}x${EXACT_SIZE_MIN}`), "128x128");
    assert.equal(exactSizeSchema.parse("2048x256"), "2048x256");
    assert.equal(exactSizeSchema.parse(`${EXACT_SIZE_MAX}x${EXACT_SIZE_MAX}`), "8192x8192");
    assert.deepEqual(parseExactSize("1200x630"), { width: 1200, height: 630 });

    assert.equal(parseExactSize("127x512"), null);
    assert.equal(parseExactSize("512x8193"), null);
    assert.equal(parseExactSize("1024X1024"), null);
    assert.equal(parseExactSize("2K"), null);

    assert.throws(() => exactSizeSchema.parse("64x64"));
    assert.throws(() => exactSizeSchema.parse("9000x512"));
    assert.throws(() => exactSizeSchema.parse("512"));
  });

  test("chatLayersInputSchema validates layerSplit count/layers bounds", () => {
    const valid = chatLayersInputSchema.parse({
      prompt: "Forest clearing at dusk",
      transparent: true,
      thinkingLevel: "high",
      exactSize: "1920x1080",
      layerSplit: {
        count: 3,
        layers: ["Distant pine mountains", "Stone bridge midground", "Fox hero foreground"],
      },
      svgLayering: false,
      hardMask: false,
      circleExtract: false,
    });
    assert.equal(valid.layerSplit?.count, 3);

    // Mismatched count vs layers length
    assert.throws(() =>
      chatLayersInputSchema.parse({
        prompt: "Scene",
        layerSplit: { count: 4, layers: ["bg", "mid", "fg"] },
      }),
    );

    // Out-of-range layer count (<3 or >6)
    assert.throws(() =>
      chatLayersInputSchema.parse({
        prompt: "Scene",
        layerSplit: { count: 2, layers: ["bg", "fg"] },
      }),
    );
    assert.throws(() =>
      chatLayersInputSchema.parse({
        prompt: "Scene",
        layerSplit: { count: 7, layers: ["1", "2", "3", "4", "5", "6", "7"] },
      }),
    );
  });

  test("sprites2dInputSchema validates viewpoints, frames 2..16, and layouts", () => {
    const parsed = sprites2dInputSchema.parse({
      prompt: "orange fox adventurer with green scarf",
      viewpoint: "platformer",
      action: "walk",
      frames: 4,
      layout: "row",
      exactSize: "2048x256",
    });
    assert.equal(parsed.frames, 4);
    assert.equal(parsed.fps, 8);

    assert.throws(() =>
      sprites2dInputSchema.parse({
        prompt: "fox",
        viewpoint: "platformer",
        action: "walk",
        frames: 1,
        layout: "row",
      }),
    );
    assert.throws(() =>
      sprites2dInputSchema.parse({
        prompt: "fox",
        viewpoint: "platformer",
        action: "walk",
        frames: 17,
        layout: "grid",
      }),
    );
  });

  test("spriteStackInputSchema validates sliceCount 8..64", () => {
    const ok = spriteStackInputSchema.parse({
      objectPrompt: "wooden treasure chest with iron bands",
      pixelStyle: "16-bit cozy RPG",
      sliceCount: 24,
    });
    assert.equal(ok.sliceCount, 24);
    assert.throws(() => spriteStackInputSchema.parse({ objectPrompt: "chest", sliceCount: 7 }));
    assert.throws(() => spriteStackInputSchema.parse({ objectPrompt: "chest", sliceCount: 65 }));
  });

  test("pbrDecalsInputSchema defaults to all 3 Wave 2 maps", () => {
    const ok = pbrDecalsInputSchema.parse({ prompt: "carved mossy stone rune slab" });
    assert.deepEqual(ok.maps, ["normal", "depth", "roughness"]);
    assert.equal(ok.thinkingLevel, "high");
  });
});

describe("studio prompt & spec builders", () => {
  test("buildChatLayersPrompt handles transparent, layerSplit, svgLayering, hardMask, circleExtract", () => {
    const splitPrompt = buildChatLayersPrompt({
      prompt: "Alpine valley",
      transparent: true,
      thinkingLevel: "high",
      layerSplit: {
        count: 3,
        layers: ["Snowy mountain sky", "Pine forest ridge", "Wooden sign foreground"],
      },
    });
    assert.match(splitPrompt, /Decompose the scene into 3 aligned, full-canvas independent layers:/);
    assert.match(splitPrompt, /1\) Snowy mountain sky \(reconstruct hidden areas/);
    assert.match(splitPrompt, /2\) Pine forest ridge on a fully transparent RGBA background\./);
    assert.match(splitPrompt, /exact 1:1 pixel alignment across all layers/);

    const svgSpec = buildChatLayersSpec({
      prompt: 'Geometric mountain badge with text "STUDIO"',
      transparent: true,
      thinkingLevel: "high",
      svgLayering: true,
    });
    assert.equal(svgSpec.task, "SVG_LAYERING");
    assert.equal(svgSpec.outputFormat, "svg");
    assert.match(svgSpec.prompt, /clean flat vector geometry/i);

    const maskSpec = buildChatLayersSpec({
      prompt: "Replace center gem with glowing blue crystal",
      transparent: true,
      thinkingLevel: "medium",
      hardMask: true,
      keepClause: "keep outer stone ring identical",
    });
    assert.equal(maskSpec.referenceMode, "hard-mask");
    assert.match(maskSpec.prompt, /white MASK region/);
    assert.match(maskSpec.prompt, /Constraints: keep outer stone ring identical/);

    const circleSpec = buildChatLayersSpec({
      prompt: "Extract the circled coffee mug",
      transparent: false,
      thinkingLevel: "medium",
      circleExtract: true,
    });
    assert.equal(circleSpec.referenceMode, "circle-extract");
    assert.equal(circleSpec.transparent, true);
    assert.match(circleSpec.prompt, /circled object/);
  });

  test("buildSprites2dPrompt & spec cover row and grid layouts", () => {
    const rowSpec = buildSprites2dSpec({
      prompt: "knight in silver armor",
      viewpoint: "platformer",
      action: "run",
      frames: 6,
      layout: "row",
      style: "crisp 16-bit pixel art",
      exactSize: "2048x256",
    });
    assert.equal(rowSpec.aspectRatio, "16:9");
    assert.equal(rowSpec.transparent, true);
    assert.match(rowSpec.prompt, /side-view platformer/);
    assert.match(rowSpec.prompt, /one single horizontal row of 6 evenly spaced frames/);
    assert.match(rowSpec.prompt, /Fully transparent RGBA background/);
    assert.match(rowSpec.prompt, /no grid lines, no text, no ground floor/);

    const gridPrompt = buildSprites2dPrompt({
      prompt: "slime monster",
      viewpoint: "isometric",
      action: "idle",
      frames: 9,
      layout: "grid",
    });
    assert.match(gridPrompt, /3x3 grid of 9 evenly spaced frames/);
    assert.match(gridPrompt, /isometric/);
  });

  test("buildSpriteStackPrompt matches verified 2x2 ortho turnaround spec", () => {
    const spec = buildSpriteStackSpec({
      objectPrompt: "red retro pickup truck",
      pixelStyle: "clean voxel-friendly pixel art",
      sliceCount: 32,
    });
    assert.equal(spec.aspectRatio, "1:1");
    assert.equal(spec.transparent, true);
    assert.equal(spec.sliceCount, 32);
    assert.match(spec.prompt, /TOP-DOWN orthographic view/);
    assert.match(spec.prompt, /FRONT orthographic view/);
    assert.match(spec.prompt, /RIGHT SIDE orthographic view/);
    assert.match(spec.prompt, /BACK orthographic view/);
    assert.match(spec.prompt, /zero perspective distortion/);
    assert.match(spec.prompt, /wide empty transparent gaps/);
    assert.match(spec.prompt, /no text labels, no divider lines/);
  });

  test("PBR Decal Wave 1 & Wave 2 prompts preserve empirically verified 0.999 IoU wording", () => {
    const albedo = buildPbrAlbedoPrompt("cracked ancient stone rune");
    assert.match(albedo, /Isolated top-down orthographic game decal of cracked ancient stone rune/);
    assert.match(albedo, /Flat diffuse albedo lighting/);
    assert.match(albedo, /Fully transparent RGBA background, no floor plane/);

    const normal = buildPbrNormalPrompt();
    assert.match(normal, /OpenGL tangent-space RGB surface normal map/);
    assert.match(normal, /#8080FF/);
    assert.match(normal, /Y\+ up in green/);
    assert.match(normal, /exact 1:1 pixel silhouette/);

    const depth = buildPbrDepthPrompt();
    assert.match(depth, /grayscale height\/depth map/);
    assert.match(depth, /#000000/);
    assert.match(depth, /#FFFFFF/);

    const roughness = buildPbrRoughnessPrompt();
    assert.match(roughness, /grayscale PBR roughness map/);
    assert.match(roughness, /#303030/);
    assert.match(roughness, /#F0F0F0/);

    const spec = buildPbrDecalSpec({ prompt: "weathered bronze manhole cover" });
    assert.equal(spec.wave1.transparent, true);
    assert.equal(spec.freeMaskFromAlpha, true);
    assert.ok(spec.wave2.normal);
    assert.ok(spec.wave2.depth);
    assert.ok(spec.wave2.roughness);
  });
});

describe("validateUpscaleRequest", () => {
  test("blocks AI upscale on pixel art and recommends integer nearest-neighbor scaling", () => {
    const res = validateUpscaleRequest({ target: "4K", isPixelArt: true });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.code, "PIXEL_ART_BLOCKED");
      assert.match(res.message, /pixel art/i);
      assert.match(res.recommendation, /nearest-neighbor/i);
    }
  });

  test("routes 2K/4K/8K upscale to kie nano-banana-3-upscale with proper timeouts", () => {
    const r2k = validateUpscaleRequest({ target: "2K" });
    assert.equal(r2k.ok, true);
    if (r2k.ok) {
      assert.equal(r2k.provider, "kie");
      assert.equal(r2k.model, "nano-banana-3-upscale");
      assert.equal(r2k.timeoutMs, 150_000);
    }

    const r8k = validateUpscaleRequest({ target: "8K", isPixelArt: false });
    assert.equal(r8k.ok, true);
    if (r8k.ok) {
      assert.equal(r8k.provider, "kie");
      assert.equal(r8k.model, "nano-banana-3-upscale");
      assert.equal(r8k.timeoutMs, 300_000);
    }

    const bad = validateUpscaleRequest({ target: "16K" });
    assert.equal(bad.ok, false);
  });
});

describe("pure RGBA alpha-slice utilities", () => {
  test("sliceAlphaComponents detects components, ignores noise, and sorts in reading order", () => {
    const sheet = createBlankRgba(120, 100);

    // Row 1: two elements with slightly staggered Y (within Y-band tolerance)
    fillRect(sheet, 10, 12, 20, 20, [255, 0, 0, 255]); // TL: area 400
    fillRect(sheet, 70, 8, 22, 24, [0, 255, 0, 255]); // TR (higher top y=8, still Row 1!): area 528

    // Row 2: two elements
    fillRect(sheet, 14, 62, 18, 20, [0, 0, 255, 255]); // BL: area 360
    fillRect(sheet, 72, 60, 24, 22, [255, 255, 0, 255]); // BR: area 528

    // Tiny noise speck (2x2 = 4 pixels < minPixels=16) and low-alpha smudge (alpha=5 <= threshold=8)
    fillRect(sheet, 50, 50, 2, 2, [255, 255, 255, 255]);
    fillRect(sheet, 40, 40, 10, 10, [100, 100, 100, 5]);

    const comps = sliceAlphaComponents(sheet, { threshold: 8, minPixels: 16 });
    assert.equal(comps.length, 4);

    // Reading order: TL -> TR -> BL -> BR
    assert.deepEqual(
      comps.map((c) => ({ x: c.x, y: c.y, width: c.width, height: c.height, area: c.area })),
      [
        { x: 10, y: 12, width: 20, height: 20, area: 400 },
        { x: 70, y: 8, width: 22, height: 24, area: 528 },
        { x: 14, y: 62, width: 18, height: 20, area: 360 },
        { x: 72, y: 60, width: 24, height: 22, area: 528 },
      ],
    );

    // Verify cropped RGBA buffer contents match source colors
    assert.deepEqual(getPixel(comps[0]!.image, 0, 0), [255, 0, 0, 255]);
    assert.deepEqual(getPixel(comps[1]!.image, 0, 0), [0, 255, 0, 255]);
    assert.deepEqual(getPixel(comps[2]!.image, 0, 0), [0, 0, 255, 255]);
    assert.deepEqual(getPixel(comps[3]!.image, 0, 0), [255, 255, 0, 255]);
  });

  test("sliceQuadrants2x2 splits 2x2 ortho sheet into trimmed top/front/side/back views", () => {
    const sheet = createBlankRgba(100, 100);
    // Quadrant midpoints: x=50, y=50
    fillRect(sheet, 10, 12, 20, 18, [200, 10, 10, 255]); // TOP
    fillRect(sheet, 60, 15, 25, 20, [10, 200, 10, 255]); // FRONT
    fillRect(sheet, 15, 65, 16, 22, [10, 10, 200, 255]); // SIDE
    fillRect(sheet, 58, 62, 24, 24, [200, 200, 10, 255]); // BACK

    const quads = sliceQuadrants2x2(sheet);
    assert.equal(quads.top.width, 20);
    assert.equal(quads.top.height, 18);
    assert.deepEqual(quads.top.box, { x: 10, y: 12, width: 20, height: 18, area: 360 });
    assert.deepEqual(getPixel(quads.top, 0, 0), [200, 10, 10, 255]);

    assert.deepEqual(quads.front.box, { x: 60, y: 15, width: 25, height: 20, area: 500 });
    assert.deepEqual(quads.side.box, { x: 15, y: 65, width: 16, height: 22, area: 352 });
    assert.deepEqual(quads.back.box, { x: 58, y: 62, width: 24, height: 24, area: 576 });

    // Empty quadrant throws clear error
    const missingBack = createBlankRgba(100, 100);
    fillRect(missingBack, 10, 10, 10, 10, [255, 0, 0, 255]);
    fillRect(missingBack, 60, 10, 10, 10, [0, 255, 0, 255]);
    fillRect(missingBack, 10, 60, 10, 10, [0, 0, 255, 255]);
    assert.throws(() => sliceQuadrants2x2(missingBack), /Quadrant "back" is empty/);
  });

  test("buildSpriteAtlas produces a Phaser/Godot/PixiJS-valid SpriteAtlas", () => {
    const strip = createBlankRgba(256, 64);
    fillRect(strip, 8, 10, 40, 48, [255, 100, 50, 255]);
    fillRect(strip, 72, 12, 42, 46, [255, 110, 50, 255]);
    fillRect(strip, 136, 9, 40, 49, [255, 120, 50, 255]);
    fillRect(strip, 200, 11, 41, 47, [255, 130, 50, 255]);

    const comps = sliceAlphaComponents(strip);
    assert.equal(comps.length, 4);

    const atlas = buildSpriteAtlas(comps, "fox-walk.png", { width: strip.width, height: strip.height }, 12, {
      animationName: "walk",
      framePrefix: "fox_walk",
    });

    const validated = spriteAtlasSchema.parse(atlas);
    assert.equal(validated.meta.image, "fox-walk.png");
    assert.equal(validated.meta.format, "RGBA8888");
    assert.equal(validated.meta.fps, 12);
    assert.deepEqual(validated.meta.size, { w: 256, h: 64 });
    assert.deepEqual(validated.animations?.walk, ["fox_walk_00", "fox_walk_01", "fox_walk_02", "fox_walk_03"]);
    assert.deepEqual(validated.frames.fox_walk_00?.frame, { x: 8, y: 10, w: 40, h: 48 });
    assert.deepEqual(validated.frames.fox_walk_03?.frame, { x: 200, y: 11, w: 41, h: 47 });
  });

  test("extractAlphaMask converts native alpha to opaque grayscale mask and supports binary mode", () => {
    const img = createBlankRgba(4, 2);
    fillRect(img, 0, 0, 1, 1, [200, 50, 20, 0]);
    fillRect(img, 1, 0, 1, 1, [200, 50, 20, 128]);
    fillRect(img, 2, 0, 1, 1, [200, 50, 20, 255]);
    fillRect(img, 3, 0, 1, 1, [10, 20, 30, 10]);

    const soft = extractAlphaMask(img);
    assert.deepEqual(getPixel(soft, 0, 0), [0, 0, 0, 255]);
    assert.deepEqual(getPixel(soft, 1, 0), [128, 128, 128, 255]);
    assert.deepEqual(getPixel(soft, 2, 0), [255, 255, 255, 255]);
    assert.deepEqual(getPixel(soft, 3, 0), [10, 10, 10, 255]);

    const hard = extractAlphaMask(img, { binaryThreshold: 64 });
    assert.deepEqual(getPixel(hard, 0, 0), [0, 0, 0, 255]);
    assert.deepEqual(getPixel(hard, 1, 0), [255, 255, 255, 255]);
    assert.deepEqual(getPixel(hard, 2, 0), [255, 255, 255, 255]);
    assert.deepEqual(getPixel(hard, 3, 0), [0, 0, 0, 255]);

    assert.equal(alphaBounds(createBlankRgba(8, 8)), null);
  });
});

describe("architecture boundary & python CLI scripts", () => {
  test("studio models contain zero node:*, fetch, or BB SDK runtime imports", () => {
    const files = [
      resolve(REPO_ROOT, "src/modules/studio/models/studio.ts"),
      resolve(REPO_ROOT, "src/modules/studio/models/alpha-slice.ts"),
    ];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      assert.doesNotMatch(src, /from\s+["']node:/);
      assert.doesNotMatch(src, /from\s+["']@get-bb\/plugin-sdk/);
      assert.doesNotMatch(src, /\bfetch\s*\(/);
      assert.doesNotMatch(src, /\bconsole\./);
    }
  });

  const findPython3 = (): string | null => {
    for (const bin of process.platform === "win32" ? ["python", "python3"] : ["python3", "python"]) {
      try {
        const ver = execFileSync(bin, ["--version"], { encoding: "utf8", stdio: "pipe" });
        if (/Python 3\./i.test(ver)) return bin;
      } catch {
        // try next binary
      }
    }
    return null;
  };

  test("python scripts compile cleanly with python3 -m py_compile", (t) => {
    const py = findPython3();
    if (!py) {
      t.skip("Python 3 not installed on this host");
      return;
    }
    const cacheDir = mkdtempSync(join(tmpdir(), "image-studio-pycache-"));
    try {
      execFileSync(
        py,
        [
          "-m",
          "py_compile",
          resolve(REPO_ROOT, "scripts/sprite_stack.py"),
          resolve(REPO_ROOT, "scripts/parallax_video.py"),
        ],
        {
          stdio: "pipe",
          env: { ...process.env, PYTHONPYCACHEPREFIX: cacheDir },
        },
      );
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  test("python scripts print help cleanly", (t) => {
    const py = findPython3();
    if (!py) {
      t.skip("Python 3 not installed on this host");
      return;
    }
    const stackHelp = execFileSync(py, [resolve(REPO_ROOT, "scripts/sprite_stack.py"), "--help"], {
      encoding: "utf8",
    });
    assert.match(stackHelp, /--slices/);
    assert.match(stackHelp, /--size/);

    const parallaxHelp = execFileSync(py, [resolve(REPO_ROOT, "scripts/parallax_video.py"), "--help"], {
      encoding: "utf8",
    });
    assert.match(parallaxHelp, /--layers/);
    assert.match(parallaxHelp, /--out/);
    assert.match(parallaxHelp, /--duration/);
    assert.match(parallaxHelp, /--fps/);
  });
});
