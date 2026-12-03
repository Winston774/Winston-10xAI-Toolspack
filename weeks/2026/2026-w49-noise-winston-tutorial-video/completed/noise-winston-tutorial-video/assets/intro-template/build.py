# -*- coding: utf-8 -*-
"""Build script: aligns caption text to ASR word stamps, writes
compositions/captions.html, assembles scene files from src/ with the shared
design tokens, and writes the SFX lane into index.html.

Run:  python -I .work/build.py   (from the project root)
"""
import json, re, html, difflib, pathlib, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / ".work"))
from captions_src import LINES  # noqa: E402

ASR = pathlib.Path(r"D:/Youtube/Video/EP51/.ep51-edit/prior-intro-asr.jsonl")
DUR = 85.43  # 2563 frames @ 30 fps
CUT = 20.767  # hard cut from the avatar dialogue to Winston on camera

PUNCT = set("，。、：；？！「」『』（）～…,.!?:;\"' ")

# Manual char anchors where ASR missed words (silencedetect-verified).
MANUAL = {
    "看來你今天\n不用下班了。": [14.94, 15.14, 15.34, 15.54, 15.74, 16.15, 16.31, 16.49, 16.75, 17.00],
}


def asr_chars():
    out = []
    for line in ASR.read_text(encoding="utf-8").splitlines():
        d = json.loads(line)
        for s, e, t, _p in d["w"]:
            chars = [c for c in t if c not in PUNCT]
            n = max(1, len(chars))
            for i, c in enumerate(chars):
                out.append((c.lower(), s + (e - s) * i / n))
    return out


ASR_CHARS = asr_chars()


def tokenize(text):
    """Split into display tokens: one CJK char, one Latin word, punctuation, or newline."""
    toks = []
    for m in re.finditer(r"\n|[A-Za-z0-9][A-Za-z0-9\-\.]*|.", text):
        toks.append(m.group(0))
    return toks


def align(text, start, end):
    toks = tokenize(text)
    if text in MANUAL:
        anchors = iter(MANUAL[text])
        times = []
        for t in toks:
            if t == "\n" or t in PUNCT:
                times.append(None)
            else:
                times.append(next(anchors))
        return toks, fill(times, start, end)
    # character stream of the caption (word tokens contribute their letters)
    cap = []
    for ti, t in enumerate(toks):
        if t == "\n" or t in PUNCT:
            continue
        for c in t:
            cap.append((c.lower(), ti))
    win = [(c, ts) for c, ts in ASR_CHARS if start - 0.35 <= ts <= end + 0.2]
    sm = difflib.SequenceMatcher(a=[c for c, _ in cap], b=[c for c, _ in win], autojunk=False)
    ctime = [None] * len(cap)
    for a, b, n in sm.get_matching_blocks():
        for k in range(n):
            ctime[a + k] = win[b + k][1]
    times = [None] * len(toks)
    for (c, ti), t in zip(cap, ctime):
        if times[ti] is None and t is not None:
            times[ti] = t
    # a token whose first letter missed but a later letter matched
    for ti in range(len(toks)):
        if times[ti] is None:
            ts = [t for (c, tj), t in zip(cap, ctime) if tj == ti and t is not None]
            if ts:
                times[ti] = min(ts)
    return toks, fill(times, start, end, toks)


def fill(times, start, end, toks=None):
    """Interpolate missing token times; punctuation inherits the previous time."""
    n = len(times)
    out = list(times)
    idx = [i for i, t in enumerate(out) if t is not None]
    if not idx:
        return [round(start + (end - start) * i / max(1, n), 3) for i in range(n)]
    if out[0] is None:
        out[0] = start
    if out[n - 1] is None:
        out[n - 1] = max(out[i] for i in idx)
    known = sorted(set([0] + idx + [n - 1]))
    for a, b in zip(known, known[1:]):
        ta, tb = out[a], out[b]
        for k in range(a + 1, b):
            out[k] = ta + (tb - ta) * (k - a) / (b - a)
    # monotonic
    for i in range(1, n):
        out[i] = max(out[i], out[i - 1])
    return [round(min(max(t, start - 0.05), end), 3) for t in out]


def emph_mask(toks, emph):
    joined = "".join(toks)
    mask = [False] * len(toks)
    spans = []
    pos = 0
    offs = []
    for t in toks:
        offs.append(pos)
        pos += len(t)
    for e in emph:
        for m in re.finditer(re.escape(e), joined):
            spans.append((m.start(), m.end()))
    for i, t in enumerate(toks):
        a, b = offs[i], offs[i] + len(t)
        if t.strip() and any(a < se and b > ss for ss, se in spans):
            mask[i] = True
    return mask


def span_html(toks, times, mask, gid):
    parts = []
    for i, (t, tm, em) in enumerate(zip(toks, times, mask)):
        if t == "\n":
            parts.append("<br />")
            continue
        if t == " ":
            parts.append('<span class="sp"> </span>')
            continue
        cls = "ch em" if em else "ch"
        parts.append(f'<span id="{gid}-t{i}" class="{cls}" data-t="{tm}">{html.escape(t)}</span>')
    return "".join(parts)


# ---------------------------------------------------------------- section 1 chat
# iMessage-style thread in the right lane (x 1300-1840; her face is x 702-1220)
LINE_H = 56
PAD = 36          # 18 px top + bottom
TYPING_H = 92
GAP = 16

chat = [l for l in LINES if l[0] in ("W", "S")]
pills = [l for l in LINES if l[0] == "C"]

items = []
typing_before = {8.43: 8.06, 14.94: 13.62}
for k, (spk, s, e, text, emph) in enumerate(chat):
    if spk == "S" and s in typing_before:
        items.append({"kind": "typing", "spk": "S", "enter": typing_before[s], "replace_at": s, "h": TYPING_H})
    lines = text.count("\n") + 1
    items.append({"kind": "bubble", "spk": spk, "enter": round(s - 0.04, 3), "s": s, "e": e,
                  "text": text, "emph": emph, "h": PAD + LINE_H * lines})

THREAD_EXIT = 20.12
MAXVIS = 3

# The visible stack is centred on the shared line y = AXIS (same as the card lanes in
# _shared.css), so the thread always balances the boss card in the left lane. Offsets are
# from a bubble whose bottom sits on AXIS; each new message re-centres the stack.
AXIS = 580
shift_tweens = []
exit_at = {}
push_to = {}
cur = {}
visible = []
for i, it in enumerate(items):
    t = it["enter"]
    if it["kind"] == "bubble" and visible and items[visible[-1]]["kind"] == "typing":
        exit_at[visible.pop()] = t
    visible.append(i)
    pushed = []
    while len(visible) > MAXVIS:
        old = visible.pop(0)
        exit_at[old] = t
        pushed.append(old)
    H = sum(items[j]["h"] for j in visible) + GAP * (len(visible) - 1)
    below = 0.0
    new = {}
    for j in reversed(visible):
        new[j] = H / 2 - below
        shift_tweens.append((j, t, new[j]))
        below += items[j]["h"] + GAP
    for old in pushed:  # rides up with the bubble that was under it, then fades
        first = visible[0]
        push_to[old] = cur[old] + (new[first] - cur[first])
    cur.update(new)
for i in range(len(items)):
    exit_at.setdefault(i, THREAD_EXIT)

cap_markup = []
cap_data = []
for i, it in enumerate(items):
    gid = f"b{i}"
    start = it["enter"]
    end = exit_at[i] + 0.44
    side = "w" if it["spk"] == "W" else "s"
    if it["kind"] == "typing":
        inner = ('<div class="in typing" style="height:%dpx"><i id="%s-d0"></i><i id="%s-d1"></i><i id="%s-d2"></i></div>'
                 % (TYPING_H, gid, gid, gid))
        tokdata = []
    else:
        toks, times = align(it["text"], it["s"], it["e"])
        mask = emph_mask(toks, it["emph"] if side == "s" else [])
        inner = '<div class="in" style="height:%dpx"><div class="tx">%s</div></div>' % (
            it["h"], span_html(toks, times, mask, gid))
        tokdata = [[f"{gid}-t{k}", tm] for k, (t, tm) in enumerate(zip(toks, times)) if t not in ("\n", " ")]
    cap_markup.append(
        f'<div id="{gid}" class="clip bub {side}" data-start="{start}" data-duration="{round(end - start, 3)}" '
        f'data-track-index="0">{inner}</div>')
    cap_data.append({"id": gid, "kind": it["kind"], "side": side, "start": start,
                     "exit": exit_at[i], "replaced": it["kind"] == "typing", "tokens": tokdata,
                     "push": round(push_to[i], 1) if i in push_to else None,
                     "shifts": [[round(t, 3), round(y, 1)] for (j, t, y) in shift_tweens if j == i],
                     "shake": 18.66 if (it["kind"] == "bubble" and "嚇" in it.get("text", "")) else None})

# ---------------------------------------------------------------- section 2 captions
# One line at a time in the band above his head: his face runs from y~350 to y~1020
# (chin), so nothing may sit at the bottom of the frame. Measured in .work/faces_5fps_960.txt.
LOCKUPS = [(38.0, 45.2), (68.6, 80.1)]
LOCKUP_CLEAR = [45.62, 79.56]
LOCKUP_ENTER = [38.06, 68.7]


def in_lockup(s, e):
    return any(a - 0.05 <= s and e <= b + 0.1 for a, b in LOCKUPS)


def est_width(text, px=58):
    w = 0
    for c in text:
        if c == "\n":
            continue
        w += px * (0.56 if c.isascii() and c != " " else (0.3 if c == " " else 1.0))
    return w


pills = [p for p in pills if not in_lockup(p[1], p[2])]
pill_markup = []
pill_data = []
for k, (spk, s, e, text, emph) in enumerate(pills):
    if est_width(text) > 1560:
        print("WARN caption too wide:", text, round(est_width(text)))
    gid = f"p{k}"
    nxt = pills[k + 1][1] if k + 1 < len(pills) else DUR
    start = max(CUT + 0.03, s - 0.1)
    for c in LOCKUP_CLEAR:
        if c - 1.0 < start < c:
            start = c
    start = round(start, 3)
    nxt_start = nxt - 0.1
    hold = e + 0.32
    out_d = 0.13
    if nxt - e < 0.7:
        hold = nxt_start - 0.08
        out_d = 0.08
    hold = min(hold, nxt_start - out_d, DUR - 0.2)
    for enter in LOCKUP_ENTER:
        if e <= enter + 0.05 and hold > enter - 0.05:
            hold = max(e - 0.02, enter - 0.05)
    end = round(hold + out_d + 0.02, 3)
    toks, times = align(text, s, e)
    mask = emph_mask(toks, emph)
    pill_markup.append(
        f'<div id="{gid}" class="clip pill" data-start="{start}" data-duration="{round(end - start, 3)}" '
        f'data-track-index="0"><div class="in">{span_html(toks, times, mask, gid)}</div></div>')
    pill_data.append({"id": gid, "start": start, "exit": round(hold, 3), "out": out_d,
                      "tokens": [[f"{gid}-t{i}", tm] for i, (t, tm) in enumerate(zip(toks, times)) if t not in ("\n", " ")]})

SHARED = (ROOT / ".work" / "src" / "_shared.css").read_text(encoding="utf-8")
# RMS envelope of 詩涵's line at 8.4-11.9 s (36 bins), from the footage itself
WAVE = [0.4, 1.0, 0.92, 0.95, 0.93, 0.82, 0.56, 0.88, 0.82, 0.73, 0.67, 0.36, 0.77, 0.69, 0.89, 0.75, 0.36, 0.12, 0.94, 0.95, 0.84, 0.82, 0.69, 0.54, 0.86, 0.56, 0.81, 0.39, 0.49, 0.54, 0.35, 0.57, 0.7, 0.83, 0.78, 0.63]

captions_html = f"""<template>
  <style>
{SHARED}
    #root {{ position: absolute; inset: 0; }}
    /* --- section 1: iMessage thread --- */
    .bub {{ position: absolute; bottom: {1080 - AXIS}px; }}
    .bub.w {{ right: 80px; }}
    .bub.s {{ left: 1300px; }}
    .bub .in {{ box-sizing: border-box; padding: 18px 32px; border-radius: 40px; font: 700 44px/56px var(--font); letter-spacing: .01em; white-space: nowrap;
      box-shadow: 0 20px 44px -20px rgba(24,26,32,.5), 0 2px 8px rgba(24,26,32,.08); }}
    .bub.w .in {{ background: var(--blue); color: #fff; border-bottom-right-radius: 12px; }}
    .bub.s .in {{ background: #e9e9eb; color: var(--ink); border-bottom-left-radius: 12px; }}
    .bub .ch {{ opacity: .4; }}
    .bub.s .ch.em {{ color: var(--blue); }}
    .bub .typing {{ display: flex; align-items: center; gap: 12px; padding: 0 34px; }}
    .bub .typing i {{ display: block; width: 18px; height: 18px; border-radius: 50%; background: #8e8e93; opacity: .35; }}
    /* --- section 2: one line above his head --- */
    .pill {{ position: absolute; left: 0; right: 0; top: 60px; display: flex; justify-content: center; }}
    .pill .in {{ color: var(--ink); font: 800 58px/1.2 var(--font); letter-spacing: .01em; white-space: nowrap;
      text-shadow: 0 0 26px rgba(255,255,255,.75), 0 0 3px rgba(255,255,255,.6); }}
    .pill .ch {{ opacity: .34; }}
    .pill .ch.em {{ color: var(--blue); }}
  </style>
  <div id="root" data-composition-id="captions" data-width="1920" data-height="1080">
    {chr(10).join('    ' + m for m in cap_markup)}
    {chr(10).join('    ' + m for m in pill_markup)}
  </div>
  <script>
    (function () {{
      const CHAT = {json.dumps(cap_data, ensure_ascii=False)};
      const PILLS = {json.dumps(pill_data, ensure_ascii=False)};
      const tl = gsap.timeline({{ paused: true }});
      const q = (id) => document.getElementById(id);

      CHAT.forEach((b) => {{
        const el = q(b.id).querySelector(".in");
        const origin = b.side === "w" ? "100% 100%" : "0% 100%";
        b.shifts.forEach(([t, y], k) => {{
          if (k === 0) tl.set(el, {{ y: y }}, Math.max(0, t - 0.001));
          else tl.to(el, {{ y: y, duration: 0.34, ease: "power3.out" }}, t);
        }});
        // the stack makes room first, then the new bubble lands in the gap
        const lands = b.kind === "bubble" && b.start > 0.2 ? b.start + 0.08 : b.start;
        const inDur = Math.min(0.36, b.exit - lands - 0.06);
        tl.fromTo(el, {{ opacity: 0, scale: 0.8, transformOrigin: origin }},
          {{ opacity: 1, scale: 1, duration: inDur, ease: "back.out(1.4)" }}, lands);
        b.tokens.forEach(([id, t]) => {{
          tl.to(q(id), {{ opacity: 1, duration: 0.12, ease: "power1.out" }}, t);
        }});
        if (b.kind === "typing") {{
          const dots = [0, 1, 2].map((i) => q(b.id + "-d" + i));
          const span = b.exit - b.start - 0.1;
          const cycles = Math.max(1, Math.floor(span / 0.54));
          for (let c = 0; c < cycles; c++) {{
            dots.forEach((d, i) => {{
              const t0 = b.start + 0.12 + c * 0.54 + i * 0.12;
              tl.fromTo(d, {{ opacity: 0.35 }}, {{ opacity: 1, duration: 0.18, ease: "sine.out" }}, t0);
              tl.to(d, {{ opacity: 0.35, duration: 0.22, ease: "sine.in" }}, t0 + 0.18);
            }});
          }}
        }}
        if (b.shake) {{
          tl.to(el, {{ keyframes: {{ x: [0, -10, 9, -6, 4, -2, 0] }}, duration: 0.36, ease: "none" }}, b.shake);
        }}
        if (b.replaced) {{
          tl.to(el, {{ opacity: 0, duration: 0.1, ease: "power1.in" }}, b.exit - 0.02);
        }} else {{
          const lastY = b.shifts.length ? b.shifts[b.shifts.length - 1][1] : 0;
          if (b.push !== null) {{
            tl.to(el, {{ y: b.push, duration: 0.34, ease: "power3.out" }}, b.exit);
            tl.to(el, {{ opacity: 0, duration: 0.22, ease: "power1.out" }}, b.exit);
          }} else {{
            tl.to(el, {{ opacity: 0, y: lastY + 14, duration: 0.3, ease: "power2.in" }}, b.exit);
          }}
        }}
      }});

      PILLS.forEach((p) => {{
        const el = q(p.id).querySelector(".in");
        tl.fromTo(el, {{ opacity: 0, y: -8 }},
          {{ opacity: 1, y: 0, duration: 0.2, ease: "power3.out" }}, p.start);
        p.tokens.forEach(([id, t]) => {{
          tl.to(q(id), {{ opacity: 1, duration: 0.1, ease: "power1.out" }}, t);
        }});
        tl.to(el, {{ opacity: 0, duration: p.out, ease: "power2.in" }}, p.exit);
      }});

      window.__timelines["captions"] = tl;
    }})();
  </script>
</template>
"""
(ROOT / "compositions").mkdir(exist_ok=True)
(ROOT / "compositions" / "captions.html").write_text(captions_html, encoding="utf-8")

# ---------------------------------------------------------------- scenes
for src in sorted((ROOT / ".work" / "src").glob("s*.html")):
    txt = src.read_text(encoding="utf-8").replace("/*SHARED*/", SHARED)
    txt = txt.replace("<!--WAVE-->", "".join(
        f'<i style="height:{max(14, round(120 * h))}px"></i>' for h in WAVE))
    txt = re.sub(r"<!--TYPE:(.*?)-->", lambda m: "".join(
        f'<span class="k">{html.escape(c)}</span>' for c in m.group(1)), txt)
    (ROOT / "compositions" / src.name).write_text(txt, encoding="utf-8")

# ---------------------------------------------------------------- SFX lane -> index.html
from sfx_plan import SFX  # noqa: E402

lanes = []  # end times per lane, to place overlapping sounds on the next lane
sfx_markup = []
for k, (t, f, vol, dur, mstart, why) in enumerate(sorted(SFX, key=lambda x: x[0])):
    lane = 0
    while lane < len(lanes) and lanes[lane] > t:
        lane += 1
    if lane == len(lanes):
        lanes.append(0)
    lanes[lane] = t + dur
    ms = f' data-media-start="{mstart}"' if mstart else ""
    sfx_markup.append(
        f'      <audio id="sfx{k:02d}" class="clip" src="assets/sfx/{f}" data-start="{round(t, 3)}" '
        f'data-duration="{dur}"{ms} data-volume="{vol}" data-track-index="{10 + lane}"></audio>'
        f'<!-- {why} -->')

idx = (ROOT / "index.html").read_text(encoding="utf-8")
idx = re.sub(r"(<!-- SFX:BEGIN -->)(.*?)(<!-- SFX:END -->)",
             lambda m: m.group(1) + "\n" + "\n".join(sfx_markup) + "\n      " + m.group(3), idx, flags=re.S)
(ROOT / "index.html").write_text(idx, encoding="utf-8")

print("chat items:", len(items), "pills:", len(pills), "sfx:", len(SFX), "lanes:", len(lanes))
for b in cap_data:
    print(b["id"], b["kind"], b["start"], "->", b["exit"], "shifts", b["shifts"])
for p in pill_data[:4]:
    print(p["id"], p["start"], p["exit"], p["tokens"][:4])
