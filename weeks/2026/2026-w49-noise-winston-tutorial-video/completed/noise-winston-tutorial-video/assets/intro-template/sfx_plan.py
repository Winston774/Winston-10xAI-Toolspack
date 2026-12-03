# -*- coding: utf-8 -*-
"""Every sound effect, tied to the on-screen event that causes it.

(start, file, volume, duration, media_start, why)
start = visual hit + 1 frame - the file's measured peak offset (hyperframes audio --json),
so the sound lands just after the picture. Volumes bring each file to roughly -26 LUFS,
under the voice. Files and licences: assets/sfx/CREDITS.md + .work/sfx_meta*.json.
"""
F = 1 / 30
PEAK = {
    "bubble-pop.mp3": 0.099, "pop-b.mp3": 0.12, "ui-tick.mp3": 0.075, "click-b.mp3": 0.073,
    "notification-b.mp3": 0.229, "whoosh-b.mp3": 0.162, "soft-whoosh.mp3": 0.453,
    "swoosh-light.mp3": 0.205, "camera-shutter.mp3": 0.11, "coin-drop.mp3": 0.223,
    "sparkle-b.mp3": 0.027, "cartoon-boing.mp3": 0.139, "office-stamp.mp3": 0.11,
    "key-b.mp3": 0.076, "typing-b.mp3": 0.057,
}
VOL = {
    "bubble-pop.mp3": 0.3, "pop-b.mp3": 0.5, "ui-tick.mp3": 0.9, "click-b.mp3": 0.75,
    "notification-b.mp3": 0.38, "whoosh-b.mp3": 0.24, "soft-whoosh.mp3": 0.3,
    "swoosh-light.mp3": 1.5, "camera-shutter.mp3": 0.38, "coin-drop.mp3": 0.22,
    "sparkle-b.mp3": 0.15, "cartoon-boing.mp3": 2.4, "office-stamp.mp3": 0.32,
    "key-b.mp3": 2.8, "typing-b.mp3": 1.3,
}
DUR = {
    "bubble-pop.mp3": 0.2, "pop-b.mp3": 0.5, "ui-tick.mp3": 0.15, "click-b.mp3": 0.3,
    "notification-b.mp3": 1.4, "whoosh-b.mp3": 0.55, "soft-whoosh.mp3": 0.9,
    "swoosh-light.mp3": 0.7, "camera-shutter.mp3": 0.29, "coin-drop.mp3": 1.3,
    "sparkle-b.mp3": 1.6, "cartoon-boing.mp3": 1.2, "office-stamp.mp3": 0.75,
    "key-b.mp3": 0.3, "typing-b.mp3": 0.66,
}
MSTART = {"office-stamp.mp3": 3.0, "typing-b.mp3": 0.4}


def at(hit, f, why, vol=None):
    return (round(hit + F - PEAK[f], 3), f, vol if vol is not None else VOL[f], DUR[f], MSTART.get(f, 0), why)


SFX = [
    # ---- section 1: the avatar dialogue
    at(0.27, "bubble-pop.mp3", "chat bubble 1 (Winston)"),
    at(4.12, "notification-b.mp3", "boss message 好喔 arrives"),
    at(5.59, "bubble-pop.mp3", "chat bubble 3 (Winston)"),
    at(6.24, "ui-tick.mp3", "有通過 selected"),
    at(7.04, "ui-tick.mp3", "selection slides to 沒通過"),
    at(8.16, "click-b.mp3", "詩涵 typing…", 0.55),
    at(8.54, "pop-b.mp3", "chat bubble 4 (詩涵)"),
    at(10.99, "ui-tick.mp3", "emoji slot opens"),
    at(12.67, "bubble-pop.mp3", "chat bubble 5 (Winston)"),
    at(12.88, "pop-b.mp3", "🤔 drops into the slot", 0.7),
    at(13.72, "click-b.mp3", "詩涵 typing…", 0.55),
    at(15.05, "pop-b.mp3", "chat bubble 6 (詩涵)"),
    at(16.63, "office-stamp.mp3", "今晚加班 stamp lands"),
    at(18.0, "bubble-pop.mp3", "chat bubble 7 (Winston)"),
    at(18.69, "cartoon-boing.mp3", "嚇 — startled shake"),
    (round(20.767 - 0.453, 3), "soft-whoosh.mp3", 0.3, 0.9, 0, "cut to camera"),
    # ---- section 2: what she is made of
    at(23.36, "swoosh-light.mp3", "face card rises off the right hand"),
    at(23.82, "ui-tick.mp3", "AI 生成的臉 label"),
    at(25.92, "whoosh-b.mp3", "voice card (Fish Audio) on the left hand"),
    at(29.47, "pop-b.mp3", "官方聲音「詩涵」 + waveform plays", 0.42),
    at(30.44, "sparkle-b.mp3", "the photo comes alive"),
    at(31.9, "ui-tick.mp3", "開源模型 label row"),
    at(32.88, "click-b.mp3", "LongCat mark pops"),
    at(34.96, "soft-whoosh.mp3", "male-voice card on the left finger"),
    at(37.48, "pop-b.mp3", "✓ 我本人錄音"),
    # ---- section 3: the promise
    at(38.14, "swoosh-light.mp3", "capsule: 今天教你"),
    at(40.1, "key-b.mp3", "Codex mark (a keystroke)"),
    at(41.12, "ui-tick.mp3", "低成本"),
    at(43.52, "bubble-pop.mp3", "her avatar pops in"),
    at(44.26, "pop-b.mp3", "數字人角色", 0.35),
    at(45.34, "camera-shutter.mp3", "一張圖片 card"),
    at(46.12, "swoosh-light.mp3", "一句台詞 card", 1.3),
    at(46.42, "typing-b.mp3", "the line types itself"),
    at(47.34, "pop-b.mp3", "✓ image"),
    at(47.46, "bubble-pop.mp3", "✓ line"),
    # ---- section 4: why it is cheap
    at(49.76, "swoosh-light.mp3", "配音一句 card"),
    at(52.4, "coin-drop.mp3", "US$0.01 — one cent"),
    at(52.74, "ui-tick.mp3", "< slides in: under a cent"),
    at(53.26, "soft-whoosh.mp3", "LongCat card on the right hand"),
    at(54.64, "ui-tick.mp3", "開源模型 lights"),
    at(56.0, "pop-b.mp3", "授權費 US$0"),
    at(57.14, "whoosh-b.mp3", "Colab card on the left hand"),
    at(58.82, "click-b.mp3", "GPU 租用時間"),
    at(60.6, "swoosh-light.mp3", "Google AI Pro card"),
    at(64.06, "ui-tick.mp3", "每月 / Colab 運算單元 light"),
    at(65.82, "pop-b.mp3", "count lands on 200"),
    at(67.0, "bubble-pop.mp3", "多數人用不完"),
    # ---- section 5: the factory, the sponsor, the kit
    at(68.78, "soft-whoosh.mp3", "capsule: 活用 Colab ＋ Drama 3"),
    at(70.98, "bubble-pop.mp3", "Colab mark"),
    at(71.6, "ui-tick.mp3", "＋"),
    at(72.04, "pop-b.mp3", "Fish Audio mark"),
    at(75.95, "swoosh-light.mp3", "capsule turns into 在家搭建你的數字人工廠", 1.2),
    at(77.0, "bubble-pop.mp3", "her avatar"),
    at(77.18, "sparkle-b.mp3", "你的數字人工廠 — the payoff", 0.17),
    at(78.24, "whoosh-b.mp3", "sponsor disclosure card"),
    at(80.18, "swoosh-light.mp3", "實作包 card"),
    at(80.64, "ui-tick.mp3", "kit contents list in"),
    at(81.96, "ui-tick.mp3", "↓ 放在說明欄"),
]
