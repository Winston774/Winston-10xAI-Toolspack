# BananaLive Studio｜把 2D 角色帶進本機舞台與 OBS

你可以先打開一個已綁定的角色，改變它的眼睛、嘴型和頭髮物理效果，然後把乾淨的角色畫面送到 OBS。進階時，也能用自己的立繪建立角色：經過感知、拆層、編譯和調教，再用攝影機或麥克風驅動。這是 **本機 Web 工具、學員版 1.0.0 Preview**；第一次從免金鑰的 Lumina 開始最快。

## 下載、解壓、啟動

1. 在 [Toolspack 打包紀錄](https://github.com/Winston774/Winston-10xAI-Toolspack/actions/workflows/validate.yml) 找最近成功的 `main`，下載 `toolspack-weekly-release-candidates`，取出 `2026-w50-live2d-studio.zip` 並完整解壓。Actions 附件會到期；也可從主線下載整個倉庫 ZIP，再找到 `weeks/2026/2026-w50-live2d-studio/`。
2. 安裝 [Node.js 24 LTS](https://nodejs.org/en/download)（含 npm），準備支援 WebGL2 的桌面瀏覽器。本指南以 Windows x64 為主。第一次安裝要連 npm 套件庫；不需 Python、Docker 或 Gemini 金鑰。
3. 進入 `completed/live2d-studio/`，雙擊 [START-WINDOWS.cmd](completed/live2d-studio/START-WINDOWS.cmd)。等終端印出服務網址再開 **[主控台](http://127.0.0.1:5273/)**；啟動視窗請留著。也可按[手動安裝與 Agent 指令](completed/live2d-studio/README.md)走。
4. 確認角色下拉選單看到 **Lumina**。選「3. 綁定調教」看角色，切「4. 會議串流」用表情按鈕測試；另開 [乾淨輸出舞台](http://127.0.0.1:5273/output?bg=transparent) 對照。這一段只需鍵盤／滑鼠，也不需 OBS 或攝影機。

## 從角色到舞台的四個階段

| 畫面 | 可以做什麼 | 什麼時候需要額外設定 |
|---|---|---|
| **1. 角色工坊 Generate** | 用提示詞或參考圖產生立繪、再微調；也可把自己的圖片「直接匯入為母圖」，正規化成 2048×2048 RGBA | 直接匯入留在本機；AI 生圖、轉繪與精修需 Gemini 金鑰 |
| **2. NB3 拆層 Forge** | 先做 `part_seg`、`depth`、`clay` 感知圖，再規劃裁切與分層、按需重抽，最後編譯成 rig、看差異熱力圖並選用 PSD 匯出 | 感知圖、拆層和重抽會呼叫 Gemini；排程、組裝和 PSD 編譯在本機。Lumina 已有 rig，初次不用跑這一頁 |
| **3. 綁定調教 Tune** | 改圖層順序、透明度與可見性，擦掉白邊、移動眼口或頭頸樞紐，測試髮絲、服裝擺動和嘴型，保存結果 | 已有 rig 即可操作；可用內建示範、手動參數，或在下一頁開面捕 |
| **4. 會議串流 Broadcast** | 面捕、純語音嘴型、表情與暫離卡、會議名牌；用獨立 `/output` 接給 OBS 作 Browser Source，再由虛擬攝影機接會議軟體 | Webcam 面捕需先準備模型；純語音需麥克風；虛擬鏡頭需 OBS。可先只測瀏覽器輸出 |

這套工具使用自帶的 WebGL2 2.5D 舞台與自己的 rig 資料，分層 PSD 可用於後續編修；不隨包提供 Cubism SDK，也不輸出可直接丟進 VTube Studio 的 `.moc3` 模型。

## 實際畫面

![會議串流控制台：Lumina、表情快捷鍵和暫離控制](assets/01-studio-broadcast.png)

[查看獨立輸出舞台的暫離效果](assets/02-output-stage.png)。截圖來自乾淨安裝的 Lumina 示範，未使用實體攝影機或 OBS。

- [詳細本機安裝、停止、備份與排除問題](completed/live2d-studio/README.md)
- [一步步操作：面捕、OBS、替換角色和 Gemini](docs/local-workflows.md)
- [60 分鐘練習與驗收](lesson.md) · [分發內容與驗證邊界](docs/verification.md)
- [資料與素材權利](docs/privacy-and-content-rights.md) · [故障排除](docs/troubleshooting.md)
