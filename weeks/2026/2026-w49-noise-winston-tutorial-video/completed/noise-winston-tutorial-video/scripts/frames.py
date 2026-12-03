# -*- coding: utf-8 -*-
"""Look at a film before deciding anything.

  python frames.py sheet VIDEO START END STEP OUT.jpg [--cols 5]
      contact sheet: one frame every STEP seconds, labelled with its time
  python frames.py grid VIDEO OUT.jpg T1 T2 ...
      measuring sheet: each frame at half size with a 100 px (full-size) grid,
      two per row. A grid line at sheet x = 250 is x = 500 in the 1080p frame.

Needs ffmpeg on PATH and Pillow. Read VIDEO from a 1080p proxy so coordinates are 1080p.
"""
import os, subprocess, sys, tempfile

from PIL import Image, ImageDraw, ImageFont


def grab(video, t, path, width):
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-ss", str(t), "-i", video,
                    "-frames:v", "1", "-vf", f"scale={width}:-2", "-q:v", "3", path], check=True)
    return Image.open(path)


def font(size):
    for f in ("C:/Windows/Fonts/arial.ttf", "/System/Library/Fonts/Helvetica.ttc", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"):
        if os.path.exists(f):
            return ImageFont.truetype(f, size)
    return ImageFont.load_default()


def sheet(video, a, b, step, out, cols=5):
    ts, t = [], a
    while t <= b + 1e-6:
        ts.append(round(t, 2))
        t += step
    W, H = 640, 360
    img = Image.new("RGB", (cols * W, ((len(ts) + cols - 1) // cols) * H), "black")
    d, f = ImageDraw.Draw(img), font(30)
    with tempfile.TemporaryDirectory() as tmp:
        for i, t in enumerate(ts):
            im = grab(video, t, os.path.join(tmp, f"{i}.jpg"), W).resize((W, H))
            x, y = (i % cols) * W, (i // cols) * H
            img.paste(im, (x, y))
            d.rectangle([x, y, x + 110, y + 38], fill="black")
            d.text((x + 6, y + 3), f"{t:g}s", fill="yellow", font=f)
    img.save(out, quality=85)


def grid(video, out, ts):
    f = font(22)
    ims = []
    with tempfile.TemporaryDirectory() as tmp:
        for i, t in enumerate(ts):
            im = grab(video, t, os.path.join(tmp, f"{i}.jpg"), 1920).resize((960, 540))
            d = ImageDraw.Draw(im)
            for x in range(0, 960, 50):
                d.line([(x, 0), (x, 540)], fill=(255, 0, 0) if x % 250 == 0 else (255, 160, 160), width=1)
            for y in range(0, 540, 50):
                d.line([(0, y), (960, y)], fill=(255, 0, 0) if y % 250 == 0 else (255, 160, 160), width=1)
            d.rectangle([0, 0, 100, 26], fill="black")
            d.text((4, 2), str(t), fill="yellow", font=f)
            ims.append(im)
    img = Image.new("RGB", (1920, 540 * ((len(ims) + 1) // 2)))
    for i, im in enumerate(ims):
        img.paste(im, ((i % 2) * 960, (i // 2) * 540))
    img.save(out, quality=88)


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode == "sheet" and len(sys.argv) >= 7:
        cols = int(sys.argv[sys.argv.index("--cols") + 1]) if "--cols" in sys.argv else 5
        sheet(sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5]), sys.argv[6], cols)
    elif mode == "grid" and len(sys.argv) >= 5:
        grid(sys.argv[2], sys.argv[3], sys.argv[4:])
    else:
        sys.exit(__doc__)
