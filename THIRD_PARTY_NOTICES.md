# Third-Party Notices

This repository (`nioh3-build-planner`) is licensed under the **GNU General Public License v3.0 (GPL-3.0)**; see [LICENSE](LICENSE).

The following upstream open-source projects were referenced or adapted under their respective licenses:

## 1. Master-Bayesian/Nioh3-Scroll-Generator
- **Repository**: https://github.com/Master-Bayesian/Nioh3-Scroll-Generator
- **License**: GNU General Public License v3.0 (GPL-3.0)
- **Cross-check**: [edca956](https://github.com/Master-Bayesian/Nioh3-Scroll-Generator/commit/edca956fd61aa00060b1f8a0371f598763c22924) for first-clear, candidate exclusions, finishing and painting order, and per-choice replay.
- **Usage**: Referenced and adapted for Nioh 3 PC `v3.0.2.0` (`Build 27435997`) picture scroll reroll PRNG, candidate effect pool weighting/filtering, roll value normalization, painting (`添画`) ticket & effect generation, and finishing touches (`画龙点睛`) ticket logic in `crates/nioh3-core/src/scroll_sim.rs` and `crates/nioh3-core/src/lfmb.rs`. All adapted logic is implemented for read-only route planning and remains licensed under GPL-3.0.

## 2. pawREP/Nioh-Savedata-Decryption-Tool
- **Repository**: https://github.com/pawREP/Nioh-Savedata-Decryption-Tool
- **License**: MIT
- **Usage**: Reference for Koei Tecmo Nioh save stream AES decryption algorithm, independently implemented in Rust (`crates/nioh3-core/src/crypto.rs`).

## 3. alfizari/Nioh-3-Save-Editor
- **Repository**: https://github.com/alfizari/Nioh-3-Save-Editor
- **License**: Apache-2.0
- **Usage**: Reference for Nioh 3 save checksum and record structure clues (`crates/nioh3-core/src/checksum.rs`, `crates/nioh3-core/src/parser.rs`).
