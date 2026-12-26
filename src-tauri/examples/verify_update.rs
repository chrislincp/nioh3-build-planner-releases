//! Validate the staged installer with the application's updater, without launching it.
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    thread,
    time::Duration,
};
use tauri::test::{mock_builder, mock_context, noop_assets};
use tauri_plugin_updater::{Error, UpdaterExt};

fn main() {
    let mut args = env::args_os().skip(1);
    let mut manifest: Value =
        serde_json::from_slice(&fs::read(args.next().unwrap()).unwrap()).unwrap();
    let bytes = fs::read(args.next().unwrap()).unwrap();
    let public_key = fs::read_to_string(args.next().unwrap()).unwrap();
    let loopback = args.next().is_some_and(|arg| arg == "--test");
    let mut context = mock_context(noop_assets());
    context.package_info_mut().version = "0.0.0".parse().unwrap();
    context.config_mut().plugins = serde_json::from_value(json!({
        "updater": { "pubkey": "", "requireSignedVersion": true, "dangerousInsecureTransportProtocol": loopback }
    }))
    .unwrap();
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    let updater = app
        .updater_builder()
        .pubkey(public_key.trim())
        .endpoints(vec!["https://example.invalid/latest.json".parse().unwrap()])
        .unwrap()
        .target("windows-x86_64-nsis")
        .build()
        .unwrap();
    assert_eq!(
        manifest["platforms"]["windows-x86_64"],
        manifest["platforms"]["windows-x86_64-nsis"]
    );
    let update = updater.restore_update(manifest.clone()).unwrap().unwrap();
    update
        .verify(&bytes)
        .expect("invalid installer signature or signed version");
    assert!(update.verify(b"corrupt installer").is_err());
    if loopback {
        // Only the test harness permits HTTP, bound to an ephemeral loopback port.
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", server.local_addr().unwrap());
        let mut local = manifest.clone();
        for platform in local["platforms"].as_object_mut().unwrap().values_mut() {
            platform["url"] = json!(format!("{origin}/setup.exe"));
        }
        let payload = bytes.clone();
        let timeout = Duration::from_secs(10);
        let handler = thread::spawn(move || {
            for (path, body) in [
                ("/latest.json", serde_json::to_vec(&local).unwrap()),
                ("/setup.exe", payload),
            ] {
                let (mut socket, _) = server.accept().unwrap();
                socket.set_read_timeout(Some(timeout)).unwrap();
                let mut headers = BufReader::new(&socket).lines();
                assert!(headers
                    .next()
                    .unwrap()
                    .unwrap()
                    .starts_with(&format!("GET {path} ")));
                for header in headers {
                    if header.unwrap().is_empty() {
                        break;
                    }
                }
                write!(
                    socket,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                )
                .unwrap();
                socket.write_all(&body).unwrap();
            }
        });
        let client = app
            .updater_builder()
            .pubkey(public_key.trim())
            .endpoints(vec![format!("{origin}/latest.json").parse().unwrap()])
            .unwrap()
            .target("windows-x86_64-nsis")
            .no_proxy()
            .timeout(timeout)
            .build()
            .unwrap();
        tauri::async_runtime::block_on(async {
            let next = client.check().await.unwrap().unwrap();
            assert_eq!(next.version, update.version);
            assert_eq!(next.body, update.body);
            let mut count = 0;
            let download = next.download(|n, _| count += n, || {}).await.unwrap();
            assert_eq!(count, bytes.len());
            assert!(download == bytes);
        });
        handler.join().unwrap();
        println!(
            "Verified local feed, download and progress ({} bytes).",
            bytes.len()
        );
    }
    manifest["version"] = json!(if update.version == "1.0.0" {
        "2.0.0"
    } else {
        "1.0.0"
    });
    let mismatch = updater.restore_update(manifest.clone()).unwrap().unwrap();
    assert!(matches!(
        mismatch.verify(&bytes),
        Err(Error::SignedVersionMismatch { .. })
    ));
    manifest["version"] = json!("0.0.0");
    assert!(updater.restore_update(manifest).unwrap().is_none());
    println!("Verified installer, signed version and rejection of invalid updates.");
}
