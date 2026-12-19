# ChatGPT 對話導航器

這個 Firefox 擴充功能會在 ChatGPT 對話旁建立一份提問目錄。讀長對話時，可以搜尋自己問過的問題、跳到原文，再回到剛才的閱讀位置。

## 安裝

需要 Firefox 140 或更新版本，以及 Node.js 24 與 npm。下載或複製這個儲存庫後，在專案目錄執行以下命令。

```sh
npm ci
npm run build:firefox
```

1. 在 Firefox 開啟 `about:debugging#/runtime/this-firefox`。
2. 點選「載入暫時附加元件」，選擇 `dist/firefox/manifest.json`。
3. 開啟或重新整理 ChatGPT 對話頁面。

暫時安裝會在 Firefox 重啟後移除。需要長期安裝時，請使用 Mozilla 簽章的 XPI。[Firefox 安裝與簽章說明](docs/install-firefox.md) · [歷史版本](docs/versions.md)

## 使用方式

- 點右側的「目錄」或按 **Shift+O**，展開提問清單。按 **Esc** 收合。
- 搜尋已收錄的提問，點選結果就會跳到對應的訊息。定位後可按「回到剛才位置」。
- 想往前收錄較早的訊息，可以先捲到對話底部，再按「收集整段對話」。收集從目前位置向上進行，範圍取決於 ChatGPT 在頁面載入的訊息，可隨時停止。
- 切換分頁後，外掛會繼續嘗試收集或定位，切回時會更新目錄。若 ChatGPT 暫停載入背景分頁的訊息，可將該分頁切回前景。背景時間也計入原本的等待和總時間上限。
- 「複製目錄」可複製目前收錄的提問。「設定」可調整自動啟用和收集等待時間。

提問與設定存放在 Firefox 的本機儲存空間。目錄涵蓋擴充功能在此對話已收錄的提問。

## 建置 ZIP

建置完成後，執行 `npm run package:firefox`。未簽章的 ZIP 會放在 `artifacts/packages`，可用 Firefox 的暫時安裝功能載入。
