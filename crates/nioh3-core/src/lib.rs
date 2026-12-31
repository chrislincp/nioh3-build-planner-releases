//! Nioh 3 save parsing, LFMB catalog, backups and staged changes.

pub const LATEST_RULES_BUILD: &str = "PC 简中 v3.1.1.0 (Steam Build 27649325)";

/// A data baseline does not imply permission to edit saves.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EmbeddedBuild {
    V3020,
    V3110,
}

impl EmbeddedBuild {
    pub const LATEST: Self = Self::V3110;

    pub fn for_steam_id(id: &str) -> Option<Self> {
        match id {
            "27435997" => Some(Self::V3020),
            "27649325" => Some(Self::V3110),
            _ => None,
        }
    }
}

pub mod backup;
pub mod checksum;
pub mod crypto;
#[cfg(any(test, feature = "test-fixtures"))]
pub mod fixtures;
pub mod equipment_planner;
pub mod ledger;
pub mod lfmb;
pub mod native_sets;
pub mod parser;
pub mod patch;
pub mod scroll_sim;
pub mod scroll_solver;
pub mod soul_core_planner;
pub mod stat_cap_planner;
pub mod temper_rules;

#[cfg(test)]
mod tests {
    use crate::fixtures::{build_synthetic_encrypted_save, synthetic_catalog};
    use crate::parser::parse_user_save;

    #[test]
    fn parse_synthetic_save_and_verify_inventory() {
        let cat = synthetic_catalog();
        let enc = build_synthetic_encrypted_save();
        let snap = parse_user_save(&enc, "synthetic", &cat).expect("parse synthetic");

        assert!(snap.checksum_valid);
        assert!(snap.capabilities.lock_bit_verified_live);
        assert!(snap.capabilities.write_lock_enabled);
        assert!(!snap.capabilities.read_only);
        assert!(snap.stats.unique_uid_verified);
        assert!(snap.stats.unique_inv_index_verified);
        assert_eq!(snap.stats.backpack_equipment, 4);
        assert_eq!(snap.stats.backpack_soul_cores, 3);
        assert_eq!(snap.stats.storehouse_equipment, 3);
        assert_eq!(snap.stats.scrolls, 2);
        assert_eq!(snap.stats.equipped_count, 1);
        assert_eq!(snap.stats.native_sets_count, 1);
        assert_eq!(snap.native_sets[0].name, "稻荷测试套");
        assert_eq!(snap.native_sets[0].missing_count, 1);

        // Verify scroll unlock state, remaining attempts, and clear counter
        let scrolls: Vec<_> = snap
            .items
            .iter()
            .filter(|i| matches!(i.location, crate::parser::ItemLocation::Scrolls))
            .collect();
        assert_eq!(scrolls.len(), 2);
        assert_eq!(scrolls[0].scroll_unlocked, Some(true));
        assert_eq!(scrolls[0].scroll_remaining_attempts, Some(3));
        assert_eq!(scrolls[0].scroll_clear_count, Some(12));
        assert_eq!(scrolls[1].scroll_unlocked, Some(false));
        assert_eq!(scrolls[1].scroll_remaining_attempts, Some(6));
        assert_eq!(scrolls[1].scroll_clear_count, Some(0));
        assert!(snap
            .items
            .iter()
            .filter(|i| !matches!(i.location, crate::parser::ItemLocation::Scrolls))
            .all(|i| i.scroll_unlocked.is_none() && i.scroll_remaining_attempts.is_none()));

        assert_eq!(snap.items.iter().filter(|i| i.has_unknown_fields).count(), 1);
        let referenced: Vec<_> = snap.items.iter()
            .filter(|i| i.referenced_by_sets.contains(&snap.native_sets[0].name))
            .collect();
        assert_eq!(referenced.len(), 2);
        assert!(referenced.iter().any(|i| matches!(i.kind, crate::lfmb::ItemKind::SoulCore)));
    }

    #[test]
    fn v3110_rule_delta_and_scroll_life_range() {
        use crate::{lfmb::GameCatalog, scroll_sim::ScrollRules, temper_rules::TemperRules, EmbeddedBuild};
        let mut old = TemperRules::load_embedded(EmbeddedBuild::V3020).unwrap();
        let new = TemperRules::load_embedded_default().unwrap();
        let catalog = GameCatalog::load_embedded_default().unwrap();
        let previous = GameCatalog::load_embedded(EmbeddedBuild::V3020).unwrap();
        assert_eq!(previous.effect_variants[&58904].base_value, 50 | (45 << 16));
        assert!(serde_json::to_value(&catalog.sets).unwrap() == serde_json::to_value(&previous.sets).unwrap());
        assert!(serde_json::to_value(&catalog.soul_cores).unwrap() == serde_json::to_value(&previous.soul_cores).unwrap());
        assert_eq!(catalog.source, "embedded_offline:v3.1.1.0-build27649325-zhCN");
        assert_eq!(new.game_build, crate::LATEST_RULES_BUILD);
        for (id, flags) in [(23647, 0x8801), (5409, 0x9001)] {
            assert_eq!(catalog.items[&id].name, "八咫镜");
            let row = old.items.iter_mut().find(|i| i.item_id == id).unwrap();
            assert_eq!(row.item_flags, flags);
            row.item_flags |= 0x20;
        }
        let variant = &catalog.effect_variants[&58904];
        assert_eq!(catalog.effect_templates[&variant.prefix].name, "体力");
        assert_eq!((variant.base_value, variant.variance), (400 | (17 << 16), 28));
        let row = old.effects.iter_mut().find(|e| e.effect_id == 58904).unwrap();
        assert_eq!((row.val_base, row.val_lo, row.val_hi), (50, 45, 43));
        (row.val_base, row.val_lo, row.val_hi) = (400, 17, 28);
        old.game_build.clone_from(&new.game_build);
        assert!(old == new, "unexpected temper rule delta");

        let mut old = ScrollRules::load_embedded(EmbeddedBuild::V3020).unwrap();
        let new = ScrollRules::load_embedded_default().unwrap();
        assert_eq!(new.game_build, crate::LATEST_RULES_BUILD);
        assert_eq!(old.value_range(old.effect(58904).unwrap(), 5, 200), (230, 231));
        assert_eq!(new.value_range(new.effect(58904).unwrap(), 5, 200), (512, 517));
        // Another life variant shares this prefix. Do not fill the gap between their rolls.
        let targets = new.eligible_targets_for_scroll(0xD523, 5, 200, true, &catalog).unwrap();
        let life = targets.iter().find(|t| t.prefix == variant.prefix).unwrap();
        assert_eq!(life.max_formatted, "+517");
        assert!(life.values.iter().any(|v| v.raw_value == 512));
        assert!(!life.values.iter().any(|v| (421..512).contains(&v.raw_value)));
        let row = old.effects.iter_mut().find(|e| e.effect_id == 58904).unwrap();
        (row.val_base, row.val_lo, row.val_hi) = (400, 17, 28);
        old.game_build.clone_from(&new.game_build);
        assert!(old == new, "unexpected scroll rule delta");
    }

    #[test]
    fn embedded_offline_catalog_loads_complete_zh_data() {
        let cat = crate::lfmb::GameCatalog::load_embedded_default().expect("load embedded catalog");
        assert!(cat.items.len() >= 3500);
        assert!(cat.effect_templates.len() >= 1000);
        assert!(cat.sets.len() >= 100);
        assert!(cat.items.values().any(|i| i.name == "童子切安纲"));
        assert!(cat.sets.iter().any(|s| s.name == "稻荷神的恩宠"));
    }

    #[test]
    fn soul_core_tables_match_onmyo_box_in_build_27435997() {
        use std::collections::HashSet;
        let cat = crate::lfmb::GameCatalog::load_embedded_default().unwrap();
        let cores = &cat.soul_cores;
        assert_eq!(cores.len(), 95);
        let mut yang = HashSet::new();
        let mut yin = HashSet::new();
        for (&id, core) in cores {
            assert_eq!(cat.items[&id].kind, crate::lfmb::ItemKind::SoulCore);
            assert_eq!(core.yang.name, format!("使役符·{}", cat.items[&id].name.trim_end_matches("魂核")));
            assert_eq!(core.yin.name, cat.items[&core.yin.item_id].name);
            assert_eq!(core.yang.equip_count.is_none(), id == 39083);
            assert!(core.yin.equip_count.is_some());
            for eid in core.fixed_effect_ids {
                assert!(cat.effect_templates.contains_key(&cat.effect_variants[&eid].prefix));
            }
            yang.insert(core.yang.item_id);
            yin.insert(core.yin.item_id);
        }
        assert_eq!((yang.len(), yin.len()), (95, 82));
        assert!(!cores.contains_key(&25807)); // 雪入道
        assert_eq!(cores[&39083].yin.item_id, cores[&18594].yin.item_id);
        assert_eq!(cores[&56817].yin.name, "阴阳妖役符");
        assert_eq!(cores[&37550].yin.name, "怨弹符");
        for (id, count, yin, effects, req) in [
            (15600, 2, "结界符", [37830, 53485], [9, 13]),
            (36989, 2, "波动符", [15195, 24642], [12, 17]),
            (24567, 3, "养身符", [18845, 21672], [12, 17]),
        ] {
            let core = &cores[&id];
            assert_eq!(core.yang.equip_count, Some(count));
            assert_eq!(core.yin.name, yin);
            assert_eq!(core.yin.equip_count, Some(5));
            assert_eq!(core.fixed_effect_ids, effects);
            assert_eq!(core.magic_requirements, req);
        }
        for (id, name, count) in [
            (48436, "召水符", 5), (4639, "迟钝符", 5), (2669, "转移不净的纸人", 4),
            (45916, "聚财符", 4), (5397, "夺灵符", 5),
        ] {
            assert_eq!(cores[&id].yin.name, name);
            assert_eq!(cores[&id].yin.equip_count, Some(count));
        }
    }

    #[test]
    fn ethereal_bit_matches_one_top_tier_per_fixed_set_in_build_27435997() {
        let cat = crate::lfmb::GameCatalog::load_embedded_default().unwrap();
        let mut histogram = [0; 4];
        let mut fixed_sets = 0;
        for set in &cat.sets {
            let fixed = !set.is_grace && set.name != "备用";
            let mut marked = 0;
            for b in &set.bonuses {
                let flags = b.tier_flags.expect("missing [273] tier flags");
                if !fixed {
                    assert_eq!(flags, 0, "{}", set.name);
                    continue;
                }
                histogram[flags as usize] += 1;
                if flags & 1 != 0 {
                    marked += 1;
                    assert_eq!(Some(b.pieces), set.bonuses.iter().map(|t| t.pieces).max());
                    assert!(set.bonuses.iter().any(|t|
                        t.pieces == b.pieces && t.tier_flags.unwrap() & 1 == 0));
                }
            }
            if fixed {
                fixed_sets += 1;
                assert_eq!(marked, 1, "{}", set.name);
            }
        }
        assert_eq!(fixed_sets, 67);
        assert_eq!(histogram, [344, 66, 5, 1]);
        for (set_id, prefix, flags) in [
            (36871, 43324, 1), (51030, 64986, 1), (18426, 54277, 1),
            (52534, 34056, 0), (52534, 52043, 2), (52534, 45013, 3),
        ] {
            let set = cat.sets.iter().find(|s| s.set_id == set_id).unwrap();
            let bonus = set.bonuses.iter().find(|b| b.prefix == prefix).unwrap();
            assert_eq!(bonus.tier_flags, Some(flags));
        }
    }

    #[test]
    fn embedded_graces_preserve_only_two_unlinked_rows_in_build_27435997() {
        let cat = crate::lfmb::GameCatalog::load_embedded_default().unwrap();
        let graces: Vec<_> = cat.sets.iter().filter(|s| s.is_grace).collect();
        assert_eq!(graces.len(), 38);
        assert_eq!(graces.iter().map(|s| s.bonuses.len()).sum::<usize>(), 219);
        for grace in &graces {
            let template = &cat.effect_templates[&grace.prefix];
            assert_eq!(template.set_id, grace.set_id);
            assert_eq!(template.name, grace.name);
            assert!(!template.desc.is_empty());
            assert!(grace.bonuses.iter().all(|b| b.prefix != 0));
            // [273] retains piece counts and parameters even when every tier prefix is zero.
            match grace.set_id {
                40881 | 41124 => assert!(grace.bonuses.is_empty(), "{}", grace.name),
                _ => assert!(matches!(grace.bonuses.len(), 6 | 7), "{}", grace.name),
            }
        }
        for (id, name, eid) in [(40881, "开耶姬的恩宠", 56377), (41124, "奇稻田姬的恩宠", 23231)] {
            let grace = graces.iter().find(|s| s.set_id == id).unwrap();
            assert_eq!(grace.name, name);
            assert_eq!(cat.effect_variants[&eid].prefix, grace.prefix);
        }
    }

    #[test]
    fn embedded_set_names_resolve_plain_and_numbered_targets() {
        for build in [crate::EmbeddedBuild::V3020, crate::EmbeddedBuild::V3110] {
            let cat = crate::lfmb::GameCatalog::load_embedded(build).unwrap();
            for set in &cat.sets {
                for b in &set.bonuses {
                    assert!(
                        !b.name.is_empty() && !b.name.contains('{') && !b.name.contains("待核对"),
                        "{} / {}: {}", set.name, b.prefix, b.name
                    );
                }
            }
            let set = cat.sets.iter().find(|s| s.set_id == 31086).unwrap();
            let bonus = set.bonuses.iter().find(|b| b.pieces == 7).unwrap();
            assert_eq!((bonus.prefix, bonus.raw_value), (51247, 1));
            assert_eq!(bonus.name, "敌人陷入微弱狱光时赋予造成伤害增加");
            assert!(bonus.formatted.is_empty());
            let template = &cat.effect_templates[&bonus.prefix];
            assert_eq!(template.name, bonus.name);
            assert_eq!(template.desc, "以近距离攻击使敌人陷入微弱狱光时，有一定概率赋予自身正面效果“造成伤害增加”。");
        }
    }

    #[test]
    fn embedded_set_targets_match_build_27435997() {
        let cat = crate::lfmb::GameCatalog::load_embedded_default().unwrap();
        // All 27 affected tiers, including repeated piece counts and shared prefixes.
        for (set_id, pieces, prefix, raw, name) in [
            (36871, 7, 43324, 300, "苦无造成的伤害"),
            (33649, 6, 43324, 300, "苦无造成的伤害"),
            (31494, 5, 39266, 200, "短筒火枪造成的伤害"),
            (27720, 2, 43227, 350, "不消耗御神水"),
            (63269, 2, 43227, 350, "不消耗御神水"),
            (51030, 6, 64986, 1, "奥义两立（枪）"),
            (60899, 7, 24433, 0, "奥义两立（机关棍）"),
            (57240, 6, 13179, 0, "奥义两立（手斧）"),
            (32783, 6, 15252, 1, "奥义两立（锁镰）"),
            (18426, 5, 30136, 0, "奥义两立（双刀）"),
            (25757, 5, 36866, 7, "攻防强化（斧）"),
            (24657, 4, 21652, 4, "攻防强化（手甲）"),
            (60899, 6, 14068, 7, "攻防强化（机关棍）"),
            (35772, 7, 51217, 2, "攻防强化（枪）"),
            (46793, 6, 52337, 7, "攻防强化（大太刀）"),
            (29573, 5, 20887, 2, "攻防强化（刀）"),
            (22967, 4, 51217, 7, "攻防强化（枪）"),
            (53134, 6, 30964, 10, "攻防强化（双刀）"),
            (41164, 6, 18036, 10, "攻防强化（忍刀）"),
            (12104, 6, 30964, 2, "攻防强化（双刀）"),
            (32783, 6, 47804, 2, "攻防强化（锁镰）"),
            (41555, 7, 17277, 10, "攻防强化（旋棍）"),
            (64023, 7, 21652, 6, "攻防强化（手甲）"),
            (45026, 7, 51217, 6, "攻防强化（枪）"),
            (30313, 5, 47419, 11, "攻防强化（盾矛）"),
            (23321, 6, 41781, 10, "攻防强化（薙刀镰）"),
            (18426, 6, 30964, 12, "攻防强化（双刀）"),
        ] {
            let set = cat.sets.iter().find(|s| s.set_id == set_id).unwrap();
            let bonus = set.bonuses.iter()
                .find(|b| b.pieces == pieces && b.prefix == prefix)
                .unwrap();
            assert_eq!((bonus.name.as_str(), bonus.raw_value), (name, raw), "{}", set.name);
            assert_eq!(cat.effect_templates[&prefix].name, name);
        }
        let iga = cat.sets.iter().find(|s| s.set_id == 36871).unwrap();
        let top: Vec<_> = iga.bonuses.iter().filter(|b| b.pieces == 7)
            .map(|b| (b.name.as_str(), b.formatted.as_str())).collect();
        assert_eq!(top, [("忍术槽增加量（忍具术）", "+10.0%"), ("苦无造成的伤害", "+30.0%")]);
    }

    #[test]
    fn benzaiten_keeps_raw_parameters_separate_from_display_values() {
        let cat = crate::lfmb::GameCatalog::load_embedded_default().unwrap();
        let set = cat.sets.iter().find(|s| s.set_id == 37176).unwrap();
        let rows: Vec<_> = set.bonuses.iter()
            .map(|b| (b.pieces, b.raw_value, b.formatted.as_str()))
            .collect();
        assert_eq!(rows, [
            (2, 150, "+150"),
            (3, 30, ""),
            (4, 60, "-6.0%"),
            (5, 100, "+10.0%"),
            (6, 150, ""),
            (7, 150, ""),
        ]);
        assert_eq!(cat.effect_templates[&45494].format_value(150), "+150");
    }

    #[test]
    fn armor_base_weight_is_separate_from_the_weight_class() {
        let cat = crate::lfmb::GameCatalog::load_embedded_default().unwrap();
        use crate::lfmb::ItemKind;
        assert_eq!(cat.items.values().filter(|it| it.kind == ItemKind::Armor).count(), 961);
        assert_eq!(cat.items.values().filter(|it| it.kind == ItemKind::Accessory).count(), 102);
        for item in cat.items.values() {
            assert_eq!(item.base_weight_tenths.is_some(), matches!(item.kind, ItemKind::Armor | ItemKind::Accessory));
            if item.kind == ItemKind::Accessory {
                assert_eq!(item.base_weight_tenths, Some(1));
            }
        }
        let sum = |ids: [u16; 5]| ids.iter().map(|id| cat.items[id].base_weight_tenths.unwrap()).sum::<u16>();
        assert_eq!(sum([28134, 18951, 42784, 5697, 31292]), 353);
        assert_eq!(sum([17223, 34760, 55109, 64249, 47260]), 52);

        // Live-verified Divine/Ethereal (+0x160 linked row) armor weights & toughness:
        // 板甲头(5883), 邪马台国胸(4069), 美浓宿老臂(33293), 板甲腰(33692), 万雷腿(7000)
        let live_ids = [5883u16, 4069, 33293, 33692, 7000];
        let divine_wts: Vec<u16> = live_ids
            .iter()
            .map(|id| cat.items[id].effective_weight_tenths(5).unwrap())
            .collect();
        let divine_tough: Vec<u16> = live_ids
            .iter()
            .map(|id| cat.items[id].effective_toughness(5).unwrap())
            .collect();
        assert_eq!(divine_wts, vec![55, 102, 48, 83, 34]);
        assert_eq!(divine_tough, vec![54, 100, 50, 81, 31]);
        assert_eq!(divine_tough.iter().sum::<u16>(), 316);
    }

    #[test]
    fn grades_apply_only_to_graded_effects_and_refresh_cached_set_bonuses() {
        let cat = crate::lfmb::GameCatalog::load_embedded_default().unwrap();
        let value = |prefix, raw| cat.effect_templates[&prefix].format_value(raw);
        assert_eq!(value(13284, 0), "D-");
        assert_eq!(value(8353, 2), "D+");
        assert_eq!(value(39367, 5), "C+");
        assert_eq!(value(39520, 6), "B-");
        assert_eq!(value(17973, 10), "A");
        assert_eq!(value(58516, 17), "AAA+");
        assert_eq!(value(18370, 25), "AAA+");
        assert_eq!(value(39520, 20), "AAA+");
        assert_eq!(value(9082, 1), "D"); // 梦想一刀 2 件
        assert_eq!(value(32532, 2), "D+");
        assert_eq!(value(24275, 19), "AAA+"); // 狱卒鬼（焦热）Lv.170（+6）
        assert_eq!(value(60609, 15), "+15"); // 同一魂核的坚忍度
        assert_eq!(value(47840, 20), "AAA+");
        assert_eq!(value(6173, 10), "+10");
        assert_eq!(value(39367, 99), ""); // 未知评级不展示内部序号
        assert_eq!(value(11665, 6), "6");
        assert_eq!(value(11665, 0), "");
        assert_eq!(value(55337, 35), "+3.5%");
        assert_eq!(value(13758, 150), ""); // 智之深奥的发动条件在说明中

        for (set, pieces, prefix, raw, grade) in [
            ("东国无双的荣耀", 5, 13472, 5, "C+"),
            ("东国无双的荣耀", 6, 34966, 8, "B+"),
            ("毘沙门天的恩宠", 7, 39367, 11, "A+"),
            ("藏王权现的恩宠", 6, 39520, 20, "AAA+"),
            ("肉户八重垣流", 3, 58303, 1, "D"),
        ] {
            let set = cat.sets.iter().find(|s| s.name == set).unwrap();
            let bonus = set.bonuses.iter()
                .find(|b| b.pieces == pieces && b.prefix == prefix)
                .unwrap();
            assert_eq!(bonus.raw_value, raw);
            assert_eq!(bonus.formatted, grade);
        }
    }

    #[test]
    fn gear_soul_core_and_scroll_values_keep_hidden_parameters_and_grades_distinct() {
        use crate::{lfmb::GameCatalog, scroll_sim::ScrollRules, temper_rules::TemperRules, EmbeddedBuild};
        for build in [EmbeddedBuild::V3020, EmbeddedBuild::V3110] {
            let cat = GameCatalog::load_embedded(build).unwrap();
            let temper = TemperRules::load_embedded(build).unwrap();
            let scroll = ScrollRules::load_embedded(build).unwrap();
            for (id, expected_raw, expected_text) in [
                (48440, 5, ""), (6642, 5, ""), // 追击和近身刺击增加灵力，武器和魂核
                (8840, 20, "AAA+"), (49039, 21, "AAA+"), // 装备星号词条
                (18571, 21, "AAA+"), (35275, 21, "AAA+"), // 魂核增灵
            ] {
                let effect = temper.effect(id).unwrap();
                let raw = temper.compute_effect_value(effect, 100, 200, 5, false);
                assert_eq!(raw, expected_raw, "{id}");
                let tpl = &cat.effect_templates[&effect.group_key];
                assert_eq!(tpl.format_value(raw as u32), expected_text, "{}", tpl.name);
            }
            for (id, expected_raw, expected_text) in [(17991, 18, "AAA+"), (28138, 150, "")] {
                let effect = scroll.effect(id).unwrap();
                let (_, max) = scroll.value_range(effect, 5, 200);
                assert_eq!(max, expected_raw, "{id}");
                let tpl = &cat.effect_templates[&effect.group_key];
                assert_eq!(tpl.format_value(max as u32), expected_text, "{}", tpl.name);
            }
        }
    }

    #[test]
    fn display_values_match_the_set_and_item_effect_catalogs() {
        use crate::EmbeddedBuild::{V3020, V3110};
        for build in [V3020, V3110] {
            let cat = crate::lfmb::GameCatalog::load_embedded(build).unwrap();
            let rows: Vec<_> = cat.sets.iter()
                .filter(|s| s.name != "备用")
                .flat_map(|s| &s.bonuses)
                .collect();
            let (mut names, mut grades, mut numbers) = (0, 0, 0);
            for b in &rows {
                if b.formatted.is_empty() {
                    names += 1;
                } else if b.formatted.starts_with(['A', 'B', 'C', 'D']) {
                    grades += 1;
                } else {
                    numbers += 1;
                }
                // 只有五种明确使用整数占位符的恢复效果会在套装中显示无符号数字。
                if !b.formatted.is_empty() && b.formatted.bytes().all(|c| c.is_ascii_digit()) {
                    assert!(matches!(b.prefix, 21160 | 5367 | 11665 | 24867 | 61630), "{b:?}");
                }
            }
            assert_eq!((names, grades, numbers), (138, 92, 405));
            for (prefix, raw, expected) in [
                (27768, 50, ""), (27768, 180, ""), (43000, 140, ""), (53059, 100000, ""),
                (59164, 1, ""), (9082, 1, "D"), (21160, 100, "100"), (21164, 8, "B+"),
            ] {
                let b = rows.iter().find(|b| b.prefix == prefix && b.raw_value == raw).unwrap();
                assert_eq!(b.formatted, expected, "{}", b.name);
            }
            for tpl in cat.effect_templates.values() {
                if tpl.fmt.is_empty() {
                    assert!(tpl.format_value(150).is_empty(), "{}", tpl.name);
                }
            }
            assert!(!cat.effect_templates[&9082].is_additive_format());
            assert!(cat.effect_templates[&11665].is_additive_format());
            assert_eq!(cat.effect_templates[&14522].format_value(1), "-1");
        }
    }
}
