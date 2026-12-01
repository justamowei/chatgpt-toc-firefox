# ChatGPT 對話導航器（Firefox 優先）

`main` 採用使用者確認的 **v0.3.8 r14**，build revision 為 `2026-12-02-v038-r14`，程式碼來源為 `da11f11291e2c09e70ec3545e7514a367a7627b4`。

在 ChatGPT 對話頁面建立本機提問目錄，提供搜尋、定位、歷史收集與複製。r14 加快長對話的收集及跳轉，能在抵達目前載入範圍頂端後手動結束等待。獨立作者標籤會在收錄及讀取舊快取時排除，編輯送出後會更新目錄。

[r14 驗證紀錄](docs/prompt-group-navigation.md#v038-r14) · [Firefox 安裝](docs/install-firefox.md) · [開發規劃](docs/development-plan.md) · [版本規範](docs/version-policy.md) · [版本目錄](docs/versions.md)

## 建置與安裝

使用 Node.js 24.12.0 與 npm 11.6.2，在專案根目錄執行：

```sh
npm ci
npm run build:firefox
npm run package:firefox
```

建置結果位於 `dist/firefox`，未簽章 ZIP 位於 `artifacts/packages`。在 `about:debugging#/runtime/this-firefox` 選「載入暫時附加元件」，開啟 `dist/firefox/manifest.json`，再重新整理 ChatGPT 分頁。在「頁面診斷」核對版本 `0.3.8` 與 revision `2026-12-02-v038-r14`。

長期安裝需使用 Mozilla 簽章的 XPI。[Firefox 安裝說明](docs/install-firefox.md)

## 日常開發

每個功能或修正完成後，或每 30 分鐘有效開發提交 Git 並依專案規範同步。[現行開發流程](docs/development-plan.md)

## Reproduce the Firefox package for Mozilla review

The build environment is Windows x64 with Node.js 24.12.0 and npm 11.6.2. Run the three commands above from the extracted source root. The lockfile pins the build dependencies, and the build uses checked-in source without credentials.
