# Winston 10xAI Toolspack

每週一份可以直接使用、拆解與練習的 AI 教材，涵蓋技能、擴充功能、本機工具和獨立專案。

## 從這裡開始

1. 前往 [CATALOG.md](CATALOG.md) 選擇一週內容。
2. 打開該週的 `README.md`，先確認需要準備的工具。
3. 依週次頁面的下載方式取得內容；標示「外部專案」的週次，請到原倉庫下載。其他有正式發布的週次可從 [GitHub Releases](https://github.com/Winston774/Winston-10xAI-Toolspack/releases) 下載 ZIP。
4. 完成任務後，依照該週的「成果證據」與「通過標準」自我檢查。
5. 到 GitHub Discussions 分享成果；安裝或程式問題請建立 Issue。

## 內容類型

- **AI Skill**：可重複使用的指令、參考資料、腳本與範例。
- **Chrome Extension**：可在 Chrome 載入、操作與修改的擴充功能。
- **Local AI Tool**：在自己的電腦執行、保留本地資料並可選擇串接 AI 的完整工具。
- **外部專案**：本倉庫提供導讀、上手練習與入口，完整套件由原倉庫提供。

## 倉庫結構

```text
weeks/       每週正式內容
templates/   建立新週次時使用的模板
shared/      共用品牌、圖片與學習指南
scripts/     驗證與打包工具
.github/     GitHub Actions 與回報模板
```

## 每週內容的完成定義

每個正式週次都必須包含：

- 明確的學習成果與預估時間
- 可以操作的成品或 starter
- 成果證據
- 可判定的通過標準
- 失敗時的重試路徑
- 版本與更新紀錄

## 最新內容

- [2026-W51：Solo Agent Studio — 一人公司的第一個 Agent 工作流程](weeks/2026/2026-w51-solo-agent-studio/README.md) — 從一件重複工作開始，練習逐題訪談、定義交付和權限、選擇記憶，以及換對話接續；完整套件在原倉庫。

- [2026-W50：BananaLive Studio — 本機 2.5D 角色與 OBS 虛擬鏡頭](weeks/2026/2026-w50-live2d-studio/README.md)（學員 `1.0.0 Preview`）— 從免金鑰的 Lumina 示範走到綁定、獨立輸出與 OBS；另有選用的本機面捕與 Gemini 生圖／拆層。

- [2026-W49：Noise Winston — 教學影片後製導演](weeks/2026/2026-w49-noise-winston-tutorial-video/README.md)（`0.1.0 Preview`）— 從口播與螢幕錄影整理章節、字幕、操作引導與臉部禁區，附 EP51 開場／主片範本與短片練習。

- [2026-W48：Shift PM — 從 MVP 到 Production 的產品化助手](weeks/2026/2026-w48-shift-pm/README.md) — 收錄原版 `chrome-extension-saas-architect`，附完整外掛商業化路線、25 個避坑案例及三份範本。

- [2026-W47：Forma Studio — 本機數位人角色、定裝照與配音](weeks/2026/2026-w47-forma-studio/README.md)（`0.1.0 Preview`）— 附 Codex 安裝任務、OpenAI 與 Fish Audio 的本機設定及四張操作畫面。基本流程不需要 Colab。

- [2026-W46：All Around You Preview — Windows 四位置喇叭與 Agent 安裝](weeks/2026/2026-w46-all-around-you-preview/README.md)（程式 `0.1.0-preview.1`）— 原樣 Windows x64 可攜程式由獨立 Release 附件提供；教材含下載雜湊、安裝、校正與還原邊界。

- [2026-W45：Air Mouse — 用 AirPods 充電盒控制 Mac 游標](weeks/2026/2026-w45-air-mouse/README.md)（`0.1.0 Preview`）— Apple Silicon 開蓋感測、游標、點按校正與本機資料說明。

- [2026-W44：Winston 雙語字幕 — 分頁語音即時翻譯](weeks/2026/2026-w44-live-subtitles/README.md)（`0.3.0 Preview`）— 自備 Gemini API key，將所選分頁音訊辨識翻譯為雙語字幕；附學員操作與隱私說明。

- [2026-W43：Deck Atelier — 把資料做成可講、可編輯的 HTML 簡報](weeks/2026/2026-w43-deck-atelier/README.md)（`0.1.0 Preview`）— 來源匯入、SCQA 故事線、十種風格、原生 SVG、動態揭露、講者模式與截圖／PDF 品管。本週以主分支與 CI 打包附件交付，尚無獨立 Release。

- [2026-W42：影片接力 Video Bridge — 從 X／Threads 到社群發文框](weeks/2026/2026-w42-video-bridge/README.md)（`0.3.0 Preview`）— 右鍵下載與複製、單支本機快取、Threads／Facebook 附件插入、亮暗色介面與可重跑的模擬測試。本週以主分支與 CI 打包附件交付，尚無獨立 Release。

- [2026-W41：Source-led Video — 把原音精華做成可追溯的影片](weeks/2026/2026-w41-source-led-video/README.md)（`1.0.0 Preview`）— 全片理解、候選評分、首題比較、短導讀、專名核聽與紙感影片工程；提供企劃及完整建片兩條路徑。本週以主分支與 CI 打包附件交付，尚無獨立 Release。

- [2026-W40：Video Highlights — 把長訪談剪成有依據的精華](weeks/2026/2026-w40-video-highlights/README.md)（`0.1.0 Preview`）— 全片逐字稿閱讀、候選視聽核對、八項評分及本機多比例剪輯；附獨立技能、測試與學員教材。本週以主分支與 CI 打包附件交付，尚無獨立 Release。

- [2026-W39：Jev 決策遊樂場 — 看見 AI 如何選擇下一步](weeks/2026/2026-w39-jev-playground/README.md)（`0.1.0 Preview`）— 用俄羅斯方塊觀察三層判斷、候選落點與教練否決；提供免金鑰預演、訪客自備金鑰即時模式及可獨立執行的學員包。

- [2026-W38：Video Understanding — 讀懂短影音，交接下一步製作](weeks/2026/2026-w38-video-understanding/README.md)（`0.1.1 Preview`）— 依更正 RAR 重建；從敘事與逐段視聽證據，整理系統生命週期、語義錨點和下一階段素材需求。
- [2026-W37：迅剪 Local Studio — 本機影片剪輯與 Agent MCP 工作台](weeks/2026/2026-w37-xunjian-local-video-editor/README.md)（`0.2.0 Preview`）— 以版本化提案、受限區間證據、人工確認與審閱範圍，建立可追溯的本機剪輯 Workflow。
- [2026-W36：Gomoku Lab — 用 WebMCP 與 ChatGPT 下五子棋](weeks/2026/2026-w36-gomoku-lab-webmcp/README.md)（`0.1.0 Preview`）— 以頁面工具、棋盤版本、公開決策摘要與人工核准，建立可稽核的人機對弈 Workflow。
- [2026-W35：Mastery Loop — 可驗證的點擊式精熟學習系統](weeks/2026/2026-w35-mastery-loop/README.md)（`1.0.0 Stable`）— 以批次評估、證據連結學習地圖與新情境複習建立可續跑的學習循環。
- [2026-W34：Kinetic Character Reveal — 13-Cut 動態角色登場提示詞系統](weeks/2026/2026-w34-kinetic-character-reveal/README.md)（`1.0.0 Stable`）— 抽取 Style DNA、鎖定角色與視覺規則，產生並驗證 15 秒動態角色登場 Prompt。
- [2026-W33：Index Studio — IndexTTS 2.5 本機語音實驗工作台](weeks/2026/2026-w33-index-studio-indextts-2-5/README.md)（`1.0.0 Stable`）— 在 Windows 本機控制五語言、情緒、語速與發音，保存 WAV／JSON 做可重現 A/B。
- [2026-W32：Goal Me — AI Agent 目標任務書](weeks/2026/2026-w32-goal-me-agent-task-brief/README.md)（`1.0.0 Stable`）— 將一句模糊想法轉成可獨立執行、續跑與驗收的 Agent 工作規格。
- [2026-W31：Stylebase 設計靈感資料庫](weeks/2026/2026-w31-stylebase-design-inspiration-library/README.md)（`1.0.0 Stable`）— 將設計截圖建立本地索引，並以 Codex 輔助分析成 Visual DNA 與 Prompt Kit。
- [2026-W30：Gemini 畫面文字 OCR](weeks/2026/2026-w30-gemini-screen-text-ocr/README.md)（`1.0.0 Stable`）— 用快捷鍵框選圖片、影片或 Canvas 的文字，交給 Gemini 轉錄並翻譯。
- 其他內容請查看 [完整目錄](CATALOG.md)。

## 給維護者

建立新週次前，請閱讀 [CONTRIBUTING.md](CONTRIBUTING.md)。正式發布流程為：建立週次、驗證、Pull Request、合併、建立 GitHub Release，再分享到 Skool。

## 授權

本倉庫自行創作的程式碼、教材與隨附素材依 [MIT License](LICENSE) 授權。個別週次若含第三方或衍生專案，以該週 `metadata.yml` 與 completed 內授權檔為準；根目錄 MIT 不會覆蓋第三方授權。

W50 BananaLive Studio 來源未附專案授權檔；學員包不加附或套用根目錄 MIT LICENSE。第三方依賴與模型從原發布者取得。

W49 Noise Winston 教學影片技能來源未附單獨授權；學員包不加附或套用根目錄 MIT LICENSE。

W48 Shift PM 來源未附單獨授權；學員包不套用倉庫根目錄 MIT，也不加附根目錄 LICENSE。

W47 Forma Studio 來源專案未附總授權檔；學員包保留 Lucide 原授權，不加入根目錄 LICENSE 或第三方參考圖庫。

W38 的 video-understanding 技能授權欄位為未指定，發布包不附 LICENSE／NOTICE，也不套用根目錄 MIT。

W39 的 Jev Playground 來源應用未附授權檔，本週 metadata 記為未指定，ZIP 不加入根目錄 LICENSE。

W40 的 Video Highlights 來源技能未附授權檔，本週 metadata 記為未指定，不套用根目錄 MIT，ZIP 不加入根目錄 LICENSE。

W41 的 Source-led Video 來源技能未附授權檔，本週 metadata 記為未指定，不套用根目錄 MIT，ZIP 不加入根目錄 LICENSE。

W42 的 Video Bridge 來源擴充功能未附授權檔，本週 metadata 記為未指定，不套用根目錄 MIT，ZIP 不加入根目錄 LICENSE。

W43 的 Deck Atelier 來源技能未附授權檔，本週 metadata 記為未指定，不套用根目錄 MIT，ZIP 不加入根目錄 LICENSE。

W44 的雙語字幕來源擴充功能未附授權檔，本週 metadata 記為未指定，不套用根目錄 MIT，ZIP 不加入根目錄 LICENSE。
