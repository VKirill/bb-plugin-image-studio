import assert from "node:assert/strict";
import { test } from "node:test";
import {
  detectImageMime,
  falGenerate,
  kieGenerate,
  openluxGenerate,
  openluxMuseGenerate,
  openluxMuseSize,
  type ProviderJob,
} from "../src/providers.ts";
import { DEFAULT_SETTINGS, asGateway, enabledFromSettings, mergeSettings, settingsSchema } from "../src/settings.ts";

const noWait = { sleep: async () => undefined, baseMs: 1, random: () => 0.5 };

// Real magic-byte headers for PNG, JPEG, WebP, SVG
const PNG_B64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]).toString("base64");
const JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString("base64");
const WEBP_B64 = Buffer.from("52494646100000005745425056503820", "hex").toString("base64");
const SVG_RAW = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g id="badge"><text>HI</text></g></svg>';
const SVG_B64 = Buffer.from(SVG_RAW, "utf8").toString("base64");

function jsonResponse(status: number, body: unknown, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

// ---- detectImageMime ----

test("detectImageMime identifies PNG, JPEG, WebP, and SVG by magic bytes", () => {
  assert.equal(detectImageMime(Buffer.from(PNG_B64, "base64")), "image/png");
  assert.equal(detectImageMime(Buffer.from(JPEG_B64, "base64")), "image/jpeg");
  assert.equal(detectImageMime(Buffer.from(WEBP_B64, "base64")), "image/webp");
  assert.equal(detectImageMime(Buffer.from(SVG_B64, "base64")), "image/svg+xml");
  assert.equal(detectImageMime(Buffer.from("unknown-bytes"), "image/png"), "image/png");
});

// ---- openluxGenerate (gemini-nano-banana-3) ----

test("openluxGenerate sends v1beta payload with Bearer auth, background, aspectRatio, and MEDIUM thinking by default", async () => {
  let seenUrl = "";
  let seenAuth = "";
  let sentBody: Record<string, unknown> = {};

  const fetchImpl: typeof fetch = async (input, init) => {
    seenUrl = String(input);
    seenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
    sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return jsonResponse(200, {
      candidates: [
        {
          content: {
            parts: [
              { text: "internal reasoning...", thought: true },
              { inlineData: { mimeType: "image/png", data: PNG_B64 } },
            ],
          },
        },
      ],
    });
  };

  const result = await openluxGenerate(
    "olx-secret",
    "gemini-nano-banana-3",
    {
      prompt: "RPG button sheet",
      aspectRatio: "16:9",
      resolution: "2K",
      background: "transparent",
      referenceDataUris: [`data:image/png;base64,${PNG_B64}`],
    },
    fetchImpl,
    undefined,
    noWait,
  );

  assert.equal(seenUrl, "https://api.openlux.ai/v1beta/models/gemini-nano-banana-3:generateContent");
  assert.equal(seenAuth, "Bearer olx-secret");
  const contents = sentBody.contents as Array<{ parts: Array<Record<string, unknown>> }>;
  assert.equal(contents[0]!.parts.length, 2);
  assert.deepEqual(contents[0]!.parts[0], { inlineData: { mimeType: "image/png", data: PNG_B64 } });
  assert.deepEqual(contents[0]!.parts[1], { text: "RPG button sheet" });

  const gen = sentBody.generationConfig as Record<string, unknown>;
  assert.deepEqual(gen.responseModalities, ["IMAGE", "TEXT"]);
  assert.deepEqual(gen.imageConfig, {
    imageSize: "2K",
    aspectRatio: "16:9",
    background: "TRANSPARENT",
  });
  assert.deepEqual(gen.thinkingConfig, { thinkingLevel: "MEDIUM" });
  assert.equal("thinkingBudget" in (gen.thinkingConfig as Record<string, unknown>), false);

  assert.equal(result.mimeType, "image/png");
  assert.equal(result.url, `data:image/png;base64,${PNG_B64}`);
  assert.equal(result.extraImages, undefined);
  assert.equal(result.svgContent, undefined);
});

test("openluxGenerate exactSize sets imageSize to WIDTHxHEIGHT and omits aspectRatio", async () => {
  let sentBody: Record<string, unknown> = {};
  const fetchImpl: typeof fetch = async (_input, init) => {
    sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return jsonResponse(200, {
      candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/jpeg", data: JPEG_B64 } }] } }],
    });
  };

  const result = await openluxGenerate(
    "k",
    "gemini-nano-banana-3",
    {
      prompt: "OG card",
      aspectRatio: "16:9",
      exactSize: "1200x630",
      thinkingLevel: "minimal",
      referenceDataUris: [],
    },
    fetchImpl,
    undefined,
    noWait,
  );

  const gen = sentBody.generationConfig as Record<string, unknown>;
  const imgCfg = gen.imageConfig as Record<string, unknown>;
  assert.equal(imgCfg.imageSize, "1200x630");
  assert.equal("aspectRatio" in imgCfg, false);
  assert.deepEqual(gen.thinkingConfig, { thinkingLevel: "MINIMAL" });
  assert.equal(result.mimeType, "image/jpeg");
});

test("openluxGenerate rejects invalid thinkingLevel 'low' before sending any request", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return jsonResponse(200, {});
  };
  await assert.rejects(
    () =>
      openluxGenerate(
        "k",
        "gemini-nano-banana-3",
        {
          prompt: "test",
          thinkingLevel: "low" as unknown as ProviderJob["thinkingLevel"],
          referenceDataUris: [],
        },
        fetchImpl,
        undefined,
        noWait,
      ),
    /Invalid thinkingLevel "low"/,
  );
  assert.equal(called, false);
});

test("openluxGenerate hard mask inpainting sends text + BASE_IMAGE + MASK parts", async () => {
  let sentBody: Record<string, unknown> = {};
  const fetchImpl: typeof fetch = async (_input, init) => {
    sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return jsonResponse(200, {
      candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: PNG_B64 } }] } }],
    });
  };

  await openluxGenerate(
    "k",
    "gemini-nano-banana-3",
    {
      prompt: "Replace center with glowing crystal",
      referenceDataUris: [`data:image/png;base64,${PNG_B64}`],
      maskDataUri: `data:image/png;base64,${JPEG_B64}`,
      background: "transparent",
    },
    fetchImpl,
    undefined,
    noWait,
  );

  const parts = (sentBody.contents as Array<{ parts: Array<Record<string, unknown>> }>)[0]!.parts;
  assert.equal(parts.length, 3);
  assert.deepEqual(parts[0], { text: "Replace center with glowing crystal" });
  assert.deepEqual(parts[1], {
    inlineData: { mimeType: "image/png", data: PNG_B64 },
    imageMetadata: { referenceType: "BASE_IMAGE" },
  });
  assert.deepEqual(parts[2], {
    inlineData: { mimeType: "image/png", data: JPEG_B64 },
    imageMetadata: { referenceType: "MASK" },
  });
});

test("openluxGenerate SVG_LAYERING sets task, skips thought parts, decodes svgContent, and returns PNG primary", async () => {
  let sentBody: Record<string, unknown> = {};
  const fetchImpl: typeof fetch = async (_input, init) => {
    sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return jsonResponse(200, {
      candidates: [
        {
          content: {
            parts: [
              { text: "planning vector paths", thought: true },
              { inlineData: { mimeType: "image/png", data: JPEG_B64 }, thought: true },
              { inline_data: { mime_type: "image/svg+xml", data: SVG_B64 } },
              { inlineData: { mimeType: "image/png", data: PNG_B64 } },
            ],
          },
        },
      ],
    });
  };

  const result = await openluxGenerate(
    "k",
    "gemini-nano-banana-3",
    {
      prompt: "Brand badge vector",
      task: "svg_layering",
      thinkingLevel: "high",
      referenceDataUris: [],
    },
    fetchImpl,
    undefined,
    noWait,
  );

  const gen = sentBody.generationConfig as { imageConfig: Record<string, unknown>; thinkingConfig: Record<string, unknown> };
  assert.equal(gen.imageConfig.task, "SVG_LAYERING");
  assert.deepEqual(gen.thinkingConfig, { thinkingLevel: "HIGH" });
  assert.equal(result.svgContent, SVG_RAW);
  assert.equal(result.mimeType, "image/png");
  assert.equal(result.url, `data:image/png;base64,${PNG_B64}`);
  assert.equal(result.extraImages, undefined);
});

test("openluxGenerate collects multiple raster layers into extraImages", async () => {
  const fetchImpl: typeof fetch = async () =>
    jsonResponse(200, {
      candidates: [
        {
          content: {
            parts: [
              { inlineData: { mimeType: "image/png", data: PNG_B64 } },
              { inlineData: { mimeType: "image/jpeg", data: JPEG_B64 } },
              { inline_data: { mime_type: "image/webp", data: WEBP_B64 } },
            ],
          },
        },
      ],
    });

  const result = await openluxGenerate("k", "gemini-nano-banana-3", { prompt: "3 layers", referenceDataUris: [] }, fetchImpl, undefined, noWait);
  assert.equal(result.mimeType, "image/png");
  assert.deepEqual(result.extraImages, [
    { url: `data:image/jpeg;base64,${JPEG_B64}`, mimeType: "image/jpeg" },
    { url: `data:image/webp;base64,${WEBP_B64}`, mimeType: "image/webp" },
  ]);
});

test("openluxGenerate refuses task 'upscale' immediately and directs to kie.ai nano-banana-3-upscale", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return jsonResponse(503, { error: "upstream_unavailable" });
  };
  await assert.rejects(
    () =>
      openluxGenerate(
        "k",
        "gemini-nano-banana-3",
        { prompt: "upscale", task: "upscale", resolution: "4K", referenceDataUris: [`data:image/png;base64,${PNG_B64}`] },
        fetchImpl,
        undefined,
        noWait,
      ),
    /nano-banana-3-upscale/,
  );
  assert.equal(called, false);
});

test("openluxGenerate retries 429, 502, 503, 504 with Retry-After and does not retry 400", async () => {
  const waits: number[] = [];
  let attempt = 0;
  const fetchImpl: typeof fetch = async () => {
    attempt += 1;
    if (attempt === 1) return jsonResponse(429, { error: "rate limit" }, { "retry-after": "2" });
    if (attempt === 2) return new Response("bad gateway", { status: 502 });
    if (attempt === 3) return jsonResponse(503, { error: "unavailable" });
    if (attempt === 4) return new Response("gateway timeout", { status: 504 });
    return jsonResponse(200, {
      candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: PNG_B64 } }] } }],
    });
  };

  const result = await openluxGenerate(
    "k",
    "gemini-nano-banana-3",
    { prompt: "retry test", referenceDataUris: [] },
    fetchImpl,
    undefined,
    { retries: 4, baseMs: 10, random: () => 0.5, sleep: async (ms) => void waits.push(ms) },
  );
  assert.equal(attempt, 5);
  assert.equal(waits[0], 2000);
  assert.equal(result.mimeType, "image/png");

  let badCalls = 0;
  const badFetch: typeof fetch = async () => {
    badCalls += 1;
    return jsonResponse(400, { error: { message: "bad payload" } });
  };
  await assert.rejects(
    () => openluxGenerate("k", "gemini-nano-banana-3", { prompt: "bad", referenceDataUris: [] }, badFetch, undefined, noWait),
    /OpenLux request failed \(400\): bad payload/,
  );
  assert.equal(badCalls, 1);
});

test("openluxGenerate enforces timeout via pollMs", async () => {
  const fetchImpl: typeof fetch = async (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });

  await assert.rejects(
    () => openluxGenerate("k", "gemini-nano-banana-3", { prompt: "slow", pollMs: 15, referenceDataUris: [] }, fetchImpl, undefined, noWait),
    /OpenLux timed out after 15ms/,
  );
});

// ---- openluxMuseGenerate (Special-Muse-1) ----

test("openluxMuseSize maps aspect ratios and honors exactSize", () => {
  assert.equal(openluxMuseSize("9:16"), "768x1344");
  assert.equal(openluxMuseSize("3:2"), "1536x1024");
  assert.equal(openluxMuseSize("1:1"), "1024x1024");
  assert.equal(openluxMuseSize("16:9", "512x512"), "512x512");
});

test("openluxMuseGenerate create calls /v1/images/generations and detects JPEG/WebP/PNG by magic bytes", async () => {
  let seenUrl = "";
  let sentBody: Record<string, unknown> = {};

  const makeFetch = (payload: unknown): typeof fetch => async (input, init) => {
    seenUrl = String(input);
    sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return jsonResponse(200, payload);
  };

  const jpeg = await openluxMuseGenerate(
    "olx-k",
    { prompt: "poster", aspectRatio: "9:16", referenceDataUris: [] },
    makeFetch({ data: [{ b64_json: JPEG_B64 }] }),
    undefined,
    noWait,
  );
  assert.equal(seenUrl, "https://api.openlux.ai/v1/images/generations");
  assert.equal(sentBody.model, "muse-image");
  assert.equal(sentBody.size, "768x1344");
  assert.equal(jpeg.mimeType, "image/jpeg");
  assert.equal(jpeg.url, `data:image/jpeg;base64,${JPEG_B64}`);

  const webp = await openluxMuseGenerate(
    "olx-k",
    { prompt: "poster", aspectRatio: "3:2", referenceDataUris: [] },
    makeFetch({ data: [{ b64_json: WEBP_B64 }] }),
    undefined,
    noWait,
  );
  assert.equal(sentBody.size, "1536x1024");
  assert.equal(webp.mimeType, "image/webp");
  assert.equal(webp.url, `data:image/webp;base64,${WEBP_B64}`);

  const byUrl = await openluxMuseGenerate(
    "olx-k",
    { prompt: "poster", referenceDataUris: [] },
    makeFetch({ data: [{ url: "https://cdn.openlux.ai/out.webp" }] }),
    undefined,
    noWait,
  );
  assert.equal(byUrl.url, "https://cdn.openlux.ai/out.webp");
  assert.equal(byUrl.mimeType, "image/webp");
});

test("openluxMuseGenerate edit calls /v1/images/edits with FormData when references exist", async () => {
  let seenUrl = "";
  let seenBody: unknown;
  const fetchImpl: typeof fetch = async (input, init) => {
    seenUrl = String(input);
    seenBody = init?.body;
    return jsonResponse(200, { data: [{ b64_json: PNG_B64 }] });
  };

  const result = await openluxMuseGenerate(
    "olx-k",
    { prompt: "make hat blue", referenceDataUris: [`data:image/png;base64,${PNG_B64}`] },
    fetchImpl,
    undefined,
    noWait,
  );

  assert.equal(seenUrl, "https://api.openlux.ai/v1/images/edits");
  assert.ok(seenBody instanceof FormData);
  const form = seenBody as FormData;
  assert.equal(form.get("model"), "muse-image");
  assert.equal(form.get("prompt"), "make hat blue");
  assert.ok(form.get("image") instanceof Blob);
  assert.equal(result.mimeType, "image/png");
});

test("openluxMuseGenerate fails promptly on 5xx with status attached so server fallback to fal.ai triggers reliably", async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    return jsonResponse(503, { error: { message: "Special-Muse-1 overloaded" } });
  };
  await assert.rejects(
    () => openluxMuseGenerate("olx-k", { prompt: "test", referenceDataUris: [] }, fetchImpl, undefined, noWait),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal((err as Error & { status?: number }).status, 503);
      assert.match(err.message, /OpenLux muse-image failed \(503\): Special-Muse-1 overloaded/);
      return true;
    },
  );
  assert.equal(calls, 1);
});

test("openluxGenerate rejects maskDataUri without a base image in referenceDataUris[0]", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return jsonResponse(200, {});
  };
  await assert.rejects(
    () =>
      openluxGenerate(
        "k",
        "gemini-nano-banana-3",
        {
          prompt: "inpaint missing base",
          maskDataUri: `data:image/png;base64,${PNG_B64}`,
          referenceDataUris: [],
        },
        fetchImpl,
        undefined,
        noWait,
      ),
    /base image/i,
  );
  assert.equal(called, false);
});

test("openluxMuseGenerate rejects maskDataUri with a clear error before any network call", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return jsonResponse(200, {});
  };
  await assert.rejects(
    () =>
      openluxMuseGenerate(
        "olx-k",
        {
          prompt: "masked edit",
          maskDataUri: `data:image/png;base64,${PNG_B64}`,
          referenceDataUris: [`data:image/png;base64,${PNG_B64}`],
        },
        fetchImpl,
        undefined,
        noWait,
      ),
    /mask/i,
  );
  assert.equal(called, false);
});

test("kieGenerate throws before billing on svg_layering and on maskDataUri + transparent background", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return jsonResponse(200, {});
  };

  await assert.rejects(
    () =>
      kieGenerate(
        "k",
        "nano-banana-3",
        {
          prompt: "vector logo",
          task: "svg_layering",
          referenceDataUris: [],
        },
        fetchImpl,
        undefined,
        noWait,
      ),
    /svg_layering/i,
  );
  assert.equal(called, false);

  await assert.rejects(
    () =>
      kieGenerate(
        "k",
        "nano-banana-3",
        {
          prompt: "transparent mask edit",
          background: "transparent",
          maskDataUri: `data:image/png;base64,${PNG_B64}`,
          referenceDataUris: [`data:image/png;base64,${PNG_B64}`],
        },
        fetchImpl,
        undefined,
        noWait,
      ),
    /transparent/i,
  );
  assert.equal(called, false);
});

test("falGenerate reads nested data.seed and falls back to top-level resultBody.seed", async () => {
  const makeFetch = (resultPayload: Record<string, unknown>): typeof fetch => async (input) => {
    const url = String(input);
    if (!url.includes("/requests/")) return jsonResponse(200, { request_id: "r-seed" });
    if (url.endsWith("/status")) return jsonResponse(200, { status: "COMPLETED" });
    return jsonResponse(200, resultPayload);
  };

  const nestedSeedOut = await falGenerate(
    "k",
    "google/nano-banana-3",
    { prompt: "nested seed", referenceDataUris: [] },
    makeFetch({
      data: {
        images: [{ url: "https://fal/nested.png", content_type: "image/png" }],
        seed: 98765,
      },
    }),
    undefined,
    80,
    noWait,
  );
  assert.equal(nestedSeedOut.seed, 98765);

  const fallbackSeedOut = await falGenerate(
    "k",
    "google/nano-banana-3",
    { prompt: "top-level seed", referenceDataUris: [] },
    makeFetch({
      data: {
        images: [{ url: "https://fal/top.png", content_type: "image/png" }],
      },
      seed: 43210,
    }),
    undefined,
    80,
    noWait,
  );
  assert.equal(fallbackSeedOut.seed, 43210);
});

// ---- kieGenerate NB3 upgrades ----

test("kieGenerate supports nano-banana-3 background, 8K resolution, upscale, layer-decomposition, and segment", async () => {
  const sent: Array<{ model: string; input: Record<string, unknown> }> = [];
  const makeFetch = (resultUrls: string[]): typeof fetch => async (input, init) => {
    const url = String(input);
    if (url.includes("file-base64-upload")) {
      return jsonResponse(200, { data: { downloadUrl: "https://hosted/ref.png" } });
    }
    if (url.includes("createTask")) {
      sent.push(JSON.parse(String(init?.body ?? "{}")) as { model: string; input: Record<string, unknown> });
      return jsonResponse(200, { code: 200, data: { taskId: "task-nb3" } });
    }
    return jsonResponse(200, {
      data: { state: "success", resultJson: JSON.stringify({ resultUrls }) },
    });
  };

  // 1. Base NB3 with transparent background + 8K
  await kieGenerate(
    "k",
    "nano-banana-3",
    { prompt: "decal", background: "transparent", resolution: "8K", referenceDataUris: [] },
    makeFetch(["https://kie/base.png"]),
    undefined,
    noWait,
  );
  assert.equal(sent[0]!.model, "nano-banana-3");
  assert.equal(sent[0]!.input.background, "transparent");
  assert.equal(sent[0]!.input.resolution, "8K");

  // 2. Upscale via task on nano-banana-3
  await kieGenerate(
    "k",
    "nano-banana-3",
    { prompt: "", task: "upscale", resolution: "4K", referenceDataUris: [`data:image/png;base64,${PNG_B64}`] },
    makeFetch(["https://kie/up.png"]),
    undefined,
    noWait,
  );
  assert.equal(sent[1]!.model, "nano-banana-3-upscale");
  assert.equal(sent[1]!.input.resolution, "4K");
  assert.deepEqual(sent[1]!.input.image_input, ["https://hosted/ref.png"]);

  // 3. Layer decomposition returns multiple resultUrls in extraImages
  const layers = await kieGenerate(
    "k",
    "nano-banana-3",
    {
      prompt: "split into 4 layers",
      task: "layer_decomposition",
      numLayers: 4,
      referenceDataUris: [`data:image/png;base64,${PNG_B64}`],
    },
    makeFetch(["https://kie/l0.png", "https://kie/l1.png", "https://kie/l2.png", "https://kie/l3.png"]),
    undefined,
    noWait,
  );
  assert.equal(sent[2]!.model, "nano-banana-3-layer-decomposition");
  assert.equal(sent[2]!.input.num_layers, 4);
  assert.equal(layers.url, "https://kie/l0.png");
  assert.deepEqual(layers.extraImages, [
    { url: "https://kie/l1.png", mimeType: "image/png" },
    { url: "https://kie/l2.png", mimeType: "image/png" },
    { url: "https://kie/l3.png", mimeType: "image/png" },
  ]);

  // 4. Segment with objects
  await kieGenerate(
    "k",
    "nano-banana-3-segment",
    { prompt: "cut out", segmentObjects: ["fox", "wizard hat"], referenceDataUris: [`data:image/png;base64,${PNG_B64}`] },
    makeFetch(["https://kie/seg.png"]),
    undefined,
    noWait,
  );
  assert.equal(sent[3]!.model, "nano-banana-3-segment");
  assert.deepEqual(sent[3]!.input.objects, ["fox", "wizard hat"]);
});

// ---- falGenerate NB3 upgrades ----

test("falGenerate supports google/nano-banana-3 base, svg-layering, segment, and layer-decomposition", async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const makeFetch = (resultPayload: Record<string, unknown>): typeof fetch => async (input, init) => {
    const url = String(input);
    if (!url.includes("/requests/")) {
      calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      return jsonResponse(200, { request_id: "r-nb3" });
    }
    if (url.endsWith("/status")) return jsonResponse(200, { status: "COMPLETED" });
    return jsonResponse(200, resultPayload);
  };

  // 1. Base NB3 with background, thinking_level, resolution
  await falGenerate(
    "k",
    "google/nano-banana-3",
    { prompt: "icon", background: "transparent", thinkingLevel: "high", resolution: "4K", referenceDataUris: [] },
    makeFetch({ images: [{ url: "https://fal/icon.png", content_type: "image/png" }] }),
    undefined,
    80,
    noWait,
  );
  assert.equal(calls[0]!.url, "https://queue.fal.run/google/nano-banana-3");
  assert.equal(calls[0]!.body.background, "transparent");
  assert.equal(calls[0]!.body.thinking_level, "high");
  assert.equal(calls[0]!.body.resolution, "4K");
  assert.equal(calls[0]!.body.safety_tolerance, "6");

  // 2. SVG layering via task
  const svgOut = await falGenerate(
    "k",
    "google/nano-banana-3",
    { prompt: "logo", task: "svg_layering", referenceDataUris: [] },
    makeFetch({ images: [{ url: "https://fal/logo.png", content_type: "image/png" }], svg: SVG_RAW }),
    undefined,
    80,
    noWait,
  );
  assert.equal(calls[1]!.url, "https://queue.fal.run/google/nano-banana-3/svg-layering");
  assert.equal(svgOut.svgContent, SVG_RAW);

  // 3. Segment via task
  await falGenerate(
    "k",
    "google/nano-banana-3",
    { prompt: "cutout", task: "segment", segmentObjects: ["sword"], referenceDataUris: [`data:image/png;base64,${PNG_B64}`] },
    makeFetch({ images: [{ url: "https://fal/sword.png", content_type: "image/png" }] }),
    undefined,
    80,
    noWait,
  );
  assert.equal(calls[2]!.url, "https://queue.fal.run/google/nano-banana-3/segment");
  assert.deepEqual(calls[2]!.body.objects, ["sword"]);

  // 4. Layer decomposition returns extraImages
  const decomp = await falGenerate(
    "k",
    "google/nano-banana-3/layer-decomposition",
    { prompt: "layers", numLayers: 3, referenceDataUris: [`data:image/png;base64,${PNG_B64}`] },
    makeFetch({
      images: [
        { url: "https://fal/bg.png", content_type: "image/png" },
        { url: "https://fal/mid.png", content_type: "image/png" },
        { url: "https://fal/fg.png", content_type: "image/png" },
      ],
    }),
    undefined,
    80,
    noWait,
  );
  assert.equal(calls[3]!.url, "https://queue.fal.run/google/nano-banana-3/layer-decomposition");
  assert.equal(calls[3]!.body.num_layers, 3);
  assert.equal(decomp.url, "https://fal/bg.png");
  assert.deepEqual(decomp.extraImages, [
    { url: "https://fal/mid.png", mimeType: "image/png" },
    { url: "https://fal/fg.png", mimeType: "image/png" },
  ]);
});

// ---- settings.ts v2 fields ----

test("settings v2: nanoBanana3, openluxKeyCatalog, defaultGateway openlux, thinkingLevel medium, backward-compatible merge", () => {
  assert.equal(DEFAULT_SETTINGS.nanoBanana3, true);
  assert.equal(DEFAULT_SETTINGS.openluxKeyCatalog, "");
  assert.equal(DEFAULT_SETTINGS.defaultGateway, "openlux");
  assert.equal(DEFAULT_SETTINGS.thinkingLevel, "medium");
  assert.ok(settingsSchema.safeParse(DEFAULT_SETTINGS).success);

  const legacy = mergeSettings({ defaultGateway: "kie", kieKeyCatalog: "KIE_KEY" });
  assert.equal(legacy.nanoBanana3, true);
  assert.equal(legacy.openluxKeyCatalog, "");
  assert.equal(legacy.defaultGateway, "kie");
  assert.equal(legacy.thinkingLevel, "medium");

  // Invalid thinkingLevel "low" safely falls back to "medium"
  assert.equal(mergeSettings({ thinkingLevel: "low" }).thinkingLevel, "medium");
  assert.equal(mergeSettings({ thinkingLevel: "high" }).thinkingLevel, "high");
  assert.equal(mergeSettings({ thinkingLevel: "minimal" }).thinkingLevel, "minimal");
  assert.equal(mergeSettings({ openluxKeyCatalog: "OPENLUX_KEY" }).openluxKeyCatalog, "OPENLUX_KEY");

  const enabled = enabledFromSettings(DEFAULT_SETTINGS);
  assert.equal(enabled["nano-banana-3"], true);
  assert.equal(asGateway("openlux"), "openlux");
  assert.equal(asGateway("fal"), "fal");
  assert.equal(asGateway("kie"), "kie");
});
