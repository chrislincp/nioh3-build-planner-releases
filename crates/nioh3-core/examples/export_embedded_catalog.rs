//! Generate the bundled offline Simplified Chinese `GameCatalog` (`catalog_zh_v3110.json.gz`).
//!
//! Usage:
//!   cargo run --release -p nioh3-core --example export_embedded_catalog -- <unpacked_or_archive_dir> <output_gz_path>

use nioh3_core::lfmb::GameCatalog;
use std::env;
use std::fs;
use std::path::PathBuf;

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 3 {
        eprintln!("Usage: {} <unpacked_dir> <out_gz_path>", args[0]);
        std::process::exit(2);
    }
    let src = PathBuf::from(&args[1]);
    let dst = PathBuf::from(&args[2]);

    let mut cat = if src.join("archive_03.bin").is_file() {
        GameCatalog::load_from_game_archive_dir(&src).expect("load game archive")
    } else {
        GameCatalog::load_from_unpacked_dir(&src).expect("load unpacked dir")
    };
    // Sanitize source label (never leak local machine paths into bundled data!)
    cat.source = "embedded_offline:v3.1.1.0-build27649325-zhCN".to_string();

    let gz = cat.to_compressed_json().expect("compress catalog");
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).expect("create data dir");
    }
    fs::write(&dst, &gz).expect("write compressed catalog");

    println!(
        "Exported embedded offline catalog to {}: {} bytes ({:.1} KB) — {} items, {} templates, {} variants, {} sets",
        dst.display(),
        gz.len(),
        gz.len() as f64 / 1024.0,
        cat.items.len(),
        cat.effect_templates.len(),
        cat.effect_variants.len(),
        cat.sets.len()
    );
}
