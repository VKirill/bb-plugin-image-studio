import { randomUUID } from "node:crypto";
import { parseRetryAfter, retryWhile, type RetryOptions } from "./queue.ts";
import { falHasPromptExpansion, falSafetyFields, kieHasNsfwChecker } from "./safety.ts";

export function formatUnknownError(value: unknown, depth = 0): string {
  if (value instanceof Error) {
    if (depth > 4) return value.message || value.name;
    const cause = (value as Error & { cause?: unknown }).cause;
    if (cause !== undefined) {
      return `${value.message}: ${formatUnknownError(cause, depth + 1)}`;
    }
    return value.message || value.name;
  }
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || value === null || value === undefined) {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

export type GeneratedImage = {
  url: string;
  mimeType: string;
  /** The seed the provider reports, else the one we sent. */
  seed?: number;
  /** Extra images returned by multi-layer outputs (layer decomposition, segment cutouts, etc.). */
  extraImages?: Array<{ url: string; mimeType: string }>;
  /** Decoded SVG markup returned by SVG_LAYERING. */
  svgContent?: string;
};

export type ProviderJob = {
  prompt: string;
  aspectRatio?: string;
  resolution?: string;
  referenceDataUris: string[];
  /** Optional: repeat or vary a result. Sent to Qwen on kie and to fal models. */
  seed?: number;
  kieRefField?: "image_input" | "input_urls" | "image_urls" | "images";
  /** Optional per-call poll/request timeout in milliseconds. */
  pollMs?: number;
  /** Background transparency mode (Nano Banana 3: auto | opaque | transparent). */
  background?: "auto" | "opaque" | "transparent";
  /** Gemini 3 thinking depth — NEVER "low" (Gemini 3 returns HTTP 400). */
  thinkingLevel?: "minimal" | "medium" | "high";
  /** Exact pixel size string (e.g. "512x512", "1200x630", "2048x256") supported on OpenLux NB3 & Muse. */
  exactSize?: string;
  /** Specialized Nano Banana 3 task mode. */
  task?: "svg_layering" | "upscale" | "layer_decomposition" | "segment";
  /** Binary PNG mask data URI (white = edit, black = keep) for hard mask inpainting. */
  maskDataUri?: string;
  /** Target layer count (3..6) for layer_decomposition. */
  numLayers?: number;
  /** Object labels to extract for segment task. */
  segmentObjects?: string[];
};

type JsonObject = Record<string, unknown>;

function safeIntSeed(raw: unknown): number | undefined {
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  const t = Math.trunc(n);
  return Number.isSafeInteger(t) ? t : undefined;
}

export function detectImageMime(bytes: Uint8Array, fallback = "image/png"): string {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }
  if (bytes.length >= 4) {
    const head = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 256))).toString("utf8").trimStart();
    if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) {
      return "image/svg+xml";
    }
  }
  return fallback;
}

function mimeFromUrl(url: string, fallback = "image/png"): string {
  const path = url.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  if (path.endsWith(".webp")) return "image/webp";
  if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
  if (path.endsWith(".svg")) return "image/svg+xml";
  if (path.endsWith(".png")) return "image/png";
  return fallback;
}

function parseDataUri(value: string): { mimeType: string; data: string } {
  const match = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(value.trim());
  if (!match) {
    throw new Error("OpenLux requires base64 data URI references (data:<mime>;base64,<data>).");
  }
  return {
    mimeType: match[1]!.trim().toLowerCase(),
    data: match[2]!.replace(/\s+/g, ""),
  };
}

function normalizeThinkingLevel(level: string | undefined): "minimal" | "medium" | "high" {
  const raw = (level ?? "medium").trim().toLowerCase();
  if (raw === "minimal" || raw === "medium" || raw === "high") return raw;
  throw new Error(
    `Invalid thinkingLevel "${level}": Gemini 3 accepts only "minimal", "medium", or "high" ("low" returns HTTP 400).`,
  );
}

export function openluxMuseSize(aspectRatio?: string, exactSize?: string): string {
  if (exactSize && exactSize.trim()) return exactSize.trim();
  const map: Record<string, string> = {
    "1:1": "1024x1024",
    "9:16": "768x1344",
    "16:9": "1344x768",
    "3:2": "1536x1024",
    "2:3": "1024x1536",
    "4:3": "1152x896",
    "3:4": "896x1152",
    "4:5": "896x1152",
    "5:4": "1152x896",
    "21:9": "1536x640",
  };
  return (aspectRatio && map[aspectRatio]) || "1024x1024";
}

function statusError(message: string, status: number): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}

function presetImageSize(
  aspect?: string,
): "square_hd" | "portrait_4_3" | "portrait_16_9" | "landscape_4_3" | "landscape_16_9" {
  if (!aspect || aspect === "1:1") return "square_hd";
  if (aspect === "9:16") return "portrait_16_9";
  if (aspect === "4:5" || aspect === "3:4" || aspect === "2:3") return "portrait_4_3";
  if (aspect === "16:9" || aspect === "21:9") return "landscape_16_9";
  return "landscape_4_3";
}

/** Wan 2.7 on kie takes 1:1, 16:9, 4:3, 21:9, 3:4, 9:16, 8:1, 1:8. Nearest allowed for the rest. */
export function wanAspect(aspect: string): string {
  const map: Record<string, string> = { "4:5": "3:4", "2:3": "3:4", "3:2": "4:3", "5:4": "4:3" };
  return map[aspect] ?? aspect;
}

function gpt25Quality(resolution?: string): "medium" | "high" | "xhigh" {
  if (resolution === "1K") return "medium";
  if (resolution === "4K") return "xhigh";
  return "high";
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new Error("Generation cancelled"));
      },
      { once: true },
    );
  });
}

type Probe = { response: Response; text: string; body: JsonObject | null };

/** Fetches and parses the body without throwing, so the caller can decide to retry first. */
async function probe(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<Probe> {
  const response = await fetchImpl(url, init);
  const text = await response.text();
  let body: JsonObject | null = null;
  try {
    body = text.trim() ? (JSON.parse(text) as JsonObject) : null;
  } catch {
    body = null;
  }
  return { response, text, body };
}

async function probeWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  label: string,
): Promise<Probe> {
  if (signal?.aborted) throw new Error("Generation cancelled");
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(0, timeoutMs));
  try {
    return await probe(fetchImpl, url, { ...init, signal: controller.signal });
  } catch (error) {
    if (signal?.aborted) throw new Error("Generation cancelled");
    if (timedOut) throw new Error(`${label} timed out after ${timeoutMs}ms`);
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function jsonOf(result: Probe): JsonObject {
  if (!result.text.trim()) {
    throw new Error(`Empty response from ${result.response.url} (${result.response.status})`);
  }
  if (!result.body) {
    throw new Error(`Non-JSON response from ${result.response.url} (${result.response.status})`);
  }
  return result.body;
}

function retryAfterOf(result: Probe): number | undefined {
  return parseRetryAfter(result.response.headers.get("retry-after"));
}

/** Rate limit: kie answers HTTP 200 with `code: 429` in the body, fal with HTTP 429. Nothing was created, so retrying is free. */
function rateLimited(result: Probe): boolean {
  return result.response.status === 429 || Number(result.body?.code) === 429;
}

/** Safe to repeat (reads, uploads): rate limit or a server error. */
function transient(result: Probe): { retry: boolean; retryAfterMs?: number } {
  const status = result.response.status;
  const code = Number(result.body?.code);
  const retry = rateLimited(result) || status >= 500 || (code >= 500 && code < 600);
  return { retry, retryAfterMs: retry ? retryAfterOf(result) : undefined };
}

/** Task creation: only a rate limit (or 503, "not processed") is retried, so a paid task is never created twice. */
function notCreated(result: Probe): { retry: boolean; retryAfterMs?: number } {
  const retry = rateLimited(result) || result.response.status === 503;
  return { retry, retryAfterMs: retry ? retryAfterOf(result) : undefined };
}

/** OpenLux Gemini 3 retries: 429 and gateway/upstream errors (502, 503, 504). */
function openluxRetryable(result: Probe): { retry: boolean; retryAfterMs?: number } {
  const status = result.response.status;
  const retry = status === 429 || status === 502 || status === 503 || status === 504;
  return { retry, retryAfterMs: retry ? retryAfterOf(result) : undefined };
}

function openluxErrorDetail(result: Probe): string {
  const errObj = result.body?.error;
  if (errObj && typeof errObj === "object" && "message" in errObj) {
    return formatUnknownError((errObj as { message?: unknown }).message);
  }
  if (errObj !== undefined) return formatUnknownError(errObj);
  if (result.body?.message !== undefined) return formatUnknownError(result.body.message);
  return result.text.trim() || `HTTP ${result.response.status}`;
}

/**
 * Generates or edits images via OpenLux Gemini 3 REST API (`gemini-nano-banana-3`).
 * Supports native RGBA (`background: "transparent"`), exact pixel `imageSize` (`WIDTHxHEIGHT`),
 * hard mask inpainting (`BASE_IMAGE` + `MASK`), and `SVG_LAYERING`.
 */
export async function openluxGenerate(
  apiKey: string,
  openluxModel: string,
  job: ProviderJob,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  retry?: RetryOptions,
): Promise<GeneratedImage> {
  if (job.task === "upscale") {
    throw new Error(
      'OpenLux Discounted-Banana-1 returns 503 on task "UPSCALE". Route upscale to kie.ai (nano-banana-3-upscale).',
    );
  }
  if (job.task === "layer_decomposition") {
    throw new Error(
      'OpenLux does not support task "layer_decomposition". Route layer decomposition to kie.ai or fal.ai.',
    );
  }
  if (job.task === "segment") {
    throw new Error(
      'OpenLux does not support task "segment". Route segmentation to kie.ai or fal.ai.',
    );
  }
  if (job.maskDataUri && job.referenceDataUris.length === 0) {
    throw new Error(
      "OpenLux hard mask inpainting requires a base image in referenceDataUris[0] alongside maskDataUri.",
    );
  }

  const thinkingLevel = normalizeThinkingLevel(job.thinkingLevel);

  const parts: Array<Record<string, unknown>> = [];
  if (job.maskDataUri && job.referenceDataUris.length > 0) {
    const base = parseDataUri(job.referenceDataUris[0]!);
    const mask = parseDataUri(job.maskDataUri);
    parts.push({ text: job.prompt });
    parts.push({
      inlineData: { mimeType: base.mimeType, data: base.data },
      imageMetadata: { referenceType: "BASE_IMAGE" },
    });
    parts.push({
      inlineData: { mimeType: mask.mimeType, data: mask.data },
      imageMetadata: { referenceType: "MASK" },
    });
    for (const extraRef of job.referenceDataUris.slice(1)) {
      const ref = parseDataUri(extraRef);
      parts.push({ inlineData: { mimeType: ref.mimeType, data: ref.data } });
    }
  } else {
    for (const refUri of job.referenceDataUris) {
      const ref = parseDataUri(refUri);
      parts.push({ inlineData: { mimeType: ref.mimeType, data: ref.data } });
    }
    parts.push({ text: job.prompt });
  }

  const imageConfig: Record<string, unknown> = {
    imageSize: job.exactSize ?? job.resolution ?? "1K",
  };
  // Omit aspectRatio when exactSize (WIDTHxHEIGHT) is set so pixel dimensions take precedence.
  if (!job.exactSize && job.aspectRatio) {
    imageConfig.aspectRatio = job.aspectRatio;
  }
  if (job.background) {
    imageConfig.background = job.background.toUpperCase();
  }
  if (job.task === "svg_layering") {
    imageConfig.task = "SVG_LAYERING";
  }

  const generationConfig: Record<string, unknown> = {
    responseModalities: ["IMAGE", "TEXT"],
    imageConfig,
    // Gemini 3 accepts ONLY MINIMAL | MEDIUM | HIGH and forbids combining with thinkingBudget.
    thinkingConfig: { thinkingLevel: thinkingLevel.toUpperCase() },
  };

  const payload = {
    contents: [{ role: "user", parts }],
    generationConfig,
  };

  const defaultTimeoutMs = (job.resolution ?? "").toUpperCase() === "8K" ? 300_000 : 150_000;
  const timeoutMs = job.pollMs ?? defaultTimeoutMs;
  const url = `https://api.openlux.ai/v1beta/models/${openluxModel}:generateContent`;
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };

  const response = await retryWhile(
    () =>
      probeWithTimeout(
        fetchImpl,
        url,
        { method: "POST", headers, body: JSON.stringify(payload) },
        timeoutMs,
        signal,
        "OpenLux",
      ),
    openluxRetryable,
    retry,
  );

  if (!response.response.ok) {
    throw statusError(
      `OpenLux request failed (${response.response.status}): ${openluxErrorDetail(response)}`,
      response.response.status,
    );
  }

  const body = jsonOf(response);
  const candidates = Array.isArray(body.candidates) ? (body.candidates as Array<JsonObject>) : [];
  if (candidates.length === 0) {
    const feedback = body.promptFeedback as JsonObject | undefined;
    const blockReason = feedback?.blockReason ? ` (${formatUnknownError(feedback.blockReason)})` : "";
    throw new Error(`OpenLux returned no candidates${blockReason}`);
  }

  const first = candidates[0]!;
  const content = (first.content ?? {}) as JsonObject;
  const responseParts = Array.isArray(content.parts) ? (content.parts as Array<JsonObject>) : [];

  const rasters: Array<{ url: string; mimeType: string }> = [];
  const svgs: Array<{ url: string; mimeType: string; content: string }> = [];
  const textNotes: string[] = [];

  for (const part of responseParts) {
    if (!part || typeof part !== "object") continue;
    // Skip Gemini 3 thinking/thought trace parts completely.
    if (part.thought === true) continue;

    const inline = (part.inlineData ?? part.inline_data) as JsonObject | undefined;
    if (inline && typeof inline === "object" && typeof inline.data === "string" && inline.data.length > 0) {
      const rawMime =
        typeof inline.mimeType === "string"
          ? inline.mimeType
          : typeof inline.mime_type === "string"
            ? inline.mime_type
            : "";
      const bytes = Buffer.from(inline.data, "base64");
      const detectedMime = detectImageMime(bytes, rawMime || "image/png");
      if (rawMime.toLowerCase() === "image/svg+xml" || detectedMime === "image/svg+xml") {
        svgs.push({
          url: `data:image/svg+xml;base64,${inline.data}`,
          mimeType: "image/svg+xml",
          content: bytes.toString("utf8"),
        });
      } else {
        rasters.push({
          url: `data:${detectedMime};base64,${inline.data}`,
          mimeType: detectedMime,
        });
      }
      continue;
    }

    if (typeof part.text === "string" && part.text.trim()) {
      textNotes.push(part.text.trim());
    }
  }

  const svgContent = svgs[0]?.content;
  const primary = rasters[0] ?? (svgs[0] ? { url: svgs[0].url, mimeType: svgs[0].mimeType } : undefined);
  if (!primary) {
    const reason =
      textNotes.join(" ") ||
      (first.finishReason ? `finishReason=${formatUnknownError(first.finishReason)}` : "");
    throw new Error(`OpenLux finished without an image${reason ? `: ${reason}` : ""}`);
  }

  const extraImages =
    rasters.length > 0
      ? rasters.slice(1)
      : svgs.slice(1).map(({ url: svgUrl, mimeType }) => ({ url: svgUrl, mimeType }));

  return {
    url: primary.url,
    mimeType: primary.mimeType,
    ...(job.seed !== undefined ? { seed: job.seed } : {}),
    ...(extraImages.length > 0 ? { extraImages } : {}),
    ...(svgContent !== undefined ? { svgContent } : {}),
  };
}

function extForMime(mimeType: string): string {
  if (mimeType === "image/jpeg") return "jpg";
  if (mimeType === "image/webp") return "webp";
  return "png";
}

/**
 * Generates or edits images via OpenLux `muse-image` (`Special-Muse-1`).
 * Uses `/v1/images/generations` for create and `/v1/images/edits` when references exist.
 * Detects JPEG/WebP/PNG by magic bytes on `b64_json` or extension on URL.
 * Fails promptly on 5xx or timeout (>60s) with status attached so server fallback to fal.ai triggers reliably.
 */
export async function openluxMuseGenerate(
  apiKey: string,
  job: ProviderJob,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  retry?: RetryOptions,
): Promise<GeneratedImage> {
  if (job.maskDataUri) {
    throw new Error(
      "OpenLux muse-image does not support binary mask inpainting (maskDataUri). Route masked edits to Nano Banana 3.",
    );
  }
  const timeoutMs = job.pollMs ?? 60_000;
  const size = openluxMuseSize(job.aspectRatio, job.exactSize);
  const isEdit = job.referenceDataUris.length > 0;
  const url = isEdit
    ? "https://api.openlux.ai/v1/images/edits"
    : "https://api.openlux.ai/v1/images/generations";

  const parsedRefs = isEdit ? job.referenceDataUris.map((uri) => parseDataUri(uri)) : [];

  const buildInit = (): RequestInit => {
    if (!isEdit) {
      return {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "muse-image",
          prompt: job.prompt,
          n: 1,
          size,
          response_format: "b64_json",
        }),
      };
    }
    const form = new FormData();
    form.append("model", "muse-image");
    form.append("prompt", job.prompt);
    form.append("n", "1");
    form.append("size", size);
    form.append("response_format", "b64_json");
    const fieldName = parsedRefs.length > 1 ? "image[]" : "image";
    parsedRefs.forEach((ref, index) => {
      const bytes = Buffer.from(ref.data, "base64");
      const blob = new Blob([bytes], { type: ref.mimeType });
      form.append(fieldName, blob, `ref-${index}.${extForMime(ref.mimeType)}`);
    });
    return {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    };
  };

  // Only retry 429 on OpenLux Muse; let 5xx fail promptly so server fallback to fal.ai triggers without stall.
  const response = await retryWhile(
    () => probeWithTimeout(fetchImpl, url, buildInit(), timeoutMs, signal, "OpenLux muse-image"),
    (result) => {
      const retryable = result.response.status === 429;
      return { retry: retryable, retryAfterMs: retryable ? retryAfterOf(result) : undefined };
    },
    retry,
  );

  if (!response.response.ok) {
    throw statusError(
      `OpenLux muse-image failed (${response.response.status}): ${openluxErrorDetail(response)}`,
      response.response.status,
    );
  }

  const body = jsonOf(response);
  const items = Array.isArray(body.data) ? (body.data as Array<JsonObject>) : [];
  const resolved: Array<{ url: string; mimeType: string }> = [];

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.b64_json === "string" && item.b64_json.length > 0) {
      const bytes = Buffer.from(item.b64_json, "base64");
      const mimeType = detectImageMime(bytes, "image/png");
      resolved.push({ url: `data:${mimeType};base64,${item.b64_json}`, mimeType });
    } else if (typeof item.url === "string" && item.url.length > 0) {
      resolved.push({ url: item.url, mimeType: mimeFromUrl(item.url, "image/png") });
    }
  }

  const primary = resolved[0];
  if (!primary) {
    throw new Error("OpenLux muse-image finished without an image");
  }
  const extraImages = resolved.slice(1);
  return {
    url: primary.url,
    mimeType: primary.mimeType,
    ...(job.seed !== undefined ? { seed: job.seed } : {}),
    ...(extraImages.length > 0 ? { extraImages } : {}),
  };
}

export function falPollUrls(
  endpoint: string,
  requestId: string,
  submitted: { status_url?: string; response_url?: string },
): { statusUrl: string; resultUrl: string } {
  return {
    statusUrl: submitted.status_url || `https://queue.fal.run/${endpoint}/requests/${requestId}/status`,
    resultUrl: submitted.response_url || `https://queue.fal.run/${endpoint}/requests/${requestId}`,
  };
}

async function kieUploadReference(
  apiKey: string,
  value: string,
  index: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
  retry?: RetryOptions,
): Promise<string> {
  const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
  const uploadPath = "image-studio";
  // kie hosts the file under uploadPath/fileName, so a bare index name collides across concurrent jobs.
  const fileName = `ref-${index}-${randomUUID()}.png`;
  const isData = value.startsWith("data:");
  const url = isData
    ? "https://kieai.redpandaai.co/api/file-base64-upload"
    : "https://kieai.redpandaai.co/api/file-url-upload";
  const body = isData
    ? { base64Data: value, uploadPath, fileName }
    : { fileUrl: value, uploadPath, fileName };
  const uploaded = await retryWhile(
    () => probe(fetchImpl, url, { method: "POST", headers, body: JSON.stringify(body), signal }),
    transient,
    retry,
  );
  const payload = jsonOf(uploaded);
  const data = (payload.data ?? payload) as JsonObject;
  const hosted = String(data.downloadUrl || data.fileUrl || "");
  if (!uploaded.response.ok || !hosted) {
    throw new Error(
      formatUnknownError(payload.msg || payload.message || `kie.ai file upload failed (${uploaded.response.status})`),
    );
  }
  return hosted;
}

export async function kieGenerate(
  apiKey: string,
  kieModel: string,
  job: ProviderJob,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  retry?: RetryOptions,
): Promise<GeneratedImage> {
  if (job.task === "svg_layering") {
    throw new Error(
      'kie.ai does not support task "svg_layering". Route SVG layering to OpenLux or fal.ai.',
    );
  }
  if (job.task && kieModel !== "nano-banana-3") {
    throw new Error(`kie.ai task "${job.task}" is only supported on nano-banana-3.`);
  }
  if (job.maskDataUri && job.background === "transparent") {
    throw new Error(
      'kie.ai does not support combining maskDataUri (mask_url) with background="transparent". Use OpenLux or an opaque/auto background.',
    );
  }

  let effectiveModel = kieModel;
  if (kieModel === "nano-banana-3" && job.task) {
    if (job.task === "upscale") effectiveModel = "nano-banana-3-upscale";
    else if (job.task === "layer_decomposition") effectiveModel = "nano-banana-3-layer-decomposition";
    else if (job.task === "segment") effectiveModel = "nano-banana-3-segment";
  }

  const qwen = effectiveModel.startsWith("qwen2-1");
  const wan = effectiveModel.startsWith("wan/");
  const muse2 = effectiveModel === "muse/image-2-0";
  const nb3 = effectiveModel === "nano-banana-3" || effectiveModel.startsWith("nano-banana-3-");
  const nb3Upscale = effectiveModel === "nano-banana-3-upscale";
  const nb3Layers = effectiveModel === "nano-banana-3-layer-decomposition";
  const nb3Segment = effectiveModel === "nano-banana-3-segment";
  if (job.maskDataUri && !nb3) {
    throw new Error("kie.ai maskDataUri (mask_url) is only supported on nano-banana-3.");
  }

  const input: Record<string, unknown> = {};
  if (!nb3Upscale || job.prompt.trim().length > 0) input.prompt = job.prompt;
  // Wan's kie schema has no output_format; everything else here takes png.
  if (!wan) input.output_format = "png";
  // Only models whose kie schema lists the flag get it.
  if (kieHasNsfwChecker(effectiveModel)) input.nsfw_checker = false;
  // Wan creates 4 images by default (n = 4 unless sequential): one is what we save and pay for.
  if (wan) input.n = 1;
  // Qwen's prompt enhancer is on by default and rewrites the prompt into a fuller scene; with several
  // reference photos it turns "Image 1 is a face reference" into reference-sheet collages. Send the prompt as written.
  if (qwen) input.enhance_prompt = false;
  if (qwen && job.seed !== undefined) input.seed = job.seed;
  const exactMuse2 = muse2 && job.exactSize ? /^(\d+)\s*[x×]\s*(\d+)$/i.exec(job.exactSize.trim()) : null;
  if (exactMuse2) {
    // On kie muse/image-2-0, image_size has highest priority; omit aspect_ratio and resolution.
    input.image_size = `${exactMuse2[1]}x${exactMuse2[2]}`;
  } else {
    if (job.aspectRatio) {
      input.aspect_ratio = qwen
        ? job.aspectRatio === "4:5"
          ? "3:4"
          : job.aspectRatio
        : wan
          ? wanAspect(job.aspectRatio)
          : job.aspectRatio;
    }
    if (job.resolution) {
      if (muse2) {
        input.resolution = job.resolution.toUpperCase() === "1K" ? "1K" : "2K";
      } else {
        input.resolution = (qwen || wan) && job.resolution === "4K" ? "2K" : job.resolution;
      }
    }
    // kie rejects Wan's aspect_ratio without a resolution ("aspect_ratio requires resolution"). 2K is its documented default.
    // On kie muse/image-2-0, 1K and 2K cost the same ($0.005); default to 2K when aspect_ratio is specified.
    if ((wan || muse2) && input.aspect_ratio && !input.resolution) input.resolution = "2K";
  }
  if (nb3 && job.background && !nb3Upscale) {
    input.background = job.background;
  }
  if (nb3Layers && job.numLayers !== undefined) {
    input.num_layers = job.numLayers;
  }
  if (nb3Segment && job.segmentObjects && job.segmentObjects.length > 0) {
    input.objects = job.segmentObjects;
  }
  if (job.referenceDataUris.length > 0) {
    const urls = await Promise.all(
      job.referenceDataUris.map((value, index) => kieUploadReference(apiKey, value, index, fetchImpl, signal, retry)),
    );
    input[job.kieRefField ?? "image_input"] = urls;
  }
  if (nb3 && job.maskDataUri && job.background !== "transparent") {
    input.mask_url = await kieUploadReference(
      apiKey,
      job.maskDataUri,
      job.referenceDataUris.length,
      fetchImpl,
      signal,
      retry,
    );
  }
  const created = await retryWhile(
    () =>
      probe(fetchImpl, "https://api.kie.ai/api/v1/jobs/createTask", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ model: effectiveModel, input }),
        signal,
      }),
    notCreated,
    retry,
  );
  const createdBody = jsonOf(created);
  const createdData = (createdBody.data ?? {}) as JsonObject;
  if (!created.response.ok || (createdBody.code !== undefined && createdBody.code !== 200)) {
    throw new Error(
      formatUnknownError(
        createdBody.msg || createdBody.message || `kie.ai createTask failed (${created.response.status})`,
      ),
    );
  }
  const taskId = String(createdData.taskId || "");
  if (!taskId) throw new Error("kie.ai did not return a task id");

  const defaultPollMs = (job.resolution ?? "").toUpperCase() === "8K" ? 300_000 : 180_000;
  const pollTimeoutMs = job.pollMs ?? defaultPollMs;
  const started = Date.now();
  while (Date.now() - started < pollTimeoutMs) {
    await sleep(2500, signal);
    const status = await retryWhile(
      () =>
        probe(fetchImpl, `https://api.kie.ai/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal,
        }),
      transient,
      retry,
    );
    const payload = jsonOf(status);
    const data = (payload.data ?? {}) as JsonObject;
    const state = String(data.state || "");
    if (state === "fail") {
      throw new Error(formatUnknownError(data.failMsg || payload.msg || "kie.ai generation failed"));
    }
    if (state === "success") {
      let urls: string[] = [];
      try {
        const parsed = JSON.parse(String(data.resultJson || "{}")) as { resultUrls?: string[] };
        urls = parsed.resultUrls ?? [];
      } catch {
        urls = [];
      }
      const url = urls[0];
      if (!url) throw new Error("kie.ai finished without an image URL");
      const reportedRaw = (() => {
        try {
          return (JSON.parse(String(data.resultJson || "{}")) as { seed?: unknown }).seed;
        } catch {
          return undefined;
        }
      })();
      const reported = safeIntSeed(reportedRaw);
      const extraImages = urls.slice(1).map((u) => ({ url: u, mimeType: mimeFromUrl(u, "image/png") }));
      return {
        url,
        mimeType: mimeFromUrl(url, "image/png"),
        seed: reported ?? job.seed,
        ...(extraImages.length > 0 ? { extraImages } : {}),
      };
    }
  }
  throw new Error("kie.ai timed out while generating the image");
}

/**
 * A fal failure worth repeating as a whole job (a fresh submit + poll): HTTP 503, or fal's own
 * "downstream_service_unavailable", or a finished request that came back without an image URL. Anything else —
 * content policy, validation, timeouts — is thrown at once.
 */
function falTransientError(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  if (status === 503 || status === "503") return true;
  const text = formatUnknownError(error);
  return /\b503\b/.test(text) || text.includes("downstream_service_unavailable") || text.includes("finished without an image URL");
}

/**
 * Runs a fal job, retrying transient failures after `delaysMs` (default [3000, 8000]: at most two retries).
 * `sleep` is injectable so tests run instantly.
 */
export async function withFalRetry<T>(
  run: () => Promise<T>,
  options: { delaysMs?: number[]; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const delays = options.delaysMs ?? [3000, 8000];
  const wait = options.sleep ?? ((ms: number) => sleep(ms));
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= delays.length || !falTransientError(error)) throw error;
      await wait(delays[attempt]!);
    }
  }
}

function falHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Key ${apiKey}`,
    "Content-Type": "application/json",
  };
}

function falImages(body: JsonObject): Array<JsonObject> {
  const nested = body.data && typeof body.data === "object" ? (body.data as JsonObject) : body;
  return Array.isArray(nested.images) ? (nested.images as Array<JsonObject>) : [];
}

export async function falGenerate(
  apiKey: string,
  endpoint: string,
  job: ProviderJob,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  pollMs = 180_000,
  retry?: RetryOptions,
): Promise<GeneratedImage> {
  if (job.task === "upscale") {
    throw new Error(
      'fal.ai does not support task "upscale". Route upscale to kie.ai (nano-banana-3-upscale).',
    );
  }
  let effectiveEndpoint = endpoint;
  if (endpoint === "google/nano-banana-3" && job.task) {
    if (job.task === "svg_layering") effectiveEndpoint = "google/nano-banana-3/svg-layering";
    else if (job.task === "segment") effectiveEndpoint = "google/nano-banana-3/segment";
    else if (job.task === "layer_decomposition") effectiveEndpoint = "google/nano-banana-3/layer-decomposition";
  }

  const nb3 = effectiveEndpoint === "google/nano-banana-3" || effectiveEndpoint.startsWith("google/nano-banana-3/");
  const input: Record<string, unknown> = {
    prompt: job.prompt,
    output_format: "png",
    ...falSafetyFields(effectiveEndpoint),
  };
  if (falHasPromptExpansion(effectiveEndpoint)) input.enable_prompt_expansion = false;
  const gpt25 = effectiveEndpoint.includes("gpt-image-2.5") || effectiveEndpoint.includes("openai/gpt-image");
  const presetSize =
    gpt25 ||
    effectiveEndpoint.includes("flux-2") ||
    effectiveEndpoint.includes("seedream") ||
    effectiveEndpoint.includes("grok-imagine") ||
    effectiveEndpoint.includes("/wan/");
  const muse2 = effectiveEndpoint === "meta/muse-image-2" || effectiveEndpoint === "meta/muse-image-2/edit";
  if (gpt25) {
    input.image_size = presetImageSize(job.aspectRatio);
    input.quality = gpt25Quality(job.resolution);
    input.num_images = 1;
  } else if (presetSize) {
    input.image_size = presetImageSize(job.aspectRatio);
  } else {
    input.num_images = 1;
    const exactMatch = muse2 && job.exactSize ? /^(\d+)\s*[x×]\s*(\d+)$/i.exec(job.exactSize.trim()) : null;
    if (exactMatch) {
      input.image_size = { width: Number(exactMatch[1]), height: Number(exactMatch[2]) };
    } else if (job.aspectRatio) {
      input.aspect_ratio = job.aspectRatio;
    }
    if (job.resolution && !effectiveEndpoint.startsWith("meta/")) input.resolution = job.resolution;
  }
  if (nb3) {
    if (job.background) input.background = job.background;
    if (job.thinkingLevel !== undefined) {
      input.thinking_level = normalizeThinkingLevel(job.thinkingLevel);
    }
    if (effectiveEndpoint === "google/nano-banana-3/layer-decomposition" && job.numLayers !== undefined) {
      input.num_layers = job.numLayers;
    }
    if (effectiveEndpoint === "google/nano-banana-3/segment" && job.segmentObjects && job.segmentObjects.length > 0) {
      input.objects = job.segmentObjects;
    }
    if (job.maskDataUri) {
      input.mask_url = job.maskDataUri;
    }
  }
  if (job.referenceDataUris.length > 0) {
    input.image_urls = job.referenceDataUris;
  }
  if (job.seed !== undefined && !effectiveEndpoint.startsWith("meta/")) input.seed = job.seed;

  // fal bills a finished request, and a request refused at submit was never queued: 429 and gateway errors are safe to repeat.
  const submitted = await retryWhile(
    () =>
      probe(fetchImpl, `https://queue.fal.run/${effectiveEndpoint}`, {
        method: "POST",
        headers: falHeaders(apiKey),
        body: JSON.stringify(input),
        signal,
      }),
    (result) => {
      const status = result.response.status;
      const retryable = status === 429 || status === 502 || status === 503 || status === 504;
      return { retry: retryable, retryAfterMs: retryable ? retryAfterOf(result) : undefined };
    },
    retry,
  );
  const submittedBody = jsonOf(submitted);
  const requestId = String(submittedBody.request_id || "");
  if (!submitted.response.ok || !requestId) {
    throw new Error(
      `fal.ai submit failed (${submitted.response.status}): ${formatUnknownError(submittedBody.detail || submittedBody.error || submittedBody)}`,
    );
  }
  const { statusUrl, resultUrl } = falPollUrls(effectiveEndpoint, requestId, {
    status_url: typeof submittedBody.status_url === "string" ? submittedBody.status_url : undefined,
    response_url: typeof submittedBody.response_url === "string" ? submittedBody.response_url : undefined,
  });
  const started = Date.now();
  let completed = false;
  const effectivePollMs = (job.resolution ?? "").toUpperCase() === "8K" && pollMs === 180_000 ? 300_000 : pollMs;
  const timeoutMs = job.pollMs ?? effectivePollMs;
  while (Date.now() - started < timeoutMs) {
    const remain = timeoutMs - (Date.now() - started);
    if (remain <= 0) break;
    await sleep(Math.min(2000, remain), signal);
    const status = await retryWhile(
      () => probe(fetchImpl, statusUrl, { headers: falHeaders(apiKey), signal }),
      transient,
      retry,
    );
    const statusBody = jsonOf(status);
    if (!status.response.ok) {
      throw new Error(
        `fal.ai status failed (${status.response.status}): ${formatUnknownError(statusBody.detail || statusBody.error || statusBody)}`,
      );
    }
    if (statusBody.status === "FAILED" || (statusBody.status === "COMPLETED" && statusBody.error)) {
      throw new Error(
        `fal.ai generation failed: ${formatUnknownError(statusBody.error || statusBody.detail || "fal.ai generation failed")}`,
      );
    }
    if (statusBody.status === "COMPLETED") {
      completed = true;
      break;
    }
  }
  if (!completed) {
    throw new Error("fal.ai timed out while generating the image");
  }
  const result = await retryWhile(
    () => probe(fetchImpl, resultUrl, { headers: falHeaders(apiKey), signal }),
    transient,
    retry,
  );
  const resultBody = jsonOf(result);
  const nested = resultBody.data && typeof resultBody.data === "object" ? (resultBody.data as JsonObject) : resultBody;
  const images = falImages(resultBody);
  const image = images[0];
  const url = image && typeof image.url === "string" ? image.url : "";
  if (!url) {
    throw new Error(
      `fal.ai finished without an image URL: ${formatUnknownError(resultBody.detail || resultBody.error || resultBody)}`,
    );
  }
  const extraImages = images
    .slice(1)
    .filter((entry) => typeof entry.url === "string" && entry.url.length > 0)
    .map((entry) => ({
      url: String(entry.url),
      mimeType: typeof entry.content_type === "string" ? entry.content_type : mimeFromUrl(String(entry.url), "image/png"),
    }));
  const svgContent = typeof nested.svg === "string" ? nested.svg : undefined;
  const rawSeed = nested.seed ?? resultBody.seed;
  const falSeed = safeIntSeed(rawSeed);
  return {
    url,
    mimeType: typeof image.content_type === "string" ? image.content_type : mimeFromUrl(url, "image/png"),
    seed: falSeed ?? job.seed,
    ...(extraImages.length > 0 ? { extraImages } : {}),
    ...(svgContent !== undefined ? { svgContent } : {}),
  };
}
