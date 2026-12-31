import { createServer } from 'vite';
import { chromium, webkit } from 'playwright-core';
import assert from 'node:assert/strict';

const interactive = process.argv.includes('--serve');
const server = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.vite-cleanup-test',
  esbuild: { jsx: 'automatic' },
  server: { host: '127.0.0.1', port: interactive ? 5247 : 0, strictPort: true, hmr: false, watch: null },
  optimizeDeps: { include: ['react', 'react-dom/client', '@chrislincp/air-ui', 'lucide-react'] },
  plugins: [
    {
      name: 'cleanup-fixture',
      enforce: 'pre',
      transform(code, id) {
        // 只替换启动数据，保留应用内仓库和弹窗的真实挂载关系。
        if (id.endsWith('/src/App.tsx')) return code.replace('if (startupStartedRef.current) return;', `
          if (window.testWarehouse) {
            setPayload(window.testWarehouse);
            setPage('warehouse');
            return;
          }
          if (startupStartedRef.current) return;`);
      },
      transformIndexHtml() {
        return '<!doctype html><html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module" src="/scripts/fixtures/cleanup-next.jsx"></script></body></html>';
      },
    },
  ],
});
await server.listen();
const url = server.resolvedUrls.local[0];

async function verify(browser) {
  let page;
  const errors = [];
  async function start(query, width = 960, height = 640) {
    await page?.close();
    page = await browser.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(7000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(url + '?' + query);
    await page.locator(query.includes('warehouse') ? '.item-list-fixed' : '.cn-results[aria-busy=false]').waitFor();
  }
  const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const click = (name) => button(name).click();
  const search = async (text) => {
    await page.getByLabel('搜索清理范围').fill(text);
    await page.locator('.cn-results[aria-busy=false]').waitFor();
  };
  const templatePicker = () => page.getByRole('combobox', { name: /规则模板$/ });
  const template = async (name) => {
    await templatePicker().click();
    const option = page.getByRole('option', { name: new RegExp(name) });
    assert.ok(
      await option
        .locator('.air-dropdown__option-label')
        .evaluate((e) => e.getBoundingClientRect().width > 30 && e.scrollWidth <= e.clientWidth + 1)
    );
    await option.click();
  };
  const locks = () => page.evaluate(() => window.locked);
  const rules = () => page.evaluate(() => JSON.parse(localStorage.getItem('nioh3_cleanup_v1:test:武器')));
  const templates = () => page.evaluate(() => JSON.parse(localStorage.getItem('nioh3_cleanup_templates_v1')));
  const footerVisible = () =>
    page.evaluate(() => {
      const dialog = document.querySelector('dialog');
      const footer = dialog.querySelector('footer');
      return (
        footer.getBoundingClientRect().bottom <= dialog.getBoundingClientRect().bottom &&
        dialog.scrollWidth <= dialog.clientWidth + 1 &&
        dialog.scrollTop === 0
      );
    });

  // 真实 App 的两个同级节点曾共用存档 key，每次关窗都会残留一份仓库。
  await start('warehouse&n=5000', 1360, 820);
  const warehouse = page.locator('.item-list-fixed');
  const firstKey = await warehouse.locator('.item-row').first().getAttribute('data-item-key');
  const selected = warehouse.locator('.item-row input[type=checkbox]:not([disabled])').first();
  const checkedKey = await selected.evaluate(el => el.closest('.item-row').dataset.itemKey);
  await selected.evaluate(el => el.click());
  for (let i = 0; i < 9; i++) {
    const height = await warehouse.evaluate(el => {
      el.scrollTop = el.scrollHeight;
      return el.scrollHeight;
    });
    await page.waitForFunction(h => document.querySelector('.item-list-fixed').scrollHeight > h + 1000, height);
  }
  await page.waitForFunction(() => document.querySelectorAll('.item-list-fixed .item-row').length <= 120);
  const offset = await warehouse.evaluate(el => el.scrollTop);
  assert.ok(offset > 20000);
  assert.equal(await page.locator('.cleanup-entry').getByRole('button', { name: /快速清理/ }).count(), 1);
  for (let i = 0; i < 4; i++) {
    await click('快速清理');
    await page.getByRole('dialog', { name: '快速清理', exact: true }).waitFor();
    await page.locator('.cn-results[aria-busy=false]').waitFor();
    await click('关闭快速清理');
    await page.locator('.cn-dialog').waitFor({ state: 'detached' });
    assert.equal(await warehouse.count(), 1);
    assert.equal(await warehouse.evaluate(el => el.scrollTop), offset);
  }
  await click(/快速搜索或跳转/);
  const palette = page.locator('.command-palette-dialog');
  await palette.getByText('打开：快速清理', { exact: true }).waitFor();
  assert.equal(await palette.getByText(/打开：快速清理/).count(), 1);
  await palette.getByText('打开：快速清理', { exact: true }).click();
  await page.locator('.cn-dialog .cn-results[aria-busy=false]').waitFor();
  await click('关闭快速清理');
  await page.locator('.list-panel').press('ArrowDown');
  await warehouse.locator('[aria-selected=true]').waitFor();
  assert.ok(await warehouse.evaluate(el => el.scrollTop < 200));
  assert.equal(await warehouse.locator('.item-row').first().getAttribute('data-item-key'), firstKey);

  assert.ok(await warehouse.locator(`[data-item-key="${checkedKey}"] input[type=checkbox]`).isChecked());

  // 新版只列出已保存模板。和默认条件相同的用户模板也要能选中、取消。
  await start('n=80');
  assert.equal(await templatePicker().innerText(), '选择模板（可选）');
  await templatePicker().click();
  assert.deepEqual(await page.getByRole('option').allTextContents(), (await templates()).map(t => t.name));
  await page.getByRole('option', { name: '日常清理' }).click();
  assert.equal(await templatePicker().innerText(), '日常清理');
  await click('恢复默认');
  assert.equal(await templatePicker().innerText(), '选择模板（可选）');
  await template('保留强化武技');
  await page.getByRole('combobox', { name: '最低品质' }).click();
  await page.getByRole('option', { name: '仅神宝' }).click();
  assert.equal(await templatePicker().innerText(), '自定义规则');
  await click('恢复默认');
  assert.equal(await templatePicker().innerText(), '选择模板（可选）');
  assert.equal(await page.getByRole('combobox', { name: '最低品质' }).innerText(), '神器及以上');
  assert.equal(await page.getByRole('combobox', { name: '强化武技' }).innerText(), '不限');
  assert.deepEqual(await locks(), {});
  assert.equal(await rules(), null);
  await page.getByText('防具', { exact: true }).first().click();
  assert.equal(await templatePicker().innerText(), '暂无已保存模板');
  assert.ok(await templatePicker().isDisabled());
  assert.ok(await button('存为模板').isEnabled());

  const choose = async (name, option) => {
    await page.getByRole('combobox', { name }).click();
    await page.getByRole('option', { name: option }).click();
    await page.getByRole('heading', { name: '快速清理', exact: true }).click();
    await page.locator('.cn-results[aria-busy=false]').waitFor();
  };
  const headings = () => page.locator('.cng-heading');
  const keptCounts = async () => (await headings().allInnerTexts()).map(t => Number(t.match(/留 (\d+) \//)[1]));
  const expectDanger = async n => {
    await page.locator('.cn-results[aria-busy=false] .cng-results[aria-busy=false]').waitFor();
    assert.equal(await page.locator('.cng-heading .cng-danger').count(), n);
    if (n) assert.match(await page.locator('.cng-alert').innerText(), new RegExp(n + ' 组一件不留'));
    else assert.equal(await page.locator('.cng-alert').count(), 0);
  };
  // 查看和搜索不产生调整。确认弹窗覆盖所有分类的未确认调整，取消不改变预览。
  await start('n=80');
  await page.getByText('防具', { exact: true }).first().click();
  await search('头盔');
  await page.getByText(/仅看锁态变化/).click();
  await click('关闭快速清理');
  await button('打开快速清理').waitFor();

  await start('n=80&stage=17');
  const confirmed = await locks();
  assert.ok(Object.keys(confirmed).length);
  const discardDialog = () => page.getByRole('dialog', { name: '要放弃未确认的调整吗？' });
  const checkFocus = async () => {
    await discardDialog().waitFor();
    assert.ok(await button('继续编辑').evaluate(el => document.activeElement === el));
  };
  await choose('最低品质', '仅神宝');
  await page.getByText('防具', { exact: true }).first().click();
  await click('关闭快速清理');
  await checkFocus();
  assert.match(await discardDialog().innerText(), /武器的调整尚未确认/);
  await page.keyboard.press('Escape');
  await discardDialog().waitFor({ state: 'hidden' });
  await choose('最低品质', '仅神宝');
  await page.keyboard.press('Escape');
  await checkFocus();
  assert.match(await discardDialog().innerText(), /防具、武器|武器、防具/);
  await click('继续编辑');
  assert.equal(await page.getByRole('combobox', { name: '最低品质' }).innerText(), '仅神宝');
  await click('关闭快速清理');
  await click('放弃调整并关闭');
  await button('打开快速清理').waitFor();
  assert.deepEqual(await locks(), confirmed);
  await click('打开快速清理');
  await page.locator('.cn-results[aria-busy=false]').waitFor();
  assert.equal(await page.getByRole('combobox', { name: '最低品质' }).innerText(), '神器及以上');
  await click('全部展开');
  await page.getByText('移至保留', { exact: true }).first().click();
  await click(/查看写入清单/);
  await checkFocus();
  await click('继续编辑');
  await button('重置范围内调整 (1)').waitFor();
  assert.equal(await page.evaluate(() => window.committed), 0);
  await click(/查看写入清单/);
  await click('放弃调整并查看清单');
  await page.getByRole('dialog', { name: '模拟写入清单' }).waitFor();
  assert.deepEqual(await locks(), confirmed);
  assert.equal(await page.evaluate(() => window.committed), 1);

  // 直接打开本存档的规则，只持久化取消限制。没有清单变化时也能保存。
  const removeLimit = '取消件数限制';
  const updateTemplate = '取消限制并更新模板';
  const reopen = async () => {
    await click('关闭快速清理');
    await click('打开快速清理');
    await page.locator('.cn-results[aria-busy=false]').waitFor();
  };
  await start('sample=stars&local');
  const local = await rules();
  const originalTemplates = await templates();
  await button('保留 (1)').waitFor();
  await click(removeLimit);
  await button('保留 (3)').waitFor();
  assert.deepEqual(await rules(), { ...local, limit: 0 });
  assert.deepEqual(await templates(), originalTemplates);
  assert.deepEqual(await locks(), {});
  await reopen();
  await button('保留 (3)').waitFor();
  assert.equal(await button(removeLimit).count(), 0);
  await page.getByText('重复物品怎么留').click();
  assert.equal(await page.getByText('每组星号上限').count(), 0);
  await click('关闭快速清理');
  await click('打开旧版');
  await page.getByText('高级规则', { exact: true }).click();
  assert.equal(await page.getByRole('combobox', { name: '每组星号保留上限' }).innerText(), '不限');

  await start('sample=stars&local');
  await choose('最低品质', '仅神宝');
  await click(removeLimit);
  assert.deepEqual(await rules(), { ...local, limit: 0 });
  await click('撤销调整');
  await button('保留 (3)').waitFor();
  assert.equal(await button(removeLimit).count(), 0);

  // 同样三条星号，旧模板仅顺序不同。限额仍按各自顺序生效，新版不提供排序操作。
  const expectNoStarOrder = async () => {
    assert.equal(await page.locator('.cn-rules').getByText(/调整保留优先顺序|调整预览顺序|拖动排序/).count(), 0);
    assert.equal(await page.locator('.cn-rules [aria-label*="顺序"]').count(), 0);
  };
  await start('sample=stars');
  await template('旧版体力优先');
  await page.getByText(/依次考虑体力、掉落率、武技伤害/).waitFor();
  await click('保留 (1)');
  await headings().first().click();
  await page.locator('.cng-item').filter({ hasText: '仓库 #3' }).waitFor();
  await expectNoStarOrder();
  await template('旧版三种星号');
  await page.getByText(/依次考虑武技伤害、掉落率、体力/).waitFor();
  await page.locator('.cng-item').filter({ hasText: '仓库 #1' }).waitFor();
  assert.deepEqual(await templates(), originalTemplates);
  await template('旧版体力优先');
  await click(updateTemplate);
  await button('保留 (3)').waitFor();
  await expectNoStarOrder();
  const reversed = (await templates()).find(t => t.id === 'reversed');
  assert.equal(reversed.rules.limit, 0);
  assert.deepEqual(reversed.rules.stars, ['体力', '掉落率', '武技伤害']);

  // 选模板后修改其他筛选。只更新来源模板的 limit，保留未知字段和原来的本地设置。
  await start('sample=stars&local');
  await template('旧版三种星号');
  await choose('星号词条', '指定保留星号');
  await button('保留 (1)').waitFor();
  await page.getByText(/沿用模板「旧版三种星号」的限制/).waitFor();
  await page.getByText('防具', { exact: true }).first().click();
  assert.equal(await button(updateTemplate).count(), 0);
  await page.getByText('武器 · 已调整').click();
  await click(updateTemplate);
  await button('保留 (3)').waitFor();
  await page.getByText(/不限保留件数，同组仍会去重/).waitFor();
  await expectNoStarOrder();
  const patched = originalTemplates.map(t => t.id === 'limited' ? { ...t, rules: { ...t.rules, limit: 0 } } : t);
  assert.deepEqual(await templates(), patched);
  assert.deepEqual(await rules(), local);
  await click('撤销调整');
  await button('保留 (3)').waitFor();
  await click('恢复默认');
  await template('旧版三种星号');
  await button('保留 (3)').waitFor();
  assert.equal(await button(updateTemplate).count(), 0);

  // 没有本地规则时，直接更新模板，关掉未确认的预览后重新选择仍然生效。
  await start('sample=stars');
  await template('旧版三种星号');
  await click(updateTemplate);
  assert.equal(await templatePicker().innerText(), '旧版三种星号');
  assert.deepEqual(await templates(), patched);
  assert.equal(await rules(), null);
  await click('放弃调整');
  await reopen();
  await template('旧版三种星号');
  await button('保留 (3)').waitFor();
  assert.equal(await button(updateTemplate).count(), 0);

  // 本地规则立即生效，已暂存的解锁仍需核对才能撤回。
  await start('sample=stars');
  await template('旧版三种星号');
  await click('核对变更');
  await click('加入写入清单');
  assert.deepEqual(await locks(), { 2: false, 3: false });
  await reopen();
  await click(removeLimit);
  assert.equal((await rules()).limit, 0);
  assert.deepEqual(await templates(), originalTemplates);
  assert.deepEqual(await locks(), { 2: false, 3: false });
  await page.getByText('武器 · 待更新').waitFor();
  await click('核对更新');
  await click('确认更新清单');
  assert.deepEqual(await locks(), {});

  for (const useTemplate of [false, true]) {
    await start('sample=stars&local');
    if (useTemplate) await template('旧版三种星号');
    await page.evaluate(() => { Storage.prototype.setItem = () => { throw new Error('quota'); }; });
    await click(useTemplate ? updateTemplate : removeLimit);
    await page.getByText(/未能取消件数限制/).waitFor();
    await button('保留 (1)').waitFor();
    assert.deepEqual(await rules(), local);
    assert.deepEqual(await templates(), originalTemplates);
  }

  await start('sample=stars&local');
  await template('旧版三种星号');
  const remaining = originalTemplates.filter(t => t.id !== 'limited');
  await page.evaluate(list => localStorage.setItem('nioh3_cleanup_templates_v1', JSON.stringify(list)), remaining);
  await click(updateTemplate);
  await page.getByText(/来源模板已不存在/).waitFor();
  assert.deepEqual(await templates(), remaining);
  assert.deepEqual(await rules(), local);
  await click('恢复默认');
  await button('保留 (3)').waitFor();

  await start('n=80');
  await page.getByText('重复物品怎么留', { exact: true }).click();
  await choose('取舍方式', '最高品质优先');
  await choose('最低品质', '仅神宝');
  assert.equal(await page.getByRole('combobox', { name: '取舍方式' }).count(), 0);
  await choose('最低品质', '神器及以上');
  assert.equal(await page.getByRole('combobox', { name: '取舍方式' }).innerText(), '最高品质优先');
  await click('恢复默认');
  await page.locator('.cn-results[aria-busy=false]').waitFor();
  await page.evaluate(() => {
    window.busyChecks = [];
    const results = document.querySelector('.cn-results');
    const observer = new MutationObserver(() => {
      if (results.getAttribute('aria-busy') !== 'true') return;
      window.busyChecks.push(!!results.querySelector('.cn-progress') &&
        document.querySelector('footer button:last-child').disabled &&
        !results.querySelector('.cng-list:not([inert])'));
    });
    observer.observe(results, { attributes: true, attributeFilter: ['aria-busy'] });
  });
  await page.getByLabel('搜索清理范围').pressSequentially('#128');
  await search('#1');
  const busyChecks = await page.evaluate(() => window.busyChecks);
  assert.ok(busyChecks.length && busyChecks.every(Boolean), JSON.stringify(busyChecks));
  await page.getByText(/本次范围 1 件/).waitFor();
  await page.getByText(/搜索已限定本次范围/).waitFor();
  await search('仓库 #1 加州');
  await page.getByText(/本次范围 1 件/).waitFor();
  await search('背包 #1');
  await page.getByText(/本次范围 0 件/).waitFor();
  await search('');
  assert.equal(await page.getByText(/仅看清理风险/).count(), 0);
  await page.getByText(/仅看锁态变化/).click();
  await page.getByText('仅看不改变核对范围', { exact: false }).waitFor();
  await page.getByText(/当前显示 .*本次范围 50 件/).waitFor();
  await click('核对变更');
  await page.locator('.cn-review').getByText(/本次范围 50 件/).waitFor();
  await page.getByLabel('在变更中搜索').fill('#1');
  await page.getByText('没有匹配的装备').waitFor();
  await page.getByText(/本页搜索只影响显示/).waitFor();
  await click(/^新增锁定 /);
  assert.equal(await page.getByLabel('在变更中搜索').inputValue(), '#1');

  await start('sample=exclude');
  await click('全部展开');
  await page.locator('.cng-item').filter({hasText: '#4'}).getByText('移至保留').click();
  await click('保留 (4)');
  await page.locator('.cng-item').filter({hasText: '#3'}).getByText('建议锁定').waitFor();
  await page.locator('.cng-item').filter({hasText: '#4'}).getByText('恢复自动').click();
  await click('待清理 (3)');
  await choose('物品位置', /^仓库$/);
  await page.getByText(/将跳过解锁/).first().waitFor();
  await click('核对变更');
  await page.getByText(/本次范围 5 件 · 合计处理范围 3 件/).waitFor();
  await button('安全跳过 2').waitFor();

  // 唯一一件、三件全中、神宝双星和无星神器混在一起。只看数量无法识别 #5/#6 颠倒。
  await start('sample=exclude');
  await choose('星号词条', '指定保留星号');
  await expectDanger(0);
  await choose('星号词条', '任意星号');
  assert.equal(await templatePicker().innerText(), '选择模板（可选）');
  await choose('星号词条', '指定排除星号');
  await expectDanger(0);
  await choose(/选择排除的星号/, /掉落率/);
  await expectDanger(2);
  assert.deepEqual(await keptCounts(), [0, 0, 1]);
  assert.equal(await page.getByRole('radio').count(), 0);
  assert.equal(await page.locator('.cng-item').count(), 0);
  await headings().first().click();
  await page.locator('.cng-item').filter({ hasText: '#3' }).getByText('移至保留').click();
  await expectDanger(1);
  assert.deepEqual(await keptCounts(), [0, 1, 1]);
  assert.equal(await headings().nth(1).getAttribute('aria-expanded'), 'true');
  await search('#2');
  await expectDanger(0); // 保留件在背包且不在搜索范围
  await page.getByText(/其中 1 件保留品在范围外/).waitFor();
  await search('');
  await click(/重置范围内/);
  await expectDanger(2);
  await click('存为模板');
  await page.getByLabel('模板名称').fill('排除掉落率');
  await click('保存模板');
  await click('恢复默认');
  await template('^排除掉落率$');
  await expectDanger(2);
  await click('核对变更');
  assert.equal(await page.locator('.cn-review-row').filter({ hasText: '带有所选排除星号' }).count(), 3);
  await page.locator('.cn-review').getByText(/其他星号也会一并清理/).waitFor();
  await click('加入写入清单');
  const strictLocks = { 2: false, 4: false, 5: false, 6: true };
  assert.deepEqual(await locks(), strictLocks);
  await template('旧版排除留一件');
  await expectDanger(0);
  await click('核对更新');
  await click('返回调整');
  assert.deepEqual(await locks(), strictLocks);
  await click('核对更新');
  await click('确认更新清单');
  const keptOne = { 1: true, 2: false, 3: true, 4: false, 5: false, 6: true };
  assert.deepEqual(await locks(), keptOne);
  await click('关闭快速清理');
  await click('打开旧版');
  await button('更新暂存').waitFor();
  assert.ok(await page.getByLabel('忽略这些星号').isChecked());
  await page.keyboard.press('Escape');
  assert.deepEqual(await locks(), keptOne);
  await click('打开快速清理');
  await button('核对追加').waitFor();
  await template('旧版忽略掉落率');
  await page.getByText('只忽略词条（旧规则）', { exact: true }).waitFor();
  await template('旧版整件排除');
  await expectDanger(2);
  await click('移除 掉落率');
  await expectDanger(0);
  await template('旧版优先武技伤害');
  await expectDanger(0);
  await choose('星号词条', '指定保留星号');
  await expectDanger(2);
  assert.equal(await page.getByText('只留带指定星号的物品').count(), 0);
  await click('核对更新');
  await click('确认更新清单');
  assert.deepEqual(await locks(), { 2: false, 4: false });
  assert.equal((await rules()).requireSelectedStars, true);
  await choose('强化武技', '有强化武技');
  await expectDanger(3);
  await click('恢复默认');
  await choose('最低品质', '仅神宝');
  await expectDanger(2);
  await choose('最低品质', '不限');
  await expectDanger(0);
  await choose('强化武技', '有强化武技');
  await expectDanger(3);
  await click('保留 (0)');
  await expectDanger(0);

  await start('n=80');
  const counts = await keptCounts();
  assert.ok(new Set(counts).size > 1);
  assert.deepEqual(counts, [...counts].sort((a, b) => a - b));

  await start('n=5000');
  assert.ok(await footerVisible());
  assert.equal(await headings().count(), 60);
  assert.equal(await page.locator('.cng-item').count(), 0);
  await click('全部展开');
  assert.equal(await page.locator('.cng-item').count(), 60);
  await page.locator('.cng-list').evaluate((e) => {
    e.scrollTop = e.scrollHeight;
  });
  await page.locator('.cng-item').nth(60).waitFor();
  await click('核对变更');
  assert.ok(await footerVisible());
  assert.equal(await page.locator('.cn-review-row').count(), 60);
  await page.locator('.cn-review-list').evaluate((e) => {
    e.scrollTop = e.scrollHeight;
  });
  await page.locator('.cn-review-row').nth(60).waitFor();

  // 五组中每组一件失去星号保留、一件不再补锁。总数不变。
  await start('n=80', 1366, 768);
  await click('核对变更');
  await click('加入写入清单');
  const before = await locks();
  assert.equal(Object.keys(before).length, 31);
  assert.equal(before[1], true); // 战斗准备
  assert.equal(before[5], undefined); // 未识别
  assert.equal(before[4], true);
  assert.equal(before[8], undefined);
  await template('保留强化武技');
  await search('不存在');
  await click('核对更新');
  assert.match(await page.locator('.cn-counts').innerText(), /12 → 7[\s\S]*19 → 24/);
  assert.equal(await page.locator('.cn-review-row').count(), 5);
  await page.keyboard.press('Escape');
  assert.deepEqual(await locks(), before);
  assert.notEqual((await rules()).enhancedArtMode, 'has');
  await click('核对更新');
  await click('确认更新清单');
  const after = await locks();
  assert.equal(Object.keys(after).length, 31);
  assert.equal(after[4], undefined);
  assert.equal(after[8], false);
  assert.equal((await rules()).enhancedArtMode, 'has');
  await click('恢复上次调整');
  await click('核对更新');
  await click('确认更新清单');
  assert.deepEqual(await locks(), before);

  await start('n=80');
  await template('保留强化武技');
  await search('笑面');
  await click('全部展开');
  await page.locator('.cng-item').filter({ hasText: '#18' }).getByText('移至保留').click();
  await page.getByText(/仅看锁态变化/).click();
  await click('核对变更');
  await click('加入写入清单');
  const partial = { 12: false, 13: false, 15: false, 16: false, 20: true };
  assert.deepEqual(await locks(), partial);
  assert.equal(await page.evaluate(() => window.calls[0].stage.uids.length), 10);
  await search('不存在');
  assert.equal(await button(/重置范围内/).count(), 0);
  assert.deepEqual(await locks(), partial);
  await search('笑面');
  await click(/重置范围内/);
  assert.deepEqual(await locks(), partial);
  await click('撤销调整');
  await page.getByText('防具', { exact: true }).first().click();
  await click('核对变更');
  await click('加入写入清单');
  const mixed = await locks();
  assert.deepEqual(Object.fromEntries(Object.entries(mixed).filter(([k]) => Number(k) <= 50)), partial);
  assert.ok(Object.keys(mixed).some((k) => Number(k) > 50));

  await start('sample=backup');
  await search('#1');
  await click('核对变更');
  await page.getByText(/同组保留件未锁定/).waitFor();
  assert.ok(await button('加入写入清单').isDisabled());
  await click('返回调整');
  await search('');
  await click('仅核对锁定');
  await click('加入写入清单');
  assert.deepEqual(await locks(), { 2: true });
  await click('核对追加');
  await page.getByText(/将允许解锁/).waitFor();
  await click('返回调整');
  assert.deepEqual(await locks(), { 2: true });
  await click('核对追加');
  await click('加入写入清单');
  assert.deepEqual(await locks(), { 1: false, 2: true });
  await click(/查看写入清单/);
  await click(/撤销清理 · 锁定/);
  await click(/确认撤销 2/);
  assert.deepEqual(await locks(), {});

  // 已有解锁失去同组替代品。先核对取消，再清空清单后重算相同范围。
  await start('sample=backup');
  await template('保留强化武技');
  await search('#1');
  await click('核对变更');
  await click('加入写入清单');
  assert.deepEqual(await locks(), { 1: false });
  await click('恢复默认');
  await click('核对更新');
  assert.equal(await page.getByText(/安全跳过/).count(), 0);
  await page.getByText(/同组保留件未锁定/).waitFor();
  await click('返回调整');
  await click('放弃调整');
  await page.getByText('额外保留', { exact: true }).click();
  await page.getByRole('spinbutton').fill('20');
  await page.keyboard.press('Enter');
  await click('核对更新');
  await click('确认更新清单');
  assert.deepEqual(await locks(), {});
  await click('恢复默认');
  await click('核对更新');
  await page.getByText(/安全跳过/).waitFor();
  await page.getByText(/同组保留件未锁定/).waitFor();

  await start('sample=pair');
  await click('恢复默认');
  assert.equal(await button(/撤销调整|恢复上次调整/).count(), 0);
  await click('仅核对锁定');
  await click('加入写入清单');
  assert.equal(await button(/撤销调整|恢复上次调整/).count(), 0);
  await template('保留强化武技');
  await click('全部展开');
  await page.locator('.cng-item').filter({ hasText: '#1' }).getByText('取消锁定').waitFor();
  await click('核对更新');
  await click('确认更新清单');
  assert.deepEqual(await locks(), {});
  await click('恢复上次调整');
  await click('核对更新');
  await click('确认更新清单');
  assert.deepEqual(await locks(), { 1: true });

  await start('sample=old&n=80');
  const old = await templates();
  await template('旧版忽略掉落率');
  await page.getByText(/没有强化武技的武器即使有星号/).waitFor();
  await click('存为模板');
  await page.getByLabel('模板名称').fill('新模板');
  await click('保存模板');
  const saved = await templates();
  await click('撤销调整');
  await page.locator('.cnr-row').filter({ hasText: '星号词条' }).getByText('任意星号').waitFor();
  await click('恢复上次调整');
  assert.deepEqual(saved.slice(0, -1), old);
  for (const field of ['byArt', 'mergeTemperableGraces', 'keepTradeoffs'])
    assert.equal(saved.at(-1).rules[field], false);
  await click('删除此模板');
  await page.keyboard.press('Escape');
  assert.deepEqual(await templates(), saved);
  await click('删除此模板');
  await click('确认删除');
  assert.deepEqual(await templates(), old);
  await click('核对变更');
  await click('加入写入清单');
  assert.equal((await locks())[8], false); // 未忽略的星号不豁免武技门槛
  await page.getByText('额外保留', { exact: true }).click();
  await page.getByRole('spinbutton').pressSequentially('40');
  await click('核对追加');
  await click('确认更新清单');
  assert.equal((await rules()).keepPlus, 40);
  await click('恢复上次调整');
  await click('核对更新');
  await click('确认更新清单');
  assert.equal((await rules()).keepPlus, undefined);
  const beforeLegacy = await locks();
  await click('关闭快速清理');
  await click('打开旧版');
  await page.locator('.quick-cleanup').waitFor();
  assert.ok(await page.getByLabel('有强化武技的武器').isChecked());
  assert.ok(await page.getByLabel('忽略这些星号').isChecked());
  assert.deepEqual(await locks(), beforeLegacy);

  await start('sample=pair&manual');
  await template('保留强化武技');
  await click('核对变更');
  await page.evaluate(() => {
    window.protectedUid = 2;
  });
  await click('加入写入清单');
  assert.deepEqual(await locks(), { 2: false });
  assert.equal(await rules(), null);
  await click('返回调整');
  await click('放弃调整');
  await click('仅核对锁定');
  await click('加入写入清单');
  assert.deepEqual(await locks(), { 1: true, 2: false });

  await start('sample=backup');
  await click('核对变更');
  await page.evaluate(() => {
    window.protectedUid = 1;
  });
  await click('加入写入清单');
  assert.deepEqual(await locks(), {});
  assert.equal(await rules(), null);
  await click('返回调整');
  await page.evaluate(() => {
    window.protectedUid = null;
    Storage.prototype.setItem = () => {
      throw new Error('quota');
    };
  });
  await click('核对变更');
  await click('加入写入清单');
  assert.deepEqual(await locks(), {});
  assert.equal(await rules(), null);
  await start('sample=backup&noUnlock');
  await click('核对锁定');
  await click('加入写入清单');
  assert.deepEqual(await locks(), { 2: true });
  await start('readonly');
  assert.ok(await page.locator('footer button').last().isDisabled());
  await start('n=0');
  assert.ok(await button('核对变更').isDisabled());
  assert.deepEqual(errors, []);
  console.log('新版快速清理浏览器验收通过');
}
if (interactive) console.log(url);
else {
  let browser;
  try {
    browser = await (process.argv.includes('--webkit') ? webkit : chromium).launch();
    await verify(browser);
  } finally {
    await browser?.close();
    await server.close();
  }
}
