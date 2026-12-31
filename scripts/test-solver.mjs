// Run with node scripts/test-solver.mjs. Uses synthetic inventory and brute-force oracle verification.
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
};

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
});

try {
  const {
    solveBuild,
    itemMatchesSlot,
    DEFAULT_SOLVER_CONFIG,
    normalizeSolverTemplateConfig,
    loadSolverTemplates,
    saveSolverTemplates,
    upsertSolverTemplate,
    deleteSolverTemplate,
    describeSolverConfig,
    describeCoreToughness,
  } = await vite.ssrLoadModule('/src/storage/buildSolver.ts');
  const { buildStatTargets, meetsStatThreshold } = await vite.ssrLoadModule('/src/storage/statCapTargets.ts');
  {
    // 百分号和小数位是独立的。保底须按词典精度提交，不能静默舍入或丢弃目标。
    const options = new Map([
      ['速攻击吸取体力', { fmt: '{}%' }],
      ['抗常世', { fmt: '+{}<dot>{}' }],
      ['武技伤害', { fmt: '+{}<dot>{}%' }],
      ['幸运', { fmt: '+{}' }],
    ]);
    const chips = [
      { name: '速攻击吸取体力', thresholdInput: '5' },
      { name: '抗常世', thresholdInput: '4.2' },
      { name: '武技伤害', thresholdInput: '6.5' },
    ];
    const result = buildStatTargets(chips, options);
    assert.equal(result.error, '');
    assert.deepEqual(result.targets.map(t => t.min_threshold_raw), [5, 42, 65]);
    assert.equal(buildStatTargets([chips[0]], options).targets[0].min_threshold_raw, null);
    for (const chip of [chips[0], { name: '旧版属性' }, { name: '幸运', thresholdInput: '1.2' },
      { name: '抗常世', thresholdInput: '0.25' }, { name: '幸运', thresholdInput: '-1' }]) {
      const invalid = buildStatTargets([chips[0], chip], options);
      assert.ok(invalid.error);
      assert.deepEqual(invalid.targets, []);
    }
    assert.equal(meetsStatThreshold({ threshold_met: true, threshold_raw: 900, effective_total_raw: 800 }), false);
    assert.equal(meetsStatThreshold({ threshold_raw: 800, effective_total_raw: 800 }), true);
    assert.equal(meetsStatThreshold({ effective_total_raw: 0 }), true);
    assert.doesNotMatch(describeSolverConfig({ ...DEFAULT_SOLVER_CONFIG, immediate: true, allowGraceTemper: true }), /可洗恩宠/);
  }
  const { defaultAttributes, createEmptyDraft, computeDraftActiveSets } = await vite.ssrLoadModule('/src/storage/builds.ts');
  const { AGILITY_OPTIONS } = await vite.ssrLoadModule('/src/components/solverOptions.ts');
  assert.deepEqual(AGILITY_OPTIONS.map(o => o.value), ['any', 'B', 'A', 'AA']);
  const { BuildSolverDialog } = await vite.ssrLoadModule('/src/components/BuildSolverDialog.tsx');
  const { StarPriorityList } = await vite.ssrLoadModule('/src/components/StarPriorityList.tsx');

  const codexSets = [
    {
      set_id: 1,
      name: '稻荷神的恩宠',
      is_grace: true,
      bonuses: [2, 3, 4, 5, 6, 7].map((pieces) => ({ pieces, tier_flags: 0, prefix: 1, name: `稻荷${pieces}`, raw_value: 10, formatted: '+10' })),
    },
    {
      set_id: 2,
      name: '加贺百万石的荣华',
      is_grace: false,
      bonuses: [
        { pieces: 2, tier_flags: 0, prefix: 2, name: '体力', raw_value: 100, formatted: '+100' },
        { pieces: 4, tier_flags: 0, prefix: 3, name: '坚忍度', raw_value: 20, formatted: '+20' },
        { pieces: 5, tier_flags: 0, prefix: 4, name: '武技伤害', raw_value: 80, formatted: '+8.0%' },
        { pieces: 5, tier_flags: 1, prefix: 5, name: '神宝追加', raw_value: 1, formatted: '' },
      ],
    },
    {
      set_id: 3,
      name: '东国无双的荣耀',
      is_grace: false,
      bonuses: [
        { pieces: 2, tier_flags: 0, prefix: 6, name: '武技伤害', raw_value: 50, formatted: '+5.0%' },
        { pieces: 6, tier_flags: 0, prefix: 7, name: '雷吸体', raw_value: 1, formatted: 'B+' },
        { pieces: 6, tier_flags: 1, prefix: 8, name: '奥义两立（枪）', raw_value: 1, formatted: '' },
      ],
    },
  ];

  const getStyle = (it) => it.style_hint ?? 'shared';

  let uidSeq = 100;
  function mkItem(overrides = {}) {
    const uid = overrides.uid ?? uidSeq++;
    return {
      uid,
      inv_index: uid,
      location: 'backpack',
      slot_index: uid,
      file_offset: 0,
      item_id: 1000 + uid,
      appearance_id: 0,
      name: overrides.name ?? `装备#${uid}`,
      category_id: 1,
      category: overrides.category ?? '刀',
      kind: overrides.kind ?? 'melee_weapon',
      style_hint: overrides.style_hint ?? 'samurai',
      armor_weight: overrides.armor_weight ?? null,
      base_weight_tenths: overrides.base_weight_tenths,
      level: overrides.level ?? 190,
      plus_value: overrides.plus_value ?? 40,
      rarity: overrides.rarity ?? 5,
      rarity_name: overrides.rarity === 4 ? '神器' : '神宝',
      familiarity_raw: 0,
      flags1: 0,
      flags2: 0,
      locked: overrides.locked ?? false,
      is_new: false,
      is_favourite: false,
      is_crucible: false,
      equipped_samurai_slot: null,
      equipped_ninja_slot: null,
      equipped_onmyo_seat: null,
      referenced_by_sets: [],
      effects: overrides.effects ?? [],
      grace_name: overrides.grace_name ?? null,
      set_name: overrides.set_name ?? null,
      star_count: (overrides.effects ?? []).filter((e) => e.is_star).length,
      affix_slot_count: 6,
      stat_reqs: overrides.stat_reqs ?? [0, 0, 0, 0, 0, 0, 0],
      has_unknown_fields: false,
      scroll_unlocked: overrides.kind === 'scroll' ? (overrides.scroll_unlocked ?? true) : null,
      scroll_remaining_attempts: null,
      scroll_clear_count: null,
      ...overrides,
    };
  }

  {
    const sword = mkItem({ uid: 99001, category: '刀', rarity: 4 });
    const filter = { ...DEFAULT_SOLVER_CONFIG, mainWeaponCategory: '枪', subWeaponCategory: '刀' };
    const fits = (slot, patch = {}) => itemMatchesSlot(sword, slot, 'samurai', getStyle, { ...filter, ...patch });
    assert.equal(fits('main_weapon'), false);
    assert.equal(fits('sub_weapon'), true);
    assert.equal(fits('sub_weapon', { lockedOnly: true }), false);
    assert.equal(fits('sub_weapon', { minRarity: 5 }), false);
  }

  const star = (name, raw_value = 100) => ({
    slot: 1, prefix: 1, effect_id: 1, name, raw_value, formatted_value: `+${(raw_value / 10).toFixed(1)}%`,
    is_star: true, is_grace: false, is_set_bonus: false, is_fixed: false, is_tempered: false,
    is_accessory_skill: false, is_soul_core_special: false, has_flag_0x08: false,
    conflict_pool: 0, meta_b9: 0, meta_b10: 0, recognized: true,
  });

  const minusOne = () => ({
    slot: 0, prefix: 99, effect_id: 99, name: '组合效果的所需装备数 -1', raw_value: 1, formatted_value: '-1',
    is_star: false, is_grace: false, is_set_bonus: false, is_fixed: true, is_tempered: false,
    is_accessory_skill: false, is_soul_core_special: false, has_flag_0x08: false,
    conflict_pool: 0, meta_b9: 0, meta_b10: 0, recognized: true,
  });

  // 1. Classic 11-slot 3-set combo with Yasakani -1: 稻荷7(6件) + 百万石5(4件) + 东国2(1件)
  const classicItems = [
    mkItem({ uid: 1, kind: 'melee_weapon', category: '刀', grace_name: '稻荷神的恩宠' }),
    mkItem({ uid: 2, kind: 'melee_weapon', category: '枪', set_name: '加贺百万石的荣华', rarity: 5 }),
    mkItem({ uid: 3, kind: 'ranged_weapon', category: '火枪', style_hint: 'shared', grace_name: '稻荷神的恩宠' }),
    mkItem({ uid: 4, kind: 'armor', category: '头盔', set_name: '东国无双的荣耀', base_weight_tenths: 50, rarity: 5 }),
    mkItem({ uid: 5, kind: 'armor', category: '胸甲', grace_name: '稻荷神的恩宠', base_weight_tenths: 96, rarity: 5 }),
    mkItem({ uid: 6, kind: 'armor', category: '护手', set_name: '加贺百万石的荣华', base_weight_tenths: 59, rarity: 5 }),
    mkItem({ uid: 7, kind: 'armor', category: '腿甲', set_name: '加贺百万石的荣华', base_weight_tenths: 89, rarity: 5 }),
    mkItem({ uid: 8, kind: 'armor', category: '足具', set_name: '加贺百万石的荣华', base_weight_tenths: 59, rarity: 5 }),
    mkItem({ uid: 9, kind: 'accessory', category: '饰品', name: '八尺琼勾玉', grace_name: '稻荷神的恩宠', base_weight_tenths: 1, effects: [minusOne()] }),
    mkItem({ uid: 10, kind: 'accessory', category: '饰品', name: '勾玉', grace_name: '稻荷神的恩宠', base_weight_tenths: 1 }),
    mkItem({ uid: 11, kind: 'scroll', location: 'scrolls', category: '绘卷', grace_name: '稻荷神的恩宠', scroll_unlocked: true }),
    // Unrevealed scroll that should be ignored
    mkItem({ uid: 12, kind: 'scroll', location: 'scrolls', category: '绘卷', grace_name: '稻荷神的恩宠', scroll_unlocked: false, plus_value: 99 }),
  ];

  const baseAttrs = defaultAttributes([30, 30, 200, 30, 30, 30, 30]);
  if (process.argv.includes('--ui')) {
    const { verifySolverUi } = await import('./fixtures/solver-ui.mjs');
    await verifySolverUi(classicItems, codexSets, star);
  }

  {
    const armor = {kind:'armor', category:'头盔', grace_name:'稻荷神的恩宠', base_weight_tenths:40};
    const fixed = mkItem({...armor, plus_value:5, effects:[{...star('体力'),is_fixed:true,is_star:false}]});
    const plain = mkItem({...armor, plus_value:40, effects:[{...star('体力'),is_star:false}]});
    const config = normalizeSolverTemplateConfig({...DEFAULT_SOLVER_CONFIG, fixedEffect:'体力',
      targets:[{setName:armor.grace_name, targetPieces:2, requireEthereal:false}]});
    assert.equal(config.fixedEffect,'体力');
    assert.equal(normalizeSolverTemplateConfig({}).fixedEffect,undefined);
    const solve = extra => solveBuild([plain,fixed,classicItems[4]],
      {...config, pinnedSlots:{}, attributes:baseAttrs,...extra}, codexSets,getStyle).solutions[0].slots.head.uid;
    assert.equal(solve({}),fixed.uid);
    assert.equal(solve({bases:{head:{ids:[plain.item_id],required:true}}}),plain.uid);
    assert.equal(solve({fixedEffect:'不存在'}),plain.uid);
  }
  const res1 = solveBuild(
    classicItems,
    {
      style: 'samurai',
      targets: [
        { setName: '稻荷神的恩宠', targetPieces: 7, requireEthereal: false },
        { setName: '加贺百万石的荣华', targetPieces: 5, requireEthereal: true },
        { setName: '东国无双的荣耀', targetPieces: 2, requireEthereal: false },
      ],
      allowGraceTemper: true,
      agility: 'B',
      minRarity: 4,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: {},
      preferredStars: [],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );

  assert.equal(res1.solutions.length, 1, 'should find exact 11-slot 7+5+2 combo');
  const s1 = res1.solutions[0];
  assert.equal(s1.hasMinusOne, true);
  assert.equal(s1.slots.scroll?.uid, 11, 'must pick unlocked scroll, not unrevealed scroll #12');
  assert.notEqual(s1.slots.main_weapon?.uid, s1.slots.sub_weapon?.uid, 'no duplicate weapon');
  assert.notEqual(s1.slots.acc_1?.uid, s1.slots.acc_2?.uid, 'no duplicate accessory');
  assert.equal(s1.agility, 'B');
  const byName = new Map(s1.activeSets.map((a) => [a.name, a]));
  assert.equal(byName.get('稻荷神的恩宠')?.effectivePieces, 7);
  assert.equal(byName.get('加贺百万石的荣华')?.effectivePieces, 5);
  assert.equal(byName.get('加贺百万石的荣华')?.showEthereal, true);
  assert.equal(byName.get('东国无双的荣耀')?.effectivePieces, 2);

  // 2. Unrevealed scroll alone cannot satisfy 7th piece of Inari
  const resNoUnlockedScroll = solveBuild(
    classicItems.filter((i) => i.uid !== 11),
    {
      style: 'samurai',
      targets: [
        { setName: '稻荷神的恩宠', targetPieces: 7, requireEthereal: false },
        { setName: '加贺百万石的荣华', targetPieces: 5, requireEthereal: true },
        { setName: '东国无双的荣耀', targetPieces: 2, requireEthereal: false },
      ],
      allowGraceTemper: true,
      agility: 'B',
      minRarity: 4,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: {},
      preferredStars: [],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );
  assert.equal(resNoUnlockedScroll.solutions.length, 0, 'unrevealed scroll must not count toward set bonus');
  assert.ok(resNoUnlockedScroll.diagnosis.length > 0, 'must produce actionable diagnosis');

  // 3. requireEthereal must NEVER pick a non-ethereal filler of the same set (even if higher +value!)
  const etherealTestItems = [
    mkItem({ uid: 201, kind: 'melee_weapon', set_name: '加贺百万石的荣华', rarity: 5, plus_value: 10 }),
    mkItem({ uid: 202, kind: 'melee_weapon', set_name: '加贺百万石的荣华', rarity: 4, plus_value: 90, effects: [star('武技伤害', 200)] }),
    mkItem({ uid: 203, kind: 'melee_weapon', grace_name: '稻荷神的恩宠', rarity: 4, plus_value: 5 }),
    mkItem({ uid: 204, kind: 'armor', category: '头盔', set_name: '加贺百万石的荣华', rarity: 5, base_weight_tenths: 30 }),
    mkItem({ uid: 205, kind: 'armor', category: '胸甲', set_name: '加贺百万石的荣华', rarity: 5, base_weight_tenths: 60 }),
    mkItem({ uid: 206, kind: 'armor', category: '护手', set_name: '加贺百万石的荣华', rarity: 5, base_weight_tenths: 30 }),
    mkItem({ uid: 207, kind: 'accessory', category: '饰品', base_weight_tenths: 1, effects: [minusOne()] }),
  ];
  const resEth = solveBuild(
    etherealTestItems,
    {
      style: 'samurai',
      targets: [{ setName: '加贺百万石的荣华', targetPieces: 5, requireEthereal: true }],
      agility: 'any',
      minRarity: 0,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: {},
      preferredStars: ['武技伤害'],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );
  assert.equal(resEth.solutions.length, 1);
  const ethChosen = Object.values(resEth.solutions[0].slots);
  assert.ok(!ethChosen.some((it) => it.uid === 202), 'must not pick rarity-4 piece of ethereal-required set in sub_weapon');
  assert.equal(resEth.solutions[0].activeSets.find((s) => s.name === '加贺百万石的荣华')?.showEthereal, true);

  // 4. Weight / agility constraint + counterfactual diagnosis
  const heavyVsLight = [
    mkItem({ uid: 301, kind: 'armor', category: '胸甲', grace_name: '稻荷神的恩宠', base_weight_tenths: 150, plus_value: 50, effects: [star('武技伤害', 150)] }),
    mkItem({ uid: 302, kind: 'armor', category: '胸甲', grace_name: '稻荷神的恩宠', base_weight_tenths: 30, plus_value: 10 }),
    mkItem({ uid: 303, kind: 'armor', category: '头盔', grace_name: '稻荷神的恩宠', base_weight_tenths: 20 }),
    mkItem({ uid: 304, kind: 'accessory', category: '饰品', base_weight_tenths: 1, effects: [minusOne()] }),
  ];
  // Stamina 5 -> samurai capacity = 295 tenths -> A agility limit = floor(295 * 0.3) = 88 tenths
  const lowStam = defaultAttributes([10, 10, 5, 10, 10, 10, 10]);
  const resLight = solveBuild(
    heavyVsLight,
    {
      style: 'samurai',
      targets: [{ setName: '稻荷神的恩宠', targetPieces: 3, requireEthereal: false }],
      agility: 'A',
      minRarity: 0,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: {},
      preferredStars: ['武技伤害'],
      attributes: lowStam,
    },
    codexSets,
    getStyle,
  );
  assert.equal(resLight.solutions.length, 1);
  assert.equal(resLight.solutions[0].slots.chest?.uid, 302, 'A agility must pick lighter chest #302 over heavy high-score #301');
  assert.equal(resLight.solutions[0].agility, 'A');

  // If only heavy chest exists, A agility fails and diagnoses relax_agility
  const resOverweight = solveBuild(
    heavyVsLight.filter((i) => i.uid !== 302),
    {
      style: 'samurai',
      targets: [{ setName: '稻荷神的恩宠', targetPieces: 3, requireEthereal: false }],
      agility: 'A',
      minRarity: 0,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: {},
      preferredStars: [],
      attributes: lowStam,
    },
    codexSets,
    getStyle,
  );
  assert.equal(resOverweight.solutions.length, 0);
  assert.ok(
    resOverweight.diagnosis.some((d) => d.action?.kind === 'relax_agility'),
    'overweight failure should offer relax_agility diagnosis action',
  );

  // 5. Location diagnosis (backpack-only vs storehouse)
  const storehouseItems = [
    mkItem({ uid: 401, kind: 'armor', category: '头盔', grace_name: '稻荷神的恩宠', location: 'backpack', base_weight_tenths: 20 }),
    mkItem({ uid: 402, kind: 'armor', category: '胸甲', grace_name: '稻荷神的恩宠', location: 'storehouse', base_weight_tenths: 30 }),
  ];
  const resLoc = solveBuild(
    storehouseItems,
    {
      style: 'samurai',
      targets: [{ setName: '稻荷神的恩宠', targetPieces: 2, requireEthereal: false }],
      agility: 'any',
      minRarity: 0,
      location: 'backpack',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: {},
      preferredStars: [],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );
  assert.equal(resLoc.solutions.length, 0);
  assert.ok(resLoc.diagnosis.some((d) => d.action?.kind === 'relax_location'), 'should suggest expanding to storehouse');

  // 6. Small-sample brute-force exhaustive oracle comparison (verifies pruning never loses optimality!)
  const oraclePool = [
    // 3 melee weapons
    mkItem({ uid: 501, kind: 'melee_weapon', grace_name: '稻荷神的恩宠', plus_value: 20, effects: [star('武技伤害', 120)] }),
    mkItem({ uid: 502, kind: 'melee_weapon', set_name: '东国无双的荣耀', plus_value: 35 }),
    mkItem({ uid: 503, kind: 'melee_weapon', grace_name: '稻荷神的恩宠', plus_value: 10 }),
    // 2 ranged
    mkItem({ uid: 504, kind: 'ranged_weapon', style_hint: 'shared', grace_name: '稻荷神的恩宠', plus_value: 15 }),
    mkItem({ uid: 505, kind: 'ranged_weapon', style_hint: 'shared', grace_name: null, plus_value: 45, effects: [star('武技伤害', 140)] }),
    // 3 heads (tradeoff weight vs score)
    mkItem({ uid: 506, kind: 'armor', category: '头盔', set_name: '东国无双的荣耀', base_weight_tenths: 80, plus_value: 50, effects: [star('武技伤害', 130)] }),
    mkItem({ uid: 507, kind: 'armor', category: '头盔', set_name: '东国无双的荣耀', base_weight_tenths: 30, plus_value: 15 }),
    mkItem({ uid: 508, kind: 'armor', category: '头盔', grace_name: '稻荷神的恩宠', base_weight_tenths: 25, plus_value: 25 }),
    // 3 chests (tradeoff weight vs score)
    mkItem({ uid: 509, kind: 'armor', category: '胸甲', grace_name: '稻荷神的恩宠', base_weight_tenths: 120, plus_value: 50, effects: [star('武技伤害', 150)] }),
    mkItem({ uid: 510, kind: 'armor', category: '胸甲', grace_name: '稻荷神的恩宠', base_weight_tenths: 50, plus_value: 12 }),
    mkItem({ uid: 511, kind: 'armor', category: '胸甲', set_name: '东国无双的荣耀', base_weight_tenths: 40, plus_value: 30 }),
    // 3 accessories (1 with -1)
    mkItem({ uid: 512, kind: 'accessory', category: '饰品', grace_name: '稻荷神的恩宠', base_weight_tenths: 1, plus_value: 20, effects: [minusOne()] }),
    mkItem({ uid: 513, kind: 'accessory', category: '饰品', grace_name: '稻荷神的恩宠', base_weight_tenths: 1, plus_value: 30, effects: [star('武技伤害', 110)] }),
    mkItem({ uid: 514, kind: 'accessory', category: '饰品', grace_name: null, base_weight_tenths: 1, plus_value: 40, effects: [star('武技伤害', 160)] }),
  ];

  // Brute-force enumerate all valid combos under A-agility (stamina=10 -> capacity=343 -> A limit = 102 tenths)
  const oracleAttrs = defaultAttributes([20, 20, 10, 20, 20, 20, 20]);
  const aLimit = Math.floor((343 * 3) / 10); // 102
  const melees = oraclePool.filter((i) => i.kind === 'melee_weapon');
  const rangeds = oraclePool.filter((i) => i.kind === 'ranged_weapon');
  const heads = oraclePool.filter((i) => i.category === '头盔');
  const chests = oraclePool.filter((i) => i.category === '胸甲');
  const accs = oraclePool.filter((i) => i.kind === 'accessory');

  let bruteCount = 0;
  let bestBrutePrefStars = -1;
  for (const w1 of melees) {
    for (const w2 of melees) {
      if (w1.uid === w2.uid) continue;
      for (const r of rangeds) {
        for (const h of heads) {
          for (const c of chests) {
            for (const a1 of accs) {
              for (const a2 of accs) {
                if (a1.uid === a2.uid) continue;
                const wt = h.base_weight_tenths + c.base_weight_tenths + a1.base_weight_tenths + a2.base_weight_tenths;
                if (wt > aLimit) continue;
                const combo = [w1, w2, r, h, c, a1, a2];
                const { sets } = computeDraftActiveSets(combo, null, codexSets, oracleAttrs);
                const map = new Map(sets.map((s) => [s.name, s.effectivePieces]));
                if ((map.get('稻荷神的恩宠') ?? 0) >= 5 && (map.get('东国无双的荣耀') ?? 0) >= 2) {
                  bruteCount++;
                  const prefHits = combo.reduce(
                    (sum, it) => sum + it.effects.filter((e) => e.is_star && e.name === '武技伤害').length,
                    0,
                  );
                  if (prefHits > bestBrutePrefStars) bestBrutePrefStars = prefHits;
                }
              }
            }
          }
        }
      }
    }
  }

  const oracleSolverRes = solveBuild(
    oraclePool,
    {
      style: 'samurai',
      targets: [
        { setName: '稻荷神的恩宠', targetPieces: 5, requireEthereal: false },
        { setName: '东国无双的荣耀', targetPieces: 2, requireEthereal: false },
      ],
      agility: 'A',
      minRarity: 0,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: {},
      preferredStars: ['武技伤害'],
      attributes: oracleAttrs,
      maxResults: 5,
    },
    codexSets,
    getStyle,
  );
  assert.ok(bruteCount > 0, 'brute force should find valid solutions');
  assert.ok(oracleSolverRes.solutions.length > 0, 'pruned solver must find solution when brute force does');
  assert.equal(
    oracleSolverRes.solutions[0].preferredStarTotal,
    bestBrutePrefStars,
    'pruned solver top solution must achieve exact optimal preferred-star count found by brute force',
  );
  assert.equal(oracleSolverRes.solutions[0].agility, 'A');

  // 7. Pinned slot preservation
  const resPinned = solveBuild(
    oraclePool,
    {
      style: 'samurai',
      targets: [
        { setName: '稻荷神的恩宠', targetPieces: 5, requireEthereal: false },
        { setName: '东国无双的荣耀', targetPieces: 2, requireEthereal: false },
      ],
      agility: 'any',
      minRarity: 0,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: { main_weapon: oraclePool[1] }, // pin uid 502 (东国)
      preferredStars: ['武技伤害'],
      attributes: oracleAttrs,
    },
    codexSets,
    getStyle,
  );
  assert.ok(resPinned.solutions.length > 0);
  assert.equal(resPinned.solutions[0].slots.main_weapon?.uid, 502, 'pinned slot must be preserved');

  // 8. Wildcard grace tempering rules (32 temperable vs 4 restricted Shura 21+ vs accessories/scrolls/fixed sets)
  const temperTestItems = [
    // Mediocre native Inari chest (no preferred star)
    mkItem({ uid: 701, kind: 'armor', category: '胸甲', grace_name: '稻荷神的恩宠', rarity: 4, base_weight_tenths: 60, plus_value: 20 }),
    // God-roll off-grace chest (temperable grace -> should beat #701 when allowGraceTemper=true!)
    mkItem({ uid: 702, kind: 'armor', category: '胸甲', grace_name: '天照大神的恩宠', rarity: 5, base_weight_tenths: 60, plus_value: 40, effects: [star('武技伤害', 140)] }),
    // Restricted Shura 21+ grace chest (MUST NOT be tempered into Inari!)
    mkItem({ uid: 703, kind: 'armor', category: '头盔', grace_name: '牛头天王的恩宠', rarity: 5, base_weight_tenths: 40, plus_value: 50, effects: [star('武技伤害', 160)] }),
    // Native Inari head
    mkItem({ uid: 704, kind: 'armor', category: '头盔', grace_name: '稻荷神的恩宠', rarity: 5, base_weight_tenths: 40, plus_value: 20 }),
    // Off-grace accessory (accessories CANNOT be tempered!)
    mkItem({ uid: 705, kind: 'accessory', category: '饰品', grace_name: '天照大神的恩宠', base_weight_tenths: 1, effects: [minusOne(), star('武技伤害', 150)] }),
    // Pinned god-roll off-grace weapon (can be tempered to Inari when pinned + allowGraceTemper=true)
    mkItem({ uid: 706, kind: 'melee_weapon', category: '刀', grace_name: '月读的恩宠', rarity: 5, plus_value: 50, effects: [star('武技伤害', 150)] }),
  ];

  // 8a. With allowGraceTemper=true: picks god-roll off-grace #702 over native #701, tempers pinned #706, never tempers restricted #703 or accessory #705
  const resTemperOn = solveBuild(
    temperTestItems,
    {
      style: 'samurai',
      targets: [{ setName: '稻荷神的恩宠', targetPieces: 4, requireEthereal: false }],
      allowGraceTemper: true,
      agility: 'any',
      minRarity: 4,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: { main_weapon: temperTestItems[5] }, // pin #706 (月读)
      preferredStars: ['武技伤害'],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );
  assert.ok(resTemperOn.solutions.length >= 1, 'allowGraceTemper=true should solve 4pc Inari using temperable bases');
  const tSol = resTemperOn.solutions[0];
  assert.equal(tSol.slots.chest?.uid, 702, 'should prefer god-roll off-grace chest #702 over mediocre native #701');
  assert.equal(tSol.temperPlans.chest?.from, '天照大神的恩宠');
  assert.equal(tSol.temperPlans.chest?.to, '稻荷神的恩宠');
  assert.equal(tSol.slots.main_weapon?.uid, 706, 'pinned god-roll weapon must be preserved');
  assert.equal(tSol.temperPlans.main_weapon?.to, '稻荷神的恩宠', 'pinned temperable weapon should temper to satisfy Inari');
  assert.equal(tSol.slots.head?.uid, 704, 'must NOT temper restricted 牛头天王 #703 into Inari');
  assert.equal(tSol.temperPlans.acc_1, undefined, 'accessories must NEVER be tempered');
  assert.equal(tSol.temperPlans.acc_2, undefined, 'accessories must NEVER be tempered');
  assert.ok((tSol.activeSets.find((s) => s.name === '稻荷神的恩宠')?.effectivePieces ?? 0) >= 4);

  // 8b. Restricted grace target (牛头天王) CANNOT be tempered into -> must fail with restricted-grace diagnosis
  const resRestricted = solveBuild(
    temperTestItems,
    {
      style: 'samurai',
      targets: [{ setName: '牛头天王的恩宠', targetPieces: 4, requireEthereal: false }],
      allowGraceTemper: true,
      agility: 'any',
      minRarity: 4,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: {},
      preferredStars: [],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );
  assert.equal(resRestricted.solutions.length, 0, 'cannot temper into restricted Shura 21+ grace 牛头天王');
  assert.ok(
    resRestricted.diagnosis.some((d) => d.detail.includes('受限恩宠')),
    'diagnosis should explain 牛头天王 is a restricted grace',
  );

  // 8c. allowGraceTemper=false fails on 4pc Inari (only 2 native pieces + -1 = 3pc) and offers enable_temper action
  const resTemperOff = solveBuild(
    temperTestItems,
    {
      style: 'samurai',
      targets: [{ setName: '稻荷神的恩宠', targetPieces: 4, requireEthereal: false }],
      allowGraceTemper: false,
      agility: 'any',
      minRarity: 4,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: {},
      preferredStars: [],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );
  assert.equal(resTemperOff.solutions.length, 0);
  assert.ok(
    resTemperOff.diagnosis.some((d) => d.action?.kind === 'enable_temper'),
    'should suggest enabling allowGraceTemper when temperable bases can solve it',
  );

  // 8d. Preferred star ordering deterministically decides winner when two items have different preferred stars
  const orderItems = [
    mkItem({ uid: 801, kind: 'armor', category: '头盔', grace_name: '稻荷神的恩宠', base_weight_tenths: 30, effects: [star('武技伤害', 100)] }),
    mkItem({ uid: 802, kind: 'armor', category: '头盔', grace_name: '稻荷神的恩宠', base_weight_tenths: 30, effects: [star('精力恢复速度', 100)] }),
    mkItem({ uid: 803, kind: 'armor', category: '胸甲', grace_name: '稻荷神的恩宠', base_weight_tenths: 50 }),
  ];
  const orderA = solveBuild(
    orderItems,
    {
      style: 'samurai',
      targets: [{ setName: '稻荷神的恩宠', targetPieces: 2, requireEthereal: false }],
      allowGraceTemper: false,
      agility: 'any',
      minRarity: 0,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: {},
      preferredStars: ['武技伤害', '精力恢复速度'],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );
  const orderB = solveBuild(
    orderItems,
    {
      style: 'samurai',
      targets: [{ setName: '稻荷神的恩宠', targetPieces: 2, requireEthereal: false }],
      allowGraceTemper: false,
      agility: 'any',
      minRarity: 0,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: {},
      preferredStars: ['精力恢复速度', '武技伤害'],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );
  assert.equal(orderA.solutions[0].slots.head?.uid, 801, 'first preferred star should outrank second');
  assert.equal(orderB.solutions[0].slots.head?.uid, 802, 'reordering preferred stars should flip winner');

  // 8e. Dual priority modes: 'ethereal' vs 'stars'
  const priorityItems = [
    // Ethereal chest WITHOUT preferred star
    mkItem({ uid: 851, kind: 'armor', category: '胸甲', grace_name: '稻荷神的恩宠', rarity: 5, base_weight_tenths: 60, plus_value: 40 }),
    // Divine chest WITH #1 preferred star
    mkItem({ uid: 852, kind: 'armor', category: '胸甲', grace_name: '稻荷神的恩宠', rarity: 4, base_weight_tenths: 60, plus_value: 20, effects: [star('武技精力消耗降低', 145)] }),
    mkItem({ uid: 853, kind: 'armor', category: '头盔', grace_name: '稻荷神的恩宠', rarity: 5, base_weight_tenths: 30 }),
  ];
  const ethModeRes = solveBuild(
    priorityItems,
    {
      style: 'samurai',
      targets: [{ setName: '稻荷神的恩宠', targetPieces: 2, requireEthereal: false }],
      priorityMode: 'ethereal',
      allowGraceTemper: false,
      agility: 'any',
      minRarity: 4,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: {},
      preferredStars: ['武技精力消耗降低'],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );
  const starModeRes = solveBuild(
    priorityItems,
    {
      style: 'samurai',
      targets: [{ setName: '稻荷神的恩宠', targetPieces: 2, requireEthereal: false }],
      priorityMode: 'stars',
      allowGraceTemper: false,
      agility: 'any',
      minRarity: 4,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: {},
      preferredStars: ['武技精力消耗降低'],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );
  assert.equal(ethModeRes.solutions[0].slots.chest?.uid, 851, 'ethereal mode must keep Ethereal chest #851 over star Divine #852');
  assert.equal(starModeRes.solutions[0].slots.chest?.uid, 852, 'stars mode must pick star Divine chest #852 over no-star Ethereal #851');

  // 8f. Pendant sub_weapon & ranged slots ignore preferred stars in scoring AND preferredStarTotal
  const pendantItems = [
    mkItem({ uid: 901, kind: 'melee_weapon', category: '刀', grace_name: '稻荷神的恩宠', rarity: 5, plus_value: 48, effects: [star('武技精力伤害', 83)] }),
    // Divine sub weapon with #1 preferred star (would beat #903 if sub_weapon is NOT a pendant)
    mkItem({ uid: 902, kind: 'melee_weapon', category: '枪', set_name: '东国无双的荣耀', rarity: 4, plus_value: 19, effects: [star('武技精力伤害', 79)] }),
    // Ethereal sub weapon without preferred star (should win when subWeaponAsPendant=true!)
    mkItem({ uid: 903, kind: 'melee_weapon', category: '枪', set_name: '东国无双的荣耀', rarity: 5, plus_value: 40 }),
    // Ranged weapon with #1 preferred star
    mkItem({ uid: 904, kind: 'ranged_weapon', style_hint: 'shared', grace_name: '稻荷神的恩宠', rarity: 5, effects: [star('武技精力伤害', 90)] }),
  ];
  const pendantOn = solveBuild(
    pendantItems,
    {
      style: 'samurai',
      targets: [
        { setName: '稻荷神的恩宠', targetPieces: 2, requireEthereal: false },
        { setName: '东国无双的荣耀', targetPieces: 1, requireEthereal: false },
      ],
      priorityMode: 'stars',
      subWeaponAsPendant: true,
      rangedAsPendant: true,
      allowGraceTemper: false,
      agility: 'any',
      minRarity: 4,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: { main_weapon: pendantItems[0] },
      preferredStars: ['武技精力伤害'],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );
  const pendantOff = solveBuild(
    pendantItems,
    {
      style: 'samurai',
      targets: [
        { setName: '稻荷神的恩宠', targetPieces: 2, requireEthereal: false },
        { setName: '东国无双的荣耀', targetPieces: 1, requireEthereal: false },
      ],
      priorityMode: 'stars',
      subWeaponAsPendant: false,
      rangedAsPendant: false,
      allowGraceTemper: false,
      agility: 'any',
      minRarity: 4,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: { main_weapon: pendantItems[0] },
      preferredStars: ['武技精力伤害'],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );
  assert.equal(pendantOn.solutions[0].slots.sub_weapon?.uid, 903, 'pendant sub_weapon must ignore star on Divine #902 and pick Ethereal #903');
  assert.equal(pendantOn.solutions[0].preferredStarTotal, 1, 'pendant sub_weapon & ranged stars must not inflate preferredStarTotal');
  assert.equal(pendantOff.solutions[0].slots.sub_weapon?.uid, 902, 'non-pendant sub_weapon should pick star-bearing #902 in stars mode');
  assert.equal(pendantOff.solutions[0].preferredStarTotal, 3, 'all 3 weapons count toward preferredStarTotal when not pendants');

  // 8g. Global solver templates CRUD & normalization
  assert.deepEqual(loadSolverTemplates(), []);
  const normCfg = normalizeSolverTemplateConfig({
    style: 'samurai',
    targets: [
      { setName: '稻荷神的恩宠', targetPieces: 7, requireEthereal: false },
      { setName: '稻荷神的恩宠', targetPieces: 5, requireEthereal: false }, // duplicate stripped
      { setName: '加贺百万石的荣华', targetPieces: 5, requireEthereal: true },
    ],
    preferredStars: ['武技伤害', '武技伤害', '武技精力伤害'],
    subWeaponAsPendant: true,
  });
  assert.equal(normCfg.targets.length, 2);
  assert.deepEqual(normCfg.preferredStars, ['武技伤害', '武技精力伤害']);
  assert.ok(describeSolverConfig(normCfg).includes('稻荷神7'));

  assert.equal(DEFAULT_SOLVER_CONFIG.swapCores, true);
  assert.equal(DEFAULT_SOLVER_CONFIG.scrollTemper, true);
  for (const swapCores of [undefined, false, true]) {
    for (const scrollTemper of [undefined, false, true]) {
      const config = { swapCores, scrollTemper, allowGraceTemper: false };
      storage.set('nioh3_solver_templates_v1', JSON.stringify([{ id: 'old', config }]));
      const loaded = loadSolverTemplates()[0].config;
      assert.equal(loaded.swapCores, swapCores ?? true);
      assert.equal(loaded.scrollTemper, scrollTemper ?? true);
      assert.equal(loaded.allowGraceTemper, false);
      assert.equal(loaded.allowToughnessTemper, true);
      assert.equal(loaded.subWeaponAsPendant, true);
      assert.equal(loaded.rangedAsPendant, true);
      assert.equal(describeSolverConfig(loaded).includes('可洗绘卷'), scrollTemper ?? true);
      assert.ok(!describeSolverConfig({ ...loaded, immediate: true }).includes('可洗绘卷'));
    }
  }
  storage.delete('nioh3_solver_templates_v1');
  const created = upsertSolverTemplate([], { name: '稻7百万石5', config: normCfg });
  assert.equal(created.templates.length, 1);
  assert.equal(saveSolverTemplates(created.templates), true);
  assert.equal(loadSolverTemplates().length, 1);

  const overwritten = upsertSolverTemplate(created.templates, {
    id: created.saved.id,
    name: '天照7百万石5',
    config: { ...DEFAULT_SOLVER_CONFIG, agility: 'A' },
  });
  assert.equal(overwritten.templates.length, 1);
  assert.equal(overwritten.saved.name, '天照7百万石5');
  assert.equal(overwritten.saved.config.agility, 'A');
  assert.equal(deleteSolverTemplate(overwritten.templates, overwritten.saved.id).length, 0);

  // 9. Large-inventory performance benchmark (~3,540 items, dual-mode ethereal + stars with allowGraceTemper=true)
  const benchItems = [];
  const graces = ['稻荷神的恩宠', '天照大神的恩宠', '月读的恩宠', '须佐之男的恩宠', '弁才天的恩宠'];
  const fixedSets = ['加贺百万石的荣华', '东国无双的荣耀'];
  const starsPool = ['武技伤害', '近距离攻击精力消耗降低', '体力', '精力恢复速度', '闪避动作精力消耗降低'];
  const slotDefs = [
    { kind: 'melee_weapon', cat: '刀' },
    { kind: 'melee_weapon', cat: '枪' },
    { kind: 'ranged_weapon', cat: '火枪', style_hint: 'shared' },
    { kind: 'armor', cat: '头盔', wt: [15, 36, 52] },
    { kind: 'armor', cat: '胸甲', wt: [30, 72, 108] },
    { kind: 'armor', cat: '护手', wt: [15, 36, 52] },
    { kind: 'armor', cat: '腿甲', wt: [24, 56, 84] },
    { kind: 'armor', cat: '足具', wt: [15, 36, 52] },
    { kind: 'accessory', cat: '饰品', wt: [1] },
  ];
  for (let i = 0; i < 3500; i++) {
    const def = slotDefs[i % slotDefs.length];
    const isFixed = def.kind !== 'accessory' && def.kind !== 'ranged_weapon' && i % 7 === 0;
    const grace_name = isFixed ? null : graces[i % graces.length];
    const set_name = isFixed ? fixedSets[(i / 7) % fixedSets.length] : null;
    const wtArr = def.wt;
    const base_weight_tenths = wtArr ? wtArr[i % wtArr.length] : undefined;
    const effects = [];
    if (def.kind === 'accessory' && i % 19 === 0) effects.push(minusOne());
    if (i % 3 === 0) effects.push(star(starsPool[i % starsPool.length], 80 + (i % 50)));
    benchItems.push(
      mkItem({
        uid: 10000 + i,
        stat_reqs: [6 + i % 25, 0, 0, 5 + i % 23, 0, 0, 0],
        kind: def.kind,
        category: def.cat,
        style_hint: def.style_hint ?? 'samurai',
        grace_name,
        set_name,
        base_weight_tenths,
        rarity: i % 4 === 0 ? 5 : 4,
        plus_value: 20 + (i % 30),
        effects,
      }),
    );
  }
  for (let i = 0; i < 40; i++) {
    benchItems.push(
      mkItem({
        uid: 20000 + i,
        kind: 'scroll',
        location: 'scrolls',
        category: '绘卷',
        grace_name: graces[i % graces.length],
        scroll_unlocked: i % 2 === 0,
      }),
    );
  }

  const benchReq = {
    pointBudget: { level: 500, minimums: defaultAttributes() },
    style: 'samurai',
    targets: [
      { setName: '稻荷神的恩宠', targetPieces: 7, requireEthereal: false },
      { setName: '加贺百万石的荣华', targetPieces: 5, requireEthereal: true },
      { setName: '东国无双的荣耀', targetPieces: 2, requireEthereal: false },
    ],
    allowGraceTemper: true,
    subWeaponAsPendant: true,
    agility: 'B',
    minRarity: 4,
    location: 'all',
    lockedOnly: false,
    statMode: 'any',
    pinnedSlots: {},
    preferredStars: ['武技伤害', '近距离攻击精力消耗降低'],
    attributes: baseAttrs,
    maxResults: 4,
  };
  const benchEth = solveBuild(benchItems, { ...benchReq, priorityMode: 'ethereal' }, codexSets, getStyle);
  const benchStars = solveBuild(benchItems, { ...benchReq, priorityMode: 'stars' }, codexSets, getStyle);
  for (const run of [benchEth, benchStars]) {
    assert.equal(run.truncated, false, 'large inventory should finish the primary search');
    assert.equal(run.solutions[0].etherealCount, 10, 'the earlier truncated search stopped at nine');
  }
  const benchTotalMs = benchEth.elapsedMs + benchStars.elapsedMs;
  assert.ok(benchEth.solutions.length >= 1 && benchStars.solutions.length >= 1, 'both priority modes should solve 3,540-item inventory');
  assert.ok(benchEth.solutions[0].etherealCount >= benchStars.solutions[0].etherealCount, 'ethereal mode must have >= ethereal count than stars mode');
  assert.ok(benchStars.solutions[0].preferredStarTotal >= benchEth.solutions[0].preferredStarTotal, 'stars mode must have >= preferred star count than ethereal mode');
  assert.ok(benchTotalMs < 500, `dual-mode 3,540-item solve took too long: ${benchTotalMs}ms`);
  assert.equal(benchEth.solutions[0].agility, 'B');
  const bMap = new Map(benchEth.solutions[0].activeSets.map((s) => [s.name, s]));
  assert.ok((bMap.get('稻荷神的恩宠')?.effectivePieces ?? 0) >= 7);
  assert.ok((bMap.get('加贺百万石的荣华')?.effectivePieces ?? 0) >= 5);
  assert.equal(bMap.get('加贺百万石的荣华')?.showEthereal, true);
  assert.ok((bMap.get('东国无双的荣耀')?.effectivePieces ?? 0) >= 2);
  console.log(`3,540-item dual-mode benchmark solved in ${benchTotalMs}ms (ethereal: ${benchEth.solutions[0].etherealCount} eth / ★${benchEth.solutions[0].preferredStarTotal}; stars: ${benchStars.solutions[0].etherealCount} eth / ★${benchStars.solutions[0].preferredStarTotal}).`);

  // 9. SSR smoke render of BuildSolverDialog
  const html = renderToStaticMarkup(
    createElement(BuildSolverDialog, {
      open: false,
      initialStyle: 'samurai',
      items: classicItems,
      codex: { sets: codexSets, effects: [] },
      activeDraft: createEmptyDraft('测试'),
      itemByUid: new Map(),
      scrollByKey: new Map(),
      budgetLevel: 512, minimums: defaultAttributes(),
      canPlanEquipment: true,
      getItemStyle: getStyle,
      onApply: () => {},
      onClose: () => {},
    }),
  );
  assert.ok(html.includes('智能配装求解'), 'dialog should render title');
  assert.ok(html.includes('目标恩宠 / 套装'), 'dialog should render target sets section');

  // 10. Air UI provides the reorder algorithm, controls and drag handle.
  const splHtml = renderToStaticMarkup(
    createElement(StarPriorityList, {
      items: ['武技伤害', '精力恢复速度'],
      onChange: () => {},
    }),
  );
  assert.ok(splHtml.includes('draggable="true"'), 'multi-item priority list should be draggable');
  assert.ok(splHtml.includes('武技伤害') && splHtml.includes('#1'), 'priority list should render rank and label');

  assert.match(splHtml, /aria-label="上移第2项"/);
  assert.match(splHtml, /aria-label="移除第1项"/);

  // 11. Toughness constraint, temper bridging (+8/+11), sub-weapon exclusion & diagnosis
  const editableEff = {
    slot: 2, prefix: 555, effect_id: 555, name: '体力', raw_value: 20, formatted_value: '+20',
    is_star: false, is_grace: false, is_set_bonus: false, is_fixed: false, is_tempered: false,
    is_accessory_skill: false, is_soul_core_special: false, has_flag_0x08: false,
    conflict_pool: 0, meta_b9: 0, meta_b10: 0, recognized: true,
  };
  const toughAffix = (val) => ({
    slot: 3, prefix: 60609, effect_id: 21814, name: '坚忍度', raw_value: val, formatted_value: `+${val}`,
    is_star: false, is_grace: false, is_set_bonus: false, is_fixed: false, is_tempered: false,
    is_accessory_skill: false, is_soul_core_special: false, has_flag_0x08: false,
    conflict_pool: 0, meta_b9: 0, meta_b10: 0, recognized: true,
  });
  // 5 armor pieces totaling 235 base toughness (short of A=260 by 25), all with an editable slot (temperable up to +43 -> 278!)
  const toughItems = [
    mkItem({ uid: 9001, kind: 'melee_weapon', category: '刀', grace_name: '稻荷神的恩宠', effects: [editableEff] }),
    // Sub weapon carries +50 toughness affix — must NOT count because sub-weapon passives are inactive!
    mkItem({ uid: 9002, kind: 'melee_weapon', category: '枪', grace_name: '稻荷神的恩宠', effects: [toughAffix(50)] }),
    mkItem({ uid: 9003, kind: 'armor', category: '头盔', grace_name: '稻荷神的恩宠', base_weight_tenths: 30, base_toughness: 35, effects: [editableEff] }),
    mkItem({ uid: 9004, kind: 'armor', category: '胸甲', grace_name: '稻荷神的恩宠', base_weight_tenths: 60, base_toughness: 75, effects: [editableEff] }),
    mkItem({ uid: 9005, kind: 'armor', category: '护手', grace_name: '稻荷神的恩宠', base_weight_tenths: 30, base_toughness: 35, effects: [editableEff] }),
    mkItem({ uid: 9006, kind: 'armor', category: '腿甲', grace_name: '稻荷神的恩宠', base_weight_tenths: 50, base_toughness: 55, effects: [editableEff] }),
    mkItem({ uid: 9007, kind: 'armor', category: '足具', grace_name: '稻荷神的恩宠', base_weight_tenths: 30, base_toughness: 35, effects: [editableEff] }),
    mkItem({ uid: 9008, kind: 'accessory', category: '饰品', grace_name: '稻荷神的恩宠', base_weight_tenths: 1, effects: [minusOne()] }),
  ];

  // Same grace: tier first, then Lv., then an existing 刚之深奥 for AA.
  const ultimate = { ...star('刚之深奥'), prefix: 17193 };
  const scroll = (item_id, level, effects = []) =>
    mkItem({ item_id, level, effects, kind: 'scroll', location: 'scrolls', grace_name: '稻荷神的恩宠' });
  const scrolls = [0x1e82, 0x516d, 0xe604, 0xdd82, 0xd523].map((id, i) =>
    scroll(id, 200 - i, i === 4 ? [] : [ultimate]),
  );
  const extraToughness = mkItem({ kind: 'ranged_weapon', category: '火枪', effects: [toughAffix(85)] });
  const chooseScroll = (choices, pinned = {}, priorityMode = 'ethereal') => solveBuild(
    [...toughItems, extraToughness, ...choices],
    {
      ...DEFAULT_SOLVER_CONFIG, priorityMode, toughness: 'AA', attributes: baseAttrs,
      scrollTemper:true, limits:Object.fromEntries(choices.map(it=>['scrolls:'+it.slot_index+':'+it.uid+'/ultimate',1])),
      targets: [{ setName: '稻荷神的恩宠', targetPieces: 6, requireEthereal: false }],
      pinnedSlots: { main_weapon: toughItems[0], sub_weapon: toughItems[1], ...pinned },
      allowToughnessTemper: false, maxResults: 1,
    },
    codexSets,
    getStyle,
  ).solutions[0]?.slots.scroll?.uid;
  for (let i = 1; i < scrolls.length; i++) {
    assert.equal(chooseScroll(scrolls.slice(0, i + 1)), scrolls[i].uid);
  }
  const battle = scrolls[4];
  const lowerWithUltimate = scroll(0xd523, 195, [ultimate]);
  const sameWithUltimate = scroll(0xd523, 196, [ultimate]);
  assert.equal(chooseScroll([lowerWithUltimate, battle], {}, 'stars'), battle.uid);
  assert.equal(chooseScroll([battle, sameWithUltimate]), sameWithUltimate.uid);
  assert.equal(chooseScroll(scrolls, { scroll: scrolls[2] }), scrolls[2].uid);
  const lockedBattle = scroll(0xd523, 200);
  lockedBattle.scroll_unlocked = false;
  assert.equal(chooseScroll([lockedBattle, scrolls[2]]), scrolls[2].uid);
  const offTarget = scroll(0xd523, 200);
  offTarget.grace_name = '素盏呜尊的恩宠';
  assert.equal(chooseScroll([offTarget, scrolls[2]]), scrolls[2].uid);
  extraToughness.effects = [];
  const needed = scroll(0xe604, 190, [toughAffix(85)]);
  assert.equal(chooseScroll([needed, battle]), needed.uid, 'required toughness must override scroll tier');

  // Without temper allowance, 235 < 260 fails A-toughness (even though sub weapon #9002 has +50 toughness!) and offers enable_toughness_temper
  const resToughNoTemper = solveBuild(
    toughItems,
    {
      style: 'samurai',
      targets: [{ setName: '稻荷神的恩宠', targetPieces: 6, requireEthereal: false }],
      agility: 'any',
      toughness: 'A',
      allowToughnessTemper: false,
      minRarity: 0,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: { main_weapon: toughItems[0], sub_weapon: toughItems[1] },
      preferredStars: [],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );
  assert.equal(resToughNoTemper.solutions.length, 0, '235 base toughness without temper must not reach A (260), and sub-weapon +50 must not count');
  assert.ok(
    resToughNoTemper.diagnosis.some((d) => d.action?.kind === 'enable_toughness_temper'),
    'should suggest enabling armor toughness temper to reach A toughness',
  );

  // With temper allowance, 235 + 43 = 278 >= 260 succeeds and reports exact 3 needed temper slots (legs +11, 2x +8 = +27 >= 25)
  const resToughWithTemper = solveBuild(
    toughItems,
    {
      style: 'samurai',
      targets: [{ setName: '稻荷神的恩宠', targetPieces: 6, requireEthereal: false }],
      agility: 'any',
      toughness: 'A',
      allowToughnessTemper: true,
      minRarity: 0,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: { main_weapon: toughItems[0], sub_weapon: toughItems[1] },
      preferredStars: [],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );
  assert.ok(resToughWithTemper.solutions.length >= 1, 'with armor temper allowance, 235+43=278 should reach A toughness');
  const ts = resToughWithTemper.solutions[0];
  assert.equal(ts.toughness, 235);
  assert.equal(ts.toughnessGrade, 'B');
  assert.equal(ts.toughnessTemperBonus, 43);
  assert.equal(ts.toughnessPotential, 278);
  assert.equal(ts.toughnessPotentialGrade, 'A');
  assert.deepEqual(ts.toughnessTemperNeededSlots, ['腿甲(+11)', '头盔(+8)', '胸甲(+8)']);

  // Unreachable AA (320) even with temper (278 < 320) offers relax_toughness
  const resToughUnreachable = solveBuild(
    toughItems,
    {
      style: 'samurai',
      targets: [{ setName: '稻荷神的恩宠', targetPieces: 6, requireEthereal: false }],
      agility: 'any',
      toughness: 'AA',
      allowToughnessTemper: true,
      minRarity: 0,
      location: 'all',
      lockedOnly: false,
      statMode: 'any',
      pinnedSlots: { main_weapon: toughItems[0], sub_weapon: toughItems[1] },
      preferredStars: [],
      attributes: baseAttrs,
    },
    codexSets,
    getStyle,
  );
  assert.equal(resToughUnreachable.solutions.length, 0);
  assert.ok(
    resToughUnreachable.diagnosis.some((d) => d.action?.kind === 'relax_toughness'),
    'unreachable AA toughness should offer relax_toughness diagnosis',
  );

  // S1/S4: keep a ready armor piece even if two higher +values have the same ceiling.
  const constrained = (inv, patch = {}, defs = codexSets) => solveBuild(inv, {
    ...DEFAULT_SOLVER_CONFIG, agility:'any', toughness:'A', pinnedSlots:{main_weapon:toughItems[0],sub_weapon:toughItems[1]},
    targets:[{setName:'稻荷神的恩宠',targetPieces:5,requireEthereal:false}], attributes:baseAttrs, ...patch,
  },defs,getStyle);
  const helmet = (uid,bonus) => mkItem({...toughItems[2],uid,inv_index:uid,item_id:uid,
    base_toughness:52,plus_value:bonus ? 1 : 45,effects:[bonus ? toughAffix(8) : editableEff]});
  const inv = [...toughItems.filter(i=>i.category!=='头盔'), helmet(10101,true),helmet(10102,false),helmet(10103,false)];
  const ready = constrained(inv).solutions[0];
  assert.equal(ready.slots.head.uid,10101);
  assert.equal(ready.projectedToughness,260);
  assert.deepEqual(ready.washTargets,{});
  const bases = {head:{ids:[10102],required:true}};
  // 旧模板缺省为优先选择。仅限所选时，部位内任选一种，不能退回未选的头盔。
  const ids = [10102, 10103, 10104];
  const preferredBases = normalizeSolverTemplateConfig({bases:{head:{ids}}}).bases;
  assert.deepEqual(preferredBases.head, {ids, required:false});
  assert.equal(constrained(inv,{bases:preferredBases,limits:{}}).solutions[0].slots.head.uid,10101);
  const restrictedBases = normalizeSolverTemplateConfig({bases:{head:{ids,required:true}}}).bases;
  const restricted = constrained(inv,{bases:restrictedBases,limits:{}});
  assert.equal(restricted.solutions.length,0);
  assert.equal(restricted.diagnosis.find(d => d.action?.kind === 'relax_base')?.action.slot,'head');
  assert.deepEqual(restrictedBases.head, {ids,required:true});
  const oneStar = {preferredStars:['体力'],starMinimums:{体力:1}};
  assert.equal(constrained(inv,oneStar).diagnosis.find(d => d.action?.kind === 'relax_star')?.action.name,'体力');
  const multiple = constrained(inv,{...oneStar, bases:restrictedBases, limits:{}});
  assert.ok(multiple.diagnosis.every(d => !d.action));
  const artConflict = constrained(inv,{mainWeaponEnhancedArtMode:'has'});
  assert.ok(artConflict.diagnosis.some(d=>d.action?.kind === 'relax_art'));
  assert.ok(constrained(inv,{...oneStar,mainWeaponEnhancedArtMode:'has'}).diagnosis.every(d => !d.action));
  assert.equal(constrained(inv,{bases:restrictedBases,limits:{10103:8}}).solutions[0].slots.head.uid,10103);
  assert.equal(constrained(inv,{bases,limits:{}}).solutions.length,0);
  assert.equal(constrained(inv,{bases,limits:{10102:8}}).solutions[0].washTargets.head,8);
  assert.equal(constrained(inv,{bases,immediate:true}).solutions.length,0);
  assert.equal(constrained(inv,{mainWeaponEnhancedArtMode:'has',pinnedSlots:{}}).solutions.length,0);
  assert.equal(constrained(inv,{mainWeaponEnhancedArtMode:'has'}).solutions.length,0);
  assert.equal(constrained(inv,{preferredStars:['体力'],starMinimums:{体力:1}}).solutions.length,0);
  assert.equal(constrained(inv,{nodeBudget:1}).truncated,true);
  const partial = constrained(inv, { bases, limits: { 10102: 8 }, nodeBudget: 48 });
  assert.equal(partial.truncated, false);
  assert.equal(partial.alternativesTruncated, true);
  assert.equal(partial.solutions[0].slots.head.uid, 10102);
  // 同屏对比按实物与计划洗法一起判定差异。相同槽位保持隐藏，阳魂核变化要显示。
  const { BuildCompareDialog } = await vite.ssrLoadModule('/src/components/BuildCompareDialog.tsx');
  const modified = {
    ...ready, id: 'alternative', label: '少加工', washTargets: { arms: 8 },
    temperPlans: { head: { from: '稻荷神的恩宠', to: '素盏呜尊的恩宠' } }, temperCount: 1,
    cores: { yang_1: mkItem({ kind: 'soul_core', name: '涂佛魂核' }) },
    preferredStarHits: [{ name: '武技伤害', count: 1 }], preferredStarTotal: 1,
  };
  const comparison = renderToStaticMarkup(createElement(BuildCompareDialog, {
    solutions: [ready, modified], priority: 'ethereal', selected: 0, preferredStars: ['武技伤害'],
    onClose() {}, onChoose() {},
  }));
  assert.match(comparison, /选用方案 2/);
  assert.match(comparison, /恩宠 → 素盏呜尊的恩宠/);
  assert.match(comparison, /坚忍度 \+8/);
  assert.match(comparison, /★ 武技伤害/);
  assert.match(comparison, /涂佛魂核/);
  assert.doesNotMatch(comparison, /主武器/);
  // S6: non-target set, with only one equipped piece plus the reduction accessory.
  const side = inv.map(i=>i.category==='护手'? {...i,grace_name:null,set_name:'五州二岛的太守'}:i);
  const defs = [...codexSets,{name:'五州二岛的太守',is_grace:false,bonuses:[{pieces:2,prefix:60609,raw_value:20,tier_flags:0}]}];
  assert.equal(constrained(side,{bases,limits:{}},defs).solutions[0].setToughness,20);
  assert.equal(constrained(side.filter(i=>i.kind!=='accessory'),{bases,limits:{}},defs).solutions.length,0);
  // S8: interchangeable grace assignments must not consume the physical alternative.
  const supply = [...toughItems.slice(0,7), mkItem({kind:'ranged_weapon',category:'火枪'}), helmet(10201,false)]
    .map(it=>({...it,grace_name:'素盏呜尊的恩宠'}));
  const many = constrained(supply,{toughness:'any',allowGraceTemper:true,pinnedSlots:{main_weapon:supply[0],sub_weapon:supply[1]},
    targets:['稻荷神的恩宠','大山津见的恩宠'].map(setName=>({setName,targetPieces:4,requireEthereal:false}))});
  assert.equal(new Set(many.solutions.map(s=>s.slots.head.uid)).size,2);
  // AA boundary: 125/630 is eligible, 126/630 is not. Both checks require Ultimate Stamina.
  const light = [...toughItems,scroll(0xd523,190,[ultimate])].map(i=>({...i,
    base_weight_tenths:i.kind==='armor'?24:i.kind==='accessory'?5:0}));
  const aa = {pinnedSlots:{acc_1:light[7]},powerSkill:true,agility:'AA',toughness:'any',scrollTemper:false};
  assert.equal(constrained(light,aa).solutions[0].agility,'AA');
  assert.equal(constrained(light,{...aa,powerSkill:false}).solutions.length,0);
  assert.equal(constrained(light,{...aa,attributes:{...baseAttrs,stamina:149}}).solutions.length,0);
  assert.equal(constrained(light.slice(0,-1),aa).solutions.length,0);
  assert.equal(constrained(light.map(i=>i.kind==='accessory'?{...i,base_weight_tenths:6}:i),aa).solutions.length,0);
  const cores = [1,2].map(n=>mkItem({kind:'soul_core',item_id:500+n,effects:[{...toughAffix(15),required_magic:30}]}));
  const swap = {limits:{},swapCores:true};
  assert.equal(constrained([...toughItems,...cores],swap).solutions[0].coreToughness,30);
  assert.equal(constrained([...toughItems,cores[0]],swap).solutions.length,0);
  assert.equal(constrained([...toughItems,...cores],{...swap,attributes:{...baseAttrs,magic:29}}).solutions.length,0);
  // A 敏、AA 韧、7+6。允许重分配已花的点，但不能借用精华能升到的等级。
  const minimums = { ...defaultAttributes(), heart: 6 };
  const budget = level => ({ pointBudget: { level, minimums }, attributes: { ...minimums, heart: 200 } });
  const names = ['素盏呜尊的恩宠', '天照大神的恩宠'];
  const sampleDefs = names.map((name, i) => ({ ...codexSets[0], name, set_id: 10 + i }));
  const sample = [...light, mkItem({ kind: 'ranged_weapon', category: '火枪' }),
    mkItem({ kind: 'accessory', category: '饰品', base_weight_tenths: 5 })].map((it, i) => ({
    ...it, grace_name: names[Number(i >= 6)], stat_reqs: [i === 2 ? 20 : 12, 0, 0, 10, 0, 0, 0],
    base_toughness: it.kind === 'armor' ? 64 : 0,
  }));
  const auto = {
    ...budget(200), pinnedSlots: {}, powerSkill: true, agility: 'A', toughness: 'AA',
    targets: names.map((setName, i) => ({ setName, targetPieces: 7 - i, requireEthereal: false })),
    allowGraceTemper: false, scrollTemper: false,
  };
  // 两个不同的 7 件套即使有减件也需要 12 槽，改回 7+6 才能装下。
  for (const priorityMode of ['ethereal', 'stars']) {
    const overflow = constrained(sample, {
      ...auto, priorityMode, allowGraceTemper: true,
      targets: auto.targets.map(target => ({ ...target, targetPieces: 7 })),
    }, sampleDefs);
    assert.equal(overflow.solutions.length, 0);
    assert.ok(overflow.diagnosis.some(d => d.detail.includes('12 个槽位')));
  }
  const planned = constrained(sample, auto, sampleDefs).solutions[0];
  assert.deepEqual(planned.neededAttributes, { ...minimums, body: 20, stamina: 150, strength: 10 });
  assert.equal(planned.remainingPoints, 34);
  assert.equal(planned.projectedGrade, 'AA');
  const autoComparison = renderToStaticMarkup(createElement(BuildCompareDialog, {
    solutions: [planned, { ...planned, id: 'alt', remainingPoints: 33,
      neededAttributes: { ...planned.neededAttributes, body: 21 } }], priority: 'ethereal',
    selected: 0, preferredStars: [], onClose() {}, onChoose() {},
  }));
  assert.match(autoComparison, /体20 心6 刚150.*剩余 34 点/);
  assert.match(autoComparison, /体21 心6 刚150.*剩余 33 点/);
  assert.equal(constrained(sample, { ...auto, ...budget(166) }, sampleDefs).solutions[0].remainingPoints, 0);
  for (const override of [budget(165), { statMode: 'fit_current' }, { immediate: true }]) {
    assert.equal(constrained(sample, { ...auto, ...override }, sampleDefs).solutions.length, 0);
  }
  // 即使高强化的同类件品质相同、属性门槛只高 1 点，也不能提前挤掉可穿的头盔。
  const costlyHelmets = [41001, 41002, 41003].map(uid => ({
    ...sample[2], uid, inv_index: uid, stat_reqs: [21, 0, 0, 10, 0, 0, 0], plus_value: 50,
  }));
  assert.equal(constrained([...costlyHelmets, ...sample], { ...auto, ...budget(166) }, sampleDefs)
    .solutions[0].slots.head.uid, sample[2].uid);
  const heavy = sample.map(it => it.kind === 'armor' ? { ...it, base_weight_tenths: 36 } : it);
  assert.equal(constrained(heavy, auto, sampleDefs).solutions.length, 0);
  const boosted = heavy.map((it, i) => i === 2 ? { ...it, effects: [{ ...editableEff, prefix: 46078, raw_value: 100 }] } : it);
  assert.equal(constrained(boosted, auto, sampleDefs).solutions[0].neededAttributes.stamina, 150);
  assert.equal(constrained(heavy, auto, sampleDefs.map(def => ({ ...def, bonuses: [
    { pieces: 7, prefix: 46078, raw_value: 100, tier_flags: 0 },
  ] }))).solutions[0].neededAttributes.stamina, 150);
  const insufficient = constrained(sample, { ...auto, ...budget(145) }, sampleDefs);
  assert.match(insufficient.diagnosis[0].title, /Lv.146/);
  const fixed = constrained(sample, { ...auto, attributes: baseAttrs, statMode: 'fit_current' }, sampleDefs);
  assert.equal(fixed.solutions[0].remainingPoints, undefined);
  const plainScroll = sample.map(it => it.kind === 'scroll' ? { ...it, effects: [] } : it);
  assert.equal(constrained(plainScroll, auto, sampleDefs).solutions.length, 0);
  const scrollKey = 'scrolls:' + sample[8].slot_index + ':' + sample[8].uid;
  assert.equal(constrained(plainScroll, { ...auto, scrollTemper: true,
    limits: { [scrollKey + '/ultimate']: 1 } }, sampleDefs).solutions[0].needUltimate, true);

  // 7+6、A 敏 AA 韧。防具共 305，只有绘卷能补足差额。分开检查首选和少加工。
  {
    const { materialPlan, resolveMaterials, statMaterials } = await vite.ssrLoadModule('/src/storage/materials.ts');
    const gear = sample.filter(i => i.kind !== 'scroll').map(i =>
      i.kind === 'armor' ? { ...i, base_toughness: 61 } : i);
    const low = { ...sample[8], item_id: 0xe604, level: 180, effects: [ultimate, toughAffix(15)] };
    const high = { ...sample[8], uid: 62010, slot_index: 86, level: 185, effects: [ultimate] };
    const key = 'scrolls:86:62010';
    const prepared = statMaterials('极限属性', {
      scroll_toughness_target: 18,
      slots: [{ slot_key: 'scroll', scroll_stable_key: key, item_id: high.item_id, final_raw: 0, action_hint: '洗卷' }],
    }, '武技伤害', [{ ...high, effects: [ultimate, toughAffix(13)] }]);
    assert.equal(prepared.items[0].toughness, 18);
    assert.equal(prepared.items[0].allowReplaceOtherUltimates, true);
    const req = {
      ...auto, pinnedSlots: { main_weapon: gear[0] }, scrollTemper: true,
      limits: { [key]: 20, [key + '/min']: 13, [key + '/slots']: 2 }, maxResults: 4,
    };
    const run = (other, patch = {}) => constrained([...gear, other, high], { ...req, ...patch }, sampleDefs).solutions;
    // 枚举可负担的咒与绘卷实际档位，按免洗、低洗值、少加点依次比对。
    const pair = cores.map((item, i) => ({
      ...item, name: i ? '乙' : '甲', effects: [{ ...toughAffix(15), required_magic: 17 + i * 2 }],
    }));
    const currentCores = { yang_1: pair[0], yang_2: pair[1] };
    // 咒已达标时，不能仅为少洗一件防具而更换阳魂核。两座都有原搭配时仅换必要的位置。
    {
      const { draftItemKey } = await vite.ssrLoadModule('/src/storage/builds.ts');
      const original = { yang_1: { ...pair[0], item_id: 601, effects: [] }, yang_2: { ...pair[1], item_id: 602, effects: [] } };
      for (const fixed of [false, true]) {
        const plan = (gap, armor, currentCores = original, swapCores = true) => {
          const pieces = gear.map(it => it === gear[2] ? { ...it, base_toughness: 320 - 4 * 61 - gap } : it);
          const limits = { ...req.limits, [draftItemKey(pieces[2])]: armor };
          return constrained([...pieces, high, ...pair], {
            ...req, currentCores, swapCores, limits,
            pointBudget: { level: 200, minimums: { ...minimums, magic: 19 } },
            ...(fixed ? { statMode: 'fit_current', attributes: { ...baseAttrs, magic: 19 } } : {}),
          }, sampleDefs).solutions[0];
        };
        const armor = plan(8, 8);
        assert.deepEqual(armor.cores, original);
        assert.deepEqual(armor.washTargets, { head: 8 });
        assert.equal(armor.projectedToughness, 320);
        assert.equal(plan(8, 8, {}).coreToughness, 0);
        assert.equal(plan(8, 0).coreToughness, 15);
        for (const seat of ['yang_1', 'yang_2']) {
          const fill = plan(8, 0, { [seat]: original[seat] });
          assert.equal(fill.cores[seat], original[seat]);
          assert.equal(fill.coreToughness, 15);
          assert.equal(Object.keys(fill.cores).length, 2);
        }
        // 两件可洗防具与另一对不可洗的防具互换恩宠，同一张卷下首选应保留卷词条。
        const other = [2, 6].map(i => ({
          ...gear[i], uid: gear[i].uid + 10000, slot_index: gear[i].slot_index + 100,
          grace_name: gear[8 - i].grace_name, plus_value: 99,
        }));
        const limits = { ...req.limits, [draftItemKey(gear[2])]: 8, [draftItemKey(gear[6])]: 8 };
        const configs = { ...req, limits, swapCores: false, currentCores: {}, maxResults: 1,
          ...(fixed ? { statMode: 'fit_current', attributes: { ...baseAttrs, magic: 19 } } : {}) };
        const choose = inv => constrained([...inv, high], configs, sampleDefs).solutions[0];
        assert.equal(choose([...gear.filter((_, i) => i !== 2 && i !== 6), ...other]).washTargets.scroll, 15);
        assert.deepEqual(choose([...other, ...gear]).washTargets, { head: 8, feet: 8 });
        assert.equal(plan(8, 8, currentCores).coreToughness, 30);
        assert.deepEqual(plan(8, 8, currentCores).washTargets, {});
        const single = plan(23, 8);
        assert.equal(single.coreToughness, 15);
        assert.deepEqual(single.washTargets, { head: 8 });
        assert.equal(plan(24, 8).coreToughness, 30);
        assert.equal(plan(23, 8, original, false).washTargets.scroll, 15);
        assert.deepEqual(plan(39, 8).washTargets, { head: 8, scroll: 13 });
      }
    }
    for (const base of [272, 287, 291, 305, 310, 320]) {
      const pieces = gear.map(it => it === gear[2] ? { ...it, base_toughness: base - 4 * 61 } : it);
      const inventory = [...pieces, high, ...pair];
      for (const level of [166, 177, 178, 179, 180, 200]) {
        const feasible = [];
        for (let magic = 5; magic <= 5 + level - 166; magic++) {
          const bonus = Number(magic >= 17) * 15 + Number(magic >= 19) * 15;
          for (const roll of [0, 13, 14, 15, 16, 17, 18, 19, 20]) {
            if (base + bonus + roll >= 320) feasible.push({ magic, roll });
          }
        }
        const expected = feasible.sort((a, b) => a.roll - b.roll || a.magic - b.magic)[0];
        for (const mode of [{ swapCores: true }, { swapCores: false, currentCores }]) {
          const config = { ...req, ...budget(level), ...mode };
          const [top] = constrained(inventory, config, sampleDefs).solutions;
          assert.deepEqual(top && { magic: top.neededAttributes.magic, roll: top.washTargets.scroll ?? 0 },
            expected, JSON.stringify({ base, level, swap: mode.swapCores }));
          if (expected?.magic === 17) assert.equal(describeCoreToughness(top, 19), '阳魂核 +15（甲）');
          if (base === 272 && level === 180) {
            const off = constrained(inventory, { ...config, scrollTemper: false }, sampleDefs);
            assert.equal(off.solutions.length, 0);
            assert.ok(!off.diagnosis.some(d => d.action?.kind === 'cores'));
            assert.match(off.diagnosis.find(d => d.action?.kind === 'scroll').detail, /阳魂核 \+30.*302.*320.*18 点/);
          }
        }
      }
    }
    for (const priorityMode of ['stars', 'ethereal']) {
      for (const other of [low, { ...low, item_id: high.item_id, level: 184 }]) {
        const [top, cheaper] = run(other, { priorityMode });
        assert.equal(top.slots.scroll, high);
        assert.equal(top.washTargets.scroll, 15);
        assert.equal(top.projectedToughness, 320);
        assert.equal(cheaper.label, '少加工');
        assert.equal(cheaper.slots.scroll, other);
      }
    }
    // 同档同级、同有刚之深奥时，槽号靠前不能盖过免洗。
    const equal = { ...low, item_id: high.item_id, level: high.level, slot_index: 98 };
    assert.equal(run(equal)[0].slots.scroll, equal);
    assert.equal(run(low, { scrollTemper: false })[0].slots.scroll, low);
    assert.equal(run(low, { limits: { [key]: 14 } })[0].slots.scroll, low);
    const plan = materialPlan('配装', run(low)[0]);
    const target = plan.items.find(i => i.slot === 'scroll');
    assert.equal(target.allowReplaceOtherUltimates, true);
    const shared = { ...plan, items: [{ ...target, allowReplaceOtherUltimates: undefined }] };
    for (const plans of [[plan, shared], [shared, plan]]) {
      const group = resolveMaterials(plans, [...gear, high]).find(g => g.target.slot === 'scroll');
      assert.ok(!group.target.allowReplaceOtherUltimates);
    }
    // 显式偏好仍优先。需要同时补刚之深奥和坚忍度时必须有两个可替换槽。
    const preferred = { ...low, effects: [...low.effects, star('武技伤害')] };
    assert.equal(run(preferred, { preferredStars: ['武技伤害'] })[0].slots.scroll, preferred);
    high.effects = [];
    const noWash = { ...low, effects: [ultimate] };
    const mid = { ...high, level: 184, uid: 62011, slot_index: 87 };
    const aaOnly = constrained([...gear, high, mid, noWash], {
      ...req, clanToughness: 15, limits: { [key + '/ultimate']: 1, 'scrolls:87:62011/ultimate': 1 },
    }, sampleDefs).solutions;
    assert.equal(aaOnly[0].slots.scroll, high);
    assert.equal(aaOnly.find(s => s.label === '少加工')?.slots.scroll?.uid, noWash.uid);
    assert.equal(run(low, { limits: { ...req.limits, [key + '/ultimate']: 1, [key + '/slots']: 1 } })[0].slots.scroll, low);
    assert.equal(run(low, { limits: { ...req.limits, [key + '/ultimate']: 1 } })[0].needUltimate, true);
  }

  // 同神宝、同星号、同强化时，装备等级应先于背包位置。包含配对槽位及候选裁剪。
  for (const [slot, index] of [['main_weapon', 0], ['head', 2], ['acc_1', 7], ['ranged', 9]]) {
    const original = sample[index];
    const higher = { ...original, uid: 63000 + index, inv_index: 63000 + index,
      location: 'storehouse', level: original.level + 1 };
    const pinnedSlots = { main_weapon: sample[0], sub_weapon: sample[1], acc_2: sample[10] };
    delete pinnedSlots[slot];
    const top = constrained([...sample, higher], { ...auto, pinnedSlots, maxResults: 1 }, sampleDefs).solutions[0];
    assert.equal(top.slots[slot], higher, slot);
  }

  // 咒只补到能支撑坚忍度的最低档。更高的词条不能挤掉点数够用的组合。
  const costlyCore = mkItem({ kind: 'soul_core', effects: [{ ...toughAffix(50), required_magic: 100 }] });
  for (const mode of [swap, { limits: {}, swapCores: false, currentCores: { yang_1: cores[0], yang_2: cores[1] } }]) {
    const inventory = [...toughItems, ...cores, costlyCore];
    const solved = constrained(inventory, { ...mode, ...budget(100) }).solutions[0];
    assert.equal(solved.neededAttributes.magic, 30);
    assert.equal(solved.remainingPoints, 74);
    assert.equal(constrained(inventory, { ...mode, ...budget(25) }).solutions.length, 0);
  }

  const rollback = constrained([...toughItems, ...cores, costlyCore], { ...budget(26), ...swap,
    currentCores: { yang_1: costlyCore }, draftSlots: { head: toughItems[2] },
  });
  assert.ok(rollback.solutions.length);
  for (const result of rollback.solutions) {
    assert.equal(result.remainingPoints, 0);
    assert.equal(result.neededAttributes.magic, 30);
    assert.ok(!Object.values(result.cores).includes(costlyCore));
  }

  // 独立枚举 32 种防具组合与全部可选刚值，核对等级剪枝、敏捷边界和神宝优先级。
  const { baseWeightCapacity } = await vite.ssrLoadModule('/src/storage/growth.ts');
  for (const [style, agility, baseWeight] of [['samurai', 'A', 28], ['samurai', 'AA', 19], ['ninja', 'B', 27]]) {
    const pairs = toughItems.slice(2, 7).map((it, i) => [0, 1].map(option => mkItem({
      ...it, uid: 40000 + i * 2 + option, inv_index: 40000 + i * 2 + option, rarity: option ? 5 : 4,
      effects: [], style_hint: style, base_weight_tenths: baseWeight + option * 7,
      base_toughness: 48 + option * 8, stat_reqs: [option ? 10 + i * 5 : 7, 0, 0, 0, 0, 0, 0],
    })));
    const all = [...pairs.flat(), scroll(0xd523, 190, [ultimate])];
    const feasible = [];
    for (let n = 0; n < 32; n++) {
      const gear = pairs.map((pair, i) => pair[(n >> i) & 1]);
      if (gear.reduce((v, it) => v + it.base_toughness, 0) < 260) continue;
      const weight = gear.reduce((v, it) => v + it.base_weight_tenths, 0);
      const body = Math.max(...gear.map(it => it.stat_reqs[0]));
      for (let stamina = agility === 'AA' ? 150 : 5; stamina <= 200; stamina++) {
        const limit = Math.round(baseWeightCapacity(stamina, style) * 1.1);
        if (agility === 'AA' ? weight * 5 >= limit : weight * 10 > limit * (agility === 'A' ? 3 : 7)) continue;
        feasible.push({ level: stamina + body - 9, stamina, weight, count: gear.filter(i => i.rarity === 5).length });
        break;
      }
    }
    assert.ok(feasible.length);
    for (const level of [10, 50, 100, 145, 160, 165, 170, 180, 200, 225]) {
      const result = constrained(all, { ...budget(level), style, agility, pinnedSlots: {}, powerSkill: true, limits: {},
        targets: [{ setName: '稻荷神的恩宠', targetPieces: 6, requireEthereal: false }] });
      const best = result.solutions[0];
      assert.equal(result.truncated, false);
      assert.equal(best ? best.etherealCount - 1 : -1,
        Math.max(-1, ...feasible.filter(f => f.level <= level).map(f => f.count)), agility + ' Lv.' + level);
      if (best) assert.equal(best.neededAttributes.stamina, feasible.find(f => f.weight === best.weightTenths).stamina);
    }
  }

  const config = normalizeSolverTemplateConfig({...DEFAULT_SOLVER_CONFIG,...aa,bases,preferredStars:['体力'],starMinimums:{体力:2}});
  assert.deepEqual(config.bases,bases);
  assert.equal(config.starMinimums['体力'],2);
  assert.equal(config.agility,'AA');

  // Independent enumeration of 32 tiny inventories, including exact 20% and 30% boundaries.
  for (let mask=0; mask<32; mask++) {
    const pairs = toughItems.slice(2,7).map((it,i)=>[0,1].map(option=>mkItem({...it,
      uid:30000+i*2+option, inv_index:30000+i*2+option, rarity:option?5:4, effects:[],
      base_weight_tenths:(mask&1?20:32) + option*6,
      base_toughness: (mask&4 ? 43 : 48) + option*7 + (i===1?mask%7:0),
    })));
    const cap = mask&2 ? 125 : 189;
    const min = mask&8 ? 320 : 260;
    const clanToughness = mask&16 ? 52 : 0;
    let oracle=-1;
    for (let n=0; n<32; n++) {
      const gear = pairs.map((p,i)=>p[(n>>i)&1]);
      const wt = gear.reduce((v,i)=>v+i.base_weight_tenths,0);
      const t = gear.reduce((v,i)=>v+i.base_toughness,clanToughness);
      if (wt<=cap && t>=min) oracle=Math.max(oracle,gear.filter(i=>i.rarity===5).length);
    }
    const small = constrained([...pairs.flat(), scroll(0xd523,190,[ultimate])], {
      pinnedSlots:{},agility:mask&2?'AA':'A',toughness:mask&8?'AA':'A',
      immediate:true,powerSkill:true,clanToughness,limits:{},
    });
    assert.equal(small.truncated,false);
    assert.equal(small.solutions[0] ? small.solutions[0].etherealCount-1 : -1,oracle,'oracle '+mask);
  }

  // 加权分会把高强化的无星装备排在低强化的星号装备前，不能据此预先删掉后者。
  const helmets = [50, 49, 1].map((plus_value, i) => mkItem({
    ...helmet(12000 + i, false), plus_value, effects: i === 2 ? [star('武技伤害')] : [],
  }));
  const quality = constrained([...toughItems.filter(it => it.category !== '头盔'), ...helmets], { toughness: 'any' });
  assert.equal(quality.solutions[0].slots.head.uid, 12002);
  assert.equal(quality.truncated, false);
  assert.equal(quality.alternativesTruncated, false);

  // 逐套穷举 6^5 个组合，独立核对硬条件、两种优先级和加工代价。副套装只要一件
  // 配合减件饰品即可激活。每个非套装防具都能洗成目标恩宠。
  let seed = 7321;
  function draw(n) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return (seed >>> 8) % n;
  }
  const compare = (a, b) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
    return 0;
  };
  const preferred = ['武技精力伤害', '武技伤害'];
  const inari = '稻荷神的恩宠';
  const sideSet = '五州二岛的太守';
  for (let test = 0; test < 64; test++) {
    const limits = {};
    const choices = toughItems.slice(2, 7).map((base, slot) => Array.from({ length: 6 }, (_, i) => {
      const uid = 40000 + 6 * slot + i;
      limits[uid] = draw(3) ? (slot === 3 ? 11 : 8) : 0;
      const set_name = draw(6) ? null : sideSet;
      return mkItem({
        ...base, uid, inv_index: uid, item_id: uid, set_name, rarity: 4 + draw(2),
        grace_name: set_name ? null : draw(2) ? inari : '素盏呜尊的恩宠',
        base_weight_tenths: 24 + draw(27), base_toughness: 32 + draw(33),
        plus_value: draw(51), effects: [star([...preferred, '体力'][draw(3)])],
      });
    }));
    const reduction = test % 2;
    const accessory = { ...toughItems[7], effects: reduction ? [minusOne()] : [], grace_name: null };
    const minHits = test % 3;
    const candidates = [];
    for (let n = 0; n < 6 ** 5; n++) {
      const gear = choices.map((group, i) => group[Math.floor(n / 6 ** i) % 6]);
      if (gear.reduce((sum, it) => sum + it.base_weight_tenths, 1) > 189) continue;
      const hits = preferred.map(name => gear.filter(it => it.effects[0].name === name).length);
      if (hits[0] < minHits) continue;
      const sides = gear.filter(it => it.set_name === sideSet).length;
      if (5 - sides + reduction < 5) continue;
      const tempers = Math.max(0, 5 - reduction - gear.filter(it => it.grace_name === inari).length);
      let gap = 260 - gear.reduce((sum, it) => sum + it.base_toughness, sides + reduction >= 2 ? 20 : 0);
      let washes = 0;
      for (const gain of gear.map(it => limits[it.uid]).sort((a, b) => b - a)) {
        if (gap <= 0 || !gain) break;
        gap -= gain;
        washes++;
      }
      if (gap > 0) continue;
      const eth = 1 + gear.filter(it => it.rarity === 5).length;
      const stars = [hits.filter(Boolean).length, ...hits];
      const plus = gear.reduce((sum, it) => sum + it.plus_value, accessory.plus_value);
      candidates.push([...(test & 2 ? [...stars, eth] : [eth, ...stars]), -washes, -tempers, plus]);
    }
    const exhaustive = constrained([...choices.flat(), accessory], {
      pinnedSlots: {}, powerSkill: true, agility: 'A', limits, allowGraceTemper: true,
      preferredStars: preferred, starMinimums: { [preferred[0]]: minHits },
      priorityMode: test & 2 ? 'stars' : 'ethereal', maxResults: test & 4 ? 4 : 1,
    }, defs);
    assert.equal(exhaustive.truncated, false);
    const top = exhaustive.solutions[0];
    assert.equal(!!top, !!candidates.length, 'feasibility ' + test);
    if (!top) continue;
    const hits = preferred.map(name => top.preferredStarHits.find(hit => hit.name === name)?.count ?? 0);
    const stars = [hits.filter(Boolean).length, ...hits];
    const actual = [...(test & 2 ? [...stars, top.etherealCount] : [top.etherealCount, ...stars]),
      -top.toughnessTemperNeededSlots.length, -top.temperCount, top.totalPlus];
    assert.deepEqual(actual, candidates.sort((a, b) => compare(b, a))[0], 'rank ' + test);
  }

  // Template config description & normalization preserves toughness
  const normTough = normalizeSolverTemplateConfig({ ...DEFAULT_SOLVER_CONFIG, toughness: 'A', allowToughnessTemper: false });
  assert.equal(normTough.toughness, 'A');
  assert.equal(normTough.allowToughnessTemper, false);
  assert.ok(describeSolverConfig(normTough).includes('A韧'));

  console.log('Build solver regression, toughness constraints & brute-force oracle checks passed.');
} finally {
  await vite.close();
}
