//! What makes the window desktop software rather than a browser tab: it only shows the connected
//! server and the bundled pages (other sites open in the browser), downloads land in the Downloads
//! folder, a server that stops answering gets the offline page (which brings you back), the usual
//! keys work, the title follows the page and the zoom is remembered.

use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, Url, Webview, WebviewWindow, Wry};
use tauri_plugin_opener::OpenerExt;

/// Where a URL belongs.
#[derive(Debug, PartialEq)]
pub enum Place {
    /// The bundled pages, and the blank pages, blobs and data the pages make themselves.
    App,
    /// The connected server.
    Server,
    /// Any other web address: the system browser's (inside a frame, such as a trailer, it stays).
    Web,
    /// An email link: the system's mail app.
    Mail,
    /// Anything else (file:, custom schemes): never opened, a server must not reach into the computer.
    Blocked,
}

pub fn place(url: &Url, server: Option<&str>) -> Place {
    match url.scheme() {
        "tauri" | "about" | "blob" | "data" => Place::App,
        "http" | "https" if url.host_str() == Some("tauri.localhost") => Place::App,
        "http" | "https"
            if server.is_some()
                && crate::config::normalize(url.as_str()).ok().as_deref() == server =>
        {
            Place::Server
        }
        "http" | "https" => Place::Web,
        "mailto" => Place::Mail,
        _ => Place::Blocked,
    }
}

fn server(app: &AppHandle) -> Option<String> {
    crate::config::load(app).server
}

fn open_outside(app: &AppHandle, url: &Url) {
    eprintln!("virtuallyView: opening {url} outside the app");
    if let Err(e) = app.opener().open_url(url.as_str(), None::<&str>) {
        eprintln!("virtuallyView: could not open {url}: {e}");
    }
}

/// Every navigation, in the window and (on Linux and macOS) in its frames.
pub fn on_navigation(app: &AppHandle, url: &Url) -> bool {
    let server = server(app);
    match place(url, server.as_deref()) {
        Place::App => true,
        // Frames may show other sites (trailers); the window itself is caught in `on_page_load`.
        Place::Web => true,
        Place::Server => {
            watch(app.clone(), url.clone(), server.unwrap_or_default());
            true
        }
        Place::Mail => {
            open_outside(app, url);
            false
        }
        Place::Blocked => {
            eprintln!("virtuallyView: blocked {url}");
            false
        }
    }
}

/// A whole page of the server is loading: if the server does not answer, the offline page takes
/// over, tries again every few seconds and comes back to this page.
fn watch(app: AppHandle, url: Url, server: String) {
    tauri::async_runtime::spawn(async move {
        if crate::config::probe(&server, Duration::from_secs(8))
            .await
            .is_err()
        {
            if let Some(w) = app.get_webview_window(crate::MAIN) {
                let _ = w.navigate(connect_page(&url, true));
            }
        }
    });
}

/// The bundled connect page (`offline`: for a server that did not answer), remembering the
/// server's page the window was on.
pub fn connect_page(from: &Url, offline: bool) -> Url {
    let mut url = crate::app_origin().join("index.html").expect("static url");
    if offline {
        url.query_pairs_mut().append_pair("offline", "1");
    }
    if place(from, None) == Place::Web {
        url.query_pairs_mut()
            .append_pair("back", &from[url::Position::BeforePath..]);
    }
    url
}

/// The server's page to open after connecting: `back` when it is a page of the same server.
pub fn return_url(origin: &str, back: Option<&str>) -> Result<Url, String> {
    let home = Url::parse(&format!("{origin}/")).map_err(|e| e.to_string())?;
    Ok(back
        .and_then(|b| home.join(b).ok())
        .filter(|u| u.origin() == home.origin())
        .unwrap_or(home))
}

/// The window itself started showing a page: another site goes to the browser and the window
/// steps back (links to other sites normally open a new window, handled in `on_new_window`).
pub fn on_page_load(window: &WebviewWindow, url: &Url, event: PageLoadEvent) {
    if event != PageLoadEvent::Started {
        return;
    }
    let server = server(window.app_handle());
    if place(url, server.as_deref()) == Place::Web {
        open_outside(window.app_handle(), url);
        let home = server
            .and_then(|s| return_url(&s, None).ok())
            .unwrap_or_else(|| crate::app_origin().join("index.html").expect("static url"));
        let home = serde_json::to_string(home.as_str()).unwrap_or_default();
        let _ = window.eval(format!(
            "history.length > 1 ? history.back() : location.replace({home})"
        ));
    }
}

/// `target="_blank"` links and `window.open`: the server's own pages open in the window, other
/// sites in the browser. The app never opens a second window.
pub fn on_new_window(app: &AppHandle, url: Url) -> NewWindowResponse<Wry> {
    match place(&url, server(app).as_deref()) {
        Place::Server => {
            if let Some(w) = app.get_webview_window(crate::MAIN) {
                let _ = w.navigate(url);
            }
        }
        Place::Web | Place::Mail => open_outside(app, &url),
        Place::App | Place::Blocked => eprintln!("virtuallyView: no new window for {url}"),
    }
    NewWindowResponse::Deny
}

/// Downloads go to the Downloads folder (never over an existing file), with a notification.
pub fn on_download(webview: &Webview, event: DownloadEvent<'_>) -> bool {
    let app = webview.app_handle();
    match event {
        DownloadEvent::Requested { destination, .. } => {
            let paths = app.path();
            let Ok(dir) = paths
                .download_dir()
                .or_else(|_| paths.home_dir().map(|h| h.join("Downloads")))
            else {
                return false;
            };
            if std::fs::create_dir_all(&dir).is_err() {
                return false;
            }
            let name = destination
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "download".into());
            *destination = free_path(&dir, &name);
            true
        }
        DownloadEvent::Finished { path, success, .. } => {
            let name = path
                .as_deref()
                .and_then(Path::file_name)
                .map(|n| n.to_string_lossy().into_owned());
            let (title, body) = match (success, name) {
                (true, Some(n)) => (n, "Saved in your Downloads folder.".to_string()),
                (true, None) => (
                    "Download finished".to_string(),
                    "Saved in your Downloads folder.".to_string(),
                ),
                (false, n) => (
                    "Download failed".to_string(),
                    n.unwrap_or_else(|| "The file could not be saved.".into()),
                ),
            };
            crate::notify::show(app, &title, &body, "");
            true
        }
        _ => true,
    }
}

/// `dir/name`, or `dir/name (1).ext` and so on when that file exists.
pub fn free_path(dir: &Path, name: &str) -> PathBuf {
    let (stem, ext) = match name.split_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, format!(".{ext}")),
        _ => (name, String::new()),
    };
    let mut path = dir.join(name);
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    path
}

/// The window title for a page title.
pub fn window_title(page: &str) -> String {
    let page = page.trim();
    if page.is_empty() {
        "virtuallyView".into()
    } else if page.contains("virtuallyView") {
        page.into()
    } else {
        format!("{page} — virtuallyView")
    }
}

/// Browser-like zoom levels.
const ZOOM: [f64; 13] = [
    0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0,
];

/// The next zoom level up (`step` > 0) or down (< 0) from `now`; 0 is back to 100%.
pub fn zoom_step(now: f64, step: i32) -> f64 {
    match step.signum() {
        0 => 1.0,
        1 => ZOOM
            .into_iter()
            .find(|z| *z > now + 0.001)
            .unwrap_or(ZOOM[12]),
        _ => ZOOM
            .into_iter()
            .rev()
            .find(|z| *z < now - 0.001)
            .unwrap_or(ZOOM[0]),
    }
}

fn zoom_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("zoom"))
}

/// The remembered zoom (100% when none).
pub fn saved_zoom(app: &AppHandle) -> f64 {
    zoom_file(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| s.trim().parse::<f64>().ok())
        .map(|z| z.clamp(ZOOM[0], ZOOM[12]))
        .unwrap_or(1.0)
}

fn zoom(window: &WebviewWindow, step: i32) -> tauri::Result<()> {
    let level = zoom_step(saved_zoom(window.app_handle()), step);
    if let Some(p) = zoom_file(window.app_handle()) {
        let _ = p.parent().map(std::fs::create_dir_all);
        let _ = std::fs::write(p, level.to_string());
    }
    window.set_zoom(level)
}

/// One action from the keyboard (or the macOS menu).
pub fn act(window: &WebviewWindow, action: &str) -> Result<(), String> {
    match action {
        "fullscreen" => window
            .is_fullscreen()
            .and_then(|on| window.set_fullscreen(!on)),
        "zoom-in" => zoom(window, 1),
        "zoom-out" => zoom(window, -1),
        "zoom-reset" => zoom(window, 0),
        "reload" => window.eval("location.reload()"),
        "back" => window.eval("history.back()"),
        "forward" => window.eval("history.forward()"),
        _ => return Err(format!("Unknown action: {action}")),
    }
    .map_err(|e| e.to_string())
}

/// The keys a desktop app has, from any page in the window (see `script`).
#[tauri::command]
pub fn shortcut(window: WebviewWindow, action: String) -> Result<(), String> {
    act(&window, &action)
}

/// Runs before every page in the window: the keys, and `VVDesktop.notify` for the server's bell.
/// Plain arrows, Enter and Back stay with the page (its D-pad navigation needs them).
pub fn script() -> &'static str {
    r#"(function () {
  if (!window.__TAURI_INTERNALS__) return;
  var invoke = function (cmd, args) { return window.__TAURI_INTERNALS__.invoke(cmd, args || {}); };
  if (window.VVDesktop) window.VVDesktop.notify = function (title, body, link) {
    return invoke('notify', { title: String(title), body: String(body || ''), link: String(link || '') });
  };
  var typing = function (el) { return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)); };
  window.addEventListener('keydown', function (e) {
    var k = e.key, ctrl = e.ctrlKey && !e.altKey && !e.metaKey, plain = !e.ctrlKey && !e.altKey && !e.metaKey, act = null;
    if (k === 'F11' && plain) act = 'fullscreen';
    else if ((k === 'F5' && !e.altKey && !e.metaKey) || (ctrl && (k === 'r' || k === 'R'))) act = 'reload';
    else if (ctrl && (k === '=' || k === '+')) act = 'zoom-in';
    else if (ctrl && (k === '-' || k === '_')) act = 'zoom-out';
    else if (ctrl && k === '0') act = 'zoom-reset';
    else if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (k === 'ArrowLeft' || k === 'ArrowRight') && !typing(e.target)) act = k === 'ArrowLeft' ? 'back' : 'forward';
    if (!act) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    invoke('shortcut', { action: act });
  }, true);
})();"#
}

/// The macOS menu bar: the app menu, Edit (without it Cmd+C and Cmd+V do nothing in the page),
/// View with the same actions as the keys, and Window. Linux and Windows have no menu bar.
pub fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let about = AboutMetadata {
        name: Some("virtuallyView".into()),
        version: Some(env!("CARGO_PKG_VERSION").into()),
        ..Default::default()
    };
    let item =
        |id: &str, text: &str, keys: &str| MenuItem::with_id(app, id, text, true, Some(keys));
    let sep = || PredefinedMenuItem::separator(app);
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                "virtuallyView",
                true,
                &[
                    &PredefinedMenuItem::about(app, None, Some(about))?,
                    &sep()?,
                    &PredefinedMenuItem::hide(app, None)?,
                    &PredefinedMenuItem::hide_others(app, None)?,
                    &PredefinedMenuItem::show_all(app, None)?,
                    &sep()?,
                    &PredefinedMenuItem::quit(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &PredefinedMenuItem::undo(app, None)?,
                    &PredefinedMenuItem::redo(app, None)?,
                    &sep()?,
                    &PredefinedMenuItem::cut(app, None)?,
                    &PredefinedMenuItem::copy(app, None)?,
                    &PredefinedMenuItem::paste(app, None)?,
                    &PredefinedMenuItem::select_all(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "View",
                true,
                &[
                    &item("reload", "Reload", "CmdOrCtrl+R")?,
                    &sep()?,
                    &item("zoom-reset", "Actual Size", "CmdOrCtrl+0")?,
                    &item("zoom-in", "Zoom In", "CmdOrCtrl+=")?,
                    &item("zoom-out", "Zoom Out", "CmdOrCtrl+-")?,
                    &sep()?,
                    &item("back", "Back", "CmdOrCtrl+[")?,
                    &item("forward", "Forward", "CmdOrCtrl+]")?,
                    &sep()?,
                    &PredefinedMenuItem::fullscreen(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Window",
                true,
                &[
                    &PredefinedMenuItem::minimize(app, None)?,
                    &PredefinedMenuItem::maximize(app, None)?,
                    &sep()?,
                    &PredefinedMenuItem::close_window(app, None)?,
                ],
            )?,
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn the_window_keeps_the_server_and_the_app_and_sends_the_rest_out() {
        let s = Some("http://192.168.1.10:3000");
        assert_eq!(
            place(&u("http://192.168.1.10:3000/movies?x=1"), s),
            Place::Server
        );
        assert_eq!(place(&u("tauri://localhost/index.html"), s), Place::App);
        assert_eq!(
            place(&u("http://tauri.localhost/index.html"), s),
            Place::App
        );
        assert_eq!(place(&u("about:blank"), s), Place::App);
        assert_eq!(
            place(&u("blob:http://192.168.1.10:3000/1f2e"), s),
            Place::App
        );
        // Another port or host is another site, and so is the server's address over https.
        assert_eq!(place(&u("http://192.168.1.10:8888/"), s), Place::Web);
        assert_eq!(place(&u("https://192.168.1.10:3000/"), s), Place::Web);
        assert_eq!(place(&u("https://github.com/x"), s), Place::Web);
        assert_eq!(place(&u("https://github.com/x"), None), Place::Web);
        assert_eq!(place(&u("http://192.168.1.10:3000/"), None), Place::Web);
        assert_eq!(place(&u("mailto:a@b.c"), s), Place::Mail);
        assert_eq!(place(&u("file:///etc/passwd"), s), Place::Blocked);
        assert_eq!(place(&u("steam://run/1"), s), Place::Blocked);
        // Default ports compare equal to none at all.
        assert_eq!(
            place(&u("https://vv.example:443/x"), Some("https://vv.example")),
            Place::Server
        );
    }

    #[test]
    fn coming_back_goes_to_the_same_page_of_the_same_server_only() {
        let o = "http://h:3000";
        assert_eq!(
            return_url(o, Some("/movies/radarr-1?tab=2"))
                .unwrap()
                .as_str(),
            "http://h:3000/movies/radarr-1?tab=2"
        );
        assert_eq!(return_url(o, None).unwrap().as_str(), "http://h:3000/");
        assert_eq!(
            return_url(o, Some("//evil.example/x")).unwrap().as_str(),
            "http://h:3000/"
        );
        assert_eq!(
            return_url(o, Some("https://evil.example/"))
                .unwrap()
                .as_str(),
            "http://h:3000/"
        );
        let off = connect_page(&u("http://h:3000/music/album?id=4#top"), true);
        assert_eq!(off.path(), "/index.html");
        assert!(off.query().unwrap().starts_with("offline=1&back="));
        assert_eq!(
            connect_page(&u("tauri://localhost/index.html?offline=1"), false).query(),
            None
        );
        let back = off.query_pairs().find(|(k, _)| k == "back").unwrap().1;
        assert_eq!(back, "/music/album?id=4#top");
        assert_eq!(
            return_url(o, Some(&back)).unwrap().as_str(),
            "http://h:3000/music/album?id=4#top"
        );
    }

    #[test]
    fn zoom_moves_one_level_and_stops_at_the_ends() {
        assert_eq!(zoom_step(1.0, 1), 1.1);
        assert_eq!(zoom_step(1.0, -1), 0.9);
        assert_eq!(zoom_step(1.25, 0), 1.0);
        assert_eq!(zoom_step(3.0, 1), 3.0);
        assert_eq!(zoom_step(0.5, -1), 0.5);
        // A level between steps snaps to the next one in that direction.
        assert_eq!(zoom_step(1.2, 1), 1.25);
        assert_eq!(zoom_step(1.2, -1), 1.1);
    }

    #[test]
    fn downloads_never_replace_a_file() {
        let dir = std::env::temp_dir().join(format!("vv-free-path-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(free_path(&dir, "Dune.epub"), dir.join("Dune.epub"));
        std::fs::write(dir.join("Dune.epub"), "").unwrap();
        std::fs::write(dir.join("Dune (1).epub"), "").unwrap();
        assert_eq!(free_path(&dir, "Dune.epub"), dir.join("Dune (2).epub"));
        std::fs::write(dir.join("backup"), "").unwrap();
        assert_eq!(free_path(&dir, "backup"), dir.join("backup (1)"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn titles_name_the_app_once() {
        assert_eq!(window_title(""), "virtuallyView");
        assert_eq!(window_title("Heat"), "Heat — virtuallyView");
        assert_eq!(window_title("virtuallyView"), "virtuallyView");
    }
}
