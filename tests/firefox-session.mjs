import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { download } from 'geckodriver';
import { Builder, By } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';
export async function fixtureSession(folder = 'artifacts/firefox-fixture', options = {}) {
  const artifacts = resolve(folder); await mkdir(artifacts, { recursive: true });
  const live = options.liveTitle;
  const batch = options.batch;
  const built = spawnSync(process.execPath, ['scripts/build.mjs', '--fixture', ...(live ? ['--live-test'] : []), ...(batch ? ['--batch-pages'] : [])], {
    stdio: 'inherit', windowsHide: true, env: { ...process.env, TOC_TEST_TITLE: live ?? '' },
  });
  if (built.status !== 0) throw new Error('Fixture build failed');
  const server = createServer(async (req, res) => {
    try { if (options.handleRequest && await options.handleRequest(req, res)) return; const file = req.url === '/fixture.js' ? 'tests/fixtures/fixture.js' : 'tests/fixtures/conversation.html'; res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : 'text/html'); res.end(await readFile(file)); }
    catch { res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let driver;
  try {
    const binary = process.env.GECKODRIVER_PATH || await download('0.37.1', resolve('artifacts/geckodriver'));
    const profileRoot = resolve(artifacts, 'profiles'); await mkdir(profileRoot, { recursive: true });
    const options = new firefox.Options().setBinary(process.env.FIREFOX_BINARY || 'C:/Program Files/Mozilla Firefox/firefox.exe').addArguments('-headless').windowSize({ width: 1200, height: 900 });
    if (live) options.setPreference('browser.download.folderList', 2).setPreference('browser.download.dir', artifacts)
      .setPreference('browser.download.useDownloadDir', true).setPreference('browser.download.alwaysOpenPanel', false);
    const service = new firefox.ServiceBuilder(binary).setStdio(process.env.TOC_FIREFOX_DEBUG ? 'inherit' : 'ignore').addArguments('--allow-system-access', '--profile-root', profileRoot);
    driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options).setFirefoxService(service).build();
    const addon = await driver.installAddon(resolve('dist/fixture'+(live ? '-live' : '')+(batch ? '-batch' : '')), true);
    await driver.setContext(firefox.Context.CHROME);
    const uuid = await driver.executeScript('return JSON.parse(Services.prefs.getStringPref("extensions.webextensions.uuids"))[arguments[0]]', addon);
    await driver.setContext(firefox.Context.CONTENT);
    const url = `http://127.0.0.1:${server.address().port}/c/synthetic`;
    const optionsUrl = `moz-extension://${uuid}/options.html`;
    async function action() {
      await driver.setContext(firefox.Context.CHROME);
      try {
        await driver.findElement(By.id('unified-extensions-button')).click();
        await driver.findElement(By.css(`toolbarbutton.unified-extensions-item-action-button[data-extensionid="${addon}"]`)).click();
      } finally { await driver.setContext(firefox.Context.CONTENT); }
    }
    async function screenshot(name) { await writeFile(resolve(artifacts, name), await driver.takeScreenshot(), 'base64'); }
    return { driver, addon, url, optionsUrl, artifacts, action, screenshot, async close() { await driver.quit(); await new Promise(resolve => server.close(resolve)); } };
  } catch (error) { if (driver) await driver.quit(); await new Promise(resolve => server.close(resolve)); throw error; }
}
