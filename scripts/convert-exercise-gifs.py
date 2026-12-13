"""Convert selected demonstration windows to mobile-sized GIFs.

Requires opencv-python and Pillow. Run from any directory:
    python scripts/convert-exercise-gifs.py
The original videos and the old/ archive are never modified.
"""

import json
import math
from pathlib import Path

import cv2
from PIL import Image, ImageOps


ROOT = Path(__file__).resolve().parents[1]
VIDEO_DIR = ROOT / "video_examples"
OUTPUT_DIR = VIDEO_DIR / "gifs"


def convert(clip, settings):
    source = VIDEO_DIR / clip["source"]
    output = OUTPUT_DIR / clip["output"]
    capture = cv2.VideoCapture(str(source))
    try:
        if not capture.isOpened():
            raise RuntimeError(f"Cannot open {source.name}")
        source_fps = capture.get(cv2.CAP_PROP_FPS)
        length = capture.get(cv2.CAP_PROP_FRAME_COUNT) / source_fps
        start, end = clip["start"], clip["end"]
        if not 0 <= start < end <= length:
            raise ValueError(f"Invalid window for {source.name}: {start}–{end}")
        source_index = int(math.floor(start * source_fps))
        capture.set(cv2.CAP_PROP_POS_FRAMES, source_index)
        frames = []
        target = start
        while target < end:
            ok, frame = capture.read()
            if not ok:
                break
            timestamp = source_index / source_fps
            source_index += 1
            if timestamp + 1e-6 < target:
                continue
            image = Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
            image = ImageOps.pad(image, (settings["width"], settings["height"]), method=Image.Resampling.LANCZOS, color=(20, 20, 20))
            frames.append(image)
            target = start + len(frames) / settings["fps"]
        if len(frames) < 2:
            raise RuntimeError(f"No animation frames decoded from {source.name}")
    finally:
        capture.release()

    # One shared palette prevents frame-to-frame color flicker.
    sample_frames = frames[::max(1, len(frames) // 12)]
    samples = Image.new("RGB", (160, 90 * len(sample_frames)))
    for index, frame in enumerate(sample_frames):
        samples.paste(frame.resize((160, 90), Image.Resampling.LANCZOS), (0, index * 90))
    palette = samples.quantize(colors=settings["colors"], method=Image.Quantize.MEDIANCUT)
    indexed = [frame.quantize(palette=palette, dither=Image.Dither.NONE) for frame in frames]
    duration_ms = round(1000 / settings["fps"] / 10) * 10
    indexed[0].save(output, save_all=True, append_images=indexed[1:], duration=duration_ms, loop=0, optimize=True, disposal=1)

    # Check the actual generated file, including its loop and playback duration.
    with Image.open(output) as result:
        assert result.size == (settings["width"], settings["height"])
        assert result.n_frames > 1
        assert result.info.get("loop") == 0
        actual_ms = 0
        for index in range(result.n_frames):
            result.seek(index)
            actual_ms += result.info["duration"]
        if abs(actual_ms / 1000 - (end - start)) > 0.25:
            raise RuntimeError(f"Unexpected playback speed: {output.name}")
    print(f"{output.name}: {len(frames)} frames, {actual_ms / 1000:.2f}s, {output.stat().st_size / 1024:.0f} KB", flush=True)


if __name__ == "__main__":
    settings = json.loads((OUTPUT_DIR / "sources.json").read_text(encoding="utf-8"))
    for clip in settings["clips"]:
        convert(clip, settings)
