mod download;

use base64::prelude::*;
pub use download::DownloadControl;
use nioh3_core::backup::sha256_hex;
use serde::Serialize;
use tauri::{ipc::Channel, AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Serialize)]
pub struct Offer {
    version: String,
    notes: String,
    token: String,
}

#[derive(Serialize)]
#[serde(tag = "phase", rename_all = "lowercase")]
pub enum Progress {
    Preparing,
    Connecting {
        seconds: u64,
    },
    Downloading {
        downloaded: u64,
        total: Option<u64>,
        seconds: u64,
    },
    Verifying,
    Installing,
}

// Never accept an endpoint, executable path or public key from the webview.
pub(crate) fn download_root(repo: &str) -> Result<String, String> {
    let parts: Vec<_> = repo.split('/').collect();
    if parts.len() != 2
        || parts.iter().any(|part| {
            matches!(*part, "" | "." | "..")
                || !part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        })
    {
        return Err("更新仓库配置无效。".into());
    }
    Ok(format!("https://github.com/{repo}/releases/download"))
}

fn valid_asset(root: &str, version: &str, url: &str) -> bool {
    version.split('.').count() == 3
        && version
            .split('.')
            .all(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()))
        && url
            == format!(
                "{root}/desktop-v{version}/nioh3-build-planner-{version}-windows-x64-setup.exe"
            )
}

fn manifest(root: &str, bytes: &[u8]) -> Result<serde_json::Value, String> {
    let invalid = "更新清单中的安装包地址、签名或说明无效。";
    let data: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| invalid)?;
    let version = data["version"].as_str().ok_or(invalid)?;
    let asset = &data["platforms"]["windows-x86_64-nsis"];
    if data.get("url").is_some()
        || data.get("signature").is_some()
        || asset != &data["platforms"]["windows-x86_64"]
        || !valid_asset(root, version, asset["url"].as_str().ok_or(invalid)?)
        || data["notes"].as_str().ok_or(invalid)?.chars().count() > 2400
    {
        return Err(invalid.into());
    }
    // Validate the envelope before offering it. Only the updater can authenticate
    // the signature and signed version once it has the actual installer bytes.
    let signature = BASE64_STANDARD
        .decode(asset["signature"].as_str().ok_or(invalid)?.trim())
        .map_err(|_| invalid)?;
    let sig =
        minisign_verify::Signature::decode(std::str::from_utf8(&signature).map_err(|_| invalid)?)
            .map_err(|_| invalid)?;
    if sig
        .trusted_comment()
        .split('\t')
        .find_map(|part| part.strip_prefix("version:"))
        != Some(version)
    {
        return Err(invalid.into());
    }
    Ok(data)
}

async fn available(app: &AppHandle) -> Result<Option<Update>, String> {
    let key = option_env!("NIOH3_UPDATER_PUBLIC_KEY").unwrap_or("").trim();
    if cfg!(debug_assertions) || key.is_empty() {
        return Err("此构建未启用在线更新，请使用带更新签名的正式安装包。".into());
    }
    let root = download_root(crate::feeds::repository()?)?;
    let feed = format!("{root}/desktop-stable/latest.json")
        .parse()
        .map_err(|_| "更新清单地址无效。")?;
    let updater = app
        .updater_builder()
        .pubkey(key)
        .endpoints(vec![feed])
        .map_err(|_| "更新地址必须使用 HTTPS。")?
        .restart_after_install(true)
        .build()
        .map_err(|_| "无法初始化更新服务。")?;
    crate::feeds::fetch("latest.json", |bytes| {
        let data = manifest(&root, bytes)?;
        let update = updater
            .restore_update(data)
            .map_err(|_| "更新清单格式无效。")?;
        if let Some(next) = &update {
            if !valid_asset(&root, &next.version, next.download_url.as_str()) {
                return Err("更新安装包地址无效。".into());
            }
        }
        Ok(update)
    })
    .await
    .map_err(|reason| format!("无法检查更新，{reason}"))
}

// Bind the installation confirmation to the exact offer, including release notes.
fn offer_token(update: &Update) -> String {
    sha256_hex(update.raw_json.to_string().as_bytes())
}

#[tauri::command]
pub async fn check_desktop_update(app: AppHandle) -> Result<Option<Offer>, String> {
    Ok(available(&app).await?.map(|update| Offer {
        token: offer_token(&update),
        version: update.version,
        notes: update.body.unwrap_or_default(),
    }))
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "kind", content = "message", rename_all = "lowercase")]
pub enum Failure {
    Cancelled,
    Timeout,
    Stalled,
    Network,
    Changed,
    Invalid,
    Other(String),
}

#[tauri::command]
pub fn cancel_desktop_update(state: tauri::State<'_, crate::AppState>, channel_id: u32) -> bool {
    state.update_download.cancel(channel_id)
}

#[tauri::command]
pub fn open_desktop_downloads() -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::ptr::{null, null_mut};
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        // SAFETY: Only a fixed, NUL-terminated HTTPS URL is passed to the user's
        // default browser. Neither the feed nor the webview can supply arguments.
        let result = unsafe {
            ShellExecuteW(
                null_mut(),
                windows_sys::w!("open"),
                windows_sys::w!("https://lincp94.com/"),
                null(),
                null(),
                SW_SHOWNORMAL,
            )
        };
        if result as isize > 32 {
            return Ok(());
        }
    }
    Err("无法打开浏览器，请手动访问 https://lincp94.com/".into())
}

#[tauri::command]
pub async fn install_desktop_update(
    app: AppHandle,
    token: String,
    on_progress: Channel<Progress>,
) -> Result<(), Failure> {
    let state = app.state::<crate::AppState>();
    let _install = state
        .update_task
        .try_lock()
        .map_err(|_| Failure::Other("正在更新，请勿重复操作。".into()))?;
    let report = |phase| {
        on_progress
            .send(phase)
            .map_err(|_| Failure::Other("更新窗口已关闭。".into()))
    };
    let (update, bytes) = state
        .update_download
        .run(on_progress.id(), async {
            report(Progress::Preparing)?;
            let update = available(&app)
                .await
                .map_err(Failure::Other)?
                .filter(|update| offer_token(update) == token)
                .ok_or(Failure::Changed)?;
            let bytes = download::installer(update.download_url.clone(), report).await?;
            Ok((update, bytes))
        })
        .await?;

    report(Progress::Verifying)?;
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Tauri authenticates the complete installer and signed version before
        // we acquire the save lock. install() also rechecks the same bytes.
        update.verify(&bytes).map_err(|_| Failure::Invalid)?;
        let state = app.state::<crate::AppState>();
        let _save = state.begin_save_task().map_err(Failure::Other)?;
        on_progress
            .send(Progress::Installing)
            .map_err(|_| Failure::Other("更新窗口已关闭。".into()))?;
        std::thread::sleep(std::time::Duration::from_millis(800));
        update
            .install(bytes)
            .map_err(|_| Failure::Other("无法启动安装程序，请稍后重试。".into()))
    })
    .await
    .map_err(|_| Failure::Other("安装任务中断。".into()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires the live public channel and NIOH3_VERIFY_PUBLIC_KEY_FILE"]
    fn official_feeds_match_and_validate() {
        use crate::{compat_manifest, feeds};
        let key = std::fs::read_to_string(std::env::var("NIOH3_VERIFY_PUBLIC_KEY_FILE").unwrap())
            .unwrap();
        let repo = "chrislincp/nioh3-build-planner-releases";
        let root = download_root(repo).unwrap();
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        tauri::async_runtime::block_on(async {
            let client = reqwest::Client::builder().https_only(true).build().unwrap();
            for file in ["latest.json", "compatibility.json"] {
                let primary = format!("{}/{file}", feeds::SERVER);
                let backup = format!("{root}/desktop-stable/{file}");
                let fetch = |urls: Vec<String>| {
                    let client = &client;
                    async move {
                        feeds::first_valid(client, &urls, |bytes| Ok(bytes.to_vec()))
                            .await
                            .unwrap()
                    }
                };
                let bytes = fetch(vec![primary]).await;
                assert_eq!(
                    bytes,
                    fetch(vec![format!("{}/unavailable", feeds::SERVER), backup]).await
                );
                if file == "latest.json" {
                    let mut data = manifest(&root, &bytes).unwrap();
                    // Exercise the production HTTP reader and real Tauri verifier.
                    // No installer is written to disk or executed.
                    use tauri::test::{mock_builder, mock_context, noop_assets};
                    let mut context = mock_context(noop_assets());
                    context.package_info_mut().version = "0.0.0".parse().unwrap();
                    context.config_mut().plugins = serde_json::from_value(serde_json::json!({
                        "updater": { "pubkey": "", "requireSignedVersion": true }
                    }))
                    .unwrap();
                    let app = mock_builder()
                        .plugin(tauri_plugin_updater::Builder::new().build())
                        .build(context)
                        .unwrap();
                    let update = app
                        .updater_builder()
                        .pubkey(key.trim())
                        .endpoints(vec![format!("{}/latest.json", feeds::SERVER)
                            .parse()
                            .unwrap()])
                        .unwrap()
                        .target("windows-x86_64-nsis")
                        .build()
                        .unwrap()
                        .restore_update(data.clone())
                        .unwrap()
                        .unwrap();
                    let installer = download::installer(update.download_url.clone(), |_| Ok(()))
                        .await
                        .unwrap();
                    update.verify(&installer).unwrap();
                    assert!(update.verify(&installer[1..]).is_err());
                    println!(
                        "verified {} installer bytes for {}",
                        installer.len(),
                        update.version
                    );
                    data["url"] = serde_json::json!("https://example.invalid/setup.exe");
                    assert!(manifest(&root, &serde_json::to_vec(&data).unwrap()).is_err());
                    data.as_object_mut().unwrap().remove("url");
                    data["platforms"]["windows-x86_64-nsis"]["signature"] =
                        serde_json::json!("invalid");
                    assert!(manifest(&root, &serde_json::to_vec(&data).unwrap()).is_err());
                } else {
                    let (policy, _) = compat_manifest::verify(&bytes, &key).unwrap();
                    println!("verified signed revision {}", policy.revision);
                }
            }
        });
    }

    #[test]
    fn only_accept_versioned_nsis_assets_from_our_repository() {
        let root = download_root("studio/app-releases").unwrap();
        for repo in ["", "../foo", "a/b/c", "a/b?x", "a/@b", "/foo", "a/.."] {
            assert!(download_root(repo).is_err());
        }
        let url = format!("{root}/desktop-v1.2.3/nioh3-build-planner-1.2.3-windows-x64-setup.exe");
        assert!(valid_asset(&root, "1.2.3", &url));
        assert!(!valid_asset(&root, "1.2.4", &url));
        assert!(!valid_asset(
            &root,
            "1.2.3",
            &url.replace("https:", "http:")
        ));
        assert!(!valid_asset(
            &root,
            "1.2.3",
            &url.replace("studio", "other")
        ));
        assert!(!valid_asset(&root, "1.2.3", &format!("{url}?file=other")));
    }
}
