// Compiled on Windows using the inbox .NET Framework compiler. No admin rights.
// The running app passes only its own PID, a version and the GitHub release digest.
using System;
using System.IO;
using System.IO.Compression;
using System.Collections.Generic;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;

internal static class Update {
    const string Exe = "Agent Hub.exe";
    static void Require(bool valid) {
        if (!valid) throw new InvalidDataException("Invalid Agent Hub update");
    }

    // Extract into a fresh directory. Never let an entry select a drive, an ADS or a device.
    static List<string> Extract(string stage, string destination, string version, string digest) {
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var files = new List<string>();
        using (var input = File.OpenRead(Path.Combine(stage, "update.zip"))) {
            using (var sha = SHA256.Create()) {
                Require(BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "").ToLowerInvariant() == digest);
            }
            input.Position = 0;
            using (var zip = new ZipArchive(input, ZipArchiveMode.Read)) {
                Require(zip.Entries.Count < 4000);
                long total = 0;
                foreach (var entry in zip.Entries) {
                    var name = entry.FullName.TrimEnd('/');
                    Require(name.Length > 0 && names.Add(name));
                    var parts = name.Split('/');
                    Require(parts.Length == 1 || parts[0] == "locales" || parts[0] == "resources");
                    foreach (var part in parts) {
                        Require(Regex.IsMatch(part, @"^[a-zA-Z0-9_+-][a-zA-Z0-9_. +\-]*$") &&
                            !Regex.IsMatch(part, @"[ .]$|^(CON|PRN|AUX|NUL|COM\d|LPT\d)(\.|$)", RegexOptions.IgnoreCase));
                    }
                    if (entry.FullName.EndsWith("/")) continue;
                    Require(parts.Length > 1 || name == Exe ||
                        Regex.IsMatch(name, @"\.(dll|pak|dat|bin|json|txt|html)$", RegexOptions.IgnoreCase));
                    total = checked(total + entry.Length);
                    Require(total < 1500L * 1024 * 1024);
                    var path = Path.Combine(destination, name);
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    using (var source = entry.Open())
                    using (var output = File.Open(path, FileMode.CreateNew, FileAccess.Write)) {
                        var buffer = new byte[65536];
                        int n;
                        while ((n = source.Read(buffer, 0, buffer.Length)) != 0) {
                            Require(output.Position + n <= entry.Length);
                            output.Write(buffer, 0, n);
                        }
                        Require(output.Position == entry.Length);
                    }
                    files.Add(name);
                }
            }
        }
        Require(files.Contains(Exe) && files.Contains("resources/app.asar") &&
            files.Contains("resources/AgentHubUpdate.exe") && files.Contains("resources/node-runtime.zip") &&
            files.Contains("resources/tray.png"));
        var binary = Path.Combine(destination, Exe);
        var info = FileVersionInfo.GetVersionInfo(binary);
        // PE resources may expose only the numeric part. The full channel and
        // ordinal are pinned separately inside the same digest-checked ZIP.
        string numeric = version.Split('-')[0];
        const string marker = "resources/agent-hub-version.txt";
        var versionPath = Path.Combine(destination, marker);
        if (numeric != version || File.Exists(versionPath)) {
            Require(files.Contains(marker) && new FileInfo(versionPath).Length <= 64 &&
                File.ReadAllText(versionPath) == version);
        }
        Require(info.ProductName == "Agent Hub" && (info.ProductVersion == version ||
            info.ProductVersion == numeric || info.ProductVersion == numeric + ".0"));
        using (var reader = new BinaryReader(File.OpenRead(binary))) {
            reader.BaseStream.Position = 60;
            reader.BaseStream.Position = reader.ReadUInt32();
            Require(reader.ReadUInt32() == 0x4550 && reader.ReadUInt16() == 0x8664);
        }
        return files;
    }

    static void Move(string source, string dest) {
        Directory.CreateDirectory(Path.GetDirectoryName(dest));
        for (int attempt = 0; ; attempt++) {
            try { File.Move(source, dest); return; }
            catch (IOException) { if (attempt >= 20) throw; Thread.Sleep(200); }
        }
    }

    static Process Launch(string root, bool rollback) {
        return Process.Start(new ProcessStartInfo(Path.Combine(root, Exe),
            rollback ? "--hub-update-failed" : "") { WorkingDirectory = root, UseShellExecute = false });
    }

    // Replace only files in the validated archive. Leave NSIS, user files and settings alone.
    static void Swap(string root, string stage, string candidate, List<string> files) {
        var backup = Path.Combine(stage, "previous");
        Require(!Directory.Exists(backup));
        var moved = new Stack<string>();
        var added = new Stack<string>();
        try {
            // Take the launcher offline first and put it back last.
            files.Remove(Exe);
            files.Insert(0, Exe);
            foreach (var name in files) {
                var live = Path.Combine(root, name);
                for (var p = Path.GetDirectoryName(live); p != root; p = Path.GetDirectoryName(p)) {
                    Require(p != null && (!Directory.Exists(p) || !File.GetAttributes(p).HasFlag(FileAttributes.ReparsePoint)));
                }
                if (!File.Exists(live)) continue;
                Require(!File.GetAttributes(live).HasFlag(FileAttributes.ReparsePoint));
                Move(live, Path.Combine(backup, name));
                moved.Push(name);
            }
            files.Reverse();
            foreach (var name in files) {
                Move(Path.Combine(candidate, name), Path.Combine(root, name));
                added.Push(name);
            }
            using (var app = Launch(root, false)) {
                if (app.WaitForExit(6000)) throw new IOException("Application exited during startup");
            }
        } catch {
            while (added.Count > 0) {
                var name = added.Pop();
                Move(Path.Combine(root, name), Path.Combine(candidate, name));
            }
            while (moved.Count > 0) {
                var name = moved.Pop();
                Move(Path.Combine(backup, name), Path.Combine(root, name));
            }
            Launch(root, true);
            // A failure on the first file may precede creation of the backup folder.
            if (Directory.Exists(backup)) Directory.Delete(backup, true);
            Directory.Delete(candidate, true);
            throw;
        }
        Directory.Delete(backup, true);
    }

    static int Main(string[] args) {
        string unpacking = null;
        try {
            Require(args.Length == 4 && Regex.IsMatch(args[2], @"\A(0|[1-9][0-9]{0,8})(\.(0|[1-9][0-9]{0,8})){2}(-(beta|rc)\.[1-9][0-9]{0,8})?\z"));
            var stage = Path.GetFullPath(args[1]);
            var root = Path.GetDirectoryName(stage);
            Require(Path.GetFileName(stage).StartsWith(".agent-hub-update-") &&
                !File.GetAttributes(stage).HasFlag(FileAttributes.ReparsePoint));
            var candidate = Path.Combine(stage, Guid.NewGuid().ToString("N"));
            Require(!Directory.Exists(candidate));
            Directory.CreateDirectory(candidate);
            unpacking = candidate;
            var files = Extract(stage, candidate, args[2], args[3]);
            if (args[0] == "verify") return 0;
            using (var parent = Process.GetProcessById(int.Parse(args[0]))) {
                Require(String.Equals(parent.MainModule.FileName, Path.Combine(root, Exe), StringComparison.OrdinalIgnoreCase));
                Console.WriteLine("ready");
                Console.Out.Flush();
                if (!parent.WaitForExit(60000)) return 1;
            }
            // Swap owns recovery from here. If it cannot restore the original, keep both copies.
            unpacking = null;
            Swap(root, stage, candidate, files);
            File.Delete(Path.Combine(stage, "update.zip"));
            Directory.Delete(candidate, true);
            return 0;
        } catch (Exception e) {
            Console.Error.WriteLine(e.Message);
            return 1;
        } finally {
            // No live files have moved during validation or while waiting for the parent.
            if (unpacking != null) {
                try {
                    if (!File.GetAttributes(unpacking).HasFlag(FileAttributes.ReparsePoint))
                        Directory.Delete(unpacking, true);
                } catch (IOException) { /* In use. Keep the installer error. */ }
                  catch (UnauthorizedAccessException) { /* No permission to clean up. */ }
            }
        }
    }
}
