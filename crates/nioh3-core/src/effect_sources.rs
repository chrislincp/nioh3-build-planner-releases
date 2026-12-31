//! Read-only reverse lookup for the codex. A pool match says nothing about the
//! availability of a roll on a particular item, difficulty or unlocked slot.
use super::{external_catalog, item_flags_allow};
use crate::lfmb::{GameCatalog, ItemKind, StyleKind};
use crate::scroll_sim::{ScrollRules, UNFINISHED_MASTERPIECE_EID};
use crate::temper_rules::TemperRules;
use crate::EmbeddedBuild;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::OnceLock;

pub type Index = BTreeMap<u16, BTreeMap<&'static str, BTreeSet<String>>>;

fn add(out: &mut Index, prefix: u16, kind: &'static str, label: &str) {
    let labels = out.entry(prefix).or_default().entry(kind).or_default();
    if !labels.contains(label) {
        labels.insert(label.to_owned());
    }
}

fn styled(style: &str, name: &str) -> String {
    let label = match style {
        "samurai" => "武士",
        "ninja" => "忍者",
        _ => "共通",
    };
    format!("{label} · {name}")
}

fn add_external(out: &mut Index, cat: &GameCatalog) {
    let data = external_catalog();
    for spirit in &data.guardian_spirits {
        for effect in &spirit.effects {
            add(out, effect.prefix, "guardian", &spirit.name);
        }
    }
    for clan in &data.clans {
        for effect in &clan.effects {
            add(out, effect.prefix, "clan", &clan.name);
        }
    }
    for title in &data.title_bonuses {
        add(
            out,
            title.prefix,
            "title",
            &styled(&title.style, &title.name),
        );
    }
    let skills: HashSet<_> = data.martial_arts.values().map(String::as_str).collect();
    for e in cat.effect_templates.values() {
        if e.name.is_empty() || e.name == "备用" {
            continue;
        }
        if e.set_id == 0 && e.desc.ends_with("的组合效果。") {
            add(
                out,
                e.prefix,
                "setHint",
                "组合效果说明，未找到对应的套装档位",
            );
        }
        if skills.contains(e.name.as_str()) {
            add(out, e.prefix, "skillHint", &e.name);
        }
        // [329] targets identify what is affected, not where the effect drops.
        if e.desc.contains("特定忍术") {
            for suffix in ["的持有上限", "计量槽增加量", "造成的伤害"] {
                if let Some(name) = e.name.strip_suffix(suffix).filter(|n| skills.contains(*n)) {
                    add(out, e.prefix, "ninjutsu", name);
                }
            }
        } else if e.desc.contains("特定武技") {
            if let Some((_, name)) = e.name.trim_end_matches('）').rsplit_once('（') {
                if skills.contains(name) {
                    add(out, e.prefix, "art", name);
                }
            }
        }
    }
}

fn add_pools(out: &mut Index, cat: &GameCatalog, rules: &TemperRules, scroll: &ScrollRules) {
    let mut columns: HashMap<u16, Vec<_>> = HashMap::new();
    for e in &rules.effects {
        if !e.rarity_mults.iter().any(|m| *m > 0.) {
            continue;
        }
        for &(col, weight) in &e.col_weights {
            if weight == 0 {
                continue;
            }
            // [901] column 41 is distinct from ordinary accessory columns
            // 39/40. The observed variants were on ninja accessories only.
            if col == 41 && e.flags == 0x48 {
                add(out, e.group_key, "accessorySkill", "忍者饰品");
            }
            columns.entry(col.into()).or_default().push(e);
        }
    }
    for row in &rules.items {
        let Some(item) = cat.items.get(&row.item_id) else {
            continue;
        };
        if item.name.is_empty() || item.name == "备用" || item.category_id == 0x3A {
            continue;
        }
        if row.is_soul_core() && !cat.soul_cores.contains_key(&row.item_id) {
            continue;
        }
        let fixed: Vec<_> = row
            .innates
            .iter()
            .chain([&row.set_effect])
            .filter(|id| **id != 0)
            .filter_map(|id| rules.effect(*id))
            .filter_map(|e| rules.group(e.group_key))
            .collect();
        if !row.is_soul_core() {
            if let Some(e) = rules.effect(row.innates[1]).filter(|_| row.innates[1] != 0) {
                add(
                    out,
                    e.group_key,
                    "innate",
                    &format!("{} · {}", item.category, item.name),
                );
            }
        }
        for &e in columns.get(&row.weight_col).into_iter().flatten() {
            let Some(g) = rules.group(e.group_key) else {
                continue;
            };
            if g.group_key == 0
                || !item_flags_allow(e.flags, row.item_flags)
                || fixed.iter().any(|f| g.conflicts_with(f))
            {
                continue;
            }
            if row.is_soul_core() {
                if e.flags & 0x40 != 0 && e.flags & 0x200 == 0 {
                    add(
                        out,
                        e.group_key,
                        "corePool",
                        if e.is_star_row() { "星号" } else { "普通" },
                    );
                }
            } else if e.is_star_row() {
                if e.flags & 0x240 != 0 {
                    add(out, e.group_key, "star", &item.category);
                }
            } else if e.flags & 0x40 != 0 && e.flags & 0x12 == 0 && !g.smith_disabled {
                add(out, e.group_key, "temper", &item.category);
            }
        }
    }
    for e in &scroll.effects {
        if e.weights_59_62.iter().any(|w| *w > 0)
            && e.rarity_mults.iter().any(|m| *m > 0.)
            && e.ng_mults.iter().any(|m| *m > 0.)
        {
            add(
                out,
                e.group_key,
                "scrollPool",
                if e.is_star_row() { "星号" } else { "普通" },
            );
        }
    }
}

// Only the versioned reference data is cached. Resolve fixed equipment and
// cores from the currently loaded catalog, never from the last character.
struct Reference {
    names: HashMap<u16, String>,
    sources: Index,
}

fn reference(build: EmbeddedBuild) -> Option<Reference> {
    let cat = GameCatalog::load_embedded(build).ok()?;
    let mut sources = Index::new();
    add_external(&mut sources, &cat);
    add_pools(
        &mut sources,
        &cat,
        &TemperRules::load_embedded(build).ok()?,
        &ScrollRules::load_embedded(build).ok()?,
    );
    let names = cat
        .effect_templates
        .into_iter()
        .map(|(id, e)| (id, e.name))
        .collect();
    Some(Reference { names, sources })
}

pub fn for_catalog(cat: &GameCatalog) -> Index {
    static OLD: OnceLock<Option<Reference>> = OnceLock::new();
    static CURRENT: OnceLock<Option<Reference>> = OnceLock::new();
    let reference = if cat.source.starts_with("embedded_offline:v3.0.2.0-") {
        OLD.get_or_init(|| reference(EmbeddedBuild::V3020))
    } else {
        CURRENT.get_or_init(|| reference(EmbeddedBuild::LATEST))
    };
    let mut out = Index::new();
    if let Some(index) = reference {
        for (&p, groups) in &index.sources {
            if cat
                .effect_templates
                .get(&p)
                .is_some_and(|e| index.names.get(&p) == Some(&e.name))
            {
                out.insert(p, groups.clone());
            }
        }
    }
    // Use the current archive, including zero-valued triggers and secondary effects.
    // The old projection only kept positive primary values and lost secondary IDs.
    for skill in &cat.skill_effects {
        let label = match skill.style {
            Some(StyleKind::Samurai) => styled("samurai", &skill.name),
            Some(StyleKind::Ninja) => styled("ninja", &skill.name),
            Some(StyleKind::Shared) => styled("both", &skill.name),
            None => skill.name.clone(),
        };
        for (p, kind) in [(skill.primary, "passive"), (skill.secondary, "skillExtra")] {
            if p != 0
                && cat
                    .effect_templates
                    .get(&p)
                    .is_some_and(|e| !e.name.is_empty() && e.name != "备用")
            {
                add(&mut out, p, kind, &label);
            }
        }
    }
    let prefix = |eid: &u16| cat.effect_variants.get(eid).map(|v| v.prefix);
    for item in cat.items.values() {
        if item.category_id == 0x3A || item.name == "备用" {
            continue;
        }
        if let Some(core) = cat.soul_cores.get(&item.item_id) {
            for p in core.fixed_effect_ids.iter().filter_map(prefix) {
                add(&mut out, p, "core", &item.name);
            }
        } else if matches!(
            item.kind,
            ItemKind::MeleeWeapon | ItemKind::RangedWeapon | ItemKind::Armor | ItemKind::Accessory
        ) {
            if let Some(p) = item.fixed_innate_eid.as_ref().and_then(prefix) {
                if item.name.is_empty() {
                    add(&mut out, p, "unnamed", &item.category);
                } else {
                    add(
                        &mut out,
                        p,
                        "innate",
                        &format!("{} · {}", item.category, item.name),
                    );
                }
            }
            if let Some(p) = item
                .fixed_set_eid
                .as_ref()
                .and_then(prefix)
                .filter(|_| !item.name.is_empty())
            {
                add(
                    &mut out,
                    p,
                    "piece",
                    &format!("{} · {}", item.category, item.name),
                );
            }
        }
    }
    if let Some(p) = prefix(&(UNFINISHED_MASTERPIECE_EID as u16)) {
        add(&mut out, p, "scroll", "未完成的绘卷 · 画龙点睛");
    }
    for groups in out.values_mut() {
        if groups.contains_key("passive") || groups.contains_key("skillExtra") {
            groups.remove("skillHint");
        }
        if groups.contains_key("innate") {
            groups.remove("unnamed");
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sources_are_versioned_and_keep_evidence_separate() {
        let mut prior = None;
        for build in [EmbeddedBuild::V3020, EmbeddedBuild::V3110] {
            let cat = GameCatalog::load_embedded(build).unwrap();
            let index = for_catalog(&cat);
            assert!(index[&60609]["clan"].contains("上杉"));
            assert!(index[&60609]["core"].contains("泥入道魂核"));
            assert_eq!(index[&60609]["temper"].len(), 5);
            assert!(index[&60609]["scrollPool"].contains("普通"));
            assert!(index[&17193]["scrollPool"].contains("星号"));
            assert!(index[&58722]["passive"].contains("共通 · 吸灵之法"));
            assert!(index[&23758]["guardian"].contains("凤凰"));
            assert!(index[&3065].contains_key("innate"));
            assert!(!index.contains_key(&21906));
            assert!(index[&1].contains_key("scroll"));
            assert!(!index[&1].contains_key("scrollPool"));
            assert!(index[&29374]["ninjutsu"].contains("冰滑阵"));
            assert!(index[&29374]["accessorySkill"].contains("忍者饰品"));
            assert!(!index[&29374].contains_key("temper"));
            assert!(!index[&3162].contains_key("accessorySkill"));
            assert!(index[&44906].contains_key("setHint"));
            assert!(!index[&14522].contains_key("setHint"));
            for (prefix, kind, name) in [
                (50021, "passive", "共通 · 转心昂扬之法"),
                (39905, "passive", "忍者 · 龙怒之法"),
                (17752, "passive", "共通 · 流轮之法"),
                (60860, "passive", "心眼　贰"),
                (49557, "skillExtra", "忍者 · 忍技锐击之法"),
                (59452, "skillExtra", "武士 · 逆风火炎之法"),
                (3121, "skillExtra", "武士 · 专心一彻之型　武士"),
                (51488, "skillExtra", "忍者 · 专心一彻之型　忍者"),
            ] {
                assert_eq!(index[&prefix][kind], BTreeSet::from([name.to_string()]));
                assert!(!index[&prefix].contains_key("skillHint"));
            }
            assert_eq!(index[&8245]["skillExtra"].len(), 3);
            assert!(!index.contains_key(&3631));
            assert!(!index.values().any(|g| g.contains_key("drawbackHint")));
            assert_eq!(
                index
                    .values()
                    .filter(|g| g.contains_key("passive") || g.contains_key("skillExtra"))
                    .count(),
                171
            );
            for p in [44296, 11669, 64067, 57286, 37341] {
                assert!(!index
                    .get(&p)
                    .is_some_and(|g| g.contains_key("passive") || g.contains_key("skillExtra")));
            }
            assert_eq!(
                index
                    .values()
                    .filter(|s| s.contains_key("accessorySkill"))
                    .count(),
                102
            );
            assert_eq!(
                index.values().filter(|s| s.contains_key("setHint")).count(),
                56
            );
            for (&p, groups) in &index {
                assert!(cat.effect_templates.contains_key(&p));
                assert!(groups
                    .values()
                    .flatten()
                    .all(|s| !s.trim().is_empty() && !s.contains("{}")));
            }
            if let Some(previous) = prior {
                assert_eq!(index, previous);
            }
            prior = Some(index);
        }
    }
}
