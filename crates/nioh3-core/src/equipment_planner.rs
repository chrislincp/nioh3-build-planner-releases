//! Read-only Blacksmith Equipment Tempering & Grace Seeker (`装备洗词条与恩宠路径`)
//! for PC `v3.0.2.0` (`Build 27435997`).
//!
//! Licensed under GPL-3.0. Ordinary tempering options, 32-Grace blacksmith draw
//! formula, paired Grace rules (`思兼神 <-> 天手力男`, `大国主 <-> 少彦名`), and BFS
//! route search are adapted from `Master-Bayesian/Nioh3-Scroll-Generator`.

use crate::lfmb::{GameCatalog, ItemKind, NINJA_FLAG, SAMURAI_FLAG};
use crate::parser::{InventoryItem, TemperContext};
use crate::scroll_sim::LcgStream;
use crate::temper_rules::{TemperRules, CATEGORY_CAPACITY_SLOTS};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};

const GRACE_FLAG: u8 = 0x02;
const SET_FLAG: u8 = 0x01;
const STAR_FLAG: u8 = 0x04;
const FIXED_FLAG: u8 = 0x40;
const EMPTY_EID: u32 = 0xFFFF_FFFF;
pub const BLACKSMITH_GRACE_POOL_LEN: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct GraceId {
    pub effect: u16,
    pub group: u16,
}

const fn g(effect: u16, group: u16) -> GraceId {
    GraceId { effect, group }
}

/// PC `v3.0.2.0` Blacksmith Grace catalog in exact native draw order.
/// Indices `0..32` participate in the draw; indices `32..36` are restricted Graces.
pub const GRACE_CATALOG: [GraceId; 36] = [
    g(0x6553, 0xB991),
    g(0xCE68, 0xA953),
    g(0xBABD, 0xA1B1),
    g(0xEEEA, 0xD1C0),
    g(0x16E2, 0xA602),
    g(0x4192, 0xEBD1),
    g(0x09DD, 0x02C3),
    g(0x47EC, 0x752B),
    g(0x78F6, 0xA8F7),
    g(0x0140, 0xEE61),
    g(0x66AA, 0x7EFE),
    g(0xAE01, 0x7444), // 思兼神 OMOIKANE
    g(0xE121, 0x4FB9), // 大国主 OKUNINUSHI
    g(0x1D82, 0xECC4),
    g(0xF20A, 0x2A1E), // 天手力男 TAJIKARAO
    g(0x1B54, 0x7056), // 少彦名 SUKUNAHIKONA
    g(0x5AC2, 0x9396),
    g(0x4FE4, 0x51ED),
    g(0x0124, 0xDFD9),
    g(0xEB61, 0xCFA6),
    g(0x23E5, 0x03F2),
    g(0x2AE6, 0x0849),
    g(0x8CCC, 0x0CA0),
    g(0xB24F, 0x10F7),
    g(0x5012, 0x154E),
    g(0x7BEA, 0x0521),
    g(0x590C, 0x0978),
    g(0x4FA3, 0x0DCF),
    g(0xB1E9, 0x1226),
    g(0xE8EB, 0x2B02),
    g(0x7ECE, 0xE3CD),
    g(0x71F6, 0x186C),
    // Restricted Graces (cannot be tempered into or out of)
    g(0x4E98, 0x821E),
    g(0xEDDE, 0xF9FE),
    g(0x29AF, 0xAF91),
    g(0x4EEF, 0x0294),
];

const OMOIKANE: GraceId = GRACE_CATALOG[11];
const OKUNINUSHI: GraceId = GRACE_CATALOG[12];
const TAJIKARAO: GraceId = GRACE_CATALOG[14];
const SUKUNAHIKONA: GraceId = GRACE_CATALOG[15];

fn grace_pool(current: GraceId) -> Vec<GraceId> {
    if current == TAJIKARAO {
        return vec![OMOIKANE];
    }
    if current == SUKUNAHIKONA {
        return vec![OKUNINUSHI];
    }
    if !GRACE_CATALOG[..BLACKSMITH_GRACE_POOL_LEN].contains(&current) {
        return vec![];
    }
    GRACE_CATALOG[..BLACKSMITH_GRACE_POOL_LEN]
        .iter()
        .copied()
        .filter(|&x| {
            x != current
                && (x != TAJIKARAO || current == OMOIKANE)
                && (x != SUKUNAHIKONA || current == OKUNINUSHI)
        })
        .collect()
}

fn item_flags_allow(effect_flags: u32, item_flags: u32) -> bool {
    (effect_flags & 4 == 0 || item_flags & SAMURAI_FLAG != 0)
        && (effect_flags & 8 == 0 || item_flags & NINJA_FLAG != 0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct EquipSlotSim {
    pub occupied: bool,
    pub group_key: u16,
    pub effect_id: u32,
    pub raw_value: i32,
    pub roll: u8,
    pub meta_b9: u8,
    pub meta_b10: u8,
}

impl Default for EquipSlotSim {
    fn default() -> Self {
        Self {
            occupied: false,
            group_key: 0,
            effect_id: EMPTY_EID,
            raw_value: 0,
            roll: 0,
            meta_b9: 0,
            meta_b10: 0,
        }
    }
}

impl EquipSlotSim {
    fn is_editable_ordinary(&self) -> bool {
        self.occupied
            && self.group_key != 0
            && self.effect_id != EMPTY_EID
            && (self.meta_b9 & FIXED_FLAG) == 0
            && (self.meta_b10 & (SET_FLAG | GRACE_FLAG | STAR_FLAG)) == 0
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct EquipSimState {
    pub item_id: u16,
    pub level: u16,
    pub rarity: u8,
    pub item_seed: u32,
    pub reroll_count: u16,
    pub slots: [EquipSlotSim; 7],
}

impl EquipSimState {
    pub fn from_inventory_item(item: &InventoryItem, rules: &TemperRules) -> Result<Self, String> {
        if !matches!(
            item.kind,
            ItemKind::MeleeWeapon | ItemKind::RangedWeapon | ItemKind::Armor | ItemKind::Accessory
        ) {
            return Err("仅支持武器、防具与饰品的锻造铺洗词条规划".to_string());
        }
        let _item_rule = rules
            .item(item.item_id)
            .filter(|r| r.is_blacksmith_gear())
            .ok_or_else(|| format!("未在离线规则表中找到装备 ID 0x{:04X}", item.item_id))?;
        let mut slots = [EquipSlotSim::default(); 7];
        for eff in &item.effects {
            let idx = usize::from(eff.slot);
            if idx < 7 {
                slots[idx] = EquipSlotSim {
                    occupied: true,
                    group_key: eff.prefix,
                    effect_id: u32::from(eff.effect_id),
                    raw_value: eff.raw_value as i32,
                    roll: eff.roll_percent,
                    meta_b9: eff.meta_b9,
                    meta_b10: eff.meta_b10,
                };
            }
        }
        Ok(Self {
            item_id: item.item_id,
            level: item.level,
            rarity: item.rarity,
            item_seed: item.item_seed,
            reroll_count: item.reroll_count,
            slots,
        })
    }

    fn grace_seed(&self, grace_slot: usize) -> u32 {
        let stride = (self.item_seed >> 16)
            .wrapping_mul(u32::from(self.rarity))
            .wrapping_add(1);
        let mut s = self
            .item_seed
            .wrapping_add(stride.wrapping_mul(u32::from(self.reroll_count)))
            .wrapping_add(700 * grace_slot as u32);
        for slot in &self.slots {
            s = s.wrapping_add(slot.effect_id.wrapping_mul(u32::from(slot.roll.min(100))));
        }
        s
    }

    fn identify_grace_slot(&self) -> Result<usize, &'static str> {
        let mut found = None;
        for (i, slot) in self.slots.iter().enumerate() {
            if !slot.occupied {
                continue;
            }
            let by_id = GRACE_CATALOG
                .iter()
                .find(|g| u32::from(g.effect) == slot.effect_id);
            if by_id.is_none() && (slot.meta_b10 & GRACE_FLAG) == 0 {
                continue;
            }
            let Some(g) = by_id else {
                return Err("该装备恩宠词条未匹配到标准恩宠表");
            };
            if slot.group_key != g.group || (slot.meta_b10 & GRACE_FLAG) == 0 {
                return Err("恩宠槽位标记不一致");
            }
            if found.replace(i).is_some() {
                return Err("检测到多个恩宠槽位");
            }
        }
        found.ok_or("该装备不含可洗恩宠槽（固定套装或无恩宠装备）")
    }

    fn draw_grace_offer(&self, grace_slot: usize) -> Result<(GraceId, Option<GraceId>, bool), &'static str> {
        let slot = &self.slots[grace_slot];
        let current = *GRACE_CATALOG
            .iter()
            .find(|g| u32::from(g.effect) == slot.effect_id)
            .ok_or("未识别当前恩宠")?;
        let locked = (slot.meta_b9 & FIXED_FLAG) != 0
            || (slot.meta_b10 & (SET_FLAG | STAR_FLAG)) != 0;
        let choices = if locked { Vec::new() } else { grace_pool(current) };
        let seed = self.grace_seed(grace_slot);
        let high = LcgStream::new(seed).high_word();
        let candidate = if choices.is_empty() {
            None
        } else {
            let idx = (usize::from(high as u16) * choices.len()) / 65536;
            Some(choices[idx])
        };
        Ok((current, candidate, locked))
    }

    fn apply_grace(&mut self, grace_slot: usize, next: GraceId) {
        let s = &mut self.slots[grace_slot];
        s.group_key = next.group;
        s.effect_id = u32::from(next.effect);
        s.roll = 99;
    }

    fn apply_ordinary(&mut self, slot: usize, opt: &OrdinaryMenuOption) {
        let s = &mut self.slots[slot];
        s.group_key = opt.group_key;
        s.effect_id = u32::from(opt.effect_id);
        s.raw_value = opt.raw_value;
        s.roll = opt.roll;
        s.meta_b9 = (s.meta_b9 & 0xC0) | (opt.category & 0x3F);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OrdinaryMenuOption {
    pub effect_id: u16,
    pub group_key: u16,
    pub raw_value: i32,
    pub roll: u8,
    pub category: u8,
    pub requires_manual: bool,
}

/// Precomputed Blacksmith ordinary tempering menu for one equipment item.
pub struct BlacksmithMenu<'a> {
    rules: &'a TemperRules,
    fixed_mask_lo: u32,
    fixed_mask_hi: u32,
    caps: [u16; CATEGORY_CAPACITY_SLOTS],
    fixed_effect_ids: HashSet<u16>,
    choices: Vec<OrdinaryMenuOption>,
}

impl<'a> BlacksmithMenu<'a> {
    pub fn prepare(rules: &'a TemperRules, state: &EquipSimState) -> Result<Self, String> {
        let item_rule = rules
            .item(state.item_id)
            .filter(|r| r.is_blacksmith_gear())
            .ok_or_else(|| "无法识别该装备类型".to_string())?;
        let cap_col = item_rule
            .cap_column()
            .ok_or_else(|| "该装备分类不支持锻造铺加工".to_string())?;
        let col = item_rule.weight_col;
        if col >= 64 {
            return Err("该装备词条权重列越界".to_string());
        }
        let roll = rules
            .rarity_rolls
            .get(usize::from(state.rarity))
            .map(|r| r.roll_hi.saturating_sub(1).min(100) as u8)
            .unwrap_or(99);
        let caps = rules.category_caps(state.rarity, cap_col);
        let (fixed_mask_lo, fixed_mask_hi) = if item_rule.set_effect == 0 {
            (0, 0)
        } else {
            rules
                .effect(item_rule.set_effect)
                .and_then(|e| rules.group(e.group_key))
                .map(|g| (g.conflict_lo, g.conflict_hi))
                .unwrap_or((0, 0))
        };

        let mut fixed_effect_ids = HashSet::new();
        for &inn in &item_rule.innates {
            if inn != 0 {
                fixed_effect_ids.insert(inn);
            }
        }
        for gr in &GRACE_CATALOG {
            fixed_effect_ids.insert(gr.effect);
        }

        let secondary = item_rule.is_accessory();
        let mut best_by_group: HashMap<u16, usize> = HashMap::new();
        let mut choices: Vec<OrdinaryMenuOption> = Vec::new();
        for eff in &rules.effects {
            if (eff.flags & 0x40) == 0
                || (eff.flags & 0x12) != 0
                || eff.is_star_row()
                || eff.weight_for_col(col) == 0
                || !item_flags_allow(eff.flags, item_rule.item_flags)
            {
                continue;
            }
            let Some(group) = rules.group(eff.group_key) else {
                continue;
            };
            if group.group_key == 0
                || group.smith_disabled
                || (group.conflict_lo & fixed_mask_lo) != 0
                || (group.conflict_hi & fixed_mask_hi) != 0
            {
                continue;
            }
            let val = rules.compute_effect_value(eff, roll, state.level, state.rarity, secondary);
            let opt = OrdinaryMenuOption {
                effect_id: eff.effect_id,
                group_key: group.group_key,
                raw_value: val,
                roll,
                category: (group.category & 63) as u8,
                requires_manual: group.manual_cost != 0,
            };
            if let Some(&idx) = best_by_group.get(&group.group_key) {
                if (val as u32) > (choices[idx].raw_value as u32) {
                    choices[idx] = opt;
                }
            } else {
                best_by_group.insert(group.group_key, choices.len());
                choices.push(opt);
            }
        }

        Ok(Self {
            rules,
            fixed_mask_lo,
            fixed_mask_hi,
            caps,
            fixed_effect_ids,
            choices,
        })
    }

    pub fn is_slot_editable(&self, state: &EquipSimState, slot: usize) -> bool {
        if slot >= 7 {
            return false;
        }
        let s = &state.slots[slot];
        if !s.is_editable_ordinary() {
            return false;
        }
        let Ok(eid) = u16::try_from(s.effect_id) else {
            return false;
        };
        if self.fixed_effect_ids.contains(&eid) || self.rules.is_any_fixed_set_effect(eid) {
            return false;
        }
        if self
            .rules
            .effect(eid)
            .is_some_and(|e| (e.flags & 0x02) != 0)
        {
            return false;
        }
        true
    }

    pub fn options_for_slot(&self, state: &EquipSimState, slot: usize) -> Vec<OrdinaryMenuOption> {
        if !self.is_slot_editable(state, slot) {
            return Vec::new();
        }
        let mut mask_lo = self.fixed_mask_lo;
        let mut mask_hi = self.fixed_mask_hi;
        let mut taken_groups = HashSet::new();
        let mut remaining_caps = self.caps;
        for (i, s) in state.slots.iter().enumerate() {
            if !s.occupied || s.group_key == 0 {
                continue;
            }
            taken_groups.insert(s.group_key);
            if i == slot {
                continue;
            }
            if let Some(g) = self.rules.group(s.group_key) {
                mask_lo |= g.conflict_lo;
                mask_hi |= g.conflict_hi;
                if let Some(cap) = remaining_caps.get_mut(usize::from(g.category)) {
                    *cap = cap.saturating_sub(1);
                }
            }
        }
        self.choices
            .iter()
            .copied()
            .filter(|c| {
                if taken_groups.contains(&c.group_key) {
                    return false;
                }
                let Some(g) = self.rules.group(c.group_key) else {
                    return false;
                };
                (g.conflict_lo & mask_lo) == 0
                    && (g.conflict_hi & mask_hi) == 0
                    && remaining_caps.get(usize::from(g.category)) != Some(&0)
            })
            .collect()
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct OrdinaryTemperOptionView {
    pub effect_id: u16,
    pub group_key: u16,
    pub name: String,
    pub formatted_value: String,
    pub requires_manual: bool,
    pub manual_unlocked: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct EquipSlotInspect {
    pub slot: u8,
    pub group_key: u16,
    pub effect_id: u16,
    pub name: String,
    pub formatted_value: String,
    pub role: String, // "ordinary" | "grace" | "set" | "fixed" | "star" | "locked"
    pub editable_ordinary: bool,
    pub temper_options: Vec<OrdinaryTemperOptionView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraceOptionView {
    pub effect_id: u16,
    pub group_key: u16,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraceSequenceInfo {
    pub grace_slot: u8,
    pub current: GraceOptionView,
    pub next_offer: Option<GraceOptionView>,
    pub status: String, // "preview" | "locked" | "restricted" | "unsupported"
    pub reason: Option<String>,
    pub direct_sequence: Vec<GraceOptionView>,
    pub cycle_start: Option<usize>,
    pub targets: Vec<GraceOptionView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct EquipmentInspectPayload {
    pub game_build: String,
    pub supported: bool,
    pub unsupported_reason: Option<String>,
    pub item_id: u16,
    pub item_seed: u32,
    pub reroll_count: u16,
    pub rarity: u8,
    pub difficulty: u8,
    pub slots: Vec<EquipSlotInspect>,
    pub grace_info: Option<GraceSequenceInfo>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EquipmentGracePlanRequest {
    pub target_grace_effect_id: u16,
    /// Zero-based ordinary slot indices allowed to be replaced to shift the seed.
    #[serde(default)]
    pub allowed_ordinary_slots: Vec<u8>,
    #[serde(default)]
    pub include_manual_options: bool,
    #[serde(default = "default_grace_max_steps")]
    pub max_steps: usize,
}

fn default_grace_max_steps() -> usize {
    33
}

#[derive(Debug, Clone, Serialize)]
pub struct EquipmentGraceMove {
    pub step: usize,
    pub action_kind: String, // "grace" | "ordinary"
    pub slot: u8,
    pub effect_id: u16,
    pub effect_name: String,
    pub formatted_value: String,
    pub current_grace_name: String,
    pub next_grace_offer: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct EquipmentGracePlanResponse {
    pub status: String, // "found" | "already_satisfied" | "unreachable" | "step_limit" | "state_limit" | "cancelled" | "unsupported"
    pub message: String,
    pub moves: Vec<EquipmentGraceMove>,
    pub expanded_states: usize,
}

fn grace_view(gr: GraceId, catalog: &GameCatalog) -> GraceOptionView {
    let name = catalog
        .effect_templates
        .get(&gr.group)
        .map(|t| t.name.clone())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| format!("恩宠 (0x{:04X})", gr.effect));
    GraceOptionView {
        effect_id: gr.effect,
        group_key: gr.group,
        name,
    }
}

fn format_ordinary_option(
    opt: OrdinaryMenuOption,
    manuals: &HashSet<u16>,
    catalog: &GameCatalog,
) -> OrdinaryTemperOptionView {
    let (name, formatted_value) = catalog
        .effect_templates
        .get(&opt.group_key)
        .map(|t| (t.name.clone(), t.format_value(opt.raw_value.max(0) as u32)))
        .unwrap_or_else(|| (format!("词条 (0x{:04X})", opt.group_key), String::new()));
    OrdinaryTemperOptionView {
        effect_id: opt.effect_id,
        group_key: opt.group_key,
        name,
        formatted_value,
        requires_manual: opt.requires_manual,
        manual_unlocked: !opt.requires_manual || manuals.contains(&opt.group_key),
    }
}

pub fn inspect_equipment(
    rules: &TemperRules,
    item: &InventoryItem,
    ctx: &TemperContext,
    catalog: &GameCatalog,
) -> EquipmentInspectPayload {
    let state = match EquipSimState::from_inventory_item(item, rules) {
        Ok(s) => s,
        Err(reason) => {
            return EquipmentInspectPayload {
                game_build: rules.game_build.clone(),
                supported: false,
                unsupported_reason: Some(reason),
                item_id: item.item_id,
                item_seed: item.item_seed,
                reroll_count: item.reroll_count,
                rarity: item.rarity,
                difficulty: ctx.difficulty,
                slots: Vec::new(),
                grace_info: None,
            };
        }
    };
    let item_rule = rules.item(state.item_id).unwrap();
    let menu = BlacksmithMenu::prepare(rules, &state).ok();
    let manuals: HashSet<u16> = ctx.smith_manuals.iter().copied().collect();

    let mut slots = Vec::new();
    for (i, s) in state.slots.iter().enumerate() {
        if !s.occupied {
            continue;
        }
        let editable_ordinary = menu.as_ref().is_some_and(|m| m.is_slot_editable(&state, i));
        let role = if (s.meta_b10 & GRACE_FLAG) != 0 {
            "grace"
        } else if (s.meta_b10 & SET_FLAG) != 0 {
            "set"
        } else if (s.meta_b9 & FIXED_FLAG) != 0 {
            "fixed"
        } else if (s.meta_b10 & STAR_FLAG) != 0 {
            "star"
        } else if editable_ordinary {
            "ordinary"
        } else {
            "locked"
        }
        .to_string();
        let mut temper_options = if editable_ordinary {
            menu.as_ref()
                .map(|m| {
                    m.options_for_slot(&state, i)
                        .into_iter()
                        .map(|o| format_ordinary_option(o, &manuals, catalog))
                        .filter(|o| !o.name.is_empty() && o.name != "备用")
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        temper_options.sort_by(|a, b| {
            a.requires_manual
                .cmp(&b.requires_manual)
                .then_with(|| a.name.cmp(&b.name))
        });

        let (name, formatted_value) = catalog
            .effect_templates
            .get(&s.group_key)
            .map(|t| (t.name.clone(), t.format_value(s.raw_value.max(0) as u32)))
            .unwrap_or_else(|| (format!("词条 (0x{:04X})", s.group_key), String::new()));

        slots.push(EquipSlotInspect {
            slot: i as u8,
            group_key: s.group_key,
            effect_id: s.effect_id as u16,
            name,
            formatted_value,
            role,
            editable_ordinary,
            temper_options,
        });
    }

    // Build Grace Seeker preview if item has a Grace slot and is non-accessory R4/R5
    let grace_info = match state.identify_grace_slot() {
        Ok(grace_slot) => {
            let targets: Vec<GraceOptionView> = GRACE_CATALOG[..BLACKSMITH_GRACE_POOL_LEN]
                .iter()
                .map(|&gr| grace_view(gr, catalog))
                .collect();
            if item_rule.is_accessory() {
                let cur = GRACE_CATALOG
                    .iter()
                    .find(|g| u32::from(g.effect) == state.slots[grace_slot].effect_id)
                    .copied()
                    .unwrap_or(GRACE_CATALOG[0]);
                Some(GraceSequenceInfo {
                    grace_slot: grace_slot as u8,
                    current: grace_view(cur, catalog),
                    next_offer: None,
                    status: "unsupported".to_string(),
                    reason: Some("饰品使用独立机制，不支持锻造铺洗恩宠（仅支持上方普通词条加工查询）。".to_string()),
                    direct_sequence: Vec::new(),
                    cycle_start: None,
                    targets,
                })
            } else if !matches!(state.rarity, 4 | 5) {
                let cur = GRACE_CATALOG
                    .iter()
                    .find(|g| u32::from(g.effect) == state.slots[grace_slot].effect_id)
                    .copied()
                    .unwrap_or(GRACE_CATALOG[0]);
                Some(GraceSequenceInfo {
                    grace_slot: grace_slot as u8,
                    current: grace_view(cur, catalog),
                    next_offer: None,
                    status: "unsupported".to_string(),
                    reason: Some("仅神器（绿装）与神宝（橙装）支持锻造铺洗恩宠。".to_string()),
                    direct_sequence: Vec::new(),
                    cycle_start: None,
                    targets,
                })
            } else {
                let mut sim = state.clone();
                let mut seen: HashMap<EquipSimState, usize> = HashMap::new();
                let mut seq: Vec<GraceOptionView> = Vec::new();
                let mut first_offer: Option<GraceOptionView> = None;
                let mut status = "preview".to_string();
                let mut reason = None;
                let mut cycle_start = None;

                for _ in 0..=BLACKSMITH_GRACE_POOL_LEN {
                    if let Some(&start) = seen.get(&sim) {
                        cycle_start = Some(start);
                        break;
                    }
                    seen.insert(sim.clone(), seq.len());
                    match sim.draw_grace_offer(grace_slot) {
                        Ok((cur, cand, locked)) => {
                            if seq.is_empty() {
                                first_offer = cand.map(|c| grace_view(c, catalog));
                            }
                            seq.push(grace_view(cur, catalog));
                            let Some(next) = cand else {
                                if locked {
                                    status = "locked".to_string();
                                    reason = Some("该装备恩宠槽为锁定/固定状态，无法加工替换。".to_string());
                                } else {
                                    status = "restricted".to_string();
                                    reason = Some("该恩宠属于受限恩宠（牛头天王/爱宕权现/藏王权现/地藏菩萨），不在锻造铺洗练池中。".to_string());
                                }
                                break;
                            };
                            sim.apply_grace(grace_slot, next);
                        }
                        Err(e) => {
                            status = "unsupported".to_string();
                            reason = Some(e.to_string());
                            break;
                        }
                    }
                }
                let current = seq.first().cloned().unwrap_or_else(|| grace_view(GRACE_CATALOG[0], catalog));
                Some(GraceSequenceInfo {
                    grace_slot: grace_slot as u8,
                    current,
                    next_offer: first_offer,
                    status,
                    reason,
                    direct_sequence: seq,
                    cycle_start,
                    targets,
                })
            }
        }
        Err(_) => None,
    };

    EquipmentInspectPayload {
        game_build: rules.game_build.clone(),
        supported: true,
        unsupported_reason: None,
        item_id: state.item_id,
        item_seed: state.item_seed,
        reroll_count: state.reroll_count,
        rarity: state.rarity,
        difficulty: ctx.difficulty,
        slots,
        grace_info,
    }
}

#[derive(Clone, Copy)]
enum GraceAction {
    Grace(GraceId),
    Ordinary { slot: usize, opt: OrdinaryMenuOption },
}

struct GraceNode {
    state: EquipSimState,
    parent: Option<(usize, GraceAction)>,
    offer: GraceId,
}

fn build_grace_moves(
    nodes: &[GraceNode],
    mut id: usize,
    grace_slot: usize,
    target: GraceId,
    catalog: &GameCatalog,
) -> Result<Vec<EquipmentGraceMove>, String> {
    let mut last = nodes[id].state.clone();
    last.apply_grace(grace_slot, target);
    let next_after_target = last
        .draw_grace_offer(grace_slot)
        .ok()
        .and_then(|(_, cand, _)| cand)
        .map(|g| grace_view(g, catalog).name);

    let mut raw_moves: Vec<(GraceAction, GraceId, Option<GraceId>)> = vec![(
        GraceAction::Grace(target),
        target,
        None,
    )];
    while let Some((parent, action)) = nodes[id].parent {
        let cur = nodes[id]
            .state
            .draw_grace_offer(grace_slot)
            .map_err(|e| e.to_string())?
            .0;
        raw_moves.push((action, cur, Some(nodes[id].offer)));
        id = parent;
    }
    raw_moves.reverse();

    let total = raw_moves.len();
    let mut out = Vec::with_capacity(total);
    for (idx, (action, cur_grace, next_opt)) in raw_moves.into_iter().enumerate() {
        let next_name = if idx + 1 == total {
            next_after_target.clone()
        } else {
            next_opt.map(|g| grace_view(g, catalog).name)
        };
        let (action_kind, slot, effect_id, effect_name, formatted_value) = match action {
            GraceAction::Grace(gr) => {
                let v = grace_view(gr, catalog);
                ("grace".to_string(), grace_slot as u8, gr.effect, v.name, String::new())
            }
            GraceAction::Ordinary { slot, opt } => {
                let (name, val) = catalog
                    .effect_templates
                    .get(&opt.group_key)
                    .map(|t| (t.name.clone(), t.format_value(opt.raw_value.max(0) as u32)))
                    .unwrap_or_else(|| (format!("词条 (0x{:04X})", opt.group_key), String::new()));
                ("ordinary".to_string(), slot as u8, opt.effect_id, name, val)
            }
        };
        out.push(EquipmentGraceMove {
            step: idx + 1,
            action_kind,
            slot,
            effect_id,
            effect_name,
            formatted_value,
            current_grace_name: grace_view(cur_grace, catalog).name,
            next_grace_offer: next_name,
        });
    }
    Ok(out)
}

pub fn plan_equipment_grace_route(
    rules: &TemperRules,
    item: &InventoryItem,
    ctx: &TemperContext,
    request: &EquipmentGracePlanRequest,
    catalog: &GameCatalog,
    cancel: &AtomicBool,
) -> Result<EquipmentGracePlanResponse, String> {
    if cancel.load(Ordering::Relaxed) {
        return Ok(EquipmentGracePlanResponse {
            status: "cancelled".to_string(),
            message: "已取消计算。".to_string(),
            moves: Vec::new(),
            expanded_states: 0,
        });
    }
    let initial = EquipSimState::from_inventory_item(item, rules)?;
    let item_rule = rules.item(initial.item_id).unwrap();
    if item_rule.is_accessory() || !matches!(initial.rarity, 4 | 5) {
        return Ok(EquipmentGracePlanResponse {
            status: "unsupported".to_string(),
            message: "仅神器（绿装）/ 神宝（橙装）武器与防具支持恩宠洗练规划。".to_string(),
            moves: Vec::new(),
            expanded_states: 0,
        });
    }
    let grace_slot = match initial.identify_grace_slot() {
        Ok(s) => s,
        Err(msg) => {
            return Ok(EquipmentGracePlanResponse {
                status: "unsupported".to_string(),
                message: msg.to_string(),
                moves: Vec::new(),
                expanded_states: 0,
            });
        }
    };
    let Some(&target) = GRACE_CATALOG[..BLACKSMITH_GRACE_POOL_LEN]
        .iter()
        .find(|g| g.effect == request.target_grace_effect_id)
    else {
        return Err("目标恩宠不在可洗练的 32 种恩宠池中".to_string());
    };

    let (start_cur, start_offer, locked) = initial
        .draw_grace_offer(grace_slot)
        .map_err(|e| e.to_string())?;
    if start_cur == target {
        return Ok(EquipmentGracePlanResponse {
            status: "already_satisfied".to_string(),
            message: format!("该装备当前已是「{}」，无需洗练。", grace_view(target, catalog).name),
            moves: Vec::new(),
            expanded_states: 1,
        });
    }
    let Some(first_offer) = start_offer else {
        return Ok(EquipmentGracePlanResponse {
            status: "unsupported".to_string(),
            message: if locked {
                "该装备恩宠槽为锁定/固定状态，无法洗练。".to_string()
            } else {
                "当前恩宠为受限恩宠，无法通过锻造铺洗出其他恩宠。".to_string()
            },
            moves: Vec::new(),
            expanded_states: 1,
        });
    };

    let mut nodes = vec![GraceNode {
        state: initial.clone(),
        parent: None,
        offer: first_offer,
    }];
    if first_offer == target {
        let moves = build_grace_moves(&nodes, 0, grace_slot, target, catalog)?;
        return Ok(EquipmentGracePlanResponse {
            status: "found".to_string(),
            message: format!(
                "1 步直达！直接在锻造铺接受当前候选恩宠「{}」即可。",
                grace_view(target, catalog).name
            ),
            moves,
            expanded_states: 1,
        });
    }

    let menu = BlacksmithMenu::prepare(rules, &initial)?;
    let allowed_slots: Vec<usize> = request
        .allowed_ordinary_slots
        .iter()
        .map(|&s| usize::from(s))
        .filter(|&s| s != grace_slot && menu.is_slot_editable(&initial, s))
        .collect();
    let manuals: HashSet<u16> = ctx.smith_manuals.iter().copied().collect();

    let max_steps = request.max_steps.clamp(1, 33);
    const MAX_STATES: usize = 120_000;

    let mut seen: HashSet<EquipSimState> = HashSet::from([initial]);
    let mut layer = 0..1usize;

    for _ in 1..max_steps {
        let begin = nodes.len();
        for id in layer {
            if cancel.load(Ordering::Relaxed) {
                return Ok(EquipmentGracePlanResponse {
                    status: "cancelled".to_string(),
                    message: "已取消计算。".to_string(),
                    moves: Vec::new(),
                    expanded_states: nodes.len(),
                });
            }
            let record = nodes[id].state.clone();
            let offer = nodes[id].offer;

            let mut try_visit = |action: GraceAction| -> Result<Option<Vec<EquipmentGraceMove>>, String> {
                let mut next = record.clone();
                match action {
                    GraceAction::Grace(gr) => next.apply_grace(grace_slot, gr),
                    GraceAction::Ordinary { slot, opt } => next.apply_ordinary(slot, &opt),
                }
                if !seen.insert(next.clone()) {
                    return Ok(None);
                }
                if nodes.len() >= MAX_STATES {
                    return Err("STATE_LIMIT".to_string());
                }
                let (_, next_offer_opt, _) = next
                    .draw_grace_offer(grace_slot)
                    .map_err(|e| e.to_string())?;
                let Some(next_offer) = next_offer_opt else {
                    return Ok(None);
                };
                let next_id = nodes.len();
                nodes.push(GraceNode {
                    state: next,
                    parent: Some((id, action)),
                    offer: next_offer,
                });
                if next_offer == target {
                    return build_grace_moves(&nodes, next_id, grace_slot, target, catalog).map(Some);
                }
                Ok(None)
            };

            match try_visit(GraceAction::Grace(offer)) {
                Ok(Some(moves)) => {
                    let ord_cnt = moves.iter().filter(|m| m.action_kind == "ordinary").count();
                    let gr_cnt = moves.len() - ord_cnt;
                    return Ok(EquipmentGracePlanResponse {
                        status: "found".to_string(),
                        message: format!(
                            "找到最短路径：共 {} 步（洗恩宠 {} 次{}）。",
                            moves.len(),
                            gr_cnt,
                            if ord_cnt > 0 {
                                format!(" + 改普通词条 {} 次", ord_cnt)
                            } else {
                                String::new()
                            }
                        ),
                        moves,
                        expanded_states: nodes.len(),
                    });
                }
                Ok(None) => {}
                Err(e) if e == "STATE_LIMIT" => {
                    return Ok(EquipmentGracePlanResponse {
                        status: "state_limit".to_string(),
                        message: "搜索状态数已达上限仍未找到路径，建议减少允许改动的普通槽位数量（通常开放 1 个普通槽即可跳出循环）。".to_string(),
                        moves: Vec::new(),
                        expanded_states: nodes.len(),
                    });
                }
                Err(e) => return Err(e),
            }

            for &slot in &allowed_slots {
                for opt in menu.options_for_slot(&record, slot) {
                    if opt.requires_manual
                        && !request.include_manual_options
                        && !manuals.contains(&opt.group_key)
                    {
                        continue;
                    }
                    match try_visit(GraceAction::Ordinary { slot, opt }) {
                        Ok(Some(moves)) => {
                            let ord_cnt = moves.iter().filter(|m| m.action_kind == "ordinary").count();
                            let gr_cnt = moves.len() - ord_cnt;
                            return Ok(EquipmentGracePlanResponse {
                                status: "found".to_string(),
                                message: format!(
                                    "找到最短路径：共 {} 步（洗恩宠 {} 次 + 改普通词条 {} 次）。",
                                    moves.len(),
                                    gr_cnt,
                                    ord_cnt
                                ),
                                moves,
                                expanded_states: nodes.len(),
                            });
                        }
                        Ok(None) => {}
                        Err(e) if e == "STATE_LIMIT" => {
                            return Ok(EquipmentGracePlanResponse {
                                status: "state_limit".to_string(),
                                message: "搜索状态数已达上限仍未找到路径，建议只开放 1 个可改动普通槽位重试。".to_string(),
                                moves: Vec::new(),
                                expanded_states: nodes.len(),
                            });
                        }
                        Err(e) => return Err(e),
                    }
                }
            }
        }
        if begin == nodes.len() {
            return Ok(EquipmentGracePlanResponse {
                status: "unreachable".to_string(),
                message: if allowed_slots.is_empty() {
                    "仅直洗恩宠会进入循环，无法到达目标恩宠。请至少勾选 1 个允许改动的普通词条槽来改变种子！".to_string()
                } else {
                    "在当前允许改动的槽位范围内已穷尽所有可达状态，无法到达目标恩宠，可尝试多开放 1 个普通槽位。".to_string()
                },
                moves: Vec::new(),
                expanded_states: nodes.len(),
            });
        }
        layer = begin..nodes.len();
    }

    Ok(EquipmentGracePlanResponse {
        status: "step_limit".to_string(),
        message: format!("在 {} 步上限内未找到到达目标恩宠的路径。", max_steps),
        moves: Vec::new(),
        expanded_states: nodes.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lfmb::GameCatalog;
    use crate::temper_rules::TemperRules;

    /// Verified live PC v3.0.2.0 regression case (`robe_before_and_after` from blacksmith-traces.md):
    /// 摆渡者装束 上衣, seed 0x59830001, grace slot 5, R5:
    /// 1) Initial Grace 0x47EC (福禄寿/大绵津见) -> offers 0xBABD (月读)
    /// 2) Replace slot 4 with 0xBA2C (坚忍度 roll 99) -> offers 0xAE01 (思兼神)
    /// 3) Accept 0xAE01 (roll 99) -> offers 0x7ECE (摩利支天)
    #[test]
    fn live_v3020_robe_grace_draw_parity() {
        let mut st = EquipSimState {
            item_id: 0,
            level: 185,
            rarity: 5,
            item_seed: 0x5983_0001,
            reroll_count: 0,
            slots: [EquipSlotSim::default(); 7],
        };
        let initial: [(u32, u8); 6] = [
            (0x1DEF, 100),
            (0x9F5C, 95),
            (0x72FB, 95),
            (0x0ADC, 93),
            (0x2C4E, 91),
            (0x47EC, 99),
        ];
        for (i, (eid, roll)) in initial.into_iter().enumerate() {
            st.slots[i] = EquipSlotSim {
                occupied: true,
                group_key: if i == 5 { 0x752B } else { 1 },
                effect_id: eid,
                raw_value: 0,
                roll,
                meta_b9: 0,
                meta_b10: if i == 5 { GRACE_FLAG } else { 0 },
            };
        }

        // Step 1: initial offer is 月读 (0xBABD)
        let (_, cand1, _) = st.draw_grace_offer(5).unwrap();
        assert_eq!(cand1.map(|c| c.effect), Some(0xBABD));

        // Step 2: replace slot 4 with 0xBA2C (roll 99) -> offer is 思兼神 (0xAE01)
        st.slots[4].effect_id = 0xBA2C;
        st.slots[4].roll = 99;
        let (_, cand2, _) = st.draw_grace_offer(5).unwrap();
        assert_eq!(cand2.map(|c| c.effect), Some(0xAE01));

        // Step 3: accept 思兼神 (0xAE01) -> offer is 摩利支天 (0x7ECE)
        st.apply_grace(5, OMOIKANE);
        let (_, cand3, _) = st.draw_grace_offer(5).unwrap();
        assert_eq!(cand3.map(|c| c.effect), Some(0x7ECE));
    }

    #[test]
    fn embedded_temper_rules_load_and_catalog_covers_all_graces() {
        let rules = TemperRules::load_embedded_default().expect("load embedded temper rules");
        let catalog = GameCatalog::load_embedded_default().expect("load embedded catalog");
        assert!(rules.items.len() > 1500);
        assert!(rules.effects.len() > 3500);
        for gr in &GRACE_CATALOG[..BLACKSMITH_GRACE_POOL_LEN] {
            let eff = rules.effect(gr.effect).expect("grace effect in rules");
            assert_eq!(eff.group_key, gr.group);
            let tpl = catalog
                .effect_templates
                .get(&gr.group)
                .expect("grace name in catalog");
            assert!(!tpl.name.is_empty());
        }
    }
}
