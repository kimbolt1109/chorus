//! The Win32 calls, declared by hand so that the launcher needs no crate.

use std::ffi::c_void;
use std::mem::{size_of, zeroed};
use std::ptr::{null, null_mut};

use crate::command_line::{split, Launch};
use crate::startup_table;

type Handle = *mut c_void;

/// Exit codes from here up to +0xFFFF say that the program could not be started; the low half is
/// the Windows error. jobLauncher.ts knows the same number.
const START_FAILED: u32 = 0xE55A_0000;
const ERROR_INVALID_PARAMETER: u32 = 87;

/// What the server says about the processes the program leaves behind. jobLauncher.ts sends these.
const LEAVE_THEM: u8 = b'L';
const CLEAR_THEM: u8 = b'C';

const EXTENDED_STARTUPINFO_PRESENT: u32 = 0x0008_0000;
const HANDLE_FLAG_INHERIT: u32 = 1;
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;
const PROC_THREAD_ATTRIBUTE_JOB_LIST: usize = 0x0002_000D;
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
struct StartupInfoEx {
    basic: StartupInfo,
    attributes: *mut c_void,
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
    fn DeleteProcThreadAttributeList(list: *mut c_void);
    fn GetCommandLineW() -> *const u16;
    fn GetExitCodeProcess(process: Handle, code: *mut u32) -> i32;
    fn GetLastError() -> u32;
    fn GetStartupInfoW(startup: *mut StartupInfo);
    fn InitializeProcThreadAttributeList(
        list: *mut c_void,
        count: u32,
        flags: u32,
        size: *mut usize,
    ) -> i32;
    fn PeekNamedPipe(
        pipe: Handle,
        buffer: *mut c_void,
        size: u32,
        read: *mut u32,
        available: *mut u32,
        left: *mut u32,
    ) -> i32;
    fn ReadFile(
        file: Handle,
        buffer: *mut u8,
        size: u32,
        read: *mut u32,
        overlapped: *mut c_void,
    ) -> i32;
    fn SetConsoleCtrlHandler(
        handler: Option<unsafe extern "system" fn(u32) -> i32>,
        add: i32,
    ) -> i32;
    fn SetHandleInformation(handle: Handle, mask: u32, flags: u32) -> i32;
    fn SetInformationJobObject(job: Handle, class: i32, info: *const c_void, size: u32) -> i32;
    fn UpdateProcThreadAttribute(
        list: *mut c_void,
        flags: u32,
        attribute: usize,
        value: *const c_void,
        size: usize,
        previous: *mut c_void,
        returned: *mut usize,
    ) -> i32;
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
    let job = Job::new();
    let program = match start(launch, &job) {
        Ok(program) => program,
        Err(error) => return START_FAILED | (error & 0xFFFF),
    };
    let code = wait_for_exit(program.process);
    let leave = match program.server.and_then(last_order) {
        Some(LEAVE_THEM) => true,
        Some(CLEAR_THEM) => false,
        _ => code == 0,
    };
    if leave {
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

struct Program {
    process: Handle,
    /// The server's stream to this process, when it gave one.
    server: Option<Handle>,
}

/// Starts the program inside `job` with the start-up information this process was given, which
/// holds the standard handles, and gives up this process's own copies of them, so that the other
/// ends of the pipes see what the program does with its side. The server's stream to this process
/// is taken out, so that the program and its children never hold it.
fn start(mut launch: Launch, job: &Job) -> Result<Program, u32> {
    // SAFETY: the structures are plain data, for which all zeros is a valid value. The strings end
    // in NUL. They, the table and the attribute list outlive the calls that read them. The handles
    // closed afterwards belong to this process and nothing here uses them again.
    unsafe {
        let mut startup: StartupInfoEx = zeroed();
        GetStartupInfoW(&mut startup.basic);
        startup.basic.title = null_mut();
        let mut streams = extra_streams(&startup.basic).and_then(startup_table::split);
        if let Some(streams) = &mut streams {
            startup.basic.reserved2 = streams.for_program.as_mut_ptr();
            startup.basic.reserved2_size = streams.for_program.len() as u16;
            SetHandleInformation(streams.control as Handle, HANDLE_FLAG_INHERIT, 0);
        }

        let mut started: ProcessInformation = zeroed();
        let mut ok = false;
        if let Some(mut attributes) = job.start_attributes() {
            startup.attributes = attributes.as_mut_ptr().cast();
            startup.basic.size = size_of::<StartupInfoEx>() as u32;
            let flags = EXTENDED_STARTUPINFO_PRESENT;
            ok = create_process(&mut launch, flags, &startup, &mut started);
            DeleteProcThreadAttributeList(startup.attributes);
        }
        if !ok {
            // Where Windows refuses the job, the program still runs, just without its protection.
            startup.basic.size = size_of::<StartupInfo>() as u32;
            ok = create_process(&mut launch, 0, &startup, &mut started);
        }
        if !ok {
            return Err(GetLastError());
        }
        CloseHandle(started.thread);
        if startup.basic.flags & STARTF_USESTDHANDLES != 0 {
            CloseHandle(startup.basic.stdin);
            CloseHandle(startup.basic.stdout);
            CloseHandle(startup.basic.stderr);
        }
        Ok(Program {
            process: started.process,
            server: streams.map(|streams| streams.control as Handle),
        })
    }
}

/// SAFETY: `startup` comes from GetStartupInfoW, whose table stays valid until the process ends.
unsafe fn extra_streams(startup: &StartupInfo) -> Option<&'static [u8]> {
    if startup.reserved2.is_null() {
        return None;
    }
    let size = usize::from(startup.reserved2_size);
    Some(std::slice::from_raw_parts(startup.reserved2, size))
}

/// SAFETY: with EXTENDED_STARTUPINFO_PRESENT the attribute list in `startup` must be valid.
unsafe fn create_process(
    launch: &mut Launch,
    flags: u32,
    startup: &StartupInfoEx,
    started: &mut ProcessInformation,
) -> bool {
    CreateProcessW(
        launch.program.as_ptr(),
        launch.command_line.as_mut_ptr(),
        null(),
        null(),
        1,
        flags,
        null(),
        null(),
        std::ptr::from_ref(startup).cast(),
        started,
    ) != 0
}

/// The server's latest word: it takes the first one back when it has to kill the program.
fn last_order(server: Handle) -> Option<u8> {
    let mut last = None;
    let mut orders = [0_u8; 16];
    // SAFETY: only this process reads the pipe, so what Peek has seen can be read without waiting.
    // The buffer and its size belong together, and all pointers outlive the calls.
    unsafe {
        loop {
            let (mut available, mut read) = (0, 0);
            if PeekNamedPipe(
                server,
                null_mut(),
                0,
                null_mut(),
                &mut available,
                null_mut(),
            ) == 0
                || available == 0
            {
                return last;
            }
            let size = orders.len() as u32;
            if ReadFile(server, orders.as_mut_ptr(), size, &mut read, null_mut()) == 0 || read == 0
            {
                return last;
            }
            last = Some(orders[read as usize - 1]);
        }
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

/// The job object the program and everything it starts run in. Its only handle is never closed by
/// hand: Windows closes it when this process ends, however it ends, and that kills the rest.
///
/// This process stays outside. Node keeps its children in a job that also kills on close, and lets
/// their children leave it. A process in both jobs could not be let go of.
struct Job {
    handle: Handle,
}

impl Job {
    fn new() -> Self {
        // SAFETY: null attributes and name are allowed, and give a handle nobody inherits.
        let handle = unsafe { CreateJobObjectW(null(), null()) };
        let job = Self { handle };
        if !handle.is_null() && !job.set_limits(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) {
            return Self { handle: null_mut() };
        }
        job
    }

    /// The attribute list that puts a new process into the job before it runs. It points to this
    /// job, which has to outlive it. None where Windows refuses.
    fn start_attributes(&self) -> Option<Vec<usize>> {
        if self.handle.is_null() {
            return None;
        }
        // SAFETY: the first call only asks for the size, and the buffer has at least that size and
        // the alignment of a pointer. The value is one job handle, as its size says.
        unsafe {
            let mut size = 0;
            InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size);
            let mut buffer = vec![0_usize; size.div_ceil(size_of::<usize>())];
            let list = buffer.as_mut_ptr().cast();
            if InitializeProcThreadAttributeList(list, 1, 0, &mut size) == 0 {
                return None;
            }
            let ok = UpdateProcThreadAttribute(
                list,
                0,
                PROC_THREAD_ATTRIBUTE_JOB_LIST,
                std::ptr::from_ref(&self.handle).cast(),
                size_of::<Handle>(),
                null_mut(),
                null_mut(),
            );
            (ok != 0).then_some(buffer)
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
