# 版本與 Git 管理規範

初版日期為 2026-10-07。此文件的現行規則優先於歷史紀錄。從 2026-12-03 起，以 `justamowei/chatgpt-toc-firefox` 為同步目標。每完成一個版本或修訂，提交原始碼、立即同步 GitHub，並核對遠端 commit SHA。Git Credential Manager 維持停用。

## 1. 版本號代表什麼

產品版本採三段整數 `MAJOR.MINOR.PATCH`；manifest.version、package.json.version、package-lock.json 根套件兩處 version 必須完全一致。Git 交付 tag 為 `vMAJOR.MINOR.PATCH`。Build revision 與 SHA-256 是建置識別，不能代替產品版本。

| 欄位 | 遞增條件 | 範例 |
| --- | --- | --- |
| MAJOR | 已進入穩定版後，出現不相容的使用方式、資料／設定契約變更，並提供遷移說明 | 1.x.y → 2.0.0 |
| MINOR | 新的主要能力、資料取得／導航模式，或 0.x 階段的不相容設計變動 | 0.1.x DOM 原型 → 0.2.0 API 實驗 → 0.3.0 已觀察 DOM 快取 |
| PATCH | 同一主要能力內的錯誤修正、效能或介面／設定改進，保留相容性或提供舊資料遷移 | 0.3.2 → 0.3.3 |

- `0.x.y` 都是實驗／測試版，不因編號增加就成為穩定版。`1.0.0` 必須完成文件指定的真實 Firefox ChatGPT 驗收、安裝／更新與簽章交付條件，不能只靠 localhost 合成測試。
- 同一項工作在選定交付前，若測試候選仍有問題，直接修正原候選版號；保留 manifest/package/lock 版本，遞增 build revision（例如 v0.3.6 r2）、另存 Git commit 並同步。此規則依使用者 2026-11-17 更正，優先於下方歷史候選規則。
- 已選定交付並建立 tag 的版本仍固定不變。其後的產品行為、DOM 辨識、持久化或導航若有修正，另開版本候選；不得移動既有 tag 或覆蓋已選定的交付包。
- 單純規範、驗收報告、測試入口或 Git 恢復工具的變更不改產品版本，另建 commit；不得藉此把產品程式變更當作文件更新。
- 版本號不表示「對話完整」「LIVE 通過」或「已正式安裝」。版本目錄另外記錄實驗、撤回、驗收範圍及同步狀態。
- 每個已完成的修訂有自己的 commit 和 build revision。每個已選定交付的產品版本建立一個 `vX.Y.Z` 標籤，指向該版交付快照。

## 2. Commit、tag、分支各自的責任

| 名稱 | 用途與允許更新 |
| --- | --- |
| commit SHA | 不變的來源快照；每個功能或 30 分鐘有效工作 checkpoint 保存一次 |
| `vX.Y.Z` annotated tag | 固定某次交付 commit，附版本、來源、驗收與限制；建立後不移動、不刪除重建 |
| `feat/<功能>`、`fix/<問題>` | 工作分支；每個可辨識功能／修復開始時建立，交付前核對固定 SHA |
| `release/vMAJOR.MINOR` | 該版本系列的維護線，例如 release/v0.3；可向前納入同系列新 PATCH，具體交付仍由 tag 固定 |
| `main` | 儲存庫基線與已核准變更；規範文件可先更新。只有符合明列驗收範圍的程式才納入，不能將撤回或未驗證能力標為正式版 |
| `feat/firefox-prototype` | 既有持續開發歷史，保留並補同步；後續新增工作逐步改用具體 feat/fix 分支 |
| `backup/*` | 來源鏡像與原始 Git bundle 的緊急備份；不代表正常 commit／tag 已同步，也不代表穩定版 |
| `chore/version-governance-sync` | 本次一次性雲端恢復作業與執行證據；不作產品交付分支 |

不需要每個 PATCH 建一條分支。歷史交付用 tag 瀏覽；只有實際需要維護的系列才建立 release 分支。本次只建立當前的 release/v0.3；已撤回 0.2.0 不建立可用維護線。

## 3. 每次交付程序

1. 明列變更與相容／遷移行為，決定 MINOR 或 PATCH；同步三份套件版本及 build revision。
2. 依第 4 節驗收本次改動。記錄驗收情境、環境、結果與仍有的限制。交付安裝包時另記錄來源 SHA 與套件雜湊；不要求每次都建立 fixture 或重跑全部測試。
3. 保存產品與驗收文件 commit，選定 delivery commit；該 commit 的來源版本、建置及驗收報告須可核對。
4. 以來源作者身份建立 annotated tag `vX.Y.Z`，說明 runtime commit、delivery commit、狀態與證據文件。補建舊 tag 的日期為本次補建日期，不冒稱當年已建立。
5. 同步原始 commit history、工作／維護分支及 annotated tag；讀取 GitHub ref、tag object 與 peeled commit 核對。只呼叫 push 或只有備份成功，均不能記為完成。
6. 交付檔案由該版本重建或核對原始 build-info 的實際 hash；若有後續修復，遞增版本並重新驗證受影響範圍。

已交付版本發現缺陷或撤回時，保留 tag 與原始證據，在版本目錄加入狀態與原因。不得修改歷史快照來掩蓋當時的失敗或缺口。

使用者於 2026-12-07 選定 v0.3.10 r6 為 `main` 基線，接續 2026-12-02 的 v0.3.8 r14。版控目錄以 `mainBaseline` 記錄核准基線，`currentVersion` 記錄最新未撤回的固定標籤，`workingCandidate` 記錄開發中的候選。使用者實際安裝的版本另以 Firefox 的建置識別核對。

## 4. 日常開發與驗收（2026-11-17 更新）

1. 從版本目錄中的最新交付版本與維護線開始，小步實作功能或修正。工作分支沿用第 2 節規則。
2. 由開發者親自驗收改動：能在 Firefox 操作時，直接走一遍受影響的使用流程，核對結果。只在必要時補受影響的測試或既有回歸；不預設跑全套、不為小改動新增測試、不安排子代理驗收。文件改動只核對內容、差異與連結。
3. 如驗收失敗，先修正，再重驗相關功能。若無法驗證真實 ChatGPT，明確區分本機測試通過與實際使用尚未驗證。正式穩定版的交付條件依第 1 節。
4. 每完成一個功能、修正或文件變更就 Git commit；連續有效開發達 30 分鐘仍未完成時，先存 WIP commit。純等待不計。提交前確認差異、只加入相關檔案。
5. 完成每個 v 或 r 後，立即把該次 commit 推到 GitHub 並核對遠端 SHA，再開始下一個修訂。已採用的修訂同步 `main`，待驗候選同步其工作分支。修訂以 commit 和 build revision 查找，產品交付才建立 `vX.Y.Z` 標籤。

## 5. 雲端同步與恢復

| 狀態 | 判定 |
| --- | --- |
| LOCAL_ONLY | 原始 commits 只在本機 |
| BACKUP_VERIFIED | 雲端鏡像與 Git bundle 已逐檔／SHA 核對，但正常 refs 或原始 history 尚未完成 |
| SYNC_VERIFIED | 遠端分支指向原始本機 commit，annotated tag object SHA 和 peeled commit 均一致 |
| BLOCKED | 已保存資料及已完成的驗證，明列拒絕／權限／認證原因；不能寫成已上雲完成 |

同步時保留原始 commit，只對指定分支做 fast-forward。遠端有新提交時先核對差異。同步失敗時，回報本機 SHA、最後核對的遠端 SHA 與具體阻礙。撤回動作依使用者授權處理指定的遠端版本標籤，版控目錄保留歷史紀錄及實際處理結果。

本機 Git Credential Manager 曾崩潰。已用 GitHub CLI 登入時，可用它的 Git credential helper 同步原始提交。需要雲端恢復時，透過 GitHub 連接器與一次性的 GitHub Actions Linux runner 傳輸並核對 Git bundle。憑證由 CLI 或工作執行環境保管。

雲端恢復只允許固定版本目錄指定的 tags、已明列的 feat/fix 工作分支、當前維護線及 main 的規範文件。功能 checkpoint 可先只同步該次工作分支；經驗收選定交付後再同步維護線與新 annotated tag。預先驗證所有 refs；產品 refs 以 atomic、非 force 更新。失敗不移動既有 tag，也不以來源鏡像 commit 假冒原始 SHA。

版本標籤指向固定的來源快照，維護分支可繼續前進。GitHub Release、Mozilla 簽章和商店上架是獨立的交付動作。新增標籤前核對 manifest、package、lockfile 及修訂紀錄。

2026-12-02，使用者明確同意將 v0.3.8 r14 原始碼及提交歷史同步到公開儲存庫 `justamowei/chatgpt-toc-firefox` 的 `main`。

## 6. 現有歷史的處理

對照 [版本目錄](versions.md) 與機器可讀 [version-catalog.json](version-catalog.json)。挑選已交付且有固定來源／驗收文件的快照，保留原 SHA，不重編版本號：0.1.0、0.1.1、0.2.0（已撤回）、0.3.0、0.3.1（首次交付）、0.3.2、0.3.3。

0.3.1 的 r2–r5 是歷史上重用同一版本號的修訂；獨立記錄各 SHA 與驗收限制，不把它們都覆蓋為同一 tag。這段記錄只說明當時交付；現行未定版候選依第 1 節以 revision 區分，已選定的 tag 仍保持固定。

早期的 main 更新僅包含規範和索引。現在請依版本目錄中的分支與來源 SHA 取得指定版本。GitHub Actions 的官方行為與 token 權限參考：[事件](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)、[GITHUB_TOKEN](https://docs.github.com/en/actions/tutorials/authenticate-with-github_token)。

## 2026-10-10 使用者授權回退

依使用者「全部移除」及明確同意回退，本機與 release/v0.3 以新的 commit 恢復 v0.3.4 程式。v0.3.5／v0.3.6 的交付資料夾、專用分支與四個 tags 已移除，提交歷史保留。本次為明確授權的移除例外；其他 tag 不移動，後續仍遵循每功能或30有效分鐘 commit、私人 GitHub 同步及禁止本機網路 Git／GCM。回退只改目前程式內容，不重寫歷史，不 force push。Firefox 插件是否已卸載尚未核對；回退不等於替換正在執行的插件。見 [回退紀錄](rollback-2026-10-10.md)。

## v0.3.5 頂端停止修正（2026-10-10）

以已恢復的v0.3.4為基準，修正掛載邊緣重複align和載入可見性，依使用者確認改為到頂直接結束、保留已收錄資料。屬同一DOM快取能力內PATCH，產品0.3.5／revision2026-10-10-v035；新annotated v0.3.5固定交付，使用者明確更正：從0.3.4接續使用0.3.5，舊0.3.5實作不恢復；0.3.6維持移除。工作fix/top-boundary-v035，release/v0.3非force向前同步；每功能或30有效分鐘commit，禁止本機網路Git/GCM。

## 版本號更正（2026-10-10）

使用者指定本次應為v0.3.5。先前把刪除035/036理解為永久保留版本號而跳到037是錯誤判斷；本次明確授權例外：移除錯標v0.3.7 tag，建立新的v0.3.5 tag，保留提交歷史與既有八個tag。從0.3.4接續PATCH用0.3.5，不恢復已刪除的舊0.3.5程式或專用分支。日後以使用者指定版本為準；已存在且未經撤回的tag仍不可覆蓋。

## v0.4.0 快速導航（2026-10-14）

因新增已觀察區段的距離鏈直接跳轉模式，採MINOR 0.4.0，不沿用0.3.5或只換revision。工作feat/warm-navigation-v040，新維護線release/v0.4；既有release/v0.3與九個歷史tags保持不動。目錄v1儲存相容，幾何只限當次頁面。每功能／30有效分鐘保存commit並同步私人GitHub；禁止本機網路Git／GCM。v0.4.0的annotated tag在選定交付commit後固定，後續版本目錄commit可補tag object與同步證據，不修改交付快照。主分支仍作文件索引；完整產品與正式驗收範圍以release/v0.4和固定tag為準。

## 診斷候選與已選定版本（2026-10-15）

v0.4.0 使用者回報實際頁面仍逐段移動後，修復採 PATCH 0.4.1／revision 2026-10-15-v041。尚未核對現場根因的可安裝診斷候選，以固定來源 commit、build hashes、獨立候選資料夾與 workingCandidate 明列；currentVersion 仍代表最近選定並有固定 tag 的歷史交付，不把候選提前冒充已驗收版本。候選必須與三份套件版本相符，也不能覆蓋前一個已提供的不同程式包。只有工作分支同步，不提前更新維護線或建立交付 tag；待選定交付後仍需第 3 節程序。實際失敗寫入版本目錄，不能回頭修改原 tag 的當時測試紀錄。

## 2026-10-15 使用者授權回退 v0.3.5

v0.4.0／v0.4.1 全部撤回；以新 commit 恢復既有 v0.3.5 固定程式與版本，不另編新版本，不覆寫 tag 或原包。release/v0.3 作有效維護線；原三個 0.4 相關分支以同一回退 commit 向前記錄撤回，停止用作有效 0.4 維護／開發分支。此撤回例外只為保留分支歷史並使原開發 HEAD 回到 0.3.5；日後不在 release/v0.4 繼續開發 0.3 系列。十個交付 tags 不變，0.4.1 未建 tag；候選 metadata 移到 withdrawnCandidates。每功能／30有效分鐘 commit、私人 GitHub 同步及禁止本機網路 Git／GCM 延續。
