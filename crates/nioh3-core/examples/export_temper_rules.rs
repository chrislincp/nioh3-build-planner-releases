//! Export compact offline `temper_rules_v3110.json.gz` from local Nioh 3 `archive/` dir.
//!
//! Usage:
//!   cargo run --release --locked -p nioh3-core --example export_temper_rules -- <path-to-Nioh3/archive> [out.json.gz]

use nioh3_core::temper_rules::TemperRules;
use std::path::Path;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 2 {
        eprintln!("Usage: export_temper_rules <Nioh3/archive> [output_path]");
        std::process::exit(1);
    }
    let archive_dir = Path::new(&args[1]);
    let out_path = args
        .get(2)
        .map(String::as_str)
        .unwrap_or("crates/nioh3-core/data/temper_rules_v3110.json.gz");

    let mut rules = TemperRules::load_from_archive_dir(archive_dir).expect("load temper rules");
    rules.game_build = nioh3_core::LATEST_RULES_BUILD.to_owned();
    let gz = rules.to_compressed_json().expect("compress temper rules");
    std::fs::write(out_path, &gz).expect("write temper rules");

    let sc_gated: Vec<(u16, u16)> = rules
        .effects
        .iter()
        .filter(|e| e.col_weights.iter().any(|&(c, _)| (54..=57).contains(&c)) && e.progress_gate > 0)
        .map(|e| (e.effect_id, e.progress_gate))
        .collect();
    let sc_total = rules
        .effects
        .iter()
        .filter(|e| e.col_weights.iter().any(|&(c, _)| (54..=57).contains(&c)))
        .count();
    println!(
        "Exported {} ({} bytes): {} items, {} effects (soul_core={}, gated={}), {} groups, {} categories, {} level rows, {} rarity rows",
        out_path,
        gz.len(),
        rules.items.len(),
        rules.effects.len(),
        sc_total,
        sc_gated.len(),
        rules.groups.len(),
        rules.categories.len(),
        rules.level_curve.len(),
        rules.rarity_rolls.len(),
    );
    if !sc_gated.is_empty() {
        println!("  Soul Core gated effects sample: {:?}", &sc_gated[..sc_gated.len().min(10)]);
    }
}
