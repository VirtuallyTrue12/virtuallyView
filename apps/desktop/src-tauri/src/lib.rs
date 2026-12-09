//! virtuallyView for the desktop. The window shows the connected server's own pages (always the
//! same version as the server), the Rust side adds what a browser tab cannot: finding the server,
//! films in mpv, a tray icon and the rest of the desktop integration.

mod bridge;
mod config;
mod mpv;
mod player;

use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const MAIN: &str = "main";

/// Lets the connected server's pages call the app's commands (only that origin).
fn allow_server(app: &AppHandle, origin: &str) -> tauri::Result<()> {
    app.add_capability(
        tauri::ipc::CapabilityBuilder::new("server")
            .remote(format!("{origin}/*"))
            .window(MAIN)
            .permission("core:event:default")
            .permission("allow-play")
            .permission("allow-disconnect"),
    )
}

/// The bundled page for connecting, or for a server that does not answer.
fn local_page(query: &str) -> WebviewUrl {
    WebviewUrl::App(format!("index.html{query}").into())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct State {
    server: Option<String>,
    mpv: bool,
    version: &'static str,
}

#[tauri::command]
fn state(app: AppHandle) -> State {
    State {
        server: config::load(&app).server,
        mpv: player::mpv_path().is_some(),
        version: env!("CARGO_PKG_VERSION"),
    }
}

/// Checks the address, remembers it and opens the server in the window.
#[tauri::command]
async fn connect(app: AppHandle, window: WebviewWindow, address: String) -> Result<String, String> {
    let origin = config::normalize(&address)?;
    config::probe(&origin, Duration::from_secs(6)).await?;
    config::save(
        &app,
        &config::Config {
            server: Some(origin.clone()),
        },
    )?;
    allow_server(&app, &origin).map_err(|e| e.to_string())?;
    window
        .navigate(url::Url::parse(&format!("{origin}/")).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    Ok(origin)
}

/// Forgets the server and shows the connect page again.
#[tauri::command]
fn disconnect(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    config::save(&app, &config::Config::default())?;
    let url = window.url().map_err(|e| e.to_string())?;
    let local = url.join("/index.html").map_err(|e| e.to_string())?;
    // From a server page, go back to the bundled page through the app's own origin.
    let target = if url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost") {
        local
    } else {
        app_origin()
            .join("/index.html")
            .map_err(|e| e.to_string())?
    };
    window.navigate(target).map_err(|e| e.to_string())
}

/// The origin the bundled pages are served from on this platform.
fn app_origin() -> url::Url {
    let s = if cfg!(any(windows, target_os = "android")) {
        "http://tauri.localhost/"
    } else {
        "tauri://localhost/"
    };
    url::Url::parse(s).expect("static url")
}

/// Servers answering on this computer and the local network (port 3000).
#[tauri::command]
async fn find_servers() -> Vec<String> {
    let mut candidates = vec!["http://127.0.0.1:3000".to_string()];
    // The local address, found without sending anything: a UDP socket "connected" to a public address.
    if let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("1.1.1.1:80").is_ok() {
            if let Ok(std::net::SocketAddr::V4(local)) = sock.local_addr() {
                let [a, b, c, _] = local.ip().octets();
                candidates.extend((1..=254).map(|d| format!("http://{a}.{b}.{c}.{d}:3000")));
            }
        }
    }
    let checks = candidates.into_iter().map(|origin| async move {
        config::probe(&origin, Duration::from_millis(900))
            .await
            .ok()
            .map(|_| origin)
    });
    let mut found: Vec<String> = futures_join_all(checks)
        .await
        .into_iter()
        .flatten()
        .collect();
    found.dedup();
    found
}

/// A tiny join_all, so the app needs no extra crate for it.
async fn futures_join_all<F: std::future::Future + Send + 'static>(
    futs: impl IntoIterator<Item = F>,
) -> Vec<F::Output>
where
    F::Output: Send + 'static,
{
    let handles: Vec<_> = futs.into_iter().map(tauri::async_runtime::spawn).collect();
    let mut out = Vec::with_capacity(handles.len());
    for h in handles {
        if let Ok(v) = h.await {
            out.push(v);
        }
    }
    out
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window(MAIN) {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            state,
            connect,
            disconnect,
            find_servers,
            player::play
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let server = config::load(&handle).server;
            // A remembered server that answers opens straight away; otherwise the connect page explains.
            let start = match &server {
                Some(origin) => {
                    allow_server(&handle, origin)?;
                    let up = tauri::async_runtime::block_on(config::probe(
                        origin,
                        Duration::from_secs(4),
                    ))
                    .is_ok();
                    if up {
                        WebviewUrl::External(format!("{origin}/").parse()?)
                    } else {
                        local_page("?offline=1")
                    }
                }
                None => local_page(""),
            };
            WebviewWindowBuilder::new(app, MAIN, start)
                .title("virtuallyView")
                .inner_size(1280.0, 800.0)
                .min_inner_size(480.0, 360.0)
                .initialization_script(bridge::script(player::mpv_path().is_some()))
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("virtuallyView could not start");
}
