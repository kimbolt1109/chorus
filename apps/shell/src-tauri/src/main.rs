// No console window: the shell is a GUI app, and the server it starts runs with CREATE_NO_WINDOW.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    uriel_shell_lib::run();
}
