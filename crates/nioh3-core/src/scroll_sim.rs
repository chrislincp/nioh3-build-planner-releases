//! Deterministic read-only Nioh 3 Picture Scroll reroll, painting (`添画`), and
//! finishing touches (`画龙点睛`) simulator for PC `v3.0.2.0` (`Build 27435997`).
//!
//! Licensed under GPL-3.0. Reroll seeding, candidate weighting/filtering, value
//! normalization, painting (`添画`), and finishing touches (`画龙点睛`) rules are
//! adapted from `Master-Bayesian/Nioh3-Scroll-Generator` (GPL-3.0) and verified
//! against live PC `v3.0.2.0` save captures (`S0_before` / `S1_unlocked` / `S2_A1`
//! / `S3_A2` / `S3_B2`) with 100% zero-deviation parity.

use crate::lfmb::{rule_rows, CatalogError, GameCatalog};
use crate::parser::{InventoryItem, ItemLocation};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::io::{Read, Write};
use std::path::Path;

pub const SCROLL_RULES_BUILD: &str = crate::LATEST_RULES_BUILD;
pub const DISPLAY_SEED_MASK: u32 = 0x0FFF_FFFF;
pub const SPECIAL_POOL_TAIL_BIT: u32 = 1;
pub const FINISHED_FLAG_BIT: u32 = 0x1000_0000;
pub const PAINTED_FLAG_BIT: u32 = 0x2000_0000;
pub const UNFINISHED_MASTERPIECE_EID: u32 = 1;

fn u16_le(b: &[u8], o: usize) -> u16 {
    u16::from_le_bytes(b[o..o + 2].try_into().unwrap())
}
fn i16_le(b: &[u8], o: usize) -> i16 {
    i16::from_le_bytes(b[o..o + 2].try_into().unwrap())
}
fn u32_le(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}
fn i32_le(b: &[u8], o: usize) -> i32 {
    i32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}
fn f32_le(b: &[u8], o: usize) -> f32 {
    f32::from_bits(u32_le(b, o))
}

/// Native LCG stream (`state = state * 69069 + 1 mod 2^32`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LcgStream {
    state: u32,
}

impl LcgStream {
    pub fn new(seed: u32) -> Self {
        Self { state: seed }
    }
    pub fn state(&self) -> u32 {
        self.state
    }
    pub fn high_word(&mut self) -> u32 {
        self.state = self.state.wrapping_mul(69069).wrapping_add(1);
        self.state >> 16
    }
    pub fn index(&mut self, len: u32) -> u32 {
        if len <= 1 {
            self.high_word();
            return 0;
        }
        (((self.high_word() as f32) * (1.0_f32 / 65536.0_f32) * (len as f32)) as u32).min(len - 1)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScrollItemRule {
    pub item_id: u16,
    pub school: u32,
    pub default_weight_col: u16,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScrollEffectRule {
    pub effect_id: u16,
    pub group_key: u16,
    pub scale_col: u16,
    pub val_base: i16,
    pub val_lo: i16,
    pub val_hi: i16,
    pub flags: u32,
    pub sub_flags: u8,
    pub rarity_mults: [f32; 6],
    pub ng_mults: [f32; 3],
    pub mode_word: u16,
    pub progress_need: u16,
    pub selector_key: u16,
    pub weights_59_62: [u16; 4],
}

impl ScrollEffectRule {
    pub fn is_star_row(&self) -> bool {
        (self.sub_flags & 0x08) != 0
    }
    pub fn is_upper_roll(&self) -> bool {
        (self.sub_flags & 0x10) != 0
    }
    pub fn is_dlc2_tier(&self) -> bool {
        (self.sub_flags & 0x20) != 0
    }
    pub fn is_special_pool(&self) -> bool {
        (self.flags & 0x0400) != 0
    }
    pub fn is_grace_row(&self) -> bool {
        (self.flags & 0x02) != 0
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScrollGroupRule {
    pub group_key: u16,
    pub set_id: u32,
    pub category: u16,
    pub conflict_lo: u32,
    pub conflict_hi: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CategoryCapRule {
    pub cat_id: u16,
    pub rarity_caps: [u16; 6],
    pub max_cap: u16,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RarityRollRule {
    pub roll_lo: u32,
    pub roll_hi: u32,
    pub base_slots: u32,
}

/// Compact offline rule bundle extracted from `archive_03.bin`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScrollRules {
    pub game_build: String,
    pub scroll_items: Vec<ScrollItemRule>,
    pub effects: Vec<ScrollEffectRule>,
    pub groups: HashMap<u16, ScrollGroupRule>,
    pub categories: Vec<CategoryCapRule>,
    pub level_curve: Vec<[u16; 5]>,
    pub rarity_rolls: Vec<RarityRollRule>,
    pub selector_headers: Vec<(u8, u8)>,
    pub modes_original: Vec<(u8, u8)>,
    pub modes_expanded: Vec<(u8, u8)>,
    pub params: HashMap<u32, f32>,
    #[serde(skip)]
    effect_idx_by_id: HashMap<u16, usize>,
}

impl ScrollRules {
    fn rebuild_index(&mut self) {
        self.effect_idx_by_id = self
            .effects
            .iter()
            .enumerate()
            .map(|(i, e)| (e.effect_id, i))
            .collect();
    }

    pub fn effect(&self, effect_id: u16) -> Option<&ScrollEffectRule> {
        self.effect_idx_by_id
            .get(&effect_id)
            .and_then(|&i| self.effects.get(i))
    }

    pub fn group(&self, group_key: u16) -> Option<&ScrollGroupRule> {
        self.groups.get(&group_key)
    }

    pub fn to_compressed_json(&self) -> Result<Vec<u8>, CatalogError> {
        let json = serde_json::to_vec(self)
            .map_err(|e| CatalogError::MissingTable(format!("serialize scroll_rules: {e}")))?;
        let mut enc = GzEncoder::new(Vec::new(), Compression::best());
        enc.write_all(&json).map_err(|e| CatalogError::Decompress {
            archive: "scroll_rules".into(),
            index: 0,
            message: e.to_string(),
        })?;
        enc.finish().map_err(|e| CatalogError::Decompress {
            archive: "scroll_rules".into(),
            index: 0,
            message: e.to_string(),
        })
    }

    pub fn from_compressed_json(bytes: &[u8]) -> Result<Self, CatalogError> {
        let mut dec = GzDecoder::new(bytes);
        let mut raw = Vec::new();
        dec.read_to_end(&mut raw).map_err(|e| CatalogError::Decompress {
            archive: "scroll_rules".into(),
            index: 0,
            message: e.to_string(),
        })?;
        let mut rules: Self = serde_json::from_slice(&raw)
            .map_err(|e| CatalogError::MissingTable(format!("parse scroll_rules: {e}")))?;
        rules.rebuild_index();
        Ok(rules)
    }

    /// Load the latest bundled offline scroll rules.
    pub fn load_embedded_default() -> Result<Self, CatalogError> {
        Self::load_embedded(crate::EmbeddedBuild::LATEST)
    }

    pub fn load_embedded(build: crate::EmbeddedBuild) -> Result<Self, CatalogError> {
        use crate::EmbeddedBuild::*;
        Self::from_compressed_json(match build {
            V3020 => include_bytes!("../data/scroll_rules_v3020.json.gz"),
            V3110 => include_bytes!("../data/scroll_rules_v3110.json.gz"),
        })
    }

    /// Extract exact scroll reroll / painting / finishing rules from local `archive_03.bin`.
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

        // 1. Scroll items from a03[282] (stride 416)
        let mut scroll_items = Vec::new();
        for r in read_tbl(282, 416)? {
            if r[0x15C] == 0x3B {
                scroll_items.push(ScrollItemRule {
                    item_id: u16_le(&r, 0x152),
                    school: u32_le(&r, 0xB0),
                    default_weight_col: u16_le(&r, 348),
                });
            }
        }

        // 2. Effects from a03[901] (stride 216), preserving exact row order (skipping row 0)
        let mut effects = Vec::new();
        for r in read_tbl(901, 216)?.into_iter().skip(1) {
            let weights_59_62 = [
                u16_le(&r, 0xCE),
                u16_le(&r, 0xD0),
                u16_le(&r, 0xD2),
                u16_le(&r, 0xD4),
            ];
            let flags = u32_le(&r, 0x1C);
            if weights_59_62.iter().any(|&w| w != 0) || (flags & 0x02) != 0 {
                effects.push(ScrollEffectRule {
                    effect_id: u16_le(&r, 0x00),
                    group_key: u16_le(&r, 0x02),
                    scale_col: u16_le(&r, 0x06),
                    val_base: i16_le(&r, 0x08),
                    val_lo: i16_le(&r, 0x0A),
                    val_hi: i16_le(&r, 0x0C),
                    flags,
                    sub_flags: r[0x20],
                    rarity_mults: std::array::from_fn(|i| f32_le(&r, 40 + 4 * i)),
                    ng_mults: [f32_le(&r, 68), f32_le(&r, 72), f32_le(&r, 76)],
                    mode_word: u16_le(&r, 80),
                    progress_need: u16_le(&r, 84),
                    selector_key: u16_le(&r, 86),
                    weights_59_62,
                });
            }
        }

        // 3. Groups from a03[329] (stride 112)
        let mut groups = HashMap::new();
        for r in read_tbl(329, 112)? {
            let group_key = u16_le(&r, 12);
            groups.insert(
                group_key,
                ScrollGroupRule {
                    group_key,
                    set_id: u32_le(&r, 8),
                    category: u16_le(&r, 36),
                    conflict_lo: u32_le(&r, 84),
                    conflict_hi: u32_le(&r, 88),
                },
            );
        }

        // 4. Categories from a03[307] (stride 108)
        let categories = read_tbl(307, 108)?
            .into_iter()
            .map(|r| CategoryCapRule {
                cat_id: u16_le(&r, 8),
                rarity_caps: std::array::from_fn(|i| u16_le(&r, 24 + 2 * i)),
                max_cap: u16_le(&r, 92),
            })
            .collect();

        // 5. Level curve from a03[918] (stride 10)
        let level_curve = read_tbl(918, 10)?
            .into_iter()
            .map(|r| std::array::from_fn(|i| u16_le(&r, 2 * i)))
            .collect();

        // 6. Rarity roll from a03[66] (stride 248)
        let rarity_rolls = read_tbl(66, 248)?
            .into_iter()
            .map(|r| RarityRollRule {
                roll_lo: u32_le(&r, 28),
                roll_hi: u32_le(&r, 32),
                base_slots: u32_le(&r, 76),
            })
            .collect();

        // 7. Selector headers & modes
        let selector_headers = read_tbl(353, 20)?
            .into_iter()
            .map(|r| (r[16], r[17]))
            .collect();
        let modes_original = read_tbl(942, 32)?
            .into_iter()
            .map(|r| (r[24], r[25]))
            .collect();
        let modes_expanded = read_tbl(888, 32)?
            .into_iter()
            .map(|r| (r[24], r[25]))
            .collect();

        // 8. Optional multiplier keys needed for scroll math
        const WANTED_KEYS: &[u32] = &[
            0x3AA3, 0x3BC3, 0x3472, 0xD56F, 0xAA65, 0x60CB, 0x32E1, 0x3534, 0x0415, 0xA6D1,
        ];
        let mut params = HashMap::new();
        for ord in [1449, 616, 1336, 934, 1484, 1022, 1079, 958, 1473] {
            for r in read_tbl(ord, 32)? {
                let key = u32_le(&r, 20);
                if WANTED_KEYS.contains(&key) {
                    let base = i32_le(&r, 16) as f32;
                    let mult = f32_le(&r, 24);
                    params.insert(key, base * mult);
                }
            }
        }

        let mut rules = Self {
            game_build: "本地游戏归档".to_owned(),
            scroll_items,
            effects,
            groups,
            categories,
            level_curve,
            rarity_rolls,
            selector_headers,
            modes_original,
            modes_expanded,
            params,
            effect_idx_by_id: HashMap::new(),
        };
        rules.rebuild_index();
        Ok(rules)
    }

    pub fn param(&self, key: u32) -> Result<f32, String> {
        self.params
            .get(&key)
            .copied()
            .ok_or_else(|| format!("missing scroll param key {key:#06x}"))
    }

    pub fn playthrough(item_id: u16) -> Result<u8, String> {
        match item_id {
            0x1E82 => Ok(1),
            0x516D => Ok(2),
            0xE604 => Ok(3),
            0xDD82 | 0xD523 => Ok(4),
            _ => Err(format!("未知绘卷 item_id {item_id:#06x}")),
        }
    }

    pub fn value_level(grade: u8, stored_level: u16) -> u16 {
        stored_level.min(200) + if grade == 5 { 10 } else { 0 }
    }

    pub fn capacities(&self, grade: u8) -> [u8; 32] {
        let mut caps = [0u8; 32];
        let g = (grade as usize).min(5);
        for c in &self.categories {
            let idx = c.cat_id as usize;
            if idx < 32 {
                let n = c.rarity_caps[g];
                caps[idx] = if idx == 26 { n } else { n.min(c.max_cap) } as u8;
            }
        }
        caps
    }

    pub fn mode_from_seed(&self, revision: u8, seed: u32) -> Result<u8, String> {
        let rev = if revision == 0 { 2 } else { revision };
        let (modes, th_key) = match rev {
            1 => (&self.modes_original, 0x3AA3),
            2 => (&self.modes_expanded, 0x3BC3),
            _ => return Err(format!("未知绘卷版本 revision={rev}")),
        };
        let th = self.param(th_key)? as u32;
        let s = ((seed & 0x01E3_C78F) << 3) | ((seed >> 4) & 0x00E1_C387);
        let mut rng = LcgStream::new(s);
        let cls = if rng.index(10_000) < th {
            2
        } else {
            u8::from(rng.index(2) == 0)
        };
        let cands: Vec<u8> = modes.iter().filter(|&&(_, c)| c == cls).map(|&(m, _)| m).collect();
        if cands.is_empty() {
            return Err("no matching scroll mode".into());
        }
        let idx = rng.index(cands.len() as u32) as usize;
        Ok(cands[idx])
    }

    pub fn weight_column(&self, item_id: u16, mode: u8, reveal: bool) -> Result<u16, String> {
        let &(_, flags) = self
            .selector_headers
            .iter()
            .find(|&&(m, _)| m == mode)
            .ok_or_else(|| format!("unknown scroll mode {mode}"))?;
        if (flags & 1) != 0 {
            Ok(61 + u16::from(reveal))
        } else if reveal {
            Ok(60)
        } else {
            let item = self
                .scroll_items
                .iter()
                .find(|it| it.item_id == item_id)
                .ok_or_else(|| format!("unknown scroll item {item_id:#06x}"))?;
            Ok(item.default_weight_col)
        }
    }

    pub fn groups_conflict(&self, a: u16, b: u16) -> bool {
        if a == b {
            return true;
        }
        let (Some(ga), Some(gb)) = (self.groups.get(&a), self.groups.get(&b)) else {
            return false;
        };
        (ga.conflict_lo & gb.conflict_lo) != 0 || (ga.conflict_hi & gb.conflict_hi) != 0
    }

    pub fn effect_weight(&self, eff: &ScrollEffectRule, col: u16, ng: u8, rarity: u8) -> u32 {
        if !(59..=62).contains(&col) {
            return 0;
        }
        let g = if (rarity as usize) < 6 {
            eff.rarity_mults[rarity as usize]
        } else {
            1.0
        };
        let mult = match ng {
            3 => eff.ng_mults[1],
            4.. => eff.ng_mults[2],
            _ => eff.ng_mults[0],
        };
        let w_raw = eff.weights_59_62[(col - 59) as usize];
        ((mult * g) * (100 * u32::from(w_raw)) as f32) as u32
    }

    pub fn roll_percentile(&self, grade: u8, rng: &mut LcgStream) -> Result<u8, String> {
        let j = rng.index(46);
        let k = rng.index(46);
        let rr = self
            .rarity_rolls
            .get(grade as usize)
            .ok_or_else(|| format!("invalid scroll grade {grade}"))?;
        let sum = j + k + if j == k { 10 } else { 0 };
        Ok((rr.roll_lo as f32 + ((rr.roll_hi - rr.roll_lo) * sum) as f32 / 100.0_f32) as u8)
    }

    pub fn scale(&self, col: u16, level: u16) -> u16 {
        if col >= 5 || (level as usize) >= self.level_curve.len() {
            return 0;
        }
        self.level_curve[level as usize][col as usize]
    }

    pub fn normalize_value(&self, eff: &ScrollEffectRule, roll: u8, value_level: u16) -> i32 {
        let roll = roll.min(100);
        let t = (roll as f32) * 0.01_f32;
        if eff.is_upper_roll() && roll < 80 {
            i32::from(eff.val_base)
        } else {
            let tt = if eff.is_upper_roll() {
                ((roll - 80) as f32) / 20.0_f32
            } else {
                t
            };
            let sc = self.scale(eff.scale_col, value_level) as f32 * 0.001_f32;
            let span = f32::from(eff.val_lo) + f32::from(eff.val_hi - eff.val_lo) * tt;
            (f32::from(eff.val_base) + sc * span) as i32
        }
    }

    pub fn value_range(&self, eff: &ScrollEffectRule, grade: u8, stored_level: u16) -> (i32, i32) {
        let vl = Self::value_level(grade, stored_level);
        let (lo_r, hi_r) = self
            .rarity_rolls
            .get(grade as usize)
            .map(|r| (r.roll_lo as u8, r.roll_hi as u8))
            .unwrap_or((80, 100));
        let v_lo = self.normalize_value(eff, lo_r, vl);
        let v_hi = self.normalize_value(eff, hi_r, vl);
        (v_lo.min(v_hi), v_lo.max(v_hi))
    }

    pub fn possible_values(
        &self,
        eff: &ScrollEffectRule,
        grade: u8,
        stored_level: u16,
    ) -> BTreeSet<i32> {
        let vl = Self::value_level(grade, stored_level);
        let (lo_r, hi_r) = self
            .rarity_rolls
            .get(grade as usize)
            .map(|r| (r.roll_lo as u8, r.roll_hi as u8))
            .unwrap_or((80, 100));
        let mut vals = BTreeSet::new();
        for r in lo_r.min(hi_r)..=lo_r.max(hi_r) {
            vals.insert(self.normalize_value(eff, r, vl));
        }
        vals
    }

    pub fn max_slots_with_painting(&self, grade: u8) -> usize {
        self.rarity_rolls
            .get(grade as usize)
            .map(|r| r.base_slots as usize + usize::from(grade >= 4))
            .unwrap_or(5)
    }

    pub fn candidates_pool(
        &self,
        item_id: u16,
        grade: u8,
        col: u16,
        old_eid: Option<u16>,
        prior_groups: &[u16],
        caps: &[u8; 32],
        special_pool: bool,
    ) -> Result<Vec<(u16, u32)>, String> {
        let ng = Self::playthrough(item_id)?;
        let school = self
            .scroll_items
            .iter()
            .find(|it| it.item_id == item_id)
            .map(|it| it.school)
            .ok_or_else(|| format!("unknown scroll item {item_id:#06x}"))?;
        let mut pool = Vec::with_capacity(96);
        'row: for eff in &self.effects {
            if !eff.weights_59_62.iter().any(|&w| w != 0) {
                continue;
            }
            if Some(eff.effect_id) == old_eid
                || (eff.flags & 64) == 0
                || eff.is_special_pool() != special_pool
                || ((eff.flags & 4) != 0 && (school & 2048) == 0)
                || ((eff.flags & 8) != 0 && (school & 4096) == 0)
            {
                continue;
            }
            let Some(grp) = self.groups.get(&eff.group_key) else {
                continue;
            };
            if (grp.category as usize) >= 32 || caps[grp.category as usize] == 0 {
                continue;
            }
            for &pg in prior_groups {
                if self.groups_conflict(eff.group_key, pg) {
                    continue 'row;
                }
            }
            let w = self.effect_weight(eff, col, ng, grade);
            if w != 0 {
                pool.push((eff.effect_id, w));
            }
        }
        Ok(pool)
    }

    /// Evaluate painting (`添画`) ticket for a given seed and pity counter (`+0x32`).
    pub fn painting_ticket(&self, seed: u32, pity: u8) -> Result<PaintingTicket, String> {
        let base = self.param(0xD56F)? * 0.01_f32;
        let step = self.param(0xAA65)? * 0.01_f32;
        let cap = self.param(0x3472)? * 0.01_f32;
        let threshold = (10000.0_f32 * cap.min(base + f32::from(pity) * step)) as u32;
        let mut rng = LcgStream::new(!(seed & DISPLAY_SEED_MASK));
        for _ in 0..pity {
            rng.high_word();
        }
        let draw = rng.index(10_000);
        Ok(PaintingTicket {
            pity,
            draw,
            threshold,
            success: draw < threshold,
        })
    }

    /// Predict how many post-unlock clears from current `pity` until painting (`添画`) succeeds.
    /// Counts eligible attempts only, including the successful one.
    pub fn clears_until_painting(&self, seed: u32, current_pity: u8) -> Result<u8, String> {
        let base = self.param(0xD56F)? * 0.01_f32;
        let step = self.param(0xAA65)? * 0.01_f32;
        let cap = self.param(0x3472)? * 0.01_f32;
        let mut rng = LcgStream::new(!(seed & DISPLAY_SEED_MASK));
        for _ in 0..current_pity {
            rng.high_word();
        }
        for offset in 0..=16u8 {
            let p = current_pity.saturating_add(offset);
            let threshold = (10000.0_f32 * cap.min(base + f32::from(p) * step)) as u32;
            let draw = rng.index(10_000);
            if draw < threshold {
                return Ok(offset + 1);
            }
        }
        Err("未能在添画判定范围内找到成功轮次".into())
    }

    /// Predict finishing touches (`画龙点睛`) 1-based success attempt count from zero pity.
    pub fn finishing_ticket(&self, seed: u32) -> Result<Option<u16>, String> {
        self.clears_until_finishing(seed, 0)
    }

    /// Evaluate a single finishing touches (`画龙点睛`) attempt at `pity`.
    pub fn finishing_step_ticket(&self, seed: u32, pity: u8) -> Result<PaintingTicket, String> {
        let base = self.param(0x60CB)? * 0.01_f32;
        let step = self.param(0x32E1)? * 0.01_f32;
        let cap = self.param(0x3534)? * 0.01_f32;
        let p = pity.min(100);
        let threshold = (cap.min(base + f32::from(p) * step) * 10000.0_f32) as u32;
        let mut rng = LcgStream::new(seed & DISPLAY_SEED_MASK);
        for _ in 0..p {
            rng.high_word();
        }
        let draw = rng.index(10_000);
        Ok(PaintingTicket {
            pity: p,
            draw,
            threshold,
            success: draw < threshold,
        })
    }

    /// Predict how many clears from `current_pity` until finishing touches (`画龙点睛`) succeeds.
    /// Returns 1-based relative clears needed (1 = next clear succeeds).
    pub fn clears_until_finishing(&self, seed: u32, current_pity: u8) -> Result<Option<u16>, String> {
        let base = self.param(0x60CB)? * 0.01_f32;
        let step = self.param(0x32E1)? * 0.01_f32;
        let cap = self.param(0x3534)? * 0.01_f32;
        let start_p = current_pity.min(100);
        let mut rng = LcgStream::new(seed & DISPLAY_SEED_MASK);
        for _ in 0..start_p {
            rng.high_word();
        }
        for offset in 0..=(100u8.saturating_sub(start_p)) {
            let p = start_p.saturating_add(offset);
            let threshold = (cap.min(base + f32::from(p) * step) * 10000.0_f32) as u32;
            if rng.index(10_000) < threshold {
                return Ok(Some(u16::from(offset) + 1));
            }
        }
        Ok(None)
    }

    /// Grace mode mask for `0x2504E44`: Calamity (`0xD523`) forces bit 28 -> mask 2 or 4; others -> 1.
    pub fn grace_mask(item_id: u16, seed: u32) -> u8 {
        if item_id == 0xD523 {
            if (seed & (1 << 29)) != 0 {
                4
            } else {
                2
            }
        } else {
            1
        }
    }

    fn finishing_grade(grade: u8, revision: u8) -> u8 {
        (grade + 1).min(if revision > 1 { 5 } else { 4 })
    }

    /// Build the exact Grace pool for `0x2504E44` at `target_grade` (4 or 5) and predict the resulting Grace.
    pub fn predict_finishing_grace(
        &self,
        item_id: u16,
        seed: u32,
        current_grade: u8,
        revision: u8,
    ) -> Result<(u8, u16, u16), String> {
        let ng = Self::playthrough(item_id)?;
        let new_grade = Self::finishing_grade(current_grade, revision);
        let mask = u16::from(Self::grace_mask(item_id, seed));
        let mut pool: Vec<(u16, u32)> = Vec::new();
        for eff in &self.effects {
            if (eff.flags & 0x02) == 0 {
                continue;
            }
            if (eff.mode_word & mask & 7) == 0 {
                continue;
            }
            let ng_mult = match ng {
                3 => eff.ng_mults[1],
                4 => eff.ng_mults[2],
                _ => eff.ng_mults[0],
            };
            let rar_mult = *eff.rarity_mults.get(new_grade as usize).unwrap_or(&0.0);
            let w = (ng_mult * rar_mult * 1000.0_f32) as u32;
            if w > 0 {
                pool.push((eff.effect_id, w));
            }
        }
        let mut rng = LcgStream::new(seed & DISPLAY_SEED_MASK);
        let chosen_id = draw_weighted(&pool, &mut rng)?;
        let eff = self
            .effect(chosen_id)
            .ok_or_else(|| format!("missing finishing grace effect {chosen_id:#06x}"))?;
        Ok((new_grade, chosen_id, eff.group_key))
    }

    /// 观星与配装共用候选规则，配装只需要目标组的数值，无需生成全量展示文案。
    pub(crate) fn eligible_effects_for_scroll(
        &self,
        item_id: u16,
        grade: u8,
        has_special_slot: bool,
    ) -> Result<impl Iterator<Item = &ScrollEffectRule>, String> {
        let ng = Self::playthrough(item_id)?;
        let school = self
            .scroll_items
            .iter()
            .find(|it| it.item_id == item_id)
            .map(|it| it.school)
            .ok_or_else(|| format!("unknown scroll item {item_id:#06x}"))?;

        Ok(self.effects.iter().filter(move |eff| {
            eff.weights_59_62.iter().any(|&w| w != 0)
                && eff.flags & 64 != 0
                && (!eff.is_special_pool() || has_special_slot)
                && (eff.flags & 4 == 0 || school & 2048 != 0)
                && (eff.flags & 8 == 0 || school & 4096 != 0)
                && self.effect_weight(eff, 60, ng, grade) > 0
                && self.groups.contains_key(&eff.group_key)
        }))
    }

    /// List all unique eligible target affixes (grouped by prefix) for a given scroll.
    pub fn eligible_targets_for_scroll(
        &self,
        item_id: u16,
        grade: u8,
        level: u16,
        has_special_slot: bool,
        catalog: &GameCatalog,
    ) -> Result<Vec<ScrollPoolOption>, String> {
        self.target_options(item_id, &[grade], level, has_special_slot, catalog)
    }

    /// Include the discrete values of both grades. Actual per-round draws
    /// still use the grade at the instant of the draw.
    pub fn planning_targets(
        &self,
        state: &ScrollSimState,
        forecast: &ScrollForecast,
        catalog: &GameCatalog,
    ) -> Result<Vec<ScrollPoolOption>, String> {
        let upgraded = forecast.finishing_new_rarity.unwrap_or(state.rarity);
        let grades = [state.rarity, upgraded];
        self.target_options(
            state.item_id,
            if upgraded == state.rarity { &grades[..1] } else { &grades },
            state.level,
            state.has_special_pool_slot(),
            catalog,
        )
    }

    fn target_options(
        &self,
        item_id: u16,
        grades: &[u8],
        level: u16,
        has_special_slot: bool,
        catalog: &GameCatalog,
    ) -> Result<Vec<ScrollPoolOption>, String> {
        let mut by_prefix: HashMap<u16, ScrollPoolOption> = HashMap::new();
        let mut values_by_prefix: HashMap<u16, BTreeSet<i32>> = HashMap::new();
        for &grade in grades {
            for eff in self.eligible_effects_for_scroll(item_id, grade, has_special_slot)? {
                let Some(grp) = self.groups.get(&eff.group_key) else {
                    continue;
                };
                let (min_v, max_v) = self.value_range(eff, grade, level);
                values_by_prefix
                    .entry(eff.group_key)
                    .or_default()
                    .extend(self.possible_values(eff, grade, level));
                let tpl = catalog.effect_templates.get(&eff.group_key);
                let name = tpl
                    .map(|t| t.name.clone())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| format!("词条 {:#06X}", eff.group_key));
                let min_fmt = tpl
                    .map(|t| t.format_value(min_v.max(0) as u32))
                    .unwrap_or_else(|| min_v.to_string());
                let max_fmt = tpl
                    .map(|t| t.format_value(max_v.max(0) as u32))
                    .unwrap_or_else(|| max_v.to_string());

                by_prefix
                    .entry(eff.group_key)
                    .and_modify(|entry| {
                        if min_v < entry.min_raw_value {
                            entry.min_raw_value = min_v;
                            entry.min_formatted = min_fmt.clone();
                        }
                        if max_v > entry.max_raw_value {
                            entry.max_raw_value = max_v;
                            entry.max_formatted = max_fmt.clone();
                        }
                        entry.is_star |= eff.is_star_row();
                        entry.is_special_pool |= eff.is_special_pool();
                    })
                    .or_insert(ScrollPoolOption {
                        prefix: eff.group_key,
                        name,
                        category: grp.category,
                        conflict_lo: grp.conflict_lo,
                        conflict_hi: grp.conflict_hi,
                        min_raw_value: min_v,
                        max_raw_value: max_v,
                        min_formatted: min_fmt,
                        max_formatted: max_fmt,
                        values: Vec::new(),
                        is_star: eff.is_star_row(),
                        is_special_pool: eff.is_special_pool(),
                    });
            }
        }
        for (prefix, entry) in &mut by_prefix {
            if entry.min_raw_value < entry.max_raw_value {
                if let Some(raw_vals) = values_by_prefix.get(prefix) {
                    let tpl = catalog.effect_templates.get(prefix);
                    entry.values = raw_vals
                        .iter()
                        .map(|&raw_value| ScrollValueOption {
                            raw_value,
                            label: tpl
                                .map(|t| t.format_value(raw_value.max(0) as u32))
                                .unwrap_or_else(|| raw_value.to_string()),
                        })
                        .collect();
                }
            }
        }
        let mut out: Vec<ScrollPoolOption> = by_prefix.into_values().collect();
        out.sort_by(|a, b| {
            b.is_star
                .cmp(&a.is_star)
                .then_with(|| b.is_special_pool.cmp(&a.is_special_pool))
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok(out)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScrollValueOption {
    pub raw_value: i32,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScrollPoolOption {
    pub prefix: u16,
    pub name: String,
    pub category: u16,
    pub conflict_lo: u32,
    pub conflict_hi: u32,
    pub min_raw_value: i32,
    pub max_raw_value: i32,
    pub min_formatted: String,
    pub max_formatted: String,
    #[serde(default)]
    pub values: Vec<ScrollValueOption>,
    pub is_star: bool,
    pub is_special_pool: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ScrollSlotState {
    pub prefix: u16,
    pub raw_id: u32,
    pub raw_value: i32,
    pub roll: u8,
    pub meta_b9: u8,
    pub meta_b10: u8,
    pub tail_1: u32,
}

impl ScrollSlotState {
    pub const EMPTY: Self = Self {
        prefix: 0,
        raw_id: u32::MAX,
        raw_value: 0,
        roll: 0,
        meta_b9: 0,
        meta_b10: 0,
        tail_1: 0,
    };

    fn replaced_by(self, candidate: &CandidateEffect) -> Self {
        Self {
            prefix: candidate.prefix,
            raw_id: u32::from(candidate.effect_id),
            raw_value: candidate.raw_value,
            roll: candidate.roll,
            meta_b9: (self.meta_b9 & 0xC0) | (candidate.category & 0x3F),
            meta_b10: if candidate.is_star { 0x04 } else { 0 },
            tail_1: self.tail_1,
        }
    }

    pub(crate) fn group_key(&self, rules: &ScrollRules) -> u16 {
        u16::try_from(self.raw_id).ok()
            .and_then(|id| rules.effect(id))
            .map_or(self.prefix, |effect| effect.group_key)
    }

    pub fn is_empty(&self) -> bool {
        self.prefix == 0 || self.raw_id == 0 || self.raw_id == u32::MAX
    }
    pub fn is_fixed(&self) -> bool {
        (self.meta_b9 & 0x40) != 0
    }
    pub fn is_grace(&self) -> bool {
        (self.meta_b10 & 0x02) != 0
    }
    pub fn is_star(&self) -> bool {
        (self.meta_b10 & 0x04) != 0
    }
    pub fn is_special_pool(&self) -> bool {
        (self.tail_1 & SPECIAL_POOL_TAIL_BIT) != 0
    }
    pub fn category(&self) -> u8 {
        self.meta_b9 & 0x3F
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ScrollSimState {
    pub item_id: u16,
    pub level: u16,
    pub rarity: u8,
    pub revision: u8,
    pub seed: u32,
    pub counter: u16,
    pub pity: u8,
    pub remaining_attempts: u8,
    pub unlocked: bool,
    pub flags_u32: u32,
    pub slots: [ScrollSlotState; 7],
}

/// One-based rerolls after the unlock clear.
#[derive(Debug, Clone, Copy)]
pub struct ScrollForecast {
    pub finishing_clears_needed: Option<u16>,
    pub finishing_new_rarity: Option<u8>,
    pub painting_clears_needed: Option<u16>,
}

impl ScrollSimState {
    fn pending_masterpiece(&self) -> Option<usize> {
        self.unfinished_masterpiece_slot().filter(|_| !self.is_finished())
    }

    /// The unlock clear spends an attempt but never advances rerolls or either pity counter.
    /// Limit the fill to the fresh revision-2 masterpiece layout seen in paired saves.
    pub fn reroll_start(&self, rules: &ScrollRules) -> Result<Self, String> {
        let mut start = self.clone();
        if self.unlocked {
            return Ok(start);
        }
        start.unlocked = true;
        start.flags_u32 |= 0x0900_0000;
        start.remaining_attempts = start.remaining_attempts.saturating_sub(1);
        if self.revision != 2 || self.rarity != 4 || self.counter != 0 || self.pity != 0
            || self.is_painted() || self.pending_masterpiece() != Some(4) || self.slots[4].roll != 0
            || self.occupied_count() != 5 || self.slots[4].is_empty()
            || self.slots[..4].iter().any(|s| s.is_empty() || s.is_grace())
        {
            return Ok(start);
        }

        let mode = rules.mode_from_seed(self.revision, self.seed)?;
        let reveal = rules.weight_column(self.item_id, mode, true)?;
        let fill = rules.weight_column(self.item_id, mode, false)?;
        // First apply at most one star upgrade. For the fill, regenerate alternatives
        // against the updated layout at temporary R5. Only their exclusions survive.
        for (column, first) in [(reveal, true), (fill, false)] {
            let mut prior = Vec::with_capacity(4);
            for i in 0..4 {
                let old = start.slots[i];
                if old.is_fixed() {
                    continue;
                }
                let candidate = generate_slot_candidate(rules, &start, i, column, &prior, false)?;
                if first && !old.is_star() && candidate.is_star {
                    start.slots[i] = old.replaced_by(&candidate);
                    break;
                }
                prior.push(candidate.prefix);
            }
            if first {
                start.rarity = 5;
            } else {
                let added = generate_slot_candidate(rules, &start, 5, column, &prior, true)?;
                start.slots[5] = start.slots[4];
                start.slots[4] = ScrollSlotState::EMPTY.replaced_by(&added);
                start.rarity = self.rarity;
            }
        }
        Ok(start)
    }

    fn can_paint_at(&self, rules: &ScrollRules, grade: u8) -> bool {
        let occupied = self.occupied_count();
        !self.is_painted()
            && occupied < rules.max_slots_with_painting(grade)
            && self.slots.get(occupied).is_some_and(|s| s.is_empty())
    }

    pub fn forecast(&self, rules: &ScrollRules) -> Result<ScrollForecast, String> {
        if !self.unlocked {
            return self.reroll_start(rules)?.forecast(rules);
        }
        let finishing_clears_needed = match self.pending_masterpiece() {
            Some(slot) => rules.clears_until_finishing(self.seed, self.slots[slot].roll)?,
            None => None,
        };
        let finishing_new_rarity = finishing_clears_needed
            .map(|_| ScrollRules::finishing_grade(self.rarity, self.revision));
        // A pending masterpiece takes the entire clear, even when there is room.
        let wait = if self.pending_masterpiece().is_none() && self.can_paint_at(rules, self.rarity) {
            Some(0)
        } else {
            finishing_clears_needed.zip(finishing_new_rarity)
                .filter(|&(_, grade)| self.can_paint_at(rules, grade))
                .map(|(round, _)| round)
        };
        let painting_clears_needed = match wait {
            Some(n) => Some(n + u16::from(rules.clears_until_painting(self.seed, self.pity)?)),
            None => None,
        };
        Ok(ScrollForecast {
            finishing_clears_needed,
            finishing_new_rarity,
            painting_clears_needed,
        })
    }

    pub fn from_inventory_item(item: &InventoryItem) -> Result<Self, String> {
        if !matches!(item.location, ItemLocation::Scrolls) {
            return Err("所选物品不是绘卷".into());
        }
        let seed = item.scroll_seed.ok_or("存档快照缺少绘卷种子字段")?;
        let revision = item.scroll_revision.unwrap_or(2);
        let counter = item.scroll_clear_count.unwrap_or(0);
        let pity = item.scroll_pity.unwrap_or(0);
        let remaining_attempts = item.scroll_remaining_attempts.unwrap_or(0);
        let unlocked = item.scroll_unlocked.unwrap_or(false);
        let flags_u32 = item.scroll_raw_flags.unwrap_or(if item.scroll_painted == Some(true) {
            PAINTED_FLAG_BIT
        } else {
            0
        });
        let mut slots = [ScrollSlotState::EMPTY; 7];
        for residual in &item.scroll_residuals {
            if let Some(sl) = slots.get_mut(usize::from(residual.slot)) {
                sl.raw_id = residual.raw_id;
                sl.roll = residual.roll;
                sl.tail_1 = residual.tail_1;
            }
        }
        for e in &item.effects {
            let idx = e.slot as usize;
            if idx < 7 {
                slots[idx] = ScrollSlotState {
                    prefix: e.prefix,
                    raw_id: u32::from(e.effect_id),
                    raw_value: e.raw_value as i32,
                    roll: e.roll_percent,
                    meta_b9: e.meta_b9,
                    meta_b10: e.meta_b10,
                    tail_1: e.tail_1,
                };
            }
        }
        Ok(Self {
            item_id: item.item_id,
            level: item.level,
            rarity: item.rarity,
            revision: if revision == 0 { 2 } else { revision },
            seed,
            counter,
            pity,
            remaining_attempts,
            unlocked,
            flags_u32,
            slots,
        })
    }

    pub fn from_raw_record(rec: &[u8]) -> Result<Self, String> {
        if rec.len() < 0xE8 {
            return Err("绘卷记录长度不足 0xE8".into());
        }
        let mut slots = [ScrollSlotState::EMPTY; 7];
        for i in 0..7 {
            let so = 0x34 + i * 0x18;
            let raw_id = u32_le(rec, so + 4);
            let prefix = u16_le(rec, so);
            if prefix == 0 {
                slots[i].raw_id = raw_id;
                slots[i].roll = rec[so + 12];
                slots[i].tail_1 = u32_le(rec, so + 20);
            } else if raw_id != 0 && raw_id != u32::MAX {
                slots[i] = ScrollSlotState {
                    prefix,
                    raw_id,
                    raw_value: i32_le(rec, so + 8),
                    roll: rec[so + 12],
                    meta_b9: rec[so + 13],
                    meta_b10: rec[so + 14],
                    tail_1: u32_le(rec, so + 20),
                };
            }
        }
        let rev = rec[0x0F];
        Ok(Self {
            item_id: u16_le(rec, 0),
            level: u16_le(rec, 6),
            rarity: rec[0x30],
            revision: if rev == 0 { 2 } else { rev },
            seed: u32_le(rec, 0x20),
            counter: u16_le(rec, 0x0C),
            pity: rec[0x32],
            remaining_attempts: rec[0x33],
            unlocked: (rec[0x1B] & 0x09) != 0,
            flags_u32: u32_le(rec, 0x18),
            slots,
        })
    }

    pub fn is_painted(&self) -> bool {
        (self.flags_u32 & PAINTED_FLAG_BIT) != 0
    }

    pub fn is_finished(&self) -> bool {
        (self.flags_u32 & FINISHED_FLAG_BIT) != 0
    }

    pub fn occupied_count(&self) -> usize {
        self.slots.iter().filter(|s| !s.is_empty()).count()
    }

    pub fn unfinished_masterpiece_slot(&self) -> Option<usize> {
        self.slots
            .iter()
            .position(|s| !s.is_empty() && s.raw_id == UNFINISHED_MASTERPIECE_EID)
    }

    pub fn has_unfinished_masterpiece(&self) -> bool {
        self.unfinished_masterpiece_slot().is_some()
    }

    pub fn has_special_pool_slot(&self) -> bool {
        self.slots
            .iter()
            .any(|s| !s.is_empty() && !s.is_fixed() && s.is_special_pool())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ScrollAction {
    Keep,
    Replace { slot: usize },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CandidateEffect {
    pub slot: usize,
    pub effect_id: u16,
    pub prefix: u16,
    pub raw_value: i32,
    pub roll: u8,
    pub category: u8,
    pub is_star: bool,
    pub is_special_pool: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PaintingTicket {
    pub pity: u8,
    pub draw: u32,
    pub threshold: u32,
    pub success: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PaintingOutcome {
    pub eligible: bool,
    pub ticket: PaintingTicket,
    pub will_succeed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoundPrediction {
    pub finishing: Option<(usize, PaintingTicket)>,
    pub candidates: Vec<CandidateEffect>,
    pub painting: PaintingOutcome,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepOutcome {
    pub candidates: Vec<CandidateEffect>,
    pub action: ScrollAction,
    pub finishing_triggered: bool,
    pub finishing_grace: Option<CandidateEffect>,
    pub finishing_new_rarity: Option<u8>,
    pub finishing_moved_slot: Option<(usize, usize)>,
    pub painting_triggered: bool,
    pub painting_effect: Option<CandidateEffect>,
    pub painting_swapped_slots: Option<(usize, usize)>,
    pub next_state: ScrollSimState,
}

fn draw_weighted(pool: &[(u16, u32)], rng: &mut LcgStream) -> Result<u16, String> {
    if pool.is_empty() {
        return Err("候选词条池为空".into());
    }
    let sum = pool
        .iter()
        .try_fold(1u32, |acc, &(_, w)| acc.checked_add(w))
        .ok_or("词条权重溢出")?;
    let mut t = rng.index(sum);
    for &(id, w) in pool {
        if t <= w {
            return Ok(id);
        }
        t -= w;
    }
    Err("无效权重抽取".into())
}

fn reroll_seed_stream(state: &ScrollSimState, slot: usize) -> LcgStream {
    let d = state.seed & DISPLAY_SEED_MASK;
    let c = u32::from(state.counter);
    let i = slot as u32;
    let mut s = d
        .wrapping_add(c)
        .wrapping_add(u32::from(state.rarity).wrapping_mul(c).wrapping_mul(d >> 16))
        .wrapping_add(7u32.wrapping_mul(i << 16));
    for sl in &state.slots {
        s = s.wrapping_add(sl.raw_id.wrapping_mul(u32::from(sl.roll.min(100))));
    }
    let mut rng = LcgStream::new(s);
    for _ in 0..((i + c) & 31) {
        rng.high_word();
    }
    rng
}

fn generate_slot_candidate(
    rules: &ScrollRules,
    state: &ScrollSimState,
    slot: usize,
    col: u16,
    prior_groups: &[u16],
    painting: bool,
) -> Result<CandidateEffect, String> {
    let selected = state.slots[slot];
    let mut caps = rules.capacities(state.rarity);
    let mut existing_groups = prior_groups.to_vec();
    for (j, sj) in state.slots.iter().enumerate() {
        if j == slot || sj.is_empty() {
            continue;
        }
        // The stored prefix can be stale. Resolve the exclusion group by effect ID.
        existing_groups.push(sj.group_key(rules));
        let cat = sj.category() as usize;
        if cat < 32 && caps[cat] > 0 && (sj.meta_b10 & 3) == 0 {
            caps[cat] -= 1;
        }
    }
    let old_eid = u16::try_from(selected.raw_id).ok().filter(|&id| id != 0);
    let special_pool = selected.is_special_pool();
    let pool = rules.candidates_pool(
        state.item_id,
        state.rarity,
        col,
        old_eid,
        &existing_groups,
        &caps,
        special_pool,
    )?;
    let mut rng = reroll_seed_stream(state, slot);
    if !painting {
        rng.high_word();
    }
    let chosen_id = draw_weighted(&pool, &mut rng)?;
    let roll = rules.roll_percentile(state.rarity, &mut rng)?;
    let eff = rules
        .effect(chosen_id)
        .ok_or_else(|| format!("missing effect row {chosen_id:#06x}"))?;
    let grp = rules
        .group(eff.group_key)
        .ok_or_else(|| format!("missing group row {:#06x}", eff.group_key))?;
    let vlevel = ScrollRules::value_level(state.rarity, state.level);
    let raw_value = rules.normalize_value(eff, roll, vlevel);
    Ok(CandidateEffect {
        slot,
        effect_id: chosen_id,
        prefix: eff.group_key,
        raw_value,
        roll,
        category: grp.category as u8,
        is_star: eff.is_star_row(),
        is_special_pool: eff.is_special_pool(),
    })
}

/// Predict pre-promotion replacements and both events on the next clear.
pub fn predict_round(rules: &ScrollRules, state: &ScrollSimState) -> Result<RoundPrediction, String> {
    if !state.unlocked {
        return predict_round(rules, &state.reroll_start(rules)?);
    }
    ScrollRules::playthrough(state.item_id)?;
    let mode = rules.mode_from_seed(state.revision, state.seed)?;
    let col_reroll = rules.weight_column(state.item_id, mode, true)?;

    let mut prior_groups = Vec::with_capacity(6);
    let mut candidates = Vec::with_capacity(6);
    for (i, sl) in state.slots.iter().enumerate() {
        if sl.is_empty() || sl.is_fixed() || sl.raw_id == UNFINISHED_MASTERPIECE_EID {
            continue;
        }
        let cand = generate_slot_candidate(rules, state, i, col_reroll, &prior_groups, false)?;
        prior_groups.push(cand.prefix);
        candidates.push(cand);
    }

    let finishing = match state.pending_masterpiece() {
        Some(slot) => Some((slot, rules.finishing_step_ticket(state.seed, state.slots[slot].roll)?)),
        None => None,
    };
    let eligible = finishing.is_none() && state.can_paint_at(rules, state.rarity);
    let ticket = rules.painting_ticket(state.seed, state.pity)?;
    let will_succeed = eligible && ticket.success;

    Ok(RoundPrediction {
        finishing,
        candidates,
        painting: PaintingOutcome {
            eligible,
            ticket,
            will_succeed,
        },
    })
}

/// Advance the deterministic scroll state by one clear + action (`Keep` or `Replace(slot)`).
pub fn step(
    rules: &ScrollRules,
    state: &ScrollSimState,
    action: ScrollAction,
) -> Result<StepOutcome, String> {
    if !state.unlocked {
        return step(rules, &state.reroll_start(rules)?, action);
    }
    step_with_prediction(rules, state, action, predict_round(rules, state)?)
}

/// All actions from the same search node share its pre-action candidates
/// and event tickets. The added effect itself depends on the chosen action.
pub(crate) fn step_with_prediction(
    rules: &ScrollRules,
    state: &ScrollSimState,
    action: ScrollAction,
    pred: RoundPrediction,
) -> Result<StepOutcome, String> {
    let mode = rules.mode_from_seed(state.revision, state.seed)?;
    let col_paint = rules.weight_column(state.item_id, mode, false)?;

    let mut next = state.clone();
    next.unlocked = true;
    if let ScrollAction::Replace { slot } = action {
        let cand = pred
            .candidates
            .iter()
            .find(|c| c.slot == slot)
            .ok_or_else(|| format!("槽位 {slot} 本轮不可替换"))?;
        next.slots[slot] = next.slots[slot].replaced_by(cand);
    }

    next.counter = next
        .counter
        .checked_add(1)
        .ok_or("洗词条计数器溢出")?;
    next.remaining_attempts = next.remaining_attempts.saturating_sub(1);

    // 1. Finishing Touches (`画龙点睛`, 0x236DBAC -> 0x24FF100) runs BEFORE Revision (`添画`).
    let mut finishing_triggered = false;
    let mut finishing_grace: Option<CandidateEffect> = None;
    let mut finishing_new_rarity: Option<u8> = None;
    let mut finishing_moved_slot: Option<(usize, usize)> = None;
    if let Some((um_slot, ft)) = pred.finishing {
        if ft.success {
            let (new_grade, grace_eid, grace_prefix) = rules.predict_finishing_grace(
                next.item_id,
                next.seed,
                next.rarity,
                next.revision,
            )?;
            let grace_category = rules.group(grace_prefix)
                .ok_or_else(|| format!("missing grace group {grace_prefix:#06x}"))?
                .category as u8;
            next.rarity = new_grade;
            next.slots[um_slot] = ScrollSlotState {
                prefix: grace_prefix,
                raw_id: u32::from(grace_eid),
                raw_value: 0,
                roll: 0,
                meta_b9: grace_category,
                meta_b10: 0x82,
                tail_1: 0,
            };
            // Sort Grace to the last occupied slot if earlier slots follow it.
            let last_occ = next.occupied_count().saturating_sub(1);
            let final_grace_slot = if um_slot < last_occ {
                let grace_entry = next.slots[um_slot];
                for idx in um_slot..last_occ {
                    next.slots[idx] = next.slots[idx + 1];
                }
                next.slots[last_occ] = grace_entry;
                finishing_moved_slot = Some((um_slot, last_occ));
                last_occ
            } else {
                um_slot
            };
            next.flags_u32 |= FINISHED_FLAG_BIT;

            // 0x250008C: when reaching R5, upgrade existing non-Grace rolls in [90, 100] keeping max.
            if new_grade >= 5 {
                let d = next.seed & DISPLAY_SEED_MASK;
                let g: u32 = 5;
                let rng_seed = g
                    .wrapping_add(d)
                    .wrapping_shl(16)
                    .wrapping_add(g)
                    .wrapping_add(d >> 16);
                let mut up_rng = LcgStream::new(rng_seed);
                let vlevel = ScrollRules::value_level(new_grade, next.level);
                for sl in &mut next.slots {
                    if sl.is_empty() || sl.is_grace() {
                        continue;
                    }
                    let new_roll = rules.roll_percentile(5, &mut up_rng)?;
                    if new_roll > sl.roll {
                        sl.roll = new_roll;
                        if let Some(eff) = rules.effect((sl.raw_id & 0xFFFF) as u16) {
                            sl.raw_value = rules.normalize_value(eff, new_roll, vlevel);
                        }
                    }
                }
            }

            finishing_triggered = true;
            finishing_new_rarity = Some(new_grade);
            finishing_grace = Some(CandidateEffect {
                slot: final_grace_slot,
                effect_id: grace_eid,
                prefix: grace_prefix,
                raw_value: 0,
                roll: 0,
                category: grace_category,
                is_star: false,
                is_special_pool: false,
            });
        } else {
            next.slots[um_slot].roll = next.slots[um_slot].roll.saturating_add(1);
        }
    }

    // Insert an already eligible effect after resolving any change in rarity.
    let mut painting_swapped_slots: Option<(usize, usize)> = None;
    let (painting_triggered, painting_effect) = if pred.painting.will_succeed {
        let target_slot = next.occupied_count();
        let mut added = generate_slot_candidate(rules, &next, target_slot, col_paint, &[], true)?;
        let tail_1 = next.slots[target_slot].tail_1 & SPECIAL_POOL_TAIL_BIT;
        next.slots[target_slot] = ScrollSlotState { tail_1, ..ScrollSlotState::EMPTY }.replaced_by(&added);
        for sl in next.slots.iter_mut().filter(|s| !s.is_empty()) {
            sl.prefix = sl.group_key(rules);
        }
        // Native insertion sorts the newly painted effect before a trailing Grace slot.
        if target_slot > 0 && next.slots[target_slot - 1].is_grace() {
            next.slots.swap(target_slot - 1, target_slot);
            added.slot = target_slot - 1;
            if let Some(grace) = &mut finishing_grace {
                grace.slot = target_slot;
            }
            painting_swapped_slots = Some((target_slot - 1, target_slot));
        }
        next.flags_u32 |= PAINTED_FLAG_BIT;
        (true, Some(added))
    } else {
        if pred.painting.eligible {
            next.pity = next.pity.saturating_add(1);
        }
        (false, None)
    };

    Ok(StepOutcome {
        candidates: pred.candidates,
        action,
        finishing_triggered,
        finishing_grace,
        finishing_new_rarity,
        finishing_moved_slot,
        painting_triggered,
        painting_effect,
        painting_swapped_slots,
        next_state: next,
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

    #[test]
    fn live_v3020_calamity_scroll_zero_deviation_parity() {
        // Sanitized single-scroll record from PC Steam v3.0.2.0 Build 27435997 (S1_unlocked -> S2_A1 -> S3_A2).
        const S1_HEX: &str = "23D510010100B900B9000000000000020903090375803B168000800F44E80000C34F0A1E000000004E132E000000000004040004C1D20000CEFD000062000000595C00000000000000000000488000002BCF000000000000560D0000000000000100000005D400004A4B0000630000005D17000000000000000000002CAFC8421ACE00003F00000057030000000000000000000053A9000068CE000000000000000C020000000000000000000000803FFFFFFFFF000000000000000000000000000000000000A63FFFFFFFFF00000000000000000000000000000000000000000000000000000000";
        const S3_HEX: &str = "23D510010100B900B9000000020000020903090375803B168000802F44E80000C34F0A1E000000004E132E000000000004040102C1D20000CEFD000062000000595C00000000000000000000488000002BCF000000000000560D00000000000001000000A630000007C90000430000005B05000000000000000000002CAFC8421ACE00003F000000570300000000000000000000BE35803FEA6D0000960000005D0D0400000000000000000053A9000068CE000000000000000C020000000000000000000000A63FFFFFFFFF00000000000000000000000000000000000000000000000000000000";

        let rules = ScrollRules::load_embedded(crate::EmbeddedBuild::V3020).unwrap();
        let s1 = ScrollSimState::from_raw_record(&hex_to_bytes(S1_HEX)).unwrap();
        let s3_expected = ScrollSimState::from_raw_record(&hex_to_bytes(S3_HEX)).unwrap();

        // Round 1: Keep -> painting fails, pity 0 -> 1, counter 0 -> 1
        let r1 = step(&rules, &s1, ScrollAction::Keep).unwrap();
        assert_eq!(r1.candidates.len(), 4);
        assert_eq!((r1.candidates[0].slot, r1.candidates[0].effect_id, r1.candidates[0].raw_value), (1, 0xA153, 0));
        assert_eq!((r1.candidates[1].slot, r1.candidates[1].effect_id, r1.candidates[1].raw_value), (2, 0x2CB2, 71));
        assert_eq!((r1.candidates[2].slot, r1.candidates[2].effect_id, r1.candidates[2].raw_value), (3, 0x600F, 7));
        assert_eq!((r1.candidates[3].slot, r1.candidates[3].effect_id, r1.candidates[3].raw_value, r1.candidates[3].is_star), (4, 0xAB98, 150, true));
        assert!(!r1.painting_triggered);
        assert_eq!(r1.next_state.counter, 1);
        assert_eq!(r1.next_state.pity, 1);
        assert_eq!(r1.next_state.remaining_attempts, 3);

        // Round 2: Replace slot 2 -> painting succeeds and inserts ★智之深奥 (0x6DEA, 150, roll 93) ahead of Grace
        let r2 = step(&rules, &r1.next_state, ScrollAction::Replace { slot: 2 }).unwrap();
        assert_eq!(r2.candidates.len(), 4);
        assert_eq!((r2.candidates[0].slot, r2.candidates[0].effect_id, r2.candidates[0].raw_value), (1, 0x8BDA, 0));
        assert_eq!((r2.candidates[1].slot, r2.candidates[1].effect_id, r2.candidates[1].raw_value, r2.candidates[1].roll), (2, 0xC907, 67, 91));
        assert_eq!((r2.candidates[2].slot, r2.candidates[2].effect_id, r2.candidates[2].raw_value), (3, 0xBD6E, 126));
        assert_eq!((r2.candidates[3].slot, r2.candidates[3].effect_id, r2.candidates[3].raw_value, r2.candidates[3].is_star), (4, 0x6DEA, 150, true));
        assert!(r2.painting_triggered);
        let painted = r2.painting_effect.expect("painting effect");
        assert_eq!((painted.slot, painted.effect_id, painted.raw_value, painted.roll, painted.is_star), (4, 0x6DEA, 150, 93, true));
        assert_eq!(r2.next_state, s3_expected);
    }

    #[test]
    fn painting_pity_predictions_match_five_live_scrolls() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        for (seed, expected_clears_from_zero) in [
            (0x0EC9_3441, 3u8),
            (0x0D13_9CE6, 3u8),
            (0x0A6F_FD7E, 3u8),
            (0x035A_CAA5, 3u8),
            (0x1E0A_4FC3, 2u8),
        ] {
            assert_eq!(
                rules.clears_until_painting(seed, 0).unwrap(),
                expected_clears_from_zero
            );
        }
    }

    /// Verified PC v3.0.2.0 Finishing Touches (`画龙点睛`) parity from `scroll-painting-and-rarity.md` §3.4:
    /// Deep Calamity (`0xD523`, R4, Rev 2, seed `957651848 | (3 << 28)`):
    /// - succeeds on attempt 2 from pity 0 (1st draw 9255 fails, 2nd draw 2919 < 2999 succeeds)
    /// - upgrades to R5 (神宝) and turns ID 1 into `0x4E98` (`牛头天王的恩宠`).
    #[test]
    fn finishing_touches_predicts_exact_clears_and_grace_for_v3020_deep_calamity() {
        let rules = ScrollRules::load_embedded(crate::EmbeddedBuild::V3020).unwrap();
        let catalog = GameCatalog::load_embedded(crate::EmbeddedBuild::V3020).unwrap();
        let seed = 957_651_848u32 | (3u32 << 28);
        assert_eq!(rules.clears_until_finishing(seed, 0).unwrap(), Some(2));
        assert_eq!(rules.clears_until_finishing(seed, 1).unwrap(), Some(1));
        let (new_grade, grace_eid, grace_prefix) = rules
            .predict_finishing_grace(0xD523, seed, 4, 2)
            .unwrap();
        assert_eq!(new_grade, 5);
        assert_eq!(grace_eid, 0x4E98);
        let name = &catalog.effect_templates[&grace_prefix].name;
        assert!(name.contains("牛头天王"), "expected 牛头天王, got {name}");
    }

    #[test]
    fn eligible_targets_expose_formatted_value_options() {
        let rules = ScrollRules::load_embedded_default().unwrap();
        let catalog = GameCatalog::load_embedded_default().unwrap();
        let opts = rules
            .eligible_targets_for_scroll(0xD523, 4, 185, true, &catalog)
            .unwrap();

        let grade_opt = opts
            .iter()
            .find(|o| o.name == "伤害反映（阴阳术术力）")
            .expect("grade scroll option");
        assert!(!grade_opt.values.is_empty());
        assert_eq!(grade_opt.values.first().unwrap().raw_value, grade_opt.min_raw_value);
        assert_eq!(grade_opt.values.last().unwrap().raw_value, grade_opt.max_raw_value);
        assert_eq!(grade_opt.values.first().unwrap().label, grade_opt.min_formatted);
        assert_eq!(grade_opt.values.last().unwrap().label, grade_opt.max_formatted);
        let labels: Vec<&str> = grade_opt.values.iter().map(|v| v.label.as_str()).collect();
        assert_eq!(labels, vec!["B", "B+", "A-", "A"]);

        let pct_opt = opts
            .iter()
            .find(|o| o.name == "一难的解除时间延长")
            .expect("percentage scroll option");
        assert!(pct_opt.values.len() > 2);
        assert!(pct_opt.values.iter().all(|v| v.label.ends_with('%')));

        // Fixed-value targets (e.g. 深奥 150) keep values empty
        let fixed_opt = opts
            .iter()
            .find(|o| o.min_raw_value == o.max_raw_value)
            .expect("fixed scroll option");
        assert!(fixed_opt.values.is_empty());
    }
}
