// Run with node scripts/test-builds.mjs. Does not access any real saves or browser storage.
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
};
const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
});
try {
  const {
    createEmptyDraft, loadBuildLibrary, loadSavedBuildLibrary, saveBuildLibrary, savedOnlyLibrary,
    importableBuilds, clearLegacyBuilds, nativeCapacity, indexDraftItems,
    createDraftFromCurrentEquipped, createDraftFromNativeSet, planStatus, assignEquipSlot,
  } = await vite.ssrLoadModule('/src/storage/builds.ts');
  {
    const {copyDraft, itemIdentity, loadAssumptions, saveAssumptions} = await vite.ssrLoadModule('/src/storage/builds.ts');
    const {draftMaterials, retainTargets, resolveMaterials} = await vite.ssrLoadModule('/src/storage/materials.ts');
    const {activeTiers,comparisonRows,shareBuild,styleSummary,swapWarnings,gearChanges} = await vite.ssrLoadModule('/src/storage/buildComparison.ts');
    const unknownSet = {displayName:'未收录套装', def:null, equippedPieces:5};
    assert.deepEqual(activeTiers([{...unknownSet, effectivePieces:6}]), ['未收录套装（实穿5件，减件后按6件估算，效果待核对）']);
    assert.deepEqual(activeTiers([{...unknownSet, effectivePieces:5}]), ['未收录套装（实穿5件，效果待核对）']);
    const prefs = {powerSkill:true, clanToughness:7};
    assert.ok(saveAssumptions('alice', prefs));
    assert.deepEqual(loadAssumptions('alice'),prefs);
    assert.deepEqual(loadAssumptions('bob'),{powerSkill:false,clanToughness:0});
    const gear = {uid:998822, inv_index:13456, kind:'armor', category:'头盔', name:'测试头盔', item_id:92233,
      grace_name:'甲', stat_reqs:[], level:190, base_weight_tenths:45, base_toughness:15, effects:[]};
    const body = {...gear, uid:998823, item_id:92234, category:'胸甲', name:'测试胸甲'};
    const items = [gear,body];
    const draft = createEmptyDraft('private-name');
    draft.note = 'C:/secret/save';
    draft.samurai = {head:gear.uid,chest:body.uid};
    draft.identities = Object.fromEntries(items.map(it=>[it.uid,itemIdentity(it)]));
    const goal = {name:gear.name,slot:'head',key:String(gear.uid),identity:itemIdentity(gear),grace:'乙'};
    draft.targets = {samurai:[goal]};
    assert.ok(saveBuildLibrary({plans:[{draft,saved:draft}],activeId:draft.id},'alice'));
    const loaded = loadSavedBuildLibrary('alice').plans[0].draft;
    assert.deepEqual(loaded.targets,draft.targets);
    assert.equal(loadSavedBuildLibrary('bob').plans.length,0);
    const copy = copyDraft(loaded,'copy');
    copy.targets.samurai[0].grace='丙';
    assert.ok(resolveMaterials([...draftMaterials(loaded),...draftMaterials(copy)], items)[0].conflict);
    assert.deepEqual(resolveMaterials(draftMaterials(loaded),items)[0].tasks,['乙']);
    assert.equal(resolveMaterials(draftMaterials(loaded),[{...gear,item_id:12}])[0].item,undefined);
    assert.equal(draftMaterials(retainTargets({...loaded,identities:{}})).length,0);
    const current = comparisonRows(loaded, items, [], prefs, [], 'samurai');
    assert.ok(current.get('武士 · 头盔').includes('测试头盔'));
    assert.ok(!current.has('忍者 · 负重 / 坚忍') && !current.has('待加工'));
    assert.ok(current.get('武士 · 头盔').includes('甲') && !current.get('武士 · 头盔').includes('乙'));
    const missing = comparisonRows(loaded, [body], [], prefs, [], 'samurai');
    assert.match(missing.get('武士 · 负重 / 坚忍'),/待核对/);
    const removed = retainTargets({...loaded,samurai:{chest:body.uid}});
    assert.equal(draftMaterials(removed).length,0);
    const sets = [{name:'甲',set_id:1,is_grace:true,bonuses:[{pieces:2,tier_flags:0,name:'体力',prefix:1,raw_value:10}]}];
    const text = shareBuild(comparisonRows(loaded,items,sets,prefs));
    assert.match(text,/测试头盔/);
    assert.match(text,/待加工/);
    assert.doesNotMatch(text,/secret|private-name|alice|998822|13456|92233/);
    assert.ok(!text.includes(draft.id));
    const summary = d=>styleSummary(d,'samurai',new Map(items.map(it=>[it.uid,it])),null,sets,prefs);
    const full = summary(loaded);
    assert.deepEqual(swapWarnings(full,summary(removed)),['失去 甲 2件效果']);
    assert.deepEqual(swapWarnings(summary(removed),full),[]);
    assert.deepEqual(swapWarnings(full,{...full,weightTenths:91,toughnessValue:35}),[]);
    const high = {...full,agility:'AA',toughnessGrade:'A'};
    const low = {...full,agility:'A',toughnessGrade:'B'};
    assert.deepEqual(swapWarnings(high,low),['敏捷 AA → A','坚忍 A → B']);
    assert.deepEqual(swapWarnings(low,high),[]);
    assert.deepEqual(swapWarnings(high,{...low,agility:null}),['坚忍 A → B']);
    assert.deepEqual(swapWarnings(high,{...low,missing:true}),[]);
    const armorSets = [{...sets[0],is_grace:false,bonuses:[...sets[0].bonuses,{pieces:2,tier_flags:1,name:'神宝追加',prefix:2,raw_value:10}]}];
    const withRarity = (rarity,defs) => styleSummary(loaded,'samurai',new Map(items.map(it=>[it.uid,{
      ...it,grace_name:null,set_name:'甲',rarity:it===gear?rarity:5,
    }])),null,defs,prefs,'verified');
    assert.deepEqual(swapWarnings(withRarity(5,armorSets),withRarity(4,armorSets)),['失去 甲 2件（神宝）效果']);
    assert.deepEqual(withRarity(5,[]).tiers,[]);
    assert.deepEqual(gearChanges(summary(loaded),summary(removed)), {stats:'负重 -4.5　坚忍 -15',lost:['甲 2件'],gained:[]});
    assert.deepEqual(gearChanges(summary(removed),summary(loaded)), {stats:'负重 +4.5　坚忍 +15',lost:[],gained:['甲 2件']});
    assert.equal(gearChanges({...summary(removed),missing:true},summary(loaded)),null);
    assert.equal(summary(loaded).load.startsWith('9.0/'),true);
    assert.equal(summary(removed).toughness.startsWith('22 '),true);
  }
  const { changeSoulCore, applyYangCores } = await vite.ssrLoadModule('/src/storage/soulCores.ts');

  const { resolveSoulTarget } = await vite.ssrLoadModule('/src/storage/soulTargetRange.ts');
  const range = (rows, min = '', max = '') => resolveSoulTarget({
    option: {
      group_key: 1, max_formatted_value: rows.at(-1)[1],
      values: rows.map(([raw_value, label]) => ({ raw_value, label })),
    },
    min, max,
  });
  const damage = [[8, '+0.8%'], [82, '+8.2%'], [83, '+8.3%'], [84, '+8.4%']];
  assert.equal(range(damage).hint, '+0.8%、+8.2% ～ +8.4%');
  assert.equal(range(damage, '8.2', '8.3').target.max_raw_value, 83);
  assert.equal(range(damage, '8.2').target.max_raw_value, null);
  assert.equal(range(damage, '1', '8').error, '该范围内没有可洗出的数值');
  assert.equal(range(damage, '8.3', '8.2').error, '下限不能高于上限');
  assert.ok(range(damage, '8.25').error);
  assert.equal(range([[55, '-5.5%']], '5.5').target.min_raw_value, 55);
  assert.equal(range([[25, '+25']], '25').target.min_raw_value, 25);
  assert.ok(range([[25, '+25']], '24.9').error);
  assert.equal(range([[1, '']]).highest, '');
  const grade = range([[1, 'A+'], [2, 'AA-'], [3, 'AA-']], 'AA-', 'AA-');
  assert.deepEqual(grade.grades, ['A+', 'AA-']);
  assert.deepEqual(grade.target, { group_key: 1, min_raw_value: 2, max_raw_value: 3 });

  const plans = Array.from({ length: 101 }, (_, i) => ({ draft: createEmptyDraft(String(i)), saved: null }));
  const original = JSON.stringify([plans[0].draft]);
  storage.set('nioh3_build_drafts_v1', original);
  assert.equal(loadBuildLibrary().plans.length, 1);
  assert.equal(loadBuildLibrary('A').plans.length, 0);
  assert.ok(saveBuildLibrary({ plans, activeId: plans[100].draft.id }, 'A'));
  assert.equal(loadBuildLibrary('A').plans.length, 101);
  assert.equal(loadBuildLibrary('B').plans.length, 0);
  assert.equal(storage.get('nioh3_build_drafts_v1'), original);

  // Unsaved drafts (saved === null) are excluded from savedOnlyLibrary / loadSavedBuildLibrary / importableBuilds
  assert.equal(loadSavedBuildLibrary('A').plans.length, 0);
  const unsavedGlobal = createEmptyDraft('temp-offline');
  const savedGlobal = createEmptyDraft('saved-offline');
  assert.ok(saveBuildLibrary({
    plans: [
      { draft: unsavedGlobal, saved: null },
      { draft: savedGlobal, saved: savedGlobal },
    ],
    activeId: unsavedGlobal.id,
  }));
  const imported = importableBuilds([]);
  assert.equal(imported.length, 1);
  assert.equal(imported[0].draft.id, savedGlobal.id);
  assert.ok(clearLegacyBuilds());
  assert.equal(importableBuilds([]).length, 0);
  const mixed = savedOnlyLibrary({
    plans: [
      { draft: unsavedGlobal, saved: null },
      { draft: { ...savedGlobal, name: 'edited-unsaved' }, saved: savedGlobal },
    ],
    activeId: unsavedGlobal.id,
  });
  assert.equal(mixed.plans.length, 1);
  assert.equal(mixed.plans[0].draft.name, 'saved-offline');

  const removed = new Set([1, 3]);
  const edits = [{ action: 'rename', index: 0 }, { action: 'overwrite', index: 2 }];
  assert.equal(nativeCapacity(5, [5, 6], removed, edits).count, 3);
  assert.equal(nativeCapacity(5, [5, 6], removed, edits).available, 5);
  assert.equal(nativeCapacity(20, [], removed, edits).available, 1);
  edits.push({ action: 'create', index: 1 });
  assert.equal(nativeCapacity(20, [], removed, edits).available, 3);
  edits.push({ action: 'create', index: 3 });
  assert.equal(nativeCapacity(20, [], removed, edits).count, 20);
  assert.equal(nativeCapacity(20, [], removed, edits).available, undefined);

  const weapon = { uid: 42, inv_index: 3, item_id: 16, equipped_samurai_slot: '主武器', location: 'backpack' };
  const scroll = { uid: 42, inv_index: 7, item_id: 31, slot_index: 2, kind: 'scroll', location: 'scrolls' };
  const items = [weapon, scroll];
  const matched = { ...weapon, slot_label: '主武器', style: 'samurai', set_slot: 0, inv_index: 0, resolved_inv_index: 3 };
  const painting = { ...scroll, slot_label: '绘卷', style: 'samurai', set_slot: 10, resolved_inv_index: 7 };
  assert.equal(createDraftFromCurrentEquipped(items, [], null).samuraiScrollKey, null);
  const draft = createDraftFromCurrentEquipped(items, [{ items: [matched, painting] }], null);
  assert.ok(saveBuildLibrary({ plans: [{ draft, saved: draft }], activeId: draft.id }, 'B'));
  const [plan] = loadBuildLibrary('B').plans;
  assert.equal(planStatus(plan), '已保存');
  const { identities } = plan.draft;
  assert.equal(indexDraftItems(identities, items).itemByUid.get(42), weapon);
  assert.equal(indexDraftItems(identities, items).scrollByKey.get(draft.samuraiScrollKey), scroll);
  assert.equal(indexDraftItems(identities, [{ ...weapon, inv_index: 5 }]).itemByUid.size, 0);
  assert.equal(indexDraftItems(identities, [{ ...scroll, item_id: 12 }]).scrollByKey.size, 0);
  assert.equal(indexDraftItems(undefined, items).itemByUid.size, 0);
  const stale = { ...weapon, uid: 99, slot_label: '主武器', style: 'samurai' };
  const copy = createDraftFromNativeSet({ items: [stale], soul_cores: [] }, items, 'copy');
  assert.equal(copy.samurai.main_weapon, -1);
  const restored = createDraftFromNativeSet({ items: [matched, painting], soul_cores: [] }, items, 'recovered');
  assert.equal(restored.samurai.main_weapon, 42);
  assert.equal(restored.samuraiScrollKey, draft.samuraiScrollKey);
  assert.equal(restored.identities['42'], '3:16');
  const missing = createDraftFromNativeSet({ items: [{ ...matched, uid: 99 }, { ...painting, resolved_inv_index: null }],
    soul_cores: [{ ...matched, resolved_inv_index: null }] }, items, 'missing');
  assert.ok(saveBuildLibrary({ plans: [{ draft: missing, saved: missing }], activeId: missing.id }, 'C'));
  const reloaded = loadBuildLibrary('C').plans[0].draft;
  assert.equal(reloaded.samurai.main_weapon, -1);
  assert.equal(reloaded.samuraiScrollKey, 'missing');
  assert.deepEqual(Object.values(reloaded.soulCores), [-1]);

  // Duplicate-slot prevention: equipment swap/move within same style, cross-style sharing preserved
  const swordA = { uid: 101, kind: 'melee_weapon', category: '刀' };
  const swordB = { uid: 102, kind: 'melee_weapon', category: '双刀' };
  const accA = { uid: 201, kind: 'accessory', category: '饰品' };
  const accB = { uid: 202, kind: 'accessory', category: '饰品' };
  const gearMap = new Map([swordA, swordB, accA, accB].map(x => [x.uid, x]));

  let equipDraft = createEmptyDraft('dup-test');
  equipDraft = assignEquipSlot(equipDraft, 'samurai', 'main_weapon', swordA, gearMap);
  equipDraft = assignEquipSlot(equipDraft, 'samurai', 'sub_weapon', swordB, gearMap);
  // Picking swordA into sub_weapon swaps swordB into main_weapon
  equipDraft = assignEquipSlot(equipDraft, 'samurai', 'sub_weapon', swordA, gearMap);
  assert.equal(equipDraft.samurai.sub_weapon, 101);
  assert.equal(equipDraft.samurai.main_weapon, 102);

  // Moving accA from acc_1 to empty acc_2 vacates acc_1
  equipDraft = assignEquipSlot(equipDraft, 'samurai', 'acc_1', accA, gearMap);
  equipDraft = assignEquipSlot(equipDraft, 'samurai', 'acc_2', accA, gearMap);
  assert.equal(equipDraft.samurai.acc_1, undefined);
  assert.equal(equipDraft.samurai.acc_2, 201);

  // Cross-style sharing of accA is still allowed (Samurai + Ninja independent groups)
  equipDraft = assignEquipSlot(equipDraft, 'ninja', 'acc_1', accA, gearMap);
  assert.equal(equipDraft.samurai.acc_2, 201);
  assert.equal(equipDraft.ninja.acc_1, 201);

  // Missing ref (-1) is never swapped into previous slot
  equipDraft.samurai.acc_1 = -1;
  equipDraft = assignEquipSlot(equipDraft, 'samurai', 'acc_1', accA, gearMap);
  assert.equal(equipDraft.samurai.acc_1, 201);
  assert.equal(equipDraft.samurai.acc_2, undefined);

  // Soul core dedup & swap across yang/yin seats + shortcut talisman cleanup
  const coreA = {
    uid: 301, kind: 'soul_core', name: '火车',
    soul_core: { yang: { name: '使役符·火车' }, yin: { name: '火弹符' } },
  };
  const coreB = {
    uid: 302, kind: 'soul_core', name: '独脚多多良',
    soul_core: { yang: { name: '使役符·独脚多多良' }, yin: { name: '禁火符' } },
  };
  const coreMap = new Map([[301, coreA], [302, coreB]]);
  let coreDraft = createEmptyDraft('core-test');
  coreDraft = changeSoulCore(coreDraft, 'yang_1', coreA, coreMap);
  coreDraft = changeSoulCore(coreDraft, 'yin_1', coreB, coreMap);
  coreDraft.shortcuts[0] = ['使役符·火车', '禁火符', '仙药', null];
  // Swap coreB into yang_1 -> coreA moves to yin_1; both 使役符·火车 and 禁火符 lose their source and are cleared
  const moved = applyYangCores(coreDraft,{yang_1:302,yang_2:301},coreMap);
  assert.equal(moved.soulCores.yin_1,undefined);
  assert.deepEqual(moved.shortcuts[0],['使役符·火车', null, '仙药', null]);
  assert.equal(coreDraft.soulCores.yin_1,302);
  coreDraft = changeSoulCore(coreDraft, 'yang_1', coreB, coreMap);
  assert.equal(coreDraft.soulCores.yang_1, 302);
  assert.equal(coreDraft.soulCores.yin_1, 301);
  assert.deepEqual(coreDraft.shortcuts[0], [null, null, '仙药', null]);

  // Same-seat swap (yang_1 <-> yang_2) preserves active yang talismans
  coreDraft = changeSoulCore(coreDraft, 'yang_2', coreA, coreMap);
  assert.equal(coreDraft.soulCores.yin_1, undefined);
  coreDraft.shortcuts[0] = ['使役符·独脚多多良', '使役符·火车', '仙药', null];
  coreDraft = changeSoulCore(coreDraft, 'yang_1', coreA, coreMap);
  assert.equal(coreDraft.soulCores.yang_1, 301);
  assert.equal(coreDraft.soulCores.yang_2, 302);
  assert.deepEqual(coreDraft.shortcuts[0], ['使役符·独脚多多良', '使役符·火车', '仙药', null]);

  console.log('Build capacity, save isolation, legacy storage, slot dedup and item identity checks passed.');
} finally {
  await vite.close();
}
