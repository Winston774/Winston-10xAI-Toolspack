# -*- coding: utf-8 -*-
"""Word-level ASR for a Noise Winston video (faster-whisper), Traditional Chinese (Taiwan).

Writes one JSON line per segment: {"s", "e", "t", "w": [[start, end, word, prob], ...]}.

  ffmpeg -i film.mp4 -vn -ac 1 -ar 16000 -c:a pcm_s16le film16.wav
  python transcribe.py film16.wav asr.jsonl --prompt "Codex、Fish Audio Drama 3、LongCat、Colab、詩涵"

Defaults match the machine EP51 was made on: the small model from the Video_editor venv,
on CPU (CUDA lacks cublas64_12.dll there). Pass --device cuda where CUDA works.
"""
import argparse, json, wave

import numpy as np
from faster_whisper import WhisperModel
from opencc import OpenCC

ap = argparse.ArgumentParser()
ap.add_argument("audio", help="16 kHz mono PCM wav")
ap.add_argument("out")
ap.add_argument("--model", default=r"D:/Codex/Video_editor/.local-editor/models/faster-whisper-small")
ap.add_argument("--device", default="cpu")
ap.add_argument("--prompt", default="", help="names and terms that appear in this episode")
ap.add_argument("--chunk", type=float, default=100.0, help="seconds per pass (2 s overlap each side)")
args = ap.parse_args()

model = WhisperModel(args.model, device=args.device,
                     compute_type="int8" if args.device == "cpu" else "int8_float16", cpu_threads=8)
conv = OpenCC("s2twp").convert
with wave.open(args.audio, "rb") as w:
    rate = w.getframerate()
    y = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
step, ov = int(args.chunk * rate), 2 * rate
with open(args.out, "w", encoding="utf-8", newline="\n") as f:
    for i in range(0, len(y), step):
        pre = max(0, i - ov)
        x = y[pre:min(len(y), i + step + ov)].astype(np.float32) / 32768
        off = pre / rate
        segs, _ = model.transcribe(x, language="zh", word_timestamps=True, beam_size=5, vad_filter=True,
                                   vad_parameters={"min_silence_duration_ms": 280, "speech_pad_ms": 200},
                                   condition_on_previous_text=False, initial_prompt=args.prompt or None)
        for s in segs:
            # keep only words whose centre falls in this chunk (the overlap is for context)
            ws = [[round(off + q.start, 3), round(off + q.end, 3), conv(q.word), round(q.probability, 3)]
                  for q in (s.words or []) if i <= (off + (q.start + q.end) / 2) * rate < i + step]
            if ws:
                f.write(json.dumps({"s": ws[0][0], "e": ws[-1][1], "t": "".join(q[2] for q in ws), "w": ws},
                                   ensure_ascii=False) + "\n")
                f.flush()
        print(f"{min(len(y), i + step) / rate:.0f}s", flush=True)
