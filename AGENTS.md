# ChatGPT 對話導航器開發交接

先讀 [目前進度](docs/progress.md) 首節、[版本目錄](docs/versions.md) 和 [版本規範](docs/version-policy.md) 第 1 至 5 節。以 `docs/version-catalog.json` 的 `workingCandidate` 查目前開發版本，`mainBaseline` 和 `currentVersion` 分別表示核准基線與最近有標籤的版本。使用者目前的指示優先。

- 在現有 Git 工作區執行 `git rev-parse --show-toplevel`、`git status -sb` 和 `git log -1`。兩個 session 共用同一個工作區，提交前逐檔檢查差異，保留其他工作的修改。
- 目前開發從 v0.3.11 r1 分出。相同候選的下一次程式修正只遞增 r，沿用產品版號。建置識別使用當日日期，例如 `2026-12-27-v0312-r2`。核對 manifest、package 和 lockfile 的版本及 `tocRevision`。
- 每個 r 單獨提交，立即向原 GitHub 儲存庫推送目前工作分支，以 `git ls-remote` 核對遠端 SHA 後再開始下一個 r。連續開發 30 分鐘仍未完成時先存 WIP。使用已設定的 GitHub CLI，保持 GCM 停用。只做 fast-forward 更新。選定交付後才建立產品標籤，僅將核准的程式納入 `main`。
- 依變更範圍親自驗收。區分真實網頁、合成測試和未驗證項目。補登來源 SHA、測試結果和套件雜湊時另作文件提交，更新版本目錄與進度，無須遞增 r。
- 一般版在 `outputs/Firefox-測試版-vX.Y.Z-rN/` 保留獨立快照，ZIP 與校驗檔放在 `artifacts/packages/`。避免覆寫舊包。實測變體、對話標題、原始報告與個人路徑只留本機。
