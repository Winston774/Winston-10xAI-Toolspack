# Noise Winston｜教學影片後製導演

手上有口播、螢幕錄影，或已剪過一輪的教學影片？把素材交給 Codex，用 **`noise-winston-tutorial-video`** 先弄清楚觀眾要完成什麼，再選擇需要的後製：切章節、校字幕、指向小按鈕、放大操作或加一張重點卡。它也會提醒你留出講者的臉和嘴，以及正在示範的介面。

適用於已有素材、正在規劃初剪或檢查成片的時候。開場用對話和轉折建立期待；主片把注意力留給操作。建議先拿 30–60 秒練習，再套用到整集。

## 下載與安裝

1. 將 [GitHub Actions](https://github.com/Winston774/Winston-10xAI-Toolspack/actions/workflows/validate.yml) 最新成功的 **main** 執行中的 `toolspack-weekly-release-candidates` 下載後，解壓其中的 `2026-w49-noise-winston-tutorial-video.zip`。Actions 附件有保存期限；若已過期，可從本倉庫下載或複製本週目錄中的 [完整技能](completed/noise-winston-tutorial-video/)。
2. 把 `completed/noise-winston-tutorial-video` 整個資料夾複製到你自己的剪輯專案根目錄 `.agents/skills/`。確認入口位於 `.agents/skills/noise-winston-tutorial-video/SKILL.md`，旁邊仍有 `references/`、`scripts/`、`assets/` 和 `agents/`。已有同名技能時先備份。
3. 用 Codex 開啟該專案，在新對話輸入 **`$noise-winston-tutorial-video`**。找不到時先確認開啟的專案目錄及資料夾層級，再重開 Codex。也可以直接把完整資料夾交給 Agent，請它從 [SKILL.md](completed/noise-winston-tutorial-video/SKILL.md) 讀起。

第一次可以直接貼：

> 用 $noise-winston-tutorial-video 幫我盤點這段教學錄影，先做 30–60 秒的後製計畫。逐段標出觀眾要做的操作、字幕待核對的詞、需要圈選或放大的時間點，以及臉部和 UI 禁區。附時間碼與畫面依據；保留原片，先不要上傳素材或開始長時間渲染。

## 依任務選工具

| 要做什麼 | 需要準備 |
|---|---|
| 先讀素材、規劃章節或人工驗片 | Codex、自己的短片，以及可用的逐字稿或帶時間碼畫面；可請 Agent 先檢查能讀到哪些素材 |
| 抽格總覽與量 UI 座標 | FFmpeg 在 PATH 上、Python 和 Pillow；用 `scripts/frames.py sheet` 或 `grid`，座標以 1080p 代理檔為基準 |
| 本機辨識繁中逐字稿 | FFmpeg、Python、NumPy、faster-whisper、提供 `OpenCC("s2twp")` 的 OpenCC，以及可讀取的 faster-whisper 模型；用 16 kHz、單聲道 PCM WAV，明確傳自己的 `--model` 路徑。CPU 可以先試 |
| 實作轉場／字卡並渲染 | 另備 Node.js、可運作的 HyperFrames、自己有權使用的素材與字型；先做快照再測短片 |
| 用偵測輔助檢查遮臉 | Windows PowerShell 5.1、Windows FaceDetector 和兩份依同一時間基準抽出的 JPEG 序列；漏偵測、缺格及遮擋疑點仍要看畫面 |

安裝或規劃階段不需要新增 API 金鑰。原版 EP51 範本保留當時的台詞、尺寸、時間碼和檔案假設；開場 `build.py` 讀取當時的 ASR 路徑，主片讀取專案內 `.work/asr.jsonl`。實作時在自己的剪輯專案複製範本，依素材重新填值、改用本機路徑。ZIP 不包含 EP51 原片、ASR 輸出、音效、字型或模型；範本無法直接渲染出 EP51。主片範例 HTML 會引用 CDN 上的 GSAP，離線渲染前需備好本機依賴。

下一步看 [45 分鐘練習](lesson.md)；需要查為什麼這樣剪，可從 [導演判斷](completed/noise-winston-tutorial-video/references/director-logic.md)、[字幕](completed/noise-winston-tutorial-video/references/captions.md)、[版面](completed/noise-winston-tutorial-video/references/visual-language.md)、[聲音與節奏](completed/noise-winston-tutorial-video/references/sound-and-rhythm.md) 或[製作流程](completed/noise-winston-tutorial-video/references/production-pipeline.md)開始。

**學員包版本：0.1.0 Preview。** 素材請用自己有權處理的檔案；分享畫面前遮掉金鑰、帳號與私人資料。來源技能未附獨立授權，本包不加附根目錄 MIT。檢查結果與限制見 [驗證範圍](docs/verification.md)。
