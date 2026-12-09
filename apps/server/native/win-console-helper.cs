using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

/// <summary>
/// Native Windows console bridge for orca-messages.
///
///   list                    - JSON list of visible non-Orca terminal consoles
///                             with real CWD, active agent, screen preview, and
///                             focus state.
///   send <pid> <utf8-file>  - types UTF-8 text into the console attached to
///                             <pid>, waits for TUI paste-burst flush, then
///                             submits a genuine VK_RETURN Enter key event.
///   focus <pid>             - brings the terminal window owning <pid> to front.
///   current-shell <pid>     - resolves the root interactive shell/agent PID for
///                             the console attached to <pid>.
///
/// Built as /target:winexe (/platform:x64 on 64-bit Windows) so it never owns
/// a console that would swallow injected input and can inspect 64-bit PEBs.
/// </summary>
public static class WinConsoleHelper
{
    private const uint TH32CS_SNAPPROCESS = 0x00000002;
    private const uint PROCESS_QUERY_INFORMATION = 0x0400;
    private const uint PROCESS_VM_READ = 0x0010;
    private const uint GENERIC_READ = 0x80000000;
    private const uint GENERIC_READ_WRITE = 0xC0000000;
    private const uint FILE_SHARE_READ_WRITE = 0x00000003;
    private const uint OPEN_EXISTING = 3;

    private const ushort KEY_EVENT = 1;
    private const ushort VK_BACK = 0x08;
    private const ushort VK_TAB = 0x09;
    private const ushort VK_RETURN = 0x0D;
    private const ushort VK_ESCAPE = 0x1B;
    private const ushort VK_END = 0x23;
    private const uint SHIFT_PRESSED = 0x0010;

    private const uint ENABLE_LINE_INPUT = 0x0002;
    private const uint ENABLE_VIRTUAL_TERMINAL_INPUT = 0x0200;

    private const uint GA_ROOT = 2;
    private const uint GA_ROOTOWNER = 3;
    private const uint GW_OWNER = 4;
    private const int SW_RESTORE = 9;

    private static readonly HashSet<string> ShellNames = new HashSet<string>(
        new[]
        {
            "cmd.exe",
            "powershell.exe",
            "pwsh.exe",
            "bash.exe",
            "wsl.exe",
            "sh.exe",
            "zsh.exe",
            "fish.exe",
            "nu.exe",
            "ubuntu.exe",
            "debian.exe",
            "kali.exe",
            "git-bash.exe",
        },
        StringComparer.OrdinalIgnoreCase
    );

    private static readonly Dictionary<string, string> DirectAgentNames = new Dictionary<string, string>(
        StringComparer.OrdinalIgnoreCase
    )
    {
        { "agy.exe", "agy" },
        { "codex.exe", "codex" },
        { "claude.exe", "claude" },
        { "gemini.exe", "gemini" },
        { "opencode.exe", "opencode" },
        { "aider.exe", "aider" },
        { "copilot.exe", "copilot" },
        { "amp.exe", "amp" },
        { "goose.exe", "goose" },
    };

    private static readonly string[] IgnoredCommandSubstrings = new[]
    {
        "chrome-native-host",
        "codegraph",
        "mcp-server",
        "chrome-devtools-mcp",
        "serve --mcp",
        "serve --service",
        "pyright-langserver",
        "app-server",
        "exec-server",
        "pid-update-loop",
        "codex-computer-use",
        "telemetry\\watchdog",
        "telemetry/watchdog",
        "bin\\orca-timer.js",
        "bin/orca-timer.js",
        "orca-messages\\dist\\",
        "orca-messages/dist/",
        "orca messages\\dist\\",
        "orca messages/dist/",
    };

    private static readonly Dictionary<string, string> KnownHostProcesses = new Dictionary<string, string>(
        StringComparer.OrdinalIgnoreCase
    )
    {
        { "WindowsTerminal.exe", "Windows Terminal" },
        { "Code.exe", "VS Code" },
        { "Code - Insiders.exe", "VS Code Insiders" },
        { "Cursor.exe", "Cursor" },
        { "Windsurf.exe", "Windsurf" },
        { "Antigravity.exe", "Antigravity" },
        { "wezterm-gui.exe", "WezTerm" },
        { "alacritty.exe", "Alacritty" },
        { "ConEmu64.exe", "ConEmu" },
        { "ConEmu.exe", "ConEmu" },
        { "Hyper.exe", "Hyper" },
    };

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct PROCESSENTRY32W
    {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;

        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_BASIC_INFORMATION
    {
        public IntPtr Reserved1;
        public IntPtr PebBaseAddress;
        public IntPtr Reserved2_0;
        public IntPtr Reserved2_1;
        public IntPtr UniqueProcessId;
        public IntPtr Reserved3;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEY_EVENT_RECORD
    {
        public int bKeyDown;
        public ushort wRepeatCount;
        public ushort wVirtualKeyCode;
        public ushort wVirtualScanCode;
        public ushort UnicodeChar;
        public uint dwControlKeyState;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT_RECORD
    {
        public ushort EventType;
        public KEY_EVENT_RECORD KeyEvent;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct COORD
    {
        public short X;
        public short Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SMALL_RECT
    {
        public short Left;
        public short Top;
        public short Right;
        public short Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct CONSOLE_SCREEN_BUFFER_INFO
    {
        public COORD dwSize;
        public COORD dwCursorPosition;
        public ushort wAttributes;
        public SMALL_RECT srWindow;
        public COORD dwMaximumWindowSize;
    }

    private sealed class ProcessInfo
    {
        public uint Pid;
        public uint ParentPid;
        public string Name = "";
        public bool PebLoaded;
        public string Cwd = "";
        public string CommandLine = "";
    }

    private sealed class ConsoleInfo
    {
        public uint Pid;
        public long Hwnd;
        public string Title = "";
        public string Shell = "";
        public string Host = "";
        public string Agent = "";
        public string Cwd = "";
        public string CommandLine = "";
        public string Preview = "";
        public uint InputMode;
        public bool IsFocused;
        public List<uint> Pids = new List<uint>();
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool Process32FirstW(IntPtr snapshot, ref PROCESSENTRY32W entry);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool Process32NextW(IntPtr snapshot, ref PROCESSENTRY32W entry);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool ReadProcessMemory(
        IntPtr process,
        IntPtr baseAddress,
        byte[] buffer,
        int size,
        out IntPtr bytesRead
    );

    [DllImport("ntdll.dll")]
    private static extern int NtQueryInformationProcess(
        IntPtr process,
        int infoClass,
        ref PROCESS_BASIC_INFORMATION info,
        int length,
        out int returnLength
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool FreeConsole();

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AttachConsole(uint processId);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern uint GetConsoleTitleW(StringBuilder buffer, uint size);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetConsoleWindow();

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint GetConsoleProcessList(uint[] processList, uint count);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetConsoleMode(IntPtr consoleHandle, out uint mode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetConsoleScreenBufferInfo(
        IntPtr consoleOutput,
        out CONSOLE_SCREEN_BUFFER_INFO info
    );

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool ReadConsoleOutputCharacterW(
        IntPtr consoleOutput,
        [Out] char[] characterBuffer,
        uint length,
        COORD readCoord,
        out uint numberOfCharsRead
    );

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr window);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr window);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr window, int cmdShow);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr window);

    [DllImport("user32.dll")]
    private static extern bool BringWindowToTop(IntPtr window);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    private static extern IntPtr GetWindow(IntPtr window, uint cmd);

    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr window, uint flags);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern int GetClassNameW(IntPtr window, StringBuilder buffer, int size);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextW(IntPtr window, StringBuilder buffer, int size);

    [DllImport("user32.dll")]
    private static extern uint MapVirtualKeyW(uint code, uint mapType);

    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateFileW(
        string name,
        uint access,
        uint share,
        IntPtr security,
        uint disposition,
        uint flags,
        IntPtr template
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool WriteConsoleInputW(
        IntPtr consoleInput,
        INPUT_RECORD[] buffer,
        uint length,
        out uint written
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetNumberOfConsoleInputEvents(
        IntPtr consoleInput,
        out uint numberOfEvents
    );

    public static int Main(string[] args)
    {
        try
        {
            if (args.Length == 0)
            {
                return Usage();
            }

            if (string.Equals(args[0], "list", StringComparison.OrdinalIgnoreCase))
            {
                WriteListJson();
                return 0;
            }

            if (string.Equals(args[0], "send", StringComparison.OrdinalIgnoreCase))
            {
                if (args.Length < 3)
                {
                    return Usage();
                }

                uint pid;
                if (!uint.TryParse(args[1], out pid) || pid == 0)
                {
                    Console.Error.WriteLine("invalid pid");
                    return 2;
                }

                string text = File.ReadAllText(args[2], Encoding.UTF8);
                return Send(pid, text);
            }

            if (string.Equals(args[0], "focus", StringComparison.OrdinalIgnoreCase))
            {
                if (args.Length < 2)
                {
                    return Usage();
                }

                uint pid;
                if (!uint.TryParse(args[1], out pid) || pid == 0)
                {
                    Console.Error.WriteLine("invalid pid");
                    return 2;
                }

                return Focus(pid);
            }

            if (string.Equals(args[0], "current-shell", StringComparison.OrdinalIgnoreCase))
            {
                if (args.Length < 2)
                {
                    return Usage();
                }

                uint pid;
                if (!uint.TryParse(args[1], out pid) || pid == 0)
                {
                    Console.Error.WriteLine("invalid pid");
                    return 2;
                }

                return CurrentShell(pid);
            }

            return Usage();
        }
        catch (Exception err)
        {
            Console.Error.WriteLine(err.Message);
            return 1;
        }
    }

    private static int Usage()
    {
        Console.Error.WriteLine(
            "usage: win-console-helper list | send <pid> <utf8-file> | focus <pid> | current-shell <pid>"
        );
        return 2;
    }

    private static void WriteStdout(string content)
    {
        using (Stream stdout = Console.OpenStandardOutput())
        using (StreamWriter writer = new StreamWriter(stdout, new UTF8Encoding(false)))
        {
            writer.Write(content);
            writer.Flush();
        }
    }

    private static void WriteListJson()
    {
        Dictionary<uint, ProcessInfo> processes = Snapshot();
        List<ConsoleInfo> consoles = new List<ConsoleInfo>();
        HashSet<long> seenHwnds = new HashSet<long>();
        HashSet<uint> seenTargets = new HashSet<uint>();
        IntPtr foreground = GetForegroundWindow();

        foreach (ProcessInfo process in processes.Values)
        {
            if (!IsInteractiveCandidate(process.Name) || IsOrcaOwned(process.Pid, processes))
            {
                continue;
            }

            ConsoleInfo info = InspectConsole(process.Pid, processes, foreground);
            if (info == null)
            {
                continue;
            }

            if (!seenHwnds.Add(info.Hwnd) || !seenTargets.Add(info.Pid))
            {
                continue;
            }

            consoles.Add(info);
        }

        consoles.Sort((left, right) => left.Pid.CompareTo(right.Pid));

        StringBuilder json = new StringBuilder();
        json.Append("{\"terminals\":[");
        for (int index = 0; index < consoles.Count; index += 1)
        {
            if (index > 0)
            {
                json.Append(',');
            }

            ConsoleInfo info = consoles[index];
            json.Append('{');
            json.Append("\"pid\":").Append(info.Pid).Append(',');
            json.Append("\"hwnd\":").Append(info.Hwnd).Append(',');
            json.Append("\"title\":\"").Append(JsonEscape(info.Title)).Append("\",");
            json.Append("\"shell\":\"").Append(JsonEscape(info.Shell)).Append("\",");
            json.Append("\"host\":\"").Append(JsonEscape(info.Host)).Append("\",");
            json.Append("\"agent\":\"").Append(JsonEscape(info.Agent)).Append("\",");
            json.Append("\"cwd\":\"").Append(JsonEscape(info.Cwd)).Append("\",");
            json.Append("\"commandLine\":\"").Append(JsonEscape(info.CommandLine)).Append("\",");
            json.Append("\"preview\":\"").Append(JsonEscape(info.Preview)).Append("\",");
            json.Append("\"inputMode\":").Append(info.InputMode).Append(',');
            json.Append("\"isFocused\":").Append(info.IsFocused ? "true" : "false").Append(',');
            json.Append("\"pids\":[");
            for (int pi = 0; pi < info.Pids.Count; pi += 1)
            {
                if (pi > 0)
                {
                    json.Append(',');
                }
                json.Append(info.Pids[pi]);
            }
            json.Append("]}");
        }
        json.Append("]}");

        WriteStdout(json.ToString());
    }

    private static int CurrentShell(uint startPid)
    {
        Dictionary<uint, ProcessInfo> processes = Snapshot();
        uint resolved = 0;

        FreeConsole();
        if (AttachConsole(startPid))
        {
            try
            {
                List<uint> pids = ReadAttachedPids();
                if (!AnyOrcaOwned(pids, processes))
                {
                    resolved = ChooseTarget(pids, processes);
                }
            }
            finally
            {
                FreeConsole();
            }
        }

        if (resolved == 0)
        {
            // Fallback: walk parent chain skipping transient cmd /c shims.
            uint current = startPid;
            HashSet<uint> visited = new HashSet<uint>();
            int guard = 0;
            while (current != 0 && visited.Add(current) && guard < 32)
            {
                ProcessInfo info;
                if (!processes.TryGetValue(current, out info))
                {
                    break;
                }
                if (
                    current != startPid
                    && IsInteractiveCandidate(info.Name)
                    && !IsOrcaOwned(current, processes)
                    && !IsNonInteractiveShim(info)
                )
                {
                    resolved = current;
                    break;
                }
                current = info.ParentPid;
                guard += 1;
            }
        }

        WriteStdout("{\"pid\":" + resolved + "}");
        return 0;
    }

    private static ConsoleInfo InspectConsole(
        uint pid,
        Dictionary<uint, ProcessInfo> processes,
        IntPtr foreground
    )
    {
        FreeConsole();
        if (!AttachConsole(pid))
        {
            return null;
        }

        try
        {
            IntPtr window = GetConsoleWindow();
            uint hostPid = 0;
            string ancestorHost = ResolvePseudoConsoleHost(pid, processes, out hostPid);
            if (!IsConsoleWindowVisible(window, hostPid))
            {
                return null;
            }

            List<uint> pids = ReadAttachedPids();
            if (pids.Count == 0 || AnyOrcaOwned(pids, processes))
            {
                return null;
            }

            uint target = ChooseTarget(pids, processes);
            if (target == 0)
            {
                return null;
            }

            ProcessInfo targetInfo = processes[target];
            EnsurePeb(targetInfo);

            uint agentPid;
            string agent = DetectAgent(pids, processes, out agentPid);

            // Skip non-interactive helper/MCP/native-host subshells unless they host a real agent.
            if (string.IsNullOrEmpty(agent) && IsHelperOrNonInteractiveConsole(targetInfo, pids, processes))
            {
                return null;
            }

            StringBuilder title = new StringBuilder(512);
            if (GetConsoleTitleW(title, (uint)title.Capacity) == 0 || title.Length == 0)
            {
                title.Append(targetInfo.Name);
            }

            StringBuilder className = new StringBuilder(256);
            GetClassNameW(window, className, className.Capacity);

            string host = className.ToString();
            if (host == "PseudoConsoleWindow")
            {
                host = !string.IsNullOrEmpty(ancestorHost) ? ancestorHost : "Windows Terminal";
            }
            else if (host == "ConsoleWindowClass")
            {
                host = "Console";
            }
            else if (host.Length == 0)
            {
                host = !string.IsNullOrEmpty(ancestorHost) ? ancestorHost : "Terminal";
            }

            string cwd = "";
            string cmdLine = targetInfo.CommandLine;
            if (agentPid != 0 && processes.ContainsKey(agentPid))
            {
                ProcessInfo agentInfo = processes[agentPid];
                EnsurePeb(agentInfo);
                if (!string.IsNullOrEmpty(agentInfo.Cwd))
                {
                    cwd = agentInfo.Cwd;
                }
                if (!string.IsNullOrEmpty(agentInfo.CommandLine))
                {
                    cmdLine = agentInfo.CommandLine;
                }
            }
            if (string.IsNullOrEmpty(cwd))
            {
                cwd = targetInfo.Cwd;
            }
            cwd = NormalizeCwd(cwd);

            uint inputMode = ReadConsoleInputMode();
            string preview = ReadScreenPreview();

            bool isFocused = false;
            if (foreground != IntPtr.Zero)
            {
                if (foreground == window)
                {
                    isFocused = true;
                }
                else
                {
                    IntPtr owner = GetWindow(window, GW_OWNER);
                    IntPtr rootOwner = GetAncestor(window, GA_ROOTOWNER);
                    bool ownedByForeground =
                        (owner != IntPtr.Zero && owner == foreground)
                        || (rootOwner != IntPtr.Zero && rootOwner == foreground);

                    if (ownedByForeground)
                    {
                        // Windows Terminal shares one top-level HWND across all tabs; match the
                        // foreground window title against this tab's console title so only the
                        // active tab is marked focused.
                        if (className.ToString() == "PseudoConsoleWindow")
                        {
                            string fgTitle = ReadWindowText(foreground);
                            string tabTitle = title.ToString().Trim();
                            if (
                                fgTitle.Length > 0
                                && tabTitle.Length > 0
                                && (
                                    string.Equals(fgTitle, tabTitle, StringComparison.OrdinalIgnoreCase)
                                    || (
                                        tabTitle.Length >= 3
                                        && fgTitle.EndsWith(tabTitle, StringComparison.OrdinalIgnoreCase)
                                    )
                                    || (
                                        fgTitle.Length >= 3
                                        && tabTitle.EndsWith(fgTitle, StringComparison.OrdinalIgnoreCase)
                                    )
                                )
                            )
                            {
                                isFocused = true;
                            }
                        }
                        else
                        {
                            isFocused = true;
                        }
                    }
                }
            }

            return new ConsoleInfo
            {
                Pid = target,
                Hwnd = window.ToInt64(),
                Title = title.ToString(),
                Shell = targetInfo.Name,
                Host = host,
                Agent = agent,
                Cwd = cwd,
                CommandLine = cmdLine,
                Preview = preview,
                InputMode = inputMode,
                IsFocused = isFocused,
                Pids = pids,
            };
        }
        finally
        {
            FreeConsole();
        }
    }

    private static List<uint> ReadAttachedPids()
    {
        uint[] processList = new uint[256];
        uint count = GetConsoleProcessList(processList, (uint)processList.Length);
        uint selfPid = (uint)Process.GetCurrentProcess().Id;
        List<uint> pids = new List<uint>();
        for (int index = 0; index < count && index < processList.Length; index += 1)
        {
            uint attached = processList[index];
            if (attached != selfPid && attached != 0)
            {
                pids.Add(attached);
            }
        }
        return pids;
    }

    private static uint ReadConsoleInputMode()
    {
        IntPtr conin = CreateFileW(
            "CONIN$",
            GENERIC_READ,
            FILE_SHARE_READ_WRITE,
            IntPtr.Zero,
            OPEN_EXISTING,
            0,
            IntPtr.Zero
        );
        if (conin == IntPtr.Zero || conin == new IntPtr(-1))
        {
            return 0;
        }
        try
        {
            uint mode;
            return GetConsoleMode(conin, out mode) ? mode : 0;
        }
        finally
        {
            CloseHandle(conin);
        }
    }

    private static string ReadScreenPreview()
    {
        IntPtr conout = CreateFileW(
            "CONOUT$",
            GENERIC_READ,
            FILE_SHARE_READ_WRITE,
            IntPtr.Zero,
            OPEN_EXISTING,
            0,
            IntPtr.Zero
        );
        if (conout == IntPtr.Zero || conout == new IntPtr(-1))
        {
            return "";
        }

        try
        {
            CONSOLE_SCREEN_BUFFER_INFO csbi;
            if (!GetConsoleScreenBufferInfo(conout, out csbi))
            {
                return "";
            }

            int width = csbi.srWindow.Right - csbi.srWindow.Left + 1;
            if (width <= 0 || width > 512)
            {
                width = Math.Min(Math.Max((int)csbi.dwSize.X, 1), 256);
            }

            short top = csbi.srWindow.Top;
            short bottom = csbi.srWindow.Bottom;
            if (bottom < top)
            {
                return "";
            }

            short minRow = (short)Math.Max((int)top, (int)bottom - 14);
            List<string> lines = new List<string>();
            char[] rowBuf = new char[width];

            for (short row = bottom; row >= minRow && lines.Count < 2; row -= 1)
            {
                COORD coord = new COORD { X = csbi.srWindow.Left, Y = row };
                uint charsRead;
                if (!ReadConsoleOutputCharacterW(conout, rowBuf, (uint)width, coord, out charsRead))
                {
                    continue;
                }

                string line = CleanPreviewLine(new string(rowBuf, 0, (int)charsRead));
                if (line.Length >= 3)
                {
                    lines.Add(line);
                }
            }

            if (lines.Count == 0)
            {
                return "";
            }

            lines.Reverse();
            string joined = string.Join(" | ", lines.ToArray());
            if (joined.Length > 140)
            {
                joined = joined.Substring(0, 137) + "...";
            }
            return joined;
        }
        catch
        {
            return "";
        }
        finally
        {
            CloseHandle(conout);
        }
    }

    private static string CleanPreviewLine(string raw)
    {
        if (string.IsNullOrEmpty(raw))
        {
            return "";
        }

        StringBuilder sb = new StringBuilder(raw.Length);
        bool lastWasSpace = false;
        int meaningfulChars = 0;

        foreach (char ch in raw)
        {
            if (ch < 0x20 || ch == 0x7F)
            {
                continue;
            }
            // Skip box-drawing and block-element borders (U+2500..U+259F).
            if (ch >= 0x2500 && ch <= 0x259F)
            {
                if (!lastWasSpace && sb.Length > 0)
                {
                    sb.Append(' ');
                    lastWasSpace = true;
                }
                continue;
            }
            if (char.IsWhiteSpace(ch))
            {
                if (!lastWasSpace && sb.Length > 0)
                {
                    sb.Append(' ');
                    lastWasSpace = true;
                }
                continue;
            }

            sb.Append(ch);
            lastWasSpace = false;
            if (char.IsLetterOrDigit(ch))
            {
                meaningfulChars += 1;
            }
        }

        if (meaningfulChars < 2)
        {
            return "";
        }

        string cleaned = sb.ToString().Trim();
        if (cleaned.Length > 90)
        {
            cleaned = cleaned.Substring(0, 87) + "...";
        }
        return cleaned;
    }

    /// <summary>
    /// Detects the active interactive AI agent running inside a console,
    /// ignoring background daemon/MCP/server processes.
    /// </summary>
    private static string DetectAgent(
        List<uint> pids,
        Dictionary<uint, ProcessInfo> processes,
        out uint agentPid
    )
    {
        agentPid = 0;

        // First pass: direct native agent executables (agy.exe, codex.exe, claude.exe, ...).
        foreach (uint pid in pids)
        {
            ProcessInfo info;
            if (!processes.TryGetValue(pid, out info))
            {
                continue;
            }

            string directAgent;
            if (DirectAgentNames.TryGetValue(info.Name, out directAgent))
            {
                EnsurePeb(info);
                if (IsIgnoredCommand(info.CommandLine))
                {
                    continue;
                }
                agentPid = pid;
                return directAgent;
            }
        }

        // Second pass: node / bun / python wrappers invoking a recognized CLI agent.
        foreach (uint pid in pids)
        {
            ProcessInfo info;
            if (!processes.TryGetValue(pid, out info))
            {
                continue;
            }

            if (
                !string.Equals(info.Name, "node.exe", StringComparison.OrdinalIgnoreCase)
                && !string.Equals(info.Name, "bun.exe", StringComparison.OrdinalIgnoreCase)
                && !string.Equals(info.Name, "python.exe", StringComparison.OrdinalIgnoreCase)
                && !string.Equals(info.Name, "python3.exe", StringComparison.OrdinalIgnoreCase)
            )
            {
                continue;
            }

            EnsurePeb(info);
            string cmd = info.CommandLine;
            if (string.IsNullOrEmpty(cmd) || IsIgnoredCommand(cmd))
            {
                continue;
            }

            string lower = cmd.ToLowerInvariant();
            if (lower.Contains("@openai/codex") || lower.Contains("@openai\\codex"))
            {
                agentPid = pid;
                return "codex";
            }
            if (lower.Contains("claude-code") || lower.Contains("@anthropic-ai"))
            {
                agentPid = pid;
                return "claude";
            }
            if (lower.Contains("antigravity") || lower.Contains("\\agy\\") || lower.Contains("/agy/"))
            {
                agentPid = pid;
                return "agy";
            }
            if (lower.Contains("gemini-cli") || lower.Contains("@google/gemini"))
            {
                agentPid = pid;
                return "gemini";
            }
            if (lower.Contains("opencode"))
            {
                agentPid = pid;
                return "opencode";
            }
            if (lower.Contains("aider"))
            {
                agentPid = pid;
                return "aider";
            }
        }

        return "";
    }

    private static bool IsHelperOrNonInteractiveConsole(
        ProcessInfo targetInfo,
        List<uint> pids,
        Dictionary<uint, ProcessInfo> processes
    )
    {
        if (IsIgnoredCommand(targetInfo.CommandLine))
        {
            return true;
        }

        if (IsNonInteractiveShim(targetInfo))
        {
            return true;
        }

        // If every attached process is a known background helper/MCP server, hide this console.
        foreach (uint pid in pids)
        {
            ProcessInfo info;
            if (!processes.TryGetValue(pid, out info))
            {
                continue;
            }
            EnsurePeb(info);
            if (IsIgnoredCommand(info.CommandLine))
            {
                // If the root shell itself spawned an MCP/helper via /c, skip the whole console.
                if (pid == targetInfo.Pid || info.ParentPid == targetInfo.Pid)
                {
                    if (IsCmdDashC(targetInfo.CommandLine) || IsPowerShellCommand(targetInfo.CommandLine))
                    {
                        return true;
                    }
                }
            }
        }

        // Also skip consoles whose parent is an agent (e.g. a transient tool shell spawned by agy/claude/codex).
        ProcessInfo parent;
        if (
            processes.TryGetValue(targetInfo.ParentPid, out parent)
            && DirectAgentNames.ContainsKey(parent.Name)
            && (IsCmdDashC(targetInfo.CommandLine) || IsPowerShellCommand(targetInfo.CommandLine))
        )
        {
            return true;
        }

        return false;
    }

    private static bool IsNonInteractiveShim(ProcessInfo info)
    {
        EnsurePeb(info);
        string cmd = info.CommandLine;
        if (string.IsNullOrEmpty(cmd))
        {
            return false;
        }
        if (IsIgnoredCommand(cmd))
        {
            return true;
        }
        if (
            string.Equals(info.Name, "cmd.exe", StringComparison.OrdinalIgnoreCase)
            && IsCmdDashC(cmd)
        )
        {
            return true;
        }
        if (
            (
                string.Equals(info.Name, "powershell.exe", StringComparison.OrdinalIgnoreCase)
                || string.Equals(info.Name, "pwsh.exe", StringComparison.OrdinalIgnoreCase)
            ) && IsPowerShellCommand(cmd)
        )
        {
            return true;
        }
        return false;
    }

    private static bool IsCmdDashC(string cmdLine)
    {
        if (string.IsNullOrEmpty(cmdLine))
        {
            return false;
        }
        string lower = " " + cmdLine.ToLowerInvariant() + " ";
        return lower.Contains(" /c ") || lower.Contains(" /c\"") || lower.Contains(" /c'");
    }

    private static bool IsPowerShellCommand(string cmdLine)
    {
        if (string.IsNullOrEmpty(cmdLine))
        {
            return false;
        }
        string lower = " " + cmdLine.ToLowerInvariant() + " ";
        return lower.Contains(" -command ")
            || lower.Contains(" -encodedcommand ")
            || lower.Contains(" -enc ")
            || lower.Contains(" -file ");
    }

    private static bool IsIgnoredCommand(string cmdLine)
    {
        if (string.IsNullOrEmpty(cmdLine))
        {
            return false;
        }
        string lower = cmdLine.ToLowerInvariant();
        foreach (string pattern in IgnoredCommandSubstrings)
        {
            if (lower.Contains(pattern))
            {
                return true;
            }
        }
        return false;
    }

    /// <summary>
    /// Picks the root interactive shell or agent that owns the console,
    /// avoiding nested /c child shells (such as MCP servers or tool calls).
    /// </summary>
    private static uint ChooseTarget(List<uint> pids, Dictionary<uint, ProcessInfo> processes)
    {
        HashSet<uint> attached = new HashSet<uint>(pids);
        List<uint> interactiveCandidates = new List<uint>();
        List<uint> allCandidates = new List<uint>();

        foreach (uint pid in pids)
        {
            ProcessInfo info;
            if (
                !processes.TryGetValue(pid, out info)
                || !IsInteractiveCandidate(info.Name)
                || IsOrcaOwned(pid, processes)
            )
            {
                continue;
            }

            allCandidates.Add(pid);
            if (!IsNonInteractiveShim(info))
            {
                interactiveCandidates.Add(pid);
            }
        }

        List<uint> basePool = interactiveCandidates.Count > 0 ? interactiveCandidates : allCandidates;
        if (basePool.Count == 0)
        {
            return 0;
        }

        List<uint> roots = new List<uint>();
        foreach (uint pid in basePool)
        {
            uint parent = processes[pid].ParentPid;
            if (!attached.Contains(parent))
            {
                roots.Add(pid);
            }
        }

        List<uint> pool = roots.Count > 0 ? roots : basePool;

        // Prefer a real shell root over a direct agent if both appear at root depth,
        // otherwise pick shallowest process-tree depth (tie-break by lowest PID).
        uint best = pool[0];
        int bestScore = TargetScore(best, processes);
        for (int index = 1; index < pool.Count; index += 1)
        {
            uint candidate = pool[index];
            int score = TargetScore(candidate, processes);
            if (score < bestScore || (score == bestScore && candidate < best))
            {
                best = candidate;
                bestScore = score;
            }
        }
        return best;
    }

    private static int TargetScore(uint pid, Dictionary<uint, ProcessInfo> processes)
    {
        int depth = Depth(pid, processes);
        ProcessInfo info = processes[pid];
        int penalty = IsShell(info.Name) ? 0 : 100;
        return depth + penalty;
    }

    private static int Depth(uint pid, Dictionary<uint, ProcessInfo> processes)
    {
        int depth = 0;
        uint current = pid;
        HashSet<uint> visited = new HashSet<uint>();
        while (current != 0 && visited.Add(current) && depth < 64)
        {
            ProcessInfo info;
            if (!processes.TryGetValue(current, out info))
            {
                break;
            }
            current = info.ParentPid;
            depth += 1;
        }
        return depth;
    }

    private static bool AnyOrcaOwned(List<uint> pids, Dictionary<uint, ProcessInfo> processes)
    {
        foreach (uint pid in pids)
        {
            if (IsOrcaOwned(pid, processes))
            {
                return true;
            }
        }
        return false;
    }

    private static bool IsOrcaOwned(uint pid, Dictionary<uint, ProcessInfo> processes)
    {
        uint current = pid;
        HashSet<uint> visited = new HashSet<uint>();
        int guard = 0;
        while (current != 0 && visited.Add(current) && guard < 64)
        {
            ProcessInfo info;
            if (!processes.TryGetValue(current, out info))
            {
                break;
            }
            if (string.Equals(info.Name, "orca.exe", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
            current = info.ParentPid;
            guard += 1;
        }
        return false;
    }

    private static bool IsShell(string name)
    {
        return ShellNames.Contains(name);
    }

    private static bool IsInteractiveCandidate(string name)
    {
        return ShellNames.Contains(name) || DirectAgentNames.ContainsKey(name);
    }

    private static void EnsurePeb(ProcessInfo info)
    {
        if (info.PebLoaded)
        {
            return;
        }
        info.PebLoaded = true;

        IntPtr handle = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, false, info.Pid);
        if (handle == IntPtr.Zero)
        {
            return;
        }

        try
        {
            PROCESS_BASIC_INFORMATION pbi = new PROCESS_BASIC_INFORMATION();
            int retLen;
            if (
                NtQueryInformationProcess(handle, 0, ref pbi, Marshal.SizeOf(pbi), out retLen) != 0
                || pbi.PebBaseAddress == IntPtr.Zero
            )
            {
                return;
            }

            int ptrSize = IntPtr.Size;
            int paramsOffset = ptrSize == 8 ? 0x20 : 0x10;
            byte[] ptrBuf = new byte[ptrSize];
            IntPtr bytesRead;
            if (
                !ReadProcessMemory(
                    handle,
                    IntPtr.Add(pbi.PebBaseAddress, paramsOffset),
                    ptrBuf,
                    ptrSize,
                    out bytesRead
                )
            )
            {
                return;
            }

            IntPtr procParams =
                ptrSize == 8
                    ? new IntPtr(BitConverter.ToInt64(ptrBuf, 0))
                    : new IntPtr(BitConverter.ToInt32(ptrBuf, 0));
            if (procParams == IntPtr.Zero)
            {
                return;
            }

            int cwdOffset = ptrSize == 8 ? 0x38 : 0x24;
            int cmdOffset = ptrSize == 8 ? 0x70 : 0x40;

            info.Cwd = ReadUnicodeString(handle, IntPtr.Add(procParams, cwdOffset));
            info.CommandLine = ReadUnicodeString(handle, IntPtr.Add(procParams, cmdOffset));
        }
        catch
        {
            // Protected/elevated process: fall back gracefully to title/shell.
        }
        finally
        {
            CloseHandle(handle);
        }
    }

    private static string ReadUnicodeString(IntPtr processHandle, IntPtr address)
    {
        int structSize = IntPtr.Size == 8 ? 16 : 8;
        byte[] buf = new byte[structSize];
        IntPtr read;
        if (!ReadProcessMemory(processHandle, address, buf, structSize, out read))
        {
            return "";
        }

        ushort length = BitConverter.ToUInt16(buf, 0);
        if (length == 0 || length > 32768)
        {
            return "";
        }

        IntPtr strPtr =
            IntPtr.Size == 8
                ? new IntPtr(BitConverter.ToInt64(buf, 8))
                : new IntPtr(BitConverter.ToInt32(buf, 4));
        if (strPtr == IntPtr.Zero)
        {
            return "";
        }

        byte[] strBuf = new byte[length];
        if (!ReadProcessMemory(processHandle, strPtr, strBuf, length, out read))
        {
            return "";
        }

        int count = (int)read.ToInt64();
        return count > 0 ? Encoding.Unicode.GetString(strBuf, 0, count) : "";
    }

    private static string NormalizeCwd(string cwd)
    {
        if (string.IsNullOrEmpty(cwd))
        {
            return "";
        }
        string trimmed = cwd.Trim();
        // Keep drive roots like "C:\" intact, strip trailing separator elsewhere.
        if (trimmed.Length > 3 && (trimmed.EndsWith("\\") || trimmed.EndsWith("/")))
        {
            trimmed = trimmed.TrimEnd('\\', '/');
        }
        return trimmed;
    }

    private static Dictionary<uint, ProcessInfo> Snapshot()
    {
        Dictionary<uint, ProcessInfo> processes = new Dictionary<uint, ProcessInfo>();
        IntPtr snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (snapshot == new IntPtr(-1))
        {
            throw new InvalidOperationException("process snapshot failed");
        }

        try
        {
            PROCESSENTRY32W entry = new PROCESSENTRY32W();
            entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
            if (!Process32FirstW(snapshot, ref entry))
            {
                return processes;
            }

            do
            {
                processes[entry.th32ProcessID] = new ProcessInfo
                {
                    Pid = entry.th32ProcessID,
                    ParentPid = entry.th32ParentProcessID,
                    Name = entry.szExeFile ?? "",
                };
                entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
            }
            while (Process32NextW(snapshot, ref entry));
        }
        finally
        {
            CloseHandle(snapshot);
        }

        return processes;
    }

    private static int Focus(uint pid)
    {
        Dictionary<uint, ProcessInfo> processes = Snapshot();
        ProcessInfo target;
        if (!processes.TryGetValue(pid, out target) || !IsInteractiveCandidate(target.Name))
        {
            Console.Error.WriteLine("target is not a running terminal");
            return 3;
        }

        FreeConsole();
        if (!AttachConsole(pid))
        {
            Console.Error.WriteLine("could not attach to the target console");
            return 4;
        }

        try
        {
            IntPtr window = GetConsoleWindow();
            if (window == IntPtr.Zero)
            {
                Console.Error.WriteLine("target console has no window");
                return 5;
            }

            StringBuilder className = new StringBuilder(256);
            GetClassNameW(window, className, className.Capacity);

            uint hostPid = 0;
            ResolvePseudoConsoleHost(pid, processes, out hostPid);

            IntPtr windowToFocus = window;
            if (className.ToString() == "PseudoConsoleWindow")
            {
                // Prefer the exact host window owning this PseudoConsole tab,
                // then an ancestor IDE/terminal window, falling back to Windows Terminal.
                IntPtr owner = GetWindow(window, GW_OWNER);
                IntPtr rootOwner = GetAncestor(window, GA_ROOTOWNER);
                if (owner != IntPtr.Zero && IsWindowVisible(owner))
                {
                    windowToFocus = owner;
                }
                else if (rootOwner != IntPtr.Zero && IsWindowVisible(rootOwner))
                {
                    windowToFocus = rootOwner;
                }
                else if (hostPid != 0)
                {
                    IntPtr hostWin = FindVisibleWindowByPid(hostPid);
                    if (hostWin != IntPtr.Zero)
                    {
                        windowToFocus = hostWin;
                    }
                }
                if (windowToFocus == window)
                {
                    IntPtr wt = FindVisibleWindowByClass("CASCADIA_HOSTING_WINDOW_CLASS");
                    if (wt != IntPtr.Zero)
                    {
                        windowToFocus = wt;
                    }
                }
            }
            else
            {
                IntPtr root = GetAncestor(window, GA_ROOT);
                if (root != IntPtr.Zero)
                {
                    windowToFocus = root;
                }
            }

            if (IsIconic(windowToFocus))
            {
                ShowWindow(windowToFocus, SW_RESTORE);
            }
            ForceForegroundWindow(windowToFocus);
            return 0;
        }
        finally
        {
            FreeConsole();
        }
    }

    private static string ResolvePseudoConsoleHost(
        uint pid,
        Dictionary<uint, ProcessInfo> processes,
        out uint hostPid
    )
    {
        hostPid = 0;
        uint current = pid;
        HashSet<uint> visited = new HashSet<uint>();
        int guard = 0;
        while (current != 0 && visited.Add(current) && guard < 32)
        {
            ProcessInfo info;
            if (!processes.TryGetValue(current, out info))
            {
                break;
            }
            string label;
            if (KnownHostProcesses.TryGetValue(info.Name, out label))
            {
                hostPid = current;
                return label;
            }
            current = info.ParentPid;
            guard += 1;
        }
        return "";
    }

    private static IntPtr FindVisibleWindowByPid(uint targetPid)
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows(
            delegate(IntPtr hwnd, IntPtr lParam)
            {
                if (!IsWindowVisible(hwnd))
                {
                    return true;
                }
                uint winPid;
                GetWindowThreadProcessId(hwnd, out winPid);
                if (winPid == targetPid)
                {
                    found = hwnd;
                    return false;
                }
                return true;
            },
            IntPtr.Zero
        );
        return found;
    }

    private static bool IsConsoleWindowVisible(IntPtr window, uint hostPid)
    {
        if (window == IntPtr.Zero)
        {
            return false;
        }
        if (IsWindowVisible(window))
        {
            return true;
        }
        IntPtr owner = GetWindow(window, GW_OWNER);
        if (owner != IntPtr.Zero && IsWindowVisible(owner))
        {
            return true;
        }
        IntPtr rootOwner = GetAncestor(window, GA_ROOTOWNER);
        if (rootOwner != IntPtr.Zero && rootOwner != window && IsWindowVisible(rootOwner))
        {
            return true;
        }
        if (hostPid != 0 && FindVisibleWindowByPid(hostPid) != IntPtr.Zero)
        {
            return true;
        }
        StringBuilder cls = new StringBuilder(256);
        if (GetClassNameW(window, cls, cls.Capacity) > 0 && cls.ToString() == "PseudoConsoleWindow")
        {
            return FindVisibleWindowByClass("CASCADIA_HOSTING_WINDOW_CLASS") != IntPtr.Zero;
        }
        return false;
    }

    private static string ReadWindowText(IntPtr window)
    {
        StringBuilder sb = new StringBuilder(512);
        int len = GetWindowTextW(window, sb, sb.Capacity);
        return len > 0 ? sb.ToString(0, len).Trim() : "";
    }

    private static void ForceForegroundWindow(IntPtr target)
    {
        IntPtr fg = GetForegroundWindow();
        uint unused;
        uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out unused) : 0;
        uint curThread = GetCurrentThreadId();
        bool attached = false;

        try
        {
            if (fgThread != 0 && fgThread != curThread)
            {
                attached = AttachThreadInput(curThread, fgThread, true);
            }
            BringWindowToTop(target);
            SetForegroundWindow(target);
        }
        finally
        {
            if (attached)
            {
                AttachThreadInput(curThread, fgThread, false);
            }
        }
    }

    private static IntPtr FindVisibleWindowByClass(string targetClass)
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows(
            delegate(IntPtr hwnd, IntPtr lParam)
            {
                if (!IsWindowVisible(hwnd))
                {
                    return true;
                }
                StringBuilder cls = new StringBuilder(256);
                if (GetClassNameW(hwnd, cls, cls.Capacity) > 0 && cls.ToString() == targetClass)
                {
                    found = hwnd;
                    return false;
                }
                return true;
            },
            IntPtr.Zero
        );
        return found;
    }

    private static int Send(uint pid, string text)
    {
        Dictionary<uint, ProcessInfo> processes = Snapshot();
        ProcessInfo target;
        if (!processes.TryGetValue(pid, out target) || !IsInteractiveCandidate(target.Name))
        {
            Console.Error.WriteLine("target is not a running terminal");
            return 3;
        }

        if (IsOrcaOwned(pid, processes))
        {
            Console.Error.WriteLine("target is managed by Orca; use the Orca handle instead");
            return 3;
        }

        FreeConsole();
        if (!AttachConsole(pid))
        {
            Console.Error.WriteLine("could not attach to the target console");
            return 4;
        }

        IntPtr input = IntPtr.Zero;
        IntPtr output = IntPtr.Zero;
        try
        {
            IntPtr window = GetConsoleWindow();
            uint hostPid = 0;
            ResolvePseudoConsoleHost(pid, processes, out hostPid);
            if (!IsConsoleWindowVisible(window, hostPid))
            {
                Console.Error.WriteLine("target console is not visible");
                return 5;
            }

            List<uint> attachedPids = ReadAttachedPids();
            if (AnyOrcaOwned(attachedPids, processes))
            {
                Console.Error.WriteLine("target is managed by Orca; use the Orca handle instead");
                return 3;
            }

            input = CreateFileW(
                "CONIN$",
                GENERIC_READ_WRITE,
                FILE_SHARE_READ_WRITE,
                IntPtr.Zero,
                OPEN_EXISTING,
                0,
                IntPtr.Zero
            );
            if (input == IntPtr.Zero || input == new IntPtr(-1))
            {
                Console.Error.WriteLine("could not open the target console input");
                return 6;
            }

            output = CreateFileW(
                "CONOUT$",
                GENERIC_READ,
                FILE_SHARE_READ_WRITE,
                IntPtr.Zero,
                OPEN_EXISTING,
                0,
                IntPtr.Zero
            );

            uint consoleMode;
            if (!GetConsoleMode(input, out consoleMode))
            {
                consoleMode = ENABLE_LINE_INPUT;
            }

            bool isLineMode = (consoleMode & ENABLE_LINE_INPUT) != 0;
            bool isVtInput = (consoleMode & ENABLE_VIRTUAL_TERMINAL_INPUT) != 0;

            uint agentPid;
            string agent = DetectAgent(attachedPids, processes, out agentPid);

            // Normalize line endings, strip stray ESC bytes, and strip trailing newlines;
            // the final submit Enter is always sent separately after input has drained and settled.
            string body = text.Replace("\r\n", "\n")
                .Replace('\r', '\n')
                .Replace("\x1b", "")
                .TrimEnd('\n');

            string beforeScreen = ReadVisibleScreenText(output);

            if (body.Length > 0)
            {
                bool hasNewlines = body.IndexOf('\n') >= 0;

                if (!hasNewlines)
                {
                    if (!WriteTextChunked(input, body))
                    {
                        return 7;
                    }
                }
                else if (
                    !isLineMode
                    && isVtInput
                    && (
                        agent == "claude"
                        || agent == "agy"
                        || agent == "codex"
                        || agent == "gemini"
                        || agent == "opencode"
                    )
                )
                {
                    // VT agent TUIs accept bracketed paste so embedded newlines don't submit early.
                    if (!WriteTextChunked(input, "\x1b[200~" + body + "\x1b[201~"))
                    {
                        return 7;
                    }
                }
                else if (!isLineMode && !isVtInput)
                {
                    // Raw Win32 TUIs (Codex / crossterm / PSReadLine): Shift+Enter inserts a newline without submitting.
                    string[] lines = body.Split('\n');
                    for (int index = 0; index < lines.Length; index += 1)
                    {
                        if (lines[index].Length > 0 && !WriteTextChunked(input, lines[index]))
                        {
                            return 7;
                        }
                        if (index < lines.Length - 1)
                        {
                            WaitForInputDrain(input, 1500);
                            if (!WriteEnterKey(input, true))
                            {
                                return 7;
                            }
                            WaitForInputDrain(input, 1000);
                            Thread.Sleep(20);
                        }
                    }
                }
                else
                {
                    // Standard shells (cmd / PowerShell / bash): submit line by line.
                    string[] lines = body.Split('\n');
                    for (int index = 0; index < lines.Length; index += 1)
                    {
                        if (lines[index].Length > 0 && !WriteTextChunked(input, lines[index]))
                        {
                            return 7;
                        }
                        if (index < lines.Length - 1)
                        {
                            WaitForInputDrain(input, 1500);
                            if (!WriteEnterKey(input, false))
                            {
                                return 7;
                            }
                            WaitForInputDrain(input, 1000);
                            Thread.Sleep(35);
                        }
                    }
                }

                // Wait until the target process actually drains all injected key events from CONIN$.
                WaitForInputDrain(input, 5000);

                if (!isLineMode && agent == "codex")
                {
                    // Codex's PasteBurst buffers rapid Win32 keystrokes and suppresses Enter for
                    // PASTE_ENTER_SUPPRESS_WINDOW (120ms) after the last char. Sending a non-char
                    // End key forces ChatComposer to synchronously flush PasteBurst and clear the
                    // Enter-suppression window (chat_composer.rs), even in background tabs where
                    // redraw ticks are throttled.
                    Thread.Sleep(120);
                    if (!WriteSpecialKey(input, VK_END, '\0', 0))
                    {
                        return 7;
                    }
                    WaitForInputDrain(input, 1000);

                    string needle = ExtractDraftNeedle(body);
                    WaitForCodexComposerFlush(output, beforeScreen, needle, body.Length, 1200);
                    Thread.Sleep(220);

                    if (!WriteEnterKey(input, false))
                    {
                        return 7;
                    }
                    WaitForInputDrain(input, 1000);

                    // Verify Codex actually submitted rather than leaving the draft in its composer.
                    if (WaitWhileCodexHoldsDraft(output, needle, body.Length, 750))
                    {
                        if (!WriteSpecialKey(input, VK_END, '\0', 0))
                        {
                            return 7;
                        }
                        WaitForInputDrain(input, 1000);
                        Thread.Sleep(220);
                        if (!WriteEnterKey(input, false))
                        {
                            return 7;
                        }
                        WaitForInputDrain(input, 1000);
                    }

                    return 0;
                }

                // Wait for other TUI paste-burst / rapid-input windows to settle after CONIN$ drained.
                Thread.Sleep(isLineMode ? 40 : 350);
            }

            if (!WriteEnterKey(input, false))
            {
                return 7;
            }
            WaitForInputDrain(input, 1000);

            return 0;
        }
        finally
        {
            if (output != IntPtr.Zero && output != new IntPtr(-1))
            {
                CloseHandle(output);
            }
            if (input != IntPtr.Zero && input != new IntPtr(-1))
            {
                CloseHandle(input);
            }
            FreeConsole();
        }
    }

    private static void WaitForInputDrain(IntPtr input, int maxWaitMs)
    {
        Stopwatch sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < maxWaitMs)
        {
            uint pending;
            if (!GetNumberOfConsoleInputEvents(input, out pending) || pending == 0)
            {
                return;
            }
            Thread.Sleep(15);
        }
    }

    private static List<string> ReadVisibleScreenLines(IntPtr conout)
    {
        List<string> lines = new List<string>();
        if (conout == IntPtr.Zero || conout == new IntPtr(-1))
        {
            return lines;
        }
        try
        {
            CONSOLE_SCREEN_BUFFER_INFO csbi;
            if (!GetConsoleScreenBufferInfo(conout, out csbi))
            {
                return lines;
            }
            int width = csbi.srWindow.Right - csbi.srWindow.Left + 1;
            if (width <= 0 || width > 512)
            {
                width = Math.Min(Math.Max((int)csbi.dwSize.X, 1), 256);
            }
            short top = csbi.srWindow.Top;
            short bottom = csbi.srWindow.Bottom;
            if (bottom < top)
            {
                return lines;
            }
            char[] rowBuf = new char[width];
            for (short row = top; row <= bottom; row += 1)
            {
                uint charsRead;
                if (
                    ReadConsoleOutputCharacterW(
                        conout,
                        rowBuf,
                        (uint)width,
                        new COORD { X = csbi.srWindow.Left, Y = row },
                        out charsRead
                    )
                )
                {
                    lines.Add(new string(rowBuf, 0, (int)charsRead).TrimEnd());
                }
            }
        }
        catch
        {
            // Screen inspection is best-effort; never fail delivery if CONOUT$ is unreadable.
        }
        return lines;
    }

    private static string ReadVisibleScreenText(IntPtr conout)
    {
        List<string> lines = ReadVisibleScreenLines(conout);
        return lines.Count > 0 ? string.Join("\n", lines.ToArray()) : "";
    }

    private static string NormalizeSpace(string value)
    {
        if (string.IsNullOrEmpty(value))
        {
            return "";
        }
        StringBuilder sb = new StringBuilder(value.Length);
        bool lastWasSpace = false;
        foreach (char ch in value)
        {
            if (char.IsWhiteSpace(ch))
            {
                if (!lastWasSpace && sb.Length > 0)
                {
                    sb.Append(' ');
                    lastWasSpace = true;
                }
            }
            else
            {
                sb.Append(ch);
                lastWasSpace = false;
            }
        }
        return sb.ToString().Trim();
    }

    private static string ExtractDraftNeedle(string body)
    {
        string[] lines = body.Split('\n');
        foreach (string line in lines)
        {
            string norm = NormalizeSpace(line);
            if (norm.Length > 0)
            {
                return norm.Length > 20 ? norm.Substring(0, 20) : norm;
            }
        }
        return "";
    }

    private static bool TryReadCodexComposerText(IntPtr conout, out string composerText, out bool hasSelectionMenu)
    {
        composerText = "";
        hasSelectionMenu = false;
        List<string> lines = ReadVisibleScreenLines(conout);
        if (lines.Count == 0)
        {
            return false;
        }

        int promptIdx = -1;
        for (int i = lines.Count - 1; i >= 0; i -= 1)
        {
            string trimmed = lines[i].Trim();
            if (trimmed.IndexOf("enter select", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                hasSelectionMenu = true;
            }
            if (trimmed.StartsWith("\u203a") || trimmed.StartsWith(">"))
            {
                // Ignore banner header `>_ OpenAI Codex` and footer hints.
                if (trimmed.StartsWith(">_"))
                {
                    continue;
                }
                promptIdx = i;
                break;
            }
        }

        if (promptIdx < 0)
        {
            return false;
        }

        StringBuilder sb = new StringBuilder();
        string first = lines[promptIdx].Trim();
        if (first.Length > 1)
        {
            sb.Append(first.Substring(1).Trim());
        }

        // Include wrapped continuation lines belonging to the composer block before the status bar.
        for (int i = promptIdx + 1; i < lines.Count; i += 1)
        {
            string trimmed = lines[i].Trim();
            if (trimmed.Length == 0)
            {
                break;
            }
            if (
                trimmed.IndexOf("\u00b7", StringComparison.Ordinal) >= 0
                && (
                    trimmed.IndexOf("shortcuts", StringComparison.OrdinalIgnoreCase) >= 0
                    || trimmed.IndexOf("for agents", StringComparison.OrdinalIgnoreCase) >= 0
                    || trimmed.IndexOf(":\\", StringComparison.Ordinal) >= 0
                    || trimmed.IndexOf("~\\", StringComparison.Ordinal) >= 0
                )
            )
            {
                break;
            }
            if (sb.Length > 0)
            {
                sb.Append(' ');
            }
            sb.Append(trimmed);
        }

        composerText = NormalizeSpace(sb.ToString());
        return true;
    }

    private static bool IsCodexDraftPresent(IntPtr conout, string needle, int originalLength)
    {
        if (string.IsNullOrEmpty(needle))
        {
            return false;
        }
        string composerText;
        bool hasSelectionMenu;
        if (!TryReadCodexComposerText(conout, out composerText, out hasSelectionMenu))
        {
            return false;
        }
        if (hasSelectionMenu || composerText.Length == 0)
        {
            return false;
        }
        if (
            string.Equals(composerText, "Ask Codex to do anything", StringComparison.OrdinalIgnoreCase)
            || string.Equals(composerText, "Answer the questions to continue.", StringComparison.OrdinalIgnoreCase)
        )
        {
            return false;
        }
        if (composerText.IndexOf("[Pasted Content", StringComparison.OrdinalIgnoreCase) >= 0)
        {
            return true;
        }
        if (originalLength <= 24)
        {
            return composerText.StartsWith(needle, StringComparison.OrdinalIgnoreCase);
        }
        return composerText.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0;
    }

    private static void WaitForCodexComposerFlush(
        IntPtr conout,
        string beforeScreen,
        string needle,
        int originalLength,
        int maxWaitMs
    )
    {
        if (conout == IntPtr.Zero || conout == new IntPtr(-1))
        {
            Thread.Sleep(250);
            return;
        }
        Stopwatch sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < maxWaitMs)
        {
            if (!string.IsNullOrEmpty(needle) && IsCodexDraftPresent(conout, needle, originalLength))
            {
                return;
            }
            if (sw.ElapsedMilliseconds >= 250)
            {
                string current = ReadVisibleScreenText(conout);
                if (current.Length > 0 && current != beforeScreen && string.IsNullOrEmpty(needle))
                {
                    return;
                }
            }
            Thread.Sleep(25);
        }
    }

    private static bool WaitWhileCodexHoldsDraft(
        IntPtr conout,
        string needle,
        int originalLength,
        int maxWaitMs
    )
    {
        if (conout == IntPtr.Zero || conout == new IntPtr(-1) || string.IsNullOrEmpty(needle))
        {
            return false;
        }
        Stopwatch sw = Stopwatch.StartNew();
        // Give Codex an initial tick to process VK_RETURN before inspecting.
        Thread.Sleep(150);
        while (sw.ElapsedMilliseconds < maxWaitMs)
        {
            if (!IsCodexDraftPresent(conout, needle, originalLength))
            {
                return false;
            }
            Thread.Sleep(50);
        }
        return IsCodexDraftPresent(conout, needle, originalLength);
    }

    private static bool WriteTextChunked(IntPtr input, string text)
    {
        List<INPUT_RECORD> records = new List<INPUT_RECORD>(text.Length * 2);
        for (int index = 0; index < text.Length; index += 1)
        {
            char character = text[index];
            if (
                char.IsHighSurrogate(character)
                && index + 1 < text.Length
                && char.IsLowSurrogate(text[index + 1])
            )
            {
                char low = text[index + 1];
                records.Add(CharKeyRecord(character, true));
                records.Add(CharKeyRecord(low, true));
                records.Add(CharKeyRecord(low, false));
                records.Add(CharKeyRecord(character, false));
                index += 1;
                continue;
            }
            records.Add(CharKeyRecord(character, true));
            records.Add(CharKeyRecord(character, false));
        }

        const int chunkRecords = 128; // 64 characters per WriteConsoleInputW batch
        for (int offset = 0; offset < records.Count; offset += chunkRecords)
        {
            int length = Math.Min(chunkRecords, records.Count - offset);
            INPUT_RECORD[] chunk = new INPUT_RECORD[length];
            records.CopyTo(offset, chunk, 0, length);
            if (!WriteRecordsAll(input, chunk))
            {
                return false;
            }
            if (offset + length < records.Count)
            {
                Thread.Sleep(10);
            }
        }
        return true;
    }

    private static bool WriteRecordsAll(IntPtr input, INPUT_RECORD[] records)
    {
        int offset = 0;
        int zeroWrites = 0;
        while (offset < records.Length)
        {
            int remaining = records.Length - offset;
            INPUT_RECORD[] slice;
            if (offset == 0)
            {
                slice = records;
            }
            else
            {
                slice = new INPUT_RECORD[remaining];
                Array.Copy(records, offset, slice, 0, remaining);
            }
            uint written;
            if (!WriteConsoleInputW(input, slice, (uint)slice.Length, out written))
            {
                Console.Error.WriteLine(
                    "WriteConsoleInput failed: " + Marshal.GetLastWin32Error()
                );
                return false;
            }
            if (written == 0)
            {
                zeroWrites += 1;
                if (zeroWrites > 50)
                {
                    Console.Error.WriteLine("WriteConsoleInput stalled with 0 records written");
                    return false;
                }
                Thread.Sleep(15);
                continue;
            }
            zeroWrites = 0;
            offset += (int)written;
        }
        return true;
    }

    private static bool WriteSpecialKey(IntPtr input, ushort vk, char unicodeChar, uint controlState)
    {
        ushort scan = (ushort)MapVirtualKeyW(vk, 0);
        INPUT_RECORD[] down = new[] { SpecialKeyRecord(vk, scan, unicodeChar, controlState, true) };
        if (!WriteRecordsAll(input, down))
        {
            return false;
        }

        Thread.Sleep(25);

        INPUT_RECORD[] up = new[] { SpecialKeyRecord(vk, scan, unicodeChar, controlState, false) };
        if (!WriteRecordsAll(input, up))
        {
            return false;
        }

        return true;
    }

    private static bool WriteEnterKey(IntPtr input, bool withShift)
    {
        return WriteSpecialKey(input, VK_RETURN, '\r', withShift ? SHIFT_PRESSED : 0u);
    }

    private static INPUT_RECORD CharKeyRecord(char character, bool down)
    {
        if (character == '\r')
        {
            return SpecialKeyRecord(VK_RETURN, (ushort)MapVirtualKeyW(VK_RETURN, 0), '\r', 0, down);
        }
        if (character == '\t')
        {
            return SpecialKeyRecord(VK_TAB, (ushort)MapVirtualKeyW(VK_TAB, 0), '\t', 0, down);
        }
        if (character == '\b')
        {
            return SpecialKeyRecord(VK_BACK, (ushort)MapVirtualKeyW(VK_BACK, 0), '\b', 0, down);
        }
        if (character == '\x1b')
        {
            return SpecialKeyRecord(VK_ESCAPE, (ushort)MapVirtualKeyW(VK_ESCAPE, 0), '\x1b', 0, down);
        }

        INPUT_RECORD record = new INPUT_RECORD();
        record.EventType = KEY_EVENT;
        record.KeyEvent.bKeyDown = down ? 1 : 0;
        record.KeyEvent.wRepeatCount = 1;
        record.KeyEvent.wVirtualKeyCode = 0;
        record.KeyEvent.wVirtualScanCode = 0;
        record.KeyEvent.UnicodeChar = character;
        record.KeyEvent.dwControlKeyState = 0;
        return record;
    }

    private static INPUT_RECORD SpecialKeyRecord(
        ushort vk,
        ushort scan,
        char unicodeChar,
        uint controlState,
        bool down
    )
    {
        INPUT_RECORD record = new INPUT_RECORD();
        record.EventType = KEY_EVENT;
        record.KeyEvent.bKeyDown = down ? 1 : 0;
        record.KeyEvent.wRepeatCount = 1;
        record.KeyEvent.wVirtualKeyCode = vk;
        record.KeyEvent.wVirtualScanCode = scan;
        record.KeyEvent.UnicodeChar = unicodeChar;
        record.KeyEvent.dwControlKeyState = controlState;
        return record;
    }

    private static string JsonEscape(string value)
    {
        if (string.IsNullOrEmpty(value))
        {
            return "";
        }

        StringBuilder escaped = new StringBuilder(value.Length + 8);
        foreach (char character in value)
        {
            switch (character)
            {
                case '"':
                    escaped.Append("\\\"");
                    break;
                case '\\':
                    escaped.Append("\\\\");
                    break;
                case '\n':
                    escaped.Append("\\n");
                    break;
                case '\r':
                    escaped.Append("\\r");
                    break;
                case '\t':
                    escaped.Append("\\t");
                    break;
                default:
                    if (character < 0x20)
                    {
                        escaped.Append("\\u").Append(((int)character).ToString("x4"));
                    }
                    else
                    {
                        escaped.Append(character);
                    }
                    break;
            }
        }
        return escaped.ToString();
    }
}
