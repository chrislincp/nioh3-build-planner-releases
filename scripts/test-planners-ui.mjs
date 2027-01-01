// Run with node scripts/test-planners-ui.mjs. Verifies planner de-jargon, grace popovers, and SoulCore relaxation logic.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const vite = await createServer({
  configFile: false,
  esbuild: { jsx: 'automatic' },
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
});

try {
  {
    const {createEmptyDraft} = await vite.ssrLoadModule('/src/storage/builds.ts');
    const {RecommendationCompareDialog} = await vite.ssrLoadModule('/src/components/RecommendationCompareDialog.tsx');
    const draft = createEmptyDraft('工坊草稿');
    const html = renderToStaticMarkup(createElement(RecommendationCompareDialog, {
      recommendation: {draft, style:'ninja', plan:{items:[]}, primaryStat:'幸运',
        build:{effective_total_formatted:'+5', active_sets:[]}},
      equipped: () => createEmptyDraft('我的穿戴'), activeId:draft.id, plans:[{draft}],
      minimums:draft.attributes, items:[], codex:null, character:null, assumptions:{},
      nativeSets:[], nativeEdits:[], deletions:new Set(),
    }));
    assert.match(html,/aria-pressed="true"[^>]*><span>存档穿戴/);
    assert.match(html,/disabled=""[^>]*><span><span [^>]*>战斗准备/);
    assert.match(html,/无法确认穿戴绘卷/);
    assert.match(html,/加点未知/);
    assert.match(html,/幸运 \+5/);
    const {StagedPreview} = await vite.ssrLoadModule('/src/components/StagedPreview.tsx');
    const inventory = Array.from({length:101}, (_,uid)=>[uid, {
      name:'护手'+uid,uid,slot_index:uid,location:'backpack',level:5,effects:[],locked:false,
    }]);
    const preview = renderToStaticMarkup(createElement(StagedPreview, {
      changes:{locks:Object.fromEntries(inventory.map(([uid])=>[uid,{locked:true}])), transfers:{}, edits:[], deletions:[]},
      originals:new Map(inventory), nativeSets:[], busy:false,
    }));
    assert.match(preview,/匹配 101 项/);
    assert.equal(preview.match(/class="write-preview-row"/g).length,60);
    assert.match(preview,/写入全部剩余项/);
  }

  const {
    resolveSoulTarget,
    relaxSoulTargetOneTier,
    buildSoulRelaxCandidates,
    shouldProbeSoulRelaxation,
    isBetterSoulRelaxation,
    SOUL_LONG_ROUTE_STEPS,
  } = await vite.ssrLoadModule('/src/storage/soulTargetRange.ts');

  // 1. Numeric integer relaxation preserves max bound and steps down 1 exact rollable tier
  const intOpt = {
    group_key: 60609,
    name: '坚忍度',
    is_star: false,
    max_formatted_value: '+15',
    values: [
      { raw_value: 8, label: '+8' },
      { raw_value: 10, label: '+10' },
      { raw_value: 12, label: '+12' },
      { raw_value: 15, label: '+15' },
    ],
  };
  const intRelaxed = relaxSoulTargetOneTier({ option: intOpt, min: '15', max: '15' });
  assert.ok(intRelaxed, 'should relax integer max-only target by 1 tier');
  assert.equal(intRelaxed.draft.min, '12');
  assert.equal(intRelaxed.draft.max, '15', 'must preserve upper bound');
  assert.equal(intRelaxed.target.min_raw_value, 12);
  assert.equal(intRelaxed.target.max_raw_value, 15);
  assert.equal(intRelaxed.fromLabel, '+15');
  assert.equal(intRelaxed.toLabel, '+12');
  assert.equal(relaxSoulTargetOneTier({ option: intOpt, min: '8', max: '' }), null, 'lowest tier cannot relax further');
  assert.equal(relaxSoulTargetOneTier({ option: intOpt, min: '', max: '15' }), null, 'empty min cannot relax');

  // 2. Decimal negative percent relaxation (e.g. -5.0% -> -4.5%)
  const pctOpt = {
    group_key: 17048,
    name: '武技精力消耗降低',
    is_star: true,
    max_formatted_value: '-5.0%',
    values: [
      { raw_value: 40, label: '-4.0%' },
      { raw_value: 45, label: '-4.5%' },
      { raw_value: 50, label: '-5.0%' },
    ],
  };
  const pctRelaxed = relaxSoulTargetOneTier({ option: pctOpt, min: '5.0', max: '' });
  assert.ok(pctRelaxed);
  assert.equal(pctRelaxed.draft.min, '4.5');
  assert.equal(pctRelaxed.target.min_raw_value, 45);
  assert.equal(pctRelaxed.fromLabel, '-5.0%');
  assert.equal(pctRelaxed.toLabel, '-4.5%');
  assert.equal(resolveSoulTarget(pctRelaxed.draft).error, '');

  // 3. Grade relaxation (AA -> A)
  const gradeOpt = {
    group_key: 39367,
    name: '攻击力反映（咒）',
    is_star: true,
    max_formatted_value: 'AA',
    values: [
      { raw_value: 1, label: 'B' },
      { raw_value: 2, label: 'A' },
      { raw_value: 3, label: 'A' },
      { raw_value: 4, label: 'AA' },
    ],
  };
  const gradeRelaxed = relaxSoulTargetOneTier({ option: gradeOpt, min: 'AA', max: 'AA' });
  assert.ok(gradeRelaxed);
  assert.equal(gradeRelaxed.draft.min, 'A');
  assert.equal(gradeRelaxed.draft.max, 'AA');
  assert.equal(gradeRelaxed.target.min_raw_value, 2);
  assert.equal(gradeRelaxed.target.max_raw_value, 4);
  assert.equal(relaxSoulTargetOneTier({ option: gradeOpt, min: 'B', max: '' }), null);

  // 4. Multi-target candidates preserve all other targets & bounds verbatim
  const drafts = [
    { option: intOpt, min: '15', max: '15' },
    { option: pctOpt, min: '', max: '' },
    { option: gradeOpt, min: 'AA', max: '' },
  ];
  const candidates = buildSoulRelaxCandidates(drafts);
  assert.equal(candidates.length, 2, 'only targets with relaxable min produce candidates');
  assert.equal(candidates[0].targetIndex, 0);
  assert.equal(candidates[0].nextDrafts[0].min, '12');
  assert.equal(candidates[0].nextDrafts[2].min, 'AA', 'other targets stay intact');
  assert.equal(candidates[1].targetIndex, 2);
  assert.equal(candidates[1].nextDrafts[0].min, '15', 'first target stays intact');
  assert.equal(candidates[1].nextDrafts[2].min, 'A');
  // Original drafts were never mutated
  assert.equal(drafts[0].min, '15');
  assert.equal(drafts[2].min, 'AA');

  // 5. Probe trigger & improvement comparator
  const mkResp = (status, steps, complete = true) => ({
    status,
    message: '',
    expanded_states: 100,
    exact_depth_reached: 10,
    routes: steps == null ? [] : [{ total_steps: steps, complete, matched_targets: 1, total_targets: 1, steps: [] }],
  });
  assert.equal(shouldProbeSoulRelaxation(mkResp('already_satisfied', null)), false);
  assert.equal(shouldProbeSoulRelaxation(mkResp('cancelled', null)), false);
  assert.equal(shouldProbeSoulRelaxation(mkResp('found', SOUL_LONG_ROUTE_STEPS)), false);
  assert.equal(shouldProbeSoulRelaxation(mkResp('found', SOUL_LONG_ROUTE_STEPS + 1)), true);
  assert.equal(shouldProbeSoulRelaxation(mkResp('not_found', null)), true);
  assert.equal(shouldProbeSoulRelaxation(mkResp('impossible', null)), true);
  assert.equal(shouldProbeSoulRelaxation(mkResp('found', 5, false)), true);

  const primaryLong = mkResp('found', 40);
  const betterShort = isBetterSoulRelaxation(primaryLong, mkResp('found', 6), null);
  assert.deepEqual(betterShort, { improved: true, steps: 6, savedSteps: 34 });
  assert.equal(isBetterSoulRelaxation(primaryLong, mkResp('found', 40), null).improved, false);
  assert.equal(isBetterSoulRelaxation(primaryLong, mkResp('found', 8), 6).improved, false);
  assert.equal(isBetterSoulRelaxation(primaryLong, mkResp('found', 4, false), null).improved, false);

  const primaryFailed = mkResp('not_found', null);
  const recovered = isBetterSoulRelaxation(primaryFailed, mkResp('found', 12), null);
  assert.deepEqual(recovered, { improved: true, steps: 12, savedSteps: null });
  const instant = isBetterSoulRelaxation(primaryFailed, mkResp('already_satisfied', null), null);
  assert.deepEqual(instant, { improved: true, steps: 0, savedSteps: null });

  // 6. Static UI guards on all 3 planner dialogs & CodexView
  const equipSrc = readFileSync('src/components/EquipmentPlannerDialog.tsx', 'utf8');
  const scrollSrc = readFileSync('src/components/ScrollPlannerDialog.tsx', 'utf8');
  const soulSrc = readFileSync('src/components/SoulCorePlannerDialog.tsx', 'utf8');
  const codexSrc = readFileSync('src/components/CodexView.tsx', 'utf8');

  for (const [label, src] of [['Equipment', equipSrc], ['Scroll', scrollSrc], ['SoulCore', soulSrc]]) {
    assert.doesNotMatch(src, /Seed 0x|Seed \{|BFS|跳循环|变种子|扩展 \{.*\} 状态|精确最深|确定性种子/, `${label} planner should not expose developer jargon`);
  }
  assert.ok(equipSrc.includes('普通词条加工池'), 'Equipment planner must keep ordinary temper pool tab');
  assert.ok(equipSrc.includes('<EffectLink setName='), 'Equipment planner must wire grace set-tier popovers');
  assert.ok(soulSrc.includes('applyRelaxSuggestion') && soulSrc.includes('一键采用'), 'SoulCore planner must support one-click relaxation adopt');
  assert.ok(codexSrc.includes('useDeferredValue') && codexSrc.includes('<InfiniteScroll'), 'CodexView must use deferred filter and incremental rendering');

  const { baseOptions } = await vite.ssrLoadModule('/src/components/baseOptions.ts');
  const accessory = (item_id, style_hint, ...names) => ({
    item_id, style_hint, name: '印笼', effects: names.map(name => ({ name, is_fixed: true })),
  });
  const variants = baseOptions([
    accessory(1, 'samurai', '体力', '幸运'), accessory(1, 'samurai', '体力', '幸运'),
    accessory(2, 'samurai', '体力', '坚忍度'), accessory(3, 'ninja', '体力'),
  ], item => item.style_hint);
  assert.deepEqual(variants.map(o => [o.label, o.hint]), [
    ['印笼', '武士'], ['印笼', '武士'], ['印笼', '忍者'],
  ]);
  assert.deepEqual(variants.map(o => [o.value, o.title]), [
    ['1', '印笼（武士 · 幸运）'], ['2', '印笼（武士 · 坚忍度）'], ['3', '印笼（忍者）'],
  ]);
  const same = baseOptions([
    accessory(1, 'samurai', '体力'), accessory(1, 'samurai'), accessory(2, 'samurai'),
  ], item => item.style_hint);
  assert.deepEqual(same.map(o => o.title), ['印笼（武士） · 型号 1', '印笼（武士） · 型号 2']);

  const { MultiSelectCombobox } = await vite.ssrLoadModule('/src/components/Select.tsx');
  const selectedBases = renderToStaticMarkup(createElement(MultiSelectCombobox, {
    options: variants, selected: ['1', '2', '3'], onSelectedChange() {},
  }));
  assert.equal(selectedBases.match(/>印笼<\/span>/g)?.length, 2);
  assert.match(selectedBases, /title="印笼（忍者）".*?>\+1</s);

  const missing = renderToStaticMarkup(createElement(MultiSelectCombobox, {
    options: [], selected: ['738'], missingLabel: '暂无此基底', onSelectedChange() {},
  }));
  assert.match(missing, /aria-label="移除 暂无此基底"/);
  assert.match(missing, /title="暂无此基底（738）"/);

  const chips = renderToStaticMarkup(createElement(MultiSelectCombobox, {
    selected: ['61885', '26611', '73', '84'],
    options: [
      { value: '73', label: '扇子' }, { value: '61885', label: '印笼' },
      { value: '84', label: '勾玉' }, { value: '26611', label: '印笼' },
    ],
    onSelectedChange() {},
  }));
  assert.doesNotMatch(chips, /61885|26611/);
  assert.equal(chips.match(/aria-label="移除 印笼"/g)?.length, 2, 'same-name bases must stay distinct');
  assert.match(chips, /title="扇子、勾玉".*?>\+2</s);

  const { StatCapPanel } = await vite.ssrLoadModule('/src/components/StatCapPanel.tsx');
  const { createEmptyDraft } = await vite.ssrLoadModule('/src/storage/builds.ts');
  const panel = renderToStaticMarkup(createElement(StatCapPanel, {
    style: 'samurai', items: [], activeDraft: createEmptyDraft(), powerSkill: false, clanToughness: 0,
  }));
  assert.match(panel, /目标极限属性（0\/3）/);
  assert.match(panel, /请选择 1～3 项极限属性/);

  const { BuildSlotPickerDialog } = await vite.ssrLoadModule('/src/components/BuildSlotPickerDialog.tsx');
  const gear = Array.from({length: 125}, (_, i) => ({
    uid: i + 1, item_id: i + 1, slot_index: i, location: 'backpack', kind: 'melee_weapon',
    name: '测试刀' + i, category: '刀', rarity: 5, level: 190, plus_value: 0,
    effects: [], star_count: 0, stat_reqs: [], referenced_by_sets: [],
  }));
  const picker = renderToStaticMarkup(createElement(BuildSlotPickerDialog, {
    target: {kind: 'equip', slot: 'main_weapon', style: 'samurai', label: '主武器'},
    hasSaveLoaded: true, items: gear, activeDraft: createEmptyDraft(), itemByUid: new Map(),
    getItemStyle: () => 'samurai', isScrollUnrevealed: () => false, isScrollEffectsVisible: () => true,
  }));
  assert.match(picker, /匹配 <strong>125<\/strong>/);
  assert.equal(picker.match(/class="item-row r-/g)?.length, 60, 'only the first page should mount');

  // Keep the extra slot available, but summarize only events reached on this route.
  {
    const { computeScrollSlotCapacity, scrollRouteEvents } = await vite.ssrLoadModule('/src/components/ScrollPlannerDialog.tsx');
    const scroll = {
      unlocked: false, unlock_added_slot: 4, painting_eligible: true,
      painting_clears_needed: 4, finishing_clears_needed: 3,
      start_slots: Array.from({ length: 6 }, (_, slot) => ({
        slot, prefix: 100 + slot, effect_id: slot === 5 ? 1 : 200 + slot, is_fixed: slot === 0,
      })),
    };
    const targets = Array.from({ length: 5 }, (_, prefix) => ({ prefix }));
    assert.equal(computeScrollSlotCapacity(scroll, [], targets).mutableSlotCapacity, 5);
    assert.equal(computeScrollSlotCapacity(scroll, [5], targets).overSlotCapacity, false);
    assert.equal(computeScrollSlotCapacity(scroll, [2, 5], targets).overSlotCapacity, true);
    assert.equal(computeScrollSlotCapacity({ ...scroll, painting_eligible: false }, [], targets).mutableSlotCapacity, 4);
    const finish = { round: 3, finishing_triggered: true };
    const paint = { round: 4, painting_triggered: true, resulting_slots: Array(7) };
    assert.equal(scrollRouteEvents(scroll, [finish, paint]), '首通增至 6 条 · 第 3 轮加笔 · 第 4 轮添画至 7 条');
    assert.equal(scrollRouteEvents(scroll, [finish]), '首通增至 6 条 · 第 3 轮加笔');
    assert.equal(scrollRouteEvents(scroll, [{ round: 1 }]), '首通增至 6 条');
    const unlocked = { ...scroll, unlocked: true, unlock_added_slot: null };
    assert.equal(scrollRouteEvents(unlocked, [{ round: 1 }]), '');
    assert.equal(scrollRouteEvents(unlocked, [{ ...paint, round: 2, resulting_slots: Array(6) }]), '第 2 轮添画至 6 条');
    assert.doesNotMatch(scrollSrc, /锁定添画|重洗预测|lock_painting|ScrollProgressCard/);
  }

  console.log('Planner UI, de-jargon & SoulCore relaxation regression checks passed.');
} finally {
  await vite.close();
}
