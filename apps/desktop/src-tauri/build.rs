fn main() {
    // Every app command gets an `allow-<name>` permission, so a capability can grant exactly the ones a page needs
    // (the connected server's pages may only call `play`).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "state",
            "connect",
            "disconnect",
            "find_servers",
            "play",
        ]),
    ))
    .expect("failed to run the Tauri build script");
}
