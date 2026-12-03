# -*- coding: utf-8 -*-
"""Prove the speaker's face is never covered: compare face boxes in the source and the render.

Both files come from faces.ps1 run on frames extracted the same way from each video, e.g.
  ffmpeg -i film.mp4 -vf "fps=2,scale=960:540" -q:v 3 frames/f_%04d.jpg

  python face_clear_check.py faces_src.txt faces_render.txt [--fps 2] [--pick right|largest]
                             [--skip 0-2.8,174.5-177.5]

--pick right   : the face cam of a screen recording (the right-most face; other faces on
                 screen, e.g. a digital human in the app, are ignored)
--pick largest : an on-camera talking head
--skip         : windows where the frame is scaled on purpose (chapter moves); those frames
                 are only checked for "face still there".
A render face is "lost" if absent, "shrunk" if its area is under 80 % of the source's.
"""
import argparse

ap = argparse.ArgumentParser()
ap.add_argument("src")
ap.add_argument("render")
ap.add_argument("--fps", type=float, default=2)
ap.add_argument("--pick", choices=["right", "largest"], default="right")
ap.add_argument("--skip", default="")
args = ap.parse_args()


def load(path):
    out = {}
    for line in open(path, encoding="utf-8"):
        p = line.split()
        if p:
            out[p[0]] = [tuple(map(int, b.split(","))) for b in p[1:]]
    return out


def pick(boxes):
    if not boxes:
        return None
    if args.pick == "largest":
        return max(boxes, key=lambda b: b[2] * b[3])
    right = [b for b in boxes if b[0] > 600] or boxes
    return max(right, key=lambda b: b[0])


skips = [tuple(map(float, w.split("-"))) for w in args.skip.split(",") if w]
src, ren = load(args.src), load(args.render)
n, lost, shrunk, skipped, skipped_lost = 0, [], [], 0, []
for k in sorted(src):
    t = (int(k.split("_")[-1]) - 1) / args.fps
    a = pick(src[k])
    if a is None or k not in ren:
        continue
    b = pick(ren[k])
    if any(x - 0.1 <= t <= y + 0.1 for x, y in skips):
        skipped += 1
        if b is None:
            skipped_lost.append(t)
        continue
    n += 1
    if b is None:
        lost.append(t)
    elif b[2] * b[3] < 0.8 * a[2] * a[3]:
        shrunk.append((t, round(b[2] * b[3] / (a[2] * a[3]), 2)))
print("frames compared:", n)
print("face lost in render at:", lost)
print("face box shrank at:", shrunk)
if skips:
    print(f"skipped (scaled on purpose): {skipped}, face missing there at: {skipped_lost}")
