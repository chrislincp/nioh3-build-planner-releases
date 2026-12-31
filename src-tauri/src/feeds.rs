// Only the official channel may consult the production server. Local rehearsals
// have their own signing key and must never contact either production endpoint.
use std::time::Duration;

pub const SERVER: &str = "https://api.lincp94.com/desktop/nioh3-build-planner/stable";
const REPOSITORY: &str = "chrislincp/nioh3-build-planner-releases";

pub fn repository() -> Result<&'static str, String> {
    match option_env!("NIOH3_RELEASE_REPOSITORY") {
        None | Some("" | "nioh3-test/local-only") => Err("此构建未启用在线配置。".into()),
        Some(repo) => Ok(repo),
    }
}

fn endpoints(repo: &str, name: &str) -> Result<Vec<String>, String> {
    let root = crate::updates::download_root(repo)?;
    let mut urls = vec![];
    if repo == REPOSITORY {
        urls.push(format!("{SERVER}/{name}"));
    }
    urls.push(format!("{root}/desktop-stable/{name}"));
    Ok(urls)
}

async fn read(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, String> {
    let seconds = if url.starts_with(SERVER) { 4 } else { 15 };
    let mut response = client
        .get(url)
        .timeout(Duration::from_secs(seconds))
        .send()
        .await
        .map_err(|_| "无法连接配置服务")?;
    if response.status() != reqwest::StatusCode::OK {
        return Err("配置服务响应异常".into());
    }
    let mut bytes = vec![];
    while let Some(chunk) = response.chunk().await.map_err(|_| "配置下载中断")? {
        if bytes.len() + chunk.len() > crate::compat_manifest::MAX_BYTES {
            return Err("配置文件过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

// A valid 'no update' is final. Only a fetch or validation failure tries the next host.
pub(crate) async fn first_valid<T>(
    client: &reqwest::Client,
    urls: &[String],
    validate: impl Fn(&[u8]) -> Result<T, String>,
) -> Result<T, String> {
    let mut error = String::new();
    for url in urls {
        match read(client, url).await.and_then(|bytes| validate(&bytes)) {
            Ok(value) => return Ok(value),
            Err(reason) => error = reason,
        }
    }
    Err(error)
}

pub async fn fetch<T>(
    name: &str,
    validate: impl Fn(&[u8]) -> Result<T, String>,
) -> Result<T, String> {
    let urls = endpoints(repository()?, name)?;
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = reqwest::Client::builder()
        .https_only(true)
        .build()
        .map_err(|_| "无法初始化配置服务")?;
    first_valid(&client, &urls, validate).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_production_uses_the_primary() {
        for file in ["compatibility.json", "latest.json"] {
            let urls = endpoints(REPOSITORY, file).unwrap();
            assert_eq!(
                urls,
                [
                    format!("{SERVER}/{file}"),
                    format!(
                        "https://github.com/{REPOSITORY}/releases/download/desktop-stable/{file}"
                    )
                ]
            );
            assert_eq!(endpoints("custom/repo", file).unwrap().len(), 1);
        }
        assert!(endpoints("../bad", "latest.json").is_err());
    }

    #[test]
    fn fallback_checks_http_status_size_and_validation() {
        use std::{
            io::{BufRead, BufReader, Write},
            net::TcpListener,
            thread,
        };
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            for (status, body) in [
                (204, vec![]),
                (200, vec![0; 131073]),
                (200, b"bad".to_vec()),
                (200, b"valid".to_vec()),
            ] {
                let (mut socket, _) = listener.accept().unwrap();
                for line in BufReader::new(&socket).lines() {
                    if line.unwrap().is_empty() {
                        break;
                    }
                }
                write!(
                    socket,
                    "HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                )
                .unwrap();
                socket.write_all(&body).unwrap();
            }
        });
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        tauri::async_runtime::block_on(async {
            let client = reqwest::Client::builder().no_proxy().build().unwrap();
            let result = first_valid(&client, &vec![base; 5], |data| match data {
                b"bad" => Err("invalid".into()),
                b"valid" => Ok(None::<u8>),
                _ => panic!("invalid HTTP response passed to validator"),
            })
            .await;
            assert_eq!(result, Ok(None));
        });
        server.join().unwrap();
    }
}
