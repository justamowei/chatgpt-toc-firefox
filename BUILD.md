# Firefox build and reviewer notes

Use Node.js 24.12.0 and npm 11.6.2. From the extracted source directory run

    npm ci --include=dev
    npm run build:firefox

The optional local benchmark is documented in [the r2 test notes](docs/navigation-0.3.12-r2.md). The ordinary build excludes the test controls and the temporary pagination rule. The local batch test build contains its target title and has an extra permission. Do not distribute that build.

Compare the contents of dist/firefox with the submitted add-on. The build uses esbuild to bundle local TypeScript into three scripts. No secrets or browser account are required for building.

To test, open a saved conversation on https://chatgpt.com in a normal Firefox window while logged in. Click the toolbar action and open the directory with Shift+O. Select 背景讀取 to read the current conversation without scrolling. Select a prompt to locate its original message. 收集整段對話 is the alternative in-page scrolling collector.

Background reading requires a user click. src/history.ts uses the existing ChatGPT session to request the current conversation via same-origin GET requests. The session token is used in memory and is never saved. The extension stores the prompt index and preferences in Firefox local storage. No third-party analytics or external processing service is used. The extension does not move tabs or resize windows.

After a successful background read, a trusted click on an unmounted directory entry can request a layout hint. The extension uses its existing scripting permission to run the bundled readTurnLayout function in the current tab's top frame. It checks the active conversation and reads the list's leading IDs and the selected row's geometry if available. It loads no remote code and sends no credentials or message bodies to the page. The isolated content script validates the mounted prompt and controls scrolling. To exercise a synthetic paginated renderer, run `npm run test:firefox-render-navigation` with Firefox installed. Set FIREFOX_BINARY and GECKODRIVER_PATH for custom local binaries.
