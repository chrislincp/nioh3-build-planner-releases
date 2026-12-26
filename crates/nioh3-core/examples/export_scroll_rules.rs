//! Export compact offline `scroll_rules_v3110.json.gz` from local Nioh 3 `archive/` dir.
//!
//! Usage:
//!   cargo run --release --locked -p nioh3-core --example export_scroll_rules -- <path-to-Nioh3/archive> [out.json.gz]

use nioh3_core::scroll_sim::ScrollRules;
use std::path::Path;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 2 {
        eprintln!("Usage: export_scroll_rules <Nioh3/archive> [output_path]");
        std::process::exit(1);
    }
    let archive_dir = Path::new(&args[1]);
    let out_path = args
        .get(2)
        .map(String::as_str)
        .unwrap_or("crates/nioh3-core/data/scroll_rules_v3110.json.gz");

    let mut rules = ScrollRules::load_from_archive_dir(archive_dir).expect("load scroll rules");
    rules.game_build = nioh3_core::LATEST_RULES_BUILD.to_owned();
    let gz = rules.to_compressed_json().expect("compress scroll rules");
    std::fs::write(out_path, &gz).expect("write scroll rules");
    println!(
        "Exported {} ({} bytes): {} scroll items, {} effects, {} groups, {} categories, {} level rows, {} params",
        out_path,
        gz.len(),
        rules.scroll_items.len(),
        rules.effects.len(),
        rules.groups.len(),
        rules.categories.len(),
        rules.level_curve.len(),
        rules.params.len()
    );
}
