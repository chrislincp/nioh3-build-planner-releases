//! v3.0.2.0 battle preparation records. All offsets below (except the table
//! header and occupied flag) are relative to the first UTF-16 name unit.
use crate::lfmb::{GameCatalog, ItemKind};
use crate::parser::{
    InventoryItem, NativeEquipmentSet, SaveSnapshot, ShortcutPages, SET_EQ_TO_SC_OFFSET, SET_NAME_TO_EQ_OFFSET,
    SET_STRIDE, STOREHOUSE_STRIDE,
};
use crate::patch::PatchError;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const SLOT_COUNT: usize = 20;
const NAME_OFFSET: usize = 0x2ef0;
const NAME_SIZE: usize = 64;
pub const NAME_MAX_UNITS: usize = NAME_SIZE / 2;
const IDS: usize = 0x1688;
const COUNTS: usize = 0x16c8;
const GUARDIAN_SPIRITS: usize = 0x1708;
const STATS: usize = 0x1ed0;

const TABLE_HEADER: [u8; 12] = [
    0x68, 0xb0, 0x6a, 0x7d, 0x44, 0x10, 0x0a, 0, 0x40, 0x10, 0x0a, 0,
];

// Construct only from the complete tagged table, never from a heuristic item
// match or an offset supplied by the frontend. The start may be unaligned.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct NativeTable {
    start: usize,
}

pub(crate) fn locate_table(plain: &[u8]) -> Option<NativeTable> {
    let start = 0x400000usize.min(plain.len());
    let region = plain.get(start..plain.len())?;
    let start = start + crate::parser::unique_tag_end(region, &TABLE_HEADER)?;
    plain.get(start..start + SLOT_COUNT * SET_STRIDE)?;
    Some(NativeTable { start })
}

impl NativeTable {
    pub(crate) fn first_name(self) -> usize {
        self.start + NAME_OFFSET
    }

    fn slot(self, index: usize) -> std::ops::Range<usize> {
        let start = self.start + index * SET_STRIDE;
        start..start + SET_STRIDE
    }

    pub(crate) fn inactive(self, plain: &[u8], index: usize) -> bool {
        plain[self.slot(index)][..4] == [0; 4]
    }

    // Table identity is global. Slot validity only governs that record, except
    // that untrusted references prevent proving which inventory items are safe.
    pub(crate) fn inspect(
        self,
        plain: &[u8],
        sets: &[NativeEquipmentSet],
        catalog: &GameCatalog,
    ) -> NativeSlots {
        let mut slots = NativeSlots::default();
        let mut names = Vec::new();
        let gear = NAME_OFFSET + SET_NAME_TO_EQ_OFFSET;
        let cores = gear + SET_EQ_TO_SC_OFFSET;
        for index in 0..SLOT_COUNT {
            let range = self.slot(index);
            let record = &plain[range.clone()];
            let equipment = &record[gear..gear + 23 * STOREHOUSE_STRIDE];
            let soul_cores = &record[cores..cores + 8 * STOREHOUSE_STRIDE];
            if record[..4] == [0; 4] {
                if record.iter().all(|&b| b == 0) {
                    slots.empty.push(index);
                } else if only_name_remains(record) {
                    names.push(index);
                } else if !references_match(equipment, &[], catalog)
                    || !references_match(soul_cores, &[], catalog)
                {
                    slots.issues[index] = Some(NativeSlotIssue::References);
                }
                // Preserve unknown inactive records even when no items are at risk.
                continue;
            }
            let set = sets.iter().find(|s| s.index == index);
            slots.issues[index] = match set {
                Some(s) if record[..4] == [1, 0, 0, 0]
                    && s.file_offset == range.start + NAME_OFFSET
                    && references_match(equipment, &s.items, catalog)
                    && references_match(soul_cores, &s.soul_cores, catalog)
                    && !s.items.iter().any(|r| r.set_slot == 11) =>
                {
                    s.attributes.is_none().then_some(NativeSlotIssue::Attributes)
                }
                _ => Some(NativeSlotIssue::References),
            };
        }
        slots.empty.extend(names);
        slots
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum NativeSlotIssue {
    Attributes,
    References,
}

#[derive(Default)]
pub(crate) struct NativeSlots {
    pub empty: Vec<usize>,
    pub issues: [Option<NativeSlotIssue>; SLOT_COUNT],
}

impl NativeSlots {
    pub fn references_valid(&self) -> bool {
        !self.issues.contains(&Some(NativeSlotIssue::References))
    }
}

// A name alone is recognizable only if the entire rest of the inactive
// record, including the padding after the UTF-16 string, is zero.
fn only_name_remains(record: &[u8]) -> bool {
    let (prefix, rest) = record.split_at(NAME_OFFSET);
    let (name, suffix) = rest.split_at(NAME_SIZE);
    if prefix.iter().chain(suffix).any(|&b| b != 0) {
        return false;
    }
    let units: Vec<_> = name.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
    let end = units.iter().position(|&u| u == 0).unwrap_or(units.len());
    units[end..].iter().all(|&u| u == 0)
        && String::from_utf16(&units[..end]).is_ok_and(|s| !s.trim().is_empty() && !s.chars().any(char::is_control))
}

// A well-formed reference may point to an item that was later sold. Check
// raw identities against parsed references, independently of current ownership.
fn references_match(
    raw: &[u8],
    parsed: &[crate::parser::NativeSetItemRef],
    catalog: &GameCatalog,
) -> bool {
    let mut refs = parsed.iter();
    for (index, slot) in raw.chunks_exact(STOREHOUSE_STRIDE).enumerate() {
        let id = u16::from_le_bytes([slot[0], slot[1]]);
        let uid = u32::from_le_bytes(slot[0x28..0x2c].try_into().unwrap());
        // Empty equipment positions can retain the game's FF sentinel and
        // old effect values. They are never allocated as whole set vacancies.
        if id == 0 && (slot.iter().all(|&b| b == 0) || crate::parser::has_empty_item_marker(slot)) {
            continue;
        }
        if !crate::parser::native_item_header_valid(slot, index, catalog)
            || matches!(uid, 0 | u32::MAX)
            || !refs.next().is_some_and(|r| r.set_slot == index && r.item_id == id && r.uid == uid)
        {
            return false;
        }
    }
    refs.next().is_none()
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct NativeItem {
    pub uid: u32,
    pub inv_index: u32,
    pub item_id: u16,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct NativeLoadout {
    pub samurai: [Option<NativeItem>; 11],
    pub ninja: [Option<NativeItem>; 11],
    pub soul_cores: [Option<NativeItem>; 8],
    pub attributes: [u32; 7],
    pub shortcuts: ShortcutPages,
    #[serde(default)]
    pub samurai_guardian_spirit_id: Option<u32>,
    #[serde(default)]
    pub ninja_guardian_spirit_id: Option<u32>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum NativeChange {
    Create {
        base_index: usize,
        loadout: Box<NativeLoadout>,
    },
    Overwrite {
        loadout: Box<NativeLoadout>,
    },
    Rename,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct NativeEdit {
    pub index: usize,
    pub name: String,
    #[serde(flatten)]
    pub change: NativeChange,
}

impl NativeEdit {
    pub fn label(&self) -> &'static str {
        match self.change {
            NativeChange::Create { .. } => "新增",
            NativeChange::Overwrite { .. } => "覆盖",
            NativeChange::Rename => "重命名",
        }
    }

    pub fn references_inventory_uid(&self, uid: u32) -> bool {
        self.loadout().is_some_and(|loadout| {
            // Slot 10 in each style is a scroll, unrelated to equipment with the same UID.
            loadout.slots().any(|(_, pos, slot)| {
                pos != 10 && slot.as_ref().is_some_and(|item| item.uid == uid)
            })
        })
    }

    fn loadout(&self) -> Option<&NativeLoadout> {
        match &self.change {
            NativeChange::Create { loadout, .. } | NativeChange::Overwrite { loadout } => {
                Some(loadout)
            }
            NativeChange::Rename => None,
        }
    }
}

fn invalid(message: impl Into<String>) -> PatchError {
    PatchError::NativeEdit(message.into())
}

fn fits(item: &InventoryItem, pos: usize) -> bool {
    match pos {
        0 | 1 => item.kind == ItemKind::MeleeWeapon,
        2 => item.kind == ItemKind::RangedWeapon,
        3..=7 => {
            item.kind == ItemKind::Armor
                && ["头", "胸胴身", "手臂腕", "腿膝腰", "足胫鞋"][pos - 3]
                    .chars()
                    .any(|c| item.category.contains(c))
        }
        8 | 9 => item.kind == ItemKind::Accessory,
        10 => item.kind == ItemKind::Scroll && item.scroll_unlocked == Some(true),
        _ => item.kind == ItemKind::SoulCore,
    }
}

impl NativeLoadout {
    // Physical slot 11 between styles is reserved, not part of either loadout.
    fn slots(&self) -> impl Iterator<Item = (usize, usize, &Option<NativeItem>)> {
        let equip = |start: usize| SET_NAME_TO_EQ_OFFSET + start * STOREHOUSE_STRIDE;
        self.samurai
            .iter()
            .enumerate()
            .map(move |(i, r)| (equip(i), i, r))
            .chain(
                self.ninja
                    .iter()
                    .enumerate()
                    .map(move |(i, r)| (equip(12 + i), i, r)),
            )
            .chain(self.soul_cores.iter().enumerate().map(|(i, r)| {
                (
                    SET_NAME_TO_EQ_OFFSET + SET_EQ_TO_SC_OFFSET + i * STOREHOUSE_STRIDE,
                    11,
                    r,
                )
            }))
    }

    fn write(
        &self,
        record: &mut [u8],
        inventory: &SaveSnapshot,
        plain: &[u8],
        catalog: &GameCatalog,
    ) -> Result<(), PatchError> {
        let character = inventory
            .character
            .as_ref()
            .ok_or_else(|| invalid("未能核实角色等级与初始属性"))?;
        if self
            .attributes
            .iter()
            .zip(character.initial_attributes)
            .any(|(&a, min)| !(min..=200).contains(&a))
        {
            return Err(invalid("加点不符合当前角色的属性上下限"));
        }
        let level = self.attributes.iter().sum::<u32>() - 35;
        let max_level = character.max_reachable_level.max(character.level);
        if level == 0 || level > max_level {
            return Err(invalid("加点超过当前角色可达到的最高等级或低于 1 级"));
        }
        for (i, v) in std::iter::once(level).chain(self.attributes).enumerate() {
            record[STATS + i * 4..STATS + i * 4 + 4].copy_from_slice(&v.to_le_bytes());
        }
        for group in [&self.samurai[..], &self.ninja[..], &self.soul_cores[..]] {
            let mut seen = HashSet::new();
            if group
                .iter()
                .flatten()
                .any(|r| !seen.insert((r.uid, r.inv_index)))
            {
                return Err(invalid("同一组槽位重复引用物品"));
            }
        }
        for (offset, pos, entry) in self.slots() {
            let dst = &mut record[offset..offset + STOREHOUSE_STRIDE];
            let Some(r) = entry else {
                dst.fill(0);
                continue;
            };
            let mut matches = inventory.items.iter().filter(|it| {
                it.uid == r.uid && it.inv_index == r.inv_index && it.item_id == r.item_id
            });
            let it = matches
                .next()
                .ok_or_else(|| invalid(format!("找不到配装物品 UID {}，请重新选择", r.uid)))?;
            if it.has_unknown_fields {
                return Err(PatchError::Unrecognized(it.name.clone()));
            }
            if matches.next().is_some() || !fits(it, pos) || it.inv_index == 0 || it.uid == 0 {
                return Err(invalid(format!(
                    "「{}」引用不唯一、槽位不符或绘卷未解锁",
                    it.name
                )));
            }
            dst.copy_from_slice(&plain[it.file_offset..it.file_offset + STOREHOUSE_STRIDE]);
        }
        for (slot_off, expected_style, opt_id) in [
            (GUARDIAN_SPIRITS, crate::lfmb::StyleKind::Samurai, self.samurai_guardian_spirit_id),
            (GUARDIAN_SPIRITS + 4, crate::lfmb::StyleKind::Ninja, self.ninja_guardian_spirit_id),
        ] {
            let Some(gs_id) = opt_id else { continue };
            let meta = crate::stat_cap_planner::guardian_spirit_by_save_id(gs_id)
                .ok_or_else(|| invalid(format!("未知守护灵 ID {}", gs_id)))?;
            let meta_style = crate::stat_cap_planner::guardian_spirit_style_kind(&meta.style);
            if meta_style != crate::lfmb::StyleKind::Shared && meta_style != expected_style {
                return Err(invalid(format!("守护灵「{}」与流派不匹配", meta.name)));
            }
            if !character.guardian_spirits.is_empty()
                && !character
                    .guardian_spirits
                    .iter()
                    .any(|g| g.save_id == gs_id && g.unlocked)
            {
                return Err(invalid(format!("守护灵「{}」尚未在当前存档解锁", meta.name)));
            }
            record[slot_off..slot_off + 4].copy_from_slice(&gs_id.to_le_bytes());
        }
        self.write_shortcuts(record, inventory, plain, catalog)
    }

    fn write_shortcuts(
        &self,
        record: &mut [u8],
        inventory: &SaveSnapshot,
        plain: &[u8],
        catalog: &GameCatalog,
    ) -> Result<(), PatchError> {
        let read = |buf: &[u8], i: usize| u16::from_le_bytes([buf[i], buf[i + 1]]);
        let mut ids = [0u16; 16];
        let mut counts = [0u16; 16];
        for (i, cell) in self.shortcuts.iter().flatten().enumerate() {
            let Some(name) = cell else { continue };
            // Reuse an actual ID/count pair, preferring the same position in the base.
            let sample = |r: &[u8], j: usize| {
                let id = read(r, IDS + j * 2);
                let count = read(r, COUNTS + j * 2);
                (id != 0
                    && read(r, IDS + 32 + j * 2) == id
                    && read(r, COUNTS + 32 + j * 2) == count
                    && catalog
                        .items
                        .get(&id)
                        .is_some_and(|it| it.name.trim() == name))
                .then_some((id, count))
            };
            let known = sample(record, i)
                .or_else(|| (0..16).find_map(|j| sample(record, j)))
                .or_else(|| {
                    inventory
                        .native_sets
                        .iter()
                        .filter(|s| s.write_issue.is_none())
                        .find_map(|s| (0..16).find_map(|j| sample(&plain[s.file_offset..], j)))
                });
            if let Some((id, count)) = known {
                ids[i] = id;
                counts[i] = count;
            } else {
                let mut options = catalog
                    .items
                    .values()
                    .filter(|it| it.kind == ItemKind::Other && it.name.trim() == name);
                let item = options
                    .next()
                    .ok_or_else(|| invalid(format!("无法识别快捷键「{name}」")))?;
                if options.next().is_some() || !catalog.shortcut_items.contains(name) {
                    return Err(invalid(format!(
                        "无法唯一确认快捷键「{name}」的道具 ID，请更换或清空"
                    )));
                }
                ids[i] = item.item_id;
                // The draft has no usage counts. Never invent inventory for new IDs.
            }
        }
        for (base, values) in [(IDS, ids), (COUNTS, counts)] {
            for bank in [base, base + 32] {
                for (i, v) in values.iter().enumerate() {
                    record[bank + i * 2..bank + i * 2 + 2].copy_from_slice(&v.to_le_bytes());
                }
            }
        }
        Ok(())
    }
}

pub(crate) fn apply(
    original: &[u8],
    patched: &mut [u8],
    snapshot: &SaveSnapshot,
    catalog: &GameCatalog,
    edits: &[NativeEdit],
    deletes: &[usize],
    allowed: &mut Vec<(usize, usize)>,
) -> Result<Vec<(usize, String)>, PatchError> {
    if edits.is_empty() && deletes.is_empty() {
        return Ok(vec![]);
    }
    let table = locate_table(original)
        .filter(|t| {
            snapshot.capabilities.native_set_write_enabled
                && Some(t.first_name()) == snapshot.anchors.equipment_sets_offset
        })
        .ok_or_else(|| invalid("战斗准备表位置或槽位未通过复核，已中止写入"))?;
    let slots = table.inspect(original, &snapshot.native_sets, catalog);
    if slots.empty != snapshot.native_empty_slots {
        return Err(invalid("战斗准备空槽已变化，已中止写入"));
    }
    let removed: HashSet<_> = deletes.iter().copied().collect();
    let mut used = HashSet::new();
    if removed.len() != deletes.len() || deletes.iter().any(|&i| i >= SLOT_COUNT) {
        return Err(invalid("战斗准备删除槽位越界或重复"));
    }
    for edit in edits {
        if edit.index >= SLOT_COUNT
            || !used.insert(edit.index)
            || (removed.contains(&edit.index)
                && !matches!(edit.change, NativeChange::Create { .. }))
        {
            return Err(invalid("战斗准备槽位越界或操作冲突"));
        }
    }
    let existing = |index: usize, rename: bool| {
        let set = snapshot.native_sets.iter()
            .find(|s| s.index == index && index < SLOT_COUNT && !table.inactive(original, index))
            .ok_or(PatchError::NativeSetNotFound(index))?;
        match slots.issues[index] {
            Some(NativeSlotIssue::References) => Err(invalid(format!("战斗准备 #{} 的物品引用无法核对，原槽位只读", index + 1))),
            Some(NativeSlotIssue::Attributes) if !rename => Err(invalid(format!("战斗准备 #{} 的加点无法核对，仅可重命名", index + 1))),
            _ => Ok(set),
        }
    };
    let mut deleted = vec![];
    for &index in deletes {
        let found = existing(index, false)?;
        let range = table.slot(index);
        allowed.push((range.start, range.end));
        patched[range].fill(0);
        deleted.push((index, found.name.clone()));
    }
    let creates = edits
        .iter()
        .filter(|e| matches!(e.change, NativeChange::Create { .. }))
        .count();
    if snapshot.native_sets.len() - removed.len() + creates > SLOT_COUNT {
        return Err(invalid("写入后战斗准备将超过 20 套"));
    }
    for edit in edits {
        let name = &edit.name;
        let name_units = name.encode_utf16().count();
        if name.trim().is_empty()
            || name.trim() != name
            || name.chars().any(char::is_control)
            || name_units > NAME_MAX_UNITS
        {
            return Err(invalid(
                "名称需为 1–32 个 UTF-16 单元（最多 32 字），不能包含控制字符或首尾空白",
            ));
        }
        let range = table.slot(edit.index);
        let start = range.start + NAME_OFFSET;
        let mut record = match edit.change {
            NativeChange::Create { base_index, .. } => {
                if !removed.contains(&edit.index)
                    && !snapshot.native_empty_slots.contains(&edit.index)
                {
                    return Err(invalid("新增目标槽位非空"));
                }
                existing(base_index, false)?;
                allowed.push((range.start, range.end));
                original[table.slot(base_index)].to_vec()
            }
            NativeChange::Overwrite { .. } | NativeChange::Rename => {
                existing(edit.index, matches!(edit.change, NativeChange::Rename))?;
                allowed.push((start, start + NAME_SIZE));
                original[range.clone()].to_vec()
            }
        };
        let data = &mut record[NAME_OFFSET..];
        if name_units == NAME_MAX_UNITS && data[NAME_SIZE..NAME_SIZE + 2] != [0, 0] {
            return Err(invalid(
                "当前槽位名称尾部非空，为安全起见请将名称控制在 31 字以内",
            ));
        }
        data[..NAME_SIZE].fill(0);
        for (i, v) in name.encode_utf16().enumerate() {
            data[i * 2..i * 2 + 2].copy_from_slice(&v.to_le_bytes());
        }
        if let Some(loadout) = edit.loadout() {
            loadout.write(data, snapshot, original, catalog)?;
            if matches!(edit.change, NativeChange::Overwrite { .. }) {
                for (off, _, _) in loadout.slots() {
                    allowed.push((start + off, start + off + STOREHOUSE_STRIDE));
                }
                allowed.extend([
                    (start + IDS, start + COUNTS + 64),
                    (start + STATS, start + STATS + 32),
                ]);
                if loadout.samurai_guardian_spirit_id.is_some() {
                    allowed.push((start + GUARDIAN_SPIRITS, start + GUARDIAN_SPIRITS + 4));
                }
                if loadout.ninja_guardian_spirit_id.is_some() {
                    allowed.push((start + GUARDIAN_SPIRITS + 4, start + GUARDIAN_SPIRITS + 8));
                }
            }
        }
        patched[range].copy_from_slice(&record);
    }
    Ok(deleted)
}

pub(crate) fn verify(
    before: &SaveSnapshot,
    after: &SaveSnapshot,
    edits: &[NativeEdit],
    deletes: &[usize],
) -> Result<(), PatchError> {
    if edits.is_empty() && deletes.is_empty() {
        return Ok(());
    }
    if !after.capabilities.native_set_write_enabled
        || before.anchors.equipment_sets_offset != after.anchors.equipment_sets_offset
    {
        return Err(invalid("战斗准备表重读位置或结构不一致"));
    }
    for &i in deletes {
        // Reused slots are verified as complete new records below.
        let reused = edits.iter().any(|e| e.index == i && matches!(e.change, NativeChange::Create { .. }));
        if !reused && !after.native_empty_slots.contains(&i) {
            return Err(invalid("删除后槽位未清空"));
        }
    }
    for edit in edits {
        let set = after
            .native_sets
            .iter()
            .find(|s| s.index == edit.index && s.name == edit.name)
            .ok_or_else(|| invalid("战斗准备名称重读不一致"))?;
        if let Some(loadout) = edit.loadout() {
            if set.write_issue.is_some() || set.missing_count != 0 {
                return Err(invalid("写入后战斗准备存在缺失引用"));
            }
            if set.attributes.as_ref() != Some(&loadout.attributes)
                || set.shortcuts.as_ref() != Some(&loadout.shortcuts)
            {
                return Err(invalid("属性或快捷键重读不一致"));
            }
            if loadout.samurai_guardian_spirit_id.is_some()
                && set.samurai_guardian_spirit_id != loadout.samurai_guardian_spirit_id
            {
                return Err(invalid("武士守护灵重读不一致"));
            }
            if loadout.ninja_guardian_spirit_id.is_some()
                && set.ninja_guardian_spirit_id != loadout.ninja_guardian_spirit_id
            {
                return Err(invalid("忍者守护灵重读不一致"));
            }
            for (off, pos, expected) in loadout.slots() {
                let (refs, base) = if pos == 11 {
                    (&set.soul_cores, SET_NAME_TO_EQ_OFFSET + SET_EQ_TO_SC_OFFSET)
                } else {
                    (&set.items, SET_NAME_TO_EQ_OFFSET)
                };
                let actual = refs
                    .iter()
                    .find(|r| r.set_slot == (off - base) / STOREHOUSE_STRIDE && r.resolved_inv_index == Some(r.inv_index))
                    .map(|r| NativeItem {
                        uid: r.uid,
                        inv_index: r.inv_index,
                        item_id: r.item_id,
                    });
                if actual.as_ref() != expected.as_ref() {
                    return Err(invalid("装备或魂核重读不一致"));
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        checksum::patch_user_checksum,
        crypto::decrypt_user_save,
        fixtures::{build_synthetic_encrypted_save, synthetic_catalog},
        parser::{parse_user_save, V302_SETS_HINT},
        patch::apply_staged_patches,
    };

    #[test]
    fn native_slot_issues_are_isolated_but_uncertain_references_block_unlocks() {
        use crate::patch::LockPatchOp;

        let catalog = synthetic_catalog();
        let mut plain = decrypt_user_save(&build_synthetic_encrypted_save()).unwrap();
        let table = locate_table(&plain).unwrap();
        let slot = |i| table.slot(i);
        let name = |i| slot(i).start + NAME_OFFSET;
        plain.copy_within(slot(0), slot(1).start);
        // Only the set with bad stats uses this otherwise unprotected bag weapon.
        let bag_weapon = 0x270306 + 2 * crate::parser::BAG_STRIDE;
        plain[bag_weapon + crate::patch::LOCK_FLAG_OFFSET] |= crate::patch::LOCK_FLAG_BIT;
        plain.copy_within(bag_weapon..bag_weapon + STOREHOUSE_STRIDE, name(0) + SET_NAME_TO_EQ_OFFSET);
        plain[name(0) + STATS] = 0;
        plain[name(2)..name(2) + 2].copy_from_slice(&('旧' as u16).to_le_bytes());
        plain[name(3)..name(3) + 2].copy_from_slice(&0xd800u16.to_le_bytes());
        plain[name(4)] = b'A';
        plain[name(4) + 4] = b'B';
        plain[slot(5).end - 1] = 1;
        patch_user_checksum(&mut plain).unwrap();
        let snap = parse_user_save(&plain, "stats", &catalog).unwrap();
        assert_eq!(snap.native_sets.len(), 2);
        assert_eq!(snap.native_sets[0].write_issue, Some(NativeSlotIssue::Attributes));
        assert_eq!(snap.native_sets[1].write_issue, None);
        assert_eq!(snap.native_empty_slots, (6..20).chain([2]).collect::<Vec<_>>());
        assert!(snap.capabilities.write_lock_enabled && snap.capabilities.bulk_unlock_enabled);
        let protected = snap.items.iter().find(|i| i.uid == 0x10003).unwrap();
        assert!(protected.locked && !protected.can_bulk_unlock());
        assert_eq!(protected.referenced_by_sets, [snap.native_sets[0].name.clone()]);
        let unlock = LockPatchOp { uid: protected.uid, inv_index: protected.inv_index, set_locked: false };
        assert!(matches!(apply_staged_patches(&plain, &[unlock], &[], &[], &[], &catalog), Err(PatchError::InUse(_))));
        let lock = LockPatchOp { uid: 0x10002, inv_index: 0x1002, set_locked: true };
        let out = apply_staged_patches(&plain, &[lock.clone()], &[], &[], &[], &catalog).unwrap();
        let locked = parse_user_save(&out.encrypted_bytes, "locked", &catalog).unwrap();
        assert!(locked.items.iter().any(|i| i.uid == lock.uid && i.locked));

        let rename = |index| NativeEdit { index, name: "独立改名".into(), change: NativeChange::Rename };
        let gear = name(0) + SET_NAME_TO_EQ_OFFSET;
        for offset in [slot(0).start, gear + 4, gear + SET_EQ_TO_SC_OFFSET + 0x30, name(5) + SET_NAME_TO_EQ_OFFSET] {
            let old = plain[offset];
            plain[offset] = 9;
            let sets = &snap.native_sets;
            let slots = table.inspect(&plain, sets, &catalog);
            assert!(!slots.references_valid(), "offset {offset:x}");
            plain[offset] = old;
        }
        plain[gear + 4] = 0;
        patch_user_checksum(&mut plain).unwrap();
        let broken = parse_user_save(&plain, "broken", &catalog).unwrap();
        assert_eq!(broken.native_sets[0].write_issue, Some(NativeSlotIssue::References));
        assert!(!broken.capabilities.write_lock_enabled && !broken.capabilities.bulk_unlock_enabled);
        assert!(broken.capabilities.native_set_write_enabled);
        assert!(apply_staged_patches(&plain, &[lock], &[], &[], &[], &catalog).is_err());
        for (edits, deletes) in [(vec![rename(1), rename(0)], vec![]), (vec![], vec![0])] {
            assert!(apply(&plain, &mut plain.clone(), &broken, &catalog, &edits, &deletes, &mut vec![]).is_err());
        }
        let out = apply_staged_patches(&plain, &[], &[], &[], &[rename(1)], &catalog).unwrap();
        let after = decrypt_user_save(&out.encrypted_bytes).unwrap();
        assert!(after[slot(0)] == plain[slot(0)]);
        assert!(after[slot(2).start..slot(19).end] == plain[slot(2).start..slot(19).end]);
    }

    #[test]
    fn native_batch_checks_boundaries_inputs_and_roundtrip() {
        let mut plain = decrypt_user_save(&build_synthetic_encrypted_save()).unwrap();
        let mut catalog = synthetic_catalog();
        // Exercise an arbitrary origin word during creation and overwrite.
        let scroll = parse_user_save(&plain, "source", &catalog).unwrap().anchors.scrolls_offset.unwrap();
        plain[scroll + 4..scroll + 6].copy_from_slice(&0xabcdu16.to_le_bytes());
        // Populate character signatures, two more occupied slots and opaque metadata.
        plain[0x28..0x2c].copy_from_slice(&1u32.to_le_bytes());
        for (offset, tag) in [(0x3ddfddusize, 0x607e11ffu32), (0x3ddfdd + 40, 0x614d187e)] {
            for (i, x) in [tag, 32, 7, 6, 5, 5, 5, 5, 5, 5].iter().enumerate() {
                plain[offset + 4 * i..offset + 4 * i + 4].copy_from_slice(&x.to_le_bytes());
            }
        }
        let table = locate_table(&plain).unwrap();
        let slot = |i| table.slot(i);
        plain[table.start + 80] = 77;
        for i in 1..=3 {
            plain.copy_within(slot(0), slot(i).start);
            plain[slot(i).start + 80] = i as u8;
        }
        let mut drug = catalog.items[&0x8fba].clone();
        drug.name = "仙药".into();
        drug.kind = ItemKind::Other;
        drug.item_id = 123;
        catalog.items.insert(123, drug);
        catalog.shortcut_items.push("仙药".into());
        patch_user_checksum(&mut plain).unwrap();
        let snap = parse_user_save(&plain, "test", &catalog).unwrap();
        assert_eq!(snap.native_empty_slots, (4..20).collect::<Vec<_>>());
        let mut l = NativeLoadout {
            samurai: std::array::from_fn(|_| None),
            ninja: std::array::from_fn(|_| None),
            soul_cores: std::array::from_fn(|_| None),
            attributes: [6, 5, 5, 5, 5, 5, 5],
            shortcuts: Default::default(),
            samurai_guardian_spirit_id: Some(15), // 狗宾 (Samurai)
            ninja_guardian_spirit_id: Some(137),  // 凤 (Ninja)
        };
        l.samurai[0] = Some(NativeItem {
            uid: 0x10001,
            inv_index: 0x1001,
            item_id: 0x8fba,
        });
        l.ninja[10] = Some(NativeItem {
            uid: 0x40001,
            inv_index: 0x3001,
            item_id: 0xe604,
        });
        l.shortcuts[3][3] = Some("仙药".into());
        let rename = NativeEdit {
            index: 0,
            name: "测".repeat(32),
            change: NativeChange::Rename,
        };
        let create = NativeEdit {
            index: 19,
            name: "新增".into(),
            change: NativeChange::Create {
                base_index: 2,
                loadout: Box::new(l.clone()),
            },
        };
        assert!(create.references_inventory_uid(0x10001));
        assert!(!create.references_inventory_uid(0x40001));
        let overwrite = NativeEdit {
            index: 2,
            name: "覆盖".into(),
            change: NativeChange::Overwrite {
                loadout: Box::new(l.clone()),
            },
        };
        let reject = |edit: NativeEdit, del: &[usize]| {
            assert!(apply(
                &plain,
                &mut plain.clone(),
                &snap,
                &catalog,
                &[edit],
                del,
                &mut vec![]
            )
            .is_err());
        };
        reject(create.clone(), &[19]);
        reject(
            NativeEdit {
                index: 20,
                ..create.clone()
            },
            &[],
        );
        reject(
            NativeEdit {
                index: 0,
                ..create.clone()
            },
            &[],
        );
        reject(
            NativeEdit {
                index: 4,
                ..rename.clone()
            },
            &[],
        );
        reject(
            NativeEdit {
                name: "一".repeat(33),
                ..rename.clone()
            },
            &[],
        );
        reject(
            NativeEdit {
                name: "𠮷".repeat(17),
                ..rename.clone()
            },
            &[],
        );
        reject(
            NativeEdit {
                name: "abc\0def".into(),
                ..rename.clone()
            },
            &[],
        );
        for field in 0..7 {
            let mut bad = l.clone();
            match field {
                0 => bad.attributes[0] = 7,
                1 => bad.samurai[0].as_mut().unwrap().uid += 99,
                2 => bad.samurai[1] = bad.samurai[0].clone(),
                3 => bad.shortcuts[0][0] = Some("未知快捷键".into()),
                4 => bad.samurai_guardian_spirit_id = Some(137), // ninja-only spirit in samurai slot
                5 => bad.ninja_guardian_spirit_id = Some(99999), // unknown spirit ID
                _ => {
                    // Unrevealed scroll, even though its identity matches.
                    bad.ninja[10] = Some(NativeItem { uid: 0x40002, inv_index: 0x3002, item_id: 0xd523 });
                }
            }
            reject(
                NativeEdit {
                    index: 2,
                    name: "错误".into(),
                    change: NativeChange::Overwrite {
                        loadout: Box::new(bad),
                    },
                },
                &[],
            );
        }
        reject(rename.clone(), &[0]);
        reject(overwrite.clone(), &[2]);
        reject(create.clone(), &[1, 1]);
        let mut full = plain.clone();
        for i in 4..SLOT_COUNT {
            full.copy_within(slot(0), slot(i).start);
        }
        patch_user_checksum(&mut full).unwrap();
        let reuse = apply_staged_patches(&full, &[], &[], &[19], &[create.clone()], &catalog).unwrap();
        let full_after = parse_user_save(&reuse.encrypted_bytes, "reuse", &catalog).unwrap();
        assert_eq!(full_after.native_sets.len(), SLOT_COUNT);
        assert!(full_after.native_empty_slots.is_empty());
        assert_eq!(full_after.native_sets[19].name, "新增");
        assert_eq!(decrypt_user_save(&reuse.encrypted_bytes).unwrap()[slot(19).start + 80], 2);

        let request = serde_json::to_value([rename, create, overwrite]).unwrap();
        let edits: Vec<NativeEdit> = serde_json::from_value(request).unwrap();
        let result = apply_staged_patches(&plain, &[], &[], &[1], &edits, &catalog).unwrap();
        let out = decrypt_user_save(&result.encrypted_bytes).unwrap();
        assert!(out[slot(1)].iter().all(|&v| v == 0));
        assert_eq!(plain[slot(3)], out[slot(3)]);
        assert_eq!(out[slot(2).start + 80], 2);
        assert_eq!(out[slot(19).start + 80], 2);
        assert_eq!(
            out[slot(0).start..V302_SETS_HINT],
            plain[slot(0).start..V302_SETS_HINT]
        );
        assert_eq!(
            out[V302_SETS_HINT + 64..slot(0).end],
            plain[V302_SETS_HINT + 64..slot(0).end]
        );
        let parsed = parse_user_save(&out, "test", &catalog).unwrap();
        assert_eq!(
            parsed
                .native_sets
                .iter()
                .map(|s| s.index)
                .collect::<Vec<_>>(),
            [0, 2, 3, 19]
        );
        assert_eq!(parsed.native_sets[0].name, "测".repeat(32));
        assert_eq!(parsed.native_sets[3].items[1].set_slot, 22);
        for index in [2, 19] {
            let offset = slot(index).start + NAME_OFFSET + SET_NAME_TO_EQ_OFFSET + 22 * STOREHOUSE_STRIDE;
            assert_eq!(&out[offset..offset + STOREHOUSE_STRIDE], &plain[scroll..scroll + STOREHOUSE_STRIDE]);
        }
        assert!(parsed.native_sets[1].soul_cores.is_empty());
        assert_eq!(parsed.native_sets[1].shortcuts.as_ref(), Some(&l.shortcuts));
        assert!(parsed.checksum_valid);
    }
}
