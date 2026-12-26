//! Read-only CLI smoke test: loads a Nioh 3 save copy + local game archive directory and prints a sanitized report.
//!
//! Usage:
//!   cargo run --release --example inspect_save -- <path-to-SAVEDATA.BIN> <path-to-Nioh3/archive>

use nioh3_core::lfmb::GameCatalog;
use nioh3_core::parser::parse_user_save;
use std::path::Path;
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("Usage: inspect_save <SAVEDATA.BIN> <Nioh3/archive or research/unpacked-27435997>");
        std::process::exit(1);
    }
    let save_path = Path::new(&args[1]);
    let cat_path = Path::new(&args[2]);

    let t0 = Instant::now();
    let catalog = if cat_path.join("archive_03.bin").is_file() {
        GameCatalog::load_from_game_archive_dir(cat_path).expect("load game archive")
    } else {
        GameCatalog::load_from_unpacked_dir(cat_path).expect("load unpacked dir")
    };
    let cat_ms = t0.elapsed().as_millis();

    let t1 = Instant::now();
    let raw = std::fs::read(save_path).expect("read save copy");
    let snap = parse_user_save(&raw, "local_backup_copy", &catalog).expect("parse save");
    let parse_ms = t1.elapsed().as_millis();

    println!("Catalog loaded in {cat_ms} ms: {} items, {} effect templates, {} variants, {} sets/graces",
        catalog.items.len(), catalog.effect_templates.len(), catalog.effect_variants.len(), catalog.sets.len());
    println!("Save parsed in {parse_ms} ms (decrypt + checksum + dynamic scan + sets):");
    println!("  checksum_valid={} (seed={:#010x}, stored={:#010x})", snap.checksum_valid, snap.checksum_seed, snap.checksum_stored);
    println!("  detection_mode={} | bag={:#x}, sh={:?}, sets={:?}",
        snap.anchors.detection_mode, snap.anchors.backpack_offset, snap.anchors.storehouse_offset, snap.anchors.equipment_sets_offset);
    println!("  stats: total={} | bag_eq={} | bag_sc={} | storehouse={} | scrolls={} | equipped={} | locked={} | unknown={}",
        snap.stats.total_items, snap.stats.backpack_equipment, snap.stats.backpack_soul_cores,
        snap.stats.storehouse_equipment, snap.stats.scrolls, snap.stats.equipped_count,
        snap.stats.locked_count, snap.stats.unknown_count);
    println!("  unique_uid={} | unique_inv_index={}", snap.stats.unique_uid_verified, snap.stats.unique_inv_index_verified);
    println!("  native_sets ({}):", snap.native_sets.len());
    for s in &snap.native_sets {
        println!("    [{}] {} | eq={} sc={} missing={} | samurai_sets={} ninja_sets={}",
            s.index, s.name, s.items.len(), s.soul_cores.len(), s.missing_count,
            s.samurai_sets.iter().map(|x| format!("{}({}件)", x.name, x.effective_pieces)).collect::<Vec<_>>().join(", "),
            s.ninja_sets.iter().map(|x| format!("{}({}件)", x.name, x.effective_pieces)).collect::<Vec<_>>().join(", "));
    }
}
