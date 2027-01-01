//! Shortest-path & guided beam search planner for Nioh 3 Picture Scroll rerolling.
//!
//! Licensed under GPL-3.0. Uses `scroll_sim` deterministic transitions to compute
//! minimum-clear action sequences (`Keep` / `Replace(slot)`) toward user-selected
//! target affixes (with optional minimum value thresholds and protected slots).

mod trial;
pub use trial::{preview_scroll_round, ScrollTrial};

use crate::lfmb::GameCatalog;
use crate::scroll_sim::{
    predict_round, step, step_with_prediction, CandidateEffect, PaintingOutcome, ScrollAction, ScrollRules,
    ScrollForecast, ScrollSimState, UNFINISHED_MASTERPIECE_EID,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};

/// Shared by the inventory preview and the scroll planner. Never count the
/// predicted Grace as equipped or change the original affix name.
pub fn finishing_grace_preview(
    rules: &ScrollRules,
    sim: &ScrollSimState,
    catalog: &GameCatalog,
) -> Option<(u8, String)> {
    if sim.is_finished() || !sim.has_unfinished_masterpiece() {
        return None;
    }
    let (grade, _, prefix) = rules
        .predict_finishing_grace(sim.item_id, sim.seed, sim.rarity, sim.revision)
        .ok()?;
    let name = catalog
        .effect_templates
        .get(&prefix)
        .map(|t| t.name.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("恩宠 {prefix:#06X}"));
    Some((grade, name))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScrollTarget {
    pub prefix: u16,
    #[serde(default)]
    pub min_raw_value: Option<i32>,
    #[serde(default)]
    pub require_star: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScrollPlanRequest {
    pub targets: Vec<ScrollTarget>,
    /// Zero-based slots in the post-unlock layout that the planner must never overwrite.
    #[serde(default)]
    pub protected_slots: Vec<usize>,
    /// Maximum reroll steps to search (clamped to 1..=25; default 15).
    #[serde(default = "default_max_steps")]
    pub max_steps: u8,
    /// Node expansion budget (default 40_000, clamped to 500..=150_000).
    #[serde(default = "default_max_nodes")]
    pub max_nodes: usize,
    /// Maximum routes to return (1..=3).
    #[serde(default = "default_max_routes")]
    pub max_routes: usize,
}

fn default_max_steps() -> u8 {
    15
}
fn default_max_nodes() -> usize {
    40_000
}
fn default_max_routes() -> usize {
    3
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FormattedCandidate {
    pub slot: usize,
    pub effect_id: u16,
    pub prefix: u16,
    pub name: String,
    pub raw_value: i32,
    pub formatted_value: String,
    pub roll: u8,
    pub is_star: bool,
    pub is_special_pool: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FormattedSlot {
    pub slot: usize,
    pub prefix: u16,
    pub effect_id: u16,
    pub name: String,
    pub raw_value: i32,
    pub formatted_value: String,
    pub roll: u8,
    pub is_fixed: bool,
    pub is_star: bool,
    pub is_grace: bool,
    pub is_special_pool: bool,
    pub matched_target: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlanStepDetail {
    pub round: u8,
    pub action: ScrollAction,
    pub action_label: String,
    pub candidates: Vec<FormattedCandidate>,
    #[serde(default)]
    pub finishing_triggered: bool,
    #[serde(default)]
    pub finishing_grace: Option<FormattedCandidate>,
    #[serde(default)]
    pub finishing_new_rarity: Option<u8>,
    pub painting_triggered: bool,
    pub painting_effect: Option<FormattedCandidate>,
    pub resulting_slots: Vec<FormattedSlot>,
    pub matched_targets: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlannedRoute {
    pub complete: bool,
    pub total_reroll_steps: u8,
    pub total_clears_including_unlock: u8,
    pub replace_count: u8,
    pub refills_needed: u8,
    pub matched_targets: usize,
    pub target_count: usize,
    pub matched_value_sum: i64,
    pub steps: Vec<PlanStepDetail>,
    pub final_slots: Vec<FormattedSlot>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScrollPlanResponse {
    pub game_build: String,
    pub feasible: bool,
    pub infeasibility_reason: Option<String>,
    pub already_satisfied: bool,
    pub requires_unlock_clear: bool,
    pub cancelled: bool,
    pub searched_nodes: usize,
    pub exact_depth_reached: u8,
    pub painting_clears_needed: Option<u16>,
    pub next_round_preview: Vec<FormattedCandidate>,
    pub next_round_painting: PaintingOutcome,
    pub routes: Vec<PlannedRoute>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct DedupKey {
    counter: u16,
    pity: u8,
    painted: bool,
    protected_mask: u8,
    // Identical rolls can have different values before and after promotion.
    slots: [(u32, i32, u8, u8); 7],
}

impl DedupKey {
    fn of(s: &ScrollSimState, protected_mask: u8) -> Self {
        let slots = std::array::from_fn(|i| {
            let sl = s.slots[i];
            if sl.is_empty() {
                (u32::MAX, 0, 0, 0)
            } else {
                (sl.raw_id, sl.raw_value, sl.roll, sl.meta_b10)
            }
        });
        Self {
            counter: s.counter,
            pity: s.pity,
            painted: s.is_painted(),
            protected_mask,
            slots,
        }
    }
}

pub fn format_candidate(c: &CandidateEffect, catalog: &GameCatalog) -> FormattedCandidate {
    let tpl = catalog.effect_templates.get(&c.prefix);
    let name = tpl
        .map(|t| t.name.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("词条 {:#06X}", c.prefix));
    let formatted_value = tpl
        .map(|t| t.format_value(c.raw_value.max(0) as u32))
        .unwrap_or_else(|| c.raw_value.to_string());
    FormattedCandidate {
        slot: c.slot,
        effect_id: c.effect_id,
        prefix: c.prefix,
        name,
        raw_value: c.raw_value,
        formatted_value,
        roll: c.roll,
        is_star: c.is_star,
        is_special_pool: c.is_special_pool,
    }
}

fn target_matches_slot(t: &ScrollTarget, sl: &crate::scroll_sim::ScrollSlotState) -> bool {
    if sl.is_empty() || sl.prefix != t.prefix {
        return false;
    }
    if t.require_star && !sl.is_star() {
        return false;
    }
    if let Some(min_v) = t.min_raw_value {
        if sl.raw_value < min_v {
            return false;
        }
    }
    true
}

fn score_state(state: &ScrollSimState, targets: &[ScrollTarget]) -> (usize, i64, i64) {
    let mut matched = 0usize;
    let mut value_sum = 0i64;
    let mut near_bonus = 0i64;
    for t in targets {
        if let Some(sl) = state.slots.iter().find(|s| target_matches_slot(t, s)) {
            matched += 1;
            value_sum += i64::from(sl.raw_value);
        } else if let Some(sl) = state
            .slots
            .iter()
            .find(|s| !s.is_empty() && s.prefix == t.prefix)
        {
            // Prefix matched even if value threshold isn't met yet.
            near_bonus += 50 + i64::from(sl.raw_value);
        }
    }
    (matched, value_sum, near_bonus)
}

pub fn format_slots(
    state: &ScrollSimState,
    targets: &[ScrollTarget],
    catalog: &GameCatalog,
) -> Vec<FormattedSlot> {
    state
        .slots
        .iter()
        .enumerate()
        .filter(|(_, sl)| !sl.is_empty())
        .map(|(idx, sl)| {
            let tpl = catalog.effect_templates.get(&sl.prefix);
            let name = tpl
                .map(|t| t.name.clone())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("词条 {:#06X}", sl.prefix));
            let formatted_value = tpl
                .map(|t| t.format_value(sl.raw_value.max(0) as u32))
                .unwrap_or_else(|| sl.raw_value.to_string());
            let matched_target = targets.iter().any(|t| target_matches_slot(t, sl));
            FormattedSlot {
                slot: idx,
                prefix: sl.prefix,
                effect_id: (sl.raw_id & 0xFFFF) as u16,
                name,
                raw_value: sl.raw_value,
                formatted_value,
                roll: sl.roll,
                is_fixed: sl.is_fixed(),
                is_star: sl.is_star(),
                is_grace: sl.is_grace(),
                is_special_pool: sl.is_special_pool(),
                matched_target,
            }
        })
        .collect()
}

fn check_feasibility(
    rules: &ScrollRules,
    state: &ScrollSimState,
    forecast: &ScrollForecast,
    req: &ScrollPlanRequest,
    catalog: &GameCatalog,
) -> Result<(), String> {
    if req.targets.is_empty() {
        return Err("请至少选择 1 条目标词条。".into());
    }
    let name_of = |prefix: u16| {
        catalog
            .effect_templates
            .get(&prefix)
            .map(|t| t.name.clone())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("{prefix:#06X}"))
    };

    // 1. Duplicate targets & mutual conflict check
    for i in 0..req.targets.len() {
        for j in (i + 1)..req.targets.len() {
            let a = req.targets[i].prefix;
            let b = req.targets[j].prefix;
            if a == b {
                return Err(format!("目标词条重复：「{}」", name_of(a)));
            }
            if rules.groups_conflict(a, b) {
                return Err(format!(
                    "目标词条互斥冲突：「{}」与「{}」无法同时出现在同一张绘卷上。",
                    name_of(a),
                    name_of(b)
                ));
            }
        }
    }

    // 2. Check against fixed & user-protected slots
    let protected_set: HashSet<usize> = req.protected_slots.iter().copied().collect();
    let mut locked_prefixes = Vec::new();
    for (idx, sl) in state.slots.iter().enumerate() {
        if sl.is_empty() {
            continue;
        }
        if sl.is_fixed() || sl.raw_id == UNFINISHED_MASTERPIECE_EID || protected_set.contains(&idx)
        {
            locked_prefixes.push((idx, sl.group_key(rules), sl.raw_value, sl.is_star()));
        }
    }

    let mut unsatisfied_targets = Vec::new();
    for t in &req.targets {
        if let Some((idx, _, v, star)) = locked_prefixes.iter().find(|&&(_, p, _, _)| p == t.prefix) {
            if t.require_star && !*star {
                return Err(format!(
                    "「{}」已被锁定/保护在当前槽位且不是星号词条，无法洗出星号版本。",
                    name_of(t.prefix)
                ));
            }
            if let Some(min_v) = t.min_raw_value {
                // A protected affix can improve automatically on promotion.
                // Leave the exact new roll to the per-round simulation.
                let slot = state.slots[*idx];
                let can_improve = forecast.finishing_new_rarity == Some(5)
                    && !slot.is_grace()
                    && slot.roll < 100
                    && rules.effect(slot.raw_id as u16).is_some_and(|eff| {
                        rules.value_range(eff, 5, state.level).1 >= min_v
                    });
                if *v < min_v && !can_improve {
                    return Err(format!(
                        "「{}」已被锁定/保护在当前槽位，当前数值未达到设定的最低要求。",
                        name_of(t.prefix)
                    ));
                }
            }
            continue;
        }
        for &(_, lp, _, _) in &locked_prefixes {
            if rules.groups_conflict(t.prefix, lp) {
                return Err(format!(
                    "目标「{}」与固定/已保护词条「{}」处于同一互斥冲突池。",
                    name_of(t.prefix),
                    name_of(lp)
                ));
            }
        }
        unsatisfied_targets.push(t);
    }

    // 3. Available mutable slot capacity (accounting for 添画 +1 slot if eligible)
    let can_paint = forecast.painting_clears_needed.is_some();
    let final_total_slots = state.occupied_count() + usize::from(can_paint);
    let mutable_slots = final_total_slots.saturating_sub(locked_prefixes.len());
    if unsatisfied_targets.len() > mutable_slots {
        return Err(format!(
            "还需洗出 {} 条目标词条，但扣除固定与已保护槽位后仅剩 {} 个可洗槽位（{}）。",
            unsatisfied_targets.len(),
            mutable_slots,
            if can_paint {
                "已计入添画新增 1 槽"
            } else {
                "无法再添画增槽"
            }
        ));
    }

    // 4. Verify each unsatisfied target exists in this scroll's legal pool & value range
    let pool_options = rules.planning_targets(state, forecast, catalog)?;
    let opt_by_prefix: HashMap<u16, _> = pool_options.iter().map(|o| (o.prefix, o)).collect();
    let mut special_needed = 0usize;
    let special_mutable = state
        .slots
        .iter()
        .enumerate()
        .filter(|&(i, s)| {
            !s.is_empty()
                && !s.is_fixed()
                && s.is_special_pool()
                && !protected_set.contains(&i)
        })
        .count();

    for t in &unsatisfied_targets {
        let Some(opt) = opt_by_prefix.get(&t.prefix) else {
            return Err(format!(
                "目标「{}」不在当前绘卷品级/类型的合法词条池中。",
                name_of(t.prefix)
            ));
        };
        if opt.is_special_pool {
            special_needed += 1;
        }
        if t.require_star && !opt.is_star {
            return Err(format!("目标「{}」在绘卷池中不存在星号版本。", opt.name));
        }
        if let Some(min_v) = t.min_raw_value {
            if min_v > opt.max_raw_value {
                return Err(format!(
                    "目标「{}」要求数值超出当前绘卷上限（最高 {}）。",
                    opt.name, opt.max_formatted
                ));
            }
        }
    }
    if special_needed > special_mutable {
        return Err(format!(
            "选择了 {} 条六道/三界指引词条，但当前绘卷仅有 {} 个可洗的指引专用槽。",
            special_needed, special_mutable
        ));
    }

    // 5. Category capacity check across locked + unsatisfied targets
    let mut caps = rules.capacities(state.rarity);
    if let Some(grade) = forecast.finishing_new_rarity {
        for (cap, upgraded) in caps.iter_mut().zip(rules.capacities(grade)) {
            *cap = (*cap).max(upgraded);
        }
    }
    let mut cat_used = [0u8; 32];
    for &(idx, lp, _, _) in &locked_prefixes {
        let sl = state.slots[idx];
        if sl.raw_id == UNFINISHED_MASTERPIECE_EID && forecast.finishing_new_rarity.is_some() {
            continue; // The resulting Grace does not consume a regular category.
        }
        if (sl.meta_b10 & 3) == 0 {
            let cat = rules
                .group(lp)
                .map(|g| g.category as usize)
                .unwrap_or(sl.category() as usize);
            if cat < 32 {
                cat_used[cat] = cat_used[cat].saturating_add(1);
            }
        }
    }
    for t in &unsatisfied_targets {
        if let Some(g) = rules.group(t.prefix) {
            let cat = g.category as usize;
            if cat < 32 {
                cat_used[cat] = cat_used[cat].saturating_add(1);
                if cat_used[cat] > caps[cat] {
                    return Err(format!(
                        "目标词条所属类别超出当前品质上限（类别 {} 最多 {} 条，无法与「{}」共存）。",
                        cat,
                        caps[cat],
                        name_of(t.prefix)
                    ));
                }
            }
        }
    }

    Ok(())
}

struct SearchNode {
    state: ScrollSimState,
    protected_mask: u8,
    parent: Option<usize>,
    action: Option<ScrollAction>,
    depth: u8,
    replaces: u8,
    matched: usize,
    value_sum: i64,
    near_bonus: i64,
}

fn slot_mask(slots: &[usize]) -> u8 {
    slots.iter().filter(|&&i| i < 7).fold(0, |mask, &i| mask | (1 << i))
}

fn shift_protected_mask(
    mut mask: u8,
    finishing_moved: Option<(usize, usize)>,
    painting_swapped: Option<(usize, usize)>,
) -> u8 {
    if let Some((from, to)) = finishing_moved {
        if from < to && to < 7 {
            let moved_bit = (mask >> from) & 1;
            for idx in from..to {
                let next_bit = (mask >> (idx + 1)) & 1;
                if next_bit != 0 {
                    mask |= 1 << idx;
                } else {
                    mask &= !(1 << idx);
                }
            }
            if moved_bit != 0 {
                mask |= 1 << to;
            } else {
                mask &= !(1 << to);
            }
        }
    }
    if let Some((a, b)) = painting_swapped {
        if a < 7 && b < 7 {
            let ba = (mask >> a) & 1;
            let bb = (mask >> b) & 1;
            if ba != bb {
                mask ^= (1 << a) | (1 << b);
            }
        }
    }
    mask
}

fn reconstruct_route(
    nodes: &[SearchNode],
    goal_idx: usize,
    initial_remaining: u8,
    requires_unlock_clear: bool,
    rules: &ScrollRules,
    targets: &[ScrollTarget],
    catalog: &GameCatalog,
) -> Result<PlannedRoute, String> {
    let mut chain = Vec::new();
    let mut cur = goal_idx;
    while let Some(p) = nodes[cur].parent {
        chain.push((p, nodes[cur].action.unwrap()));
        cur = p;
    }
    chain.reverse();

    let mut steps = Vec::with_capacity(chain.len());
    let mut replace_count = 0u8;
    for (round_idx, &(parent_idx, action)) in chain.iter().enumerate() {
        let out = step(rules, &nodes[parent_idx].state, action)?;
        if matches!(action, ScrollAction::Replace { .. }) {
            replace_count = replace_count.saturating_add(1);
        }
        let action_label = match action {
            ScrollAction::Keep => "保留不替换".to_string(),
            ScrollAction::Replace { slot } => {
                let cand = out.candidates.iter().find(|c| c.slot == slot);
                let new_desc = cand
                    .map(|c| {
                        let fc = format_candidate(c, catalog);
                        format!(
                            "{}{}{}",
                            if fc.is_star { "★" } else { "" },
                            fc.name,
                            if fc.formatted_value.is_empty() {
                                String::new()
                            } else {
                                format!(" {}", fc.formatted_value)
                            }
                        )
                    })
                    .unwrap_or_default();
                format!("替换槽 {} → {}", slot + 1, new_desc)
            }
        };
        let (matched_targets, _, _) = score_state(&out.next_state, targets);
        steps.push(PlanStepDetail {
            round: (round_idx + 1) as u8,
            action,
            action_label,
            candidates: out
                .candidates
                .iter()
                .map(|c| format_candidate(c, catalog))
                .collect(),
            finishing_triggered: out.finishing_triggered,
            finishing_grace: out
                .finishing_grace
                .as_ref()
                .map(|c| format_candidate(c, catalog)),
            finishing_new_rarity: out.finishing_new_rarity,
            painting_triggered: out.painting_triggered,
            painting_effect: out
                .painting_effect
                .as_ref()
                .map(|c| format_candidate(c, catalog)),
            resulting_slots: format_slots(&out.next_state, targets, catalog),
            matched_targets,
        });
    }

    let final_node = &nodes[goal_idx];
    let total_reroll_steps = steps.len() as u8;
    let total_clears = total_reroll_steps.saturating_add(u8::from(requires_unlock_clear));
    let refills_needed = total_clears.saturating_sub(initial_remaining);

    Ok(PlannedRoute {
        complete: final_node.matched == targets.len(),
        total_reroll_steps,
        total_clears_including_unlock: total_clears,
        replace_count,
        refills_needed,
        matched_targets: final_node.matched,
        target_count: targets.len(),
        matched_value_sum: final_node.value_sum,
        steps,
        final_slots: format_slots(&final_node.state, targets, catalog),
    })
}

/// Plan optimal scroll reroll routes (exact shallow BFS + guided beam search).
pub fn plan_scroll_route(
    rules: &ScrollRules,
    raw_state: &ScrollSimState,
    req: &ScrollPlanRequest,
    catalog: &GameCatalog,
    cancel: &AtomicBool,
) -> Result<ScrollPlanResponse, String> {
    let requires_unlock_clear = !raw_state.unlocked;
    let start_state = raw_state.reroll_start(rules)?;

    let next_pred = predict_round(rules, &start_state)?;
    let next_round_preview = next_pred
        .candidates
        .iter()
        .map(|c| format_candidate(c, catalog))
        .collect();
    let forecast = start_state.forecast(rules)?;
    let painting_clears_needed = forecast.painting_clears_needed;

    let max_steps = req.max_steps.clamp(1, 25);
    if let Err(reason) = check_feasibility(rules, &start_state, &forecast, req, catalog) {
        return Ok(ScrollPlanResponse {
            game_build: rules.game_build.clone(),
            feasible: false,
            infeasibility_reason: Some(reason),
            already_satisfied: false,
            requires_unlock_clear,
            cancelled: false,
            searched_nodes: 0,
            exact_depth_reached: 0,
            painting_clears_needed,
            next_round_preview,
            next_round_painting: next_pred.painting,
            routes: Vec::new(),
        });
    }

    let (init_matched, init_val, init_near) = score_state(&start_state, &req.targets);
    if init_matched == req.targets.len() {
        return Ok(ScrollPlanResponse {
            game_build: rules.game_build.clone(),
            feasible: true,
            infeasibility_reason: None,
            already_satisfied: true,
            requires_unlock_clear,
            cancelled: false,
            searched_nodes: 1,
            exact_depth_reached: 0,
            painting_clears_needed,
            next_round_preview,
            next_round_painting: next_pred.painting,
            routes: Vec::new(),
        });
    }

    let max_nodes = req.max_nodes.clamp(500, 150_000);
    let max_routes = req.max_routes.clamp(1, 3);
    let initial_protected_mask = slot_mask(&req.protected_slots);

    let mut nodes = Vec::with_capacity(max_nodes.min(16_384));
    nodes.push(SearchNode {
        state: start_state.clone(),
        protected_mask: initial_protected_mask,
        parent: None,
        action: None,
        depth: 0,
        replaces: 0,
        matched: init_matched,
        value_sum: init_val,
        near_bonus: init_near,
    });

    let mut visited: HashSet<DedupKey> = HashSet::with_capacity(max_nodes.min(16_384));
    visited.insert(DedupKey::of(&start_state, initial_protected_mask));

    let mut complete_indices: Vec<usize> = Vec::new();
    let mut min_complete_depth: Option<u8> = None;
    let mut exact_depth_reached = 0u8;
    let mut cancelled = false;

    // Layer-by-layer BFS (exact while frontier fits budget) switching cleanly to guided beam pruning
    // when a layer exceeds BEAM_WIDTH so we can reach up to 25 steps quickly.
    const BEAM_WIDTH: usize = 900;
    let mut frontier: VecDeque<usize> = VecDeque::new();
    frontier.push_back(0);
    let mut still_exact = true;

    for depth in 0..max_steps {
        if cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        if let Some(best_d) = min_complete_depth {
            // Once we found optimal complete routes at `best_d`, stop expanding deeper layers.
            if depth >= best_d {
                break;
            }
        }
        if frontier.is_empty() || nodes.len() >= max_nodes {
            break;
        }

        let mut next_layer: Vec<usize> = Vec::new();
        while let Some(node_idx) = frontier.pop_front() {
            if cancel.load(Ordering::Relaxed) {
                cancelled = true;
                break;
            }
            if nodes.len() >= max_nodes {
                still_exact = false;
                break;
            }

            let cur_state = nodes[node_idx].state.clone();
            let cur_protected_mask = nodes[node_idx].protected_mask;
            let cur_replaces = nodes[node_idx].replaces;
            let Ok(pred) = predict_round(rules, &cur_state) else {
                continue;
            };

            let mut actions = Vec::with_capacity(1 + pred.candidates.len());
            actions.push(ScrollAction::Keep);
            for cand in &pred.candidates {
                if (cur_protected_mask & (1 << cand.slot)) == 0 {
                    actions.push(ScrollAction::Replace { slot: cand.slot });
                }
            }

            for action in actions {
                if nodes.len() >= max_nodes {
                    still_exact = false;
                    break;
                }
                let Ok(out) = step_with_prediction(rules, &cur_state, action, pred.clone()) else {
                    continue;
                };
                let child_protected_mask = shift_protected_mask(
                    cur_protected_mask,
                    out.finishing_moved_slot,
                    out.painting_swapped_slots,
                );
                let key = DedupKey::of(&out.next_state, child_protected_mask);
                if !visited.insert(key) {
                    continue;
                }
                let (matched, value_sum, near_bonus) = score_state(&out.next_state, &req.targets);
                let replaces = cur_replaces + u8::from(matches!(action, ScrollAction::Replace { .. }));
                let child_idx = nodes.len();
                nodes.push(SearchNode {
                    state: out.next_state,
                    protected_mask: child_protected_mask,
                    parent: Some(node_idx),
                    action: Some(action),
                    depth: depth + 1,
                    replaces,
                    matched,
                    value_sum,
                    near_bonus,
                });

                if matched == req.targets.len() {
                    complete_indices.push(child_idx);
                    if min_complete_depth.is_none() {
                        min_complete_depth = Some(depth + 1);
                    }
                } else {
                    next_layer.push(child_idx);
                }
            }
        }

        if still_exact && !cancelled {
            exact_depth_reached = depth + 1;
        }
        if min_complete_depth.is_some() || cancelled {
            break;
        }

        if next_layer.len() > BEAM_WIDTH {
            still_exact = false;
            next_layer.sort_by(|&a, &b| {
                let na = &nodes[a];
                let nb = &nodes[b];
                nb.matched
                    .cmp(&na.matched)
                    .then_with(|| nb.value_sum.cmp(&na.value_sum))
                    .then_with(|| nb.near_bonus.cmp(&na.near_bonus))
                    .then_with(|| nb.state.is_painted().cmp(&na.state.is_painted()))
                    .then_with(|| na.replaces.cmp(&nb.replaces))
            });
            next_layer.truncate(BEAM_WIDTH);
        }
        frontier = next_layer.into_iter().collect();
    }

    if cancelled {
        complete_indices.clear();
    } else if complete_indices.is_empty() {
        let scope = if still_exact && nodes.len() < max_nodes { "" } else { "未穷尽所有选择。" };
        return Err(format!(
            "在 {max_steps} 轮内未找到同时满足全部 {} 条目标词条的路线。{scope}请增加轮数或调整目标。",
            req.targets.len()
        ));
    }
    complete_indices.sort_by(|&a, &b| {
        let na = &nodes[a];
        let nb = &nodes[b];
        na.depth
            .cmp(&nb.depth)
            .then_with(|| na.replaces.cmp(&nb.replaces))
            .then_with(|| nb.value_sum.cmp(&na.value_sum))
    });
    let mut routes = Vec::new();
    for idx in complete_indices.into_iter().take(max_routes) {
        routes.push(reconstruct_route(
            &nodes,
            idx,
            raw_state.remaining_attempts,
            requires_unlock_clear,
            rules,
            &req.targets,
            catalog,
        )?);
    }

    Ok(ScrollPlanResponse {
        game_build: rules.game_build.clone(),
        feasible: true,
        infeasibility_reason: None,
        already_satisfied: false,
        requires_unlock_clear,
        cancelled,
        searched_nodes: nodes.len(),
        exact_depth_reached,
        painting_clears_needed,
        next_round_preview,
        next_round_painting: next_pred.painting,
        routes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex_to_bytes(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    fn live_s1_state() -> ScrollSimState {
        const S1_HEX: &str = "23D510010100B900B9000000000000020903090375803B168000800F44E80000C34F0A1E000000004E132E000000000004040004C1D20000CEFD000062000000595C00000000000000000000488000002BCF000000000000560D0000000000000100000005D400004A4B0000630000005D17000000000000000000002CAFC8421ACE00003F00000057030000000000000000000053A9000068CE000000000000000C020000000000000000000000803FFFFFFFFF000000000000000000000000000000000000A63FFFFFFFFF00000000000000000000000000000000000000000000000000000000";
        ScrollSimState::from_raw_record(&hex_to_bytes(S1_HEX)).unwrap()
    }

    // Synthetic branch based on the recorded S1 slots and a six-slot R4 layout.
    fn masterpiece(count: usize, finishing_pity: u8) -> ScrollSimState {
        let mut s = live_s1_state();
        s.seed = 957_651_848 | (3 << 28);
        s.pity = 0;
        s.flags_u32 = 0;
        if count == 6 {
            s.slots[5] = s.slots[4];
            s.slots[4] = crate::scroll_sim::ScrollSlotState {
                prefix: 0x35BE, raw_id: 0x6DEA, raw_value: 150, roll: 93,
                meta_b9: 13, meta_b10: 4, tail_1: 0,
            };
        }
        let last = &mut s.slots[count - 1];
        last.raw_id = UNFINISHED_MASTERPIECE_EID;
        last.prefix = 1;
        last.meta_b10 = 0x84;
        last.roll = finishing_pity;
        s
    }

    fn target_request(prefix: u16, min_raw_value: Option<i32>) -> ScrollPlanRequest {
        ScrollPlanRequest {
            targets: vec![ScrollTarget { prefix, min_raw_value, require_star: false }],
            protected_slots: (0..6).collect(),
            max_steps: 1,
            max_nodes: 500,
            max_routes: 1,
        }
    }

    #[test]
    fn trial_replays_choice_specific_painting_and_protection() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        let cat = GameCatalog::load_embedded_default().unwrap();
        let mut s = masterpiece(6, 1);
        s.slots.swap(2, 5);
        s.remaining_attempts = 0;
        let trial = |actions: &[ScrollAction]| preview_scroll_round(&rules, &s, actions, &[2], &cat);
        let keep = ScrollAction::Keep;
        let first = trial(&[]).unwrap();
        assert_eq!((first.finishing_in, first.painting_in), (Some(1), Some(2)));
        assert!(first.choices.iter().all(|choice| choice.painting.is_none()));
        let second = trial(&[keep]).unwrap();
        assert_eq!(second.protected_slots, [5]);
        assert_eq!(second.refills, 1);
        assert!(second.history[0].grace.is_some());
        let baseline = first.keep_painting.unwrap();
        assert_eq!(second.choices[0].painting.as_ref().unwrap().effect_id, baseline.effect_id);
        let mut varied = false;
        for choice in second.choices {
            let paint = choice.painting.unwrap();
            varied |= paint.effect_id != baseline.effect_id;
            let after = trial(&[keep, choice.action]).unwrap();
            assert!(after.painted && after.keep_painting.is_none());
            assert_eq!(after.protected_slots, [6]);
            assert_eq!(after.slots[paint.slot].effect_id, paint.effect_id);
            assert_eq!(after.slots[paint.slot].raw_value, paint.raw_value);
            assert_eq!(after.history[1].choice.painting.as_ref().unwrap().roll, paint.roll);
        }
        assert!(varied);
        for slot in [0, 5, 7, usize::MAX] {
            assert!(trial(&[keep, ScrollAction::Replace { slot }]).is_err());
        }
        assert!(trial(&[keep; 26]).is_err());
        assert_eq!(s.occupied_count(), 6);
    }

    #[test]
    fn route_needs_a_target_and_can_use_a_different_painting_than_keep() {
        let rules = ScrollRules::load_embedded(crate::EmbeddedBuild::V3110).unwrap();
        let cat = GameCatalog::load_embedded(crate::EmbeddedBuild::V3110).unwrap();
        let s = masterpiece(6, 1);
        let mut req = target_request(3065, Some(56)); // 武技精力消耗降低 -5.6%
        req.max_steps = 2;
        req.protected_slots = vec![0, 2, 3, 4, 5];
        let solve = |r: &ScrollPlanRequest| {
            plan_scroll_route(&rules, &s, r, &cat, &AtomicBool::new(false)).unwrap()
        };
        let trial = preview_scroll_round(&rules, &s, &[ScrollAction::Keep], &req.protected_slots, &cat).unwrap();
        assert_ne!(trial.keep_painting.unwrap().prefix, req.targets[0].prefix);
        let plan = solve(&req);
        let route = &plan.routes[0];
        let added = route.steps[1].painting_effect.as_ref().unwrap();
        assert_eq!(added.prefix, req.targets[0].prefix);
        assert!(added.raw_value >= 56);
        assert!(route.final_slots[added.slot].matched_target);
        assert!(route.final_slots[6].is_grace);

        req.targets.clear();
        let empty = solve(&req);
        assert!(!empty.feasible && empty.routes.is_empty());
        assert!(empty.infeasibility_reason.unwrap().contains("至少选择"));
    }

    #[test]
    fn seventh_slot_route_survives_precheck_and_keeps_grace_last() {
        for build in [crate::EmbeddedBuild::V3020, crate::EmbeddedBuild::V3110] {
            let rules = ScrollRules::load_embedded(build).unwrap();
            let catalog = GameCatalog::load_embedded(build).unwrap();
            let s = masterpiece(6, 1);
            let mut req = target_request(0xB51B, Some(150));
            req.max_steps = 2;
            let plan = plan_scroll_route(&rules, &s, &req, &catalog, &AtomicBool::new(false)).unwrap();
            assert!(plan.feasible, "{:?}", plan.infeasibility_reason);
            assert!(!plan.next_round_painting.eligible);
            assert_eq!(plan.painting_clears_needed, Some(2));
            let steps = &plan.routes[0].steps;
            assert_eq!(steps.len(), 2);
            assert!(steps.iter().all(|s| s.action == ScrollAction::Keep));
            assert_eq!(steps[0].finishing_new_rarity, Some(5));
            assert_eq!(steps[0].finishing_grace.as_ref().unwrap().slot, 5);
            assert!(!steps[0].painting_triggered);
            let round = &steps[1];
            assert_eq!(round.painting_effect.as_ref().unwrap().slot, 5);
            assert_eq!(round.resulting_slots.len(), 7);
            assert!(round.resulting_slots[6].is_grace);
            assert!(round.resulting_slots[5].matched_target);
        }
    }

    #[test]
    fn forecast_matches_independent_attempts_and_never_paints_twice() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        // Initial count, masterpiece pity, finish round, paint round.
        for (count, um, finish_at, paint_at) in [
            (5, 0, 2, 3),
            (5, 1, 1, 2),
            (6, 0, 2, 3),
            (6, 1, 1, 2),
        ] {
            let mut s = masterpiece(count, um);
            for round in 1..=3 {
                let forecast = s.forecast(&rules).unwrap();
                assert_eq!(forecast.finishing_clears_needed, (round <= finish_at).then(|| finish_at + 1 - round));
                assert_eq!(forecast.painting_clears_needed, (round <= paint_at).then(|| paint_at + 1 - round));
                let pred = predict_round(&rules, &s).unwrap();
                let out = step(&rules, &s, ScrollAction::Keep).unwrap();
                assert_eq!(out.finishing_triggered, round == finish_at);
                assert_eq!(out.painting_triggered, round == paint_at);
                assert_eq!(pred.painting.will_succeed, out.painting_triggered);
                if round < paint_at {
                    assert!(!pred.painting.eligible);
                    assert_eq!(out.next_state.pity, s.pity);
                }
                s = out.next_state;
                assert_eq!(s.occupied_count(), count + usize::from(round >= paint_at));
            }
        }
    }

    #[test]
    fn finishing_opens_capacity_without_consuming_earlier_painting_attempts() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        let mut s = masterpiece(6, 0);
        s.seed = 0x0EC9_3441 | (3 << 28);
        let forecast = s.forecast(&rules).unwrap();
        let finish = forecast.finishing_clears_needed.unwrap();
        assert_eq!(forecast.painting_clears_needed, Some(finish + 3));
        for round in 1..=finish + 3 {
            let out = step(&rules, &s, ScrollAction::Keep).unwrap();
            assert_eq!(out.finishing_triggered, round == finish);
            assert_eq!(out.painting_triggered, round == finish + 3);
            s = out.next_state;
            assert_eq!(s.pity, round.saturating_sub(finish).min(2) as u8);
        }
        assert_eq!(s.occupied_count(), 7);
        assert_eq!(s.forecast(&rules).unwrap().painting_clears_needed, None);
    }

    #[test]
    fn first_clear_fills_before_the_masterpiece_once_without_spending_a_reroll() {
        for build in [crate::EmbeddedBuild::V3020, crate::EmbeddedBuild::V3110] {
            let rules = ScrollRules::load_embedded(build).unwrap();
            let mut s = masterpiece(5, 0);
            s.unlocked = false;
            let start = s.reroll_start(&rules).unwrap();
            assert_eq!(s.occupied_count(), 5);
            assert_eq!(start.occupied_count(), 6);
            assert_eq!(start.slots[5], s.slots[4]);
            assert_eq!(start.remaining_attempts + 1, s.remaining_attempts);
            assert_eq!((start.counter, start.pity, start.rarity), (0, 0, 4));
            assert!(start.unlocked && !start.is_painted() && !start.is_finished());
            assert_eq!(start.reroll_start(&rules).unwrap(), start);
            assert_eq!(s.forecast(&rules).unwrap().painting_clears_needed, Some(3));
            assert_eq!(start.slots[..4], s.slots[..4]);
            let added = start.slots[4];
            assert_eq!((added.raw_id, added.roll, added.raw_value), (13555, 93, 14));
            let cat = GameCatalog::load_embedded(build).unwrap();
            let req = target_request(added.prefix, Some(added.raw_value));
            let plan = plan_scroll_route(&rules, &s, &req, &cat, &AtomicBool::new(false)).unwrap();
            assert!(plan.requires_unlock_clear && plan.already_satisfied);
            assert_eq!(plan.painting_clears_needed, Some(3));
            let mut next = start;
            for round in 1..=3 {
                let out = step(&rules, &next, ScrollAction::Keep).unwrap();
                assert_eq!(out.painting_triggered, round == 3);
                next = out.next_state;
            }
            assert_eq!(next.occupied_count(), 7);
            assert!(next.slots[6].is_grace());

            // Protect all six starting slots. Only the seventh affix can fulfill the target.
            let mut req = target_request(next.slots[5].prefix, None);
            req.max_steps = 3;
            s.remaining_attempts = 2;
            let plan = plan_scroll_route(&rules, &s, &req, &cat, &AtomicBool::new(false)).unwrap();
            let route = &plan.routes[0];
            assert_eq!(route.total_reroll_steps, 3);
            assert_eq!((route.total_clears_including_unlock, route.refills_needed), (4, 2));
            assert_eq!(route.replace_count, 0);
            assert_eq!(route.final_slots.len(), 7);
            assert_eq!(route.final_slots[5].effect_id, next.slots[5].raw_id as u16);
            assert!(route.final_slots[6].is_grace);
        }
    }

    #[test]
    fn first_clear_replays_exclusions_after_the_first_star_upgrade() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        let mut s = masterpiece(5, 0);
        s.unlocked = false;
        s.seed += 1;
        let start = s.reroll_start(&rules).unwrap();
        assert_eq!(start.slots[..2], s.slots[..2]);
        let star = start.slots[2];
        assert!(star.is_star());
        assert_eq!((star.raw_id, star.roll, star.raw_value), (52436, 90, 150));
        assert_eq!(start.slots[3], s.slots[3]);
        let added = start.slots[4];
        assert_eq!((added.raw_id, added.roll, added.raw_value), (54282, 93, 47));
        assert_eq!(start.slots[5], s.slots[4]);
    }

    #[test]
    fn first_clear_skips_nonfresh_and_unsupported_layouts() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        let mut s = masterpiece(5, 0);
        s.unlocked = false;
        let mut cases = vec![s; 12];
        cases[0].counter = 1;
        cases[1].pity = 1;
        cases[2].revision = 1;
        cases[3].flags_u32 |= crate::scroll_sim::PAINTED_FLAG_BIT;
        cases[4].flags_u32 |= crate::scroll_sim::FINISHED_FLAG_BIT;
        cases[5].rarity = 3;
        cases[6].slots.swap(3, 5);
        cases[7].slots[4].raw_id = 42;
        cases[8].unlocked = true;
        cases[9].slots[4].roll = 1;
        cases[10].slots.swap(3, 4);
        cases[11] = masterpiece(6, 0);
        cases[11].unlocked = false;
        for state in cases {
            assert_eq!(state.reroll_start(&rules).unwrap().slots, state.slots);
        }
    }

    #[test]
    fn full_lower_grade_scroll_keeps_pity_zero_on_promotion() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        let mut s = masterpiece(5, 1);
        s.rarity = 3;
        let out = step(&rules, &s, ScrollAction::Keep).unwrap();
        assert!(out.finishing_triggered);
        assert_eq!(out.next_state.rarity, 4);
        assert_eq!(out.next_state.slots[4].category(), 12);
        assert_eq!(out.finishing_grace.unwrap().category, 12);
        assert_eq!(out.next_state.pity, 0);
        assert!(!out.painting_triggered);
        assert!(predict_round(&rules, &out.next_state).unwrap().painting.will_succeed);
    }

    #[test]
    fn no_seventh_slot_after_painting_or_without_promotion() {
        use crate::scroll_sim::{FINISHED_FLAG_BIT, PAINTED_FLAG_BIT};
        let rules = ScrollRules::load_embedded_default().unwrap();
        let cat = GameCatalog::load_embedded_default().unwrap();
        for (flags, revision) in [(PAINTED_FLAG_BIT, 2), (FINISHED_FLAG_BIT, 2), (0, 1)] {
            let mut s = masterpiece(6, 1);
            s.flags_u32 = flags;
            s.revision = revision;
            let req = target_request(0x9AE9, None);
            let plan = plan_scroll_route(&rules, &s, &req, &cat, &AtomicBool::new(false)).unwrap();
            assert!(!plan.feasible);
            assert_eq!(plan.painting_clears_needed, None);
            assert!(!plan.next_round_painting.eligible);
            let out = step(&rules, &s, ScrollAction::Keep).unwrap();
            assert_eq!(out.next_state.occupied_count(), 6);
            assert!(!out.painting_triggered);
        }
    }

    #[test]
    fn promotion_merges_exact_values_and_can_improve_a_fixed_slot() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        let cat = GameCatalog::load_embedded_default().unwrap();
        let s = masterpiece(6, 1);
        let forecast = s.forecast(&rules).unwrap();
        let pool = rules.planning_targets(&s, &forecast, &cat).unwrap();
        let single = |grade| rules.eligible_targets_for_scroll(s.item_id, grade, s.level, true, &cat).unwrap();
        let current = single(4);
        let upgraded = single(5);
        let values = |opts: &[crate::scroll_sim::ScrollPoolOption]| {
            let mut pairs = std::collections::BTreeSet::new();
            for opt in opts {
                pairs.insert((opt.prefix, opt.min_raw_value));
                pairs.extend(opt.values.iter().map(|v| (opt.prefix, v.raw_value)));
            }
            pairs
        };
        let mut expected = values(&current);
        assert!(values(&upgraded).difference(&expected).next().is_some());
        expected.extend(values(&upgraded));
        assert_eq!(values(&pool), expected);
        assert!(s.slots[0].is_fixed());
        assert_eq!(s.slots[0].raw_value, 98);
        let req = target_request(s.slots[0].prefix, Some(101));
        let plan = plan_scroll_route(&rules, &s, &req, &cat, &AtomicBool::new(false)).unwrap();
        assert_eq!(plan.routes[0].final_slots[0].raw_value, 101);
        let impossible = target_request(s.slots[0].prefix, Some(i32::MAX));
        assert!(!plan_scroll_route(&rules, &s, &impossible, &cat, &AtomicBool::new(false)).unwrap().feasible);
    }

    #[test]
    fn two_round_exhaustive_routes_match_planner_across_promotion() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        let cat = GameCatalog::load_embedded_default().unwrap();
        let mut s = masterpiece(6, 1);
        // Protect a middle masterpiece. After both movements its Grace is at slot 6.
        s.slots.swap(2, 5);
        let first = step(&rules, &s, ScrollAction::Keep).unwrap();
        let mask = shift_protected_mask(1 << 2, first.finishing_moved_slot, first.painting_swapped_slots);
        assert_eq!(mask, 1 << 5);
        let second = step(&rules, &first.next_state, ScrollAction::Keep).unwrap();
        assert_eq!(shift_protected_mask(mask, second.finishing_moved_slot, second.painting_swapped_slots), 1 << 6);
        assert_ne!(DedupKey::of(&first.next_state, 1 << 6), DedupKey::of(&first.next_state, 1 << 5));
        let mut frontier = vec![s.clone()];
        let mut shortest = std::collections::BTreeMap::new();
        for depth in 1..=2 {
            let mut next = Vec::new();
            for state in frontier {
                // Try every slot, independently of the solver's action list,
                // deduplication, capacity check and protection-mask shifting.
                for action in std::iter::once(ScrollAction::Keep)
                    .chain((0..7).map(|slot| ScrollAction::Replace { slot }))
                {
                    if matches!(action, ScrollAction::Replace { slot } if state.slots[slot].is_grace()) {
                        continue;
                    }
                    let Ok(out) = step(&rules, &state, action) else { continue };
                    assert_eq!(out.next_state.occupied_count(), if depth == 1 { 6 } else { 7 });
                    assert!(out.next_state.slots[out.next_state.occupied_count() - 1].is_grace());
                    for slot in &out.next_state.slots {
                        if slot.is_grace() || slot.is_empty() || s.slots.iter().any(|old| old.prefix == slot.prefix) {
                            continue;
                        }
                        shortest.entry((slot.prefix, slot.raw_value)).or_insert(depth);
                    }
                    next.push(out.next_state);
                }
            }
            frontier = next;
        }
        assert!(shortest.values().any(|&depth| depth == 2));
        for (prefix, value) in shortest.keys() {
            let depth = shortest.iter().filter(|((p, v), _)| p == prefix && v >= value)
                .map(|(_, &depth)| depth).min().unwrap();
            let mut req = target_request(*prefix, Some(*value));
            req.protected_slots = vec![2];
            req.max_steps = 2;
            let plan = plan_scroll_route(&rules, &s, &req, &cat, &AtomicBool::new(false)).unwrap();
            assert!(plan.feasible, "{prefix:#06x} {:?}", plan.infeasibility_reason);
            assert_eq!(plan.routes[0].total_reroll_steps, depth);
            assert!(plan.routes[0].final_slots.last().unwrap().is_grace);
        }
    }

    #[test]
    fn masterpiece_preview_only_predicts_unfinished_scrolls() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        let catalog = GameCatalog::load_embedded_default().unwrap();
        let mut sim = live_s1_state();
        assert_eq!(finishing_grace_preview(&rules, &sim, &catalog), None);
        sim.seed = 957_651_848 | (3 << 28);
        sim.flags_u32 = 0;
        sim.unlocked = false;
        sim.rarity = 4;
        sim.slots[4].raw_id = UNFINISHED_MASTERPIECE_EID;
        sim.slots[4].prefix = 1;
        sim.slots[4].meta_b10 = 0x84;
        assert_eq!(
            finishing_grace_preview(&rules, &sim, &catalog),
            Some((5, "牛头天王的恩宠".to_owned()))
        );
        assert!(!sim.slots[4].is_grace());
        sim.flags_u32 |= crate::scroll_sim::FINISHED_FLAG_BIT;
        assert_eq!(finishing_grace_preview(&rules, &sim, &catalog), None);
    }

    #[test]
    fn solver_finds_verified_two_step_route_with_painting() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        let cat = GameCatalog::load_embedded_default().unwrap();
        let s1 = live_s1_state();
        // Ask for 近距离攻击的精力消耗降低 (0x30A6) + 智之深奥 (0x35BE) while protecting 素盏鸣尊的恩宠 (slot 4)
        let req = ScrollPlanRequest {
            targets: vec![
                ScrollTarget {
                    prefix: 0x30A6,
                    min_raw_value: Some(65),
                    require_star: false,
                },
                ScrollTarget {
                    prefix: 0x35BE,
                    min_raw_value: None,
                    require_star: true,
                },
            ],
            protected_slots: vec![4],
            max_steps: 4,
            max_nodes: 10_000,
            max_routes: 3,
        };
        let cancel = AtomicBool::new(false);
        let resp = plan_scroll_route(&rules, &s1, &req, &cat, &cancel).unwrap();
        assert!(resp.feasible);
        assert!(!resp.routes.is_empty());
        let best = &resp.routes[0];
        assert!(best.complete);
        assert_eq!(best.total_reroll_steps, 2);
        assert_eq!(best.steps[0].action, ScrollAction::Keep);
        assert_eq!(best.steps[1].action, ScrollAction::Replace { slot: 2 });
        assert!(best.steps[1].painting_triggered);
        assert_eq!(best.painting_steps_count(), 1);
    }

    impl PlannedRoute {
        fn painting_steps_count(&self) -> usize {
            self.steps.iter().filter(|s| s.painting_triggered).count()
        }
    }

    #[test]
    fn solver_rejects_conflicting_and_duplicate_targets() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        let cat = GameCatalog::load_embedded_default().unwrap();
        let s1 = live_s1_state();
        // Two 六道/三界 paths conflict (only 1 special slot, and same conflict group)
        let req = ScrollPlanRequest {
            targets: vec![
                ScrollTarget {
                    prefix: 0x1A00, // 通往畜生道的指引
                    min_raw_value: None,
                    require_star: false,
                },
                ScrollTarget {
                    prefix: 0x3787, // 通往天道的指引
                    min_raw_value: None,
                    require_star: false,
                },
            ],
            protected_slots: vec![],
            max_steps: 5,
            max_nodes: 5_000,
            max_routes: 1,
        };
        let cancel = AtomicBool::new(false);
        let resp = plan_scroll_route(&rules, &s1, &req, &cat, &cancel).unwrap();
        assert!(!resp.feasible);
        assert!(resp.infeasibility_reason.is_some());
    }

    #[test]
    fn solver_rejects_partial_route_when_round_limit_reached() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        let cat = GameCatalog::load_embedded_default().unwrap();
        let s1 = live_s1_state();
        // 1-step limit cannot simultaneously satisfy 武之深奥 + 智之深奥 + 通往天道的指引
        let req = ScrollPlanRequest {
            targets: vec![
                ScrollTarget { prefix: 0x3711, min_raw_value: None, require_star: true }, // 武之深奥 (appears round 1!)
                ScrollTarget { prefix: 0x35BE, min_raw_value: None, require_star: true }, // 智之深奥
                ScrollTarget { prefix: 0x3787, min_raw_value: None, require_star: false }, // 通往天道的指引
            ],
            protected_slots: vec![],
            max_steps: 1,
            max_nodes: 5_000,
            max_routes: 2,
        };
        let cancel = AtomicBool::new(false);
        let error = plan_scroll_route(&rules, &s1, &req, &cat, &cancel).unwrap_err();
        assert!(error.contains("1 轮内"));
        assert!(error.contains("全部 3 条"));
    }

    #[test]
    fn no_intermediate_steps_for_four_targets_in_fifteen_rounds() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        let cat = GameCatalog::load_embedded_default().unwrap();
        let request = ScrollPlanRequest {
            targets: [0x3711, 0x35BE, 0x3787, 0x30A6].into_iter().map(|prefix| ScrollTarget {
                prefix, min_raw_value: (prefix == 0x30A6).then_some(70), require_star: false,
            }).collect(),
            protected_slots: vec![],
            max_steps: 15,
            max_nodes: 45_000,
            max_routes: 3,
        };
        let result = plan_scroll_route(&rules, &live_s1_state(), &request, &cat, &AtomicBool::new(false));
        let message = result.unwrap_err();
        assert!(message.contains("15 轮内") && message.contains("全部 4 条"));
    }

    #[test]
    fn solver_respects_cancellation_token() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        let cat = GameCatalog::load_embedded_default().unwrap();
        let s1 = live_s1_state();
        let req = ScrollPlanRequest {
            targets: vec![ScrollTarget {
                prefix: 0x35BE,
                min_raw_value: None,
                require_star: true,
            }],
            protected_slots: vec![],
            max_steps: 10,
            max_nodes: 20_000,
            max_routes: 1,
        };
        let cancel = AtomicBool::new(true);
        let resp = plan_scroll_route(&rules, &s1, &req, &cat, &cancel).unwrap();
        assert!(resp.cancelled);
        assert!(resp.routes.is_empty());
    }

    #[test]
    fn protected_grace_stays_locked_after_painting_shifts_slot_index() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        let catalog = GameCatalog::load_embedded_default().unwrap();
        let mut s1 = live_s1_state();
        // S1 has 5 slots with Grace (素盏鸣尊 0x8F87) at slot 4; set pity=1 so painting triggers on round 1.
        s1.pity = 1;
        let grace_prefix = s1.slots[4].prefix;
        assert!(s1.slots[4].is_grace());

        // Resolve real prefixes from catalog so the test matches the exact user scenario:
        // 5-slot unpainted scroll, Grace locked at slot 4, 4 targets (3 Ultimates + 1 Path) requiring painting +1 slot.
        let find_prefix = |name: &str| {
            catalog
                .effect_templates
                .values()
                .find(|t| t.name == name)
                .map(|t| t.prefix)
                .expect(name)
        };
        let req = ScrollPlanRequest {
            targets: vec![
                ScrollTarget {
                    prefix: find_prefix("刚之深奥"),
                    min_raw_value: None,
                    require_star: true,
                },
                ScrollTarget {
                    prefix: find_prefix("武之深奥"),
                    min_raw_value: None,
                    require_star: true,
                },
                ScrollTarget {
                    prefix: find_prefix("心之深奥"),
                    min_raw_value: None,
                    require_star: true,
                },
                ScrollTarget {
                    prefix: find_prefix("通往修罗道的指引"),
                    min_raw_value: None,
                    require_star: false,
                },
            ],
            protected_slots: vec![4],
            max_steps: 12,
            max_nodes: 35_000,
            max_routes: 2,
        };
        let resp = plan_scroll_route(&rules, &s1, &req, &catalog, &AtomicBool::new(false)).unwrap();
        assert!(resp.feasible, "expected feasible, got {:?}", resp.infeasibility_reason);
        assert!(!resp.routes.is_empty());
        for route in &resp.routes {
            assert!(
                route.final_slots.iter().any(|sl| sl.prefix == grace_prefix && sl.is_grace),
                "protected Grace was overwritten after painting shifted it to slot 5!"
            );
            // Also verify Grace was never replaced in any intermediate step
            for st in &route.steps {
                assert!(
                    st.resulting_slots.iter().any(|sl| sl.prefix == grace_prefix && sl.is_grace),
                    "protected Grace disappeared at round {}",
                    st.round
                );
            }
        }
    }
}
