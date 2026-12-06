/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The SYSTEM-side UAC worker and its launcher service (SPEC8b-uac-service). The app embeds this C# source; the elevated input helper
// (windowsHelper.ts, op "uacServiceStart") compiles it to a single ocUacSvc.exe with csc and then creates a TRANSIENT LocalSystem service
// from it. One exe, two roles chosen by argv:
//   ocUacSvc.exe service <pipeName> <secretFile>  -> the SCM entrypoint (OcUacSvc : ServiceBase). Being LocalSystem it has SeTcbPrivilege and
//                                                    SeAssignPrimaryTokenPrivilege, so it WTSGetActiveConsoleSessionId + CreateProcessAsUser the
//                                                    worker into the interactive console session on "WinSta0\Winlogon". No winlogon token theft.
//   ocUacSvc.exe worker  <pipeName> <secretFile>  -> the Winlogon worker (OcUac): OpenDesktop("Winlogon") + SetThreadDesktop, connects to the
//                                                    DACL-restricted named pipe as a CLIENT, authenticates with the secret read from <secretFile>,
//                                                    then speaks the line-JSON protocol restricted to UAC_HELPER_OPS (uac.ts). It never touches the
//                                                    normal desktop and has no op for arbitrary coordinates, text or keys.
//
// UNVERIFIED (see SPEC8b-uac-service.md §8): this has never run against a real UAC prompt, SCM, pipe or session. It is reached only through the
// UacService interface, which every test replaces with a fake (apps/desktop/src/computer/uac.test.ts). No C# interpolation ("$" + "{") is used so
// the String.raw template stays literal.
import { createHash } from "node:crypto";

export const UAC_HELPER_CSHARP = String.raw`
using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

// ---- shared helpers -------------------------------------------------------------------------------
static class OcUacShared {
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  static Dictionary<string, object> D(params object[] kv) { Dictionary<string, object> d = new Dictionary<string, object>(); for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1]; return d; }
  public static Dictionary<string, object> Dict(params object[] kv) { return D(kv); }
  public static string ReadSecret(string file) { try { return File.ReadAllText(file).Trim(); } catch (Exception) { return ""; } }
  public static void Shred(string file) { try { if (File.Exists(file)) File.Delete(file); } catch (Exception) { /* best effort */ } }
}

// ---- the SCM service: launches the worker into the console session on the secure desktop ----------
public class OcUacSvc : ServiceBase {
  [StructLayout(LayoutKind.Sequential)] struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; public bool bInheritHandle; }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public uint dwProcessId, dwThreadId; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct STARTUPINFO {
    public int cb; public string lpReserved, lpDesktop, lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr h, int code);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr tok);
  // LocalSystem HAS SeTcbPrivilege + SeAssignPrimaryTokenPrivilege, so DuplicateTokenEx + SetTokenInformation(TokenSessionId) + CreateProcessAsUser
  // are the OS-sanctioned way to drop a SYSTEM worker into the console session — no winlogon token duplication.
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool DuplicateTokenEx(IntPtr tok, uint access, IntPtr attrs, int level, int type, out IntPtr dup);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetTokenInformation(IntPtr tok, int cls, ref uint info, int len);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessAsUser(IntPtr tok, string appName, string cmdLine, IntPtr procAttrs, IntPtr threadAttrs, bool inherit, uint flags, IntPtr env, string curDir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);

  readonly string Pipe, SecretFile;
  IntPtr WorkerProc = IntPtr.Zero;
  public OcUacSvc(string pipe, string secretFile) { Pipe = pipe; SecretFile = secretFile; ServiceName = "OcUacSvc"; CanStop = true; CanShutdown = true; }

  protected override void OnStart(string[] args) { try { LaunchWorker(); } catch (Exception) { Stop(); } }
  protected override void OnStop() { KillWorker(); }
  protected override void OnShutdown() { KillWorker(); }

  void LaunchWorker() {
    uint session = WTSGetActiveConsoleSessionId();
    if (session == 0xFFFFFFFF) throw new Exception("no active console session");
    IntPtr sysTok, dup = IntPtr.Zero;
    if (!OpenProcessToken(GetCurrentProcess(), 0x0002 /* TOKEN_DUPLICATE */ | 0x0008 /* TOKEN_QUERY */, out sysTok)) throw new Exception("OpenProcessToken failed " + Marshal.GetLastWin32Error());
    try {
      if (!DuplicateTokenEx(sysTok, 0x10000000 /* GENERIC_ALL */, IntPtr.Zero, 2 /* SecurityImpersonation */, 1 /* TokenPrimary */, out dup)) throw new Exception("DuplicateTokenEx failed " + Marshal.GetLastWin32Error());
      // SeTcbPrivilege is required for this and LocalSystem holds it (an elevated admin does not).
      if (!SetTokenInformation(dup, 12 /* TokenSessionId */, ref session, 4)) throw new Exception("SetTokenInformation(TokenSessionId) failed " + Marshal.GetLastWin32Error());
      STARTUPINFO si = new STARTUPINFO(); si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
      si.lpDesktop = "WinSta0\\Winlogon"; si.dwFlags = 0x1 /* STARTF_USESHOWWINDOW */; si.wShowWindow = 0;
      string exe = System.Reflection.Assembly.GetExecutingAssembly().Location;
      string cmd = "\"" + exe + "\" worker \"" + Pipe + "\" \"" + SecretFile + "\"";
      PROCESS_INFORMATION pi;
      // SeAssignPrimaryTokenPrivilege is required for CreateProcessAsUser into another session; LocalSystem holds it.
      if (!CreateProcessAsUser(dup, null, cmd, IntPtr.Zero, IntPtr.Zero, false, 0x400 /* CREATE_UNICODE_ENVIRONMENT */ | 0x08000000 /* CREATE_NO_WINDOW */, IntPtr.Zero, null, ref si, out pi))
        throw new Exception("CreateProcessAsUser failed " + Marshal.GetLastWin32Error());
      WorkerProc = pi.hProcess; CloseHandle(pi.hThread);
    } finally { if (dup != IntPtr.Zero) CloseHandle(dup); CloseHandle(sysTok); }
  }
  void KillWorker() {
    if (WorkerProc != IntPtr.Zero) { try { TerminateProcess(WorkerProc, 1); } catch (Exception) { } CloseHandle(WorkerProc); WorkerProc = IntPtr.Zero; }
    OcUacShared.Shred(SecretFile);
  }
}

// ---- the Winlogon worker: probe / capture / respond on the secure desktop, pipe CLIENT -----------
public static class OcUac {
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }
  delegate bool EnumProc(IntPtr h, IntPtr l);

  [DllImport("user32.dll")] static extern IntPtr OpenDesktop(string name, uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool SetThreadDesktop(IntPtr h);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
  [DllImport("user32.dll")] static extern bool EnumDesktopWindows(IntPtr desktop, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, int rop);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder sb, ref int size);

  static Dictionary<string, object> D(params object[] kv) { Dictionary<string, object> d = new Dictionary<string, object>(); for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1]; return d; }
  static string S(Dictionary<string, object> a, string k) { object v; return a != null && a.TryGetValue(k, out v) && v != null ? Convert.ToString(v) : ""; }
  static readonly object WriteLock = new object();
  static StreamWriter Out;
  static void Write(Dictionary<string, object> d) { string s = new JavaScriptSerializer().Serialize(d); lock (WriteLock) { Out.WriteLine(s); Out.Flush(); } }

  static string ImagePath(uint pid) {
    IntPtr p = OpenProcess(0x1000, false, pid);
    if (p == IntPtr.Zero) return "";
    try { StringBuilder sb = new StringBuilder(1024); int size = sb.Capacity; return QueryFullProcessImageName(p, 0, sb, ref size) ? sb.ToString() : ""; }
    finally { CloseHandle(p); }
  }

  // A lookalike "consent.exe" anywhere but System32 is rejected; see isRealConsentPath in uac.ts (same rule, enforced again here).
  static bool IsRealConsent(string path) {
    string root = (Environment.GetEnvironmentVariable("SystemRoot") ?? "C:\\Windows").TrimEnd('\\', '/');
    return string.Equals(path.Trim(), root + "\\System32\\consent.exe", StringComparison.OrdinalIgnoreCase);
  }

  class Win { public IntPtr H; public string Title, Cls; public RECT R; public uint Pid; }
  static List<Win> TopWindows(IntPtr desktop) {
    List<Win> list = new List<Win>();
    EnumDesktopWindows(desktop, delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      RECT r; if (!GetWindowRect(h, out r) || r.Right <= r.Left || r.Bottom <= r.Top) return true;
      StringBuilder tb = new StringBuilder(256); GetWindowText(h, tb, 256);
      StringBuilder cb = new StringBuilder(128); GetClassName(h, cb, 128);
      uint pid; GetWindowThreadProcessId(h, out pid);
      list.Add(new Win { H = h, Title = tb.ToString(), Cls = cb.ToString(), R = r, Pid = pid });
      return true;
    }, IntPtr.Zero);
    return list;
  }

  class Btn { public IntPtr H; public string Name; public RECT R; public int Order; }
  static List<Btn> Buttons(IntPtr dialog) {
    List<Btn> list = new List<Btn>(); int order = 0;
    EnumChildWindows(dialog, delegate (IntPtr h, IntPtr l) {
      StringBuilder cb = new StringBuilder(64); GetClassName(h, cb, 64);
      if (cb.ToString() != "Button" || !IsWindowVisible(h)) return true;
      StringBuilder tb = new StringBuilder(128); GetWindowText(h, tb, 128);
      RECT r; GetWindowRect(h, out r);
      list.Add(new Btn { H = h, Name = tb.ToString(), R = r, Order = order++ });
      return true;
    }, IntPtr.Zero);
    return list;
  }
  static bool HasEdit(IntPtr dialog) {
    bool found = false;
    EnumChildWindows(dialog, delegate (IntPtr h, IntPtr l) {
      StringBuilder cb = new StringBuilder(64); GetClassName(h, cb, 64);
      string c = cb.ToString();
      if (c == "Edit" || c.IndexOf("Password", StringComparison.OrdinalIgnoreCase) >= 0) { found = true; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  // Visible text of the dialog's label / static controls (not buttons). Used only to read the program and publisher the prompt displays.
  static List<string> ChildTexts(IntPtr dialog) {
    List<string> list = new List<string>();
    EnumChildWindows(dialog, delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      StringBuilder cb = new StringBuilder(64); GetClassName(h, cb, 64);
      string c = cb.ToString();
      if (c == "Button") return true; // button labels are handled separately (Yes/No)
      if (c != "Static" && c.IndexOf("Text", StringComparison.OrdinalIgnoreCase) < 0 && c.IndexOf("Static", StringComparison.OrdinalIgnoreCase) < 0) return true;
      StringBuilder tb = new StringBuilder(512); GetWindowText(h, tb, 512);
      string t = tb.ToString().Trim();
      if (t.Length > 0) list.Add(t);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  // Best-effort read of the program name and publisher the consent dialog shows, so the protected/denied-program guard (core/uac.ts) is not blind.
  // The text is untrusted data: the host (sanitizeUacInfo / describeUacInfo) bounds and strips it and never treats it as instructions. "verified"
  // reflects a "Verified publisher:" label only. UNVERIFIED: on a DirectUI consent dialog there are no classic Static children, so these may be
  // empty; the host then reports no program and the ATTENDED path routes to a human (see SPEC8b-uac-service.md §8).
  static Dictionary<string, object> ConsentDetails(IntPtr dialog) {
    string program = "", publisher = ""; string verified = "unknown";
    foreach (string t in ChildTexts(dialog)) {
      string low = t.ToLowerInvariant();
      if (low.StartsWith("verified publisher") || low.StartsWith("publisher")) {
        int colon = t.IndexOf(':');
        publisher = colon >= 0 ? t.Substring(colon + 1).Trim() : "";
        if (low.StartsWith("verified publisher")) verified = "verified";
        else if (low.IndexOf("unknown", StringComparison.OrdinalIgnoreCase) >= 0) verified = "unreadable";
      } else if (program.Length == 0
          && low.IndexOf("make changes", StringComparison.OrdinalIgnoreCase) < 0
          && low.IndexOf("do you want", StringComparison.OrdinalIgnoreCase) < 0
          && low != "yes" && low != "no" && low.IndexOf("show more", StringComparison.OrdinalIgnoreCase) < 0 && low.IndexOf("show less", StringComparison.OrdinalIgnoreCase) < 0) {
        program = t;
      }
    }
    return D("program", program, "publisher", publisher, "verified", verified);
  }

  static readonly string[] YesNames = { "yes", "ja", "oui", "si", "s\u00ed", "sim", "\u0434\u0430", "\u662f", "\u306f\u3044", "\uc608", "evet", "tak" };
  static readonly string[] NoNames = { "no", "nein", "non", "nao", "n\u00e3o", "\u043d\u0435\u0442", "\u5426", "\u3044\u3044\u3048", "\uc544\ub2c8\uc694", "hay\u0131r", "hayir", "nie" };
  static Btn PickButton(List<Btn> buttons, bool yes) {
    string[] wanted = yes ? YesNames : NoNames;
    foreach (Btn b in buttons) {
      string n = b.Name.Replace("&", "").Trim().ToLowerInvariant();
      if (Array.IndexOf(wanted, n) >= 0) return b;
    }
    if (buttons.Count != 2) return null;
    List<Btn> sorted = new List<Btn>(buttons); sorted.Sort(delegate (Btn a, Btn b) { return a.Order - b.Order; });
    return yes ? sorted[0] : sorted[1];
  }

  static void Key(ushort vk, bool up) {
    INPUT i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.dwFlags = up ? 2u : 0u;
    SendInput(1, new INPUT[] { i }, Marshal.SizeOf(typeof(INPUT)));
  }
  // The only keys this process ever sends: Alt+Y or Alt+N (the dialog's own accelerators). Never text, never anything else.
  static void Accelerator(bool yes) {
    Key(0x12, false); Thread.Sleep(20);
    Key(yes ? (ushort)0x59 : (ushort)0x4E, false); Thread.Sleep(20);
    Key(yes ? (ushort)0x59 : (ushort)0x4E, true); Thread.Sleep(20);
    Key(0x12, true);
  }

  static Dictionary<string, object> Classify(IntPtr desktop) {
    List<Win> tops = TopWindows(desktop);
    if (tops.Count == 0) return D("kind", "none");
    foreach (Win w in tops) {
      string path = ImagePath(w.Pid);
      string exe = Path.GetFileName(path).ToLowerInvariant();
      if (exe == "consent.exe") {
        if (!IsRealConsent(path)) return D("kind", "other-secure", "reason", "a window claiming to be consent.exe is not the real one");
        if (HasEdit(w.H)) return D("kind", "other-secure", "reason", "credential prompt");
        Dictionary<string, object> det = ConsentDetails(w.H);
        return D("kind", "consent", "window", "0x" + w.H.ToInt64().ToString("x"), "program", det["program"], "publisher", det["publisher"], "verified", det["verified"], "x", w.R.Left, "y", w.R.Top, "w", w.R.Right - w.R.Left, "h", w.R.Bottom - w.R.Top);
      }
      if (exe == "logonui.exe") return D("kind", "other-secure", "reason", "lock screen or Ctrl+Alt+Del screen");
    }
    return D("kind", "other-secure", "reason", "a secure desktop is active but no recognised dialog was found");
  }

  static Dictionary<string, object> Handle(string op, Dictionary<string, object> a, IntPtr desktop) {
    switch (op) {
      case "ping": return D("pong", true);
      case "probe": return Classify(desktop);
      case "capture": {
        // Only the consent dialog (plus an 8 px margin, clamped to the virtual screen) is captured; nothing else on the secure desktop leaves this process.
        Dictionary<string, object> cls = Classify(desktop);
        if (Convert.ToString(cls["kind"]) != "consent") return D("ok", false, "reason", "no consent prompt to capture");
        int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
        int dx = Convert.ToInt32(cls["x"]), dy = Convert.ToInt32(cls["y"]), dw = Convert.ToInt32(cls["w"]), dh = Convert.ToInt32(cls["h"]);
        int sx = Math.Max(vx, dx - 8), sy = Math.Max(vy, dy - 8);
        int sw = Math.Min(vx + vw, dx + dw + 8) - sx, sh = Math.Min(vy + vh, dy + dh + 8) - sy;
        if (sw <= 0 || sh <= 0) return D("ok", false, "reason", "the prompt is off screen");
        double k = Math.Min(1.0, Math.Min(Convert.ToDouble(a["ow"]) / sw, Convert.ToDouble(a["oh"]) / sh));
        int ow = Math.Max(1, (int)Math.Round(sw * k)), oh = Math.Max(1, (int)Math.Round(sh * k)); // keeps the dialog's aspect ratio
        using (Bitmap full = new Bitmap(sw, sh, PixelFormat.Format24bppRgb))
        using (Graphics g = Graphics.FromImage(full)) {
          IntPtr src = GetDC(IntPtr.Zero); IntPtr dst = g.GetHdc();
          try { BitBlt(dst, 0, 0, sw, sh, src, sx, sy, 0x00CC0020); } finally { g.ReleaseHdc(dst); ReleaseDC(IntPtr.Zero, src); }
          using (Bitmap scaled = new Bitmap(full, ow, oh))
          using (MemoryStream ms = new MemoryStream()) {
            ImageCodecInfo jpg = null; foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) if (c.FormatID == ImageFormat.Jpeg.Guid) jpg = c;
            EncoderParameters ps = new EncoderParameters(1); ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, Convert.ToInt64(a.ContainsKey("q") ? a["q"] : 70L));
            scaled.Save(ms, jpg, ps);
            return D("b64", Convert.ToBase64String(ms.ToArray()), "w", ow, "h", oh);
          }
        }
      }
      case "respond": {
        string answer = S(a, "answer");
        if (answer != "yes" && answer != "no") return D("ok", false, "reason", "failed");
        string want = S(a, "window").Trim().ToLowerInvariant();
        long handleValue;
        try { handleValue = Convert.ToInt64(want.Replace("0x", ""), 16); } catch (Exception) { return D("ok", false, "reason", "failed"); }
        IntPtr dialog = new IntPtr(handleValue);
        if (!IsWindow(dialog)) return D("ok", false, "reason", "closed");
        // Look again right now: it must still be the real consent.exe (System32), the very window that was decided on, and no credential prompt.
        Dictionary<string, object> now = Classify(desktop);
        string kind = Convert.ToString(now["kind"]);
        if (kind == "other-secure") return D("ok", false, "reason", Convert.ToString(now["reason"]).IndexOf("credential", StringComparison.OrdinalIgnoreCase) >= 0 ? "credential" : "changed");
        if (kind != "consent") return D("ok", false, "reason", "closed");
        if (!string.Equals(Convert.ToString(now["window"]), want, StringComparison.OrdinalIgnoreCase)) return D("ok", false, "reason", "changed");
        RECT dr; if (!GetWindowRect(dialog, out dr)) return D("ok", false, "reason", "changed");
        Btn target = PickButton(Buttons(dialog), answer == "yes");
        if (target != null) {
          // A button outside the dialog's own rectangle is not trusted.
          if (target.R.Left < dr.Left || target.R.Right > dr.Right || target.R.Top < dr.Top || target.R.Bottom > dr.Bottom) return D("ok", false, "reason", "changed");
          int cx = (target.R.Left + target.R.Right) / 2, cy = (target.R.Top + target.R.Bottom) / 2;
          SetCursorPos(cx, cy);
          INPUT down = new INPUT(); down.type = 0; down.u.mi.dwFlags = 2;
          INPUT up = new INPUT(); up.type = 0; up.u.mi.dwFlags = 4;
          SendInput(1, new INPUT[] { down }, Marshal.SizeOf(typeof(INPUT)));
          Thread.Sleep(30);
          SendInput(1, new INPUT[] { up }, Marshal.SizeOf(typeof(INPUT)));
        } else {
          // DirectUI dialog: the dialog's own Alt+Y / Alt+N accelerators, and only while it really has the keyboard focus.
          SetForegroundWindow(dialog);
          Thread.Sleep(50);
          if (GetForegroundWindow() != dialog) return D("ok", false, "reason", "changed");
          Accelerator(answer == "yes");
        }
        Thread.Sleep(250);
        return D("ok", true, "closed", !IsWindow(dialog));
      }
      default: return D("error", "unknown op " + op);
    }
  }

  // The worker is a pipe CLIENT. It reads the one-time secret from <secretFile> (then deletes it), sends it as "hello", and only then serves
  // the allow-listed ops. Wrong secret or a transport error ends the process at once.
  public static int Run(string pipeName, string secretFile) {
    try { SetProcessDPIAware(); } catch (Exception) { /* coordinates stay in physical pixels on a DPI-aware system anyway */ }
    IntPtr desktop = OpenDesktop("Winlogon", 0, false, 0x10000000 /* GENERIC_ALL */);
    if (desktop == IntPtr.Zero || !SetThreadDesktop(desktop)) return 3;
    string secret = OcUacShared.ReadSecret(secretFile); OcUacShared.Shred(secretFile);
    string bare = pipeName.Replace("\\\\.\\pipe\\", "");
    NamedPipeClientStream pipe = new NamedPipeClientStream(".", bare, PipeDirection.InOut, PipeOptions.None, System.Security.Principal.TokenImpersonationLevel.None);
    try { pipe.Connect(10000); } catch (Exception) { CloseDesktop(desktop); return 4; }
    try { pipe.ReadMode = PipeTransmissionMode.Message; } catch (Exception) { }
    Out = new StreamWriter(pipe, new UTF8Encoding(false)); Out.AutoFlush = true; Out.NewLine = "\n";
    StreamReader reader = new StreamReader(pipe, new UTF8Encoding(false));
    Write(D("ready", true));
    JavaScriptSerializer ser = new JavaScriptSerializer();
    string line;
    bool authed = false;
    while ((line = reader.ReadLine()) != null) {
      if (line.Length == 0) continue;
      Dictionary<string, object> m;
      try { m = (Dictionary<string, object>)ser.DeserializeObject(line); } catch (Exception) { continue; }
      object id = m.ContainsKey("id") ? m["id"] : null;
      string op = S(m, "op");
      // Every op (including "hello") carries its arguments under "a"; the secret is a.secret, matching how the host serializes requests.
      Dictionary<string, object> a = m.ContainsKey("a") ? m["a"] as Dictionary<string, object> : null;
      if (!authed) {
        if (op != "hello" || S(a, "secret") != secret || secret.Length == 0) { Write(D("id", id, "ok", false, "error", "auth")); break; }
        authed = true; Write(D("id", id, "ok", true)); continue;
      }
      if (op == "shutdown") { Write(D("id", id, "ok", true)); break; }
      try {
        Dictionary<string, object> body = Handle(op, a, desktop);
        // Only default "ok" to true when the handler did not already set it: a "respond" refusal (closed / changed / credential) carries ok:false and must survive.
        body["id"] = id; if (!body.ContainsKey("ok")) body["ok"] = true; Write(body);
      } catch (Exception e) { Write(D("id", id, "ok", false, "error", e.Message)); }
    }
    try { pipe.Close(); } catch (Exception) { }
    CloseDesktop(desktop);
    return 0;
  }
}

// ---- entry point: argv[0] selects the role ---------------------------------------------------------
static class OcUacProgram {
  static int Main(string[] argv) {
    string role = argv.Length > 0 ? argv[0] : "";
    string pipe = argv.Length > 1 ? argv[1] : "";
    string secretFile = argv.Length > 2 ? argv[2] : "";
    if (role == "service") { ServiceBase.Run(new OcUacSvc(pipe, secretFile)); return 0; }
    if (role == "worker") { return OcUac.Run(pipe, secretFile); }
    return 2;
  }
}
`;

/** The full C# source the app embeds; windowsHelper.ts compiles it to ocUacSvc.exe with csc. */
export function uacServiceSource(): string {
  return UAC_HELPER_CSHARP.trim() + "\n";
}

/** SHA-256 of the exact source text the elevated helper must compile (integrity gate; see uacServiceStart). */
export function uacServiceDigest(): string {
  return createHash("sha256").update(uacServiceSource(), "utf8").digest("hex");
}
