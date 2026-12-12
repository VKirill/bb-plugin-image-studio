#!/usr/bin/env python3
"""2.5D Voxel Sprite-Stacking CLI for Image Studio.

Carves a 3D voxel volume from a 2x2 transparent RGBA orthographic turnaround sheet
(TOP, FRONT, SIDE, BACK) or a directory of 4 separate PNGs, colors surface voxels
from the nearest visible orthographic view, computes 3D normal vectors, and outputs:
  - slices.png     (horizontal RGBA slice strip, bottom slice left -> top slice right)
  - normals.png    (matching horizontal RGBA normal strip)
  - manifest.json  (dimensions, slice count, voxel count, file paths)
  - viewer.html    (zero-dependency interactive HTML5 turntable viewer)

Usage:
  python3 sprite_stack.py <ortho_sheet_or_dir> <out_dir> [--slices 24] [--size 64]
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys
from pathlib import Path
from typing import Any


def _import_imaging_deps() -> tuple[Any, Any]:
    missing: list[str] = []
    np_mod: Any = None
    image_cls: Any = None
    try:
        import numpy as np_mod  # type: ignore[no-redef]
    except ImportError:
        missing.append("numpy")
    try:
        from PIL import Image as image_cls  # type: ignore[no-redef]
    except ImportError:
        missing.append("pillow")
    if missing:
        sys.stderr.write(
            f"Error: Missing required Python package(s): {', '.join(missing)}.\n"
            f"Install them with: pip install {' '.join(missing)}\n"
        )
        raise SystemExit(2)
    return np_mod, image_cls


def _trim_alpha(img: Any, np: Any, threshold: int, label: str) -> Any:
    rgba = img.convert("RGBA")
    arr = np.asarray(rgba)
    mask = arr[:, :, 3] > threshold
    if not np.any(mask):
        raise ValueError(f'View "{label}" has no opaque pixels above alpha threshold {threshold}.')
    ys, xs = np.where(mask)
    return rgba.crop((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1))


def _load_views(input_path: Path, np: Any, Image: Any, threshold: int) -> dict[str, Any]:
    if not input_path.exists():
        raise FileNotFoundError(f"Input path does not exist: {input_path}")

    if input_path.is_dir():
        candidates = {p.stem.lower(): p for p in input_path.iterdir() if p.is_file() and p.suffix.lower() == ".png"}
        mapping = {
            "top": ("top", "top-down", "top_down"),
            "front": ("front",),
            "side": ("side", "right", "right-side", "right_side"),
            "back": ("back",),
        }
        views: dict[str, Any] = {}
        for key, aliases in mapping.items():
            found = next((candidates[a] for a in aliases if a in candidates), None)
            if found is None:
                raise FileNotFoundError(
                    f'Missing "{key}.png" in directory {input_path} (accepted names: {", ".join(aliases)}).'
                )
            with Image.open(found) as opened:
                views[key] = _trim_alpha(opened, np, threshold, key)
        return views

    with Image.open(input_path) as sheet:
        rgba = sheet.convert("RGBA")
        w, h = rgba.size
        if w < 2 or h < 2:
            raise ValueError(f"2x2 sheet must be at least 2x2 pixels (got {w}x{h}).")
        mx, my = w // 2, h // 2
        quads = {
            "top": rgba.crop((0, 0, mx, my)),
            "front": rgba.crop((mx, 0, w, my)),
            "side": rgba.crop((0, my, mx, h)),
            "back": rgba.crop((mx, my, w, h)),
        }
        return {k: _trim_alpha(v, np, threshold, k) for k, v in quads.items()}


def _fit_view(img: Any, target_w: int, target_h: int, Image: Any, *, align_bottom: bool) -> Any:
    sw, sh = img.size
    scale = min(target_w / sw, target_h / sh)
    nw = max(1, min(target_w, int(round(sw * scale))))
    nh = max(1, min(target_h, int(round(sh * scale))))
    NEAREST = getattr(getattr(Image, "Resampling", Image), "NEAREST")
    resized = img.resize((nw, nh), NEAREST)
    canvas = Image.new("RGBA", (target_w, target_h), (0, 0, 0, 0))
    ox = (target_w - nw) // 2
    oy = (target_h - nh) if align_bottom else (target_h - nh) // 2
    canvas.paste(resized, (ox, oy))
    return canvas


def _ray_distances(occ: Any, axis: int, reverse: bool, np: Any) -> Any:
    """Computes distance in voxels from the nearest empty cell along `axis`."""
    n = occ.shape[axis]
    out = np.zeros(occ.shape, dtype=np.int32)
    indices = range(n - 1, -1, -1) if reverse else range(n)
    prev = np.zeros(occ.shape[:axis] + occ.shape[axis + 1 :], dtype=np.int32)
    for i in indices:
        slc = [slice(None)] * 3
        slc[axis] = i
        cur = occ[tuple(slc)]
        prev = np.where(cur, prev + 1, 0)
        out[tuple(slc)] = prev
    return out


def _compute_normals(occ: Any, np: Any) -> Any:
    """Computes smoothed outward 3D unit normals encoded as OpenGL RGBA uint8."""
    f = occ.astype(np.float32)
    # Separable 3x3x3 box filter on padded occupancy for clean angled surface normals
    p = np.pad(f, 1, mode="constant", constant_values=0.0)
    sx = p[:, :, :-2] + p[:, :, 1:-1] + p[:, :, 2:]
    sxy = sx[:, :-2, :] + sx[:, 1:-1, :] + sx[:, 2:, :]
    smooth = (sxy[:-2, :, :] + sxy[1:-1, :, :] + sxy[2:, :, :]) / 27.0

    sp = np.pad(smooth, 1, mode="constant", constant_values=0.0)
    # Outward gradient points from occupied (1) to empty (0)
    nx = sp[1:-1, 1:-1, :-2] - sp[1:-1, 1:-1, 2:]
    ny = sp[1:-1, :-2, 1:-1] - sp[1:-1, 2:, 1:-1]
    nz = sp[:-2, 1:-1, 1:-1] - sp[2:, 1:-1, 1:-1]

    mag = np.sqrt(nx * nx + ny * ny + nz * nz)
    valid = mag > 1e-6
    nx = np.where(valid, nx / np.where(valid, mag, 1.0), 0.0)
    ny = np.where(valid, ny / np.where(valid, mag, 1.0), 0.0)
    nz = np.where(valid, nz / np.where(valid, mag, 1.0), 1.0)

    normals = np.zeros(occ.shape + (4,), dtype=np.uint8)
    normals[:, :, :, 0] = np.clip(np.round((nx * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    normals[:, :, :, 1] = np.clip(np.round((ny * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    normals[:, :, :, 2] = np.clip(np.round((nz * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    normals[:, :, :, 3] = np.where(occ, 255, 0).astype(np.uint8)
    return normals


def _carve_voxels(
    views: dict[str, Any],
    size: int,
    slices: int,
    threshold: int,
    np: Any,
    Image: Any,
) -> tuple[Any, Any, bool, int]:
    top_img = _fit_view(views["top"], size, size, Image, align_bottom=False)
    front_img = _fit_view(views["front"], size, slices, Image, align_bottom=True)
    side_img = _fit_view(views["side"], size, slices, Image, align_bottom=True)
    back_img = _fit_view(views["back"], size, slices, Image, align_bottom=True)

    # Coordinate convention:
    #   x in [0..size-1]: left -> right
    #   y in [0..size-1]: back (0) -> front (size-1)
    #   z in [0..slices-1]: bottom (0) -> top (slices-1)
    top_arr = np.asarray(top_img, dtype=np.uint8)  # [y, x, 4]
    front_arr = np.asarray(front_img, dtype=np.uint8)[::-1, :, :]  # [z, x, 4]
    back_arr = np.asarray(back_img, dtype=np.uint8)[::-1, ::-1, :]  # flipped X -> [z, x, 4]
    side_raw = np.asarray(side_img, dtype=np.uint8)[::-1, :, :]  # [z, y, 4]

    top_mask = top_arr[:, :, 3] > threshold
    front_mask = front_arr[:, :, 3] > threshold
    back_mask = back_arr[:, :, 3] > threshold
    side_mask_a = side_raw[:, :, 3] > threshold
    side_mask_b = side_mask_a[:, ::-1]

    # Auto-align side orientation against TOP's Y-profile
    top_y_prof = top_mask.any(axis=1)
    overlap_a = int(np.sum(top_y_prof & side_mask_a.any(axis=0)))
    overlap_b = int(np.sum(top_y_prof & side_mask_b.any(axis=0)))
    side_flipped = overlap_b > overlap_a
    side_arr = side_raw[:, ::-1, :] if side_flipped else side_raw
    side_mask = side_mask_b if side_flipped else side_mask_a

    # Visual hull intersection
    occ = top_mask[None, :, :] & front_mask[:, None, :] & back_mask[:, None, :] & side_mask[:, :, None]
    if not np.any(occ):
        occ = top_mask[None, :, :] & (front_mask[:, None, :] | back_mask[:, None, :]) & side_mask[:, :, None]
    if not np.any(occ):
        occ = top_mask[None, :, :] & (front_mask[:, None, :] | back_mask[:, None, :])
    if not np.any(occ):
        raise ValueError("Voxel carving produced an empty volume; check orthographic view alignment.")

    # Compute ray distance to each visible orthographic surface
    big = 1_000_000
    d_top = np.where(top_mask[None, :, :], _ray_distances(occ, axis=0, reverse=True, np=np), big)
    d_front = np.where(front_mask[:, None, :], _ray_distances(occ, axis=1, reverse=True, np=np), big)
    d_back = np.where(back_mask[:, None, :], _ray_distances(occ, axis=1, reverse=False, np=np), big)
    d_right = np.where(side_mask[:, :, None], _ray_distances(occ, axis=2, reverse=True, np=np), big)
    d_left = np.where(side_mask[:, :, None], _ray_distances(occ, axis=2, reverse=False, np=np), big)

    dists = np.stack([d_top, d_front, d_back, d_right, d_left], axis=0)
    best = np.argmin(dists, axis=0)

    c_top = np.broadcast_to(top_arr[None, :, :, :], (slices, size, size, 4))
    c_front = np.broadcast_to(front_arr[:, None, :, :], (slices, size, size, 4))
    c_back = np.broadcast_to(back_arr[:, None, :, :], (slices, size, size, 4))
    c_side = np.broadcast_to(side_arr[:, :, None, :], (slices, size, size, 4))

    colors = np.zeros((slices, size, size, 4), dtype=np.uint8)
    colors = np.where((best == 0)[..., None], c_top, colors)
    colors = np.where((best == 1)[..., None], c_front, colors)
    colors = np.where((best == 2)[..., None], c_back, colors)
    colors = np.where(((best == 3) | (best == 4))[..., None], c_side, colors)

    colors[:, :, :, 3] = np.where(occ, 255, 0).astype(np.uint8)
    colors = np.where(occ[..., None], colors, 0).astype(np.uint8)

    normals = _compute_normals(occ, np)
    return colors, normals, side_flipped, int(occ.sum())


def _pack_strip(volume: Any, np: Any, Image: Any) -> Any:
    """Packs (slices, size, size, 4) into a horizontal strip (size, size * slices, 4)."""
    slices, height, width, _ = volume.shape
    # Transpose (slices, y, x, 4) -> (y, slices, x, 4) -> (y, slices * x, 4)
    strip = volume.transpose(1, 0, 2, 3).reshape(height, slices * width, 4)
    return Image.fromarray(strip, mode="RGBA")


def _encode_png_data_uri(path: Path) -> str:
    encoded = base64.b64encode(path.read_bytes()).decode("ascii")
    return f"data:image/png;base64,{encoded}"


def _build_viewer_html(
    slice_size: int,
    slice_count: int,
    slices_data_uri: str,
    normals_data_uri: str,
) -> str:
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Sprite Stack Turntable ({slice_size}x{slice_size} x {slice_count})</title>
<style>
  :root {{ color-scheme: dark; }}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0;
    min-height: 100vh;
    background: radial-gradient(circle at 50% 35%, #232733 0%, #111318 70%);
    color: #e6e9f2;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
    padding: 16px;
  }}
  canvas {{
    background: repeating-conic-gradient(#1a1d26 0% 25%, #161922 0% 50%) 50% / 24px 24px;
    border: 1px solid #2e3446;
    border-radius: 12px;
    cursor: grab;
    touch-action: none;
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
  }}
  canvas:active {{ cursor: grabbing; }}
  .controls {{
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 12px;
    padding: 10px 16px;
    background: rgba(22, 25, 34, 0.9);
    border: 1px solid #2e3446;
    border-radius: 10px;
    font-size: 13px;
  }}
  label {{ display: inline-flex; align-items: center; gap: 6px; }}
  button {{
    background: #2b3145;
    color: #f0f3fa;
    border: 1px solid #3f4864;
    border-radius: 6px;
    padding: 5px 10px;
    cursor: pointer;
    font-size: 13px;
  }}
  button:hover {{ background: #37405a; }}
  .meta {{ opacity: 0.72; font-size: 12px; }}
</style>
</head>
<body>
  <canvas id="stage" width="512" height="512"></canvas>
  <div class="controls">
    <button id="toggleSpin" type="button">Pause</button>
    <button id="toggleMode" type="button">Mode: Color</button>
    <label>Zoom <input id="zoom" type="range" min="2" max="10" step="0.5" value="4.5" /></label>
    <label>Spread <input id="spread" type="range" min="0.5" max="3" step="0.1" value="1.2" /></label>
    <label>Tilt <input id="tilt" type="range" min="0.35" max="1" step="0.05" value="0.6" /></label>
  </div>
  <div class="meta">Drag horizontally to rotate · {slice_size}×{slice_size} px · {slice_count} slices</div>
  <script>
    const SLICE_SIZE = {slice_size};
    const SLICE_COUNT = {slice_count};
    const SRC_COLOR = "{slices_data_uri}";
    const SRC_NORMAL = "{normals_data_uri}";

    const canvas = document.getElementById("stage");
    const ctx = canvas.getContext("2d");
    const zoomEl = document.getElementById("zoom");
    const spreadEl = document.getElementById("spread");
    const tiltEl = document.getElementById("tilt");
    const spinBtn = document.getElementById("toggleSpin");
    const modeBtn = document.getElementById("toggleMode");

    const colorImg = new Image();
    const normalImg = new Image();
    colorImg.src = SRC_COLOR;
    normalImg.src = SRC_NORMAL;

    let angle = 0.6;
    let spinning = true;
    let showNormals = false;
    let dragging = false;
    let lastX = 0;

    spinBtn.addEventListener("click", () => {{
      spinning = !spinning;
      spinBtn.textContent = spinning ? "Pause" : "Spin";
    }});

    modeBtn.addEventListener("click", () => {{
      showNormals = !showNormals;
      modeBtn.textContent = showNormals ? "Mode: Normals" : "Mode: Color";
    }});

    canvas.addEventListener("pointerdown", (e) => {{
      dragging = true;
      lastX = e.clientX;
      canvas.setPointerCapture(e.pointerId);
    }});

    canvas.addEventListener("pointermove", (e) => {{
      if (!dragging) return;
      const dx = e.clientX - lastX;
      lastX = e.clientX;
      angle += dx * 0.015;
    }});

    canvas.addEventListener("pointerup", () => {{ dragging = false; }});
    canvas.addEventListener("pointercancel", () => {{ dragging = false; }});

    function render() {{
      if (spinning && !dragging) angle += 0.012;
      const img = showNormals ? normalImg : colorImg;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      if (img.complete && img.naturalWidth > 0) {{
        const zoom = Number(zoomEl.value);
        const spread = Number(spreadEl.value);
        const tilt = Number(tiltEl.value);
        const cx = canvas.width / 2;
        const baseY = canvas.height * 0.62 + (SLICE_COUNT * spread * zoom) * 0.2;

        ctx.imageSmoothingEnabled = false;
        for (let i = 0; i < SLICE_COUNT; i++) {{
          ctx.save();
          ctx.translate(cx, baseY - i * spread * zoom);
          ctx.scale(zoom, zoom * tilt);
          ctx.rotate(angle);
          ctx.drawImage(
            img,
            i * SLICE_SIZE,
            0,
            SLICE_SIZE,
            SLICE_SIZE,
            -SLICE_SIZE / 2,
            -SLICE_SIZE / 2,
            SLICE_SIZE,
            SLICE_SIZE
          );
          ctx.restore();
        }}
      }}
      requestAnimationFrame(render);
    }}

    requestAnimationFrame(render);
  </script>
</body>
</html>
"""


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Carve a 2.5D voxel sprite stack from a 2x2 RGBA ortho sheet or directory of 4 PNGs."
    )
    parser.add_argument(
        "ortho_sheet_or_dir",
        help="Path to a 2x2 RGBA orthographic PNG sheet or directory containing top/front/side/back PNGs.",
    )
    parser.add_argument("out_dir", help="Directory where slices.png, normals.png, manifest.json, and viewer.html are written.")
    parser.add_argument("--slices", type=int, default=24, help="Number of vertical voxel slices (8..64, default: 24).")
    parser.add_argument("--size", type=int, default=64, help="Width and height of each slice in pixels (16..256, default: 64).")
    parser.add_argument(
        "--alpha-threshold",
        type=int,
        default=16,
        help="Minimum alpha value (0..254) considered opaque (default: 16).",
    )
    args = parser.parse_args(argv)
    if not (8 <= args.slices <= 64):
        parser.error("--slices must be between 8 and 64")
    if not (16 <= args.size <= 256):
        parser.error("--size must be between 16 and 256")
    if not (0 <= args.alpha_threshold <= 254):
        parser.error("--alpha-threshold must be between 0 and 254")
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    np, Image = _import_imaging_deps()

    input_path = Path(args.ortho_sheet_or_dir)
    out_dir = Path(args.out_dir)
    os.makedirs(out_dir, exist_ok=True)

    views = _load_views(input_path, np, Image, args.alpha_threshold)
    colors, normals, side_flipped, occupied_voxels = _carve_voxels(
        views=views,
        size=args.size,
        slices=args.slices,
        threshold=args.alpha_threshold,
        np=np,
        Image=Image,
    )

    slices_path = out_dir / "slices.png"
    normals_path = out_dir / "normals.png"
    manifest_path = out_dir / "manifest.json"
    viewer_path = out_dir / "viewer.html"

    _pack_strip(colors, np, Image).save(slices_path, format="PNG")
    _pack_strip(normals, np, Image).save(normals_path, format="PNG")

    manifest = {
        "version": 1,
        "sliceWidth": args.size,
        "sliceHeight": args.size,
        "sliceCount": args.slices,
        "stripWidth": args.size * args.slices,
        "stripHeight": args.size,
        "occupiedVoxels": occupied_voxels,
        "sideFlipped": side_flipped,
        "files": {
            "slices": slices_path.name,
            "normals": normals_path.name,
            "viewer": viewer_path.name,
        },
    }
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    viewer_html = _build_viewer_html(
        slice_size=args.size,
        slice_count=args.slices,
        slices_data_uri=_encode_png_data_uri(slices_path),
        normals_data_uri=_encode_png_data_uri(normals_path),
    )
    viewer_path.write_text(viewer_html, encoding="utf-8")

    print(
        json.dumps(
            {
                "ok": True,
                "outDir": str(out_dir),
                "slices": str(slices_path),
                "normals": str(normals_path),
                "manifest": str(manifest_path),
                "viewer": str(viewer_path),
                "occupiedVoxels": occupied_voxels,
            }
        )
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (FileNotFoundError, ValueError) as exc:
        sys.stderr.write(f"Error: {exc}\n")
        raise SystemExit(1)
