#!/usr/bin/env python3
"""2.5D Parallax Video Renderer for Image Studio (FFmpeg, zero AI morphing).

Composites 2 to 6 aligned transparent RGBA layer PNGs (layer-0 back -> layer-N front)
into a smooth 60fps MP4 with deterministic depth-weighted camera pan and zoom motion.

Usage:
  python3 parallax_video.py --layers layer-0.png layer-1.png layer-2.png --out parallax.mp4 --duration 4 --fps 60
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
from pathlib import Path

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
JPEG_SOF_MARKERS = frozenset(
    {
        0xC0,
        0xC1,
        0xC2,
        0xC3,
        0xC5,
        0xC6,
        0xC7,
        0xC9,
        0xCA,
        0xCB,
        0xCD,
        0xCE,
        0xCF,
    }
)
MOTIONS = ("pan-right", "pan-left", "dolly-in", "dolly-out", "orbit")


def resolve_ffmpeg_bin() -> str | None:
    """Resolves the FFmpeg executable, preferring FFMPEG_BIN before PATH lookup."""
    env_bin = os.environ.get("FFMPEG_BIN", "").strip()
    if env_bin:
        return shutil.which(env_bin) or (env_bin if os.path.isfile(env_bin) else None)
    return shutil.which("ffmpeg")


def _parse_png_size(data: bytes) -> tuple[int, int] | None:
    if len(data) < 24 or data[:8] != PNG_SIGNATURE or data[12:16] != b"IHDR":
        return None
    width, height = struct.unpack(">II", data[16:24])
    return int(width), int(height)


def _parse_jpeg_size(data: bytes) -> tuple[int, int] | None:
    if len(data) < 4 or data[:2] != b"\xff\xd8":
        return None
    idx = 2
    n = len(data)
    while idx < n:
        while idx < n and data[idx] != 0xFF:
            idx += 1
        while idx < n and data[idx] == 0xFF:
            idx += 1
        if idx >= n:
            break
        marker = data[idx]
        idx += 1
        if marker in (0xD9, 0xDA):
            break
        if marker == 0x01 or 0xD0 <= marker <= 0xD8:
            continue
        if idx + 2 > n:
            break
        seg_len = struct.unpack(">H", data[idx : idx + 2])[0]
        if seg_len < 2 or idx + seg_len > n:
            break
        if marker in JPEG_SOF_MARKERS and seg_len >= 7:
            height, width = struct.unpack(">HH", data[idx + 3 : idx + 7])
            return int(width), int(height)
        idx += seg_len
    return None


def _parse_webp_size(data: bytes) -> tuple[int, int] | None:
    if len(data) < 25 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        return None
    chunk = data[12:16]
    if chunk == b"VP8 " and len(data) >= 30 and data[23:26] == b"\x9d\x01\x2a":
        raw_w, raw_h = struct.unpack("<HH", data[26:30])
        return int(raw_w & 0x3FFF), int(raw_h & 0x3FFF)
    if chunk == b"VP8L" and data[20] == 0x2F:
        bits = struct.unpack("<I", data[21:25])[0]
        width = (bits & 0x3FFF) + 1
        height = ((bits >> 14) & 0x3FFF) + 1
        return int(width), int(height)
    if chunk == b"VP8X" and len(data) >= 30:
        width = int.from_bytes(data[24:27], "little") + 1
        height = int.from_bytes(data[27:30], "little") + 1
        return int(width), int(height)
    return None


def _probe_size_with_ffprobe_or_ffmpeg(path: Path, ffmpeg_bin: str | None) -> tuple[int, int] | None:
    ffprobe_candidates: list[str] = []
    if ffmpeg_bin:
        sibling = Path(ffmpeg_bin).with_name("ffprobe.exe" if os.name == "nt" else "ffprobe")
        if sibling.is_file():
            ffprobe_candidates.append(str(sibling))
    found_probe = shutil.which("ffprobe")
    if found_probe and found_probe not in ffprobe_candidates:
        ffprobe_candidates.append(found_probe)

    for probe_bin in ffprobe_candidates:
        try:
            proc = subprocess.run(
                [
                    probe_bin,
                    "-v",
                    "error",
                    "-select_streams",
                    "v:0",
                    "-show_entries",
                    "stream=width,height",
                    "-of",
                    "json",
                    str(path),
                ],
                capture_output=True,
                text=True,
            )
            if proc.returncode == 0:
                payload = json.loads(proc.stdout or "{}")
                streams = payload.get("streams") or []
                if streams:
                    w = int(streams[0].get("width", 0))
                    h = int(streams[0].get("height", 0))
                    if w > 0 and h > 0:
                        return w, h
        except (OSError, ValueError, KeyError, TypeError):
            pass

    if ffmpeg_bin:
        try:
            proc = subprocess.run(
                [ffmpeg_bin, "-hide_banner", "-i", str(path)],
                capture_output=True,
                text=True,
            )
            match = re.search(r"Video:[^\n]*?,\s*(\d{2,5})x(\d{2,5})\b", proc.stderr or "")
            if match:
                return int(match.group(1)), int(match.group(2))
        except (OSError, ValueError):
            pass

    return None


def read_image_size(path: Path, ffmpeg_bin: str | None = None) -> tuple[int, int]:
    """Reads width and height from PNG, JPEG (SOF0/SOF2), or WebP (VP8/VP8L/VP8X), falling back to ffprobe/ffmpeg."""
    data = path.read_bytes()
    dims = _parse_png_size(data) or _parse_jpeg_size(data) or _parse_webp_size(data)
    if dims is None:
        dims = _probe_size_with_ffprobe_or_ffmpeg(path, ffmpeg_bin)
    if dims is None:
        raise ValueError(f"Unsupported or unreadable image file: {path}")
    width, height = dims
    if width <= 0 or height <= 0:
        raise ValueError(f"Invalid image dimensions ({width}x{height}) in {path}")
    return int(width), int(height)


def parse_depths(raw: str | None, count: int) -> list[float]:
    if raw is None or raw.strip() == "":
        if count == 2:
            return [0.2, 1.0]
        # Linear ramp from 0.15 (far background) to 1.0 (closest foreground)
        return [round(0.15 + (0.85 * i) / (count - 1), 4) for i in range(count)]

    parts = [p.strip() for p in raw.split(",") if p.strip() != ""]
    if len(parts) != count:
        raise ValueError(f"--depths expected {count} comma-separated numbers, got {len(parts)}.")
    values: list[float] = []
    for part in parts:
        val = float(part)
        if not math.isfinite(val):
            raise ValueError(f"Depth multiplier must be finite (got {part}).")
        if val < 0.0:
            raise ValueError(f"Depth multiplier must be >= 0 (got {val}).")
        values.append(val)
    return values


def _even(n: int) -> int:
    return max(2, n - (n % 2))


def build_filter_complex(
    *,
    count: int,
    width: int,
    height: int,
    duration: float,
    fps: int,
    motion: str,
    pan_x: float,
    pan_y: float,
    zoom: float,
    depths: list[float],
) -> str:
    """Builds a deterministic RGBA FFmpeg filter_complex graph for 2.5D parallax."""
    frames = max(2, int(round(duration * fps)))
    dur_str = f"{duration:.6f}"
    parts: list[str] = [
        f"color=c=black:s={width}x{height}:r={fps}:d={dur_str},format=rgba[base0]"
    ]

    for idx in range(count):
        depth = depths[idx]
        # Smooth ease-in-out progress p in [0, 1] using cosine interpolation
        progress = f"(0.5-0.5*cos(PI*t/{dur_str}))"
        # Overscan so edges never expose empty canvas during pan/zoom
        max_shift_x = width * pan_x * depth
        max_shift_y = height * pan_y * depth
        layer_zoom = zoom * depth

        # Base overscan scale guarantees full frame coverage for the background and parallax travel
        overscan = 1.0 + 2.0 * max(pan_x * depth, pan_y * depth) + 0.02
        if motion in ("dolly-in", "dolly-out"):
            # Per-frame zoom via zoompan preserving alpha (scaled to overscan then cropped cleanly)
            z_start = 1.0 if motion == "dolly-in" else 1.0 + layer_zoom
            z_end = 1.0 + layer_zoom if motion == "dolly-in" else 1.0
            z_delta = z_end - z_start
            # Smoothstep over frame index `on` in [0, frames-1]
            p_on = f"(0.5-0.5*cos(PI*min(on/{frames - 1},1)))"
            z_expr = f"{z_start:.6f}+({z_delta:.6f})*{p_on}"
            x_expr = f"iw/2-(iw/zoom/2)"
            y_expr = f"ih/2-(ih/zoom/2)"
            parts.append(
                f"[{idx}:v]format=rgba,scale={width}:{height}:flags=lanczos,"
                f"zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d={frames}:s={width}x{height}:fps={fps},"
                f"format=rgba[lyr{idx}]"
            )
            ov_x = "0"
            ov_y = "0"
        else:
            scaled_w = _even(int(round(width * overscan)))
            scaled_h = _even(int(round(height * overscan)))
            cx = (width - scaled_w) / 2.0
            cy = (height - scaled_h) / 2.0

            parts.append(
                f"[{idx}:v]format=rgba,scale={scaled_w}:{scaled_h}:flags=lanczos,setpts=PTS-STARTPTS[lyr{idx}]"
            )

            if motion == "pan-right":
                # Camera pans right -> layers drift left proportionally to depth
                ov_x = f"{cx:.3f}+({max_shift_x:.3f})*(1-2*{progress})"
                ov_y = f"{cy:.3f}"
            elif motion == "pan-left":
                # Camera pans left -> layers drift right proportionally to depth
                ov_x = f"{cx:.3f}-({max_shift_x:.3f})*(1-2*{progress})"
                ov_y = f"{cy:.3f}"
            else:
                # Subtle circular orbit
                ov_x = f"{cx:.3f}+({max_shift_x:.3f})*sin(2*PI*t/{dur_str})"
                ov_y = f"{cy:.3f}+({max_shift_y:.3f})*cos(2*PI*t/{dur_str})"

        out_label = f"base{idx + 1}" if idx < count - 1 else "vout"
        parts.append(
            f"[base{idx}][lyr{idx}]overlay=x='{ov_x}':y='{ov_y}':eval=frame:format=auto:shortest=1[{out_label}]"
        )

    parts.append("[vout]format=yuv420p[final]")
    return ";".join(parts)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Render a smooth 60fps 2.5D parallax MP4 from 2-6 transparent RGBA layer PNGs using FFmpeg."
    )
    parser.add_argument(
        "--layers",
        nargs="+",
        required=True,
        help="2 to 6 image layers (PNG/JPEG/WebP) ordered from back (layer-0) to front (layer-N).",
    )
    parser.add_argument("--out", required=True, help="Output MP4 file path.")
    parser.add_argument("--duration", type=float, default=4.0, help="Video duration in seconds (default: 4.0).")
    parser.add_argument("--fps", type=int, default=60, help="Frames per second (default: 60).")
    parser.add_argument("--motion", choices=MOTIONS, default="pan-right", help="Camera motion preset (default: pan-right).")
    parser.add_argument(
        "--pan-x",
        type=float,
        default=0.08,
        help="Max horizontal parallax shift fraction for the frontmost layer (default: 0.08).",
    )
    parser.add_argument(
        "--pan-y",
        type=float,
        default=0.02,
        help="Max vertical parallax shift fraction for orbit motion (default: 0.02).",
    )
    parser.add_argument(
        "--zoom",
        type=float,
        default=0.08,
        help="Max zoom delta for dolly-in / dolly-out motion (default: 0.08).",
    )
    parser.add_argument(
        "--depths",
        default=None,
        help="Optional comma-separated depth multipliers per layer (default: linear ramp 0.15..1.0).",
    )
    parser.add_argument("--width", type=int, default=None, help="Output width (defaults to layer-0 width, rounded even).")
    parser.add_argument("--height", type=int, default=None, help="Output height (defaults to layer-0 height, rounded even).")
    parser.add_argument("--crf", type=int, default=18, help="H.264 CRF quality (0..51, lower is better, default: 18).")

    args = parser.parse_args(argv)
    if not (2 <= len(args.layers) <= 6):
        parser.error("--layers must specify between 2 and 6 image files")
    if args.duration <= 0:
        parser.error("--duration must be > 0")
    if args.fps < 1 or args.fps > 240:
        parser.error("--fps must be between 1 and 240")
    if args.pan_x < 0 or args.pan_x > 0.45:
        parser.error("--pan-x must be between 0 and 0.45")
    if args.pan_y < 0 or args.pan_y > 0.45:
        parser.error("--pan-y must be between 0 and 0.45")
    if args.zoom < 0 or args.zoom > 0.5:
        parser.error("--zoom must be between 0 and 0.5")
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    ffmpeg_bin = resolve_ffmpeg_bin()
    if not ffmpeg_bin:
        sys.stderr.write(
            "Error: ffmpeg executable not found (checked FFMPEG_BIN and PATH). Install FFmpeg to render parallax videos.\n"
        )
        return 2

    layer_paths = [Path(p) for p in args.layers]
    for path in layer_paths:
        if not path.is_file():
            raise FileNotFoundError(f"Layer image does not exist: {path}")

    depths = parse_depths(args.depths, len(layer_paths))
    base_w, base_h = read_image_size(layer_paths[0], ffmpeg_bin=ffmpeg_bin)
    for other in layer_paths[1:]:
        ow, oh = read_image_size(other, ffmpeg_bin=ffmpeg_bin)
        if ow != base_w or oh != base_h:
            raise SystemExit(f"All layer images must match layer 0 dimensions {base_w}x{base_h} (got {other}: {ow}x{oh}).")
    out_w = _even(args.width if args.width is not None else base_w)
    out_h = _even(args.height if args.height is not None else base_h)

    out_path = Path(args.out)
    if out_path.parent:
        os.makedirs(out_path.parent, exist_ok=True)

    filter_complex = build_filter_complex(
        count=len(layer_paths),
        width=out_w,
        height=out_h,
        duration=args.duration,
        fps=args.fps,
        motion=args.motion,
        pan_x=args.pan_x,
        pan_y=args.pan_y,
        zoom=args.zoom,
        depths=depths,
    )

    cmd: list[str] = [ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error"]
    for path in layer_paths:
        if args.motion in ("dolly-in", "dolly-out"):
            cmd.extend(["-i", str(path)])
        else:
            cmd.extend(["-loop", "1", "-framerate", str(args.fps), "-t", f"{args.duration:.6f}", "-i", str(path)])

    cmd.extend(
        [
            "-filter_complex",
            filter_complex,
            "-map",
            "[final]",
            "-r",
            str(args.fps),
            "-t",
            f"{args.duration:.6f}",
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            str(args.crf),
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            str(out_path),
        ]
    )

    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        sys.stderr.write(f"Error: ffmpeg failed (exit {proc.returncode}):\n{proc.stderr.strip()}\n")
        return proc.returncode

    print(
        json.dumps(
            {
                "ok": True,
                "out": str(out_path),
                "width": out_w,
                "height": out_h,
                "duration": args.duration,
                "fps": args.fps,
                "motion": args.motion,
                "layers": len(layer_paths),
                "depths": depths,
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
