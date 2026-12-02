# ChatGPT 對話導航器（Firefox 優先）

`main` 以使用者確認的 **v0.3.9 r3** 作為開發基線。各測試修訂與來源列於版本目錄。

在 ChatGPT 對話頁面建立本機提問目錄，提供搜尋、定位、歷史收集與複製。長距離定位可以嘗試用 ChatGPT 原生連結開啟指定訊息。導航期間可在目錄查看跳轉或搜尋方向。

[導航驗證紀錄](docs/prompt-group-navigation.md) · [Firefox 安裝](docs/install-firefox.md) · [開發規劃](docs/development-plan.md) · [版本規範](docs/version-policy.md) · [版本目錄](docs/versions.md)

## 建置與安裝

使用 Node.js 24.12.0 與 npm 11.6.2，在專案根目錄執行：

```sh
npm ci
npm run build:firefox
npm run package:firefox
```

建置結果位於 `dist/firefox`，未簽章 ZIP 位於 `artifacts/packages`。在 `about:debugging#/runtime/this-firefox` 選「載入暫時附加元件」，開啟 `dist/firefox/manifest.json`，再重新整理 ChatGPT 分頁。在「頁面診斷」核對版本和 `build-info.json` 的 revision。

長期安裝需使用 Mozilla 簽章的 XPI。[Firefox 安裝說明](docs/install-firefox.md)

## 日常開發

每個功能或修正完成後，或每 30 分鐘有效開發提交 Git 並依專案規範同步。[現行開發流程](docs/development-plan.md)

## Reproduce the Firefox package for Mozilla review

The build environment is Windows x64 with Node.js 24.12.0 and npm 11.6.2. Run the three commands above from the extracted source root. The lockfile pins the build dependencies, and the build uses checked-in source without credentials.
