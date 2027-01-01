// Run with node scripts/test-cleanup.mjs. Uses synthetic inventory and in-memory storage.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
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
  esbuild: { jsx: 'automatic' },
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
try {
  const {
    planCleanup, cleanupTargets, canMergeCleanupGrace, defaultCleanupRules, bulkUnlockProtection, cleanupReferences,
    loadCleanupTemplates, saveCleanupTemplates, upsertCleanupTemplate, deleteCleanupTemplate,
    normalizeCleanupRules, describeCleanupRules,
  } = await vite.ssrLoadModule('/src/storage/cleanup.ts');
  const { templateFilters, defaultWarehouseFilters, describeFilters, warehouseMatcher } =
    await vite.ssrLoadModule('/src/components/warehouseFilters.ts');
  {
    const scroll = { kind: 'scroll', name: '百境百怪绘卷·战界', category: '绘卷', item_id: 0xd523,
      rarity: 4, plus_value: 0, effects: [], scroll_unlocked: false };
    const items = [0, null, 4294967295, 4294967295, 429496729].map((scroll_seed, slot_index) =>
      ({ ...scroll, slot_index, scroll_seed, scroll_unlocked: slot_index === 3 }));
    const find = (nameSearch, patch) => {
      const filters = { ...defaultWarehouseFilters, ...patch, search: { ...defaultWarehouseFilters.search, nameSearch } };
      return items.filter(warehouseMatcher(filters, () => null, it => it.scroll_unlocked)).map(it => it.slot_index);
    };
    assert.deepEqual(find('0'), [0]);
    assert.deepEqual(find('429496729'), [4]);
    assert.deepEqual(find('  战界 4294967295  '), [2, 3]);
    assert.deepEqual(find('4294967295', { scrollUnlockFilter: 'unlocked' }), [3]);
    assert.deepEqual(find('4294967296'), []);
    assert.deepEqual(find('战界 0xD523'), [0, 1, 2, 3, 4]);
  }
  {
    const scroll = { kind: 'scroll', affix_slot_count: 6, scroll_unlocked: true, rarity: 4, plus_value: 0, effects: [] };
    const owned = { ...scroll, affix_slot_count: 7, scroll_painted: true, rarity: 5 };
    const potential = { ...scroll, scroll_unlocked: false, scroll_remaining_attempts: 0, scroll_seventh_affix_round: 5 };
    const pending = { ...scroll, scroll_unlocked: false, affix_slot_count: 5, scroll_seventh_affix_round: 4 };
    const items = [owned, potential, pending, scroll, { ...scroll, scroll_painted: true }, { ...scroll, affix_slot_count: 5 }];
    const match = (filters) => items.filter(warehouseMatcher(filters, () => 'shared', it => it.scroll_unlocked));
    const filters = (scrollSevenFilter, patch) => ({ ...defaultWarehouseFilters, scrollSevenFilter, ...patch });
    assert.equal(defaultWarehouseFilters.scrollSevenFilter, 'all');
    assert.deepEqual(match(defaultWarehouseFilters), items);
    assert.deepEqual(match(filters('both')), [owned, potential, pending]);
    assert.deepEqual(match(filters('both', { scrollUnlockFilter: 'unrevealed' })), [potential, pending]);
    assert.deepEqual(match(filters('both', { scrollUnlockFilter: 'unlocked' })), [owned]);
    assert.deepEqual(match(filters('both', { minRarity: 5 })), [owned]);
    for (const mode of [undefined, 'all', 'both', 'owned', 'potential', 'unlock']) {
      const saved = JSON.parse(JSON.stringify({ filters: filters(mode) }));
      const restored = templateFilters(saved, {});
      const enabled = mode !== undefined && mode !== 'all';
      assert.equal(restored.scrollSevenFilter, enabled ? 'both' : 'all');
      assert.deepEqual(match(restored), enabled ? [owned, potential, pending] : items);
      assert.equal(describeFilters(restored).includes('仅看7词条绘卷'), enabled);
      assert.equal(saved.filters.scrollSevenFilter, mode);
    }
  }
  const templateSearch = patch => templateFilters({ filters: { search: {
    nameSearch: '', selectedEffects: ['体力', '精力'], selectedGraces: [], ...patch,
  } } }, {}).search;
  assert.equal(templateSearch({}).effectStarOnly, true);
  assert.equal(templateSearch({}).matchAnyEffect, true);
  assert.equal(templateSearch({ effectNormalOnly: true }).effectStarOnly, false);
  assert.equal(templateSearch({ effectStarOnly: false }).effectStarOnly, false);
  assert.equal(templateSearch({ matchAnyEffect: false }).matchAnyEffect, false);
  for (const mode of [undefined, 'any', 'normal_only', 'star_only']) {
    const { search } = templateFilters({
      grace_or_set_any: [], must_effects: [{ query: '体力', star_mode: mode }],
    }, { graceOptions: [], effectOptions: [] });
    assert.equal(search.effectStarOnly, !mode || mode === 'star_only');
    assert.equal(search.effectNormalOnly, mode === 'normal_only');
  }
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
  {
    const equipment = [
      item(1, [], { equipped_samurai_slot: '饰品 1', locked: true }),
      item(2, [], { equipped_ninja_slot: '饰品 2', style_hint: 'ninja' }),
      item(3, [], { kind: 'ranged_weapon', name: '弓', style_hint: 'shared', equipped_samurai_slot: '远程武器', equipped_ninja_slot: '远程武器' }),
      item(4, [], { referenced_by_sets: ['方案一'] }),
      item(5, [], { locked: true }),
    ];
    const ids = filters => equipment.filter(warehouseMatcher(filters, it => it.style_hint, () => true)).map(it => it.uid);
    const worn = { ...defaultWarehouseFilters, wornOnly: true };
    assert.deepEqual(ids(worn), [1, 2, 3]);
    assert.deepEqual(ids({ ...worn, lockFilter: 'locked' }), [1]);
    assert.deepEqual(ids({ ...worn, styleFilter: 'ninja' }), [2, 3]);
    assert.deepEqual(ids({ ...worn, search: { ...worn.search, nameSearch: '勾玉' } }), [1, 2]);
    assert.deepEqual(ids({ ...worn, categoryFilter: 'ranged_weapon' }), [3]);
    const saved = JSON.parse(JSON.stringify({ scope: 'equipment', filters: worn }));
    const restored = templateFilters(saved, {});
    assert.deepEqual(ids(restored), [1, 2, 3]);
    assert.ok(describeFilters(restored).includes('仅看穿戴中'));
    delete saved.filters.wornOnly;
    const legacy = templateFilters(saved, {});
    assert.equal(legacy.wornOnly, false);
    assert.deepEqual(ids(legacy), [1, 2, 3, 4, 5]);
    assert.ok(!describeFilters(legacy).includes('仅看穿戴中'));
  }
  const plan = (items, rules = {}, ctx = {}) => planCleanup(items, { ...defaultCleanupRules, ...rules }, {
    getStyle: i => i.style_hint, references: new Map(), staged: new Set(), pinned: new Set(), ...ctx,
  });
  const kept = (...args) => plan(...args).flatMap(g => g.rows.filter(r => r.keep).map(r => r.item.uid))
    .sort((a, b) => a - b);

  {
    const {cleanupRuleChanges} = await vite.ssrLoadModule('/src/storage/cleanup.ts');
    const inventory = [item(1), item(2, [], {plus_value:1})];
    const before = plan(inventory);
    const after = plan(inventory, {keepPlus:1});
    assert.deepEqual(cleanupRuleChanges(before, after).added.map(r => r.item.uid), [2]);
    assert.deepEqual(cleanupRuleChanges(after, before).dropped.map(r => r.item.uid), [2]);
    assert.deepEqual(cleanupRuleChanges(before, before), {added:[], dropped:[]});
    const {undoChanges} = await vite.ssrLoadModule('/src/storage/stagedChanges.ts');
    const locks = {1:{locked:true}, 2:{locked:false,replacement:{uid:1}},
      3:{locked:false,replacement:{uid:1}}, 4:{locked:false,replacement:{uid:5}}};
    const current = {locks, transfers:{1:'to_storehouse'}, edits:[{action:'create',index:7},{action:'rename',index:4}], deletions:[7]};
    const undo = undoChanges(current,[{kind:'lock',id:1}]);
    assert.deepEqual(undo.linked, [{kind:'unlock',id:2},{kind:'unlock',id:3}]);
    assert.deepEqual(undo.next.locks, {4:locks[4]});
    assert.deepEqual(undo.next.transfers, current.transfers);
    assert.deepEqual(undoChanges(current,[{kind:'unlock',id:2}]).next.locks,{1:locks[1],3:locks[3],4:locks[4]});
    const restore = undoChanges(current,[{kind:'delete',id:7}]);
    assert.deepEqual(restore.linked, [{kind:'edit',id:7}]);
    assert.deepEqual(restore.next.edits,[current.edits[1]]);
    assert.deepEqual(restore.next.deletions,[]);
    assert.equal(current.edits.length,2);
    assert.deepEqual(Object.keys(current.locks), ['1','2','3','4']);
  }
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

  // The new defaults apply to a fresh category only. Opening the dialog must not migrate saved rules.
  const { QuickCleanupDialog } = await vite.ssrLoadModule('/src/components/QuickCleanupDialog.tsx');
  const checkboxes = (startKind, scope = 'fresh') => {
    const html = renderToStaticMarkup(createElement(QuickCleanupDialog, {
      scope, startKind, items: [], nativeSets: [], nativeEdits: [], pendingTotal: 0,
      staged: new Set(), stagedUnlocks: new Set(), writable: true, bulkEnabled: true,
    }));
    return ['合并可洗恩宠', '不同强化武技分别留样'].map(label => {
      const row = html.split('</label>').find(part => part.includes(label));
      const input = row?.match(/<input([^>]*type="checkbox"[^>]*)>/);
      return input ? input[1].includes('checked=') : null;
    });
  };
  assert.deepEqual(checkboxes('武器'), [true, true]);
  assert.deepEqual(checkboxes('防具'), [true, null]);
  assert.deepEqual(checkboxes('饰品'), [null, null]);
  assert.deepEqual(checkboxes('魂核'), [null, null]);
  const oldKey = 'nioh3_cleanup_v1:existing:武器';
  for (const [rules, expected] of [
    [{ stars: [] }, [true, true]],
    [{ mergeTemperableGraces: false }, [false, true]],
    [{ byArt: false }, [true, false]],
    [{ mergeTemperableGraces: false, byArt: false }, [false, false]],
    [{ mergeTemperableGraces: false, byArt: true }, [false, true]],
    [{ mergeTemperableGraces: true, byArt: false }, [true, false]],
  ]) {
    storage.set(oldKey, JSON.stringify(rules));
    assert.deepEqual(checkboxes('武器', 'existing'), expected);
    assert.equal(storage.get(oldKey), JSON.stringify(rules));
  }
  storage.set('nioh3_cleanup_v1:existing:防具', '{}');
  assert.deepEqual(checkboxes('防具', 'existing'), [true, null]);
  storage.set('nioh3_cleanup_v1:existing:防具', '{"mergeTemperableGraces":false}');
  assert.deepEqual(checkboxes('防具', 'existing'), [false, null]);
  assert.deepEqual(checkboxes('武器'), [true, true]);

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

  // Only an active positive target can disable single, group and extra highest-rarity fallbacks.
  const noFallback = { starMode: 'include', stars: ['体力'], skipFallback: true };
  const misses = [item(1), item(2, ['精力']), item(3, [], { item_id: 12 })];
  assert.deepEqual(kept(misses, { ...noFallback, skipFallback: false }), [1, 3]);
  assert.deepEqual(kept(misses, noFallback), []);
  assert.deepEqual(plan(misses, noFallback).flatMap(g => g.rows.map(r => r.reason)),
    ['未命中保留条件', '未命中指定星号', '未命中保留条件']);
  assert.deepEqual(kept(mixed, noFallback), [1]);
  assert.deepEqual(kept(mixed, { ...noFallback, preference: 'quality' }), []);
  for (const rules of [
    { starMode: 'any', stars: ['体力'], enhancedArtMode: 'any', enhancedArts: ['外割斩'] },
    { starMode: 'include', stars: [] },
    { starMode: 'exclude', excludedStars: ['精力'] },
    { enhancedArtMode: 'include', enhancedArts: [] },
  ]) {
    const settings = { ...rules, skipFallback: true };
    assert.deepEqual(kept([item(1), item(2), misses[2]], settings), [1, 3]);
    assert.doesNotMatch(describeCleanupRules({ ...defaultCleanupRules, ...settings }), /只留指定星号/);
  }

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

  {
    const { reconcileCleanup, cleanupStillValid, outdatedCleanupKinds, rulesKey } = await vite.ssrLoadModule('/src/storage/cleanupStage.ts');
    const next = { nextDialog: true };
    const ignore = { starMode: 'exclude', excludedStars: ['掉落率', '体力'] };
    const fallback = normalizeCleanupRules({ ...ignore, keepOneIfAllExcluded: true });
    const strict = normalizeCleanupRules({ ...ignore, excludeStrict: true });
    const required = normalizeCleanupRules({ starMode: 'include', stars: ['体力', '武技伤害'],
      requireSelectedStars: true, combination: 'both', skipFallback: true });
    const unmatched = item(1, ['掉落率'], { rarity: 5, locked: true });
    const matched = item(2, ['体力']);
    assert.deepEqual(kept([unmatched], required, next), []);
    assert.deepEqual(kept([unmatched, matched], { ...required, preference: 'quality' }, next), [2]);
    assert.deepEqual(kept([unmatched, matched], { ...required, preference: 'quality' }), []);
    assert.deepEqual(kept([unmatched, matched], { ...required, keepPlus: 10 }, next), [1, 2]);
    assert.deepEqual(kept([unmatched], required, { ...next, pinned: new Set([1]) }), [1]);
    assert.deepEqual(kept([unmatched], required, { ...next, references: new Map([[1, '备料']]) }), [1]);
    assert.deepEqual(kept([unmatched], { ...required, stars: [] }, next), [1]);
    assert.deepEqual(kept([item(1, ['体力'], blade), item(2, [], { ...blade, enhanced_martial_art_name: '残月' })],
      { ...required, enhancedArtMode: 'has' }, next), []);
    const targets = [matched, item(3, ['武技伤害'], { rarity: 5 }), item(4, ['武技伤害'])];
    assert.deepEqual(kept(targets, { ...required, preference: 'quality' }, next), [2, 3]);
    assert.deepEqual(kept(targets, { ...required, preference: 'quality' }), [3]);
    const blades = ['残月', '流影斩'].map((art, i) => item(i + 1, ['体力'], {
      ...blade, enhanced_martial_art_name: art, plus_value: i ? 25 : 40, locked: true,
    }));
    for (const enhancedArtMode of ['any', 'has', 'include']) {
      const rule = { ...required, enhancedArtMode, enhancedArts: ['残月', '流影斩'], byArt: false };
      assert.deepEqual(kept(blades, rule, next), [1]);
      assert.deepEqual(kept(blades, { ...rule, byArt: true }, next), [1, 2]);
      assert.deepEqual(kept(blades, rule), enhancedArtMode === 'any' ? [1] : [1, 2]);
      const request = { ...next, kind: '武器', rules: rule, excluded: new Set(), stage: { uids: [1, 2], mode: 'all' } };
      const run = pinned => reconcileCleanup(blades, {}, {}, { getStyle: i => i.style_hint, references: new Map() },
        { ...request, pinned: new Set(pinned) });
      assert.equal(run([]).next[2].locked, false);
      assert.deepEqual(run([2]).next, {});
    }
    // 追加保留只做并集。覆盖保底、整件排除、旧名额、星号去重和多件同时追加。
    const sample = [...targets, unmatched];
    for (const rule of [required, strict, fallback, { ...required, limit: 1 }, { ...required, preference: 'quality' }]) {
      const auto = kept(sample, rule, next);
      for (let mask = 0; mask < 16; mask++) {
        const pinned = new Set(sample.filter((_, i) => mask & (1 << i)).map(i => i.uid));
        assert.deepEqual(kept(sample, rule, { ...next, pinned }), [...new Set([...auto, ...pinned])].sort());
      }
    }
    const oldEither = normalizeCleanupRules({ ...required, combination: 'either', enhancedArtMode: 'has' });
    assert.deepEqual(kept([item(1, ['体力'], blade), item(2, [], { ...blade, enhanced_martial_art_name: '残月' })],
      oldEither, next), [1, 2]);
    const mixed = [item(1, ['掉落率', '武技伤害'], { rarity: 5, locked: true }), item(2)];
    assert.deepEqual(kept(mixed, fallback, next), [2]);
    assert.deepEqual(kept(mixed, fallback), [1]); // 原版按只忽略词条处理
    assert.deepEqual(kept(mixed, ignore, next), [1]); // 旧模板不迁移
    assert.deepEqual(kept(mixed, { ...fallback, excludedStars: [] }, next), [1]);
    assert.deepEqual(kept(mixed, fallback, { ...next, pinned: new Set([1]) }), [1, 2]);
    assert.deepEqual(kept(allExcluded, fallback, { ...next, excluded: new Set([1]) }), [2]);
    assert.deepEqual(kept(allExcluded, fallback, { ...next, staged: new Set([1]) }), [1, 2]);
    for (const rule of [fallback, strict]) {
      assert.deepEqual(kept(allExcluded, rule, { ...next, references: new Map([[2, '备料']]) }), [2]);
      assert.deepEqual(kept(allExcluded, { ...rule, keepPlus: 20 }, next), [1]);
      assert.deepEqual(kept([item(1, ['掉落率'], { has_unknown_fields: true })], rule, next), [1]);
      assert.deepEqual(kept([item(1, ['掉落率'], blade)], { ...rule, enhancedArtMode: 'has' }, next), []);
    }
    // 穷举三件同组物品的品质、排除命中、无星及武技门槛。独立按预期优先级选一件。
    const cases = [
      [3, '掉落率'], [4, '掉落率'], [5, '体力'], [4], [5], [5, '掉落率', true], [5, undefined, true],
    ];
    for (const a of cases) for (const b of cases) for (const c of cases) {
      const group = [a, b, c].map(([rarity, star, noArt], i) =>
        item(i + 1, star ? [star] : [], { ...blade, rarity, plus_value: i, enhanced_martial_art_name: noArt ? null : '残月' }));
      const eligible = group.filter(i => i.rarity >= 4 && i.enhanced_martial_art_name)
        .sort((x, y) => y.rarity - x.rarity || y.plus_value - x.plus_value);
      const clean = eligible.find(i => !i.star_count);
      for (const rule of [fallback, strict, required]) {
        const pick = rule === required ? eligible.find(i => i.effects[0]?.name === '体力')
          : clean ?? (rule === fallback ? eligible[0] : null);
        assert.deepEqual(kept(group, { ...rule, enhancedArtMode: 'has' }, next), pick ? [pick.uid] : []);
      }
    }
    const ctx = { getStyle: i => i.style_hint, references: new Map() };
    const request = { ...next, kind: '饰品', pinned: new Set(), excluded: new Set(), rules: fallback };
    const stage = (uids, mode = 'all') => reconcileCleanup(mixed, {}, {}, ctx, { ...request, stage: { uids, mode } });
    assert.deepEqual(stage([1]).next, {}); // 保留件在范围外且未锁，不能解锁另一件
    assert.deepEqual(Object.keys(stage([1, 2], 'lock').next), ['2']);
    const result = stage([1, 2]);
    assert.equal(result.next[1].replacement.uid, 2);
    assert.equal(result.next[2].locked, true);
    const key = rulesKey('excluded', '饰品');
    storage.set(key, result.batch.rules);
    const valid = () => cleanupStillValid('excluded', mixed, result.next, {}, ctx);
    assert.ok(valid());
    assert.ok(outdatedCleanupKinds('excluded', mixed, result.next, {}, ctx).has('饰品'));
    assert.equal(outdatedCleanupKinds('excluded', mixed, result.next, {}, { ...ctx, ...next }).size, 0);
    const original = reconcileCleanup(mixed, {}, {}, ctx, {
      ...request, nextDialog: false, stage: { uids: [1, 2], mode: 'all' },
    });
    assert.deepEqual(original.next, {});
    ctx.references.set(1, '备料');
    assert.ok(!valid());
    ctx.references.clear();
    storage.set(key, JSON.stringify(strict));
    assert.ok(!valid());
    storage.delete(key);
  }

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

  // Require the exact blacksmith catalog, including effect ID, prefix and localized name.
  const { temperableGraces } = await vite.ssrLoadModule('/src/data/temperableGraces.ts');
  const planner = readFileSync('crates/nioh3-core/src/equipment_planner.rs', 'utf8');
  const poolSize = Number(planner.match(/BLACKSMITH_GRACE_POOL_LEN: usize = (\d+)/)[1]);
  const catalog = planner.match(/pub const GRACE_CATALOG[^=]+= \[([\s\S]+?)\];/)[1];
  const ids = [...catalog.matchAll(/g\((0x[\dA-F]+), (0x[\dA-F]+)\)/gi)]
    .map(([, effect, prefix]) => [Number(effect), Number(prefix)]);
  assert.equal(poolSize, 32);
  assert.equal(ids.length, 36);
  for (const version of ['3020','3110']) {
    const { effect_templates } = JSON.parse(gunzipSync(readFileSync(`crates/nioh3-core/data/catalog_zh_v${version}.json.gz`)));
    const expected = ids.slice(0,poolSize).map(([effect,prefix]) => [effect,[prefix,effect_templates[prefix].name]]);
    assert.deepEqual([...temperableGraces], expected);
  }
  const grace = effect_id => {
    const [prefix,name] = temperableGraces.get(effect_id);
    return { effect_id, prefix, name, is_grace:true, recognized:true, is_fixed:false, is_set_bonus:false, is_star:false };
  };
  const inari = grace(0x4FA3), tsukuyomi = grace(0xBABD);
  const mergeGraces = { mergeTemperableGraces: true };
  const weaponDefaults = { ...mergeGraces, byArt: true };
  const rolledBlade = (uid, attack, stamina, extra = {}) => {
    const slot = uid === 1 ? inari : tsukuyomi;
    const weapon = item(uid, [
      { name: '武技伤害', raw_value: attack },
      ...(stamina == null ? [] : [{ name: '武技精力伤害', raw_value: stamina }]),
    ], { ...blade, rarity: 5, enhanced_martial_art_name: '外割斩', grace_name: slot.name, ...extra });
    weapon.effects.push(slot);
    return weapon;
  };
  const low = rolledBlade(1, 50);
  const high = rolledBlade(2, 70);
  // 清理前后改规则应一致。原武器同星号同值，+45 残月与 +44 流影斩按武技分留。
  {
    const { reconcileCleanup, cleanupStillValid, rulesKey } = await vite.ssrLoadModule('/src/storage/cleanupStage.ts');
    const ctx = { getStyle: i => i.style_hint, references: new Map() };
    const swords = [
      rolledBlade(1, 15, null, { locked: true, plus_value: 44, enhanced_martial_art_name: '流影斩' }),
      rolledBlade(2, 15, null, { plus_value: 45, enhanced_martial_art_name: '残月' }),
      rolledBlade(3, 10, null, { locked: true, enhanced_martial_art_name: '残月' }),
      rolledBlade(4, 12, null, { enhanced_martial_art_name: '其他武技' }),
      item(5),
    ];
    const make = byArt => ({
      kind: '武器', rules: { ...defaultCleanupRules, ...mergeGraces, byArt }, pinned: new Set(), excluded: new Set(),
    });
    const all = { uids: [1,2,3,4], mode: 'all' };
    const run = (locks, byArt, stage, transfers = {}, patch = {}) =>
      reconcileCleanup(swords, locks, transfers, ctx, { ...make(byArt), stage, ...patch });
    const valid = (locks, context = ctx, inv = swords) => cleanupStillValid('batch', inv, locks, {}, context);
    const flags = locks => Object.fromEntries(Object.entries(locks).map(([id, op]) => [id, op.locked]));
    const key = rulesKey('batch', '武器');
    const other = { 5: { locked: true, workshop: '备料' } };
    const off = run(other, false, all);
    assert.deepEqual(flags(off.next), {1: false, 2: true, 3: false, 5: true});
    assert.equal(off.next[1].replacement.uid, 2);
    assert.equal(valid(off.next), false);
    storage.set(key, JSON.stringify(make(false).rules));
    assert.ok(valid(off.next));
    const on = run(off.next, true);
    assert.deepEqual(flags(on.next), {2: true, 3: false, 4: true, 5: true});
    assert.deepEqual(on, run(other, true, all));
    assert.deepEqual(run(on.next, false), off);
    assert.equal(on.next[5], other[5]);
    assert.equal(valid(on.next), false);
    storage.set(key, '{}');
    assert.ok(valid(on.next));
    assert.equal(valid(off.next), false);
    storage.set(key, JSON.stringify(make(true).rules));
    assert.ok(valid(on.next));
    assert.equal(valid(on.next, { ...ctx, references: new Map([[3, '备料']]) }), false);
    assert.equal(valid(on.next, ctx, swords.map(i => i.uid === 2 ? {...i, inv_index: 999} : i)), false);
    assert.equal(valid({...on.next, 3: {...on.next[3], cleanupBatch: undefined}}), false);
    assert.equal(valid({...on.next, 3: {...on.next[3], replacement: undefined}}), false);
    storage.set(key, '{');
    assert.equal(valid(on.next), false);
    storage.delete(key);
    // 限定范围、仅锁定、手动解锁、手动锁定、已转仓、跨分类均不能被扩大或覆盖。
    assert.equal(run({}, false, {uids:[1],mode:'all'}).unlock, 0);
    const partial = run({}, false, {uids:[1,2],mode:'all'});
    assert.deepEqual(flags(run(partial.next, true).next), {2:true});
    const only = run({}, true, {...all,mode:'lock'});
    assert.equal(run(only.next, false).unlock, 0);
    assert.equal(run({}, false, {uids:[5],mode:'all'}), null);
    const manual = {1:{locked:false}, 4:{locked:true, workshop:'配装'}};
    const isolated = run(manual, false, all, {3:'to_storehouse'});
    assert.equal(isolated.next[1], manual[1]);
    assert.equal(isolated.next[4], manual[4]);
    assert.ok(!isolated.next[3]);
    const moved = run(off.next, true, undefined, {1:'to_backpack'});
    assert.ok(!moved.next[1]);
    // 清理后转仓，再从星 A 改为星 B。未锁的转仓品不能顶替已锁的神宝保底。
    const mixed = [
      item(1, ['星A'], { ...blade, rarity: 5 }),
      item(2, ['星B'], { ...blade, rarity: 4 }),
      item(3, [], { ...blade, rarity: 5, locked: true }),
    ];
    const target = star => ({
      ...make(false), rules: { ...make(false).rules, starMode: 'include', stars: [star], preference: 'both' },
    });
    const original = reconcileCleanup(mixed, {}, {}, ctx, { ...target('星A'), stage: {uids:[1,2,3],mode:'all'} });
    assert.deepEqual(flags(original.next), {1:true, 3:false});
    const transfers = {1:'to_storehouse'};
    const recalc = locks => reconcileCleanup(mixed, locks, transfers, ctx, target('星B'));
    const revised = recalc(original.next);
    assert.deepEqual(flags(revised.next), {2:true});
    assert.deepEqual(recalc(revised.next), revised);
    storage.set(key, JSON.stringify(target('星B').rules));
    assert.ok(cleanupStillValid('batch', mixed, revised.next, transfers, ctx));
    storage.delete(key);
    // 同星号的高数值未锁转仓品同样不能消耗留样名额，已经锁定的则可以。
    const duplicate = [rolledBlade(1, 60), rolledBlade(2, 50, null, { locked: true })];
    const transferOnly = () => reconcileCleanup(duplicate, {}, transfers, ctx, {
      ...make(false), stage: { uids: [1, 2], mode: 'all' },
    });
    assert.deepEqual(flags(transferOnly().next), {});
    duplicate[0].locked = true;
    assert.deepEqual(flags(transferOnly().next), {2:false});
    const without = {...off.next};
    delete without[3];
    const changed = run(without, true);
    assert.ok(!changed.next[3] && !run(changed.next, false).next[3]);
    const pinned = run(off.next, false, undefined, {}, {pinned:new Set([1])});
    assert.ok(!pinned.next[1]);
    assert.equal(run(pinned.next, false).next[1].locked, false);
    const old = {1:{locked:false, cleanup:true}, 2:{locked:true, cleanup:true}};
    assert.equal(valid(old), false);
    assert.deepEqual(flags(run(old, true).next), {2:true});
    // 两件原来都锁定。开启分留之后无需任何改动，弹窗内撤回仍应恢复原范围。
    const bothLocked = swords.slice(0,2).map(i => ({...i,locked:true}));
    const redo = (locks, byArt, patch) => reconcileCleanup(bothLocked, locks, {}, ctx, {...make(byArt), ...patch});
    const first = redo({}, false, {stage:{uids:[1,2],mode:'all'}});
    const empty = redo(first.next, true);
    assert.deepEqual(empty.next, {});
    assert.deepEqual(redo(empty.next, false, {emptyBatch:empty.batch}), first);
    const {outdatedCleanupKinds} = await vite.ssrLoadModule('/src/storage/cleanupStage.ts');
    const accessory = reconcileCleanup(swords, on.next, {}, ctx, {
      ...make(false), kind:'饰品', rules:defaultCleanupRules, pinned:new Set([5]), stage:{uids:[5],mode:'lock'},
    });
    assert.deepEqual([...outdatedCleanupKinds('batch', swords, accessory.next, {}, ctx)], []);
    const conflicts = {...ctx, references:new Map([[3,'本地方案']])};
    assert.deepEqual([...outdatedCleanupKinds('batch', swords, accessory.next, {}, conflicts)], ['武器']);
    const fixed = reconcileCleanup(swords, accessory.next, {}, conflicts, make(true));
    assert.ok(!fixed.next[3] && valid(fixed.next, conflicts));
    assert.equal(fixed.next[5], accessory.next[5]);
    // 先前跳过的跨范围解锁不能因后来仅点锁定而发生。
    const skipped = run({}, true, {uids:[3,4],mode:'all'});
    assert.ok(!skipped.next[3] && skipped.next[4].locked);
    assert.equal(run(skipped.next, true, {uids:[2],mode:'lock'}).unlock, 0);
  }
  assert.deepEqual(kept([low, high], weaponDefaults), [2]);
  assert.deepEqual(kept([low, { ...high, enhanced_martial_art_name: '其他武技' }], weaponDefaults), [1, 2]);
  assert.deepEqual(kept([low, { ...high, rarity: 4 }], weaponDefaults), [1]);
  assert.deepEqual(kept([low, high], weaponDefaults, { references: new Map([[1, '本地方案']]) }), [1, 2]);
  assert.deepEqual(kept([rolledBlade(1, 50, 80), rolledBlade(2, 70, 60)], weaponDefaults), [1, 2]);
  assert.deepEqual(kept([rolledBlade(1, 50, 60), rolledBlade(2, 70, 60)], weaponDefaults), [2]);
  const gracePair = kind => [
    item(1, [], { kind, is_crucible: false, effects: [inari] }),
    item(2, [], { kind, is_crucible: false, grace_name: '月读的恩宠', rarity: 5,
      effects: [tsukuyomi] }),
  ];
  for (const kind of ['melee_weapon', 'ranged_weapon', 'armor']) {
    const pair = gracePair(kind);
    assert.deepEqual(kept(pair), [1, 2]);
    assert.deepEqual(kept(pair, mergeGraces), [2]);
    assert.deepEqual(kept(pair, { ...mergeGraces, ...noFallback }), []);
  }
  const [regular, otherGrace] = gracePair('melee_weapon');
  // 分留时标题只标强化武技，地狱武技仍按件显示。合组后不可借用第一件的武技。
  {
    const renderList = (items, startKind = '武器', byArt = true) => {
      storage.set('nioh3_cleanup_v1:art-labels:' + startKind, JSON.stringify({byArt}));
      return renderToStaticMarkup(createElement(QuickCleanupDialog, {
        scope: 'art-labels', startKind, items, nativeSets: [], nativeEdits: [], pendingTotal: 0,
        locks: {}, transfers: {}, writable: true, bulkEnabled: true,
      }));
    };
    const labels = (html, cls) => [...html.matchAll(new RegExp('class="' + cls + '"[^>]*>(.*?)</button>', 'gs'))]
      .map(([, body]) => body.replace(/<[^>]+>/g, ''));
    const blades = ['流影斩', '残月', null].flatMap((art, index) => [0, 1].map(j =>
      item(index * 2 + j + 1, [], {...blade, is_crucible:true, crucible_martial_art_name:'外割斩',
        enhanced_martial_art_name:art, plus_value:45-j, slot_index:j, location:'storehouse'})));
    const split = renderList(blades);
    const titles = labels(split, 'qc-group-title');
    const summaries = labels(split, 'qc-summary');
    assert.equal(titles.length, 3);
    for (const mark of ['强化·流影斩','强化·残月','无强化武技']) {
      assert.equal(titles.filter(t => t.includes(mark)).length, 1);
      assert.ok(summaries.some(t => t.includes(mark) && t.includes('地狱·外割斩') && t.includes('无星号词条')));
    }
    assert.ok(titles.every(t => !t.includes('外割斩')));
    const mixed = renderList(blades, '武器', false);
    assert.equal(labels(mixed, 'qc-group-title').length, 1);
    assert.ok(!labels(mixed, 'qc-group-title')[0].includes('强化'));
    assert.ok(labels(mixed, 'qc-summary').some(t => t.includes('强化·残月')));
    const accessories = renderList([item(1),item(2)], '饰品');
    assert.ok(!accessories.includes('qc-weapon-arts') && !accessories.includes('无强化武技'));
  }
  const actionLabels = (items, options = {}) => {
    const html = renderToStaticMarkup(createElement(QuickCleanupDialog, {
      scope: 'actions', startKind: '武器', items, nativeSets: [], nativeEdits: [], pendingTotal: 0,
      staged: new Set(), stagedUnlocks: new Set(), writable: true, bulkEnabled: true, ...options,
    }));
    const footer = html.match(/<footer[^>]*>([\s\S]*?)<\/footer>/)[1];
    return [...footer.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)]
      .map(([, label]) => label.replace(/<[^>]+>/g, '').trim());
  };
  const toClear = { ...regular, locked: true, location: 'backpack' };
  const toKeep = { ...otherGrace, location: 'storehouse' };
  assert.deepEqual(actionLabels([toClear, toKeep], { pendingTotal: 3 }),
    ['仅锁定保留项 (1)', '暂存本次清理（锁 1 · 解锁 1）', '写入存档 (3)']);
  assert.deepEqual(actionLabels([toClear, toKeep], { bulkEnabled: false }), ['暂存锁定 (1)']);
  assert.deepEqual(actionLabels([toClear, { ...toKeep, locked: true }]), ['暂存解锁 (1)']);
  assert.deepEqual(actionLabels([toClear, { ...toKeep, has_unknown_fields: true }]), []);
  assert.deepEqual(actionLabels([toClear], { pendingTotal: 1 }), ['写入存档 (1)']);

  assert.deepEqual(kept([low, { ...high, enhanced_martial_art_name: null }], weaponDefaults), [1, 2]);
  for (const [effect_id] of ids.slice(0,poolSize)) {
    const slot = grace(effect_id);
    assert.ok(canMergeCleanupGrace({...regular,grace_name:slot.name,effects:[slot]}));
  }
  for (const patch of [
    { grace_name:'新版本恩宠' }, { has_unknown_fields:true }, { set_name:'固定套装' }, { rarity:6 },
    { effects:[] }, { effects:[tsukuyomi,inari] },
    ...[{effect_id:0xFFFF}, {prefix:0}, {recognized:false}, {is_fixed:true}, {is_set_bonus:true},
      {is_star:true}, {is_grace:false}, {name:'待核对'}].map(change => ({effects:[{...tsukuyomi,...change}]})),
  ]) {
    const suspect = { ...otherGrace, ...patch };
    assert.equal(canMergeCleanupGrace(suspect),false);
    assert.deepEqual(kept([regular,suspect],mergeGraces),[1,2],JSON.stringify(patch));
  }
  for (const difference of [
    { kind: 'ranged_weapon' }, { category_id: 99 }, { style_hint: 'ninja' },
    { item_id: 12 }, { is_crucible: true }, { grace_name: null, effects: [] },
  ]) {
    assert.deepEqual(kept([regular, { ...otherGrace, ...difference }], mergeGraces), [1, 2]);
  }
  const restricted = ['牛头天王的恩宠', '爱宕权现的恩宠', '藏王权现的恩宠', '地藏菩萨的恩宠'];
  assert.deepEqual(kept([regular, ...restricted.map((grace_name, i) => item(i + 2, [], {
    ...blade, is_crucible: false, grace_name,
    effects:[{...inari, name:grace_name, effect_id:ids[poolSize+i][0], prefix:ids[poolSize+i][1]}],
  }))], mergeGraces), [1, 2, 3, 4, 5]);
  assert.deepEqual(kept([
    item(1, [], armor), item(2, [], fixed),
    item(3, [], { ...fixed, set_name: '另一套装' }), item(4, [], { ...armor, grace_name: null }),
  ], mergeGraces), [1, 2, 3, 4]);
  assert.deepEqual(kept(gracePair('accessory'), mergeGraces), [1, 2]);
  assert.deepEqual(kept([item(1, [], core), item(2, [], core)], mergeGraces), [1]);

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
  assert.deepEqual(kept(guarded, { ...noFallback, stars: ['精力'] },
    { references, staged: new Set([7]), pinned: new Set([8]) }),
    [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.deepEqual(kept([item(1, [], { plus_value: 20 }), ...misses.slice(1)],
    { ...noFallback, keepPlus: 20, keepBases: ['12'] }), [1, 3]);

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
  const legacyRules = { selectedOnly: true, stars: ['体力'] };
  storage.set('nioh3_cleanup_templates_v1', JSON.stringify([
    { id: 'old', kind: '武器', name: '旧模板', rules: legacyRules },
    { id: 'armor', kind: '防具', name: '旧防具', rules: {} },
    { id: 'off', kind: '武器', name: '明确关闭', rules: { mergeTemperableGraces: false, byArt: false } },
  ]));
  const [legacy, armorRules, disabled] = loadCleanupTemplates().map(t => t.rules);
  assert.equal(legacy.byArt, true);
  assert.equal(legacy.combination, 'either');
  assert.equal(legacy.mergeTemperableGraces, true);
  assert.equal(legacy.skipFallback, false);
  assert.equal(armorRules.byArt, false);
  assert.equal(armorRules.mergeTemperableGraces, true);
  assert.equal(disabled.byArt, false);
  assert.deepEqual(kept([regular, otherGrace], disabled), [1, 2]);
  for (const rules of [defaultCleanupRules, disabled, normalizeCleanupRules({ mergeTemperableGraces: 1, skipFallback: 'true' })]) {
    assert.equal(rules.mergeTemperableGraces, false);
    assert.equal(rules.skipFallback, false);
  }
  assert.equal(describeCleanupRules(legacy), '神器+ · 保留 1 条星号 · 按武技分组 · 合并可洗恩宠');
  assert.deepEqual(kept([regular, otherGrace], legacy), [2]);
  const strictRules = normalizeCleanupRules({ ...legacy, ...mergeGraces, skipFallback: true });
  assert.equal(describeCleanupRules(strictRules), '神器+ · 保留 1 条星号 · 按武技分组 · 合并可洗恩宠 · 只留指定星号');
  assert.ok(saveCleanupTemplates([{ id: 'new', kind: '武器', name: '新模板', rules: strictRules }]));
  assert.deepEqual(loadCleanupTemplates()[0].rules, strictRules);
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

  // C1: even a much higher plus value cannot outrank an actual hit.
  const arts = { ...blade, enhanced_martial_art_name:'外割斩' };
  const withArt = item(81,['武技精力伤害'],arts);
  const onlyArt = item(82,[],{...arts,plus_value:55});
  const onlyStar = item(83,['武技精力伤害'],blade);
  const artFilter = {starMode:'include',stars:['武技精力伤害'],enhancedArtMode:'has',combination:'filter',limit:1};
  // 新规则、缺字段的旧规则均取并集，显式选择的先筛武技和同时满足保持不变。
  const { initialRules } = await vite.ssrLoadModule('/src/storage/cleanup.ts');
  const { readRules, rulesKey } = await vite.ssrLoadModule('/src/storage/cleanupStage.ts');
  const key = rulesKey('combined', '武器');
  assert.equal(initialRules('武器').combination, 'either');
  assert.equal(readRules('combined', '武器').combination, 'either');
  for (const enhancedArtMode of ['has', 'include']) {
    for (const combination of [undefined, 'either', 'filter', 'both']) {
      const saved = { ...artFilter, enhancedArtMode, enhancedArts: ['外割斩'], combination, limit: 0 };
      storage.set(key, JSON.stringify(saved));
      const rule = readRules('combined', '武器');
      assert.equal(rule.combination, combination ?? 'either');
      assert.equal(cleanupTargets(rule).canSkipFallback, combination === 'filter');
      const expected = combination === 'both' || combination === 'filter' ? [81] : [81, 82, 83];
      assert.deepEqual(kept([withArt, onlyArt, onlyStar, item(84, [], blade)], rule), expected);
      assert.deepEqual(kept([onlyArt, onlyStar], rule),
        combination === 'both' ? [] : combination === 'filter' ? [82] : [82, 83]);
    }
  }
  // 武技先筛选，独有星号不能让没有强化武技的普通候选绕过筛选。
  const unique = item(87, ['独有星号'], blade);
  const otherStar = item(88, ['体力'], arts);
  for (const enhancedArtMode of ['has', 'include']) {
    const rule = { ...weaponDefaults, enhancedArtMode, enhancedArts: ['外割斩'], starMode: 'any' };
    assert.deepEqual(kept([unique, withArt, onlyArt, otherStar], rule), [81, 82, 88]);
    assert.deepEqual(kept([unique], rule, { references: new Map([[87, '本地方案']]) }), [87]);
  }
  assert.deepEqual(kept([onlyArt, onlyStar], artFilter), [82]);
  assert.deepEqual(kept([onlyArt, onlyStar], { ...artFilter, skipFallback: true }), []);
  const mixedStars = item(89, ['体力', '掉落率']);
  const ignore = { starMode: 'exclude', excludedStars: ['掉落率'] };
  assert.deepEqual(kept([mixedStars], ignore), [89]);
  assert.deepEqual(kept([mixedStars], { ...ignore, excludeStrict: true }), []);
  // The checkbox, summary and preview must agree after switching star filters.
  for (const enhancedArtMode of ['any','has','include']) {
    const changed = { ...defaultCleanupRules, ...artFilter, skipFallback: true, starMode:'any',
      enhancedArtMode, enhancedArts:['外割斩'] };
    const cleared = normalizeCleanupRules(changed);
    assert.equal(cleared.skipFallback, false);
    assert.equal(cleanupTargets({...cleared,starMode:'include'}).skipFallback,false);
    assert.equal(cleanupTargets({...changed,enhancedArtMode:'include', enhancedArts:[]}).skipFallback,false);
  }
  const noArts = [onlyStar, item(84, [], blade), item(85, [], { ...blade, item_id: 12 })];
  for (const enhancedArtMode of ['has', 'include']) {
    const target = { enhancedArtMode, enhancedArts: ['外割斩'], skipFallback: true };
    assert.doesNotMatch(describeCleanupRules({ ...defaultCleanupRules, ...target }), /只留指定星号/);
    assert.deepEqual(kept(noArts, target), []);
    assert.deepEqual(kept([...noArts, onlyArt], target), [82]);
    assert.deepEqual(kept(noArts, { ...target, keepBases: ['12'] }, { pinned: new Set([83]) }), [83, 85]);
    const combined = { ...artFilter, ...target };
    assert.equal(cleanupTargets(combined).canSkipFallback,true);
    for (const combination of ['either','both']) {
      const rules = normalizeCleanupRules({...combined, combination});
      assert.equal(cleanupTargets(rules).canSkipFallback,false);
      assert.equal(rules.skipFallback,false);
    }
    assert.deepEqual(kept([onlyArt], combined), []);
    assert.deepEqual(kept([onlyArt, { ...onlyArt, uid: 86 }, onlyStar], combined), []);
    assert.deepEqual(kept([onlyArt, withArt], combined), [81]);
    assert.deepEqual(kept([onlyArt, onlyStar], { ...combined, keepPlus: 50 }), [82]);
    assert.deepEqual(kept([onlyArt, onlyStar], { ...combined, combination: 'either', limit: 0 }), [82, 83]);
  }
  assert.deepEqual(kept([onlyArt], { enhancedArtMode: 'include', enhancedArts: ['其他武技'], skipFallback: true }), []);
  for (const preference of ['quality','stars','both']) for (const mode of ['has','include']) {
    const settings = {...artFilter, preference, enhancedArtMode:mode,enhancedArts:['外割斩']};
    assert.deepEqual(kept([onlyArt,withArt], settings),[81]);
    assert.deepEqual(kept([withArt,onlyArt,onlyStar], {...settings,combination:'both'}),[81]);
    assert.deepEqual(kept([onlyArt,onlyStar], {...settings,combination:'either',limit:0}),[82,83]);
  }
  assert.deepEqual(kept([onlyArt,withArt],{...artFilter,keepPlus:50}),[81,82]);
  assert.deepEqual(kept([onlyArt,withArt],{...artFilter,keepBases:['18823']}),[81,82]);
  assert.deepEqual(kept([withArt],{...artFilter,starMode:'exclude',excludedStars:artFilter.stars,excludeStrict:true}),[]);
  const combo = (uid,x,y) => item(uid,[{name:'伤害',raw_value:x},{name:'掉落率',raw_value:y}]);
  assert.deepEqual(kept([combo(1,9,2),combo(2,8,7),combo(3,8,1)]),[1,2]);
  const {checkCleanupLocks} = await vite.ssrLoadModule('/src/storage/cleanup.ts');
  const pending = {81:{locked:false,identity:'81:18823',replacement:{uid:82,identity:'82:18823'}}};
  assert.equal(checkCleanupLocks([withArt,onlyArt],pending), false);
  assert.equal(checkCleanupLocks([withArt,onlyArt],{...pending,82:{locked:true}}), true);
  assert.equal(checkCleanupLocks([withArt,{...onlyArt,locked:true,inv_index:2}],pending), false);

  // C6: a live unsaved plan protects its own items without replacing the saved baseline.
  const editing = {...createEmptyDraft('会话'),samurai:{main_weapon:81},identities:{81:'81:18823'}};
  const session = {plans:[{draft:editing,saved:null}],activeId:editing.id};
  const inventory = [withArt,onlyArt,onlyStar];
  assert.deepEqual(kept(inventory, noFallback, { references: cleanupReferences('session', [], session, inventory) }), [81]);
  assert.equal(cleanupReferences('session',[],session,inventory).has(81),true);
  assert.equal(cleanupReferences('session',[],session,[{...withArt,inv_index:1}]).has(81),false);
  // Recovery after a failed autosave must protect both the new piece and the last saved one.
  const checkpoint = {...editing, samurai:{main_weapon:82}, identities:{82:'82:18823'}};
  assert.ok(saveBuildLibrary({plans:[{draft:checkpoint,saved:checkpoint}],activeId:checkpoint.id},'failed'));
  assert.deepEqual(kept(inventory,noFallback,{references:cleanupReferences('failed',[],session,inventory)}),[81,82]);
  const badDraft = {...editing,targets:{samurai:[{key:'81'}]}};
  assert.ok(saveBuildLibrary({plans:[{draft:badDraft,saved:badDraft}],activeId:badDraft.id},'corrupt'));
  assert.equal(cleanupReferences('corrupt',[],session,inventory),null);
  const {materialPlan, saveMaterials, loadMaterials, resolveMaterials} = await vite.ssrLoadModule('/src/storage/materials.ts');
  const reserve = (name,second,to) => materialPlan(name,{
    slots:{main_weapon:withArt,sub_weapon:second},cores:{},temperPlans:{main_weapon:{to}},washTargets:{main_weapon:8},
  });
  const first = reserve('A敏',onlyArt,'稻荷神的恩宠');
  const second = reserve('AA敏',onlyStar,'稻荷神的恩宠');
  assert.equal(saveMaterials('m',[first,second]),true);
  const merged = resolveMaterials(loadMaterials('m'),inventory);
  assert.equal(merged.length,3);
  assert.deepEqual(merged[0].tasks,['坚忍度 +8']);
  assert.deepEqual(resolveMaterials([first],[{...withArt,effects:[{prefix:60609,raw_value:8}]}])[0].tasks,[]);
  assert.ok(resolveMaterials([first,reserve('第三套',onlyStar,'其他恩宠')],inventory)[0].conflict);
  assert.equal(cleanupReferences('m',[],null,inventory).size,3);
  assert.equal(cleanupReferences('other',[],null,inventory).size,0);
  saveMaterials('m',[second]);
  assert.deepEqual(kept(inventory, noFallback, { references: cleanupReferences('m', [], null, inventory) }), [81, 83]);
  assert.deepEqual([...cleanupReferences('m',[],null,inventory).keys()],[81,83]);
  storage.set('nioh3_materials_v1:m','{');
  assert.equal(cleanupReferences('m',[],null,inventory),null);
  console.log('Quick cleanup regression checks passed.');
} finally {
  await vite.close();
}
