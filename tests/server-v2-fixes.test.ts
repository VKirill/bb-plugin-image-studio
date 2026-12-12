import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { encodePng } from "../src/image-io.ts";
import {
  isTransparentAssetMode,
  sliceNativeAlphaSheet,
  toNativeRgbaPrompt,
} from "../src/modules/assets/server/asset-runner.ts";
import { findSubcommand, restAfter } from "../src/modules/cli/server/cli-router.ts";
import { hostRelPath } from "../src/modules/model/server/model-runner.ts";
import { checkSheetSlotPrereq } from "../src/modules/profiles/server/profile-runner.ts";
import {
  createStudioService,
  isMuseFallbackError,
  type StudioGalleryRecord,
  type StudioProviderCall,
  type StudioServiceDeps,
} from "../src/modules/studio/server/studio-service.ts";
import type { PersonProfile } from "../src/profiles.ts";
import type { ProviderJob } from "../src/providers.ts";

async function tinyPngDataUri(w = 16, h = 16, rgba: [number, number, number, number] = [220, 60, 40, 255]): Promise<string> {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(rgba, i * 4);
  const bytes = await encodePng({ data, width: w, height: h });
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

function makeProfile(refs: PersonProfile["refs"]): PersonProfile {
  const now = "2026-12-01T00:00:00.000Z";
  return {
    id: "p1",
    name: "Elena",
    heightCm: 170,
    refs,
    candidates: {},
    photos: [],
    manicurePhoto: null,
    createdAt: now,
    updatedAt: now,
  };
}

describe("CLI boolean flag & subcommand parsing", () => {
  test("restAfter never swallows positional prompt tokens after boolean flags", () => {
    assert.equal(restAfter(["gen", "--json", "golden", "shield"], "gen"), "golden shield");
    assert.equal(restAfter(["gen", "--transparent", "crystal", "potion"], "gen"), "crystal potion");
    assert.equal(restAfter(["gen", "--pbr", "mossy", "rune"], "gen"), "mossy rune");
    assert.equal(restAfter(["gen", "--pbr", "true", "mossy", "rune"], "gen"), "mossy rune");
    assert.equal(restAfter(["generate", "--states", "Play", "button"], "generate"), "Play button");
    assert.equal(restAfter(["sheet", "--accept", "--dry-run", "extra", "words"], "sheet"), "extra words");
    assert.equal(restAfter(["gen", "--model", "nano-banana-3", "--json", "cyberpunk", "fox"], "gen"), "cyberpunk fox");
  });

  test("findSubcommand skips leading flags before people/style subcommands", () => {
    const peopleJson = findSubcommand(["people", "--json", "list"], 0);
    assert.equal(peopleJson.sub, "list");
    assert.deepEqual(peopleJson.rest, ["--json"]);

    const styleWithSection = findSubcommand(["style", "--section", "web", "--json", "set", "--theme", "minimal"], 0);
    assert.equal(styleWithSection.sub, "set");
    assert.deepEqual(styleWithSection.rest, ["--section", "web", "--json", "--theme", "minimal"]);
  });
});

describe("studioService v2 fixes", () => {
  test("studioParallax rejects missing hostId and passes resolved hostId + cwd into runParallaxVideo", async () => {
    const noHostService = createStudioService({
      callProvider: async () => {
        throw new Error("unused");
      },
      hasKey: async () => true,
      writeAsset: async (p) => p,
      resolveGenerationDataUri: async () => "",
      resolveProjectDir: async () => ({ baseDir: "/tmp/studio", cwd: "/tmp/studio", hostId: undefined }),
      runParallaxVideo: async ({ outPath }) => ({ outPath }),
    });

    await assert.rejects(
      () =>
        noHostService.studioParallax({
          projectId: "proj-1",
          layerPaths: ["/a.png", "/b.png"],
          outPath: "/out.mp4",
          motion: "pan-right",
          duration: 4,
          fps: 60,
        }),
      /requires a project connected to a host/i,
    );

    let received: Parameters<NonNullable<StudioServiceDeps["runParallaxVideo"]>>[0] | null = null;
    const withHostService = createStudioService({
      callProvider: async () => {
        throw new Error("unused");
      },
      hasKey: async () => true,
      writeAsset: async (p) => p,
      resolveGenerationDataUri: async () => "",
      resolveProjectDir: async (projectId, projectPath) => ({
        baseDir: projectPath || `/projects/${projectId}`,
        cwd: projectPath || `/projects/${projectId}`,
        hostId: "host_mac_mini",
      }),
      runParallaxVideo: async (input) => {
        received = input;
        return { outPath: input.outPath };
      },
    });

    const res = await withHostService.studioParallax({
      projectId: "proj-42",
      projectPath: "/workspace/demo",
      layerPaths: ["/l0.png", "/l1.png"],
      outPath: "/workspace/demo/parallax.mp4",
      motion: "dolly-in",
      duration: 5,
      fps: 30,
    });

    assert.equal(res.ok, true);
    assert.equal(res.outPath, "/workspace/demo/parallax.mp4");
    assert.ok(received);
    assert.equal(received!.hostId, "host_mac_mini");
    assert.equal(received!.cwd, "/workspace/demo");
  });

  test("studioRun and studioUpscale invoke recordGallery with Studio metadata", async () => {
    const dataUri = await tinyPngDataUri();
    const recorded: StudioGalleryRecord[] = [];
    const callProvider: StudioProviderCall = async ({ model, gateway }) => ({
      image: { url: dataUri, mimeType: "image/png" },
      model,
      gateway: gateway ?? "openlux",
    });

    const service = createStudioService({
      callProvider,
      hasKey: async (g) => g === "openlux" || g === "kie",
      writeAsset: async (targetPath) => targetPath,
      resolveGenerationDataUri: async () => dataUri,
      resolveProjectDir: async () => ({ baseDir: "/tmp/proj", cwd: "/tmp/proj", hostId: "h1" }),
      recordGallery: async (entry) => {
        recorded.push(entry);
      },
    });

    const runOut = await service.studioRun({
      mode: "chat-layers",
      prompt: "crystal sword icon",
      projectId: "proj-1",
      transparent: true,
      thinkingLevel: "medium",
    });
    assert.equal(runOut.ok, true);

    const upscaleOut = await service.studioUpscale({
      projectId: "proj-1",
      sourceDataUri: dataUri,
      target: "2K",
    });
    assert.equal(upscaleOut.ok, true);

    assert.equal(recorded.length, 2);
    assert.equal(recorded[0]!.id, runOut.id);
    assert.equal(recorded[0]!.projectId, "proj-1");
    assert.equal(recorded[0]!.mode, "chat-layers");
    assert.equal(recorded[1]!.id, upscaleOut.id);
    assert.equal(recorded[1]!.mode, "upscale");
  });

  test("hardMask and circleExtract are mutually exclusive; mask+kie forces background auto; unknown model rejected", async () => {
    const dataUri = await tinyPngDataUri();
    const capturedJobs: Array<{ gateway?: string; job: ProviderJob }> = [];
    const service = createStudioService({
      callProvider: async ({ model, gateway, job }) => {
        capturedJobs.push({ gateway, job });
        return { image: { url: dataUri, mimeType: "image/png" }, model, gateway: gateway ?? "kie" };
      },
      hasKey: async (g) => g === "kie",
      writeAsset: async (p) => p,
      resolveGenerationDataUri: async () => dataUri,
      resolveProjectDir: async () => ({ baseDir: "/tmp/proj" }),
    });

    // When both maskDataUri and circleExtract are set, hardMask MUST be false (no conflicting prompts)
    await service.studioRun({
      mode: "chat-layers",
      prompt: "Extract the circled mug",
      transparent: true,
      thinkingLevel: "medium",
      maskDataUri: dataUri,
      circleExtract: true,
    });
    assert.equal(capturedJobs.length, 1);
    assert.doesNotMatch(capturedJobs[0]!.job.prompt, /Hard mask edit:/);
    assert.match(capturedJobs[0]!.job.prompt, /Visual markup extraction:/);
    assert.equal(capturedJobs[0]!.job.maskDataUri, undefined);

    // Mask routed to kie forces background: "auto" so kieGenerate does not drop mask_url
    await service.studioRun({
      mode: "chat-layers",
      prompt: "Replace gem inside mask",
      gateway: "kie",
      transparent: true,
      thinkingLevel: "medium",
      sourceDataUris: [dataUri],
      maskDataUri: dataUri,
    });
    assert.equal(capturedJobs.length, 2);
    assert.match(capturedJobs[1]!.job.prompt, /Hard mask edit:/);
    assert.equal(capturedJobs[1]!.job.background, "auto");
    assert.equal(capturedJobs[1]!.job.maskDataUri, dataUri);

    // Unknown model typo throws instead of silently falling back to nano-banana-3
    await assert.rejects(
      () =>
        service.studioRun({
          mode: "chat-layers",
          prompt: "test",
          model: "nano-bananna-99",
          transparent: true,
          thinkingLevel: "medium",
        }),
      /Unknown model "nano-bananna-99"/,
    );

    // svgLayering rejects kie-only configuration cleanly
    await assert.rejects(
      () =>
        service.studioRun({
          mode: "chat-layers",
          prompt: "vector badge",
          svgLayering: true,
          transparent: true,
          thinkingLevel: "medium",
        }),
      /OpenLux or fal\.ai/i,
    );
  });

  test("sprite-stack propagates runSpriteStack error into warnings[] instead of swallowing", async () => {
    const dataUri = await tinyPngDataUri();
    const service = createStudioService({
      callProvider: async ({ model, gateway }) => ({
        image: { url: dataUri, mimeType: "image/png" },
        model,
        gateway: gateway ?? "openlux",
      }),
      hasKey: async () => true,
      writeAsset: async (p) => p,
      resolveGenerationDataUri: async () => dataUri,
      resolveProjectDir: async () => ({ baseDir: "/tmp/proj", cwd: "/tmp/proj", hostId: "h1" }),
      runSpriteStack: async () => {
        throw new Error("ModuleNotFoundError: No module named 'PIL'");
      },
    });

    const out = await service.studioRun({
      mode: "sprite-stack",
      prompt: "wooden chest",
      transparent: true,
      thinkingLevel: "high",
    });

    assert.equal(out.ok, true);
    assert.ok(out.warnings && out.warnings.length === 1);
    assert.match(out.warnings[0]!, /No module named 'PIL'/);
  });
});

describe("planSheetSlot face-front guard & helper fixes", () => {
  test("checkSheetSlotPrereq requires at least one OTHER face angle before generating face-front", () => {
    const empty = makeProfile({});
    const onlyFront = makeProfile({
      "face-front": { id: "f1", filename: "f1.jpg", mimeType: "image/jpeg" },
    });
    const frontAndBody = makeProfile({
      "face-front": { id: "f1", filename: "f1.jpg", mimeType: "image/jpeg" },
      "body-front": { id: "b1", filename: "b1.jpg", mimeType: "image/jpeg" },
    });
    const withOtherFace = makeProfile({
      "face-34-left": { id: "f2", filename: "f2.jpg", mimeType: "image/jpeg" },
    });

    assert.equal(checkSheetSlotPrereq(empty, "face-front").ok, false);
    assert.equal(checkSheetSlotPrereq(onlyFront, "face-front").ok, false);
    assert.equal(checkSheetSlotPrereq(frontAndBody, "face-front").ok, false);
    assert.equal(checkSheetSlotPrereq(withOtherFace, "face-front").ok, true);
    // Other slots still require face-front
    assert.equal(checkSheetSlotPrereq(withOtherFace, "body-front").ok, false);
    assert.equal(checkSheetSlotPrereq(onlyFront, "body-front").ok, true);
  });

  test("isMuseFallbackError matches 400, 404, 405, 415, 422, 429, 5xx and timeouts", () => {
    for (const status of [400, 404, 405, 415, 422, 429, 500, 502, 503, 504]) {
      const err = Object.assign(new Error(`OpenLux failed (${status})`), { status });
      assert.equal(isMuseFallbackError(err), true, `status ${status} should fall back`);
    }
    assert.equal(isMuseFallbackError(new Error("OpenLux muse-image timed out after 60000ms")), true);
    const authErr = Object.assign(new Error("Unauthorized"), { status: 401 });
    assert.equal(isMuseFallbackError(authErr), false);
  });

  test("transparent asset modes upgrade cleanly to NB3 native RGBA & Windows host paths normalize", () => {
    assert.equal(isTransparentAssetMode("gui", "elements"), true);
    assert.equal(isTransparentAssetMode("gui", "kit"), true);
    assert.equal(isTransparentAssetMode("gui", "screen"), false);
    assert.equal(isTransparentAssetMode("web", "logo"), true);
    assert.equal(isTransparentAssetMode("web", "favicon"), true);
    assert.equal(isTransparentAssetMode("web", "illustrations"), true);
    assert.equal(isTransparentAssetMode("web", "icons"), true);
    assert.equal(isTransparentAssetMode("web", "hero"), false);
    assert.equal(isTransparentAssetMode("roblox", "logo"), true);
    assert.equal(isTransparentAssetMode("roblox", "items"), true);
    assert.equal(isTransparentAssetMode("roblox", "vfx"), true);
    assert.equal(isTransparentAssetMode("roblox", "icon"), false);

    const rewritten = toNativeRgbaPrompt(
      "Deliverable: icons\nBackground: one flat solid pure green colour (#00FF00) everywhere.\nSafe.",
    );
    assert.match(rewritten, /fully transparent RGBA background/i);
    assert.doesNotMatch(rewritten, /#00FF00/);

    // Verify native alpha sheet slicing maps reading-order components to layout cells
    const sheet = { data: new Uint8Array(100 * 50 * 4), width: 100, height: 50 };
    for (let y = 10; y < 30; y++) {
      for (let x = 10; x < 30; x++) sheet.data.set([255, 0, 0, 255], (y * 100 + x) * 4);
      for (let x = 60; x < 80; x++) sheet.data.set([0, 255, 0, 255], (y * 100 + x) * 4);
    }
    const sliced = sliceNativeAlphaSheet(sheet, {
      rows: 1,
      cols: 2,
      cells: [
        { name: "play-btn", element: "Play button" },
        { name: "coin-icon", element: "Coin icon" },
      ],
    });
    assert.equal(sliced.named, true);
    assert.deepEqual(
      sliced.parts.map((p) => p.name),
      ["play-btn", "coin-icon"],
    );

    // Windows drive-letter absolute paths resolve relative paths cleanly
    assert.equal(hostRelPath("C:\\Games\\Arena", "C:\\Games\\Arena\\image-studio\\model\\take-1"), "image-studio/model/take-1");
  });
});
