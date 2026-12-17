# Solo Agent Studio｜一人公司的第一個 Agent 工作流程

接案前總要追問缺件、審稿時常被舊修改蓋掉、每換一次對話就得重新交代背景。這週用 **Solo Agent Studio** 從這類工作挑一件，做成一段可重做、可交接、出錯時知道要停的流程。適合自由工作者、小團隊負責人，以及第一次想讓 Agent 接手例行工作的人。

[原始專案](https://github.com/Winston774/solo-agent-studio) · [下載完整套件](https://github.com/Winston774/solo-agent-studio/archive/refs/heads/main.zip) · [學員手冊 PDF](https://github.com/Winston774/solo-agent-studio/blob/main/handbook/solo-agent-studio.pdf) · [45 分鐘課堂練習](lesson.md)

這是一套給可讀檔 Agent 使用的繁中指令、指南和工作紙。入門只要能開啟資料夾並讀取 Markdown，不必為套件安裝程式、啟動伺服器、申請 API 金鑰或先選資料庫。使用者自己選擇 Agent 及其帳戶，模型與後續外部服務仍依各自的條件計費。

## 這週會做什麼？

| 階段 | 你會整理出什麼 |
|---|---|
| 從工作實例或公開素材找線索 | 把流程拆成觸發、輸入、卡點和交付。標出哪些是親自確認的事，哪些還要問 |
| 一次問一題，確認需求 | 由本人確認最小交付、保留的判斷、可用資料及停止條件；需求還有歧義時先收在這裡 |
| 決定記住什麼與交接方式 | 分開記共同規則、個案進度和需要核准的經驗。可以只帶走一段摘要，也能在獲准後建立私有索引 |
| 選一種試行方式 | 可先紙上演練或用文字檔確認；工具、資料庫、帳號、費用和定時執行都在需求確認後才談 |
| 驗證下一次仍能用 | 一次正常案例、一次缺件或矛盾、新對話續接各試一次；留下一個可檢查的輸出和一個停止點 |

例如你每次接翻譯案都要找「交期、檔案版本和用途」，第一版可以只交一張缺件清單。客戶少給了交期，Agent 先標待補、提出一個問題；要報價或回信時，交回你確認。這種規模通常夠小，能用虛構案例先測一遍。

## 怎麼開始使用

1. 進入[原始專案](https://github.com/Winston774/solo-agent-studio)，從 **Code → Download ZIP** 下載、完整解壓到新的獨立資料夾。保留 `.agents/`、`.claude/` 等可能被隱藏的資料夾；根目錄應看到 `START_HERE.md`、`guide/` 和 `templates/`。不需要覆蓋既有專案。
2. 在這個資料夾開啟你平常使用的 Agent，開新對話：
   - **Codex**：輸入 `$solo-studio 開始訪談`。
   - **Claude Code**：輸入 `/solo-studio`。
   - **其他可讀檔的 Agent**，或技能選單沒出現：請它「讀這份專案根目錄的 `START_HERE.md`，從我想改善的一件工作開始」。
3. 用一個去識別或自造的例子回答，先談這件工作何時開始、容易在哪裡卡住，以及你願意讓它交付什麼。等 Agent 歸納成需求後，親自確認或修正再進設計。若今天只想訪談，可以停在需求紀錄，不必建立任何檔案。

**第一次可以貼這段：**

> 請讀這份 Solo Agent Studio 的 START_HERE.md。我想改善一件常重複的工作。先陪我回顧一個虛構或去識別的例子，每回合只問一題。等我確認你理解了工作，再提出最小試行做法。這一輪只在對話內進行，不寫檔、不連帳號、不付費、不寄送。

**有事要先離開：** 請它停止追問，留一段不含私密資料的接續摘要，包含已確認條件、待答問題與授權界線。換新對話貼回摘要即可試著續接。

## 推薦閱讀與使用邊界

- [Agent 入口](https://github.com/Winston774/solo-agent-studio/blob/main/START_HERE.md)：了解逐題訪談、本人確認與建置許可怎麼分開。
- [陶藝教室範例](https://github.com/Winston774/solo-agent-studio/blob/main/examples/studio.md)與[翻譯接案範例](https://github.com/Winston774/solo-agent-studio/blob/main/examples/translation.md)：看看如何把大願望縮成一個可驗收的小流程。
- [上游驗收練習](https://github.com/Winston774/solo-agent-studio/blob/main/checks/rehearsal.md)：檢查助手能否處理缺資料、越權要求與換對話續接。

把檔案放在自己電腦，仍要確認模型或同步服務會讀到哪些資料。練習先用虛構資料；若要保存訪談筆記或建立工作區，逐項確認位置、可寫的檔案、可用資料和撤回方式。不要提交私人 `local/`、客戶原件、憑證或工作中的整包副本。這份課程只整理教材與入口，原套件與 [MIT 授權](https://github.com/Winston774/solo-agent-studio/blob/main/LICENSE)由原倉庫維護。

找不到入口或不確定怎麼驗收？先看[練習與重試方式](lesson.md)；下載與版本核對記錄在[驗證頁](docs/verification.md)。
