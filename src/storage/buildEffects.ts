import type { EffectTemplateDef, InventoryItem } from '../types';
import {
  SOUL_CORE_SLOTS,
  STYLE_EQUIP_SLOTS,
  getEtherealBonusCandidate,
  getUnmetStatReqs,
  type BuildDraft,
  type ComputedSetActivation,
  type EquipSlotKey,
} from './builds';

export interface EffectSource {
  prefix: number;
  sourceLabel: string;
  itemName: string;
  formattedValue: string;
  isStar: boolean;
  isSetBonus: boolean;
  isEtherealBonus?: boolean;
}

export interface AggregatedEffect {
  key: string;
  name: string;
  displayValue: string;
  isAdditive: boolean;
  isNonStacking: boolean;
  hasStar: boolean;
  hasSetBonus: boolean;
  sources: EffectSource[];
}

export interface BuildEffectsSummary {
  entries: AggregatedEffect[];
  excludedUnmetCount: number;
  excludedUnrevealedScroll: boolean;
  hasSubWeapon: boolean;
}

const NON_STACKING_PATTERNS = ['组合效果的所需装备数'];

function isNonStackingEffect(name: string): boolean {
  return NON_STACKING_PATTERNS.some((p) => name.includes(p));
}

function inferFormatFromFormatted(formatted: string): string {
  const s = formatted.trim();
  if (!s) return '';
  if (/^\+\d+\.\d+%$/.test(s)) return '+{}<dot>{}%';
  if (/^-\d+\.\d+%$/.test(s)) return '-{}<dot>{}%';
  if (/^\d+\.\d+%$/.test(s)) return '{}<dot>{}%';
  if (/^\+\d+%$/.test(s)) return '+{}%';
  if (/^-\d+%$/.test(s)) return '-{}%';
  if (/^\d+%$/.test(s)) return '{}%';
  if (/^\+\d+\.\d+$/.test(s)) return '+{}<dot>{}';
  if (/^-\d+\.\d+$/.test(s)) return '-{}<dot>{}';
  if (/^\+\d+$/.test(s)) return '+{}';
  if (/^-\d+$/.test(s)) return '-{}';
  return '';
}

function formatAggregatedRaw(fmt: string, totalRaw: number): string {
  if (!fmt) return '';
  if (fmt === '{}') return totalRaw > 0 ? String(totalRaw) : '';
  if (fmt.includes('<dot>')) {
    const whole = Math.floor(totalRaw / 10);
    const frac = totalRaw % 10;
    return fmt.replace('{}<dot>{}', `${whole}.${frac}`);
  }
  if (fmt.includes('{}')) {
    return fmt.replace('{}', String(totalRaw));
  }
  return fmt;
}

interface RawBucket {
  name: string;
  fmt: string | null; // null means mixed/incompatible formats
  totalRaw: number;
  isAdditive: boolean;
  isNonStacking: boolean;
  hasStar: boolean;
  hasSetBonus: boolean;
  sources: EffectSource[];
}

export function aggregateBuildEffects(params: {
  style: 'samurai' | 'ninja';
  weaponHand: 'main_weapon' | 'sub_weapon';
  draft: BuildDraft;
  itemByUid: ReadonlyMap<number, InventoryItem>;
  scroll: InventoryItem | null;
  activeSets: readonly ComputedSetActivation[];
  codexEffects: readonly EffectTemplateDef[];
}): BuildEffectsSummary {
  const { style, weaponHand, draft, itemByUid, scroll, activeSets, codexEffects } = params;
  const fmtByPrefix = new Map<number, string>();
  for (const tpl of codexEffects) {
    fmtByPrefix.set(tpl.prefix, tpl.fmt);
  }

  const buckets = new Map<string, RawBucket>();
  let excludedUnmetCount = 0;
  let excludedUnrevealedScroll = false;

  const pushEntry = (
    name: string,
    prefix: number,
    rawValue: number,
    formattedValue: string,
    details: Omit<EffectSource, 'prefix'>,
  ) => {
    const cleanName = name.trim();
    if (!cleanName) return;
    const source = { ...details, prefix };

    const knownFmt = fmtByPrefix.get(prefix);
    const resolvedFmt = knownFmt !== undefined ? knownFmt : inferFormatFromFormatted(formattedValue);
    const nonStacking = isNonStackingEffect(cleanName);
    // Some graded effects also have a "{}" template. Never add their ordinal values.
    const isGrade = /^(?:A{1,3}|[B-F])[+-]?$/.test(formattedValue.trim());
    const additive = !nonStacking && !isGrade && formattedValue !== '' && resolvedFmt !== '' && rawValue > 0;

    const existing = buckets.get(cleanName);
    if (!existing) {
      buckets.set(cleanName, {
        name: cleanName,
        fmt: additive ? resolvedFmt : '',
        totalRaw: additive ? rawValue : 0,
        isAdditive: additive,
        isNonStacking: nonStacking,
        hasStar: source.isStar,
        hasSetBonus: source.isSetBonus,
        sources: [source],
      });
      return;
    }

    existing.hasStar = existing.hasStar || source.isStar;
    existing.hasSetBonus = existing.hasSetBonus || source.isSetBonus;
    existing.sources.push(source);

    if (existing.isAdditive && additive && existing.fmt === resolvedFmt) {
      existing.totalRaw += rawValue;
    } else if (existing.isAdditive || additive) {
      // Incompatible units or mixed additive/non-additive: do not guess a sum
      existing.isAdditive = false;
      existing.fmt = null;
      existing.totalRaw = 0;
    }
  };

  // 1. Style equipment slots (only active melee weapon + ranged + armor + accessories)
  const styleSlots = draft[style];
  const hasSubWeapon = Boolean(styleSlots.sub_weapon != null && itemByUid.has(styleSlots.sub_weapon));
  const inactiveWeaponSlot: EquipSlotKey =
    weaponHand === 'sub_weapon' && hasSubWeapon ? 'main_weapon' : 'sub_weapon';

  for (const slot of STYLE_EQUIP_SLOTS) {
    if (slot.key === inactiveWeaponSlot) continue;
    const uid = styleSlots[slot.key];
    if (uid == null) continue;
    const item = itemByUid.get(uid);
    if (!item) continue;
    if (getUnmetStatReqs(item, draft.attributes).length > 0) {
      excludedUnmetCount++;
      continue;
    }
    for (const eff of item.effects) {
      if (eff.is_grace || eff.is_set_bonus) continue;
      pushEntry(eff.name, eff.prefix, eff.raw_value, eff.formatted_value, {
        sourceLabel: slot.label,
        itemName: item.name,
        formattedValue: eff.formatted_value,
        isStar: eff.is_star,
        isSetBonus: false,
      });
    }
  }

  // 2. Style Scroll (only unlocked scrolls activate in-game)
  if (scroll) {
    if (scroll.scroll_unlocked === false) {
      excludedUnrevealedScroll = true;
    } else {
      for (const eff of scroll.effects) {
        if (eff.is_grace || eff.is_set_bonus) continue;
        pushEntry(eff.name, eff.prefix, eff.raw_value, eff.formatted_value, {
          sourceLabel: '绘卷',
          itemName: scroll.name,
          formattedValue: eff.formatted_value,
          isStar: eff.is_star,
          isSetBonus: false,
        });
      }
    }
  }

  // 3. Onmyo Box Soul Cores (shared across both styles)
  for (const slot of SOUL_CORE_SLOTS) {
    const uid = draft.soulCores[slot.key];
    if (uid == null) continue;
    const core = itemByUid.get(uid);
    if (!core) continue;
    for (const eff of core.effects) {
      if (eff.is_grace || eff.is_set_bonus) continue;
      pushEntry(eff.name, eff.prefix, eff.raw_value, eff.formatted_value, {
        sourceLabel: slot.label,
        itemName: core.name,
        formattedValue: eff.formatted_value,
        isStar: eff.is_star,
        isSetBonus: false,
      });
    }
  }

  // 4. Activated Set & Grace tier bonuses
  for (const set of activeSets) {
    if (!set.def) continue;
    const extra = getEtherealBonusCandidate(set.def);
    for (const bonus of set.def.bonuses) {
      if (bonus.pieces > set.effectivePieces) continue;
      if (bonus === extra && !set.showEthereal) continue;
      pushEntry(bonus.name, bonus.prefix, bonus.raw_value, bonus.formatted, {
        sourceLabel: `${set.displayName} · ${bonus.pieces}件`,
        itemName: set.isGrace ? '恩宠' : '套装',
        formattedValue: bonus.formatted,
        isStar: false,
        isSetBonus: true,
        isEtherealBonus: bonus === extra,
      });
    }
  }

  const entries: AggregatedEffect[] = Array.from(buckets.values()).map((b) => {
    let displayValue = '';
    if (b.isAdditive && b.fmt) {
      displayValue = formatAggregatedRaw(b.fmt, b.totalRaw);
    } else if (b.isNonStacking) {
      displayValue = b.sources[0]?.formattedValue || '';
    } else if (b.sources.length === 1) {
      displayValue = b.sources[0].formattedValue;
    } else {
      const uniqueVals = Array.from(
        new Set(b.sources.map((s) => s.formattedValue.trim()).filter(Boolean)),
      );
      displayValue = uniqueVals.length === 0 ? '' : uniqueVals.length === 1 ? uniqueVals[0] : `${b.sources.length} 项`;
    }

    return {
      key: b.name,
      name: b.name,
      displayValue: displayValue || '已生效',
      isAdditive: b.isAdditive,
      isNonStacking: b.isNonStacking,
      hasStar: b.hasStar,
      hasSetBonus: b.hasSetBonus,
      sources: b.sources,
    };
  });

  // Sort: stacked additive first -> single additive -> special/ability, then by source count & name
  entries.sort((a, b) => {
    const aTier = a.isAdditive ? (a.sources.length > 1 ? 0 : 1) : 2;
    const bTier = b.isAdditive ? (b.sources.length > 1 ? 0 : 1) : 2;
    if (aTier !== bTier) return aTier - bTier;
    if (b.sources.length !== a.sources.length) return b.sources.length - a.sources.length;
    if (Number(b.hasStar) !== Number(a.hasStar)) return Number(b.hasStar) - Number(a.hasStar);
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  return {
    entries,
    excludedUnmetCount,
    excludedUnrevealedScroll,
    hasSubWeapon,
  };
}
