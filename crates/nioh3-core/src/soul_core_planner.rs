//! Read-only Soul Core Shrine Reroll (`魂核洗词条`) simulator & optimal route planner
//! for PC builds 27435997 and 27649325.
//!
//! Licensed under GPL-3.0. Offer pool filtering, weighted draw, rarity roll, and
//! `+0x0C` counter progression are adapted from `Master-Bayesian/Nioh3-Scroll-Generator`.

use crate::lfmb::{GameCatalog, ItemKind};
use crate::parser::{InventoryItem, TemperContext};
use crate::scroll_sim::LcgStream;
use crate::temper_rules::{
    TemperEffectRule, TemperGroupRule, TemperRules, CATEGORY_CAPACITY_SLOTS,
};
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};

const MAX_SOUL_CORE_OFFERS: usize = 5;
const MAX_SOUL_CORE_STARS: usize = 2;
const MAX_SOUL_CORE_STEPS: usize = 500;
const SEED_COUNT: u32 = 0x1_0000;
const EMPTY_EID: u32 = 0xFFFF_FFFF;

fn item_flags_allow(effect_flags: u32, item_flags: u32) -> bool {
    (effect_flags & 4 == 0 || item_flags & 0x0800 != 0)
        && (effect_flags & 8 == 0 || item_flags & 0x1000 != 0)
}

fn replacement_flags_allow(flags: u32, group_unlocked: bool) -> bool {
    (flags & 0x200) == 0 && ((flags & 0x100) != 0 || group_unlocked)
}

fn progress_bucket(gate: u16) -> usize {
    match gate {
        0..=0x1B57 => 0,
        0x1B58..=0x1F3F => 1,
        0x1F40..=0x2327 => 2,
        _ => 3,
    }
}

fn draw_u32(rng: &mut LcgStream, count: u32) -> u32 {
    if count == 0 {
        return 0;
    }
    rng.index(count)
}

fn lottery(rng: &mut LcgStream, candidates: &[OfferCandidate<'_>]) -> Option<usize> {
    let total = candidates
        .iter()
        .map(|c| c.weight)
        .fold(0u32, u32::wrapping_add);
    let mut ticket = if total > 0 {
        draw_u32(rng, total.wrapping_add(1))
    } else {
        0
    };
    for (pos, candidate) in candidates.iter().enumerate() {
        let w = candidate.weight;
        if ticket <= w {
            return Some(pos);
        }
        ticket -= w;
    }
    None
}

fn roll_for_rarity(roll_lo: u32, roll_hi: u32, rng: &mut LcgStream) -> u8 {
    if roll_lo >= roll_hi {
        return roll_hi as u8;
    }
    let first = draw_u32(rng, 46);
    let second = draw_u32(rng, 46);
    roll_from_draws(roll_lo, roll_hi, first, second)
}

fn roll_from_draws(roll_lo: u32, roll_hi: u32, first: u32, second: u32) -> u8 {
    let score = first + second + if first == second { 10 } else { 0 };
    ((roll_hi - roll_lo) as f32 * score as f32 / 100.0 + roll_lo as f32) as u32 as u8
}

// The matching-draw bonus can reach the upper endpoint (45 + 45 + 10).
// Some intermediate scores are impossible, so don't interpolate the displayed tiers.
fn possible_rolls(lo: u32, hi: u32) -> BTreeSet<u8> {
    if lo >= hi {
        return BTreeSet::from([hi as u8]);
    }
    (0..46)
        .flat_map(|a| (0..46).map(move |b| roll_from_draws(lo, hi, a, b)))
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SoulCoreSlotState {
    pub slot: u8,
    pub group_key: u16,
    pub effect_id: u16,
    pub roll: u8,
    pub raw_value: i32,
    pub is_fixed: bool,
    pub is_star: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SoulCoreSimState {
    pub item_id: u16,
    pub level: u16,
    pub rarity: u8,
    pub item_seed: u32,
    pub reroll_count: u16,
    pub slots: Vec<SoulCoreSlotState>,
}

impl SoulCoreSimState {
    pub fn from_inventory_item(item: &InventoryItem, rules: &TemperRules) -> Result<Self, String> {
        if item.kind != ItemKind::SoulCore {
            return Err("仅支持魂核洗词条规划".to_string());
        }
        let item_rule = rules
            .item(item.item_id)
            .filter(|r| r.is_soul_core())
            .ok_or_else(|| format!("未在离线规则表中找到魂核 ID 0x{:04X}", item.item_id))?;
        let mut slots = Vec::with_capacity(item.effects.len());
        for eff in &item.effects {
            let is_innate = item_rule.innates.contains(&eff.effect_id);
            slots.push(SoulCoreSlotState {
                slot: eff.slot,
                group_key: eff.prefix,
                effect_id: eff.effect_id,
                roll: eff.roll_percent,
                raw_value: eff.raw_value as i32,
                is_fixed: eff.is_fixed || is_innate,
                is_star: eff.is_star,
            });
        }
        slots.sort_by_key(|s| s.slot);
        Ok(Self {
            item_id: item.item_id,
            level: item.level,
            rarity: item.rarity,
            item_seed: item.item_seed,
            reroll_count: item.reroll_count,
            slots,
        })
    }

    // PC 3.01.01, RVA 0x235BE06: all stars count, including protected slots.
    // Replacing a star with another star is allowed regardless of the total.
    fn allows_star_on(&self, slot: &SoulCoreSlotState) -> bool {
        slot.is_star || self.slots.iter().filter(|s| s.is_star).count() < MAX_SOUL_CORE_STARS
    }

    pub fn editable_slots(&self, rules: &TemperRules) -> Vec<u8> {
        let innates = rules
            .item(self.item_id)
            .map(|r| r.innates)
            .unwrap_or([0, 0]);
        self.slots
            .iter()
            .filter(|s| {
                !s.is_fixed
                    && s.effect_id != 0
                    && u32::from(s.effect_id) != EMPTY_EID
                    && !innates.contains(&s.effect_id)
            })
            .map(|s| s.slot)
            .collect()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SoulCoreOfferView {
    pub offer_index: usize,
    pub effect_id: u16,
    pub group_key: u16,
    pub name: String,
    pub formatted_value: String,
    pub roll: u8,
    pub raw_value: i32,
    pub is_star: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SoulCoreSlotInspect {
    pub slot: u8,
    pub effect_id: u16,
    pub group_key: u16,
    pub name: String,
    pub formatted_value: String,
    pub is_fixed: bool,
    pub is_star: bool,
    pub editable: bool,
    pub current_offers: Vec<SoulCoreOfferView>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SoulCoreValue {
    pub raw_value: i32,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SoulCorePoolOption {
    pub group_key: u16,
    pub name: String,
    pub is_star: bool,
    pub max_formatted_value: String,
    pub values: Vec<SoulCoreValue>,
    pub category: u16,
    pub unlocked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SoulCoreInspectPayload {
    pub game_build: String,
    pub supported: bool,
    pub unsupported_reason: Option<String>,
    pub item_id: u16,
    pub item_seed: u32,
    pub reroll_count: u16,
    pub difficulty: u8,
    pub unlocked_group_count: usize,
    pub slots: Vec<SoulCoreSlotInspect>,
    pub eligible_targets: Vec<SoulCorePoolOption>,
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct SoulCoreTarget {
    pub group_key: u16,
    pub min_raw_value: Option<i32>,
    pub max_raw_value: Option<i32>,
}

impl SoulCoreTarget {
    fn accepts(&self, value: i32) -> bool {
        self.min_raw_value.is_none_or(|min| value >= min)
            && self.max_raw_value.is_none_or(|max| value <= max)
    }

    fn matches(&self, slot: &SoulCoreSlotState) -> bool {
        self.group_key == slot.group_key && self.accepts(slot.raw_value)
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct SoulCorePlanRequest {
    #[serde(default)]
    pub targets: Vec<SoulCoreTarget>,
    // Older clients only specified the effect group.
    #[serde(default)]
    pub target_group_keys: Vec<u16>,
    #[serde(default)]
    pub protected_slots: Vec<u8>,
    #[serde(default = "default_max_steps")]
    pub max_steps: usize,
    #[serde(default = "default_max_routes")]
    pub max_routes: usize,
}

fn default_max_steps() -> usize {
    50
}
fn default_max_routes() -> usize {
    3
}

#[derive(Debug, Clone, Serialize)]
pub struct SoulCorePlanStep {
    pub step: usize,
    pub reroll_count_before: u16,
    pub action_kind: String, // "refresh" | "replace"
    pub target_slot: Option<u8>,
    pub chosen_offer_index: Option<usize>,
    pub chosen_effect_name: Option<String>,
    pub chosen_value: Option<String>,
    pub chosen_is_star: bool,
    pub slot_offers: Vec<SoulCoreOfferView>,
    pub slots_after: Vec<SoulCoreSlotSummary>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SoulCoreSlotSummary {
    pub slot: u8,
    pub group_key: u16,
    pub name: String,
    pub formatted_value: String,
    pub matched: bool,
    pub is_fixed: bool,
    pub is_star: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SoulCorePlanRoute {
    pub total_steps: usize,
    pub replace_count: usize,
    pub refresh_count: usize,
    pub matched_targets: usize,
    pub total_targets: usize,
    pub complete: bool,
    pub steps: Vec<SoulCorePlanStep>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SoulCorePlanResponse {
    pub status: String,
    pub message: String,
    pub routes: Vec<SoulCorePlanRoute>,
    pub expanded_states: usize,
    pub exact_depth_reached: usize,
}

#[derive(Clone, Copy)]
struct OfferCandidate<'a> {
    effect: &'a TemperEffectRule,
    group: &'a TemperGroupRule,
    weight: u32,
}

#[derive(Clone, Copy)]
struct RawOffer {
    effect_id: u16,
    group_key: u16,
    roll: u8,
}

fn base_weight(eff: &TemperEffectRule, ctx: &TemperContext, rarity: u8) -> f32 {
    let bucket = progress_bucket(eff.progress_gate);
    let gate_ok = ctx.progress[bucket] >= u32::from(eff.progress_gate);
    let mut w = if gate_ok { 1.0f32 } else { 0.0f32 };
    let diff_idx = match ctx.difficulty {
        3 => 1,
        4 => 2,
        5 => 3,
        _ => 0,
    };
    w *= eff.diff_mults[diff_idx];
    w *= eff.rarity_mults[usize::from(rarity).min(5)];
    if ctx.difficulty >= 5 && eff.area_key != 0 {
        w *= 0.5;
    }
    w
}

struct AffixConstraint<'a> {
    others: Vec<&'a TemperGroupRule>,
    remaining_caps: [u16; CATEGORY_CAPACITY_SLOTS],
}

impl<'a> AffixConstraint<'a> {
    fn from_state(rules: &'a TemperRules, state: &SoulCoreSimState, exclude_slot: u8) -> Self {
        let mut remaining_caps = rules.category_caps(state.rarity, 8);
        let mut others = Vec::with_capacity(state.slots.len());
        for s in &state.slots {
            if s.slot == exclude_slot {
                continue;
            }
            let g = rules
                .effect(s.effect_id)
                .and_then(|e| rules.group(e.group_key))
                .or_else(|| rules.group(s.group_key));
            if let Some(g) = g {
                if g.group_key != 0 {
                    others.push(g);
                    if let Some(cap) = remaining_caps.get_mut(usize::from(g.category)) {
                        *cap = cap.saturating_sub(1);
                    }
                }
            }
        }
        Self {
            others,
            remaining_caps,
        }
    }

    fn allows(&self, g: &TemperGroupRule) -> bool {
        if self.others.iter().any(|o| g.conflicts_with(o)) {
            return false;
        }
        if let Some(&cap) = self.remaining_caps.get(usize::from(g.category)) {
            if cap == 0 {
                return false;
            }
        }
        true
    }
}

// Level, rarity, progress and unlocks stay constant throughout a route. Keep
// the native row order and weights. Conflicts and star capacity vary by step and slot.
fn build_offer_pool<'a>(
    rules: &'a TemperRules,
    state: &SoulCoreSimState,
    ctx: &TemperContext,
) -> Vec<OfferCandidate<'a>> {
    let Some(item_rule) = rules.item(state.item_id).filter(|item| item.is_soul_core()) else {
        return Vec::new();
    };
    let unlocked_set: HashSet<u16> = ctx.soul_unlocked_groups.iter().copied().collect();
    let mut out = Vec::new();
    for eff in &rules.effects {
        // Standard lane (bit 0x40) + item flags
        if (eff.flags & 0x40) == 0 || !item_flags_allow(eff.flags, item_rule.item_flags) {
            continue;
        }
        let Some(group) = rules.group(eff.group_key) else {
            continue;
        };
        if group.group_key == 0
            || !replacement_flags_allow(eff.flags, unlocked_set.contains(&group.group_key))
        {
            continue;
        }
        let slot_w = eff.weight_for_col(item_rule.weight_col);
        if slot_w == 0 {
            continue;
        }
        let weight = (f32::from(slot_w) * 100.0 * base_weight(eff, ctx, state.rarity)) as u32;
        if weight != 0 {
            out.push(OfferCandidate {
                effect: eff,
                group,
                weight,
            });
        }
    }
    out
}

fn draw_offers_raw(
    rules: &TemperRules,
    state: &SoulCoreSimState,
    slot: u8,
    pool: &[OfferCandidate<'_>],
) -> Vec<RawOffer> {
    let Some(cur) = state.slots.iter().find(|s| s.slot == slot) else {
        return Vec::new();
    };
    if cur.is_fixed
        || rules
            .item(state.item_id)
            .is_none_or(|r| r.innates.contains(&cur.effect_id))
    {
        return Vec::new();
    }
    let old_group = rules
        .effect(cur.effect_id)
        .map(|e| e.group_key)
        .unwrap_or(cur.group_key);
    let constraint = AffixConstraint::from_state(rules, state, slot);
    // Filter rows before the weighted draw. Ordinary and starred variants can share a group.
    let allow_star = state.allows_star_on(cur);
    let mut remaining: Vec<_> = pool
        .iter()
        .copied()
        .filter(|c| {
            (allow_star || !c.effect.is_star_row())
                && c.group.group_key != old_group
                && constraint.allows(c.group)
        })
        .collect();
    let Some(rar) = rules.rarity_rolls.get(usize::from(state.rarity)) else {
        return Vec::new();
    };
    let mut rng = LcgStream::new(state.item_seed.wrapping_add(u32::from(state.reroll_count)));
    // Native routine discards one draw before picking the 5 offers.
    draw_u32(&mut rng, SEED_COUNT);
    let mut offers = Vec::with_capacity(MAX_SOUL_CORE_OFFERS);
    for _ in 0..MAX_SOUL_CORE_OFFERS {
        let Some(pos) = lottery(&mut rng, &remaining) else {
            break;
        };
        let picked = remaining[pos];
        let roll = roll_for_rarity(rar.roll_lo, rar.roll_hi, &mut rng);
        offers.push(RawOffer {
            effect_id: picked.effect.effect_id,
            group_key: picked.group.group_key,
            roll,
        });
        remaining.retain(|c| c.group.group_key != picked.group.group_key);
    }
    offers
}

fn format_offer(
    offer_index: usize,
    raw: RawOffer,
    rules: &TemperRules,
    state: &SoulCoreSimState,
    catalog: &GameCatalog,
) -> SoulCoreOfferView {
    let eff = rules.effect(raw.effect_id);
    let raw_value = eff
        .map(|e| rules.compute_effect_value(e, raw.roll, state.level, state.rarity, false))
        .unwrap_or(0);
    let is_star = eff.is_some_and(TemperEffectRule::is_star_row);
    let (name, formatted_value) = catalog
        .effect_templates
        .get(&raw.group_key)
        .map(|tpl| (tpl.name.clone(), tpl.format_value(raw_value.max(0) as u32)))
        .unwrap_or_else(|| {
            (
                format!("词条 (0x{:04X})", raw.group_key),
                if raw_value != 0 {
                    raw_value.to_string()
                } else {
                    String::new()
                },
            )
        });
    SoulCoreOfferView {
        offer_index,
        effect_id: raw.effect_id,
        group_key: raw.group_key,
        name,
        formatted_value,
        roll: raw.roll,
        raw_value,
        is_star,
    }
}

fn apply_offer(
    state: &SoulCoreSimState,
    slot: u8,
    offer: RawOffer,
    rules: &TemperRules,
) -> SoulCoreSimState {
    let mut next = state.clone();
    next.reroll_count = next.reroll_count.wrapping_add(1);
    let eff = rules.effect(offer.effect_id);
    let raw_value = eff
        .map(|e| rules.compute_effect_value(e, offer.roll, state.level, state.rarity, false))
        .unwrap_or(0);
    let is_star = eff.is_some_and(TemperEffectRule::is_star_row);
    if let Some(s) = next.slots.iter_mut().find(|s| s.slot == slot) {
        s.group_key = offer.group_key;
        s.effect_id = offer.effect_id;
        s.roll = offer.roll;
        s.raw_value = raw_value;
        // RVA 0xFE2515: replacing with an ordinary row releases the star.
        s.is_star = is_star;
    }
    next
}

fn apply_refresh(state: &SoulCoreSimState) -> SoulCoreSimState {
    let mut next = state.clone();
    next.reroll_count = next.reroll_count.wrapping_add(1);
    next
}

fn summarize_slots(
    state: &SoulCoreSimState,
    catalog: &GameCatalog,
    targets: &[SoulCoreTarget],
) -> Vec<SoulCoreSlotSummary> {
    state
        .slots
        .iter()
        .map(|s| {
            let (name, formatted_value) = catalog
                .effect_templates
                .get(&s.group_key)
                .map(|tpl| {
                    (
                        tpl.name.clone(),
                        tpl.format_value(s.raw_value.max(0) as u32),
                    )
                })
                .unwrap_or_else(|| (format!("词条 (0x{:04X})", s.group_key), String::new()));
            SoulCoreSlotSummary {
                slot: s.slot,
                matched: targets.iter().any(|target| target.matches(s)),
                group_key: s.group_key,
                name,
                formatted_value,
                is_fixed: s.is_fixed,
                is_star: s.is_star,
            }
        })
        .collect()
}

pub fn eligible_targets_for_soul_core(
    rules: &TemperRules,
    state: &SoulCoreSimState,
    ctx: &TemperContext,
    catalog: &GameCatalog,
) -> Vec<SoulCorePoolOption> {
    target_options(rules, state, &build_offer_pool(rules, state, ctx), catalog)
}

fn target_options(
    rules: &TemperRules,
    state: &SoulCoreSimState,
    pool: &[OfferCandidate<'_>],
    catalog: &GameCatalog,
) -> Vec<SoulCorePoolOption> {
    let Some(rarity) = rules.rarity_rolls.get(usize::from(state.rarity)) else {
        return Vec::new();
    };
    let rolls = possible_rolls(rarity.roll_lo, rarity.roll_hi);
    let mut by_group: HashMap<u16, (bool, BTreeSet<i32>)> = HashMap::new();
    for candidate in pool {
        let eff = candidate.effect;
        let (star, values) = by_group.entry(eff.group_key).or_default();
        *star |= eff.is_star_row();
        values.extend(
            rolls.iter().map(|&roll| {
                rules.compute_effect_value(eff, roll, state.level, state.rarity, false)
            }),
        );
    }
    let mut out: Vec<SoulCorePoolOption> = by_group
        .into_iter()
        .filter_map(|(gk, (is_star, raw_values))| {
            let tpl = catalog.effect_templates.get(&gk)?;
            if tpl.name.is_empty() || tpl.name == "备用" {
                return None;
            }
            let values: Vec<_> = raw_values
                .into_iter()
                .map(|raw_value| SoulCoreValue {
                    raw_value,
                    label: tpl.format_value(raw_value.max(0) as u32),
                })
                .collect();
            Some(SoulCorePoolOption {
                group_key: gk,
                name: tpl.name.clone(),
                is_star,
                max_formatted_value: values.last()?.label.clone(),
                values,
                category: rules.group(gk)?.category,
                unlocked: true,
            })
        })
        .collect();
    out.sort_by(|a, b| b.is_star.cmp(&a.is_star).then_with(|| a.name.cmp(&b.name)));
    out
}

pub fn inspect_soul_core(
    rules: &TemperRules,
    item: &InventoryItem,
    ctx: &TemperContext,
    catalog: &GameCatalog,
) -> SoulCoreInspectPayload {
    let state = match SoulCoreSimState::from_inventory_item(item, rules) {
        Ok(s) => s,
        Err(reason) => {
            return SoulCoreInspectPayload {
                game_build: rules.game_build.clone(),
                supported: false,
                unsupported_reason: Some(reason),
                item_id: item.item_id,
                item_seed: item.item_seed,
                reroll_count: item.reroll_count,
                difficulty: ctx.difficulty,
                unlocked_group_count: ctx.soul_unlocked_groups.len(),
                slots: Vec::new(),
                eligible_targets: Vec::new(),
            };
        }
    };
    let pool = build_offer_pool(rules, &state, ctx);
    let editable_set: HashSet<u8> = state.editable_slots(rules).into_iter().collect();
    let slots = state
        .slots
        .iter()
        .map(|s| {
            let editable = editable_set.contains(&s.slot);
            let current_offers = if editable {
                draw_offers_raw(rules, &state, s.slot, &pool)
                    .into_iter()
                    .enumerate()
                    .map(|(i, raw)| format_offer(i, raw, rules, &state, catalog))
                    .collect()
            } else {
                Vec::new()
            };
            let (name, formatted_value) = catalog
                .effect_templates
                .get(&s.group_key)
                .map(|tpl| {
                    (
                        tpl.name.clone(),
                        tpl.format_value(s.raw_value.max(0) as u32),
                    )
                })
                .unwrap_or_else(|| (format!("词条 (0x{:04X})", s.group_key), String::new()));
            SoulCoreSlotInspect {
                slot: s.slot,
                effect_id: s.effect_id,
                group_key: s.group_key,
                name,
                formatted_value,
                is_fixed: s.is_fixed,
                is_star: s.is_star,
                editable,
                current_offers,
            }
        })
        .collect();
    let eligible_targets = target_options(rules, &state, &pool, catalog);
    let supported = !editable_set.is_empty();
    SoulCoreInspectPayload {
        game_build: rules.game_build.clone(),
        supported,
        unsupported_reason: if supported {
            None
        } else {
            Some("该魂核没有可重洗的非固有词条槽位".to_string())
        },
        item_id: state.item_id,
        item_seed: state.item_seed,
        reroll_count: state.reroll_count,
        difficulty: ctx.difficulty,
        unlocked_group_count: ctx.soul_unlocked_groups.len(),
        slots,
        eligible_targets,
    }
}

#[derive(Clone, Copy)]
enum SimAction {
    Refresh,
    Replace {
        slot: u8,
        offer_index: usize,
        offer: RawOffer,
    },
}

struct SearchNode {
    state: SoulCoreSimState,
    parent: Option<(Rc<SearchNode>, SimAction)>,
    replace_count: usize,
}

fn matched_target_count(state: &SoulCoreSimState, targets: &[SoulCoreTarget]) -> usize {
    targets
        .iter()
        .filter(|tg| state.slots.iter().any(|s| tg.matches(s)))
        .count()
}

type SoulSlotKey = (u8, u16, i32, bool);

fn state_key(state: &SoulCoreSimState) -> (u16, Vec<SoulSlotKey>) {
    (
        state.reroll_count,
        state
            .slots
            .iter()
            .map(|s| (s.slot, s.group_key, s.raw_value, s.is_star))
            .collect(),
    )
}

fn reconstruct_route(
    end: &SearchNode,
    targets: &[SoulCoreTarget],
    rules: &TemperRules,
    pool: &[OfferCandidate<'_>],
    catalog: &GameCatalog,
) -> SoulCorePlanRoute {
    let mut chain = Vec::new();
    let mut cur = end;
    while let Some((parent, action)) = &cur.parent {
        chain.push((&parent.state, &cur.state, *action));
        cur = parent;
    }
    chain.reverse();
    let mut replace_count = 0usize;
    let mut refresh_count = 0usize;
    let mut steps = Vec::with_capacity(chain.len());
    for (idx, (before, after, action)) in chain.into_iter().enumerate() {
        let (
            action_kind,
            target_slot,
            chosen_offer_index,
            chosen_effect_name,
            chosen_value,
            chosen_is_star,
            slot_offers,
        ) = match action {
            SimAction::Refresh => {
                refresh_count += 1;
                (
                    "refresh".to_string(),
                    None,
                    None,
                    None,
                    None,
                    false,
                    Vec::new(),
                )
            }
            SimAction::Replace {
                slot,
                offer_index,
                offer,
            } => {
                replace_count += 1;
                let offers: Vec<SoulCoreOfferView> = draw_offers_raw(rules, before, slot, pool)
                    .into_iter()
                    .enumerate()
                    .map(|(i, raw)| format_offer(i, raw, rules, before, catalog))
                    .collect();
                let chosen = format_offer(offer_index, offer, rules, before, catalog);
                (
                    "replace".to_string(),
                    Some(slot),
                    Some(offer_index),
                    Some(chosen.name),
                    Some(chosen.formatted_value),
                    chosen.is_star,
                    offers,
                )
            }
        };
        steps.push(SoulCorePlanStep {
            step: idx + 1,
            reroll_count_before: before.reroll_count,
            action_kind,
            target_slot,
            chosen_offer_index,
            chosen_effect_name,
            chosen_value,
            chosen_is_star,
            slot_offers,
            slots_after: summarize_slots(after, catalog, targets),
        });
    }
    let matched = matched_target_count(&end.state, targets);
    SoulCorePlanRoute {
        total_steps: steps.len(),
        replace_count,
        refresh_count,
        matched_targets: matched,
        total_targets: targets.len(),
        complete: matched == targets.len(),
        steps,
    }
}

pub fn plan_soul_core_route(
    rules: &TemperRules,
    item: &InventoryItem,
    ctx: &TemperContext,
    request: &SoulCorePlanRequest,
    catalog: &GameCatalog,
    cancel: &AtomicBool,
) -> Result<SoulCorePlanResponse, String> {
    let initial = SoulCoreSimState::from_inventory_item(item, rules)?;
    let mut targets = request.targets.clone();
    let mut seen = HashSet::new();
    for target in &targets {
        if target.group_key == 0 || !seen.insert(target.group_key) {
            return Err("目标词条无效或重复，请重新选择。".into());
        }
        if matches!((target.min_raw_value, target.max_raw_value), (Some(lo), Some(hi)) if lo > hi) {
            return Err("目标词条的下限不能高于上限。".into());
        }
    }
    for &g in &request.target_group_keys {
        if g != 0 && seen.insert(g) {
            targets.push(SoulCoreTarget {
                group_key: g,
                ..Default::default()
            });
        }
    }
    if targets.is_empty() {
        return Err("请至少选择 1 条目标词条".to_string());
    }

    let protected: HashSet<u8> = request.protected_slots.iter().copied().collect();
    let editable_slots: Vec<u8> = initial
        .editable_slots(rules)
        .into_iter()
        .filter(|s| !protected.contains(s))
        .collect();

    let already_matched = matched_target_count(&initial, &targets);
    if already_matched == targets.len() {
        return Ok(SoulCorePlanResponse {
            status: "already_satisfied".to_string(),
            message: "当前魂核的全部目标词条均已达标，无需重洗。".to_string(),
            routes: Vec::new(),
            expanded_states: 1,
            exact_depth_reached: 0,
        });
    }

    let missing_targets: Vec<_> = targets
        .iter()
        .filter(|tg| !initial.slots.iter().any(|s| tg.matches(s)))
        .collect();
    let available = initial
        .slots
        .iter()
        .filter(|s| {
            editable_slots.contains(&s.slot) && !targets.iter().any(|target| target.matches(s))
        })
        .count();
    if available < missing_targets.len() {
        return Ok(SoulCorePlanResponse {
            status: "impossible".to_string(),
            message: format!(
                "还有 {} 条目标未达标，可用槽位仅有 {} 个。请检查槽位保护、目标范围或数量。",
                missing_targets.len(),
                available
            ),
            routes: Vec::new(),
            expanded_states: 0,
            exact_depth_reached: 0,
        });
    }

    // Check pairwise target conflicts and conflicts with fixed/protected slots
    let locked_groups: Vec<&TemperGroupRule> = initial
        .slots
        .iter()
        .filter(|s| s.is_fixed || protected.contains(&s.slot))
        .filter_map(|s| rules.group(s.group_key))
        .collect();
    let pool = build_offer_pool(rules, &initial, ctx);
    let eligible_pool = target_options(rules, &initial, &pool, catalog);
    // Only immovable stars block an entire route. Check the actual values:
    // a group such as Luck has both ordinary and starred rows.
    let can_roll_star = initial
        .slots
        .iter()
        .any(|s| editable_slots.contains(&s.slot) && initial.allows_star_on(s));
    let ordinary_options = (!can_roll_star).then(|| {
        let ordinary: Vec<_> = pool
            .iter()
            .copied()
            .filter(|c| !c.effect.is_star_row())
            .collect();
        target_options(rules, &initial, &ordinary, catalog)
    });
    for target in missing_targets {
        let tg = target.group_key;
        let Some(option) = eligible_pool.iter().find(|o| o.group_key == tg) else {
            let name = catalog
                .effect_templates
                .get(&tg)
                .map(|t| t.name.as_str())
                .unwrap_or("该词条");
            return Ok(SoulCorePlanResponse {
                status: "impossible".to_string(),
                message: format!("「{name}」不在该魂核当前已解锁的重洗词条池中。"),
                routes: Vec::new(),
                expanded_states: 0,
                exact_depth_reached: 0,
            });
        };
        if !option.values.iter().any(|v| target.accepts(v.raw_value)) {
            return Ok(SoulCorePlanResponse {
                status: "impossible".to_string(),
                message: format!(
                    "「{}」没有可洗出的档位落在所选范围内，请调整上下限。",
                    option.name
                ),
                routes: Vec::new(),
                expanded_states: 0,
                exact_depth_reached: 0,
            });
        }
        if ordinary_options.as_ref().is_some_and(|options| {
            !options
                .iter()
                .any(|o| o.group_key == tg && o.values.iter().any(|v| target.accepts(v.raw_value)))
        }) {
            return Ok(SoulCorePlanResponse {
                status: "impossible".to_string(),
                message: format!(
                    "两条星号词条都不能替换，普通槽无法再洗出星号。「{}」在所选范围内只有星号版。请调整目标或允许替换一条星号词条。",
                    option.name
                ),
                routes: Vec::new(),
                expanded_states: 0,
                exact_depth_reached: 0,
            });
        }
        if let Some(g) = rules.group(tg) {
            if let Some(conflict) = locked_groups.iter().find(|o| g.conflicts_with(o)) {
                let n1 = catalog
                    .effect_templates
                    .get(&tg)
                    .map(|t| t.name.as_str())
                    .unwrap_or("目标词条");
                let n2 = catalog
                    .effect_templates
                    .get(&conflict.group_key)
                    .map(|t| t.name.as_str())
                    .unwrap_or("固定/保护词条");
                return Ok(SoulCorePlanResponse {
                    status: "impossible".to_string(),
                    message: format!(
                        "目标词条「{n1}」与固有/已保护词条「{n2}」互斥冲突，无法共存。"
                    ),
                    routes: Vec::new(),
                    expanded_states: 0,
                    exact_depth_reached: 0,
                });
            }
        }
    }
    for i in 0..targets.len() {
        for j in (i + 1)..targets.len() {
            if let (Some(g1), Some(g2)) = (
                rules.group(targets[i].group_key),
                rules.group(targets[j].group_key),
            ) {
                if g1.conflicts_with(g2) {
                    let n1 = catalog
                        .effect_templates
                        .get(&targets[i].group_key)
                        .map(|t| t.name.as_str())
                        .unwrap_or("词条A");
                    let n2 = catalog
                        .effect_templates
                        .get(&targets[j].group_key)
                        .map(|t| t.name.as_str())
                        .unwrap_or("词条B");
                    return Ok(SoulCorePlanResponse {
                        status: "impossible".to_string(),
                        message: format!("所选目标「{n1}」与「{n2}」互斥冲突，无法共存。"),
                        routes: Vec::new(),
                        expanded_states: 0,
                        exact_depth_reached: 0,
                    });
                }
            }
        }
    }

    let max_steps = request.max_steps.clamp(1, MAX_SOUL_CORE_STEPS);
    let max_routes = request.max_routes.clamp(1, 5);

    // Guided beam search with exact shallow layers
    const EXACT_DEPTH: usize = 3;
    const BEAM_WIDTH: usize = 320;
    // Limit depth and beam width rather than exhausting a shared state budget.
    // Pruned branches drop as soon as no surviving route needs their history.
    let mut frontier = vec![Rc::new(SearchNode {
        state: initial,
        parent: None,
        replace_count: 0,
    })];
    let mut complete = Vec::new();
    let mut best_partial: Option<(usize, Rc<SearchNode>)> = None;
    let mut expanded_states = 0usize;
    let mut exact_depth_reached = 0usize;

    for depth in 0..max_steps {
        if frontier.is_empty() {
            break;
        }
        // Both actions advance the counter by one, so only nodes at the
        // same depth can share a state over this 500-step horizon.
        let mut visited = HashSet::new();
        let mut next_frontier = Vec::new();
        for node in frontier {
            if cancel.load(Ordering::Relaxed) {
                return Ok(SoulCorePlanResponse {
                    status: "cancelled".to_string(),
                    message: "已取消计算。".to_string(),
                    routes: Vec::new(),
                    expanded_states,
                    exact_depth_reached,
                });
            }
            expanded_states += 1;

            let cur_state = &node.state;
            let cur_replaces = node.replace_count;
            let cur_matched = matched_target_count(cur_state, &targets);

            // A matching name with an out-of-range value still needs replacement.
            for &slot in &editable_slots {
                let slot_has_target = cur_state
                    .slots
                    .iter()
                    .any(|s| s.slot == slot && targets.iter().any(|tg| tg.matches(s)));
                if slot_has_target {
                    continue;
                }
                let offers = draw_offers_raw(rules, cur_state, slot, &pool);
                for (offer_index, offer) in offers.into_iter().enumerate() {
                    let next_state = apply_offer(cur_state, slot, offer, rules);
                    let next_matched = matched_target_count(&next_state, &targets);
                    // Beyond exact depth, only branch on replacing with a target (or 1st non-target to perturb pool if needed)
                    if depth >= EXACT_DEPTH && next_matched == cur_matched && offer_index > 0 {
                        continue;
                    }
                    let key = state_key(&next_state);
                    if !visited.insert(key) {
                        continue;
                    }
                    let next = Rc::new(SearchNode {
                        state: next_state,
                        parent: Some((
                            Rc::clone(&node),
                            SimAction::Replace {
                                slot,
                                offer_index,
                                offer,
                            },
                        )),
                        replace_count: cur_replaces + 1,
                    });
                    if next_matched == targets.len() {
                        complete.push(next);
                        if complete.len() >= max_routes {
                            break;
                        }
                    } else {
                        if next_matched > cur_matched
                            && best_partial
                                .as_ref()
                                .is_none_or(|(best, _)| next_matched > *best)
                        {
                            best_partial = Some((next_matched, Rc::clone(&next)));
                        }
                        let score = (next_matched, Reverse(next.replace_count), false);
                        next_frontier.push((next, score));
                    }
                }
                if complete.len() >= max_routes {
                    break;
                }
            }
            if complete.len() >= max_routes {
                break;
            }

            // 2. Refresh action (increment reroll_count without replacing any slot)
            let ref_state = apply_refresh(cur_state);
            let ref_key = state_key(&ref_state);
            if visited.insert(ref_key) {
                let refreshed = Rc::new(SearchNode {
                    state: ref_state,
                    parent: Some((node, SimAction::Refresh)),
                    replace_count: cur_replaces,
                });
                let score = (cur_matched, Reverse(cur_replaces), true);
                next_frontier.push((refreshed, score));
            }
        }

        if depth < EXACT_DEPTH {
            exact_depth_reached = depth + 1;
        }
        if !complete.is_empty() {
            break;
        }
        if depth >= EXACT_DEPTH && next_frontier.len() > BEAM_WIDTH {
            next_frontier.sort_by(|a, b| b.1.cmp(&a.1));
            next_frontier.truncate(BEAM_WIDTH);
        }
        frontier = next_frontier.into_iter().map(|(node, _)| node).collect();
    }

    if !complete.is_empty() {
        let mut routes: Vec<SoulCorePlanRoute> = complete
            .iter()
            .map(|node| reconstruct_route(node, &targets, rules, &pool, catalog))
            .collect();
        routes.sort_by_key(|r| (r.total_steps, r.replace_count));
        routes.truncate(max_routes);
        let best = &routes[0];
        return Ok(SoulCorePlanResponse {
            status: "found".to_string(),
            message: format!(
                "全部目标达标，共需 {} 步（刷新 {} 次 + 替换 {} 次）。",
                best.total_steps, best.refresh_count, best.replace_count
            ),
            routes,
            expanded_states,
            exact_depth_reached,
        });
    }

    if let Some((matched, node)) = best_partial {
        let route = reconstruct_route(&node, &targets, rules, &pool, catalog);
        return Ok(SoulCorePlanResponse {
            status: "partial".to_string(),
            message: format!(
                "在 {} 步上限内未凑齐全部 {} 条目标，返回最接近路线（达成 {}/{} 条）。可适当提高搜索步数重试。",
                max_steps,
                targets.len(),
                matched,
                targets.len()
            ),
            routes: vec![route],
            expanded_states,
            exact_depth_reached,
        });
    }

    Ok(SoulCorePlanResponse {
        status: "not_found".to_string(),
        message: format!(
            "在 {} 步内未找到达标路线，可放宽范围、增加步数或更换魂核。",
            max_steps
        ),
        routes: Vec::new(),
        expanded_states,
        exact_depth_reached,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parser::{ItemEffect, ItemLocation};

    fn synthetic_soul_core_item(rules: &TemperRules) -> InventoryItem {
        // Pick a real Soul Core from embedded temper_rules (e.g. 牛头鬼 36989 or first soul core)
        let core = rules
            .items
            .iter()
            .find(|i| i.is_soul_core() && i.innates[0] != 0)
            .expect("soul core in rules");
        let inn0 = rules.effect(core.innates[0]).unwrap();
        let inn1 = rules.effect(core.innates[1]).unwrap();
        // Find one non-innate normal soul core effect for slot 2
        let slot2 = rules
            .effects
            .iter()
            .find(|e| {
                (e.flags & 0x40) != 0
                    && (e.flags & 0x100) != 0
                    && e.weight_for_col(core.weight_col) > 0
                    && e.group_key != inn0.group_key
                    && e.group_key != inn1.group_key
            })
            .unwrap();
        let mk_eff = |slot: u8, e: &TemperEffectRule, fixed: bool| ItemEffect {
            slot,
            prefix: e.group_key,
            effect_id: e.effect_id,
            name: String::new(),
            raw_value: 10,
            formatted_value: String::new(),
            is_star: e.is_star_row(),
            is_grace: false,
            is_set_bonus: false,
            is_fixed: fixed,
            required_magic: None,
            finishing_grace_name: None,
            is_tempered: false,
            is_accessory_skill: false,
            is_soul_core_special: false,
            has_flag_0x08: false,
            conflict_pool: 0,
            meta_b9: if fixed { 0x40 } else { 0 },
            meta_b10: if e.is_star_row() { 0x04 } else { 0 },
            recognized: true,
            roll_percent: 80,
            tail_1: 0,
        };
        InventoryItem {
            uid: 1,
            inv_index: 1,
            location: ItemLocation::Backpack,
            slot_index: 0,
            file_offset: 0,
            item_id: core.item_id,
            appearance_id: core.item_id,
            name: "测试魂核".to_string(),
            category_id: 0x36,
            category: "魂核".to_string(),
            kind: ItemKind::SoulCore,
            style_hint: None,
            armor_weight: None,
            base_weight_tenths: None,
            base_toughness: None,
            armor_remodel: None,
            level: 185,
            plus_value: 0,
            rarity: 5,
            rarity_name: "神宝".to_string(),
            familiarity_raw: 0,
            flags1: 0,
            flags2: 0,
            locked: false,
            is_new: false,
            is_favourite: false,
            is_crucible: false,
            enhanced_martial_art_id: None,
            enhanced_martial_art_name: None,
            crucible_martial_art_name: None,
            equipped_samurai_slot: None,
            equipped_ninja_slot: None,
            equipped_onmyo_seat: None,
            soul_core: None,
            referenced_by_sets: Vec::new(),
            effects: vec![
                mk_eff(0, inn0, true),
                mk_eff(1, inn1, true),
                mk_eff(2, slot2, false),
            ],
            grace_name: None,
            set_name: None,
            star_count: 0,
            affix_slot_count: 3,
            stat_reqs: [0; 7],
            has_unknown_fields: false,
            scroll_unlocked: None,
            scroll_remaining_attempts: None,
            scroll_clear_count: None,
            scroll_seed: None,
            scroll_revision: None,
            scroll_pity: None,
            scroll_painted: None,
            scroll_raw_flags: None,
            scroll_residuals: vec![],
            scroll_seventh_affix_round: None,
            item_seed: 0x1234_5678,
            reroll_count: 0,
            item_raw_flags: 0,
        }
    }

    // PC 3.01.01, reported against 0.1.4. The screenshot gives the seed, counter,
    // slots and offers, not the individual unlocks. Use a fully unlocked test pool.
    fn ibaraki_75(rules: &TemperRules) -> (InventoryItem, TemperContext) {
        let mut item = synthetic_soul_core_item(rules);
        item.item_id = 60256;
        item.appearance_id = item.item_id;
        item.name = "茨木童子魂核".into();
        item.level = 190;
        item.plus_value = 40;
        item.item_seed = 0x1A05_0001;
        item.reroll_count = 75;
        item.star_count = 2;
        item.affix_slot_count = 5;
        let template = item.effects[2].clone();
        item.effects = [
            (50866, 21),
            (31688, 57),
            (32626, 6),
            (30791, 172),
            (41977, 56),
        ]
        .into_iter()
        .enumerate()
        .map(|(slot, (effect_id, raw_value))| ItemEffect {
            slot: slot as u8,
            effect_id,
            prefix: rules.effect(effect_id).unwrap().group_key,
            raw_value,
            is_fixed: slot < 2,
            meta_b9: if slot < 2 { 0x40 } else { 0 },
            is_star: slot >= 3,
            meta_b10: if slot >= 3 { 4 } else { 0 },
            ..template.clone()
        })
        .collect();
        let col = rules.item(item.item_id).unwrap().weight_col;
        let ctx = TemperContext {
            difficulty: 4,
            progress: [9999; 4],
            soul_unlocked_groups: rules
                .effects
                .iter()
                .filter(|e| e.weight_for_col(col) > 0)
                .map(|e| e.group_key)
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect(),
            smith_manuals: vec![],
        };
        (item, ctx)
    }

    #[test]
    fn ibaraki_two_stars_shrine_preview_and_protected_route() {
        for build in [crate::EmbeddedBuild::V3110, crate::EmbeddedBuild::V3020] {
            let rules = TemperRules::load_embedded(build).unwrap();
            let catalog = GameCatalog::load_embedded(build).unwrap();
            let (item, ctx) = ibaraki_75(&rules);
            let preview = inspect_soul_core(&rules, &item, &ctx, &catalog);
            let offers = &preview.slots[2].current_offers;
            let expected = [39520, 49056, 44821, 11822, 45912];
            assert_eq!(
                offers.iter().map(|o| o.group_key).collect::<Vec<_>>(),
                expected
            );
            assert!(offers.iter().all(|o| !o.is_star));
            assert_eq!(offers[0].name, "忍术伤害吸取体力");
            assert_eq!(offers[0].formatted_value, "B-");
            assert_eq!(offers[1].formatted_value, "-0.8%");
            assert_eq!(offers[4].formatted_value, "+8.0%");

            let request = SoulCorePlanRequest {
                targets: vec![],
                target_group_keys: vec![39520],
                protected_slots: vec![3, 4],
                max_steps: 1,
                max_routes: 1,
            };
            let result = plan_soul_core_route(
                &rules,
                &item,
                &ctx,
                &request,
                &catalog,
                &AtomicBool::new(false),
            )
            .unwrap();
            assert_eq!(result.status, "found");
            let step = &result.routes[0].steps[0];
            assert_eq!(
                (step.target_slot, step.chosen_offer_index),
                (Some(2), Some(0))
            );
            assert_eq!(
                step.slot_offers
                    .iter()
                    .map(|o| o.group_key)
                    .collect::<Vec<_>>(),
                expected
            );
            assert_eq!(step.slots_after[3].group_key, 65072);
            assert_eq!(step.slots_after[4].group_key, 48731);
            assert!(step.slots_after[3].is_star && step.slots_after[4].is_star);
        }
    }

    #[test]
    fn ibaraki_star_swap_refresh_and_route_identity() {
        let rules = TemperRules::load_embedded(crate::EmbeddedBuild::V3110).unwrap();
        let (item, ctx) = ibaraki_75(&rules);
        let state = SoulCoreSimState::from_inventory_item(&item, &rules).unwrap();
        let pool = build_offer_pool(&rules, &state, &ctx);
        let refreshed = apply_refresh(&state);
        let ordinary = draw_offers_raw(&rules, &refreshed, 2, &pool);
        assert_eq!(
            ordinary.iter().map(|o| o.group_key).collect::<Vec<_>>(),
            [34761, 61630, 43399, 1475, 50397]
        );
        let star = draw_offers_raw(&rules, &refreshed, 3, &pool)[0];
        assert_eq!(star.effect_id, 42480); // ★幸运
        let swapped = apply_offer(&refreshed, 3, star, &rules);
        assert!(swapped.slots[3].is_star && swapped.slots[4].is_star);
        let mut single = refreshed.clone();
        single.slots[3].is_star = false;
        assert_ne!(state_key(&single), state_key(&refreshed));
        assert_eq!(
            draw_offers_raw(&rules, &single, 2, &pool)[0].effect_id,
            58792
        );
    }

    #[test]
    fn ibaraki_protected_stars_only_block_star_only_values() {
        let rules = TemperRules::load_embedded(crate::EmbeddedBuild::V3110).unwrap();
        let catalog = GameCatalog::load_embedded(crate::EmbeddedBuild::V3110).unwrap();
        let (item, ctx) = ibaraki_75(&rules);
        let mut request = SoulCorePlanRequest {
            targets: vec![SoulCoreTarget {
                group_key: 15118, // 幸运
                min_raw_value: Some(50),
                max_raw_value: None,
            }],
            target_group_keys: vec![],
            protected_slots: vec![3, 4],
            max_steps: 10,
            max_routes: 1,
        };
        let plan = |req: &SoulCorePlanRequest| {
            plan_soul_core_route(&rules, &item, &ctx, req, &catalog, &AtomicBool::new(false))
                .unwrap()
        };
        let blocked = plan(&request);
        assert_eq!(blocked.status, "impossible");
        assert_eq!(blocked.expanded_states, 0);
        assert!(blocked.message.contains("星号"));
        request.targets[0].min_raw_value = None;
        let ordinary = plan(&request);
        assert_eq!(ordinary.status, "found");
        assert!(ordinary.routes[0]
            .steps
            .iter()
            .all(|step| !step.chosen_is_star));
    }

    #[test]
    fn ibaraki_editable_star_can_swap_even_with_two_other_stars() {
        let rules = TemperRules::load_embedded(crate::EmbeddedBuild::V3110).unwrap();
        let catalog = GameCatalog::load_embedded(crate::EmbeddedBuild::V3110).unwrap();
        let (mut item, ctx) = ibaraki_75(&rules);
        let request = SoulCorePlanRequest {
            targets: vec![SoulCoreTarget {
                group_key: 32432, // ★守护灵技的精力伤害 +5.7%
                min_raw_value: Some(57),
                max_raw_value: Some(57),
            }],
            target_group_keys: vec![],
            protected_slots: vec![2, 3],
            max_steps: 1,
            max_routes: 1,
        };
        // Also exercise a synthetic over-cap input. The native exemption
        // depends on the destination's star bit regardless of the total.
        for extra_star in [false, true] {
            item.effects[2].is_star = extra_star;
            item.effects[2].meta_b10 = if extra_star { 4 } else { 0 };
            item.star_count = if extra_star { 3 } else { 2 };
            let result = plan_soul_core_route(
                &rules,
                &item,
                &ctx,
                &request,
                &catalog,
                &AtomicBool::new(false),
            )
            .unwrap();
            assert_eq!(result.status, "found", "extra_star={extra_star}");
            let step = &result.routes[0].steps[0];
            assert_eq!(step.target_slot, Some(4));
            assert_eq!(step.chosen_offer_index, Some(1));
            assert!(step.chosen_is_star && step.slots_after[4].is_star);
        }
    }

    #[test]
    fn ibaraki_route_releases_then_reuses_a_star() {
        let rules = TemperRules::load_embedded(crate::EmbeddedBuild::V3110).unwrap();
        let catalog = GameCatalog::load_embedded(crate::EmbeddedBuild::V3110).unwrap();
        let (item, ctx) = ibaraki_75(&rules);
        let request = SoulCorePlanRequest {
            targets: vec![],
            target_group_keys: vec![21758, 17973], // 灵力 + 造成属性伤害时吸取体力
            protected_slots: vec![4],
            max_steps: 2,
            max_routes: 1,
        };
        let result = plan_soul_core_route(
            &rules,
            &item,
            &ctx,
            &request,
            &catalog,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert_eq!(result.status, "found");
        let steps = &result.routes[0].steps;
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0].target_slot, Some(3));
        assert!(!steps[0].chosen_is_star && !steps[0].slots_after[3].is_star);
        assert_eq!(steps[1].reroll_count_before, 76);
        assert_eq!(steps[1].target_slot, Some(2));
        assert_eq!(steps[1].slot_offers[0].effect_id, 58792);
        assert!(steps[1].chosen_is_star && steps[1].slots_after[2].is_star);
        assert!(!steps[1].slots_after[3].is_star && steps[1].slots_after[4].is_star);

        // Once the second star is regained, the now ordinary slot is capped again.
        let state = SoulCoreSimState::from_inventory_item(&item, &rules).unwrap();
        let pool = build_offer_pool(&rules, &state, &ctx);
        let first = draw_offers_raw(&rules, &state, 3, &pool)[0];
        let one_star = apply_offer(&state, 3, first, &rules);
        let second = draw_offers_raw(&rules, &one_star, 2, &pool)[0];
        let two_stars = apply_offer(&one_star, 2, second, &rules);
        let offers = draw_offers_raw(&rules, &two_stars, 3, &pool);
        assert_eq!(
            offers.iter().map(|o| o.group_key).collect::<Vec<_>>(),
            [12692, 14879, 48970, 49056, 32536]
        );
    }

    #[test]
    fn soul_targets_use_reachable_grades_and_percentages() {
        let rules = TemperRules::load_embedded_default().unwrap();
        let catalog = GameCatalog::load_embedded_default().unwrap();
        let item = synthetic_soul_core_item(&rules);
        let ctx = TemperContext {
            difficulty: 4,
            progress: [6510, 7920, 8610, 8610],
            soul_unlocked_groups: vec![2578, 39657],
            smith_manuals: vec![],
        };
        let inspected = inspect_soul_core(&rules, &item, &ctx, &catalog);
        let option = |key| {
            inspected
                .eligible_targets
                .iter()
                .find(|o| o.group_key == key)
                .unwrap()
        };
        let grades = option(2578);
        assert_eq!(grades.name, "对伤害的反映（刚）");
        assert_eq!(grades.max_formatted_value, "AA-");
        assert_eq!(
            grades
                .values
                .iter()
                .map(|v| v.label.as_str())
                .collect::<Vec<_>>(),
            ["C", "C+", "B-", "B+", "AA-"]
        );
        let damage = option(39657);
        assert_eq!(damage.name, "武技精力伤害");
        assert!(damage
            .values
            .iter()
            .any(|v| v.raw_value == 99 && v.label == "+9.9%"));
        assert_eq!(damage.max_formatted_value, "+10.3%");
        let target = SoulCoreTarget {
            group_key: 39657,
            min_raw_value: Some(99),
            max_raw_value: Some(101),
        };
        for raw in [98, 99, 100, 101, 102] {
            assert_eq!(target.accepts(raw), (99..=101).contains(&raw));
        }
        // Equal rolls on different effect rows can produce different values.
        let mut state = SoulCoreSimState::from_inventory_item(&item, &rules).unwrap();
        state.slots[2].group_key = target.group_key;
        state.slots[2].raw_value = 98;
        let before = state_key(&state);
        assert_eq!(matched_target_count(&state, &[target]), 0);
        state.slots[2].raw_value = 99;
        assert_ne!(before, state_key(&state));
        assert_eq!(matched_target_count(&state, &[target]), 1);
    }

    #[test]
    fn soul_route_continues_past_low_values_and_respects_locks() {
        let mut rules = TemperRules::load_embedded_default().unwrap();
        let catalog = GameCatalog::load_embedded_default().unwrap();
        let mut item = synthetic_soul_core_item(&rules);
        // Keep one editable slot and two alternating groups so a low grade
        // must first be replaced with a different effect to roll it again.
        item.effects.drain(..2);
        item.effects[0].prefix = 2578;
        item.effects[0].effect_id = 55250;
        item.effects[0].raw_value = 4;
        for effect in &mut rules.effects {
            if !matches!(effect.group_key, 2578 | 39657) {
                effect.col_weights.clear();
            }
        }
        let ctx = TemperContext {
            difficulty: 4,
            progress: [6510, 7920, 8610, 8610],
            soul_unlocked_groups: vec![2578, 39657],
            smith_manuals: vec![],
        };
        let cancel = AtomicBool::new(false);
        let mut request: SoulCorePlanRequest = serde_json::from_str(
            r#"{"targets":[{"group_key":2578,"min_raw_value":5,"max_raw_value":8}],"max_steps":12}"#
        ).unwrap();
        let run = |req: &SoulCorePlanRequest| {
            plan_soul_core_route(&rules, &item, &ctx, req, &catalog, &cancel)
        };
        let result = run(&request).unwrap();
        assert_eq!(result.status, "found");
        for route in &result.routes {
            assert!(route.complete && route.replace_count >= 2);
            let last = route.steps.last().unwrap();
            assert!(last.slots_after[0].matched);
            assert!(matches!(
                last.chosen_value.as_deref(),
                Some("C+" | "B-" | "B+")
            ));
            assert!(!route.steps[0].slots_after[0].matched);
        }
        request.protected_slots = vec![2];
        assert_eq!(run(&request).unwrap().status, "impossible");
        request.targets[0].min_raw_value = None;
        assert_eq!(run(&request).unwrap().status, "already_satisfied");
        request.protected_slots.clear();
        request.targets[0].min_raw_value = Some(7);
        request.targets[0].max_raw_value = Some(7);
        assert_eq!(run(&request).unwrap().status, "impossible");
        request.targets[0].max_raw_value = Some(6);
        assert!(run(&request).is_err());
    }

    #[test]
    fn soul_route_defaults_to_fifty_and_can_finish_on_step_five_hundred() {
        let mut rules = TemperRules::load_embedded_default().unwrap();
        let catalog = GameCatalog::load_embedded_default().unwrap();
        let mut item = synthetic_soul_core_item(&rules);
        // One legal row. This fixture first rolls +10.3% at counter 499.
        item.effects.drain(..2);
        item.effects[0].prefix = 2578;
        item.effects[0].effect_id = 55250;
        item.item_seed = 1929;
        for effect in &mut rules.effects {
            if effect.effect_id != 53385 {
                effect.col_weights.clear();
            }
        }
        let ctx = TemperContext {
            difficulty: 4,
            progress: [6510, 7920, 8610, 8610],
            soul_unlocked_groups: vec![39657],
            smith_manuals: vec![],
        };
        let mut request: SoulCorePlanRequest =
            serde_json::from_str(r#"{"targets":[{"group_key":39657,"min_raw_value":103}]}"#)
                .unwrap();
        let run = |request: &SoulCorePlanRequest| {
            plan_soul_core_route(
                &rules,
                &item,
                &ctx,
                request,
                &catalog,
                &AtomicBool::new(false),
            )
            .unwrap()
        };
        assert_eq!(request.max_steps, 50);
        request.max_steps = 499;
        assert_eq!(run(&request).status, "not_found");
        request.max_steps = 500;
        let result = run(&request);
        assert_eq!(result.status, "found");
        let route = &result.routes[0];
        assert_eq!(
            (route.total_steps, route.refresh_count, route.replace_count),
            (500, 499, 1)
        );
        assert_eq!(route.steps[499].chosen_value.as_deref(), Some("+10.3%"));
        item.item_seed -= 1;
        request.max_steps = 501;
        let capped = plan_soul_core_route(
            &rules,
            &item,
            &ctx,
            &request,
            &catalog,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert_eq!(capped.status, "not_found");
    }

    #[test]
    fn soul_core_inspect_and_planner_find_immediate_offer_route() {
        let rules = TemperRules::load_embedded_default().unwrap();
        let catalog = GameCatalog::load_embedded_default().unwrap();
        let item = synthetic_soul_core_item(&rules);
        let ctx = TemperContext {
            difficulty: 4,
            progress: [6510, 7920, 8610, 8610],
            soul_unlocked_groups: Vec::new(),
            smith_manuals: Vec::new(),
        };
        let inspected = inspect_soul_core(&rules, &item, &ctx, &catalog);
        assert!(inspected.supported);
        assert_eq!(inspected.slots.len(), 3);
        assert!(!inspected.slots[0].editable);
        assert!(inspected.slots[2].editable);
        assert_eq!(inspected.slots[2].current_offers.len(), 5);

        // Requesting the 3rd current offer must be found in exactly 1 step (0 refreshes, 1 replace)
        let target_gk = inspected.slots[2].current_offers[2].group_key;
        let resp = plan_soul_core_route(
            &rules,
            &item,
            &ctx,
            &SoulCorePlanRequest {
                targets: Vec::new(),
                target_group_keys: vec![target_gk],
                protected_slots: Vec::new(),
                max_steps: 10,
                max_routes: 3,
            },
            &catalog,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert_eq!(resp.status, "found");
        assert_eq!(resp.routes[0].total_steps, 1);
        assert_eq!(resp.routes[0].replace_count, 1);
        assert_eq!(resp.routes[0].refresh_count, 0);
        assert_eq!(resp.routes[0].steps[0].chosen_offer_index, Some(2));
    }
}
