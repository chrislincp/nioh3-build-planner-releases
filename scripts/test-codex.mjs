// node scripts/test-codex.mjs — bundled data only, no save or game installation.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  esbuild: { jsx: 'automatic' },
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
});
try {
  const { CodexEffectCard } = await vite.ssrLoadModule('/src/components/CodexEffectCard.tsx');
  const { CodexView } = await vite.ssrLoadModule('/src/components/CodexView.tsx');
  const { EffectInfoProvider } = await vite.ssrLoadModule('/src/components/EffectInfo.tsx');
  const { ItemSummary } = await vite.ssrLoadModule('/src/components/ItemSummary.tsx');
  const { aggregateBuildEffects } = await vite.ssrLoadModule('/src/storage/buildEffects.ts');
  const { effectNumbers, numberSources } = await vite.ssrLoadModule('/src/data/effectNumbers.ts');
  const { curves, grades } = await vite.ssrLoadModule('/src/data/effectGrades.ts');
  const { talismanInfo } = await vite.ssrLoadModule('/src/data/talismans.ts');
  const bundles = ['3020', '3110'].map(version =>
    JSON.parse(gunzipSync(readFileSync(`crates/nioh3-core/data/catalog_zh_v${version}.json.gz`))),
  );
  const catalogs = bundles.map(bundle => bundle.effect_templates);
  const { indexEffectSources, sourceOptions } = await vite.ssrLoadModule('/src/components/effectSources.ts');
  for (const bundle of bundles) {
    const effects = Object.values(bundle.effect_templates).filter(e => e.name && e.name !== '备用');
    const codex = {
      sets: bundle.sets,
      effects,
      effect_sources: {
        3065: { innate: ['刀 · 大和传打刀'] },
        60609: { clan: ['上杉'], scrollPool: ['普通'], core: ['泥入道魂核'] },
        29374: { accessorySkill: ['忍者饰品'], ninjutsu: ['冰滑阵'] },
        50021: { passive: ['共通 · 转心昂扬之法'] },
        51488: { skillExtra: ['忍者 · 专心一彻之型　忍者'] },
        8245: { skillExtra: ['武士 · 琢技吸活之法', '武士 · 琢技重刚之法', '武士 · 琢技重刚之法　改'] },
        49557: { skillExtra: ['忍者 · 忍技锐击之法'] },
        5384: { skillHint: ['坚忍之法'] },
        3162: { ninjutsu: ['召唤千千古'] },
      },
    };
    const index = indexEffectSources(codex);
    assert.equal(index.size, 1181);
    assert.equal(sourceOptions(index, false).find(o => o.value === 'grace').hint, '151');
    assert.ok(!sourceOptions(index, false).some(o => o.value === 'owned'));
    const tough = index.get(60609);
    assert.ok(['clan', 'core', 'scroll', 'set'].every(key => tough.filters.has(key)));
    assert.match(tough.search, /五州二岛的太守 · 2 件/);
    assert.match(tough.search, /泥入道魂核/);
    assert.match(index.get(51247).search, /牛头天王的恩宠 · 7 件/);
    assert.match(index.get(17193).search, /军神的明鉴 · 5 件（神宝候选）/);
    assert.ok(![...index.values()].some(origin => /奇稻田姬的恩宠|开耶姬的恩宠/.test(origin.search)));
    assert.equal(bundle.effect_templates[3065].name, bundle.effect_templates[21906].name);
    assert.ok(index.get(3065).filters.has('innate'));
    assert.ok(index.get(21906).filters.has('unknown') && !index.get(21906).filters.has('innate'));
    assert.ok(index.get(29374).filters.has('ninja') && !index.get(29374).filters.has('temper'));
    assert.ok(index.get(3162).filters.has('unknown'));
    assert.ok(index.get(5384).filters.has('unknown') && index.get(5384).filters.has('clue'));
    for (const prefix of [50021, 49557]) {
      const { filters, rows } = index.get(prefix);
      assert.ok(filters.has('passive') && !filters.has('unknown') && !filters.has('clue'));
      assert.equal(rows[0].section, 'direct');
    }
    assert.match(index.get(51488).summary, /专心一彻之型/);
    assert.match(index.get(8245).summary, /琢技吸活之法 等3项/);
    assert.ok(index.get(51488).search.includes('专心一彻之型 忍者'));
    assert.ok(index.get(51488).search.includes('专心一彻之型忍者'));
    assert.match(index.get(49557).search, /技能附带效果.*忍技锐击之法/);
    assert.match(bundle.effect_templates[60860].desc, /施展心眼/);
    assert.match(bundle.effect_templates[50021].desc, /琢技加速.*忍术加速/);
    const scroll = { kind: 'scroll', category: '绘卷', name: '测试绘卷', effects: [{ prefix: 60609, recognized: true }] };
    const loaded = indexEffectSources(codex, [{ ...scroll, scroll_unlocked: true }]);
    assert.ok(loaded.get(60609).filters.has('owned'));
    assert.match(loaded.get(60609).search, /测试绘卷/);
    const hidden = indexEffectSources(codex, [{ ...scroll, scroll_unlocked: false }]);
    assert.doesNotMatch(hidden.get(60609).search, /测试绘卷/);
    assert.ok(!indexEffectSources(codex, []).get(60609).filters.has('owned'));
    assert.doesNotMatch(tough.search, /测试绘卷/);
    const card = renderToStaticMarkup(createElement(CodexEffectCard, {
      effect: bundle.effect_templates[60609], origin: tough,
    }));
    assert.match(card, /来源.*魂核固有.*套装效果/);
  }
  const render = effect => renderToStaticMarkup(createElement(CodexEffectCard, { effect }));
  const entries = Object.entries(effectNumbers);

  for (const { soul_cores } of bundles) {
    const charms = new Map();
    for (const { yang, yin } of Object.values(soul_cores)) {
      for (const charm of [yang, yin]) {
        const info = talismanInfo(charm);
        assert.ok(info?.desc, charm.name);
        if (charm === yang) assert.ok(info.numbers, charm.name);
        const table = info.numbers?.table;
        if (table) {
          for (const row of table.rows) {
            assert.equal(row.length, table.headers.length);
            assert.ok(row.every(Boolean));
          }
        }
        charms.set(charm.item_id, info);
      }
    }
    const { yang, yin } = soul_cores[15600];
    assert.equal(yin.name, '结界符');
    assert.match(talismanInfo(yin).numbers.summary, /50%.*30 秒.*0\.43/);
    assert.ok(talismanInfo(yang).numbers.table.rows.length);
    assert.equal(talismanInfo({ item_id: -1, name: '结界符' }), undefined);
    const renderCore = soulSlot => renderToStaticMarkup(
      createElement(EffectInfoProvider, null, createElement(ItemSummary, {
        item: { kind: 'soul_core', effects: [], soul_core: { yang, yin } },
        visible: true, variant: 'slot', soulSlot,
      })),
    );
    assert.equal(renderCore().match(/class="effect-link"/g).length, 2);
    assert.match(renderCore('yin_1'), /结界符 ×5/);
    assert.doesNotMatch(renderCore('yang_1'), /结界符/);
    console.log('Soul core talismans', charms.size, 'with numbers', [...charms.values()].filter(t => t.numbers).length);
  }
  for (const prefix of [33189, 47504, 51138]) {
    assert.deepEqual(effectNumbers[prefix].table.rows[grades.indexOf('A')], ['A', '+0.16']);
  }

  for (const [key, curve] of Object.entries(curves)) {
    assert.equal(curve.rows.length, grades.length, key);
    assert.equal(new Set(curve.columns).size, curve.columns.length, key);
    for (const row of curve.rows) {
      assert.equal(row.length, curve.columns.length, key);
      assert.ok(row.every(Number.isFinite), key);
    }
  }
  for (const [prefix, data] of entries) {
    const original = catalogs[0][prefix];
    assert.ok(original && original.name && original.name !== '备用', prefix);
    assert.equal(catalogs[1][prefix]?.name, original.name, prefix);
    assert.ok(numberSources[data.source] && /\d/.test(data.summary), prefix);
    if (data.table) {
      for (const row of data.table.rows) {
        assert.equal(row.length, data.table.headers.length, prefix);
        assert.ok(row.every(Boolean), prefix);
      }
    }
    const html = render(original);
    assert.doesNotMatch(html, /NaN|undefined|<dialog|<table/);
    assert.ok(html.includes(data.summary), prefix);
    assert.equal(html.includes('aria-haspopup="dialog"'), !!(data.grade || data.table), prefix);
  }

  const hell = catalogs[1][6319];
  const html = render(hell);
  assert.ok(html.includes(hell.desc) && html.indexOf(hell.desc) < html.indexOf('40%'));
  assert.match(html, /40%.*30%/);
  assert.equal(entries.filter(([, e]) => e.source === 'paths').length, 9);
  assert.match(render(catalogs[1][33333]), /层数效果/);
  for (const prefix of [21164, 59536]) {
    assert.match(render(catalogs[1][prefix]), /评级对照/);
    assert.deepEqual(effectNumbers[prefix].table.rows.map(row => row[0]), grades);
  }
  assert.deepEqual(effectNumbers[33333].table.rows[8], ['9', '+42%', '5 秒']);
  assert.deepEqual(effectNumbers[58061].table.rows[8], ['9', '+42%', '+70.4%']);
  assert.equal(effectNumbers[35100].table.rows.length, 3);
  for (const [prefix, last] of [[2008, 6], [43535, 6], [32011, 9]]) {
    assert.deepEqual(effectNumbers[prefix].table.rows.map(row => row[0]), ['1', String(last)]);
  }
  assert.deepEqual(effectNumbers[17193].table.rows[0].slice(1), ['×0.20', '×0.16']);
  assert.match(effectNumbers[27768].summary, /必定触发.*18%.*10 秒/);
  assert.match(effectNumbers[63689].summary, /1\.5 秒.*0\.5%.*15 秒/);
  assert.match(effectNumbers[53059].summary, /累积量均降为 0/);
  assert.match(effectNumbers[58688].summary, /当前使用的武器.*切换到地狱武器后失效/);
  // 追击和近身刺击增加灵力没有已确认的换算值，不能套用昂神的倍率。
  assert.doesNotMatch(render(catalogs[1][48156]), /effect-supplement/);
  assert.match(effectNumbers[34761].summary, /12%.*10 秒/);
  assert.equal(effectNumbers[39367].grade.rows[grades.indexOf('A')][11], 18.3);
  assert.equal(effectNumbers[39367].grade.rows[grades.indexOf('AAA+')][12], 29);
  assert.equal(effectNumbers[41344].grade.columns.at(-1), '100');
  assert.equal(effectNumbers[34053].grade.columns.at(-1), '1000');
  assert.match(render(catalogs[1][54073]), /施加对象待核对/);
  assert.equal(catalogs[1][15144].name, catalogs[1][29958].name);
  assert.notEqual(effectNumbers[15144].summary, effectNumbers[29958].summary);
  assert.doesNotMatch(render({ ...hell, prefix: 0 }), /effect-supplement|aria-haspopup/);

  const scroll = (effects, visible = true) => renderToStaticMarkup(
    createElement(EffectInfoProvider, { effects: [hell, catalogs[1][17048]] },
      createElement(ItemSummary, { variant: 'picker', visible, item: { kind: 'scroll', effects } })),
  );
  const path = { ...hell, recognized: true, slot: 1, formatted_value: '' };
  assert.match(scroll([path]), /effect-link.*通往地狱道的指引/);
  assert.match(scroll([{ ...path, ...catalogs[1][17048] }]), /effect-link.*上段武技精力/);
  assert.doesNotMatch(scroll([{ ...path, recognized: false }]), /effect-link/);
  assert.doesNotMatch(scroll([{ ...path, prefix: 0 }]), /effect-link/);
  const masked = scroll([path, { ...path, ...catalogs[1][17048], slot: 2, is_fixed: true }], false);
  assert.match(masked, /？？？.*effect-link.*上段武技精力/);
  assert.doesNotMatch(masked, /通往地狱道/);

  const sources = [15144, 29958].map(prefix => ({ ...path, ...catalogs[1][prefix], raw_value: 1 }));
  const summary = aggregateBuildEffects({
    style: 'samurai', weaponHand: 'main_weapon', draft: { samurai: {}, soulCores: {} },
    itemByUid: new Map(), scroll: { scroll_unlocked: true, effects: sources }, activeSets: [], codexEffects: sources,
  });
  assert.equal(summary.entries.length, 1);
  assert.deepEqual(summary.entries[0].sources.map(s => s.prefix), [15144, 29958]);

  // The aggregate must not turn hidden parameters back into counts or add up grade ordinals.
  const effects = [
    [27768, 50, ''], [27768, 180, ''], [9082, 1, 'D'], [21160, 100, '100'], [21164, 99, ''],
  ].map(([prefix, raw_value, formatted_value]) => ({ ...catalogs[1][prefix], raw_value, formatted_value }));
  const { entries: active } = aggregateBuildEffects({
    style: 'samurai', weaponHand: 'main_weapon', draft: { samurai: {}, soulCores: {} },
    itemByUid: new Map(), scroll: { scroll_unlocked: true, effects }, activeSets: [], codexEffects: effects,
  });
  const displayed = prefix => active.find(entry => entry.sources[0].prefix === prefix).displayValue;
  assert.equal(displayed(27768), '已生效');
  assert.equal(displayed(9082), 'D');
  assert.equal(displayed(21160), '100');
  assert.equal(displayed(21164), '已生效');

  // CodexView SSR checks: Sets owned filter & count sort controls when items present, hidden offline
  const sampleCodex = {
    sets: [
      { set_id: 1, name: '稻荷神的恩宠', is_grace: true, bonuses: [{ pieces: 2, tier_flags: 0, prefix: 1, name: '体力', raw_value: 100, formatted: '+100' }] },
      { set_id: 2, name: '素盏鸣尊的恩宠', is_grace: true, bonuses: [{ pieces: 6, tier_flags: 0, prefix: 33333, name: '多才多艺', raw_value: 1, formatted: '' }] },
    ],
    effects: Array.from({ length: 120 }, (_, idx) => ({
      prefix: 1000 + idx,
      name: `测试词条${idx}`,
      desc: `词条说明${idx}`,
    })),
    enhanced_martial_arts: [],
  };
  const sampleItems = [
    { uid: 1, kind: 'armor', grace_name: '素盏鸣尊的恩宠', set_name: null, effects: [] },
    { uid: 2, kind: 'melee_weapon', grace_name: '素盏鸣尊的恩宠', set_name: null, effects: [] },
  ];
  const codexWithItemsHtml = renderToStaticMarkup(
    createElement(EffectInfoProvider, { effects: sampleCodex.effects, sets: sampleCodex.sets },
      createElement(CodexView, {
        codex: sampleCodex,
        items: sampleItems,
        onFilterInWarehouse: () => {},
        onGoWorkbench: () => {},
      })),
  );
  assert.ok(codexWithItemsHtml.includes('仅看已持有'), 'CodexView sets tab should show owned filter when items exist');
  assert.ok(codexWithItemsHtml.includes('默认顺序'), 'CodexView sets tab should show sort select when items exist');
  assert.ok(codexWithItemsHtml.includes('库存 2 件'), 'CodexView sets tab should render owned count button');

  const codexOfflineHtml = renderToStaticMarkup(
    createElement(EffectInfoProvider, { effects: sampleCodex.effects, sets: sampleCodex.sets },
      createElement(CodexView, {
        codex: sampleCodex,
        onGoWorkbench: () => {},
      })),
  );
  assert.ok(!codexOfflineHtml.includes('仅看已持有'), 'CodexView sets tab should hide owned filter when offline');

  console.log('Effect supplements', entries.length, 'tables', entries.filter(([, e]) => e.table).length,
    'selectable grades', entries.filter(([, e]) => e.grade).length, 'curves', Object.keys(curves).length);
} finally {
  await vite.close();
}
