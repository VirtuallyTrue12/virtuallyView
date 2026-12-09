//! Films and episodes play in mpv: the direct file at full quality, any format, no conversion.

use serde::Deserialize;
use tauri::{AppHandle, Manager, WebviewWindow};

/// What the web player hands over (see apps/web/src/lib/tv-app.ts, `playInTvApp`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayRequest {
    pub url: String,
    #[serde(default)]
    pub transcode_url: Option<String>,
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
    pub server_url: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SubtitleTrack {
    pub url: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub lang: String,
}

/// mpv on this system, if any.
pub fn mpv_path() -> Option<std::path::PathBuf> {
    let name = if cfg!(windows) { "mpv.exe" } else { "mpv" };
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .map(|d| d.join(name))
            .find(|p| p.is_file())
    })
}

/// The command line for one title.
pub fn mpv_args(req: &PlayRequest) -> Vec<String> {
    let name = if req.subtitle.is_empty() {
        req.title.clone()
    } else {
        format!("{} · {}", req.title, req.subtitle)
    };
    let mut args = vec![
        "--force-window=immediate".to_string(),
        "--keep-open=no".to_string(),
        format!("--title={name}"),
        format!("--force-media-title={name}"),
    ];
    if req.start_seconds > 1.0 {
        args.push(format!("--start={}", req.start_seconds.floor()));
    }
    for track in &req.subtitles {
        args.push(format!("--sub-file={}", track.url));
    }
    args.push("--".to_string());
    args.push(req.url.clone());
    args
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
    if crate::config::normalize(page.as_str()).ok().as_deref() != Some(server.as_str())
        || !req.url.starts_with(&format!("{server}/"))
    {
        return Err("Playback can only start from your own server.".into());
    }
    let mpv = mpv_path().ok_or("mpv is not installed.")?;
    let mut child = tokio::process::Command::new(mpv)
        .args(mpv_args(&req))
        .spawn()
        .map_err(|e| format!("Could not start mpv: {e}"))?;
    let return_to = format!("{server}{}", req.return_path);
    tauri::async_runtime::spawn(async move {
        let _ = child.wait().await;
        if let Some(main) = app.get_webview_window("main") {
            if let Ok(url) = url::Url::parse(&return_to) {
                let _ = main.navigate(url);
            }
            let _ = main.set_focus();
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req() -> PlayRequest {
        serde_json::from_str(r#"{"url":"http://s:3000/api/stream/radarr-1?st=x","title":"Heat","subtitle":"1995","startSeconds":125.7,
          "subtitles":[{"url":"http://s:3000/api/subs/1.vtt?st=y","label":"English","lang":"en"}],
          "mediaType":"movie","mediaId":"radarr-1","returnPath":"/movies/radarr-1","serverUrl":"http://s:3000"}"#).unwrap()
    }

    #[test]
    fn mpv_gets_title_start_subtitles_and_the_file_last() {
        let a = mpv_args(&req());
        assert!(a.contains(&"--title=Heat · 1995".to_string()));
        assert!(a.contains(&"--start=125".to_string()));
        assert!(a.contains(&"--sub-file=http://s:3000/api/subs/1.vtt?st=y".to_string()));
        assert_eq!(a[a.len() - 2], "--");
        assert_eq!(a.last().unwrap(), "http://s:3000/api/stream/radarr-1?st=x");
    }
}
