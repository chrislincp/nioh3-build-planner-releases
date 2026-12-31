//! Multi-target (2–3 stat) normalized Extreme Build Solver (`多目标极限配装`).
//!
//! Optimizes 2–3 user-selected additive stats simultaneously (e.g. `幸运 + 装备品掉落率`
//! with balanced ceiling normalization, or `武技精力消耗降低 ≥ 100% + 武技伤害` with
//! optional per-target minimum thresholds).

use super::*;

const MULTI_WEIGHTS: [i64; 3] = [100, 92, 85];

pub(super) struct ResolvedTarget {
    pub name: String,
    pub fmt: String,
    pub prefixes: HashSet<u16>,
    pub cap: Option<StatCapLimitInfo>,
    pub threshold_total: Option<i32>,
    pub scale: i32,
}

#[derive(Clone)]
struct MultiRelevantSet<'a> {
    def: &'a SetBonusDef,
    /// `(effective_pieces_needed, cum_vals[3], labels)`
    tiers: Vec<(usize, [i32; 3], Vec<String>)>,
}

fn norm_val(val: i32, cap: Option<i32>, scale: i32, weight: i64) -> i64 {
    let eff = cap.map_or(val, |c| val.min(c)).max(0) as i64;
    (eff * weight * 10_000) / (scale.max(1) as i64)
}

fn multi_norm_sum(vals: &[i32; 3], caps: &[Option<i32>; 3], scales: &[i32; 3], k: usize) -> i64 {
    let mut sum = 0i64;
    for i in 0..k {
        sum += norm_val(vals[i], caps[i], scales[i], MULTI_WEIGHTS[i]);
    }
    sum
}

/// Lexicographic multi-target score:
/// `(met_thresholds, -unmet_threshold_deficit_norm, capped_weighted_norm_sum, -actions)`
fn multi_score(
    vals: &[i32; 3],
    req_build: &[Option<i32>; 3],
    caps: &[Option<i32>; 3],
    scales: &[i32; 3],
    k: usize,
    actions: usize,
) -> (usize, i64, i64, i64) {
    let mut met = 0usize;
    let mut deficit = 0i64;
    for i in 0..k {
        if let Some(th) = req_build[i] {
            if vals[i] >= th {
                met += 1;
            } else {
                deficit += ((th - vals[i]) as i64 * 10_000) / (scales[i].max(1) as i64);
            }
        }
    }
    let total_norm = multi_norm_sum(vals, caps, scales, k);
    (met, -deficit, total_norm, -(actions as i64))
}

// 保底和目标得分相同，依次比较免洗绘卷坚忍度、少换阳魂核、少加工。
fn inventory_score(
    (met, deficit, total, actions): (usize, i64, i64, i64),
    wash_scroll: bool,
    changes: usize,
) -> (usize, i64, i64, bool, std::cmp::Reverse<usize>, i64) {
    (met, deficit, total, !wash_scroll, std::cmp::Reverse(changes), actions)
}

fn estimate_target_scale(
    prefixes: &HashSet<u16>,
    catalog: &GameCatalog,
    temper_rules: &TemperRules,
    scroll_rules: &ScrollRules,
) -> i32 {
    let mut max_set = 0i32;
    for set in &catalog.sets {
        let s: i32 = set
            .bonuses
            .iter()
            .filter(|b| prefixes.contains(&b.prefix) && b.raw_value > 0)
            .map(|b| b.raw_value as i32)
            .sum();
        if s > max_set {
            max_set = s;
        }
    }
    let mut best_armor = 0i32;
    for it in &temper_rules.items {
        if it.is_blacksmith_gear() && matches!(slot_for_item_rule(it), Some(HEAD_SLOT..=FEET_SLOT)) {
            let (v, _) = best_theoretical_roll_for_item(
                it,
                prefixes,
                temper_rules,
                THEORETICAL_LEVEL,
                THEORETICAL_RARITY,
            );
            if v > best_armor {
                best_armor = v;
            }
            if best_armor > 0 {
                break;
            }
        }
    }
    let scroll = best_scroll_roll(prefixes, scroll_rules, THEORETICAL_RARITY, THEORETICAL_LEVEL);
    (max_set + best_armor * 5 + scroll).max(100)
}

fn collect_multi_relevant_sets<'a>(
    catalog: &'a GameCatalog,
    targets: &[ResolvedTarget],
) -> Vec<MultiRelevantSet<'a>> {
    let k = targets.len();
    let mut all = Vec::new();
    for set in &catalog.sets {
        let mut by_p: HashMap<usize, ([i32; 3], Vec<String>)> = HashMap::new();
        for b in &set.bonuses {
            if b.raw_value == 0 {
                continue;
            }
            let mut hit = false;
            let p = b.pieces as usize;
            for ti in 0..k {
                if targets[ti].prefixes.contains(&b.prefix) {
                    hit = true;
                    let entry = by_p.entry(p).or_default();
                    entry.0[ti] += b.raw_value as i32;
                    let fv = if !b.formatted.is_empty() {
                        b.formatted.clone()
                    } else {
                        format_raw(&targets[ti].fmt, b.raw_value as i32)
                    };
                    entry.1.push(format!("{p}件 {} {fv}", targets[ti].name));
                }
            }
            let _ = hit;
        }
        if by_p.is_empty() {
            continue;
        }
        let mut keys: Vec<usize> = by_p.keys().copied().collect();
        keys.sort_unstable();
        let mut cum = [0i32; 3];
        let mut cl = Vec::new();
        let mut tiers = Vec::new();
        for p in keys {
            let (v, ls) = by_p.remove(&p).unwrap();
            for ti in 0..k {
                cum[ti] += v[ti];
            }
            cl.extend(ls);
            tiers.push((p, cum, cl.clone()));
        }
        all.push(MultiRelevantSet { def: set, tiers });
    }

    let scales: [i32; 3] = std::array::from_fn(|i| targets.get(i).map(|t| t.scale).unwrap_or(100));
    let caps: [Option<i32>; 3] =
        std::array::from_fn(|i| targets.get(i).and_then(|t| t.cap.as_ref().map(|c| c.cap_raw)));

    // Keep top sets per target + top combined sets (up to ~18 sets total)
    let mut keep = HashSet::new();
    for ti in 0..k {
        let mut idx: Vec<usize> = (0..all.len()).collect();
        idx.sort_by(|&a, &b| {
            let va = all[a].tiers.last().map(|t| t.1[ti]).unwrap_or(0);
            let vb = all[b].tiers.last().map(|t| t.1[ti]).unwrap_or(0);
            vb.cmp(&va)
        });
        for &i in idx.iter().take(8) {
            if all[i].tiers.last().map(|t| t.1[ti]).unwrap_or(0) > 0 {
                keep.insert(i);
            }
        }
    }
    let mut by_comb: Vec<usize> = (0..all.len()).collect();
    by_comb.sort_by(|&a, &b| {
        let sa = all[a]
            .tiers
            .last()
            .map(|t| multi_norm_sum(&t.1, &caps, &scales, k))
            .unwrap_or(0);
        let sb = all[b]
            .tiers
            .last()
            .map(|t| multi_norm_sum(&t.1, &caps, &scales, k))
            .unwrap_or(0);
        sb.cmp(&sa)
    });
    for &i in by_comb.iter().take(10) {
        keep.insert(i);
    }

    let mut out: Vec<MultiRelevantSet<'a>> = all
        .into_iter()
        .enumerate()
        .filter(|(i, _)| keep.contains(i))
        .map(|(_, s)| s)
        .collect();
    out.sort_by(|a, b| {
        let sa = a
            .tiers
            .last()
            .map(|t| multi_norm_sum(&t.1, &caps, &scales, k))
            .unwrap_or(0);
        let sb = b
            .tiers
            .last()
            .map(|t| multi_norm_sum(&t.1, &caps, &scales, k))
            .unwrap_or(0);
        sb.cmp(&sa)
    });
    out
}

fn eval_multi_set_bonus(
    set: &MultiRelevantSet<'_>,
    actual_pieces: usize,
    has_minus_one: bool,
) -> (usize, [i32; 3], Vec<String>) {
    if actual_pieces == 0 {
        return (0, [0; 3], Vec::new());
    }
    let eff = actual_pieces + usize::from(has_minus_one);
    let mut vals = [0i32; 3];
    let mut labels = Vec::new();
    for (req_p, v, ls) in &set.tiers {
        if *req_p <= eff {
            vals = *v;
            labels = ls.clone();
        }
    }
    (eff, vals, labels)
}

fn evaluate_multi_external_bonuses(
    targets: &[ResolvedTarget],
    style: StyleKind,
    ext: &ExternalBonusCatalog,
    snapshot: Option<&SaveSnapshot>,
) -> (StatCapExternalSummary, [i32; 3]) {
    let k = targets.len();
    let scales: [i32; 3] = std::array::from_fn(|i| targets.get(i).map(|t| t.scale).unwrap_or(100));
    let caps: [Option<i32>; 3] =
        std::array::from_fn(|i| targets.get(i).and_then(|t| t.cap.as_ref().map(|c| c.cap_raw)));
    let mut totals = [0i32; 3];
    let mut sources = Vec::new();

    // 1. Best single Guardian Spirit for this style maximizing weighted normalized sum across all targets
    let best_gs = ext
        .guardian_spirits
        .iter()
        .filter(|g| external_style_matches(&g.style, style))
        .filter_map(|g| {
            let mut vals = [0i32; 3];
            let mut bases = [0i32; 3];
            for ti in 0..k {
                bases[ti] = g
                    .effects
                    .iter()
                    .filter(|e| targets[ti].prefixes.contains(&e.prefix))
                    .map(|e| e.base_raw)
                    .sum();
                vals[ti] = g
                    .effects
                    .iter()
                    .filter(|e| targets[ti].prefixes.contains(&e.prefix))
                    .map(|e| e.max_raw)
                    .sum();
            }
            let sc = multi_norm_sum(&vals, &caps, &scales, k);
            (sc > 0).then_some((g, bases, vals, sc))
        })
        .max_by_key(|x| x.3);

    if let Some((gs, _bases, vals, _)) = best_gs {
        for ti in 0..k {
            totals[ti] += vals[ti];
        }
        let save_gs = snapshot
            .and_then(|s| s.character.as_ref())
            .and_then(|c| c.guardian_spirits.iter().find(|g| g.save_id == gs.save_id));
        let val_parts: Vec<String> = (0..k)
            .filter(|&ti| vals[ti] > 0)
            .map(|ti| format!("{} {}", targets[ti].name, format_raw(&targets[ti].fmt, vals[ti])))
            .collect();
        let (unlocked, cur_lv, cur_val_fmt, detail) = if let Some(sg) = save_gs {
            let cur0: i32 = gs
                .effects
                .iter()
                .filter(|e| targets[0].prefixes.contains(&e.prefix))
                .map(|e| scale_gs_effect_raw(e.base_raw, e.max_raw, sg.level, gs.max_level))
                .sum();
            let cur_fmt = (cur0 > 0).then(|| format_raw(&targets[0].fmt, cur0));
            let d = if !sg.unlocked {
                format!("存档尚未解锁 · 满级 {}", val_parts.join(" / "))
            } else if sg.level >= gs.max_level {
                format!("存档已解锁 Lv.{}/{}（已满级）", sg.level, gs.max_level)
            } else {
                format!("存档已解锁 Lv.{}/{} · 满级 {}", sg.level, gs.max_level, val_parts.join(" / "))
            };
            (Some(sg.unlocked), Some(sg.level), cur_fmt, d)
        } else {
            (None, None, None, format!("满级守护灵 · {}", val_parts.join(" / ")))
        };
        sources.push(StatCapExternalSource {
            category: "guardian_spirit".to_string(),
            category_label: "守护灵".to_string(),
            name: gs.name.clone(),
            value_raw: vals[0],
            value_formatted: val_parts.join(" · "),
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

    // 2. Best single Clan maximizing weighted normalized sum across all targets
    let best_clan = ext
        .clans
        .iter()
        .filter_map(|c| {
            let mut vals = [0i32; 3];
            for ti in 0..k {
                vals[ti] = c
                    .effects
                    .iter()
                    .filter(|e| targets[ti].prefixes.contains(&e.prefix))
                    .map(|e| e.base_raw)
                    .sum();
            }
            let sc = multi_norm_sum(&vals, &caps, &scales, k);
            (sc > 0).then_some((c, vals, sc))
        })
        .max_by_key(|x| x.2);

    if let Some((clan, vals, _)) = best_clan {
        for ti in 0..k {
            totals[ti] += vals[ti];
        }
        let val_parts: Vec<String> = (0..k)
            .filter(|&ti| vals[ti] > 0)
            .map(|ti| format!("{} {}", targets[ti].name, format_raw(&targets[ti].fmt, vals[ti])))
            .collect();
        sources.push(StatCapExternalSource {
            category: "clan".to_string(),
            category_label: "武家".to_string(),
            name: format!("{}家", clan.name),
            value_raw: vals[0],
            value_formatted: val_parts.join(" · "),
            detail: "基础值（随武家官职/仕官可继续提升）".to_string(),
            has_downside: false,
            downside_note: None,
            guardian_spirit_save_id: None,
            unlocked: None,
            current_level: None,
            max_level: None,
            current_value_formatted: None,
        });
    }

    // 3. Matching Title Prestige Bonuses across all targets
    let mut seen_titles = HashSet::new();
    for ti in 0..k {
        for t in &ext.title_bonuses {
            if !targets[ti].prefixes.contains(&t.prefix)
                || !external_style_matches(&t.style, style)
                || !seen_titles.insert(t.row)
            {
                continue;
            }
            totals[ti] += t.max_raw;
            sources.push(StatCapExternalSource {
                category: "title".to_string(),
                category_label: "称号恩惠".to_string(),
                name: t.name.clone(),
                value_raw: if ti == 0 { t.max_raw } else { 0 },
                value_formatted: format!("{} {}", targets[ti].name, format_raw(&targets[ti].fmt, t.max_raw)),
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
    }

    // 4. Matching Equippable Passive Skills across all targets
    let mut seen_skills = HashSet::new();
    for ti in 0..k {
        let mut matched: Vec<&PassiveSkillDef> = ext
            .passive_skills
            .iter()
            .filter(|p| {
                targets[ti].prefixes.contains(&p.prefix) && external_style_matches(&p.style, style)
            })
            .collect();
        matched.sort_by(|a, b| a.has_downside.cmp(&b.has_downside).then_with(|| b.value_raw.cmp(&a.value_raw)));
        for sk in matched {
            if !seen_skills.insert(sk.id) {
                continue;
            }
            totals[ti] += sk.value_raw;
            let style_tag = match sk.style.as_str() {
                "samurai" => "武士技能",
                "ninja" => "忍者技能",
                _ => "共通技能",
            };
            let downside_note = sk.has_downside.then(|| {
                sk.downside_name
                    .as_ref()
                    .map(|dn| format!("附带代价：{dn}"))
                    .unwrap_or_else(|| "附带负面效果".to_string())
            });
            sources.push(StatCapExternalSource {
                category: "passive_skill".to_string(),
                category_label: "装备技能".to_string(),
                name: sk.name.clone(),
                value_raw: if ti == 0 { sk.value_raw } else { 0 },
                value_formatted: format!("{} {}", targets[ti].name, format_raw(&targets[ti].fmt, sk.value_raw)),
                detail: format!("{style_tag} · 消耗容量 {}", sk.cost),
                has_downside: sk.has_downside,
                downside_note,
                guardian_spirit_save_id: None,
                unlocked: None,
                current_level: None,
                max_level: None,
                current_value_formatted: None,
            });
        }
    }

    let summary_parts: Vec<String> = (0..k)
        .filter(|&ti| totals[ti] > 0)
        .map(|ti| format!("{} {}", targets[ti].name, format_raw(&targets[ti].fmt, totals[ti])))
        .collect();
    let total_formatted = if summary_parts.is_empty() {
        format_zero_or_raw(&targets[0].fmt, 0)
    } else {
        summary_parts.join(" · ")
    };

    (
        StatCapExternalSummary {
            total_raw: totals[0],
            total_formatted,
            sources,
        },
        totals,
    )
}

fn mask_is_compatible(mask: usize, compat: &[[bool; 3]; 3], k: usize) -> bool {
    for a in 0..k {
        if (mask & (1 << a)) == 0 {
            continue;
        }
        for b in (a + 1)..k {
            if (mask & (1 << b)) != 0 && !compat[a][b] {
                return false;
            }
        }
    }
    true
}

fn build_target_totals(
    build_vals: &[i32; 3],
    ext_vals: &[i32; 3],
    targets: &[ResolvedTarget],
) -> Vec<StatCapTargetTotal> {
    targets
        .iter()
        .enumerate()
        .map(|(i, t)| {
            let b = build_vals[i];
            let e = ext_vals[i];
            let g = b + e;
            let (eff, ov) = if let Some(cap) = &t.cap {
                if g > cap.cap_raw {
                    (cap.cap_raw, g - cap.cap_raw)
                } else {
                    (g, 0)
                }
            } else {
                (g, 0)
            };
            let threshold_met = t.threshold_total.map(|th| g >= th);
            StatCapTargetTotal {
                effect_name: t.name.clone(),
                fmt: t.fmt.clone(),
                build_raw: b,
                build_formatted: format_zero_or_raw(&t.fmt, b),
                external_raw: e,
                external_formatted: format_zero_or_raw(&t.fmt, e),
                grand_total_raw: g,
                grand_total_formatted: format_zero_or_raw(&t.fmt, g),
                effective_total_raw: eff,
                effective_total_formatted: format_zero_or_raw(&t.fmt, eff),
                overflow_raw: ov,
                overflow_formatted: (ov > 0).then(|| format_raw(&t.fmt, ov)),
                threshold_raw: t.threshold_total,
                threshold_met,
            }
        })
        .collect()
}

fn finalize_multi_build(
    build: &mut StatCapBuildResult,
    build_vals: &[i32; 3],
    ext_vals: &[i32; 3],
    targets: &[ResolvedTarget],
) {
    let totals = build_target_totals(build_vals, ext_vals, targets);
    if let Some(t0) = totals.first() {
        build.external_raw = t0.external_raw;
        build.external_formatted = t0.external_formatted.clone();
        build.grand_total_raw = t0.grand_total_raw;
        build.grand_total_formatted = t0.grand_total_formatted.clone();
        build.effective_total_raw = t0.effective_total_raw;
        build.effective_total_formatted = t0.effective_total_formatted.clone();
        build.overflow_raw = t0.overflow_raw;
        build.overflow_formatted = t0.overflow_formatted.clone();
        build.threshold_met = t0.threshold_met;
    }
    if let Some(t1) = totals.get(1) {
        build.secondary_total_raw = Some(t1.build_raw);
        build.secondary_total_formatted = Some(t1.build_formatted.clone());
        build.secondary_external_raw = Some(t1.external_raw);
        build.secondary_external_formatted = Some(t1.external_formatted.clone());
        build.secondary_grand_total_raw = Some(t1.grand_total_raw);
        build.secondary_grand_total_formatted = Some(t1.grand_total_formatted.clone());
    }
    build.target_totals = totals;
}

pub(super) fn populate_single_target_metadata(
    build: &mut StatCapBuildResult,
    effect_name: &str,
    fmt: &str,
    threshold_raw: Option<i32>,
) {
    let threshold_met = threshold_raw.map(|th| build.grand_total_raw >= th);
    build.threshold_met = threshold_met;
    build.target_totals = vec![StatCapTargetTotal {
        effect_name: effect_name.to_string(),
        fmt: fmt.to_string(),
        build_raw: build.total_raw,
        build_formatted: build.total_formatted.clone(),
        external_raw: build.external_raw,
        external_formatted: build.external_formatted.clone(),
        grand_total_raw: build.grand_total_raw,
        grand_total_formatted: build.grand_total_formatted.clone(),
        effective_total_raw: build.effective_total_raw,
        effective_total_formatted: build.effective_total_formatted.clone(),
        overflow_raw: build.overflow_raw,
        overflow_formatted: build.overflow_formatted.clone(),
        threshold_raw,
        threshold_met,
    }];
    for s in &mut build.slots {
        if s.final_raw > 0 {
            s.target_contributions = vec![StatCapSlotTargetValue {
                effect_name: effect_name.to_string(),
                current_raw: s.current_raw,
                current_formatted: s.current_formatted.clone(),
                final_raw: s.final_raw,
                final_formatted: s.final_formatted.clone(),
                source_tag: s.source_tag.clone(),
            }];
        }
    }
    for act in &mut build.active_sets {
        if act.bonus_raw > 0 {
            act.target_bonuses = vec![StatCapSetTargetBonus {
                effect_name: effect_name.to_string(),
                bonus_raw: act.bonus_raw,
                bonus_formatted: act.bonus_formatted.clone(),
            }];
        }
    }
}

#[derive(Clone)]
struct MultiTheoryOpt {
    item_id: Option<u16>,
    item_name: String,
    set_idx: Option<usize>,
    is_grace_capable: bool,
    vals: [i32; 3],
    tags: [&'static str; 3],
    weight_tenths: u32,
    toughness: u32,
    toughness_temper_bonus: u32,
    eff_toughness: u32,
}

#[allow(clippy::too_many_arguments)]
fn solve_multi_theoretical(
    req: &StatCapRequest,
    targets: &[ResolvedTarget],
    compat: &[[bool; 3]; 3],
    req_build: &[Option<i32>; 3],
    multi_sets: &[MultiRelevantSet<'_>],
    catalog: &GameCatalog,
    temper_rules: &TemperRules,
    scroll_rules: &ScrollRules,
    stamina: u32,
    weight_limit: u32,
    max_weight: u32,
    min_toughness: u32,
) -> (StatCapBuildResult, [i32; 3]) {
    let k = targets.len();
    let scales: [i32; 3] = std::array::from_fn(|i| targets.get(i).map(|t| t.scale).unwrap_or(100));
    let caps: [Option<i32>; 3] =
        std::array::from_fn(|i| targets.get(i).and_then(|t| t.cap.as_ref().map(|c| c.cap_raw)));
    let set_by_prefix: HashMap<u16, &SetBonusDef> =
        catalog.sets.iter().map(|s| (s.prefix, s)).collect();
    let rel_idx_by_name: HashMap<&str, usize> = multi_sets
        .iter()
        .enumerate()
        .map(|(i, s)| (s.def.name.as_str(), i))
        .collect();

    let use_wt = max_weight < u32::MAX;
    let use_tough = min_toughness > 0;

    let mut slot_opts: [Vec<MultiTheoryOpt>; 11] = std::array::from_fn(|_| Vec::new());

    let insert_opt = |vec: &mut Vec<MultiTheoryOpt>, opt: MultiTheoryOpt, is_armor: bool| {
        let track_wt = is_armor && (use_wt || !use_tough);
        let track_tough = is_armor && use_tough;
        let dom = vec.iter().any(|e| {
            e.set_idx == opt.set_idx
                && e.is_grace_capable == opt.is_grace_capable
                && (0..k).all(|i| e.vals[i] >= opt.vals[i])
                && (!track_wt || e.weight_tenths <= opt.weight_tenths)
                && (!track_tough || e.eff_toughness >= opt.eff_toughness)
        });
        if dom {
            return;
        }
        vec.retain(|e| {
            !(e.set_idx == opt.set_idx
                && e.is_grace_capable == opt.is_grace_capable
                && (0..k).all(|i| opt.vals[i] >= e.vals[i])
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
        if def.name.trim().is_empty()
            || !style_matches(item_def_style(def, Some(item_rule)), req.style)
        {
            continue;
        }
        let fixed_set = fixed_set_name_for_rule(item_rule, catalog, &set_by_prefix);
        let set_idx = fixed_set.and_then(|n| rel_idx_by_name.get(n).copied());
        let is_grace_capable = item_rule.set_effect == 0;

        let mut single_v = [0i32; 3];
        let mut single_t = ["无"; 3];
        let mut any_v = false;
        for ti in 0..k {
            let (v, t) = best_theoretical_roll_for_item(
                item_rule,
                &targets[ti].prefixes,
                temper_rules,
                THEORETICAL_LEVEL,
                THEORETICAL_RARITY,
            );
            single_v[ti] = v;
            single_t[ti] = t;
            if v > 0 {
                any_v = true;
            }
        }
        if !is_grace_capable && set_idx.is_none() && !any_v {
            continue;
        }
        let is_armor = (HEAD_SLOT..=FEET_SLOT).contains(&base_slot);
        let wt = if is_armor || base_slot == ACC1_SLOT {
            u32::from(def.effective_weight_tenths(THEORETICAL_RARITY).unwrap_or(0))
        } else {
            0
        };
        let (toughness, toughness_temper_bonus) =
            item_def_toughness_values(def, item_rule, base_slot, temper_rules);
        let eff_toughness = if req.allow_toughness_temper {
            toughness + toughness_temper_bonus
        } else {
            toughness
        };

        // Maximal compatible non-zero subsets
        let mut variants: Vec<([i32; 3], [&'static str; 3])> = Vec::new();
        for mask in 1usize..(1usize << k) {
            if !mask_is_compatible(mask, compat, k) {
                continue;
            }
            let mut vals = [0i32; 3];
            let mut tags = ["无"; 3];
            for ti in 0..k {
                if (mask & (1 << ti)) != 0 {
                    vals[ti] = single_v[ti];
                    tags[ti] = single_t[ti];
                }
            }
            if !variants.iter().any(|v| (0..k).all(|i| v.0[i] >= vals[i])) {
                variants.retain(|v| !(0..k).all(|i| vals[i] >= v.0[i]));
                variants.push((vals, tags));
            }
        }
        if variants.is_empty() {
            variants.push(([0; 3], ["无"; 3]));
        }

        if base_slot == 0 {
            let cat_ok = req
                .main_weapon_category
                .as_deref()
                .is_none_or(|c| c.is_empty() || c == "all" || def.category == c);
            if cat_ok {
                for &(vals, tags) in &variants {
                    insert_opt(
                        &mut slot_opts[0],
                        MultiTheoryOpt {
                            item_id: Some(item_rule.item_id),
                            item_name: def.name.clone(),
                            set_idx,
                            is_grace_capable,
                            vals,
                            tags,
                            weight_tenths: 0,
                            toughness,
                            toughness_temper_bonus: 0,
                            eff_toughness: toughness,
                        },
                        false,
                    );
                }
            }
            insert_opt(
                &mut slot_opts[SUB_WEAPON_SLOT],
                MultiTheoryOpt {
                    item_id: Some(item_rule.item_id),
                    item_name: def.name.clone(),
                    set_idx,
                    is_grace_capable,
                    vals: [0; 3],
                    tags: ["仅凑套装", "无", "无"],
                    weight_tenths: 0,
                    toughness: 0,
                    toughness_temper_bonus: 0,
                    eff_toughness: 0,
                },
                false,
            );
        } else if base_slot == ACC1_SLOT {
            for &(vals, tags) in &variants {
                let opt = MultiTheoryOpt {
                    item_id: Some(item_rule.item_id),
                    item_name: def.name.clone(),
                    set_idx,
                    is_grace_capable,
                    vals,
                    tags,
                    weight_tenths: wt,
                    toughness,
                    toughness_temper_bonus: 0,
                    eff_toughness: toughness,
                };
                if is_grace_capable {
                    insert_opt(&mut slot_opts[ACC1_SLOT], opt.clone(), false);
                }
                insert_opt(&mut slot_opts[ACC2_SLOT], opt, false);
            }
        } else {
            for &(vals, tags) in &variants {
                let mut opt_tough = (toughness, toughness_temper_bonus, eff_toughness);
                if toughness_temper_bonus > 0 {
                    if let Some(i) = targets.iter().position(|t| t.prefixes.contains(&TOUGHNESS_PREFIX)) {
                        let projected = toughness + vals[i].max(0) as u32;
                        opt_tough = (projected, 0, projected);
                    }
                }
                insert_opt(
                    &mut slot_opts[base_slot],
                    MultiTheoryOpt {
                        item_id: Some(item_rule.item_id),
                        item_name: def.name.clone(),
                        set_idx,
                        is_grace_capable,
                        vals,
                        tags,
                        weight_tenths: wt,
                        toughness: opt_tough.0,
                        toughness_temper_bonus: opt_tough.1,
                        eff_toughness: opt_tough.2,
                    },
                    is_armor,
                );
            }
        }
    }

    let prefixes: Vec<_> = targets.iter().map(|t| &t.prefixes).collect();
    for mode in scroll_plan::modes(scroll_rules, None, &prefixes, req, true) {
        slot_opts[SCROLL_SLOT].push(MultiTheoryOpt {
            item_id: None,
            item_name: "百境百怪绘卷·战界（神宝 Lv.200）".to_string(),
            set_idx: None,
            is_grace_capable: true,
            vals: mode.values,
            tags: mode.values.map(|v| if v > 0 { "绘卷" } else { "无" }),
            weight_tenths: 0,
            toughness: mode.toughness,
            toughness_temper_bonus: mode.bonus,
            eff_toughness: mode.toughness + mode.bonus,
        });
    }

    for s in 0..11 {
        if slot_opts[s].is_empty() {
            slot_opts[s].push(MultiTheoryOpt {
                item_id: None,
                item_name: format!("任意{}", STYLE_SLOTS[s].1),
                set_idx: None,
                is_grace_capable: true,
                vals: [0; 3],
                tags: ["无"; 3],
                weight_tenths: 0,
                toughness: 0,
                toughness_temper_bonus: 0,
                eff_toughness: 0,
            });
        }
        if use_wt && use_tough && (HEAD_SLOT..=FEET_SLOT).contains(&s) {
            let mut by_key: HashMap<(Option<usize>, bool), Vec<MultiTheoryOpt>> = HashMap::new();
            for o in slot_opts[s].drain(..) {
                by_key.entry((o.set_idx, o.is_grace_capable)).or_default().push(o);
            }
            for (_, mut grp) in by_key {
                if grp.len() > 6 {
                    grp.sort_by(|a, b| {
                        let sa = multi_norm_sum(&a.vals, &caps, &scales, k);
                        let sb = multi_norm_sum(&b.vals, &caps, &scales, k);
                        sb.cmp(&sa)
                            .then_with(|| b.eff_toughness.cmp(&a.eff_toughness))
                            .then_with(|| a.weight_tenths.cmp(&b.weight_tenths))
                    });
                    let n = grp.len();
                    let mut picked = Vec::with_capacity(6);
                    for idx in 0..6 {
                        let pick = (idx * (n - 1)) / 5;
                        if !picked.contains(&pick) {
                            picked.push(pick);
                        }
                    }
                    for pick in picked {
                        slot_opts[s].push(grp[pick].clone());
                    }
                } else {
                    slot_opts[s].extend(grp);
                }
            }
        }
        slot_opts[s].sort_by(|a, b| {
            let sa = multi_norm_sum(&a.vals, &caps, &scales, k);
            let sb = multi_norm_sum(&b.vals, &caps, &scales, k);
            sb.cmp(&sa)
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

    // Pareto theoretical Yang Seat soul core pairs
    #[derive(Clone)]
    struct TheorySc {
        item_id: u16,
        name: String,
        vals: [i32; 3],
        tags: [&'static str; 3],
    }
    let mut sc_all: Vec<TheorySc> = Vec::new();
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
        let mut sv = [0i32; 3];
        let mut st = ["无"; 3];
        for ti in 0..k {
            let (v, t) = best_theoretical_roll_for_item(
                item_rule,
                &targets[ti].prefixes,
                temper_rules,
                THEORETICAL_LEVEL,
                THEORETICAL_RARITY,
            );
            sv[ti] = v;
            st[ti] = t;
        }
        let mut best_local: Vec<([i32; 3], [&'static str; 3])> = Vec::new();
        for mask in 1usize..(1usize << k) {
            if !mask_is_compatible(mask, compat, k) {
                continue;
            }
            let mut vals = [0i32; 3];
            let mut tags = ["无"; 3];
            for ti in 0..k {
                if (mask & (1 << ti)) != 0 {
                    vals[ti] = sv[ti];
                    tags[ti] = st[ti];
                }
            }
            if !best_local.iter().any(|x| (0..k).all(|i| x.0[i] >= vals[i])) {
                best_local.retain(|x| !(0..k).all(|i| vals[i] >= x.0[i]));
                best_local.push((vals, tags));
            }
        }
        for (vals, tags) in best_local {
            sc_all.push(TheorySc {
                item_id: item_rule.item_id,
                name: def.name.clone(),
                vals,
                tags,
            });
        }
    }
    let mut sc_top: Vec<TheorySc> = Vec::new();
    for mode in 0..=k {
        let mut sorted = sc_all.clone();
        sorted.sort_by(|a, b| {
            if mode == k {
                multi_norm_sum(&b.vals, &caps, &scales, k)
                    .cmp(&multi_norm_sum(&a.vals, &caps, &scales, k))
            } else {
                b.vals[mode].cmp(&a.vals[mode]).then_with(|| {
                    multi_norm_sum(&b.vals, &caps, &scales, k)
                        .cmp(&multi_norm_sum(&a.vals, &caps, &scales, k))
                })
            }
        });
        for c in sorted.into_iter().take(4) {
            if !sc_top.iter().any(|x| x.item_id == c.item_id && x.vals == c.vals) {
                sc_top.push(c);
            }
        }
    }
    let mut sc_pairs: Vec<(TheorySc, TheorySc, [i32; 3])> = Vec::new();
    for i in 0..sc_top.len() {
        for j in (i + 1)..sc_top.len() {
            if sc_top[i].item_id == sc_top[j].item_id {
                continue;
            }
            let tv: [i32; 3] = std::array::from_fn(|t| sc_top[i].vals[t] + sc_top[j].vals[t]);
            if sc_pairs.iter().any(|p| (0..k).all(|t| p.2[t] >= tv[t])) {
                continue;
            }
            sc_pairs.retain(|p| !(0..k).all(|t| tv[t] >= p.2[t]));
            sc_pairs.push((sc_top[i].clone(), sc_top[j].clone(), tv));
        }
    }
    sc_pairs.sort_by(|a, b| {
        multi_norm_sum(&b.2, &caps, &scales, k).cmp(&multi_norm_sum(&a.2, &caps, &scales, k))
    });
    sc_pairs.truncate(4);
    let max_sc: [i32; 3] = std::array::from_fn(|t| sc_pairs.iter().map(|p| p.2[t]).max().unwrap_or(0));

    let mut suffix_vals = [[0i32; 3]; 12];
    let mut suffix_wt = [0u32; 12];
    let mut suffix_tough = [0u32; 12];
    for s in (0..11).rev() {
        for t in 0..k {
            suffix_vals[s][t] =
                suffix_vals[s + 1][t] + slot_opts[s].iter().map(|o| o.vals[t]).max().unwrap_or(0);
        }
        suffix_wt[s] =
            suffix_wt[s + 1] + slot_opts[s].iter().map(|o| o.weight_tenths).min().unwrap_or(0);
        suffix_tough[s] =
            suffix_tough[s + 1] + slot_opts[s].iter().map(|o| o.eff_toughness).max().unwrap_or(0);
    }

    let has_minus_one = true;
    let mut plans: Vec<(Vec<(usize, usize)>, [i32; 3])> = vec![(Vec::new(), [0; 3])];
    fn gen_multi_plans(
        idx: usize,
        used: usize,
        cur: &mut Vec<(usize, usize)>,
        cvals: [i32; 3],
        sets: &[MultiRelevantSet<'_>],
        k: usize,
        out: &mut Vec<(Vec<(usize, usize)>, [i32; 3])>,
    ) {
        if cur.len() >= 3 || idx >= sets.len() {
            return;
        }
        for i in idx..sets.len() {
            for &(tier_p, bvals, _) in &sets[i].tiers {
                let need = tier_p.saturating_sub(1).max(1);
                if used + need <= 11 {
                    let next_v: [i32; 3] =
                        std::array::from_fn(|t| if t < k { cvals[t] + bvals[t] } else { 0 });
                    cur.push((i, need));
                    out.push((cur.clone(), next_v));
                    gen_multi_plans(i + 1, used + need, cur, next_v, sets, k, out);
                    cur.pop();
                }
            }
        }
    }
    let mut tmp = Vec::new();
    gen_multi_plans(0, 0, &mut tmp, [0; 3], multi_sets, k, &mut plans);
    plans.sort_by(|a, b| {
        let ub_a: [i32; 3] = std::array::from_fn(|t| a.1[t] + suffix_vals[0][t] + max_sc[t]);
        let ub_b: [i32; 3] = std::array::from_fn(|t| b.1[t] + suffix_vals[0][t] + max_sc[t]);
        multi_score(&ub_b, req_build, &caps, &scales, k, 0)
            .cmp(&multi_score(&ub_a, req_build, &caps, &scales, k, 0))
    });

    struct MultiPlanSolver<'a> {
        slot_opts: &'a [Vec<MultiTheoryOpt>; 11],
        multi_sets: &'a [MultiRelevantSet<'a>],
        sc_pairs: &'a [(TheorySc, TheorySc, [i32; 3])],
        suffix_vals: [[i32; 3]; 12],
        suffix_wt: [u32; 12],
        suffix_tough: [u32; 12],
        max_sc: [i32; 3],
        max_weight: u32,
        min_toughness: u32,
        req_build: [Option<i32>; 3],
        caps: [Option<i32>; 3],
        scales: [i32; 3],
        k: usize,
        plan: Vec<(usize, usize)>,
        plan_vals: [i32; 3],
        best_score: Option<(usize, i64, i64, i64)>,
        best_choice: Option<([usize; 11], [Option<usize>; 11], Option<usize>, u32)>,
        cur_idx: [usize; 11],
        cur_set: [Option<usize>; 11],
        counts: Vec<usize>,
        nodes: usize,
    }

    impl<'a> MultiPlanSolver<'a> {
        fn dfs(&mut self, slot: usize, cur_vals: [i32; 3], wt: u32, tough: u32) {
            self.nodes += 1;
            if self.nodes > 20_000 {
                return;
            }
            if wt.saturating_add(self.suffix_wt[slot]) > self.max_weight {
                return;
            }
            if tough.saturating_add(self.suffix_tough[slot]) < self.min_toughness {
                return;
            }
            let ub_vals: [i32; 3] = std::array::from_fn(|t| {
                self.plan_vals[t] + cur_vals[t] + self.suffix_vals[slot][t] + self.max_sc[t]
            });
            let ub_sc = multi_score(&ub_vals, &self.req_build, &self.caps, &self.scales, self.k, 0);
            if let Some(best) = self.best_score {
                if ub_sc <= best {
                    return;
                }
            }
            let rem_slots = 11 - slot;
            let mut rem_need = 0usize;
            for (pi, &(_, req_pieces)) in self.plan.iter().enumerate() {
                if self.counts[pi] < req_pieces {
                    rem_need += req_pieces - self.counts[pi];
                }
            }
            if rem_need > rem_slots {
                return;
            }
            if slot == 11 {
                if tough < self.min_toughness {
                    return;
                }
                if self.sc_pairs.is_empty() {
                    let tot: [i32; 3] = std::array::from_fn(|t| self.plan_vals[t] + cur_vals[t]);
                    let sc = multi_score(&tot, &self.req_build, &self.caps, &self.scales, self.k, 0);
                    if self.best_score.is_none_or(|b| sc > b) {
                        self.best_score = Some(sc);
                        self.best_choice = Some((self.cur_idx, self.cur_set, None, wt));
                    }
                } else {
                    for (sci, pair) in self.sc_pairs.iter().enumerate() {
                        let tot: [i32; 3] =
                            std::array::from_fn(|t| self.plan_vals[t] + cur_vals[t] + pair.2[t]);
                        let sc =
                            multi_score(&tot, &self.req_build, &self.caps, &self.scales, self.k, 0);
                        if self.best_score.is_none_or(|b| sc > b) {
                            self.best_score = Some(sc);
                            self.best_choice = Some((self.cur_idx, self.cur_set, Some(sci), wt));
                        }
                    }
                }
                return;
            }

            let must_fill = rem_need == rem_slots;
            let opts = &self.slot_opts[slot];
            for (oi, opt) in opts.iter().enumerate() {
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
                let next_w = wt + opt.weight_tenths;
                if next_w + self.suffix_wt[slot + 1] > self.max_weight {
                    continue;
                }
                let next_t = tough + opt.eff_toughness;
                if next_t + self.suffix_tough[slot + 1] < self.min_toughness {
                    continue;
                }
                let next_v: [i32; 3] = std::array::from_fn(|t| cur_vals[t] + opt.vals[t]);
                if let Some(fixed_si) = opt.set_idx {
                    if let Some(pi) = self.plan.iter().position(|&(s, _)| s == fixed_si) {
                        if self.counts[pi] < self.plan[pi].1 {
                            self.counts[pi] += 1;
                            self.cur_idx[slot] = oi;
                            self.cur_set[slot] = Some(fixed_si);
                            self.dfs(slot + 1, next_v, next_w, next_t);
                            self.counts[pi] -= 1;
                        } else if !must_fill {
                            self.cur_idx[slot] = oi;
                            self.cur_set[slot] = Some(fixed_si);
                            self.dfs(slot + 1, next_v, next_w, next_t);
                        }
                    } else if !must_fill {
                        self.cur_idx[slot] = oi;
                        self.cur_set[slot] = Some(fixed_si);
                        self.dfs(slot + 1, next_v, next_w, next_t);
                    }
                } else if opt.is_grace_capable {
                    let mut tried_grace = false;
                    for pi in 0..self.plan.len() {
                        let (si, req_pieces) = self.plan[pi];
                        if self.multi_sets[si].def.is_grace && self.counts[pi] < req_pieces {
                            tried_grace = true;
                            self.counts[pi] += 1;
                            self.cur_idx[slot] = oi;
                            self.cur_set[slot] = Some(si);
                            self.dfs(slot + 1, next_v, next_w, next_t);
                            self.counts[pi] -= 1;
                        }
                    }
                    if !must_fill && !tried_grace {
                        self.cur_idx[slot] = oi;
                        self.cur_set[slot] = None;
                        self.dfs(slot + 1, next_v, next_w, next_t);
                    }
                } else if !must_fill {
                    self.cur_idx[slot] = oi;
                    self.cur_set[slot] = None;
                    self.dfs(slot + 1, next_v, next_w, next_t);
                }
            }
        }
    }

    let run_plans = |req_tough: u32| -> Option<([usize; 11], [Option<usize>; 11], Option<usize>, u32)> {
        let mut global_best: Option<(usize, i64, i64, i64)> = None;
        let mut global_choice: Option<([usize; 11], [Option<usize>; 11], Option<usize>, u32)> = None;
        for (plan, plan_vals) in plans.iter().take(450) {
            let ub_vals: [i32; 3] =
                std::array::from_fn(|t| plan_vals[t] + suffix_vals[0][t] + max_sc[t]);
            let ub_sc = multi_score(&ub_vals, req_build, &caps, &scales, k, 0);
            if global_best.is_some_and(|b| ub_sc <= b) {
                continue;
            }
            let mut solver = MultiPlanSolver {
                slot_opts: &slot_opts,
                multi_sets,
                sc_pairs: &sc_pairs,
                suffix_vals,
                suffix_wt,
                suffix_tough,
                max_sc,
                max_weight,
                min_toughness: req_tough,
                req_build: *req_build,
                caps,
                scales,
                k,
                counts: vec![0; plan.len()],
                plan: plan.clone(),
                plan_vals: *plan_vals,
                best_score: global_best,
                best_choice: None,
                cur_idx: [0; 11],
                cur_set: [None; 11],
                nodes: 0,
            };
            solver.dfs(0, [0; 3], 0, 0);
            if let Some(ch) = solver.best_choice {
                global_best = solver.best_score;
                global_choice = Some(ch);
            }
        }
        global_choice
    };

    let global_choice = run_plans(min_toughness.saturating_sub(req.clan_toughness.min(99))).or_else(|| {
        if min_toughness > 0 {
            run_plans(0)
        } else {
            None
        }
    });

    let (chosen_idx, chosen_set, chosen_sc_idx, total_wt) =
        global_choice.unwrap_or(([0; 11], [None; 11], sc_pairs.first().map(|_| 0), 0));

    let mut set_counts: HashMap<usize, usize> = HashMap::new();
    let mut chosen_set_names: Vec<Option<&str>> = Vec::with_capacity(11);
    let mut slots_out = Vec::with_capacity(13);
    let mut from_gear = 0i32;
    let mut from_scroll = 0i32;
    let mut build_vals = [0i32; 3];
    let mut gear_tough = 0u32;
    let mut slot_temper_bonuses = [0u32; 11];

    for s in 0..11 {
        let opt = &slot_opts[s][chosen_idx[s]];
        let assigned_si = chosen_set[s].or(opt.set_idx);
        if let Some(si) = assigned_si {
            *set_counts.entry(si).or_default() += 1;
        }
        chosen_set_names.push(assigned_si.map(|si| multi_sets[si].def.name.as_str()));
        gear_tough += opt.toughness;
        if req.allow_toughness_temper { slot_temper_bonuses[s] = opt.toughness_temper_bonus; }
        let set_name = assigned_si.map(|si| multi_sets[si].def.name.clone());
        let item_name = if s == ACC1_SLOT {
            format!("{}（带组合-1）", opt.item_name)
        } else {
            opt.item_name.clone()
        };
        if s == SCROLL_SLOT {
            from_scroll += opt.vals[0];
        } else {
            from_gear += opt.vals[0];
        }
        for ti in 0..k {
            build_vals[ti] += opt.vals[ti];
        }
        let target_contributions: Vec<StatCapSlotTargetValue> = (0..k)
            .filter(|&ti| opt.vals[ti] > 0)
            .map(|ti| StatCapSlotTargetValue {
                effect_name: targets[ti].name.clone(),
                current_raw: opt.vals[ti],
                current_formatted: format_zero_or_raw(&targets[ti].fmt, opt.vals[ti]),
                final_raw: opt.vals[ti],
                final_formatted: format_zero_or_raw(&targets[ti].fmt, opt.vals[ti]),
                source_tag: opt.tags[ti].to_string(),
            })
            .collect();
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
            current_raw: opt.vals[0],
            current_formatted: format_zero_or_raw(&targets[0].fmt, opt.vals[0]),
            final_raw: opt.vals[0],
            final_formatted: format_zero_or_raw(&targets[0].fmt, opt.vals[0]),
            source_tag: opt.tags[0].to_string(),
            action_hint: None,
            grace_from: None,
            grace_to: None,
            can_open_planner: None,
            scroll_stable_key: None,
            is_pinned: false,
            secondary_final_raw: Some(opt.vals[1]),
            secondary_final_formatted: Some(format_zero_or_raw(&targets[1].fmt, opt.vals[1])),
            secondary_source_tag: (opt.vals[1] > 0).then(|| opt.tags[1].to_string()),
            target_contributions,
        });
    }

    let mut from_sc = 0i32;
    if let Some(sci) = chosen_sc_idx {
        let pair = &sc_pairs[sci];
        for (sc, (key, label)) in [
            (&pair.0, ("yang_1", "阳之座 1")),
            (&pair.1, ("yang_2", "阳之座 2")),
        ] {
            from_sc += sc.vals[0];
            for ti in 0..k {
                build_vals[ti] += sc.vals[ti];
            }
            let target_contributions: Vec<StatCapSlotTargetValue> = (0..k)
                .filter(|&ti| sc.vals[ti] > 0)
                .map(|ti| StatCapSlotTargetValue {
                    effect_name: targets[ti].name.clone(),
                    current_raw: sc.vals[ti],
                    current_formatted: format_zero_or_raw(&targets[ti].fmt, sc.vals[ti]),
                    final_raw: sc.vals[ti],
                    final_formatted: format_zero_or_raw(&targets[ti].fmt, sc.vals[ti]),
                    source_tag: sc.tags[ti].to_string(),
                })
                .collect();
            slots_out.push(StatCapSlotContribution {
                slot_key: key.to_string(),
                slot_label: label.to_string(),
                item_uid: None,
                item_id: Some(sc.item_id),
                item_name: sc.name.clone(),
                item_rarity: Some(THEORETICAL_RARITY),
                item_level: Some(THEORETICAL_LEVEL),
                item_plus: None,
                set_name: None,
                current_raw: sc.vals[0],
                current_formatted: format_zero_or_raw(&targets[0].fmt, sc.vals[0]),
                final_raw: sc.vals[0],
                final_formatted: format_zero_or_raw(&targets[0].fmt, sc.vals[0]),
                source_tag: sc.tags[0].to_string(),
                action_hint: None,
                grace_from: None,
                grace_to: None,
                can_open_planner: None,
                scroll_stable_key: None,
                is_pinned: false,
                secondary_final_raw: Some(sc.vals[1]),
                secondary_final_formatted: Some(format_zero_or_raw(&targets[1].fmt, sc.vals[1])),
                secondary_source_tag: (sc.vals[1] > 0).then(|| sc.tags[1].to_string()),
                target_contributions,
            });
        }
    }

    let mut active_sets = Vec::new();
    let mut from_sets = 0i32;
    let mut sorted_sets: Vec<(usize, usize)> = set_counts.into_iter().collect();
    sorted_sets.sort_by(|a, b| b.1.cmp(&a.1));
    for (si, pieces) in sorted_sets {
        let (eff, bvals, labels) = eval_multi_set_bonus(&multi_sets[si], pieces, has_minus_one);
        if (0..k).any(|ti| bvals[ti] > 0) {
            from_sets += bvals[0];
            for ti in 0..k {
                build_vals[ti] += bvals[ti];
            }
            let target_bonuses: Vec<StatCapSetTargetBonus> = (0..k)
                .filter(|&ti| bvals[ti] > 0)
                .map(|ti| StatCapSetTargetBonus {
                    effect_name: targets[ti].name.clone(),
                    bonus_raw: bvals[ti],
                    bonus_formatted: format_raw(&targets[ti].fmt, bvals[ti]),
                })
                .collect();
            active_sets.push(StatCapSetActivation {
                set_name: multi_sets[si].def.name.clone(),
                is_grace: multi_sets[si].def.is_grace,
                pieces,
                effective_pieces: eff,
                bonus_raw: bvals[0],
                bonus_formatted: format_zero_or_raw(&targets[0].fmt, bvals[0]),
                tier_details: labels,
                secondary_bonus_raw: (bvals[1] > 0).then_some(bvals[1]),
                secondary_bonus_formatted: (bvals[1] > 0)
                    .then(|| format_raw(&targets[1].fmt, bvals[1])),
                target_bonuses,
            });
        }
    }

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
    let res = StatCapBuildResult {
        truncated: false,
        total_raw,
        total_formatted: format_zero_or_raw(&targets[0].fmt, total_raw),
        from_sets_raw: from_sets,
        from_sets_formatted: format_zero_or_raw(&targets[0].fmt, from_sets),
        from_gear_raw: from_gear,
        from_gear_formatted: format_zero_or_raw(&targets[0].fmt, from_gear),
        from_scroll_raw: from_scroll,
        from_scroll_formatted: format_zero_or_raw(&targets[0].fmt, from_scroll),
        from_soul_cores_raw: from_sc,
        from_soul_cores_formatted: format_zero_or_raw(&targets[0].fmt, from_sc),
        external_raw: 0,
        external_formatted: format_zero_or_raw(&targets[0].fmt, 0),
        grand_total_raw: total_raw,
        grand_total_formatted: format_zero_or_raw(&targets[0].fmt, total_raw),
        effective_total_raw: total_raw,
        effective_total_formatted: format_zero_or_raw(&targets[0].fmt, total_raw),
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
        secondary_total_raw: Some(build_vals[1]),
        secondary_total_formatted: Some(format_zero_or_raw(&targets[1].fmt, build_vals[1])),
        secondary_external_raw: None,
        secondary_external_formatted: None,
        secondary_grand_total_raw: None,
        secondary_grand_total_formatted: None,
        target_totals: Vec::new(),
    };
    (res, build_vals)
}

#[derive(Clone)]
struct MultiInvCand<'a> {
    item: &'a InventoryItem,
    uid_key: u64,
    native_set_idx: Option<usize>,
    temper_grace_to: Option<usize>,
    has_minus_one: bool,
    cur_vals: [i32; 3],
    fin_vals: [i32; 3],
    tags: [&'static str; 3],
    temper_hint: Option<String>,
    weight_tenths: u32,
    toughness: u32,
    toughness_temper_bonus: u32,
    eff_toughness: u32,
}

impl<'a> MultiInvCand<'a> {
    fn effective_set(&self) -> Option<usize> {
        self.temper_grace_to.or(self.native_set_idx)
    }
    fn action_cost(&self) -> usize {
        usize::from(self.temper_hint.is_some()) + usize::from(self.temper_grace_to.is_some())
    }
}

#[allow(clippy::too_many_arguments)]
fn solve_multi_inventory<'a>(
    snapshot: &'a SaveSnapshot,
    req: &StatCapRequest,
    allow_temper: bool,
    allow_grace_temper: bool,
    targets: &[ResolvedTarget],
    compat: &[[bool; 3]; 3],
    req_build: &[Option<i32>; 3],
    multi_sets: &[MultiRelevantSet<'_>],
    catalog: &GameCatalog,
    temper_rules: &TemperRules,
    scroll_rules: &ScrollRules,
    stamina: u32,
    weight_limit: u32,
    max_weight: u32,
    min_toughness: u32,
) -> (StatCapBuildResult, [i32; 3]) {
    let k = targets.len();
    let scales: [i32; 3] = std::array::from_fn(|i| targets.get(i).map(|t| t.scale).unwrap_or(100));
    let caps: [Option<i32>; 3] =
        std::array::from_fn(|i| targets.get(i).and_then(|t| t.cap.as_ref().map(|c| c.cap_raw)));
    let rel_idx_by_name: HashMap<&str, usize> = multi_sets
        .iter()
        .enumerate()
        .map(|(i, s)| (s.def.name.as_str(), i))
        .collect();
    let temperable_grace_indices: Vec<usize> = multi_sets
        .iter()
        .enumerate()
        .filter(|(_, s)| s.def.is_grace && !is_restricted_grace(&s.def.name))
        .map(|(i, _)| i)
        .collect();

    let pinned_uid_for_slot = |slot_idx: usize| -> Option<u32> {
        let key = STYLE_SLOTS[slot_idx].0;
        req.pinned_slots.get(key).copied().or_else(|| match key {
            "body" => req.pinned_slots.get("chest").copied(),
            "accessory_1" => req.pinned_slots.get("acc_1").copied(),
            "accessory_2" => req.pinned_slots.get("acc_2").copied(),
            _ => None,
        })
    };
    let pinned_scroll = req.pinned_scroll_key.as_deref().filter(|s| !s.is_empty());

    let mut slot_cands: [Vec<MultiInvCand<'_>>; 11] = std::array::from_fn(|_| Vec::new());

    for item in &snapshot.items {
        if item.kind == ItemKind::SoulCore {
            continue;
        }
        let item_scroll_key =
            (item.location == ItemLocation::Scrolls).then(|| scroll_stable_key(item));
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

        let mut cur_vals = [0i32; 3];
        let mut cur_tags = ["无"; 3];
        for ti in 0..k {
            let (cv, ct) = current_target_stat_on_item(item, &targets[ti].prefixes);
            cur_vals[ti] = cv;
            cur_tags[ti] = ct;
        }

        let editable_slots = item
            .effects
            .iter()
            .filter(|e| {
                (e.meta_b9 & FIXED_FLAG) == 0
                    && (e.meta_b10 & (SET_FLAG | GRACE_FLAG | STAR_FLAG)) == 0
            })
            .count();

        let mut modes: Vec<([i32; 3], [&'static str; 3], Option<String>, usize)> =
            vec![(cur_vals, cur_tags, None, 0)];

        let toughness_index = targets.iter().position(|t| t.prefixes.contains(&TOUGHNESS_PREFIX));

        if allow_temper && base_slot != SCROLL_SLOT {
            let mut gain_v = [0i32; 3];
            let mut gain_t = ["无"; 3];
            for ti in 0..k {
                if let Some((tv, tt)) =
                    best_normal_temper_for_live_item(item, &targets[ti].prefixes, temper_rules)
                {
                    if tv > cur_vals[ti] {
                        gain_v[ti] = tv;
                        gain_t[ti] = tt;
                    }
                }
            }
            let max_temper_count = editable_slots;
            for mask in 1usize..(1usize << k) {
                let bits = mask.count_ones() as usize;
                if bits > max_temper_count || !mask_is_compatible(mask, compat, k) {
                    continue;
                }
                if (0..k).any(|ti| (mask & (1 << ti)) != 0 && gain_v[ti] == 0) {
                    continue;
                }
                let mut fvals = cur_vals;
                let mut ftags = cur_tags;
                let mut parts = Vec::new();
                let mut non_tough_bits = 0usize;
                for ti in 0..k {
                    if (mask & (1 << ti)) != 0 {
                        fvals[ti] = gain_v[ti];
                        ftags[ti] = gain_t[ti];
                        if !targets[ti].prefixes.contains(&TOUGHNESS_PREFIX) {
                            non_tough_bits += 1;
                        }
                        parts.push(format!(
                            "{} {}",
                            targets[ti].name,
                            format_raw(&targets[ti].fmt, gain_v[ti])
                        ));
                    } else if cur_vals[ti] > 0 {
                        // Drop existing value if it conflicts with any newly tempered target in mask
                        let conflicts = (0..k)
                            .any(|m| (mask & (1 << m)) != 0 && !compat[ti][m]);
                        if conflicts {
                            fvals[ti] = 0;
                            ftags[ti] = "无";
                        }
                    }
                }
                let hint = Some(format!("锻造铺加工 → {}", parts.join(" + ")));
                if !modes
                    .iter()
                    .any(|m| (0..k).all(|t| m.0[t] >= fvals[t]) && m.2.is_none())
                {
                    modes.push((fvals, ftags, hint, non_tough_bits));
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
        let uid_key = if base_slot == SCROLL_SLOT {
            (1u64 << 32) | (item.slot_index as u64)
        } else {
            u64::from(item.uid)
        };

        let push_variants = |c_base: MultiInvCand<'a>, dest: &mut Vec<MultiInvCand<'a>>| {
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
                let (t_base, _) = item_toughness_values(item, 0, catalog, 0);
                for (fv, ft, hint, _) in &modes {
                    push_variants(
                        MultiInvCand {
                            item,
                            uid_key,
                            native_set_idx,
                            temper_grace_to: None,
                            has_minus_one: minus_one,
                            cur_vals,
                            fin_vals: *fv,
                            tags: *ft,
                            temper_hint: hint.clone(),
                            weight_tenths: 0,
                            toughness: t_base,
                            toughness_temper_bonus: 0,
                            eff_toughness: t_base,
                        },
                        &mut slot_cands[0],
                    );
                }
            }
            let allowed_sub = match pin1 {
                Some(p) => item.uid == p,
                None => pin0 != Some(item.uid),
            };
            if allowed_sub {
                push_variants(
                    MultiInvCand {
                        item,
                        uid_key,
                        native_set_idx,
                        temper_grace_to: None,
                        has_minus_one: minus_one,
                        cur_vals: [0; 3],
                        fin_vals: [0; 3],
                        tags: ["仅凑套装", "无", "无"],
                        temper_hint: None,
                        weight_tenths: 0,
                        toughness: 0,
                        toughness_temper_bonus: 0,
                        eff_toughness: 0,
                    },
                    &mut slot_cands[SUB_WEAPON_SLOT],
                );
            }
        } else if base_slot == ACC1_SLOT {
            let pin_a1 = pinned_uid_for_slot(ACC1_SLOT);
            let pin_a2 = pinned_uid_for_slot(ACC2_SLOT);
            let (t_base, _) = item_toughness_values(item, ACC1_SLOT, catalog, 0);
            for (fv, ft, hint, _) in &modes {
                let c = MultiInvCand {
                    item,
                    uid_key,
                    native_set_idx,
                    temper_grace_to: None,
                    has_minus_one: minus_one,
                    cur_vals,
                    fin_vals: *fv,
                    tags: *ft,
                    temper_hint: hint.clone(),
                    weight_tenths,
                    toughness: t_base,
                    toughness_temper_bonus: 0,
                    eff_toughness: t_base,
                };
                if pin_a1.map_or(pin_a2 != Some(item.uid), |p| item.uid == p) {
                    slot_cands[ACC1_SLOT].push(c.clone());
                }
                if pin_a2.map_or(pin_a1 != Some(item.uid), |p| item.uid == p) {
                    slot_cands[ACC2_SLOT].push(c);
                }
            }
        } else if base_slot == SCROLL_SLOT {
            if pinned_scroll.map_or(true, |ps| item_scroll_key.as_deref() == Some(ps)) {
                let prefixes: Vec<_> = targets.iter().map(|t| &t.prefixes).collect();
                for mode in scroll_plan::modes(scroll_rules, Some(item), &prefixes, req, allow_temper) {
                    let mut tags = cur_tags;
                    let mut parts = Vec::new();
                    for i in 0..k {
                        if mode.values[i] > cur_vals[i] {
                            tags[i] = "绘卷";
                            parts.push(format!("{} {}", targets[i].name, format_raw(&targets[i].fmt, mode.values[i])));
                        }
                    }
                    push_variants(MultiInvCand {
                        item, uid_key, native_set_idx, temper_grace_to: None, has_minus_one: minus_one,
                        cur_vals, fin_vals: mode.values, tags,
                        temper_hint: (!parts.is_empty()).then(|| format!("绘卷洗词条 → {}", parts.join(" + "))),
                        weight_tenths: 0,
                        toughness: mode.toughness,
                        toughness_temper_bonus: mode.bonus,
                        eff_toughness: mode.toughness + mode.bonus,
                    }, &mut slot_cands[SCROLL_SLOT]);
                }
            }
        } else if pinned_uid_for_slot(base_slot).map_or(true, |p| item.uid == p) {
            for (fv, ft, hint, used_slots) in &modes {
                let (t_base, t_temper) = item_toughness_values(item, base_slot, catalog, *used_slots);
                let t_base = t_base + toughness_index.map_or(0, |i| (fv[i] - cur_vals[i]).max(0) as u32);
                let t_temper = if toughness_index.is_none() && t_temper > 0 && allow_temper && req.allow_toughness_temper {
                    armor_menu_toughness(item, temper_rules, snapshot)
                } else { 0 };
                let eff_t = if allow_temper && req.allow_toughness_temper {
                    t_base + t_temper
                } else {
                    t_base
                };
                push_variants(
                    MultiInvCand {
                        item,
                        uid_key,
                        native_set_idx,
                        temper_grace_to: None,
                        has_minus_one: minus_one,
                        cur_vals,
                        fin_vals: *fv,
                        tags: *ft,
                        temper_hint: hint.clone(),
                        weight_tenths,
                        toughness: t_base,
                        toughness_temper_bonus: t_temper,
                        eff_toughness: eff_t,
                    },
                    &mut slot_cands[base_slot],
                );
            }
        }
    }

    // Prune each slot to Pareto frontier per (effective_set, has_minus_one)
    for s in 0..11 {
        let need_pair = matches!(s, 0 | SUB_WEAPON_SLOT | ACC1_SLOT | ACC2_SLOT);
        let armor_wt = (HEAD_SLOT..=FEET_SLOT).contains(&s) && max_weight < u32::MAX;
        let armor_tough = (HEAD_SLOT..=FEET_SLOT).contains(&s) && min_toughness > 0;
        let mut groups: BTreeMap<_, Vec<MultiInvCand<'_>>> = BTreeMap::new();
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
                multi_norm_sum(&b.fin_vals, &caps, &scales, k)
                    .cmp(&multi_norm_sum(&a.fin_vals, &caps, &scales, k))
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
            });
            let cap = if armor_wt && armor_tough {
                5
            } else if need_pair {
                4
            } else {
                3
            };
            let mut kept: Vec<MultiInvCand<'_>> = Vec::new();
            for c in list {
                let dom_cnt = kept
                    .iter()
                    .filter(|kp| {
                        (0..k).all(|t| kp.fin_vals[t] >= c.fin_vals[t])
                            && (!armor_wt || kp.weight_tenths <= c.weight_tenths)
                            && (!armor_tough || kp.eff_toughness >= c.eff_toughness)
                            && (kp.uid_key != c.uid_key || !need_pair)
                    })
                    .count();
                if dom_cnt == 0
                    || (need_pair && dom_cnt == 1 && kept.iter().all(|kp| kp.uid_key != c.uid_key))
                {
                    kept.push(c);
                    if kept.len() >= cap {
                        break;
                    }
                }
            }
            pruned.extend(kept);
        }
        pruned.sort_by(|a, b| {
            multi_norm_sum(&b.fin_vals, &caps, &scales, k)
                .cmp(&multi_norm_sum(&a.fin_vals, &caps, &scales, k))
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

    // Pareto Yang Seat Soul Core pairs
    #[derive(Clone)]
    struct MultiScEntry<'b> {
        item: &'b InventoryItem,
        cur_vals: [i32; 3],
        fin_vals: [i32; 3],
        tags: [&'static str; 3],
        hint: Option<String>,
        toughness: u32,
    }
    let pin_y1 = req.pinned_slots.get("yang_1").copied();
    let pin_y2 = req.pinned_slots.get("yang_2").copied();
    let mut sc_cands: Vec<MultiScEntry<'_>> = Vec::new();
    for item in &snapshot.items {
        if item.kind != ItemKind::SoulCore {
            continue;
        }
        let is_pinned = pin_y1 == Some(item.uid) || pin_y2 == Some(item.uid);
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
        let mut cur_vals = [0i32; 3];
        let mut cur_tags = ["无"; 3];
        for ti in 0..k {
            let (cv, ct) = current_target_stat_on_item(item, &targets[ti].prefixes);
            cur_vals[ti] = cv;
            cur_tags[ti] = ct;
        }
        let mut added = false;
        let (editable_sc, fixed, movable) = core_toughness_slots(item, req.attributes[6], temper_rules);
        if allow_temper {
            let mut rv = [0i32; 3];
            let mut rt = ["无"; 3];
            for ti in 0..k {
                if let Some((v, t)) =
                    best_reroll_for_live_soul_core(item, &targets[ti].prefixes, temper_rules)
                {
                    if v > cur_vals[ti] {
                        rv[ti] = v;
                        rt[ti] = t;
                    }
                }
            }
            for mask in 1usize..(1usize << k) {
                if (mask.count_ones() as usize) > editable_sc || !mask_is_compatible(mask, compat, k)
                {
                    continue;
                }
                if (0..k).any(|ti| (mask & (1 << ti)) != 0 && rv[ti] == 0) {
                    continue;
                }
                let mut fvals = cur_vals;
                let mut ftags = cur_tags;
                let mut parts = Vec::new();
                for ti in 0..k {
                    if (mask & (1 << ti)) != 0 {
                        fvals[ti] = rv[ti];
                        ftags[ti] = rt[ti];
                        parts.push(format!(
                            "{} {}",
                            targets[ti].name,
                            format_raw(&targets[ti].fmt, rv[ti])
                        ));
                    } else if cur_vals[ti] > 0
                        && (0..k).any(|m| (mask & (1 << m)) != 0 && !compat[ti][m])
                    {
                        fvals[ti] = 0;
                        ftags[ti] = "无";
                    }
                }
                let replaces = mask.count_ones() as usize == editable_sc &&
                    !(0..k).any(|t| mask & (1 << t) != 0 && targets[t].prefixes.contains(&TOUGHNESS_PREFIX));
                sc_cands.push(MultiScEntry {
                    toughness: if replaces { fixed } else { fixed + movable },
                    item,
                    cur_vals,
                    fin_vals: fvals,
                    tags: ftags,
                    hint: Some(format!("神社重洗 → {}", parts.join(" + "))),
                });
                added = true;
            }
        }
        if !added || is_pinned || req.current_core(item.uid) || (min_toughness > 0 && movable > 0) {
            sc_cands.push(MultiScEntry {
                toughness: fixed + movable,
                item,
                cur_vals,
                fin_vals: cur_vals,
                tags: cur_tags,
                hint: None,
            });
        }
    }

    let mut sc_top: Vec<MultiScEntry<'_>> = Vec::new();
    for mode in 0..=k {
        let mut sorted = sc_cands.clone();
        sorted.sort_by(|a, b| {
            if mode == k {
                multi_norm_sum(&b.fin_vals, &caps, &scales, k)
                    .cmp(&multi_norm_sum(&a.fin_vals, &caps, &scales, k))
            } else {
                b.fin_vals[mode].cmp(&a.fin_vals[mode]).then_with(|| {
                    multi_norm_sum(&b.fin_vals, &caps, &scales, k)
                        .cmp(&multi_norm_sum(&a.fin_vals, &caps, &scales, k))
                })
            }
        });
        for c in sorted.into_iter().take(5) {
            if !sc_top
                .iter()
                .any(|x| x.item.uid == c.item.uid && x.fin_vals == c.fin_vals)
            {
                sc_top.push(c);
            }
        }
    }
    for c in &sc_cands {
        if pin_y1 == Some(c.item.uid) || pin_y2 == Some(c.item.uid) || req.current_core(c.item.uid)
            || (min_toughness > 0 && c.toughness > 0
                && !sc_top.iter().any(|e| e.item.item_id == c.item.item_id && e.toughness >= c.toughness)) {
            if !sc_top
                .iter()
                .any(|x| x.item.uid == c.item.uid && x.fin_vals == c.fin_vals)
            {
                sc_top.push(c.clone());
            }
        }
    }

    #[derive(Default)]
    struct CorePair<'a> {
        seats: [Option<MultiScEntry<'a>>; 2],
        values: [i32; 3],
        actions: usize,
        changes: usize,
        toughness: u32,
    }
    impl CorePair<'_> {
        fn dominates(&self, other: &Self, k: usize) -> bool {
            self.actions <= other.actions && self.changes <= other.changes &&
                self.toughness >= other.toughness && (0..k).all(|t| self.values[t] >= other.values[t])
        }
    }
    let mut sc_pairs: Vec<CorePair<'_>> = Vec::new();
    let seats = |pin: Option<u32>| {
        let mut pool = sc_top.iter().filter(|e| pin.is_none_or(|uid| e.item.uid == uid))
            .map(Some).collect::<Vec<_>>();
        if pool.is_empty() || pin.is_none() { pool.push(None); }
        pool
    };
    let y2_pool = seats(pin_y2);
    for a in seats(pin_y1) {
        for &b in &y2_pool {
            if a.zip(b).is_some_and(|(x,y)| x.item.uid == y.item.uid || x.item.item_id == y.item.item_id) {
                continue;
            }
            let seats = [a, b];
            let pair = CorePair {
                seats: seats.map(|e| e.cloned()),
                values: std::array::from_fn(|t| seats.iter().flatten().map(|e| e.fin_vals[t]).sum()),
                actions: seats.iter().flatten().filter(|e| e.hint.is_some()).count(),
                changes: req.yang_change_cost(seats.map(|e| e.map(|c| c.item.uid))),
                toughness: seats.iter().flatten().map(|e| e.toughness).sum(),
            };
            if sc_pairs.iter().any(|p| p.dominates(&pair, k)) { continue; }
            sc_pairs.retain(|p| !pair.dominates(p, k));
            sc_pairs.push(pair);
        }
    }
    // 两枚固定魂核互斥时，留空交由固定槽校验阻止应用。
    if sc_pairs.is_empty() { sc_pairs.push(CorePair::default()); }
    sc_pairs.sort_by(|a, b| {
        multi_norm_sum(&b.values, &caps, &scales, k).cmp(&multi_norm_sum(&a.values, &caps, &scales, k))
    });
    if min_toughness == 0 { sc_pairs.truncate(4); }
    let max_sc: [i32; 3] =
        std::array::from_fn(|t| sc_pairs.iter().map(|p| p.values[t]).max().unwrap_or(0));

    let mut suffix_vals = [[0i32; 3]; 12];
    let mut suffix_wt = [0u32; 12];
    let mut suffix_tough = [0u32; 12];
    let mut any_m1_suffix = [false; 12];
    for s in (0..11).rev() {
        for t in 0..k {
            suffix_vals[s][t] =
                suffix_vals[s + 1][t] + slot_cands[s].iter().map(|c| c.fin_vals[t]).max().unwrap_or(0);
        }
        suffix_wt[s] =
            suffix_wt[s + 1] + slot_cands[s].iter().map(|c| c.weight_tenths).min().unwrap_or(0);
        suffix_tough[s] =
            suffix_tough[s + 1] + slot_cands[s].iter().map(|c| c.eff_toughness).max().unwrap_or(0);
        any_m1_suffix[s] = any_m1_suffix[s + 1] || slot_cands[s].iter().any(|c| c.has_minus_one);
    }

    struct MultiInvSolver<'a> {
        required: [bool; 11],
        toughness_sets: Vec<(&'a str, usize, u32)>,
        slot_cands: &'a [Vec<MultiInvCand<'a>>; 11],
        multi_sets: &'a [MultiRelevantSet<'a>],
        remaining_pieces: &'a [[usize; 12]],
        sc_pairs: &'a [CorePair<'a>],
        suffix_vals: [[i32; 3]; 12],
        suffix_wt: [u32; 12],
        suffix_tough: [u32; 12],
        any_m1_suffix: [bool; 12],
        max_sc: [i32; 3],
        max_weight: u32,
        min_toughness: u32,
        req_build: [Option<i32>; 3],
        caps: [Option<i32>; 3],
        scales: [i32; 3],
        k: usize,
        best_score: Option<(usize, i64, i64, bool, std::cmp::Reverse<usize>, i64)>,
        best_choice: [Option<usize>; 11],
        best_sc_idx: usize,
        best_wt: u32,
        cur_choice: [Option<usize>; 11],
        counts: Vec<usize>,
        budget: usize,
        nodes: usize,
    }

    impl<'a> MultiInvSolver<'a> {
        fn upper_set_vals(&self, slot: usize, has_m1: bool) -> [i32; 3] {
            let mut upper = [0; 3];
            // Each target may use its own optimistic allocation for pruning.
            for (t, bound) in upper.iter_mut().enumerate().take(self.k) {
                *bound = upper_set_bonus(
                    self.multi_sets.iter().map(|set| set.tiers.iter().map(move |(n, v, _)| (*n, v[t]))),
                    &self.counts, self.remaining_pieces, slot,
                    has_m1 || self.any_m1_suffix[slot],
                );
            }
            upper
        }

        fn dfs(
            &mut self,
            slot: usize,
            cur_vals: [i32; 3],
            wt: u32,
            tough: u32,
            has_m1: bool,
            actions: usize,
        ) {
            self.nodes += 1;
            if self.nodes > self.budget {
                return;
            }
            if wt + self.suffix_wt[slot] > self.max_weight {
                return;
            }
            if tough + self.suffix_tough[slot] < self.min_toughness {
                return;
            }
            let ub_set = self.upper_set_vals(slot, has_m1);
            let ub_vals: [i32; 3] = std::array::from_fn(|t| {
                cur_vals[t] + self.suffix_vals[slot][t] + ub_set[t] + self.max_sc[t]
            });
            let ub_sc =
                multi_score(&ub_vals, &self.req_build, &self.caps, &self.scales, self.k, actions);
            if let Some(best) = self.best_score {
                if inventory_score(ub_sc, false, 0) <= best {
                    return;
                }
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
                let mut set_v = [0i32; 3];
                for (si, set) in self.multi_sets.iter().enumerate() {
                    let (_, b, _) = eval_multi_set_bonus(set, self.counts[si], has_m1);
                    for t in 0..self.k {
                        set_v[t] += b[t];
                    }
                }
                for (sci, pair) in self.sc_pairs.iter().enumerate() {
                    if actual + pair.toughness + scroll_gain < self.min_toughness { continue; }
                    let tot: [i32; 3] =
                        std::array::from_fn(|t| cur_vals[t] + set_v[t] + pair.values[t]);
                    let sc = multi_score(
                        &tot,
                        &self.req_build,
                        &self.caps,
                        &self.scales,
                        self.k,
                        actions + pair.actions,
                    );
                    let sc = inventory_score(sc, actual + pair.toughness < self.min_toughness, pair.changes);
                    if self.best_score.is_none_or(|b| sc > b) {
                        self.best_score = Some(sc);
                        self.best_choice = self.cur_choice;
                        self.best_sc_idx = sci;
                        self.best_wt = wt;
                    }
                }
                return;
            }

            let cands = &self.slot_cands[slot];
            if cands.is_empty() {
                if self.required[slot] { return; }
                self.cur_choice[slot] = None;
                self.dfs(slot + 1, cur_vals, wt, tough, has_m1, actions);
                return;
            }

            for (ci, c) in cands.iter().enumerate() {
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
                let next_w = wt + c.weight_tenths;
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
                let next_v: [i32; 3] = std::array::from_fn(|t| cur_vals[t] + c.fin_vals[t]);
                self.cur_choice[slot] = Some(ci);
                self.dfs(
                    slot + 1,
                    next_v,
                    next_w,
                    next_t,
                    has_m1 || c.has_minus_one,
                    actions + c.action_cost(),
                );
                if let Some(si) = eff_set {
                    self.counts[si] -= 1;
                }
            }

            if self.best_score.is_none() && !self.required[slot] && tough + self.suffix_tough[slot + 1] >= self.min_toughness {
                self.cur_choice[slot] = None;
                self.dfs(slot + 1, cur_vals, wt, tough, has_m1, actions);
            }
        }
    }

    let required = std::array::from_fn(|s| if s == SCROLL_SLOT {
        pinned_scroll.is_some() || req.toughness == "AA" || req.agility == "AA"
    } else { pinned_uid_for_slot(s).is_some() || (s == 0 && requires_main(req)) });
    let toughness_sets: Vec<_> = catalog.sets.iter().flat_map(|set| set.bonuses.iter()
        .filter(|b| b.prefix == TOUGHNESS_PREFIX)
        .map(|b| (set.name.as_str(), b.pieces as usize, b.raw_value))).collect();
    let extra = sc_pairs.iter().map(|p| p.toughness).max().unwrap_or(0)
        + toughness_sets.iter().map(|t| t.2).sum::<u32>();
    for bound in &mut suffix_tough { *bound += extra; }
    let remaining_pieces = remaining_set_pieces(multi_sets.len(), &slot_cands, MultiInvCand::effective_set);
    let mut solver = MultiInvSolver {
        required,
        toughness_sets,
        slot_cands: &slot_cands,
        multi_sets,
        remaining_pieces: &remaining_pieces,
        sc_pairs: &sc_pairs,
        suffix_vals,
        suffix_wt,
        suffix_tough,
        any_m1_suffix,
        max_sc,
        max_weight,
        min_toughness: min_toughness.saturating_sub(req.clan_toughness.min(99)),
        req_build: *req_build,
        caps,
        scales,
        k,
        best_score: None,
        best_choice: [None; 11],
        best_sc_idx: 0,
        best_wt: 0,
        cur_choice: [None; 11],
        counts: vec![0; multi_sets.len()],
        budget: req.search_budget.clamp(120_000, 960_000),
        nodes: 0,
    };
    solver.dfs(0, [0; 3], 0, 0, false, 0);
    let truncated = solver.nodes > solver.budget;
    if solver.best_score.is_none() && min_toughness > 0 {
        solver.min_toughness = 0;
        solver.nodes = 0;
        solver.dfs(0, [0; 3], 0, 0, false, 0);
    }

    let mut set_counts: HashMap<usize, usize> = HashMap::new();
    let mut chosen_set_names: Vec<Option<String>> = Vec::with_capacity(11);
    let mut has_minus_one = false;
    let mut from_gear = 0i32;
    let mut from_scroll = 0i32;
    let mut build_vals = [0i32; 3];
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
                target_gain += targets.iter().position(|t| t.prefixes.contains(&TOUGHNESS_PREFIX)).map_or(0, |i| (c.fin_vals[i] - c.cur_vals[i]).max(0) as u32);
            }
            slot_temper_bonuses[s] = c.toughness_temper_bonus;
            if s != SUB_WEAPON_SLOT && item_has_ultimate_stamina(c.item) {
                has_ult_stamina = true;
            }
            let grace_from = c.temper_grace_to.and_then(|_| c.item.grace_name.clone());
            let grace_to = c.temper_grace_to.map(|gi| multi_sets[gi].def.name.clone());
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
                from_scroll += c.fin_vals[0];
            } else {
                from_gear += c.fin_vals[0];
            }
            for ti in 0..k {
                build_vals[ti] += c.fin_vals[ti];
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
            let target_contributions: Vec<StatCapSlotTargetValue> = (0..k)
                .filter(|&ti| c.fin_vals[ti] > 0)
                .map(|ti| StatCapSlotTargetValue {
                    effect_name: targets[ti].name.clone(),
                    current_raw: c.cur_vals[ti],
                    current_formatted: format_zero_or_raw(&targets[ti].fmt, c.cur_vals[ti]),
                    final_raw: c.fin_vals[ti],
                    final_formatted: format_zero_or_raw(&targets[ti].fmt, c.fin_vals[ti]),
                    source_tag: c.tags[ti].to_string(),
                })
                .collect();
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
                current_raw: c.cur_vals[0],
                current_formatted: format_zero_or_raw(&targets[0].fmt, c.cur_vals[0]),
                final_raw: c.fin_vals[0],
                final_formatted: format_zero_or_raw(&targets[0].fmt, c.fin_vals[0]),
                source_tag: c.tags[0].to_string(),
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
                secondary_final_raw: Some(c.fin_vals[1]),
                secondary_final_formatted: Some(format_zero_or_raw(&targets[1].fmt, c.fin_vals[1])),
                secondary_source_tag: (c.fin_vals[1] > 0).then(|| c.tags[1].to_string()),
                target_contributions,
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
                current_formatted: format_zero_or_raw(&targets[0].fmt, 0),
                final_raw: 0,
                final_formatted: format_zero_or_raw(&targets[0].fmt, 0),
                source_tag: "无".to_string(),
                action_hint: None,
                grace_from: None,
                grace_to: None,
                can_open_planner: None,
                scroll_stable_key: None,
                is_pinned: false,
                secondary_final_raw: Some(0),
                secondary_final_formatted: Some(format_zero_or_raw(&targets[1].fmt, 0)),
                secondary_source_tag: None,
                target_contributions: Vec::new(),
            });
        }
    }

    let mut from_sc = 0i32;
    let mut sc_tough = 0u32;
    let best_sc_pair = &sc_pairs[solver.best_sc_idx];
    for (idx, (entry_opt, (key, label))) in [
        (&best_sc_pair.seats[0], ("yang_1", "阳之座 1")),
        (&best_sc_pair.seats[1], ("yang_2", "阳之座 2")),
    ]
    .into_iter()
    .enumerate()
    {
        if let Some(sc) = entry_opt {
            from_sc += sc.fin_vals[0];
            sc_tough += sc.toughness;
            if item_has_ultimate_stamina(sc.item) {
                has_ult_stamina = true;
            }
            for ti in 0..k {
                build_vals[ti] += sc.fin_vals[ti];
            }
            if sc.hint.is_some() {
                action_count += 1;
            }
            let pinned_sc = if idx == 0 { pin_y1 } else { pin_y2 } == Some(sc.item.uid);
            let target_contributions: Vec<StatCapSlotTargetValue> = (0..k)
                .filter(|&ti| sc.fin_vals[ti] > 0)
                .map(|ti| StatCapSlotTargetValue {
                    effect_name: targets[ti].name.clone(),
                    current_raw: sc.cur_vals[ti],
                    current_formatted: format_zero_or_raw(&targets[ti].fmt, sc.cur_vals[ti]),
                    final_raw: sc.fin_vals[ti],
                    final_formatted: format_zero_or_raw(&targets[ti].fmt, sc.fin_vals[ti]),
                    source_tag: sc.tags[ti].to_string(),
                })
                .collect();
            slots_out.push(StatCapSlotContribution {
                slot_key: key.to_string(),
                slot_label: label.to_string(),
                item_uid: Some(sc.item.uid),
                item_id: Some(sc.item.item_id),
                item_name: sc.item.name.clone(),
                item_rarity: Some(sc.item.rarity),
                item_level: Some(sc.item.level),
                item_plus: None,
                set_name: None,
                current_raw: sc.cur_vals[0],
                current_formatted: format_zero_or_raw(&targets[0].fmt, sc.cur_vals[0]),
                final_raw: sc.fin_vals[0],
                final_formatted: format_zero_or_raw(&targets[0].fmt, sc.fin_vals[0]),
                source_tag: sc.tags[0].to_string(),
                action_hint: sc.hint.clone(),
                grace_from: None,
                grace_to: None,
                can_open_planner: Some("soul_core".to_string()),
                scroll_stable_key: None,
                is_pinned: pinned_sc,
                secondary_final_raw: Some(sc.fin_vals[1]),
                secondary_final_formatted: Some(format_zero_or_raw(&targets[1].fmt, sc.fin_vals[1])),
                secondary_source_tag: (sc.fin_vals[1] > 0).then(|| sc.tags[1].to_string()),
                target_contributions,
            });
        } else {
            slots_out.push(StatCapSlotContribution {
                slot_key: key.to_string(),
                slot_label: label.to_string(),
                item_uid: None,
                item_id: None,
                item_name: "（空缺）".to_string(),
                item_rarity: None,
                item_level: None,
                item_plus: None,
                set_name: None,
                current_raw: 0,
                current_formatted: format_zero_or_raw(&targets[0].fmt, 0),
                final_raw: 0,
                final_formatted: format_zero_or_raw(&targets[0].fmt, 0),
                source_tag: "无".to_string(),
                action_hint: None,
                grace_from: None,
                grace_to: None,
                can_open_planner: None,
                scroll_stable_key: None,
                is_pinned: false,
                secondary_final_raw: Some(0),
                secondary_final_formatted: Some(format_zero_or_raw(&targets[1].fmt, 0)),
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
        let (eff, bvals, labels) = eval_multi_set_bonus(&multi_sets[si], pieces, has_minus_one);
        if (0..k).any(|ti| bvals[ti] > 0) {
            from_sets += bvals[0];
            for ti in 0..k {
                build_vals[ti] += bvals[ti];
            }
            let target_bonuses: Vec<StatCapSetTargetBonus> = (0..k)
                .filter(|&ti| bvals[ti] > 0)
                .map(|ti| StatCapSetTargetBonus {
                    effect_name: targets[ti].name.clone(),
                    bonus_raw: bvals[ti],
                    bonus_formatted: format_raw(&targets[ti].fmt, bvals[ti]),
                })
                .collect();
            active_sets.push(StatCapSetActivation {
                set_name: multi_sets[si].def.name.clone(),
                is_grace: multi_sets[si].def.is_grace,
                pieces,
                effective_pieces: eff,
                bonus_raw: bvals[0],
                bonus_formatted: format_zero_or_raw(&targets[0].fmt, bvals[0]),
                tier_details: labels,
                secondary_bonus_raw: (bvals[1] > 0).then_some(bvals[1]),
                secondary_bonus_formatted: (bvals[1] > 0)
                    .then(|| format_raw(&targets[1].fmt, bvals[1])),
                target_bonuses,
            });
        }
    }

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
    let res = StatCapBuildResult {
        truncated: truncated || solver.nodes > solver.budget,
        total_raw,
        total_formatted: format_zero_or_raw(&targets[0].fmt, total_raw),
        from_sets_raw: from_sets,
        from_sets_formatted: format_zero_or_raw(&targets[0].fmt, from_sets),
        from_gear_raw: from_gear,
        from_gear_formatted: format_zero_or_raw(&targets[0].fmt, from_gear),
        from_scroll_raw: from_scroll,
        from_scroll_formatted: format_zero_or_raw(&targets[0].fmt, from_scroll),
        from_soul_cores_raw: from_sc,
        from_soul_cores_formatted: format_zero_or_raw(&targets[0].fmt, from_sc),
        external_raw: 0,
        external_formatted: format_zero_or_raw(&targets[0].fmt, 0),
        grand_total_raw: total_raw,
        grand_total_formatted: format_zero_or_raw(&targets[0].fmt, total_raw),
        effective_total_raw: total_raw,
        effective_total_formatted: format_zero_or_raw(&targets[0].fmt, total_raw),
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
        secondary_total_raw: Some(build_vals[1]),
        secondary_total_formatted: Some(format_zero_or_raw(&targets[1].fmt, build_vals[1])),
        secondary_external_raw: None,
        secondary_external_formatted: None,
        secondary_grand_total_raw: None,
        secondary_grand_total_formatted: None,
        target_totals: Vec::new(),
    };
    (res, build_vals)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn solve_multi_stat_cap(
    req: &StatCapRequest,
    specs: &[StatCapTargetSpec],
    snapshot: Option<&SaveSnapshot>,
    catalog: &GameCatalog,
    temper_rules: &TemperRules,
    scroll_rules: &ScrollRules,
    stamina: u32,
    weight_limit: u32,
    max_weight: u32,
    min_toughness: u32,
) -> Result<StatCapResponse, String> {
    let ext = external_catalog();
    let mut targets = Vec::with_capacity(specs.len());
    for sp in specs {
        let (prefixes, fmt) = resolve_target_spec(&sp.effect_name, catalog)?;
        let cap = find_stat_cap(&prefixes, &fmt, ext);
        let scale = estimate_target_scale(&prefixes, catalog, temper_rules, scroll_rules);
        targets.push(ResolvedTarget {
            name: sp.effect_name.clone(),
            fmt,
            prefixes,
            cap,
            threshold_total: sp.min_threshold_raw.filter(|&v| v > 0),
            scale,
        });
    }
    let k = targets.len();
    let mut compat = [[false; 3]; 3];
    for a in 0..k {
        compat[a][a] = true;
        for b in (a + 1)..k {
            let ok = prefixes_compatible(&targets[a].prefixes, &targets[b].prefixes, temper_rules);
            compat[a][b] = ok;
            compat[b][a] = ok;
        }
    }

    let (external, ext_vals) = evaluate_multi_external_bonuses(&targets, req.style, ext, snapshot);
    let req_build: [Option<i32>; 3] = std::array::from_fn(|i| {
        targets
            .get(i)
            .and_then(|t| t.threshold_total)
            .map(|th| (th - ext_vals[i]).max(0))
    });
    let multi_sets = collect_multi_relevant_sets(catalog, &targets);

    let (mut theoretical, th_vals) = solve_multi_theoretical(
        req,
        &targets,
        &compat,
        &req_build,
        &multi_sets,
        catalog,
        temper_rules,
        scroll_rules,
        stamina,
        weight_limit,
        max_weight,
        min_toughness,
    );
    finalize_multi_build(&mut theoretical, &th_vals, &ext_vals, &targets);

    let (inventory_potential, inventory_as_is, gaps) = if let Some(snap) = snapshot {
        let (mut pot, pot_vals) = solve_multi_inventory(
            snap,
            req,
            req.allow_temper,
            req.allow_grace_temper,
            &targets,
            &compat,
            &req_build,
            &multi_sets,
            catalog,
            temper_rules,
            scroll_rules,
            stamina,
            weight_limit,
            max_weight,
            min_toughness,
        );
        finalize_multi_build(&mut pot, &pot_vals, &ext_vals, &targets);
        let as_is = if req.allow_temper || req.allow_grace_temper {
            let (mut raw_a, a_vals) = solve_multi_inventory(
                snap,
                req,
                false,
                false,
                &targets,
                &compat,
                &req_build,
                &multi_sets,
                catalog,
                temper_rules,
                scroll_rules,
                stamina,
                weight_limit,
                max_weight,
                min_toughness,
            );
            finalize_multi_build(&mut raw_a, &a_vals, &ext_vals, &targets);
            let scales = std::array::from_fn(|i| targets.get(i).map_or(100, |t| t.scale));
            let caps = std::array::from_fn(|i| targets.get(i)?.cap.as_ref().map(|c| c.cap_raw));
            let score = |vals: &[i32; 3], actions| multi_score(vals, &req_build, &caps, &scales, k, actions);
            let better = inventory_score(score(&a_vals, raw_a.action_count), false, req.build_yang_change_cost(&raw_a))
                > inventory_score(score(&pot_vals, pot.action_count), pot.scroll_toughness_target.is_some(), req.build_yang_change_cost(&pot));
            if include_as_is(req, &mut pot, &raw_a, better) {
                let prefixes: Vec<_> = targets.iter().map(|t| &t.prefixes).collect();
                restore_toughness_cap(&mut pot, req, snap, temper_rules, scroll_rules, &prefixes, stamina);
            }
            raw_a
        } else {
            pot.clone()
        };
        let g = build_gaps(&theoretical, &pot, &targets[0].fmt);
        (Some(pot), Some(as_is), g)
    } else {
        (None, None, Vec::new())
    };

    let ref_build = inventory_potential.as_ref().unwrap_or(&theoretical);
    let mut combat_buffs = Vec::new();
    let mut seen_buffs = HashSet::new();
    for t in &targets {
        for mut b in collect_combat_buffs(&t.name, &t.fmt, req.style, ref_build, snapshot, catalog, ext)
        {
            if seen_buffs.insert(b.id.clone()) {
                b.condition_note = format!("【{}】{}", t.name, b.condition_note);
                combat_buffs.push(b);
            }
        }
    }

    let mut all_prefixes: Vec<u16> = targets
        .iter()
        .flat_map(|t| t.prefixes.iter().copied())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    all_prefixes.sort_unstable();

    let resp_targets: Vec<StatCapResponseTarget> = targets
        .iter()
        .map(|t| {
            let mut ps: Vec<u16> = t.prefixes.iter().copied().collect();
            ps.sort_unstable();
            StatCapResponseTarget {
                effect_name: t.name.clone(),
                fmt: t.fmt.clone(),
                target_prefixes: ps,
                stat_cap: t.cap.clone(),
                threshold_raw: t.threshold_total,
                threshold_formatted: t.threshold_total.map(|v| format_zero_or_raw(&t.fmt, v)),
            }
        })
        .collect();

    Ok(StatCapResponse {
        game_build: temper_rules.game_build.clone(),
        effect_name: targets[0].name.clone(),
        fmt: targets[0].fmt.clone(),
        target_prefixes: all_prefixes,
        targets: resp_targets,
        stat_cap: targets[0].cap.clone(),
        external,
        combat_buffs,
        secondary_effect_name: targets.get(1).map(|t| t.name.clone()),
        secondary_fmt: targets.get(1).map(|t| t.fmt.clone()),
        primary_threshold_raw: targets[0].threshold_total,
        primary_threshold_formatted: targets[0]
            .threshold_total
            .map(|v| format_zero_or_raw(&targets[0].fmt, v)),
        theoretical,
        inventory_potential,
        inventory_as_is,
        gaps,
        note: "多目标极限配装：按各属性理论上限归一化后综合择优，自动处理词条冲突池与共存加工；可选设置单属性保底门槛，实战 Buff 独立试算不混入常驻面板。".to_string(),
    })
}
