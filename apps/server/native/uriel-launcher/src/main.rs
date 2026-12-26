//! Starts one program for Uriel's server and stands between the two, so that nothing the program
//! started is left behind when it dies.
//!
//! The launcher puts itself into a Windows job object that kills everything in it when the
//! launcher ends, and then starts the program. It passes on the standard handles, the arguments
//! character by character, the environment, the working folder and the exit code. A program that
//! ends with code 0 has ended in order, and what it left running on purpose stays, as it would
//! without the launcher. Any other end, and the launcher being killed or losing the server, clears
//! the whole tree.
//!
//! The job does not allow breaking away. Git Bash looks for that permission and, when it finds it,
//! starts every command outside the job.
//!
//! Command line: `<name> <program file> <the command line the program receives>`.
//! apps/server/src/infrastructure/process/jobLauncher.ts writes it.

#[cfg(windows)]
mod command_line;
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
