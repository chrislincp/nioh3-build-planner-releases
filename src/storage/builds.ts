import type { Material } from './materials';
import type { InventoryItem, NativeEdit, NativeEquipmentSet, SetBonusDef } from '../types';
import { setDisplayName } from './setNames';

export type EquipSlotKey =
  | 'main_weapon'
  | 'sub_weapon'
  | 'ranged'
  | 'head'
  | 'chest'
  | 'arms'
  | 'legs'
  | 'feet'
  | 'acc_1'
  | 'acc_2';

export type SoulCoreSlotKey =
  | 'yang_1'
  | 'yang_2'
  | 'yin_1'
  | 'yin_2'
  | 'yin_3'
  | 'yin_4'
  | 'yin_5'
  | 'yin_6';

export type AttributeKey =
  | 'body'
  | 'heart'
  | 'stamina'
  | 'strength'
  | 'skill'
  | 'intellect'
  | 'magic';

export interface SlotSpec<K extends string = string> {
  key: K;
  label: string;
  group?: string;
}

/** Both Samurai and Ninja have the exact same 10 equipment slots (+ 1 Scroll slot per style) in Nioh 3. */
export const STYLE_EQUIP_SLOTS: readonly SlotSpec<EquipSlotKey>[] = [
  { key: 'main_weapon', label: '主武器', group: '武器' },
  { key: 'sub_weapon', label: '副武器', group: '武器' },
  { key: 'ranged', label: '远程武器', group: '远程' },
  { key: 'head', label: '头盔', group: '防具' },
  { key: 'chest', label: '胸甲', group: '防具' },
  { key: 'arms', label: '护手', group: '防具' },
  { key: 'legs', label: '腿甲', group: '防具' },
  { key: 'feet', label: '足具', group: '防具' },
  { key: 'acc_1', label: '饰品 1', group: '饰品' },
  { key: 'acc_2', label: '饰品 2', group: '饰品' },
];

export const SOUL_CORE_SLOTS: readonly SlotSpec<SoulCoreSlotKey>[] = [
  { key: 'yang_1', label: '阳之座 1', group: '阳之座' },
  { key: 'yang_2', label: '阳之座 2', group: '阳之座' },
  { key: 'yin_1', label: '阴之座 1', group: '阴之座' },
  { key: 'yin_2', label: '阴之座 2', group: '阴之座' },
  { key: 'yin_3', label: '阴之座 3', group: '阴之座' },
  { key: 'yin_4', label: '阴之座 4', group: '阴之座' },
  { key: 'yin_5', label: '阴之座 5', group: '阴之座' },
  { key: 'yin_6', label: '阴之座 6', group: '阴之座' },
];

export interface AttributeMeta {
  key: AttributeKey;
  index: number; // matches InventoryItem.stat_reqs[0..7]
  name: string;
  effect: string;
  weapons: readonly string[];
}

export const NIOH3_ATTRIBUTES: readonly AttributeMeta[] = [
  { key: 'body', index: 0, name: '体', effect: '体力上限', weapons: ['枪', '斧', '锁镰', '旋棍'] },
  { key: 'heart', index: 1, name: '心', effect: '精力上限与恢复速度', weapons: ['刀', '双刀', '枪', '手甲', '忍双刀', '手甲钩', '弓', '火枪', '大炮'] },
  { key: 'stamina', index: 2, name: '刚', effect: '装备重量上限与体力', weapons: ['斧', '大太刀', '手甲', '手斧', '手甲钩'] },
  { key: 'strength', index: 3, name: '武', effect: '近距离攻击精力伤害', weapons: ['刀', '双刀', '斧', '大太刀', '手甲', '忍刀', '旋棍', '机关棍'] },
  { key: 'skill', index: 4, name: '技', effect: '琢技威力与忍术威力', weapons: ['枪', '薙刀镰', '忍刀', '锁镰', '旋棍', '手斧', '弓', '火枪', '大炮'] },
  { key: 'intellect', index: 5, name: '智', effect: '精力恢复速度与效果持续力', weapons: ['刀', '薙刀镰', '忍刀', '忍双刀', '手斧', '机关棍', '手甲钩', '弓', '火枪', '大炮'] },
  { key: 'magic', index: 6, name: '咒', effect: '阴阳术威力', weapons: ['双刀', '大太刀', '薙刀镰', '忍双刀', '锁镰', '机关棍'] },
];

export function isMaterial(m: Material) {
  return !!m && typeof m.key === 'string' &&
    typeof m.identity === 'string' &&
    typeof m.name === 'string' &&
    typeof m.slot === 'string' &&
    (m.grace == null || typeof m.grace === 'string') &&
    (m.toughness == null || Number.isFinite(m.toughness)) &&
    (m.effects == null ||
      (typeof m.effects === 'object' && Object.values(m.effects).every(Number.isFinite)));
}

export interface BuildDraft {
  targets?: Partial<Record<'samurai' | 'ninja', Material[]>>;
  identities?: Record<string, string>;
  id: string;
  name: string;
  note: string;
  updatedAt: number;
  samurai: Partial<Record<EquipSlotKey, number>>; // item.uid
  ninja: Partial<Record<EquipSlotKey, number>>; // item.uid
  samuraiScrollKey: string | null; // `scrolls:${slot_index}:${uid}`
  ninjaScrollKey: string | null; // `scrolls:${slot_index}:${uid}`
  samuraiGuardianSpiritId?: number | null;
  ninjaGuardianSpiritId?: number | null;
  soulCores: Partial<Record<SoulCoreSlotKey, number>>; // item.uid
  /** 4 shortcut pages × 4 slots = 16 slots (item/jutsu name only, no count) */
  shortcuts: (string | null)[][];
  levelLimit: number | null;
  attributes: Record<AttributeKey, number>;
}

export interface BuildPlan {
  draft: BuildDraft;
  saved: BuildDraft | null;
}

export interface BuildLibrary {
  plans: BuildPlan[];
  activeId: string;
}

const STORAGE_KEY = 'nioh3_build_plans_v2';
const LEGACY_KEY = 'nioh3_build_drafts_v1';

/** Matches Nioh 3 in-game Battle Preparation limits: max 20 loadouts, max 32 UTF-16 chars per name. */
export const NATIVE_SET_LIMIT = 20;
export const MAX_BUILD_NAME_LEN = 32;

export function nativeCapacity(
  originalCount: number,
  emptySlots: number[],
  deletions: ReadonlySet<number>,
  edits: NativeEdit[],
) {
  const count = originalCount - deletions.size + edits.filter(edit => edit.action === 'create').length;
  const edited = new Set(edits.map(edit => edit.index));
  const available = count < NATIVE_SET_LIMIT
    ? [...emptySlots, ...deletions].find(index => !edited.has(index))
    : undefined;
  return { count, edited, available };
}

export function clampBuildName(name: string, maxLen = MAX_BUILD_NAME_LEN): string {
  if (name.length <= maxLen) return name;
  const last = name.charCodeAt(maxLen - 1);
  if (last >= 0xd800 && last <= 0xdbff) return name.slice(0, maxLen - 1);
  return name.slice(0, maxLen);
}

export function defaultAttributes(values?: number[]): Record<AttributeKey, number> {
  const [body, heart, stamina, strength, skill, intellect, magic] = values ?? [5, 5, 5, 5, 5, 5, 5];
  return { body, heart, stamina, strength, skill, intellect, magic };
}

export function defaultShortcuts(): (string | null)[][] {
  return Array.from({ length: 4 }, () => [null, null, null, null]);
}

// Official 能力成长 screen: Lv.1 totals 36, Lv.36 totals 71.
export const BASE_POINTS = NIOH3_ATTRIBUTES.length * 5;

export function allocatedPoints(attrs: Record<AttributeKey, number>): number {
  return NIOH3_ATTRIBUTES.reduce((sum, { key }) => sum + attrs[key] - 5, 0);
}

export function computeCharacterLevel(attrs: Record<AttributeKey, number>): number {
  return Math.max(1, allocatedPoints(attrs));
}

export function scrollStableKey(it: InventoryItem): string {
  return `scrolls:${it.slot_index}:${it.uid}`;
}

const newDraftId = () => `draft-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

export function createEmptyDraft(name = '新建配装方案'): BuildDraft {
  return {
    id: newDraftId(),
    name: clampBuildName(name),
    note: '',
    updatedAt: Date.now(),
    samurai: {},
    ninja: {},
    samuraiScrollKey: null,
    ninjaScrollKey: null,
    samuraiGuardianSpiritId: null,
    ninjaGuardianSpiritId: null,
    soulCores: {},
    shortcuts: defaultShortcuts(),
    levelLimit: null,
    attributes: defaultAttributes(),
  };
}

function mapEquipLabelToSlot(label: string): EquipSlotKey | null {
  switch (label) {
    case '主武器':
      return 'main_weapon';
    case '副武器':
      return 'sub_weapon';
    case '远程武器':
    case '远程 1':
      return 'ranged';
    case '头盔':
      return 'head';
    case '胸甲':
      return 'chest';
    case '护手':
      return 'arms';
    case '腿甲':
      return 'legs';
    case '足具':
      return 'feet';
    case '饰品 1':
      return 'acc_1';
    case '饰品 2':
      return 'acc_2';
    default:
      return null;
  }
}

function mapOnmyoLabelToSlot(label: string): SoulCoreSlotKey | null {
  if (label === '阳之座 1') return 'yang_1';
  if (label === '阳之座 2') return 'yang_2';
  const m = /^阴之座 (\d)$/.exec(label);
  if (m) return `yin_${m[1]}` as SoulCoreSlotKey;
  return null;
}

function matchesNativeItem(item: InventoryItem, ref: NativeEquipmentSet['items'][number]) {
  return item.uid === ref.uid && item.item_id === ref.item_id;
}

export function createDraftFromCurrentEquipped(
  items: InventoryItem[],
  nativeSets: readonly NativeEquipmentSet[],
  shortcuts: BuildDraft['shortcuts'] | null,
): BuildDraft {
  const draft = createEmptyDraft('当前穿戴配装');
  if (shortcuts) draft.shortcuts = shortcuts.map((page) => [...page]);
  const equippedUids = new Set<number>();

  for (const it of items) {
    if (it.equipped_samurai_slot) {
      equippedUids.add(it.uid);
      const k = mapEquipLabelToSlot(it.equipped_samurai_slot);
      if (k && draft.samurai[k] == null) draft.samurai[k] = it.uid;
    }
    if (it.equipped_ninja_slot) {
      equippedUids.add(it.uid);
      const k = mapEquipLabelToSlot(it.equipped_ninja_slot);
      if (k && draft.ninja[k] == null) draft.ninja[k] = it.uid;
    }
    if (it.equipped_onmyo_seat) {
      const k = mapOnmyoLabelToSlot(it.equipped_onmyo_seat);
      if (k) draft.soulCores[k] = it.uid;
    }
  }

  // Infer scrolls only from matching preparations, and never choose an arbitrary inventory scroll.
  const matching = nativeSets.map(set => ({
    set,
    score: set.items.filter(r => r.resolved_inv_index != null && r.slot_label !== '绘卷' && equippedUids.has(r.uid)).length,
  }));
  const best = Math.max(0, ...matching.map(m => m.score));
  if (best) {
    const top = matching.filter(m => m.score === best);
    for (const style of ['samurai', 'ninja'] as const) {
      const refs = top.map(({ set }) => set.items.find(r => r.style === style && r.slot_label === '绘卷'));
      const ref = refs[0];
      if (!ref || !refs.every(r => r?.uid === ref.uid && r.item_id === ref.item_id)) continue;
      const scroll = items.find(i => i.location === 'scrolls' && i.inv_index === ref.resolved_inv_index && matchesNativeItem(i, ref));
      if (scroll) draft[`${style}ScrollKey`] = scrollStableKey(scroll);
    }
  }

  return bindDraftItems(draft, items);
}

// Inventory UIDs are unsigned. Preserve an unresolved occupied slot through save/reload
// so the editor requires an explicit replacement or removal before native writeback.
const MISSING_UID = -1;

export function createDraftFromNativeSet(set: NativeEquipmentSet, items: InventoryItem[], name: string): BuildDraft {
  const draft = createEmptyDraft(name);
  if (set.attributes) draft.attributes = defaultAttributes(set.attributes);
  if (set.shortcuts) draft.shortcuts = set.shortcuts.map((page) => [...page]);
  draft.samuraiGuardianSpiritId = set.samurai_guardian_spirit_id ?? null;
  draft.ninjaGuardianSpiritId = set.ninja_guardian_spirit_id ?? null;
  const byUid = new Map<number, InventoryItem>();
  const scrollByUid = new Map<number, InventoryItem>();
  for (const it of items) {
    if (it.location === 'scrolls') scrollByUid.set(it.uid, it);
    else byUid.set(it.uid, it);
  }

  for (const ref of set.items) {
    if (ref.style === 'shared') continue;
    const index = ref.resolved_inv_index;
    if (ref.set_slot === 10 || ref.set_slot === 22) {
      const scroll = index == null ? undefined : scrollByUid.get(ref.uid);
      draft[`${ref.style}ScrollKey`] = scroll && scroll.inv_index === index && matchesNativeItem(scroll, ref) ? scrollStableKey(scroll) : 'missing';
      continue;
    }
    const live = index == null ? undefined : byUid.get(ref.uid);
    const key = mapEquipLabelToSlot(ref.slot_label);
    if (key) draft[ref.style][key] = live && live.inv_index === index && matchesNativeItem(live, ref) ? live.uid : MISSING_UID;
  }

  for (const ref of set.soul_cores) {
    const index = ref.resolved_inv_index;
    const live = index == null ? undefined : byUid.get(ref.uid);
    const key = SOUL_CORE_SLOTS[ref.set_slot]?.key;
    if (key) draft.soulCores[key] = live && live.inv_index === index && matchesNativeItem(live, ref) ? live.uid : MISSING_UID;
  }

  return bindDraftItems(draft, items);
}

/** Migrate older localStorage drafts cleanly (ranged_1 -> ranged, {name, count} -> string, scrollKey -> samuraiScrollKey). */
function normalizeDraft(raw: Record<string, unknown>): BuildDraft {
  const base = createEmptyDraft(typeof raw.name === 'string' ? raw.name : '配装方案');
  const normStyle = (obj: unknown): Partial<Record<EquipSlotKey, number>> => {
    if (!obj || typeof obj !== 'object') return {};
    const rec = obj as Record<string, number>;
    const out: Partial<Record<EquipSlotKey, number>> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (typeof v !== 'number') continue;
      if (k === 'ranged_1') out.ranged = v;
      else if (k === 'ranged_2') continue;
      else out[k as EquipSlotKey] = v;
    }
    return out;
  };
  const normShortcuts = (val: unknown): (string | null)[][] => {
    if (!Array.isArray(val) || val.length !== 4) return defaultShortcuts();
    return val.map((row) => {
      if (!Array.isArray(row)) return [null, null, null, null];
      return [0, 1, 2, 3].map((i) => {
        const cell = row[i];
        if (typeof cell === 'string') return cell.trim() || null;
        if (cell && typeof cell === 'object' && 'name' in cell && typeof (cell as { name: unknown }).name === 'string') {
          return ((cell as { name: string }).name).trim() || null;
        }
        return null;
      });
    });
  };
  const targets = raw.targets as BuildDraft['targets'];
  if (targets != null) {
    if (typeof targets !== 'object' || Array.isArray(targets) ||
      Object.keys(targets).some(key => key !== 'samurai' && key !== 'ninja')) throw new Error('无法读取方案加工目标');
    for (const entries of Object.values(targets)) {
      if (!Array.isArray(entries) || !entries.every(isMaterial)) throw new Error('无法读取方案加工目标');
    }
  }
  const legacyScroll = typeof raw.scrollKey === 'string' ? raw.scrollKey : null;
  return {
    ...(targets && {targets}),
    identities: raw.identities && typeof raw.identities === 'object'
      ? raw.identities as Record<string, string> : undefined,
    id: typeof raw.id === 'string' ? raw.id : base.id,
    name: typeof raw.name === 'string' ? raw.name : base.name,
    note: typeof raw.note === 'string' ? raw.note : '',
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
    samurai: normStyle(raw.samurai),
    ninja: normStyle(raw.ninja),
    samuraiScrollKey:
      typeof raw.samuraiScrollKey === 'string' ? raw.samuraiScrollKey : legacyScroll,
    ninjaScrollKey: typeof raw.ninjaScrollKey === 'string' ? raw.ninjaScrollKey : null,
    samuraiGuardianSpiritId:
      typeof raw.samuraiGuardianSpiritId === 'number' ? raw.samuraiGuardianSpiritId : null,
    ninjaGuardianSpiritId:
      typeof raw.ninjaGuardianSpiritId === 'number' ? raw.ninjaGuardianSpiritId : null,
    soulCores:
      raw.soulCores && typeof raw.soulCores === 'object'
        ? (raw.soulCores as Partial<Record<SoulCoreSlotKey, number>>)
        : {},
    shortcuts: normShortcuts(raw.shortcuts),
    levelLimit: typeof raw.levelLimit === 'number' ? raw.levelLimit : null,
    attributes:
      raw.attributes && typeof raw.attributes === 'object'
        ? { ...defaultAttributes(), ...(raw.attributes as Partial<Record<AttributeKey, number>>) }
        : defaultAttributes(),
  };
}

// 按槽位比较，忽略修改时间和卸下再装备造成的键顺序变化。
export function planStatus({ draft, saved }: BuildPlan) {
  if (!saved) return '临时方案';
  if (draft === saved) return '已保存';
  const same = JSON.stringify(draft.targets) === JSON.stringify(saved.targets) &&
    draftKeys(draft).every(key => draft.identities?.[key] === saved.identities?.[key]) &&
    draft.name === saved.name && draft.note === saved.note &&
    draft.levelLimit === saved.levelLimit &&
    draft.samuraiScrollKey === saved.samuraiScrollKey && draft.ninjaScrollKey === saved.ninjaScrollKey &&
    (draft.samuraiGuardianSpiritId ?? null) === (saved.samuraiGuardianSpiritId ?? null) &&
    (draft.ninjaGuardianSpiritId ?? null) === (saved.ninjaGuardianSpiritId ?? null) &&
    STYLE_EQUIP_SLOTS.every(({ key }) =>
      draft.samurai[key] === saved.samurai[key] && draft.ninja[key] === saved.ninja[key]) &&
    SOUL_CORE_SLOTS.every(({ key }) => draft.soulCores[key] === saved.soulCores[key]) &&
    NIOH3_ATTRIBUTES.every(({ key }) => draft.attributes[key] === saved.attributes[key]) &&
    draft.shortcuts.every((page, i) => page.every((name, j) => name === saved.shortcuts[i][j]));
  return same ? '已保存' : '未保存修改';
}

export function withMinimumAttributes(draft: BuildDraft, minimums: BuildDraft['attributes']) {
  const attributes = { ...draft.attributes };
  for (const { key } of NIOH3_ATTRIBUTES) attributes[key] = Math.max(minimums[key], attributes[key]);
  return { ...draft, attributes };
}

export function copyDraft(source: BuildDraft, name: string): BuildDraft {
  return { ...structuredClone(source), id: newDraftId(), name: clampBuildName(name), updatedAt: Date.now() };
}

export function suggestCopyName(name: string, plans: BuildPlan[]) {
  const stem = (name.trim() || '未命名方案').replace(/ 副本(?: \d+)?$/, '');
  const names = new Set(plans.flatMap(({ draft, saved }) => [draft.name, saved?.name]));
  const make = (suffix: string) => clampBuildName(stem, MAX_BUILD_NAME_LEN - suffix.length) + suffix;
  let candidate = make(' 副本');
  for (let n = 2; names.has(candidate); n++) candidate = make(` 副本 ${n}`);
  return candidate;
}

export function draftItemKey(item: InventoryItem) {
  return item.kind === 'scroll' ? scrollStableKey(item) : String(item.uid);
}

export function itemIdentity(item: InventoryItem) {
  return `${item.inv_index}:${item.item_id}`;
}

// 未经确认的旧引用保持缺失，直到用户在当前存档中重新选择。
function draftKeys(draft: BuildDraft) {
  return [...Object.values(draft.samurai), ...Object.values(draft.ninja),
    ...Object.values(draft.soulCores), draft.samuraiScrollKey, draft.ninjaScrollKey].filter(key => key != null).map(String);
}

function bindDraftItems(draft: BuildDraft, items: InventoryItem[]): BuildDraft {
  const refs = new Set(draftKeys(draft));
  const identities = { ...draft.identities };
  for (const item of items) {
    const key = draftItemKey(item);
    if (refs.has(key)) identities[key] = itemIdentity(item);
  }
  return { ...draft, identities };
}

export function indexDraftItems(identities: BuildDraft['identities'], items: InventoryItem[]) {
  const itemByUid = new Map<number, InventoryItem>();
  const scrollByKey = new Map<string, InventoryItem>();
  for (const item of items) {
    if (identities?.[draftItemKey(item)] !== itemIdentity(item)) continue;
    if (item.kind === 'scroll') scrollByKey.set(scrollStableKey(item), item);
    else itemByUid.set(item.uid, item);
  }
  return { itemByUid, scrollByKey };
}

const libraryKey = (scope?: string) => scope ? `${STORAGE_KEY}:${scope}` : STORAGE_KEY;

export function loadBuildLibrary(scope?: string): BuildLibrary | null {
  try {
    const raw = localStorage.getItem(libraryKey(scope));
    if (raw !== null) {
      const { plans, activeId } = JSON.parse(raw);
      if (!Array.isArray(plans)) return null;
      return {
        activeId,
        plans: plans.map(({ draft, saved }) => ({
          draft: normalizeDraft(draft),
          saved: saved === null ? null : normalizeDraft(saved),
        })),
      };
    }
    if (scope) return { plans: [], activeId: '' };
    // 旧版自动保存与手动保存共用一份数据，以最后留存的内容为恢复点，保留旧键。
    const legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) ?? '[]');
    if (!Array.isArray(legacy)) return null;
    const plans = legacy.map((raw) => {
      const draft = normalizeDraft(raw);
      return { draft, saved: draft };
    });
    return { plans, activeId: plans[0]?.draft.id ?? '' };
  } catch {
    return null;
  }
}

export function savedOnlyLibrary(library: BuildLibrary): BuildLibrary {
  const plans = library.plans
    .filter((p): p is { draft: BuildDraft; saved: BuildDraft } => p.saved !== null)
    .map((p) => ({ draft: p.saved, saved: p.saved }));
  const activeId = plans.some((p) => p.draft.id === library.activeId)
    ? library.activeId
    : (plans[0]?.draft.id ?? '');
  return { plans, activeId };
}

export function loadSavedBuildLibrary(scope?: string): BuildLibrary | null {
  const loaded = loadBuildLibrary(scope);
  return loaded ? savedOnlyLibrary(loaded) : null;
}

// 全局方案没有角色归属。仅列出曾经真正「保存」过的旧版/离线方案（不含未保存临时草稿）；
// 沿用加点、快捷栏和备注，旧物品即使 UID 相同也须重选。
export function importableBuilds(current: BuildPlan[]) {
  const ids = new Set(current.map(p => p.draft.id));
  const missing = (slots: BuildDraft['samurai'] | BuildDraft['soulCores']) =>
    Object.fromEntries(Object.entries(slots).filter(([, uid]) => uid != null).map(([key]) => [key, -1]));
  const unbound = (draft: BuildDraft): BuildDraft => ({
    ...draft, identities: undefined, targets: undefined,
    samurai: missing(draft.samurai), ninja: missing(draft.ninja), soulCores: missing(draft.soulCores),
    samuraiScrollKey: draft.samuraiScrollKey ? 'missing' : null,
    ninjaScrollKey: draft.ninjaScrollKey ? 'missing' : null,
  });
  return (loadBuildLibrary()?.plans ?? [])
    .filter((p): p is { draft: BuildDraft; saved: BuildDraft } => p.saved !== null && !ids.has(p.saved.id))
    .map(({ saved }) => {
      const clean = unbound(saved);
      return { draft: clean, saved: clean };
    });
}

export function clearLegacyBuilds(): boolean {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_KEY);
    return true;
  } catch {
    return false;
  }
}

export function saveBuildLibrary(library: BuildLibrary, scope?: string): boolean {
  try {
    // 单次写入，失败时保留之前的本地方案。
    localStorage.setItem(libraryKey(scope), JSON.stringify(library));
    return true;
  } catch {
    return false;
  }
}

export function itemFitsEquipSlot(it: InventoryItem, slot: EquipSlotKey): boolean {
  if (slot === 'main_weapon' || slot === 'sub_weapon') return it.kind === 'melee_weapon';
  if (slot === 'ranged') return it.kind === 'ranged_weapon';
  if (slot === 'acc_1' || slot === 'acc_2') return it.kind === 'accessory';
  if (it.kind !== 'armor') return false;
  const cat = it.category;
  if (slot === 'head') return cat.includes('头');
  if (slot === 'chest') return cat.includes('胸') || cat.includes('胴') || cat.includes('身');
  if (slot === 'arms') return cat.includes('护手') || cat.includes('臂') || cat.includes('腕') || cat.includes('手');
  if (slot === 'legs') return cat.includes('腿') || cat.includes('膝') || cat.includes('腰');
  if (slot === 'feet') return cat.includes('足') || cat.includes('胫') || cat.includes('鞋');
  return true;
}

/**
 * Assign an item to an equipment slot within a style.
 * Prevents the same physical item from occupying two slots in the same style (e.g. main/sub weapon or acc_1/acc_2):
 * if the chosen item is already in another slot of the same style, swap with the displaced valid item or vacate that slot.
 */
export function assignEquipSlot(
  draft: BuildDraft,
  style: 'samurai' | 'ninja',
  slot: EquipSlotKey,
  item: InventoryItem | null,
  itemByUid?: ReadonlyMap<number, InventoryItem>,
): BuildDraft {
  const styleObj = { ...draft[style] };
  const oldUid = styleObj[slot];
  if (!item) {
    delete styleObj[slot];
    return { ...draft, [style]: styleObj };
  }
  const prevSlot = STYLE_EQUIP_SLOTS.find(
    (s) => s.key !== slot && styleObj[s.key] === item.uid,
  )?.key;
  if (prevSlot) {
    const oldItem = oldUid != null && oldUid !== MISSING_UID && oldUid !== item.uid
      ? itemByUid?.get(oldUid)
      : undefined;
    if (oldItem && itemFitsEquipSlot(oldItem, prevSlot)) {
      styleObj[prevSlot] = oldUid!;
    } else {
      delete styleObj[prevSlot];
    }
  }
  styleObj[slot] = item.uid;
  return { ...draft, [style]: styleObj };
}

export interface UnmetStatReq {
  key: AttributeKey;
  name: string;
  required: number;
  current: number;
  missing: number;
}

export function getItemStatReqsSummary(it: InventoryItem): { name: string; required: number }[] {
  const reqs = it.stat_reqs ?? [];
  const out: { name: string; required: number }[] = [];
  for (const attr of NIOH3_ATTRIBUTES) {
    const req = reqs[attr.index] ?? 0;
    if (req > 0) out.push({ name: attr.name, required: req });
  }
  return out;
}

export function getUnmetStatReqs(
  it: InventoryItem,
  attributes: Record<AttributeKey, number>,
): UnmetStatReq[] {
  const reqs = it.stat_reqs ?? [];
  const unmet: UnmetStatReq[] = [];
  for (const attr of NIOH3_ATTRIBUTES) {
    const req = reqs[attr.index] ?? 0;
    if (req > 0) {
      const cur = attributes[attr.key] ?? 5;
      if (cur < req) {
        unmet.push({
          key: attr.key,
          name: attr.name,
          required: req,
          current: cur,
          missing: req - cur,
        });
      }
    }
  }
  return unmet;
}

// [273] 分档 +0x04 的最低位标记神宝候选。太平先驱的 0、2、3 中只有 3 命中。
export function getEtherealBonusCandidate(set: SetBonusDef) {
  if (set.is_grace || set.name === '备用') return;
  if (set.bonuses.some((bonus) => bonus.tier_flags != null)) {
    return set.bonuses.find((bonus) => ((bonus.tier_flags ?? 0) & 1) !== 0);
  }
  // 仅整套都缺少字段的旧词典沿用末条预览。显式 0 不回退。
  const maxPieces = Math.max(...set.bonuses.map((bonus) => bonus.pieces));
  const top = set.bonuses.filter((bonus) => bonus.pieces === maxPieces);
  return top.length > 1 ? top.at(-1) : undefined;
}

export interface ComputedSetActivation {
  name: string;
  displayName: string;
  isGrace: boolean;
  equippedPieces: number;
  effectivePieces: number;
  showEthereal: boolean;
  def: SetBonusDef | null;
}

export function computeDraftActiveSets(
  equippedItems: InventoryItem[],
  scroll: InventoryItem | null,
  codexSets: readonly SetBonusDef[],
  attributes: Record<AttributeKey, number>,
): { hasMinusOne: boolean; sets: ComputedSetActivation[]; inactiveItems: InventoryItem[] } {
  const counts = new Map<string, { pieces: number; isGrace: boolean; allEthereal: boolean }>();
  const inactiveItems: InventoryItem[] = [];
  let hasMinusOne = false;

  // 查看未解锁词条只影响展示，不能让绘卷提前参与套装计数。
  const pieces = scroll?.scroll_unlocked ? [...equippedItems, scroll] : equippedItems;
  for (const it of pieces) {
    // In Nioh 3, armor whose attribute requirements aren't met does NOT activate its special effects or set/grace bonus!
    if (getUnmetStatReqs(it, attributes).length > 0) {
      inactiveItems.push(it);
      continue;
    }
    const name = it.grace_name || it.set_name;
    if (name) {
      const cur = counts.get(name) ?? { pieces: 0, isGrace: !!it.grace_name, allEthereal: true };
      cur.pieces += 1;
      cur.allEthereal &&= it.rarity === 5;
      counts.set(name, cur);
    }
    if (it.effects.some((e) => e.name.includes('组合效果的所需装备数'))) {
      hasMinusOne = true;
    }
  }

  const defByName = new Map(codexSets.map((s) => [s.name, s]));
  const list: ComputedSetActivation[] = Array.from(counts.entries())
    .map(([name, info]) => {
      const def = defByName.get(name) ?? null;
      const extra = def && getEtherealBonusCandidate(def);
      const effectivePieces = info.pieces + (hasMinusOne ? 1 : 0);
      return {
        name,
        displayName: setDisplayName(name, info.allEthereal && !info.isGrace && !def?.is_grace),
        isGrace: info.isGrace,
        equippedPieces: info.pieces,
        effectivePieces,
        showEthereal: info.allEthereal && !!extra && effectivePieces >= extra.pieces,
        def,
      };
    })
    .sort((a, b) => b.effectivePieces - a.effectivePieces || a.name.localeCompare(b.name, 'zh-CN'));

  return { hasMinusOne, sets: list, inactiveItems };
}

export interface BuildAssumptions {
  powerSkill: boolean;
  clanToughness: number;
}

const assumptionsKey = (scope: string) => 'nioh3_build_assumptions_v1:' + scope;

export function loadAssumptions(scope?: string): BuildAssumptions {
  const defaults = { powerSkill: false, clanToughness: 0 };
  if (!scope) return defaults;
  try {
    const value = JSON.parse(localStorage.getItem(assumptionsKey(scope)) ?? 'null');
    const bonus = value?.clanToughness;
    return { powerSkill: value?.powerSkill === true,
      clanToughness: Number.isInteger(bonus) && bonus > 0 && bonus <= 99 ? bonus : 0 };
  } catch {
    return defaults;
  }
}

export function saveAssumptions(scope: string, value: BuildAssumptions) {
  try {
    localStorage.setItem(assumptionsKey(scope), JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
