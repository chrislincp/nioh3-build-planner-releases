// Run from the repo root with node scripts/test-growth.mjs. No save file required.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const catalog = JSON.parse(gunzipSync(readFileSync('crates/nioh3-core/data/catalog_zh_v3110.json.gz')));
const vite = await createServer({
  configFile: false,
  esbuild: { jsx: 'automatic' },
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
});
try {
  const { createEmptyDraft, defaultAttributes, computeCharacterLevel, computeDraftActiveSets } =
    await vite.ssrLoadModule('/src/storage/builds.ts');
  const {
    estimateGrowth,
    loadStats,
    toughnessGrade,
    armorTemperableToughnessBonus,
    armorToughnessLabel,
    TOUGHNESS_PREFIX,
  } = await vite.ssrLoadModule('/src/storage/growth.ts');
  const { GrowthPanel } = await vite.ssrLoadModule('/src/components/GrowthPanel.tsx');
  const { aggregateBuildEffects } = await vite.ssrLoadModule('/src/storage/buildEffects.ts');
  const draft = createEmptyDraft();
  draft.attributes = defaultAttributes([22, 54, 200, 150, 23, 50, 40]);
  assert.equal(computeCharacterLevel(draft.attributes), 504);
  const itemByUid = new Map();
  const equip = (style, ids) => {
    const slots = ['head', 'chest', 'arms', 'legs', 'feet', 'acc_1', 'acc_2'];
    ids.forEach((id, index) => {
      const item = { ...catalog.items[id], uid: id, effects: [] };
      if (index < 5) {
        item.armor_remodel = style === 'samurai' ? [2, 2] : [0, 0];
        item.plus_value = index ? 40 : 42;
      }
      itemByUid.set(id, item);
      draft[style][slots[index]] = id;
    });
  };
  equip('samurai', [28134, 18951, 42784, 5697, 31292, 18823, 4250]);
  equip('ninja', [17223, 34760, 55109, 64249, 47260, 54192, 41054]);
  const effect = (prefix, raw_value) => ({
    prefix, raw_value, name: catalog.effect_templates[prefix].name, formatted_value: String(raw_value),
  });
  itemByUid.get(4250).effects = [effect(39916, 91)];
  for (const uid of [4250, 18823, 18951]) itemByUid.get(uid).grace_name = '稻荷神的恩宠';
  const { sets } = computeDraftActiveSets([...itemByUid.values()], null, catalog.sets, draft.attributes);
  const samurai = { sets, scroll: null };
  const ninja = { sets: [], scroll: null };
  const calc = (overrides = {}) => estimateGrowth({ style: 'samurai', draft, itemByUid, ...samurai, ...overrides });
  const s = calc();
  const n = calc({ style: 'ninja', ...ninja });
  assert.deepEqual([s.weight, s.limit, s.measured, n.weight, n.limit], [401, 573, 5, 54, 281]);
  assert.deepEqual([s.ki, s.onmyo, s.duration, s.power, n.power], [1245, 423, 131.1, 199, 199]);
  const html = renderToStaticMarkup(createElement(GrowthPanel, { draft, itemByUid, samurai, ninja, expanded: true }));
  for (const value of ['69.9%', '19.2%', 'data-grade="B"', 'data-grade="A"', '5 件改造防具']) assert.ok(html.includes(value));
  for (const [mass, expected] of [[19, 'AA'], [20, 'A'], [30, 'A'], [31, 'B'], [70, 'B'], [71, 'C'], [100, 'C'], [101, 'D']]) {
    assert.equal(loadStats(mass, 100, true).agility, expected);
  }
  assert.equal(loadStats(0, 100, false).agility, 'A');
  assert.equal(loadStats(null, 100, false).ratio, null);
  assert.equal(loadStats(701, 1001, false).agility, 'C');
  const scroll = { effects: [effect(17193, 0), effect(32617, 25)], scroll_unlocked: false };
  assert.equal(calc({ scroll }).ki, s.ki);
  scroll.scroll_unlocked = true;
  assert.equal(calc({ scroll }).ki, s.ki + 25);
  assert.equal(calc({ scroll }).canReachAA, true);
  draft.attributes.stamina = 149;
  assert.equal(calc({ scroll }).canReachAA, false);
  draft.attributes.stamina = 200;
  draft.attributes.body++;
  assert.ok(calc().life > s.life);
  draft.attributes.body--;
  itemByUid.set(1, { effects: [{ ...effect(45494, 100), required_magic: 41 }] });
  draft.soulCores.yang_1 = 1;
  assert.equal(calc().life, s.life);
  itemByUid.get(1).effects[0].required_magic = 40;
  assert.equal(calc().life, s.life + 100);
  draft.soulCores = { yin_1: 1 };
  assert.equal(calc().life, s.life);
  const arms = itemByUid.get(42784);
  arms.effects = [effect(32617, 55)];
  arms.stat_reqs = [23];
  assert.equal(calc().ki, s.ki);
  assert.equal(calc().weight, 401);
  arms.plus_value++;
  assert.deepEqual([calc().weight, calc().unverified], [392, 1]);
  arms.armor_remodel = [0, 0];
  assert.equal(calc().unverified, 0);
  arms.effects = [{ ...effect(24275, 19), formatted_value: 'AAA+' }];
  arms.stat_reqs = [];
  const summary = aggregateBuildEffects({
    style: 'samurai', draft, itemByUid, weaponHand: 'main_weapon', scroll: null, activeSets: [],
    codexEffects: [{ prefix: 24275, fmt: '{}' }],
  });
  assert.equal(summary.entries.find(e => e.name === arms.effects[0].name).displayValue, 'AAA+');
  itemByUid.delete(42784);
  assert.equal(calc().weight, null);

  // Toughness grade thresholds (Nioh 3 verified: C <130, B 130..259, A 260..319, AA >=320 + Stamina>=150 + Ultimate Stamina)
  for (const [val, canAA, expected] of [
    [0, false, 'C'],
    [127, true, 'C'],
    [129, true, 'C'],
    [130, false, 'B'],
    [132, true, 'B'],
    [259, true, 'B'],
    [260, false, 'A'],
    [319, true, 'A'],
    [320, false, 'A'],
    [320, true, 'AA'],
  ]) {
    assert.equal(toughnessGrade(val, canAA), expected, `toughnessGrade(${val}, ${canAA})`);
  }

  // Toughness aggregation (base_toughness from unpacked catalog + 60609 affix + AA gate)
  itemByUid.set(42784, { ...catalog.items[42784], uid: 42784, effects: [] });
  const baseT = calc();
  assert.ok(baseT.toughnessBase > 0, 'unpacked armor catalog should supply positive base_toughness');
  assert.equal(baseT.toughness, baseT.toughnessBase);
  assert.equal(armorToughnessLabel(itemByUid.get(42784)), `坚忍 ${catalog.items[42784].base_toughness}`);

  itemByUid.get(42784).effects = [{ ...effect(TOUGHNESS_PREFIX, 120), is_grace: false, is_set_bonus: false }];
  const boostedNoAA = calc({ scroll: { effects: [], scroll_unlocked: true } });
  assert.equal(boostedNoAA.toughnessBonus, 120);
  assert.equal(boostedNoAA.toughness, baseT.toughnessBase + 120);
  if (boostedNoAA.toughness >= 320) {
    assert.equal(boostedNoAA.toughnessGrade, 'A', 'without Ultimate Stamina, >=320 stays A');
    const boostedAA = calc({ scroll: { effects: [effect(17193, 0)], scroll_unlocked: true } });
    assert.equal(boostedAA.toughnessGrade, 'AA', 'with Stamina>=150 + Ultimate Stamina, >=320 reaches AA');
  }

  // Temperable armor toughness bonus (+11 legs, +8 other armor; 0 if already has 60609 or no editable slot)
  const editableSlot = { prefix: 1, raw_value: 10, is_fixed: false, is_grace: false, is_set_bonus: false, is_star: false, meta_b9: 0, meta_b10: 0 };
  const fixedSlot = { prefix: 2, raw_value: 10, is_fixed: true, is_grace: false, is_set_bonus: false, is_star: false, meta_b9: 0x80, meta_b10: 0 };
  assert.equal(armorTemperableToughnessBonus({ kind: 'armor', category: '腿甲', effects: [editableSlot] }), 11);
  assert.equal(armorTemperableToughnessBonus({ kind: 'armor', category: '胸甲', effects: [editableSlot] }), 8);
  assert.equal(armorTemperableToughnessBonus({ kind: 'armor', category: '胸甲', effects: [fixedSlot] }), 0);
  assert.equal(
    armorTemperableToughnessBonus({ kind: 'armor', category: '腿甲', effects: [editableSlot, { ...editableSlot, prefix: TOUGHNESS_PREFIX, raw_value: 11 }] }),
    0,
  );
  console.log('Growth panel, load/toughness thresholds, equipment gates and grade regression passed.');
} finally {
  await vite.close();
}
