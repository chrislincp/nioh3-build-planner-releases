//! Single-stat Extreme Build Planner (`单属性极限配装`):
//! computes both the in-game-realizable theoretical ceiling (sets + gear innate/star/temper
//! max rolls + scroll + 2 Yang Seat soul cores) and the player's best achievable build
//! from current inventory (both with Blacksmith tempering / Grace reroll and instant as-is).
//!
//! Licensed under GPL-3.0. All roll valuations reuse `TemperRules` & `ScrollRules`.

use crate::lfmb::{GameCatalog, ItemDef, ItemKind, SetBonusDef, StyleKind};
use crate::parser::{InventoryItem, ItemLocation, SaveSnapshot};
use crate::scroll_sim::ScrollRules;
use crate::temper_rules::{TemperItemRule, TemperRules};
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Read;
use std::sync::OnceLock;

#[path = "stat_cap_scroll.rs"]
mod scroll_plan;

#[path = "stat_cap_multi.rs"]
mod multi;

#[path = "effect_sources.rs"]
pub mod effect_sources;

const EXTERNAL_BONUSES_GZ: &[u8] = include_bytes!("../data/external_bonuses.json.gz");

#[derive(Debug, Clone, Deserialize)]
struct HardStatCapDef {
    prefix: u16,
    #[allow(dead_code)]
    name: String,
    cap_raw: i32,
    #[allow(dead_code)]
    fmt: String,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct GuardianSpiritEffectDef {
    pub prefix: u16,
    pub name: String,
    pub fmt: String,
    pub base_raw: i32,
    pub max_raw: i32,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct GuardianSpiritDef {
    #[allow(dead_code)]
    pub id: u32,
    #[serde(default)]
    pub save_id: u32,
    pub name: String,
    pub style: String, // "samurai" | "ninja" | "both"
    #[serde(default = "default_gs_max_level")]
    pub max_level: u32,
    pub effects: Vec<GuardianSpiritEffectDef>,
}

fn default_gs_max_level() -> u32 {
    50
}

pub(crate) fn guardian_spirit_by_save_id(save_id: u32) -> Option<&'static GuardianSpiritDef> {
    if save_id == 0 {
        return None;
    }
    external_catalog()
        .guardian_spirits
        .iter()
        .find(|g| g.save_id == save_id)
}

pub(crate) fn scale_gs_effect_raw(base_raw: i32, max_raw: i32, level: u32, max_level: u32) -> i32 {
    if max_raw <= base_raw || max_level <= 1 {
        return base_raw;
    }
    let clamped = level.clamp(1, max_level);
    let num = (max_raw - base_raw) as i64 * (clamped - 1) as i64;
    let den = (max_level - 1) as i64;
    base_raw + ((num + den / 2) / den) as i32
}

pub(crate) fn format_external_value(fmt_kind: &str, raw: i32) -> String {
    match fmt_kind {
        "percent_neg" => format!("-{:.1}%", raw as f64 / 10.0),
        "percent_pos" => format!("+{:.1}%", raw as f64 / 10.0),
        _ => format!("+{}", raw),
    }
}

pub(crate) fn guardian_spirit_style_kind(style: &str) -> StyleKind {
    match style {
        "samurai" => StyleKind::Samurai,
        "ninja" => StyleKind::Ninja,
        _ => StyleKind::Shared,
    }
}

#[derive(Debug, Clone, Deserialize)]
struct ClanEffectDef {
    prefix: u16,
    #[allow(dead_code)]
    name: String,
    #[allow(dead_code)]
    fmt: String,
    base_raw: i32,
    #[allow(dead_code)]
    step_bonus: f32,
}

#[derive(Debug, Clone, Deserialize)]
struct ClanDef {
    #[allow(dead_code)]
    id: u32,
    name: String,
    effects: Vec<ClanEffectDef>,
}

#[derive(Debug, Clone, Deserialize)]
struct TitleBonusDef {
    #[allow(dead_code)]
    row: u32,
    prefix: u16,
    name: String,
    #[allow(dead_code)]
    fmt: String,
    style: String, // "samurai" | "ninja" | "both"
    max_raw: i32,
    tier_count: u32,
}

#[derive(Debug, Clone, Deserialize)]
struct PassiveSkillDef {
    #[allow(dead_code)]
    id: u32,
    name: String,
    style: String, // "samurai" | "ninja" | "both"
    cost: u32,
    prefix: u16,
    #[allow(dead_code)]
    effect_name: String,
    #[allow(dead_code)]
    fmt: String,
    value_raw: i32,
    has_downside: bool,
    downside_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnhancedMartialArtDef {
    pub id: u32,
    pub name: String,
    pub weapon_category: String,
    pub weapon_label: String,
    pub style: String, // "samurai" | "ninja"
    pub bias: String,  // "damage" | "ki_damage"
    pub desc: String,
}

#[derive(Debug, Clone, Deserialize)]
struct ExternalBonusCatalog {
    stat_caps: Vec<HardStatCapDef>,
    guardian_spirits: Vec<GuardianSpiritDef>,
    clans: Vec<ClanDef>,
    title_bonuses: Vec<TitleBonusDef>,
    passive_skills: Vec<PassiveSkillDef>,
    #[serde(default)]
    martial_arts: HashMap<String, String>,
    #[serde(default)]
    enhanced_martial_arts: Vec<EnhancedMartialArtDef>,
}

pub fn list_enhanced_martial_arts() -> Vec<EnhancedMartialArtDef> {
    external_catalog().enhanced_martial_arts.clone()
}

pub(crate) fn martial_art_name(id: u16) -> Option<&'static str> {
    if id == 0 {
        return None;
    }
    external_catalog()
        .martial_arts
        .get(&id.to_string())
        .map(String::as_str)
}

fn external_catalog() -> &'static ExternalBonusCatalog {
    static CELL: OnceLock<ExternalBonusCatalog> = OnceLock::new();
    CELL.get_or_init(|| {
        let mut dec = GzDecoder::new(EXTERNAL_BONUSES_GZ);
        let mut raw = String::new();
        dec.read_to_string(&mut raw)
            .expect("decompress external_bonuses.json.gz");
        serde_json::from_str(&raw).expect("parse external_bonuses.json.gz")
    })
}

fn external_style_matches(ext_style: &str, style: StyleKind) -> bool {
    match (ext_style, style) {
        ("both", _) => true,
        ("samurai", StyleKind::Samurai) => true,
        ("ninja", StyleKind::Ninja) => true,
        _ => false,
    }
}

const THEORETICAL_LEVEL: u16 = 200;
const THEORETICAL_RARITY: u8 = 5;
const RESTRICTED_GRACES: &[&str] = &[
    "牛头天王的恩宠",
    "爱宕权现的恩宠",
    "藏王权现的恩宠",
    "地藏菩萨的恩宠",
];

const FEATURED_STATS: &[&str] = &[
    "武技精力消耗降低",
    "精力恢复速度",
    "近距离攻击的精力消耗降低",
    "武技伤害",
    "近距离攻击伤害",
    "不消耗使役符",
    "不消耗使役符以外的阴阳术",
    "不消耗忍术",
    "幸运",
    "装备品掉落率",
    "属性攻击伤害降低",
    "防御时的属性攻击伤害降低",
    "冲刺精力消耗降低",
    "闪避动作精力消耗降低",
    "获得精华",
    "体力",
];

const NON_STACKING_PATTERNS: &[&str] = &["组合效果的所需装备数"];

const STYLE_SLOTS: [(&str, &str); 11] = [
    ("main_weapon", "主武器"),
    ("sub_weapon", "副武器"),
    ("ranged", "远程"),
    ("head", "头盔"),
    ("body", "胸甲"),
    ("arms", "护手"),
    ("legs", "腿甲"),
    ("feet", "护足"),
    ("accessory_1", "饰品 1"),
    ("accessory_2", "饰品 2"),
    ("scroll", "绘卷"),
];

const SUB_WEAPON_SLOT: usize = 1;
const RANGED_SLOT: usize = 2;
const HEAD_SLOT: usize = 3;
const LEGS_SLOT: usize = 6;
const FEET_SLOT: usize = 7;
const ACC1_SLOT: usize = 8;
const ACC2_SLOT: usize = 9;
const SCROLL_SLOT: usize = 10;

pub(super) const TOUGHNESS_PREFIX: u16 = 60609;
pub(super) const ULTIMATE_STAMINA_PREFIX: u16 = 17193;

const FIXED_FLAG: u8 = 0x80;
const SET_FLAG: u8 = 0x04;
const GRACE_FLAG: u8 = 0x08;
const STAR_FLAG: u8 = 0x10;
const SAMURAI_FLAG: u32 = 0x0800;
const NINJA_FLAG: u32 = 0x1000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatCapTargetOption {
    pub name: String,
    pub fmt: String,
    pub featured: bool,
    pub set_sources: usize,
    pub gear_sources: usize,
    pub soul_core_sources: usize,
    pub scroll_sources: usize,
    pub external_sources: usize,
    pub cap_formatted: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StatCapTargetSpec {
    pub effect_name: String,
    #[serde(default)]
    pub min_threshold_raw: Option<i32>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StatCapRequest {
    #[serde(default)]
    pub search_budget: usize,
    #[serde(default)]
    pub effect_name: String,
    #[serde(default)]
    pub targets: Vec<StatCapTargetSpec>,
    pub style: StyleKind,
    #[serde(default = "default_any")]
    pub agility: String, // "any" | "B" | "A" | "AA"
    #[serde(default)]
    pub power_skill: bool,
    #[serde(default)]
    pub clan_toughness: u32,
    #[serde(default = "default_any")]
    pub toughness: String, // "any" | "B" | "A" | "AA"
    #[serde(default = "default_true")]
    pub allow_toughness_temper: bool,
    #[serde(default)]
    pub min_rarity: u8, // 0 | 4 | 5
    #[serde(default = "default_all")]
    pub location: String, // "all" | "backpack"
    #[serde(default)]
    pub locked_only: bool,
    #[serde(default = "default_any")]
    pub stat_mode: String, // "any" | "fit_current"
    #[serde(default)]
    pub main_weapon_category: Option<String>,
    #[serde(default = "default_any")]
    pub main_weapon_enhanced_art_mode: String, // "any" | "has" | "none"
    #[serde(default)]
    pub main_weapon_enhanced_arts: Vec<String>,
    #[serde(default = "default_true")]
    pub allow_temper: bool,
    #[serde(default = "default_true")]
    pub allow_grace_temper: bool,
    #[serde(default)]
    pub attributes: [u32; 7],
    #[serde(default)]
    pub current_yang: Option<[Option<u32>; 2]>,
    #[serde(default)]
    pub pinned_slots: HashMap<String, u32>,
    #[serde(default)]
    pub pinned_scroll_key: Option<String>,
    /// Optional secondary stat to maximize after primary reaches `primary_threshold_raw`.
    #[serde(default)]
    pub secondary_effect_name: Option<String>,
    /// Optional primary threshold (raw units, e.g. 1000 = 100.0%) evaluated on grand_total (build + external).
    #[serde(default)]
    pub primary_threshold_raw: Option<i32>,
}

fn default_any() -> String {
    "any".to_string()
}
fn default_all() -> String {
    "all".to_string()
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
pub struct StatCapLimitInfo {
    pub cap_raw: i32,
    pub cap_formatted: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatCapExternalSource {
    pub category: String,
    pub category_label: String,
    pub name: String,
    pub value_raw: i32,
    pub value_formatted: String,
    pub detail: String,
    pub has_downside: bool,
    pub downside_note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guardian_spirit_save_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unlocked: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_level: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_level: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_value_formatted: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatCapExternalSummary {
    pub total_raw: i32,
    pub total_formatted: String,
    pub sources: Vec<StatCapExternalSource>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatCapCombatBuff {
    pub id: String,
    pub category: String, // "onmyo_ninjutsu" | "conditional" | "set_trigger"
    pub category_label: String,
    pub name: String,
    pub value_raw: i32,
    pub value_formatted: String,
    pub condition_note: String,
    pub from_current_build: bool,
    pub is_reference: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exclusive_group: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatCapSlotTargetValue {
    pub effect_name: String,
    pub current_raw: i32,
    pub current_formatted: String,
    pub final_raw: i32,
    pub final_formatted: String,
    pub source_tag: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatCapSetTargetBonus {
    pub effect_name: String,
    pub bonus_raw: i32,
    pub bonus_formatted: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatCapTargetTotal {
    pub effect_name: String,
    pub fmt: String,
    pub build_raw: i32,
    pub build_formatted: String,
    pub external_raw: i32,
    pub external_formatted: String,
    pub grand_total_raw: i32,
    pub grand_total_formatted: String,
    pub effective_total_raw: i32,
    pub effective_total_formatted: String,
    pub overflow_raw: i32,
    pub overflow_formatted: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub threshold_raw: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub threshold_met: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatCapResponseTarget {
    pub effect_name: String,
    pub fmt: String,
    pub target_prefixes: Vec<u16>,
    pub stat_cap: Option<StatCapLimitInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub threshold_raw: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub threshold_formatted: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatCapSlotContribution {
    pub slot_key: String,
    pub slot_label: String,
    pub item_uid: Option<u32>,
    pub item_id: Option<u16>,
    pub item_name: String,
    pub item_rarity: Option<u8>,
    pub item_level: Option<u16>,
    pub item_plus: Option<u16>,
    pub set_name: Option<String>,
    pub current_raw: i32,
    pub current_formatted: String,
    pub final_raw: i32,
    pub final_formatted: String,
    pub source_tag: String,
    pub action_hint: Option<String>,
    pub grace_from: Option<String>,
    pub grace_to: Option<String>,
    pub can_open_planner: Option<String>,
    pub scroll_stable_key: Option<String>,
    pub is_pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_final_raw: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_final_formatted: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_source_tag: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub target_contributions: Vec<StatCapSlotTargetValue>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatCapSetActivation {
    pub set_name: String,
    pub is_grace: bool,
    pub pieces: usize,
    pub effective_pieces: usize,
    pub bonus_raw: i32,
    pub bonus_formatted: String,
    pub tier_details: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_bonus_raw: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_bonus_formatted: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub target_bonuses: Vec<StatCapSetTargetBonus>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatCapBuildResult {
    pub truncated: bool,
    pub total_raw: i32,
    pub total_formatted: String,
    pub from_sets_raw: i32,
    pub from_sets_formatted: String,
    pub from_gear_raw: i32,
    pub from_gear_formatted: String,
    pub from_scroll_raw: i32,
    pub from_scroll_formatted: String,
    pub from_soul_cores_raw: i32,
    pub from_soul_cores_formatted: String,
    pub external_raw: i32,
    pub external_formatted: String,
    pub grand_total_raw: i32,
    pub grand_total_formatted: String,
    pub effective_total_raw: i32,
    pub effective_total_formatted: String,
    pub overflow_raw: i32,
    pub overflow_formatted: Option<String>,
    pub has_minus_one: bool,
    pub agility: Option<String>,
    pub weight_ratio: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub toughness: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub toughness_grade: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub toughness_potential: Option<u32>,
    pub toughness_planned: Option<u32>,
    pub scroll_toughness_target: Option<u32>,
    pub scroll_toughness_max: Option<u32>,
    pub replaces_scroll_toughness: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub toughness_potential_grade: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub toughness_met: Option<bool>,
    pub action_count: usize,
    pub active_sets: Vec<StatCapSetActivation>,
    pub slots: Vec<StatCapSlotContribution>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threshold_met: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_total_raw: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_total_formatted: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_external_raw: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_external_formatted: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_grand_total_raw: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_grand_total_formatted: Option<String>,
    #[serde(default)]
    pub target_totals: Vec<StatCapTargetTotal>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatCapGapItem {
    pub slot_label: String,
    pub detail: String,
    pub gap_raw: i32,
    pub gap_formatted: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatCapResponse {
    pub game_build: String,
    pub effect_name: String,
    pub fmt: String,
    pub target_prefixes: Vec<u16>,
    #[serde(default)]
    pub targets: Vec<StatCapResponseTarget>,
    pub stat_cap: Option<StatCapLimitInfo>,
    pub external: StatCapExternalSummary,
    #[serde(default)]
    pub combat_buffs: Vec<StatCapCombatBuff>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_effect_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_fmt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_threshold_raw: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_threshold_formatted: Option<String>,
    pub theoretical: StatCapBuildResult,
    pub inventory_potential: Option<StatCapBuildResult>,
    pub inventory_as_is: Option<StatCapBuildResult>,
    pub gaps: Vec<StatCapGapItem>,
    pub note: String,
}

fn item_flags_allow(effect_flags: u32, item_flags: u32) -> bool {
    (effect_flags & 4 == 0 || item_flags & SAMURAI_FLAG != 0)
        && (effect_flags & 8 == 0 || item_flags & NINJA_FLAG != 0)
}

fn format_raw(fmt: &str, raw: i32) -> String {
    if raw <= 0 || fmt.is_empty() {
        return "0".to_string();
    }
    GameCatalog::format_effect_value(fmt, raw as u32)
}

fn format_zero_or_raw(fmt: &str, raw: i32) -> String {
    if raw <= 0 {
        if fmt.contains('<') && fmt.contains('%') {
            "0.0%".to_string()
        } else if fmt.contains('%') {
            "0%".to_string()
        } else {
            "0".to_string()
        }
    } else {
        GameCatalog::format_effect_value(fmt, raw as u32)
    }
}

fn scroll_stable_key(item: &InventoryItem) -> String {
    format!("scrolls:{}:{}", item.slot_index, item.uid)
}

fn base_weight_capacity(stamina: u32, style: StyleKind) -> u32 {
    let pts: &[(f32, f32)] = match style {
        StyleKind::Ninja => &[
            (5.0, 141.0),
            (6.0, 144.0),
            (10.0, 160.0),
            (15.0, 173.0),
            (20.0, 188.0),
            (25.0, 198.0),
            (30.0, 207.0),
            (40.0, 228.0),
            (50.0, 237.0),
            (60.0, 241.0),
            (80.0, 247.0),
            (99.0, 252.0),
            (200.0, 281.0),
        ],
        _ => &[
            (5.0, 295.0),
            (6.0, 306.0),
            (10.0, 343.0),
            (15.0, 377.0),
            (20.0, 405.0),
            (25.0, 429.0),
            (30.0, 451.0),
            (40.0, 484.0),
            (50.0, 503.0),
            (60.0, 515.0),
            (80.0, 537.0),
            (99.0, 558.0),
            (200.0, 573.0),
        ],
    };
    let x = stamina.max(5) as f32;
    let mut left = pts[0].0;
    let mut val = pts[0].1;
    if x <= left {
        return val.round() as u32;
    }
    for &(right, next) in &pts[1..] {
        if x <= right || right == pts.last().unwrap().0 {
            let res = val + (next - val) * (x - left) / (right - left);
            return res.round().max(1.0) as u32;
        }
        left = right;
        val = next;
    }
    val.round() as u32
}

fn max_weight_for_agility(agility: &str, limit_tenths: u32) -> u32 {
    match agility {
        "AA" => limit_tenths.saturating_sub(1) / 5,
        "A" => (limit_tenths * 3) / 10,
        "B" => (limit_tenths * 7) / 10,
        _ => u32::MAX,
    }
}

fn agility_from_weight(weight_tenths: u32, limit_tenths: u32, aa: bool) -> (Option<String>, Option<f32>) {
    if limit_tenths == 0 {
        return (None, None);
    }
    let ratio = ((weight_tenths as f32 * 1000.0) / (limit_tenths as f32)).floor() / 10.0;
    let ag = if aa && weight_tenths * 5 < limit_tenths {
        "AA"
    } else if weight_tenths * 10 <= limit_tenths * 3 {
        "A"
    } else if weight_tenths * 10 <= limit_tenths * 7 {
        "B"
    } else if weight_tenths <= limit_tenths {
        "C"
    } else {
        "D"
    };
    (Some(ag.to_string()), Some(ratio))
}

pub(super) fn min_toughness_for_target(target: &str) -> u32 {
    match target {
        "B" => 130,
        "A" => 260,
        "AA" => 320,
        _ => 0,
    }
}

pub(super) fn toughness_grade(value: u32, can_reach_aa: bool) -> String {
    if can_reach_aa && value >= 320 {
        "AA".to_string()
    } else if value >= 260 {
        "A".to_string()
    } else if value >= 130 {
        "B".to_string()
    } else {
        "C".to_string()
    }
}

pub(super) fn armor_temper_toughness_for_slot(slot: usize) -> u32 {
    if slot == LEGS_SLOT {
        11
    } else if (HEAD_SLOT..=FEET_SLOT).contains(&slot) {
        8
    } else {
        0
    }
}

pub fn armor_menu_toughness(item: &InventoryItem, rules: &TemperRules, snapshot: &SaveSnapshot) -> u32 {
    use crate::equipment_planner::{BlacksmithMenu, EquipSimState};
    if item_affix_toughness(item) != 0 { return 0; }
    let Ok(sim) = EquipSimState::from_inventory_item(item, rules) else { return 0 };
    let Ok(menu) = BlacksmithMenu::prepare(rules, &sim) else { return 0 };
    (0..7).flat_map(|s| menu.options_for_slot(&sim, s))
        .find(|o| o.group_key == TOUGHNESS_PREFIX && (!o.requires_manual ||
            snapshot.temper_context.as_ref().is_some_and(|ctx| ctx.smith_manuals.contains(&TOUGHNESS_PREFIX))))
        .map_or(0, |o| o.raw_value.max(0) as u32)
}

// 优先用其他槽洗目标词条。可洗槽全部被占用时，不能再计入被替换的坚忍度。
fn core_toughness_slots(item: &InventoryItem, magic: u32, rules: &TemperRules) -> (usize, u32, u32) {
    let rule = rules.item(item.item_id);
    let mut editable = 0;
    let mut fixed = 0;
    let mut movable = 0;
    for e in &item.effects {
        let locked = e.is_fixed || rule.is_some_and(|r| r.innates.contains(&e.effect_id));
        editable += usize::from(!locked);
        if e.prefix == TOUGHNESS_PREFIX && !e.is_grace && !e.is_set_bonus &&
            u32::from(e.required_magic.unwrap_or_default()) <= magic {
            if locked { fixed += e.raw_value; } else { movable += e.raw_value; }
        }
    }
    (editable, fixed, movable)
}

// 防具加工潜力已计入可行性。目标属性相同时优先保留当前阳之座，固定槽另作硬约束。
impl StatCapRequest {
    fn yang_change_cost(&self, pair: [Option<u32>; 2]) -> usize {
        self.current_yang.map_or(0, |current| {
            // 填空位只需装上新魂核，替换还会移除原魂核和相关快捷键。
            current.into_iter().zip(pair).map(|(old, new)| {
                if old == new { 0 } else if old.is_some() { 2 } else { 1 }
            }).sum()
        })
    }

    fn build_yang_change_cost(&self, build: &StatCapBuildResult) -> usize {
        self.yang_change_cost(["yang_1", "yang_2"].map(|key| {
            build.slots.iter().find(|s| s.slot_key == key).and_then(|s| s.item_uid)
        }))
    }

    fn current_core(&self, uid: u32) -> bool {
        self.current_yang.is_some_and(|pair| pair.contains(&Some(uid)))
    }
}

fn requires_main(req: &StatCapRequest) -> bool {
    req.main_weapon_enhanced_art_mode == "has" || req.main_weapon_enhanced_art_mode == "none"
        || !req.main_weapon_enhanced_arts.is_empty()
        || req.main_weapon_category.as_deref().is_some_and(|c| !c.is_empty() && c != "all")
}

pub(super) fn item_affix_toughness(item: &InventoryItem) -> u32 {
    item.effects
        .iter()
        .filter(|e| !e.is_grace && !e.is_set_bonus && e.prefix == TOUGHNESS_PREFIX)
        .map(|e| e.raw_value)
        .sum()
}

pub(super) fn item_has_ultimate_stamina(item: &InventoryItem) -> bool {
    item.effects
        .iter()
        .any(|e| !e.is_grace && !e.is_set_bonus && e.prefix == ULTIMATE_STAMINA_PREFIX)
}

// 战界与仁王共用四周目洗练规则，选卷时单独优先战界。
fn compare_scrolls(
    slot: usize,
    a: &InventoryItem,
    b: &InventoryItem,
    prefer_ultimate: bool,
) -> std::cmp::Ordering {
    if slot != SCROLL_SLOT {
        return std::cmp::Ordering::Equal;
    }
    let priority = |item: &InventoryItem| {
        let tier = match item.item_id {
            0xD523 => 5,
            id => ScrollRules::playthrough(id).unwrap_or(0),
        };
        (tier, item.level, prefer_ultimate && item_has_ultimate_stamina(item))
    };
    priority(b).cmp(&priority(a))
}

/// Returns `(current_toughness, temper_bonus)` for an inventory item placed in `slot`.
/// `used_editable_slots` is the number of ordinary editable slots already consumed by tempering other targets.
pub(super) fn item_toughness_values(
    item: &InventoryItem,
    slot: usize,
    catalog: &GameCatalog,
    used_editable_slots: usize,
) -> (u32, u32) {
    if slot == SUB_WEAPON_SLOT {
        return (0, 0);
    }
    let base = if (HEAD_SLOT..=FEET_SLOT).contains(&slot) {
        u32::from(
            item.base_toughness
                .or_else(|| {
                    catalog
                        .items
                        .get(&item.item_id)
                        .and_then(|d| d.effective_toughness(item.rarity))
                })
                .unwrap_or(0),
        )
    } else {
        0
    };
    let affix = item_affix_toughness(item);
    let mut temper_bonus = 0u32;
    if (HEAD_SLOT..=FEET_SLOT).contains(&slot) && affix == 0 {
        let editable = item
            .effects
            .iter()
            .filter(|e| {
                (e.meta_b9 & FIXED_FLAG) == 0
                    && (e.meta_b10 & (SET_FLAG | GRACE_FLAG | STAR_FLAG)) == 0
            })
            .count();
        if editable > used_editable_slots {
            temper_bonus = armor_temper_toughness_for_slot(slot);
        }
    }
    (base + affix, temper_bonus)
}

/// Returns `(base_plus_innate_toughness, temper_bonus)` for a theoretical item definition in `slot`.
pub(super) fn item_def_toughness_values(
    def: &ItemDef,
    item_rule: &TemperItemRule,
    slot: usize,
    temper_rules: &TemperRules,
) -> (u32, u32) {
    if slot == SUB_WEAPON_SLOT {
        return (0, 0);
    }
    let base = if (HEAD_SLOT..=FEET_SLOT).contains(&slot) {
        u32::from(def.effective_toughness(THEORETICAL_RARITY).unwrap_or(0))
    } else {
        0
    };
    let roll = temper_rules
        .rarity_rolls
        .get(usize::from(THEORETICAL_RARITY).min(5))
        .map(|r| r.roll_hi.saturating_sub(1).min(100) as u8)
        .unwrap_or(99);
    let mut innate = 0u32;
    for &inn in &item_rule.innates {
        if inn == 0 {
            continue;
        }
        if let Some(e) = temper_rules.effect(inn) {
            if e.group_key == TOUGHNESS_PREFIX {
                let v = temper_rules
                    .compute_effect_value(e, roll, THEORETICAL_LEVEL, THEORETICAL_RARITY, false)
                    .max(0) as u32;
                innate += v;
            }
        }
    }
    let temper_bonus = if (HEAD_SLOT..=FEET_SLOT).contains(&slot) && innate == 0 {
        armor_temper_toughness_for_slot(slot)
    } else {
        0
    };
    (base + innate, temper_bonus)
}

pub(super) fn compute_set_toughness_bonus(
    set_names: &[Option<&str>],
    has_minus_one: bool,
    catalog: &GameCatalog,
) -> u32 {
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for s in set_names.iter().flatten() {
        if !s.is_empty() {
            *counts.entry(*s).or_default() += 1;
        }
    }
    if counts.is_empty() {
        return 0;
    }
    let mut bonus = 0u32;
    for set in &catalog.sets {
        let Some(&pieces) = counts.get(set.name.as_str()) else {
            continue;
        };
        let eff = pieces + usize::from(has_minus_one);
        for b in &set.bonuses {
            if b.prefix == TOUGHNESS_PREFIX && (b.pieces as usize) <= eff {
                bonus += b.raw_value;
            }
        }
    }
    bonus
}

#[derive(Default)]
struct ToughnessPlan {
    planned: Option<u32>,
    scroll_target: Option<u32>,
    scroll_max: Option<u32>,
    actions: usize,
}

fn plan_toughness(
    slots: &mut [StatCapSlotContribution],
    bonuses: &[u32; 11],
    current: u32,
    target: u32,
    rules: &ScrollRules,
    scroll: Option<&InventoryItem>,
) -> ToughnessPlan {
    let mut plan = ToughnessPlan::default();
    let existing = scroll.map_or(0, item_affix_toughness);
    if bonuses[SCROLL_SLOT] > 0 {
        plan.scroll_max = Some(existing + bonuses[SCROLL_SLOT]);
    }
    if current >= target || current + bonuses.iter().sum::<u32>() < target { return plan; }

    // 先用防具，只有实际缺口才占绘卷槽位。绘卷目标为最终词条值，面板只增加差值。
    let mut armor: Vec<_> = (HEAD_SLOT..=FEET_SLOT).filter(|&i| bonuses[i] > 0).collect();
    armor.sort_by_key(|&i| std::cmp::Reverse(bonuses[i]));
    let mut total = current;
    for i in armor.into_iter().chain([SCROLL_SLOT]) {
        if total >= target { break; }
        let hint = if i == SCROLL_SLOT {
            let Some(roll) = scroll_plan::toughness_roll(rules, scroll, existing + target - total) else { break };
            plan.scroll_target = Some(roll);
            total += roll - existing;
            format!("绘卷洗词条 → 坚忍度 +{roll}")
        } else {
            total += bonuses[i];
            format!("锻造铺加工 → 坚忍度 +{}", bonuses[i])
        };
        match &mut slots[i].action_hint {
            Some(text) => { text.push('；'); text.push_str(&hint); }
            action => *action = Some(hint),
        }
        plan.actions += 1;
    }
    plan.planned = Some(total);
    plan
}

fn slot_for_item_rule(rule: &TemperItemRule) -> Option<usize> {
    match rule.item_type {
        1 => Some(0), // melee (main_weapon / sub_weapon)
        2 => Some(RANGED_SLOT),
        3 => match rule.family {
            0xDF9 => Some(HEAD_SLOT),
            0x2B2F => Some(4),
            0x7B7 => Some(5),
            0x403B => Some(6),
            0x9A9 => Some(FEET_SLOT),
            0x2D32 => Some(ACC1_SLOT),
            _ => None,
        },
        _ => None,
    }
}

fn slot_for_inventory_item(item: &InventoryItem, rules: &TemperRules) -> Option<usize> {
    if item.location == ItemLocation::Scrolls || item.kind == ItemKind::Scroll {
        return Some(SCROLL_SLOT);
    }
    if let Some(r) = rules.item(item.item_id) {
        return slot_for_item_rule(r);
    }
    match item.kind {
        ItemKind::MeleeWeapon => Some(0),
        ItemKind::RangedWeapon => Some(RANGED_SLOT),
        ItemKind::Accessory => Some(ACC1_SLOT),
        ItemKind::Armor => match item.category.as_str() {
            "头盔" => Some(HEAD_SLOT),
            "胸甲" => Some(4),
            "护手" => Some(5),
            "腿甲" => Some(6),
            "护足" => Some(FEET_SLOT),
            _ => None,
        },
        _ => None,
    }
}

fn style_matches(item_style: Option<StyleKind>, target: StyleKind) -> bool {
    match item_style {
        None | Some(StyleKind::Shared) => true,
        Some(s) => s == target,
    }
}

fn item_def_style(def: &ItemDef, rule: Option<&TemperItemRule>) -> Option<StyleKind> {
    if def.style_hint.is_some() {
        return def.style_hint;
    }
    if let Some(r) = rule {
        let sam = (r.item_flags & SAMURAI_FLAG) != 0;
        let nin = (r.item_flags & NINJA_FLAG) != 0;
        if sam && !nin {
            return Some(StyleKind::Samurai);
        }
        if nin && !sam {
            return Some(StyleKind::Ninja);
        }
    }
    None
}

fn is_restricted_grace(name: &str) -> bool {
    RESTRICTED_GRACES.contains(&name)
}

fn is_temperable_grace_item(item: &InventoryItem) -> bool {
    if !matches!(
        item.kind,
        ItemKind::MeleeWeapon | ItemKind::RangedWeapon | ItemKind::Armor
    ) {
        return false;
    }
    if item.rarity < 4 {
        return false;
    }
    let Some(gname) = item.grace_name.as_deref() else {
        return false;
    };
    if is_restricted_grace(gname) {
        return false;
    }
    // Also verify the grace slot is not fixed or star-locked
    item.effects.iter().any(|e| {
        e.is_grace
            && (e.meta_b9 & FIXED_FLAG) == 0
            && (e.meta_b10 & (SET_FLAG | STAR_FLAG)) == 0
    })
}

fn item_has_minus_one(item: &InventoryItem) -> bool {
    item.effects
        .iter()
        .any(|e| e.name.contains("组合效果的所需装备数"))
}

fn item_active_set_name(item: &InventoryItem) -> Option<&str> {
    if item.location == ItemLocation::Scrolls && item.scroll_unlocked == Some(false) {
        return None;
    }
    item.grace_name
        .as_deref()
        .or(item.set_name.as_deref())
        .filter(|s| !s.is_empty())
}

fn item_meets_stats(item: &InventoryItem, attrs: &[u32; 7]) -> bool {
    for (req, cur) in item.stat_reqs.iter().zip(attrs.iter()) {
        if *req > 0 && *cur < u32::from(*req) {
            return false;
        }
    }
    true
}

fn main_weapon_enhanced_art_ok(item: &InventoryItem, req: &StatCapRequest) -> bool {
    let art = item.enhanced_martial_art_name.as_deref();
    match req.main_weapon_enhanced_art_mode.as_str() {
        "has" => {
            if art.is_none() {
                return false;
            }
        }
        "none" => {
            return art.is_none();
        }
        _ => {}
    }
    if !req.main_weapon_enhanced_arts.is_empty() {
        return art.is_some_and(|name| req.main_weapon_enhanced_arts.iter().any(|s| s == name));
    }
    true
}

fn prefer_fmt(target_name: &str, current: &str, candidate: &str) -> bool {
    if current.is_empty() {
        return true;
    }
    let want_neg = target_name.contains("降低")
        || target_name.contains("减轻")
        || target_name.contains("缩短");
    let score = |f: &str| -> u8 {
        let dot = u8::from(f.contains('<')) * 2;
        let sign = if want_neg {
            u8::from(f.starts_with('-'))
        } else {
            u8::from(f.starts_with('+'))
        };
        dot + sign * 4
    };
    score(candidate) > score(current)
}

fn resolve_target_spec(
    effect_name: &str,
    catalog: &GameCatalog,
) -> Result<(HashSet<u16>, String), String> {
    let target = effect_name.trim();
    if target.is_empty() {
        return Err("请选择目标属性".to_string());
    }
    let mut prefixes = HashSet::new();
    let mut best_fmt = String::new();
    let mut sorted: Vec<(u16, &crate::lfmb::EffectTemplateDef)> = catalog
        .effect_templates
        .iter()
        .map(|(&k, v)| (k, v))
        .collect();
    sorted.sort_unstable_by_key(|&(k, _)| k);
    for (prefix, tpl) in sorted {
        if tpl.name.trim() == target && tpl.is_additive_format() {
            prefixes.insert(prefix);
            if prefer_fmt(target, &best_fmt, &tpl.fmt) {
                best_fmt = tpl.fmt.clone();
            }
        }
    }
    if prefixes.is_empty() || best_fmt.is_empty() {
        return Err(format!("未找到可数值累加的词条「{target}」"));
    }
    Ok((prefixes, best_fmt))
}

/// Enumerate all additive numeric stats available in the embedded catalog/rules for the Stat Cap Planner.
pub fn list_stat_cap_targets(
    catalog: &GameCatalog,
    temper_rules: &TemperRules,
    scroll_rules: &ScrollRules,
) -> Vec<StatCapTargetOption> {
    let mut by_name: HashMap<String, (String, HashSet<u16>)> = HashMap::new();
    for (&prefix, tpl) in &catalog.effect_templates {
        let name = tpl.name.trim();
        if name.is_empty()
            || NON_STACKING_PATTERNS.iter().any(|p| name.contains(p))
            || !tpl.is_additive_format()
        {
            continue;
        }
        let entry = by_name
            .entry(name.to_string())
            .or_insert_with(|| (tpl.fmt.clone(), HashSet::new()));
        if prefer_fmt(name, &entry.0, &tpl.fmt) {
            entry.0 = tpl.fmt.clone();
        }
        entry.1.insert(prefix);
    }

    let mut set_counts: HashMap<String, usize> = HashMap::new();
    for set in &catalog.sets {
        let mut seen_in_set = HashSet::new();
        for b in &set.bonuses {
            let n = b.name.trim();
            if b.raw_value > 0 && by_name.contains_key(n) && seen_in_set.insert(n.to_string()) {
                *set_counts.entry(n.to_string()).or_default() += 1;
            }
        }
    }

    let mut gear_counts: HashMap<String, usize> = HashMap::new();
    let mut soul_counts: HashMap<String, usize> = HashMap::new();
    for eff in &temper_rules.effects {
        let Some(tpl) = catalog.effect_templates.get(&eff.group_key) else {
            continue;
        };
        let n = tpl.name.trim();
        if !by_name.contains_key(n) {
            continue;
        }
        // Columns 0..42 cover melee/ranged/armor/accessories; col 58 covers soul cores
        let has_gear_col = eff.col_weights.iter().any(|&(c, w)| w > 0 && c < 58);
        let has_sc_col = eff.col_weights.iter().any(|&(c, w)| w > 0 && c == 58);
        if has_gear_col {
            *gear_counts.entry(n.to_string()).or_default() += 1;
        }
        if has_sc_col {
            *soul_counts.entry(n.to_string()).or_default() += 1;
        }
    }
    // Also count innate effects on gear & soul cores
    for it in &temper_rules.items {
        for &inn in &it.innates {
            if inn == 0 {
                continue;
            }
            if let Some(v) = catalog.effect_variants.get(&inn) {
                if let Some(tpl) = catalog.effect_templates.get(&v.prefix) {
                    let n = tpl.name.trim();
                    if by_name.contains_key(n) {
                        if it.is_soul_core() {
                            *soul_counts.entry(n.to_string()).or_default() += 1;
                        } else {
                            *gear_counts.entry(n.to_string()).or_default() += 1;
                        }
                    }
                }
            }
        }
    }

    let mut scroll_counts: HashMap<String, usize> = HashMap::new();
    for eff in &scroll_rules.effects {
        if eff.weights_59_62.iter().all(|&w| w == 0) {
            continue;
        }
        if let Some(tpl) = catalog.effect_templates.get(&eff.group_key) {
            let n = tpl.name.trim();
            if by_name.contains_key(n) {
                *scroll_counts.entry(n.to_string()).or_default() += 1;
            }
        }
    }

    let ext = external_catalog();
    let featured_rank = |name: &str| FEATURED_STATS.iter().position(|&f| f == name);

    let mut out: Vec<StatCapTargetOption> = by_name
        .into_iter()
        .filter_map(|(name, (fmt, prefixes))| {
            let s_cnt = set_counts.get(&name).copied().unwrap_or(0);
            let g_cnt = gear_counts.get(&name).copied().unwrap_or(0);
            let sc_cnt = soul_counts.get(&name).copied().unwrap_or(0);
            let scr_cnt = scroll_counts.get(&name).copied().unwrap_or(0);
            let ext_cnt = count_external_sources(&prefixes, ext);
            if s_cnt + g_cnt + sc_cnt + scr_cnt + ext_cnt == 0 {
                return None;
            }
            let cap_formatted = find_stat_cap(&prefixes, &fmt, ext).map(|c| c.cap_formatted);
            Some(StatCapTargetOption {
                featured: featured_rank(&name).is_some(),
                name,
                fmt,
                set_sources: s_cnt,
                gear_sources: g_cnt,
                soul_core_sources: sc_cnt,
                scroll_sources: scr_cnt,
                external_sources: ext_cnt,
                cap_formatted,
            })
        })
        .collect();

    out.sort_by(|a, b| {
        let fa = featured_rank(&a.name).unwrap_or(usize::MAX);
        let fb = featured_rank(&b.name).unwrap_or(usize::MAX);
        fa.cmp(&fb)
            .then_with(|| {
                let ta = a.set_sources * 4 + a.gear_sources + a.soul_core_sources + a.scroll_sources;
                let tb = b.set_sources * 4 + b.gear_sources + b.soul_core_sources + b.scroll_sources;
                tb.cmp(&ta)
            })
            .then_with(|| a.name.cmp(&b.name))
    });
    out
}

/// Find the set name associated with a fixed `set_effect` ID on a `TemperItemRule`.
fn fixed_set_name_for_rule<'a>(
    rule: &TemperItemRule,
    catalog: &'a GameCatalog,
    set_by_prefix: &HashMap<u16, &'a SetBonusDef>,
) -> Option<&'a str> {
    if rule.set_effect == 0 {
        return None;
    }
    let var = catalog.effect_variants.get(&rule.set_effect)?;
    set_by_prefix.get(&var.prefix).map(|s| s.name.as_str())
}

/// Evaluate the best theoretical roll of target stat on a given `TemperItemRule` (gear or soul core).
fn best_theoretical_roll_for_item(
    item_rule: &TemperItemRule,
    target_prefixes: &HashSet<u16>,
    temper_rules: &TemperRules,
    level: u16,
    rarity: u8,
) -> (i32, &'static str) {
    let roll = temper_rules
        .rarity_rolls
        .get(usize::from(rarity).min(5))
        .map(|r| r.roll_hi.saturating_sub(1).min(100) as u8)
        .unwrap_or(99);
    let secondary = item_rule.is_accessory();
    let mut best_val = 0i32;
    let mut best_tag: &'static str = "无";

    // Fixed conflict mask from set effect & non-target innates
    let mut fixed_lo = 0u32;
    let mut fixed_hi = 0u32;
    if item_rule.set_effect != 0 {
        if let Some(e) = temper_rules.effect(item_rule.set_effect) {
            if let Some(g) = temper_rules.group(e.group_key) {
                fixed_lo |= g.conflict_lo;
                fixed_hi |= g.conflict_hi;
            }
        }
    }
    for &inn in &item_rule.innates {
        if inn == 0 {
            continue;
        }
        if let Some(e) = temper_rules.effect(inn) {
            if target_prefixes.contains(&e.group_key) {
                let v = temper_rules.compute_effect_value(e, roll, level, rarity, secondary);
                if v > best_val {
                    best_val = v;
                    best_tag = "固有";
                }
            } else if let Some(g) = temper_rules.group(e.group_key) {
                fixed_lo |= g.conflict_lo;
                fixed_hi |= g.conflict_hi;
            }
        }
    }

    let col = item_rule.weight_col;
    if col >= 64 {
        return (best_val, best_tag);
    }
    let rar_idx = usize::from(rarity).min(5);
    for eff in &temper_rules.effects {
        if !target_prefixes.contains(&eff.group_key) {
            continue;
        }
        if eff.weight_for_col(col) == 0 || !item_flags_allow(eff.flags, item_rule.item_flags) {
            continue;
        }
        if eff.rarity_mults[rar_idx] <= 0.0 {
            continue;
        }
        let Some(g) = temper_rules.group(eff.group_key) else {
            continue;
        };
        if g.group_key == 0 || (g.conflict_lo & fixed_lo) != 0 || (g.conflict_hi & fixed_hi) != 0 {
            continue;
        }
        let is_star = eff.is_star_row();
        if item_rule.is_soul_core() {
            if (eff.flags & 0x40) == 0 || (eff.flags & 0x200) != 0 {
                continue;
            }
        } else if !is_star {
            // Normal temperable lane
            if (eff.flags & 0x40) == 0 || (eff.flags & 0x12) != 0 || g.smith_disabled {
                continue;
            }
        } else {
            // Drop-only star row: must be on active pool (bit 0x40 or 0x200)
            if (eff.flags & 0x240) == 0 {
                continue;
            }
        }
        let v = temper_rules.compute_effect_value(eff, roll, level, rarity, secondary);
        if v > best_val {
            best_val = v;
            best_tag = if item_rule.is_soul_core() {
                if is_star { "魂核星号" } else { "魂核" }
            } else if is_star {
                "星号"
            } else {
                "加工"
            };
        }
    }

    (best_val, best_tag)
}

/// Evaluate best ordinary Blacksmith temper roll of target stat on an ACTUAL inventory equipment item.
fn best_normal_temper_for_live_item(
    item: &InventoryItem,
    target_prefixes: &HashSet<u16>,
    temper_rules: &TemperRules,
) -> Option<(i32, &'static str)> {
    let item_rule = temper_rules
        .item(item.item_id)
        .filter(|r| r.is_blacksmith_gear())?;
    let col = item_rule.weight_col;
    if col >= 64 {
        return None;
    }
    // Check if the item has at least one editable ordinary slot (or an editable slot already holding target)
    let has_editable_slot = item.effects.iter().any(|e| {
        (e.meta_b9 & FIXED_FLAG) == 0 && (e.meta_b10 & (SET_FLAG | GRACE_FLAG | STAR_FLAG)) == 0
    });
    if !has_editable_slot {
        return None;
    }
    // Collect conflict mask of LOCKED/NON-EDITABLE slots (fixed, set, grace, star) that do NOT match target
    let mut locked_lo = 0u32;
    let mut locked_hi = 0u32;
    for e in &item.effects {
        let locked_slot = (e.meta_b9 & FIXED_FLAG) != 0
            || (e.meta_b10 & (SET_FLAG | GRACE_FLAG | STAR_FLAG)) != 0;
        if locked_slot {
            if target_prefixes.contains(&e.prefix) {
                // Already locked on target stat (e.g. innate or star) — cannot temper duplicate group_key
                return None;
            }
            if let Some(g) = temper_rules.group(e.prefix) {
                locked_lo |= g.conflict_lo;
                locked_hi |= g.conflict_hi;
            }
        }
    }
    let roll = temper_rules
        .rarity_rolls
        .get(usize::from(item.rarity).min(5))
        .map(|r| r.roll_hi.saturating_sub(1).min(100) as u8)
        .unwrap_or(99);
    let secondary = item_rule.is_accessory();
    let mut best = 0i32;
    for eff in &temper_rules.effects {
        if !target_prefixes.contains(&eff.group_key) {
            continue;
        }
        if (eff.flags & 0x40) == 0
            || (eff.flags & 0x12) != 0
            || eff.is_star_row()
            || eff.weight_for_col(col) == 0
            || !item_flags_allow(eff.flags, item_rule.item_flags)
        {
            continue;
        }
        let Some(g) = temper_rules.group(eff.group_key) else {
            continue;
        };
        if g.group_key == 0
            || g.smith_disabled
            || (g.conflict_lo & locked_lo) != 0
            || (g.conflict_hi & locked_hi) != 0
        {
            continue;
        }
        let v = temper_rules.compute_effect_value(eff, roll, item.level, item.rarity, secondary);
        if v > best {
            best = v;
        }
    }
    (best > 0).then_some((best, "加工"))
}

/// Evaluate best shrine reroll of target stat on an ACTUAL inventory Soul Core.
fn best_reroll_for_live_soul_core(
    item: &InventoryItem,
    target_prefixes: &HashSet<u16>,
    temper_rules: &TemperRules,
) -> Option<(i32, &'static str)> {
    let item_rule = temper_rules
        .item(item.item_id)
        .filter(|r| r.is_soul_core())?;
    let col = item_rule.weight_col;
    if col >= 64 {
        return None;
    }
    let has_editable = item
        .effects
        .iter()
        .any(|e| !e.is_fixed && !item_rule.innates.contains(&e.effect_id));
    if !has_editable {
        return None;
    }
    let mut fixed_lo = 0u32;
    let mut fixed_hi = 0u32;
    for e in &item.effects {
        if e.is_fixed || item_rule.innates.contains(&e.effect_id) {
            if target_prefixes.contains(&e.prefix) {
                return None; // innate already holds target
            }
            if let Some(g) = temper_rules.group(e.prefix) {
                fixed_lo |= g.conflict_lo;
                fixed_hi |= g.conflict_hi;
            }
        }
    }
    let roll = temper_rules
        .rarity_rolls
        .get(usize::from(item.rarity).min(5))
        .map(|r| r.roll_hi.min(100) as u8)
        .unwrap_or(100);
    let rar_idx = usize::from(item.rarity).min(5);
    let mut best = 0i32;
    let mut best_tag = "魂核";
    for eff in &temper_rules.effects {
        if !target_prefixes.contains(&eff.group_key) {
            continue;
        }
        if (eff.flags & 0x40) == 0
            || (eff.flags & 0x200) != 0
            || eff.weight_for_col(col) == 0
            || !item_flags_allow(eff.flags, item_rule.item_flags)
            || eff.rarity_mults[rar_idx] <= 0.0
        {
            continue;
        }
        let Some(g) = temper_rules.group(eff.group_key) else {
            continue;
        };
        if g.group_key == 0 || (g.conflict_lo & fixed_lo) != 0 || (g.conflict_hi & fixed_hi) != 0 {
            continue;
        }
        let v = temper_rules.compute_effect_value(eff, roll, item.level, item.rarity, false);
        if v > best {
            best = v;
            best_tag = if eff.is_star_row() { "魂核星号" } else { "魂核" };
        }
    }
    (best > 0).then_some((best, best_tag))
}

fn best_scroll_roll(
    target_prefixes: &HashSet<u16>,
    scroll_rules: &ScrollRules,
    rarity: u8,
    level: u16,
) -> i32 {
    let rar_idx = usize::from(rarity).min(5);
    let mut best = 0i32;
    for eff in &scroll_rules.effects {
        if !target_prefixes.contains(&eff.group_key) {
            continue;
        }
        if eff.weights_59_62.iter().all(|&w| w == 0) || eff.rarity_mults[rar_idx] <= 0.0 {
            continue;
        }
        let (_, hi) = scroll_rules.value_range(eff, rarity, level);
        if hi > best {
            best = hi;
        }
    }
    best
}

fn current_target_stat_on_item(item: &InventoryItem, target_prefixes: &HashSet<u16>) -> (i32, &'static str) {
    let mut best = 0i32;
    let mut tag = "无";
    for e in &item.effects {
        if e.is_grace || e.is_set_bonus {
            continue;
        }
        if target_prefixes.contains(&e.prefix) && (e.raw_value as i32) > best {
            best = e.raw_value as i32;
            tag = if e.is_star {
                "星号"
            } else if e.is_fixed {
                "固有"
            } else if item.location == ItemLocation::Scrolls {
                "绘卷"
            } else if item.kind == ItemKind::SoulCore {
                "魂核"
            } else {
                "加工"
            };
        }
    }
    (best, tag)
}

#[derive(Clone)]
struct RelevantSet<'a> {
    def: &'a SetBonusDef,
    /// `(effective_pieces_needed, cumulative_bonus_raw, tier_labels)` sorted by pieces.
    tiers: Vec<(usize, i32, Vec<String>)>,
}

fn collect_relevant_sets<'a>(
    catalog: &'a GameCatalog,
    target_prefixes: &HashSet<u16>,
    fmt: &str,
) -> Vec<RelevantSet<'a>> {
    let mut out = Vec::new();
    for set in &catalog.sets {
        let mut by_pieces: HashMap<usize, (i32, Vec<String>)> = HashMap::new();
        for b in &set.bonuses {
            if target_prefixes.contains(&b.prefix) && b.raw_value > 0 {
                let p = b.pieces as usize;
                let entry = by_pieces.entry(p).or_default();
                entry.0 += b.raw_value as i32;
                let fv = if !b.formatted.is_empty() {
                    b.formatted.clone()
                } else {
                    format_raw(fmt, b.raw_value as i32)
                };
                entry.1.push(format!("{p}件 {fv}"));
            }
        }
        if by_pieces.is_empty() {
            continue;
        }
        let mut sorted_p: Vec<usize> = by_pieces.keys().copied().collect();
        sorted_p.sort_unstable();
        let mut cum_val = 0i32;
        let mut cum_labels = Vec::new();
        let mut tiers = Vec::new();
        for p in sorted_p {
            let (v, labels) = by_pieces.remove(&p).unwrap();
            cum_val += v;
            cum_labels.extend(labels);
            tiers.push((p, cum_val, cum_labels.clone()));
        }
        out.push(RelevantSet { def: set, tiers });
    }
    out.sort_by(|a, b| {
        let ma = a.tiers.last().map(|t| t.1).unwrap_or(0);
        let mb = b.tiers.last().map(|t| t.1).unwrap_or(0);
        mb.cmp(&ma)
    });
    out
}

fn eval_set_bonus(
    set: &RelevantSet<'_>,
    actual_pieces: usize,
    has_minus_one: bool,
) -> (usize, i32, Vec<String>) {
    if actual_pieces == 0 {
        return (0, 0, Vec::new());
    }
    let eff = actual_pieces + usize::from(has_minus_one);
    let mut best_val = 0i32;
    let mut best_labels = Vec::new();
    for (req, val, labels) in &set.tiers {
        if eff >= *req {
            best_val = *val;
            best_labels = labels.clone();
        }
    }
    (eff, best_val, best_labels)
}

#[derive(Clone)]
struct TheorySlotOpt {
    item_id: Option<u16>,
    item_name: String,
    set_idx: Option<usize>, // index into relevant_sets if fixed set; None means Grace-capable
    is_grace_capable: bool,
    stat_raw: i32,
    source_tag: &'static str,
    weight_tenths: u32,
    toughness: u32,
    toughness_temper_bonus: u32,
    eff_toughness: u32,
}

#[allow(clippy::too_many_arguments)]
fn solve_theoretical(
    req: &StatCapRequest,
    target_prefixes: &HashSet<u16>,
    fmt: &str,
    relevant_sets: &[RelevantSet<'_>],
    catalog: &GameCatalog,
    temper_rules: &TemperRules,
    scroll_rules: &ScrollRules,
    stamina: u32,
    weight_limit: u32,
    max_weight: u32,
    min_toughness: u32,
) -> StatCapBuildResult {
    let set_by_prefix: HashMap<u16, &SetBonusDef> =
        catalog.sets.iter().map(|s| (s.prefix, s)).collect();
    let rel_idx_by_name: HashMap<&str, usize> = relevant_sets
        .iter()
        .enumerate()
        .map(|(i, s)| (s.def.name.as_str(), i))
        .collect();

    let use_wt = max_weight < u32::MAX;
    let use_tough = min_toughness > 0;

    // Build per-slot options:
    // For each slot 0..10 (equip) and slot 10 (scroll):
    // keep Pareto frontier per (fixed set_idx or None=grace-capable)
    let mut slot_opts: [Vec<TheorySlotOpt>; 11] = std::array::from_fn(|_| Vec::new());

    let insert_opt = |vec: &mut Vec<TheorySlotOpt>, opt: TheorySlotOpt, is_armor: bool| {
        let track_wt = is_armor && (use_wt || !use_tough);
        let track_tough = is_armor && use_tough;
        let dominated = vec.iter().any(|e| {
            e.set_idx == opt.set_idx
                && e.is_grace_capable == opt.is_grace_capable
                && e.stat_raw >= opt.stat_raw
                && (!track_wt || e.weight_tenths <= opt.weight_tenths)
                && (!track_tough || e.eff_toughness >= opt.eff_toughness)
        });
        if dominated {
            return;
        }
        vec.retain(|e| {
            !(e.set_idx == opt.set_idx
                && e.is_grace_capable == opt.is_grace_capable
                && opt.stat_raw >= e.stat_raw
                && (!track_wt || opt.weight_tenths <= e.weight_tenths)
                && (!track_tough || opt.eff_toughness >= e.eff_toughness))
        });
        vec.push(opt);
    };

    for item_rule in &temper_rules.items {
        if !item_rule.is_blacksmith_gear() {
            continue;
        }
        let Some(base_slot) = slot_for_item_rule(item_rule) else {
            continue;
        };
        let Some(def) = catalog.items.get(&item_rule.item_id) else {
            continue;
        };
        if def.name.trim().is_empty() {
            continue;
        }
        if !style_matches(item_def_style(def, Some(item_rule)), req.style) {
            continue;
        }
        let fixed_set = fixed_set_name_for_rule(item_rule, catalog, &set_by_prefix);
        let set_idx = fixed_set.and_then(|n| rel_idx_by_name.get(n).copied());
        let is_grace_capable = item_rule.set_effect == 0;
        // Skip fixed-set items whose set does NOT grant target stat (unless they have innate target stat!)
        let (stat_raw, source_tag) = best_theoretical_roll_for_item(
            item_rule,
            target_prefixes,
            temper_rules,
            THEORETICAL_LEVEL,
            THEORETICAL_RARITY,
        );
        if !is_grace_capable && set_idx.is_none() && stat_raw == 0 {
            continue;
        }
        let is_armor = (HEAD_SLOT..=FEET_SLOT).contains(&base_slot);
        let weight_tenths = if is_armor || base_slot == ACC1_SLOT {
            u32::from(def.effective_weight_tenths(THEORETICAL_RARITY).unwrap_or(0))
        } else {
            0
        };
        let (toughness, toughness_temper_bonus) =
            item_def_toughness_values(def, item_rule, base_slot, temper_rules);
        let (toughness, toughness_temper_bonus) = if target_prefixes.contains(&TOUGHNESS_PREFIX) && toughness_temper_bonus > 0 {
            (toughness + stat_raw.max(0) as u32, 0)
        } else { (toughness, toughness_temper_bonus) };
        let eff_toughness = if req.allow_toughness_temper {
            toughness + toughness_temper_bonus
        } else {
            toughness
        };

        if base_slot == 0 {
            // Main weapon (respect category filter if set)
            let cat_ok = req
                .main_weapon_category
                .as_deref()
                .is_none_or(|c| c.is_empty() || c == "all" || def.category == c);
            if cat_ok {
                insert_opt(
                    &mut slot_opts[0],
                    TheorySlotOpt {
                        item_id: Some(item_rule.item_id),
                        item_name: def.name.clone(),
                        set_idx,
                        is_grace_capable,
                        stat_raw,
                        source_tag,
                        weight_tenths: 0,
                        toughness,
                        toughness_temper_bonus: 0,
                        eff_toughness: toughness,
                    },
                    false,
                );
            }
            // Sub weapon: passive effect is INACTIVE, only Set/Grace piece counts!
            insert_opt(
                &mut slot_opts[SUB_WEAPON_SLOT],
                TheorySlotOpt {
                    item_id: Some(item_rule.item_id),
                    item_name: def.name.clone(),
                    set_idx,
                    is_grace_capable,
                    stat_raw: 0,
                    source_tag: "仅凑套装",
                    weight_tenths: 0,
                    toughness: 0,
                    toughness_temper_bonus: 0,
                    eff_toughness: 0,
                },
                false,
            );
        } else if base_slot == ACC1_SLOT {
            let opt = TheorySlotOpt {
                item_id: Some(item_rule.item_id),
                item_name: def.name.clone(),
                set_idx,
                is_grace_capable,
                stat_raw,
                source_tag,
                weight_tenths,
                toughness,
                toughness_temper_bonus: 0,
                eff_toughness: toughness,
            };
            // Slot ACC1 is reserved for a Grace-capable -1 accessory (e.g. Yasakani Magatama).
            if is_grace_capable {
                insert_opt(&mut slot_opts[ACC1_SLOT], opt.clone(), false);
            }
            insert_opt(&mut slot_opts[ACC2_SLOT], opt, false);
        } else {
            insert_opt(
                &mut slot_opts[base_slot],
                TheorySlotOpt {
                    item_id: Some(item_rule.item_id),
                    item_name: def.name.clone(),
                    set_idx,
                    is_grace_capable,
                    stat_raw,
                    source_tag,
                    weight_tenths,
                    toughness,
                    toughness_temper_bonus,
                    eff_toughness,
                },
                is_armor,
            );
        }
    }

    for mode in scroll_plan::modes(scroll_rules, None, &[target_prefixes], req, true) {
        slot_opts[SCROLL_SLOT].push(TheorySlotOpt {
            item_id: None,
            item_name: "百境百怪绘卷·战界（神宝 Lv.200）".to_string(),
            set_idx: None,
            is_grace_capable: true,
            stat_raw: mode.values[0],
            source_tag: if mode.values[0] > 0 { "绘卷" } else { "仅凑恩宠" },
            weight_tenths: 0,
            toughness: mode.toughness,
            toughness_temper_bonus: mode.bonus,
            eff_toughness: mode.toughness + mode.bonus,
        });
    }

    // Ensure every slot has at least a placeholder fallback so DFS never stalls
    for s in 0..11 {
        if slot_opts[s].is_empty() {
            slot_opts[s].push(TheorySlotOpt {
                item_id: None,
                item_name: format!("任意{}", STYLE_SLOTS[s].1),
                set_idx: None,
                is_grace_capable: true,
                stat_raw: 0,
                source_tag: "无",
                weight_tenths: 0,
                toughness: 0,
                toughness_temper_bonus: 0,
                eff_toughness: 0,
            });
        }
        // When both agility and toughness are constrained on armor, cap each (set_idx, is_grace_capable)
        // bucket to 6 well-spaced Pareto points (highest toughness, lightest weight, best efficiency) so DFS stays fast.
        if use_wt && use_tough && (HEAD_SLOT..=FEET_SLOT).contains(&s) {
            let mut by_key: HashMap<(Option<usize>, bool), Vec<TheorySlotOpt>> = HashMap::new();
            for o in slot_opts[s].drain(..) {
                by_key.entry((o.set_idx, o.is_grace_capable)).or_default().push(o);
            }
            for (_, mut grp) in by_key {
                if grp.len() > 6 {
                    grp.sort_by(|a, b| {
                        b.stat_raw
                            .cmp(&a.stat_raw)
                            .then_with(|| b.eff_toughness.cmp(&a.eff_toughness))
                            .then_with(|| a.weight_tenths.cmp(&b.weight_tenths))
                    });
                    let mut picked = Vec::with_capacity(6);
                    let n = grp.len();
                    for idx in 0..6 {
                        let pick = (idx * (n - 1)) / 5;
                        if !picked.contains(&pick) {
                            picked.push(pick);
                        }
                    }
                    let mut kept = Vec::with_capacity(picked.len());
                    for pick in picked {
                        kept.push(grp[pick].clone());
                    }
                    slot_opts[s].extend(kept);
                } else {
                    slot_opts[s].extend(grp);
                }
            }
        }
        // Sort highest stat first, then toughness (if constrained) / lightest weight
        slot_opts[s].sort_by(|a, b| {
            b.stat_raw
                .cmp(&a.stat_raw)
                .then_with(|| {
                    if use_tough {
                        b.eff_toughness.cmp(&a.eff_toughness)
                    } else {
                        std::cmp::Ordering::Equal
                    }
                })
                .then_with(|| a.weight_tenths.cmp(&b.weight_tenths))
        });
    }

    // Enumerate feasible set-tier plans (assuming Yasakani -1 accessory is equipped!)
    // A plan is a list of (rel_set_idx, required_actual_pieces, bonus_raw).
    // For fixed sets, each slot has at most specific fixed-set options; for graces, any grace-capable slot can fill it.
    let has_minus_one = true;

    // Precompute best per-slot stat / weight / toughness bounds for branch-and-bound pruning
    let max_slot_stat: [i32; 11] = std::array::from_fn(|s| {
        slot_opts[s].iter().map(|o| o.stat_raw).max().unwrap_or(0)
    });
    let mut suffix_stat = [0i32; 12];
    for s in (0..11).rev() {
        suffix_stat[s] = suffix_stat[s + 1] + max_slot_stat[s];
    }
    let min_slot_wt: [u32; 11] = std::array::from_fn(|s| {
        slot_opts[s].iter().map(|o| o.weight_tenths).min().unwrap_or(0)
    });
    let mut suffix_wt = [0u32; 12];
    for s in (0..11).rev() {
        suffix_wt[s] = suffix_wt[s + 1] + min_slot_wt[s];
    }
    let max_slot_tough: [u32; 11] = std::array::from_fn(|s| {
        slot_opts[s].iter().map(|o| o.eff_toughness).max().unwrap_or(0)
    });
    let mut suffix_tough = [0u32; 12];
    for s in (0..11).rev() {
        suffix_tough[s] = suffix_tough[s + 1] + max_slot_tough[s];
    }

    // For a given target plan [(set_idx, req_actual_pieces)], assign all 11 slots maximizing stat_raw under max_weight & min_toughness.
    struct PlanSolver<'a> {
        slot_opts: &'a [Vec<TheorySlotOpt>; 11],
        relevant_sets: &'a [RelevantSet<'a>],
        suffix_stat: [i32; 12],
        suffix_wt: [u32; 12],
        suffix_tough: [u32; 12],
        max_weight: u32,
        min_toughness: u32,
        plan: Vec<(usize, usize)>, // (set_idx, req_actual_pieces)
        plan_bonus: i32,
        best_total: i32,
        best_choice: Option<([usize; 11], [Option<usize>; 11], u32)>,
        cur_idx: [usize; 11],
        cur_set: [Option<usize>; 11],
        counts: Vec<usize>,
        nodes: usize,
    }

    impl<'a> PlanSolver<'a> {
        fn dfs(&mut self, slot: usize, stat_sum: i32, weight: u32, tough: u32) {
            self.nodes += 1;
            if self.nodes > 50_000 {
                return;
            }
            if weight.saturating_add(self.suffix_wt[slot]) > self.max_weight {
                return;
            }
            if tough.saturating_add(self.suffix_tough[slot]) < self.min_toughness {
                return;
            }
            if self.plan_bonus + stat_sum + self.suffix_stat[slot] <= self.best_total {
                return;
            }
            // Check remaining slots >= total remaining needed pieces
            let rem_slots = 11 - slot;
            let mut rem_need = 0usize;
            for (pi, &(_, req_p)) in self.plan.iter().enumerate() {
                if self.counts[pi] < req_p {
                    rem_need += req_p - self.counts[pi];
                }
            }
            if rem_need > rem_slots {
                return;
            }
            if slot == 11 {
                if tough < self.min_toughness {
                    return;
                }
                let total = self.plan_bonus + stat_sum;
                if total > self.best_total {
                    self.best_total = total;
                    self.best_choice = Some((self.cur_idx, self.cur_set, weight));
                }
                return;
            }

            let must_fill = rem_need == rem_slots;
            let opts = &self.slot_opts[slot];

            // Try matching a needed set in plan first, or filling any slot if !must_fill
            for (oi, opt) in opts.iter().enumerate() {
                // Avoid suggesting two identical fixed-set items in paired slots (main/sub weapon or acc1/acc2).
                if slot == SUB_WEAPON_SLOT && opt.set_idx.is_some() {
                    let prev = &self.slot_opts[0][self.cur_idx[0]];
                    if prev.item_id.is_some() && prev.item_id == opt.item_id {
                        continue;
                    }
                }
                if slot == ACC2_SLOT && opt.set_idx.is_some() {
                    let prev = &self.slot_opts[ACC1_SLOT][self.cur_idx[ACC1_SLOT]];
                    if prev.item_id.is_some() && prev.item_id == opt.item_id {
                        continue;
                    }
                }
                let next_w = weight + opt.weight_tenths;
                if next_w + self.suffix_wt[slot + 1] > self.max_weight {
                    continue;
                }
                let next_t = tough + opt.eff_toughness;
                if next_t + self.suffix_tough[slot + 1] < self.min_toughness {
                    continue;
                }
                if let Some(fixed_si) = opt.set_idx {
                    if let Some(pi) = self.plan.iter().position(|&(s, _)| s == fixed_si) {
                        if self.counts[pi] < self.plan[pi].1 {
                            self.counts[pi] += 1;
                            self.cur_idx[slot] = oi;
                            self.cur_set[slot] = Some(fixed_si);
                            self.dfs(slot + 1, stat_sum + opt.stat_raw, next_w, next_t);
                            self.counts[pi] -= 1;
                        } else if !must_fill {
                            self.cur_idx[slot] = oi;
                            self.cur_set[slot] = Some(fixed_si);
                            self.dfs(slot + 1, stat_sum + opt.stat_raw, next_w, next_t);
                        }
                    } else if !must_fill {
                        self.cur_idx[slot] = oi;
                        self.cur_set[slot] = Some(fixed_si);
                        self.dfs(slot + 1, stat_sum + opt.stat_raw, next_w, next_t);
                    }
                } else if opt.is_grace_capable {
                    let mut tried_needed_grace = false;
                    for pi in 0..self.plan.len() {
                        let (si, req_p) = self.plan[pi];
                        if self.relevant_sets[si].def.is_grace && self.counts[pi] < req_p {
                            tried_needed_grace = true;
                            self.counts[pi] += 1;
                            self.cur_idx[slot] = oi;
                            self.cur_set[slot] = Some(si);
                            self.dfs(slot + 1, stat_sum + opt.stat_raw, next_w, next_t);
                            self.counts[pi] -= 1;
                        }
                    }
                    if !must_fill && !tried_needed_grace {
                        self.cur_idx[slot] = oi;
                        self.cur_set[slot] = None;
                        self.dfs(slot + 1, stat_sum + opt.stat_raw, next_w, next_t);
                    }
                } else if !must_fill {
                    self.cur_idx[slot] = oi;
                    self.cur_set[slot] = None;
                    self.dfs(slot + 1, stat_sum + opt.stat_raw, next_w, next_t);
                }
            }
        }
    }

    // Generate all set-tier combinations with sum(req_actual) <= 11 (up to 4 sets)
    let mut plans: Vec<(Vec<(usize, usize)>, i32)> = vec![(Vec::new(), 0)];
    fn gen_plans(
        idx: usize,
        used_slots: usize,
        cur: &mut Vec<(usize, usize)>,
        cur_bonus: i32,
        relevant_sets: &[RelevantSet<'_>],
        has_minus_one: bool,
        out: &mut Vec<(Vec<(usize, usize)>, i32)>,
    ) {
        if cur.len() >= 4 || idx >= relevant_sets.len() {
            return;
        }
        for i in idx..relevant_sets.len() {
            for &(tier_p, bonus, _) in &relevant_sets[i].tiers {
                let need = tier_p.saturating_sub(usize::from(has_minus_one)).max(1);
                if used_slots + need <= 11 {
                    cur.push((i, need));
                    out.push((cur.clone(), cur_bonus + bonus));
                    gen_plans(
                        i + 1,
                        used_slots + need,
                        cur,
                        cur_bonus + bonus,
                        relevant_sets,
                        has_minus_one,
                        out,
                    );
                    cur.pop();
                }
            }
        }
    }
    let mut tmp_plan = Vec::new();
    gen_plans(0, 0, &mut tmp_plan, 0, relevant_sets, has_minus_one, &mut plans);
    plans.sort_by(|a, b| b.1.cmp(&a.1));

    let run_plans = |req_tough: u32| -> Option<([usize; 11], [Option<usize>; 11], u32)> {
        let mut best_total = -1i32;
        let mut best_assignment: Option<([usize; 11], [Option<usize>; 11], u32)> = None;
        for (plan, plan_bonus) in &plans {
            if *plan_bonus + suffix_stat[0] <= best_total {
                continue;
            }
            let mut solver = PlanSolver {
                slot_opts: &slot_opts,
                relevant_sets,
                suffix_stat,
                suffix_wt,
                suffix_tough,
                max_weight,
                min_toughness: req_tough,
                counts: vec![0; plan.len()],
                plan: plan.clone(),
                plan_bonus: *plan_bonus,
                best_total,
                best_choice: None,
                cur_idx: [0; 11],
                cur_set: [None; 11],
                nodes: 0,
            };
            solver.dfs(0, 0, 0, 0);
            if solver.best_total > best_total {
                best_total = solver.best_total;
                best_assignment = solver.best_choice;
            }
        }
        best_assignment
    };

    let best_assignment = run_plans(min_toughness.saturating_sub(req.clan_toughness.min(99))).or_else(|| {
        if min_toughness > 0 {
            run_plans(0)
        } else {
            None
        }
    });

    let (chosen_idx, chosen_set, total_wt) =
        best_assignment.unwrap_or(([0; 11], [None; 11], 0));

    // Top 2 distinct Yang Seat soul cores
    let mut sc_cands: Vec<(u16, String, i32, &'static str)> = Vec::new();
    for item_rule in &temper_rules.items {
        if !item_rule.is_soul_core() {
            continue;
        }
        let Some(def) = catalog.items.get(&item_rule.item_id) else {
            continue;
        };
        if def.name.trim().is_empty() {
            continue;
        }
        let (v, tag) = best_theoretical_roll_for_item(
            item_rule,
            target_prefixes,
            temper_rules,
            THEORETICAL_LEVEL,
            THEORETICAL_RARITY,
        );
        sc_cands.push((item_rule.item_id, def.name.clone(), v, tag));
    }
    sc_cands.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.1.cmp(&b.1)));
    let mut yang_cores: Vec<(u16, String, i32, &'static str)> = Vec::new();
    for c in sc_cands {
        if yang_cores.len() >= 2 {
            break;
        }
        if !yang_cores.iter().any(|x| x.0 == c.0) {
            yang_cores.push(c);
        }
    }

    // Assemble final theoretical StatCapBuildResult
    let mut set_counts: HashMap<usize, usize> = HashMap::new();
    let mut chosen_set_names: Vec<Option<&str>> = Vec::with_capacity(11);
    let mut slots_out = Vec::with_capacity(13);
    let mut from_gear = 0i32;
    let mut from_scroll = 0i32;
    let mut gear_tough = 0u32;
    let mut slot_temper_bonuses = [0u32; 11];

    for s in 0..11 {
        let opt = &slot_opts[s][chosen_idx[s]];
        let assigned_set_idx = chosen_set[s].or(opt.set_idx);
        if let Some(si) = assigned_set_idx {
            *set_counts.entry(si).or_default() += 1;
        }
        chosen_set_names.push(assigned_set_idx.map(|si| relevant_sets[si].def.name.as_str()));
        gear_tough += opt.toughness;
        if req.allow_toughness_temper { slot_temper_bonuses[s] = opt.toughness_temper_bonus; }
        let set_name = assigned_set_idx.map(|si| relevant_sets[si].def.name.clone());
        let item_name = if s == ACC1_SLOT {
            format!("{}（带组合-1）", opt.item_name)
        } else {
            opt.item_name.clone()
        };
        if s == SCROLL_SLOT {
            from_scroll += opt.stat_raw;
        } else {
            from_gear += opt.stat_raw;
        }
        slots_out.push(StatCapSlotContribution {
            slot_key: STYLE_SLOTS[s].0.to_string(),
            slot_label: STYLE_SLOTS[s].1.to_string(),
            item_uid: None,
            item_id: opt.item_id,
            item_name,
            item_rarity: Some(THEORETICAL_RARITY),
            item_level: Some(THEORETICAL_LEVEL),
            item_plus: None,
            set_name,
            current_raw: opt.stat_raw,
            current_formatted: format_zero_or_raw(fmt, opt.stat_raw),
            final_raw: opt.stat_raw,
            final_formatted: format_zero_or_raw(fmt, opt.stat_raw),
            source_tag: opt.source_tag.to_string(),
            action_hint: None,
            grace_from: None,
            grace_to: None,
            can_open_planner: None,
            scroll_stable_key: None,
            is_pinned: false,
            secondary_final_raw: None,
            secondary_final_formatted: None,
            secondary_source_tag: None,
            target_contributions: Vec::new(),
        });
    }

    let mut from_sc = 0i32;
    for (idx, (key, label)) in [("yang_1", "阳之座 1"), ("yang_2", "阳之座 2")]
        .iter()
        .enumerate()
    {
        if let Some((iid, name, val, tag)) = yang_cores.get(idx) {
            from_sc += *val;
            slots_out.push(StatCapSlotContribution {
                slot_key: (*key).to_string(),
                slot_label: (*label).to_string(),
                item_uid: None,
                item_id: Some(*iid),
                item_name: name.clone(),
                item_rarity: Some(THEORETICAL_RARITY),
                item_level: Some(THEORETICAL_LEVEL),
                item_plus: None,
                set_name: None,
                current_raw: *val,
                current_formatted: format_zero_or_raw(fmt, *val),
                final_raw: *val,
                final_formatted: format_zero_or_raw(fmt, *val),
                source_tag: (*tag).to_string(),
                action_hint: None,
                grace_from: None,
                grace_to: None,
                can_open_planner: None,
                scroll_stable_key: None,
                is_pinned: false,
                secondary_final_raw: None,
                secondary_final_formatted: None,
                secondary_source_tag: None,
                target_contributions: Vec::new(),
            });
        }
    }

    let mut active_sets = Vec::new();
    let mut from_sets = 0i32;
    let mut sorted_sets: Vec<(usize, usize)> = set_counts.into_iter().collect();
    sorted_sets.sort_by(|a, b| b.1.cmp(&a.1));
    for (si, pieces) in sorted_sets {
        let (eff, bonus_raw, tier_details) = eval_set_bonus(&relevant_sets[si], pieces, has_minus_one);
        if bonus_raw > 0 {
            from_sets += bonus_raw;
            active_sets.push(StatCapSetActivation {
                set_name: relevant_sets[si].def.name.clone(),
                is_grace: relevant_sets[si].def.is_grace,
                pieces,
                effective_pieces: eff,
                bonus_raw,
                bonus_formatted: format_raw(fmt, bonus_raw),
                tier_details,
                secondary_bonus_raw: None,
                secondary_bonus_formatted: None,
                target_bonuses: Vec::new(),
            });
        }
    }
    active_sets.sort_by(|a, b| b.bonus_raw.cmp(&a.bonus_raw));

    let total_raw = from_sets + from_gear + from_scroll + from_sc;
    let set_tough = compute_set_toughness_bonus(&chosen_set_names, has_minus_one, catalog);
    let total_tough = gear_tough + req.clan_toughness.min(99) + set_tough;
    let total_tough_pot = total_tough + slot_temper_bonuses.iter().sum::<u32>();
    let plan = plan_toughness(&mut slots_out, &slot_temper_bonuses, total_tough, min_toughness, scroll_rules, None);
    let can_reach_aa = stamina >= 150 && (req.toughness == "AA" || req.agility == "AA");
    let (agility, weight_ratio) = agility_from_weight(total_wt, weight_limit, can_reach_aa);
    let t_grade = toughness_grade(total_tough, can_reach_aa);
    let t_pot_grade = toughness_grade(total_tough_pot, can_reach_aa);
    let eff_total_tough = if req.allow_toughness_temper {
        total_tough_pot
    } else {
        total_tough
    };
    let toughness_met = (min_toughness > 0).then_some(eff_total_tough >= min_toughness && (min_toughness < 320 || can_reach_aa));
    StatCapBuildResult {
        truncated: false,
        total_raw,
        total_formatted: format_zero_or_raw(fmt, total_raw),
        from_sets_raw: from_sets,
        from_sets_formatted: format_zero_or_raw(fmt, from_sets),
        from_gear_raw: from_gear,
        from_gear_formatted: format_zero_or_raw(fmt, from_gear),
        from_scroll_raw: from_scroll,
        from_scroll_formatted: format_zero_or_raw(fmt, from_scroll),
        from_soul_cores_raw: from_sc,
        from_soul_cores_formatted: format_zero_or_raw(fmt, from_sc),
        external_raw: 0,
        external_formatted: format_zero_or_raw(fmt, 0),
        grand_total_raw: total_raw,
        grand_total_formatted: format_zero_or_raw(fmt, total_raw),
        effective_total_raw: total_raw,
        effective_total_formatted: format_zero_or_raw(fmt, total_raw),
        overflow_raw: 0,
        overflow_formatted: None,
        has_minus_one,
        agility,
        weight_ratio,
        toughness: Some(total_tough),
        toughness_grade: Some(t_grade),
        toughness_potential: Some(total_tough_pot),
        toughness_planned: plan.planned,
        scroll_toughness_target: plan.scroll_target,
        scroll_toughness_max: plan.scroll_max,
        replaces_scroll_toughness: false,
        toughness_potential_grade: Some(t_pot_grade),
        toughness_met,
        action_count: 0,
        active_sets,
        slots: slots_out,
        threshold_met: None,
        secondary_total_raw: None,
        secondary_total_formatted: None,
        secondary_external_raw: None,
        secondary_external_formatted: None,
        secondary_grand_total_raw: None,
        secondary_grand_total_formatted: None,
        target_totals: Vec::new(),
    }
}

#[derive(Clone)]
struct InvCand<'a> {
    item: &'a InventoryItem,
    uid_key: u64, // unique key (uid for non-scrolls, slot_index + 1<<32 for scrolls)
    native_set_idx: Option<usize>, // index in relevant_sets if item natively belongs to one
    temper_grace_to: Option<usize>, // if grace-tempered into a relevant grace
    has_minus_one: bool,
    current_raw: i32,
    final_raw: i32,
    source_tag: &'static str,
    temper_hint: Option<String>,
    weight_tenths: u32,
    toughness: u32,
    toughness_temper_bonus: u32,
    eff_toughness: u32,
}

impl<'a> InvCand<'a> {
    fn effective_set(&self) -> Option<usize> {
        self.temper_grace_to.or(self.native_set_idx)
    }
    fn action_cost(&self) -> usize {
        usize::from(self.temper_hint.is_some()) + usize::from(self.temper_grace_to.is_some())
    }
}

// Count a slot only once even when it has multiple eligible items from a set.
fn remaining_set_pieces<T>(
    set_count: usize,
    slots: &[Vec<T>; 11],
    effective_set: impl Fn(&T) -> Option<usize>,
) -> Vec<[usize; 12]> {
    let mut remaining = vec![[0; 12]; set_count];
    for (s, candidates) in slots.iter().enumerate().rev() {
        for si in candidates.iter().filter_map(&effective_set) {
            remaining[si][s] = 1;
        }
        for counts in &mut remaining {
            counts[s] += counts[s + 1];
        }
    }
    remaining
}

fn upper_set_bonus<I: IntoIterator<Item = (usize, i32)>>(
    sets: impl IntoIterator<Item = I>,
    counts: &[usize],
    remaining_pieces: &[[usize; 12]],
    slot: usize,
    m1: bool,
) -> i32 {
    let rem = 11 - slot;
    // Each set may contribute one cumulative tier. A cheaper tier can leave
    // enough slots for another set even if its highest tier is reachable.
    let mut dp = [0i32; 12];
    for (si, tiers) in sets.into_iter().enumerate() {
        let prev = dp;
        for (pieces, value) in tiers {
            let required = pieces.saturating_sub(usize::from(m1)).max(1);
            let cost = required.saturating_sub(counts[si]);
            if cost > remaining_pieces[si][slot] {
                break;
            }
            for cap in cost..=rem {
                dp[cap] = dp[cap].max(prev[cap - cost] + value);
            }
        }
    }
    dp[rem]
}

#[allow(clippy::too_many_arguments)]
fn solve_inventory<'a>(
    snapshot: &'a SaveSnapshot,
    req: &StatCapRequest,
    allow_temper: bool,
    allow_grace_temper: bool,
    target_prefixes: &HashSet<u16>,
    fmt: &str,
    relevant_sets: &[RelevantSet<'_>],
    catalog: &GameCatalog,
    temper_rules: &TemperRules,
    scroll_rules: &ScrollRules,
    stamina: u32,
    weight_limit: u32,
    max_weight: u32,
    min_toughness: u32,
) -> StatCapBuildResult {
    let rel_idx_by_name: HashMap<&str, usize> = relevant_sets
        .iter()
        .enumerate()
        .map(|(i, s)| (s.def.name.as_str(), i))
        .collect();
    let temperable_grace_indices: Vec<usize> = relevant_sets
        .iter()
        .enumerate()
        .filter(|(_, s)| s.def.is_grace && !is_restricted_grace(&s.def.name))
        .map(|(i, _)| i)
        .collect();

    let mut slot_cands: [Vec<InvCand<'_>>; 11] = std::array::from_fn(|_| Vec::new());

    // Build pinned slot lookup (accepts both stat-cap keys like "body"/"accessory_1" and workshop keys like "chest"/"acc_1")
    let pinned_uid_for_slot = |slot_idx: usize| -> Option<u32> {
        let key = STYLE_SLOTS[slot_idx].0;
        req.pinned_slots.get(key).copied().or_else(|| match key {
            "body" => req.pinned_slots.get("chest").copied(),
            "accessory_1" => req.pinned_slots.get("acc_1").copied(),
            "accessory_2" => req.pinned_slots.get("acc_2").copied(),
            _ => None,
        })
    };
    let pinned_scroll = req
        .pinned_scroll_key
        .as_deref()
        .filter(|s| !s.is_empty());

    for item in &snapshot.items {
        if item.kind == ItemKind::SoulCore {
            continue;
        }
        let item_scroll_key = (item.location == ItemLocation::Scrolls).then(|| scroll_stable_key(item));
        {
            if req.location == "backpack"
                && !matches!(item.location, ItemLocation::Backpack | ItemLocation::Scrolls)
            {
                continue;
            }
            if req.locked_only && !item.locked && item.location != ItemLocation::Scrolls {
                continue;
            }
            if item.rarity < req.min_rarity && item.location != ItemLocation::Scrolls {
                continue;
            }
            if item.location == ItemLocation::Scrolls && (item.scroll_unlocked != Some(true)
                || ((req.toughness == "AA" || req.agility == "AA") && !item_has_ultimate_stamina(item))) {
                continue;
            }
            if req.stat_mode == "fit_current" && !item_meets_stats(item, &req.attributes) {
                continue;
            }
        }
        let Some(base_slot) = slot_for_inventory_item(item, temper_rules) else {
            continue;
        };
        if base_slot != SCROLL_SLOT && !style_matches(item.style_hint, req.style) {
            continue;
        }

        let (cur_raw, cur_tag) = current_target_stat_on_item(item, target_prefixes);
        let mut fin_raw = cur_raw;
        let mut fin_tag = cur_tag;
        let mut temper_hint: Option<String> = None;

        if allow_temper && base_slot != SCROLL_SLOT {
            if let Some((t_val, t_tag)) =
                best_normal_temper_for_live_item(item, target_prefixes, temper_rules)
            {
                if t_val > fin_raw {
                    fin_raw = t_val;
                    fin_tag = t_tag;
                    temper_hint = Some(format!(
                        "锻造铺加工 → {} {}",
                        req.effect_name,
                        format_raw(fmt, t_val)
                    ));
                }
            }
        }

        let active_set = item_active_set_name(item);
        let native_set_idx = active_set.and_then(|n| rel_idx_by_name.get(n).copied());
        let minus_one = item_has_minus_one(item);
        let weight_tenths = if (HEAD_SLOT..=FEET_SLOT).contains(&base_slot) || base_slot == ACC1_SLOT {
            u32::from(
                item.base_weight_tenths
                    .or_else(|| {
                        catalog
                            .items
                            .get(&item.item_id)
                            .and_then(|d| d.effective_weight_tenths(item.rarity))
                    })
                    .unwrap_or(0),
            )
        } else {
            0
        };
        let target_is_toughness = target_prefixes.contains(&TOUGHNESS_PREFIX);
        let extra_used = usize::from(temper_hint.is_some() && !target_is_toughness);
        let (toughness, toughness_temper_bonus) =
            item_toughness_values(item, base_slot, catalog, extra_used);
        // 目标本身是坚忍度时，加工已计入得分，不能再用同一个槽补档。
        let toughness = if target_is_toughness && (HEAD_SLOT..=FEET_SLOT).contains(&base_slot) {
            toughness + (fin_raw - cur_raw).max(0) as u32
        } else { toughness };
        let toughness_temper_bonus = if !target_is_toughness && toughness_temper_bonus > 0 && allow_temper && req.allow_toughness_temper {
            armor_menu_toughness(item, temper_rules, snapshot)
        } else { 0 };
        let eff_toughness = if allow_temper && req.allow_toughness_temper {
            toughness + toughness_temper_bonus
        } else {
            toughness
        };
        let uid_key = if base_slot == SCROLL_SLOT {
            (1u64 << 32) | (item.slot_index as u64)
        } else {
            u64::from(item.uid)
        };

        let make_variants = |c_base: InvCand<'a>, dest: &mut Vec<InvCand<'a>>| {
            dest.push(c_base.clone());
            if allow_grace_temper && is_temperable_grace_item(item) {
                for &gi in &temperable_grace_indices {
                    if c_base.native_set_idx == Some(gi) {
                        continue;
                    }
                    let mut v = c_base.clone();
                    v.temper_grace_to = Some(gi);
                    dest.push(v);
                }
            }
        };

        if base_slot == 0 {
            let pin0 = pinned_uid_for_slot(0);
            let pin1 = pinned_uid_for_slot(SUB_WEAPON_SLOT);
            let allowed_main = match pin0 {
                Some(p) => item.uid == p && main_weapon_enhanced_art_ok(item, req)
                    && req.main_weapon_category.as_deref().is_none_or(|c| c.is_empty() || c == "all" || item.category == c),
                None => {
                    pin1 != Some(item.uid)
                        && req
                            .main_weapon_category
                            .as_deref()
                            .is_none_or(|c| c.is_empty() || c == "all" || item.category == c)
                        && main_weapon_enhanced_art_ok(item, req)
                }
            };
            if allowed_main {
                let c = InvCand {
                    item,
                    uid_key,
                    native_set_idx,
                    temper_grace_to: None,
                    has_minus_one: minus_one,
                    current_raw: cur_raw,
                    final_raw: fin_raw,
                    source_tag: fin_tag,
                    temper_hint: temper_hint.clone(),
                    weight_tenths: 0,
                    toughness,
                    toughness_temper_bonus: 0,
                    eff_toughness: toughness,
                };
                make_variants(c, &mut slot_cands[0]);
            }
            // Sub weapon: passive effect inactive, only set/grace counts!
            let allowed_sub = match pin1 {
                Some(p) => item.uid == p,
                None => pin0 != Some(item.uid),
            };
            if allowed_sub {
                let c_sub = InvCand {
                    item,
                    uid_key,
                    native_set_idx,
                    temper_grace_to: None,
                    has_minus_one: minus_one,
                    current_raw: 0,
                    final_raw: 0,
                    source_tag: "仅凑套装",
                    temper_hint: None,
                    weight_tenths: 0,
                    toughness: 0,
                    toughness_temper_bonus: 0,
                    eff_toughness: 0,
                };
                make_variants(c_sub, &mut slot_cands[SUB_WEAPON_SLOT]);
            }
        } else if base_slot == ACC1_SLOT {
            let pin_a1 = pinned_uid_for_slot(ACC1_SLOT);
            let pin_a2 = pinned_uid_for_slot(ACC2_SLOT);
            let c = InvCand {
                item,
                uid_key,
                native_set_idx,
                temper_grace_to: None,
                has_minus_one: minus_one,
                current_raw: cur_raw,
                final_raw: fin_raw,
                source_tag: fin_tag,
                temper_hint,
                weight_tenths,
                toughness,
                toughness_temper_bonus: 0,
                eff_toughness: toughness,
            };
            if pin_a1.map_or(pin_a2 != Some(item.uid), |p| item.uid == p) {
                slot_cands[ACC1_SLOT].push(c.clone());
            }
            if pin_a2.map_or(pin_a1 != Some(item.uid), |p| item.uid == p) {
                slot_cands[ACC2_SLOT].push(c);
            }
        } else if base_slot == SCROLL_SLOT {
            let allowed_scroll = pinned_scroll
                .map_or(true, |ps| item_scroll_key.as_deref() == Some(ps));
            if allowed_scroll {
                for mode in scroll_plan::modes(scroll_rules, Some(item), &[target_prefixes], req, allow_temper) {
                    let value = mode.values[0];
                    let improved = value > cur_raw;
                    let c = InvCand {
                        item, uid_key, native_set_idx, temper_grace_to: None, has_minus_one: minus_one,
                        current_raw: cur_raw, final_raw: value,
                        source_tag: if improved { "绘卷" } else { cur_tag },
                        temper_hint: improved.then(|| format!("绘卷洗词条 → {} {}", req.effect_name, format_raw(fmt, value))),
                        weight_tenths,
                        toughness: mode.toughness,
                        toughness_temper_bonus: mode.bonus,
                        eff_toughness: mode.toughness + mode.bonus,
                    };
                    make_variants(c, &mut slot_cands[SCROLL_SLOT]);
                }
            }
        } else {
            let pin_s = pinned_uid_for_slot(base_slot);
            if pin_s.map_or(true, |p| item.uid == p) {
                let c = InvCand {
                    item,
                    uid_key,
                    native_set_idx,
                    temper_grace_to: None,
                    has_minus_one: minus_one,
                    current_raw: cur_raw,
                    final_raw: fin_raw,
                    source_tag: fin_tag,
                    temper_hint,
                    weight_tenths,
                    toughness,
                    toughness_temper_bonus,
                    eff_toughness,
                };
                make_variants(c, &mut slot_cands[base_slot]);
            }
        }
    }

    // Prune each slot to top-K per (effective_set, has_minus_one) — K=2 for paired slots (weapons/accessories), K=1 for single armor/ranged/scroll
    // (When agility or toughness is constrained on armor, keep Pareto frontier points per group.)
    for s in 0..11 {
        let need_pair = matches!(s, 0 | SUB_WEAPON_SLOT | ACC1_SLOT | ACC2_SLOT);
        let armor_wt = (HEAD_SLOT..=FEET_SLOT).contains(&s) && max_weight < u32::MAX;
        let armor_tough = (HEAD_SLOT..=FEET_SLOT).contains(&s) && min_toughness > 0;
        // Equal scores must visit the same sets first even when search stops early.
        let mut groups: BTreeMap<_, Vec<InvCand<'_>>> = BTreeMap::new();
        for c in slot_cands[s].drain(..) {
            // 坚忍度有下限时，不能让高阶绘卷淘汰唯一能达标的低阶绘卷。
            let scroll_toughness = (s == SCROLL_SLOT && min_toughness > 0).then_some((c.toughness, c.eff_toughness));
            groups
                .entry((c.effective_set(), c.has_minus_one, scroll_toughness))
                .or_default()
                .push(c);
        }
        let mut pruned = Vec::new();
        for (_, mut list) in groups {
            list.sort_by(|a, b| {
                b.final_raw
                    .cmp(&a.final_raw)
                    .then_with(|| compare_scrolls(s, a.item, b.item, req.toughness == "AA"))
                    .then_with(|| a.action_cost().cmp(&b.action_cost()))
                    .then_with(|| {
                        if armor_tough {
                            b.eff_toughness.cmp(&a.eff_toughness)
                        } else {
                            std::cmp::Ordering::Equal
                        }
                    })
                    .then_with(|| a.weight_tenths.cmp(&b.weight_tenths))
                    .then_with(|| b.item.rarity.cmp(&a.item.rarity))
                    .then_with(|| b.item.plus_value.cmp(&a.item.plus_value))
            });
            if armor_wt || armor_tough {
                let cap = if armor_wt && armor_tough { 5 } else { 3 };
                let mut kept: Vec<InvCand<'_>> = Vec::new();
                for c in list {
                    let dom = kept.iter().any(|k| {
                        k.final_raw >= c.final_raw
                            && (!armor_wt || k.weight_tenths <= c.weight_tenths)
                            && (!armor_tough || k.eff_toughness >= c.eff_toughness)
                    });
                    if !dom {
                        kept.push(c);
                        if kept.len() >= cap {
                            break;
                        }
                    }
                }
                pruned.extend(kept);
            } else {
                let cap = if need_pair { 2 } else { 1 };
                let mut seen_uids = HashSet::new();
                for c in list {
                    if seen_uids.insert(c.uid_key) {
                        pruned.push(c);
                        if seen_uids.len() >= cap {
                            break;
                        }
                    }
                }
            }
        }
        pruned.sort_by(|a, b| {
            b.final_raw
                .cmp(&a.final_raw)
                .then_with(|| b.effective_set().is_some().cmp(&a.effective_set().is_some()))
                .then_with(|| b.has_minus_one.cmp(&a.has_minus_one))
                .then_with(|| {
                    if armor_tough {
                        b.eff_toughness.cmp(&a.eff_toughness)
                    } else {
                        std::cmp::Ordering::Equal
                    }
                })
                .then_with(|| compare_scrolls(s, a.item, b.item, req.toughness == "AA"))
                .then_with(|| a.action_cost().cmp(&b.action_cost()))
        });
        slot_cands[s] = pruned;
    }

    // Branch-and-bound over all 11 slots!
    // To guarantee optimal set synergy AND stat sum, we compute an exact upper bound on remaining set bonuses + remaining slot stat.
    let mut suffix_stat = [0i32; 12];
    let mut suffix_wt = [0u32; 12];
    let mut suffix_tough = [0u32; 12];
    for s in (0..11).rev() {
        let ms = slot_cands[s].iter().map(|c| c.final_raw).max().unwrap_or(0);
        let mw = slot_cands[s]
            .iter()
            .map(|c| c.weight_tenths)
            .min()
            .unwrap_or(0);
        let mt = slot_cands[s]
            .iter()
            .map(|c| c.eff_toughness)
            .max()
            .unwrap_or(0);
        suffix_stat[s] = suffix_stat[s + 1] + ms;
        suffix_wt[s] = suffix_wt[s + 1] + mw;
        suffix_tough[s] = suffix_tough[s + 1] + mt;
    }

    let remaining_pieces = remaining_set_pieces(relevant_sets.len(), &slot_cands, InvCand::effective_set);
    let any_minus_one_suffix: [bool; 12] = {
        let mut arr = [false; 12];
        for s in (0..11).rev() {
            arr[s] = arr[s + 1] || slot_cands[s].iter().any(|c| c.has_minus_one);
        }
        arr
    };

    // Top 2 distinct-species Yang Seat Soul Cores from inventory (respecting pinned yang_1 / yang_2)
    let pin_y1 = req.pinned_slots.get("yang_1").copied();
    let pin_y2 = req.pinned_slots.get("yang_2").copied();
    type ScEntry<'b> = (&'b InventoryItem, i32, i32, &'static str, Option<String>, u32);
    let mut sc_list: Vec<ScEntry<'_>> = Vec::new();
    for item in &snapshot.items {
        if item.kind != ItemKind::SoulCore {
            continue;
        }
        {
            if req.location == "backpack" && item.location != ItemLocation::Backpack {
                continue;
            }
            if req.locked_only && !item.locked {
                continue;
            }
            if item.rarity < req.min_rarity {
                continue;
            }
        }
        let (cur_raw, cur_tag) = current_target_stat_on_item(item, target_prefixes);
        let mut fin_raw = cur_raw;
        let mut fin_tag = cur_tag;
        let mut hint = None;
        if allow_temper {
            if let Some((rv, rtag)) = best_reroll_for_live_soul_core(item, target_prefixes, temper_rules)
            {
                if rv > fin_raw {
                    fin_raw = rv;
                    fin_tag = rtag;
                    hint = Some(format!(
                        "神社重洗 → {} {}",
                        req.effect_name,
                        format_raw(fmt, rv)
                    ));
                }
            }
        }
        let (editable, fixed, movable) = core_toughness_slots(item, req.attributes[6], temper_rules);
        let replaces = hint.is_some() && editable == 1 && movable > 0 && !target_prefixes.contains(&TOUGHNESS_PREFIX);
        if replaces && min_toughness > 0 {
            sc_list.push((item, cur_raw, cur_raw, cur_tag, None, fixed + movable));
        }
        let tough = if replaces { fixed } else { fixed + movable };
        sc_list.push((item, cur_raw, fin_raw, fin_tag, hint, tough));
    }
    sc_list.sort_by(|a, b| {
        b.2.cmp(&a.2)
            .then_with(|| a.4.is_some().cmp(&b.4.is_some()))
            .then_with(|| b.0.rarity.cmp(&a.0.rarity))
            .then_with(|| b.0.level.cmp(&a.0.level))
    });
    // Within one toughness band only the two best distinct species can be needed.
    let mut buckets = HashMap::<u32, Vec<_>>::new();
    sc_list.retain(|c| {
        if pin_y1 == Some(c.0.uid) || pin_y2 == Some(c.0.uid) || req.current_core(c.0.uid) { return true; }
        let bonus = if min_toughness > 0 { c.5 } else { 0 };
        let species = buckets.entry(bonus).or_default();
        if species.len() == 2 || species.contains(&c.0.item_id) { return false; }
        species.push(c.0.item_id);
        true
    });
    let seats = |pin: Option<u32>| {
        let mut pool = sc_list.iter().filter(|e| pin.is_none_or(|uid| e.0.uid == uid))
            .map(Some).collect::<Vec<_>>();
        if pin.is_none() || pool.is_empty() { pool.push(None); }
        pool
    };
    let mut pairs = Vec::new();
    let y2_pool = seats(pin_y2);
    for a in seats(pin_y1) {
        for &b in &y2_pool {
            if a.zip(b).is_some_and(|(x,y)| x.0.item_id == y.0.item_id) { continue; }
            let pair = [a,b];
            let tough = pair.iter().flatten().map(|c| c.5).sum::<u32>();
            let value = pair.iter().flatten().map(|c| c.2).sum::<i32>();
            let cost = pair.iter().flatten().filter(|c| c.4.is_some()).count();
            let changes = req.yang_change_cost(pair.map(|entry| entry.map(|c| c.0.uid)));
            pairs.push((pair, tough, value, changes, cost));
        }
    }
    if pairs.is_empty() { pairs.push(([None,None],0,0,0,0)); }
    pairs.sort_by_key(|p| (std::cmp::Reverse(p.2), p.3, p.4));
    let core_values = pairs.iter().map(|p| (p.1, p.2, p.3, p.4)).collect::<Vec<_>>();

    struct InvSolver<'a> {
        required: [bool; 11],
        core_values: &'a [(u32, i32, usize, usize)],
        best_pair: usize,
        toughness_sets: Vec<(&'a str, usize, u32)>,
        slot_cands: &'a [Vec<InvCand<'a>>; 11],
        relevant_sets: &'a [RelevantSet<'a>],
        remaining_pieces: &'a [[usize; 12]],
        suffix_stat: [i32; 12],
        suffix_wt: [u32; 12],
        suffix_tough: [u32; 12],
        any_minus_one_suffix: [bool; 12],
        max_weight: u32,
        min_toughness: u32,
        best_total: i32,
        best_actions: usize,
        best_scroll: bool,
        best_choice: [Option<usize>; 11],
        best_wt: u32,
        cur_choice: [Option<usize>; 11],
        counts: Vec<usize>,
        budget: usize,
        nodes: usize,
    }

    impl<'a> InvSolver<'a> {
        fn dfs(
            &mut self,
            slot: usize,
            stat_sum: i32,
            weight: u32,
            tough: u32,
            has_m1: bool,
            actions: usize,
        ) {
            self.nodes += 1;
            if self.nodes > self.budget {
                return;
            }
            if weight + self.suffix_wt[slot] > self.max_weight {
                return;
            }
            if tough + self.suffix_tough[slot] < self.min_toughness {
                return;
            }
            let set_limit = upper_set_bonus(
                self.relevant_sets.iter().map(|set| set.tiers.iter().map(|&(n, v, _)| (n, v))),
                &self.counts, self.remaining_pieces, slot,
                has_m1 || self.any_minus_one_suffix[slot],
            );
            let ub = stat_sum + self.suffix_stat[slot] + set_limit + self.core_values[0].1;
            if ub < self.best_total || (ub == self.best_total &&
                (false, self.core_values[0].2, actions) >= (self.best_scroll, self.core_values[self.best_pair].2, self.best_actions)) {
                return;
            }
            if slot == 11 {
                let scroll_gain = self.cur_choice[SCROLL_SLOT]
                    .map_or(0, |i| self.slot_cands[SCROLL_SLOT][i].toughness_temper_bonus);
                let mut actual = tough - scroll_gain;
                if actual < self.min_toughness {
                    for &(name, pieces, bonus) in &self.toughness_sets {
                        let count = self.cur_choice.iter().enumerate().filter(|(s, i)| i.is_some_and(|ci| {
                            let c = &self.slot_cands[*s][ci];
                            c.temper_grace_to.is_none() && item_active_set_name(c.item) == Some(name)
                        })).count();
                        if count > 0 && count + usize::from(has_m1) >= pieces { actual += bonus; }
                    }
                }
                // 已按属性、换位、加工量排序。同属性先找不必洗卷的组合。
                let Some((mut pair, first)) = self.core_values.iter().enumerate()
                    .find(|(_, p)| actual + p.0 + scroll_gain >= self.min_toughness) else { return };
                if actual + first.0 < self.min_toughness {
                    if let Some(offset) = self.core_values[pair..].iter().take_while(|p| p.1 == first.1)
                        .position(|p| actual + p.0 >= self.min_toughness) {
                        pair += offset;
                    }
                }
                let (core, value, changes, cost) = self.core_values[pair];
                let wash_scroll = actual + core < self.min_toughness;
                let actions = actions + cost;
                let mut set_b = 0i32;
                for (si, set) in self.relevant_sets.iter().enumerate() {
                    let (_, b, _) = eval_set_bonus(set, self.counts[si], has_m1);
                    set_b += b;
                }
                let total = stat_sum + set_b + value;
                if total > self.best_total || (total == self.best_total &&
                    (wash_scroll, changes, actions) < (self.best_scroll, self.core_values[self.best_pair].2, self.best_actions)) {
                    self.best_total = total;
                    self.best_pair = pair;
                    self.best_scroll = wash_scroll;
                    self.best_actions = actions;
                    self.best_choice = self.cur_choice;
                    self.best_wt = weight;
                }
                return;
            }

            let cands = &self.slot_cands[slot];
            if cands.is_empty() {
                if self.required[slot] { return; }
                self.cur_choice[slot] = None;
                self.dfs(slot + 1, stat_sum, weight, tough, has_m1, actions);
                return;
            }

            for (ci, c) in cands.iter().enumerate() {
                // Prevent duplicate UID across main/sub weapon or acc1/acc2
                if slot == SUB_WEAPON_SLOT {
                    if let Some(m_idx) = self.cur_choice[0] {
                        if self.slot_cands[0][m_idx].uid_key == c.uid_key {
                            continue;
                        }
                    }
                } else if slot == ACC2_SLOT {
                    if let Some(a_idx) = self.cur_choice[ACC1_SLOT] {
                        if self.slot_cands[ACC1_SLOT][a_idx].uid_key == c.uid_key {
                            continue;
                        }
                    }
                }
                let next_w = weight + c.weight_tenths;
                if next_w + self.suffix_wt[slot + 1] > self.max_weight {
                    continue;
                }
                let next_t = tough + c.eff_toughness;
                if next_t + self.suffix_tough[slot + 1] < self.min_toughness {
                    continue;
                }
                let eff_set = c.effective_set();
                if let Some(si) = eff_set {
                    self.counts[si] += 1;
                }
                self.cur_choice[slot] = Some(ci);
                self.dfs(
                    slot + 1,
                    stat_sum + c.final_raw,
                    next_w,
                    next_t,
                    has_m1 || c.has_minus_one,
                    actions + c.action_cost(),
                );
                if let Some(si) = eff_set {
                    self.counts[si] -= 1;
                }
            }

            // Allow leaving slot empty if all candidates fail agility/toughness or duplicate constraint
            if self.best_total < 0 && !self.required[slot] && tough + self.suffix_tough[slot + 1] >= self.min_toughness {
                self.cur_choice[slot] = None;
                self.dfs(slot + 1, stat_sum, weight, tough, has_m1, actions);
            }
        }
    }

    let required = std::array::from_fn(|s| if s == SCROLL_SLOT {
        pinned_scroll.is_some() || req.toughness == "AA" || req.agility == "AA"
    } else { pinned_uid_for_slot(s).is_some() || (s == 0 && requires_main(req)) });
    let toughness_sets: Vec<_> = catalog.sets.iter().flat_map(|set| set.bonuses.iter()
        .filter(|b| b.prefix == TOUGHNESS_PREFIX)
        .map(|b| (set.name.as_str(), b.pieces as usize, b.raw_value))).collect();
    let extra = core_values.iter().map(|p| p.0).max().unwrap_or(0)
        + toughness_sets.iter().map(|t| t.2).sum::<u32>();
    for bound in &mut suffix_tough { *bound += extra; }
    let mut solver = InvSolver {
        required,
        core_values: &core_values,
        best_pair: 0,
        toughness_sets,
        slot_cands: &slot_cands,
        relevant_sets,
        remaining_pieces: &remaining_pieces,
        suffix_stat,
        suffix_wt,
        suffix_tough,
        any_minus_one_suffix,
        max_weight,
        min_toughness: min_toughness.saturating_sub(req.clan_toughness.min(99)),
        best_total: -1,
        best_actions: usize::MAX,
        best_scroll: true,
        best_choice: [None; 11],
        best_wt: 0,
        cur_choice: [None; 11],
        counts: vec![0; relevant_sets.len()],
        budget: req.search_budget.clamp(120_000, 960_000),
        nodes: 0,
    };
    solver.dfs(0, 0, 0, 0, false, 0);
    let truncated = solver.nodes > solver.budget;
    if solver.best_total < 0 && min_toughness > 0 {
        solver.min_toughness = 0;
        solver.nodes = 0;
        solver.dfs(0, 0, 0, 0, false, 0);
    }

    let chosen_sc = pairs[solver.best_pair].0;
    // Build output result
    let mut set_counts: HashMap<usize, usize> = HashMap::new();
    let mut chosen_set_names: Vec<Option<String>> = Vec::with_capacity(11);
    let mut has_minus_one = false;
    let mut from_gear = 0i32;
    let mut from_scroll = 0i32;
    let mut action_count = 0usize;
    let mut slots_out = Vec::with_capacity(13);
    let mut gear_tough = 0u32;
    let mut slot_temper_bonuses = [0u32; 11];
    let mut has_ult_stamina = false;
    let mut target_gain = 0;
    let mut replaced_toughness = 0;

    for s in 0..11 {
        if let Some(ci) = solver.best_choice[s] {
            let c = &slot_cands[s][ci];
            if c.has_minus_one {
                has_minus_one = true;
            }
            if let Some(si) = c.effective_set() {
                *set_counts.entry(si).or_default() += 1;
            }
            gear_tough += c.toughness;
            if s == SCROLL_SLOT {
                let before = item_affix_toughness(c.item);
                replaced_toughness = before.saturating_sub(c.toughness);
                target_gain += c.toughness.saturating_sub(before);
            } else if (HEAD_SLOT..=FEET_SLOT).contains(&s) {
                target_gain += if target_prefixes.contains(&TOUGHNESS_PREFIX) { (c.final_raw - c.current_raw).max(0) as u32 } else { 0 };
            }
            slot_temper_bonuses[s] = c.toughness_temper_bonus;
            if s != SUB_WEAPON_SLOT && item_has_ultimate_stamina(c.item) {
                has_ult_stamina = true;
            }
            let grace_from = c.temper_grace_to.and_then(|_| c.item.grace_name.clone());
            let grace_to = c.temper_grace_to.map(|gi| relevant_sets[gi].def.name.clone());
            let mut hints = Vec::new();
            if let (Some(gf), Some(gt)) = (&grace_from, &grace_to) {
                hints.push(format!("洗恩宠：{gf} → {gt}"));
                action_count += 1;
            }
            if let Some(th) = &c.temper_hint {
                hints.push(th.clone());
                action_count += 1;
            }
            let action_hint = (!hints.is_empty()).then(|| hints.join("；"));
            let set_name = grace_to
                .clone()
                .or_else(|| item_active_set_name(c.item).map(str::to_string));
            chosen_set_names.push(set_name.clone());

            if s == SCROLL_SLOT {
                from_scroll += c.final_raw;
            } else {
                from_gear += c.final_raw;
            }
            let planner = if s == SCROLL_SLOT {
                Some("scroll".to_string())
            } else if matches!(
                c.item.kind,
                ItemKind::MeleeWeapon | ItemKind::RangedWeapon | ItemKind::Armor | ItemKind::Accessory
            ) {
                Some("equipment".to_string())
            } else {
                None
            };
            slots_out.push(StatCapSlotContribution {
                slot_key: STYLE_SLOTS[s].0.to_string(),
                slot_label: STYLE_SLOTS[s].1.to_string(),
                item_uid: Some(c.item.uid),
                item_id: Some(c.item.item_id),
                item_name: c.item.name.clone(),
                item_rarity: Some(c.item.rarity),
                item_level: Some(c.item.level),
                item_plus: (c.item.plus_value > 0).then_some(c.item.plus_value),
                set_name,
                current_raw: c.current_raw,
                current_formatted: format_zero_or_raw(fmt, c.current_raw),
                final_raw: c.final_raw,
                final_formatted: format_zero_or_raw(fmt, c.final_raw),
                source_tag: c.source_tag.to_string(),
                action_hint,
                grace_from,
                grace_to,
                can_open_planner: planner,
                scroll_stable_key: (s == SCROLL_SLOT).then(|| scroll_stable_key(c.item)),
                is_pinned: if s == SCROLL_SLOT {
                    pinned_scroll == Some(scroll_stable_key(c.item).as_str())
                } else {
                    pinned_uid_for_slot(s) == Some(c.item.uid)
                },
                secondary_final_raw: None,
                secondary_final_formatted: None,
                secondary_source_tag: None,
                target_contributions: Vec::new(),
            });
        } else {
            chosen_set_names.push(None);
            slots_out.push(StatCapSlotContribution {
                slot_key: STYLE_SLOTS[s].0.to_string(),
                slot_label: STYLE_SLOTS[s].1.to_string(),
                item_uid: None,
                item_id: None,
                item_name: "（空缺）".to_string(),
                item_rarity: None,
                item_level: None,
                item_plus: None,
                set_name: None,
                current_raw: 0,
                current_formatted: format_zero_or_raw(fmt, 0),
                final_raw: 0,
                final_formatted: format_zero_or_raw(fmt, 0),
                source_tag: "无".to_string(),
                action_hint: None,
                grace_from: None,
                grace_to: None,
                can_open_planner: None,
                scroll_stable_key: None,
                is_pinned: false,
                secondary_final_raw: None,
                secondary_final_formatted: None,
                secondary_source_tag: None,
                target_contributions: Vec::new(),
            });
        }
    }

    let mut from_sc = 0i32;
    let mut sc_tough = 0u32;
    for (idx, (key, label)) in [("yang_1", "阳之座 1"), ("yang_2", "阳之座 2")]
        .iter()
        .enumerate()
    {
        if let Some((item, cur_raw, fin_raw, tag, hint, tough)) = chosen_sc[idx].as_ref() {
            from_sc += *fin_raw;
            sc_tough += *tough;
            if item_has_ultimate_stamina(item) {
                has_ult_stamina = true;
            }
            if hint.is_some() {
                action_count += 1;
            }
            let pinned_sc = if idx == 0 { pin_y1 } else { pin_y2 } == Some(item.uid);
            slots_out.push(StatCapSlotContribution {
                slot_key: (*key).to_string(),
                slot_label: (*label).to_string(),
                item_uid: Some(item.uid),
                item_id: Some(item.item_id),
                item_name: item.name.clone(),
                item_rarity: Some(item.rarity),
                item_level: Some(item.level),
                item_plus: None,
                set_name: None,
                current_raw: *cur_raw,
                current_formatted: format_zero_or_raw(fmt, *cur_raw),
                final_raw: *fin_raw,
                final_formatted: format_zero_or_raw(fmt, *fin_raw),
                source_tag: (*tag).to_string(),
                action_hint: hint.clone(),
                grace_from: None,
                grace_to: None,
                can_open_planner: Some("soul_core".to_string()),
                scroll_stable_key: None,
                is_pinned: pinned_sc,
                secondary_final_raw: None,
                secondary_final_formatted: None,
                secondary_source_tag: None,
                target_contributions: Vec::new(),
            });
        } else {
            chosen_set_names.push(None);
            slots_out.push(StatCapSlotContribution {
                slot_key: (*key).to_string(),
                slot_label: (*label).to_string(),
                item_uid: None,
                item_id: None,
                item_name: "（空缺）".to_string(),
                item_rarity: None,
                item_level: None,
                item_plus: None,
                set_name: None,
                current_raw: 0,
                current_formatted: format_zero_or_raw(fmt, 0),
                final_raw: 0,
                final_formatted: format_zero_or_raw(fmt, 0),
                source_tag: "无".to_string(),
                action_hint: None,
                grace_from: None,
                grace_to: None,
                can_open_planner: None,
                scroll_stable_key: None,
                is_pinned: false,
                secondary_final_raw: None,
                secondary_final_formatted: None,
                secondary_source_tag: None,
                target_contributions: Vec::new(),
            });
        }
    }

    let mut active_sets = Vec::new();
    let mut from_sets = 0i32;
    let mut sorted_sets: Vec<(usize, usize)> = set_counts.into_iter().collect();
    sorted_sets.sort_by(|a, b| b.1.cmp(&a.1));
    for (si, pieces) in sorted_sets {
        let (eff, bonus_raw, tier_details) =
            eval_set_bonus(&relevant_sets[si], pieces, has_minus_one);
        if bonus_raw > 0 {
            from_sets += bonus_raw;
            active_sets.push(StatCapSetActivation {
                set_name: relevant_sets[si].def.name.clone(),
                is_grace: relevant_sets[si].def.is_grace,
                pieces,
                effective_pieces: eff,
                bonus_raw,
                bonus_formatted: format_raw(fmt, bonus_raw),
                tier_details,
                secondary_bonus_raw: None,
                secondary_bonus_formatted: None,
                target_bonuses: Vec::new(),
            });
        }
    }
    active_sets.sort_by(|a, b| b.bonus_raw.cmp(&a.bonus_raw));

    let total_raw = from_sets + from_gear + from_scroll + from_sc;
    let set_name_refs: Vec<Option<&str>> = chosen_set_names.iter().map(|s| s.as_deref()).collect();
    let set_tough = compute_set_toughness_bonus(&set_name_refs, has_minus_one, catalog);
    let total_tough = gear_tough + req.clan_toughness.min(99) + sc_tough + set_tough;
    let total_temper_bonus: u32 = slot_temper_bonuses.iter().sum();
    let total_tough_pot = total_tough + total_temper_bonus;
    let scroll = solver.best_choice[SCROLL_SLOT].map(|i| slot_cands[SCROLL_SLOT][i].item);
    let plan = plan_toughness(&mut slots_out, &slot_temper_bonuses, total_tough, min_toughness, scroll_rules, scroll);
    let current_tough = total_tough + replaced_toughness - target_gain;
    action_count += plan.actions;
    let can_reach_aa = stamina >= 150 && has_ult_stamina;
    let (agility, weight_ratio) = agility_from_weight(solver.best_wt, weight_limit, can_reach_aa);
    let t_grade = toughness_grade(current_tough, can_reach_aa);
    let t_pot_grade = toughness_grade(total_tough_pot, can_reach_aa);
    let eff_total_tough = if allow_temper && req.allow_toughness_temper {
        total_tough_pot
    } else {
        total_tough
    };
    let toughness_met = (min_toughness > 0).then_some(eff_total_tough >= min_toughness && (min_toughness < 320 || can_reach_aa));
    StatCapBuildResult {
        truncated: truncated || solver.nodes > solver.budget,
        total_raw,
        total_formatted: format_zero_or_raw(fmt, total_raw),
        from_sets_raw: from_sets,
        from_sets_formatted: format_zero_or_raw(fmt, from_sets),
        from_gear_raw: from_gear,
        from_gear_formatted: format_zero_or_raw(fmt, from_gear),
        from_scroll_raw: from_scroll,
        from_scroll_formatted: format_zero_or_raw(fmt, from_scroll),
        from_soul_cores_raw: from_sc,
        from_soul_cores_formatted: format_zero_or_raw(fmt, from_sc),
        external_raw: 0,
        external_formatted: format_zero_or_raw(fmt, 0),
        grand_total_raw: total_raw,
        grand_total_formatted: format_zero_or_raw(fmt, total_raw),
        effective_total_raw: total_raw,
        effective_total_formatted: format_zero_or_raw(fmt, total_raw),
        overflow_raw: 0,
        overflow_formatted: None,
        has_minus_one,
        agility,
        weight_ratio,
        toughness: Some(current_tough),
        toughness_grade: Some(t_grade),
        toughness_potential: Some(total_tough_pot),
        toughness_planned: plan.planned.or((current_tough != total_tough).then_some(total_tough)),
        replaces_scroll_toughness: replaced_toughness > 0,
        scroll_toughness_target: plan.scroll_target,
        scroll_toughness_max: plan.scroll_max,
        toughness_potential_grade: Some(t_pot_grade),
        toughness_met,
        action_count,
        active_sets,
        slots: slots_out,
        threshold_met: None,
        secondary_total_raw: None,
        secondary_total_formatted: None,
        secondary_external_raw: None,
        secondary_external_formatted: None,
        secondary_grand_total_raw: None,
        secondary_grand_total_formatted: None,
        target_totals: Vec::new(),
    }
}

fn count_external_sources(prefixes: &HashSet<u16>, ext: &ExternalBonusCatalog) -> usize {
    let mut n = 0usize;
    if ext
        .guardian_spirits
        .iter()
        .any(|g| g.effects.iter().any(|e| prefixes.contains(&e.prefix)))
    {
        n += 1;
    }
    if ext
        .clans
        .iter()
        .any(|c| c.effects.iter().any(|e| prefixes.contains(&e.prefix)))
    {
        n += 1;
    }
    if ext.title_bonuses.iter().any(|t| prefixes.contains(&t.prefix)) {
        n += 1;
    }
    if ext.passive_skills.iter().any(|p| prefixes.contains(&p.prefix)) {
        n += 1;
    }
    n
}

fn find_stat_cap(
    prefixes: &HashSet<u16>,
    fmt: &str,
    ext: &ExternalBonusCatalog,
) -> Option<StatCapLimitInfo> {
    let cap = ext
        .stat_caps
        .iter()
        .filter(|c| prefixes.contains(&c.prefix))
        .map(|c| c.cap_raw)
        .min()?;
    let cap_formatted = format_raw(fmt, cap);
    Some(StatCapLimitInfo {
        cap_raw: cap,
        label: format!("游戏内硬上限 {}（超出部分不生效）", cap_formatted),
        cap_formatted,
    })
}

fn evaluate_external_bonuses(
    prefixes: &HashSet<u16>,
    style: StyleKind,
    fmt: &str,
    ext: &ExternalBonusCatalog,
    snapshot: Option<&SaveSnapshot>,
) -> StatCapExternalSummary {
    let mut sources = Vec::new();
    let mut total_raw = 0i32;

    // 1. Best Guardian Spirit for this style
    let best_gs = ext
        .guardian_spirits
        .iter()
        .filter(|g| external_style_matches(&g.style, style))
        .filter_map(|g| {
            let sum_base: i32 = g
                .effects
                .iter()
                .filter(|e| prefixes.contains(&e.prefix))
                .map(|e| e.base_raw)
                .sum();
            let sum_max: i32 = g
                .effects
                .iter()
                .filter(|e| prefixes.contains(&e.prefix))
                .map(|e| e.max_raw)
                .sum();
            (sum_max > 0).then_some((g, sum_base, sum_max))
        })
        .max_by_key(|&(_, _, m)| m);

    if let Some((gs, base_v, max_v)) = best_gs {
        total_raw += max_v;
        let save_gs = snapshot
            .and_then(|s| s.character.as_ref())
            .and_then(|c| c.guardian_spirits.iter().find(|g| g.save_id == gs.save_id));
        let (unlocked, cur_lv, cur_val_fmt, detail) = if let Some(sg) = save_gs {
            let cur_v: i32 = gs
                .effects
                .iter()
                .filter(|e| prefixes.contains(&e.prefix))
                .map(|e| scale_gs_effect_raw(e.base_raw, e.max_raw, sg.level, gs.max_level))
                .sum();
            let cur_fmt = format_raw(fmt, cur_v);
            let d = if !sg.unlocked {
                format!("存档尚未解锁 · 满级可达 {}", format_raw(fmt, max_v))
            } else if sg.level >= gs.max_level {
                format!("存档已解锁 Lv.{}/{}（已满级）", sg.level, gs.max_level)
            } else {
                format!(
                    "存档已解锁 Lv.{}/{}（当前 {} → 满级 {}）",
                    sg.level,
                    gs.max_level,
                    cur_fmt,
                    format_raw(fmt, max_v)
                )
            };
            (Some(sg.unlocked), Some(sg.level), Some(cur_fmt), d)
        } else {
            let d = if max_v > base_v {
                format!(
                    "满级守护灵（Lv.1 {} → 满级 {}）",
                    format_raw(fmt, base_v),
                    format_raw(fmt, max_v)
                )
            } else {
                "守护灵常驻庇佑".to_string()
            };
            (None, None, None, d)
        };
        sources.push(StatCapExternalSource {
            category: "guardian_spirit".to_string(),
            category_label: "守护灵".to_string(),
            name: gs.name.clone(),
            value_raw: max_v,
            value_formatted: format_raw(fmt, max_v),
            detail,
            has_downside: false,
            downside_note: None,
            guardian_spirit_save_id: (gs.save_id != 0).then_some(gs.save_id),
            unlocked,
            current_level: cur_lv,
            max_level: Some(gs.max_level),
            current_value_formatted: cur_val_fmt,
        });
    }

    // 2. Best Clan (base value exact; clan rank & tenure further increase it)
    let best_clan = ext
        .clans
        .iter()
        .filter_map(|c| {
            let sum_base: i32 = c
                .effects
                .iter()
                .filter(|e| prefixes.contains(&e.prefix))
                .map(|e| e.base_raw)
                .sum();
            (sum_base > 0).then_some((c, sum_base))
        })
        .max_by_key(|&(_, v)| v);

    if let Some((clan, base_v)) = best_clan {
        total_raw += base_v;
        sources.push(StatCapExternalSource {
            category: "clan".to_string(),
            category_label: "武家".to_string(),
            name: format!("{}家", clan.name),
            value_raw: base_v,
            value_formatted: format_raw(fmt, base_v),
            detail: format!("基础值 {}（随武家官职/仕官可继续提升）", format_raw(fmt, base_v)),
            has_downside: false,
            downside_note: None,
            guardian_spirit_save_id: None,
            unlocked: None,
            current_level: None,
            max_level: None,
            current_value_formatted: None,
        });
    }

    // 3. Matching Title Prestige Bonuses (称号恩惠)
    for t in &ext.title_bonuses {
        if !prefixes.contains(&t.prefix) || !external_style_matches(&t.style, style) {
            continue;
        }
        total_raw += t.max_raw;
        sources.push(StatCapExternalSource {
            category: "title".to_string(),
            category_label: "称号恩惠".to_string(),
            name: t.name.clone(),
            value_raw: t.max_raw,
            value_formatted: format_raw(fmt, t.max_raw),
            detail: format!("点满 {} 阶称号恩惠", t.tier_count),
            has_downside: false,
            downside_note: None,
            guardian_spirit_save_id: None,
            unlocked: None,
            current_level: None,
            max_level: None,
            current_value_formatted: None,
        });
    }

    // 4. Matching Equippable Passive Skills (武士/忍者/共通装备技能)
    let mut matched_skills: Vec<&PassiveSkillDef> = ext
        .passive_skills
        .iter()
        .filter(|p| prefixes.contains(&p.prefix) && external_style_matches(&p.style, style))
        .collect();
    matched_skills.sort_by(|a, b| {
        a.has_downside
            .cmp(&b.has_downside)
            .then_with(|| b.value_raw.cmp(&a.value_raw))
    });
    for sk in matched_skills {
        total_raw += sk.value_raw;
        let style_tag = match sk.style.as_str() {
            "samurai" => "武士技能",
            "ninja" => "忍者技能",
            _ => "共通技能",
        };
        let downside_note = sk.has_downside.then(|| {
            if let Some(dn) = &sk.downside_name {
                format!("附带代价：{}", dn)
            } else {
                "附带负面效果".to_string()
            }
        });
        sources.push(StatCapExternalSource {
            category: "passive_skill".to_string(),
            category_label: "装备技能".to_string(),
            name: sk.name.clone(),
            value_raw: sk.value_raw,
            value_formatted: format_raw(fmt, sk.value_raw),
            detail: format!("{} · 消耗容量 {}", style_tag, sk.cost),
            has_downside: sk.has_downside,
            downside_note,
            guardian_spirit_save_id: None,
            unlocked: None,
            current_level: None,
            max_level: None,
            current_value_formatted: None,
        });
    }

    StatCapExternalSummary {
        total_raw,
        total_formatted: format_zero_or_raw(fmt, total_raw),
        sources,
    }
}

fn apply_external_and_cap(
    build: &mut StatCapBuildResult,
    external_raw: i32,
    cap: Option<&StatCapLimitInfo>,
    fmt: &str,
) {
    let grand = build.total_raw + external_raw;
    let (eff, overflow) = if let Some(c) = cap {
        if grand > c.cap_raw {
            (c.cap_raw, grand - c.cap_raw)
        } else {
            (grand, 0)
        }
    } else {
        (grand, 0)
    };
    build.external_raw = external_raw;
    build.external_formatted = format_zero_or_raw(fmt, external_raw);
    build.grand_total_raw = grand;
    build.grand_total_formatted = format_zero_or_raw(fmt, grand);
    build.effective_total_raw = eff;
    build.effective_total_formatted = format_zero_or_raw(fmt, eff);
    build.overflow_raw = overflow;
    build.overflow_formatted = (overflow > 0).then(|| format_raw(fmt, overflow));
}

fn build_gaps(
    theoretical: &StatCapBuildResult,
    potential: &StatCapBuildResult,
    fmt: &str,
) -> Vec<StatCapGapItem> {
    let mut gaps = Vec::new();
    let set_gap = theoretical.from_sets_raw - potential.from_sets_raw;
    if set_gap > 0 {
        let target_sets: Vec<String> = theoretical
            .active_sets
            .iter()
            .map(|s| format!("{}({}件)", s.set_name, s.effective_pieces))
            .collect();
        gaps.push(StatCapGapItem {
            slot_label: "套装组合".to_string(),
            detail: format!("理论最优套装为 {}", target_sets.join(" + ")),
            gap_raw: set_gap,
            gap_formatted: format_raw(fmt, set_gap),
        });
    }
    for (th, inv) in theoretical.slots.iter().zip(potential.slots.iter()) {
        let diff = th.final_raw - inv.final_raw;
        if diff > 0 {
            let reason = if th.source_tag == "星号" && inv.source_tag != "星号" {
                format!(
                    "理论可达 {}（星号掉落），当前 {}",
                    th.final_formatted, inv.final_formatted
                )
            } else if th.source_tag == "固有" && inv.source_tag != "固有" {
                format!(
                    "理论推荐固有底材「{}」({})，当前 {}",
                    th.item_name, th.final_formatted, inv.final_formatted
                )
            } else {
                format!(
                    "理论 {}（{}），当前 {}",
                    th.final_formatted, th.source_tag, inv.final_formatted
                )
            };
            gaps.push(StatCapGapItem {
                slot_label: th.slot_label.clone(),
                detail: reason,
                gap_raw: diff,
                gap_formatted: format_raw(fmt, diff),
            });
        }
    }
    gaps.sort_by(|a, b| b.gap_raw.cmp(&a.gap_raw));
    gaps.truncate(6);
    gaps
}

fn normalized_target_specs(req: &StatCapRequest) -> Vec<StatCapTargetSpec> {
    let mut specs: Vec<StatCapTargetSpec> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    if !req.targets.is_empty() {
        for sp in &req.targets {
            let nm = sp.effect_name.trim();
            if nm.is_empty() || !seen.insert(nm.to_string()) {
                continue;
            }
            specs.push(StatCapTargetSpec {
                effect_name: nm.to_string(),
                min_threshold_raw: sp.min_threshold_raw.filter(|&v| v > 0),
            });
            if specs.len() >= 3 {
                break;
            }
        }
    } else {
        let primary = req.effect_name.trim();
        if !primary.is_empty() {
            seen.insert(primary.to_string());
            specs.push(StatCapTargetSpec {
                effect_name: primary.to_string(),
                min_threshold_raw: req.primary_threshold_raw.filter(|&v| v > 0),
            });
        }
        if let Some(sec) = req.secondary_effect_name.as_deref().map(str::trim) {
            if !sec.is_empty() && seen.insert(sec.to_string()) {
                specs.push(StatCapTargetSpec {
                    effect_name: sec.to_string(),
                    min_threshold_raw: None,
                });
            }
        }
    }
    specs
}

// Processing is optional. Limited searches can visit different combinations, so
// keep a feasible zero-action build in the running, including its actual slots.
fn include_as_is(
    req: &StatCapRequest,
    potential: &mut StatCapBuildResult,
    as_is: &StatCapBuildResult,
    better_score: bool,
) -> bool {
    let pin_count = req.pinned_slots.len()
        + usize::from(req.pinned_scroll_key.as_deref().is_some_and(|key| !key.is_empty()));
    let feasible = |build: &StatCapBuildResult| {
        build.toughness_met != Some(false)
            && (req.agility != "AA" || build.agility.as_deref() == Some("AA"))
            && build.slots.iter().any(|s| s.item_uid.is_some() && s.slot_key != "scroll")
            && build.slots.iter().filter(|s| s.is_pinned).count() == pin_count
            && (!requires_main(req) || build.slots.iter().any(|s| s.slot_key == "main_weapon" && s.item_uid.is_some()))
    };
    let meets_targets = |build: &StatCapBuildResult| build.target_totals.iter()
        .all(|t| t.threshold_raw.is_none_or(|min| t.effective_total_raw >= min));
    let prefer = match (meets_targets(as_is), meets_targets(potential)) {
        (true, false) => true,
        (false, true) => false,
        _ => better_score,
    };
    if feasible(as_is) && (prefer || !feasible(potential)) {
        let truncated = potential.truncated;
        potential.clone_from(as_is);
        potential.truncated |= truncated;
        return true;
    }
    false
}

// 零加工方案胜出时，仅为库存极限卡片恢复这套装备的可加工上限。
fn restore_toughness_cap(
    build: &mut StatCapBuildResult, req: &StatCapRequest, snapshot: &SaveSnapshot,
    temper: &TemperRules, rules: &ScrollRules, targets: &[&HashSet<u16>], stamina: u32,
) {
    if !req.allow_temper || !req.allow_toughness_temper { return; }
    let mut cap = build.toughness.unwrap_or_default();
    for slot in &build.slots[HEAD_SLOT..=FEET_SLOT] {
        if let Some(item) = snapshot.items.iter().find(|it| Some(it.uid) == slot.item_uid && it.kind == ItemKind::Armor) {
            cap += armor_menu_toughness(item, temper, snapshot);
        }
    }
    let key = build.slots[SCROLL_SLOT].scroll_stable_key.as_deref();
    let scroll = snapshot.items.iter().find(|it| it.location == ItemLocation::Scrolls && Some(scroll_stable_key(it).as_str()) == key);
    if let Some(item) = scroll {
        // 空掩码保留所有现有目标，不能挪用已计分的槽。
        let gain = scroll_plan::modes(rules, Some(item), targets, req, true)[0].bonus;
        if gain > 0 {
            cap += gain;
            build.scroll_toughness_max = Some(item_affix_toughness(item) + gain);
        }
    }
    build.toughness_potential = Some(cap);
    build.toughness_potential_grade = Some(toughness_grade(cap, stamina >= 150 && scroll.is_some_and(item_has_ultimate_stamina)));
}

pub fn solve_stat_cap_build(
    req: &StatCapRequest,
    snapshot: Option<&SaveSnapshot>,
    catalog: &GameCatalog,
    temper_rules: &TemperRules,
    scroll_rules: &ScrollRules,
) -> Result<StatCapResponse, String> {
    let specs = normalized_target_specs(req);
    if specs.is_empty() {
        return Err("请至少选择一个目标极限属性".to_string());
    }
    let stamina = if req.attributes[2] >= 5 {
        req.attributes[2]
    } else {
        snapshot
            .and_then(|s| s.character.as_ref().map(|c| c.attributes[2]))
            .unwrap_or(99)
    };
    let base = base_weight_capacity(stamina, req.style);
    let weight_limit = if req.power_skill { (base * 11 + 5) / 10 } else { base };
    let max_weight = max_weight_for_agility(&req.agility, weight_limit);
    let min_toughness = min_toughness_for_target(&req.toughness);

    if specs.len() >= 2 {
        return multi::solve_multi_stat_cap(
            req,
            &specs,
            snapshot,
            catalog,
            temper_rules,
            scroll_rules,
            stamina,
            weight_limit,
            max_weight,
            min_toughness,
        );
    }

    let primary_name = &specs[0].effect_name;
    let primary_threshold = specs[0].min_threshold_raw;
    let (target_prefixes, fmt) = resolve_target_spec(primary_name, catalog)?;
    let relevant_sets = collect_relevant_sets(catalog, &target_prefixes, &fmt);
    let ext = external_catalog();
    let stat_cap = find_stat_cap(&target_prefixes, &fmt, ext);
    let external = evaluate_external_bonuses(&target_prefixes, req.style, &fmt, ext, snapshot);

    let mut theoretical = solve_theoretical(
        req,
        &target_prefixes,
        &fmt,
        &relevant_sets,
        catalog,
        temper_rules,
        scroll_rules,
        stamina,
        weight_limit,
        max_weight,
        min_toughness,
    );
    apply_external_and_cap(&mut theoretical, external.total_raw, stat_cap.as_ref(), &fmt);
    multi::populate_single_target_metadata(&mut theoretical, primary_name, &fmt, primary_threshold);

    let (inventory_potential, inventory_as_is, gaps) = if let Some(snap) = snapshot {
        let mut p = solve_inventory(
            snap,
            req,
            req.allow_temper,
            req.allow_grace_temper,
            &target_prefixes,
            &fmt,
            &relevant_sets,
            catalog,
            temper_rules,
            scroll_rules,
            stamina,
            weight_limit,
            max_weight,
            min_toughness,
        );
        apply_external_and_cap(&mut p, external.total_raw, stat_cap.as_ref(), &fmt);
        multi::populate_single_target_metadata(&mut p, primary_name, &fmt, primary_threshold);

        let a = if req.allow_temper || req.allow_grace_temper {
            let mut raw_a = solve_inventory(
                snap,
                req,
                false,
                false,
                &target_prefixes,
                &fmt,
                &relevant_sets,
                catalog,
                temper_rules,
                scroll_rules,
                stamina,
                weight_limit,
                max_weight,
                min_toughness,
            );
            apply_external_and_cap(&mut raw_a, external.total_raw, stat_cap.as_ref(), &fmt);
            multi::populate_single_target_metadata(&mut raw_a, primary_name, &fmt, primary_threshold);
            let better = raw_a.total_raw > p.total_raw
                || (raw_a.total_raw == p.total_raw &&
                    (false, req.build_yang_change_cost(&raw_a), raw_a.action_count) <
                    (p.scroll_toughness_target.is_some(), req.build_yang_change_cost(&p), p.action_count));
            if include_as_is(req, &mut p, &raw_a, better) {
                restore_toughness_cap(&mut p, req, snap, temper_rules, scroll_rules, &[&target_prefixes], stamina);
            }
            raw_a
        } else {
            p.clone()
        };
        let g = build_gaps(&theoretical, &p, &fmt);
        (Some(p), Some(a), g)
    } else {
        (None, None, Vec::new())
    };

    let ref_build = inventory_potential.as_ref().unwrap_or(&theoretical);
    let combat_buffs = collect_combat_buffs(
        primary_name,
        &fmt,
        req.style,
        ref_build,
        snapshot,
        catalog,
        ext,
    );

    let mut sorted_prefixes: Vec<u16> = target_prefixes.into_iter().collect();
    sorted_prefixes.sort_unstable();
    let resp_targets = vec![StatCapResponseTarget {
        effect_name: primary_name.clone(),
        fmt: fmt.clone(),
        target_prefixes: sorted_prefixes.clone(),
        stat_cap: stat_cap.clone(),
        threshold_raw: primary_threshold,
        threshold_formatted: primary_threshold.map(|v| format_zero_or_raw(&fmt, v)),
    }];

    Ok(StatCapResponse {
        game_build: temper_rules.game_build.clone(),
        effect_name: primary_name.clone(),
        fmt,
        target_prefixes: sorted_prefixes,
        targets: resp_targets,
        stat_cap,
        external,
        combat_buffs,
        secondary_effect_name: None,
        secondary_fmt: None,
        primary_threshold_raw: primary_threshold,
        primary_threshold_formatted: primary_threshold.map(|v| format_zero_or_raw(&theoretical.target_totals[0].fmt, v)),
        theoretical,
        inventory_potential,
        inventory_as_is,
        gaps,
        note: "统计范围：配装本体（主武器 + 远程 + 5 防具 + 2 饰品 + 绘卷 + 阳之座 2 枚魂核 + 套装/恩宠）+ 外围常驻（满级守护灵 + 武家基础值 + 称号恩惠 + 装备技能）；副武器仅凑套装件数，阴之座不计被动；实战 Buff 在独立开关栏中按需叠加，不混入常驻面板。".to_string(),
    })
}

// =========================================================================
// Phase 3: Combat Buff Toggle Catalog & Dynamic Conditional Scanner
// =========================================================================

fn collect_combat_buffs(
    effect_name: &str,
    fmt: &str,
    style: StyleKind,
    ref_build: &StatCapBuildResult,
    snapshot: Option<&SaveSnapshot>,
    catalog: &GameCatalog,
    ext: &ExternalBonusCatalog,
) -> Vec<StatCapCombatBuff> {
    let mut buffs = Vec::new();
    let base = effect_name.trim();

    // 1. Dynamic conditional variants (`<base>（...）`) scanned from current solved build & catalog
    let cond_prefix_str = format!("{base}（");
    let mut cond_prefixes: HashMap<u16, String> = HashMap::new();
    for (&prefix, tpl) in &catalog.effect_templates {
        let nm = tpl.name.trim();
        if nm.starts_with(&cond_prefix_str) && tpl.is_additive_format() {
            cond_prefixes.insert(prefix, nm.to_string());
        }
    }

    if !cond_prefixes.is_empty() {
        let mut from_build_totals: HashMap<String, (i32, Vec<String>)> = HashMap::new();
        // Check active sets on ref_build
        let set_by_name: HashMap<&str, &SetBonusDef> =
            catalog.sets.iter().map(|s| (s.name.as_str(), s)).collect();
        for act in &ref_build.active_sets {
            if let Some(def) = set_by_name.get(act.set_name.as_str()) {
                for b in &def.bonuses {
                    if (b.pieces as usize) <= act.effective_pieces && b.raw_value > 0 {
                        if let Some(cname) = cond_prefixes.get(&b.prefix) {
                            let entry = from_build_totals.entry(cname.clone()).or_default();
                            entry.0 += b.raw_value as i32;
                            entry.1.push(format!("{}({}件)", def.name, b.pieces));
                        }
                    }
                }
            }
        }
        // Check actual items in ref_build from snapshot
        if let Some(snap) = snapshot {
            let item_by_uid: HashMap<u32, &InventoryItem> = snap
                .items
                .iter()
                .filter(|i| i.location != ItemLocation::Scrolls)
                .map(|i| (i.uid, i))
                .collect();
            for slot in &ref_build.slots {
                if slot.slot_key == "sub_weapon" {
                    continue;
                }
                let item = if slot.slot_key == "scroll" {
                    slot.scroll_stable_key.as_deref().and_then(|sk| {
                        snap.items
                            .iter()
                            .find(|i| i.location == ItemLocation::Scrolls && scroll_stable_key(i) == sk)
                    })
                } else {
                    slot.item_uid.and_then(|uid| item_by_uid.get(&uid).copied())
                };
                if let Some(it) = item {
                    for e in &it.effects {
                        if e.is_grace || e.is_set_bonus || e.raw_value == 0 {
                            continue;
                        }
                        if let Some(cname) = cond_prefixes.get(&e.prefix) {
                            let entry = from_build_totals.entry(cname.clone()).or_default();
                            entry.0 += e.raw_value as i32;
                            entry.1.push(slot.slot_label.clone());
                        }
                    }
                }
            }
        }
        // Emit all conditional effects present in the current build first
        let mut present: Vec<(String, i32, Vec<String>)> = from_build_totals
            .into_iter()
            .filter(|(_, (v, _))| *v > 0)
            .map(|(k, (v, srcs))| (k, v, srcs))
            .collect();
        present.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let mut emitted_names: HashSet<String> = HashSet::new();
        for (idx, (cname, val, srcs)) in present.into_iter().enumerate() {
            emitted_names.insert(cname.clone());
            buffs.push(StatCapCombatBuff {
                id: format!("cond_build_{idx}"),
                category: "conditional".to_string(),
                category_label: "配装条件词条".to_string(),
                name: cname,
                value_raw: val,
                value_formatted: format_raw(fmt, val),
                condition_note: format!("当前配装已含（来源：{}），满足括号条件时生效", srcs.join(" / ")),
                from_current_build: true,
                is_reference: false,
                exclusive_group: None,
            });
        }
        // Also surface top conditional passive skill if not already covered
        for sk in &ext.passive_skills {
            if !external_style_matches(&sk.style, style) {
                continue;
            }
            if let Some(cname) = cond_prefixes.get(&sk.prefix) {
                if !emitted_names.contains(cname) && sk.value_raw > 0 {
                    emitted_names.insert(cname.clone());
                    buffs.push(StatCapCombatBuff {
                        id: format!("cond_skill_{}", sk.id),
                        category: "conditional".to_string(),
                        category_label: "条件技能".to_string(),
                        name: format!("{}（{}）", sk.name, cname),
                        value_raw: sk.value_raw,
                        value_formatted: format_raw(fmt, sk.value_raw),
                        condition_note: format!("装备技能（容量 {}），满足条件时触发", sk.cost),
                        from_current_build: false,
                        is_reference: false,
                        exclusive_group: None,
                    });
                }
            }
        }
    }

    // 2. Curated Onmyo / Ninjutsu & Iconic Set-Triggered Combat Buffs
    let has_versatility = ref_build.active_sets.iter().any(|a| {
        catalog
            .sets
            .iter()
            .find(|s| s.name == a.set_name)
            .is_some_and(|def| {
                def.bonuses
                    .iter()
                    .any(|b| (b.pieces as usize) <= a.effective_pieces && b.name.contains("多才多艺"))
            })
    });

    let push_ref = |list: &mut Vec<StatCapCombatBuff>,
                    id: &str,
                    cat: &str,
                    cat_label: &str,
                    name: &str,
                    val: i32,
                    note: &str,
                    from_build: bool,
                    excl: Option<&str>| {
        list.push(StatCapCombatBuff {
            id: id.to_string(),
            category: cat.to_string(),
            category_label: cat_label.to_string(),
            name: name.to_string(),
            value_raw: val,
            value_formatted: format_raw(fmt, val),
            condition_note: note.to_string(),
            from_current_build: from_build,
            is_reference: true,
            exclusive_group: excl.map(str::to_string),
        });
    };

    match base {
        "精力恢复速度" => {
            push_ref(
                &mut buffs,
                "onmyo_barrier",
                "onmyo_ninjutsu",
                "阴阳术",
                "结界符",
                3000,
                "结界符生效中（大幅加速精力恢复并自动净化常世；+300.0% 为实战参考值）",
                false,
                None,
            );
            push_ref(
                &mut buffs,
                "buff_ki_rec_up",
                "onmyo_ninjutsu",
                "触发状态",
                "精力恢复速度增加状态",
                300,
                "拔除常世 / 吸收精华等触发的「精力恢复速度增加」增益（约 +30.0% 参考值）",
                false,
                None,
            );
        }
        "武技伤害" | "近距离攻击伤害" => {
            push_ref(
                &mut buffs,
                "onmyo_carnage",
                "onmyo_ninjutsu",
                "阴阳术",
                "修罗符",
                400,
                "攻击力大幅增强但防御下降；与刚力丹 / 燃生符互斥（+40.0% 参考值）",
                false,
                Some("atk_up"),
            );
            push_ref(
                &mut buffs,
                "ninjutsu_power_pill",
                "onmyo_ninjutsu",
                "忍术",
                "刚力丹",
                200,
                "忍术增攻且无降防副作用；与修罗符 / 燃生符互斥（+20.0% 参考值）",
                false,
                Some("atk_up"),
            );
            push_ref(
                &mut buffs,
                "onmyo_last_gambit",
                "onmyo_ninjutsu",
                "阴阳术",
                "燃生符",
                550,
                "持续扣血换取最高增攻；与修罗符 / 刚力丹互斥（+55.0% 参考值）",
                false,
                Some("atk_up"),
            );
            push_ref(
                &mut buffs,
                "set_versatility_9",
                "set_trigger",
                "套装叠层",
                "多才多艺（9 层）",
                600,
                if has_versatility {
                    "当前配装已激活「多才多艺」，打出 9 种不同武技叠满（独立乘区，约 +60.0% 参考值）"
                } else {
                    "需弁才天 / 素盏鸣尊等「多才多艺」叠满 9 层（独立乘区，约 +60.0% 参考值）"
                },
                has_versatility,
                None,
            );
        }
        "武技精力消耗降低" | "近距离攻击的精力消耗降低" => {
            push_ref(
                &mut buffs,
                "buff_atk_ki_down",
                "onmyo_ninjutsu",
                "触发状态",
                "攻击精力减轻状态",
                200,
                "触发「攻击精力减轻」Buff（如绝境 / 魂核 / 技能触发；约 -20.0% 参考值）",
                false,
                None,
            );
        }
        "闪避动作精力消耗降低" => {
            push_ref(
                &mut buffs,
                "buff_dodge_ki_down",
                "onmyo_ninjutsu",
                "触发状态",
                "闪避精力减轻状态",
                200,
                "触发「闪避精力减轻」Buff（约 -20.0% 参考值）",
                false,
                None,
            );
        }
        "幸运" => {
            push_ref(
                &mut buffs,
                "onmyo_luckbringer",
                "onmyo_ninjutsu",
                "阴阳术",
                "开运符",
                100,
                "开运符生效中（约 +100 参考值，随阴阳术力浮动）",
                false,
                None,
            );
        }
        "属性攻击伤害降低" | "防御时的属性攻击伤害降低" => {
            push_ref(
                &mut buffs,
                "onmyo_element_stop",
                "onmyo_ninjutsu",
                "阴阳术",
                "禁火 / 禁水 / 禁雷符",
                500,
                "单属性禁符生效中（大幅减免该属性伤害并免疫对应异常；约 -50.0% 参考值）",
                false,
                None,
            );
        }
        "获得精华" => {
            push_ref(
                &mut buffs,
                "item_saisetsu_sake",
                "onmyo_ninjutsu",
                "消耗品",
                "岁杀神之酒",
                1000,
                "连续击杀叠加精华获取量（满层约 +100.0% 以上参考值）",
                false,
                None,
            );
        }
        _ => {}
    }

    buffs
}

// =========================================================================
// Step 4: Threshold-Constrained Dual-Stat Solver (带门槛的双属性求解)
// =========================================================================

fn prefixes_compatible(
    p1: &HashSet<u16>,
    p2: &HashSet<u16>,
    temper_rules: &TemperRules,
) -> bool {
    for &a in p1 {
        let Some(ga) = temper_rules.group(a) else {
            continue;
        };
        for &b in p2 {
            if a == b {
                continue;
            }
            let Some(gb) = temper_rules.group(b) else {
                continue;
            };
            if (ga.conflict_lo & gb.conflict_lo) == 0 && (ga.conflict_hi & gb.conflict_hi) == 0 {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::EmbeddedBuild;

    #[test]
    fn stat_cap_targets_and_martial_ki_theoretical_ceiling() {
        let cat = GameCatalog::load_embedded(EmbeddedBuild::V3110).unwrap();
        let temper = TemperRules::load_embedded(EmbeddedBuild::V3110).unwrap();
        let scroll = ScrollRules::load_embedded(EmbeddedBuild::V3110).unwrap();

        let targets = list_stat_cap_targets(&cat, &temper, &scroll);
        assert!(targets.len() > 40);
        assert_eq!(targets[0].name, "武技精力消耗降低");
        assert!(targets[0].featured);
        let target_names: HashSet<&str> = targets.iter().map(|t| t.name.as_str()).collect();
        let missing: Vec<&str> = FEATURED_STATS
            .iter()
            .copied()
            .filter(|f| !target_names.contains(*f))
            .collect();
        assert!(
            missing.is_empty(),
            "FEATURED_STATS entries missing from list_stat_cap_targets: {:?}",
            missing
        );

        let req = StatCapRequest {
            effect_name: "武技精力消耗降低".to_string(),
            targets: Vec::new(),
            search_budget: 0,
            power_skill: false,
            clan_toughness: 0,
            style: StyleKind::Samurai,
            agility: "any".to_string(),
            toughness: "any".to_string(),
            allow_toughness_temper: true,
            min_rarity: 0,
            location: "all".to_string(),
            locked_only: false,
            stat_mode: "any".to_string(),
            main_weapon_category: None,
            main_weapon_enhanced_art_mode: "any".to_string(),
            main_weapon_enhanced_arts: Vec::new(),
            allow_temper: true,
            allow_grace_temper: true,
            attributes: [50, 50, 99, 50, 50, 50, 50],
            current_yang: None,
            pinned_slots: HashMap::new(),
            pinned_scroll_key: None,
            secondary_effect_name: None,
            primary_threshold_raw: None,
        };
        let res = solve_stat_cap_build(&req, None, &cat, &temper, &scroll).unwrap();
        // Martial Art Ki Consumption Reduction: gear+sets+scroll+2 Yang cores (-99.4%) + 狗宾 (-12.6%) + 练技心得 (-5.0%) = -117.0%!
        assert!(
            res.theoretical.total_raw >= 900,
            "expected gear total >= 90.0% (900), got {} ({})",
            res.theoretical.total_raw,
            res.theoretical.total_formatted
        );
        assert!(
            res.theoretical.grand_total_raw >= 1100,
            "expected grand total with Guardian Spirit + Passive >= 110.0% (1100), got {} ({})",
            res.theoretical.grand_total_raw,
            res.theoretical.grand_total_formatted
        );
        assert!(res.external.sources.iter().any(|s| s.name == "狗宾"));
        assert!(res.external.sources.iter().any(|s| s.name == "练技心得"));
        assert!(res.stat_cap.is_none());

        // Official hard stat cap check: 不消耗使役符 & 不消耗使役符以外的阴阳术 both cap at 80.0% (800)!
        for capped_name in ["不消耗使役符", "不消耗使役符以外的阴阳术"] {
            let cap_req = StatCapRequest {
                effect_name: capped_name.to_string(),
                ..req.clone()
            };
            let cap_res = solve_stat_cap_build(&cap_req, None, &cat, &temper, &scroll).unwrap();
            let cap_info = cap_res
                .stat_cap
                .as_ref()
                .unwrap_or_else(|| panic!("expected official 80.0% cap on {}", capped_name));
            assert_eq!(cap_info.cap_raw, 800);
            assert_eq!(cap_info.cap_formatted, "+80.0%");
            assert!(cap_res.theoretical.effective_total_raw <= 800);
            assert!(
                cap_res.theoretical.grand_total_raw > 800,
                "{} theoretical stacked sum should exceed 80% cap, got {}",
                capped_name,
                cap_res.theoretical.grand_total_formatted
            );
            assert!(cap_res.theoretical.overflow_raw > 0);
        }
        // Combat buffs check: 精力恢复速度 includes 结界符, 武技伤害 includes 修罗符/刚力丹/燃生符
        let ki_rec = solve_stat_cap_build(
            &StatCapRequest {
                effect_name: "精力恢复速度".to_string(),
                ..req.clone()
            },
            None,
            &cat,
            &temper,
            &scroll,
        )
        .unwrap();
        assert!(ki_rec.combat_buffs.iter().any(|b| b.name == "结界符"));
        let skill_dmg = solve_stat_cap_build(
            &StatCapRequest {
                effect_name: "武技伤害".to_string(),
                ..req.clone()
            },
            None,
            &cat,
            &temper,
            &scroll,
        )
        .unwrap();
        assert!(skill_dmg.combat_buffs.iter().any(|b| b.name == "修罗符"));
        assert!(skill_dmg.combat_buffs.iter().any(|b| b.name == "多才多艺（9 层）"));

        // Dual-stat threshold check: 武技精力消耗降低 >= 100.0% (1000) while maximizing 武技伤害!
        let dual_req = StatCapRequest {
            effect_name: "武技精力消耗降低".to_string(),
            secondary_effect_name: Some("武技伤害".to_string()),
            primary_threshold_raw: Some(1000),
            ..req.clone()
        };
        let dual_res = solve_stat_cap_build(&dual_req, None, &cat, &temper, &scroll).unwrap();
        assert_eq!(dual_res.theoretical.threshold_met, Some(true));
        assert!(
            dual_res.theoretical.grand_total_raw >= 1000,
            "expected primary >= 100.0%, got {}",
            dual_res.theoretical.grand_total_formatted
        );
        assert!(
            dual_res.theoretical.secondary_grand_total_raw.unwrap_or(0) >= 300,
            "expected secondary 武技伤害 >= 30.0%, got {:?}",
            dual_res.theoretical.secondary_grand_total_formatted
        );

        // Unreachable threshold gracefully reports threshold_met = Some(false)
        let hard_req = StatCapRequest {
            primary_threshold_raw: Some(5000),
            ..dual_req
        };
        let hard_res = solve_stat_cap_build(&hard_req, None, &cat, &temper, &scroll).unwrap();
        assert_eq!(hard_res.theoretical.threshold_met, Some(false));
        assert!(hard_res.theoretical.grand_total_raw >= 1000);

        // Sub-weapon must contribute 0 passive stat
        let sub = res
            .theoretical
            .slots
            .iter()
            .find(|s| s.slot_key == "sub_weapon")
            .unwrap();
        assert_eq!(sub.final_raw, 0);
        assert_eq!(sub.source_tag, "仅凑套装");
        // Yang seat has 2 distinct soul cores
        let y1 = res
            .theoretical
            .slots
            .iter()
            .find(|s| s.slot_key == "yang_1")
            .unwrap();
        let y2 = res
            .theoretical
            .slots
            .iter()
            .find(|s| s.slot_key == "yang_2")
            .unwrap();
        assert_ne!(y1.item_id, y2.item_id);
        assert!(res.theoretical.from_soul_cores_raw > 0);
    }

    #[test]
    fn stat_cap_set_bound_matches_exhaustive_piece_allocations() {
        let cat = GameCatalog::load_embedded(EmbeddedBuild::V3110).unwrap();
        let sets = [
            RelevantSet { def: &cat.sets[0], tiers: vec![(2, 60, vec![]), (4, 90, vec![])] },
            RelevantSet { def: &cat.sets[1], tiers: vec![(2, 70, vec![])] },
        ];
        let mut slots = std::array::from_fn(|_| Vec::new());
        slots[8] = vec![Some(0), Some(0), None];
        slots[10] = vec![Some(0), Some(1)];
        let remaining = remaining_set_pieces(2, &slots, |&si| si);
        assert_eq!(remaining[0][8..], [2, 1, 1, 0]);
        assert_eq!(remaining[1][8..], [1, 1, 1, 0]);
        for free in 0..=5 {
            for a in 0..=free {
                for b in 0..=free {
                    for counts in [[0, 0], [1, 0], [2, 1], [4, 2]] {
                        for minus_one in [false, true] {
                            let mut best = 0;
                            for x in 0..=a {
                                for y in 0..=b.min(free - x) {
                                    let v = eval_set_bonus(&sets[0], counts[0] + x, minus_one).1
                                        + eval_set_bonus(&sets[1], counts[1] + y, minus_one).1;
                                    best = best.max(v);
                                }
                            }
                            let tiers = sets.iter().map(|set| set.tiers.iter().map(|&(n, v, _)| (n, v)));
                            let bound = upper_set_bonus(tiers, &counts, &[[a; 12], [b; 12]], 11 - free, minus_one);
                            assert_eq!(bound, best);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn armor_before_replacing_yang_cores() {
        let cat = GameCatalog::load_embedded(EmbeddedBuild::V3110).unwrap();
        let temper = TemperRules::load_embedded(EmbeddedBuild::V3110).unwrap();
        let scroll = ScrollRules::load_embedded(EmbeddedBuild::V3110).unwrap();
        let enc = crate::fixtures::build_synthetic_encrypted_save();
        let mut snap = crate::parser::parse_user_save(&enc, "syn", &cat).unwrap();
        let mut armor = snap.items[1].clone();
        armor.item_id = 0x4A07;
        armor.kind = ItemKind::Armor;
        armor.base_toughness = Some(122);
        armor.effects.truncate(1);
        armor.grace_name = None;
        assert_eq!(armor_menu_toughness(&armor, &temper, &snap), 8);
        let mut core = snap.items.iter().find(|it| it.kind == ItemKind::SoulCore).unwrap().clone();
        core.effects[0].prefix = TOUGHNESS_PREFIX;
        core.effects[0].raw_value = 15;
        core.effects[0].required_magic = Some(19);
        core.effects[0].is_fixed = true;
        let mut first = core.clone();
        first.uid += 1;
        first.item_id = 101;
        first.effects.clear();
        let mut second = first.clone();
        second.uid += 1;
        second.item_id = 102;
        let original = [Some(first.uid), Some(second.uid)];
        snap.items = vec![armor, core, first, second];
        let mut req: StatCapRequest = serde_json::from_str(r#"{
            "style":"samurai", "effect_name":"承受的伤害降低（攻击动作期间）", "toughness":"B"
        }"#).unwrap();
        req.current_yang = Some(original);
        req.attributes = [50, 50, 50, 50, 50, 50, 19];
        for secondary in [None, Some("武技伤害".to_string())] {
            req.secondary_effect_name = secondary;
            snap.items[0].base_toughness = Some(122);
            let solve = |snap: &SaveSnapshot| {
                solve_stat_cap_build(&req, Some(snap), &cat, &temper, &scroll).unwrap()
            };
            let res = solve(&snap);
            let plan = res.inventory_potential.unwrap();
            let ready = res.inventory_as_is.unwrap();
            assert_eq!(plan.toughness_met, Some(true));
            assert_eq!(req.build_yang_change_cost(&plan), 0);
            assert_eq!(plan.toughness, Some(122));
            assert!(plan.slots.iter().any(|s| s.action_hint.as_deref().is_some_and(|a| a.contains("坚忍度 +8"))));
            assert_eq!(req.build_yang_change_cost(&ready), 2);
            assert_eq!(ready.toughness, Some(137));
            // 还差 9 点，防具最多补 8 点，必须换一枚魂核。
            snap.items[0].base_toughness = Some(121);
            let other = solve(&snap).inventory_potential.unwrap();
            assert_eq!(other.toughness_met, Some(true));
            assert_eq!(req.build_yang_change_cost(&other), 2);
        }
        // 两个方向的空位都要填空，不能由配对枚举顺序决定。
        for occupied in 0..2 {
            let mut seats = original;
            seats[1 - occupied] = None;
            req.current_yang = Some(seats);
            let res = solve_stat_cap_build(&req, Some(&snap), &cat, &temper, &scroll).unwrap();
            for filled in [res.inventory_potential.unwrap(), res.inventory_as_is.unwrap()] {
                assert_eq!(req.build_yang_change_cost(&filled), 1);
                let actual = ["yang_1", "yang_2"].map(|k| filled.slots.iter().find(|s| s.slot_key == k).unwrap().item_uid);
                assert_eq!(actual[occupied], original[occupied]);
                assert_eq!(actual[1 - occupied], Some(snap.items[1].uid));
            }
        }
        // 只有一个可洗槽，换成武技伤害就会丢失 +15，不能同时满足两者。
        snap.items[1].effects[0].is_fixed = false;
        req.pinned_slots.insert("yang_2".into(), snap.items[1].uid);
        let solve = |snap: &SaveSnapshot| {
            solve_stat_cap_build(&req, Some(snap), &cat, &temper, &scroll).unwrap().inventory_potential.unwrap()
        };
        let short = solve(&snap);
        let pinned = |b: &StatCapBuildResult| b.slots.iter().find(|s| s.slot_key == "yang_2").unwrap().clone();
        assert_eq!(short.toughness, Some(136));
        assert!(pinned(&short).is_pinned && pinned(&short).action_hint.is_none());
        snap.items[0].base_toughness = Some(122);
        let enough = solve(&snap);
        assert_eq!(enough.toughness, Some(122));
        assert!(pinned(&enough).action_hint.is_some());
        assert_eq!(enough.toughness_met, Some(true));
    }

    #[test]
    fn stat_cap_inventory_potential_beats_or_equals_as_is() {
        let cat = GameCatalog::load_embedded(EmbeddedBuild::V3110).unwrap();
        let temper = TemperRules::load_embedded(EmbeddedBuild::V3110).unwrap();
        let scroll = ScrollRules::load_embedded(EmbeddedBuild::V3110).unwrap();
        let enc = crate::fixtures::build_synthetic_encrypted_save();
        let mut snap = crate::parser::parse_user_save(&enc, "syn", &cat).unwrap();
        // 属性贡献相同，战界优先于等级更高的顿悟。原本未解锁的战界仍不可选。
        let lower = snap.items.iter().find(|it| it.item_id == 0xE604).unwrap();
        let mut higher = lower.clone();
        higher.item_id = 0xDD82;
        higher.level -= 1;
        assert!(compare_scrolls(SCROLL_SLOT, &higher, lower, true).is_lt());
        let nioh = higher.clone();
        higher.item_id = 0xD523;
        higher.name = cat.items[&higher.item_id].name.clone();
        assert!(compare_scrolls(SCROLL_SLOT, &higher, &nioh, true).is_lt());
        higher.slot_index = 2;
        higher.uid += 10;
        let preferred_key = scroll_stable_key(&higher);
        snap.items.push(higher);

        let req = StatCapRequest {
            effect_name: "武技精力消耗降低".to_string(),
            targets: Vec::new(),
            search_budget: 0,
            power_skill: false,
            clan_toughness: 0,
            style: StyleKind::Samurai,
            agility: "any".to_string(),
            toughness: "any".to_string(),
            allow_toughness_temper: true,
            min_rarity: 0,
            location: "all".to_string(),
            locked_only: false,
            stat_mode: "any".to_string(),
            main_weapon_category: None,
            main_weapon_enhanced_art_mode: "any".to_string(),
            main_weapon_enhanced_arts: Vec::new(),
            allow_temper: true,
            allow_grace_temper: true,
            attributes: [50, 50, 99, 50, 50, 50, 50],
            current_yang: None,
            pinned_slots: HashMap::new(),
            pinned_scroll_key: None,
            secondary_effect_name: None,
            primary_threshold_raw: None,
        };
        let res = solve_stat_cap_build(&req, Some(&snap), &cat, &temper, &scroll).unwrap();
        let pot = res.inventory_potential.as_ref().unwrap();
        let as_is = res.inventory_as_is.as_ref().unwrap();
        assert!(pot.total_raw >= as_is.total_raw);
        assert!(res.theoretical.total_raw >= pot.total_raw);

        // A limited processing search must keep the whole feasible baseline, not just its score.
        let mut limited = pot.clone();
        limited.truncated = true;
        limited.total_raw = as_is.total_raw - 20;
        limited.action_count = 2;
        let mut invalid = as_is.clone();
        invalid.toughness_met = Some(false);
        include_as_is(&req, &mut limited, &invalid, true);
        assert_eq!(limited.total_raw, as_is.total_raw - 20);
        include_as_is(&req, &mut limited, as_is, true);
        assert!(limited.truncated);
        assert_eq!(limited.total_raw, as_is.total_raw);
        assert_eq!(limited.action_count, 0);
        assert_eq!(limited.target_totals[0].build_raw, as_is.total_raw);
        assert!(limited.slots.iter().all(|s| s.action_hint.is_none()));

        // Also smoke-test dual-stat inventory solver on synthetic save
        let dual_res = solve_stat_cap_build(
            &StatCapRequest {
                secondary_effect_name: Some("武技伤害".to_string()),
                primary_threshold_raw: Some(500),
                ..req.clone()
            },
            Some(&snap),
            &cat,
            &temper,
            &scroll,
        )
        .unwrap();
        assert!(dual_res.inventory_potential.is_some());
        assert!(dual_res.inventory_as_is.is_some());
        for result in [as_is, dual_res.inventory_as_is.as_ref().unwrap()] {
            let chosen = result.slots.iter().find(|slot| slot.slot_key == "scroll").unwrap();
            assert_eq!(chosen.scroll_stable_key.as_deref(), Some(preferred_key.as_str()));
        }

        // Multi-target balanced farming build (no thresholds): 幸运 + 装备品掉落率
        let farm_req = StatCapRequest {
            effect_name: "幸运".to_string(),
            targets: vec![
                StatCapTargetSpec {
                    effect_name: "幸运".to_string(),
                    min_threshold_raw: None,
                },
                StatCapTargetSpec {
                    effect_name: "装备品掉落率".to_string(),
                    min_threshold_raw: None,
                },
            ],
            ..req.clone()
        };
        let farm_res = solve_stat_cap_build(&farm_req, Some(&snap), &cat, &temper, &scroll).unwrap();
        assert_eq!(farm_res.targets.len(), 2);
        assert_eq!(farm_res.theoretical.target_totals.len(), 2);
        let luck_th = &farm_res.theoretical.target_totals[0];
        let drop_th = &farm_res.theoretical.target_totals[1];
        assert!(
            luck_th.grand_total_raw >= 150,
            "expected multi-target theoretical 幸运 >= 150, got {}",
            luck_th.grand_total_formatted
        );
        assert!(
            drop_th.grand_total_raw >= 400,
            "expected multi-target theoretical 装备品掉落率 >= +40.0%, got {}",
            drop_th.grand_total_formatted
        );

        // 3-target balanced build: 幸运 + 装备品掉落率 + 获得精华
        let tri_req = StatCapRequest {
            effect_name: "幸运".to_string(),
            targets: vec![
                StatCapTargetSpec {
                    effect_name: "幸运".to_string(),
                    min_threshold_raw: None,
                },
                StatCapTargetSpec {
                    effect_name: "装备品掉落率".to_string(),
                    min_threshold_raw: None,
                },
                StatCapTargetSpec {
                    effect_name: "获得精华".to_string(),
                    min_threshold_raw: None,
                },
            ],
            ..req
        };
        let tri_res = solve_stat_cap_build(&tri_req, Some(&snap), &cat, &temper, &scroll).unwrap();
        assert_eq!(tri_res.targets.len(), 3);
        assert_eq!(tri_res.theoretical.target_totals.len(), 3);
        for tt in &tri_res.theoretical.target_totals {
            assert!(
                tt.grand_total_raw > 0,
                "3-target {} should have positive theoretical total, got {}",
                tt.effect_name,
                tt.grand_total_formatted
            );
        }

        // Enhanced martial arts catalog check (356 eligible arts across all weapon trees)
        let arts = list_enhanced_martial_arts();
        assert!(arts.len() >= 300, "expected >= 300 enhanced martial arts, got {}", arts.len());
        assert!(arts.iter().any(|a| a.name == "虎啸" && a.weapon_category == "大太刀"));
        assert!(arts.iter().any(|a| a.name == "居合" && a.weapon_category == "刀" && a.style == "samurai"));
        assert!(arts.iter().any(|a| a.name == "瑞云"));
    }

    #[test]
    fn stat_cap_toughness_constraints_and_thresholds() {
        assert_eq!(max_weight_for_agility("AA",630),125);
        assert_eq!(agility_from_weight(125,630,true).0.as_deref(),Some("AA"));
        assert_eq!(agility_from_weight(126,630,true).0.as_deref(),Some("A"));
        assert_eq!(agility_from_weight(125,630,false).0.as_deref(),Some("A"));
        assert_eq!(agility_from_weight(189,630,true).0.as_deref(),Some("A"));
        assert_eq!(min_toughness_for_target("any"), 0);
        assert_eq!(min_toughness_for_target("B"), 130);
        assert_eq!(min_toughness_for_target("A"), 260);
        assert_eq!(min_toughness_for_target("AA"), 320);
        assert_eq!(toughness_grade(127, true), "C");
        assert_eq!(toughness_grade(132, true), "B");
        assert_eq!(toughness_grade(259, true), "B");
        assert_eq!(toughness_grade(260, false), "A");
        assert_eq!(toughness_grade(320, false), "A");
        assert_eq!(toughness_grade(320, true), "AA");

        let cat = GameCatalog::load_embedded(EmbeddedBuild::V3110).unwrap();
        let temper = TemperRules::load_embedded(EmbeddedBuild::V3110).unwrap();
        let scroll = ScrollRules::load_embedded(EmbeddedBuild::V3110).unwrap();

        let base_req = StatCapRequest {
            effect_name: "武技精力消耗降低".to_string(),
            targets: Vec::new(),
            search_budget: 0,
            power_skill: false,
            clan_toughness: 0,
            style: StyleKind::Samurai,
            agility: "B".to_string(),
            toughness: "A".to_string(),
            allow_toughness_temper: false,
            min_rarity: 0,
            location: "all".to_string(),
            locked_only: false,
            stat_mode: "any".to_string(),
            main_weapon_category: None,
            main_weapon_enhanced_art_mode: "any".to_string(),
            main_weapon_enhanced_arts: Vec::new(),
            allow_temper: true,
            allow_grace_temper: true,
            attributes: [50, 50, 200, 50, 50, 50, 50],
            current_yang: None,
            pinned_slots: HashMap::new(),
            pinned_scroll_key: None,
            secondary_effect_name: None,
            primary_threshold_raw: None,
        };

        // Single-target with B agility + A toughness (no toughness temper): base toughness must be >= 260
        let res_a = solve_stat_cap_build(&base_req, None, &cat, &temper, &scroll).unwrap();
        assert_eq!(res_a.theoretical.toughness_met, Some(true));
        assert!(
            res_a.theoretical.toughness.unwrap_or(0) >= 260,
            "expected base toughness >= 260, got {:?}",
            res_a.theoretical.toughness
        );
        assert_eq!(res_a.theoretical.agility.as_deref(), Some("B"));

        // Single-target with AA toughness + temper enabled: potential toughness >= 320 & grade AA
        let res_aa = solve_stat_cap_build(
            &StatCapRequest {
                agility: "any".to_string(),
                toughness: "AA".to_string(),
                allow_toughness_temper: true,
                ..base_req.clone()
            },
            None,
            &cat,
            &temper,
            &scroll,
        )
        .unwrap();
        assert_eq!(res_aa.theoretical.toughness_met, Some(true));
        assert!(
            res_aa.theoretical.toughness_potential.unwrap_or(0) >= 320,
            "expected potential toughness >= 320, got {:?}",
            res_aa.theoretical.toughness_potential
        );
        assert_eq!(res_aa.theoretical.toughness_potential_grade.as_deref(), Some("AA"));

        // Multi-target (幸运 + 装备品掉落率) with A toughness constraint
        let res_multi = solve_stat_cap_build(
            &StatCapRequest {
                effect_name: "幸运".to_string(),
                targets: vec![
                    StatCapTargetSpec {
                        effect_name: "幸运".to_string(),
                        min_threshold_raw: None,
                    },
                    StatCapTargetSpec {
                        effect_name: "装备品掉落率".to_string(),
                        min_threshold_raw: None,
                    },
                ],
                agility: "B".to_string(),
                toughness: "A".to_string(),
                allow_toughness_temper: true,
                ..base_req
            },
            None,
            &cat,
            &temper,
            &scroll,
        )
        .unwrap();
        assert_eq!(res_multi.theoretical.toughness_met, Some(true));
        assert!(
            res_multi.theoretical.toughness_potential.unwrap_or(0) >= 260,
            "expected multi-target potential toughness >= 260, got {:?}",
            res_multi.theoretical.toughness_potential
        );
    }

    #[test]
    #[ignore = "requires local NIOH3_TEST_LIVE_SAVE path, read-only"]
    fn live_save_guardian_spirits_and_dual_stat_benchmark() {
        let path = std::env::var("NIOH3_TEST_LIVE_SAVE").expect("NIOH3_TEST_LIVE_SAVE");
        let raw = std::fs::read(&path).expect("read live save");
        let cat = GameCatalog::load_embedded(EmbeddedBuild::V3110).unwrap();
        let temper = TemperRules::load_embedded(EmbeddedBuild::V3110).unwrap();
        let scroll = ScrollRules::load_embedded(EmbeddedBuild::V3110).unwrap();

        let snap = crate::parser::parse_user_save(&raw, &path, &cat).unwrap();
        let ch = snap.character.as_ref().expect("character stats");
        assert!(!ch.guardian_spirits.is_empty(), "expected guardian spirits parsed from live save");
        let unlocked_cnt = ch.guardian_spirits.iter().filter(|g| g.unlocked).count();
        let enh_weps: Vec<_> = snap
            .items
            .iter()
            .filter_map(|i| {
                i.enhanced_martial_art_name
                    .as_deref()
                    .map(|art| (i.name.as_str(), art))
            })
            .collect();
        let cruc_weps: Vec<_> = snap
            .items
            .iter()
            .filter_map(|i| {
                i.crucible_martial_art_name
                    .as_deref()
                    .map(|art| (i.name.as_str(), art))
            })
            .collect();
        assert!(!enh_weps.is_empty(), "expected Ethereal weapons with enhanced_martial_art_name on live save");
        eprintln!(
            "Live Save Lv.{}: items={}, native_sets={}, equipped GS=({:?}, {:?}), unlocked GS={}/{}, enhanced_weps={} (sample={:?}), crucible_arts={}",
            ch.level,
            snap.items.len(),
            snap.native_sets.len(),
            ch.samurai_guardian_spirit_id,
            ch.ninja_guardian_spirit_id,
            unlocked_cnt,
            ch.guardian_spirits.len(),
            enh_weps.len(),
            &enh_weps[..enh_weps.len().min(6)],
            cruc_weps.len(),
        );
        for ns in &snap.native_sets {
            eprintln!(
                "  Native Set #{}: {} | GS=({:?}, {:?})",
                ns.index, ns.name, ns.samurai_guardian_spirit_id, ns.ninja_guardian_spirit_id
            );
        }

        let t0 = std::time::Instant::now();
        let req = StatCapRequest {
            effect_name: "武技精力消耗降低".to_string(),
            targets: Vec::new(),
            search_budget: 0,
            power_skill: false,
            clan_toughness: 0,
            style: StyleKind::Samurai,
            agility: "B".to_string(),
            toughness: "any".to_string(),
            allow_toughness_temper: true,
            min_rarity: 0,
            location: "all".to_string(),
            locked_only: false,
            stat_mode: "any".to_string(),
            main_weapon_category: None,
            main_weapon_enhanced_art_mode: "any".to_string(),
            main_weapon_enhanced_arts: Vec::new(),
            allow_temper: true,
            allow_grace_temper: true,
            attributes: ch.attributes,
            current_yang: None,
            pinned_slots: HashMap::new(),
            pinned_scroll_key: None,
            secondary_effect_name: Some("武技伤害".to_string()),
            primary_threshold_raw: Some(1000),
        };
        let res = solve_stat_cap_build(&req, Some(&snap), &cat, &temper, &scroll).unwrap();
        let elapsed_ms = t0.elapsed().as_millis();
        let pot = res.inventory_potential.as_ref().unwrap();
        let th = &res.theoretical;
        eprintln!(
            "Dual-stat solved in {}ms | Theoretical: {} (met={:?}) + 武技伤害 {:?} | Inventory Potential: {} (met={:?}) + 武技伤害 {:?} | External GS: {:?}",
            elapsed_ms,
            th.grand_total_formatted,
            th.threshold_met,
            th.secondary_grand_total_formatted,
            pot.grand_total_formatted,
            pot.threshold_met,
            pot.secondary_grand_total_formatted,
            res.external.sources.iter().find(|s| s.category == "guardian_spirit").map(|s| (&s.name, &s.detail))
        );
        assert!(res.combat_buffs.len() >= 1);

        let t1 = std::time::Instant::now();
        let farm_res = solve_stat_cap_build(
            &StatCapRequest {
                effect_name: "幸运".to_string(),
                targets: vec![
                    StatCapTargetSpec {
                        effect_name: "幸运".to_string(),
                        min_threshold_raw: None,
                    },
                    StatCapTargetSpec {
                        effect_name: "装备品掉落率".to_string(),
                        min_threshold_raw: None,
                    },
                ],
                secondary_effect_name: None,
                primary_threshold_raw: None,
                ..req
            },
            Some(&snap),
            &cat,
            &temper,
            &scroll,
        )
        .unwrap();
        let farm_ms = t1.elapsed().as_millis();
        let f_th = &farm_res.theoretical.target_totals;
        let f_pot = &farm_res.inventory_potential.as_ref().unwrap().target_totals;
        eprintln!(
            "Multi-target 幸运+装备品掉落率 solved in {}ms | Theoretical: {} {}, {} {} | Inventory Potential: {} {}, {} {}",
            farm_ms,
            f_th[0].effect_name,
            f_th[0].grand_total_formatted,
            f_th[1].effect_name,
            f_th[1].grand_total_formatted,
            f_pot[0].effect_name,
            f_pot[0].grand_total_formatted,
            f_pot[1].effect_name,
            f_pot[1].grand_total_formatted,
        );
    }
}
