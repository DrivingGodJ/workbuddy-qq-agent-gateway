import io
import json
import math
import os
import sys
import time
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps

Image.MAX_IMAGE_PIXELS = 200_000_000


def flatten(image, color="white"):
    image = image.convert("RGBA")
    background = Image.new("RGBA", image.size, color)
    background.alpha_composite(image)
    return background.convert("RGB")


def thumbnail(image, size):
    result = ImageOps.exif_transpose(image)
    result.thumbnail((size, size), Image.Resampling.LANCZOS)
    return result


def resize(source, destination, max_dimension, quality):
    try:
        with Image.open(source) as image:
            target = Path(destination)
            if target.suffix.lower() == ".gif" and getattr(image, "is_animated", False):
                frames, durations = [], []
                for index in range(min(image.n_frames, 300)):
                    image.seek(index)
                    frames.append(thumbnail(image.convert("RGBA"), min(max_dimension, 1024)))
                    durations.append(image.info.get("duration", 100))
                if len(frames) != image.n_frames:
                    raise ValueError("动态图帧数超出压缩限制")
                frames[0].save(target, save_all=True, append_images=frames[1:], duration=durations,
                               loop=image.info.get("loop", 0), optimize=True)
            else:
                result = thumbnail(image, max_dimension)
                if target.suffix.lower() in (".jpg", ".jpeg"):
                    flatten(result).save(target, quality=quality, optimize=True)
                else:
                    result.save(target, optimize=True)
    except Image.DecompressionBombError as exc:
        raise ValueError("图片像素超出安全处理限制") from exc


def prompt_image(path, target_bytes, attempts, deadline):
    try:
        with Image.open(path) as image:
            if image.format in ("JPEG", "PNG") and not getattr(image, "is_animated", False) and max(image.size) <= 1280:
                if os.path.getsize(path) <= target_bytes:
                    return Path(path).read_bytes(), "image/jpeg" if image.format == "JPEG" else "image/png", False
            for dimension, quality in attempts:
                if time.monotonic() >= deadline:
                    break
                output = io.BytesIO()
                flatten(thumbnail(image, dimension)).save(output, format="JPEG", quality=quality, optimize=True)
                if 0 < output.tell() <= target_bytes:
                    return output.getvalue(), "image/jpeg", True
    except Image.DecompressionBombError:
        return None
    return None


def extract(request):
    with Image.open(request["inputPath"]) as image:
        count = image.n_frames
        result = dict(animated=count > 1, frameCount=count, width=image.width, height=image.height,
                      mode=request["mode"], sheetPath=None, frames=[], durationMs=0)
        if count <= 1:
            return result
        if count > 2500:
            raise ValueError("动态图帧数超出拆帧限制")
        low = round((count - 1) * max(0, min(request.get("startRatio", 0), 1)))
        high = max(low, round((count - 1) * max(0, min(request.get("endRatio", 1), 1))))
        maximum = max(1, min(25, int(request["maxFrames"])))
        wanted = request.get("frameIndices")
        if wanted:
            chosen = sorted({int(i) for i in wanted if 0 <= i < count})[:maximum]
        else:
            chosen = sorted({round(low + slot * (high - low) / max(1, maximum - 1)) for slot in range(maximum)})
        if not chosen:
            raise ValueError("指定的动态图帧超出范围")
        destination = Path(request["outputDir"])
        bound = max(128, min(int(request["maxDimension"]), 2400))
        quality = max(35, min(94, round(float(request["quality"]) * 100)))
        images = []
        elapsed = 0
        for index in range(count):
            image.seek(index)
            if index in chosen:
                images.append(thumbnail(image.convert("RGBA"), bound))
                result["frames"].append(dict(slot=len(images), frameIndex=index, timestampMs=elapsed, path=None))
            elapsed += max(10, int(image.info.get("duration", 100)))
        result["durationMs"] = elapsed
        if request["mode"] == "frames":
            for entry, frame in zip(result["frames"], images):
                path = destination / ("frame-%02d.jpg" % entry["slot"])
                flatten(frame).save(path, quality=quality)
                entry["path"] = str(path)
        else:
            columns = min(3, len(images))
            rows = math.ceil(len(images) / columns)
            tile = max(75, (bound - 8 * (max(rows, columns) + 1)) // max(rows, columns))
            sheet = Image.new("RGB", ((tile + 8) * columns + 8, (tile + 8) * rows + 8), "#20242B")
            pencil = ImageDraw.Draw(sheet)
            for index, (entry, frame) in enumerate(zip(result["frames"], images)):
                x, y = 8 + (index % columns) * (tile + 8), 8 + (index // columns) * (tile + 8)
                tile_image = ImageOps.pad(flatten(frame), (tile, tile), color="white")
                sheet.paste(tile_image, (x, y))
                caption = "%02d  %.2fs" % (entry["slot"], entry["timestampMs"] / 1000)
                pencil.rectangle((x + 3, y + 3, x + 73, y + 19), fill="#20242B")
                pencil.text((x + 6, y + 4), caption, fill="white")
            path = destination / "sheet.jpg"
            sheet.save(path, quality=quality)
            result["sheetPath"] = str(path)
        return result


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if sys.argv[1] == "frames":
        print(json.dumps(extract(json.loads(sys.argv[2])), ensure_ascii=False))
    elif sys.argv[1] == "resize":
        resize(sys.argv[2], sys.argv[3], int(sys.argv[4]), int(sys.argv[5]))
