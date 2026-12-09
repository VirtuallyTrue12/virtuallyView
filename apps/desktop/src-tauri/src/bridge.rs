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
      }}
    }};
  }}
}})();"#,
        version = env!("CARGO_PKG_VERSION"),
        mpv = mpv
    )
}
