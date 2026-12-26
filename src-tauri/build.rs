fn main() {
    println!("cargo:rerun-if-env-changed=NIOH3_COMPATIBILITY_FILE");
    let config = std::env::var_os("NIOH3_COMPATIBILITY_FILE")
        .unwrap_or_else(|| "../compatibility.json".into());
    let path = std::path::PathBuf::from(config);
    println!("cargo:rerun-if-changed={}", path.display());
    std::fs::copy(
        path,
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("compatibility.json"),
    )
    .expect("missing compatibility.json");
    tauri_build::build()
}
