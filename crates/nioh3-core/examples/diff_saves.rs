//! Read-only byte-level plaintext diff between two Nioh 3 USR save copies.
//!
//! Usage:
//!   cargo run --release -p nioh3-core --example diff_saves -- <saveA.BIN> <saveB.BIN> [catalog_dir]

use nioh3_core::checksum::verify_user_checksum;
use nioh3_core::crypto::decrypt_user_save;
use nioh3_core::lfmb::GameCatalog;
use nioh3_core::parser::{parse_user_save, BAG_SLOTS, BAG_STRIDE, STOREHOUSE_SLOTS, STOREHOUSE_STRIDE};
use std::collections::HashMap;
use std::path::Path;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("Usage: diff_saves <A.BIN> <B.BIN> [Nioh3/archive]");
        std::process::exit(1);
    }
    let raw_a = std::fs::read(&args[1]).expect("read A");
    let raw_b = std::fs::read(&args[2]).expect("read B");
    let plain_a = decrypt_user_save(&raw_a).expect("decrypt A");
    let plain_b = decrypt_user_save(&raw_b).expect("decrypt B");
    let cs_a = verify_user_checksum(&plain_a).expect("cs A");
    let cs_b = verify_user_checksum(&plain_b).expect("cs B");
    println!("A checksum valid={} ({:#010x}) | B checksum valid={} ({:#010x})", cs_a.valid, cs_a.stored, cs_b.valid, cs_b.stored);

    // 1. Raw byte diff grouped into contiguous ranges
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    let mut i = 0usize;
    while i < plain_a.len() {
        if plain_a[i] != plain_b[i] {
            let start = i;
            while i < plain_a.len() && plain_a[i] != plain_b[i] {
                i += 1;
            }
            ranges.push((start, i));
        } else {
            i += 1;
        }
    }
    let total_changed: usize = ranges.iter().map(|(s, e)| e - s).sum();
    println!("Total plaintext byte diffs: {total_changed} bytes across {} contiguous ranges", ranges.len());

    // 2. If catalog provided, also parse both and show high-level item diffs (locks, moves, adds, removes)
    let catalog = if args.len() >= 4 {
        let p = Path::new(&args[3]);
        if p.join("archive_03.bin").is_file() {
            GameCatalog::load_from_game_archive_dir(p).expect("load cat")
        } else {
            GameCatalog::load_from_unpacked_dir(p).expect("load unpacked")
        }
    } else {
        GameCatalog::empty("none")
    };
    let snap_a = parse_user_save(&raw_a, "A", &catalog).expect("parse A");
    let snap_b = parse_user_save(&raw_b, "B", &catalog).expect("parse B");

    let bag_start = snap_a.anchors.backpack_offset;
    let bag_end = bag_start + BAG_SLOTS * BAG_STRIDE;
    let sh_start = snap_a.anchors.storehouse_offset.unwrap_or(0);
    let sh_end = sh_start + STOREHOUSE_SLOTS * STOREHOUSE_STRIDE;

    println!("\n=== Byte Diff Ranges (first 40) ===");
    for &(s, e) in ranges.iter().take(40) {
        let region = if s < 0x190 {
            "HEADER".to_string()
        } else if s >= 0x900190 {
            "CHECKSUM_TAIL".to_string()
        } else if s >= bag_start && s < bag_end {
            let slot = (s - bag_start) / BAG_STRIDE;
            let rel = (s - bag_start) % BAG_STRIDE;
            format!("BACKPACK[slot={slot}, +{rel:#x}]")
        } else if sh_start > 0 && s >= sh_start && s < sh_end {
            let slot = (s - sh_start) / STOREHOUSE_STRIDE;
            let rel = (s - sh_start) % STOREHOUSE_STRIDE;
            format!("STOREHOUSE[slot={slot}, +{rel:#x}]")
        } else {
            "OTHER".to_string()
        };
        let a_hex: String = plain_a[s..e.min(s + 16)].iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(" ");
        let b_hex: String = plain_b[s..e.min(s + 16)].iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(" ");
        println!("  {s:#08x}..{e:#08x} ({:3}B) [{region:28}] : {a_hex}  ->  {b_hex}", e - s);
    }

    // 3. Semantic item diff by UID!
    let by_uid_a: HashMap<u32, _> = snap_a.items.iter().map(|it| (it.uid, it)).collect();
    let by_uid_b: HashMap<u32, _> = snap_b.items.iter().map(|it| (it.uid, it)).collect();

    println!("\n=== Semantic Item Changes (matched by UID +0x28) ===");
    let mut changes = 0usize;
    for (uid, a) in &by_uid_a {
        match by_uid_b.get(uid) {
            None => {
                changes += 1;
                println!("  REMOVED uid={uid:#010x} inv={:#06x} {} Lv.{} (+{}) loc={:?} slot={}", a.inv_index, a.name, a.level, a.plus_value, a.location, a.slot_index);
            }
            Some(b) => {
                if a.flags1 != b.flags1 || a.flags2 != b.flags2 || a.location != b.location || a.slot_index != b.slot_index || a.inv_index != b.inv_index {
                    changes += 1;
                    println!("  CHANGED uid={uid:#010x} {} Lv.{} (+{}) grace={:?}:", a.name, a.level, a.plus_value, a.grace_name);
                    if a.inv_index != b.inv_index { println!("    inv_index: {:#06x} -> {:#06x}", a.inv_index, b.inv_index); }
                    if a.location != b.location || a.slot_index != b.slot_index { println!("    location: {:?}[{}] -> {:?}[{}]", a.location, a.slot_index, b.location, b.slot_index); }
                    if a.flags1 != b.flags1 { println!("    flags1 (+0x18): {:#04x} (locked={}) -> {:#04x} (locked={}) [xor={:#04x}]", a.flags1, a.locked, b.flags1, b.locked, a.flags1 ^ b.flags1); }
                    if a.flags2 != b.flags2 { println!("    flags2 (+0x1A): {:#04x} -> {:#04x}", a.flags2, b.flags2); }
                }
            }
        }
    }
    for (uid, b) in &by_uid_b {
        if !by_uid_a.contains_key(uid) {
            changes += 1;
            println!("  ADDED   uid={uid:#010x} inv={:#06x} {} Lv.{} (+{}) loc={:?} slot={}", b.inv_index, b.name, b.level, b.plus_value, b.location, b.slot_index);
        }
    }
    if changes == 0 {
        println!("  (no item changes detected)");
    }
}
