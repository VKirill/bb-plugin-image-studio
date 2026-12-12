import { createRequire } from "node:module";

type SharpFn = typeof import("sharp");

let sharpCached: SharpFn | null | undefined;

function loadSharp(): SharpFn | null {
  if (sharpCached !== undefined) return sharpCached;
  try {
    const req = createRequire(import.meta.url);
    sharpCached = req(["sh", "arp"].join("")) as SharpFn;
  } catch {
    sharpCached = null;
  }
  return sharpCached;
}

type VipsImage = { webpsaveBuffer(options: { Q: number }): Uint8Array; delete(): void };
type Vips = {
  Image: { thumbnailBuffer(bytes: Uint8Array, width: number, options: { height: number; size: "down" }): VipsImage };
};

let vipsCached: Promise<Vips | null> | undefined;

/** WebAssembly libvips: BB installs git plugins with --omit=optional, which drops sharp's native binaries. */
function loadVips(): Promise<Vips | null> {
  vipsCached ??= (async () => {
    try {
      const req = createRequire(import.meta.url);
      const init = req(["wasm", "vips"].join("-")) as () => Promise<Vips>;
      return await init();
    } catch {
      return null;
    }
  })();
  return vipsCached;
}

export async function encodeWebpWasm(
  bytes: Buffer,
  options: { maxEdge: number; quality: number },
): Promise<Buffer> {
  const vips = await loadVips();
  if (!vips) return bytes;
  try {
    const image = vips.Image.thumbnailBuffer(bytes, options.maxEdge, { height: options.maxEdge, size: "down" });
    try {
      return Buffer.from(image.webpsaveBuffer({ Q: options.quality }));
    } finally {
      image.delete();
    }
  } catch {
    return bytes;
  }
}

export function sniffImageMime(bytes: Buffer): string {
  if (
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 6 && bytes.toString("ascii", 0, 3) === "GIF") {
    return "image/gif";
  }
  return "application/octet-stream";
}

function pngSize(bytes: Buffer): { width: number; height: number } | null {
  if (sniffImageMime(bytes) !== "image/png" || bytes.length < 24) return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height) return null;
  return { width, height };
}

function jpegSize(bytes: Buffer): { width: number; height: number } | null {
  if (sniffImageMime(bytes) !== "image/jpeg" || bytes.length < 4) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    // Skip padding 0xFF bytes.
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) return null;
    const marker = bytes[offset]!;
    offset++;
    // Standalone markers: SOI/D8 already consumed, EOI/D9, RST0-7, TEM/01.
    if (marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
    if (offset + 2 > bytes.length) return null;
    const length = bytes.readUInt16BE(offset);
    if (length < 2) return null;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (offset + 7 > bytes.length) return null;
      const height = bytes.readUInt16BE(offset + 3);
      const width = bytes.readUInt16BE(offset + 5);
      if (!width || !height) return null;
      return { width, height };
    }
    offset += length;
  }
  return null;
}

function webpSize(bytes: Buffer): { width: number; height: number } | null {
  if (sniffImageMime(bytes) !== "image/webp" || bytes.length < 30) return null;
  const chunk = bytes.toString("ascii", 12, 16);
  if (chunk === "VP8 ") {
    if (bytes.length < 30) return null;
    const width = bytes.readUInt16LE(26) & 0x3fff;
    const height = bytes.readUInt16LE(28) & 0x3fff;
    if (!width || !height) return null;
    return { width, height };
  }
  if (chunk === "VP8L") {
    if (bytes.length < 25) return null;
    if (bytes[20] !== 0x2f) return null;
    const bits = bytes.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    if (!width || !height) return null;
    return { width, height };
  }
  if (chunk === "VP8X") {
    if (bytes.length < 30) return null;
    const width = (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)) + 1;
    const height = (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) + 1;
    if (!width || !height) return null;
    return { width, height };
  }
  return null;
}

export async function encodeWebp(
  bytes: Buffer,
  options: { maxEdge: number; quality: number },
): Promise<Buffer> {
  const sharp = loadSharp();
  if (!sharp) return encodeWebpWasm(bytes, options);
  try {
    return await sharp(bytes)
      .rotate()
      .resize({
        width: options.maxEdge,
        height: options.maxEdge,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: options.quality, effort: 4 })
      .toBuffer();
  } catch {
    return bytes;
  }
}

export const WEBP_FULL = { maxEdge: 1600, quality: 78 } as const;
export const WEBP_THUMB = { maxEdge: 480, quality: 70 } as const;

export async function imageSize(bytes: Buffer): Promise<{ width: number; height: number } | null> {
  const sharp = loadSharp();
  if (sharp) {
    try {
      const meta = await sharp(bytes).metadata();
      if (meta.width && meta.height) return { width: meta.width, height: meta.height };
    } catch {
      // Fall through to pure-TS header parse.
    }
  }
  return pngSize(bytes) ?? jpegSize(bytes) ?? webpSize(bytes);
}
