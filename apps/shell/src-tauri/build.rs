use std::fs;

fn main() {
    // tauri.conf.json maps the staged `resources/` folder (scripts/package-shell.mjs fills it)
    // onto the app's resource folder, and tauri-build fails on a missing one. An empty folder
    // is skipped, so a fresh checkout still builds and tests.
    fs::create_dir_all("resources").expect("could not create the resources folder");
    tauri_build::build();
}
