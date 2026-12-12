import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { defaultPythonBinary, hostContract } from "../host.ts";
import {
  PARALLAX_VIDEO_SCRIPT,
  SPRITE_STACK_SCRIPT,
  TEXTURE_UV_SCRIPT,
} from "../src/blender-scripts.ts";
import {
  MODEL_MODES,
  MODEL_MULTIVIEW_PRESET,
  MODEL_MUSE,
  MODEL_NB3,
  buildMultiviewPreset,
  buildTextureUvPrompt,
  buildUvNormalPrompt,
  buildUvRoughnessPrompt,
  parseModelGenerateCli,
} from "../src/model.ts";

const TEXTURE_UV_PATH = fileURLToPath(new URL("../blender/texture_uv.py", import.meta.url));
const SPRITE_STACK_PATH = fileURLToPath(new URL("../scripts/sprite_stack.py", import.meta.url));
const PARALLAX_VIDEO_PATH = fileURLToPath(new URL("../scripts/parallax_video.py", import.meta.url));
const HOST_TS_PATH = fileURLToPath(new URL("../host.ts", import.meta.url));

function findPython3(): string | null {
  for (const bin of process.platform === "win32" ? ["python", "python3"] : ["python3", "python"]) {
    try {
      const ver = execFileSync(bin, ["--version"], { encoding: "utf8", stdio: "pipe" });
      if (/Python 3\./i.test(ver)) return bin;
    } catch {
      // try next binary
    }
  }
  return null;
}

const normLf = (s: string) => s.replace(/\r\n/g, "\n");

test("blender/texture_uv.py compiles cleanly with python3 -m py_compile", (t) => {
  const py = findPython3();
  if (!py) {
    t.skip("Python 3 not installed on this host");
    return;
  }
  const pycacheDir = mkdtempSync(join(tmpdir(), "image-studio-pycompile-"));
  try {
    execFileSync(py, ["-m", "py_compile", TEXTURE_UV_PATH], {
      env: { ...process.env, PYTHONPYCACHEPREFIX: pycacheDir },
      stdio: "pipe",
    });
  } finally {
    rmSync(pycacheDir, { recursive: true, force: true });
  }
});

test("src/blender-scripts.ts TEXTURE_UV_SCRIPT is synced byte-for-byte with blender/texture_uv.py", () => {
  const disk = normLf(readFileSync(TEXTURE_UV_PATH, "utf8"));
  assert.equal(normLf(TEXTURE_UV_SCRIPT), disk);
  assert.match(disk, /--normal/);
  assert.match(disk, /--roughness/);
  assert.match(disk, /ShaderNodeNormalMap/);
  assert.match(disk, /Non-Color/);
  assert.match(disk, /\.pack\(\)/);
  assert.match(disk, /os\.path\.dirname\(os\.path\.normpath\(out\)\)/);
  assert.doesNotMatch(disk, /out\.rstrip\("\/"\)/);
});

test("src/blender-scripts.ts SPRITE_STACK_SCRIPT and PARALLAX_VIDEO_SCRIPT match disk byte-for-byte", () => {
  assert.equal(normLf(SPRITE_STACK_SCRIPT), normLf(readFileSync(SPRITE_STACK_PATH, "utf8")));
  assert.equal(normLf(PARALLAX_VIDEO_SCRIPT), normLf(readFileSync(PARALLAX_VIDEO_PATH, "utf8")));
});

test("scripts/parallax_video.py compiles cleanly, honors FFMPEG_BIN, and reads PNG/JPEG/WebP dimensions", (t) => {
  const py = findPython3();
  if (!py) {
    t.skip("Python 3 not installed on this host");
    return;
  }
  const pycacheDir = mkdtempSync(join(tmpdir(), "image-studio-pycompile-parallax-"));
  try {
    execFileSync(py, ["-m", "py_compile", PARALLAX_VIDEO_PATH], {
      env: { ...process.env, PYTHONPYCACHEPREFIX: pycacheDir },
      stdio: "pipe",
    });
  } finally {
    rmSync(pycacheDir, { recursive: true, force: true });
  }

  const pyCheck = [
    "import importlib.util, json, os, struct, sys, tempfile",
    "from pathlib import Path",
    "spec = importlib.util.spec_from_file_location('parallax_video', sys.argv[1])",
    "mod = importlib.util.module_from_spec(spec)",
    "spec.loader.exec_module(mod)",
    "with tempfile.TemporaryDirectory() as td:",
    "  root = Path(td)",
    "  fake_ffmpeg = root / 'my-custom-ffmpeg'",
    "  fake_ffmpeg.write_text('#!/bin/sh\\nexit 0\\n', encoding='utf-8')",
    "  os.chmod(fake_ffmpeg, 0o755)",
    "  os.environ['FFMPEG_BIN'] = str(fake_ffmpeg)",
    "  resolved_ffmpeg = mod.resolve_ffmpeg_bin()",
    "  # Minimal PNG (320x180)",
    "  png = root / 'a.png'",
    "  png.write_bytes(b'\\x89PNG\\r\\n\\x1a\\n' + struct.pack('>I4sII', 13, b'IHDR', 320, 180) + b'\\x08\\x06\\x00\\x00\\x00')",
    "  # Minimal baseline JPEG SOF0 (640x480) with preceding APP0 segment",
    "  jpg0 = root / 'b.jpg'",
    "  app0 = b'\\xff\\xe0' + struct.pack('>H', 6) + b'JFIF'",
    "  sof0 = b'\\xff\\xc0' + struct.pack('>HBHHB', 11, 8, 480, 640, 3) + b'\\x00' * 3",
    "  jpg0.write_bytes(b'\\xff\\xd8' + app0 + sof0 + b'\\xff\\xd9')",
    "  # Minimal progressive JPEG SOF2 (1280x720)",
    "  jpg2 = root / 'c.jpg'",
    "  sof2 = b'\\xff\\xc2' + struct.pack('>HBHHB', 11, 8, 720, 1280, 3) + b'\\x00' * 3",
    "  jpg2.write_bytes(b'\\xff\\xd8' + sof2 + b'\\xff\\xd9')",
    "  # Minimal WebP VP8 (800x600)",
    "  vp8 = root / 'd.webp'",
    "  vp8.write_bytes(b'RIFF' + struct.pack('<I', 22) + b'WEBP' + b'VP8 ' + struct.pack('<I', 10) + b'\\x00\\x00\\x00\\x9d\\x01\\x2a' + struct.pack('<HH', 800, 600))",
    "  # Minimal WebP VP8L (512x256)",
    "  vp8l = root / 'e.webp'",
    "  bits = (512 - 1) | ((256 - 1) << 14)",
    "  vp8l.write_bytes(b'RIFF' + struct.pack('<I', 17) + b'WEBP' + b'VP8L' + struct.pack('<I', 5) + b'\\x2f' + struct.pack('<I', bits))",
    "  # Minimal WebP VP8X (1920x1080)",
    "  vp8x = root / 'f.webp'",
    "  vp8x.write_bytes(b'RIFF' + struct.pack('<I', 22) + b'WEBP' + b'VP8X' + struct.pack('<I', 10) + b'\\x00\\x00\\x00\\x00' + (1920 - 1).to_bytes(3, 'little') + (1080 - 1).to_bytes(3, 'little'))",
    "  print(json.dumps({",
    "    'ffmpeg_matches': resolved_ffmpeg == str(fake_ffmpeg),",
    "    'png': list(mod.read_image_size(png)),",
    "    'jpg0': list(mod.read_image_size(jpg0)),",
    "    'jpg2': list(mod.read_image_size(jpg2)),",
    "    'vp8': list(mod.read_image_size(vp8)),",
    "    'vp8l': list(mod.read_image_size(vp8l)),",
    "    'vp8x': list(mod.read_image_size(vp8x)),",
    "  }))",
  ].join("\n");
  const out = execFileSync(py, ["-c", pyCheck, PARALLAX_VIDEO_PATH], { encoding: "utf8" });
  const parsed = JSON.parse(out) as Record<string, unknown>;
  assert.equal(parsed.ffmpeg_matches, true);
  assert.deepEqual(parsed.png, [320, 180]);
  assert.deepEqual(parsed.jpg0, [640, 480]);
  assert.deepEqual(parsed.jpg2, [1280, 720]);
  assert.deepEqual(parsed.vp8, [800, 600]);
  assert.deepEqual(parsed.vp8l, [512, 256]);
  assert.deepEqual(parsed.vp8x, [1920, 1080]);
});

test("host.ts avoids stdout pipe deadlock, uses Windows python fallback, and stages embedded Python scripts", () => {
  assert.equal(defaultPythonBinary("win32"), "python");
  assert.equal(defaultPythonBinary("darwin"), "python3");
  assert.equal(defaultPythonBinary("linux"), "python3");

  const hostSrc = readFileSync(HOST_TS_PATH, "utf8");
  assert.doesNotMatch(hostSrc, /stdio:\s*\[\s*"ignore"\s*,\s*"pipe"\s*,\s*"pipe"\s*\]/);
  const ignoreStdoutMatches = hostSrc.match(/stdio:\s*\[\s*"ignore"\s*,\s*"ignore"\s*,\s*"pipe"\s*\]/g) ?? [];
  assert.ok(ignoreStdoutMatches.length >= 3, "checkBinary, runPythonScript, and runBlender must ignore stdout");
  assert.match(hostSrc, /SPRITE_STACK_SCRIPT/);
  assert.match(hostSrc, /PARALLAX_VIDEO_SCRIPT/);
});

test("blender/texture_uv.py parse_apply_args parses backward-compatible and PBR --normal/--roughness flags", (t) => {
  const py = findPython3();
  if (!py) {
    t.skip("Python 3 not installed on this host");
    return;
  }
  const pyDriver = [
    "import ast, json, sys",
    "src = open(sys.argv[1], encoding='utf-8').read()",
    "tree = ast.parse(src)",
    "fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'parse_apply_args')",
    "ns = {}",
    "exec(compile(ast.Module(body=[fn], type_ignores=[]), '<parse_apply_args>', 'exec'), ns)",
    "parse = ns['parse_apply_args']",
    "cases = {",
    "  'legacy': list(parse(['outDir', 'color.png'])),",
    "  'normal_only': list(parse(['outDir', 'color.png', '--normal', 'normal.png'])),",
    "  'roughness_only': list(parse(['outDir', 'color.png', '--roughness', 'rough.png'])),",
    "  'both': list(parse(['outDir', 'color.png', '--normal', 'n.png', '--roughness', 'r.png'])),",
    "  'reversed': list(parse(['outDir', 'color.png', '--roughness', 'r.png', '--normal', 'n.png'])),",
    "}",
    "print(json.dumps(cases))",
  ].join("\n");
  const raw = execFileSync(py, ["-c", pyDriver, TEXTURE_UV_PATH], { encoding: "utf8" });
  const parsed = JSON.parse(raw) as Record<string, Array<string | null>>;
  assert.deepEqual(parsed.legacy, ["outDir", "color.png", null, null]);
  assert.deepEqual(parsed.normal_only, ["outDir", "color.png", "normal.png", null]);
  assert.deepEqual(parsed.roughness_only, ["outDir", "color.png", null, "rough.png"]);
  assert.deepEqual(parsed.both, ["outDir", "color.png", "n.png", "r.png"]);
  assert.deepEqual(parsed.reversed, ["outDir", "color.png", "n.png", "r.png"]);
});

test("MODEL_MODES includes sprite-stack and engine constants export MODEL_NB3 and MODEL_MUSE", () => {
  assert.deepEqual([...MODEL_MODES], ["texture-uv", "blueprint", "sprite-stack"]);
  assert.equal(MODEL_NB3, "nano-banana-3");
  assert.equal(MODEL_MUSE, "muse-image");
});

test("buildUvNormalPrompt enforces OpenGL Y+ #8080FF normal map with 1:1 UV island lock and pure black background", () => {
  const prompt = buildUvNormalPrompt("plunger scepter");
  assert.match(prompt, /plunger scepter/);
  assert.match(prompt, /OpenGL/);
  assert.match(prompt, /Y\+/);
  assert.match(prompt, /#8080FF/);
  assert.match(prompt, /1:1/);
  assert.match(prompt, /pure black \(#000000\)/);
  assert.match(prompt, /EVERY UV island/);
});

test("buildUvRoughnessPrompt enforces grayscale roughness map with 1:1 UV island lock and pure black background", () => {
  const prompt = buildUvRoughnessPrompt("stone chest");
  assert.match(prompt, /stone chest/);
  assert.match(prompt, /grayscale/i);
  assert.match(prompt, /roughness/i);
  assert.match(prompt, /1:1/);
  assert.match(prompt, /pure black \(#000000\)/);
  assert.match(prompt, /EVERY UV island/);
});

test("buildTextureUvPrompt adds empirically verified small-island lock for nano-banana-3 and preserves legacy output when omitted", () => {
  const baseInput = {
    subject: "plunger scepter",
    parts: [{ color: "#ffad1f", part: "gold crown", kind: "base" as const, marker: false }],
    projected: false,
    hasConcept: false,
    hasStyle: false,
    task: "hand-painted game prop",
  };
  const legacyPrompt = buildTextureUvPrompt(baseInput);
  const musePrompt = buildTextureUvPrompt({ ...baseInput, engine: MODEL_MUSE });
  const nb3Prompt = buildTextureUvPrompt({ ...baseInput, engine: MODEL_NB3 });

  assert.equal(musePrompt, legacyPrompt);
  assert.match(legacyPrompt, /Must not change:/);
  assert.match(
    nb3Prompt,
    /keep EVERY UV island — including the smallest islands along the edges — in its exact original pixel position, shape, outline, and base color/,
  );
  assert.match(nb3Prompt, /gold crown stays gold/);
  assert.match(nb3Prompt, /pure black background completely untouched/);
});

test("buildMultiviewPreset returns 4-view front/left/back/right preset for image-to-3D workflows", () => {
  assert.deepEqual([...MODEL_MULTIVIEW_PRESET], ["front", "left", "back", "right"]);
  const preset = buildMultiviewPreset({ subject: "wooden treasure chest" });
  assert.deepEqual([...preset.views], ["front", "left", "back", "right"]);
  assert.equal(preset.aspectRatio, "1:1");
  assert.equal(preset.layout, "2x2");
  assert.match(preset.prompt, /wooden treasure chest/);
  assert.match(preset.prompt, /FRONT/);
  assert.match(preset.prompt, /LEFT SIDE/);
  assert.match(preset.prompt, /BACK/);
  assert.match(preset.prompt, /RIGHT SIDE/);
  assert.match(preset.prompt, /transparent RGBA/);

  const opaque = buildMultiviewPreset({ subject: "sword", transparent: false });
  assert.match(opaque.prompt, /solid white background/);
});

test("parseModelGenerateCli parses --pbr flag (true, false, bare, positional prompt, omitted, invalid)", () => {
  const base = ["model", "generate", "--mode", "texture-uv", "--file", "prop.fbx", "--prompt", "painted metal"];

  const withTrue = parseModelGenerateCli([...base, "--pbr", "true"]);
  assert.equal(withTrue.mode, "texture-uv");
  if (withTrue.mode === "texture-uv") assert.equal(withTrue.pbr, true);

  const withFalse = parseModelGenerateCli([...base, "--pbr", "false"]);
  assert.equal(withFalse.mode, "texture-uv");
  if (withFalse.mode === "texture-uv") assert.equal(withFalse.pbr, false);

  const withUpperYes = parseModelGenerateCli([...base, "--pbr", "YES"]);
  assert.equal(withUpperYes.mode, "texture-uv");
  if (withUpperYes.mode === "texture-uv") assert.equal(withUpperYes.pbr, true);

  const withZero = parseModelGenerateCli([...base, "--pbr", "0"]);
  assert.equal(withZero.mode, "texture-uv");
  if (withZero.mode === "texture-uv") assert.equal(withZero.pbr, false);

  const withBare = parseModelGenerateCli([...base, "--pbr"]);
  assert.equal(withBare.mode, "texture-uv");
  if (withBare.mode === "texture-uv") assert.equal(withBare.pbr, true);

  const withoutPbr = parseModelGenerateCli(base);
  assert.equal(withoutPbr.mode, "texture-uv");
  if (withoutPbr.mode === "texture-uv") assert.equal(withoutPbr.pbr, undefined);

  // Bare --pbr followed by a positional prompt must NOT swallow the prompt
  const withPositional = parseModelGenerateCli([
    "model",
    "generate",
    "--mode",
    "texture-uv",
    "--file",
    "sword.fbx",
    "--pbr",
    "iron sword",
  ]);
  assert.equal(withPositional.mode, "texture-uv");
  if (withPositional.mode === "texture-uv") {
    assert.equal(withPositional.pbr, true);
    assert.equal(withPositional.prompt, "iron sword");
  }

  // Explicit --pbr false followed by a positional prompt consumes "false" and preserves the prompt
  const withBoolAndPositional = parseModelGenerateCli([
    "model",
    "generate",
    "--mode",
    "texture-uv",
    "--file",
    "sword.fbx",
    "--pbr",
    "false",
    "iron sword",
  ]);
  assert.equal(withBoolAndPositional.mode, "texture-uv");
  if (withBoolAndPositional.mode === "texture-uv") {
    assert.equal(withBoolAndPositional.pbr, false);
    assert.equal(withBoolAndPositional.prompt, "iron sword");
  }

  assert.throws(() => parseModelGenerateCli([...base, "--pbr=maybe"]), /--pbr expects true or false/);
});

test("parseModelGenerateCli parses --mode sprite-stack and validates required inputs", () => {
  const parsed = parseModelGenerateCli([
    "model",
    "generate",
    "--mode",
    "sprite-stack",
    "--project",
    "voxel-props",
    "--subject",
    "treasure chest",
    "--image",
    "ortho-sheet.png",
    "--prompt",
    "wooden chest with gold trim",
  ]);
  assert.equal(parsed.mode, "sprite-stack");
  if (parsed.mode !== "sprite-stack") return;
  assert.equal(parsed.projectStyleId, "voxel-props");
  assert.equal(parsed.subject, "treasure chest");
  assert.deepEqual(parsed.images, ["ortho-sheet.png"]);
  assert.equal(parsed.prompt, "wooden chest with gold trim");

  const imageOnly = parseModelGenerateCli([
    "model",
    "generate",
    "--mode",
    "sprite-stack",
    "--image",
    "sheet.png",
  ]);
  assert.equal(imageOnly.mode, "sprite-stack");

  assert.throws(
    () => parseModelGenerateCli(["model", "generate", "--mode", "sprite-stack"]),
    /sprite-stack requires --prompt, --image, or --item/,
  );
});

test("hostContract defines strict schemas for blender, spriteStack, and parallaxVideo", () => {
  // Existing blender contract remains intact
  assert.equal(
    hostContract.blender.input.safeParse({
      blenderPath: "/Applications/Blender.app/Contents/MacOS/Blender",
      script: "texture_uv",
      args: ["apply", "/tmp/out", "/tmp/color.png", "--normal", "/tmp/normal.png", "--roughness", "/tmp/rough.png"],
    }).success,
    true,
  );
  assert.equal(hostContract.blender.output.safeParse({ ok: true }).success, true);

  // New spriteStack contract
  assert.equal(
    hostContract.spriteStack.input.safeParse({
      outDir: "/tmp/stacks/chest",
      args: ["--input", "/tmp/sheet.png", "--out", "/tmp/stacks/chest"],
      cwd: "/tmp/project",
    }).success,
    true,
  );
  assert.equal(
    hostContract.spriteStack.input.safeParse({
      outDir: "/tmp/stacks/chest",
      unknownField: true,
    }).success,
    false,
  );
  assert.equal(
    hostContract.spriteStack.output.safeParse({ ok: true, outDir: "/tmp/stacks/chest" }).success,
    true,
  );
  assert.equal(hostContract.spriteStack.output.safeParse({ ok: true }).success, false);

  // New parallaxVideo contract
  assert.equal(
    hostContract.parallaxVideo.input.safeParse({
      outPath: "/tmp/out/parallax.mp4",
      ffmpegPath: "/opt/homebrew/bin/ffmpeg",
      args: ["--layers", "/tmp/layers", "--out", "/tmp/out/parallax.mp4"],
    }).success,
    true,
  );
  assert.equal(
    hostContract.parallaxVideo.input.safeParse({
      outPath: "",
    }).success,
    false,
  );
  assert.equal(
    hostContract.parallaxVideo.output.safeParse({ ok: true, outPath: "/tmp/out/parallax.mp4" }).success,
    true,
  );
  assert.equal(hostContract.parallaxVideo.output.safeParse({ ok: true }).success, false);
});
