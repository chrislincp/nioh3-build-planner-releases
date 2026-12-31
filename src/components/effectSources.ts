import { getEtherealBonusCandidate } from '../storage/builds';
import type { CodexPayload, EffectTemplateDef, InventoryItem } from '../types';
import { isVisibleSetName } from './ItemSearchFields';

export const sectionTitles = {
  direct: '直接来源',
  pool: '候选范围',
  owned: '当前库存',
  clue: '待核对线索',
  target: '作用对象',
};

const kinds = {
  innate: ['装备固有', 'direct'],
  core: ['魂核固有', 'direct'],
  set: ['套装效果', 'direct'],
  grace: ['恩宠效果', 'direct'],
  marker: ['套装或恩宠标识', 'direct'],
  piece: ['套装部件', 'direct'],
  scroll: ['绘卷特性', 'direct'],
  guardian: ['守护灵', 'direct'],
  clan: ['武家', 'direct'],
  title: ['称号', 'direct'],
  passive: ['技能效果', 'direct'],
  skillExtra: ['技能附带效果', 'direct'],
  temper: ['装备加工', 'pool'],
  star: ['装备星号', 'pool'],
  accessorySkill: ['饰品忍术', 'pool'],
  corePool: ['魂核词条', 'pool'],
  scrollPool: ['绘卷词条', 'pool'],
  owned: ['已见于', 'owned'],
  setHint: ['套装说明', 'clue'],
  skillHint: ['同名技能', 'clue'],
  drawbackHint: ['技能负面效果', 'clue'],
  unnamed: ['无名装备', 'clue'],
  ninjutsu: ['忍术', 'target'],
  art: ['武技', 'target'],
} as const;

type Kind = keyof typeof kinds;
export type SourceSection = keyof typeof sectionTitles;
export interface SourceRow {
  label: string;
  section: SourceSection;
  names: string[];
}

export interface EffectOrigin {
  rows: SourceRow[];
  filters: Set<string>;
  search: string;
  summary: string;
}

const filters = {
  all: '全部来源',
  innate: '装备固有',
  temper: '装备加工候选',
  star: '装备星号候选',
  accessorySkill: '饰品忍术候选',
  core: '魂核固有',
  corePool: '魂核候选',
  scroll: '绘卷',
  set: '套装效果',
  grace: '恩宠效果',
  marker: '套装与恩宠标识',
  guardian: '守护灵',
  clan: '武家',
  title: '称号',
  passive: '技能来源',
  owned: '当前库存可见',
  ninja: '忍术相关',
  magic: '阴阳术相关',
  art: '指定武技相关',
  clue: '有待核对线索',
  unknown: '来源未确认',
};

export function sourceOptions(origins: Map<number, EffectOrigin>, hasInventory: boolean) {
  const counts = new Map<string, number>();
  for (const { filters } of origins.values()) {
    for (const key of filters) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Object.entries(filters)
    .filter(([key]) => hasInventory || key !== 'owned')
    .map(([value, label]) => ({ value, label, hint: String(counts.get(value) ?? 0) }));
}

function describe(effect: EffectTemplateDef, groups: Record<string, string[]>): EffectOrigin {
  const rows: SourceRow[] = [];
  const keys = new Set(['all']);
  const labels: string[] = [];
  for (const key of Object.keys(kinds) as Kind[]) {
    const names = groups[key];
    if (!names?.length) continue;
    if (key === 'skillHint' && (groups.grace || groups.set)) continue;
    const [label, section] = kinds[key];
    rows.push({ label, section, names });
    keys.add(key === 'scrollPool' ? 'scroll' : key === 'skillExtra' ? 'passive' : key);
    if (section === 'direct') labels.push(label);
    if (section === 'pool') labels.push(label + '候选');
    if (section === 'clue') keys.add('clue');
  }
  // A spell can be the target of a bonus without granting that bonus.
  if (keys.has('ninjutsu') || /忍术/.test(effect.name + effect.desc)) keys.add('ninja');
  if (/阴阳术/.test(effect.name + effect.desc)) keys.add('magic');
  if (!labels.length) keys.add('unknown');
  // Two identically named effects can belong to different skills.
  const skills = groups.skillExtra ?? groups.passive;
  if (labels.length === 1 && skills?.length) {
    const first = skills[0].replace(/^(武士|忍者|共通) · /, '');
    if (first !== effect.name) labels.push(first + (skills.length > 1 ? ` 等${skills.length}项` : ''));
  }
  const summary = labels.length
    ? labels.slice(0, 2).join(' · ') + (labels.length > 2 ? ' +' + (labels.length - 2) : '')
    : keys.has('owned') ? '库存已见' : keys.has('clue') ? '有待核对线索' : '来源未确认';
  const searchTerms = rows.flatMap(row => [row.label, ...row.names]);
  for (const name of [...(groups.passive ?? []), ...(groups.skillExtra ?? [])]) {
    if (name.includes('　')) searchTerms.push(name.replaceAll('　', ' '), name.replaceAll('　', ''));
  }
  const search = searchTerms.join(' ').toLowerCase();
  return { rows, filters: keys, search, summary };
}

export function indexEffectSources(codex: CodexPayload, items?: InventoryItem[]) {
  const extra = new Map<number, Record<string, string[]>>();
  const add = (prefix: number, kind: Kind, name: string) => {
    let groups = extra.get(prefix);
    if (!groups) {
      groups = {};
      extra.set(prefix, groups);
    }
    const names = groups[kind] ??= [];
    if (!names.includes(name)) names.push(name);
  };
  for (const set of codex.sets) {
    if (!isVisibleSetName(set.name)) continue;
    add(set.prefix, 'marker', set.is_grace ? '恩宠 · ' + set.name : '套装 · ' + set.name);
    const ethereal = getEtherealBonusCandidate(set);
    for (const bonus of set.bonuses) {
      const tier = bonus === ethereal ? '（神宝候选）' : '';
      add(bonus.prefix, set.is_grace ? 'grace' : 'set', set.name + ' · ' + bonus.pieces + ' 件' + tier);
    }
  }
  for (const item of items ?? []) {
    if (item.kind === 'scroll' && !item.scroll_unlocked) continue;
    for (const effect of item.effects ?? []) {
      if (!effect.recognized || !effect.prefix || !item.name) continue;
      add(effect.prefix, 'owned', item.category + ' · ' + item.name);
    }
  }
  const index = new Map<number, EffectOrigin>();
  for (const effect of codex.effects) {
    if (!isVisibleSetName(effect.name)) continue;
    const groups = { ...codex.effect_sources?.[effect.prefix], ...extra.get(effect.prefix) };
    index.set(effect.prefix, describe(effect, groups));
  }
  return index;
}
