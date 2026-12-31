//! 极限配装只估算普通槽的可洗范围，不展开观星路线。
use super::*;
use crate::scroll_sim::SPECIAL_POOL_TAIL_BIT;

const CALAMITY: u16 = 0xD523;

#[derive(Clone, Default)]
pub(super) struct ScrollMode {
    pub values: [i32; 3],
    pub toughness: u32,
    pub bonus: u32,
}

fn identity(item: Option<&InventoryItem>) -> (u16, u8, u16) {
    item.map_or((CALAMITY, THEORETICAL_RARITY, THEORETICAL_LEVEL), |it| {
        (it.item_id, it.rarity, it.level)
    })
}

// 只在已选方案上查实际可洗档位，避免把最低值、离散值或已有词条的差额当成目标。
pub(super) fn toughness_roll(
    rules: &ScrollRules,
    item: Option<&InventoryItem>,
    needed: u32,
) -> Option<u32> {
    let (id, grade, level) = identity(item);
    rules
        .eligible_effects_for_scroll(id, grade, false)
        .ok()?
        .filter(|e| e.group_key == TOUGHNESS_PREFIX)
        .flat_map(|e| rules.possible_values(e, grade, level))
        .filter(|&value| value >= needed as i32)
        .min()
        .map(|value| value as u32)
}

pub(super) fn modes(
    rules: &ScrollRules,
    item: Option<&InventoryItem>,
    targets: &[&HashSet<u16>],
    req: &StatCapRequest,
    allow_temper: bool,
) -> Vec<ScrollMode> {
    let mut base = ScrollMode::default();
    let mut protected = Vec::new();
    let (id, grade, level) = identity(item);
    let mut free = 0;
    let mut replaceable = [false; 3];
    let mut can_upgrade = false;
    if let Some(it) = item {
        base.toughness = item_affix_toughness(it);
        for (i, prefixes) in targets.iter().enumerate() {
            base.values[i] = current_target_stat_on_item(it, prefixes).0;
        }
        if !allow_temper || it.scroll_unlocked != Some(true) || it.scroll_seed.is_none() {
            return vec![base];
        }
        for e in &it.effects {
            let editable = !e.is_fixed
                && !e.is_grace
                && !e.is_set_bonus
                && e.effect_id != 1
                && e.tail_1 & SPECIAL_POOL_TAIL_BIT == 0
                && !e.name.contains("指引")
                && !matches!(e.prefix, ULTIMATE_STAMINA_PREFIX | 46078);
            if !editable {
                protected.push(e.prefix);
            } else if e.prefix == TOUGHNESS_PREFIX {
                can_upgrade = true;
            } else if let Some(i) = targets.iter().position(|ps| ps.contains(&e.prefix)) {
                replaceable[i] = true;
            } else {
                free += 1;
            }
        }
    } else {
        // 战界上限扣除固定、指引、恩宠各一槽。AA 档另留刚之深奥。
        free = rules.max_slots_with_painting(grade).saturating_sub(3);
        if req.agility == "AA" || req.toughness == "AA" {
            free = free.saturating_sub(1);
            protected.push(ULTIMATE_STAMINA_PREFIX);
        }
    }

    let Ok(pool) = rules.eligible_effects_for_scroll(id, grade, false) else {
        return vec![base];
    };
    let mut maxima = [(0, 0); 3];
    let mut max_tough = 0;
    for effect in pool {
        let prefix = effect.group_key;
        let target = targets.iter().position(|ps| ps.contains(&prefix));
        if target.is_none() && prefix != TOUGHNESS_PREFIX {
            continue;
        }
        if protected.iter().any(|&p| rules.groups_conflict(p, prefix)) {
            continue;
        }
        let hi = rules.value_range(effect, grade, level).1;
        if prefix == TOUGHNESS_PREFIX {
            max_tough = max_tough.max(hi.max(0) as u32);
        }
        if let Some(i) = target {
            if hi > maxima[i].0 {
                maxima[i] = (hi, prefix);
            }
        }
    }
    let tough_target = targets.iter().position(|ps| ps.contains(&TOUGHNESS_PREFIX));
    let mut modes = Vec::new();
    for mask in 0..1usize << targets.len() {
        let mut mode = base.clone();
        let mut occupied = Vec::new();
        let mut used = 0;
        let mut valid = true;
        for (i, target) in targets.iter().enumerate() {
            if Some(i) == tough_target {
                if mask & (1 << i) != 0 {
                    valid = false;
                }
                continue;
            }
            if mask & (1 << i) != 0 {
                let (value, prefix) = maxima[i];
                if value <= base.values[i] {
                    valid = false;
                    break;
                }
                used += usize::from(!replaceable[i]);
                mode.values[i] = value;
                occupied.push(prefix);
            } else if base.values[i] > 0 {
                if let Some(e) =
                    item.and_then(|it| it.effects.iter().find(|e| target.contains(&e.prefix)))
                {
                    occupied.push(e.prefix);
                }
            }
        }
        if !valid
            || used > free + usize::from(can_upgrade)
            || occupied
                .iter()
                .enumerate()
                .any(|(i, &p)| occupied[..i].iter().any(|&q| rules.groups_conflict(p, q)))
        {
            continue;
        }
        let conflicts = occupied
            .iter()
            .any(|&p| rules.groups_conflict(p, TOUGHNESS_PREFIX));
        if used > free || (base.toughness > 0 && conflicts) {
            // 最后一个普通槽改洗目标属性后，原坚忍度不再生效。
            if !can_upgrade {
                continue;
            }
            mode.toughness = 0;
            if let Some(i) = tough_target {
                mode.values[i] = 0;
            }
        } else if (used < free || can_upgrade) && !conflicts {
            if let Some(i) = tough_target {
                mode.values[i] = mode.values[i].max(max_tough as i32);
                mode.toughness = mode.toughness.max(max_tough);
            } else if req.allow_toughness_temper {
                mode.bonus = max_tough.saturating_sub(base.toughness);
            }
        }
        modes.push(mode);
    }
    if modes.is_empty() {
        modes.push(base);
    }
    modes
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::EmbeddedBuild;

    #[test]
    fn scroll_toughness_shares_slots_and_only_adds_the_difference() {
        let cat = GameCatalog::load_embedded(EmbeddedBuild::V3110).unwrap();
        let temper = TemperRules::load_embedded(EmbeddedBuild::V3110).unwrap();
        let rules = ScrollRules::load_embedded(EmbeddedBuild::V3110).unwrap();
        let enc = crate::fixtures::build_synthetic_encrypted_save();
        let mut snap = crate::parser::parse_user_save(&enc, "syn", &cat).unwrap();
        let mut req: StatCapRequest = serde_json::from_str(
            r#"{
            "style":"samurai","effect_name":"承受的伤害降低（攻击动作期间）","toughness":"B"
        }"#,
        )
        .unwrap();
        req.attributes = [50; 7];
        let mut armor = snap.items[1].clone();
        armor.item_id = 0x4A07;
        armor.kind = ItemKind::Armor;
        armor.base_toughness = Some(112);
        armor.effects.clear();
        armor.grace_name = None;
        let mut scroll = snap
            .items
            .iter()
            .find(|it| it.item_id == 0xE604)
            .unwrap()
            .clone();
        scroll.level = 180;
        scroll.rarity = 4;
        scroll.effects[1].tail_1 = 0;
        scroll.effects[1].is_fixed = false;
        let bonus = |it: &InventoryItem, req: &StatCapRequest| {
            modes(&rules, Some(it), &[], req, true)[0].bonus
        };
        assert_eq!(bonus(&scroll, &req), 15);
        scroll.item_id = CALAMITY;
        scroll.level = 185;
        assert_eq!(bonus(&scroll, &req), 20);
        assert_eq!(modes(&rules, None, &[], &req, true)[0].bonus, 20);
        scroll.effects[1].tail_1 = SPECIAL_POOL_TAIL_BIT;
        assert_eq!(bonus(&scroll, &req), 0);
        scroll.effects[1].tail_1 = 0;
        scroll.effects[1].prefix = ULTIMATE_STAMINA_PREFIX;
        assert_eq!(bonus(&scroll, &req), 0);
        scroll.effects[1].prefix = 0;
        req.allow_toughness_temper = false;
        assert_eq!(bonus(&scroll, &req), 0);
        req.allow_toughness_temper = true;
        req.pinned_scroll_key = Some(scroll_stable_key(&scroll));
        let mut core = snap
            .items
            .iter()
            .find(|it| it.kind == ItemKind::SoulCore)
            .unwrap()
            .clone();
        core.effects[0].prefix = TOUGHNESS_PREFIX;
        core.effects[0].raw_value = 15;
        core.effects[0].required_magic = Some(19);
        core.effects[0].is_fixed = true;
        req.current_yang = Some([None, None]);
        for secondary in [None, Some("装备品掉落率".to_string())] {
            req.secondary_effect_name = secondary;
            let solve = |snap: &SaveSnapshot| {
                solve_stat_cap_build(&req, Some(snap), &cat, &temper, &rules).unwrap()
            };
            snap.items = vec![armor.clone(), scroll.clone()];
            let res = solve(&snap);
            assert_eq!(res.theoretical.scroll_toughness_max, Some(20));
            let mut build = res.inventory_potential.unwrap();
            assert_eq!(build.toughness, Some(112));
            assert_eq!(build.toughness_planned, Some(130));
            assert_eq!(build.toughness_potential, Some(132));
            assert_eq!(build.scroll_toughness_target, Some(18));
            assert_eq!(build.toughness_met, Some(true));
            assert!(build.slots[SCROLL_SLOT]
                .target_contributions
                .iter()
                .all(|t| t.final_raw == 0));
            let ready = res.inventory_as_is.unwrap();
            assert_eq!(ready.toughness_met, Some(false));
            assert_eq!(ready.scroll_toughness_max, None);

            // 穷举防具和绘卷能达到的档位，验证优先防具、再取足够的最低洗卷值。
            let mut bonuses = [0; 11];
            bonuses[HEAD_SLOT] = 8;
            bonuses[SCROLL_SLOT] = 20;
            let rolls: Vec<_> = rules
                .eligible_effects_for_scroll(scroll.item_id, scroll.rarity, false)
                .unwrap()
                .filter(|e| e.group_key == TOUGHNESS_PREFIX)
                .flat_map(|e| rules.possible_values(e, scroll.rarity, scroll.level))
                .collect();
            for gap in 0..=29 {
                let expected = [0, 8]
                    .into_iter()
                    .flat_map(|a| {
                        std::iter::once(0)
                            .chain(rolls.iter().copied())
                            .map(move |r| (a, r as u32))
                    })
                    .filter(|(a, r)| a + r >= gap)
                    .min_by_key(|&(a, r)| (r > 0, r, if r == 0 { a } else { 8 - a }));
                let plan = plan_toughness(
                    &mut build.slots,
                    &bonuses,
                    130 - gap,
                    130,
                    &rules,
                    Some(&scroll),
                );
                assert_eq!(
                    plan.scroll_target,
                    expected.map(|(_, r)| r).filter(|&r| r > 0)
                );
                assert_eq!(
                    plan.planned,
                    expected.filter(|_| gap > 0).map(|(a, r)| 130 - gap + a + r)
                );
            }
            let affix = &mut snap.items[1].effects[1];
            affix.prefix = TOUGHNESS_PREFIX;
            affix.raw_value = 13;
            let upgraded = solve(&snap).inventory_potential.unwrap();
            assert_eq!(upgraded.toughness, Some(125));
            assert_eq!(upgraded.toughness_planned, Some(130));
            assert_eq!(upgraded.toughness_potential, Some(132));
            assert_eq!(upgraded.scroll_toughness_target, Some(18));
            snap.items[1].effects[1].is_fixed = true;
            assert_eq!(bonus(&snap.items[1], &req), 0);
            snap.items[1] = scroll.clone();
            snap.items[0].base_toughness = Some(115);
            snap.items.push(core.clone());
            let swapped = solve(&snap).inventory_potential.unwrap();
            assert_eq!(swapped.toughness_met, Some(true));
            assert_eq!(swapped.scroll_toughness_target, None);
            assert_eq!(req.build_yang_change_cost(&swapped), 1);
        }

        // 单槽 +13 可被其他目标覆盖，但丢掉的 13 点不能再计入档位。
        scroll.effects[1].prefix = TOUGHNESS_PREFIX;
        scroll.effects[1].raw_value = 13;
        armor.base_toughness = Some(130);
        snap.items = vec![armor, scroll];
        req.secondary_effect_name = None;
        req.effect_name = "装备品掉落率".into();
        let solve = |req: &StatCapRequest| {
            solve_stat_cap_build(req, Some(&snap), &cat, &temper, &rules)
                .unwrap()
                .inventory_potential
                .unwrap()
        };
        let replaced = solve(&req);
        assert!(replaced.replaces_scroll_toughness);
        assert_eq!(replaced.toughness, Some(143));
        assert_eq!(replaced.toughness_planned, Some(130));
        assert_eq!(replaced.toughness_potential, Some(130));
        req.effect_name = "坚忍度".into();
        let explicit = solve(&req);
        assert_eq!(explicit.toughness, Some(143));
        assert_eq!(explicit.toughness_planned, Some(150));
        assert_eq!(explicit.toughness_potential, Some(150));
        assert_eq!(explicit.action_count, 1);
    }
}
