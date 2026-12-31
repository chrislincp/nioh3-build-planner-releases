import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright-core';
import { createServer } from 'vite';

// 复用求解回归库存，经过真实工坊的打开、关闭与本地保存路径。
export async function verifySolverUi(classicItems, sets, star) {
  const items = classicItems.map(item => ({
    ...item, category_id: item.kind === 'accessory' ? 39 : item.category_id,
    name: item.category + item.uid,
    enhanced_martial_art_name: item.uid === 1 ? '居合' : null,
    effects: item.uid === 5 ? [star('武技伤害')] : item.effects,
    star_count: item.uid === 5 ? 1 : item.star_count,
  }));
  const payload = {
    save_scope: 'solver-test', save_path: 'synthetic', backups: [],
    codex: {
      sets, effects: [], consumables: [],
      enhanced_martial_arts: ['居合', '踢击'].map(name => ({
        name, style: 'samurai', weapon_category: '刀', weapon_label: '刀',
      })),
    },
    compatibility: { verified: true, mode: 'verified', disabled: {}, planner_warnings: {} },
    snapshot: {
      items, capabilities: {}, native_sets: [], source_label: '合成库存', stats: { total_items: items.length },
      character: { level: 500, max_reachable_level: 500, attributes: [185,30,200,30,30,30,30], initial_attributes: Array(7).fill(5) },
    },
  };
  const server = await createServer({
    configFile: false, cacheDir: 'node_modules/.vite-solver-test', esbuild: { jsx: 'automatic' },
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
    optimizeDeps: { include: ['react', 'react-dom/client', '@chrislincp/air-ui', 'lucide-react'] },
    plugins: [{
      name: 'solver-test', enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/src/App.tsx')) return code.replace('if (startupStartedRef.current) return;', `
          if (window.testSave) {
            window.clearInventory = () => setPayload(prev => ({ ...prev, snapshot: { ...prev.snapshot, items: [] } }));
            setPayload(window.testSave);
            setPage('builds');
            return;
          }
          if (startupStartedRef.current) return;`);
        if (id.endsWith('/src/api.ts')) return code.replace('async function buildTemperLimits() {',
          'async function buildTemperLimits() { if (window.failPool) throw Error("模拟读取失败");');
        if (id.endsWith('/src/storage/buildSolver.ts')) return code.replace('export function solveBuild(',
          'export function solveBuild(...args) { window.solves++; return run(...args); } function run(');
      },
    }],
  });
  try {
    await server.listen();
    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
        page.setDefaultTimeout(6000);
        await page.addInitScript(save => { window.testSave = save; window.solves = 0; window.failPool = true; }, payload);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(server.resolvedUrls.local[0]);
        const dialog = page.locator('.build-solver');
        const button = name => dialog.getByRole('button', { name, exact: typeof name === 'string' });
        const open = () => page.getByText('智能配装', { exact: true }).click();
        const count = () => page.evaluate(() => window.solves);
        await open();
        await button(/试试库存最多/).click();
        const second = dialog.getByRole('tab', { name: /方案 2/ });
        await second.click();
        assert.ok(await dialog.getByText(/部分加工池未读取/).isVisible());
        await page.evaluate(() => { window.failPool = false; });
        const before = await count();
        assert.equal(before, 1);
        await button('添加目标').click();
        await button('移除该目标').last().click();
        await page.waitForTimeout(220);
        assert.equal(await second.getAttribute('aria-selected'), 'true');
        assert.equal(await count(), before);
        assert.equal(await dialog.getByRole('tab', { name: /星号优先/ }).count(), 0);
        await button('存为新方案').click();
        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('nioh3_build_plans_v2:solver-test')).plans[0].draft);
        assert.equal(saved.samurai.main_weapon, 2);
        await open();
        await second.click();
        assert.equal(await dialog.getByText(/部分加工池未读取/).count(), 0);
        await button('关闭').click();
        const closedCount = await count();
        await open();
        await second.waitFor();
        await page.waitForTimeout(220);
        assert.equal(await count(), closedCount);
        assert.equal(await second.getAttribute('aria-selected'), 'true');
        // 记录计算时三个操作按钮的同一帧状态，避免浏览器进程往返错过短暂的等待提示。
        await dialog.locator('.bs-results:visible').evaluate(results => {
          const observer = new MutationObserver(() => {
            if (results.getAttribute('aria-busy') !== 'true') return;
            const buttons = results.closest('dialog').querySelectorAll('.bs-foot-right button');
            window.disabledActions = [...buttons].filter(b => b.disabled).map(b => b.textContent);
            observer.disconnect();
          });
          observer.observe(results, { attributes: true, attributeFilter: ['aria-busy'] });
        });
        await dialog.getByRole('combobox', { name: '主武器类型' }).click();
        await page.getByRole('option', { name: /^枪/ }).click();
        await page.waitForFunction(() => window.disabledActions);
        assert.deepEqual(await page.evaluate(() => window.disabledActions), ['对比换装', '更新当前方案', '存为新方案']);
        const ready = dialog.locator('.bs-results[aria-busy=false]');
        await ready.waitFor();
        assert.ok(await button('存为新方案').isEnabled());
        assert.equal(await count(), closedCount + 1);
        await dialog.getByRole('combobox', { name: '偏好星号词条' }).click();
        await page.getByRole('option', { name: /^武技伤害/ }).click();
        await dialog.locator('h2').first().click();
        const stars = dialog.getByRole('tab', { name: /星号优先/ });
        await stars.click();
        assert.equal(await count(), closedCount + 3);
        await button('关闭').click();
        await open();
        await stars.waitFor();
        await page.waitForTimeout(220);
        assert.equal(await count(), closedCount + 3);
        await page.evaluate(() => window.clearInventory());
        await dialog.getByText('本次未搜到满足全部条件的配装').waitFor();
        assert.ok(await button('存为新方案').isDisabled());
        assert.equal(await second.count(), 0);
        await verifyArtFilters(page, dialog, open);
        await verifyPlanning(page, dialog, open, button);
        assert.deepEqual(errors, []);
        console.log(engine.name(), 'solver dialog passed');
      } finally {
        await browser.close();
      }
    }
  } finally {
    await server.close();
  }
}

async function verifyArtFilters(page, dialog, open) {
  const keys = ['nioh3_solver_templates_v1', 'nioh3_stat_cap_templates_v1'];
  const original = await page.evaluate(keys => keys.map((key, index) => {
    const targets = index ? [{ name: '武技伤害' }] : [{ setName: '稻荷神的恩宠', targetPieces: 7 }];
    const template = (name, mainWeaponEnhancedArtMode, mainWeaponEnhancedArts, mainWeaponCategory) => ({
      id: name, name, config: { targets, mainWeaponEnhancedArtMode, mainWeaponEnhancedArts, mainWeaponCategory },
    });
    const list = JSON.stringify([
      template('旧指定', 'has', ['踢击', '居合']), template('旧无', 'none', ['失效名称'], '刀'),
      template('旧任意', 'has', [], '枪'), template('旧默认'), template('旧名称', 'any', ['居合']),
    ]);
    localStorage.setItem(key, list);
    return list;
  }), keys);
  await page.reload();
  await open();
  const summary = dialog.locator('summary:visible').filter({ hasText: '进阶筛选' });
  const art = dialog.getByRole('combobox', { name: '主武器强化武技' });
  const choose = async name => {
    await art.click();
    await page.getByRole('option', { name: new RegExp('^' + name) }).first().click();
    await dialog.locator('h2').first().click();
  };
  for (const [index, key] of keys.entries()) {
    if (index) await dialog.getByText('极限属性配装', { exact: true }).click();
    const templates = dialog.locator('.bs-template-list:visible');
    await templates.locator('summary').click();
    const notice = dialog.locator('.bs-art-notice');
    for (const [name, expected, removed] of [
      ['旧指定', '强化武技 · 踢击、居合'], ['旧无', '强化武技、', '无强化武技'],
      ['旧任意', '强化武技、', '任意强化武技'], ['旧默认', '强化武技、'], ['旧名称', '强化武技 · 居合'],
    ]) {
      await templates.getByText(name, { exact: true }).click();
      assert.ok((await summary.locator('.bs-more-summary').textContent()).startsWith(expected));
      if (removed) assert.ok((await notice.innerText()).includes(`「${removed}」已调整为「不限」`));
      else assert.equal(await notice.count(), 0);
      if (!index && name !== '旧默认') {
        // 「旧无」现在允许带居合的刀，「旧任意」仍限枪，但库存里只有一把不带武技的枪。
        await dialog.locator('.bs-results[aria-busy=false] .bs-slot-name').first().waitFor();
        assert.equal(await dialog.locator('.bs-slot-name:visible').first().textContent(), name === '旧任意' ? '枪2' : '刀1', name);
      }
    }
    await summary.click();
    assert.equal(await art.count(), 1);
    await art.click();
    assert.equal(await page.getByRole('option', { name: /无强化武技|任意强化武技/ }).count(), 0);
    await page.getByRole('option', { name: '不限', exact: true }).click();
    await dialog.locator('h2').first().click();
    await choose('踢击');
    await choose('居合');
    assert.match(await summary.innerText(), /强化武技 · 踢击、居合/);
    await choose('不限');
    assert.doesNotMatch(await summary.innerText(), /居合|踢击/);
    await choose('居合');
    await choose('居合');
    assert.match(await summary.innerText(), /强化武技、/);
    await choose('居合');
    await dialog.getByRole('combobox', { name: '主武器类型' }).click();
    await page.getByRole('option', { name: /^枪/ }).click();
    assert.doesNotMatch(await summary.innerText(), /居合/);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), key), original[index]);
  }
  // 不保存原模板，重开页面再次套用也不重复提示。两种模式的模板可同名、同 ID。
  await page.reload();
  await open();
  for (const index of keys.keys()) {
    if (index) await dialog.getByText('极限属性配装', { exact: true }).click();
    const templates = dialog.locator('.bs-template-list:visible');
    await templates.locator('summary').click();
    for (const name of ['旧无', '旧任意']) {
      await templates.getByText(name, { exact: true }).click();
      assert.equal(await dialog.locator('.bs-art-notice').count(), 0);
      assert.match(await summary.innerText(), /强化武技、/);
    }
  }
}

async function verifyPlanning(page, dialog, open, button) {
  const original = await page.evaluate(() => {
    const set = { targets: [{ setName: '稻荷神的恩宠', targetPieces: 7 }] };
    const templates = [
      { id: 'default', name: '缺省条件', config: set },
      { id: 'fixed', name: '固定加点', config: { ...set, statMode: 'fit_current', allowGraceTemper: false, scrollTemper: false } },
      { id: 'ready', name: '旧版即穿', config: { ...set, immediate: true, statMode: 'any' } },
      { id: 'missing', name: '免洗无解', config: { ...set, immediate: true, mainWeaponEnhancedArts: ['踢击'] } },
    ];
    localStorage.setItem('nioh3_solver_templates_v1', JSON.stringify(templates));
    localStorage.setItem('nioh3_stat_cap_templates_v1', JSON.stringify([
      { id: 'fixed', name: '固定加点', config: { targets: [{ name: '武技伤害' }], statMode: 'fit_current' } },
    ]));
    return JSON.stringify(templates);
  });
  await page.reload();
  await open();
  const templates = dialog.locator('.bs-template-list:visible');
  const advanced = dialog.locator('summary:visible').filter({ hasText: '进阶筛选' });
  const check = name => dialog.getByRole('checkbox', { name, exact: true });
  const keep = check('保留当前加点');
  const grace = check('允许洗常规恩宠');
  const find = button('查找免洗方案');
  const back = button('返回加工规划');
  const ready = dialog.locator('.bs-results[aria-busy=false]:visible');
  const load = async name => {
    await templates.getByText(name, { exact: true }).click();
    await ready.waitFor();
  };
  assert.equal(await dialog.getByText('配装方式', { exact: true }).count(), 0);
  assert.equal(await dialog.getByText('属性门槛', { exact: true }).count(), 0);
  await find.click();
  assert.equal(await page.evaluate(() => window.solves), 0);
  await back.click();
  await templates.locator('summary').click();
  await load('缺省条件');
  assert.ok(await find.isVisible());
  assert.ok(await grace.isChecked());
  assert.match(await advanced.innerText(), /自动加点/);
  await advanced.click();
  assert.equal(await keep.isChecked(), false);
  await keep.click();
  await ready.waitFor();
  assert.match(await advanced.innerText(), /保留当前加点/);
  await load('旧版即穿');
  assert.ok(await back.isVisible());
  assert.equal(await keep.count(), 0);
  assert.equal(await grace.count(), 0);
  await back.click();
  await ready.waitFor();
  assert.equal(await keep.isChecked(), false);
  await load('免洗无解');
  assert.ok(await button('存为新方案').isDisabled());
  assert.ok(await back.isVisible());
  await back.click();
  await ready.waitFor();
  assert.ok(await grace.isVisible());
  await load('固定加点');
  assert.ok(await keep.isChecked());
  assert.equal(await grace.isChecked(), false);
  await find.click();
  await ready.waitFor();
  assert.ok(await back.isVisible());
  assert.equal(await page.evaluate(() => localStorage.getItem('nioh3_solver_templates_v1')), original);
  await button('存为模板').click();
  await dialog.locator('.bs-save-tpl-box:visible input[type=text]').fill('免洗另存');
  await button('保存模板').click();
  await page.reload();
  await open();
  await templates.locator('summary').click();
  await load('免洗另存');
  await back.click();
  await ready.waitFor();
  await advanced.click();
  assert.ok(await keep.isChecked());
  assert.equal(await grace.isChecked(), false);
  await dialog.locator('summary:visible').filter({ hasText: '角色加成与加工细项' }).click();
  assert.equal(await check('允许洗绘卷（刚之深奥、坚忍度）').isChecked(), false);
  await dialog.getByRole('tab', { name: '极限属性配装' }).click();
  await templates.locator('summary').click();
  await templates.getByText('固定加点', { exact: true }).click();
  await advanced.click();
  const fit = check('仅选当前加点达标的装备');
  assert.ok(await fit.isChecked());
  await fit.click();
  assert.doesNotMatch(await advanced.innerText(), /当前加点达标/);
}
