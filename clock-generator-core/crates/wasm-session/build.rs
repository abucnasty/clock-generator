// The WebAssembly build's link arguments (native builds are left alone):
// - the stack: 8 MiB, as a native main thread's (the add-on ticks on Node's main thread). wasm-ld's default is 1 MiB.
// - stripped: no custom section (the name section's function names, producers, target_features), as the release profile's
//   `strip = true` would give, here for this module only (the add-on's profile inherits the release profile).
fn main() {
    if std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("wasm32") {
        println!("cargo:rustc-link-arg-cdylib=-zstack-size=8388608");
        println!("cargo:rustc-link-arg-cdylib=--strip-all");
    }
    println!("cargo:rerun-if-changed=build.rs");
}
