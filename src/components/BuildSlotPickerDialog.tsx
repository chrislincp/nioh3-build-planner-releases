import { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, X } from 'lucide-react';
import { Dialog } from './Dialog';
import {
  SOUL_CORE_SLOTS,
  STYLE_EQUIP_SLOTS,
  getUnmetStatReqs,
  itemFitsEquipSlot,
  scrollStableKey,
  type BuildDraft,
  type EquipSlotKey,
  type SoulCoreSlotKey,
} from '../storage/builds';
import { inventoryComparator, isWorn, usePickerSort, weaponCategories } from './inventorySort';
import { matchesStyle, type useEquipmentStyle } from './useEquipmentStyle';
import { defaultItemSearch, itemMatcher, ItemSearchFields, useItemSearchOptions } from './ItemSearchFields';
import {
  buildEnhancedArtOptions,
  CrucibleTag,
  EnhancedArtSelect,
  matchesEnhancedArt,
  matchesWeaponMark,
  pruneEnhancedArts,
  WeaponMarkSelect,
  type EnhancedArtMode,
  type WeaponMark,
} from './WeaponMark';
import { ItemSummary } from './ItemSummary';
import { armorToughnessLabel } from '../storage/growth';
import { MultiSelectCombobox, Select } from './Select';
import type { CodexPayload, InventoryItem, ItemLocation } from '../types';

const inventoryLocations = [
  { value: 'all', label: '背包 + 仓库' },
  { value: 'backpack', label: '仅背包' },
  { value: 'storehouse', label: '仅仓库' },
] as const;

const ninjaWeaponNames: Record<string, string> = { 刀: '忍刀', 双刀: '忍双刀', 手甲: '手甲钩' };

export type PickerTarget =
  | { kind: 'equip'; style: 'samurai' | 'ninja'; slot: EquipSlotKey; label: string }
  | { kind: 'scroll'; style: 'samurai' | 'ninja'; label: string }
  | { kind: 'soul_core'; slot: SoulCoreSlotKey; label: string };

interface BuildSlotPickerDialogProps {
  target: PickerTarget | null;
  hasSaveLoaded: boolean;
  items: InventoryItem[];
  codex: CodexPayload | null;
  activeDraft: BuildDraft | undefined;
  itemByUid: ReadonlyMap<number, InventoryItem>;
  samuraiScroll: InventoryItem | null;
  ninjaScroll: InventoryItem | null;
  getItemStyle: ReturnType<typeof useEquipmentStyle>;
  isScrollUnrevealed: (item: InventoryItem) => boolean;
  isScrollEffectsVisible: (item: InventoryItem) => boolean;
  toggleScrollReveal: (item: InventoryItem) => void;
  onAssign: (item: InventoryItem | null) => void;
  onClose: () => void;
}

export function BuildSlotPickerDialog({
  target,
  hasSaveLoaded,
  items,
  codex,
  activeDraft,
  itemByUid,
  samuraiScroll,
  ninjaScroll,
  getItemStyle,
  isScrollUnrevealed,
  isScrollEffectsVisible,
  toggleScrollReveal,
  onAssign,
  onClose,
}: BuildSlotPickerDialogProps) {
  const [pickerSearch, setPickerSearch] = useState(defaultItemSearch);
  const [pickerMark, setPickerMark] = useState<WeaponMark>('all');
  const [pickerEnhancedArtMode, setPickerEnhancedArtMode] = useState<EnhancedArtMode>('any');
  const [pickerEnhancedArts, setPickerEnhancedArts] = useState<string[]>([]);
  const [pickerWeapon, setPickerWeapon] = useState('all');
  const [pickerLoc, setPickerLoc] = useState<ItemLocation | 'all'>('all');
  const [pickerLockedOnly, setPickerLockedOnly] = useState(false);
  const { sortBy, setSortBy, options: sortOptions, hint: sortHint } = usePickerSort();
  const pickerListRef = useRef<HTMLDivElement>(null);
  const pickerDialogRef = useRef<HTMLDialogElement>(null);

  const resetPickerFilters = () => {
    setPickerSearch(defaultItemSearch);
    setPickerLoc('all');
    setPickerWeapon('all');
    setPickerMark('all');
    setPickerEnhancedArtMode('any');
    setPickerEnhancedArts([]);
    setPickerLockedOnly(false);
  };

  useEffect(() => {
    const dlg = pickerDialogRef.current;
    if (!dlg) return;
    if (target) {
      resetPickerFilters();
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [target]);

  useEffect(() => {
    if (pickerListRef.current) pickerListRef.current.scrollTop = 0;
  }, [sortBy, pickerSearch, pickerLoc, pickerWeapon, pickerMark, pickerEnhancedArtMode, pickerEnhancedArts, pickerLockedOnly, target]);

  const compatibleItems = useMemo(() => {
    if (!target) return [];
    return items.filter((it) => {
      if (target.kind === 'soul_core') return it.kind === 'soul_core';
      if (target.kind === 'scroll') return it.kind === 'scroll';
      return itemFitsEquipSlot(it, target.slot) && matchesStyle(getItemStyle(it), target.style);
    });
  }, [target, items, getItemStyle]);

  const locationOptions = useMemo(() => {
    if (target?.kind !== 'scroll') return inventoryLocations;
    const locations = new Set(compatibleItems.map((it) => it.location));
    if (locations.size < 2) return null;
    const labels = { scrolls: '绘卷区', backpack: '背包', storehouse: '仓库' };
    return [
      { value: 'all' as const, label: '全部位置' },
      ...Array.from(locations, (value) => ({ value, label: labels[value] })),
    ];
  }, [compatibleItems, target]);

  const weaponOptions = useMemo(() => {
    if (target?.kind !== 'equip' || !['main_weapon', 'sub_weapon', 'ranged'].includes(target.slot)) return null;
    const types = weaponCategories(compatibleItems);
    return [
      { value: 'all', label: '全部类型' },
      ...types.map((value) => ({
        value,
        label: target.style === 'ninja' ? ninjaWeaponNames[value] ?? value : value,
      })),
    ];
  }, [compatibleItems, target]);

  const isMeleeWeaponSlot =
    target?.kind === 'equip' && (target.slot === 'main_weapon' || target.slot === 'sub_weapon');

  const pickerEnhancedArtOptions = useMemo(
    () =>
      isMeleeWeaponSlot && target?.kind === 'equip'
        ? buildEnhancedArtOptions(compatibleItems, codex?.enhanced_martial_arts, {
            style: target.style,
            weaponCategory: pickerWeapon,
          })
        : [],
    [isMeleeWeaponSlot, target, compatibleItems, codex?.enhanced_martial_arts, pickerWeapon],
  );

  const pickerItems = useMemo(() => compatibleItems.filter((it) =>
    matchesWeaponMark(it, pickerMark) &&
    (!isMeleeWeaponSlot || matchesEnhancedArt(it, pickerEnhancedArtMode, pickerEnhancedArts)) &&
    (pickerWeapon === 'all' || it.category === pickerWeapon) &&
    (pickerLoc === 'all' || it.location === pickerLoc) &&
    (!pickerLockedOnly || target?.kind === 'scroll' || it.locked),
  ), [compatibleItems, pickerWeapon, pickerMark, isMeleeWeaponSlot, pickerEnhancedArtMode, pickerEnhancedArts, pickerLoc, pickerLockedOnly, target]);

  const pickerOptions = useItemSearchOptions(
    pickerItems, target ? codex : null, isScrollEffectsVisible, pickerSearch.effectStarOnly,
  );

  const pickerCandidates = useMemo(() => {
    const matches = itemMatcher(pickerSearch);
    const list = pickerItems.filter((it) => matches(
      it, isScrollEffectsVisible(it),
      target?.kind === 'soul_core' ? target.slot : undefined,
    ));
    list.sort(inventoryComparator(sortBy, (it) =>
      isScrollEffectsVisible(it) ? it.star_count : it.effects.filter((e) => e.is_fixed && e.is_star).length,
      true,
    ));
    return list;
  }, [pickerItems, target, pickerSearch, sortBy, isScrollEffectsVisible]);

  const currentPickerState = useMemo(() => {
    if (!target || !activeDraft) {
      return {
        item: null as InventoryItem | null,
        hasRef: false,
        otherByUid: new Map<number, string[]>(),
        sameGroupByUid: new Map<number, string>(),
      };
    }
    let item: InventoryItem | null = null;
    let hasRef = false;
    if (target.kind === 'equip') {
      const uid = activeDraft[target.style][target.slot];
      hasRef = uid != null;
      item = uid != null ? itemByUid.get(uid) ?? null : null;
    } else if (target.kind === 'scroll') {
      hasRef = Boolean(target.style === 'samurai' ? activeDraft.samuraiScrollKey : activeDraft.ninjaScrollKey);
      item = target.style === 'samurai' ? samuraiScroll : ninjaScroll;
    } else {
      const uid = activeDraft.soulCores[target.slot];
      hasRef = uid != null;
      item = uid != null ? itemByUid.get(uid) ?? null : null;
    }

    const otherByUid = new Map<number, string[]>();
    const sameGroupByUid = new Map<number, string>();
    const addOther = (uid: number | undefined, label: string, sameGroup: boolean) => {
      if (uid == null) return;
      const list = otherByUid.get(uid) ?? [];
      list.push(label);
      otherByUid.set(uid, list);
      if (sameGroup) sameGroupByUid.set(uid, label);
    };
    for (const styleKey of ['samurai', 'ninja'] as const) {
      const isSameStyle = target.kind === 'equip' && target.style === styleKey;
      const prefix = isSameStyle ? '' : styleKey === 'samurai' ? '武士·' : '忍者·';
      for (const slot of STYLE_EQUIP_SLOTS) {
        if (isSameStyle && target.slot === slot.key) continue;
        addOther(activeDraft[styleKey][slot.key], `${prefix}${slot.label}`, isSameStyle);
      }
    }
    for (const slot of SOUL_CORE_SLOTS) {
      if (target.kind === 'soul_core' && target.slot === slot.key) continue;
      addOther(activeDraft.soulCores[slot.key], slot.label, target.kind === 'soul_core');
    }
    return { item, hasRef, otherByUid, sameGroupByUid };
  }, [target, activeDraft, itemByUid, samuraiScroll, ninjaScroll]);

  const hasPickerFilters = Boolean(
    pickerSearch.nameSearch.trim() ||
    pickerSearch.selectedGraces.length ||
    pickerSearch.selectedEffects.length ||
    pickerLoc !== 'all' ||
    pickerWeapon !== 'all' ||
    pickerMark !== 'all' ||
    pickerEnhancedArtMode !== 'any' ||
    pickerEnhancedArts.length > 0 ||
    pickerLockedOnly,
  );

  return (
    <Dialog
      ref={pickerDialogRef}
      className="panel picker-dialog"
      onDismiss={onClose}
    >
      {target && (() => {
        const pickerHeading = target.kind === 'soul_core'
          ? `${target.label}（${target.slot.startsWith('yang') ? '使役符' : '阴阳符'}）`
          : target.label;
        const curItem = currentPickerState.item;
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: '0.7rem' }}>
              <h2 style={{ margin: 0 }}>选择物品：{pickerHeading}</h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                {currentPickerState.hasRef && (
                  <button type="button" className="sm danger-quiet" onClick={() => onAssign(null)}>
                    卸下此槽
                  </button>
                )}
                <button type="button" className="quiet sm" onClick={onClose} aria-label="关闭">
                  <X size={16} />
                </button>
              </div>
            </div>

            {!hasSaveLoaded ? (
              <p style={{ color: 'var(--muted)', fontSize: '0.84rem' }}>
                尚未导入存档，请先在「工作台」加载你的 <code>SAVEDATA.BIN</code> 后即可从真实库存挑选。
              </p>
            ) : (
              <>
                {curItem && (
                  <div className="picker-current-bar">
                    <span className="tag" data-tone="accent">当前已装</span>
                    <div className="picker-current-main">
                      <div className="item-name-group">
                        <span className={`item-name r-text-${Math.min(5, curItem.rarity)}`}>{curItem.name}</span>
                        <CrucibleTag item={curItem} />
                        <span style={{ fontSize: '0.75rem', color: 'var(--muted)', fontVariantNumeric: 'tabular-nums' }}>
                          Lv.{curItem.level}{curItem.plus_value > 0 ? ` (+${curItem.plus_value})` : ''}
                        </span>
                      </div>
                      <ItemSummary
                        variant="slot"
                        item={curItem}
                        visible={isScrollEffectsVisible(curItem)}
                        soulSlot={target.kind === 'soul_core' ? target.slot : undefined}
                      />
                    </div>
                  </div>
                )}

                <div className="picker-toolbar" data-kind={target.kind} data-location={Boolean(locationOptions)}>
                  <ItemSearchFields
                    search={pickerSearch}
                    setSearch={setPickerSearch}
                    options={pickerOptions}
                    scope={target.kind === 'equip' ? 'equipment' : target.kind === 'scroll' ? 'scrolls' : 'soul_cores'}
                  />
                  <div className={weaponOptions ? 'picker-weapon-filters' : 'picker-other-filters'}>
                    {weaponOptions && (
                      <>
                        <Select
                          label="武器类型"
                          value={pickerWeapon}
                          options={weaponOptions}
                          onChange={(nextWeapon) => {
                            setPickerWeapon(nextWeapon);
                            if (isMeleeWeaponSlot && target?.kind === 'equip') {
                              const nextOpts = buildEnhancedArtOptions(
                                compatibleItems,
                                codex?.enhanced_martial_arts,
                                { style: target.style, weaponCategory: nextWeapon },
                              );
                              setPickerEnhancedArts((prev) => pruneEnhancedArts(prev, nextOpts));
                            }
                          }}
                        />
                        <WeaponMarkSelect value={pickerMark} onChange={setPickerMark} />
                      </>
                    )}
                    {locationOptions && (
                      <Select label="位置" value={pickerLoc} options={locationOptions} onChange={setPickerLoc} />
                    )}
                    <Select label="排序" placeholder="排序" value={sortBy} options={sortOptions} onChange={setSortBy} />
                  </div>
                  {isMeleeWeaponSlot && (
                    <div className="picker-enhanced-row">
                      <EnhancedArtSelect
                        value={pickerEnhancedArtMode}
                        onChange={(mode) => {
                          setPickerEnhancedArtMode(mode);
                          if (mode === 'none') setPickerEnhancedArts([]);
                        }}
                      />
                      <MultiSelectCombobox
                        label="指定强化武技"
                        options={pickerEnhancedArtOptions}
                        selected={pickerEnhancedArts}
                        placeholder={
                          pickerEnhancedArtMode === 'none'
                            ? '已选「无强化武技」'
                            : '搜索神宝强化武技（如 瑞云、拔即斩…）'
                        }
                        emptyLabel="当前武器无匹配强化武技"
                        onSelectedChange={(next) => {
                          if (pickerEnhancedArtMode === 'none' && next.length > 0) {
                            setPickerEnhancedArtMode('has');
                          }
                          setPickerEnhancedArts(next);
                        }}
                      />
                    </div>
                  )}
                </div>

                <div className="picker-meta-bar">
                  <span>
                    匹配 <strong>{pickerCandidates.length}</strong> / 共 {compatibleItems.length} 件
                    {sortHint ? ` · ${sortHint}` : ''}
                  </span>
                  <div className="picker-meta-actions">
                    {target.kind !== 'scroll' && (
                      <label className="picker-locked-toggle">
                        <input
                          type="checkbox"
                          checked={pickerLockedOnly}
                          onChange={(e) => setPickerLockedOnly(e.target.checked)}
                        />
                        <span>仅看已锁定</span>
                      </label>
                    )}
                    {hasPickerFilters && (
                      <button type="button" className="quiet sm" onClick={resetPickerFilters}>
                        重置筛选
                      </button>
                    )}
                  </div>
                </div>

                <div className="picker-list" ref={pickerListRef}>
                  {pickerCandidates.length === 0 ? (
                    <div className="picker-empty">
                      <span>当前条件下没有适配此槽位的物品</span>
                      {hasPickerFilters && (
                        <button type="button" className="sm" onClick={resetPickerFilters}>
                          重置筛选
                        </button>
                      )}
                    </div>
                  ) : (
                    pickerCandidates.map((it) => {
                      const isCurrentSlot = it.kind === 'scroll'
                        ? Boolean(curItem && scrollStableKey(curItem) === scrollStableKey(it))
                        : Boolean(curItem && curItem.uid === it.uid);
                      const otherSlots = it.kind === 'scroll'
                        ? (target.kind === 'scroll'
                            ? ((target.style === 'samurai' ? ninjaScroll : samuraiScroll) &&
                                scrollStableKey((target.style === 'samurai' ? ninjaScroll : samuraiScroll)!) === scrollStableKey(it)
                                ? [target.style === 'samurai' ? '忍者·绘卷' : '武士·绘卷']
                                : [])
                            : [])
                        : (currentPickerState.otherByUid.get(it.uid) ?? []);
                      const swapSlot = it.kind === 'scroll' ? undefined : currentPickerState.sameGroupByUid.get(it.uid);
                      const unmet = activeDraft ? getUnmetStatReqs(it, activeDraft.attributes) : [];
                      const unrevealedScroll = isScrollUnrevealed(it);
                      const scrollVisible = isScrollEffectsVisible(it);
                      return (
                        <div
                          key={`${it.location}-${it.slot_index}-${it.uid}`}
                          aria-selected={isCurrentSlot || undefined}
                          className={`item-row r-${Math.min(5, it.rarity)}`}
                          onClick={() => onAssign(it)}
                        >
                          <div className="item-row-top">
                            <div className="item-name-group">
                              <span className={`item-name r-text-${Math.min(5, it.rarity)}`}>{it.name}</span>
                              <CrucibleTag item={it} />
                              {isWorn(it) && <span className="tag" data-tone="accent">穿戴中</span>}
                              {it.equipped_onmyo_seat && (
                                <span className="tag" data-tone="accent">存档 · {it.equipped_onmyo_seat}</span>
                              )}
                              {unrevealedScroll && (
                                <button
                                  type="button"
                                  className="scroll-eye-btn"
                                  data-revealed={scrollVisible ? 'true' : undefined}
                                  aria-pressed={scrollVisible}
                                  aria-label={scrollVisible ? '隐藏未解锁词条' : '显示未解锁词条'}
                                  title={scrollVisible ? '点击隐藏未解锁词条' : '点击显示具体词条'}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleScrollReveal(it);
                                  }}
                                >
                                  {scrollVisible ? <EyeOff size={13} /> : <Eye size={13} />}
                                </button>
                              )}
                              <span style={{ fontSize: '0.76rem', color: 'var(--muted)', fontVariantNumeric: 'tabular-nums' }}>
                                Lv.{it.level}
                                {it.plus_value > 0 ? ` (+${it.plus_value})` : ''}
                              </span>
                              {it.kind === 'armor' && armorToughnessLabel(it) && (
                                <span className="tag" data-tone="muted">
                                  {armorToughnessLabel(it)}
                                </span>
                              )}
                              {it.location === 'storehouse' && (
                                <span className="tag" data-tone="muted">
                                  仓库
                                </span>
                              )}
                              {unrevealedScroll && (
                                <span className="tag" data-tone="muted">
                                  未解锁
                                </span>
                              )}
                              {it.scroll_remaining_attempts != null && (
                                <span
                                  className="tag"
                                  data-tone={it.scroll_remaining_attempts === 0 ? 'warning' : 'muted'}
                                >
                                  余 {it.scroll_remaining_attempts} 次
                                </span>
                              )}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                              {unmet.length > 0 && (
                                <span className="tag" data-tone="danger">
                                  缺 {unmet.map((u) => `${u.name}${u.missing}`).join('/')}
                                </span>
                              )}
                              {isCurrentSlot ? (
                                <span className="tag" data-tone="success">
                                  当前槽位
                                </span>
                              ) : otherSlots.length > 0 && (
                                <span
                                  className="tag"
                                  data-tone="warning"
                                  title={
                                    swapSlot
                                      ? `本方案已占用：${otherSlots.join('、')}（点击将与「${swapSlot}」${curItem ? '互换槽位' : '移动至此槽'}）`
                                      : `本方案已占用：${otherSlots.join('、')}`
                                  }
                                >
                                  {swapSlot ? `已装于${swapSlot} · ${curItem ? '互换' : '移动'}` : `本方案 · ${otherSlots[0]}${otherSlots.length > 1 ? ` +${otherSlots.length - 1}` : ''}`}
                                </span>
                              )}
                            </div>
                          </div>
                          <ItemSummary
                            variant="picker"
                            item={it}
                            visible={scrollVisible}
                            soulSlot={target.kind === 'soul_core' ? target.slot : undefined}
                          />
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </>
        );
      })()}
    </Dialog>
  );
}
