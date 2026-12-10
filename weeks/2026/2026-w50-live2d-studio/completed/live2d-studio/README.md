# 先從這裡啟動｜BananaLive Studio

## 1. 安裝前

- 建議 Windows x64、Node.js 24 LTS（含 npm）及有 WebGL2 的瀏覽器。請從 [Node.js 官方下載頁](https://nodejs.org/en/download)安裝。裝好後開一個新終端，再執行 `node --version`、`npm.cmd --version`。
- 解壓完整 ZIP 到有寫入權限的使用者資料夾，例如 `Documents\BananaLive-W50`。進入含 `package.json` 的 `completed/live2d-studio/` 再操作。請勿直接在壓縮檔預覽視窗執行。
- 第一次須下載 npm 套件（含 Sharp 的平台相依元件）。預設使用 TCP 5273/5274，服務只對本機 `127.0.0.1` 開放。不要改成對外監聽，也不要用轉發工具分享這兩個埠。

## 2. 啟動並確認

Windows 可直接雙擊 [START-WINDOWS.cmd](START-WINDOWS.cmd)。若習慣用 PowerShell，從本資料夾執行：

```powershell
node --version
npm.cmd ci --include=dev
npm.cmd run dev
```

有安裝依賴後，之後只要 `npm.cmd run dev`。非 Windows 可用 `npm` 取代 `npm.cmd`，仍需自行驗證平台相依元件。開 [主控台](http://127.0.0.1:5273/) 並保留終端；開 [健康檢查](http://127.0.0.1:5273/api/health) 看到 `ok: true` 表示前端代理和本機後端已接通。首次會在 `data/projects/demo-lumina/` 產生示範角色，原本的教師資料不在包內。

想用不啟動 Vite 開發服務的本機方式，可以停止 dev 後執行 `npm.cmd run build` 再執行 `npm.cmd start`，這時主控台和 `/output` 都走 **5274**；OBS 網址也要改成 5274。請選其中一種模式，避免搶同一個後端埠。

### 直接交給 Codex

> 請先讀這份 README，再在含 package.json 的資料夾確認 Node.js 24 LTS、npm 和 5273/5274 是否可用。安裝鎖定的 npm 依賴並啟動本機 dev，從健康檢查與 Lumina 確認能用；告訴我主控台與輸出舞台網址。先不要收集或填入金鑰，不開攝影機／麥克風，不連 OBS 或呼叫付費 API。需要做下一步時先和我確認。

## 3. 選用：安裝 Webcam 面捕資源

先完成步驟 2 的 npm 安裝。在同一資料夾的另一個終端執行：

```powershell
npm.cmd run setup:face
```

指令把版本鎖定的 `@mediapipe/tasks-vision` WASM 從 `node_modules` 複製到 `public/mediapipe/wasm/`，並下載 Google 的固定版 `face_landmarker.task` 到 `public/mediapipe/`，寫入前核對雜湊。這一步要連網但不需要 API 金鑰；準備好後瀏覽器從本機載入模型。可參考 [Google Face Landmarker 文件](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker)。若用 build/start 模式，補齊資源後要停下服務、重新 build 再 start。純語音模式跟手動操作無需下載面捕模型。

## 4. 停止、重開、備份

先在會議頁停止鏡頭、麥克風與 OBS 虛擬攝影機，必要時在 OBS 手動停止。關閉舞台分頁，再到啟動視窗按 `Ctrl+C`。需要留作品時，關服務後備份整個 `data/projects/`，此目錄可能有立繪、rig、上次輸出、PSD 和專案狀態；更新前複製備份到另一處。不要把這個目錄連同金鑰、瀏覽器設定或 npm 套件一起分享。

| 遇到的狀況 | 先確認 |
|---|---|
| `node` 或 `npm.cmd` 找不到 | 安裝 Node.js 後重開終端；在 PowerShell 用 `npm.cmd` 可避免 `npm.ps1` 被執行原則擋下 |
| npm 安裝失敗或 Sharp 載入錯誤 | 確認 Node／作業系統架構相符、能連 npm registry，再用 `npm.cmd ci --include=dev` 裝一遍；不要複製他人平台上的 `node_modules` |
| 5273 或 5274 已被占用 | 先停止你自己先前開的 Studio 或其他已辨識服務；不確定是哪個程式時先詢問，不強制結束程序 |
| 有網頁但健康檢查失敗、舞台等待 Studio | 看後端終端是否成功啟動，確認主控台仍開著且兩頁用同一主機與埠；不要從 `file://` 打開 |
| 看不到角色、WebGL2 初始化失敗 | 先用支援硬體加速的桌面瀏覽器並啟用 GPU 加速；檢查健康端點和 Lumina 是否已生成 |
| 模型載入錯誤或沒有鏡頭權限 | 完成 `setup:face`、重載頁面並允許攝影機；關掉占用實體鏡頭的程式，或先用純語音／手動模式 |
| 還沒輸入金鑰就收到 `NB3 API key required` | 用已有 rig 的 Lumina 開始；新角色的 AI 生圖、感知圖、拆層和重抽需要自備 Gemini 金鑰 |

下一步：[操作工作流](../../docs/local-workflows.md) · [上手練習](../../lesson.md)。
