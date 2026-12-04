fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["bridge_ready"])),
    )
    .expect("build Tauri app manifest");
}
