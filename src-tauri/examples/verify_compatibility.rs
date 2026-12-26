// Select the exact payload to compile into a release. Share parsing, revision
// checks and signature verification with the installed application.
#[path = "../src/compat_manifest.rs"]
mod compat_manifest;

fn main() -> Result<(), String> {
    let mut args = std::env::args().skip(1);
    let mut payload = std::fs::read_to_string(args.next().unwrap()).map_err(|e| e.to_string())?;
    let local = compat_manifest::parse(&payload)?;
    if let Some(file) = args.next() {
        let bytes = std::fs::read(file).map_err(|e| e.to_string())?;
        let key = std::env::var("NIOH3_UPDATER_PUBLIC_KEY").map_err(|_| "缺少公钥")?;
        let (channel, signed) = compat_manifest::verify(&bytes, &key)?;
        if args.next().as_deref() == Some("--exact") && channel != local {
            return Err("已签名配置与源码不符".into());
        }
        if channel.is_newer_than(&local)? {
            payload = signed;
        }
    }
    print!("{payload}");
    Ok(())
}
