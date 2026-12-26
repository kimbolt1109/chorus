//! The Win32 calls, declared by hand so that the launcher needs no crate.

use std::ffi::c_void;
use std::mem::{size_of, zeroed};
use std::ptr::{null, null_mut};

use crate::command_line::{split, Launch};

type Handle = *mut c_void;

/// Exit codes from here up to +0xFFFF say that the program could not be started; the low half is
/// the Windows error. jobLauncher.ts knows the same number.
const START_FAILED: u32 = 0xE55A_0000;
const ERROR_INVALID_PARAMETER: u32 = 87;

const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;
const STARTF_USESTDHANDLES: u32 = 0x100;
const INFINITE: u32 = u32::MAX;
const CTRL_C_EVENT: u32 = 0;
const CTRL_BREAK_EVENT: u32 = 1;

#[repr(C)]
struct BasicLimits {
    per_process_user_time: i64,
    per_job_user_time: i64,
    flags: u32,
    min_working_set: usize,
    max_working_set: usize,
    active_processes: u32,
    affinity: usize,
    priority_class: u32,
    scheduling_class: u32,
}

#[repr(C)]
struct ExtendedLimits {
    basic: BasicLimits,
    io_counters: [u64; 6],
    process_memory: usize,
    job_memory: usize,
    peak_process_memory: usize,
    peak_job_memory: usize,
}

#[repr(C)]
struct StartupInfo {
    size: u32,
    reserved: *mut u16,
    desktop: *mut u16,
    title: *mut u16,
    position_and_size: [u32; 6],
    fill_attribute: u32,
    flags: u32,
    show_window: u16,
    reserved2_size: u16,
    reserved2: *mut u8,
    stdin: Handle,
    stdout: Handle,
    stderr: Handle,
}

#[repr(C)]
struct ProcessInformation {
    process: Handle,
    thread: Handle,
    process_id: u32,
    thread_id: u32,
}

#[link(name = "kernel32")]
extern "system" {
    fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
    fn CloseHandle(handle: Handle) -> i32;
    fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> Handle;
    fn CreateProcessW(
        program: *const u16,
        command_line: *mut u16,
        process_attributes: *const c_void,
        thread_attributes: *const c_void,
        inherit_handles: i32,
        flags: u32,
        environment: *const c_void,
        folder: *const u16,
        startup: *const StartupInfo,
        started: *mut ProcessInformation,
    ) -> i32;
    fn GetCommandLineW() -> *const u16;
    fn GetCurrentProcess() -> Handle;
    fn GetExitCodeProcess(process: Handle, code: *mut u32) -> i32;
    fn GetLastError() -> u32;
    fn GetStartupInfoW(startup: *mut StartupInfo);
    fn SetConsoleCtrlHandler(
        handler: Option<unsafe extern "system" fn(u32) -> i32>,
        add: i32,
    ) -> i32;
    fn SetInformationJobObject(job: Handle, class: i32, info: *const c_void, size: u32) -> i32;
    fn WaitForSingleObject(handle: Handle, milliseconds: u32) -> u32;
}

/// Runs the program named on the command line to its end and returns the exit code to pass on.
pub fn run() -> u32 {
    let Some(launch) = split(own_command_line()) else {
        return START_FAILED | ERROR_INVALID_PARAMETER;
    };
    // The program shares the launcher's console. A Ctrl+C meant for it must not end the launcher,
    // because that would kill the program. A handler, unlike the ignore flag, is not inherited.
    // SAFETY: `ignore_ctrl_c` has the required signature and lives as long as the process.
    unsafe { SetConsoleCtrlHandler(Some(ignore_ctrl_c), 1) };
    let job = Job::around_this_process();
    let process = match start(launch) {
        Ok(process) => process,
        Err(error) => return START_FAILED | (error & 0xFFFF),
    };
    let code = wait_for_exit(process);
    if code == 0 {
        job.let_go();
    }
    code
}

fn own_command_line() -> &'static [u16] {
    // SAFETY: Windows returns a NUL-terminated string that stays valid until the process ends.
    unsafe {
        let start = GetCommandLineW();
        let mut length = 0;
        while *start.add(length) != 0 {
            length += 1;
        }
        std::slice::from_raw_parts(start, length)
    }
}

unsafe extern "system" fn ignore_ctrl_c(event: u32) -> i32 {
    i32::from(event == CTRL_C_EVENT || event == CTRL_BREAK_EVENT)
}

/// Starts the program with exactly the start-up information this process was given, which holds
/// the standard handles, and gives up this process's own copies of them, so that the other ends of
/// the pipes see what the program does with its side.
fn start(mut launch: Launch) -> Result<Handle, u32> {
    // SAFETY: both structures are plain data, for which all zeros is a valid value. The strings
    // end in NUL and outlive the call. The handles closed afterwards belong to this process and
    // nothing here uses them again.
    unsafe {
        let mut startup: StartupInfo = zeroed();
        startup.size = size_of::<StartupInfo>() as u32;
        GetStartupInfoW(&mut startup);
        startup.title = null_mut();
        let mut started: ProcessInformation = zeroed();
        let ok = CreateProcessW(
            launch.program.as_ptr(),
            launch.command_line.as_mut_ptr(),
            null(),
            null(),
            1,
            0,
            null(),
            null(),
            &startup,
            &mut started,
        );
        if ok == 0 {
            return Err(GetLastError());
        }
        CloseHandle(started.thread);
        if startup.flags & STARTF_USESTDHANDLES != 0 {
            CloseHandle(startup.stdin);
            CloseHandle(startup.stdout);
            CloseHandle(startup.stderr);
        }
        Ok(started.process)
    }
}

fn wait_for_exit(process: Handle) -> u32 {
    let mut code = 1;
    // SAFETY: the handle came from CreateProcessW and is still open; `code` outlives the call.
    unsafe {
        WaitForSingleObject(process, INFINITE);
        GetExitCodeProcess(process, &mut code);
    }
    code
}

/// A job object around this process and everything it starts. Its only handle is never closed by
/// hand: Windows closes it when this process ends, however it ends, and that kills the rest.
struct Job {
    handle: Handle,
}

impl Job {
    /// Where Windows refuses a job, the program still runs, just without this protection.
    fn around_this_process() -> Self {
        // SAFETY: null attributes and name are allowed, and the pseudo handle is always valid.
        unsafe {
            let job = Self {
                handle: CreateJobObjectW(null(), null()),
            };
            if !job.handle.is_null() && job.set_limits(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) {
                AssignProcessToJobObject(job.handle, GetCurrentProcess());
            }
            job
        }
    }

    /// Lets the processes that are still in the job outlive this one.
    fn let_go(&self) {
        if !self.handle.is_null() {
            self.set_limits(0);
        }
    }

    fn set_limits(&self, flags: u32) -> bool {
        // SAFETY: all zeros is a valid value of this plain structure; the pointer and the size
        // describe `limits`, which outlives the call.
        unsafe {
            let mut limits: ExtendedLimits = zeroed();
            limits.basic.flags = flags;
            SetInformationJobObject(
                self.handle,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                std::ptr::from_ref(&limits).cast(),
                size_of::<ExtendedLimits>() as u32,
            ) != 0
        }
    }
}
