fn main() {
    let mut windows = tauri_build::WindowsAttributes::new();
    // Windows (MSVC): the native dialogs need the Common Controls v6 manifest. tauri-build puts it
    // only into the app executable, so the test executables could not start
    // (STATUS_ENTRYPOINT_NOT_FOUND for TaskDialogIndirect). The linker embeds it into every
    // executable of this package instead, the app included.
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    if target_os == "windows" && target_env == "msvc" {
        windows = tauri_build::WindowsAttributes::new_without_app_manifest();
        let manifest = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("windows-app-manifest.xml");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    }
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows)).expect("failed to run tauri-build");
}
