// Windows CI only. Simulate a cold VM, then let the real Git handle every operation.
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

class SlowGit {
    static int Main(string[] args) {
        if (Array.IndexOf(args, "--version") >= 0) Thread.Sleep(4300);
        if (Array.IndexOf(args, "commit") >= 0) Thread.Sleep(6900);
        string exe = File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "git.path"));
        // These fixed probe and starter arguments can contain spaces but never quotes.
        if (!Path.IsPathRooted(exe) || Array.Exists(args, s => s.Contains("\""))) return 2;
        var start = new ProcessStartInfo(exe, "\"" + String.Join("\" \"", args) + "\"") {
            UseShellExecute = false
        };
        using (var child = Process.Start(start)) {
            child.WaitForExit();
            return child.ExitCode;
        }
    }
}
