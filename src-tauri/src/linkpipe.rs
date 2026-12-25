//! How the browser's half of the link lock reaches the running app (CLAUDE.md 2.16): one JSON
//! message a line, over a unix socket in the app data folder, or a named pipe on Windows. There
//! is no network port. `nativehost.rs` is at the other end, started by the browser.
//!
//! - The socket is the user's alone (0600, in the user's own folder). The pipe takes no connection
//!   from another computer, and its name comes from the app data folder, so each user has their
//!   own. Others on the computer could only read it, and the app says nothing until it was
//!   greeted.
//! - tokio does the waiting: a pipe read and written at the same time needs overlapped calls on
//!   Windows, which std has none of.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};

/// The app's identifier (tauri.conf.json), the name of its data folder.
pub const IDENTIFIER: &str = "com.tilth.app";
/// The longest message taken. A link is at most 4,000 characters.
const LINE_MAX: usize = 64 * 1024;

/// The app data folder as Tauri has it, for a program that never starts Tauri.
pub fn data_dir() -> Option<PathBuf> {
    let set = |name: &str| {
        std::env::var_os(name)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
    };
    let base = if cfg!(windows) {
        set("APPDATA")?
    } else if cfg!(target_os = "macos") {
        set("HOME")?.join("Library/Application Support")
    } else {
        set("XDG_DATA_HOME").or_else(|| Some(set("HOME")?.join(".local/share")))?
    };
    Some(base.join(IDENTIFIER))
}

#[cfg(unix)]
fn address(dir: &Path) -> PathBuf {
    dir.join("link.sock")
}

/// FNV-1a of the folder's name, which holds the user's: the same for the app and the host.
#[cfg(any(windows, test))]
fn pipe_name(dir: &Path) -> String {
    let text = dir.to_string_lossy().to_lowercase();
    let hash = text.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| {
        (h ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3)
    });
    format!(r"\\.\pipe\{IDENTIFIER}.{hash:016x}")
}

/// Who hears the connections.
pub trait Ear: Send + Sync + 'static {
    /// `say` sends a line to it, and closes the connection when it is dropped.
    fn opened(&self, id: u64, say: UnboundedSender<String>);
    fn heard(&self, id: u64, line: &str);
    fn closed(&self, id: u64);
}

/// Listens until the app ends. An error says that it could not listen at all.
#[cfg(unix)]
pub async fn listen(dir: &Path, ear: Arc<impl Ear>) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let path = address(dir);
    // One left by a crash. Only one copy of Tilth has the garden, so it is no one's.
    let _ = std::fs::remove_file(&path);
    let listener = tokio::net::UnixListener::bind(&path)?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    loop {
        match listener.accept().await {
            Ok((stream, _)) => take(stream, ear.clone()),
            // Out of files, or the like: it may pass.
            Err(e) => {
                eprintln!("tilth: a browser could not connect: {e}");
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            }
        }
    }
}

#[cfg(windows)]
pub async fn listen(dir: &Path, ear: Arc<impl Ear>) -> io::Result<()> {
    use tokio::net::windows::named_pipe::ServerOptions;
    let name = pipe_name(dir);
    let mut next = ServerOptions::new()
        .first_pipe_instance(true)
        .reject_remote_clients(true)
        .create(&name)?;
    loop {
        let met = next.connect().await;
        // The next is there before this one is used, so that a caller always finds one.
        let made = ServerOptions::new()
            .reject_remote_clients(true)
            .create(&name)?;
        let stream = std::mem::replace(&mut next, made);
        if met.is_ok() {
            take(stream, ear.clone());
        }
    }
}

fn take(stream: impl AsyncRead + AsyncWrite + Send + 'static, ear: Arc<impl Ear>) {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (from, mut to) = tokio::io::split(stream);
    let (say, mut lines) = unbounded_channel::<String>();
    ear.opened(id, say);
    let writes = tokio::spawn(async move {
        while let Some(line) = lines.recv().await {
            if write_line(&mut to, line.as_bytes()).await.is_err() {
                break;
            }
        }
    });
    tokio::spawn(async move {
        let mut from = BufReader::new(from);
        while let Ok(Some(line)) = read_line(&mut from).await {
            ear.heard(id, &line);
        }
        // The two halves share the connection, so it closes when both are gone.
        writes.abort();
        ear.closed(id);
    });
}

/// Connects to the running app; an error when it does not run.
#[cfg(unix)]
pub async fn connect(dir: &Path) -> io::Result<tokio::net::UnixStream> {
    tokio::net::UnixStream::connect(address(dir)).await
}

#[cfg(windows)]
pub async fn connect(dir: &Path) -> io::Result<tokio::net::windows::named_pipe::NamedPipeClient> {
    use tokio::net::windows::named_pipe::ClientOptions;
    use windows_sys::Win32::Foundation::ERROR_PIPE_BUSY;
    let name = pipe_name(dir);
    // Busy for the moment between one browser's connection and the next instance.
    for _ in 0..20 {
        match ClientOptions::new().open(&name) {
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => {
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
            done => return done,
        }
    }
    ClientOptions::new().open(&name)
}

/// The next line without its end; None once the other side is gone, an error for one that never
/// ends or is not text.
pub async fn read_line(from: &mut (impl AsyncBufRead + Unpin)) -> io::Result<Option<String>> {
    let mut line = Vec::new();
    loop {
        let read = from.fill_buf().await?;
        if read.is_empty() {
            return Ok(None);
        }
        let end = read.iter().position(|b| *b == b'\n');
        line.extend_from_slice(&read[..end.unwrap_or(read.len())]);
        let used = end.map_or(read.len(), |at| at + 1);
        from.consume(used);
        if line.len() > LINE_MAX {
            return Err(io::ErrorKind::InvalidData.into());
        }
        if end.is_some() {
            return String::from_utf8(line)
                .map(Some)
                .map_err(|_| io::ErrorKind::InvalidData.into());
        }
    }
}

/// JSON text has no line end of its own outside a string, where it is escaped; one that does all
/// the same is made a space.
pub async fn write_line(to: &mut (impl AsyncWrite + Unpin), text: &[u8]) -> io::Result<()> {
    let mut line: Vec<u8> = text
        .iter()
        .map(|b| if *b == b'\n' { b' ' } else { *b })
        .collect();
    line.push(b'\n');
    to.write_all(&line).await?;
    to.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use std::time::Duration;

    #[derive(Default)]
    struct Heard {
        lines: Mutex<Vec<String>>,
        say: Mutex<Option<UnboundedSender<String>>>,
        closed: Mutex<u32>,
    }

    impl Ear for Heard {
        fn opened(&self, _id: u64, say: UnboundedSender<String>) {
            *self.say.lock().unwrap() = Some(say);
        }

        fn heard(&self, _id: u64, line: &str) {
            self.lines.lock().unwrap().push(line.to_string());
        }

        fn closed(&self, _id: u64) {
            *self.closed.lock().unwrap() += 1;
        }
    }

    async fn until(what: &str, done: impl Fn() -> bool) {
        for _ in 0..500 {
            if done() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("{what} never came");
    }

    #[test]
    fn lines_go_both_ways_and_a_hang_up_is_heard() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let dir = std::env::temp_dir().join(format!("tl-{}", uuid::Uuid::new_v4().simple()));
            std::fs::create_dir_all(&dir).unwrap();
            assert!(connect(&dir).await.is_err(), "no app, no connection");
            let ear = Arc::new(Heard::default());
            let (at, heard) = (dir.clone(), ear.clone());
            tokio::spawn(async move { listen(&at, heard).await });
            // Twice, one after the other: a browser that comes back.
            for round in 1..=2 {
                let mut stream = None;
                for _ in 0..200 {
                    match connect(&dir).await {
                        Ok(s) => {
                            stream = Some(s);
                            break;
                        }
                        Err(_) => tokio::time::sleep(Duration::from_millis(10)).await,
                    }
                }
                let (from, mut to) = tokio::io::split(stream.expect("connected"));
                let mut from = BufReader::new(from);
                write_line(&mut to, b"{\"is\":\n\"hello\"}").await.unwrap();
                write_line(&mut to, "\u{e0}".as_bytes()).await.unwrap();
                until("both lines", || {
                    ear.lines.lock().unwrap().len() == 2 * round
                })
                .await;
                let say = ear.say.lock().unwrap().take().unwrap();
                say.send("one".to_string()).unwrap();
                say.send("two".to_string()).unwrap();
                for line in ["one", "two"] {
                    assert_eq!(read_line(&mut from).await.unwrap().as_deref(), Some(line));
                }
                drop((from, to));
                until("the hang-up", || {
                    *ear.closed.lock().unwrap() == u32::try_from(round).unwrap()
                })
                .await;
            }
            assert_eq!(
                ear.lines.lock().unwrap()[..2],
                ["{\"is\": \"hello\"}".to_string(), "\u{e0}".to_string()]
            );
            let _ = std::fs::remove_dir_all(&dir);
        });
    }

    #[test]
    fn a_line_with_no_end_is_refused() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        runtime.block_on(async {
            let long = vec![b'a'; LINE_MAX * 2];
            assert!(read_line(&mut BufReader::new(&long[..])).await.is_err());
            let cut = b"half a line";
            assert_eq!(
                read_line(&mut BufReader::new(&cut[..])).await.unwrap(),
                None
            );
        });
    }

    #[test]
    fn each_user_has_a_pipe_of_their_own() {
        let name = |dir: &str| pipe_name(Path::new(dir));
        let one = name(r"C:\Users\Ann\AppData\Roaming\com.tilth.app");
        assert!(one.starts_with(r"\\.\pipe\com.tilth.app."));
        assert_eq!(one, name(r"c:\users\ann\AppData\Roaming\com.tilth.app"));
        assert_ne!(one, name(r"C:\Users\Bo\AppData\Roaming\com.tilth.app"));
    }

    #[test]
    fn the_folder_is_the_apps_own() {
        let dir = data_dir().expect("this computer has one");
        assert!(dir.ends_with(IDENTIFIER));
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["identifier"], IDENTIFIER);
    }
}
