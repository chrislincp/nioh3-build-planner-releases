//! Cancellation covers offer revalidation and the HTTP body, never installation.
use super::{Failure, Progress};
use futures_util::future::{abortable, AbortHandle};
use std::{future::Future, sync::Mutex, time::Duration};
use tokio::time::{timeout_at, Instant};

#[derive(Default)]
pub struct DownloadControl(Mutex<Option<(u32, AbortHandle)>>);

impl DownloadControl {
    // The caller holds update_task until installation exits. The channel ID
    // prevents a delayed click from cancelling a subsequent retry.
    pub async fn run<T>(
        &self,
        id: u32,
        task: impl Future<Output = Result<T, Failure>>,
    ) -> Result<T, Failure> {
        let (task, handle) = abortable(task);
        *self.0.lock().unwrap() = Some((id, handle));
        let result = task.await;
        // Cancellation can win the lock even as the last read completes.
        // Once the handle is removed, a late cancel must report false.
        if self.0.lock().unwrap().take().is_none() {
            return Err(Failure::Cancelled);
        }
        result.map_err(|_| Failure::Cancelled)?
    }

    pub fn cancel(&self, id: u32) -> bool {
        let mut active = self.0.lock().unwrap();
        if active.as_ref().is_some_and(|(current, _)| *current == id) {
            let (_, handle) = active.take().unwrap();
            handle.abort();
            return true;
        }
        false
    }
}

const FIRST_BYTE: Duration = Duration::from_secs(10);
const IDLE: Duration = Duration::from_secs(15);
const MAX_BYTES: usize = 128 * 1024 * 1024;

pub async fn installer(
    url: reqwest::Url,
    report: impl Fn(Progress) -> Result<(), Failure>,
) -> Result<Vec<u8>, Failure> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|_| Failure::Network)?;
    receive(client.get(url), report, FIRST_BYTE, IDLE).await
}

// DNS, redirects, headers and the first nonempty chunk share one deadline.
// After that, only actual bytes reset the idle timer, even for chunked bodies.
async fn receive(
    request: reqwest::RequestBuilder,
    mut report: impl FnMut(Progress) -> Result<(), Failure>,
    first: Duration,
    idle: Duration,
) -> Result<Vec<u8>, Failure> {
    report(Progress::Connecting {
        seconds: first.as_secs(),
    })?;
    let mut deadline = Instant::now() + first;
    let mut response = timeout_at(deadline, request.send())
        .await
        .map_err(|_| Failure::Timeout)?
        .map_err(|_| Failure::Network)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(Failure::Network);
    }
    let total = response.content_length();
    if total.is_some_and(|length| length > MAX_BYTES as u64) {
        return Err(Failure::Invalid);
    }
    let mut bytes = Vec::new();
    let mut last_report = Instant::now();
    loop {
        let chunk = timeout_at(deadline, response.chunk())
            .await
            .map_err(|_| {
                if bytes.is_empty() {
                    Failure::Timeout
                } else {
                    Failure::Stalled
                }
            })?
            .map_err(|_| Failure::Network)?;
        let Some(chunk) = chunk else { break };
        if chunk.is_empty() {
            continue;
        }
        if chunk.len() > MAX_BYTES - bytes.len() {
            return Err(Failure::Invalid);
        }
        let first_chunk = bytes.is_empty();
        bytes.extend_from_slice(&chunk);
        deadline = Instant::now() + idle;
        let downloaded = bytes.len() as u64;
        if first_chunk
            || last_report.elapsed() >= Duration::from_millis(100)
            || total == Some(downloaded)
        {
            report(Progress::Downloading {
                downloaded,
                total,
                seconds: idle.as_secs(),
            })?;
            last_report = Instant::now();
        }
    }
    if bytes.is_empty() || total.is_some_and(|n| n != bytes.len() as u64) {
        return Err(Failure::Network);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::{TcpListener, TcpStream},
        thread,
    };

    fn endpoint(
        reply: impl FnOnce(TcpStream) + Send + 'static,
    ) -> (reqwest::RequestBuilder, thread::JoinHandle<()>) {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/setup.exe", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            let (socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            for line in BufReader::new(&socket).lines() {
                if line.unwrap().is_empty() {
                    break;
                }
            }
            reply(socket);
        });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        (client.get(url), server)
    }

    // A timeout or cancellation must drop the HTTP response, not just hide the modal.
    fn disconnected(mut socket: TcpStream) {
        match socket.read(&mut [0]) {
            Ok(0) => (),
            Err(e) if e.kind() == std::io::ErrorKind::ConnectionReset => (),
            result => panic!("request still active: {result:?}"),
        }
    }

    const HEAD: &[u8] = b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\n";
    const SHORT: Duration = Duration::from_millis(400);

    #[test]
    fn headers_alone_do_not_count_as_progress() {
        tauri::async_runtime::block_on(async {
            assert_eq!(FIRST_BYTE.as_secs(), 10);
            assert_eq!(IDLE.as_secs(), 15);
            for (prefix, reason) in [
                (b"".as_slice(), Failure::Timeout),
                (b"ab".as_slice(), Failure::Stalled),
            ] {
                let (request, server) = endpoint(move |mut socket| {
                    socket.write_all(HEAD).unwrap();
                    socket.write_all(prefix).unwrap();
                    disconnected(socket);
                });
                assert_eq!(
                    receive(request, |_| Ok(()), SHORT, SHORT).await,
                    Err(reason)
                );
                server.join().unwrap();
            }
        });
    }

    #[test]
    fn data_resets_the_deadline_and_invalid_responses_are_rejected() {
        tauri::async_runtime::block_on(async {
            let (request, server) = endpoint(|mut socket| {
                socket.write_all(HEAD).unwrap();
                for byte in b"abcd" {
                    socket.write_all(&[*byte]).unwrap();
                    thread::sleep(Duration::from_millis(180));
                }
            });
            let mut counts = Vec::new();
            let bytes = receive(
                request,
                |event| {
                    if let Progress::Downloading {
                        downloaded, total, ..
                    } = event
                    {
                        counts.push((downloaded, total));
                    }
                    Ok(())
                },
                SHORT,
                SHORT,
            )
            .await
            .unwrap();
            assert_eq!(bytes, b"abcd");
            assert_eq!(counts.last(), Some(&(4, Some(4))));
            server.join().unwrap();
            for (response, reason) in [
                ("HTTP/1.1 404 Not Found\r\n\r\n", Failure::Network),
                (
                    "HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\na",
                    Failure::Network,
                ),
                (
                    "HTTP/1.1 200 OK\r\nContent-Length: 999999999\r\n\r\n",
                    Failure::Invalid,
                ),
            ] {
                let (request, server) =
                    endpoint(move |mut socket| socket.write_all(response.as_bytes()).unwrap());
                assert_eq!(
                    receive(request, |_| Ok(()), SHORT, SHORT).await,
                    Err(reason)
                );
                server.join().unwrap();
            }
        });
    }

    #[test]
    fn cancel_disconnects_and_cannot_cross_attempts_or_install_boundary() {
        tauri::async_runtime::block_on(async {
            let control = DownloadControl::default();
            let (request, server) = endpoint(|mut socket| {
                socket.write_all(HEAD).unwrap();
                socket.write_all(b"a").unwrap();
                disconnected(socket);
            });
            let task = receive(
                request,
                |event| {
                    if matches!(event, Progress::Downloading { .. }) {
                        assert!(!control.cancel(98));
                        assert!(control.cancel(99));
                    }
                    Ok(())
                },
                FIRST_BYTE,
                IDLE,
            );
            assert_eq!(control.run(99, task).await, Err(Failure::Cancelled));
            server.join().unwrap();
            // A cancellation racing with a ready result must still prevent verification.
            assert_eq!(
                control
                    .run(100, async {
                        assert!(control.cancel(100));
                        Ok(42)
                    })
                    .await,
                Err(Failure::Cancelled)
            );
            assert_eq!(
                control
                    .run(101, async {
                        assert!(!control.cancel(100));
                        Ok(42)
                    })
                    .await,
                Ok(42)
            );
            assert!(!control.cancel(101));
        });
    }
}
