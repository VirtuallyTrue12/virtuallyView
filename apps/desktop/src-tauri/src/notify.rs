//! Native notifications: new items in the server's bell while the window is in the background,
//! and saved downloads. A click brings the window forward (and opens the item's page).

use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_notification::NotificationExt;

pub fn show(app: &AppHandle, title: &str, body: &str, link: &str) {
    let shown = app
        .notification()
        .builder()
        .title(title)
        .body(body)
        .extra("link", link)
        .show();
    match shown {
        Ok(()) => eprintln!("virtuallyView: notification \"{title}\""),
        Err(e) => eprintln!("virtuallyView: could not show a notification: {e}"),
    }
}

/// From the server's bell (`VVDesktop.notify`). Shows nothing while the window is in front, where
/// the bell itself is visible. Returns whether a notification was shown.
#[tauri::command]
pub fn notify(
    app: AppHandle,
    window: WebviewWindow,
    title: String,
    body: String,
    link: String,
) -> Result<bool, String> {
    let page = window.url().map_err(|e| e.to_string())?;
    if crate::shell::place(&page, crate::config::load(&app).server.as_deref())
        != crate::shell::Place::Server
    {
        return Err("Only your server can send notifications.".into());
    }
    let in_front = window.is_focused().unwrap_or(false)
        && window.is_visible().unwrap_or(true)
        && !window.is_minimized().unwrap_or(false);
    if in_front {
        return Ok(false);
    }
    show(&app, &title, &body, &link);
    Ok(true)
}

/// A click on any of the app's notifications.
pub fn on_click(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.notification().on_action(move |action| {
        let Some(w) = handle.get_webview_window(crate::MAIN) else {
            return;
        };
        eprintln!("virtuallyView: notification clicked");
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        let link = action
            .notification()
            .and_then(|n| n.extra().get("link"))
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        let on_server = w.url().is_ok_and(|u| {
            crate::shell::place(&u, crate::config::load(&handle).server.as_deref())
                == crate::shell::Place::Server
        });
        // Only a page of the server, opened in the page that is already there.
        if on_server && link.starts_with('/') && !link.starts_with("//") {
            let link = serde_json::to_string(link).unwrap_or_default();
            let _ = w.eval(format!("location.assign({link})"));
        }
    });
}
