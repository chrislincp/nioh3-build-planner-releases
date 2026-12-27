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
    DEFAULT_SOLVER_CONFIG,
    normalizeSolverTemplateConfig,
    loadSolverTemplates,
    saveSolverTemplates,
    upsertSolverTemplate,
    deleteSolverTemplate,
    describeSolverConfig,
  } = await vite.ssrLoadModule('/src/storage/buildSolver.ts');
  const { defaultAttributes, createEmptyDraft, computeDraftActiveSets } = await vite.ssrLoadModule('/src/storage/builds.ts');
  const { BuildSolverDialog } = await vite.ssrLoadModule('/src/components/BuildSolverDialog.tsx');
  const { StarPriorityList, reorderPriorityList } = await vite.ssrLoadModule('/src/components/StarPriorityList.tsx');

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
      maxCharLevel: 512,
      canPlanEquipment: true,
      getItemStyle: getStyle,
      onApply: () => {},
      onClose: () => {},
    }),
  );
  assert.ok(html.includes('智能配装求解'), 'dialog should render title');
  assert.ok(html.includes('目标恩宠 / 套装'), 'dialog should render target sets section');

  // 10. StarPriorityList reorder logic & SSR render
  assert.deepEqual(reorderPriorityList(['A', 'B', 'C', 'D'], 3, 0), ['D', 'A', 'B', 'C']);
  assert.deepEqual(reorderPriorityList(['A', 'B', 'C', 'D'], 0, 2), ['B', 'C', 'A', 'D']);
  assert.deepEqual(reorderPriorityList(['A', 'B', 'C'], 1, 1), ['A', 'B', 'C']);
  const splHtml = renderToStaticMarkup(
    createElement(StarPriorityList, {
      items: ['武技伤害', '精力恢复速度'],
      onChange: () => {},
    }),
  );
  assert.ok(splHtml.includes('data-draggable="true"'), 'multi-item priority list should be draggable');
  assert.ok(splHtml.includes('武技伤害') && splHtml.includes('#1'), 'priority list should render rank and label');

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

  // Template config description & normalization preserves toughness
  const normTough = normalizeSolverTemplateConfig({ ...DEFAULT_SOLVER_CONFIG, toughness: 'A', allowToughnessTemper: false });
  assert.equal(normTough.toughness, 'A');
  assert.equal(normTough.allowToughnessTemper, false);
  assert.ok(describeSolverConfig(normTough).includes('A韧'));

  console.log('Build solver regression, toughness constraints & brute-force oracle checks passed.');
} finally {
  await vite.close();
}
