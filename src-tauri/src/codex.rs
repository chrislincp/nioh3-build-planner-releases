use nioh3_core::lfmb::EffectTemplateDef;

// 状态名已在读取原表时解析。仅对缺失或冲突的说明添加图鉴提示。
pub(super) fn display_effect(source: &EffectTemplateDef) -> EffectTemplateDef {
    let mut effect = source.clone();
    if effect.prefix == 60860 && effect.name == "精力消耗减少{}" {
        effect.name = "精力消耗减少（适用范围待核对）".into();
    }
    let desc = source.desc.as_str();
    if desc == "Dammy的说明" || desc == "备用" {
        effect.desc = match source.prefix {
            60860 => "游戏资料未注明减少哪种动作的精力消耗。",
            8351 => "命中弱点时可回收箭弹，具体条件待核对。",
            _ => "游戏资料未提供详细说明。",
        }
        .into();
    } else if source.prefix == 49557 && desc.contains("消耗量增加") {
        effect.desc.push_str("词条名称与技能说明不一致，实际消耗待核对。");
    } else if matches!(source.prefix, 21906 | 42496) && desc.contains("增加{}。") {
        effect.desc = desc.replace(
            "增加{}。",
            "增加。词条名称与说明的增减方向不一致，实际效果待核对。",
        );
    } else if desc.contains('{') {
        // Partial extracts can lack the referenced status text.
        effect.desc = "游戏资料缺少说明参数，实际效果待核对。".into();
    }
    effect
}

#[cfg(test)]
mod tests {
    use super::super::build_codex_payload;
    use nioh3_core::{lfmb::GameCatalog, EmbeddedBuild};

    #[test]
    fn visible_effect_text_is_complete_in_both_catalogs() {
        for build in [EmbeddedBuild::V3020, EmbeddedBuild::V3110] {
            let cat = GameCatalog::load_embedded(build).unwrap();
            let codex = build_codex_payload(&cat);
            let effects = &codex.effects;
            assert_eq!(
                effects.len(),
                cat.effect_templates
                    .values()
                    .filter(|e| !e.name.is_empty() && e.name != "备用")
                    .count()
            );
            for e in effects {
                assert!(!e.name.contains(['{', '}']), "{}", e.name);
                assert!(
                    !e.desc.contains(['{', '}']) && !e.desc.contains("Dammy"),
                    "{} {}",
                    e.prefix,
                    e.desc
                );
                let raw = &cat.effect_templates[&e.prefix];
                assert_eq!(raw.fmt, e.fmt);
                if raw.desc.contains('{') {
                    assert!(!e.desc.is_empty());
                }
            }
            let desc = |id| {
                effects
                    .iter()
                    .find(|e| e.prefix == id)
                    .unwrap()
                    .desc
                    .as_str()
            };
            assert!(desc(58722).contains("“灵技威力增加”"));
            assert!(desc(43091).contains("“自动恢复体力”"));
            assert!(desc(20465).contains("“承受属性伤害增加”。\n每次格挡"));
            assert!(
                desc(17752).find("琢技增强").unwrap() < desc(17752).find("精力消耗减轻").unwrap()
            );
            assert!(desc(50021).find("琢技加速").unwrap() < desc(50021).find("忍术加速").unwrap());
            assert!(desc(21906).contains("待核对") && desc(42496).contains("待核对"));
            assert_eq!(desc(3065), cat.effect_templates[&3065].desc);
            assert!(desc(51247).contains("微弱狱光"));
            assert!(desc(49557).contains("计量槽消耗量增加") && desc(49557).contains("待核对"));
            assert!(desc(3631).contains("施加于敌人"));
            assert!(desc(59452).contains("自己承受"));
        }
    }
}
