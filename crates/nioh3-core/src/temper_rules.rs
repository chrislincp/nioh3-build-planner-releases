//! Compact offline rule bundle for Nioh 3 Soul Core Shrine Reroll (`魂核洗词条`)
//! and Blacksmith Equipment Tempering / Grace Seeker (`装备洗词条与恩宠路径`).
//!
//! Licensed under GPL-3.0. Table offsets and valuation formulas follow PC `v3.0.2.0`
//! (`Build 27435997`) `archive_03.bin`, adapted from `Master-Bayesian/Nioh3-Scroll-Generator`.

use crate::lfmb::{rule_rows, CatalogError};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::Path;

pub const TEMPER_RULES_BUILD: &str = crate::LATEST_RULES_BUILD;
pub const CATEGORY_CAPACITY_SLOTS: usize = 32;
pub const ACCESSORY_FAMILY: u32 = 0x2D32;
pub const SOUL_CORE_ITEM_TYPE: u8 = 9;

fn u16_le(b: &[u8], o: usize) -> u16 {
    u16::from_le_bytes(b[o..o + 2].try_into().unwrap())
}
fn i16_le(b: &[u8], o: usize) -> i16 {
    i16::from_le_bytes(b[o..o + 2].try_into().unwrap())
}
fn u32_le(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}
fn f32_le(b: &[u8], o: usize) -> f32 {
    f32::from_bits(u32_le(b, o))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TemperItemRule {
    pub item_id: u16,
    /// `item[0x182]`: 1 melee, 2 ranged, 3 armor/accessory, 9 soul core.
    pub item_type: u8,
    /// `u32@+0x60`: e.g. `0x2D32` accessory, armor part families.
    pub family: u32,
    /// `u32@+0xB0`: item flags checked by `item_flags_allow` (`0x800`, `0x1000`).
    pub item_flags: u32,
    /// `u16@+0x154`: fixed set bonus effect ID (0 if none).
    pub set_effect: u16,
    /// `u16@+0x15C`: weight column index (`0..63`) into `a03[901]` `+0x58 + 2*col`.
    pub weight_col: u16,
    /// `u16@+0x158` and `u16@+0x15A`: innate fixed effect IDs.
    pub innates: [u16; 2],
}

impl TemperItemRule {
    pub fn is_accessory(&self) -> bool {
        self.item_type == 3 && self.family == ACCESSORY_FAMILY
    }

    pub fn is_soul_core(&self) -> bool {
        self.item_type == SOUL_CORE_ITEM_TYPE
    }

    pub fn is_blacksmith_gear(&self) -> bool {
        matches!(self.item_type, 1..=3)
    }

    pub fn cap_column(&self) -> Option<usize> {
        match self.item_type {
            1 => Some(0),
            2 => Some(1),
            3 => match self.family {
                0x7B7 => Some(4),
                0x9A9 => Some(6),
                0xDF9 => Some(2),
                0x2B2F => Some(3),
                0x2D32 => Some(7),
                0x403B => Some(5),
                _ => None,
            },
            9 => Some(8),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TemperEffectRule {
    pub effect_id: u16,
    pub group_key: u16,
    pub scale_col: u16,
    pub val_base: i16,
    pub val_lo: i16,
    pub val_hi: i16,
    #[serde(default)]
    pub sec_scale_col: u16,
    #[serde(default)]
    pub sec_val_base: i16,
    #[serde(default)]
    pub sec_val_lo: i16,
    #[serde(default)]
    pub sec_val_hi: i16,
    pub flags: u32,
    pub sub_flags: u32,
    pub rarity_mults: [f32; 6],
    /// Multipliers at `+0x44, +0x48, +0x4C, +0x50` (difficulty 1/2, 3, 4, 5).
    pub diff_mults: [f32; 4],
    pub progress_gate: u16,
    pub area_key: u16,
    /// Sparse non-zero `(column, weight)` pairs from `+0x58 + 2*col` (`col in 0..64`).
    pub col_weights: Vec<(u8, u16)>,
}

impl TemperEffectRule {
    pub fn is_star_row(&self) -> bool {
        (self.sub_flags & 0x08) != 0
    }

    pub fn is_upper_roll(&self) -> bool {
        (self.sub_flags & 0x10) != 0
    }

    pub fn weight_for_col(&self, col: u16) -> u16 {
        if col >= 64 {
            return 0;
        }
        let target = col as u8;
        self.col_weights
            .iter()
            .find(|&&(c, _)| c == target)
            .map(|&(_, w)| w)
            .unwrap_or(0)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TemperGroupRule {
    pub group_key: u16,
    pub category: u16,
    pub conflict_lo: u32,
    pub conflict_hi: u32,
    pub manual_cost: u32,
    pub smith_disabled: bool,
}

impl TemperGroupRule {
    pub fn conflicts_with(&self, other: &Self) -> bool {
        self.group_key == other.group_key
            || (self.conflict_lo & other.conflict_lo) != 0
            || (self.conflict_hi & other.conflict_hi) != 0
    }

    pub fn masks_overlap(&self, other: &Self) -> bool {
        (self.conflict_lo & other.conflict_lo) != 0 || (self.conflict_hi & other.conflict_hi) != 0
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TemperCategoryRule {
    pub cat_id: u16,
    pub rarity_caps: [u16; 6],
    /// Per-`cap_column` (`0..10`) item category caps (`a03[307]` `+38 + 6*col`).
    pub col_caps: [u16; 10],
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TemperRarityRule {
    pub roll_lo: u32,
    pub roll_hi: u32,
}

/// Compact offline rule bundle shared by Soul Core reroll and Equipment tempering planners.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TemperRules {
    pub game_build: String,
    pub items: Vec<TemperItemRule>,
    /// Preserves exact native `a03[901]` row order (excluding row 0).
    pub effects: Vec<TemperEffectRule>,
    pub groups: HashMap<u16, TemperGroupRule>,
    pub categories: Vec<TemperCategoryRule>,
    pub level_curve: Vec<[u16; 5]>,
    pub rarity_rolls: Vec<TemperRarityRule>,
    #[serde(skip)]
    item_idx_by_id: HashMap<u16, usize>,
    #[serde(skip)]
    effect_idx_by_id: HashMap<u16, usize>,
    #[serde(skip)]
    all_fixed_set_effects: HashSet<u16>,
}

impl TemperRules {
    fn rebuild_indices(&mut self) {
        self.item_idx_by_id = self
            .items
            .iter()
            .enumerate()
            .map(|(i, it)| (it.item_id, i))
            .collect();
        self.effect_idx_by_id = self
            .effects
            .iter()
            .enumerate()
            .map(|(i, e)| (e.effect_id, i))
            .collect();
        self.all_fixed_set_effects = self
            .items
            .iter()
            .filter_map(|it| (it.set_effect != 0).then_some(it.set_effect))
            .collect();
    }

    pub fn item(&self, item_id: u16) -> Option<&TemperItemRule> {
        self.item_idx_by_id
            .get(&item_id)
            .and_then(|&i| self.items.get(i))
    }

    pub fn effect(&self, effect_id: u16) -> Option<&TemperEffectRule> {
        self.effect_idx_by_id
            .get(&effect_id)
            .and_then(|&i| self.effects.get(i))
    }

    pub fn group(&self, group_key: u16) -> Option<&TemperGroupRule> {
        self.groups.get(&group_key)
    }

    pub fn is_any_fixed_set_effect(&self, effect_id: u16) -> bool {
        self.all_fixed_set_effects.contains(&effect_id)
    }

    pub fn category_caps(&self, rarity: u8, cap_col: usize) -> [u16; CATEGORY_CAPACITY_SLOTS] {
        let mut caps = [u16::MAX; CATEGORY_CAPACITY_SLOTS];
        let r = usize::from(rarity).min(5);
        for c in &self.categories {
            let key = usize::from(c.cat_id);
            if key < CATEGORY_CAPACITY_SLOTS {
                let rar_cap = c.rarity_caps[r];
                let col_cap = c.col_caps.get(cap_col).copied().unwrap_or(0);
                caps[key] = if c.cat_id == 0x1A {
                    rar_cap
                } else {
                    rar_cap.min(col_cap)
                };
            }
        }
        caps
    }

    /// Compute normalized integer effect value matching native `equipment_effect_value`.
    pub fn compute_effect_value(
        &self,
        eff: &TemperEffectRule,
        roll: u8,
        stored_level: u16,
        rarity: u8,
        secondary: bool,
    ) -> i32 {
        let value_level = stored_level.min(200) + if rarity >= 5 { 10 } else { 0 };
        let curve_idx = usize::from(value_level).min(self.level_curve.len().saturating_sub(1));
        let curve = self
            .level_curve
            .get(curve_idx)
            .copied()
            .unwrap_or([1000; 5]);
        let scale = |col: u16| -> f32 {
            curve
                .get(usize::from(col))
                .copied()
                .map(|v| f32::from(v) * 0.001)
                .unwrap_or(1.0)
        };
        let t = f32::from(roll) * 0.01;
        let pct = if eff.is_upper_roll() {
            ((f32::from(roll) - 80.0) / 20.0).max(0.0)
        } else {
            t
        };
        let mut v = (f32::from(eff.val_base)
            + scale(eff.scale_col)
                * (f32::from(eff.val_lo) + (f32::from(eff.val_hi) - f32::from(eff.val_lo)) * pct))
            as i32;
        if secondary {
            let extra = (scale(eff.sec_scale_col)
                * (f32::from(eff.sec_val_lo)
                    + (f32::from(eff.sec_val_hi) - f32::from(eff.sec_val_lo)) * t)
                + f32::from(eff.sec_val_base)) as i32;
            v = v.saturating_add(extra);
        }
        v
    }

    pub fn to_compressed_json(&self) -> Result<Vec<u8>, CatalogError> {
        let json = serde_json::to_vec(self)
            .map_err(|e| CatalogError::MissingTable(format!("serialize temper_rules: {e}")))?;
        let mut enc = GzEncoder::new(Vec::new(), Compression::best());
        enc.write_all(&json).map_err(|e| CatalogError::Decompress {
            archive: "temper_rules".into(),
            index: 0,
            message: e.to_string(),
        })?;
        enc.finish().map_err(|e| CatalogError::Decompress {
            archive: "temper_rules".into(),
            index: 0,
            message: e.to_string(),
        })
    }

    pub fn from_compressed_json(bytes: &[u8]) -> Result<Self, CatalogError> {
        let mut dec = GzDecoder::new(bytes);
        let mut raw = Vec::new();
        dec.read_to_end(&mut raw).map_err(|e| CatalogError::Decompress {
            archive: "temper_rules".into(),
            index: 0,
            message: e.to_string(),
        })?;
        let mut rules: Self = serde_json::from_slice(&raw)
            .map_err(|e| CatalogError::MissingTable(format!("parse temper_rules: {e}")))?;
        rules.rebuild_indices();
        Ok(rules)
    }

    /// Load the latest bundled offline temper/reroll rules.
    pub fn load_embedded_default() -> Result<Self, CatalogError> {
        Self::load_embedded(crate::EmbeddedBuild::LATEST)
    }

    pub fn load_embedded(build: crate::EmbeddedBuild) -> Result<Self, CatalogError> {
        use crate::EmbeddedBuild::*;
        Self::from_compressed_json(match build {
            V3020 => include_bytes!("../data/temper_rules_v3020.json.gz"),
            V3110 => include_bytes!("../data/temper_rules_v3110.json.gz"),
        })
    }

    /// Extract offline temper/reroll rules from local `archive_03.bin`.
    pub fn load_from_archive_dir(archive_dir: &Path) -> Result<Self, CatalogError> {
        let a03_path = archive_dir.join("archive_03.bin");
        let a03 = fs::read(&a03_path).map_err(|e| CatalogError::Io {
            path: a03_path.display().to_string(),
            source: e,
        })?;
        Self::load_from_archive(&a03)
    }

    pub fn load_from_archive(a03: &[u8]) -> Result<Self, CatalogError> {
        let read_tbl = |idx, stride| rule_rows(a03, idx, stride);

        // 1. Items from a03[282] (stride 416): weapons(1,2), armor/accessory(3), soul core(9)
        let mut items = Vec::new();
        for r in read_tbl(282, 416)? {
            let item_type = r[0x182];
            let item_id = u16_le(&r, 0x152);
            if item_id != 0 && matches!(item_type, 1 | 2 | 3 | 9) {
                items.push(TemperItemRule {
                    item_id,
                    item_type,
                    family: u32_le(&r, 0x60),
                    item_flags: u32_le(&r, 0xB0),
                    set_effect: u16_le(&r, 0x154),
                    weight_col: u16_le(&r, 0x15C),
                    innates: [u16_le(&r, 0x158), u16_le(&r, 0x15A)],
                });
            }
        }

        // 2. Effects from a03[901] (stride 216), preserving exact native row order (skip row 0)
        let mut effects = Vec::new();
        for r in read_tbl(901, 216)?.into_iter().skip(1) {
            let effect_id = u16_le(&r, 0x00);
            if effect_id == 0 {
                continue;
            }
            let mut col_weights = Vec::new();
            for col in 0..64u8 {
                let w = u16_le(&r, 0x58 + 2 * usize::from(col));
                if w != 0 {
                    col_weights.push((col, w));
                }
            }
            effects.push(TemperEffectRule {
                effect_id,
                group_key: u16_le(&r, 0x02),
                scale_col: u16_le(&r, 0x06),
                val_base: i16_le(&r, 0x08),
                val_lo: i16_le(&r, 0x0A),
                val_hi: i16_le(&r, 0x0C),
                sec_scale_col: u16_le(&r, 0x14),
                sec_val_base: i16_le(&r, 0x16),
                sec_val_lo: i16_le(&r, 0x18),
                sec_val_hi: i16_le(&r, 0x1A),
                flags: u32_le(&r, 0x1C),
                sub_flags: u32_le(&r, 0x20),
                rarity_mults: std::array::from_fn(|i| f32_le(&r, 0x28 + 4 * i)),
                diff_mults: [
                    f32_le(&r, 0x44),
                    f32_le(&r, 0x48),
                    f32_le(&r, 0x4C),
                    f32_le(&r, 0x50),
                ],
                progress_gate: u16_le(&r, 0x54),
                area_key: u16_le(&r, 0x56),
                col_weights,
            });
        }

        // 3. Groups from a03[329] (stride 112)
        let mut groups = HashMap::new();
        for r in read_tbl(329, 112)? {
            let group_key = u16_le(&r, 12);
            groups.entry(group_key).or_insert(TemperGroupRule {
                group_key,
                category: u16_le(&r, 36),
                conflict_lo: u32_le(&r, 84),
                conflict_hi: u32_le(&r, 88),
                manual_cost: u32_le(&r, 104),
                smith_disabled: r[109] == 1,
            });
        }

        // 4. Categories from a03[307] (stride 108)
        let categories = read_tbl(307, 108)?
            .into_iter()
            .map(|r| TemperCategoryRule {
                cat_id: u16_le(&r, 8),
                rarity_caps: std::array::from_fn(|i| u16_le(&r, 24 + 2 * i)),
                col_caps: std::array::from_fn(|c| u16_le(&r, 38 + 6 * c)),
            })
            .collect();

        // 5. Level curve from a03[918] (stride 10)
        let level_curve = read_tbl(918, 10)?
            .into_iter()
            .map(|r| std::array::from_fn(|i| u16_le(&r, 2 * i)))
            .collect();

        // 6. Rarity rolls from a03[66] (stride 248)
        let rarity_rolls = read_tbl(66, 248)?
            .into_iter()
            .map(|r| TemperRarityRule {
                roll_lo: u32_le(&r, 0x1C),
                roll_hi: u32_le(&r, 0x20),
            })
            .collect();

        let mut rules = Self {
            game_build: "本地游戏归档".to_owned(),
            items,
            effects,
            groups,
            categories,
            level_curve,
            rarity_rolls,
            item_idx_by_id: HashMap::new(),
            effect_idx_by_id: HashMap::new(),
            all_fixed_set_effects: HashSet::new(),
        };
        rules.rebuild_indices();
        Ok(rules)
    }
}
