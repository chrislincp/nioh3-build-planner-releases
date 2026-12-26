//! Read-only byte-level and semantic diff focused on the Scrolls region (`0xE8` x 400).
//!
//! Usage:
//!   cargo run --release --locked -p nioh3-core --example diff_scrolls -- <A.BIN> <B.BIN>

use nioh3_core::crypto::decrypt_user_save;
use nioh3_core::lfmb::GameCatalog;
use nioh3_core::parser::{parse_user_save, ItemLocation, SCROLL_SLOTS, SCROLL_STRIDE};
use std::collections::HashMap;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() >= 4 && args[1] == "--amrita" {
        let pa = decrypt_user_save(&std::fs::read(&args[2]).unwrap()).unwrap();
        let pb = decrypt_user_save(&std::fs::read(&args[3]).unwrap()).unwrap();
        println!("Region 0x3DDE20..0x3DDF20 (A = S0_before):");
        dump_hex(&pa, 0x3DDE20, 0x3DDF20);
        println!("Region 0x3DDE20..0x3DDF20 (B = Live):");
        dump_hex(&pb, 0x3DDE20, 0x3DDF20);
        // Check tagged fields around 0x3DDE50..0x3DE020
        for off in 0x3DDE40..0x3DE000 {
            let va = u64::from_le_bytes(pa[off..off + 8].try_into().unwrap());
            let vb = u64::from_le_bytes(pb[off..off + 8].try_into().unwrap());
            if vb > 1_000_000 && vb < 1_000_000_000_000 && vb != va {
                if off >= 8 {
                    let tag = u32::from_le_bytes(pb[off - 8..off - 4].try_into().unwrap());
                    let sz = u32::from_le_bytes(pb[off - 4..off].try_into().unwrap());
                    if sz == 8 || sz == 4 || sz == 12 {
                        println!("  TAGGED off={off:#08x} tag={tag:#010x} sz={sz}: A={va} -> B={vb} (delta={})", vb as i128 - va as i128);
                    }
                }
            }
        }
        return;
    }
    if args.len() >= 4 && args[1] == "--dump" {
        let raw = std::fs::read(&args[2]).expect("read save");
        let slot: usize = args[3].parse().expect("slot");
        let plain = decrypt_user_save(&raw).expect("decrypt");
        let catalog = GameCatalog::load_embedded_default().expect("load cat");
        let snap = parse_user_save(&raw, "dump", &catalog).expect("parse");
        let off = snap.anchors.scrolls_offset.expect("scrolls") + slot * SCROLL_STRIDE;
        let hex: String = plain[off..off + SCROLL_STRIDE].iter().map(|b| format!("{b:02X}")).collect();
        println!("{hex}");
        return;
    }
    if args.len() >= 3 && args[1] == "--list" {
        let raw = std::fs::read(&args[2]).expect("read save");
        let plain = decrypt_user_save(&raw).expect("decrypt");
        let catalog = GameCatalog::load_embedded_default().expect("load cat");
        let snap = parse_user_save(&raw, "list", &catalog).expect("parse");
        let scr_off = snap.anchors.scrolls_offset.expect("scrolls");
        println!("slot | name | Lv | rar | unl | +0x0C | +0x1B | +0x31 | +0x32 | +0x33 | effs | +0x20..23");
        for it in snap.items.iter().filter(|i| matches!(i.location, ItemLocation::Scrolls)) {
            let o = scr_off + it.slot_index * SCROLL_STRIDE;
            let b = &plain[o..o + SCROLL_STRIDE];
            let c0c = u16::from_le_bytes([b[0x0C], b[0x0D]]);
            if it.scroll_unlocked == Some(true) || c0c > 0 || b[0x32] > 0 || it.effects.len() >= 6 {
                println!(
                    "{:3} | {} | {:3} | {} | {:?} | {:5} | {:#04x} | {:#04x} | {:5} | {:5} | {:4} | {:02X}{:02X}{:02X}{:02X}",
                    it.slot_index, it.name, it.level, it.rarity, it.scroll_unlocked.unwrap_or(false),
                    c0c, b[0x1B], b[0x31], b[0x32], b[0x33], it.effects.len(),
                    b[0x20], b[0x21], b[0x22], b[0x23]
                );
            }
        }
        return;
    }
    if args.len() < 3 {
        eprintln!("Usage: diff_scrolls <A.BIN> <B.BIN>");
        std::process::exit(1);
    }
    let raw_a = std::fs::read(&args[1]).expect("read A");
    let raw_b = std::fs::read(&args[2]).expect("read B");
    let plain_a = decrypt_user_save(&raw_a).expect("decrypt A");
    let plain_b = decrypt_user_save(&raw_b).expect("decrypt B");
    let catalog = GameCatalog::load_embedded_default().expect("load embedded catalog");

    let snap_a = parse_user_save(&raw_a, "A", &catalog).expect("parse A");
    let snap_b = parse_user_save(&raw_b, "B", &catalog).expect("parse B");

    let scr_a = snap_a.anchors.scrolls_offset.expect("scrolls_offset A");
    let scr_b = snap_b.anchors.scrolls_offset.expect("scrolls_offset B");
    println!("Scrolls anchor: A={scr_a:#x}, B={scr_b:#x}");

    let map_a: HashMap<usize, _> = snap_a
        .items
        .iter()
        .filter(|i| matches!(i.location, ItemLocation::Scrolls))
        .map(|i| (i.slot_index, i))
        .collect();
    let map_b: HashMap<usize, _> = snap_b
        .items
        .iter()
        .filter(|i| matches!(i.location, ItemLocation::Scrolls))
        .map(|i| (i.slot_index, i))
        .collect();

    let mut changed_slots = 0usize;
    for slot in 0..SCROLL_SLOTS {
        let off_a = scr_a + slot * SCROLL_STRIDE;
        let off_b = scr_b + slot * SCROLL_STRIDE;
        let rec_a = &plain_a[off_a..off_a + SCROLL_STRIDE];
        let rec_b = &plain_b[off_b..off_b + SCROLL_STRIDE];
        if rec_a == rec_b {
            continue;
        }
        changed_slots += 1;
        println!("\n==================== SCROLL SLOT {slot} (off={off_a:#x}) ====================");
        if let Some(a) = map_a.get(&slot) {
            println!(
                "  A: {} Lv.{} uid={:#010x} inv={:#06x} unlocked={:?} rem={:?} clear={:?} f1={:#04x} f2={:#04x}",
                a.name, a.level, a.uid, a.inv_index, a.scroll_unlocked, a.scroll_remaining_attempts, a.scroll_clear_count, a.flags1, a.flags2
            );
        } else {
            println!("  A: <empty>");
        }
        if let Some(b) = map_b.get(&slot) {
            println!(
                "  B: {} Lv.{} uid={:#010x} inv={:#06x} unlocked={:?} rem={:?} clear={:?} f1={:#04x} f2={:#04x}",
                b.name, b.level, b.uid, b.inv_index, b.scroll_unlocked, b.scroll_remaining_attempts, b.scroll_clear_count, b.flags1, b.flags2
            );
        } else {
            println!("  B: <empty>");
        }

        println!("  Byte-level diffs within 0xE8 record:");
        for rel in 0..SCROLL_STRIDE {
            if rec_a[rel] != rec_b[rel] {
                println!(
                    "    +{rel:#04x}: {:#04x} -> {:#04x} (xor={:#04x})",
                    rec_a[rel],
                    rec_b[rel],
                    rec_a[rel] ^ rec_b[rel]
                );
            }
        }

        if let Some(a) = map_a.get(&slot) {
            println!("  A effects ({}):", a.effects.len());
            for e in &a.effects {
                println!(
                    "    [slot {}] {} {} (raw={} prefix={:#06x} eid={:#06x} b9={:#04x} b10={:#04x} fixed={} star={} temp={} grace={})",
                    e.slot, e.name, e.formatted_value, e.raw_value, e.prefix, e.effect_id, e.meta_b9, e.meta_b10, e.is_fixed, e.is_star, e.is_tempered, e.is_grace
                );
            }
        }
        if let Some(b) = map_b.get(&slot) {
            println!("  B effects ({}):", b.effects.len());
            for e in &b.effects {
                println!(
                    "    [slot {}] {} {} (raw={} prefix={:#06x} eid={:#06x} b9={:#04x} b10={:#04x} fixed={} star={} temp={} grace={})",
                    e.slot, e.name, e.formatted_value, e.raw_value, e.prefix, e.effect_id, e.meta_b9, e.meta_b10, e.is_fixed, e.is_star, e.is_tempered, e.is_grace
                );
            }
        }

        println!("  A header (0x00..0x34):");
        dump_hex(rec_a, 0, 0x34);
        println!("  B header (0x00..0x34):");
        dump_hex(rec_b, 0, 0x34);
        println!("  A tail (0xDC..0xE8):");
        dump_hex(rec_a, 0xDC, 0xE8);
        println!("  B tail (0xDC..0xE8):");
        dump_hex(rec_b, 0xDC, 0xE8);
    }
    println!("\nTotal changed scroll slots: {changed_slots}");
}

fn dump_hex(buf: &[u8], start: usize, end: usize) {
    let mut off = start;
    while off < end {
        let line_end = (off + 16).min(end);
        let hex: String = buf[off..line_end]
            .iter()
            .map(|b| format!("{b:02X}"))
            .collect::<Vec<_>>()
            .join(" ");
        println!("    +{off:02X}: {hex}");
        off = line_end;
    }
}
