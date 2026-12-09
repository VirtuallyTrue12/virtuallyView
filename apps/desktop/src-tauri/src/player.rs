//! Films, episodes and concerts play in mpv: the direct file at full quality, any format, no
//! conversion, and the server's converted copy when the file does not play. mpv reports where it is
//! over JSON IPC; the progress is saved through the page, which holds the login cookie.

use crate::mpv;
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, Once};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

/// What the web player hands over (see apps/web/src/lib/tv-app.ts, `playInTvApp`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayRequest {
    pub url: String,
    #[serde(default)]
    pub transcode_url: Option<String>,
    #[serde(default)]
    pub transcode_offset: f64,
    pub title: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default)]
    pub start_seconds: f64,
    #[serde(default)]
    pub subtitles: Vec<SubtitleTrack>,
    pub media_type: String,
    pub media_id: String,
    #[serde(default)]
    pub series_id: Option<String>,
    #[serde(default)]
    pub duration_seconds: f64,
    pub return_path: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SubtitleTrack {
    pub url: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub lang: String,
}

/// The mpv playing now, with the id of the play it belongs to. One at a time.
static CURRENT: Mutex<Option<Running>> = Mutex::new(None);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static STOP_ON_EXIT: Once = Once::new();

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

struct Running {
    id: u64,
    child: Child,
    // Only a unix socket is a file to clean up; a named pipe goes with mpv.
    #[cfg_attr(not(unix), allow(dead_code))]
    ipc: String,
}

/// Leaving the slot stops mpv (nothing to stop once it has exited by itself).
impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        // A killed mpv cannot remove its socket.
        #[cfg(unix)]
        let _ = std::fs::remove_file(&self.ipc);
    }
}

/// Tauri drops its resource table when the app exits: then no mpv is left behind.
struct StopOnExit;
impl tauri::Resource for StopOnExit {}
impl Drop for StopOnExit {
    fn drop(&mut self) {
        lock(&CURRENT).take();
    }
}

/// mpv on this computer, if any.
pub fn mpv_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok();
    mpv::candidates(
        std::env::consts::OS,
        std::env::var_os("PATH").as_deref(),
        exe.as_deref().and_then(Path::parent),
    )
    .into_iter()
    .find(|p| p.is_file())
}

/// A fresh, unguessable IPC address: a socket in the user's private runtime directory, or a named pipe.
fn ipc_name() -> String {
    use std::hash::{BuildHasher, Hasher};
    let id = std::collections::hash_map::RandomState::new()
        .build_hasher()
        .finish();
    if cfg!(windows) {
        format!(r"\\.\pipe\vv-mpv-{id:016x}")
    } else {
        std::env::var_os("XDG_RUNTIME_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join(format!("vv-mpv-{id:016x}.sock"))
            .to_string_lossy()
            .into_owned()
    }
}

fn spawn(mpv: &Path, req: &PlayRequest, ipc: &str, fallback: bool) -> std::io::Result<Child> {
    Command::new(mpv)
        .args(mpv::args(req, ipc, fallback))
        .stdin(Stdio::null())
        .spawn()
}

#[cfg(unix)]
async fn connect(ipc: &str) -> Option<tokio::net::UnixStream> {
    for _ in 0..200 {
        if let Ok(s) = tokio::net::UnixStream::connect(ipc).await {
            return Some(s);
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    None
}

#[cfg(windows)]
async fn connect(ipc: &str) -> Option<tokio::net::windows::named_pipe::NamedPipeClient> {
    for _ in 0..200 {
        if let Ok(p) = tokio::net::windows::named_pipe::ClientOptions::new().open(ipc) {
            return Some(p);
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    None
}

/// Follows one mpv run over IPC until mpv closes the connection.
async fn watch(ipc: String, subtitles: Vec<SubtitleTrack>, run: Arc<Mutex<mpv::Run>>) {
    let Some(stream) = connect(&ipc).await else {
        return;
    };
    let (read, mut write) = tokio::io::split(stream);
    let _ = write.write_all(mpv::OBSERVE.as_bytes()).await;
    let mut lines = BufReader::new(read).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let ready = lock(&run).apply(&line);
        if ready {
            for t in &subtitles {
                let _ = write.write_all(mpv::sub_add(t).as_bytes()).await;
            }
        }
    }
}

enum End {
    /// Another play took over, or the app is closing.
    Replaced,
    Exited(Option<i32>),
}

fn poll(id: u64) -> Option<End> {
    let mut slot = lock(&CURRENT);
    match slot.as_mut() {
        Some(running) if running.id == id => match running.child.try_wait() {
            Ok(None) => None,
            done => {
                let code = done.ok().flatten().and_then(|s| s.code());
                *slot = None;
                Some(End::Exited(code))
            }
        },
        _ => Some(End::Replaced),
    }
}

/// Posts the progress through the page; with `back`, the page then returns to the title.
fn save(
    window: &WebviewWindow,
    req: &PlayRequest,
    run: &Mutex<mpv::Run>,
    fallback: bool,
    back: Option<&str>,
) {
    let body = mpv::progress_body(req, &lock(run), fallback);
    if body.is_some() || back.is_some() {
        let _ = window.eval(mpv::save_script(
            &mpv::progress_path(req),
            body.as_ref(),
            back,
        ));
    }
}

/// One play, from the first mpv run to the return to the title's page (Android: PlayerActivity).
async fn follow(
    window: WebviewWindow,
    req: PlayRequest,
    mpv: PathBuf,
    id: u64,
    mut ipc: String,
    back: String,
) {
    let mut fallback = false;
    loop {
        let run = Arc::new(Mutex::new(mpv::Run::default()));
        let mut reader = tokio::spawn(watch(ipc.clone(), req.subtitles.clone(), run.clone()));
        let mut saved = Instant::now();
        let end = loop {
            tokio::time::sleep(Duration::from_millis(250)).await;
            if let Some(end) = poll(id) {
                break end;
            }
            if saved.elapsed() >= Duration::from_secs(10) {
                saved = Instant::now();
                save(&window, &req, &run, fallback, None);
            }
        };
        // mpv's last words (why the file ended) arrive just before the connection closes.
        if tokio::time::timeout(Duration::from_secs(2), &mut reader)
            .await
            .is_err()
        {
            reader.abort();
        }
        let code = match end {
            End::Replaced => return save(&window, &req, &run, fallback, None),
            End::Exited(code) => code,
        };
        if mpv::should_fallback(&req, &lock(&run), code, fallback) {
            let mut slot = lock(&CURRENT);
            if slot.is_some() {
                // Something else started playing meanwhile.
                return save(&window, &req, &run, fallback, None);
            }
            ipc = ipc_name();
            if let Ok(child) = spawn(&mpv, &req, &ipc, true) {
                *slot = Some(Running {
                    id,
                    child,
                    ipc: ipc.clone(),
                });
                fallback = true;
                continue;
            }
        }
        save(&window, &req, &run, fallback, Some(&back));
        let _ = window.set_focus();
        return;
    }
}

#[tauri::command]
pub async fn play(app: AppHandle, window: WebviewWindow, payload: String) -> Result<(), String> {
    let req: PlayRequest =
        serde_json::from_str(&payload).map_err(|e| format!("Bad play request: {e}"))?;
    // Only the server this app is connected to may start the player, and only with its own links.
    let server = crate::config::load(&app)
        .server
        .ok_or("Not connected to a server.")?;
    let page = window.url().map_err(|e| e.to_string())?;
    let own = |u: &str| u.starts_with(&format!("{server}/"));
    if crate::config::normalize(page.as_str()).ok().as_deref() != Some(server.as_str())
        || !own(&req.url)
        || !req.transcode_url.as_deref().map_or(true, own)
        || !req.subtitles.iter().all(|t| own(&t.url))
    {
        return Err("Playback can only start from your own server.".into());
    }
    let home = url::Url::parse(&format!("{server}/")).map_err(|e| e.to_string())?;
    let back = home
        .join(&req.return_path)
        .ok()
        .filter(|u| u.origin() == home.origin())
        .unwrap_or(home)
        .to_string();
    let mpv = mpv_path().ok_or("mpv is not installed.")?;
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let ipc = ipc_name();
    {
        let mut slot = lock(&CURRENT);
        // A new play replaces the one playing.
        *slot = None;
        let child =
            spawn(&mpv, &req, &ipc, false).map_err(|e| format!("Could not start mpv: {e}"))?;
        *slot = Some(Running {
            id,
            child,
            ipc: ipc.clone(),
        });
    }
    STOP_ON_EXIT.call_once(|| {
        app.resources_table().add(StopOnExit);
    });
    tauri::async_runtime::spawn(follow(window, req, mpv, id, ipc, back));
    Ok(())
}
