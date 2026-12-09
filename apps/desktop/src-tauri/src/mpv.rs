//! The pure parts of playing in mpv: where mpv lives, its command line, what it says over JSON IPC,
//! and when to save progress or fall back to the converted copy. Same rules as the Android TV app's
//! PlayerActivity.kt; no Tauri here, so all of it is unit-tested.

use crate::player::{PlayRequest, SubtitleTrack};
use serde_json::{json, Value};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// Where to look for mpv, in order. GUI apps on macOS do not get the shell's PATH, and on Windows
/// mpv.exe may sit beside the app (or in an `mpv` folder beside it).
pub fn candidates(os: &str, path: Option<&OsStr>, exe_dir: Option<&Path>) -> Vec<PathBuf> {
    let name = if os == "windows" { "mpv.exe" } else { "mpv" };
    let mut out: Vec<PathBuf> = path
        .map(|p| std::env::split_paths(p).map(|d| d.join(name)).collect())
        .unwrap_or_default();
    match os {
        "macos" => out.extend(
            [
                "/opt/homebrew/bin/mpv",
                "/usr/local/bin/mpv",
                "/Applications/mpv.app/Contents/MacOS/mpv",
            ]
            .map(PathBuf::from),
        ),
        "windows" => out.extend(
            exe_dir
                .map(|d| [d.join(name), d.join("mpv").join(name)])
                .into_iter()
                .flatten(),
        ),
        _ => {}
    }
    out
}

/// "Title · subtitle". Episodes already carry their code and name in the title.
pub fn media_title(title: &str, subtitle: &str) -> String {
    if subtitle.is_empty() || title.ends_with(subtitle) {
        title.to_string()
    } else {
        format!("{title} · {subtitle}")
    }
}

/// The command line for one run: the direct file from the resume point, or the converted copy,
/// which already starts there.
pub fn args(req: &PlayRequest, ipc: &str, fallback: bool) -> Vec<String> {
    let name = media_title(&req.title, &req.subtitle);
    let mut a = vec![
        "--fs".to_string(),
        "--force-window=immediate".to_string(),
        "--keep-open=no".to_string(),
        // A link that fails must fail fast (then the converted copy plays), not go through youtube-dl.
        "--ytdl=no".to_string(),
        format!("--input-ipc-server={ipc}"),
        // mpv expands ${...} in the window title; "$$" is a literal "$".
        format!("--title={}", name.replace('$', "$$")),
        format!("--force-media-title={name}"),
    ];
    let url = match (&req.transcode_url, fallback) {
        (Some(copy), true) => {
            // The copy's clock starts at zero; the subtitles keep the file's clock.
            if req.transcode_offset > 0.0 {
                a.push(format!("--sub-delay={}", -req.transcode_offset));
            }
            copy
        }
        _ => {
            if req.start_seconds > 0.0 {
                a.push(format!("--start={}", req.start_seconds.floor()));
            }
            &req.url
        }
    };
    a.push("--".to_string());
    a.push(url.clone());
    a
}

/// Sent first: mpv then reports the position and length as they change.
pub const OBSERVE: &str = "{\"command\":[\"observe_property\",1,\"time-pos\"]}\n{\"command\":[\"observe_property\",2,\"duration\"]}\n";

/// Adds a subtitle track with its label and language, without switching it on.
pub fn sub_add(t: &SubtitleTrack) -> String {
    format!(
        "{}\n",
        json!({ "command": ["sub-add", t.url, "auto", t.label, t.lang] })
    )
}

/// What mpv has said about one run.
#[derive(Debug, Default)]
pub struct Run {
    /// Seconds into the file mpv plays (the converted copy counts from zero).
    pub position: Option<f64>,
    pub duration: Option<f64>,
    /// The file opened and has a position.
    pub loaded: bool,
    /// Why the file ended: eof, quit, error, stop...
    pub end: Option<String>,
}

impl Run {
    /// Takes one IPC line. True the first time the file is ready (when the subtitles can be added).
    pub fn apply(&mut self, line: &str) -> bool {
        let v: Value = serde_json::from_str(line).unwrap_or_default();
        let was_loaded = self.loaded;
        match (v["event"].as_str(), v["name"].as_str(), v["data"].as_f64()) {
            (Some("property-change"), Some("time-pos"), Some(t)) => {
                self.position = Some(t);
                self.loaded = true;
            }
            (Some("property-change"), Some("duration"), Some(d)) => self.duration = Some(d),
            (Some("file-loaded"), _, _) => self.loaded = true,
            (Some("end-file"), _, _) => self.end = v["reason"].as_str().map(str::to_string),
            _ => {}
        }
        self.loaded && !was_loaded
    }
}

/// Where the progress goes (the page posts it, with its login cookie).
pub fn progress_path(req: &PlayRequest) -> String {
    let enc = |s: &str| url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>();
    format!(
        "/api/progress/{}/{}",
        enc(&req.media_type),
        enc(&req.media_id)
    )
}

/// The /api/progress body, or None when there is nothing sensible to save (PlayerActivity.saveProgress).
pub fn progress_body(req: &PlayRequest, run: &Run, fallback: bool) -> Option<Value> {
    if req.media_type.is_empty() || req.media_id.is_empty() {
        return None;
    }
    // The converted copy starts at the resume point, and is a stream of unknown length: the server's length then.
    let offset = if fallback { req.transcode_offset } else { 0.0 };
    let duration = run
        .duration
        .filter(|d| *d > 0.0 && !fallback)
        .unwrap_or(req.duration_seconds);
    let mut position = offset + run.position.unwrap_or(0.0);
    // The end of the file counts as watched. mpv also says "eof" when a stream breaks off early,
    // so only an end near the length counts.
    if run.end.as_deref() == Some("eof") && position >= duration * 0.9 {
        if duration <= 0.0 {
            return None;
        }
        position = duration;
    } else if position <= 0.0 {
        return None;
    }
    let mut body = json!({ "positionSeconds": position, "durationSeconds": duration });
    if let Some(series) = &req.series_id {
        body["seriesId"] = json!(series);
    }
    Some(body)
}

/// The direct file did not play: try the converted copy, once (PlayerActivity.onPlayerError).
/// mpv exits with 2 when the file could not be played; 0 and 4 are the viewer quitting.
pub fn should_fallback(req: &PlayRequest, run: &Run, exit: Option<i32>, fallback: bool) -> bool {
    !fallback
        && req.transcode_url.is_some()
        && (run.end.as_deref() == Some("error")
            || (!run.loaded && !matches!(exit, Some(0) | Some(4))))
}

/// Script run in the page: saves through the page (the login cookie is HttpOnly), then, when `back`
/// is given, returns to the title's page once the save has landed.
pub fn save_script(path: &str, body: Option<&Value>, back: Option<&str>) -> String {
    format!(
        "(function(){{var n=window.VVNative,b={back};if(n&&n.saveProgress)n.saveProgress({path},{body},b);else if(b)location.replace(b);}})()",
        path = js(&path),
        body = js(&body),
        back = js(&back),
    )
}

/// JSON text, which is also a valid JavaScript literal.
fn js<T: serde::Serialize>(v: &T) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| "null".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req() -> PlayRequest {
        serde_json::from_str(r#"{"url":"http://s:3000/api/stream/radarr-1?st=x","transcodeUrl":"http://s:3000/api/stream/radarr-1/transcode?start=125&st=y",
          "transcodeOffset":125,"title":"Heat","subtitle":"1995","startSeconds":125,"durationSeconds":6000,
          "subtitles":[{"url":"http://s:3000/api/subs/1.vtt?st=z","label":"English","lang":"en"}],
          "mediaType":"movie","mediaId":"radarr-1","seriesId":null,"returnPath":"/movies/radarr-1","serverUrl":"http://s:3000"}"#).unwrap()
    }

    fn run(lines: &[&str]) -> Run {
        let mut r = Run::default();
        for l in lines {
            r.apply(l);
        }
        r
    }

    #[test]
    fn finds_mpv_per_os() {
        let path = OsStr::new("/usr/bin");
        assert_eq!(
            candidates("linux", Some(path), None),
            [PathBuf::from("/usr/bin/mpv")]
        );
        let mac = candidates("macos", Some(path), None);
        assert_eq!(mac[0], PathBuf::from("/usr/bin/mpv"));
        assert!(mac.contains(&PathBuf::from("/opt/homebrew/bin/mpv")));
        assert!(mac.contains(&PathBuf::from("/Applications/mpv.app/Contents/MacOS/mpv")));
        let win = candidates("windows", None, Some(Path::new("/app")));
        assert_eq!(
            win,
            [
                PathBuf::from("/app/mpv.exe"),
                PathBuf::from("/app/mpv/mpv.exe")
            ]
        );
    }

    #[test]
    fn title_joins_once() {
        assert_eq!(media_title("Heat", "1995"), "Heat · 1995");
        assert_eq!(media_title("Heat", ""), "Heat");
        assert_eq!(
            media_title("Dark · S01E02 · Lies", "S01E02 · Lies"),
            "Dark · S01E02 · Lies"
        );
    }

    #[test]
    fn direct_run_starts_at_the_resume_point_full_screen_with_ipc() {
        let a = args(&req(), "/run/user/1/vv-mpv-1.sock", false);
        for want in [
            "--fs",
            "--title=Heat · 1995",
            "--start=125",
            "--ytdl=no",
            "--input-ipc-server=/run/user/1/vv-mpv-1.sock",
        ] {
            assert!(a.contains(&want.to_string()), "{want} missing from {a:?}");
        }
        assert_eq!(a[a.len() - 2], "--");
        assert_eq!(a.last().unwrap(), "http://s:3000/api/stream/radarr-1?st=x");
    }

    #[test]
    fn fallback_run_plays_the_copy_from_its_start_with_subtitles_shifted() {
        let a = args(&req(), "p", true);
        assert!(!a.iter().any(|x| x.starts_with("--start")));
        assert!(a.contains(&"--sub-delay=-125".to_string()));
        assert_eq!(
            a.last().unwrap(),
            "http://s:3000/api/stream/radarr-1/transcode?start=125&st=y"
        );
    }

    #[test]
    fn title_dollars_are_literal() {
        let mut r = req();
        r.title = "${path}".into();
        r.subtitle.clear();
        assert!(args(&r, "p", false).contains(&"--title=$${path}".to_string()));
    }

    #[test]
    fn subtitle_track_keeps_label_and_language() {
        let line = sub_add(&req().subtitles[0]);
        let v: Value = serde_json::from_str(line.trim_end()).unwrap();
        assert_eq!(
            v,
            json!({"command":["sub-add","http://s:3000/api/subs/1.vtt?st=z","auto","English","en"]})
        );
        assert!(line.ends_with('\n'));
    }

    #[test]
    fn reads_position_length_load_and_end() {
        let mut r = Run::default();
        assert!(!r.apply(r#"{"event":"property-change","id":2,"name":"duration","data":6000.5}"#));
        assert!(!r.apply(r#"{"event":"property-change","id":1,"name":"time-pos"}"#));
        assert!(r.apply(r#"{"event":"property-change","id":1,"name":"time-pos","data":130.25}"#));
        assert!(!r.apply(r#"{"event":"file-loaded"}"#));
        assert!(!r.apply(r#"{"request_id":0,"error":"success"}"#));
        assert!(!r.apply("not json"));
        // After the end mpv reports no position; the last one stays.
        r.apply(r#"{"event":"end-file","reason":"quit","playlist_entry_id":1}"#);
        r.apply(r#"{"event":"property-change","id":1,"name":"time-pos","data":null}"#);
        assert_eq!(
            (r.position, r.duration, r.loaded, r.end.as_deref()),
            (Some(130.25), Some(6000.5), true, Some("quit"))
        );
    }

    #[test]
    fn progress_matches_the_tv_app() {
        let p = run(&[
            r#"{"event":"property-change","name":"duration","data":6000}"#,
            r#"{"event":"property-change","name":"time-pos","data":700}"#,
        ]);
        assert_eq!(
            progress_body(&req(), &p, false),
            Some(json!({"positionSeconds":700.0,"durationSeconds":6000.0}))
        );
        // Nothing played yet: nothing to save.
        assert_eq!(progress_body(&req(), &Run::default(), false), None);
        // Episodes carry their series.
        let mut ep = req();
        ep.series_id = Some("sonarr-9".into());
        assert_eq!(
            progress_body(&ep, &p, false).unwrap()["seriesId"],
            "sonarr-9"
        );
        assert_eq!(progress_path(&ep), "/api/progress/movie/radarr-1");
        ep.media_id = "a b/c".into();
        assert_eq!(progress_path(&ep), "/api/progress/movie/a+b%2Fc");
    }

    #[test]
    fn the_end_counts_as_watched_but_a_broken_stream_does_not() {
        let end = run(&[
            r#"{"event":"property-change","name":"duration","data":6000}"#,
            r#"{"event":"property-change","name":"time-pos","data":5990}"#,
            r#"{"event":"end-file","reason":"eof"}"#,
        ]);
        assert_eq!(
            progress_body(&req(), &end, false).unwrap()["positionSeconds"],
            6000.0
        );
        let broke = run(&[
            r#"{"event":"property-change","name":"duration","data":6000}"#,
            r#"{"event":"property-change","name":"time-pos","data":900}"#,
            r#"{"event":"end-file","reason":"eof"}"#,
        ]);
        assert_eq!(
            progress_body(&req(), &broke, false).unwrap()["positionSeconds"],
            900.0
        );
        // The end of something without a known length saves nothing.
        let mut r = req();
        r.duration_seconds = 0.0;
        assert_eq!(
            progress_body(&r, &run(&[r#"{"event":"end-file","reason":"eof"}"#]), false),
            None
        );
    }

    #[test]
    fn the_copy_adds_its_offset_and_uses_the_server_length() {
        let p = run(&[
            r#"{"event":"property-change","name":"duration","data":30}"#,
            r#"{"event":"property-change","name":"time-pos","data":20}"#,
        ]);
        assert_eq!(
            progress_body(&req(), &p, true),
            Some(json!({"positionSeconds":145.0,"durationSeconds":6000.0}))
        );
    }

    #[test]
    fn falls_back_once_when_the_file_does_not_play() {
        let failed =
            run(&[r#"{"event":"end-file","reason":"error","file_error":"loading failed"}"#]);
        assert!(should_fallback(&req(), &failed, Some(2), false));
        assert!(
            !should_fallback(&req(), &failed, Some(2), true),
            "only once"
        );
        // No IPC report, but mpv says the file could not be played.
        assert!(should_fallback(&req(), &Run::default(), Some(2), false));
        // The viewer closed it while it was still opening.
        assert!(!should_fallback(&req(), &Run::default(), Some(0), false));
        assert!(!should_fallback(&req(), &Run::default(), Some(4), false));
        let played = run(&[
            r#"{"event":"file-loaded"}"#,
            r#"{"event":"end-file","reason":"quit"}"#,
        ]);
        assert!(!should_fallback(&req(), &played, Some(0), false));
        let mut r = req();
        r.transcode_url = None;
        assert!(!should_fallback(&r, &failed, Some(2), false));
    }

    #[test]
    fn save_script_is_plain_literals() {
        let s = save_script(
            "/api/progress/movie/x",
            Some(&json!({"positionSeconds":1.5})),
            Some("http://s/movies/</script>\"x"),
        );
        assert_eq!(
            s,
            r#"(function(){var n=window.VVNative,b="http://s/movies/</script>\"x";if(n&&n.saveProgress)n.saveProgress("/api/progress/movie/x",{"positionSeconds":1.5},b);else if(b)location.replace(b);})()"#
        );
        assert!(save_script("/p", None, None).contains("b=null;"));
    }
}
