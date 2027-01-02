//! Synthetic save & catalog fixtures for cross-platform (macOS/Windows) unit testing
//! without committing real player saves or copyrighted game assets.

use crate::checksum::patch_user_checksum;
use crate::crypto::{encrypt_user_save, USER_SAVE_SIZE};
use crate::lfmb::{
    ArmorWeight, EffectTemplateDef, GameCatalog, ItemDef, ItemKind, SetBonusDef, SetTierBonus,
    StyleKind,
};
use crate::parser::{
    BAG_STRIDE, SCROLL_STRIDE, SET_EQ_TO_SC_OFFSET, SET_NAME_TO_EQ_OFFSET, STOREHOUSE_STRIDE,
};

const SYN_SCROLL_OFFSET: usize = 0x176F6E;
const SYN_BAG_OFFSET: usize = 0x270306;
const SYN_SH_OFFSET: usize = 0x18D9FA;
const SYN_SETS_OFFSET: usize = 0x7ABEA8;

pub fn synthetic_catalog() -> GameCatalog {
    let mut cat = GameCatalog::empty("synthetic_fixture");
    let items = [
        (0x8FBA, "童子切安纲", 0x00, "刀", ItemKind::MeleeWeapon, Some(StyleKind::Samurai), None),
        (0x4A07, "传家大铠　胸甲", 0x1D, "胸甲", ItemKind::Armor, None, Some(ArmorWeight::Heavy)),
        (0x5C5F, "八尺琼勾玉", 0x27, "饰品", ItemKind::Accessory, Some(StyleKind::Shared), None),
        (0xF4F8, "山彦魂核", 0x36, "魂核", ItemKind::SoulCore, Some(StyleKind::Shared), None),
        (0xE604, "百境百怪绘卷·顿悟", 0x3B, "绘卷", ItemKind::Scroll, Some(StyleKind::Shared), None),
        (0xD523, "百境百怪绘卷·战界", 0x3B, "绘卷", ItemKind::Scroll, Some(StyleKind::Shared), None),
    ];
    for (id, name, cid, cname, kind, style, weight) in items {
        cat.items.insert(
            id,
            ItemDef {
                item_id: id,
                name: name.into(),
                category_id: cid,
                category: cname.into(),
                kind,
                style_hint: style,
                armor_weight: weight,
                base_weight_tenths: None,
                base_toughness: None,
                divine_weight_tenths: None,
                divine_toughness: None,
                fixed_set_eid: None,
                fixed_innate_eid: None,
                stat_reqs: if matches!(kind, ItemKind::Armor) {
                    [0, 0, 5, 5, 0, 0, 0]
                } else {
                    [0; 7]
                },
            },
        );
    }

    let effs = [
        (0x1001, "武技伤害", "+{}<dot>{}%", 0),
        (0x1002, "近距离攻击的精力消耗降低", "-{}<dot>{}%", 0),
        (0x1003, "吸收精华可恢复体力", "+{}", 0),
        (0x1004, "组合效果的所需装备数", "-{}", 0),
        (0x2001, "稻荷神的恩宠", "", 839),
        (0x2002, "月读的恩宠", "", 840),
        (0x3001, "加贺百万石的荣华", "", 30069),
    ];
    for (pref, name, fmt, set_id) in effs {
        cat.effect_templates.insert(
            pref,
            EffectTemplateDef {
                prefix: pref,
                name: name.into(),
                desc: String::new(),
                fmt: fmt.into(),
                set_id,
            },
        );
    }

    cat.sets.push(SetBonusDef {
        set_id: 839,
        prefix: 0x2001,
        name: "稻荷神的恩宠".into(),
        is_grace: true,
        bonuses: vec![
            SetTierBonus {
                pieces: 2,
                tier_flags: Some(0),
                prefix: 0x1003,
                name: "体力".into(),
                raw_value: 150,
                formatted: "+150".into(),
            },
            SetTierBonus {
                pieces: 5,
                tier_flags: Some(0),
                prefix: 0x1001,
                name: "属性附武伤害".into(),
                raw_value: 100,
                formatted: "+10.0%".into(),
            },
        ],
    });
    cat
}

#[allow(clippy::too_many_arguments)]
fn write_record(
    buf: &mut [u8],
    off: usize,
    stride: usize,
    item_id: u16,
    level: u16,
    plus: u16,
    rarity: u8,
    flags1: u8,
    inv_index: u32,
    uid: u32,
    eq1: u8,
    eq2: u8,
    effects: &[(u16, u16, u32, u8, u8)],
) {
    buf[off..off + 2].copy_from_slice(&item_id.to_le_bytes());
    buf[off + 2..off + 4].copy_from_slice(&item_id.to_le_bytes());
    buf[off + 4..off + 6].copy_from_slice(&1u16.to_le_bytes());
    buf[off + 6..off + 8].copy_from_slice(&level.to_le_bytes());
    buf[off + 8..off + 10].copy_from_slice(&level.to_le_bytes());
    buf[off + 10..off + 12].copy_from_slice(&plus.to_le_bytes());
    buf[off + 0x18] = flags1;
    buf[off + 0x1C..off + 0x20].copy_from_slice(&inv_index.to_le_bytes());
    buf[off + 0x28..off + 0x2C].copy_from_slice(&uid.to_le_bytes());
    buf[off + 0x30] = rarity;
    for (i, &(pref, eid, val, b9, b10)) in effects.iter().take(7).enumerate() {
        let so = off + 0x34 + i * 0x18;
        buf[so..so + 4].copy_from_slice(&(pref as u32).to_le_bytes());
        buf[so + 4..so + 8].copy_from_slice(&(eid as u32).to_le_bytes());
        buf[so + 8..so + 12].copy_from_slice(&val.to_le_bytes());
        buf[so + 0x0D] = b9;
        buf[so + 0x0E] = b10;
    }
    if stride == BAG_STRIDE {
        buf[off + 0xE8] = eq1;
        buf[off + 0xEC] = eq2;
    }
}

/// Build an encrypted synthetic `SAVEDATA.BIN` covering duplicate same-name items,
/// star vs non-star affixes, backpack + storehouse + soul cores, unknown item, and a native set.
pub fn build_synthetic_encrypted_save() -> Vec<u8> {
    let mut plain = vec![0u8; USER_SAVE_SIZE];
    plain[SYN_BAG_OFFSET - 12..SYN_BAG_OFFSET]
        .copy_from_slice(&[0xdd, 0x61, 0x8a, 0x93, 0xc4, 0x27, 9, 0, 0xc0, 0x27, 9, 0]);
    plain[SYN_SCROLL_OFFSET - 12..SYN_SCROLL_OFFSET]
        .copy_from_slice(&[0x7f, 0x7c, 0x3a, 0xd7, 0x84, 0x6a, 1, 0, 0x80, 0x6a, 1, 0]);
    plain[SYN_SH_OFFSET - 12..SYN_SH_OFFSET]
        .copy_from_slice(&[0x50, 0x2a, 0x42, 0xfe, 4, 0x29, 0xe, 0, 0, 0x29, 0xe, 0]);
    plain[..6].copy_from_slice(b"RNNUSR");
    for (i, b) in plain[0x49..0x89].iter_mut().enumerate() {
        *b = (i as u8).wrapping_mul(13).wrapping_add(7);
    }
    plain[0x900190..0x900194].copy_from_slice(&0x0000_0975u32.to_le_bytes());

    // Bag[0]: Equipped Samurai weapon (童子切安纲, locked, star 武技伤害 + 稻荷神的恩宠)
    write_record(
        &mut plain,
        SYN_BAG_OFFSET,
        BAG_STRIDE,
        0x8FBA,
        195,
        48,
        5,
        0x84,
        0x1001,
        0x0001_0001,
        0x00,
        0x11,
        &[
            (0x1001, 0xA001, 121, 0x03, 0x04), // ★武技伤害 +12.1%
            (0x2001, 0xB001, 0, 0x0C, 0x02),   // 稻荷神的恩宠
        ],
    );

    // Bag[1]: Duplicate same-name weapon (童子切安纲, UNLOCKED, NORMAL 武技伤害 + 稻荷神的恩宠)
    write_record(
        &mut plain,
        SYN_BAG_OFFSET + BAG_STRIDE,
        BAG_STRIDE,
        0x8FBA,
        190,
        40,
        5,
        0x80,
        0x1002,
        0x0001_0002,
        0x11,
        0x11,
        &[
            (0x1001, 0xA001, 80, 0x03, 0x00), // Normal 武技伤害 +8.0%
            (0x2001, 0xB001, 0, 0x0C, 0x02),  // 稻荷神的恩宠
        ],
    );

    // Bag[2]: Duplicate same-name weapon (童子切安纲, UNLOCKED, 2 stars -> matches double-star template)
    write_record(
        &mut plain,
        SYN_BAG_OFFSET + 2 * BAG_STRIDE,
        BAG_STRIDE,
        0x8FBA,
        190,
        42,
        5,
        0x80,
        0x1003,
        0x0001_0003,
        0x11,
        0x11,
        &[
            (0x1001, 0xA001, 125, 0x03, 0x04), // ★武技伤害 +12.5%
            (0x1002, 0xA002, 136, 0x05, 0x04), // ★近距离攻击的精力消耗降低 -13.6%
            (0x2002, 0xB002, 0, 0x0C, 0x02),   // 月读的恩宠
        ],
    );

    // Bag[3]: Unknown item ID (must land in NeedsReview, never RemainingUnlocked!)
    write_record(
        &mut plain,
        SYN_BAG_OFFSET + 3 * BAG_STRIDE,
        BAG_STRIDE,
        0xBEEF,
        170,
        20,
        4,
        0x80,
        0x1004,
        0x0001_0004,
        0x11,
        0x11,
        &[(0x1003, 0xA003, 6, 0x14, 0x00)],
    );

    // Bag[4..6]: 3 Soul Cores of the same kind (山彦魂核) for Top-2 test
    for (idx, (plus, star)) in [(18u16, true), (12u16, false), (4u16, false)].iter().enumerate() {
        write_record(
            &mut plain,
            SYN_BAG_OFFSET + (4 + idx) * BAG_STRIDE,
            BAG_STRIDE,
            0xF4F8,
            170,
            *plus,
            3,
            0x80,
            0x1010 + idx as u32,
            0x0002_0001 + idx as u32,
            0x11,
            0x11,
            &[(0x1001, 0xA001, 50, 0x03, if *star { 0x04 } else { 0x00 })],
        );
    }

    // Storehouse[0..2]: 3 Yasakani Magatama with 稻荷神的恩宠 (Top-2 should keep highest 2)
    for (idx, (plus, stars)) in [(22u16, 2u8), (20u16, 1u8), (15u16, 0u8)].iter().enumerate() {
        let mut effs = vec![
            (0x1004, 0xA004, 1, 0x4C, 0x00), // 组合效果所需装备数 -1
            (0x2001, 0xB001, 0, 0x0C, 0x02), // 稻荷神的恩宠
        ];
        if *stars >= 1 {
            effs.push((0x1001, 0xA001, 90, 0x03, 0x04));
        }
        if *stars >= 2 {
            effs.push((0x1002, 0xA002, 110, 0x05, 0x04));
        }
        write_record(
            &mut plain,
            SYN_SH_OFFSET + idx * STOREHOUSE_STRIDE,
            STOREHOUSE_STRIDE,
            0x5C5F,
            170,
            *plus,
            4,
            0x80,
            0x2001 + idx as u32,
            0x0003_0001 + idx as u32,
            0x11,
            0x11,
            &effs,
        );
    }

    // Scrolls[0]: Unlocked scroll (flags+0x1B = 0x0D, remaining+0x33 = 3, clear_count+0x0C = 12)
    write_record(
        &mut plain,
        SYN_SCROLL_OFFSET,
        SCROLL_STRIDE,
        0xE604,
        180,
        0,
        4,
        0x84,
        0x3001,
        0x0004_0001,
        0x11,
        0x11,
        &[
            (0x1001, 0xA001, 60, 0x43, 0x00), // Fixed 1st affix
            (0x1002, 0xA002, 55, 0x05, 0x04), // Star random affix
            (0x2001, 0xB001, 0, 0x0C, 0x02),  // Grace
        ],
    );
    plain[SYN_SCROLL_OFFSET + 0x0C..SYN_SCROLL_OFFSET + 0x0E].copy_from_slice(&12u16.to_le_bytes());
    plain[SYN_SCROLL_OFFSET + 0x1B] = 0x0D;
    plain[SYN_SCROLL_OFFSET + 0x33] = 3;

    // Scrolls[1]: Unrevealed scroll (flags+0x1B = 0x06, remaining+0x33 = 6, clear_count+0x0C = 0)
    let scr1 = SYN_SCROLL_OFFSET + SCROLL_STRIDE;
    write_record(
        &mut plain,
        scr1,
        SCROLL_STRIDE,
        0xD523,
        185,
        0,
        4,
        0x80,
        0x3002,
        0x0004_0002,
        0x11,
        0x11,
        &[
            (0x1003, 0xA003, 30, 0x4C, 0x00), // Fixed 1st affix (visible)
            (0x1001, 0xA001, 80, 0x03, 0x00), // Hidden until cleared
            (0x2002, 0xB002, 0, 0x0C, 0x02),  // Hidden grace until cleared
        ],
    );
    plain[scr1 + 0x1B] = 0x06;
    plain[scr1 + 0x33] = 6;

    // Native Equipment Set[0]: "稻荷测试套" referencing Bag[0] (present) + 1 missing armor (stale ref) + Bag[4] Soul Core
    let start = SYN_SETS_OFFSET - 0x2ef0;
    plain[start-12..start].copy_from_slice(&[0x68,0xb0,0x6a,0x7d,0x44,0x10,0x0a,0,0x40,0x10,0x0a,0]);
    plain[start] = 1;
    let set_name_utf16: Vec<u16> = "稻荷测试套".encode_utf16().collect();
    for (i, u) in set_name_utf16.iter().enumerate() {
        plain[SYN_SETS_OFFSET + i * 2..SYN_SETS_OFFSET + i * 2 + 2]
            .copy_from_slice(&u.to_le_bytes());
    }
    for (i, value) in [1u32, 6, 5, 5, 5, 5, 5, 5].into_iter().enumerate() {
        let off = SYN_SETS_OFFSET + 0x1ed0 + i * 4;
        plain[off..off + 4].copy_from_slice(&value.to_le_bytes());
    }
    let set_eq = SYN_SETS_OFFSET + SET_NAME_TO_EQ_OFFSET;
    // Copy Bag[0] first 0xE8 bytes into set slot 0
    let bag0_copy = plain[SYN_BAG_OFFSET..SYN_BAG_OFFSET + STOREHOUSE_STRIDE].to_vec();
    plain[set_eq..set_eq + STOREHOUSE_STRIDE].copy_from_slice(&bag0_copy);
    // Write a missing/stale armor in set slot 4 (inv_index 0x9999 not in bag/storehouse)
    write_record(
        &mut plain,
        set_eq + 4 * STOREHOUSE_STRIDE,
        STOREHOUSE_STRIDE,
        0x4A07,
        190,
        40,
        5,
        0x84,
        0x9999,
        0x0009_9999,
        0x11,
        0x11,
        &[(0x2001, 0xB001, 0, 0x0C, 0x02)],
    );
    // Copy Bag[4] Soul Core into set soul core slot 0
    let sc0_copy = plain[SYN_BAG_OFFSET + 4 * BAG_STRIDE..SYN_BAG_OFFSET + 4 * BAG_STRIDE + STOREHOUSE_STRIDE].to_vec();
    let set_sc = set_eq + SET_EQ_TO_SC_OFFSET;
    plain[set_sc..set_sc + STOREHOUSE_STRIDE].copy_from_slice(&sc0_copy);

    patch_user_checksum(&mut plain).expect("patch synthetic checksum");
    encrypt_user_save(&plain).expect("encrypt synthetic save")
}
