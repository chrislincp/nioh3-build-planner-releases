import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium, webkit } from 'playwright-core';

const serve = process.argv.includes('--serve');
const server = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.vite-update-test',
  esbuild: { jsx: 'automatic' },
  server: { host: '127.0.0.1', port: serve ? 15391 : 15392, strictPort: serve, hmr: false, watch: null },
  optimizeDeps: { include: ['react', 'react-dom/client', '@chrislincp/air-ui', 'lucide-react', '@tauri-apps/api/mocks'] },
  plugins: [{
    name: 'update-fixture',
    transformIndexHtml: () => '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module" src="/scripts/fixtures/desktop-updates.jsx"></script></body></html>',
  }],
});
await server.listen();
const url = server.resolvedUrls.local[0];
if (serve) console.log(url);

async function verify(engine) {
  const browser = await engine.launch();
  const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error));
  page.setDefaultTimeout(5000);
  const button = name => page.getByRole('button', { name, exact: true });
  const click = name => button(name).click();
  const heading = (name, timeout = 5000) => page.getByRole('heading', { name, exact: true }).waitFor({ timeout });
  const text = value => page.getByText(value, { exact: true }).waitFor();
  const events = () => page.evaluate(() => window.events);
  const closed = () => page.locator('dialog[open]').waitFor({ state: 'hidden' });

  async function start(scenario, theme = 'light') {
    await page.goto(url + '?case=' + scenario + '&theme=' + theme);
    if (scenario !== 'blocked') await heading('发现新版本');
  }

  try {
    await start('blocked');
    await text('请先写入或撤销暂存操作。');
    assert.ok(await button('查看更新 v1.2.3').isDisabled());
    await closed();
    await page.evaluate(() => window.render());
    await heading('发现新版本');
    assert.ok(await page.locator('.update-notes').evaluate(el => el.scrollHeight > el.clientHeight));
    const bounds = await page.locator('dialog').boundingBox();
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 640);
    await click('稍后');
    await closed();
    await click('查看更新 v1.2.3');
    await click('前往官网下载');
    await closed();
    assert.deepEqual(await events(), ['check_desktop_update', 'open_desktop_downloads']);

    await start('timeout');
    await click('立即更新');
    await heading('正在连接 GitHub');
    await page.keyboard.press('Escape');
    await click('取消下载');
    await text('已取消下载。');
    await closed();
    await click('查看更新 v1.2.3');
    await heading('发现新版本');
    assert.equal((await events()).at(-1), 'cancel_desktop_update');

    await start('stall', 'dark');
    await click('立即更新');
    await heading('正在等待网络恢复', 7000);
    await text('45%');
    await click('停止并前往官网');
    await closed();
    assert.deepEqual((await events()).slice(-2), ['cancel_desktop_update', 'open_desktop_downloads']);

    await start('recover');
    await click('立即更新');
    await heading('正在等待网络恢复', 7000);
    await heading('正在下载安装包');
    await click('取消下载');
    await closed();
    await click('查看更新 v1.2.3');
    await page.waitForTimeout(1800); // The cancelled channel sends late events in this fixture.
    await heading('发现新版本');

    await start('unknown');
    await click('立即更新');
    await text('3.4 MB');
    assert.equal(await page.locator('progress').getAttribute('value'), null);
    await click('取消下载');
    await closed();

    await start('changed');
    await click('立即更新');
    await heading('更新信息已变化');
    await click('重新检查');
    await heading('发现新版本');
    await page.locator('.update-version').getByText(/1\.2\.4/).waitFor();
    assert.equal((await events()).filter(e => e === 'install_desktop_update').length, 1);

    await start('browser');
    await click('前往官网下载');
    await heading('无法打开浏览器');
    assert.equal(await button('重试').count(), 0);
    await click('重试打开官网');
    await heading('无法打开浏览器');
    assert.deepEqual((await events()).slice(-2), ['open_desktop_downloads', 'open_desktop_downloads']);
    await click('关闭');
    await closed();

    await start('invalid');
    await click('立即更新');
    await heading('正在校验安装包');
    assert.equal(await button('取消下载').count(), 0);
    await heading('安装包校验失败');

    for (const [scenario, title] of [['timeout', '无法连接 GitHub'], ['stall', '下载已中断']]) {
      await start(scenario);
      await click('立即更新');
      await heading(title, 19000);
      await click('重试');
      await heading('即将安装更新');
      assert.equal(await button('取消下载').count(), 0);
      await text('更新已安装。');
      assert.equal((await events()).filter(e => e === 'install_desktop_update').length, 2);
    }
    assert.deepEqual(errors, []);
    console.log(engine.name(), 'desktop update interaction checks passed');
  } finally {
    await browser.close();
  }
}

if (!serve) {
  try {
    await Promise.all([verify(chromium), verify(webkit)]);
  } finally {
    await server.close();
  }
}
