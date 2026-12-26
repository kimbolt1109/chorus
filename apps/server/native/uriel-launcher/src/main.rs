//! Starts one program for Uriel's server and stands between the two, so that nothing the program
//! started is left behind when it dies.
//!
//! The launcher starts the program inside a Windows job object that kills everything in it when the
//! launcher ends. It passes on the standard handles, the arguments character by character, the
//! environment, the working folder and the exit code. When the launcher is killed or loses the
//! server, the whole tree goes.
//!
//! When the program ends by itself, what it left running goes too, unless it ended in order. Then
//! it stays, also after the server has ended, as it would without the launcher. In order means:
//!
//! - the server had asked the program to end. It says so on a fourth stream, with one byte, just
//!   before it closes the program's input, and takes it back with another byte before it kills.
//!   The exit code says nothing then: Claude Code ends with 1 when its last turn was interrupted.
//! - or the server has said nothing and the program ended with code 0.
//!
//! The job does not allow breaking away. Git Bash looks for that permission and, when it finds it,
//! starts every command outside the job.
//!
//! Command line: `<name> <program file> <the command line the program receives>`.
//! apps/server/src/infrastructure/process/jobLauncher.ts writes it.

#[cfg(windows)]
mod command_line;
#[cfg(windows)]
mod startup_table;
#[cfg(windows)]
mod win32;

#[cfg(windows)]
fn main() {
    std::process::exit(win32::run() as i32);
}

#[cfg(not(windows))]
fn main() {
    eprintln!("uriel-launcher only runs on Windows");
    std::process::exit(1);
}
