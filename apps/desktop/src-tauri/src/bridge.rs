//! What the server's pages see of the desktop app: `window.VVNative`, the same handoff the
//! Android TV app offers. The web player sends films and episodes through `VVNative.play(json)`
//! (signed links, start point, subtitles), and they open in mpv instead of the page.

/// Runs before every page of the server loads. `mpv` is false when mpv is missing: the page then
/// keeps its own player.
pub fn script(mpv: bool) -> String {
    format!(
        r#"(function () {{
  if (window.VVNative || !window.__TAURI_INTERNALS__) return;
  var invoke = function (cmd, args) {{ return window.__TAURI_INTERNALS__.invoke(cmd, args || {{}}); }};
  window.VVDesktop = {{ version: {version:?}, invoke: invoke }};
  if ({mpv}) {{
    window.VVNative = {{
      kind: 'desktop',
      play: function (json) {{
        invoke('play', {{ payload: json }}).catch(function (e) {{ console.error('virtuallyView desktop: could not start the player', e); }});
      }},
      // Called by the app while mpv plays: the page holds the login cookie. With `back`, returns to the
      // title's page once the last position has been saved (or after 2 s without an answer).
      saveProgress: function (path, body, back) {{
        var sent = body ? fetch(path, {{ method: 'POST', credentials: 'same-origin', headers: {{ 'Content-Type': 'application/json' }}, body: JSON.stringify(body) }}).catch(function () {{}}) : Promise.resolve();
        if (back) Promise.race([sent, new Promise(function (r) {{ setTimeout(r, 2000); }})]).then(function () {{ location.replace(back); }});
      }}
    }};
  }}
}})();"#,
        version = env!("CARGO_PKG_VERSION"),
        mpv = mpv
    )
}
