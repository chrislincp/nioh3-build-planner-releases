import '@chrislincp/air-ui/styles.css';
import '/src/styles.css';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CleanupNextDialog } from '/src/components/cleanupNext/CleanupNextDialog.tsx';
import { QuickCleanupDialog } from '/src/components/QuickCleanupDialog.tsx';
import { StagedPreview } from '/src/components/StagedPreview.tsx';
import { Dialog } from '@chrislincp/air-ui';
import { initialRules } from '/src/storage/cleanup.ts';
import { reconcileCleanup } from '/src/storage/cleanupStage.ts';
import { acceptReview } from '/src/storage/cleanupReview.ts';
const rules = initialRules('武器');
const params = new URLSearchParams(location.search);
const scenario = params.get('sample') || 'normal';
const size = Number(params.get('n') ?? 500);
const kind = '武器';
const weapon = (n, x = {}) => ({
  uid: n + 1,
  item_id: 100 + n,
  inv_index: n,
  slot_index: n,
  category_id: 0,
  category: '刀',
  kind: 'melee_weapon',
  style_hint: 'samurai',
  name: '加州清光',
  location: 'storehouse',
  level: 170,
  rarity: 4,
  rarity_name: '神器',
  plus_value: 23,
  locked: true,
  grace_name: null,
  set_name: null,
  is_crucible: false,
  star_count: 0,
  referenced_by_sets: [],
  effects: [],
  enhanced_martial_art_name: null,
  ...x,
});
const star = (name, val = 8) => ({
  slot: 0,
  name,
  formatted_value: '+' + val + '.0%',
  is_star: true,
  raw_value: val,
  roll_percent: val,
});
const ordinary = (n) => {
  const group = Math.floor(n / 10),
    pos = n % 10;
  const typ = group % 8;
  const common = {
    item_id: 100 + group,
    locked: pos % 3 !== 0,
    location: pos % 3 === 2 ? 'backpack' : 'storehouse',
    level: 170 + pos,
    plus_value: pos === 9 ? 46 : 10 + pos,
    rarity: pos >= 6 ? 5 : 4,
    rarity_name: pos >= 6 ? '神宝' : '神器',
    star_count: [1, 3, 5, 7, 9].includes(pos) ? 1 : 0,
    effects: pos % 2 ? [star(pos === 3 ? '掉落率' : '武技伤害', pos)] : [],
    referenced_by_sets: pos === 0 && group % 4 === 0 ? ['常用'] : [],
    has_unknown_fields: pos === 4 && group % 9 === 0,
  };
  if (typ === 7)
    return weapon(n, { ...common, name: '牛头鬼', kind: 'soul_core', category: '魂核', category_id: 33 });
  if (typ === 6)
    return weapon(n, { ...common, name: '八尺琼勾玉', kind: 'accessory', category: '饰品', category_id: 39 });
  if (typ === 5)
    return weapon(n, { ...common, name: '井伊赤鬼头盔', kind: 'armor', category: '头盔', category_id: 23 });
  return weapon(n, {
    ...common,
    name: ['加州清光', '笑面青江', '备前传太刀', '狱卒打刀', '测试长名称的武器用于验证列表换行和操作按钮'][typ],
    grace_name: group % 3 === 1 ? '稻荷神的恩宠' : null,
    enhanced_martial_art_name: pos === 8 ? '残月' : pos === 9 ? '流影斩' : null,
  });
};
let items = Array.from({ length: size }, (_, n) => ordinary(n));
const filter = { ...rules, enhancedArtMode: 'has' };
const stars = { ...rules, starMode: 'include', stars: ['武技伤害'], skipFallback: true };
const templates = [
  { id: 'a', kind, name: '保留强化武技', rules: filter },
  { id: 'b', kind, name: '只留武技伤害', rules: stars },
  { id: 'c', kind, name: '旧版规则', rules: { minRarity: 4, byArt: false } },
  { id: 'd', kind, name: '日常清理', rules },
];
if (scenario === 'stars') {
  const names = ['武技伤害', '掉落率', '体力'];
  items = names.map((name, i) => weapon(i, { item_id: 100, star_count: 1, effects: [star(name)] }));
  if (params.has('local') && !localStorage.getItem('nioh3_cleanup_v1:test:武器'))
    localStorage.setItem('nioh3_cleanup_v1:test:武器', JSON.stringify({ ...rules, limit: 1, other: 123 }));
  const limited = { ...stars, stars: names, limit: 1, futureSetting: 9 };
  templates.push(
    { id: 'limited', kind, name: '旧版三种星号', rules: limited },
    { id: 'reversed', kind, name: '旧版体力优先', rules: { ...limited, stars: [...names].reverse() } },
  );
}
if (scenario === 'exclude') {
  const drop = { star_count: 1, effects: [star('掉落率')] };
  items = [
    weapon(0, { ...drop, locked: false }),
    weapon(1, { ...drop, name: '笑面青江', item_id: 101, plus_value: 15 }),
    weapon(2, { ...drop, name: '笑面青江', item_id: 101, plus_value: 40, locked: false, location: 'backpack' }),
    weapon(3, { ...drop, name: '笑面青江', item_id: 101, plus_value: 25 }),
    weapon(4, { name: '备前传太刀', item_id: 104, rarity: 5, rarity_name: '神宝', star_count: 2,
      effects: [star('掉落率'), { ...star('武技伤害'), slot: 1 }] }),
    weapon(5, { name: '备前传太刀', item_id: 104, locked: false }),
  ];
  templates.push(
    { id: 'fallback', kind, name: '旧版排除留一件', rules: {
      ...rules, starMode: 'exclude', excludedStars: ['掉落率'], keepOneIfAllExcluded: true,
    } },
    { id: 'loose', kind, name: '旧版优先武技伤害', rules: {
      ...rules, starMode: 'include', stars: ['武技伤害'],
    } },
  );
  templates.push({ id: 'strict', kind, name: '旧版整件排除', rules: {
    ...rules, starMode: 'exclude', excludedStars: ['掉落率'], excludeStrict: true,
  } });
}
if (scenario === 'pair')
  items = [
    weapon(0, { locked: false, name: '加州清光' }),
    weapon(1, { name: '笑面青江' }),
    weapon(2, { name: '备前传太刀', star_count: 1, effects: [star('武技伤害')] }),
  ];
if (scenario === 'same')
  items = [
    weapon(0, { locked: true, plus_value: 28 }),
    weapon(1, { item_id: 100, locked: true, plus_value: 18 }),
    weapon(2, { item_id: 100, locked: false, plus_value: 8 }),
  ];
if (scenario === 'backup')
  items = [
    weapon(0, { name: '同型号', locked: true }),
    weapon(1, { name: '同型号', item_id: 100, locked: false, plus_value: 40, location: 'backpack' }),
  ];
if (scenario === 'old')
  localStorage.setItem('nioh3_cleanup_v1:test:武器', JSON.stringify({ minRarity: 4, byArt: false }));
if (scenario === 'long')
  templates.push({ id: 'e', kind, name: '仅保留强化武技及指定星号'.repeat(8), rules: filter });
templates.push({
  id: 'legacy',
  kind,
  name: '旧版忽略掉落率',
  rules: {
    byArt: false,
    keepTradeoffs: false,
    mergeTemperableGraces: false,
    enhancedArtMode: 'has',
    starMode: 'exclude',
    excludedStars: ['掉落率'],
    futureSetting: 9,
  },
});
if (!localStorage.getItem('nioh3_cleanup_templates_v1'))
  localStorage.setItem('nioh3_cleanup_templates_v1', JSON.stringify(templates));
const ctx = { getStyle: (i) => i.style_hint, references: new Map() };
const start = params.has('stage')
  ? reconcileCleanup(items, {}, {}, ctx, {
      rules,
      kind,
      stage: {
        uids: items.slice(0, Number(params.get('stage') || 17)).map((i) => i.uid),
        mode: params.has('only') ? 'lock' : 'all',
      },
      pinned: new Set(),
      excluded: new Set(),
    }).next
  : {};
if (params.has('manual')) start[2] = { locked: false };
const empty = [],
  transfers = {};
window.calls = [];
window.committed = 0;
function Test() {
  const [locks, setLocks] = useState(start);
  const [opened, setOpened] = useState('new');
  window.locked = Object.fromEntries(Object.entries(locks).map(([k, v]) => [k, v.locked]));
  if (!opened)
    return (
      <>
        <button onClick={() => setOpened('new')}>打开快速清理</button>
        <button onClick={() => setOpened('old')}>打开旧版</button>
      </>
    );
  if (opened === 'list')
    return (
      <Dialog open className="panel staged-dialog" onClose={() => setOpened(null)} ariaLabel="模拟写入清单">
        <h2>模拟写入清单</h2>
        <StagedPreview
          changes={{ locks, transfers, edits: [], deletions: [] }}
          originals={new Map(items.map((i) => [i.uid, i]))}
          nativeSets={empty}
          busy={false}
          onChange={(next) => setLocks(next.locks)}
        />
      </Dialog>
    );
  if (opened === 'old')
    return (
      <QuickCleanupDialog
        items={items}
        locks={locks}
        transfers={transfers}
        nativeSets={empty}
        nativeEdits={empty}
        startKind="武器"
        scope="test"
        pendingTotal={Object.keys(locks).length}
        writable
        bulkEnabled
        onStage={(request) => {
          const next = reconcileCleanup(items, locks, transfers, ctx, request);
          if (next) setLocks(next.next);
          return next;
        }}
        onClose={() => setOpened(null)}
        onOpenCommit={() => setOpened('list')}
      />
    );
  return (
    <CleanupNextDialog
      items={items}
      locks={locks}
      transfers={transfers}
      nativeSets={empty}
      nativeEdits={empty}
      startKind="武器"
      scope="test"
      pendingTotal={Object.keys(locks).length}
      writable={!params.has('readonly')}
      bulkEnabled={!params.has('noUnlock')}
      onStage={(req) => {
        if (window.fail) return false;
        const references = window.protectedUid ? new Map([[window.protectedUid, '备料']]) : ctx.references;
        const result = acceptReview(
          { ...ctx, scope: 'test', items, locks, transfers, references, bulkEnabled: !params.has('noUnlock') },
          req
        );
        if (!result) return false;
        req = req.request;
        window.calls.push({
          rules: req.rules,
          stage: req.stage,
          lock: result.lock,
          unlock: result.unlock,
          range: result.batch.range.size,
        });
        setLocks(result.next);
        return true;
      }}
      onClose={() => setOpened(null)}
      onOpenCommit={() => {
        window.committed++;
        setOpened('list');
      }}
    />
  );
}
const root = createRoot(document.querySelector('#root'));
if (params.has('warehouse')) {
  window.testWarehouse = {
    save_path: 'test', save_scope: 'test', backups: [],
    compatibility: { verified: true, mode: 'verified', disabled: {}, planner_warnings: {} },
    snapshot: {
      items, native_sets: [], source_label: '测试仓库',
      capabilities: { write_lock_enabled: true, bulk_unlock_enabled: true },
      stats: { total_items: items.length, backpack_equipment: 0, backpack_soul_cores: 0, storehouse_equipment: 0 },
    },
  };
  import('/src/App.tsx').then(({ default: App }) => root.render(<App />));
} else root.render(<Test />);
