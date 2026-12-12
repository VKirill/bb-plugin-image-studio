import type { SpriteAtlas, SpriteAtlasFrame } from "./studio.ts";

/**
 * Pure RGBA pixel buffer slicing, quadrant extraction, sprite atlas generation,
 * and alpha-to-mask conversion. Zero Node I/O, zero external runtime dependencies.
 */

/** 8-bit interleaved RGBA pixel buffer, row-major. */
export type Rgba = {
  data: Uint8Array;
  width: number;
  height: number;
};

export type AlphaBox = {
  x: number;
  y: number;
  width: number;
  height: number;
  area: number;
};

export type AlphaComponent = AlphaBox & {
  image: Rgba;
};

export type SliceAlphaOptions = {
  /** Pixels with `alpha > threshold` are treated as opaque (default: 8). */
  threshold?: number;
  /** Connected components with fewer than `minPixels` opaque pixels are ignored (default: 16). */
  minPixels?: number;
  /** Pixel neighborhood connectivity: 8 (default) or 4. */
  connectivity?: 4 | 8;
  /** Optional clamped padding in pixels around each cropped component (default: 0). */
  padding?: number;
  /** Y-band tolerance in pixels for row-major reading order. Auto-derived from median height if omitted. */
  rowTolerance?: number;
};

export type SliceQuadrantsOptions = {
  /** Pixels with `alpha > threshold` are treated as opaque (default: 8). */
  threshold?: number;
  /** Optional clamped padding in pixels inside each quadrant (default: 0). */
  padding?: number;
};

export type QuadrantName = "top" | "front" | "side" | "back";

export type QuadrantSlice = Rgba & {
  /** Trimmed bounding box in full-sheet coordinates. */
  box: AlphaBox;
};

export type OrthoQuadrants = Record<QuadrantName, QuadrantSlice>;

export type BuildSpriteAtlasOptions = {
  animationName?: string;
  framePrefix?: string;
  pivot?: { x: number; y: number };
};

export type ExtractAlphaMaskOptions = {
  /** When set, produces a hard binary mask (`alpha > binaryThreshold ? 255 : 0`); otherwise preserves exact 0..255 alpha. */
  binaryThreshold?: number;
};

function assertValidRgba(image: Rgba): void {
  if (!Number.isInteger(image.width) || image.width <= 0) {
    throw new Error(`Invalid RGBA width: ${image.width}`);
  }
  if (!Number.isInteger(image.height) || image.height <= 0) {
    throw new Error(`Invalid RGBA height: ${image.height}`);
  }
  const required = image.width * image.height * 4;
  if (image.data.length < required) {
    throw new Error(
      `RGBA buffer too small: got ${image.data.length} bytes, need at least ${required} for ${image.width}x${image.height}.`,
    );
  }
}

/** Crops a rectangular region from an RGBA buffer without mutating the source. */
export function cropRgba(image: Rgba, x: number, y: number, width: number, height: number): Rgba {
  assertValidRgba(image);
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > image.width ||
    y + height > image.height
  ) {
    throw new Error(
      `Crop rectangle (${x}, ${y}, ${width}x${height}) is out of bounds for ${image.width}x${image.height}.`,
    );
  }

  const out = new Uint8Array(width * height * 4);
  const srcStride = image.width * 4;
  const dstStride = width * 4;
  for (let row = 0; row < height; row++) {
    const srcStart = (y + row) * srcStride + x * 4;
    out.set(image.data.subarray(srcStart, srcStart + dstStride), row * dstStride);
  }
  return { data: out, width, height };
}

/** Computes the tight bounding box of pixels with `alpha > threshold`, or null when empty. */
export function alphaBounds(image: Rgba, threshold = 8): AlphaBox | null {
  assertValidRgba(image);
  const { data, width, height } = image;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let area = 0;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[rowOffset + x * 4 + 3]! <= threshold) continue;
      area++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (area === 0) return null;
  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
    area,
  };
}

function medianValue(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function sortReadingOrder(boxes: AlphaBox[], explicitTolerance?: number): AlphaBox[] {
  if (boxes.length <= 1) return boxes;

  const tolerance =
    explicitTolerance !== undefined
      ? Math.max(0, explicitTolerance)
      : Math.max(4, Math.floor(medianValue(boxes.map((b) => b.height)) * 0.5));

  const byCenterY = [...boxes].sort((a, b) => {
    const cyA = a.y + a.height / 2;
    const cyB = b.y + b.height / 2;
    if (cyA !== cyB) return cyA - cyB;
    return a.x - b.x;
  });

  type RowBand = {
    anchorY: number;
    centerSum: number;
    items: AlphaBox[];
  };

  const rows: RowBand[] = [];
  for (const box of byCenterY) {
    const boxCenterY = box.y + box.height / 2;
    const current = rows[rows.length - 1];
    if (!current) {
      rows.push({ anchorY: box.y, centerSum: boxCenterY, items: [box] });
      continue;
    }

    const rowCenterY = current.centerSum / current.items.length;
    const sameRow =
      Math.abs(boxCenterY - rowCenterY) <= tolerance || Math.abs(box.y - current.anchorY) <= tolerance;

    if (sameRow) {
      current.items.push(box);
      current.centerSum += boxCenterY;
      if (box.y < current.anchorY) current.anchorY = box.y;
    } else {
      rows.push({ anchorY: box.y, centerSum: boxCenterY, items: [box] });
    }
  }

  rows.sort((a, b) => a.centerSum / a.items.length - b.centerSum / b.items.length);

  const ordered: AlphaBox[] = [];
  for (const row of rows) {
    row.items.sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
    ordered.push(...row.items);
  }
  return ordered;
}

const OFFSETS_4: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const OFFSETS_8: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
];

/**
 * Finds connected opaque components (`alpha > threshold`, ignoring noise `< minPixels`),
 * sorts them in row-major reading order with Y-band tolerance, and returns bounding boxes
 * plus cropped RGBA buffers.
 */
export function sliceAlphaComponents(image: Rgba, options: SliceAlphaOptions = {}): AlphaComponent[] {
  assertValidRgba(image);
  const threshold = options.threshold ?? 8;
  const minPixels = options.minPixels ?? 16;
  const padding = Math.max(0, Math.floor(options.padding ?? 0));
  const offsets = options.connectivity === 4 ? OFFSETS_4 : OFFSETS_8;

  const { data, width, height } = image;
  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const rawBoxes: AlphaBox[] = [];

  for (let start = 0; start < total; start++) {
    if (visited[start] !== 0) continue;
    if (data[start * 4 + 3]! <= threshold) continue;

    visited[start] = 1;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;

    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    let area = 0;

    while (head < tail) {
      const idx = queue[head++]!;
      const y = (idx / width) | 0;
      const x = idx - y * width;
      area++;

      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      for (let k = 0; k < offsets.length; k++) {
        const nx = x + offsets[k]![0];
        const ny = y + offsets[k]![1];
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nIdx = ny * width + nx;
        if (visited[nIdx] !== 0) continue;
        if (data[nIdx * 4 + 3]! <= threshold) continue;
        visited[nIdx] = 1;
        queue[tail++] = nIdx;
      }
    }

    if (area < minPixels) continue;

    const x0 = Math.max(0, minX - padding);
    const y0 = Math.max(0, minY - padding);
    const x1 = Math.min(width - 1, maxX + padding);
    const y1 = Math.min(height - 1, maxY + padding);

    rawBoxes.push({
      x: x0,
      y: y0,
      width: x1 - x0 + 1,
      height: y1 - y0 + 1,
      area,
    });
  }

  const ordered = sortReadingOrder(rawBoxes, options.rowTolerance);
  return ordered.map((box) => ({
    ...box,
    image: cropRgba(image, box.x, box.y, box.width, box.height),
  }));
}

/**
 * Splits a 2x2 orthographic turnaround sheet (`TOP` top-left, `FRONT` top-right,
 * `SIDE` bottom-left, `BACK` bottom-right) into four cleanly alpha-trimmed RGBA slices.
 */
export function sliceQuadrants2x2(image: Rgba, options: SliceQuadrantsOptions = {}): OrthoQuadrants {
  assertValidRgba(image);
  if (image.width < 2 || image.height < 2) {
    throw new Error(`2x2 quadrant sheet must be at least 2x2 pixels (got ${image.width}x${image.height}).`);
  }

  const threshold = options.threshold ?? 8;
  const padding = Math.max(0, Math.floor(options.padding ?? 0));
  const midX = Math.floor(image.width / 2);
  const midY = Math.floor(image.height / 2);

  const regions: Record<QuadrantName, { x: number; y: number; w: number; h: number }> = {
    top: { x: 0, y: 0, w: midX, h: midY },
    front: { x: midX, y: 0, w: image.width - midX, h: midY },
    side: { x: 0, y: midY, w: midX, h: image.height - midY },
    back: { x: midX, y: midY, w: image.width - midX, h: image.height - midY },
  };

  const extract = (name: QuadrantName): QuadrantSlice => {
    const region = regions[name];
    const quad = cropRgba(image, region.x, region.y, region.w, region.h);
    const bounds = alphaBounds(quad, threshold);
    if (!bounds) {
      throw new Error(`Quadrant "${name}" is empty (no pixels with alpha > ${threshold}).`);
    }

    const x0 = Math.max(0, bounds.x - padding);
    const y0 = Math.max(0, bounds.y - padding);
    const x1 = Math.min(quad.width - 1, bounds.x + bounds.width - 1 + padding);
    const y1 = Math.min(quad.height - 1, bounds.y + bounds.height - 1 + padding);
    const trimmed = cropRgba(quad, x0, y0, x1 - x0 + 1, y1 - y0 + 1);

    return {
      ...trimmed,
      box: {
        x: region.x + x0,
        y: region.y + y0,
        width: trimmed.width,
        height: trimmed.height,
        area: bounds.area,
      },
    };
  };

  return {
    top: extract("top"),
    front: extract("front"),
    side: extract("side"),
    back: extract("back"),
  };
}

/**
 * Builds a TexturePacker JSON Hash sprite atlas compatible with Phaser 3, PixiJS, and Godot.
 */
export function buildSpriteAtlas(
  boxes: readonly Pick<AlphaBox, "x" | "y" | "width" | "height">[],
  imageName: string,
  size: { width: number; height: number },
  fps = 8,
  options: BuildSpriteAtlasOptions = {},
): SpriteAtlas {
  const cleanName = imageName.trim();
  if (!cleanName) throw new Error("Sprite atlas imageName must be non-empty.");
  if (!Number.isInteger(size.width) || size.width <= 0 || !Number.isInteger(size.height) || size.height <= 0) {
    throw new Error(`Invalid sprite atlas image size: ${size.width}x${size.height}.`);
  }
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new Error(`Invalid sprite atlas fps: ${fps}.`);
  }

  const animationName = options.animationName?.trim() || "default";
  const framePrefix = options.framePrefix?.trim() || "frame";
  const pivot = options.pivot ?? { x: 0.5, y: 1 };
  const padWidth = Math.max(2, String(Math.max(0, boxes.length - 1)).length);

  const frames: Record<string, SpriteAtlasFrame> = {};
  const frameNames: string[] = [];

  boxes.forEach((box, idx) => {
    const key = `${framePrefix}_${String(idx).padStart(padWidth, "0")}`;
    frameNames.push(key);
    frames[key] = {
      frame: { x: box.x, y: box.y, w: box.width, h: box.height },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: box.width, h: box.height },
      sourceSize: { w: box.width, h: box.height },
      pivot,
    };
  });

  return {
    frames,
    animations: {
      [animationName]: frameNames,
    },
    meta: {
      app: "bb-plugin-image-studio",
      version: "2.0",
      image: cleanName,
      format: "RGBA8888",
      size: { w: size.width, h: size.height },
      scale: "1",
      fps,
    },
  };
}

/**
 * Converts a native RGBA alpha channel directly into an opaque grayscale mask buffer
 * (white = opaque, black = transparent) for PBR decals and alpha masking.
 */
export function extractAlphaMask(image: Rgba, options: ExtractAlphaMaskOptions = {}): Rgba {
  assertValidRgba(image);
  const { data, width, height } = image;
  const out = new Uint8Array(width * height * 4);
  const binaryThreshold = options.binaryThreshold;

  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3]!;
    const value = binaryThreshold === undefined ? alpha : alpha > binaryThreshold ? 255 : 0;
    out[i] = value;
    out[i + 1] = value;
    out[i + 2] = value;
    out[i + 3] = 255;
  }

  return { data: out, width, height };
}
