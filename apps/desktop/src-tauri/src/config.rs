//! The one setting the app keeps: which virtuallyView server it opens.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Config {
    /// Origin of the server, e.g. `http://192.168.1.10:3000` (no trailing slash).
    pub server: Option<String>,
}

fn path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join("desktop.json"))
}

pub fn load(app: &AppHandle) -> Config {
    path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save(app: &AppHandle, config: &Config) -> Result<(), String> {
    let p = path(app).ok_or("No folder for settings on this system.")?;
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(
        &p,
        serde_json::to_vec_pretty(config).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())
}

/// `192.168.1.10:3000`, `http://host:3000/`, `https://vv.example/movies` → the server's origin.
pub fn normalize(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Enter the address of your virtuallyView server.".into());
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };
    let url = url::Url::parse(&with_scheme)
        .map_err(|_| "That does not look like an address.".to_string())?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("The address must start with http:// or https://.".into());
    }
    let host = url.host_str().ok_or("That address has no host name.")?;
    let host = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    Ok(match url.port() {
        Some(port) => format!("{}://{}:{}", url.scheme(), host, port),
        None => format!("{}://{}", url.scheme(), host),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Health {
    pub status: String,
    pub version: Option<String>,
}

/// Asks `/api/health`: a virtuallyView server answers `{"status":"ok","version":...}`.
pub async fn probe(origin: &str, timeout: Duration) -> Result<Health, String> {
    let client = reqwest::Client::builder()
        .timeout(timeout)
        .build()
        .map_err(|e| e.to_string())?;
    let res = client
        .get(format!("{origin}/api/health"))
        .send()
        .await
        .map_err(|_| format!("No answer from {origin}."))?;
    if !res.status().is_success() {
        return Err(format!(
            "{origin} answered, but not as a virtuallyView server (status {}).",
            res.status().as_u16()
        ));
    }
    let health: Health = res
        .json()
        .await
        .map_err(|_| format!("{origin} is not a virtuallyView server."))?;
    if health.status != "ok" {
        return Err(format!(
            "{origin} is starting up or unwell. Try again in a minute."
        ));
    }
    Ok(health)
}

#[cfg(test)]
mod tests {
    use super::normalize;

    #[test]
    fn addresses_become_origins() {
        assert_eq!(
            normalize("192.168.1.10:3000").unwrap(),
            "http://192.168.1.10:3000"
        );
        assert_eq!(
            normalize(" http://host:3000/movies ").unwrap(),
            "http://host:3000"
        );
        assert_eq!(
            normalize("https://vv.example").unwrap(),
            "https://vv.example"
        );
        assert_eq!(
            normalize("http://[fd7a::1]:3000/").unwrap(),
            "http://[fd7a::1]:3000"
        );
        assert!(normalize("").is_err());
        assert!(normalize("ftp://host").is_err());
    }
}
