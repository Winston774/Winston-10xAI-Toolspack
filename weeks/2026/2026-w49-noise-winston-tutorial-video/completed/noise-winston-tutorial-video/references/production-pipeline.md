# 製作流程與實作

這份文件記錄用 HyperFrames 把判斷落成影片的方式，以及 EP51 實際踩過的坑。開始前先讀 HyperFrames 的 skill（`/hyperframes`、`/hyperframes-core`、`/hyperframes-cli`）；這裡只寫那些 skill 沒有寫、但這類影片一定會遇到的事。

## 目錄

1. 專案結構：來源與產物分開
2. 理解素材
3. 量座標
4. 字幕對齊
5. 畫面層級與章節轉場
6. 放大鏡頭
7. 檢查與快照的迴圈
8. 臉部比對
9. 輸出與接片
10. 已知的坑

---

## 1. 專案結構：來源與產物分開

一支片一個 HyperFrames 專案。EP51 的路徑是 `10-後製/intro-hf-v2`（開場）和 `10-後製/main-hf`（主片）。

```text
main-hf/
  .work/
    build.py          產生 index.html、compositions/*.html
    captions_src.py   字幕稿（依講話順序，不寫時間）
    events.py         章節、卡片、圈選、放大鏡頭（時間＋座標）
    src/_shared.css   視覺 token（從開場專案複製，保持一致）
    asr.jsonl         逐字時間碼
  assets/video/       g30 代理檔（1080 與 4K）
  assets/logos, sfx, fonts
  compositions/       由 build 產生，不要手改
  index.html          由 build 產生，不要手改
  README-後製說明.md
```

**原則是人只改來源，產物全部由 build 產生。** 這樣改一個字或一個座標，只要重跑 build，不會漏改。`assets/main-film-template/` 有 EP51 主片的完整來源，可以當骨架參考。

開場專案的結構類似：每一段是一個 `src/sN-*.html`，由 build 把 `/*SHARED*/` 換成共用樣式，另外產生字幕 composition 和 SFX 軌。

## 2. 理解素材

- `ffprobe` 看規格。主片 EP51 是 4K、30fps、AAC 44.1k；關鍵格每 5 秒一個，所以要做代理檔。
- 代理檔：
  ```bash
  ffmpeg -i 主片.mp4 -vf scale=1920:1080:flags=lanczos -c:v h264_nvenc -preset p5 -rc vbr -cq 19 -g 30 -bf 0 -c:a copy main-1080-g30.mp4
  ```
  4K 版本去掉 scale，改用 `-cq 17`。`-g 30` 讓任何一格都能快速、精準地定位。
- 逐字稿：`scripts/transcribe.py`。這台電腦的 faster-whisper 在 `D:/Codex/Video_editor/.venv`，模型是 `.local-editor/models/faster-whisper-small`。CUDA 缺 `cublas64_12.dll`，所以用 CPU int8；14 分鐘的片大約 6 分鐘跑完。
- 總覽：`scripts/frames.py sheet` 每 2–10 秒抽一張，排成帶時間標記的總覽表。看圖時要對照逐字稿，把每段畫面上是什麼記下來。

## 3. 量座標

`scripts/frames.py grid OUT t1 t2 ...` 會從 1080p 代理檔抽出指定時間的畫面，縮到一半，畫上 100px（全尺寸）格線，兩張一排拼起來。讀圖時，格線座標乘以 2 就是 1080p 座標。

所有圈選和放大的座標都用這個方法量。之後一定要用快照驗證，因為量的時候和實際那一秒，畫面可能已經捲動了。

## 4. 字幕對齊

主片 `build.py` 的做法：

1. 把 ASR 每個字拆成字元，每個字元在字的時間內平均分配起訖。
2. 移除角色語音時間窗裡的 ASR 字。
3. 把整份字幕稿也拆成字元流，標點和空白不算。
4. 用 `difflib.SequenceMatcher(autojunk=False)` 對齊兩條字元流，一次完成全片對齊。
5. 每句取對到字元的最早開始時間和最晚結束時間。離群的字元不計入：與中位數的距離超過 0.42 秒 × 字數 + 1.5 秒，就視為離群。
6. 完全沒對到的句子，用前後句的時間內插。
7. 列出低覆蓋或時長異常的句子，逐一人工檢查。

`build.py` 的 `est_width()` 會估算字幕寬度，超過約 900px 就警告，這時應該拆句。

## 5. 畫面層級與章節轉場

```text
#stage（包住 A-roll video；章節轉場只縮放這一層）  z1
#dim（放大鏡頭時壓暗 20%）                         z2
.lens（放大鏡頭，各自包一支 4K video）             z3
overlays composition（卡片、圈選、標籤、章節字）  z4
captions composition                               z5
SFX <audio> 軌
```

- **章節轉場只動 `#stage` 這個外層**，不要動計時的 video clip 本身。`transformOrigin: 0 0`，縮到 `scale 0.68, x 550, y 173`，`borderRadius 38`。
- 在同一個元素上重複使用 `fromTo` 時，都要加 `immediateRender: false`，並在時間 0 用 `tl.set` 設定初始狀態。否則不按順序跳到某一秒時，會套用錯誤的起始值。
- 卡片、圈選這些貼在螢幕座標上的物件，不能和章節轉場的時間窗重疊。`build.py` 會檢查並警告。

## 6. 放大鏡頭

每個放大鏡頭在 events 裡是 `rx, ry, rw, rh`（要放大的區域）、`s`（倍率）、`dx, dy`（放大後放在哪裡）：

- 容器 `.lens` 放在 `(dx, dy)`，大小 `rw*s × rh*s`，`overflow:hidden`。
- 容器裡放一支**4K 原檔**的 `<video muted>`：
  - `data-start` 和 `data-media-start` 都設為開始時間。主片從 0 開始，所以片源時間等於合成時間。
  - CSS 尺寸是 `1920*s × 1080*s`，位置是 `left:-rx*s; top:-ry*s`。
- 開場動畫是 `fromTo({x: rx-dx, y: ry-dy, scale: 1/s, borderRadius 0} → {0, 0, 1, 28})`。起始狀態的畫面剛好和原畫面那一塊重合，所以看起來是「從原地長出來」。
- 即使在 1080p 輸出，放大也讀 4K 檔，字才會清楚。實測這樣做很清楚，輸出也沒有變慢多少。
- 每個放大鏡頭都要確認：**整段時間內那塊畫面沒有換掉**。

## 7. 檢查與快照的迴圈

```bash
node "<你的 HyperFrames 技能目錄>/scripts/plugin-cli.mjs" check --json > .work/check.json
node "<你的 HyperFrames 技能目錄>/scripts/plugin-cli.mjs" snapshot --at 12,30,86 --no-end -o .work/snapN
```

- `check` 的 JSON 要寫到檔案，再用 Python 讀。直接 pipe 在這台電腦會遇到 cp950 編碼錯誤。
- 每個事件出現的那一秒都要拍快照，一次 10–20 個時間點，再看 contact sheet。EP51 第一輪快照就抓到這些問題：
  - 章名斷成「建立 Codex 專／案」。
  - 卡片說明斷行。
  - Codex 的 logo 是白色，放在白卡上看不見。
  - 強調字被換行符號破壞，畫面上出現 `span>`。
  - 字幕強調字的前後多了空隙，因為 flex 的 gap。
  - 情緒清單卡太高，壓到臉。

  **`check` 通過，不代表看起來是對的。**
- 可以接受的警告：
  - `composition_file_too_large`、`timeline_track_too_dense`：字幕有幾百句時一定會出現。
  - `duplicate_media_discovery_risk`：logo 重複使用時會出現。
  - 字幕交接時的 `content_overlap` info。

## 8. 臉部比對

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/faces.ps1 -Dir <frames_dir> -Out <faces.txt>
python -I scripts/face_clear_check.py faces_src.txt faces_render.txt --skip 0-2.8,174.5-177.5,...
```

- 原片和成片都用 `fps=2,scale=960:540` 抽圖，再用 Windows 內建的 FaceDetector 偵測。
- 比對方式：取最靠右下的那張臉（露臉框）。成片偵測不到算「臉不見」，面積小於原片 80% 算「臉變小」。
- 章節轉場時畫面本來就會縮小，這段要用 `--skip` 排除，並另外確認這段仍然偵測得到臉。
- 開場是臉在中間的露臉段，同一套方法也適用，取最大的那張臉即可。

## 9. 輸出與接片

- 1080p：
  ```bash
  python -I .work/build.py
  plugin-cli.mjs render --quality looks -o ../output/主片-後製-vN-1080p.mp4
  ```
  14 分鐘的片大約 16 分鐘輸出完。
- 4K：
  ```bash
  python -I .work/build.py --4k
  plugin-cli.mjs render --quality looks --resolution 4k -o ...
  ```
  大約 30–40 分鐘。完成後要再跑一次 `python -I .work/build.py`，把預覽換回 1080p。
- 先交 1080p，Winston 確認後才輸出 4K。
- 交付時量響度：`ffmpeg -i X -af ebur128=peak=true -f null -`。應該和原片一樣，約 −21.5 LUFS、峰值約 −1 dBFS。後製不另外標準化。
- 開場接主片：兩段都是 HyperFrames 輸出，參數相同（H.264 High、yuv420p、30fps、AAC 48k 立體聲），可以用 concat demuxer 接合：
  ```bash
  ffmpeg -f concat -safe 0 -i list.txt -c:v copy -c:a aac -b:a 256k -movflags +faststart 完整版.mp4
  ```
  畫面直接複製、不重新壓縮。聲音重新編碼一次，可以避免 AAC 在接點處的 priming 間隙。接好後檢查總長度等於兩段相加，並抽看接點前後幾格。
- YouTube 章節時間 = 開場長度 + 主片章節時間，第一個章節一定是 00:00。

## 10. 已知的坑

- **`python -I` 的 isolated mode 會忽略 `PYTHONIOENCODING`，也不會把腳本所在目錄加進 `sys.path`。** 要 import 同目錄的模組，請自己加 `sys.path.insert`。輸出中文時，寫成 UTF-8 檔案再讀，或用 `iconv -f cp950` 轉換。
- 用 heredoc 包 Python 修改檔案時，`'\\n'` 可能變成真的換行，破壞字串。複雜的修改直接用編輯工具。
- 在卡片文字裡把 `/` 換成 `<br>` 時，**只能替換文字部分**，不能套用到整段 HTML，否則會破壞 `</span>`。
- 卡片的 `backdrop-filter: blur` 會被算成 heavy overlay，大約 40 個就可能讓輸出前半段變黑。卡片幾乎不透明，直接拿掉即可。
- `.nt`、`.nh` 這類共用 class，不要只寫成 `.note .nt` 這種有範圍限制的選擇器，否則其他卡片用到時會變成 16px 的小字。craft 檢查會抓到這種情況。
- 字幕容器如果是 `display:flex` 且有 `gap`，強調字的 span 前後會多出空隙。一般字幕用 block，只有角色語音（標籤＋台詞）才用 flex。
- 放大鏡頭的時間要比「講到」的時間更嚴格：要結束在**畫面換掉之前**。
- 代理檔一定要用 `-g 30` 之類的短關鍵格間距。原檔的關鍵格間距是 5 秒，跳格會很慢。
