//! The native messaging host (CLAUDE.md 2.16): a browser starts Tilth's own program with the
//! extension's address as the first argument, and that copy does nothing but pass messages between
//! the browser and the running app. It never opens the garden or a window.
//!
//! The browser's messages are JSON with their length before them (four bytes, the machine's own
//! order) on stdin and stdout; the app's are lines (`linkpipe.rs`). It ends when either side goes,
//! and at once when the app is not running, so it never keeps the program's file in use on its own.

use std::process::ExitCode;

use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};

use crate::linkpipe;

/// The longest message a browser may send to a host is far longer than any of the extension's.
const MESSAGE_MAX: usize = 64 * 1024;

/// Whether this copy was started by a browser.
pub fn asked() -> bool {
    std::env::args()
        .nth(1)
        .is_some_and(|arg| arg.starts_with("chrome-extension://"))
}

pub fn run() -> ExitCode {
    let Some(dir) = linkpipe::data_dir() else {
        return ExitCode::FAILURE;
    };
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return ExitCode::FAILURE;
    };
    runtime.block_on(async {
        let Ok(app) = linkpipe::connect(&dir).await else {
            return;
        };
        let (from_app, mut to_app) = tokio::io::split(app);
        let hello = format!("{{\"is\":\"host\",\"pid\":{}}}", browser());
        if linkpipe::write_line(&mut to_app, hello.as_bytes())
            .await
            .is_err()
        {
            return;
        }
        tokio::spawn(async move {
            let mut stdin = tokio::io::stdin();
            while let Some(message) = read_message(&mut stdin).await {
                if linkpipe::write_line(&mut to_app, &message).await.is_err() {
                    break;
                }
            }
            // The browser let go. The other half would wait for the app for ever.
            std::process::exit(0);
        });
        let mut from_app = BufReader::new(from_app);
        let mut stdout = tokio::io::stdout();
        while let Ok(Some(line)) = linkpipe::read_line(&mut from_app).await {
            if write_message(&mut stdout, line.as_bytes()).await.is_err() {
                break;
            }
        }
    });
    // Not a return: a read of stdin may still be under way on a thread of its own.
    std::process::exit(0);
}

/// The browser's process, which starts its hosts itself. On Windows a shell stands between them,
/// and nothing there needs it: 0.
fn browser() -> u32 {
    #[cfg(unix)]
    return std::os::unix::process::parent_id();
    #[cfg(not(unix))]
    0
}

async fn read_message(from: &mut (impl AsyncReadExt + Unpin)) -> Option<Vec<u8>> {
    let mut length = [0; 4];
    from.read_exact(&mut length).await.ok()?;
    let length = usize::try_from(u32::from_ne_bytes(length)).ok()?;
    if length > MESSAGE_MAX {
        return None;
    }
    let mut message = vec![0; length];
    from.read_exact(&mut message).await.ok()?;
    Some(message)
}

async fn write_message(to: &mut (impl AsyncWriteExt + Unpin), text: &[u8]) -> std::io::Result<()> {
    let length = u32::try_from(text.len()).map_err(|_| std::io::ErrorKind::InvalidData)?;
    to.write_all(&length.to_ne_bytes()).await?;
    to.write_all(text).await?;
    to.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_are_framed_as_browsers_frame_them() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        runtime.block_on(async {
            let mut wire = Vec::new();
            write_message(&mut wire, b"{\"do\":\"end\"}").await.unwrap();
            assert_eq!(wire[..4], 12u32.to_ne_bytes());
            write_message(&mut wire, b"{}").await.unwrap();
            let mut from = &wire[..];
            assert_eq!(read_message(&mut from).await.unwrap(), b"{\"do\":\"end\"}");
            assert_eq!(read_message(&mut from).await.unwrap(), b"{}");
            assert_eq!(read_message(&mut from).await, None, "the browser is gone");
            let mut huge = &u32::MAX.to_ne_bytes()[..];
            assert_eq!(read_message(&mut huge).await, None);
        });
    }
}
