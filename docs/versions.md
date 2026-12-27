# 版本目錄

目前在 [`fix/background-navigation`](https://github.com/justamowei/chatgpt-toc-firefox/tree/fix/background-navigation) 測試 **v0.3.12 r2**。核准的 `main` 基線仍是 v0.3.10 r6。最新有固定標籤的開發快照為 v0.3.9 r4。[進度](progress.md) · [機器可讀目錄](version-catalog.json) · [版控規範](version-policy.md)

## 0.3.12 修訂紀錄

| 修訂 | 建置識別 | GitHub commit |
| --- | --- | --- |
| r2 | `2026-12-27-v0312-r2` | [712bf60](https://github.com/justamowei/chatgpt-toc-firefox/commit/712bf60f455b1cf40d1c2326be097ebd1a65cd90) |
| r1 | `2026-12-27-v0312-r1` | [610b6ec](https://github.com/justamowei/chatgpt-toc-firefox/commit/610b6ec53334dce3b0e8ce74f8c7af2c8114aee1) |

兩次修訂原先只留在本機，2026-12-27 依原建置檔補建獨立提交，分別推送並核對遠端 SHA。從這兩筆提交重建的一般版，均與原本留存的七個檔案逐一相符。兩版都沒有建立交付標籤。

- [r1 定位與量測](navigation-0.3.12.md) 在已載入的清單中查詢位置。實測 132 筆提問，向前跳兩次都遇到逐段補頁。
- [r2 分頁與校正](navigation-0.3.12-r2.md) 分開處理補頁等待與位置校正。一般版權限不變。批次實驗只在本機實測版啟用，真實網站表現待驗證。

一般版保存在 `outputs/Firefox-測試版-v0.3.12-rN/manifest.json`。下列 ZIP 位於本機 `artifacts/packages/`，同名的 `.sha256` 可核對檔案。

| 測試包 | SHA-256 |
| --- | --- |
| `chatgpt-toc-v0.3.12-r2.zip` | `e110283c1d49d11f85da205a05704cecad76141ece7fe2cb3e015b93406d62e3` |
| `chatgpt-toc-v0.3.12-r1.zip` | `d9cf8954fe646cc3f00698cc3eeaaef50a1a1679583dd9704ffad7f4b2492ea8` |

## 0.3.11 修訂紀錄

| 修訂 | 建置識別 | GitHub commit |
| --- | --- | --- |
| r1 | `2026-12-20-v0311-r1` | [ce2a2b3](https://github.com/justamowei/chatgpt-toc-firefox/commit/ce2a2b3d3110758e210a27935a6d99e01da33519) |

`feat/in-page-navigation` 保留 v0.3.10 r13 的頁內導航與背景讀取，移除獨立視窗收集。已核對 AMO 送審用套件內的建置識別。此版是 v0.3.12 的分支起點，簽章和上架狀態未確認。

## 0.3.10 修訂紀錄

使用者選定 r6 為 `main` 基線。[導航驗證紀錄](prompt-group-navigation.md) 記錄 r1 至 r6。其後 r7 至 r19 為跳轉、收集與背景讀取實驗，保留各次來源。

| 修訂 | 建置識別 | GitHub commit |
| --- | --- | --- |
| r19 | `2026-12-07-v0310-r19` | [731ffee](https://github.com/justamowei/chatgpt-toc-firefox/commit/731ffee00c7c824bba4b3a93551ab9c88fe330f9) |
| r18 | `2026-12-07-v0310-r18` | [6044175](https://github.com/justamowei/chatgpt-toc-firefox/commit/604417577806952f63e1c168e4440e4794b804ba) |
| r17 | `2026-12-07-v0310-r17` | [7a59228](https://github.com/justamowei/chatgpt-toc-firefox/commit/7a59228f6a3a7e26897a37b69c6432916bbf0815) |
| r16 | `2026-12-07-v0310-r16` | [1681bdc](https://github.com/justamowei/chatgpt-toc-firefox/commit/1681bdce1e5d1da1a526a0c3d3899ce857a578e4) |
| r15 | `2026-12-07-v0310-r15` | [4603dd1](https://github.com/justamowei/chatgpt-toc-firefox/commit/4603dd158287f9a97ffd4845cf4bbba7e13c5930) |
| r14 | `2026-12-07-v0310-r14` | [7f4a1a3](https://github.com/justamowei/chatgpt-toc-firefox/commit/7f4a1a35af10c4fd51f4f226c8bcc9150878800b) |
| r13 | `2026-12-07-v0310-r13` | [4019179](https://github.com/justamowei/chatgpt-toc-firefox/commit/40191791261a47bd914f8039848fd53f45b9e344) |
| r12 | `2026-12-07-v0310-r12` | [2a92bbb](https://github.com/justamowei/chatgpt-toc-firefox/commit/2a92bbb6313ec4a610a2a200d25b00cfd5cceea2) |
| r11 | `2026-12-07-v0310-r11` | [4828a73](https://github.com/justamowei/chatgpt-toc-firefox/commit/4828a73707771cd3dff8fc68b9a56c4342f3f088) |
| r10 | `2026-12-07-v0310-r10` | [90de5e3](https://github.com/justamowei/chatgpt-toc-firefox/commit/90de5e35ce97a89e9fc2c4040bd13cddc8fd2d0c) |
| r9 | `2026-12-07-v0310-r9` | [07551f8](https://github.com/justamowei/chatgpt-toc-firefox/commit/07551f880ad4cc2ddadbbe271117995d8b8246b6) |
| r8 | `2026-12-07-v0310-r8` | [771af76](https://github.com/justamowei/chatgpt-toc-firefox/commit/771af76e726530f7fd502accad764f11feebefbd) |
| r7 | `2026-12-07-v0310-r7` | [ea35a42](https://github.com/justamowei/chatgpt-toc-firefox/commit/ea35a42b3d1a0a00ac58b36b4b504d676c1b79c2) |
| r6 | `2026-12-07-v0310-r6` | [86bc255](https://github.com/justamowei/chatgpt-toc-firefox/commit/86bc2554cc1e8ac149da755391eeb8fe90714f34) |
| r5 | `2026-12-06-v0310-r5` | [9bc043a](https://github.com/justamowei/chatgpt-toc-firefox/commit/9bc043a85d6428bc978bce83a19bcf9dda586b6d) |
| r4 | `2026-12-06-v0310-r4` | [16575ba](https://github.com/justamowei/chatgpt-toc-firefox/commit/16575badc9532298183aa39930100bcb892f2c41) |
| r3 | `2026-12-06-v0310-r3` | [9f1daca](https://github.com/justamowei/chatgpt-toc-firefox/commit/9f1daca375b059079354682f9cdacb31bfb6ed58) |
| r2 | `2026-12-06-v0310-r2` | [24ccda3](https://github.com/justamowei/chatgpt-toc-firefox/commit/24ccda350f473086c5db0020b36c799bc06bbffe) |
| r1 | `2026-12-03-v0310-r1` | [3fc2e15](https://github.com/justamowei/chatgpt-toc-firefox/commit/3fc2e153f7d086cf8637029afd663e6223a0b71c) |

## 近期固定標籤

| 標籤 | 建置識別 | 來源 commit |
| --- | --- | --- |
| v0.3.9 | `2026-12-03-v039-r4` | `5042cbe` |
| v0.3.8 | `2026-12-02-v038-r14` | `eabb581` |
| v0.3.7 | `2026-11-18-v037-r9` | `caad473` |

## 0.3.9 修訂紀錄

各修訂以建置識別和 GitHub commit 記錄。

| 修訂 | 建置識別 | GitHub commit |
| --- | --- | --- |
| r4 | `2026-12-03-v039-r4` | [5042cbe](https://github.com/justamowei/chatgpt-toc-firefox/commit/5042cbe82d8047447a561710e761f58dd176ef80) |
| r3 | `2026-12-03-v039-r3` | [febe4a6](https://github.com/justamowei/chatgpt-toc-firefox/commit/febe4a63802d09baf996f9dec841acbd6a16ffad) |
| r2 | `2026-12-03-v039-r2` | [25b8fd4](https://github.com/justamowei/chatgpt-toc-firefox/commit/25b8fd4029407d45859400b4a23c14bea6a23d99) |
| r1 | `2026-12-02-v039-r1` | [ad6c026](https://github.com/justamowei/chatgpt-toc-firefox/commit/ad6c026b64b46254a5fc35e5fde73420d2525569) |

## 歷史交付

| tag | 交付快照 | runtime | 狀態 |
| --- | --- | --- | --- |
| v0.1.0 | [3083522](https://github.com/justamowei/chatgpt-toc-firefox/commit/30835220edef18266605ce3b897e58da0aff9e6a) | 5cf4764 | 實驗版／LIVE PENDING |
| v0.1.1 | [07137cd](https://github.com/justamowei/chatgpt-toc-firefox/commit/07137cdd811d6a32d87c14921750eac32afb84a4) | 5aa5102 | 實驗版／LIVE PENDING |
| v0.3.0 | [288f3b0](https://github.com/justamowei/chatgpt-toc-firefox/commit/288f3b0e868e0d3dfd8bc94cb717094b64ce4991) | 4c3d838 | 實驗版／LIVE PENDING |
| v0.3.1 | [99c3b06](https://github.com/justamowei/chatgpt-toc-firefox/commit/99c3b064a55e3b36707c83630dc89c59bedcd585) | f9974ec | 實驗版／LIVE PENDING |
| v0.3.2 | [5fd1d4d](https://github.com/justamowei/chatgpt-toc-firefox/commit/5fd1d4dd8dfc1c12342e0a4ccbf01dc31365f748) | 2c9d0d2 | 實驗版／LIVE PENDING |
| v0.3.3 | [5695198](https://github.com/justamowei/chatgpt-toc-firefox/commit/56951988cb7d258eafeadacfa02174226a824093) | 567dfda | 實驗版／LIVE PENDING |
| v0.3.4 | [25b46d4](https://github.com/justamowei/chatgpt-toc-firefox/commit/25b46d412e6aa7af451eb7a507b47c291a9ade66) | a1ff15a | 實驗版／LIVE PENDING |
| v0.3.5 | [58cdfd6](https://github.com/justamowei/chatgpt-toc-firefox/commit/58cdfd67e5631cbb464e2a2724ce2fc0c925359c) | f3cc436 | 實驗版／LIVE PENDING |
| v0.3.6 | f0c0870 | ed24a45 | r4；使用者確認收集與標籤修復 |

v0.3.1 固定首次交付，r2–r5 的歷史修訂保留各自來源。[機器可讀目錄](version-catalog.json)

## 撤回紀錄

0.2.0、0.4.0 和 0.4.1 已撤回。2026-12-27 核對時，GitHub 上 12 個標籤的物件和對應提交均與本機一致。另有 v0.2.0 與 v0.4.0 兩個標籤僅保留在本機歷史，請勿批次推送所有標籤。[0.4 回退紀錄](rollback-v04-2026-10-15.md)

10 月曾誤標為 v0.3.7 的頂端停止修正，當時更正為 v0.3.5。現行 v0.3.7 標籤對應的是 11 月開發的 r9。
