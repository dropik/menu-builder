/// Linked "weakly": macOS then starts the app even where one of these, or something in it, does not exist yet.
const FRAMEWORKS: [&str; 16] = ["AppKit", "ApplicationServices", "Carbon", "CloudKit", "CoreData", "CoreFoundation", "CoreGraphics", "CoreImage", "CoreText", "CoreVideo",
    "JavaScriptCore", "Network", "QuartzCore", "Security", "UniformTypeIdentifiers", "WebKit"];

fn main() {
    // The past menus are not in the repository. Where they are missing, the app starts without any
    let history = std::fs::read_to_string("../resources/seed/history.json").unwrap_or("[]".into());
    std::fs::write(format!("{}/history.json", std::env::var("OUT_DIR").unwrap()), history).unwrap();
    println!("cargo:rerun-if-changed=../resources/seed");
    if std::env::var("CARGO_CFG_TARGET_OS").unwrap() == "macos" {
        for f in FRAMEWORKS { println!("cargo:rustc-link-arg-bins=-Wl,-weak_framework,{f}"); }
    }
    tauri_build::build()
}
