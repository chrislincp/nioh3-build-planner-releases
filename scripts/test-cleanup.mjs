// Run with node scripts/test-cleanup.mjs. Uses synthetic inventory and in-memory storage.
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
};
const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
});
try {
  const {
    planCleanup, defaultCleanupRules, bulkUnlockProtection, cleanupReferences,
    loadCleanupTemplates, saveCleanupTemplates, upsertCleanupTemplate, deleteCleanupTemplate,
    normalizeCleanupRules, describeCleanupRules,
  } = await vite.ssrLoadModule('/src/storage/cleanup.ts');
  const { createEmptyDraft, saveBuildLibrary } = await vite.ssrLoadModule('/src/storage/builds.ts');
  const item = (uid, stars = [], extra = {}) => ({
    uid, inv_index: uid, item_id: 18823, kind: 'accessory', name: '八尺琼勾玉',
    grace_name: '稻荷神的恩宠', set_name: null, style_hint: 'samurai', category_id: 39,
    level: 170, plus_value: 10, rarity: 4, locked: false, referenced_by_sets: [],
    star_count: stars.length,
    effects: stars.map(s => typeof s === 'string'
      ? { name: s, is_star: true, raw_value: 50, roll_percent: 50 }
      : { is_star: true, raw_value: 50, roll_percent: 50, ...s }),
    ...extra,
  });
  const plan = (items, rules = {}, ctx = {}) => planCleanup(items, { ...defaultCleanupRules, ...rules }, {
    getStyle: i => i.style_hint, references: new Map(), staged: new Set(), pinned: new Set(), ...ctx,
  });
  const kept = (...args) => plan(...args).flatMap(g => g.rows.filter(r => r.keep).map(r => r.item.uid))
    .sort((a, b) => a - b);

  const { useEquipmentStyle, matchesStyle } = await vite.ssrLoadModule('/src/components/useEquipmentStyle.ts');
  const blade = { kind: 'melee_weapon', name: '蜥蜴丸', category_id: 0 };
  const blades = [
    item(1, [], { ...blade, item_id: 62755 }),
    item(2, [], { ...blade, item_id: 32738, style_hint: 'ninja' }),
  ];
  function CheckStyles() {
    const getStyle = useEquipmentStyle(blades, [{ items: [{ item_id: 88, style: 'ninja' }] }]);
    assert.deepEqual(blades.map(getStyle), ['samurai', 'ninja']);
    assert.deepEqual(kept(blades, {}, { getStyle }), [1, 2]);
    assert.equal(getStyle({ ...blades[0], item_id: 88 }), 'ninja');
    assert.equal(getStyle({ ...blades[0], item_id: 99, style_hint: null }), null);
    const ranged = getStyle({ kind: 'ranged_weapon', item_id: 88, style_hint: 'shared' });
    assert.ok(matchesStyle(ranged, 'samurai') && matchesStyle(ranged, 'ninja'));
    return null;
  }
  renderToStaticMarkup(createElement(CheckStyles));

  // Basic dedup + separate styles/ids/graces (distinct stars kept; identical star keeps highest value only)
  const ten = Array.from({ length: 10 }, (_, i) => item(i + 1, i === 0 ? ['体力'] : i === 1 ? ['精力'] : [],
    i < 5 ? {} : { item_id: 41054, style_hint: 'ninja', category_id: 40 }));
  assert.deepEqual(kept(ten), [1, 2, 6]);

  // Same star affix in same group keeps ONLY the higher-value piece (e.g. 体力 +300 beats 体力 +200)
  const sameStarValues = [
    item(1, [{ name: '体力', raw_value: 200 }], { plus_value: 30 }),
    item(2, [{ name: '体力', raw_value: 300 }], { plus_value: 10 }),
    item(3, [{ name: '精力', raw_value: 120 }], { plus_value: 5 }),
  ];
  assert.deepEqual(kept(sameStarValues), [2, 3]);
  const sameStarPlan = plan(sameStarValues)[0];
  assert.equal(sameStarPlan.rows.find(r => r.item.uid === 1).reason, '同星号有更高数值');

  // Same star affix with equal value keeps only the higher +value piece
  const sameStarEqual = [
    item(1, [{ name: '体力', raw_value: 200 }], { plus_value: 10 }),
    item(2, [{ name: '体力', raw_value: 200 }], { plus_value: 30 }),
  ];
  assert.deepEqual(kept(sameStarEqual), [2]);
  assert.equal(plan(sameStarEqual)[0].rows.find(r => r.item.uid === 1).reason, '同星号重复');

  // Protected item with same star: higher unworn value IS kept as upgrade; lower unworn value is cleared
  assert.deepEqual(kept([
    item(1, [{ name: '体力', raw_value: 200 }], { equipped_samurai_slot: '饰品 1' }),
    item(2, [{ name: '体力', raw_value: 300 }]),
    item(3, [{ name: '体力', raw_value: 150 }]),
  ]), [1, 2]);
  assert.deepEqual(kept([
    item(1, [{ name: '体力', raw_value: 300 }], { equipped_samurai_slot: '饰品 1' }),
    item(2, [{ name: '体力', raw_value: 200 }]),
  ]), [1]);
  const versions = [item(1), item(2, [], { item_id: 41054 })];
  for (const style of ['samurai', 'ninja', null, 'shared']) {
    assert.deepEqual(kept(versions, {}, { getStyle: () => style }), [1, 2]);
  }
  assert.deepEqual(kept([item(1), item(2, [], { style_hint: 'ninja' })]), [1, 2]);
  assert.deepEqual(kept([item(1), item(2, [], { grace_name: '其他恩宠' })]), [1, 2]);
  assert.deepEqual(kept([item(1), item(2, [], { effects: [{ is_fixed: true, prefix: 5 }] })]), [1]);

  // Star vs quality preference
  const mixed = [item(1, ['体力']), item(2, [], { rarity: 5 }), item(3, [], { rarity: 5, plus_value: 15 })];
  assert.deepEqual(kept(mixed), [1, 3]);
  assert.deepEqual(kept(mixed, { preference: 'stars' }), [1]);
  assert.deepEqual(kept(mixed, { preference: 'quality' }), [3]);

  // Specified star whitelist, priority order, limit, and value tie-breaking
  const stars = [item(1, ['体力']), item(2, ['精力']), item(3, ['体力', '精力']), item(4, ['其他'])];
  const filter = { starMode: 'include', stars: ['精力', '体力'] };
  assert.deepEqual(kept(stars, filter), [1, 2, 3]);
  // Whitelist priority order is reflected in group.rows even when limit === 0
  const orderedKeptUids = plan(stars, filter)[0].rows.filter(r => r.keep).map(r => r.item.uid);
  assert.deepEqual(orderedKeptUids, [3, 2, 1]);
  assert.deepEqual(kept(stars, { ...filter, matchAll: true }), [3]);
  assert.deepEqual(kept(stars, { ...filter, limit: 2 }), [2, 3]);
  assert.deepEqual(kept(stars, { ...filter, stars: [] }), [1, 2, 3, 4]);
  assert.deepEqual(kept(stars, { ...filter, stars: ['不存在'] }), [1]);

  // Excluded star blacklist mode (default ignores blacklisted stars; strict rejects whole item)
  const excludeItems = [
    item(1, ['掉落率']),
    item(2, [{ name: '武技伤害', raw_value: 60 }]),
    item(3, [{ name: '武技伤害', raw_value: 50 }, { name: '掉落率', raw_value: 50 }]),
    item(4, [{ name: '体力', raw_value: 200 }, { name: '掉落率', raw_value: 50 }]),
    item(5, []),
  ];
  // Item 3 has same effective star '武技伤害' as item 2 but lower value (50 < 60), so item 2 & item 4 stay.
  assert.deepEqual(kept(excludeItems, { starMode: 'exclude', excludedStars: ['掉落率'] }), [2, 4]);
  assert.deepEqual(kept(excludeItems, { starMode: 'exclude', excludedStars: ['掉落率'], excludeStrict: true }), [2]);
  // Empty blacklist falls back to any-star matching (items 1, 2, 3, 4 all have distinct star sets)
  assert.deepEqual(kept(excludeItems, { starMode: 'exclude', excludedStars: [] }), [1, 2, 3, 4]);
  // When every star item is excluded, group still retains 1 fallback item by quality
  const allExcluded = [item(1, ['掉落率'], { plus_value: 20 }), item(2, ['掉落率'], { plus_value: 10 })];
  const allExcludedPlan = plan(allExcluded, { starMode: 'exclude', excludedStars: ['掉落率'] });
  assert.deepEqual(kept(allExcluded, { starMode: 'exclude', excludedStars: ['掉落率'] }), [1]);
  assert.equal(allExcludedPlan[0].rows.find(r => r.item.uid === 2).reason, '仅含排除星号');

  // Same top-priority star affix prefers higher raw_value over higher +value
  const rollTie = [
    item(1, [{ name: '武技伤害', raw_value: 45 }], { plus_value: 30 }),
    item(2, [{ name: '武技伤害', raw_value: 62 }], { plus_value: 5 }),
  ];
  assert.deepEqual(kept(rollTie, { starMode: 'include', stars: ['武技伤害'], limit: 1 }), [2]);

  // Arbitrary star mode prefers higher roll_percent over higher +value
  const arbitraryRoll = [
    item(1, [{ name: '体力', roll_percent: 30 }], { plus_value: 30 }),
    item(2, [{ name: '精力', roll_percent: 95 }], { plus_value: 5 }),
  ];
  assert.deepEqual(kept(arbitraryRoll, { limit: 1 }), [2]);

  // Protected star item does NOT consume per-group star limit quota
  const protectedQuota = [
    item(1, ['体力'], { equipped_samurai_slot: '饰品 1' }),
    item(2, ['精力'], { plus_value: 20 }),
    item(3, ['武技伤害'], { plus_value: 10 }),
  ];
  assert.deepEqual(kept(protectedQuota, { limit: 1 }), [1, 2]);

  // Default minRarity=4 clears low-rarity junk (including ungraced purple/blue) unless protected/pinned
  assert.equal(defaultCleanupRules.minRarity, 4);
  const lowRarity = [
    item(1, [], { rarity: 3, grace_name: null }),
    item(2, ['体力'], { rarity: 3, grace_name: null }),
    item(3, [], { rarity: 2, grace_name: null, equipped_samurai_slot: '饰品 1' }),
    item(4, [], { rarity: 3, grace_name: null }),
    item(5, [], { rarity: 4, grace_name: null }),
    item(6, [], { rarity: 4, grace_name: null }),
  ];
  assert.deepEqual(kept(lowRarity, {}, { pinned: new Set([4]) }), [3, 4, 5]);
  const lowPlan = plan(lowRarity, {}, { pinned: new Set([4]) });
  const row1 = lowPlan.flatMap(g => g.rows).find(r => r.item.uid === 1);
  assert.equal(row1.keep, false);
  assert.equal(row1.reason, '低于最低保留品质');

  // minRarity=5 clears rarity 4 items and keeps rarity 5
  assert.deepEqual(kept([item(1, ['体力'], { rarity: 4 }), item(2, [], { rarity: 5 })], { minRarity: 5 }), [2]);
  // minRarity=0 allows rarity 3 fallback
  assert.deepEqual(kept([item(1, [], { rarity: 3, grace_name: null })], { minRarity: 0 }), [1]);

  // Bidirectional manual override (excluded) shifts fallback and cannot override protected
  const bidir = [
    item(1, [], { plus_value: 20 }),
    item(2, [], { plus_value: 10 }),
    item(3, [], { equipped_samurai_slot: '饰品 1' }),
  ];
  assert.deepEqual(kept(bidir, {}, { excluded: new Set([1, 3]) }), [3]);
  assert.deepEqual(kept([item(1, [], { plus_value: 20 }), item(2, [], { plus_value: 10 })], {}, {
    excluded: new Set([1]),
  }), [2]);
  assert.deepEqual(kept([item(1)], {}, { excluded: new Set([1]) }), []);

  // Armor (grace vs fixed set), Soul core, Crucible weapon, Scroll
  const armor = { kind: 'armor', name: '传家大铠　胸甲', item_id: 11 };
  const fixed = { ...armor, grace_name: null, set_name: '固定套装' };
  assert.deepEqual(kept([
    item(1, [], armor), item(2, [], armor), item(3, [], { ...armor, item_id: 12, name: '百战武者' }),
    item(4, [], { ...armor, grace_name: '其他恩宠' }), item(5, [], fixed), item(6, ['体力'], fixed),
  ]), [1, 3, 4, 6]);
  const core = { kind: 'soul_core', grace_name: null };
  assert.deepEqual(kept([item(1, [], core), item(2, ['体力'], core), item(3, [], { ...core, item_id: 12 })]), [2, 3]);
  assert.equal(plan([item(1, [], { kind: 'melee_weapon' }), item(2, [], { kind: 'melee_weapon', is_crucible: true })]).length, 2);
  assert.equal(plan([item(1, [], { kind: 'scroll' })]).length, 0);

  // References and protection guards
  const draft = createEmptyDraft();
  draft.samurai.main_weapon = 2;
  draft.soulCores[0] = 3;
  const saved = { ...draft, ninja: { main_weapon: 4 } };
  assert.ok(saveBuildLibrary({ plans: [{ draft, saved }], activeId: draft.id }, 'A'));
  const references = cleanupReferences('A', [{
    action: 'create', name: '暂存', loadout: {
      samurai: [...Array(10).fill(null), { uid: 16 }], ninja: [{ uid: 5 }], soul_cores: [{ uid: 6 }],
    },
  }]);
  assert.deepEqual([...references.keys()], [2, 3, 4, 5, 6]);
  assert.equal(cleanupReferences('B', []).size, 0);
  const guarded = [item(1, ['体力']), ...[2, 3, 4, 5, 6, 7, 8].map(uid => item(uid)),
    item(9, [], { equipped_samurai_slot: '主武器' }), item(10, [], { equipped_onmyo_seat: '阳' }),
    item(11, [], { referenced_by_sets: ['套装'] }), item(12, [], { equipped_ninja_slot: '主武器' }),
    item(13, [], { has_unknown_fields: true }), item(14, [], { grace_name: null }),
    item(15, [], { grace_name: null }), item(16)];
  // Items 14 & 15 are divine ungraced duplicates: 14 is kept as fallback, 15 & 16 are cleared.
  assert.deepEqual(kept(guarded, {}, { references, staged: new Set([7]), pinned: new Set([8]) }),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);

  // Lock history does not govern eligibility. Real references and unknown fields still do.
  const oldLock = item(1, [], { locked: true, is_favourite: true });
  assert.equal(bulkUnlockProtection(oldLock, references), undefined);
  assert.deepEqual(kept([oldLock, item(17, ['体力'])]), [17]);
  for (const uid of [2, 3, 4, 5, 6, 9, 10, 11, 12, 13]) {
    assert.ok(bulkUnlockProtection(guarded.find(i => i.uid === uid), references));
  }
  const unknown = item(18, [], { locked: true, has_unknown_fields: true });
  assert.deepEqual(kept([oldLock, unknown, item(19, ['体力'])]), [18, 19]);

  // Quick cleanup rule templates: create, overwrite, category isolation, persistence, delete & normalize
  assert.deepEqual(loadCleanupTemplates(), []);
  const customRules = normalizeCleanupRules({
    minRarity: 5,
    starMode: 'include',
    stars: ['武技伤害', '精力伤害'],
    limit: 2,
    preference: 'stars',
  });
  assert.equal(describeCleanupRules(customRules), '仅神宝 · 保留 2 条星号 · 每组≤2件 · 星号优先');
  const created1 = upsertCleanupTemplate([], { name: '武士严清', kind: '饰品', rules: customRules });
  const created2 = upsertCleanupTemplate(created1.list, {
    name: '魂核排除',
    kind: '魂核',
    rules: { ...defaultCleanupRules, starMode: 'exclude', excludedStars: ['掉落率'] },
  });
  assert.ok(saveCleanupTemplates(created2.list));
  const reloadedTpls = loadCleanupTemplates();
  assert.equal(reloadedTpls.length, 2);
  assert.equal(reloadedTpls.filter(t => t.kind === '饰品').length, 1);
  assert.equal(reloadedTpls.filter(t => t.kind === '魂核').length, 1);
  // Overwrite existing template preserving id and updating name/rules
  const overwritten = upsertCleanupTemplate(reloadedTpls, {
    id: created1.saved.id,
    name: '武士极简清仓',
    kind: '饰品',
    rules: { ...customRules, limit: 1 },
  });
  assert.equal(overwritten.list.length, 2);
  assert.equal(overwritten.saved.id, created1.saved.id);
  assert.equal(overwritten.saved.name, '武士极简清仓');
  assert.equal(overwritten.saved.rules.limit, 1);
  const afterDel = deleteCleanupTemplate(overwritten.list, created1.saved.id);
  assert.ok(saveCleanupTemplates(afterDel));
  assert.equal(loadCleanupTemplates().length, 1);
  assert.equal(loadCleanupTemplates()[0].name, '魂核排除');

  console.log('Quick cleanup regression checks passed.');
} finally {
  await vite.close();
}
