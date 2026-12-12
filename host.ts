// Runs on the machine that holds the project folder: background Blender and Python host runners.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  defineRpcContract,
  experimental_defineHostEntry,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  PARALLAX_VIDEO_SCRIPT,
  SPRITE_STACK_SCRIPT,
  TEXTURE_UV_SCRIPT,
} from "./src/blender-scripts.ts";

const PLUGIN_DIR = import.meta.dirname ?? dirname(fileURLToPath(import.meta.url));

export const hostContract = defineRpcContract({
  blender: {
    input: z
      .object({
        blenderPath: z.string(),
        script: z.literal("texture_uv"),
        args: z.array(z.string().max(2000)).max(32),
        cwd: z.string().optional(),
      })
      .strict(),
    output: z.object({ ok: z.literal(true) }),
  },
  spriteStack: {
    input: z
      .object({
        pythonPath: z.string().optional(),
        scriptPath: z.string().max(2000).optional(),
        args: z.array(z.string().max(2000)).max(64).optional(),
        outDir: z.string().min(1).max(2000),
        cwd: z.string().optional(),
      })
      .strict(),
    output: z.object({ ok: z.literal(true), outDir: z.string() }),
  },
  parallaxVideo: {
    input: z
      .object({
        pythonPath: z.string().optional(),
        ffmpegPath: z.string().optional(),
        scriptPath: z.string().max(2000).optional(),
        args: z.array(z.string().max(2000)).max(64).optional(),
        outPath: z.string().min(1).max(2000),
        cwd: z.string().optional(),
      })
      .strict(),
    output: z.object({ ok: z.literal(true), outPath: z.string() }),
  },
});

const BLENDER_TIMEOUT_MS = 12 * 60 * 1000;
const SCRIPT_TIMEOUT_MS = 12 * 60 * 1000;
const PROBE_TIMEOUT_MS = 10 * 1000;

export function defaultPythonBinary(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "python" : "python3";
}

function resolveBinary(customPath: string | undefined, fallback: string): string {
  const trimmed = customPath?.trim() ?? "";
  if (trimmed && existsSync(trimmed)) return trimmed;
  return fallback;
}

async function resolveOrStageScript(
  embeddedName: string,
  embeddedSource: string,
  overridePath: string | undefined,
  cwd: string | undefined,
  workDir: string,
): Promise<string> {
  const trimmed = overridePath?.trim() ?? "";
  if (trimmed) {
    const candidate = isAbsolute(trimmed) ? trimmed : resolve(cwd ?? PLUGIN_DIR, trimmed);
    if (!existsSync(candidate)) {
      throw new Error(`Host script not found at "${candidate}".`);
    }
    return candidate;
  }
  const stagedPath = join(workDir, embeddedName);
  await writeFile(stagedPath, embeddedSource, "utf8");
  return stagedPath;
}

function checkBinary(
  bin: string,
  probeArgs: string[],
  label: string,
  installHint: string,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(bin, probeArgs, {
      signal,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 8_000) stderr = stderr.slice(-8_000);
    });
    child.on("error", (error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        reject(new Error(`${label} not found (tried "${bin}"). ${installHint}`));
        return;
      }
      reject(error);
    });
    child.on("close", (code) => {
      if (code === 0) resolvePromise();
      else {
        const tail = stderr.trim().split("\n").slice(-4).join("\n");
        reject(new Error(`${label} probe exited ${code ?? "?"}${tail ? `: ${tail}` : ""}`));
      }
    });
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`${label} probe timed out after ${PROBE_TIMEOUT_MS / 1000}s`));
    }, PROBE_TIMEOUT_MS);
    child.on("close", () => clearTimeout(timer));
  });
}

function runPythonScript(opts: {
  pythonPath?: string;
  scriptPath: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal: AbortSignal;
  label: string;
}): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const bin = resolveBinary(opts.pythonPath, defaultPythonBinary());
    const child = spawn(bin, [opts.scriptPath, ...opts.args], {
      cwd: opts.cwd,
      env: opts.env,
      signal: opts.signal,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 64_000) stderr = stderr.slice(-64_000);
    });
    child.on("error", (error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        reject(
          new Error(
            `Python 3 not found (tried "${bin}"). Install python3 or pass pythonPath for ${opts.label}.`,
          ),
        );
        return;
      }
      reject(error);
    });
    child.on("close", (code) => {
      if (code === 0) resolvePromise();
      else {
        const tail = stderr.trim().split("\n").slice(-8).join("\n");
        reject(new Error(`${opts.label} exited ${code ?? "?"}${tail ? `: ${tail}` : ""}`));
      }
    });
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`${opts.label} timed out after ${SCRIPT_TIMEOUT_MS / 1000}s`));
    }, SCRIPT_TIMEOUT_MS);
    child.on("close", () => clearTimeout(timer));
  });
}

function runBlender(
  blenderPath: string,
  scriptPath: string,
  args: string[],
  cwd: string | undefined,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const bin = resolveBinary(blenderPath, "blender");
    const child = spawn(bin, ["--factory-startup", "-b", "-P", scriptPath, "--", ...args], {
      cwd,
      signal,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 64_000) stderr = stderr.slice(-64_000);
    });
    child.on("error", (error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        reject(
          new Error(
            `Blender not found (tried "${bin}"). Set blenderPath in Image Studio settings, e.g. /Applications/Blender.app/Contents/MacOS/Blender.`,
          ),
        );
        return;
      }
      reject(error);
    });
    child.on("close", (code) => {
      if (code === 0) resolvePromise();
      else {
        const tail = stderr.trim().split("\n").slice(-8).join("\n");
        reject(new Error(`Blender exited ${code ?? "?"}${tail ? `: ${tail}` : ""}`));
      }
    });
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`Blender timed out after ${BLENDER_TIMEOUT_MS / 1000}s`));
    }, BLENDER_TIMEOUT_MS);
    child.on("close", () => clearTimeout(timer));
  });
}

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    blender: async ({ blenderPath, script, args, cwd }, context) => {
      if (script !== "texture_uv") throw new Error(`Unknown Blender script "${script}"`);
      const dir = await mkdtemp(join(tmpdir(), "image-studio-blender-"));
      const scriptPath = join(dir, "texture_uv.py");
      await writeFile(scriptPath, TEXTURE_UV_SCRIPT, "utf8");
      try {
        await runBlender(blenderPath, scriptPath, args, cwd, context.signal);
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
      return { ok: true as const };
    },
    spriteStack: async ({ pythonPath, scriptPath, args, outDir, cwd }, context) => {
      const workDir = await mkdtemp(join(tmpdir(), "image-studio-sprite-stack-"));
      try {
        const resolvedScript = await resolveOrStageScript(
          "sprite_stack.py",
          SPRITE_STACK_SCRIPT,
          scriptPath,
          cwd,
          workDir,
        );
        await runPythonScript({
          pythonPath,
          scriptPath: resolvedScript,
          args: args ?? [],
          cwd,
          env: {
            ...process.env,
            TMPDIR: workDir,
            TEMP: workDir,
            TMP: workDir,
            IMAGE_STUDIO_TMP: workDir,
            IMAGE_STUDIO_OUT_DIR: outDir,
          },
          signal: context.signal,
          label: "sprite_stack.py",
        });
      } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
      }
      return { ok: true as const, outDir };
    },
    parallaxVideo: async ({ pythonPath, ffmpegPath, scriptPath, args, outPath, cwd }, context) => {
      const ffmpegBin = resolveBinary(ffmpegPath, "ffmpeg");
      await checkBinary(
        ffmpegBin,
        ["-version"],
        "ffmpeg",
        "Install ffmpeg (e.g. brew install ffmpeg) or pass ffmpegPath.",
        context.signal,
      );
      const workDir = await mkdtemp(join(tmpdir(), "image-studio-parallax-video-"));
      try {
        const resolvedScript = await resolveOrStageScript(
          "parallax_video.py",
          PARALLAX_VIDEO_SCRIPT,
          scriptPath,
          cwd,
          workDir,
        );
        await runPythonScript({
          pythonPath,
          scriptPath: resolvedScript,
          args: args ?? [],
          cwd,
          env: {
            ...process.env,
            TMPDIR: workDir,
            TEMP: workDir,
            TMP: workDir,
            IMAGE_STUDIO_TMP: workDir,
            IMAGE_STUDIO_OUT_PATH: outPath,
            FFMPEG_BIN: ffmpegBin,
          },
          signal: context.signal,
          label: "parallax_video.py",
        });
      } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
      }
      return { ok: true as const, outPath };
    },
  },
});
