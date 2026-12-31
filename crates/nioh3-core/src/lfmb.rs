//! Read-only Koei LFMB (`archive_03.bin` + `archive_17.bin`) reader and `GameCatalog` builder.
//!
//! Reads the user's own local Nioh 3 installation (or pre-extracted research JSONs) without
//! embedding any copyrighted game assets in the repository.

use flate2::read::{GzDecoder, ZlibDecoder};
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CatalogError {
    #[error("I/O error reading {path}: {source}")]
    Io {
        path: String,
        source: std::io::Error,
    },
    #[error("invalid LFMB header in {0}")]
    InvalidLfmb(String),
    #[error("zlib decompression failed in {archive}[{index}]: {message}")]
    Decompress {
        archive: String,
        index: usize,
        message: String,
    },
    #[error("required game table {0} not found or malformed")]
    MissingTable(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ItemDef {
    pub item_id: u16,
    pub name: String,
    pub category_id: u8,
    pub category: String,
    pub kind: ItemKind,
    pub style_hint: Option<StyleKind>,
    pub armor_weight: Option<ArmorWeight>,
    /// Armor or accessory mass in tenths, before remodeling ([282] +0x98).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_weight_tenths: Option<u16>,
    /// Base armor toughness from `archive_03[282] +0x0FC` (low-tier / non-Divine row).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_toughness: Option<u16>,
    /// Divine/Ethereal (`rarity >= 4`) armor mass in tenths from the `+0x160` linked row `+0x98`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub divine_weight_tenths: Option<u16>,
    /// Divine/Ethereal (`rarity >= 4`) armor toughness from the `+0x160` linked row `+0x0FC`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub divine_toughness: Option<u16>,
    pub fixed_set_eid: Option<u16>,
    pub fixed_innate_eid: Option<u16>,
    /// Required attributes in Nioh 3 canonical order: `[体, 心, 刚, 武, 技, 智, 咒]`.
    #[serde(default)]
    pub stat_reqs: [u8; 7],
}

impl ItemDef {
    /// Effective armor/accessory mass in tenths for a given item rarity.
    /// Divine & Ethereal armors (`rarity >= 4`) use the `+0x160` linked template row when present.
    pub fn effective_weight_tenths(&self, rarity: u8) -> Option<u16> {
        if rarity >= 4 {
            self.divine_weight_tenths.or(self.base_weight_tenths)
        } else {
            self.base_weight_tenths
        }
    }

    /// Effective armor toughness for a given item rarity.
    /// Divine & Ethereal armors (`rarity >= 4`) use the `+0x160` linked template row when present.
    pub fn effective_toughness(&self, rarity: u8) -> Option<u16> {
        if rarity >= 4 {
            self.divine_toughness.or(self.base_toughness)
        } else {
            self.base_toughness
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemKind {
    MeleeWeapon,
    RangedWeapon,
    Armor,
    Accessory,
    SoulCore,
    Scroll,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StyleKind {
    Samurai,
    Ninja,
    Shared,
}

pub(crate) const SAMURAI_FLAG: u32 = 0x0800;
pub(crate) const NINJA_FLAG: u32 = 0x1000;

// a03[282] +0xB0 also controls style-specific temper pools. Armor categories
// encode slot/weight, and blades and fists share categories across styles.
// Neither an empty mask nor both pools prove that either style can equip it.
fn equipment_style(
    kind: ItemKind,
    category: u8,
    flags: u32,
    category_hint: Option<StyleKind>,
) -> Option<StyleKind> {
    match (kind, category) {
        (ItemKind::Armor, _) | (ItemKind::MeleeWeapon, 0 | 1 | 6) => {
            match flags & (SAMURAI_FLAG | NINJA_FLAG) {
                SAMURAI_FLAG => Some(StyleKind::Samurai),
                NINJA_FLAG => Some(StyleKind::Ninja),
                _ => None,
            }
        }
        _ => category_hint,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArmorWeight {
    Light,
    Medium,
    Heavy,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EffectTemplateDef {
    pub prefix: u16,
    pub name: String,
    pub desc: String,
    pub fmt: String,
    pub set_id: u32,
}

// [329] +0x38/+0x3C are ordered text keys, distinct from numeric fmt parameters.
// Numbered arguments can be reordered. Missing keys must not shift the second slot.
fn resolve_statuses(text: &mut String, statuses: &[Option<String>; 2], quote: bool) {
    let numbered = text.contains("{0}") || text.contains("{1}");
    let quote = quote && !text.contains("“{");
    for (index, status) in statuses.iter().enumerate() {
        let Some(status) = status else {
            if numbered {
                continue;
            }
            break;
        };
        let value = if quote {
            format!("“{status}”")
        } else {
            status.clone()
        };
        if numbered {
            *text = text.replace(&format!("{{{index}}}"), &value);
        } else if text.contains("{}") {
            *text = text.replacen("{}", &value, 1);
        }
    }
}

impl EffectTemplateDef {
    pub(crate) fn is_additive_format(&self) -> bool {
        self.fmt.contains("{}") && !is_graded_prefix(self.prefix)
    }

    pub fn format_value(&self, raw: u32) -> String {
        if self.set_id == 0 && is_graded_prefix(self.prefix) {
            return effect_grade(self.prefix, raw).unwrap_or_default().to_owned();
        }
        GameCatalog::format_effect_value(&self.fmt, raw)
    }
}

fn is_graded_prefix(prefix: u16) -> bool {
    const GRADED_PREFIXES: &[u16] = &[
        // 梦想一刀 2 件「以琢技攻击恢复体力」实机显示 D，优先于表里的百分比格式。
        9082,
        // 对伤害的反映、伤害反映、武技伤害反映
        13472, 2578, 33789, 28544, 8353, 18634, 39367,
        52558, 42523, 55555, 46757, 3643, 44605, 62154,
        55371, 44444, 35351, 18208, 9854, 2631, 55140, 49844,
        // 攻击、防御、体力、精力、幸运、术力等反映
        13284, 893, 22025, 49164, 6479, 32811, 35223, 53829,
        56509, 14776, 45066, 58809, 2481, 9454, 48339, 23866,
        47454, 6980, 13112, 11584, 38281, 7717, 14690,
        // 攻防强化（各武器）
        52337, 30964, 26224, 38114, 18036, 47419, 51217, 21652,
        47804, 14068, 41781, 17277, 20887, 2752, 51306, 36866,
        // 属性、忍术、阴阳术伤害吸取体力
        17973, 25362, 1987, 34966, 1946, 39520, 58516,
        // 使敌人陷入异常状态时精华槽增加
        42934, 39522, 58409, 2182,
        // 增加灵力
        38446, 42067, 1908, 26789, 58839, 18270, 2294, 6598,
        54725, 35330, 20082, 58755, 37922, 63847, 58057, 18370,
        26291, 16530, 26005, 53043, 24885, 33189, 51138, 47504,
        40620, 38228, 24275, 47840, 2241, 62039,
        // 不易被敌人发现、对妖/对人战术、绝妙追杀、连续攻击精力伤害增加
        21164, 19584, 57151, 57134, 8961,
        // 幻术伤害（技）、守护灵技伤害（咒）、毒异常状态累积（灵力）、发扬阴阳术
        11867, 11422, 52632, 34053,
        // [329] +0x50 bit 2, no numeric template, build 27435997.
        // 以琢技攻击获得精华、发扬忍术、神器以上装备掉落率、以背后攻击恢复体力、紫电一闪等。
        11375, 8250, 17319, 58303, 54837, 32478, 7299, 11958, 12288,
        45823, 32532, 61864, 59536, 34075, 41344,
    ];
    GRADED_PREFIXES.contains(&prefix)
}

fn effect_grade(prefix: u16, raw: u32) -> Option<&'static str> {
    const GRADES: [&str; 18] = [
        "D-", "D", "D+", "C-", "C", "C+", "B-", "B", "B+",
        "A-", "A", "A+", "AA-", "AA", "AA+", "AAA-", "AAA", "AAA+",
    ];
    // 只对评级词条中已知的超上限取值显示 AAA+。装备、魂核与绘卷的取值见 VALIDATION.md。
    if matches!(
        (prefix, raw),
        (18370, 25) | (39520, 20) | (46757, 18) | (53043, 18..=20) | (58516, 18..=21)
            | (24275 | 38228 | 47840 | 2241 | 37922 | 58755 | 63847 | 58057, 18..=21)
    ) {
        return Some("AAA+");
    }
    GRADES.get(raw as usize).copied()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EffectVariantDef {
    pub effect_id: u16,
    pub prefix: u16,
    pub base_value: u32,
    pub variance: u32,
    pub flags: u32,
    pub conflict_group: u32,
    pub min_rarity: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SetTierBonus {
    pub pieces: u32,
    /// archive_03[273] tier +0x04. Bit 0 marks an Ethereal preview candidate.
    /// Older exports lacked this field. Bit 1 has no verified meaning yet.
    #[serde(default)]
    pub tier_flags: Option<u32>,
    pub prefix: u16,
    pub name: String,
    pub raw_value: u32,
    pub formatted: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SetBonusDef {
    pub set_id: u32,
    pub prefix: u16,
    pub name: String,
    pub is_grace: bool,
    pub bonuses: Vec<SetTierBonus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SoulTalisman {
    pub item_id: u16,
    pub name: String,
    /// Reference equip quantity from the yokai table, never the player's remaining uses.
    pub equip_count: Option<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SoulCoreDef {
    pub yang: SoulTalisman,
    pub yin: SoulTalisman,
    pub fixed_effect_ids: [u16; 2],
    pub magic_requirements: [u16; 2],
}

/// Direct references in [1094]. The second effect can be a benefit or a penalty.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillEffects {
    pub id: u32,
    pub name: String,
    pub style: Option<StyleKind>,
    pub primary: u16,
    pub secondary: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GameCatalog {
    #[serde(default)]
    pub skill_effects: Vec<SkillEffects>,
    pub source: String,
    pub items: HashMap<u16, ItemDef>,
    #[serde(default)]
    pub soul_cores: HashMap<u16, SoulCoreDef>,
    pub effect_templates: HashMap<u16, EffectTemplateDef>,
    pub effect_variants: HashMap<u16, EffectVariantDef>,
    pub sets: Vec<SetBonusDef>,
    /// Curated real Nioh 3 usable consumables, Onmyo talismans & Ninjutsu shortcut tools.
    #[serde(default)]
    pub shortcut_items: Vec<String>,
}

impl GameCatalog {
    pub fn empty(source: impl Into<String>) -> Self {
        Self {
            source: source.into(),
            skill_effects: Vec::new(),
            items: HashMap::new(),
            soul_cores: HashMap::new(),
            effect_templates: HashMap::new(),
            effect_variants: HashMap::new(),
            sets: Vec::new(),
            shortcut_items: Vec::new(),
        }
    }

    /// Serialize this catalog into a compact gzip-compressed JSON blob for offline bundling.
    pub fn to_compressed_json(&self) -> Result<Vec<u8>, CatalogError> {
        let json = serde_json::to_vec(self)
            .map_err(|e| CatalogError::MissingTable(format!("serialize catalog: {e}")))?;
        let mut enc = GzEncoder::new(Vec::new(), Compression::best());
        enc.write_all(&json).map_err(|e| CatalogError::Decompress {
            archive: "embedded_catalog".into(),
            index: 0,
            message: e.to_string(),
        })?;
        enc.finish().map_err(|e| CatalogError::Decompress {
            archive: "embedded_catalog".into(),
            index: 0,
            message: e.to_string(),
        })
    }

    /// Deserialize a catalog from a gzip-compressed JSON blob.
    fn decode_catalog(bytes: &[u8]) -> Result<Self, CatalogError> {
        let mut dec = GzDecoder::new(bytes);
        let mut raw = Vec::new();
        dec.read_to_end(&mut raw)
            .map_err(|e| CatalogError::Decompress {
                archive: "embedded_catalog".into(),
                index: 0,
                message: e.to_string(),
            })?;
        serde_json::from_slice(&raw)
            .map_err(|e| CatalogError::MissingTable(format!("parse embedded catalog: {e}")))
    }

    pub fn from_compressed_json(bytes: &[u8]) -> Result<Self, CatalogError> {
        let mut catalog = Self::decode_catalog(bytes)?;
        // Pre-skill exports kept unresolved status slots. Only restore missing text
        // from the exact same offline build, never from another installation.
        if catalog.skill_effects.is_empty() {
            let bundled: Option<&[u8]> = match catalog.source.as_str() {
                "embedded_offline:v3.0.2.0-build27435997-zhCN" => {
                    Some(include_bytes!("../data/catalog_zh_v3020.json.gz"))
                }
                "embedded_offline:v3.1.1.0-build27649325-zhCN" => {
                    Some(include_bytes!("../data/catalog_zh_v3110.json.gz"))
                }
                _ => None,
            };
            if let Some(bytes) = bundled {
                let reference = Self::decode_catalog(bytes)?;
                for (prefix, template) in &mut catalog.effect_templates {
                    if let Some(current) = reference.effect_templates.get(prefix) {
                        if template.name.contains('{') {
                            template.name.clone_from(&current.name);
                        }
                        if template.desc.contains('{')
                            || matches!(template.desc.as_str(), "Dammy的说明" | "备用")
                        {
                            template.desc.clone_from(&current.desc);
                        }
                    }
                }
                catalog.skill_effects = reference.skill_effects;
            }
        }
        // The bundled catalog caches display strings from the original export.
        for bonus in catalog.sets.iter_mut().flat_map(|set| &mut set.bonuses) {
            if let Some(template) = catalog.effect_templates.get(&bonus.prefix) {
                if bonus.name.contains('{') && !template.name.contains('{') {
                    bonus.name.clone_from(&template.name);
                }
                bonus.formatted = template.format_value(bonus.raw_value);
            }
        }
        Ok(catalog)
    }

    /// Load the latest bundled offline Simplified Chinese catalog.
    /// Works even when Nioh 3 is uninstalled or on another PC.
    pub fn load_embedded_default() -> Result<Self, CatalogError> {
        Self::load_embedded(crate::EmbeddedBuild::LATEST)
    }

    pub fn load_embedded(build: crate::EmbeddedBuild) -> Result<Self, CatalogError> {
        use crate::EmbeddedBuild::*;
        let bytes: &[u8] = match build {
            V3020 => include_bytes!("../data/catalog_zh_v3020.json.gz"),
            V3110 => include_bytes!("../data/catalog_zh_v3110.json.gz"),
        };
        let mut catalog = Self::from_compressed_json(bytes)?;
        if build != V3020 {
            return Ok(catalog);
        }
        // The original offline export only kept the category hint. The matching
        // temper table retains the flags from the same master item rows.
        let rules = crate::temper_rules::TemperRules::load_embedded(build)?;
        for item in catalog.items.values_mut() {
            let flags = rules.item(item.item_id).map_or(0, |row| row.item_flags);
            item.style_hint = equipment_style(item.kind, item.category_id, flags, item.style_hint);
        }
        Ok(catalog)
    }

    pub fn format_effect_value(fmt: &str, raw_val: u32) -> String {
        // 空格式的内部参数不出现在游戏数值栏。显式 "{}" 仍用于回血等整数。
        if fmt.is_empty() {
            return String::new();
        }
        if fmt == "{}" {
            if raw_val == 0 {
                return String::new();
            }
            return raw_val.to_string();
        }
        if fmt.contains("<dot>") {
            let whole = raw_val / 10;
            let frac = raw_val % 10;
            return fmt.replace("{}<dot>{}", &format!("{whole}.{frac}"));
        }
        if fmt.contains("{}") {
            return fmt.replacen("{}", &raw_val.to_string(), 1);
        }
        fmt.to_string()
    }

    /// Load directly from Nioh 3's `archive/` directory (`archive_03.bin` + `archive_17.bin`).
    pub fn load_from_game_archive_dir(archive_dir: &Path) -> Result<Self, CatalogError> {
        let a03_path = archive_dir.join("archive_03.bin");
        let a17_path = archive_dir.join("archive_17.bin");
        let a03_bytes = fs::read(&a03_path).map_err(|e| CatalogError::Io {
            path: a03_path.display().to_string(),
            source: e,
        })?;
        let a17_bytes = fs::read(&a17_path).map_err(|e| CatalogError::Io {
            path: a17_path.display().to_string(),
            source: e,
        })?;

        let a17_entries = read_lfmb_all(&a17_bytes, "archive_17.bin")?;
        let zh = collect_zh_cn_texts(&a17_entries);

        build_catalog_from_tables(format!("game_archive:{}", archive_dir.display()), &zh, |idx| {
            read_lfmb_entry(&a03_bytes, idx, "archive_03.bin")
        })
    }

    /// Load from a pre-unpacked directory (`research/unpacked-27435997/`).
    pub fn load_from_unpacked_dir(unpacked_dir: &Path) -> Result<Self, CatalogError> {
        let a17_dir = unpacked_dir.join("archive_17");
        let mut a17_entries: HashMap<usize, Vec<u8>> = HashMap::new();
        for entry in fs::read_dir(&a17_dir).map_err(|e| CatalogError::Io {
            path: a17_dir.display().to_string(),
            source: e,
        })? {
            let entry = entry.map_err(|e| CatalogError::Io {
                path: a17_dir.display().to_string(),
                source: e,
            })?;
            let path = entry.path();
            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                if let Ok(idx) = stem.parse::<usize>() {
                    if let Ok(bytes) = fs::read(&path) {
                        a17_entries.insert(idx, bytes);
                    }
                }
            }
        }
        let zh = collect_zh_cn_texts(&a17_entries);
        let a03_dir = unpacked_dir.join("archive_03");
        build_catalog_from_tables(format!("unpacked:{}", unpacked_dir.display()), &zh, |idx| {
            let path = a03_dir.join(format!("{idx:04}.bin"));
            match fs::read(&path) {
                Ok(bytes) => Ok(Some(bytes)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(source) => Err(CatalogError::Io { path: path.display().to_string(), source }),
            }
        })
    }
}

fn u16_le(b: &[u8], o: usize) -> u16 {
    u16::from_le_bytes(b[o..o + 2].try_into().unwrap())
}

fn u32_le(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}

fn u64_le(b: &[u8], o: usize) -> u64 {
    u64::from_le_bytes(b[o..o + 8].try_into().unwrap())
}

fn decompress_lfmb_blob(
    blob: &[u8],
    unc_sz: usize,
    archive: &str,
    index: usize,
) -> Result<Vec<u8>, CatalogError> {
    let mut pos = 0usize;
    let mut out = Vec::with_capacity(unc_sz.min(blob.len()));
    while pos + 4 <= blob.len() && out.len() < unc_sz {
        let hdr = u32_le(blob, pos) as usize;
        if hdr == 0 {
            break;
        }
        if (hdr & 0x8000) != 0 {
            let zlen = hdr & 0x7FFF;
            if pos + 4 + zlen > blob.len() {
                return Err(CatalogError::Decompress {
                    archive: archive.into(),
                    index,
                    message: "truncated zlib chunk".into(),
                });
            }
            let mut dec = ZlibDecoder::new(&blob[pos + 4..pos + 4 + zlen]);
            dec.read_to_end(&mut out).map_err(|e| CatalogError::Decompress {
                archive: archive.into(),
                index,
                message: e.to_string(),
            })?;
            pos = (pos + 4 + zlen + 15) & !15;
        } else {
            if pos + 4 + hdr > blob.len() {
                return Err(CatalogError::Decompress {
                    archive: archive.into(),
                    index,
                    message: "truncated raw chunk".into(),
                });
            }
            out.extend_from_slice(&blob[pos + 4..pos + 4 + hdr]);
            pos = (pos + 4 + hdr + 15) & !15;
        }
    }
    Ok(out)
}

pub(crate) fn read_lfmb_entry(
    data: &[u8],
    idx: usize,
    archive: &str,
) -> Result<Option<Vec<u8>>, CatalogError> {
    if data.len() < 0x20 || &data[..4] != b"LFMB" {
        return Err(CatalogError::InvalidLfmb(archive.into()));
    }
    let count = u64_le(data, 8) as usize;
    if count > (data.len() - 0x20) / 0x20 { return Err(CatalogError::InvalidLfmb(archive.into())); }
    if idx >= count {
        return Ok(None);
    }
    let entry_off = 0x20 + idx * 0x20;
    let off = u64_le(data, entry_off) as usize;
    let unc_sz = u64_le(data, entry_off + 8) as usize;
    let cmp_sz = u64_le(data, entry_off + 16) as usize;
    let flags = u64_le(data, entry_off + 24);
    if unc_sz == 0 {
        return Ok(None);
    }
    let slice_len = if flags != 0 { cmp_sz } else { unc_sz };
    if off > data.len() || slice_len > data.len() - off {
        return Err(CatalogError::InvalidLfmb(archive.into()));
    }
    let blob = &data[off..off + slice_len];
    if flags == 1 {
        Ok(Some(decompress_lfmb_blob(blob, unc_sz, archive, idx)?))
    } else {
        Ok(Some(blob.to_vec()))
    }
}

pub(crate) fn rule_rows(archive: &[u8], idx: usize, stride: usize) -> Result<Vec<Vec<u8>>, CatalogError> {
    let invalid = || CatalogError::MissingTable(format!("archive_03[{idx}]"));
    let raw = read_lfmb_entry(archive, idx, "archive_03.bin")?.ok_or_else(invalid)?;
    let data = raw.get(8..).ok_or_else(invalid)?;
    let count = u32_le(&raw, 4) as usize;
    if count > data.len() / stride {
        return Err(invalid());
    }
    Ok(data.chunks_exact(stride).take(count).map(<[u8]>::to_vec).collect())
}

fn read_lfmb_all(data: &[u8], archive: &str) -> Result<HashMap<usize, Vec<u8>>, CatalogError> {
    if data.len() < 0x20 || &data[..4] != b"LFMB" {
        return Err(CatalogError::InvalidLfmb(archive.into()));
    }
    let count = u64_le(data, 8) as usize;
    if count > (data.len() - 0x20) / 0x20 { return Err(CatalogError::InvalidLfmb(archive.into())); }
    let mut out = HashMap::with_capacity(count);
    for idx in 0..count {
        if let Some(raw) = read_lfmb_entry(data, idx, archive)? {
            out.insert(idx, raw);
        }
    }
    Ok(out)
}

fn parse_text_table(raw: &[u8]) -> Option<Vec<(u32, String)>> {
    let mut pos = 0usize;
    let n = raw.len();
    if n < 10 {
        return None;
    }
    let mut out = Vec::new();
    while pos + 8 <= n {
        let key = u32_le(raw, pos);
        let ln = u32_le(raw, pos + 4) as usize;
        if ln == 0 || ln > 4096 || pos + 8 + ln * 2 > n {
            return None;
        }
        let s_raw = &raw[pos + 8..pos + 8 + ln * 2];
        if s_raw[ln * 2 - 2] != 0 || s_raw[ln * 2 - 1] != 0 {
            return None;
        }
        let mut units = Vec::with_capacity(ln - 1);
        for chunk in s_raw[..(ln - 1) * 2].chunks_exact(2) {
            units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        let txt = String::from_utf16(&units).ok()?;
        out.push((key, txt));
        pos += 8 + ln * 2;
    }
    if pos == n {
        Some(out)
    } else {
        None
    }
}

fn is_zh_cn_table(entries: &[(u32, String)]) -> bool {
    let mut cjk = 0usize;
    let mut kana = 0usize;
    let mut hangul = 0usize;
    let mut cyrillic = 0usize;
    let mut trad = 0usize;
    // Skip first 3 entries because some zh-CN tables keep Japanese dummy header "ダミー" at index 0.
    let sample_iter = entries.iter().filter(|(_, s)| !s.is_empty()).skip(2).take(180);
    for (_, s) in sample_iter {
        if s.contains('裝')
            || s.contains('攻') && s.contains('擊')
            || s.contains('體')
            || s.contains('氣')
            || s.contains('結') && s.contains('界')
            || s.contains('遠')
            || s.contains('陰')
            || s.contains('靈')
        {
            trad += 1;
        }
        for ch in s.chars() {
            match ch as u32 {
                0x3040..=0x30FF => kana += 1,
                0xAC00..=0xD7AF => hangul += 1,
                0x0400..=0x04FF => cyrillic += 1,
                0x4E00..=0x9FFF => cjk += 1,
                _ => {}
            }
        }
    }
    cjk >= 12 && kana == 0 && hangul == 0 && cyrillic == 0 && trad == 0
}

fn collect_zh_cn_texts(a17: &HashMap<usize, Vec<u8>>) -> HashMap<u32, String> {
    let mut indices: Vec<usize> = a17.keys().copied().collect();
    indices.sort_unstable();
    let mut zh = HashMap::with_capacity(32_000);
    // Explicitly ensure known core zh-CN tables (like 611 which has "ダミー" at index 0) are checked cleanly.
    let forced: HashSet<usize> = [25, 96, 163, 256, 297, 376, 441, 504, 571, 611, 644, 861, 866]
        .into_iter()
        .collect();
    for idx in indices {
        if let Some(raw) = a17.get(&idx) {
            if let Some(entries) = parse_text_table(raw) {
                if forced.contains(&idx) || is_zh_cn_table(&entries) {
                    for (k, v) in entries {
                        zh.insert(k, v);
                    }
                }
            }
        }
    }
    zh
}

/// Strip Koei inline control tags like `^09~BUFF~` and `^09~~`.
pub fn clean_game_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'^' {
            // Find first '~' then second '~'
            if let Some(t1) = input[i + 1..].find('~') {
                let after_t1 = i + 1 + t1 + 1;
                if let Some(t2) = input[after_t1..].find('~') {
                    i = after_t1 + t2 + 1;
                    continue;
                }
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out.trim().to_string()
}

fn classify_category(cat: u8) -> (&'static str, ItemKind, Option<StyleKind>, Option<ArmorWeight>) {
    use ArmorWeight::*;
    use ItemKind::*;
    use StyleKind::*;
    match cat {
        0x00 => ("刀", MeleeWeapon, None, None),
        0x01 => ("双刀", MeleeWeapon, None, None),
        0x02 => ("枪", MeleeWeapon, Some(Samurai), None),
        0x03 => ("斧", MeleeWeapon, Some(Samurai), None),
        0x04 => ("大太刀", MeleeWeapon, Some(Samurai), None),
        0x05 => ("薙刀镰", MeleeWeapon, Some(Samurai), None),
        0x06 => ("手甲", MeleeWeapon, None, None),
        0x07 => ("盾矛（武士）", MeleeWeapon, Some(Samurai), None),
        0x0C => ("锁镰", MeleeWeapon, Some(Ninja), None),
        0x0D => ("旋棍", MeleeWeapon, Some(Ninja), None),
        0x0E => ("手斧", MeleeWeapon, Some(Ninja), None),
        0x0F => ("机关棍", MeleeWeapon, Some(Ninja), None),
        0x11 => ("盾矛（忍者）", MeleeWeapon, Some(Ninja), None),
        0x14 => ("弓", RangedWeapon, Some(Shared), None),
        0x15 => ("火枪", RangedWeapon, Some(Shared), None),
        0x16 => ("大炮", RangedWeapon, Some(Shared), None),
        0x18 => ("头盔", Armor, None, Some(Light)),
        0x19 => ("头盔", Armor, None, Some(Medium)),
        0x1A => ("头盔", Armor, None, Some(Heavy)),
        0x1B => ("胸甲", Armor, None, Some(Light)),
        0x1C => ("胸甲", Armor, None, Some(Medium)),
        0x1D => ("胸甲", Armor, None, Some(Heavy)),
        0x1E => ("护手", Armor, None, Some(Light)),
        0x1F => ("护手", Armor, None, Some(Medium)),
        0x20 => ("护手", Armor, None, Some(Heavy)),
        0x21 => ("腿甲", Armor, None, Some(Light)),
        0x22 => ("腿甲", Armor, None, Some(Medium)),
        0x23 => ("腿甲", Armor, None, Some(Heavy)),
        0x24 => ("足具", Armor, None, Some(Light)),
        0x25 => ("足具", Armor, None, Some(Medium)),
        0x26 => ("足具", Armor, None, Some(Heavy)),
        0x27 => ("饰品", Accessory, Some(Shared), None),
        0x28 => ("饰品", Accessory, Some(Shared), None),
        0x36..=0x39 => ("魂核", SoulCore, Some(Shared), None),
        0x3A => ("武器（变体）", MeleeWeapon, None, None),
        0x3B => ("绘卷", Scroll, Some(Shared), None),
        _ => ("其他", Other, None, None),
    }
}

// Both name tables have a counted fixed-width region. [1178] also has a string tail.
fn target_name_keys(raw: &[u8], stride: usize, id: usize, key: usize) -> HashMap<u32, u32> {
    if raw.len() < 8 {
        return HashMap::new();
    }
    raw[8..]
        .chunks_exact(stride)
        .take(u32_le(raw, 4) as usize)
        .map(|row| (u32_le(row, id), u32_le(row, key)))
        .collect()
}

fn read_skill_effects(
    skills: &[u8],
    trees: &[u8],
    zh: &HashMap<u32, String>,
    templates: &mut HashMap<u16, EffectTemplateDef>,
) -> Vec<SkillEffects> {
    // [351] and [1094] are not in the same order. Join on the skill ID.
    let mut styles = HashMap::new();
    if trees.len() >= 8 {
        for row in trees[8..]
            .chunks_exact(0xC4)
            .take(u32_le(trees, 4) as usize)
        {
            let style = match row[0xAC] {
                21 => StyleKind::Samurai,
                22 => StyleKind::Ninja,
                23 => StyleKind::Shared,
                _ => continue,
            };
            styles.insert(u32_le(row, 0x18), style);
        }
    }
    let mut out = Vec::new();
    if skills.len() < 8 {
        return out;
    }
    for row in skills[8..]
        .chunks_exact(0x94)
        .take(u32_le(skills, 4) as usize)
    {
        let id = u32_le(row, 0);
        let [primary, secondary] = [0x40, 0x4C].map(|offset| {
            u16::try_from(u32_le(row, offset))
                .ok()
                .filter(|p| templates.contains_key(p))
                .unwrap_or_default()
        });
        if id == 0 || (primary == 0 && secondary == 0) {
            continue;
        }
        let Some(raw_name) = zh.get(&u32_le(row, 0x0C)) else {
            continue;
        };
        let name = clean_game_text(raw_name);
        if name.is_empty() || name == "备用" || name.contains("DUMMY") || name.contains('{') {
            continue;
        }
        // The generic template has no action target. The referring skill supplies it.
        if primary == 60860 {
            let template = templates.get_mut(&primary).unwrap();
            if template.name == "精力消耗减少{}" && template.desc == "Dammy的说明" {
                if let Some(desc) = zh
                    .get(&u32_le(row, 0x18))
                    .map(|s| clean_game_text(s))
                    .filter(|s| !s.is_empty() && !s.contains('{'))
                {
                    template.name = format!("精力消耗减少（{name}）");
                    template.desc = desc;
                }
            }
        }
        out.push(SkillEffects {
            id,
            name,
            style: styles.get(&id).copied(),
            primary,
            secondary,
        });
    }
    out
}

// [329] may supply literal text or one typed reference. The ID spaces overlap.
fn effect_target(
    row: &[u8],
    zh: &HashMap<u32, String>,
    skills: &HashMap<u32, u32>,
    weapons: &HashMap<u32, u32>,
    items: &HashMap<u16, ItemDef>,
) -> Option<String> {
    let text = |key: &u32| {
        zh.get(key)
            .map(|s| clean_game_text(s))
            .filter(|s| !s.is_empty())
    };
    let direct = u32_le(row, 0x38);
    if direct != 0 {
        if let Some(sub) = text(&direct) {
            return Some(sub);
        }
    }
    let (kind, id, name) = match (u32_le(row, 0x14), u32_le(row, 0x18), u32_le(row, 0x20)) {
        (0, 0, 0) => return None,
        (id, 0, 0) => ("技能", id, skills.get(&id).and_then(text)),
        (0, id, 0) => {
            let item = u16::try_from(id).ok().and_then(|id| items.get(&id));
            ("道具", id, item.map(|i| i.name.clone()))
        }
        (0, 0, id) => ("武器", id, weapons.get(&id).and_then(text)),
        _ => return None,
    };
    Some(
        name.filter(|s| !s.is_empty() && !s.contains("{}"))
            .unwrap_or_else(|| format!("【{kind} {id:#06X} 待核对】")),
    )
}

// [282] soul core -> [216] yokai -> [282] talismans. Resolve after reading all items:
// rows are unordered and several placeholder cores share the real Gaki's yokai ID.
fn soul_core_def(
    row: &[u8],
    yokai: &HashMap<u16, (String, &[u8])>,
    items: &HashMap<u16, ItemDef>,
    variants: &HashMap<u16, EffectVariantDef>,
) -> Option<SoulCoreDef> {
    let fixed_effect_ids = [u16_le(row, 0x158), u16_le(row, 0x15A)];
    if fixed_effect_ids.iter().any(|id| *id == 0 || !variants.contains_key(id)) {
        return None;
    }
    let (name, y) = yokai.get(&u16_le(row, 0x180))?;
    let yang = items.get(&u16::try_from(u32_le(y, 0x18)).ok()?)?;
    let yin = items.get(&u16::try_from(u32_le(y, 0x1C)).ok()?)?;
    if !yang.name.contains("{}") || yin.name.is_empty() || yin.name.contains("{}") {
        return None;
    }
    let count = |off| match u16_le(y, off) {
        0 | u16::MAX => None,
        n => Some(n),
    };
    Some(SoulCoreDef {
        yang: SoulTalisman {
            item_id: yang.item_id,
            name: yang.name.replacen("{}", name, 1),
            // Only Kappa differs (5 vs 4) on build 27435997. Await a game capture.
            equip_count: count(0x40).filter(|&n| n == u16_le(y, 0x42)),
        },
        yin: SoulTalisman {
            item_id: yin.item_id,
            name: yin.name.clone(),
            equip_count: count(0x48),
        },
        magic_requirements: [count(0x4C)?, count(0x4E)?],
        fixed_effect_ids,
    })
}

fn build_catalog_from_tables(
    source: String,
    zh: &HashMap<u32, String>,
    read: impl Fn(usize) -> Result<Option<Vec<u8>>, CatalogError>,
) -> Result<GameCatalog, CatalogError> {
    let required = |idx| {
        read(idx)?
            .filter(|raw| raw.len() >= 8)
            .ok_or_else(|| CatalogError::MissingTable(format!("archive_03[{idx}]")))
    };
    let raw282 = &required(282)?;
    let raw216 = &required(216)?;
    let raw329 = &required(329)?;
    let raw901 = &required(901)?;
    let raw273 = &required(273)?;
    // Older partial extracts can still load with explicit unresolved target IDs.
    let raw_skills = read(1094)?.unwrap_or_default();
    let skills = target_name_keys(&raw_skills, 0x94, 0, 0x0C);
    let weapons = target_name_keys(&read(1178)?.unwrap_or_default(), 0x80, 0x18, 0x1C);

    // 1. Yokai names (a03[216], stride 0x54)
    let cnt216 = u32_le(raw216, 4) as usize;
    let mut yokai_by_id = HashMap::with_capacity(cnt216);
    for r in 0..cnt216 {
        let base = 8 + r * 0x54;
        if base + 0x54 > raw216.len() {
            break;
        }
        let yid = u16_le(raw216, base + 0x0C);
        let nkey = u32_le(raw216, base + 0x10);
        if yid != 0 {
            if let Some(raw_name) = zh.get(&nkey) {
                let name = clean_game_text(raw_name);
                if !name.is_empty() {
                    yokai_by_id.insert(yid, (name, &raw216[base..base + 0x54]));
                }
            }
        }
    }

    // 2. Effect variants (a03[901], stride 0xD8)
    let cnt901 = u32_le(raw901, 4) as usize;
    let mut effect_variants: HashMap<u16, EffectVariantDef> = HashMap::with_capacity(cnt901);
    for r in 0..cnt901 {
        let base = 8 + r * 0xD8;
        if base + 0xD8 > raw901.len() {
            break;
        }
        let eid = u16_le(raw901, base);
        let pref = u16_le(raw901, base + 0x02);
        effect_variants.insert(
            eid,
            EffectVariantDef {
                effect_id: eid,
                prefix: pref,
                base_value: u32_le(raw901, base + 0x08),
                variance: u32_le(raw901, base + 0x0C),
                flags: u32_le(raw901, base + 0x1C),
                conflict_group: u32_le(raw901, base + 0x20),
                min_rarity: u32_le(raw901, base + 0x24),
            },
        );
    }

    // 3. Master items (a03[282], stride 0x1A0)
    let cnt282 = u32_le(raw282, 4) as usize;
    // Pre-index (weight, toughness) by item_id so armor rows can resolve their `+0x160` Divine/Ethereal template row.
    let mut raw282_armor_stats: HashMap<u16, (Option<u16>, Option<u16>)> =
        HashMap::with_capacity(cnt282 / 3);
    for r in 0..cnt282 {
        let base = 8 + r * 0x1A0;
        if base + 0x1A0 > raw282.len() {
            break;
        }
        let iid = u16_le(raw282, base + 0x152);
        if iid == 0 {
            continue;
        }
        let (_, kind, _, _) = classify_category(raw282[base + 0x15C]);
        if matches!(kind, ItemKind::Armor) {
            let wt = Some(u16_le(raw282, base + 0x98)).filter(|&v| v != 0 && v != u16::MAX);
            let tough = Some(u16_le(raw282, base + 0xFC)).filter(|&v| v != 0 && v != u16::MAX);
            raw282_armor_stats.insert(iid, (wt, tough));
        }
    }
    let mut items: HashMap<u16, ItemDef> = HashMap::with_capacity(cnt282);
    let mut shortcut_set = std::collections::BTreeSet::new();
    for r in 0..cnt282 {
        let base = 8 + r * 0x1A0;
        if base + 0x1A0 > raw282.len() {
            break;
        }
        let iid = u16_le(raw282, base + 0x152);
        if iid == 0 {
            continue;
        }
        let cat = raw282[base + 0x15C];
        let b19a = raw282[base + 0x19A];
        let b19d = raw282[base + 0x19D];
        let (cat_label, mut kind, style_hint, armor_weight) = classify_category(cat);
        // Differentiate consumables / Onmyo / Ninjutsu (b19a == 0) from Katana (cat == 0 && b19a != 0)
        if cat == 0 && b19a == 0 {
            kind = ItemKind::Other;
        }
        let nkey = u32_le(raw282, base + 0x68);
        let mut name = if nkey != 0 {
            zh.get(&nkey).map(|s| clean_game_text(s)).unwrap_or_default()
        } else {
            String::new()
        };
        if matches!(kind, ItemKind::SoulCore) && name.is_empty() {
            let yid = u16_le(raw282, base + 0x180);
            if let Some((yname, _)) = yokai_by_id.get(&yid) {
                name = format!("{yname}魂核");
            } else {
                name = format!("特殊魂核 ({iid:#06X})");
            }
        }
        // Collect real usable shortcut items (consumables, Onmyo talismans, Ninjutsu tools)
        if b19a == 0 && b19d != 0 && !name.is_empty() {
            let clean = name.trim();
            let skip = clean.contains("ダミー")
                || clean.contains("DUMMY")
                || clean.contains("{}")
                || clean.contains("测试")
                || clean.contains("备用");
            if !skip {
                let is_shortcut = matches!(b19d, 0x02..=0x2A | 0x7C..=0x7F)
                    || (b19d == 0x01
                        && (clean.ends_with("卷轴")
                            || clean.ends_with("之木")
                            || clean.ends_with("之铃")
                            || clean.ends_with("护符")));
                if is_shortcut {
                    shortcut_set.insert(clean.to_string());
                }
            }
        }

        // Armor attribute requirements in canonical order [体, 心, 刚, 武, 技, 智, 咒]
        let stat_reqs = if matches!(kind, ItemKind::Armor) {
            [
                raw282[base + 0x18C],
                raw282[base + 0x18E],
                raw282[base + 0x190],
                raw282[base + 0x192],
                raw282[base + 0x194],
                raw282[base + 0x196],
                raw282[base + 0x198],
            ]
        } else {
            [0u8; 7]
        };

        let fixed_set = u16_le(raw282, base + 0x154);
        let fixed_innate = u16_le(raw282, base + 0x158);
        let divine_ref_id = u16_le(raw282, base + 0x160);
        let (divine_weight_tenths, divine_toughness) =
            if matches!(kind, ItemKind::Armor) && divine_ref_id != 0 {
                raw282_armor_stats
                    .get(&divine_ref_id)
                    .copied()
                    .unwrap_or((None, None))
            } else {
                (None, None)
            };
        items.insert(
            iid,
            ItemDef {
                item_id: iid,
                name,
                category_id: cat,
                category: if cat == 0 && b19a == 0 {
                    "道具/术".to_string()
                } else {
                    cat_label.to_string()
                },
                kind,
                style_hint: equipment_style(kind, cat, u32_le(raw282, base + 0xB0), style_hint),
                armor_weight,
                base_weight_tenths: matches!(kind, ItemKind::Armor | ItemKind::Accessory)
                    .then(|| u16_le(raw282, base + 0x98))
                    .filter(|&v| v != 0 && v != u16::MAX),
                base_toughness: matches!(kind, ItemKind::Armor)
                    .then(|| u16_le(raw282, base + 0xFC))
                    .filter(|&v| v != 0 && v != u16::MAX),
                divine_weight_tenths,
                divine_toughness,
                fixed_set_eid: (fixed_set != 0).then_some(fixed_set),
                fixed_innate_eid: (fixed_innate != 0).then_some(fixed_innate),
                stat_reqs,
            },
        );
    }

    let soul_cores = raw282[8..].chunks_exact(0x1A0).take(cnt282)
        .filter(|row| matches!(row[0x15C], 0x36..=0x39))
        .filter_map(|row| {
            let core = soul_core_def(row, &yokai_by_id, &items, &effect_variants)?;
            Some((u16_le(row, 0x152), core))
        })
        .collect();

    // 4. Effect templates (a03[329], stride 0x70)
    let cnt329 = u32_le(raw329, 4) as usize;
    let mut effect_templates: HashMap<u16, EffectTemplateDef> = HashMap::with_capacity(cnt329);
    for r in 0..cnt329 {
        let base = 8 + r * 0x70;
        if base + 0x70 > raw329.len() {
            break;
        }
        let pref = u16_le(raw329, base + 0x0C);
        let set_id = u32_le(raw329, base + 0x08);
        let nkey = u32_le(raw329, base + 0x2C);
        let dkey = u32_le(raw329, base + 0x30);
        let fkey = u32_le(raw329, base + 0x34);
        let mut name = zh.get(&nkey).map(|s| clean_game_text(s)).unwrap_or_default();
        if name.contains("{}") {
            let row = &raw329[base..base + 0x70];
            let sub = effect_target(row, zh, &skills, &weapons, &items);
            if let Some(sub) = sub {
                name = name.replacen("{}", &sub, 1);
            }
        }
        let mut desc = zh
            .get(&dkey)
            .map(|s| clean_game_text(s))
            .unwrap_or_default();
        // Some generic descriptions are marked unused. The skill description in
        // +0x40 can still explain the direction, independent of the rolled value.
        if desc == "备用" && !name.is_empty() && name != "备用" {
            let key = u32_le(raw329, base + 0x40);
            if let Some(raw) = zh.get(&key).filter(|_| key != 0) {
                let skill_desc = clean_game_text(raw).replace("{}。", "。");
                if !skill_desc.is_empty() && !skill_desc.contains('{') {
                    desc = skill_desc;
                }
            }
        }
        if desc.contains('{') || name.contains("{0}") || name.contains("{1}") {
            let statuses = [0x38, 0x3C].map(|offset| {
                let key = u32_le(raw329, base + offset);
                zh.get(&key)
                    .map(|s| clean_game_text(s))
                    .filter(|s| key != 0 && !s.is_empty() && s != "备用")
            });
            if name.contains("{0}") || name.contains("{1}") {
                resolve_statuses(&mut name, &statuses, false);
                name = name
                    .replace("{0}", "【状态待核对】")
                    .replace("{1}", "【状态待核对】");
            }
            resolve_statuses(&mut desc, &statuses, true);
        }
        let fmt = zh.get(&fkey).map(|s| clean_game_text(s)).unwrap_or_default();
        effect_templates.insert(
            pref,
            EffectTemplateDef {
                prefix: pref,
                name,
                desc,
                fmt,
                set_id,
            },
        );
    }

    let skill_effects = read_skill_effects(
        &raw_skills,
        &read(351)?.unwrap_or_default(),
        zh,
        &mut effect_templates,
    );

    // 5. Set bonuses & Graces (a03[273], stride 0xDC)
    let cnt273 = u32_le(raw273, 4) as usize;
    let mut sets: Vec<SetBonusDef> = Vec::with_capacity(cnt273);
    for r in 0..cnt273 {
        let base = 8 + r * 0xDC;
        if base + 0xDC > raw273.len() {
            break;
        }
        let set_id = u32_le(raw273, base + 0x04);
        let pref = u16_le(raw273, base + 0x14);
        let Some(tpl) = effect_templates.get(&pref) else {
            continue;
        };
        if tpl.name.is_empty() {
            continue;
        }
        let mut bonuses = Vec::new();
        for t in 0..7 {
            let bo = base + 0x34 + t * 0x18;
            if bo + 0x18 > base + 0xDC {
                break;
            }
            let pieces = u32_le(raw273, bo);
            let bpref = u16_le(raw273, bo + 0x08);
            let bval = u32_le(raw273, bo + 0x10);
            if pieces == 0 || bpref == 0 {
                continue;
            }
            let (bname, formatted) = match effect_templates.get(&bpref) {
                Some(btpl) if btpl.name.contains("{}") => (
                    format!("{}【词条 {bpref} 待核对】", btpl.name),
                    btpl.format_value(bval),
                ),
                Some(btpl) => (btpl.name.clone(), btpl.format_value(bval)),
                None => (format!("0x{bpref:04X}"), bval.to_string()),
            };
            bonuses.push(SetTierBonus {
                pieces,
                tier_flags: Some(u32_le(raw273, bo + 0x04)),
                prefix: bpref,
                name: bname,
                raw_value: bval,
                formatted,
            });
        }
        let is_grace = tpl.name.contains("恩宠");
        sets.push(SetBonusDef {
            set_id,
            prefix: pref,
            name: tpl.name.clone(),
            is_grace,
            bonuses,
        });
    }

    Ok(GameCatalog {
        source,
        skill_effects,
        items,
        soul_cores,
        effect_templates,
        effect_variants,
        sets,
        shortcut_items: shortcut_set.into_iter().collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn style_flags_split_same_name_gear_without_guessing_ambiguous_masks() {
        use StyleKind::{Ninja, Samurai, Shared};
        let catalog = GameCatalog::load_embedded_default().unwrap();
        for (samurai, ninja) in [
            (6927, 44350),   // 家光的装饰刀
            (62755, 32738),  // 蜥蜴丸
            (57641, 49161),  // 山姥菜刀
            (31517, 48872),  // 染血双锲
            (28201, 35541),  // 南蛮战甲 头盔
            (44577, 917),    // 板甲 臂甲
            (16318, 64340),  // 炼金术师装束 靴子
        ] {
            let a = &catalog.items[&samurai];
            let b = &catalog.items[&ninja];
            assert_eq!((&a.name, a.category_id), (&b.name, b.category_id));
            assert_eq!((a.style_hint, b.style_hint), (Some(Samurai), Some(Ninja)));
        }
        assert_eq!(catalog.items[&52273].style_hint, Some(Shared));
        for flags in [0, 0x1803] {
            for category in [0, 1, 6, 0x19, 0x25] {
                let (_, kind, _, _) = classify_category(category);
                assert_eq!(equipment_style(kind, category, flags, Some(Samurai)), None);
            }
        }
    }

    #[test]
    fn archive_uses_each_items_own_flags() {
        let mut rows = vec![0; 8 + 4 * 0x1A0];
        rows[4] = 4;
        for (n, (category, flags)) in [(6, 0x0803u32), (6, 0x1003), (0x1C, 0x1021), (0x1C, 0x1800)]
            .into_iter().enumerate()
        {
            let start = 8 + n * 0x1A0;
            rows[start + 0x152] = (n + 1) as u8;
            rows[start + 0x15C] = category;
            rows[start + 0xB0..start + 0xB4].copy_from_slice(&flags.to_le_bytes());
        }
        let catalog = build_catalog_from_tables("test".into(), &HashMap::new(), |idx| {
            Ok(Some(if idx == 282 { rows.clone() } else { vec![0; 8] }))
        }).unwrap();
        assert_eq!(catalog.items[&1].style_hint, Some(StyleKind::Samurai));
        assert_eq!(catalog.items[&2].style_hint, Some(StyleKind::Ninja));
        assert_eq!(catalog.items[&3].style_hint, Some(StyleKind::Ninja));
        assert_eq!(catalog.items[&4].style_hint, None);
    }

    #[test]
    fn raw_skill_slots_and_status_text_follow_ids_not_names_or_values() {
        let mut skills = vec![0; 8 + 3 * 0x94];
        let mut trees = vec![0; 8 + 0xC4];
        let mut templates = vec![0; 8 + 2 * 0x70];
        let set = |table: &mut Vec<u8>, offset: usize, value: u32| {
            table[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
        };
        skills[4] = 3;
        trees[4] = 1;
        templates[4] = 2;
        for (j, key) in [1, 0, 2].into_iter().enumerate() {
            let start = 8 + j * 0x94;
            set(&mut skills, start, 10 + j as u32);
            set(&mut skills, start + 12, key);
            set(&mut skills, start + 0x40, 80);
            set(&mut skills, start + 0x4C, 81);
        }
        set(&mut trees, 8 + 0x18, 10);
        trees[8 + 0xAC] = 22;
        for j in 0..2 {
            let start = 8 + j * 0x70;
            set(&mut templates, start + 12, 80 + j as u32);
            set(&mut templates, start + 0x2C, 3);
            set(&mut templates, start + 0x30, 4 + j as u32);
            set(&mut templates, start + 0x38, 6);
            set(&mut templates, start + 0x3C, 7);
            set(&mut templates, start + 0x34, 8);
        }
        let zh = HashMap::from([
            (1, "示例技能".into()),
            (2, "SKILL NAME DUMMY".into()),
            (3, "同名".into()),
            (4, "先{1}再{0}".into()),
            (5, "先{}再{}".into()),
            (6, "甲".into()),
            (7, "乙".into()),
            (8, "+{}<dot>{}%".into()),
        ]);
        let cat = build_catalog_from_tables("test".into(), &zh, |idx| {
            Ok(Some(match idx {
                351 => trees.clone(),
                1094 => skills.clone(),
                329 => templates.clone(),
                _ => vec![0; 8],
            }))
        })
        .unwrap();
        assert_eq!(cat.skill_effects.len(), 1);
        let skill = &cat.skill_effects[0];
        assert_eq!((skill.primary, skill.secondary), (80, 81));
        assert_eq!(skill.style, Some(StyleKind::Ninja));
        assert_eq!(cat.effect_templates[&80].desc, "先“乙”再“甲”");
        assert_eq!(cat.effect_templates[&81].desc, "先“甲”再“乙”");
        assert_eq!(cat.effect_templates[&81].fmt, "+{}<dot>{}%");
        let mut missing = "先{}再{}".to_string();
        resolve_statuses(&mut missing, &[None, Some("乙".into())], true);
        assert_eq!(missing, "先{}再{}");
    }

    #[test]
    fn old_offline_exports_recover_only_the_matching_build_text() {
        let mut cat = GameCatalog::load_embedded_default().unwrap();
        cat.skill_effects.clear();
        cat.effect_templates.get_mut(&49557).unwrap().desc = "备用".into();
        cat.effect_templates.get_mut(&50021).unwrap().desc = "先{}再{}".into();
        let restored =
            GameCatalog::from_compressed_json(&cat.to_compressed_json().unwrap()).unwrap();
        assert!(restored.effect_templates[&50021].desc.contains("琢技加速"));
        assert!(restored.effect_templates[&49557].desc.contains("计量槽消耗量增加"));
        assert!(!restored.skill_effects.is_empty());
        cat.source = "other".into();
        let other = GameCatalog::from_compressed_json(&cat.to_compressed_json().unwrap()).unwrap();
        assert_eq!(other.effect_templates[&50021].desc, "先{}再{}");
        assert_eq!(other.effect_templates[&49557].desc, "备用");
        assert!(other.skill_effects.is_empty());
    }

    #[test]
    fn dynamic_names_follow_typed_ids_and_preserve_missing_targets() {
        // Deliberately reuse the same ID across all three target tables.
        let table = |stride: usize, fields: &[(usize, u32)]| {
            let mut raw = vec![0; 8 + stride];
            raw[4] = 1;
            for &(offset, value) in fields {
                raw[8 + offset..12 + offset].copy_from_slice(&value.to_le_bytes());
            }
            raw
        };
        let zh = HashMap::from([
            (1, "目标（{}）".to_owned()),
            (2, "武器名".to_owned()),
            (3, "技能名".to_owned()),
            (4, "道具名".to_owned()),
            (5, "直接文本".to_owned()),
        ]);
        let resolve = |field, direct, include_skills| {
            let cat = build_catalog_from_tables(String::new(), &zh, |idx| {
                Ok(match idx {
                    329 => Some(table(0x70, &[(12, 9), (0x2C, 1), (field, 42), (0x38, direct)])),
                    282 => Some(table(0x1A0, &[(0x152, 42), (0x68, 4)])),
                    1094 if include_skills => Some(table(0x94, &[(0, 42), (12, 3)])),
                    1094 => None,
                    1178 => Some(table(0x80, &[(0x18, 42), (0x1C, 2)])),
                    _ => Some(vec![0; 8]),
                })
            })
            .unwrap();
            cat.effect_templates[&9].name.clone()
        };
        assert_eq!(resolve(0x20, 0, true), "目标（武器名）");
        assert_eq!(resolve(0x14, 0, true), "目标（技能名）");
        assert_eq!(resolve(0x18, 0, true), "目标（道具名）");
        assert_eq!(resolve(0x14, 5, true), "目标（直接文本）");
        assert_eq!(resolve(0x14, 0, false), "目标（【技能 0x002A 待核对】）");
    }
}
