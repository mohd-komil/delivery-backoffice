using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;

internal static class PdfValidatorJob
{
    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IoCounters
    {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
        public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits BasicLimitInformation;
        public IoCounters IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int informationClass, ref ExtendedLimits limits, uint length);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll")]
    private static extern uint SetErrorMode(uint mode);

    private static void Limit(ulong processMemory)
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        ExtendedLimits limits = new ExtendedLimits();
        const uint processMemoryLimit = 0x100, jobMemoryLimit = 0x200, killOnJobClose = 0x2000;
        limits.BasicLimitInformation.LimitFlags = processMemoryLimit | jobMemoryLimit | killOnJobClose;
        limits.ProcessMemoryLimit = new UIntPtr(processMemory);
        limits.JobMemoryLimit = new UIntPtr(processMemory + 128UL * 1024 * 1024);
        const int extendedLimitInformation = 9;
        if (!SetInformationJobObject(job, extendedLimitInformation, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))) ||
            !AssignProcessToJobObject(job, GetCurrentProcess()))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        // The supervisor joins before starting Node. Its non-inheritable job handle stays open until exit.
    }

    private static int Main(string[] args)
    {
        ulong limit;
        int heap;
        if (args.Length != 5 || !UInt64.TryParse(args[3], out limit) || !Int32.TryParse(args[4], out heap)) return 2;
        try
        {
            const uint noErrorBox = 0x0002, failCriticalErrors = 0x0001;
            SetErrorMode(noErrorBox | failCriticalErrors);
            Limit(limit);
            var start = new ProcessStartInfo
            {
                FileName = args[0],
                Arguments = "--max-old-space-size=" + heap.ToString(CultureInfo.InvariantCulture)
                    + " --max-semi-space-size=8 \"" + args[1] + "\" \"" + args[2] + "\"",
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            using (var process = Process.Start(start))
            {
                process.WaitForExit();
                return process.ExitCode;
            }
        }
        catch (Exception)
        {
            return 2;
        }
    }
}
