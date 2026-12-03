# -*- coding: utf-8 -*-
"""Build the main-film project from .work/ sources.

  captions_src.py -> compositions/captions.html   (aligned to the ASR word stamps)
  events.py       -> compositions/overlays.html   (cards, rings, chapter titles)
                  -> index.html                   (stage, chapter moves, lenses, SFX lane)

Run from the project root:  python -I .work/build.py [--4k]
--4k only swaps the A-roll to the 4K file; lenses always read the 4K file.
"""
import difflib, html, json, pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / ".work"))
from captions_src import CAPS  # noqa: E402
from events import CHAPTERS, E  # noqa: E402

FOURK = "--4k" in sys.argv
DUR = 826.733  # 24802 frames @ 30 fps (source 826.748)
AROLL = "assets/video/main-4k-g30.mp4" if FOURK else "assets/video/main-1080-g30.mp4"
LENS_SRC = "assets/video/main-4k-g30.mp4"
ASR = ROOT / ".work" / "asr.jsonl"
PUNCT = set("，。、：；？！「」『』（）～…,.!?:;\"'[] 　|-_／/＋+→・×")

# chapter move: the frame shrinks to the right, the title sits in the left column
CH_SCALE, CH_X, CH_Y = 0.68, 550, 173
CH_IN, CH_HOLD, CH_OUT = 0.6, 2.4, 0.6
FACE = (1460, 640)  # face cam box: x >= 1460 and y >= 640


def esc(s):
    return html.escape(s, quote=False)


def em(text):
    """[詞] -> blue emphasis."""
    def t(s):  # "/" = line break in card text
        return esc(s).replace("/", "<br />")
    out, pos = [], 0
    for m in re.finditer(r"\[(.+?)\]", text):
        out.append(t(text[pos:m.start()]))
        out.append(f'<span class="em">{t(m.group(1))}</span>')
        pos = m.end()
    out.append(t(text[pos:]))
    return "".join(out)


def plain(text):
    return re.sub(r"[\[\]]", "", text)


# ====================================================================== captions
caps, voices = [], []
for line in CAPS.strip().splitlines():
    line = line.strip()
    if not line:
        continue
    if line.startswith("@V"):
        head, txt = line[2:].split("|", 1)
        a, b, *tag = head.split()
        voices.append({"a": float(a), "b": float(b), "tag": " ".join(tag), "text": txt.strip()})
    else:
        caps.append({"text": line})


def keyc(c):
    return c.lower()


asr_chars = []  # (char, start, end)
for row in ASR.read_text(encoding="utf-8").splitlines():
    d = json.loads(row)
    for s, e, t, _p in d["w"]:
        chars = [c for c in t if c not in PUNCT and not c.isspace()]
        n = max(1, len(chars))
        for i, c in enumerate(chars):
            asr_chars.append((keyc(c), s + (e - s) * i / n, s + (e - s) * (i + 1) / n))
# drop the character voice from the stream (it is captioned separately, at fixed times)
asr_chars = [c for c in asr_chars if not any(v["a"] - 0.2 <= c[1] <= v["b"] + 0.1 for v in voices)]

cap_chars = []  # (char, caption index)
for k, c in enumerate(caps):
    for ch in plain(c["text"]):
        if ch in PUNCT or ch.isspace():
            continue
        cap_chars.append((keyc(ch), k))

sm = difflib.SequenceMatcher(a=[c for c, _ in cap_chars], b=[c for c, _, _ in asr_chars], autojunk=False)
times = {}
for a, b, n in sm.get_matching_blocks():
    for i in range(n):
        k = cap_chars[a + i][1]
        times.setdefault(k, []).append(asr_chars[b + i][1:])
for k, c in enumerate(caps):
    ts = sorted(times.get(k, []))
    if ts:
        # ignore a stray first/last match far from the rest of the line
        mid = ts[len(ts) // 2][0]
        nchar = len([x for x in plain(c["text"]) if x not in PUNCT and not x.isspace()])
        span = 0.42 * nchar + 1.5
        ts = [t for t in ts if abs(t[0] - mid) <= span] or ts
        c["s"], c["e"] = ts[0][0], ts[-1][1]
        c["cov"] = len(ts) / max(1, nchar)
# interpolate captions with no match
for k, c in enumerate(caps):
    if "s" not in c:
        prev = next((caps[j]["e"] for j in range(k - 1, -1, -1) if "e" in caps[j]), 0.0)
        nxt = next((caps[j]["s"] for j in range(k + 1, len(caps)) if "s" in caps[j]), DUR)
        c["s"], c["e"], c["cov"] = prev + 0.05, max(prev + 0.6, nxt - 0.05), 0.0

# one timeline of caption items (speech + voice), sorted
items = [dict(kind="c", s=c["s"], e=c["e"], text=c["text"], cov=c["cov"]) for c in caps]
items += [dict(kind="v", s=v["a"], e=v["b"], text=v["text"], tag=v["tag"], cov=1) for v in voices]
items.sort(key=lambda x: x["s"])
for i, it in enumerate(items):
    nxt = items[i + 1]["s"] if i + 1 < len(items) else DUR
    it["start"] = round(max(0.0, it["s"] - 0.08), 3)
    hold = max(it["e"] + 0.45, it["start"] + 0.8)
    it["exit"] = round(min(hold, nxt - 0.1, DUR - 0.05), 3)
    if it["exit"] - it["start"] < 0.35:
        it["exit"] = round(it["start"] + 0.35, 3)


def est_width(text, px=50):
    w = 0.0
    for ch in plain(text):
        w += px * (0.3 if ch == " " else 0.58 if ch.isascii() else 1.0)
    return w


cap_markup, cap_data = [], []
for i, it in enumerate(items):
    gid = f"c{i:03d}"
    if est_width(it["text"]) > 900:
        print("WARN caption wide:", it["text"], round(est_width(it["text"])))
    dur = round(it["exit"] + 0.1 - it["start"], 3)
    if it["kind"] == "v":
        inner = f'<div class="in v"><span class="vt">{esc(it["tag"])}</span><span>「{esc(it["text"])}」</span></div>'
    else:
        inner = f'<div class="in">{em(it["text"])}</div>'
    cap_markup.append(f'<div id="{gid}" class="clip cap" data-start="{it["start"]}" data-duration="{dur}" data-track-index="0">{inner}</div>')
    cap_data.append([gid, it["start"], it["exit"]])

SHARED = (ROOT / ".work" / "src" / "_shared.css").read_text(encoding="utf-8")

captions_html = f"""<template>
  <style>
{SHARED}
    #root {{ position: absolute; inset: 0; }}
    /* one line in the taskbar band, centred on the screen window, clear of the face cam (x >= 1460) */
    .cap {{ position: absolute; left: 0; right: 0; bottom: 18px; display: flex; justify-content: center; }}
    .cap .in {{ display: block; box-sizing: border-box; height: 80px; line-height: 80px !important; padding: 0 36px;
      border-radius: 40px; background: var(--surface); box-shadow: 0 18px 40px -18px rgba(24,26,32,.5), 0 2px 8px rgba(24,26,32,.08);
      color: var(--ink); font: 700 50px/1 var(--font); letter-spacing: .01em; white-space: nowrap; }}
    .cap .in.v {{ display: flex; align-items: center; gap: 18px; background: #e9e9eb; }}
    .cap .vt {{ display: inline-flex; align-items: center; height: 54px; padding: 0 20px; border-radius: 27px;
      background: var(--blue); color: #fff; font: 800 36px/1 var(--font); }}
  </style>
  <div id="root" data-composition-id="captions" data-width="1920" data-height="1080">
{chr(10).join('    ' + m for m in cap_markup)}
  </div>
  <script>
    (function () {{
      const C = {json.dumps(cap_data)};
      const tl = gsap.timeline({{ paused: true }});
      C.forEach(([id, a, b]) => {{
        const el = document.getElementById(id).querySelector(".in");
        tl.fromTo(el, {{ opacity: 0, y: 8 }}, {{ opacity: 1, y: 0, duration: 0.14, ease: "power2.out", immediateRender: false }}, a);
        tl.fromTo(el, {{ opacity: 1 }}, {{ opacity: 0, duration: 0.1, ease: "power1.in", immediateRender: false }}, b);
      }});
      window.__timelines["captions"] = tl;
    }})();
  </script>
</template>
"""
(ROOT / "compositions").mkdir(exist_ok=True)
(ROOT / "compositions" / "captions.html").write_text(captions_html, encoding="utf-8")

# ====================================================================== overlays
ICON = {
    "mark": '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4.2L6 21z" fill="#fff"/></svg>',
    "down": '<svg viewBox="0 0 24 24"><path d="M12 4v13M5.5 11.5 12 18l6.5-6.5" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    "warn": '<svg viewBox="0 0 24 24"><path d="M12 5v9" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/><circle cx="12" cy="19" r="2" fill="#fff"/></svg>',
    "check": '<svg viewBox="0 0 24 24"><path d="M5 12.5 10 17.5 19 7" stroke="#fff" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
}
LOGO = "assets/logos/"
ov, tw, sfx = [], [], []  # markup, tween JS lines, (t, file, vol, dur, mstart, why)
ids = iter(range(1000))


def S(t, f, vol, dur, why, mstart=None):
    sfx.append((t, f, vol, dur, mstart, why))


def clip(eid, ev, cls, style, inner):
    d = round(ev["t1"] - ev["t0"] + 0.4, 3)
    ov.append(f'<div id="{eid}" class="clip {cls}" data-start="{ev["t0"]}" data-duration="{d}" data-track-index="{ev["track"]}" style="{style}">{inner}</div>')


def card_in_out(eid, ev):
    tw.append(f'inout("#{eid}", {ev["t0"]}, {ev["t1"]});')


def appear(sel, t):
    tw.append(f'pop("{sel}", {t});')


def tile(logo, full=False, sm=False):
    cls = "tile" + (" full" if full else "") + (" sm" if sm else "")
    return f'<div class="{cls}"><img src="{LOGO}{logo}" alt="" /></div>'


def fits(ev, x, y, w, h):
    if x + w > FACE[0] and y + h > FACE[1]:
        print("WARN face-cam overlap:", ev["kind"], ev["t0"], (x, y, w, h))
    if y + h > 975:
        print("WARN caption-band overlap:", ev["kind"], ev["t0"], (x, y, w, h))


# chapter windows must stay free of everything that is pinned to screen coordinates
ch_windows = []
for n, (t, title, sub) in enumerate(CHAPTERS):
    a = t
    b = t + CH_HOLD + CH_OUT if t > 0 else CH_HOLD - 0.2 + CH_OUT
    ch_windows.append((a, b))
for ev in E:
    for a, b in ch_windows:
        if ev["t0"] < b and ev["t1"] > a:
            print("WARN event inside chapter move:", ev["kind"], ev["t0"], (a, b))

track = {}
for ev in sorted(E, key=lambda e: e["t0"]):
    # Studio lane: first lane free at t0
    lane = 0
    while track.get(lane, -1) > ev["t0"]:
        lane += 1
    track[lane] = ev["t1"] + 0.4
    ev["track"] = 1 + lane

lenses = []
for ev in E:
    k = ev["kind"]
    eid = f"e{next(ids):03d}"
    ev["id"] = eid
    if k == "svc":
        chips = "".join(f'<span id="{eid}-c{i}" class="chip">{esc(c)}</span>' for i, (_t, c) in enumerate(ev.get("chips", [])))
        inner = (f'<div class="row">{tile(ev["logo"], ev.get("full", False))}<div><div class="h2">{esc(ev["name"])}</div>'
                 f'<div class="lab">{esc(ev["sub"])}</div></div></div>' + (f'<div class="chips">{chips}</div>' if chips else ""))
        clip(eid, ev, "card", f'left:{ev["x"]}px;top:{ev["y"]}px;width:{ev["w"]}px', inner)
        card_in_out(eid, ev)
        S(ev["t0"], "swoosh-light.mp3", 1.2, 0.7, f'card: {ev["name"]}')
        for i, (t, _c) in enumerate(ev.get("chips", [])):
            appear(f"#{eid}-c{i}", t)
            S(t, "ui-tick.mp3", 0.7, 0.15, f"chip: {_c}")
        fits(ev, ev["x"], ev["y"], ev["w"], 230 + 70 * len(ev.get("chips", [])))
    elif k == "note":
        icon = ICON["warn"] if ev.get("red") else ICON[ev.get("icon", "mark")]
        title = ev.get("title", "記下來")
        lines = "".join(f'<div id="{eid}-l{i}" class="nl">{em(s)}</div>' for i, (_t, s) in enumerate(ev.get("lines", [])))
        inner = (f'<div class="row nh"><div class="badge{" red" if ev.get("red") else ""}">{icon}</div>'
                 f'<div class="nt{" red" if ev.get("red") else ""}">{esc(title)}</div></div>'
                 f'<div class="nb">{em(ev["body"])}</div>{lines}')
        clip(eid, ev, "card note", f'left:{ev["x"]}px;top:{ev["y"]}px;width:{ev["w"]}px', inner)
        card_in_out(eid, ev)
        S(ev["t0"], "notification-b.mp3" if ev.get("red") else "pop-b.mp3", 0.34 if ev.get("red") else 0.5, 1.0 if ev.get("red") else 0.5,
          f"note: {plain(ev['body'])}")
        for i, (t, _s) in enumerate(ev.get("lines", [])):
            appear(f"#{eid}-l{i}", t)
            S(t, "ui-tick.mp3", 0.6, 0.15, f"note line: {plain(_s)}")
        fits(ev, ev["x"], ev["y"], ev["w"], 200 + 60 * len(ev.get("lines", [])))
    elif k == "prompt":
        pre = f'<div class="pre">{esc(ev["pre"])}</div>' if ev.get("pre") else ""
        # per-character spans revealed in the order he dictates them
        chars, blue = [], False
        for ch in ev["text"]:
            if ch == "[":
                blue = True
                continue
            if ch == "]":
                blue = False
                continue
            chars.append(f'<span class="k{" em" if blue else ""}">{esc(ch)}</span>')
        inner = (f'<div class="row ph">{tile("openai-ink.svg", sm=True)}<div class="lab">對 Codex 說</div></div>{pre}'
                 f'<div class="pt">{"".join(chars)}</div>')
        clip(eid, ev, "card prompt", f'left:{ev["x"]}px;top:{ev["y"]}px;width:{ev["w"]}px', inner)
        card_in_out(eid, ev)
        a, b = ev["rv"]
        tw.append(f'typeon("#{eid}", {a + 0.3}, {b});')
        S(ev["t0"], "whoosh-b.mp3", 0.24, 0.55, "prompt card")
        S(a + 0.3, "typing-b.mp3", 1.0, 0.66, "prompt types in", mstart=0.4)
        fits(ev, ev["x"], ev["y"], ev["w"], 160 + 54 * (len(plain(ev["text"])) * 40 // (ev["w"] - 64) + 1))
    elif k == "ring":
        clip(eid, ev, "ring", f'left:{ev["x"]}px;top:{ev["y"]}px;width:{ev["w"]}px;height:{ev["h"]}px', "")
        tw.append(f'ring("#{eid}", {ev["t0"]}, {ev["t1"]});')
        S(ev["t0"], "ui-tick.mp3", 0.8, 0.15, "highlight")
        fits(ev, ev["x"], ev["y"], ev["w"], ev["h"])
        if ev.get("tag"):
            tid = eid + "t"
            ov.append(f'<div id="{tid}" class="clip tag" data-start="{ev["t0"]}" data-duration="{round(ev["t1"] - ev["t0"] + 0.4, 3)}" '
                      f'data-track-index="{ev["track"]}" style="left:{ev["tx"]}px;top:{ev["ty"]}px">{esc(ev["tag"])}</div>')
            tw.append(f'inout("#{tid}", {ev["t0"] + 0.12}, {ev["t1"]});')
    elif k == "lens":
        lenses.append(ev)
        if ev.get("tag"):
            tid = eid + "t"
            ov.append(f'<div id="{tid}" class="clip tag" data-start="{ev["t0"]}" data-duration="{round(ev["t1"] - ev["t0"] + 0.4, 3)}" '
                      f'data-track-index="{ev["track"]}" style="left:{ev["tx"]}px;top:{ev["ty"]}px">{esc(ev["tag"])}</div>')
            tw.append(f'inout("#{tid}", {ev["t0"] + 0.3}, {ev["t1"] - 0.15});')
        dw, dh = ev["rw"] * ev["s"], ev["rh"] * ev["s"]
        fits(ev, ev["dx"], ev["dy"], dw, dh)
        S(ev["t0"], "click-b.mp3", 0.55, 0.3, "lens opens")
    elif k == "demo":
        dots = "".join(f'<i id="{eid}-d{i}"></i>' for i in range(4))
        inner = (f'<div class="lab">同一句台詞</div><div class="h2">四種演法</div><div class="dots">{dots}</div>')
        clip(eid, ev, "card demo", f'left:{ev["x"]}px;top:{ev["y"]}px;width:{ev["w"]}px', inner)
        card_in_out(eid, ev)
        S(ev["t0"], "swoosh-light.mp3", 1.1, 0.7, "demo card")
        for i, t in enumerate(ev["beats"]):
            tw.append(f'dot("#{eid}-d{i}", {t});')
    elif k == "aipro":
        inner = (f'<div class="row">{tile("gemini.svg")}<div><div class="h2">Google AI Pro</div><div class="lab">訂閱方案</div></div></div>'
                 f'<div id="{eid}-n" class="row big"><span class="num">200</span><span class="lab">個 Colab 運算單元<br />每個月都有</span></div>'
                 f'<div class="chips"><span id="{eid}-c0" class="chip">多數人用不完</span></div>')
        clip(eid, ev, "card", f'left:{ev["x"]}px;top:{ev["y"]}px;width:{ev["w"]}px', inner)
        card_in_out(eid, ev)
        appear(f"#{eid}-n", 138.7)
        appear(f"#{eid}-c0", 143.7)
        S(ev["t0"], "swoosh-light.mp3", 1.2, 0.7, "Google AI Pro card")
        S(138.7, "pop-b.mp3", 0.5, 0.5, "200 units")
        S(143.7, "ui-tick.mp3", 0.7, 0.15, "多數人用不完")
    elif k == "emo":
        rows = "".join(
            f'<div id="{eid}-r{i}" class="er"><span class="en">{i + 1}</span><span class="et">{esc(a)}</span>'
            f'<span class="ed">{esc(b)}</span></div>' for i, (a, b) in enumerate(ev["rows"]))
        inner = f'<div class="lab">同一句「原來你是這樣想的」</div><div class="h2 eh">四種情緒版本</div>{rows}'
        clip(eid, ev, "card emo", f'left:{ev["x"]}px;top:{ev["y"]}px;width:{ev["w"]}px', inner)
        card_in_out(eid, ev)
        S(ev["t0"], "swoosh-light.mp3", 1.1, 0.7, "four emotions card")
        tw.append(f'emo("#{eid}", {json.dumps(ev["marks"])});')
    elif k == "result":
        inner = (f'<div class="lab">處理耗時</div><div class="row big"><span class="num">24</span><span class="h2">分鐘</span></div>'
                 f'<div class="lab sm2">Colab A100・LongCat</div>'
                 f'<div id="{eid}-c0" class="chips"><span class="chip">生成 10 秒影片</span></div>')
        clip(eid, ev, "card result", f'left:{ev["x"]}px;top:{ev["y"]}px;width:{ev["w"]}px', inner)
        card_in_out(eid, ev)
        appear(f"#{eid}-c0", 777.3)
        S(ev["t0"], "sparkle-b.mp3", 0.15, 1.6, "the lip-sync video is back")
        S(777.3, "ui-tick.mp3", 0.7, 0.15, "10 秒影片")
    elif k == "cost":
        inner = (f'<div class="lab">這支 10 秒影片的成本</div>'
                 f'<div id="{eid}-a" class="cr">{tile("colab.svg", sm=True)}<div><div class="ct">Colab 運算</div><div class="lab">用 AI Pro 訂閱額度</div></div></div>'
                 f'<div id="{eid}-b" class="cr">{tile("fishaudio-app.png", full=True, sm=True)}<div><div class="ct">Fish Audio API</div>'
                 f'<div id="{eid}-p" class="row"><span class="lab">約</span><span class="num em cp">US$0.01</span></div></div></div>')
        clip(eid, ev, "card cost", f'left:{ev["x"]}px;top:{ev["y"]}px;width:{ev["w"]}px', inner)
        card_in_out(eid, ev)
        appear(f"#{eid}-a", 782.6)
        appear(f"#{eid}-b", 787.5)
        appear(f"#{eid}-p", 790.2)
        S(ev["t0"], "swoosh-light.mp3", 1.1, 0.7, "cost card")
        S(790.2, "coin-drop.mp3", 0.22, 1.3, "US$0.01")
    elif k == "links":
        rows = "".join(f'<div id="{eid}-r{i}" class="lr"><span class="badge sm">{ICON["check"]}</span><span class="body">{esc(s)}</span></div>'
                       for i, s in enumerate(["教學連結", "工作包", "提示詞"]))
        inner = (f'<div class="row nh"><div class="badge">{ICON["down"]}</div><div class="nt">說明欄・置頂留言</div></div>{rows}')
        clip(eid, ev, "card links", f'left:{ev["x"]}px;top:{ev["y"]}px;width:{ev["w"]}px', inner)
        card_in_out(eid, ev)
        S(ev["t0"], "swoosh-light.mp3", 1.1, 0.7, "links card")
        for i, t in enumerate([797.0, 798.6, 799.9]):
            appear(f"#{eid}-r{i}", t)
            S(t, "ui-tick.mp3", 0.6, 0.15, "links row")
    elif k == "sponsor":
        inner = (f'<div class="row">{tile("fishaudio-app.png", full=True)}<div><div class="lab">感謝贊助本集</div><div class="h2">Fish Audio</div></div></div>'
                 f'<div class="chips"><span id="{eid}-c0" class="chip">推薦 Drama 3</span></div>'
                 f'<div id="{eid}-l" class="nl">為你的數字人<span class="em">注入靈魂</span></div>')
        clip(eid, ev, "card", f'left:{ev["x"]}px;top:{ev["y"]}px;width:{ev["w"]}px', inner)
        card_in_out(eid, ev)
        appear(f"#{eid}-c0", 806.6)
        appear(f"#{eid}-l", 816.0)
        S(ev["t0"], "swoosh-light.mp3", 1.1, 0.7, "sponsor card")
        S(806.6, "ui-tick.mp3", 0.7, 0.15, "Drama 3 chip")
        S(816.0, "sparkle-b.mp3", 0.13, 1.6, "注入靈魂")

# chapter titles (left column while the frame is shrunk)
NCH = len(CHAPTERS)
for n, (t, title, sub) in enumerate(CHAPTERS):
    cid = f"ch{n + 1:02d}"
    dots = "".join(f'<i class="{"on" if i == n else "past" if i < n else ""}"></i>' for i in range(NCH))
    t_in = t + 0.32 if t > 0 else 0.0
    t_out = t + CH_HOLD - 0.1 if t > 0 else CH_HOLD - 0.3
    d = round(t_out + 0.45 - t, 3)
    ov.append(f'<div id="{cid}" class="clip chap" data-start="{t}" data-duration="{d}" data-track-index="20">'
              f'<div class="cl">第 {n + 1} 章</div><div class="cti">{esc(title)}</div>'
              + (f'<div class="cs">{esc(sub)}</div>' if sub else "") + f'<div class="cd">{dots}</div></div>')
    tw.append(f'chap("#{cid}", {t_in}, {t_out}, {"true" if t == 0 else "false"});')
    if t > 0:
        S(t + 0.02, "soft-whoosh.mp3", 0.3, 0.9, f"chapter {n + 1}: frame steps aside")
        S(t + CH_HOLD + 0.02, "whoosh-b.mp3", 0.2, 0.55, f"chapter {n + 1}: frame returns")
    S(t_in + 0.12, "ui-tick.mp3", 0.6, 0.15, f"chapter {n + 1} title")

overlays_html = f"""<template>
  <style>
{SHARED}
    #root {{ position: absolute; inset: 0; }}
    .card .row + .chips {{ margin-top: 22px; }}
    .note .nb {{ margin-top: 18px; font: 800 46px/1.22 var(--font); }}
    .nl {{ margin-top: 12px; font: 700 38px/1.3 var(--font); color: var(--ink2); }}
    .prompt .ph {{ gap: 16px; }}
    .prompt .pre {{ display: inline-block; margin-top: 16px; padding: 7px 18px 8px; line-height: 1.25 !important; border-radius: 14px;
      background: var(--fill); color: var(--ink2); font: 600 36px/1 var(--font); }}
    .prompt .pt {{ margin-top: 16px; font: 700 40px/1.36 var(--font); }}
    .prompt .k {{ opacity: 0.16; }}
    .demo .h2 {{ margin-top: 6px; font-size: 56px; }}
    .demo .dots {{ display: flex; gap: 16px; margin-top: 22px; }}
    .demo .dots i {{ display: block; width: 76px; height: 14px; border-radius: 7px; background: var(--fill); }}
    .big {{ margin-top: 20px; gap: 18px; align-items: flex-end; }}
    .big .num {{ font-size: 112px; color: var(--blue); }}
    .big .lab {{ padding-bottom: 6px; }}
    .emo .eh {{ margin: 4px 0 14px; }}
    .emo .er {{ display: flex; align-items: center; gap: 16px; padding: 10px 14px; margin: 0 -14px; border-radius: 24px; white-space: nowrap; }}
    .emo .en {{ flex: none; width: 54px; height: 54px; border-radius: 50%; background: var(--fill); color: var(--ink2);
      display: grid; place-items: center; font: 800 32px/1 var(--font); }}
    .emo .et {{ font: 800 42px/1.15 var(--font); min-width: 168px; }}
    .emo .ed {{ font: 600 36px/1.2 var(--font); color: var(--ink2); }}
    .result .sm2 {{ margin-top: 10px; }}
    .cost .cr {{ display: flex; align-items: center; gap: 18px; margin-top: 20px; }}
    .cost .ct {{ font: 800 40px/1.15 var(--font); }}
    .cost .cp {{ font-size: 64px; margin-left: 10px; }}
    .links .lr {{ display: flex; align-items: center; gap: 16px; margin-top: 16px; }}
    .badge.sm {{ width: 46px; height: 46px; }}
    .badge.sm svg {{ width: 24px; height: 24px; }}
    /* chapter title: left column beside the shrunken frame (frame x {CH_X}-{CH_X + round(1920 * CH_SCALE)}) */
    .chap {{ position: absolute; left: 70px; width: 450px; word-break: keep-all; top: 0; height: 1080px; display: flex; flex-direction: column;
      justify-content: center; color: var(--ink); font-family: var(--font); }}
    .chap .cl {{ font: 800 38px/1 var(--font); color: var(--blue); }}
    .chap .cti {{ margin-top: 18px; font: 800 60px/1.14 var(--font); letter-spacing: -0.01em; }}
    .chap .cs {{ margin-top: 18px; font: 600 36px/1.3 var(--font); color: var(--ink2); }}
    .chap .cd {{ display: flex; gap: 9px; margin-top: 34px; }}
    .chap .cd i {{ display: block; width: 22px; height: 8px; border-radius: 4px; background: rgba(60,60,67,.16); }}
    .chap .cd i.past {{ background: rgba(0,122,255,.35); }}
    .chap .cd i.on {{ width: 46px; background: var(--blue); }}
  </style>
  <div id="root" data-composition-id="overlays" data-width="1920" data-height="1080">
{chr(10).join('    ' + m for m in ov)}
  </div>
  <script>
    (function () {{
      const tl = gsap.timeline({{ paused: true }});
      const IR = {{ immediateRender: false }};
      function inout(sel, a, b) {{
        tl.fromTo(sel, {{ opacity: 0, y: 16, scale: 0.97 }}, {{ opacity: 1, y: 0, scale: 1, duration: 0.45, ease: "back.out(1.3)", ...IR }}, a);
        tl.fromTo(sel, {{ opacity: 1, y: 0, scale: 1 }}, {{ opacity: 0, y: 10, scale: 0.98, duration: 0.3, ease: "power2.in", ...IR }}, b);
      }}
      function pop(sel, t) {{
        tl.fromTo(sel, {{ opacity: 0, y: 10 }}, {{ opacity: 1, y: 0, duration: 0.32, ease: "back.out(1.8)" }}, t);
      }}
      function ring(sel, a, b) {{
        tl.fromTo(sel, {{ opacity: 0, scale: 1.14 }}, {{ opacity: 1, scale: 1, duration: 0.34, ease: "back.out(2)", ...IR }}, a);
        tl.fromTo(sel, {{ opacity: 1 }}, {{ opacity: 0, duration: 0.22, ease: "power1.in", ...IR }}, b);
      }}
      function typeon(sel, a, b) {{
        const ks = document.querySelectorAll(sel + " .k");
        const step = Math.max(0.012, (b - a) / Math.max(1, ks.length));
        tl.to(ks, {{ opacity: 1, duration: 0.08, ease: "none", stagger: step }}, a);
      }}
      function dot(sel, t) {{
        tl.fromTo(sel, {{ backgroundColor: "#f0f0f4" }}, {{ backgroundColor: "#007aff", duration: 0.25, ease: "power1.out" }}, t);
      }}
      function emo(sel, marks) {{
        let prev = null;
        marks.forEach(([t, i]) => {{
          if (prev !== null) {{
            tl.to(sel + "-r" + prev, {{ backgroundColor: "rgba(232,241,255,0)", duration: 0.2 }}, t);
            tl.to(sel + "-r" + prev + " .en", {{ backgroundColor: "#f0f0f4", color: "#6e6e73", duration: 0.2 }}, t);
          }}
          if (i !== null) {{
            tl.fromTo(sel + "-r" + i, {{ backgroundColor: "rgba(232,241,255,0)" }}, {{ backgroundColor: "rgba(232,241,255,1)", duration: 0.2, ...IR }}, t);
            tl.fromTo(sel + "-r" + i + " .en", {{ backgroundColor: "#f0f0f4", color: "#6e6e73" }}, {{ backgroundColor: "#007aff", color: "#ffffff", duration: 0.2, ...IR }}, t);
          }}
          prev = i;
        }});
      }}
      function chap(sel, a, b, first) {{
        const parts = [sel + " .cl", sel + " .cti", sel + " .cs", sel + " .cd"].filter((s) => document.querySelector(s));
        if (first) tl.set(parts, {{ opacity: 1, x: 0 }}, 0);
        else tl.fromTo(parts, {{ opacity: 0, x: -24 }}, {{ opacity: 1, x: 0, duration: 0.45, ease: "power3.out", stagger: 0.07, ...IR }}, a);
        tl.fromTo(parts, {{ opacity: 1, x: 0 }}, {{ opacity: 0, x: -18, duration: 0.3, ease: "power2.in", stagger: 0.03, ...IR }}, b);
      }}
      {chr(10).join('      ' + x for x in tw)}
      window.__timelines["overlays"] = tl;
    }})();
  </script>
</template>
"""
(ROOT / "compositions" / "overlays.html").write_text(overlays_html, encoding="utf-8")

# ====================================================================== index.html
stage_js = []
for n, (t, _title, _sub) in enumerate(CHAPTERS):
    shrunk = f"{{ x: {CH_X}, y: {CH_Y}, scale: {CH_SCALE}, borderRadius: 38 }}"
    full = "{ x: 0, y: 0, scale: 1, borderRadius: 0 }"
    if t == 0:
        stage_js.append(f'tl.set("#stage", {shrunk}, 0);')
        back = CH_HOLD - 0.2
    else:
        stage_js.append(f'tl.fromTo("#stage", {full}, {{ ...{shrunk}, duration: {CH_IN}, ease: "power3.inOut", immediateRender: false }}, {t});')
        back = t + CH_HOLD
    stage_js.append(f'tl.fromTo("#stage", {shrunk}, {{ ...{full}, duration: {CH_OUT}, ease: "power3.inOut", immediateRender: false }}, {round(back, 3)});')

lens_markup, lens_js = [], []
for i, ev in enumerate(lenses):
    s = ev["s"]
    dw, dh = round(ev["rw"] * s, 1), round(ev["rh"] * s, 1)
    lid = f"lz{i:02d}"
    va, vd = round(ev["t0"] - 0.1, 3), round(ev["t1"] - ev["t0"] + 0.25, 3)
    lens_markup.append(
        f'<div id="{lid}" class="lens" style="left:{ev["dx"]}px;top:{ev["dy"]}px;width:{dw}px;height:{dh}px">'
        f'<video id="{lid}v" class="clip" src="{LENS_SRC}" muted playsinline data-start="{va}" data-duration="{vd}" '
        f'data-media-start="{va}" data-track-index="{30 + i % 2}" '
        f'style="left:{round(-ev["rx"] * s, 1)}px;top:{round(-ev["ry"] * s, 1)}px;width:{round(1920 * s, 1)}px;height:{round(1080 * s, 1)}px"></video></div>')
    start = f'{{ x: {ev["rx"] - ev["dx"]}, y: {ev["ry"] - ev["dy"]}, scale: {round(1 / s, 4)}, borderRadius: 0 }}'
    end = "{ x: 0, y: 0, scale: 1, borderRadius: 28 }"
    lens_js += [
        f'tl.fromTo("#{lid}", {start}, {{ ...{end}, duration: 0.5, ease: "power3.out", immediateRender: false }}, {ev["t0"]});',
        f'tl.fromTo("#{lid}", {{ opacity: 0 }}, {{ opacity: 1, duration: 0.14, ease: "none", immediateRender: false }}, {ev["t0"]});',
        f'tl.fromTo("#{lid}", {end}, {{ ...{start}, duration: 0.36, ease: "power2.in", immediateRender: false }}, {round(ev["t1"] - 0.36, 3)});',
        f'tl.fromTo("#{lid}", {{ opacity: 1 }}, {{ opacity: 0, duration: 0.12, ease: "none", immediateRender: false }}, {round(ev["t1"] - 0.12, 3)});',
        f'tl.fromTo("#dim", {{ opacity: 0 }}, {{ opacity: 1, duration: 0.3, ease: "power1.out", immediateRender: false }}, {ev["t0"]});',
        f'tl.fromTo("#dim", {{ opacity: 1 }}, {{ opacity: 0, duration: 0.3, ease: "power1.in", immediateRender: false }}, {round(ev["t1"] - 0.3, 3)});',
    ]

# ---------------------------------------------------------------- SFX lane
lanes, sfx_markup = [], []
seen = set()
sfx = [x for x in sorted(sfx, key=lambda x: x[0]) if not ((round(x[0], 2), x[1]) in seen or seen.add((round(x[0], 2), x[1])))]
for k, (t, f, vol, dur, mstart, why) in enumerate(sfx):
    lane = 0
    while lane < len(lanes) and lanes[lane] > t:
        lane += 1
    if lane == len(lanes):
        lanes.append(0)
    lanes[lane] = t + dur
    ms = f' data-media-start="{mstart}"' if mstart else ""
    sfx_markup.append(f'      <audio id="sfx{k:03d}" class="clip" src="assets/sfx/{f}" data-start="{round(t, 3)}" '
                      f'data-duration="{dur}"{ms} data-volume="{vol}" data-track-index="{40 + lane}"></audio><!-- {esc(why)} -->')

index_html = f"""<!doctype html>
<html lang="zh-Hant">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1920, height=1080" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <style>
      * {{ margin: 0; padding: 0; box-sizing: border-box; }}
      html, body {{ margin: 0; width: 1920px; height: 1080px; overflow: hidden; background: #f2f2f7; }}
      #root {{ position: relative; width: 100%; height: 100%; overflow: hidden; background: #f2f2f7; }}
      /* the screen recording; chapter moves scale this wrapper, never the video clip itself */
      #stage {{ position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; overflow: hidden; transform-origin: 0 0;
        z-index: 1; box-shadow: 0 40px 90px -30px rgba(24, 26, 32, 0.45); }}
      #aroll {{ position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; object-fit: cover; }}
      /* lens: a magnified crop of the 4K source over its own region; a light dim (face stays readable) */
      #dim {{ position: absolute; inset: 0; z-index: 2; opacity: 0; background: rgba(16, 18, 24, 0.2); }}
      .lens {{ position: absolute; z-index: 3; overflow: hidden; opacity: 0; transform-origin: 0 0; background: #fff;
        box-shadow: 0 0 0 5px #fff, 0 40px 90px -24px rgba(16, 18, 24, 0.6); }}
      .lens video {{ position: absolute; }}
      #overlays {{ z-index: 4; }}
      #captions {{ z-index: 5; }}
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="{DUR}" data-width="1920" data-height="1080" data-fps="30">
      <div id="stage">
        <video id="aroll" class="clip" src="{AROLL}" data-start="0" data-duration="{DUR}"
          data-has-audio="true" data-volume="1" playsinline data-track-index="0"></video>
      </div>
      <div id="dim"></div>
      {chr(10).join('      ' + m for m in lens_markup)}

      <div id="overlays" data-composition-id="overlays" data-composition-src="compositions/overlays.html"
        data-start="0" data-duration="{DUR}" data-track-index="2" data-track-kind="graphics" data-width="1920" data-height="1080"></div>
      <div id="captions" data-composition-id="captions" data-composition-src="compositions/captions.html"
        data-start="0" data-duration="{DUR}" data-track-index="1" data-track-kind="captions" data-width="1920" data-height="1080"></div>

      <!-- SFX:BEGIN -->
{chr(10).join(sfx_markup)}
      <!-- SFX:END -->
    </div>
    <script>
      window.__timelines = window.__timelines || {{}};
      const tl = gsap.timeline({{ paused: true }});
      tl.set("#dim", {{ opacity: 0 }}, 0);
      {chr(10).join('      ' + x for x in stage_js)}
      {chr(10).join('      ' + x for x in lens_js)}
      window.__timelines["main"] = tl;
    </script>
  </body>
</html>
"""
(ROOT / "index.html").write_text(index_html, encoding="utf-8")

# ---------------------------------------------------------------- report
low = [(round(it["s"], 2), it["text"], round(it["cov"], 2)) for it in items if it["kind"] == "c" and it["cov"] < 0.5]
print(f"captions: {len(items)} ({len(voices)} voice)  overlays: {len(ov)}  lenses: {len(lenses)}  sfx: {len(sfx)} on {len(lanes)} lanes")
print("low-confidence captions:", len(low))
for x in low:
    print("  ", x)
long_ = [(round(it["start"], 2), round(it["exit"] - it["start"], 2), it["text"]) for it in items if it["exit"] - it["start"] > 0.42 * len(plain(it["text"])) + 2.5]
print("suspiciously long:", long_)
(ROOT / ".work" / "captions_timed.txt").write_text(
    "\n".join(f'{it["start"]:8.2f} {it["exit"]:8.2f} {it["kind"]} {plain(it["text"])}' for it in items), encoding="utf-8")
