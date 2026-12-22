/// The VMX codec of Open Media Transport (native/vmx, MIT), compiled into the core. Only the AVX2
/// file is built with AVX2 enabled: the codec checks the processor before it uses that code.
fn vmx() {
    let arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    let env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    let dir = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("native").join("vmx");
    println!("cargo:rerun-if-changed={}", dir.display());
    let msvc = env == "msvc";
    let base = || {
        let mut b = cc::Build::new();
        b.cpp(true).include(&dir).opt_level(3).warnings(false).extra_warnings(false);
        if msvc {
            b.flag("/std:c++17").flag("/EHsc");
        } else {
            // __declspec(align(16)) in the codec needs clang's -fdeclspec.
            b.compiler("clang++");
            b.flag("-std=c++17").flag("-fdeclspec").flag("-fPIC").flag("-w");
        }
        b
    };
    match arch.as_str() {
        "x86_64" => {
            let mut main = base();
            if !msvc {
                // As upstream builds it: the SSE path also uses LZCNT (any x86-64 processor since 2013).
                main.flag("-msse4.2").flag("-mssse3").flag("-mlzcnt").flag("-mbmi");
            }
            main.file(dir.join("vmxcodec.cpp")).file(dir.join("vmxcodec_x86.cpp")).compile("vmx");
            let mut avx = base();
            if msvc {
                avx.flag("/arch:AVX2");
            } else {
                avx.flag("-mavx2").flag("-mbmi").flag("-mbmi2").flag("-mlzcnt");
            }
            avx.file(dir.join("vmxcodec_avx2.cpp")).compile("vmx_avx2");
        }
        "aarch64" => {
            base().file(dir.join("vmxcodec.cpp")).file(dir.join("vmxcodec_arm.cpp")).compile("vmx");
        }
        _ => {}
    }
}

/// Spout (Windows): SpoutDX and the shared SDK files (native/spout, BSD 2-Clause) with a C interface.
fn spout() {
    if std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default() != "windows" {
        return;
    }
    let msvc = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default() == "msvc";
    let dir = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("native").join("spout");
    println!("cargo:rerun-if-changed={}", dir.display());
    let mut b = cc::Build::new();
    b.cpp(true).include(&dir).warnings(false).extra_warnings(false).define("SPOUT_BUILD_STATIC", None).define("OEX_APP_MANIFEST", None);
    if msvc {
        b.flag("/std:c++17").flag("/EHsc").flag("/utf-8");
    } else {
        // GCC needs SSSE3 enabled for SpoutCopy's intrinsics (MSVC allows them as they are).
        b.flag("-std=c++17").flag("-mssse3");
    }
    for f in ["SpoutDX.cpp", "SpoutCopy.cpp", "SpoutDirectX.cpp", "SpoutFrameCount.cpp", "SpoutSenderNames.cpp", "SpoutSharedMemory.cpp", "SpoutUtils.cpp", "oex_spout.cpp"] {
        b.file(dir.join(f));
    }
    b.compile("oexspout");
    for lib in ["d3d11", "dxgi", "shell32", "advapi32", "version", "comctl32", "winmm", "user32", "gdi32", "ole32"] {
        println!("cargo:rustc-link-lib={lib}");
    }
}

/// Syphon (macOS): the core of the Syphon framework (native/syphon, BSD licence) with a C interface.
fn syphon() {
    if std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default() != "macos" {
        return;
    }
    let root = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("native").join("syphon");
    let dir = root.join("Syphon");
    println!("cargo:rerun-if-changed={}", root.display());
    let mut b = cc::Build::new();
    b.include(&root).include(&dir).warnings(false).extra_warnings(false).flag("-include").flag(dir.join("Syphon_Prefix.h").to_str().unwrap());
    // The Objective-C files use automatic reference counting, like the framework's own build.
    let mut objc = b.clone();
    objc.flag("-fobjc-arc");
    for f in [
        "SyphonServerBase.m",
        "SyphonClientBase.m",
        "SyphonServerDirectory.m",
        "SyphonServerConnectionManager.m",
        "SyphonClientConnectionManager.m",
        "SyphonMessaging.m",
        "SyphonMessageQueue.m",
        "SyphonMessageSender.m",
        "SyphonMessageReceiver.m",
        "SyphonCFMessageSender.m",
        "SyphonCFMessageReceiver.m",
        "SyphonPrivate.m",
    ] {
        objc.file(dir.join(f));
    }
    objc.file(root.join("oex_syphon.m"));
    objc.file(dir.join("SyphonDispatch.c"));
    objc.compile("oexsyphon");
    for fw in ["Foundation", "AppKit", "IOSurface", "CoreFoundation"] {
        println!("cargo:rustc-link-lib=framework={fw}");
    }
}

/// Ableton Link (native/link, GPL-2.0-or-later; asio, Boost Software License) through Link's own C
/// extension, abl_link. Link and asio are header-only: one C++ file to compile.
fn link() {
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let msvc = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default() == "msvc";
    let root = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("native").join("link");
    println!("cargo:rerun-if-changed={}", root.display());
    let mut b = cc::Build::new();
    b.cpp(true).include(root.join("include")).include(root.join("asio")).include(root.join("abl_link")).warnings(false).extra_warnings(false);
    match os.as_str() {
        "windows" => {
            b.define("LINK_PLATFORM_WINDOWS", "1").define("_WIN32_WINNT", "0x0601").define("NOMINMAX", None).define("WIN32_LEAN_AND_MEAN", None);
        }
        "macos" => {
            b.define("LINK_PLATFORM_UNIX", "1").define("LINK_PLATFORM_MACOSX", "1");
        }
        _ => {
            b.define("LINK_PLATFORM_UNIX", "1").define("LINK_PLATFORM_LINUX", "1");
        }
    }
    if msvc {
        b.flag("/std:c++17").flag("/EHsc").flag("/bigobj");
    } else {
        b.flag("-std=c++17").flag("-w");
    }
    b.file(root.join("abl_link").join("abl_link.cpp")).compile("abllink");
    match os.as_str() {
        "windows" => {
            for lib in ["ws2_32", "iphlpapi", "winmm", "mswsock"] {
                println!("cargo:rustc-link-lib={lib}");
            }
        }
        "linux" => println!("cargo:rustc-link-lib=atomic"),
        _ => {}
    }
}

fn main() {
    vmx();
    spout();
    syphon();
    link();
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
