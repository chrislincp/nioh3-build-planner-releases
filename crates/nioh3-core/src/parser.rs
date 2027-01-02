//! Dynamic signature-anchored read-only parser for Nioh 3 PC `SAVEDATA.BIN`.
//!
//! Never modifies any bytes on disk. Locates Backpack (`0xF0`), Storehouse (`0xE8`),
//! Scrolls (`0xE8`), and Native Equipment Sets (`0x80D0`) dynamically so minor patch
//! offset shifts (like v3.0.2.0's `+0x2A0` shift) are handled automatically.

use crate::checksum::{verify_user_checksum, ChecksumError};
use crate::crypto::{decrypt_user_save, CryptoError, USER_SAVE_SIZE};
use crate::lfmb::{ArmorWeight, GameCatalog, ItemKind, SoulCoreDef, StyleKind};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use thiserror::Error;

pub const BAG_STRIDE: usize = 0xF0;
pub const BAG_SLOTS: usize = 2500;
pub const STOREHOUSE_STRIDE: usize = 0xE8;
pub const STOREHOUSE_SLOTS: usize = 4000;
pub const SCROLL_STRIDE: usize = 0xE8;
pub const SCROLL_SLOTS: usize = 400;
pub const SET_STRIDE: usize = 0x80D0;
pub const SET_NAME_TO_EQ_OFFSET: usize = 0xC8;
pub const SET_EQ_TO_SC_OFFSET: usize = 0x1648; // 0x7AD5B8 - 0x7ABF70

// Known v3.0.2.0 layout hints (used as fast-path probes, verified structurally)
const V302_BAG_HINT: usize = 0x270306;
const V302_STOREHOUSE_HINT: usize = 0x18D9FA;
const V302_SCROLL_HINT: usize = 0x176F6E;
pub(crate) const V302_SETS_HINT: usize = 0x7ABEA8;
const V302_ONMYO_BOX_HINT: usize = 0x36E59E;
const ONMYO_BOX_TAG: [u8; 8] = [0xB6, 0xE4, 0xBF, 0x36, 0x04, 0x00, 0x00, 0x00];
const ONMYO_BOX_ENTRY_SIZE: usize = 12;
const ONMYO_BOX_MAX_SLOTS: usize = 10;

// Legacy v2.x layout hints
const LEGACY_BAG_HINT: usize = 0x270066;
const LEGACY_STOREHOUSE_HINT: usize = 0x18D75A;
const LEGACY_SCROLL_HINT: usize = 0x176CCE;

const RARITY_NAMES: [&str; 6] = ["粗物", "名器", "大名器", "特大名器", "神器", "神宝"];

#[derive(Debug, Error)]
pub enum ParseError {
    #[error("crypto error: {0}")]
    Crypto(#[from] CryptoError),
    #[error("checksum error: {0}")]
    Checksum(#[from] ChecksumError),
    #[error("could not locate inventory array in decrypted save")]
    InventoryNotFound,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemLocation {
    Backpack,
    Storehouse,
    Scrolls,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ItemEffect {
    pub slot: u8,
    pub prefix: u16,
    pub effect_id: u16,
    pub name: String,
    pub raw_value: u32,
    pub formatted_value: String,
    pub is_star: bool,
    pub is_grace: bool,
    pub is_set_bonus: bool,
    pub is_fixed: bool,
    /// Reference 咒 threshold for a verified intrinsic soul core effect.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required_magic: Option<u16>,
    /// Display-only prediction for 未完成的杰作. This is not an active Grace.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finishing_grace_name: Option<String>,
    pub is_tempered: bool,
    pub is_accessory_skill: bool,
    pub is_soul_core_special: bool,
    pub has_flag_0x08: bool,
    pub conflict_pool: u8,
    pub meta_b9: u8,
    pub meta_b10: u8,
    pub recognized: bool,
    /// Raw roll percentile (`plain[so + 0x0C]`), used for scroll reroll seeding.
    #[serde(default)]
    pub roll_percent: u8,
    /// Raw slot tail word (`u32@+0x14`), bit 0 marks special scroll effect pool (六道/三界指引).
    #[serde(default)]
    pub tail_1: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InventoryItem {
    /// Stable candidate UID (`u32@+0x28`), unique across bag & storehouse in single snapshot.
    pub uid: u32,
    /// Placement / acquisition index (`u32@+0x1C`), shared by Equipment Sets.
    pub inv_index: u32,
    pub location: ItemLocation,
    pub slot_index: usize,
    pub file_offset: usize,
    pub item_id: u16,
    pub appearance_id: u16,
    pub name: String,
    pub category_id: u8,
    pub category: String,
    pub kind: ItemKind,
    pub style_hint: Option<StyleKind>,
    pub armor_weight: Option<ArmorWeight>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_weight_tenths: Option<u16>,
    /// Base armor toughness from `archive_03[282] +0x0FC`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_toughness: Option<u16>,
    /// Candidate armor remodel selectors, not an absolute weight.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub armor_remodel: Option<[u8; 2]>,
    pub level: u16,
    pub plus_value: u16,
    pub rarity: u8,
    pub rarity_name: String,
    pub familiarity_raw: u32,
    pub flags1: u8,
    pub flags2: u8,
    /// Decoded from `flags1 & 0x04` (candidate until S0-01 A0-A4 confirms on live game).
    pub locked: bool,
    pub is_new: bool,
    pub is_favourite: bool,
    pub is_crucible: bool,
    /// Ethereal weapon Enhanced Martial Art ID (`u16@+0x12`), resolved via `archive_03[1094]`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enhanced_martial_art_id: Option<u16>,
    /// Ethereal weapon Enhanced Martial Art name (e.g. `瑞云`, `拔即斩`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enhanced_martial_art_name: Option<String>,
    /// Crucible weapon martial art name (`u16@+0x10`, e.g. `昂龙牙`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crucible_martial_art_name: Option<String>,
    pub equipped_samurai_slot: Option<String>,
    pub equipped_ninja_slot: Option<String>,
    pub equipped_onmyo_seat: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub soul_core: Option<SoulCoreDef>,
    pub referenced_by_sets: Vec<String>,
    pub effects: Vec<ItemEffect>,
    pub grace_name: Option<String>,
    pub set_name: Option<String>,
    pub star_count: u8,
    pub affix_slot_count: u8,
    pub stat_reqs: [u8; 7],
    pub has_unknown_fields: bool,
    /// For Scrolls (`ItemLocation::Scrolls`): `(plain[off + 0x1B] & 0x09) != 0`.
    pub scroll_unlocked: Option<bool>,
    /// For Scrolls (`ItemLocation::Scrolls`): remaining challenge attempts (`plain[off + 0x33]`).
    pub scroll_remaining_attempts: Option<u8>,
    /// For Scrolls (`ItemLocation::Scrolls`): clear/reroll counter (`u16@+0x0C`).
    pub scroll_clear_count: Option<u16>,
    /// For Scrolls: fixed 32-bit seed (`u32@+0x20`).
    #[serde(default)]
    pub scroll_seed: Option<u32>,
    /// For Scrolls: generation revision (`plain[off + 0x0F]`, 0 maps to 2).
    #[serde(default)]
    pub scroll_revision: Option<u8>,
    /// For Scrolls: painting (`添画`) pity counter (`plain[off + 0x32]`).
    #[serde(default)]
    pub scroll_pity: Option<u8>,
    /// For Scrolls: whether painting (`添画`) has completed (`(plain[off + 0x1B] & 0x20) != 0`).
    #[serde(default)]
    pub scroll_painted: Option<bool>,
    /// For Scrolls: raw 32-bit flags word (`u32@+0x18`).
    #[serde(default)]
    pub scroll_raw_flags: Option<u32>,
    /// Zero-prefix slots are invisible but still participate in the reroll seed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub scroll_residuals: Vec<ScrollResidual>,
    /// Preview only. Post-unlock reroll when a six-affix scroll gains its seventh affix.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scroll_seventh_affix_round: Option<u16>,
    /// Raw 32-bit RNG seed (`u32@+0x20`) shared by Scrolls, Soul Cores, and Equipment.
    #[serde(default)]
    pub item_seed: u32,
    /// Reroll/clear counter (`u16@+0x0C`) used by Soul Core shrine rerolls and Equipment checks.
    #[serde(default)]
    pub reroll_count: u16,
    /// Raw 32-bit header flags word (`u32@+0x18`), e.g. Hell bit `0x10_0000`.
    #[serde(default)]
    pub item_raw_flags: u32,
}

impl InventoryItem {
    /// Only current usage and item data matter. Lock history is informational.
    pub fn can_bulk_unlock(&self) -> bool {
        self.locked
            && self.location != ItemLocation::Scrolls
            && !self.has_unknown_fields
            && self.equipped_samurai_slot.is_none()
            && self.equipped_ninja_slot.is_none()
            && self.equipped_onmyo_seat.is_none()
            && self.referenced_by_sets.is_empty()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeSetItemRef {
    pub set_slot: usize,
    pub slot_label: String,
    pub style: StyleKind,
    pub item_id: u16,
    pub inv_index: u32,
    pub uid: u32,
    pub name: String,
    pub category: String,
    pub level: u16,
    pub plus_value: u16,
    pub rarity: u8,
    pub rarity_name: String,
    pub is_crucible: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enhanced_martial_art_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crucible_martial_art_name: Option<String>,
    pub grace_or_set: Option<String>,
    pub star_count: u8,
    pub present_in: Option<ItemLocation>,
    /// Live index of the identified item. inv_index remains the original value.
    #[serde(default)]
    pub resolved_inv_index: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActiveSetCount {
    pub name: String,
    pub is_grace: bool,
    pub equipped_pieces: usize,
    pub effective_pieces: usize,
    pub unlocked_bonuses: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeEquipmentSet {
    #[serde(default)]
    pub write_issue: Option<crate::native_sets::NativeSlotIssue>,
    pub index: usize,
    pub name: String,
    pub file_offset: usize,
    pub items: Vec<NativeSetItemRef>,
    pub soul_cores: Vec<NativeSetItemRef>,
    pub attributes: Option<[u32; 7]>,
    pub shortcuts: Option<ShortcutPages>,
    #[serde(default)]
    pub samurai_guardian_spirit_id: Option<u32>,
    #[serde(default)]
    pub ninja_guardian_spirit_id: Option<u32>,
    pub missing_count: usize,
    pub samurai_sets: Vec<ActiveSetCount>,
    pub ninja_sets: Vec<ActiveSetCount>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LayoutAnchors {
    pub scrolls_offset: Option<usize>,
    pub storehouse_offset: Option<usize>,
    pub backpack_offset: usize,
    pub equipment_sets_offset: Option<usize>,
    pub onmyo_box_offset: Option<usize>,
    pub detection_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotCapabilities {
    pub read_only: bool,
    pub write_lock_enabled: bool,
    pub bulk_unlock_enabled: bool,
    pub transfer_enabled: bool,
    pub inventory_error: Option<String>,
    /// Alternate offsets may be used for prediction only, never for writes or rollback.
    #[serde(skip)]
    pub relocated_inventory_valid: bool,
    pub scroll_layout_valid: bool,
    pub record_headers_valid: bool,
    pub soul_permissions_valid: bool,
    pub smith_permissions_valid: bool,
    pub native_set_write_enabled: bool,
    pub lock_bit_verified_live: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotStats {
    pub total_items: usize,
    pub backpack_equipment: usize,
    pub backpack_soul_cores: usize,
    pub storehouse_equipment: usize,
    pub scrolls: usize,
    pub equipped_count: usize,
    pub locked_count: usize,
    pub unknown_count: usize,
    pub native_sets_count: usize,
    pub unique_uid_verified: bool,
    pub unique_inv_index_verified: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveSnapshot {
    pub source_label: String,
    pub fingerprint_sha256: String,
    pub checksum_valid: bool,
    #[serde(default)]
    pub character: Option<CharacterStats>,
    #[serde(default)]
    pub temper_context: Option<TemperContext>,
    #[serde(default)]
    pub current_shortcuts: Option<ShortcutPages>,
    pub checksum_seed: u32,
    pub checksum_stored: u32,
    pub catalog_source: String,
    pub anchors: LayoutAnchors,
    pub capabilities: SnapshotCapabilities,
    pub stats: SnapshotStats,
    pub items: Vec<InventoryItem>,
    pub native_sets: Vec<NativeEquipmentSet>,
    pub native_empty_slots: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GuardianSpiritState {
    pub save_id: u32,
    pub name: String,
    pub style: StyleKind,
    pub level: u32,
    pub max_level: u32,
    pub unlocked: bool,
    #[serde(default)]
    pub effects_summary: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CharacterStats {
    pub level: u32,
    pub attributes: [u32; 7],
    pub initial_attributes: [u32; 7],
    /// Current held Amrita read from tagged save field (`0x13B43052`, `u64`).
    #[serde(default)]
    pub amrita: Option<u64>,
    /// Highest level reachable with current `level` + held `amrita` under `archive_03[1048]`.
    #[serde(default)]
    pub max_reachable_level: u32,
    /// Currently equipped Samurai Guardian Spirit (`save_id` from TLV `0x3520992B`).
    #[serde(default)]
    pub samurai_guardian_spirit_id: Option<u32>,
    /// Currently equipped Ninja Guardian Spirit (`save_id` from TLV `0x3520992B`).
    #[serde(default)]
    pub ninja_guardian_spirit_id: Option<u32>,
    /// Guardian Spirits read from TLV `0x618D6712` (unlocked state and current levels).
    #[serde(default)]
    pub guardian_spirits: Vec<GuardianSpiritState>,
}

/// Save-scoped progress and unlock tables consulted by Soul Core shrine reroll
/// and Blacksmith equipment tempering.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TemperContext {
    /// Current playthrough difficulty (`1..=5`, e.g. `4` = 悟道/仁王之梦).
    pub difficulty: u8,
    /// Generator progress vector `[a, b, c, max(a, b, c)]` for `difficulty`.
    pub progress: [u32; 4],
    /// Unlocked Soul Core effect groups (from save permission table `0x1798_DF25`).
    pub soul_unlocked_groups: Vec<u16>,
    /// Learned Blacksmith tempering manuals (from save permission table `0x341E_223E`).
    pub smith_manuals: Vec<u16>,
}

pub(crate) fn unique_tag_end(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    let first = needle[0];
    let last = haystack.len() - needle.len();
    let mut found: Option<usize> = None;
    let mut i = 0usize;
    while i <= last {
        let Some(rel) = haystack[i..=last].iter().position(|&b| b == first) else {
            break;
        };
        let pos = i + rel;
        if &haystack[pos..pos + needle.len()] == needle {
            if found.is_some() {
                return None;
            }
            found = Some(pos + needle.len());
        }
        i = pos + 1;
    }
    found
}

fn read_group_permissions<const ROW: usize, const N: usize>(
    plain: &[u8],
    outer: u32,
    id_tag: u32,
    field_tags: [u32; N],
    permission_idx: usize,
) -> Option<Vec<u16>> {
    let mut header = [0u8; 12];
    header[0..4].copy_from_slice(&outer.to_le_bytes());
    header[4..8].copy_from_slice(&((2000 * ROW + 4) as u32).to_le_bytes());
    header[8..12].copy_from_slice(&2000u32.to_le_bytes());
    let at = unique_tag_end(plain, &header)?;
    let slice = plain.get(at..at + 2000 * ROW)?;
    let id_tag_bytes = id_tag.to_le_bytes();
    let mut groups = std::collections::BTreeMap::new();
    for entry in slice.chunks_exact(ROW) {
        if entry[..4] != id_tag_bytes || entry[4..8] != 2u32.to_le_bytes() {
            return None;
        }
        let group = u16::from_le_bytes([entry[8], entry[9]]);
        for (idx, tag) in field_tags.iter().enumerate() {
            let field = &entry[10 + idx * 9..10 + (idx + 1) * 9];
            if field[..4] != tag.to_le_bytes()
                || field[4..8] != 1u32.to_le_bytes()
                || field[8] > 1
                || (group == 0 && field[8] != 0)
            {
                return None;
            }
        }
        if group != 0
            && groups
                .insert(group, entry[18 + 9 * permission_idx] == 1)
                .is_some()
        {
            return None;
        }
    }
    Some(
        groups
            .into_iter()
            .filter_map(|(id, enabled)| enabled.then_some(id))
            .collect(),
    )
}

fn read_temper_progress(plain: &[u8]) -> Option<(u8, [u32; 4])> {
    const DIFFICULTY_TAG: [u8; 8] = [0x59, 0xD3, 0xC2, 0xA6, 0x01, 0x00, 0x00, 0x00];
    const COUNTER_TAGS: [[u8; 12]; 3] = [
        [0xF8, 0xEE, 0x5E, 0xD3, 0x24, 0, 0, 0, 0x08, 0, 0, 0],
        [0x21, 0xFD, 0xE5, 0xCE, 0x24, 0, 0, 0, 0x08, 0, 0, 0],
        [0x80, 0xD3, 0x87, 0xB6, 0x24, 0, 0, 0, 0x08, 0, 0, 0],
    ];
    let diff_at = unique_tag_end(plain, &DIFFICULTY_TAG)?;
    let difficulty = *plain.get(diff_at)?;
    if !(1..=5).contains(&difficulty) {
        return None;
    }
    let idx = usize::from(difficulty).min(7);
    let mut vals = [0u32; 3];
    for (slot, tag) in vals.iter_mut().zip(COUNTER_TAGS) {
        let at = unique_tag_end(plain, &tag)?;
        let bytes = plain.get(at..at + 32)?;
        *slot = u32::from_le_bytes(bytes[4 * idx..4 * idx + 4].try_into().ok()?);
    }
    let progress = [vals[0], vals[1], vals[2], vals[0].max(vals[1]).max(vals[2])];
    Some((difficulty, progress))
}

fn read_temper_context(plain: &[u8]) -> Option<(TemperContext, bool, bool)> {
    let (difficulty, progress) = read_temper_progress(plain)?;
    let soul_unlocked_groups = read_group_permissions::<28, 2>(
        plain,
        0x1798_DF25,
        0xED43_7257,
        [0x7B34_5BC8, 0x664B_1257],
        1,
    );
    let smith_manuals = read_group_permissions::<37, 3>(
        plain,
        0x341E_223E,
        0x96AC_D7CC,
        [0xEE2C_C422, 0x8589_DF24, 0x0933_6595],
        0,
    );
    let soul_valid = soul_unlocked_groups.is_some();
    let smith_valid = smith_manuals.is_some();
    Some((TemperContext {
        difficulty,
        progress,
        soul_unlocked_groups: soul_unlocked_groups.unwrap_or_default(),
        smith_manuals: smith_manuals.unwrap_or_default(),
    }, soul_valid, smith_valid))
}

pub type ShortcutPages = [[Option<String>; 4]; 4];
const V302_SHORTCUT_HINT: usize = 0x3C6E12;

// Two indexed records, each containing four pages of four item IDs.
// Drafts have one shared layout. Do not silently choose a bank when they differ.
fn read_current_shortcuts(plain: &[u8], catalog: &GameCatalog) -> Option<ShortcutPages> {
    let read_bank = |index: usize| {
        let start = V302_SHORTCUT_HINT + index * 56;
        let record = plain.get(start..start + 56)?;
        let header = [0xF3EF06E4, 4, index as u32, 0x9B3F0B2C, 36, 16];
        if header.iter().enumerate().any(|(i, &v)| u32_le(record, i * 4) != v) {
            return None;
        }
        Some(&record[24..])
    };
    matching_shortcuts(read_bank(0)?, read_bank(1)?, catalog)
}

fn matching_shortcuts(ids: &[u8], other: &[u8], catalog: &GameCatalog) -> Option<ShortcutPages> {
    if ids.len() != 32 || ids != other {
        return None;
    }
    Some(std::array::from_fn(|page| {
        std::array::from_fn(|slot| {
            let id = u16_le(ids, (page * 4 + slot) * 2);
            if id == 0 {
                return None;
            }
            let name = catalog.items.get(&id).map(|item| item.name.trim()).unwrap_or("");
            Some(if name.is_empty() {
                format!("未知道具 (0x{id:04X})")
            } else {
                name.to_owned()
            })
        })
    }))
}

// v3.0.2.0 battle preparation records are relative to the start of the set name.
// Two 16-slot ID arrays follow the equipment slots. The following arrays are counts.
fn read_native_shortcuts(record: &[u8], catalog: &GameCatalog) -> Option<ShortcutPages> {
    matching_shortcuts(record.get(0x1688..0x16A8)?, record.get(0x16A8..0x16C8)?, catalog)
}

fn read_native_attributes(record: &[u8]) -> Option<[u32; 7]> {
    // Saved level can be lower than the current character level.
    let stats = record.get(0x1ED0..0x1EF0)?;
    let level = u32_le(stats, 0);
    let values = std::array::from_fn(|i| u32_le(stats, 4 + 4 * i));
    if level == 0 || values.iter().any(|v| !(5..=200).contains(v))
        || values.iter().sum::<u32>() - 35 != level
    {
        return None;
    }
    Some(values)
}

// v3.0.2.0: two consecutive tagged arrays in 体、心、刚、武、技、智、咒 order.
// Only expose a budget if both records and the level in the save header agree.
const V302_CHARACTER_HINT: usize = 0x3DDFDD;
const V302_AMRITA_HINT: usize = 0x3DDEC7;
const AMRITA_TAG: u32 = 0x13B4_3052;
/// PC v3.0.2.0 (DLC2) character level cap.
pub const MAX_CHARACTER_LEVEL: u32 = 750;

/// Exact piecewise-linear encoding of `archive_03[1048]` (`level -> level + 1` Amrita cost,
/// 1000/1000 exact match against PC Steam v3.0.2.0 Build 27435997).
const LEVEL_UP_AMRITA_SEGMENTS: &[(u32, u32, u64, u64)] = &[
    (1, 2, 200, 300),
    (3, 5, 1_500, 1_000),
    (6, 7, 4_000, 500),
    (8, 9, 4_800, 300),
    (10, 11, 5_300, 200),
    (12, 30, 6_000, 500),
    (31, 42, 17_000, 2_000),
    (43, 48, 40_000, 1_000),
    (49, 58, 45_500, 500),
    (59, 60, 52_000, 4_000),
    (61, 64, 59_000, 3_000),
    (65, 69, 73_000, 4_000),
    (70, 75, 95_000, 4_000),
    (76, 79, 120_000, 5_000),
    (80, 84, 145_000, 10_000),
    (85, 89, 205_000, 10_000),
    (90, 94, 260_000, 12_000),
    (95, 99, 330_000, 15_000),
    (100, 104, 410_000, 15_000),
    (105, 110, 500_000, 30_000),
    (111, 113, 700_000, 50_000),
    (114, 118, 860_000, 60_000),
    (119, 123, 1_170_000, 70_000),
    (124, 154, 1_530_000, 80_000),
    (155, 189, 4_000_000, 100_000),
    (190, 222, 7_600_000, 200_000),
    (223, 232, 14_400_000, 400_000),
    (233, 242, 18_500_000, 500_000),
    (243, 250, 24_000_000, 1_000_000),
    (251, 300, 32_300_000, 1_300_000),
    (301, 320, 97_500_000, 1_500_000),
    (321, 350, 127_800_000, 1_800_000),
    (351, 360, 182_000_000, 2_000_000),
    (361, 380, 202_300_000, 2_300_000),
    (381, 400, 248_700_000, 2_700_000),
    (401, 430, 303_000_000, 3_000_000),
    (431, 450, 393_500_000, 3_500_000),
    (451, 480, 465_000_000, 5_000_000),
    (481, 510, 618_000_000, 8_000_000),
    (511, 540, 862_000_000, 12_000_000),
    (541, 570, 1_228_000_000, 18_000_000),
    (571, 600, 1_775_000_000, 25_000_000),
    (601, 650, 2_540_000_000, 40_000_000),
    (651, 680, 4_545_000_000, 45_000_000),
    (681, 699, 5_900_000_000, 50_000_000),
    (700, 1000, 6_875_000_000, 75_000_000),
];

pub fn amrita_for_next_level(level: u32) -> Option<u64> {
    LEVEL_UP_AMRITA_SEGMENTS
        .iter()
        .find(|&&(a, b, _, _)| (a..=b).contains(&level))
        .map(|&(a, _, base, step)| base + u64::from(level - a) * step)
}

pub fn max_reachable_level(current_level: u32, amrita: u64) -> u32 {
    let cap = MAX_CHARACTER_LEVEL.max(current_level);
    let mut level = current_level;
    let mut remaining = amrita;
    while level < cap {
        let Some(cost) = amrita_for_next_level(level) else {
            break;
        };
        if remaining < cost {
            break;
        }
        remaining -= cost;
        level += 1;
    }
    level
}

fn read_amrita(plain: &[u8], character: usize) -> Option<u64> {
    let start = character.checked_sub(V302_CHARACTER_HINT - V302_AMRITA_HINT)?;
    let record = plain.get(start..start + 16)?;
    if u32_le(record, 0) != AMRITA_TAG || u32_le(record, 4) != 8 {
        return None;
    }
    Some(u64::from_le_bytes(record[8..].try_into().ok()?))
}

fn read_guardian_spirits(
    plain: &[u8],
    character_base: usize,
) -> (Option<u32>, Option<u32>, Vec<GuardianSpiritState>) {
    let end = (character_base + 0x4000).min(plain.len());
    let Some(region) = plain.get(character_base..end) else {
        return (None, None, Vec::new());
    };

    // Equipped Guardian Spirits: tag 0x3520992B, payload 12 bytes, count = 2, [samurai_id, ninja_id]
    const EQUIP_GS_HDR: [u8; 12] = [
        0x2B, 0x99, 0x20, 0x35, 0x0C, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00,
    ];
    let (samurai_gs, ninja_gs) = unique_tag_end(region, &EQUIP_GS_HDR)
        .and_then(|rel| region.get(rel..rel + 8))
        .map(|slice| {
            let s = u32_le(slice, 0);
            let n = u32_le(slice, 4);
            (
                crate::stat_cap_planner::guardian_spirit_by_save_id(s).map(|_| s),
                crate::stat_cap_planner::guardian_spirit_by_save_id(n).map(|_| n),
            )
        })
        .unwrap_or((None, None));

    // Unlocked Guardian Spirits & levels: tag 0x618D6712, payload 8580 (4 + 128 * 67), count = 128
    const GS_LIST_HDR: [u8; 12] = [
        0x12, 0x67, 0x8D, 0x61, 0x84, 0x21, 0x00, 0x00, 0x80, 0x00, 0x00, 0x00,
    ];
    let mut spirits = Vec::new();
    if let Some(rel) = unique_tag_end(region, &GS_LIST_HDR) {
        if let Some(table) = region.get(rel..rel + 128 * 67) {
            for entry in table.chunks_exact(67) {
                if u32_le(entry, 0) != 0x9EC7_1EC4
                    || u32_le(entry, 4) != 4
                    || u32_le(entry, 28) != 0x7E16_7570
                    || u32_le(entry, 32) != 4
                    || u32_le(entry, 40) != 0xB412_C027
                    || u32_le(entry, 44) != 1
                {
                    spirits.clear();
                    break;
                }
                let save_id = u32_le(entry, 8);
                let level = u32_le(entry, 36);
                let unlocked = entry[48] == 1;
                if let Some(meta) = crate::stat_cap_planner::guardian_spirit_by_save_id(save_id) {
                    let effective_lv = level.clamp(1, meta.max_level);
                    let effects_summary = meta
                        .effects
                        .iter()
                        .map(|e| {
                            let val = crate::stat_cap_planner::scale_gs_effect_raw(
                                e.base_raw,
                                e.max_raw,
                                effective_lv,
                                meta.max_level,
                            );
                            format!(
                                "{} {}",
                                e.name,
                                crate::stat_cap_planner::format_external_value(&e.fmt, val)
                            )
                        })
                        .collect();
                    spirits.push(GuardianSpiritState {
                        save_id,
                        name: meta.name.clone(),
                        style: crate::stat_cap_planner::guardian_spirit_style_kind(&meta.style),
                        level: effective_lv,
                        max_level: meta.max_level,
                        unlocked,
                        effects_summary,
                    });
                }
            }
        }
    }

    (samurai_gs, ninja_gs, spirits)
}

fn read_character_stats(plain: &[u8]) -> Option<CharacterStats> {
    // Character arrays and battle preparations shift independently.
    let start = 0x3D0000;
    let region = plain.get(start..0x3F0000.min(plain.len()))?;
    let tag = [0xff, 0x11, 0x7e, 0x60, 32, 0, 0, 0, 7, 0, 0, 0];
    let base = start + unique_tag_end(region, &tag)? - tag.len();
    plain.get(base..base + 80)?;
    let level = u32_le(plain, 0x28);
    let read_stats = |offset: usize, tag: u32| -> Option<[u32; 7]> {
        if u32_le(plain, offset) != tag
            || u32_le(plain, offset + 4) != 32
            || u32_le(plain, offset + 8) != 7
        {
            return None;
        }
        Some(std::array::from_fn(|i| u32_le(plain, offset + 12 + i * 4)))
    };
    let attributes = read_stats(base, 0x607E11FF)?;
    let initial_attributes = read_stats(base + 40, 0x614D187E)?;
    if initial_attributes.iter().any(|&v| !(5..=6).contains(&v))
        || initial_attributes.iter().sum::<u32>() != 36
        || attributes.iter().zip(initial_attributes).any(|(&v, min)| !(min..=200).contains(&v))
        || attributes.iter().sum::<u32>() - 35 != level
    {
        return None;
    }
    let amrita = read_amrita(plain, base);
    let max_reachable_level = amrita
        .map(|a| max_reachable_level(level, a))
        .unwrap_or(level);
    let (samurai_guardian_spirit_id, ninja_guardian_spirit_id, guardian_spirits) =
        read_guardian_spirits(plain, base);
    Some(CharacterStats {
        level,
        attributes,
        initial_attributes,
        amrita,
        max_reachable_level,
        samurai_guardian_spirit_id,
        ninja_guardian_spirit_id,
        guardian_spirits,
    })
}

fn u16_le(b: &[u8], o: usize) -> u16 {
    u16::from_le_bytes(b[o..o + 2].try_into().unwrap())
}

fn u32_le(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}

fn equip_slot_name(code: u8) -> Option<&'static str> {
    match code {
        0x00 => Some("主武器"),
        0x01 => Some("副武器"),
        0x04 => Some("头盔"),
        0x05 => Some("胸甲"),
        0x06 => Some("护手"),
        0x07 => Some("腿甲"),
        0x08 => Some("足具"),
        0x09 => Some("饰品 1"),
        0x0A => Some("饰品 2"),
        0x0D => Some("远程武器"),
        0x11 => None,
        other => Some(match other {
            0x02 => "远程 1",
            0x03 => "远程 2",
            _ => "已穿戴",
        }),
    }
}

// Candidate Crucible flag in both live item records and battle preparation copies.
fn is_crucible_weapon(flags2: u8, kind: ItemKind) -> bool {
    matches!(kind, ItemKind::MeleeWeapon | ItemKind::RangedWeapon) && flags2 & 0x10 != 0
}

fn set_slot_meta(slot: usize) -> (&'static str, StyleKind) {
    match slot {
        0 => ("主武器", StyleKind::Samurai),
        1 => ("副武器", StyleKind::Samurai),
        2 => ("远程武器", StyleKind::Samurai),
        3 => ("头盔", StyleKind::Samurai),
        4 => ("胸甲", StyleKind::Samurai),
        5 => ("护手", StyleKind::Samurai),
        6 => ("腿甲", StyleKind::Samurai),
        7 => ("足具", StyleKind::Samurai),
        8 => ("饰品 1", StyleKind::Samurai),
        9 => ("饰品 2", StyleKind::Samurai),
        10 => ("绘卷", StyleKind::Samurai),
        12 => ("主武器", StyleKind::Ninja),
        13 => ("副武器", StyleKind::Ninja),
        14 => ("远程武器", StyleKind::Ninja),
        15 => ("头盔", StyleKind::Ninja),
        16 => ("胸甲", StyleKind::Ninja),
        17 => ("护手", StyleKind::Ninja),
        18 => ("腿甲", StyleKind::Ninja),
        19 => ("足具", StyleKind::Ninja),
        20 => ("饰品 1", StyleKind::Ninja),
        21 => ("饰品 2", StyleKind::Ninja),
        22 => ("绘卷", StyleKind::Ninja),
        _ => ("其他槽位", StyleKind::Shared),
    }
}

fn looks_like_item_record(plain: &[u8], off: usize, stride: usize) -> bool {
    if off + stride > plain.len() {
        return false;
    }
    let iid = u16_le(plain, off);
    if iid == 0 || iid == 0xFFFF {
        return false;
    }
    let mir = u16_le(plain, off + 2);
    let qty = u16_le(plain, off + 4);
    let lvl = u16_le(plain, off + 6);
    let base_lvl = u16_le(plain, off + 8);
    let rar = plain[off + 0x30];
    if mir != iid || qty != 1 || lvl == 0 || lvl > 400 || base_lvl == 0 || base_lvl > lvl || rar > 5 {
        return false;
    }
    if stride == BAG_STRIDE {
        let eq1 = plain[off + 0xE8];
        let eq2 = plain[off + 0xEC];
        if eq1 > 0x11 || eq2 > 0x11 {
            return false;
        }
    }
    true
}

fn score_array_anchor(plain: &[u8], start: usize, stride: usize, probe_slots: usize) -> usize {
    let mut hits = 0usize;
    for i in 0..probe_slots {
        let off = start + i * stride;
        if off + stride > plain.len() {
            break;
        }
        if looks_like_item_record(plain, off, stride) {
            hits += 1;
        }
    }
    hits
}

/// Canonical empty `0xE8` item slot template verified byte-for-byte from live Nioh 3 A2->A3 transfer.
pub(crate) fn build_empty_item_record_e8() -> [u8; STOREHOUSE_STRIDE] {
    let mut rec = [0u8; STOREHOUSE_STRIDE];
    rec[0x0F] = 0x40;
    rec[0x18] = 0x02;
    for b in &mut rec[0x28..=0x30] {
        *b = 0xFF;
    }
    for i in 0..7 {
        let eid_off = 0x38 + i * 0x18;
        rec[eid_off..eid_off + 4].copy_from_slice(&[0xFF, 0xFF, 0xFF, 0xFF]);
    }
    rec
}

pub(crate) fn build_empty_bag_record_f0() -> [u8; BAG_STRIDE] {
    let mut rec = [0u8; BAG_STRIDE];
    rec[..STOREHOUSE_STRIDE].copy_from_slice(&build_empty_item_record_e8());
    rec[0xE8] = 0x11;
    rec[0xEC] = 0x11;
    rec
}

// Allocation priority, then physical slot order within each class.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Vacancy {
    Standard,
    Tagged,
    Residual,
}

// Empty identity used in equipment positions as well as bag/storehouse slots.
// Values left in the effect area do not constitute a live item reference.
pub(crate) fn has_empty_item_marker(record: &[u8]) -> bool {
    record[..15] == [0; 15] && record[15] == 0x40 && record[0x18] == 2
        && record[0x1c..0x28] == [0; 12] && record[0x28..=0x30] == [0xff; 9]
}

pub(crate) fn transfer_vacancy(record: &[u8]) -> Option<Vacancy> {
    if !matches!(record.len(), BAG_STRIDE | STOREHOUSE_STRIDE) || u16_le(record, 0) != 0 {
        return None;
    }
    let mut template = build_empty_bag_record_f0();
    if record == &template[..record.len()] || record.iter().all(|&b| b == 0) {
        return Some(Vacancy::Standard);
    }

    // Preserve the legacy empty markers, including stale effect data.
    if record[..STOREHOUSE_STRIDE].iter().all(|&b| b == 0)
        || has_empty_item_marker(record)
    {
        return Some(Vacancy::Tagged);
    }

    // Accept only the observed variants. Never combine a backpack marker
    // with a cleared flag or let residual bytes replace an effect ID.
    match (record[0x0E], record[0x18]) {
        (1 | 3, 2) if record.len() == BAG_STRIDE => template[0x0E] = record[0x0E],
        (0, 0) => {
            template[0x18] = 0;
            let offsets: &[usize] = if record.len() == BAG_STRIDE {
                &[0x0E]
            } else {
                &[0x02, 0x0E, 0x12]
            };
            for i in 0..7 {
                let effect = 0x34 + i * 0x18;
                for &offset in offsets {
                    let pos = effect + offset;
                    template[pos..pos + 2].copy_from_slice(&record[pos..pos + 2]);
                }
            }
        }
        _ => return None,
    }
    (record == &template[..record.len()]).then_some(Vacancy::Residual)
}

const BAG_HEADER: [u8; 12] = [0xdd, 0x61, 0x8a, 0x93, 0xc4, 0x27, 9, 0, 0xc0, 0x27, 9, 0];
const SCROLL_HEADER: [u8; 12] = [0x7f, 0x7c, 0x3a, 0xd7, 0x84, 0x6a, 1, 0, 0x80, 0x6a, 1, 0];
const STOREHOUSE_HEADER: [u8; 12] = [0x50, 0x2a, 0x42, 0xfe, 4, 0x29, 0xe, 0, 0, 0x29, 0xe, 0];

fn transfer_layout_valid(plain: &[u8]) -> bool {
    let sh = V302_STOREHOUSE_HINT;
    plain[sh - 12..sh] == STOREHOUSE_HEADER
        && [(sh, STOREHOUSE_SLOTS, STOREHOUSE_STRIDE), (V302_BAG_HINT, BAG_SLOTS, BAG_STRIDE)]
            .into_iter().all(|(base, n, stride)| {
                plain[base..base + n * stride].chunks_exact(stride)
                    .all(|record| {
                        u16_le(record, 0) != 0 || transfer_vacancy(record).is_some()
                    })
            })
}

fn locate_anchors(plain: &[u8], table: Option<usize>) -> Result<LayoutAnchors, ParseError> {
    // Fast-path: check known v3.0.2.0 and legacy hints first
    for (label, bag_h, sh_h, scr_h) in [
        ("v3.0.2.0_hint_verified", V302_BAG_HINT, V302_STOREHOUSE_HINT, V302_SCROLL_HINT),
        ("legacy_v2_hint_verified", LEGACY_BAG_HINT, LEGACY_STOREHOUSE_HINT, LEGACY_SCROLL_HINT),
    ] {
        let tagged_bag = bag_h == V302_BAG_HINT && plain[bag_h - 12..bag_h] == BAG_HEADER;
        // A tagged array is still identifiable if its only item has a different
        // appearance or mirrored level. Validate each record after parsing.
        let bag_valid = if tagged_bag {
            plain[bag_h..bag_h + BAG_SLOTS * BAG_STRIDE].chunks_exact(BAG_STRIDE)
                .filter(|r| u16_le(r, 0) != 0 && u16_le(r, 4) == 1 && r[0x30] <= 5)
                .take(2).count() == 2
        } else {
            score_array_anchor(plain, bag_h, BAG_STRIDE, 400) >= 2
        };
        if bag_valid {
            let tagged_sh = plain[sh_h - 12..sh_h] == STOREHOUSE_HEADER;
            let sh_off = (tagged_sh || score_array_anchor(plain, sh_h, STOREHOUSE_STRIDE, STOREHOUSE_SLOTS) >= 1)
                .then_some(sh_h);
            let scr_off = Some(scr_h);
            let sets_off = table.or_else(|| locate_sets_anchor(plain));
            let onmyo_off = locate_onmyo_box_anchor(plain);
            return Ok(LayoutAnchors {
                scrolls_offset: scr_off,
                storehouse_offset: sh_off,
                backpack_offset: bag_h,
                equipment_sets_offset: sets_off,
                onmyo_box_offset: onmyo_off,
                detection_mode: label.to_string(),
            });
        }
    }

    // Fallback: dynamic signature scan across 0x200000..0x350000 for 0xF0 backpack array
    let mut residue_counts: HashMap<usize, Vec<usize>> = HashMap::new();
    let scan_start = 0x200000usize.min(plain.len());
    let scan_end = 0x340000usize.min(plain.len().saturating_sub(BAG_STRIDE));
    for off in (scan_start..scan_end).step_by(2) {
        if looks_like_item_record(plain, off, BAG_STRIDE) {
            residue_counts.entry(off % BAG_STRIDE).or_default().push(off);
        }
    }
    let best_bag = residue_counts
        .into_values()
        .max_by_key(|v| v.len())
        .filter(|v| !v.is_empty())
        .map(|v| v[0])
        .ok_or(ParseError::InventoryNotFound)?;

    // Derive storehouse & scrolls relative to backpack (4000 * 0xE8 + 0xC before bag)
    let sh_cand = best_bag.checked_sub(STOREHOUSE_SLOTS * STOREHOUSE_STRIDE + 0x0C);
    let sh_off = sh_cand.filter(|&o| plain[o - 12..o] == STOREHOUSE_HEADER
        || score_array_anchor(plain, o, STOREHOUSE_STRIDE, STOREHOUSE_SLOTS) >= 1);
    let scr_off = sh_off.and_then(|o| o.checked_sub(SCROLL_SLOTS * SCROLL_STRIDE + 0x0C));

    Ok(LayoutAnchors {
        scrolls_offset: scr_off,
        storehouse_offset: sh_off,
        backpack_offset: best_bag,
        equipment_sets_offset: table.or_else(|| locate_sets_anchor(plain)),
        onmyo_box_offset: locate_onmyo_box_anchor(plain),
        detection_mode: "dynamic_signature_scan".to_string(),
    })
}

fn is_onmyo_box_header(plain: &[u8], start: usize) -> bool {
    if start + ONMYO_BOX_ENTRY_SIZE * 4 > plain.len() {
        return false;
    }
    (0..4).all(|i| {
        let off = start + i * ONMYO_BOX_ENTRY_SIZE;
        plain[off..off + 8] == ONMYO_BOX_TAG
    })
}

fn locate_onmyo_box_anchor(plain: &[u8]) -> Option<usize> {
    if is_onmyo_box_header(plain, V302_ONMYO_BOX_HINT) {
        return Some(V302_ONMYO_BOX_HINT);
    }
    let end = plain.len().saturating_sub(ONMYO_BOX_ENTRY_SIZE * 4);
    for off in 0x200000..end {
        if plain[off] == ONMYO_BOX_TAG[0] && is_onmyo_box_header(plain, off) {
            return Some(off);
        }
    }
    None
}

fn parse_onmyo_box_seats(plain: &[u8], base: usize) -> HashMap<usize, String> {
    let mut out = HashMap::new();
    for idx in 0..ONMYO_BOX_MAX_SLOTS {
        let off = base + idx * ONMYO_BOX_ENTRY_SIZE;
        if off + ONMYO_BOX_ENTRY_SIZE > plain.len() || plain[off..off + 8] != ONMYO_BOX_TAG {
            break;
        }
        let slot_val = u32_le(plain, off + 8);
        if slot_val == 0xFFFF_FFFF || (slot_val as usize) >= BAG_SLOTS {
            continue;
        }
        let label = match idx {
            0 => "阳之座 1".to_string(),
            1 => "阳之座 2".to_string(),
            2..=7 => format!("阴之座 {}", idx - 1),
            _ => format!("阴阳座 {}", idx + 1),
        };
        out.insert(slot_val as usize, label);
    }
    out
}

fn locate_sets_anchor(plain: &[u8]) -> Option<usize> {
    // Legacy heuristic for browsing only. Never use it to authorize writes.
    // Fast-path v3.0.2.0 hint
    if V302_SETS_HINT + SET_NAME_TO_EQ_OFFSET + 22 * STOREHOUSE_STRIDE < plain.len() {
        let eq0 = V302_SETS_HINT + SET_NAME_TO_EQ_OFFSET;
        if score_array_anchor(plain, eq0, STOREHOUSE_STRIDE, 22) >= 2 {
            return Some(V302_SETS_HINT);
        }
    }
    // Dynamic fallback in 0x780000..0x840000
    let start = 0x780000usize.min(plain.len());
    let end = 0x840000usize.min(plain.len().saturating_sub(22 * STOREHOUSE_STRIDE));
    for off in (start..end).step_by(2) {
        if looks_like_item_record(plain, off, STOREHOUSE_STRIDE)
            && score_array_anchor(plain, off, STOREHOUSE_STRIDE, 22) >= 6
        {
            return off.checked_sub(SET_NAME_TO_EQ_OFFSET);
        }
    }
    None
}

fn decode_utf16le_z(buf: &[u8]) -> String {
    let mut units = Vec::new();
    for ch in buf.chunks_exact(2) {
        let u = u16::from_le_bytes([ch[0], ch[1]]);
        if u == 0 {
            break;
        }
        units.push(u);
    }
    String::from_utf16_lossy(&units).trim().to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScrollResidual {
    pub slot: u8,
    pub raw_id: u32,
    pub roll: u8,
    pub tail_1: u32,
}

fn parse_effects(
    plain: &[u8], rec_off: usize, catalog: &GameCatalog,
    mut scroll_residuals: Option<&mut Vec<ScrollResidual>>,
) -> (Vec<ItemEffect>, Option<String>, Option<String>, u8, bool) {
    let mut effects = Vec::with_capacity(7);
    let mut grace_name = None;
    let mut set_name = None;
    let mut star_count = 0u8;
    let mut has_unknown = false;

    for s in 0..7u8 {
        let so = rec_off + 0x34 + (s as usize) * 0x18;
        let eid_u32 = u32_le(plain, so + 0x04);
        let prefix = u16_le(plain, so);
        if let Some(residuals) = &mut scroll_residuals {
            if prefix == 0 {
                // A leftover ID must not relax the old unknown-field write guard.
                has_unknown |= eid_u32 != 0 && eid_u32 != u32::MAX;
                let roll = plain[so + 12];
                let tail_1 = u32_le(plain, so + 20);
                if eid_u32 != u32::MAX || roll != 0 || tail_1 != 0 {
                    residuals.push(ScrollResidual { slot: s, raw_id: eid_u32, roll, tail_1 });
                }
                continue;
            }
        }
        if eid_u32 == 0 || eid_u32 == u32::MAX {
            continue;
        }
        let effect_id = (eid_u32 & 0xFFFF) as u16;
        let raw_value = u32_le(plain, so + 0x08);
        let roll_percent = plain[so + 0x0C];
        let meta_b9 = plain[so + 0x0D];
        let meta_b10 = plain[so + 0x0E];
        let tail_1 = u32_le(plain, so + 0x14);

        let is_set_bonus = (meta_b10 & 0x01) != 0;
        let is_grace = (meta_b10 & 0x02) != 0;
        let is_star = (meta_b10 & 0x04) != 0;
        let has_flag_0x08 = (meta_b10 & 0x08) != 0;
        let is_accessory_skill = (meta_b10 & 0x40) != 0;
        let is_soul_core_special = (meta_b10 & 0x80) != 0;
        let is_fixed = (meta_b9 & 0x40) != 0;
        let is_tempered = (meta_b9 & 0x80) != 0;
        let conflict_pool = meta_b9 & 0x3F;

        if is_star {
            star_count += 1;
        }

        let (name, formatted_value, recognized) = match catalog.effect_templates.get(&prefix) {
            Some(tpl) if !tpl.name.is_empty() => (tpl.name.clone(), tpl.format_value(raw_value), true),
            _ => {
                has_unknown = true;
                (
                    format!("未知词条 (0x{prefix:04X}/0x{effect_id:04X})"),
                    if raw_value > 0 { raw_value.to_string() } else { String::new() },
                    false,
                )
            }
        };

        if is_grace && grace_name.is_none() {
            grace_name = Some(name.clone());
        } else if is_set_bonus && set_name.is_none() {
            set_name = Some(name.clone());
        }

        effects.push(ItemEffect {
            slot: s,
            prefix,
            effect_id,
            name,
            raw_value,
            formatted_value,
            is_star,
            is_grace,
            is_set_bonus,
            is_fixed,
            required_magic: None,
            finishing_grace_name: None,
            is_tempered,
            is_accessory_skill,
            is_soul_core_special,
            has_flag_0x08,
            conflict_pool,
            meta_b9,
            meta_b10,
            recognized,
            roll_percent,
            tail_1,
        });
    }

    (effects, grace_name, set_name, star_count, has_unknown)
}

fn parse_record(
    plain: &[u8],
    off: usize,
    stride: usize,
    location: ItemLocation,
    slot_index: usize,
    catalog: &GameCatalog,
) -> Option<InventoryItem> {
    let item_id = u16_le(plain, off);
    if item_id == 0 {
        return None;
    }
    let appearance_id = u16_le(plain, off + 2);
    let level = u16_le(plain, off + 6);
    let plus_value = u16_le(plain, off + 10);
    let familiarity_raw = u32_le(plain, off + 0x14);
    let flags1 = plain[off + 0x18];
    let flags2 = plain[off + 0x1A];
    let inv_index = u32_le(plain, off + 0x1C);
    let uid = u32_le(plain, off + 0x28);
    let rarity = plain[off + 0x30];
    let rarity_name = RARITY_NAMES
        .get(rarity as usize)
        .copied()
        .unwrap_or("未知品质")
        .to_string();

    let (equipped_samurai_slot, equipped_ninja_slot) = if stride == BAG_STRIDE {
        (
            equip_slot_name(plain[off + 0xE8]).map(str::to_string),
            equip_slot_name(plain[off + 0xEC]).map(str::to_string),
        )
    } else {
        (None, None)
    };

    let (name, category_id, category, kind, style_hint, armor_weight, stat_reqs, item_unknown) =
        if matches!(location, ItemLocation::Scrolls) {
            let scroll_name = catalog
                .items
                .get(&item_id)
                .filter(|d| !d.name.is_empty())
                .map(|d| d.name.clone())
                .unwrap_or_else(|| format!("绘卷 (0x{item_id:04X})"));
            (
                scroll_name,
                0x3B,
                "绘卷".to_string(),
                ItemKind::Scroll,
                Some(StyleKind::Shared),
                None,
                [0u8; 7],
                false,
            )
        } else if let Some(def) = catalog.items.get(&item_id) {
            let unknown = def.name.is_empty();
            (
                if unknown {
                    format!("未知物品 (0x{item_id:04X})")
                } else {
                    def.name.clone()
                },
                def.category_id,
                def.category.clone(),
                def.kind,
                def.style_hint,
                def.armor_weight,
                def.stat_reqs,
                unknown,
            )
        } else {
            (
                format!("未知物品 (0x{item_id:04X})"),
                0xFF,
                "未知".to_string(),
                ItemKind::Other,
                None,
                None,
                [0u8; 7],
                true,
            )
        };

    let mut scroll_residuals = Vec::new();
    let (mut effects, grace_name, set_name, star_count, eff_unknown) = parse_effects(
        plain, off, catalog, (location == ItemLocation::Scrolls).then_some(&mut scroll_residuals),
    );
    let soul_core = catalog.soul_cores.get(&item_id).filter(|_| kind == ItemKind::SoulCore);
    if let Some(core) = soul_core {
        for effect in &mut effects {
            // Keep the original slot index even if another slot was empty or unknown.
            let index = usize::from(effect.slot);
            if effect.is_fixed && !effect.is_star
                && core.fixed_effect_ids.get(index) == Some(&effect.effect_id)
                && catalog.effect_variants.get(&effect.effect_id).is_some_and(|v| v.prefix == effect.prefix)
            {
                effect.required_magic = Some(core.magic_requirements[index]);
            }
        }
    }
    let affix_slot_count = effects.len() as u8;
    let reroll_count = u16_le(plain, off + 0x0C);
    let item_raw_flags = u32_le(plain, off + 0x18);
    let item_seed = u32_le(plain, off + 0x20);
    let (
        scroll_unlocked,
        scroll_remaining_attempts,
        scroll_clear_count,
        scroll_seed,
        scroll_revision,
        scroll_pity,
        scroll_painted,
        scroll_raw_flags,
    ) = if matches!(location, ItemLocation::Scrolls) {
        (
            Some((plain[off + 0x1B] & 0x09) != 0),
            Some(plain[off + 0x33]),
            Some(reroll_count),
            Some(item_seed),
            Some(plain[off + 0x0F]),
            Some(plain[off + 0x32]),
            Some((plain[off + 0x1B] & 0x20) != 0),
            Some(item_raw_flags),
        )
    } else {
        (None, None, None, None, None, None, None, None)
    };

    let is_crucible = is_crucible_weapon(flags2, kind);
    let (enhanced_martial_art_id, enhanced_martial_art_name, crucible_martial_art_name) =
        if matches!(kind, ItemKind::MeleeWeapon | ItemKind::RangedWeapon) {
            let enh_id = u16_le(plain, off + 0x12);
            let enh_name = (enh_id != 0)
                .then(|| crate::stat_cap_planner::martial_art_name(enh_id).map(str::to_string))
                .flatten();
            let cruc_id = u16_le(plain, off + 0x10);
            let cruc_name = (is_crucible && cruc_id != 0)
                .then(|| crate::stat_cap_planner::martial_art_name(cruc_id).map(str::to_string))
                .flatten();
            (
                enh_name.as_ref().map(|_| enh_id),
                enh_name,
                cruc_name,
            )
        } else {
            (None, None, None)
        };

    Some(InventoryItem {
        uid,
        inv_index,
        location,
        slot_index,
        file_offset: off,
        item_id,
        appearance_id,
        name,
        category_id,
        category,
        kind,
        style_hint,
        armor_weight,
        base_weight_tenths: catalog
            .items
            .get(&item_id)
            .and_then(|item| item.effective_weight_tenths(rarity)),
        base_toughness: catalog
            .items
            .get(&item_id)
            .and_then(|item| item.effective_toughness(rarity)),
        armor_remodel: (kind == ItemKind::Armor).then(|| [plain[off + 0x31], plain[off + 0x32]]),
        level,
        plus_value,
        rarity,
        rarity_name,
        familiarity_raw,
        flags1,
        flags2,
        locked: (flags1 & 0x04) != 0,
        is_new: (flags1 & 0x02) != 0,
        is_favourite: (flags2 & 0x02) != 0,
        is_crucible,
        enhanced_martial_art_id,
        enhanced_martial_art_name,
        crucible_martial_art_name,
        equipped_samurai_slot,
        equipped_ninja_slot,
        equipped_onmyo_seat: None,
        soul_core: soul_core.cloned(),
        referenced_by_sets: Vec::new(),
        effects,
        grace_name,
        set_name,
        star_count,
        affix_slot_count,
        stat_reqs,
        has_unknown_fields: item_unknown
            || eff_unknown
            || (!matches!(location, ItemLocation::Scrolls)
                && (!(1..=400).contains(&level)
                    || !(1..=level).contains(&u16_le(plain, off + 8)))),
        scroll_unlocked,
        scroll_remaining_attempts,
        scroll_clear_count,
        scroll_seed,
        scroll_revision,
        scroll_pity,
        scroll_painted,
        scroll_raw_flags,
        scroll_residuals,
        scroll_seventh_affix_round: None,
        item_seed,
        reroll_count,
        item_raw_flags,
    })
}

fn compute_active_sets(
    refs: &[NativeSetItemRef],
    style: StyleKind,
    plain_items: &[(usize, Vec<ItemEffect>)],
    catalog: &GameCatalog,
) -> Vec<ActiveSetCount> {
    let mut counts: HashMap<String, (usize, bool)> = HashMap::new();
    let mut has_minus_one = false;

    for r in refs.iter().filter(|r| r.style == style) {
        if let Some(name) = &r.grace_or_set {
            let (count, all_ethereal) = counts.entry(name.clone()).or_insert((0, true));
            *count += 1;
            *all_ethereal &= r.rarity == 5;
        }
        if let Some((_, effs)) = plain_items.iter().find(|(s, _)| *s == r.set_slot) {
            if effs.iter().any(|e| e.name.contains("组合效果的所需装备数")) {
                has_minus_one = true;
            }
        }
    }

    let set_by_name: HashMap<&str, &crate::lfmb::SetBonusDef> =
        catalog.sets.iter().map(|s| (s.name.as_str(), s)).collect();

    let mut out: Vec<ActiveSetCount> = counts
        .into_iter()
        .map(|(name, (equipped, all_ethereal))| {
            let is_grace = name.contains("恩宠");
            let effective = if has_minus_one && equipped >= 1 {
                equipped + 1
            } else {
                equipped
            };
            let unlocked_bonuses = set_by_name
                .get(name.as_str())
                .map(|def| {
                    def.bonuses
                        .iter()
                        .filter(|b| b.pieces as usize <= effective)
                        .filter_map(|b| {
                            let extra = !def.is_grace && b.tier_flags.unwrap_or(0) & 1 != 0;
                            if extra && !all_ethereal {
                                return None;
                            }
                            Some(format!("{}件: {} {}", b.pieces, b.name, b.formatted)
                                .trim().to_string())
                        })
                        .collect()
                })
                .unwrap_or_default();
            ActiveSetCount {
                name,
                is_grace,
                equipped_pieces: equipped,
                effective_pieces: effective,
                unlocked_bonuses,
            }
        })
        .collect();

    out.sort_by(|a, b| b.effective_pieces.cmp(&a.effective_pieces).then_with(|| a.name.cmp(&b.name)));
    out
}

// Slots 10 and 22 are the two scrolls. In a scroll, +0x04 is part of
// the origin account ID. Only ordinary gear and cores have a count here.
pub(crate) fn native_item_header_valid(record: &[u8], slot: usize, catalog: &GameCatalog) -> bool {
    let id = u16_le(record, 0);
    if matches!(id, 0 | u16::MAX) || record[0x30] > 5 {
        return false;
    }
    let scroll = catalog.items.get(&id).is_some_and(|item| item.kind == ItemKind::Scroll);
    if matches!(slot, 10 | 22) {
        return scroll;
    }
    !scroll && u16_le(record, 4) == 1
}

fn parse_native_sets(
    plain: &[u8],
    sets_base: usize,
    catalog: &GameCatalog,
    verified_v302: bool,
) -> Vec<NativeEquipmentSet> {
    let mut sets = Vec::new();

    for idx in 0..crate::native_sets::SLOT_COUNT {
        let name_off = sets_base + idx * SET_STRIDE;
        let eq_base = name_off + SET_NAME_TO_EQ_OFFSET;
        let sc_base = eq_base + SET_EQ_TO_SC_OFFSET;
        if sc_base + 8 * STOREHOUSE_STRIDE > plain.len() {
            break;
        }
        let name = decode_utf16le_z(&plain[name_off..name_off + 64]);
        let mut eq_refs = Vec::new();
        let mut eq_effs_for_set = Vec::new();
        let mut sc_refs = Vec::new();

        for slot in 0..23usize {
            let off = eq_base + slot * STOREHOUSE_STRIDE;
            let iid = u16_le(plain, off);
            if !native_item_header_valid(&plain[off..], slot, catalog) {
                continue;
            }
            let (slot_label, style) = set_slot_meta(slot);
            let inv_index = u32_le(plain, off + 0x1C);
            let uid = u32_le(plain, off + 0x28);
            let level = u16_le(plain, off + 6);
            let plus_value = u16_le(plain, off + 10);
            let rarity = plain[off + 0x30];
            let rarity_name = RARITY_NAMES.get(rarity as usize).copied().unwrap_or("未知").to_string();
            let (iname, cat, is_crucible, is_weapon) = catalog
                .items
                .get(&iid)
                .map(|d| {
                    let marked = is_crucible_weapon(plain[off + 0x1A], d.kind);
                    let wep = matches!(d.kind, ItemKind::MeleeWeapon | ItemKind::RangedWeapon);
                    (d.name.clone(), d.category.clone(), marked, wep)
                })
                .unwrap_or_else(|| (format!("未知物品 (0x{iid:04X})"), "未知".to_string(), false, false));
            let enhanced_martial_art_name = if is_weapon {
                let enh_id = u16_le(plain, off + 0x12);
                (enh_id != 0)
                    .then(|| crate::stat_cap_planner::martial_art_name(enh_id).map(str::to_string))
                    .flatten()
            } else {
                None
            };
            let crucible_martial_art_name = if is_weapon && is_crucible {
                let cruc_id = u16_le(plain, off + 0x10);
                (cruc_id != 0)
                    .then(|| crate::stat_cap_planner::martial_art_name(cruc_id).map(str::to_string))
                    .flatten()
            } else {
                None
            };
            let (effs, grace, set_n, star_count, _) = parse_effects(plain, off, catalog, None);
            let grace_or_set = grace.or(set_n);
            eq_effs_for_set.push((slot, effs));
            eq_refs.push(NativeSetItemRef {
                set_slot: slot,
                slot_label: slot_label.to_string(),
                style,
                item_id: iid,
                inv_index,
                uid,
                name: iname,
                category: cat,
                level,
                plus_value,
                rarity,
                rarity_name,
                is_crucible,
                enhanced_martial_art_name,
                crucible_martial_art_name,
                grace_or_set,
                star_count,
                present_in: None,
                resolved_inv_index: None,
            });
        }

        for slot in 0..8usize {
            let off = sc_base + slot * STOREHOUSE_STRIDE;
            let iid = u16_le(plain, off);
            if !native_item_header_valid(&plain[off..], slot, catalog) {
                continue;
            }
            let inv_index = u32_le(plain, off + 0x1C);
            let uid = u32_le(plain, off + 0x28);
            let level = u16_le(plain, off + 6);
            let plus_value = u16_le(plain, off + 10);
            let rarity = plain[off + 0x30];
            let rarity_name = RARITY_NAMES.get(rarity as usize).copied().unwrap_or("未知").to_string();
            let (iname, cat) = catalog
                .items
                .get(&iid)
                .map(|d| (d.name.clone(), d.category.clone()))
                .unwrap_or_else(|| (format!("未知魂核 (0x{iid:04X})"), "魂核".to_string()));
            let (_, _, _, star_count, _) = parse_effects(plain, off, catalog, None);
            sc_refs.push(NativeSetItemRef {
                set_slot: slot,
                slot_label: format!("阴阳箱槽 {}", slot + 1),
                style: StyleKind::Shared,
                item_id: iid,
                inv_index,
                uid,
                name: iname,
                category: cat,
                level,
                plus_value,
                rarity,
                rarity_name,
                is_crucible: false,
                enhanced_martial_art_name: None,
                crucible_martial_art_name: None,
                grace_or_set: None,
                star_count,
                present_in: None,
                resolved_inv_index: None,
            });
        }

        if name.is_empty() && eq_refs.is_empty() && sc_refs.is_empty() {
            continue;
        }
        let display_name = if name.is_empty() {
            format!("配装 #{}", idx + 1)
        } else {
            name
        };

        let samurai_sets = compute_active_sets(&eq_refs, StyleKind::Samurai, &eq_effs_for_set, catalog);
        let ninja_sets = compute_active_sets(&eq_refs, StyleKind::Ninja, &eq_effs_for_set, catalog);

        let record = if verified_v302 {
            plain.get(name_off..name_off + 0x1EF0)
        } else {
            None
        };
        let (samurai_guardian_spirit_id, ninja_guardian_spirit_id) = record
            .and_then(|r| r.get(0x1708..0x1710))
            .map(|gs| {
                let s = u32_le(gs, 0);
                let n = u32_le(gs, 4);
                (
                    crate::stat_cap_planner::guardian_spirit_by_save_id(s).map(|_| s),
                    crate::stat_cap_planner::guardian_spirit_by_save_id(n).map(|_| n),
                )
            })
            .unwrap_or((None, None));
        sets.push(NativeEquipmentSet {
            write_issue: None,
            index: idx,
            name: display_name,
            file_offset: name_off,
            items: eq_refs,
            soul_cores: sc_refs,
            attributes: record.and_then(read_native_attributes),
            shortcuts: record.and_then(|r| read_native_shortcuts(r, catalog)),
            samurai_guardian_spirit_id,
            ninja_guardian_spirit_id,
            missing_count: 0,
            samurai_sets,
            ninja_sets,
        });
    }

    sets
}

// Indices can change or be reused. Scrolls have a separate UID namespace.
fn resolve_native_references(sets: &mut [NativeEquipmentSet], items: &mut [InventoryItem]) {
    let mut by_uid = HashMap::new();
    for (index, item) in items.iter().enumerate() {
        if item.uid != 0 {
            by_uid.entry((item.location == ItemLocation::Scrolls, item.uid))
                .and_modify(|slot| *slot = None)
                .or_insert(Some(index));
        }
    }
    for set in sets {
        set.missing_count = 0;
        for (slot, soul) in set.items.iter_mut().map(|r| (r, false))
            .chain(set.soul_cores.iter_mut().map(|r| (r, true)))
        {
            let scroll = !soul && matches!(slot.set_slot, 10 | 22);
            let matched = by_uid.get(&(scroll, slot.uid)).copied().flatten()
                .map(|index| &mut items[index])
                .filter(|item| item.item_id == slot.item_id && (item.kind == ItemKind::SoulCore) == soul);
            slot.present_in = None;
            slot.resolved_inv_index = None;
            if let Some(item) = matched {
                slot.present_in = Some(item.location);
                slot.resolved_inv_index = Some(item.inv_index);
                if !item.referenced_by_sets.contains(&set.name) {
                    item.referenced_by_sets.push(set.name.clone());
                }
            } else {
                set.missing_count += 1;
            }
        }
    }
}

/// Read a slot's level without loading a catalog or building an inventory snapshot.
pub fn preview_character_level(raw_bytes: &[u8]) -> Option<u32> {
    let plain = decrypt_user_save(raw_bytes).ok()?;
    if !verify_user_checksum(&plain).ok()?.valid
        || locate_anchors(&plain, crate::native_sets::locate_table(&plain).map(|t| t.first_name())).ok()?.backpack_offset != V302_BAG_HINT
    {
        return None;
    }
    read_character_stats(&plain).map(|character| character.level)
}

/// Parse an encrypted (or plaintext) `0x9001B0`-byte Nioh 3 USR save buffer in read-only mode.
pub fn parse_user_save(
    raw_bytes: &[u8],
    source_label: impl Into<String>,
    catalog: &GameCatalog,
) -> Result<SaveSnapshot, ParseError> {
    let fingerprint_sha256 = {
        let mut hasher = Sha256::new();
        hasher.update(raw_bytes);
        format!("{:X}", hasher.finalize())
    };

    let plain = decrypt_user_save(raw_bytes)?;
    debug_assert_eq!(plain.len(), USER_SAVE_SIZE);
    let cs = verify_user_checksum(&plain)?;
    let table = crate::native_sets::locate_table(&plain);
    let first_name = table.map(|t| t.first_name());
    let anchors = locate_anchors(&plain, first_name)?;

    let mut items = Vec::with_capacity(5000);
    let mut uid_set: HashSet<u32> = HashSet::new();
    let mut inv_set: HashSet<u32> = HashSet::new();
    let mut non_scroll_count = 0usize;

    // 1. Backpack (0xF0, 2500 slots)
    for slot in 0..BAG_SLOTS {
        let off = anchors.backpack_offset + slot * BAG_STRIDE;
        if off + BAG_STRIDE > plain.len() {
            break;
        }
        if let Some(it) = parse_record(&plain, off, BAG_STRIDE, ItemLocation::Backpack, slot, catalog) {
            uid_set.insert(it.uid);
            inv_set.insert(it.inv_index);
            non_scroll_count += 1;
            items.push(it);
        }
    }

    // 2. Storehouse (0xE8, 4000 slots)
    if let Some(sh_base) = anchors.storehouse_offset {
        for slot in 0..STOREHOUSE_SLOTS {
            let off = sh_base + slot * STOREHOUSE_STRIDE;
            if off + STOREHOUSE_STRIDE > plain.len() {
                break;
            }
            if let Some(it) =
                parse_record(&plain, off, STOREHOUSE_STRIDE, ItemLocation::Storehouse, slot, catalog)
            {
                uid_set.insert(it.uid);
                inv_set.insert(it.inv_index);
                non_scroll_count += 1;
                items.push(it);
            }
        }
    }

    // 3. Scrolls (0xE8, 400 slots)
    if let Some(scr_base) = anchors.scrolls_offset {
        for slot in 0..SCROLL_SLOTS {
            let off = scr_base + slot * SCROLL_STRIDE;
            if off + SCROLL_STRIDE > plain.len() {
                break;
            }
            if let Some(it) =
                parse_record(&plain, off, SCROLL_STRIDE, ItemLocation::Scrolls, slot, catalog)
            {
                items.push(it);
            }
        }
    }

    // 4. Native Equipment Sets (「战斗准备」) & Active Onmyo Box Soul Cores
    let verified_v302 = cs.valid && anchors.backpack_offset == V302_BAG_HINT;
    let mut native_sets = match anchors.equipment_sets_offset {
        Some(base) => parse_native_sets(&plain, base, catalog, verified_v302 && first_name == Some(base)),
        None => Vec::new(),
    };
    let slots = table.map(|t| t.inspect(&plain, &native_sets, catalog));
    if let (Some(table), Some(slots)) = (table, &slots) {
        native_sets.retain_mut(|set| {
            set.write_issue = slots.issues[set.index];
            // Don't display inactive names as saved sets. Keep suspect references
            // visible and protected, even if their occupied flag is inconsistent.
            set.write_issue.is_some() || !table.inactive(&plain, set.index)
        });
    }
    resolve_native_references(&mut native_sets, &mut items);
    let onmyo_seats = match anchors.onmyo_box_offset {
        Some(base) => parse_onmyo_box_seats(&plain, base),
        None => HashMap::new(),
    };

    for it in &mut items {
        if matches!(it.location, ItemLocation::Backpack) && matches!(it.kind, ItemKind::SoulCore) {
            if let Some(seat) = onmyo_seats.get(&it.slot_index) {
                it.equipped_onmyo_seat = Some(seat.clone());
            }
        }
    }

    // Aggregate stats
    let backpack_soul_cores = items
        .iter()
        .filter(|i| matches!(i.location, ItemLocation::Backpack) && matches!(i.kind, ItemKind::SoulCore))
        .count();
    let backpack_equipment = items
        .iter()
        .filter(|i| matches!(i.location, ItemLocation::Backpack) && !matches!(i.kind, ItemKind::SoulCore))
        .count();
    let storehouse_equipment = items
        .iter()
        .filter(|i| matches!(i.location, ItemLocation::Storehouse))
        .count();
    let scrolls = items
        .iter()
        .filter(|i| matches!(i.location, ItemLocation::Scrolls))
        .count();
    let equipped_count = items
        .iter()
        .filter(|i| {
            i.equipped_samurai_slot.is_some()
                || i.equipped_ninja_slot.is_some()
                || i.equipped_onmyo_seat.is_some()
        })
        .count();
    let locked_count = items.iter().filter(|i| i.locked).count();
    let unknown_count = items.iter().filter(|i| i.has_unknown_fields).count();
    let unique_uid_verified = uid_set.len() == non_scroll_count;
    let unique_inv_index_verified = inv_set.len() == non_scroll_count;
    // A legacy or scanned layout may still be browsed, but its offsets are not a write contract.
    let inventory_error = if !cs.valid {
        Some("存档校验和不匹配")
    } else if anchors.backpack_offset != V302_BAG_HINT || anchors.detection_mode != "v3.0.2.0_hint_verified" {
        Some("背包布局与已验证版本不符")
    } else if anchors.storehouse_offset.is_some_and(|off| off != V302_STOREHOUSE_HINT)
        || (anchors.storehouse_offset.is_none() && (0..STOREHOUSE_SLOTS).any(|i|
            u16_le(&plain, V302_STOREHOUSE_HINT + i * STOREHOUSE_STRIDE) != 0))
    {
        Some("仓库中存在无法定位的记录")
    } else if !unique_uid_verified {
        Some("背包或仓库存在重复的物品 UID")
    } else {
        None
    };
    // Unlock protection needs the original set references. Transfers only move
    // intact records and preserve both identifiers.
    let record_headers_valid = items.iter().filter(|i| i.location != ItemLocation::Scrolls).all(|item| {
        let off = item.file_offset;
        // Appearance may differ from item_id after refashioning, and off+8 holds the item's
        // original/base level (<= current level after soul matching). Out-of-range level values
        // mark individual items as unknown instead of disabling the entire save.
        u16_le(&plain, off + 4) == 1
            && item.rarity <= 5
            && (item.location != ItemLocation::Backpack
                || (plain[off + 0xE8] <= 0x11 && plain[off + 0xEC] <= 0x11))
    });
    let inventory_valid = inventory_error.is_none() && record_headers_valid;
    let can_write_lock = inventory_valid && slots.as_ref().is_some_and(|s| s.references_valid());
    let transfer_enabled = inventory_valid && anchors.storehouse_offset == Some(V302_STOREHOUSE_HINT)
        && transfer_layout_valid(&plain);
    // A signature scan alone is insufficient. Check the tagged arrays at the
    // detected offsets without relaxing the fixed-offset write contract.
    let bag = anchors.backpack_offset;
    let relocated_inventory_valid = bag != V302_BAG_HINT && cs.valid && unique_uid_verified
        && record_headers_valid && plain[bag - 12..bag] == BAG_HEADER
        && anchors.storehouse_offset.is_some_and(|sh| plain[sh - 12..sh] == STOREHOUSE_HEADER);
    let scroll_layout_valid = cs.valid && anchors.scrolls_offset
        .is_some_and(|off| plain[off - 12..off] == SCROLL_HEADER);
    let native_writable = inventory_valid && verified_v302 && anchors.scrolls_offset == Some(V302_SCROLL_HINT)
        && scroll_layout_valid && slots.is_some();

    let stats = SnapshotStats {
        total_items: items.len(),
        backpack_equipment,
        backpack_soul_cores,
        storehouse_equipment,
        scrolls,
        equipped_count,
        locked_count,
        unknown_count,
        native_sets_count: native_sets.len(),
        unique_uid_verified,
        unique_inv_index_verified,
    };

    let (temper_context, soul_permissions_valid, smith_permissions_valid) = read_temper_context(&plain)
        .map(|(ctx, soul, smith)| (Some(ctx), soul, smith)).unwrap_or_default();
    Ok(SaveSnapshot {
        native_empty_slots: slots.filter(|_| native_writable).map(|s| s.empty).unwrap_or_default(),
        source_label: source_label.into(),
        fingerprint_sha256,
        checksum_valid: cs.valid,
        character: if verified_v302 {
            read_character_stats(&plain)
        } else {
            None
        },
        temper_context,
        current_shortcuts: if verified_v302 {
            read_current_shortcuts(&plain, catalog)
        } else {
            None
        },
        checksum_seed: cs.seed,
        checksum_stored: cs.stored,
        catalog_source: catalog.source.clone(),
        anchors,
        capabilities: SnapshotCapabilities {
            read_only: !can_write_lock && !transfer_enabled && !native_writable,
            inventory_error: inventory_error.map(str::to_owned),
            relocated_inventory_valid,
            transfer_enabled,
            scroll_layout_valid,
            record_headers_valid,
            soul_permissions_valid,
            smith_permissions_valid,
            write_lock_enabled: can_write_lock,
            bulk_unlock_enabled: can_write_lock,
            native_set_write_enabled: native_writable,
            lock_bit_verified_live: verified_v302,
        },
        stats,
        items,
        native_sets,
    })
}

#[cfg(test)]
mod character_tests {
    use super::*;

    #[test]
    fn stale_scroll_groups_use_effect_ids_for_candidate_exclusions() {
        // Reduced inputs from Nioh3-Scroll-Generator's public case 627.
        let mut bytes = [0u8; SCROLL_STRIDE];
        bytes[..2].copy_from_slice(&0xe604u16.to_le_bytes());
        bytes[6] = 180;
        bytes[15] = 1;
        bytes[27] = 15;
        bytes[32..36].copy_from_slice(&0x0f4fc7efu32.to_le_bytes());
        bytes[48] = 4;
        let slots: [(u16, u32, u8, u8, u8); 7] = [
            (60613, 46611, 87, 77, 4),
            (14097, 57328, 87, 13, 4),
            (19584, 17991, 100, 3, 0),
            (48731, 59987, 100, 17, 0),
            (43347, 15994, 100, 23, 0),
            (0, 52840, 0, 12, 2),
            (0, u32::MAX, 0, 0, 0),
        ];
        for (i, (prefix, id, roll, category, flags)) in slots.into_iter().enumerate() {
            let start = 0x34 + i * 24;
            bytes[start..start + 2].copy_from_slice(&prefix.to_le_bytes());
            bytes[start + 4..start + 8].copy_from_slice(&id.to_le_bytes());
            bytes[start + 12..start + 15].copy_from_slice(&[roll, category, flags]);
        }
        let catalog = GameCatalog::load_embedded_default().unwrap();
        let rules = crate::scroll_sim::ScrollRules::load_embedded_default().unwrap();
        let item = parse_record(&bytes, 0, SCROLL_STRIDE, ItemLocation::Scrolls, 0, &catalog).unwrap();
        assert_eq!(item.affix_slot_count, 5);
        let sim = crate::scroll_sim::ScrollSimState::from_inventory_item(&item).unwrap();
        assert_eq!(sim, crate::scroll_sim::ScrollSimState::from_raw_record(&bytes).unwrap());
        let pred = crate::scroll_sim::predict_round(&rules, &sim).unwrap();
        let ids: Vec<_> = pred.candidates.iter().map(|c| c.effect_id).collect();
        assert_eq!(ids, [20781, 52762, 27627, 16193]);
    }

    #[test]
    fn scroll_empty_prefix_is_not_an_affix_but_preserves_its_roll_inputs() {
        let catalog = GameCatalog::load_embedded_default().unwrap();
        let mut bytes = [0u8; SCROLL_STRIDE];
        bytes[..2].copy_from_slice(&0xd523u16.to_le_bytes());
        for i in 0..7 {
            let start = 0x34 + i * 24;
            if i < 5 {
                bytes[start..start + 2].copy_from_slice(&0x35beu16.to_le_bytes());
            }
            bytes[start + 4..start + 8].copy_from_slice(&0x6deau32.to_le_bytes());
            bytes[start + 12] = 93;
            bytes[start + 20] = 1;
        }
        let item = parse_record(&bytes, 0, SCROLL_STRIDE, ItemLocation::Scrolls, 0, &catalog).unwrap();
        assert_eq!(item.affix_slot_count, 5);
        assert_eq!(item.scroll_residuals.len(), 2);
        assert!(item.has_unknown_fields);
        let sim = crate::scroll_sim::ScrollSimState::from_inventory_item(&item).unwrap();
        assert_eq!(sim.occupied_count(), 5);
        assert_eq!((sim.slots[5].raw_id, sim.slots[5].roll, sim.slots[5].tail_1), (0x6dea, 93, 1));
        assert_eq!(parse_effects(&bytes, 0, &catalog, None).0.len(), 7);
    }

    #[test]
    fn native_references_follow_identity_not_reused_indices() {
        let raw = crate::fixtures::build_synthetic_encrypted_save();
        let mut plain = crate::crypto::decrypt_user_save(&raw).unwrap();
        let index = V302_SETS_HINT + SET_NAME_TO_EQ_OFFSET + 0x1c;
        plain[index..index + 2].copy_from_slice(&0x1002u16.to_le_bytes());
        crate::checksum::patch_user_checksum(&mut plain).unwrap();

        let mut snapshot = parse_user_save(&plain, "moved", &crate::fixtures::synthetic_catalog()).unwrap();
        let slot = &snapshot.native_sets[0].items[0];
        assert_eq!(slot.inv_index, 0x1002);
        assert_eq!(slot.resolved_inv_index, Some(0x1001));
        assert_eq!(slot.present_in, Some(ItemLocation::Backpack));
        let owner = snapshot.items.iter().find(|i| i.inv_index == 0x1001).unwrap();
        assert!(owner.referenced_by_sets.contains(&snapshot.native_sets[0].name));
        assert!(snapshot.items.iter().find(|i| i.inv_index == 0x1002).unwrap().referenced_by_sets.is_empty());

        let mut candidates = vec![owner.clone(), owner.clone()];
        resolve_native_references(&mut snapshot.native_sets, &mut candidates);
        assert!(snapshot.native_sets[0].items[0].present_in.is_none());
        candidates.pop();
        candidates[0].item_id += 1;
        resolve_native_references(&mut snapshot.native_sets, &mut candidates);
        assert!(snapshot.native_sets[0].items[0].resolved_inv_index.is_none());
    }

    #[test]
    fn soul_magic_only_matches_confirmed_fixed_slots() {
        let catalog = GameCatalog::load_embedded_default().unwrap();
        let mut record = [0u8; BAG_STRIDE];
        record[..2].copy_from_slice(&36989u16.to_le_bytes());
        for (slot, (prefix, id, fixed, star)) in [
            (44084u16, 15195u16, true, false),
            (45194, 24642, true, false),
            (39657, 38129, false, true),
            (45194, 24642, false, false),
        ].into_iter().enumerate() {
            let base = 0x34 + slot * 0x18;
            record[base..base + 2].copy_from_slice(&prefix.to_le_bytes());
            record[base + 4..base + 6].copy_from_slice(&id.to_le_bytes());
            record[base + 0x0D] = if fixed { 0x40 } else { 0 };
            record[base + 0x0E] = if star { 4 } else { 0 };
        }
        let parse = |bytes: &[u8]| {
            let item = parse_record(bytes, 0, BAG_STRIDE, ItemLocation::Backpack, 0, &catalog).unwrap();
            assert_eq!(item.soul_core.unwrap().yin.name, "波动符");
            item.effects.iter().map(|e| e.required_magic).collect::<Vec<_>>()
        };
        assert_eq!(parse(&record), [Some(12), Some(17), None, None]);
        record[0x38] ^= 1;
        record[0x4C] ^= 1;
        assert_eq!(parse(&record), [None; 4]);
        record[0x38..0x3C].fill(0);
        record[0x4C] ^= 1;
        assert_eq!(parse(&record), [Some(17), None, None]);
        record[0x4C + 0x0D] = 0;
        assert_eq!(parse(&record), [None; 3]);
    }

    #[test]
    fn native_set_preview_keeps_regular_tiers_when_rarities_are_mixed() {
        let catalog = GameCatalog::load_embedded_default().unwrap();
        let mut plain = vec![0; V302_SETS_HINT + SET_STRIDE];
        let eq = V302_SETS_HINT + SET_NAME_TO_EQ_OFFSET;
        // 太平先驱 has three 5-piece rows, with flags 0, 2 and 3.
        for (slot, id) in [41835u16, 42340, 7557, 18743, 52988].into_iter().enumerate() {
            let off = eq + slot * STOREHOUSE_STRIDE;
            plain[off..off + 2].copy_from_slice(&id.to_le_bytes());
            plain[off + 4] = 1;
            plain[off + 0x30] = 5;
            plain[off + 0x34..off + 0x36].copy_from_slice(&50550u16.to_le_bytes());
            plain[off + 0x38..off + 0x3A].copy_from_slice(&29274u16.to_le_bytes());
            plain[off + 0x42] = 1;
        }
        for rarity in [4, 5] {
            plain[eq + 0x30] = rarity;
            let sets = parse_native_sets(&plain, V302_SETS_HINT, &catalog, true);
            let bonuses = &sets[0].samurai_sets[0].unlocked_bonuses;
            assert!(bonuses.iter().any(|s| s.contains("双灵庇佑")));
            assert!(bonuses.iter().any(|s| s.contains("反映变化（忍者）")));
            assert_eq!(bonuses.iter().any(|s| s.contains("奥义两立（全）")), rarity == 5);
        }
    }

    #[test]
    fn crucible_mark_follows_each_weapon_in_inventory_and_native_sets() {
        let catalog = crate::fixtures::synthetic_catalog();
        let mut plain = vec![0; V302_SETS_HINT + SET_STRIDE];
        let eq = V302_SETS_HINT + SET_NAME_TO_EQ_OFFSET;
        let cases = [(0x8FBAu16, 0x12, true), (0x8FBA, 0x02, false), (0x4A07, 0x10, false)];
        for (slot, (id, flags, marked)) in cases.into_iter().enumerate() {
            let off = eq + slot * STOREHOUSE_STRIDE;
            plain[off..off + 2].copy_from_slice(&id.to_le_bytes());
            plain[off + 4] = 1;
            plain[off + 0x1A] = flags;
            let item = parse_record(
                &plain, off, STOREHOUSE_STRIDE, ItemLocation::Storehouse, slot, &catalog,
            ).unwrap();
            assert_eq!(item.is_crucible, marked);
        }
        let sets = parse_native_sets(&plain, V302_SETS_HINT, &catalog, true);
        let marks: Vec<_> = sets[0].items.iter().map(|item| item.is_crucible).collect();
        assert_eq!(marks, [true, false, false]);
    }

    #[test]
    fn native_sets_keep_independent_stats_and_four_shortcut_pages() {
        let catalog = GameCatalog::load_embedded_default().unwrap();
        let mut plain = vec![0; V302_SETS_HINT + 2 * SET_STRIDE];
        for (index, level) in [379u32, 500].into_iter().enumerate() {
            let start = V302_SETS_HINT + index * SET_STRIDE;
            let record = &mut plain[start..start + SET_STRIDE];
            record[0] = b'A' + index as u8;
            let attrs = if index == 0 { [22u32, 103, 29, 150, 20, 50, 40] }
                else { [22u32, 50, 200, 150, 23, 50, 40] };
            record[0x1ED0..0x1ED4].copy_from_slice(&level.to_le_bytes());
            for (slot, value) in record[0x1ED4..0x1EF0].chunks_exact_mut(4).zip(attrs) {
                slot.copy_from_slice(&value.to_le_bytes());
            }
            for bank in [0x1688, 0x16A8] {
                let pos = bank + index * 2;
                record[pos..pos + 2].copy_from_slice(&0x05E7u16.to_le_bytes());
                record[bank + 30..bank + 32].copy_from_slice(&0xCBC3u16.to_le_bytes());
            }
        }
        let parse = |data: &[u8], verified| {
            parse_native_sets(data, V302_SETS_HINT, &catalog, verified)
        };
        let sets = parse(&plain, true);
        assert_eq!(sets[0].attributes.unwrap()[1], 103);
        assert_eq!(sets[1].attributes.unwrap()[1], 50);
        for (i, set) in sets.iter().enumerate() {
            let pages = set.shortcuts.as_ref().unwrap();
            assert_eq!(pages[0][i].as_deref(), Some("仙药"));
            assert_eq!(pages[0][1 - i], None);
            assert_eq!(pages[3][3].as_deref(), Some("召水符"));
        }
        assert!(parse(&plain, false).iter().all(|s| s.attributes.is_none() && s.shortcuts.is_none()));
        plain[V302_SETS_HINT + 0x1ED0] ^= 1;
        plain[V302_SETS_HINT + SET_STRIDE + 0x16A8] ^= 1;
        let invalid = parse(&plain, true);
        assert!(invalid[0].attributes.is_none() && invalid[0].shortcuts.is_some());
        assert!(invalid[1].attributes.is_some() && invalid[1].shortcuts.is_none());
    }

    #[test]
    fn shortcuts_keep_all_four_pages_and_require_consistent_banks() {
        let catalog = GameCatalog::load_embedded_default().unwrap();
        let mut data = vec![0; V302_SHORTCUT_HINT];
        for index in 0..2 {
            for value in [0xF3EF06E4u32, 4, index, 0x9B3F0B2C, 36, 16] {
                data.extend(value.to_le_bytes());
            }
            for id in [0x05E7u16, 0, 0, 0, 0, 0xBBEB, 0, 0, 0, 0, 0x89AA, 0, 0, 0, 0, 0xCBC3] {
                data.extend(id.to_le_bytes());
            }
        }
        let pages = read_current_shortcuts(&data, &catalog).unwrap();
        for (i, name) in ["仙药", "结界符", "夺灵符", "召水符"].iter().enumerate() {
            assert_eq!(pages[i][i].as_deref(), Some(*name));
            assert!(pages[i][(i + 1) % 4].is_none());
        }
        for offset in [0, 20, 56 + 8, 56 + 24] {
            data[V302_SHORTCUT_HINT + offset] ^= 1;
            assert!(read_current_shortcuts(&data, &catalog).is_none());
            data[V302_SHORTCUT_HINT + offset] ^= 1;
        }
        data.pop();
        assert!(read_current_shortcuts(&data, &catalog).is_none());
    }

    #[test]
    fn character_stats_require_matching_header_and_both_tagged_arrays() {
        let mut data = vec![0; V302_CHARACTER_HINT];
        data[0x28..0x2c].copy_from_slice(&500u32.to_le_bytes());
        for value in [
            0x607E11FFu32, 32, 7, 100, 100, 100, 100, 100, 30, 5,
            0x614D187E, 32, 7, 5, 5, 5, 6, 5, 5, 5,
        ] {
            data.extend(value.to_le_bytes());
        }
        let stats = read_character_stats(&data).unwrap();
        assert_eq!(stats.level, 500);
        assert_eq!(stats.attributes.iter().sum::<u32>(), 535);
        assert_eq!(stats.initial_attributes[3], 6);
        for offset in [0x28, V302_CHARACTER_HINT, V302_CHARACTER_HINT + 40, V302_CHARACTER_HINT + 8] {
            data[offset] ^= 1;
            assert!(read_character_stats(&data).is_none());
            data[offset] ^= 1;
        }
        data[V302_CHARACTER_HINT + 12] = 201;
        assert!(read_character_stats(&data).is_none());
    }

    #[test]
    fn amrita_curve_and_tagged_reader_match_v3020_live_samples() {
        assert_eq!(amrita_for_next_level(1), Some(200));
        assert_eq!(amrita_for_next_level(504), Some(802_000_000));
        assert_eq!(amrita_for_next_level(512), Some(874_000_000));
        assert_eq!(max_reachable_level(504, 7_050_785_153), 512);
        assert_eq!(max_reachable_level(504, 6_644_000_000), 512);
        assert_eq!(max_reachable_level(504, 6_643_999_999), 511);
        assert_eq!(max_reachable_level(749, u64::MAX), MAX_CHARACTER_LEVEL);

        let mut data = vec![0; V302_CHARACTER_HINT];
        data[0x28..0x2c].copy_from_slice(&504u32.to_le_bytes());
        data[V302_AMRITA_HINT..V302_AMRITA_HINT + 4].copy_from_slice(&AMRITA_TAG.to_le_bytes());
        data[V302_AMRITA_HINT + 4..V302_AMRITA_HINT + 8].copy_from_slice(&8u32.to_le_bytes());
        data[V302_AMRITA_HINT + 8..V302_AMRITA_HINT + 16]
            .copy_from_slice(&7_050_785_153u64.to_le_bytes());
        for value in [
            0x607E11FFu32, 32, 7, 22, 54, 200, 150, 23, 50, 40,
            0x614D187E, 32, 7, 5, 5, 5, 6, 5, 5, 5,
        ] {
            data.extend(value.to_le_bytes());
        }
        let stats = read_character_stats(&data).unwrap();
        assert_eq!(stats.level, 504);
        assert_eq!(stats.amrita, Some(7_050_785_153));
        assert_eq!(stats.max_reachable_level, 512);

        data.splice(V302_AMRITA_HINT..V302_AMRITA_HINT, [0; 36]);
        let shifted = read_character_stats(&data).unwrap();
        assert_eq!(shifted.amrita, stats.amrita);
        assert_eq!(shifted.level, stats.level);
        data.extend_from_within(V302_CHARACTER_HINT + 36..);
        assert!(read_character_stats(&data).is_none());
    }
}

#[cfg(test)]
mod compatibility_tests {
    use super::*;
    use crate::{
        checksum::patch_user_checksum,
        fixtures::{build_synthetic_encrypted_save, synthetic_catalog},
    };

    #[test]
    fn transfer_vacancies_require_recognized_markers_and_empty_identity() {
        let mut slot = build_empty_bag_record_f0();
        for marker in 0..=u8::MAX {
            slot[0x0E] = marker;
            let expected = match marker {
                0 => Some(Vacancy::Standard),
                1 | 3 => Some(Vacancy::Residual),
                _ => None,
            };
            assert_eq!(transfer_vacancy(&slot), expected);
            if marker != 0 {
                assert_eq!(transfer_vacancy(&slot[..STOREHOUSE_STRIDE]), None);
            }
        }
        for marker in [1, 3] {
            slot[0x0E] = marker;
            for offset in 0..BAG_STRIDE {
                if offset != 0x0E {
                    slot[offset] ^= 1;
                    assert_eq!(transfer_vacancy(&slot), None, "offset {offset:#x}");
                    slot[offset] ^= 1;
                }
            }
        }
        for len in [STOREHOUSE_STRIDE, BAG_STRIDE] {
            let mut cleared = build_empty_bag_record_f0()[..len].to_vec();
            cleared[0x18] = 0;
            assert_eq!(transfer_vacancy(&cleared), Some(Vacancy::Residual));
            for offset in 0..len {
                cleared[offset] ^= 1;
                let metadata = (0x34..0xDC).contains(&offset) && match (offset - 0x34) % 24 {
                    14 | 15 => true,
                    2 | 3 | 18 | 19 => len == STOREHOUSE_STRIDE,
                    _ => false,
                };
                assert_eq!(transfer_vacancy(&cleared), metadata.then_some(Vacancy::Residual),
                    "len={len} offset={offset:#x}");
                cleared[offset] ^= 1;
            }
        }
    }

    #[test]
    fn native_scroll_header_ignores_every_origin_word_only_in_scroll_positions() {
        let catalog = synthetic_catalog();
        let mut record = [0u8; STOREHOUSE_STRIDE];
        record[..2].copy_from_slice(&0xe604u16.to_le_bytes());
        for word in 0..=u16::MAX {
            record[4..6].copy_from_slice(&word.to_le_bytes());
            for slot in [10, 22] {
                assert!(native_item_header_valid(&record, slot, &catalog), "{word:#06x}");
            }
            assert!(!native_item_header_valid(&record, 0, &catalog));
        }
        for id in [0x8fbau16, 0xf4f8, 0xbeef] {
            record[..2].copy_from_slice(&id.to_le_bytes());
            for word in [0u16, 1, 2, u16::MAX] {
                record[4..6].copy_from_slice(&word.to_le_bytes());
                assert!(!native_item_header_valid(&record, 10, &catalog));
                assert!(!native_item_header_valid(&record, 22, &catalog));
                assert_eq!(native_item_header_valid(&record, 0, &catalog), word == 1);
            }
        }
    }

    #[test]
    fn native_scroll_origin_does_not_affect_reference_validation() {
        let catalog = synthetic_catalog();
        let mut plain = decrypt_user_save(&build_synthetic_encrypted_save()).unwrap();
        let gear = V302_SETS_HINT + SET_NAME_TO_EQ_OFFSET;
        let samurai = gear + 10 * STOREHOUSE_STRIDE;
        let ninja = gear + 22 * STOREHOUSE_STRIDE;
        let core = gear + SET_EQ_TO_SC_OFFSET;
        let table = crate::native_sets::locate_table(&plain).unwrap();
        let check = |plain: &[u8]| {
            let sets = parse_native_sets(plain, table.first_name(), &catalog, true);
            table.inspect(plain, &sets, &catalog).references_valid()
        };
        let scroll = V302_SCROLL_HINT;
        plain[scroll + 2..scroll + 6].fill(0);
        plain.copy_within(scroll..scroll + SCROLL_STRIDE, samurai);
        plain[ninja..ninja + STOREHOUSE_STRIDE].copy_from_slice(&build_empty_item_record_e8());
        plain[ninja + 0xc6] = 1; // old effect value in the empty position
        patch_user_checksum(&mut plain).unwrap();
        let snap = parse_user_save(&plain, "scroll", &catalog).unwrap();
        assert!(snap.capabilities.write_lock_enabled && snap.capabilities.native_set_write_enabled);
        let set = &snap.native_sets[0];
        assert_eq!(set.write_issue, None);
        let reference = set.items.iter().find(|r| r.set_slot == 10).unwrap();
        assert_eq!(reference.present_in, Some(ItemLocation::Scrolls));
        assert_eq!(reference.resolved_inv_index, Some(0x3001));
        assert!(!set.items.iter().any(|r| r.set_slot == 22));
        for (off, value) in [(gear + 4, 0), (core + 4, 0), (samurai + 0x30, 6), (ninja + 0x1c, 1)] {
            let old = plain[off];
            plain[off] = value;
            assert!(!check(&plain), "offset {off:x}");
            plain[off] = old;
        }
        plain.copy_within(scroll..scroll + SCROLL_STRIDE, ninja);
        for word in [0u16, 1, 2, 0x0100, 0xabcd, u16::MAX] {
            plain[samurai + 4..samurai + 6].copy_from_slice(&word.to_le_bytes());
            plain[ninja + 4..ninja + 6].copy_from_slice(&word.to_le_bytes());
            assert!(check(&plain));
        }
        plain[ninja + 0x28..ninja + 0x2c].fill(0);
        assert!(!check(&plain));
        plain.copy_within(scroll..scroll + SCROLL_STRIDE, ninja);
        plain[ninja..ninja + 2].copy_from_slice(&0x8fbau16.to_le_bytes());
        assert!(!check(&plain)); // wrong item type in a scroll position
        plain.copy_within(scroll..scroll + SCROLL_STRIDE, gear);
        plain[ninja..ninja + STOREHOUSE_STRIDE].fill(0);
        assert!(!check(&plain)); // scroll in a weapon position
    }

    #[test]
    fn shifted_table_requires_unique_header_and_valid_slots() {
        let mut plain = decrypt_user_save(&build_synthetic_encrypted_save()).unwrap();
        let start = V302_SETS_HINT - 0x2ef0 - 12;
        let end = start + 12 + crate::native_sets::SLOT_COUNT * SET_STRIDE;
        let stale = V302_SETS_HINT + SET_NAME_TO_EQ_OFFSET + 4 * STOREHOUSE_STRIDE;
        plain[stale..stale + STOREHOUSE_STRIDE].fill(0);
        let stats = V302_SETS_HINT + 0x1ed0;
        for (i, value) in [1u32, 6, 5, 5, 5, 5, 5, 5].into_iter().enumerate() {
            plain[stats + i * 4..stats + i * 4 + 4].copy_from_slice(&value.to_le_bytes());
        }
        plain.copy_within(start..end, start + 57);
        plain[start..start + 57].fill(0);
        patch_user_checksum(&mut plain).unwrap();
        let snap = parse_user_save(&plain, "copy", &synthetic_catalog()).unwrap();
        assert_eq!(
            snap.anchors.equipment_sets_offset,
            Some(V302_SETS_HINT + 57)
        );
        assert_eq!(snap.native_sets.len(), 1);
        assert_eq!(snap.native_sets[0].missing_count, 0);
        assert!(snap.native_sets[0].shortcuts.is_some());
        assert!(snap.capabilities.write_lock_enabled);
        assert!(snap.capabilities.native_set_write_enabled);
        assert_eq!(snap.native_empty_slots, (1..20).collect::<Vec<_>>());
        let table = crate::native_sets::locate_table(&plain).unwrap();
        assert!(crate::native_sets::locate_table(&plain[..end + 56]).is_none());
        let gear = V302_SETS_HINT + 57 + SET_NAME_TO_EQ_OFFSET;
        for offset in [start + 57 + 12, gear + 4] {
            // An inconsistent occupied flag or item record must quarantine this slot.
            plain[offset] ^= 1;
            let mut resolved =
                parse_native_sets(&plain, table.first_name(), &synthetic_catalog(), true);
            resolve_native_references(&mut resolved, &mut snap.items.clone());
            assert!(!table.inspect(&plain, &resolved, &synthetic_catalog()).references_valid());
            plain[offset] ^= 1;
        }
        // A sold/disassembled item inside an existing shifted Battle Prep (`missing_count > 0`)
        // must NOT block inventory lock/unlock or native set editing.
        plain[gear + 0x28] ^= 1;
        patch_user_checksum(&mut plain).unwrap();
        let with_missing = parse_user_save(&plain, "copy", &synthetic_catalog()).unwrap();
        assert_eq!(with_missing.native_sets[0].missing_count, 1);
        assert!(with_missing.capabilities.write_lock_enabled);
        assert!(with_missing.capabilities.native_set_write_enabled);
        plain[gear + 0x28] ^= 1;

        // A deleted/empty slot with residual bytes after `record[..4] == [0,0,0,0]`
        // keeps lock/unlock enabled while still blocking native set writes to dirty empty slots.
        plain[end + 56] ^= 1;
        patch_user_checksum(&mut plain).unwrap();
        let dirty_empty = parse_user_save(&plain, "copy", &synthetic_catalog()).unwrap();
        assert!(dirty_empty.capabilities.write_lock_enabled);
        assert!(dirty_empty.capabilities.native_set_write_enabled);
        assert_eq!(dirty_empty.native_empty_slots, (1..19).collect::<Vec<_>>());
        plain[end + 56] ^= 1;
        plain.copy_within(start + 57..start + 69, start);
        assert_eq!(crate::native_sets::locate_table(&plain), None);
        patch_user_checksum(&mut plain).unwrap();
        let ambiguous = parse_user_save(&plain, "copy", &synthetic_catalog()).unwrap();
        assert!(!ambiguous.capabilities.write_lock_enabled);
        assert!(!ambiguous.capabilities.native_set_write_enabled);
        assert!(ambiguous.capabilities.transfer_enabled);

        // A different offset in the other direction must work without the sample's +57.
        plain.copy_within(start + 57..end + 57, start - 101);
        plain[end - 101..end + 57].fill(0);
        patch_user_checksum(&mut plain).unwrap();
        let edit = crate::native_sets::NativeEdit {
            index: 0,
            name: "偏移".into(),
            change: crate::native_sets::NativeChange::Rename,
        };
        let result = crate::patch::apply_staged_patches(
            &plain,
            &[],
            &[],
            &[],
            &[edit],
            &synthetic_catalog(),
        )
        .unwrap();
        let after = decrypt_user_save(&result.encrypted_bytes).unwrap();
        let name = V302_SETS_HINT - 101;
        assert_eq!(&after[name..name + 2], &('偏' as u16).to_le_bytes());
        assert!(plain[..name] == after[..name]);
        assert!(
            plain[name + 64..crate::checksum::VALUE_OFFSET]
                == after[name + 64..crate::checksum::VALUE_OFFSET]
        );
    }

    #[test]
    fn sparse_storehouse_and_duplicate_identifiers_have_distinct_results() {
        let mut plain = decrypt_user_save(&build_synthetic_encrypted_save()).unwrap();
        let first = V302_STOREHOUSE_HINT;
        let end = first + 3 * STOREHOUSE_STRIDE;
        let later = first + 400 * STOREHOUSE_STRIDE;
        plain.copy_within(first..end, later);
        plain[first..end].fill(0);
        let parse = |data: &mut [u8]| {
            patch_user_checksum(data).unwrap();
            parse_user_save(data, "copy", &synthetic_catalog()).unwrap()
        };
        let s = parse(&mut plain);
        assert_eq!(s.stats.storehouse_equipment, 3);
        assert!(s.capabilities.transfer_enabled);
        plain[later + STOREHOUSE_STRIDE..later + 3 * STOREHOUSE_STRIDE].fill(0);
        plain[later + 8] ^= 1;
        let single = parse(&mut plain);
        assert_eq!(single.stats.storehouse_equipment, 1);
        assert!(
            single
                .items
                .iter()
                .find(|it| it.file_offset == later)
                .unwrap()
                .has_unknown_fields
        );
        assert!(single.capabilities.transfer_enabled && single.capabilities.write_lock_enabled);
        plain.copy_within(V302_BAG_HINT + 40..V302_BAG_HINT + 44, later + 40);
        let bad = parse(&mut plain);
        assert!(bad.capabilities.inventory_error.unwrap().contains("UID"));
        assert!(!bad.capabilities.write_lock_enabled && !bad.capabilities.transfer_enabled);
        plain[later..later + 3 * STOREHOUSE_STRIDE].fill(0);
        // Empty game slots retain sentinel bytes and may have stale effect values.
        plain[first + 15] = 0x40;
        plain[first + 0x18] = 2;
        plain[first + 0x28..=first + 0x30].fill(0xff);
        plain[first + 0x38] = 0x51;
        let empty = parse(&mut plain);
        assert!(empty.capabilities.write_lock_enabled && empty.capabilities.transfer_enabled);
        assert_eq!(empty.anchors.storehouse_offset, Some(V302_STOREHOUSE_HINT));
        let movable = empty
            .items
            .iter()
            .find(|it| {
                it.location == ItemLocation::Backpack
                    && !matches!(it.kind, ItemKind::SoulCore | ItemKind::Scroll)
                    && it.equipped_samurai_slot.is_none()
                    && it.equipped_ninja_slot.is_none()
            })
            .unwrap();
        let moved = crate::patch::apply_transfer_patches(
            &crate::crypto::encrypt_user_save(&plain).unwrap(),
            &[crate::patch::TransferItemRef {
                uid: movable.uid,
                inv_index: movable.inv_index,
            }],
            crate::patch::TransferDirection::ToStorehouse,
            &synthetic_catalog(),
        )
        .unwrap();
        assert_eq!(moved.changes.len(), 1);
        // Soul-matched gear keeps its original drop level at +8 (1 <= base_level <= level) and stays recognized.
        plain[V302_BAG_HINT + 8..V302_BAG_HINT + 10].copy_from_slice(&170u16.to_le_bytes());
        let leveled = parse(&mut plain);
        assert!(leveled.capabilities.write_lock_enabled && leveled.capabilities.transfer_enabled);
        let leveled_item = leveled
            .items
            .iter()
            .find(|it| it.file_offset == V302_BAG_HINT)
            .unwrap();
        assert!(!leveled_item.has_unknown_fields);

        // An item whose base level at +8 is 0 or exceeds current level is protected individually without disabling the whole save.
        plain[V302_BAG_HINT + 8..V302_BAG_HINT + 10].copy_from_slice(&0u16.to_le_bytes());
        let mlvl_zero = parse(&mut plain);
        assert!(
            mlvl_zero.capabilities.write_lock_enabled && mlvl_zero.capabilities.transfer_enabled
        );
        let bad_zero = mlvl_zero
            .items
            .iter()
            .find(|it| it.file_offset == V302_BAG_HINT)
            .unwrap();
        assert!(bad_zero.has_unknown_fields);

        plain[V302_BAG_HINT + 8..V302_BAG_HINT + 10].copy_from_slice(&196u16.to_le_bytes());
        let mlvl_gt = parse(&mut plain);
        assert!(
            mlvl_gt.capabilities.write_lock_enabled && mlvl_gt.capabilities.transfer_enabled
        );
        let bad_item = mlvl_gt
            .items
            .iter()
            .find(|it| it.file_offset == V302_BAG_HINT)
            .unwrap();
        assert!(bad_item.has_unknown_fields);
        let op = crate::patch::LockPatchOp {
            uid: bad_item.uid,
            inv_index: bad_item.inv_index,
            set_locked: !bad_item.locked,
        };
        assert!(matches!(
            crate::patch::apply_staged_patches(&plain, &[op], &[], &[], &[], &synthetic_catalog()),
            Err(crate::patch::PatchError::Unrecognized(_))
        ));
        plain[later + 4] = 1;
        let suspect = parse(&mut plain);
        assert!(!suspect.capabilities.transfer_enabled);
        assert!(suspect.capabilities.write_lock_enabled);
        plain[later + 4] = 0;
        plain[later] = 1;
        let malformed = parse(&mut plain);
        assert!(!malformed.capabilities.record_headers_valid);
        assert!(malformed.capabilities.read_only);
        plain[first - 12] ^= 1;
        assert!(parse(&mut plain)
            .capabilities
            .inventory_error
            .unwrap()
            .contains("仓库"));
    }

    #[test]
    fn high_u32_and_wrapped_inv_index_stay_writable_when_uids_are_unique() {
        let raw = crate::fixtures::build_synthetic_encrypted_save();
        let mut plain = crate::crypto::decrypt_user_save(&raw).unwrap();
        let cat = synthetic_catalog();
        let base = parse_user_save(&plain, "base", &cat).unwrap();
        let bag_target = base
            .items
            .iter()
            .find(|i| {
                i.location == ItemLocation::Backpack
                    && !matches!(i.kind, ItemKind::SoulCore | ItemKind::Scroll)
                    && i.equipped_samurai_slot.is_none()
                    && i.equipped_ninja_slot.is_none()
            })
            .unwrap();
        let sh_item = base
            .items
            .iter()
            .find(|i| i.location == ItemLocation::Storehouse)
            .unwrap();

        // Case 1: +0x1C carries into upper 16 bits (> 65535) with identical low 16 bits.
        let high_idx = sh_item.inv_index | 0x0001_0000;
        plain[bag_target.file_offset + 0x1C..bag_target.file_offset + 0x20]
            .copy_from_slice(&high_idx.to_le_bytes());
        crate::checksum::patch_user_checksum(&mut plain).unwrap();
        let s_high = parse_user_save(&plain, "high", &cat).unwrap();
        assert!(s_high.stats.unique_uid_verified);
        assert!(s_high.stats.unique_inv_index_verified);
        assert!(s_high.capabilities.inventory_error.is_none());
        let high_it = s_high.items.iter().find(|i| i.uid == bag_target.uid).unwrap();
        assert_eq!(high_it.inv_index, high_idx);

        // Case 2: two distinct UIDs legitimately share the exact same inv_index (e.g. wraparound).
        plain[bag_target.file_offset + 0x1C..bag_target.file_offset + 0x20]
            .copy_from_slice(&sh_item.inv_index.to_le_bytes());
        crate::checksum::patch_user_checksum(&mut plain).unwrap();
        let s_dup = parse_user_save(&plain, "dup", &cat).unwrap();
        assert!(s_dup.stats.unique_uid_verified);
        assert!(!s_dup.stats.unique_inv_index_verified);
        assert!(s_dup.capabilities.inventory_error.is_none());
        assert!(s_dup.capabilities.write_lock_enabled && s_dup.capabilities.transfer_enabled);

        // Lock + transfer must still cleanly target ONLY the specified UID.
        let dup_it = s_dup.items.iter().find(|i| i.uid == bag_target.uid).unwrap();
        let patched = crate::patch::apply_staged_patches(
            &plain,
            &[crate::patch::LockPatchOp {
                uid: dup_it.uid,
                inv_index: dup_it.inv_index,
                set_locked: !dup_it.locked,
            }],
            &[crate::patch::StagedTransferOp {
                uid: dup_it.uid,
                inv_index: dup_it.inv_index,
                direction: crate::patch::TransferDirection::ToStorehouse,
            }],
            &[],
            &[],
            &cat,
        )
        .unwrap();
        let after = parse_user_save(&patched.encrypted_bytes, "after", &cat).unwrap();
        let moved = after.items.iter().find(|i| i.uid == dup_it.uid).unwrap();
        let untouched = after.items.iter().find(|i| i.uid == sh_item.uid).unwrap();
        assert_eq!(moved.location, ItemLocation::Storehouse);
        assert_eq!(moved.locked, !dup_it.locked);
        assert_eq!(untouched.locked, sh_item.locked);
    }
}
