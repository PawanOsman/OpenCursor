/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import { ComputerError, type ComputerErrorCode } from "@opencursor/core/agent/computer/types";

// ---------------------------------------------------------------------------------------------------
// The persistent Windows input helper: one long-lived powershell.exe that compiles a small C# P/Invoke
// class (SendInput, SetCursorPos, EnumWindows, ...) and answers line-delimited JSON requests.
// Protocol (one request in flight, plus an out-of-band "abort"):
//   -> {"id":N,"op":"...","a":{...}}\n          (ASCII only: non-ASCII is \u-escaped, text travels as base64 "b64")
//   <- {"ready":true,"v":1,"elevated":bool,"dpi":bool}\n   (first line)
//   <- {"id":N,"ok":true,...}\n  |  {"id":N,"ok":false,"code":"...","error":"..."}\n
// ---------------------------------------------------------------------------------------------------

export const HELPER_VERSION = 1;

export const HELPER_CSHARP = String.raw`
using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

public class OcAbort : Exception { }
public class OcFail : Exception { public string Code; public OcFail(string code, string msg) : base(msg) { Code = code; } }

public static class OcHelper {
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }
  delegate bool EnumProc(IntPtr h, IntPtr l);

  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern IntPtr GetThreadDpiAwarenessContext();
  [DllImport("user32.dll")] static extern bool AreDpiAwarenessContextsEqual(IntPtr a, IntPtr b);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder sb, ref int size);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr tok);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr tok, int cls, out int info, int len, out int ret);
  // ---- SPEC8b-uac-service: create a TRANSIENT LocalSystem service (SCM) + a DACL'd named pipe; the service spawns the SYSTEM worker on Winlogon.
  // UNVERIFIED (see SPEC8b-uac-service.md §8): never run against a real SCM, pipe or secure desktop. Reached only through UacService / a fake in every test.
  [StructLayout(LayoutKind.Sequential)] struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; public bool bInheritHandle; }
  [StructLayout(LayoutKind.Sequential)] struct SERVICE_STATUS { public int dwServiceType, dwCurrentState, dwControlsAccepted, dwWin32ExitCode, dwServiceSpecificExitCode, dwCheckPoint, dwWaitHint; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct ENUM_SERVICE_STATUS_PROCESS { public string lpServiceName, lpDisplayName; public int dwServiceType, dwCurrentState, dwControlsAccepted, dwWin32ExitCode, dwServiceSpecificExitCode, dwCheckPoint, dwWaitHint, dwProcessId, dwServiceFlags; }
  // Service Control Manager
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr OpenSCManager(string machine, string db, uint access);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateService(IntPtr scm, string name, string display, uint access, uint type, uint start, uint error, string binPath, string group, IntPtr tag, string deps, string user, string pwd);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr OpenService(IntPtr scm, string name, uint access);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool StartService(IntPtr svc, int argc, string[] argv);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool ControlService(IntPtr svc, int control, ref SERVICE_STATUS status);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool DeleteService(IntPtr svc);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool QueryServiceStatusEx(IntPtr svc, int infoLevel, IntPtr buffer, int size, out int needed);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool EnumServicesStatusEx(IntPtr scm, int infoLevel, int type, int state, IntPtr services, int size, out int needed, out int count, ref int resume, string group);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool CloseServiceHandle(IntPtr h);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string sddl, uint rev, out IntPtr sd, IntPtr size);
  // Admin-only working directory for the SYSTEM service binary (never the portable/USB data root): created with an explicit DACL.
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateDirectory(string path, IntPtr sa);
  // Named pipe server (the DACL Node's net cannot set) + I/O
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateNamedPipe(string name, uint openMode, uint pipeMode, uint maxInstances, uint outBuf, uint inBuf, uint timeout, IntPtr security);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool ConnectNamedPipe(IntPtr pipe, IntPtr overlapped);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetNamedPipeClientProcessId(IntPtr pipe, out uint pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool WriteFile(IntPtr h, byte[] buf, int n, out int written, IntPtr overlapped);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadFile(IntPtr h, byte[] buf, int n, out int read, IntPtr overlapped);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr LocalFree(IntPtr p);

  static readonly object WriteLock = new object();
  static readonly object HeldLock = new object();
  static StreamWriter Out;
  static volatile bool Aborted;
  static readonly HashSet<int> HeldKeys = new HashSet<int>();
  static readonly HashSet<string> HeldButtons = new HashSet<string>();

  // ---- small helpers
  static Dictionary<string, object> D(params object[] kv) {
    Dictionary<string, object> d = new Dictionary<string, object>();
    for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1];
    return d;
  }
  static string S(Dictionary<string, object> a, string k) { object v; return a != null && a.TryGetValue(k, out v) && v != null ? Convert.ToString(v) : ""; }
  static int I(Dictionary<string, object> a, string k, int def) { object v; if (a != null && a.TryGetValue(k, out v) && v != null) return (int)Math.Round(Convert.ToDouble(v)); return def; }
  static string B64(string s) { return Convert.ToBase64String(Encoding.UTF8.GetBytes(s ?? "")); }
  static void Write(Dictionary<string, object> d) {
    string s = new JavaScriptSerializer().Serialize(d);
    lock (WriteLock) { Out.WriteLine(s); }
  }
  static void Wait(int ms) {
    int end = Environment.TickCount + ms;
    while (true) {
      if (Aborted) throw new OcAbort();
      int left = end - Environment.TickCount;
      if (left <= 0) return;
      Thread.Sleep(left > 10 ? 10 : left);
    }
  }

  // ---- input
  static bool IsExt(int vk) { return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x2C || vk == 0x6F || vk == 0x90 || vk == 0x5D || vk == 0x5B || vk == 0xA3 || vk == 0xA5; }
  static INPUT KeyEvent(int vk, bool up) {
    INPUT i = new INPUT(); i.type = 1;
    i.u.ki.wVk = (ushort)vk; i.u.ki.wScan = (ushort)MapVirtualKey((uint)vk, 0);
    uint f = 0; if (IsExt(vk)) f |= 1; if (up) f |= 2; i.u.ki.dwFlags = f;
    return i;
  }
  static INPUT UniEvent(char c, bool up) {
    INPUT i = new INPUT(); i.type = 1; i.u.ki.wVk = 0; i.u.ki.wScan = (ushort)c; i.u.ki.dwFlags = 4u | (up ? 2u : 0u);
    return i;
  }
  static INPUT MouseEvent(uint flags, int data) {
    INPUT i = new INPUT(); i.type = 0; i.u.mi.dwFlags = flags; i.u.mi.mouseData = unchecked((uint)data);
    return i;
  }
  static void Send(List<INPUT> list) {
    if (list.Count == 0) return;
    uint n = SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
    if (n != (uint)list.Count) throw new OcFail("DRIVER", "SendInput injected " + n + " of " + list.Count + " events (blocked by another desktop or a higher-privilege window)");
  }
  static void SendOne(INPUT i) { List<INPUT> l = new List<INPUT>(); l.Add(i); Send(l); }
  static void Move(int x, int y) { if (!SetCursorPos(x, y)) throw new OcFail("DRIVER", "SetCursorPos failed"); }
  static void Glide(int x, int y, int ms) {
    POINT p; GetCursorPos(out p);
    if (ms < 20) { Move(x, y); return; }
    int steps = ms / 10;
    for (int i = 1; i <= steps; i++) {
      double t = (double)i / steps; t = t * t * (3 - 2 * t);
      Move(p.X + (int)Math.Round((x - p.X) * t), p.Y + (int)Math.Round((y - p.Y) * t));
      Wait(10);
    }
    Move(x, y);
  }
  static void Button(string b, bool up) {
    uint f;
    if (b == "right") f = up ? 0x10u : 0x08u; else if (b == "middle") f = up ? 0x40u : 0x20u; else f = up ? 0x04u : 0x02u;
    SendOne(MouseEvent(f, 0));
    lock (HeldLock) { if (up) HeldButtons.Remove(b); else HeldButtons.Add(b); }
  }
  static void KeyBatch(List<int> vks, bool up) {
    List<INPUT> l = new List<INPUT>();
    foreach (int vk in vks) l.Add(KeyEvent(vk, up));
    Send(l);
    lock (HeldLock) { foreach (int vk in vks) { if (up) HeldKeys.Remove(vk); else HeldKeys.Add(vk); } }
  }
  static void ReleaseAll() {
    List<INPUT> l = new List<INPUT>();
    lock (HeldLock) {
      foreach (int vk in HeldKeys) l.Add(KeyEvent(vk, true));
      foreach (string b in HeldButtons) l.Add(MouseEvent(b == "right" ? 0x10u : b == "middle" ? 0x40u : 0x04u, 0));
      HeldKeys.Clear(); HeldButtons.Clear();
    }
    try { Send(l); } catch (Exception) { }
  }
  static void TypeText(string t, int delay) {
    List<INPUT> batch = new List<INPUT>();
    for (int i = 0; i < t.Length; i++) {
      if (Aborted) throw new OcAbort();
      char c = t[i];
      if (c == '\r') { if (i + 1 < t.Length && t[i + 1] == '\n') continue; c = '\n'; }
      if (c == '\n') { batch.Add(KeyEvent(0x0D, false)); batch.Add(KeyEvent(0x0D, true)); }
      else if (c == '\t') { batch.Add(KeyEvent(0x09, false)); batch.Add(KeyEvent(0x09, true)); }
      else { batch.Add(UniEvent(c, false)); batch.Add(UniEvent(c, true)); }
      if (delay > 0 || batch.Count >= 100) {
        Send(batch); batch.Clear();
        if (delay > 0) Wait(delay); else Thread.Sleep(2);
      }
    }
    Send(batch);
  }

  // ---- windows and processes
  static bool Elevated(IntPtr proc) {
    IntPtr tok;
    if (!OpenProcessToken(proc, 8, out tok)) return Marshal.GetLastWin32Error() == 5;
    try { int e; int ret; return GetTokenInformation(tok, 20, out e, 4, out ret) && e != 0; } finally { CloseHandle(tok); }
  }
  static string[] ProcInfo(uint pid, Dictionary<uint, string[]> cache) {
    string[] hit; if (cache.TryGetValue(pid, out hit)) return hit;
    string exe = ""; string el = "0"; string full = "";
    IntPtr p = OpenProcess(0x1000, false, pid);
    if (p != IntPtr.Zero) {
      try {
        StringBuilder sb = new StringBuilder(1024); int size = sb.Capacity;
        if (QueryFullProcessImageName(p, 0, sb, ref size)) { full = sb.ToString(); exe = Path.GetFileName(full).ToLowerInvariant(); }
        if (Elevated(p)) el = "1";
      } finally { CloseHandle(p); }
    }
    string[] r = new string[] { exe, el, full };
    cache[pid] = r; return r;
  }
  // UWP and WinUI apps (Settings, Windows Security) have a top-level frame owned by ApplicationFrameHost; the app itself is a child window's process.
  static string[] RealProc(IntPtr h, uint pid, string[] pi, Dictionary<uint, string[]> cache) {
    if (pi[0] != "applicationframehost.exe") return pi;
    uint found = pid;
    EnumChildWindows(h, delegate (IntPtr c, IntPtr l) { uint cp; GetWindowThreadProcessId(c, out cp); if (cp != 0 && cp != pid) { found = cp; return false; } return true; }, IntPtr.Zero);
    return found == pid ? pi : ProcInfo(found, cache);
  }
  static Dictionary<string, object> Info(IntPtr h, Dictionary<uint, string[]> cache, bool strict) {
    if (h == IntPtr.Zero || !IsWindow(h)) return null;
    int ex = GetWindowLong(h, -20);
    if (strict) {
      if (!IsWindowVisible(h)) return null;
      int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return null;
      if ((ex & 0x80) != 0 && (ex & 0x40000) == 0) return null;
      if (GetWindow(h, 4) != IntPtr.Zero && (ex & 0x40000) == 0) return null;
    }
    int len = GetWindowTextLength(h);
    StringBuilder tb = new StringBuilder(Math.Min(len, 500) + 2);
    GetWindowText(h, tb, tb.Capacity);
    string title = tb.ToString();
    StringBuilder cb = new StringBuilder(256); GetClassName(h, cb, 256);
    string cls = cb.ToString();
    if (strict && (title.Length == 0 || cls == "Progman" || cls == "WorkerW")) return null;
    RECT r;
    if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) GetWindowRect(h, out r);
    uint pid; GetWindowThreadProcessId(h, out pid);
    string[] pi = RealProc(h, pid, ProcInfo(pid, cache), cache);
    return D("id", "0x" + h.ToInt64().ToString("x"), "pid", (int)pid, "exe", pi[0], "path", pi[2], "t", B64(title),
      "x", r.Left, "y", r.Top, "w", r.Right - r.Left, "ht", r.Bottom - r.Top,
      "fg", h == GetForegroundWindow(), "min", IsIconic(h), "el", pi[1] == "1");
  }
  static IntPtr ParseHandle(string id) {
    string s = id.StartsWith("0x") ? id.Substring(2) : id;
    return new IntPtr(Convert.ToInt64(s, 16));
  }
  static bool PasswordFocused() {
    bool result = false;
    Thread t = new Thread(delegate () {
      try {
        Assembly asm = Assembly.Load("UIAutomationClient, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35");
        Type ae = asm.GetType("System.Windows.Automation.AutomationElement");
        object focused = ae.GetProperty("FocusedElement").GetValue(null, null);
        if (focused == null) return;
        object prop = ae.GetField("IsPasswordProperty").GetValue(null);
        MethodInfo m = ae.GetMethod("GetCurrentPropertyValue", new Type[] { prop.GetType() });
        object v = m.Invoke(focused, new object[] { prop });
        result = v is bool && (bool)v;
      } catch (Exception) { result = true; } // the focused element could not be inspected: treat it as a password field (fail closed)
    });
    t.IsBackground = true; t.Start();
    if (!t.Join(1500)) return true; // no answer in time: treat it as a password field (fail closed)
    return result;
  }

  static bool InitDpi() {
    try {
      SetProcessDpiAwarenessContext(new IntPtr(-4));
      return AreDpiAwarenessContextsEqual(GetThreadDpiAwarenessContext(), new IntPtr(-4));
    } catch (Exception) { return false; }
  }

  // ---- screen capture (GDI): a read-only fast path. The whole grab, scale and JPEG encode happen here, so a screenshot costs tens of
  // milliseconds instead of the half second a desktopCapturer round trip takes. Black rectangles (masks, displays that are not shared) are painted
  // before anything leaves this process.
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hwnd);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
  [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr hdcDest, int x, int y, int w, int h, IntPtr hdcSrc, int sx, int sy, int rop);

  static string JpegBase64(Bitmap bmp, int quality) {
    ImageCodecInfo codec = null;
    foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) { if (c.MimeType == "image/jpeg") { codec = c; break; } }
    EncoderParameters ps = new EncoderParameters(1);
    try {
      ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)Math.Max(1, Math.Min(100, quality)));
      using (MemoryStream ms = new MemoryStream()) { bmp.Save(ms, codec, ps); return Convert.ToBase64String(ms.ToArray()); }
    } finally { ps.Dispose(); }
  }

  static Bitmap ScaleBitmap(Bitmap src, int w, int h) {
    if (src.Width == w && src.Height == h) return src;
    Bitmap dst = new Bitmap(w, h, PixelFormat.Format32bppRgb);
    using (Graphics g = Graphics.FromImage(dst)) {
      g.InterpolationMode = InterpolationMode.HighQualityBilinear;
      g.PixelOffsetMode = PixelOffsetMode.Half;
      g.CompositingMode = CompositingMode.SourceCopy;
      g.DrawImage(src, new Rectangle(0, 0, w, h), 0, 0, src.Width, src.Height, GraphicsUnit.Pixel);
    }
    return dst;
  }

  static List<Rectangle> RectList(Dictionary<string, object> a, string key) {
    List<Rectangle> list = new List<Rectangle>();
    object v;
    if (a == null || !a.TryGetValue(key, out v) || v == null) return list;
    foreach (object o in (IEnumerable)v) {
      Dictionary<string, object> d = (Dictionary<string, object>)o;
      list.Add(new Rectangle(I(d, "x", 0), I(d, "y", 0), I(d, "w", 0), I(d, "h", 0)));
    }
    return list;
  }

  // Coarse luminance grid (96x54 cells, 32 levels) hashed with FNV-1a: equal signatures mean nothing visible changed. "!blank" is appended when
  // every sampled pixel is black (a protected or locked screen).
  static string BitmapSignature(Bitmap bmp) {
    int w = bmp.Width, h = bmp.Height;
    BitmapData bd = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
    try {
      int stride = bd.Stride;
      byte[] buf = new byte[Math.Abs(stride) * h];
      Marshal.Copy(bd.Scan0, buf, 0, buf.Length);
      int gw = Math.Min(96, w), gh = Math.Min(54, h);
      uint hash = 2166136261u;
      bool any = false;
      for (int gy = 0; gy < gh; gy++) {
        int y0 = gy * h / gh, y1 = Math.Max(y0 + 1, (gy + 1) * h / gh);
        int sy = Math.Max(1, (y1 - y0) / 6);
        for (int gx = 0; gx < gw; gx++) {
          int x0 = gx * w / gw, x1 = Math.Max(x0 + 1, (gx + 1) * w / gw);
          int sx = Math.Max(1, (x1 - x0) / 6);
          double sum = 0, chroma = 0; int count = 0;
          for (int y = y0; y < y1; y += sy) {
            for (int x = x0; x < x1; x += sx) {
              int i = y * stride + x * 4;
              byte b = buf[i], g = buf[i + 1], r = buf[i + 2];
              if ((b | g | r) != 0) any = true;
              sum += b * 0.114 + g * 0.587 + r * 0.299;
              chroma += r - b;
              count++;
            }
          }
          int level = Math.Min(63, (int)((sum / Math.Max(1, count)) / 4));
          int tint = Math.Min(15, Math.Max(0, (int)Math.Floor((chroma / Math.Max(1, count) + 255) / 32)));
          hash = (hash ^ (uint)(level * 16 + tint)) * 16777619u;
        }
      }
      return gw.ToString() + "x" + gh.ToString() + ":" + hash.ToString("x") + (any ? "" : "!blank");
    } finally { bmp.UnlockBits(bd); }
  }

  static Dictionary<string, object> CaptureScreen(Dictionary<string, object> a) {
    int ax = I(a, "x", 0), ay = I(a, "y", 0), aw = Math.Max(1, I(a, "w", 1)), ah = Math.Max(1, I(a, "h", 1));
    if ((long)aw * ah > 40000000L) throw new OcFail("BAD_ARGUMENT", "The capture area is too large for the native capturer.");
    int ow = Math.Max(1, Math.Min(16384, I(a, "ow", aw))), oh = Math.Max(1, Math.Min(16384, I(a, "oh", ah)));
    int quality = I(a, "q", 70);
    object so; bool sigOnly = a.TryGetValue("sig", out so) && so != null && Convert.ToBoolean(so);
    string unless = S(a, "unless");
    Rectangle area = new Rectangle(ax, ay, aw, ah);
    List<Rectangle> keep = RectList(a, "keep");
    List<Rectangle> masks = RectList(a, "masks");
    if (keep.Count == 0) keep.Add(area);
    using (Bitmap full = new Bitmap(aw, ah, PixelFormat.Format32bppRgb)) {
      using (Graphics g = Graphics.FromImage(full)) {
        g.Clear(Color.Black);
        foreach (Rectangle k in keep) {
          Rectangle hit = Rectangle.Intersect(k, area);
          if (hit.Width <= 0 || hit.Height <= 0) continue;
          // SRCCOPY | CAPTUREBLT: layered (transparent / overlay) windows are included, like on screen.
          IntPtr src = GetDC(IntPtr.Zero);
          IntPtr dst = g.GetHdc();
          try { if (!BitBlt(dst, hit.X - ax, hit.Y - ay, hit.Width, hit.Height, src, hit.X, hit.Y, 0x40CC0020)) throw new OcFail("DRIVER", "The screen could not be copied."); }
          finally { g.ReleaseHdc(dst); ReleaseDC(IntPtr.Zero, src); }
        }
        foreach (Rectangle m in masks) g.FillRectangle(Brushes.Black, m.X - ax, m.Y - ay, m.Width, m.Height);
      }
      Bitmap scaled = ScaleBitmap(full, ow, oh);
      try {
        string sig = BitmapSignature(scaled);
        Dictionary<string, object> r = D("signature", sig, "blank", sig.EndsWith("!blank"), "w", ow, "h", oh);
        if (sigOnly) return r;
        if (unless.Length > 0 && unless == sig) { r["unchanged"] = true; return r; }
        r["b64"] = JpegBase64(scaled, quality);
        int tw = I(a, "tw", 0), th = I(a, "th", 0);
        if (tw > 0 && th > 0) {
          Bitmap t = ScaleBitmap(full, tw, th);
          try { r["tb64"] = JpegBase64(t, I(a, "tq", 55)); r["tw"] = tw; r["th"] = th; }
          finally { if (t != full) t.Dispose(); }
        }
        return r;
      } finally { if (scaled != full) scaled.Dispose(); }
    }
  }

  // ---- SPEC8b-uac-service: transient LocalSystem service lifecycle (compile+verify / create / start / stop / delete / sweep) + the DACL'd pipe.
  static IntPtr UacPipe = IntPtr.Zero;   // pipe SERVER handle
  static IntPtr UacScm = IntPtr.Zero;    // SCM handle while a service exists
  static IntPtr UacSvc = IntPtr.Zero;    // the created service handle
  static string UacServiceName;          // "OcUacSvc_<hex>" we created
  static string UacSecretFile;           // the one-time secret file we wrote
  static string UacWorkDir;              // admin-only directory holding the compiled exe + secret (NOT the portable data root)
  static Thread UacPipeThread; static int UacGen;
  // Held open (read-share only) from the integrity check until the service is deleted: nothing can rewrite, rename or swap the exe under SCM.
  static FileStream UacExeLock;
  static readonly string SVC_PREFIX = "OcUacSvc_";

  static string CscPath() {
    string win = Environment.GetEnvironmentVariable("SystemRoot") ?? "C:\\Windows";
    string x64 = Path.Combine(win, "Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe");
    if (File.Exists(x64)) return x64;
    string x86 = Path.Combine(win, "Microsoft.NET\\Framework\\v4.0.30319\\csc.exe");
    return File.Exists(x86) ? x86 : null;
  }

  static string Sha256File(FileStream fs) {
    fs.Seek(0, SeekOrigin.Begin);
    using (System.Security.Cryptography.SHA256 h = System.Security.Cryptography.SHA256.Create()) {
      byte[] data = new byte[fs.Length]; int got = 0;
      while (got < data.Length) { int n = fs.Read(data, got, data.Length - got); if (n <= 0) break; got += n; }
      return BitConverter.ToString(h.ComputeHash(data, 0, got)).Replace("-", "").ToLowerInvariant();
    }
  }

  // Create a freshly named, admin-only working directory under %SystemRoot%\Temp for the SYSTEM service binary. The DACL is PROTECTED (no
  // inheritance) and grants full control to SYSTEM and BUILTIN\Administrators only, so a non-admin user cannot plant/swap the exe that
  // CreateService will run as LocalSystem. The data root (which may be a world-writable USB drive in portable mode) is never used for this.
  static string CreateSecureWorkDir() {
    string baseDir = Path.Combine(Environment.GetEnvironmentVariable("SystemRoot") ?? "C:\\Windows", "Temp");
    byte[] rnd = new byte[16]; new System.Security.Cryptography.RNGCryptoServiceProvider().GetBytes(rnd);
    string dir = Path.Combine(baseDir, "OcUac-" + BitConverter.ToString(rnd).Replace("-", "").ToLowerInvariant()); // all 16 random bytes: 128 bits
    IntPtr sd; if (!ConvertStringSecurityDescriptorToSecurityDescriptor("D:P(A;;FA;;;SY)(A;;FA;;;BA)", 1, out sd, IntPtr.Zero)) return null;
    IntPtr saPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)));
    SECURITY_ATTRIBUTES sa = new SECURITY_ATTRIBUTES(); sa.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)); sa.lpSecurityDescriptor = sd; sa.bInheritHandle = false; Marshal.StructureToPtr(sa, saPtr, false);
    bool ok;
    try { ok = CreateDirectory(dir, saPtr); } // fails (false) if the name already exists — a 128-bit random name makes squatting infeasible, and we fail closed
    finally { Marshal.FreeHGlobal(saPtr); LocalFree(sd); }
    return ok ? dir : null;
  }

  static void RemoveWorkDir() {
    if (UacWorkDir == null) return;
    try { if (Directory.Exists(UacWorkDir)) Directory.Delete(UacWorkDir, true); } catch (Exception) { /* best effort; a stale dir is swept next launch */ }
    UacWorkDir = null;
  }

  // Verify <source> hashes to exactly what the app generated, then compile a COPY of it to <admin-only dir>\ocUacSvc.exe. The source is read
  // under a FileShare.Read handle and the verified bytes are what we compile (so a swap of the source file on the data root between hash and
  // compile cannot take effect). The compiled exe is then locked (FileShare.Read) and re-hashed through that locked handle to prove the bytes
  // CreateService runs are the bytes csc produced — closing any compile->lock swap window on top of the directory DACL.
  static string CompileWorker(string source, string sha256) {
    if (string.IsNullOrEmpty(source) || string.IsNullOrEmpty(sha256) || sha256.Length != 64) return null;
    if (!string.Equals(Path.GetFileName(source), "ocUacSvc.cs", StringComparison.OrdinalIgnoreCase)) return null;
    byte[] verified;
    try {
      using (FileStream src = new FileStream(source, FileMode.Open, FileAccess.Read, FileShare.Read)) {
        verified = new byte[src.Length]; int got = 0;
        while (got < verified.Length) { int n = src.Read(verified, got, verified.Length - got); if (n <= 0) break; got += n; }
        if (got != verified.Length) return null;
      }
    } catch (Exception) { return null; }
    string actual;
    using (System.Security.Cryptography.SHA256 h = System.Security.Cryptography.SHA256.Create())
      actual = BitConverter.ToString(h.ComputeHash(verified)).Replace("-", "").ToLowerInvariant();
    if (!string.Equals(actual, sha256, StringComparison.OrdinalIgnoreCase)) return null; // the UAC worker source was modified; refusing to run it
    string csc = CscPath();
    if (csc == null) return null;
    string dir = CreateSecureWorkDir();
    if (dir == null) return null;
    UacWorkDir = dir;
    string secureSource = Path.Combine(dir, "ocUacSvc.cs");
    string exe = Path.Combine(dir, "ocUacSvc.exe");
    try { File.WriteAllBytes(secureSource, verified); } catch (Exception) { RemoveWorkDir(); return null; }
    string args = "/nologo /target:exe /platform:anycpu \"/out:" + exe + "\" /reference:System.ServiceProcess.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll \"" + secureSource + "\"";
    System.Diagnostics.ProcessStartInfo psi = new System.Diagnostics.ProcessStartInfo(csc, args);
    psi.UseShellExecute = false; psi.CreateNoWindow = true; psi.RedirectStandardError = true; psi.RedirectStandardOutput = true;
    System.Diagnostics.Process p = System.Diagnostics.Process.Start(psi);
    p.WaitForExit(20000);
    if (!p.HasExited) { try { p.Kill(); } catch (Exception) { } RemoveWorkDir(); return null; }
    if (p.ExitCode != 0 || !File.Exists(exe)) { RemoveWorkDir(); return null; }
    string afterCompile;
    try { using (FileStream f = new FileStream(exe, FileMode.Open, FileAccess.Read, FileShare.Read)) afterCompile = Sha256File(f); }
    catch (Exception) { RemoveWorkDir(); return null; }
    // Hold the exe open (read-share only) for the service's whole life and confirm the locked bytes match what csc just wrote.
    try { UacExeLock = new FileStream(exe, FileMode.Open, FileAccess.Read, FileShare.Read); } catch (Exception) { RemoveWorkDir(); return null; }
    if (!string.Equals(Sha256File(UacExeLock), afterCompile, StringComparison.Ordinal)) { try { UacExeLock.Dispose(); } catch (Exception) { } UacExeLock = null; RemoveWorkDir(); return null; }
    return exe;
  }

  static Dictionary<string, object> UacServiceStart(string source, string secret, string sha256) {
    UacServiceSweep();      // clear any crash leftovers first
    UacServiceStopInner();  // never two at once
    string exe = CompileWorker(source, sha256);
    if (exe == null) return D("ok", false, "reason", "could not compile or verify the UAC worker (csc missing, the source hash did not match, or the secure working directory could not be created); refusing to run it");
    string dir = UacWorkDir; // the admin-only working dir CompileWorker created — the secret lives here too, never on the (portable) data root
    byte[] rnd = new byte[16]; new System.Security.Cryptography.RNGCryptoServiceProvider().GetBytes(rnd);
    string tag = BitConverter.ToString(rnd).Replace("-", "").ToLowerInvariant();
    string name = SVC_PREFIX + tag.Substring(0, 16);
    string pipe = "\\\\.\\pipe\\opencursor-uac-" + tag;
    // DACL: SYSTEM + BUILTIN\Administrators full control only. A filtered same-user token has Administrators deny-only, so a non-elevated same-user process cannot connect.
    IntPtr sd; if (!ConvertStringSecurityDescriptorToSecurityDescriptor("D:(A;;GA;;;SY)(A;;GA;;;BA)", 1, out sd, IntPtr.Zero)) return D("ok", false, "reason", "could not build the pipe security descriptor");
    IntPtr saPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)));
    SECURITY_ATTRIBUTES sa = new SECURITY_ATTRIBUTES(); sa.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)); sa.lpSecurityDescriptor = sd; sa.bInheritHandle = false; Marshal.StructureToPtr(sa, saPtr, false);
    IntPtr server;
    try { server = CreateNamedPipe(pipe, 0x00000003 /* PIPE_ACCESS_DUPLEX */, 0x00000006 /* PIPE_TYPE_MESSAGE|PIPE_READMODE_MESSAGE */ | 0x00000008 /* PIPE_REJECT_REMOTE_CLIENTS */, 1, 1 << 20, 1 << 20, 0, saPtr); }
    finally { Marshal.FreeHGlobal(saPtr); LocalFree(sd); }
    if (server == IntPtr.Zero || server.ToInt64() == -1) return D("ok", false, "reason", "CreateNamedPipe failed " + Marshal.GetLastWin32Error());
    UacPipe = server;
    // The secret goes to a file (ACL'd by the per-user dir), never on the command line; the worker reads it then deletes it.
    string secretFile = Path.Combine(dir, "uac-" + tag + ".secret");
    try { File.WriteAllText(secretFile, secret); } catch (Exception e) { UacServiceStopInner(); return D("ok", false, "reason", "cannot write the secret file: " + e.Message); }
    UacSecretFile = secretFile;
    IntPtr scm = OpenSCManager(null, null, 0x0002 /* SC_MANAGER_CREATE_SERVICE */ | 0x0001 /* SC_MANAGER_CONNECT */);
    if (scm == IntPtr.Zero) { UacServiceStopInner(); return D("ok", false, "reason", "OpenSCManager failed " + Marshal.GetLastWin32Error()); }
    UacScm = scm;
    string bin = "\"" + exe + "\" service \"" + pipe + "\" \"" + secretFile + "\"";
    // DEMAND_START + ERROR_IGNORE, no FailureActions: a reboot never resurrects it.
    IntPtr svc = CreateService(scm, name, name, 0x0001 /* QUERY_CONFIG */ | 0x0004 /* QUERY_STATUS */ | 0x0010 /* START */ | 0x0020 /* STOP */ | 0x00010000 /* DELETE */, 0x10 /* WIN32_OWN_PROCESS */, 0x3 /* DEMAND_START */, 0x0 /* ERROR_IGNORE */, bin, null, IntPtr.Zero, null, null, null);
    if (svc == IntPtr.Zero) { int err = Marshal.GetLastWin32Error(); UacServiceStopInner(); return D("ok", false, "reason", "CreateService failed " + err); }
    UacSvc = svc; UacServiceName = name;
    if (!StartService(svc, 0, null)) { int err = Marshal.GetLastWin32Error(); UacServiceStopInner(); return D("ok", false, "reason", "StartService failed " + err); }
    // Accept the worker's pipe connection and relay its lines over our own stdout, in the background (so this op returns promptly; the app waits for the worker's {"ready"} line).
    int gen = ++UacGen;
    UacPipeThread = new Thread(delegate () {
      bool ok = ConnectNamedPipe(server, IntPtr.Zero) || Marshal.GetLastWin32Error() == 535 /* ERROR_PIPE_CONNECTED */;
      if (!ok) { if (gen == UacGen) Write(D("uac", "exit")); return; }
      PumpPipe(server, gen);
    });
    UacPipeThread.IsBackground = true; UacPipeThread.Start();
    return D("ok", true, "pid", 0, "service", name);
  }

  /** Reads the worker's pipe output and forwards each line to our own stdout, tagged so the app's client can tell it apart from a normal reply. */
  static void PumpPipe(IntPtr pipe, int gen) {
    byte[] buf = new byte[1 << 16]; StringBuilder acc = new StringBuilder();
    while (gen == UacGen) {
      int n;
      if (!ReadFile(pipe, buf, buf.Length, out n, IntPtr.Zero) || n <= 0) break;
      acc.Append(Encoding.UTF8.GetString(buf, 0, n));
      int nl;
      while ((nl = acc.ToString().IndexOf('\n')) >= 0) {
        string line = acc.ToString(0, nl).TrimEnd('\r'); acc.Remove(0, nl + 1);
        if (line.Length > 0) Write(D("uac", "line", "line", line));
      }
    }
    if (gen == UacGen) Write(D("uac", "exit"));
  }

  static void UacSend(string line) {
    if (UacPipe == IntPtr.Zero) return;
    byte[] bytes = Encoding.UTF8.GetBytes(line + "\n");
    int written; WriteFile(UacPipe, bytes, bytes.Length, out written, IntPtr.Zero);
  }

  static Dictionary<string, object> UacServiceStop() { UacServiceStopInner(); return D("ok", true); }

  // Stop + delete the service, close the pipe, delete the secret, drop the exe lock. Idempotent. The worker self-exits when the pipe closes.
  static void UacServiceStopInner() {
    UacGen++;
    if (UacSvc != IntPtr.Zero) {
      SERVICE_STATUS st = new SERVICE_STATUS();
      try { ControlService(UacSvc, 1 /* SERVICE_CONTROL_STOP */, ref st); } catch (Exception) { }
      for (int i = 0; i < 30; i++) { if (!ServiceRunning(UacSvc)) break; Thread.Sleep(100); }
      try { DeleteService(UacSvc); } catch (Exception) { }
      CloseServiceHandle(UacSvc); UacSvc = IntPtr.Zero;
    }
    if (UacScm != IntPtr.Zero) { CloseServiceHandle(UacScm); UacScm = IntPtr.Zero; }
    if (UacPipe != IntPtr.Zero) { CloseHandle(UacPipe); UacPipe = IntPtr.Zero; }
    if (UacSecretFile != null) { try { if (File.Exists(UacSecretFile)) File.Delete(UacSecretFile); } catch (Exception) { } UacSecretFile = null; }
    if (UacExeLock != null) { try { UacExeLock.Dispose(); } catch (Exception) { } UacExeLock = null; }
    RemoveWorkDir(); // delete the admin-only directory (exe + source copy) once the lock is dropped
    UacServiceName = null;
  }

  static bool ServiceRunning(IntPtr svc) {
    int size = 36; IntPtr buf = Marshal.AllocHGlobal(size);
    try { int needed; if (!QueryServiceStatusEx(svc, 0, buf, size, out needed)) return false; return Marshal.ReadInt32(buf, 4) != 1 /* SERVICE_STOPPED */; }
    finally { Marshal.FreeHGlobal(buf); }
  }

  // Crash sweep (SPEC8b-uac-service §1.6): any service whose name begins OcUacSvc_ is by definition one of ours and demand-start, so stop + delete each.
  static Dictionary<string, object> UacServiceSweep() {
    IntPtr scm = OpenSCManager(null, null, 0x0004 /* SC_MANAGER_ENUMERATE_SERVICE */ | 0x0001 /* SC_MANAGER_CONNECT */);
    if (scm == IntPtr.Zero) return D("ok", true, "swept", 0);
    int swept = 0;
    try {
      int size = 1 << 18; IntPtr buf = Marshal.AllocHGlobal(size);
      try {
        int stride = Marshal.SizeOf(typeof(ENUM_SERVICE_STATUS_PROCESS));
        int resume = 0;
        // EnumServicesStatusEx returns only as many entries as fit the buffer and signals ERROR_MORE_DATA (234) with a nonzero resume handle when
        // more remain. Loop on resume so a machine with many services does not hide (and so fail to sweep) our leftover transient services.
        for (int guard = 0; guard < 4096; guard++) {
          int needed, count;
          bool done = EnumServicesStatusEx(scm, 0, 0x30 /* SERVICE_WIN32 */, 0x3 /* SERVICE_STATE_ALL */, buf, size, out needed, out count, ref resume, null);
          int err = done ? 0 : Marshal.GetLastWin32Error();
          for (int i = 0; i < count; i++) {
            ENUM_SERVICE_STATUS_PROCESS e = (ENUM_SERVICE_STATUS_PROCESS)Marshal.PtrToStructure(new IntPtr(buf.ToInt64() + i * stride), typeof(ENUM_SERVICE_STATUS_PROCESS));
            if (e.lpServiceName == null || !e.lpServiceName.StartsWith(SVC_PREFIX, StringComparison.OrdinalIgnoreCase)) continue;
            IntPtr svc = OpenService(scm, e.lpServiceName, 0x0020 /* STOP */ | 0x00010000 /* DELETE */ | 0x0004 /* QUERY_STATUS */);
            if (svc == IntPtr.Zero) continue;
            SERVICE_STATUS st = new SERVICE_STATUS();
            try { ControlService(svc, 1, ref st); } catch (Exception) { }
            try { if (DeleteService(svc)) swept++; } catch (Exception) { }
            CloseServiceHandle(svc);
          }
          if (done || err != 234 /* ERROR_MORE_DATA */ || resume == 0) break;
        }
      } finally { Marshal.FreeHGlobal(buf); }
    } finally { CloseServiceHandle(scm); }
    // Also delete any admin-only work directories a crashed run left behind (their exe may still be locked by an orphan service: best effort).
    try {
      string baseDir = Path.Combine(Environment.GetEnvironmentVariable("SystemRoot") ?? "C:\\Windows", "Temp");
      if (Directory.Exists(baseDir)) foreach (string d in Directory.GetDirectories(baseDir, "OcUac-*")) {
        if (d == UacWorkDir) continue;
        try {
          // Only what a crashed run of ours could have left: never follow a reparse point, and never delete a look-alike that Administrators / SYSTEM do not own.
          DirectoryInfo info = new DirectoryInfo(d);
          if ((info.Attributes & FileAttributes.ReparsePoint) != 0) continue;
          System.Security.Principal.IdentityReference owner = info.GetAccessControl().GetOwner(typeof(System.Security.Principal.SecurityIdentifier));
          if (!(owner.Equals(new System.Security.Principal.SecurityIdentifier(System.Security.Principal.WellKnownSidType.BuiltinAdministratorsSid, null)) || owner.Equals(new System.Security.Principal.SecurityIdentifier(System.Security.Principal.WellKnownSidType.LocalSystemSid, null)))) continue;
          Directory.Delete(d, true);
        } catch (Exception) { }
      }
    } catch (Exception) { }
    return D("ok", true, "swept", swept);
  }

  // ---- dispatch
  static Dictionary<string, object> Handle(string op, Dictionary<string, object> a) {
    switch (op) {
      case "hello": return D("v", 1, "elevated", Elevated(GetCurrentProcess()));
      case "cursor": { POINT p; GetCursorPos(out p); return D("x", p.X, "y", p.Y); }
      case "move": Move(I(a, "x", 0), I(a, "y", 0)); return D();
      case "glide": Glide(I(a, "x", 0), I(a, "y", 0), Math.Max(0, Math.Min(2000, I(a, "ms", 0)))); return D();
      case "button": {
        string b = S(a, "b"); string act = S(a, "act"); int n = Math.Max(1, Math.Min(3, I(a, "n", 1)));
        if (act == "down") Button(b, false);
        else if (act == "up") Button(b, true);
        else { for (int i = 0; i < n; i++) { Button(b, false); Wait(12); Button(b, true); if (i + 1 < n) Wait(40); } }
        return D();
      }
      case "drag": {
        string b = S(a, "b"); int ms = Math.Max(0, Math.Min(5000, I(a, "ms", 300)));
        int x0 = I(a, "x0", 0), y0 = I(a, "y0", 0), x1 = I(a, "x1", 0), y1 = I(a, "y1", 0);
        Glide(x0, y0, 60); Wait(40);
        Button(b, false);
        try {
          Wait(40);
          int steps = Math.Max(1, ms / 10);
          for (int i = 1; i <= steps; i++) {
            double t = (double)i / steps; t = t * t * (3 - 2 * t);
            Move(x0 + (int)Math.Round((x1 - x0) * t), y0 + (int)Math.Round((y1 - y0) * t));
            Wait(10);
          }
          Move(x1, y1); Wait(40);
        } finally { Button(b, true); }
        return D();
      }
      case "wheel": {
        List<INPUT> l = new List<INPUT>();
        int dy = I(a, "dy", 0), dx = I(a, "dx", 0);
        if (dy != 0) l.Add(MouseEvent(0x0800, -dy * 120));
        if (dx != 0) l.Add(MouseEvent(0x1000, dx * 120));
        Send(l); return D();
      }
      case "type": TypeText(Encoding.UTF8.GetString(Convert.FromBase64String(S(a, "b64"))), Math.Max(0, Math.Min(100, I(a, "delay", 0)))); return D();
      case "keys": {
        List<int> vks = new List<int>();
        foreach (object o in (IEnumerable)a["vks"]) vks.Add(Convert.ToInt32(o));
        string act = S(a, "act");
        if (act == "down") KeyBatch(vks, false);
        else if (act == "up") KeyBatch(vks, true);
        else {
          KeyBatch(vks, false);
          try { Wait(20); } finally { List<int> rev = new List<int>(vks); rev.Reverse(); KeyBatch(rev, true); }
        }
        return D();
      }
      case "releaseAll": ReleaseAll(); return D();
      case "windows": {
        List<IntPtr> hs = new List<IntPtr>();
        EnumWindows(delegate (IntPtr h, IntPtr l) { hs.Add(h); return true; }, IntPtr.Zero);
        Dictionary<uint, string[]> cache = new Dictionary<uint, string[]>();
        List<object> list = new List<object>();
        foreach (IntPtr h in hs) { Dictionary<string, object> d = Info(h, cache, true); if (d != null) list.Add(d); if (list.Count >= 200) break; }
        return D("windows", list);
      }
      case "windowAt": {
        POINT p; p.X = I(a, "x", 0); p.Y = I(a, "y", 0);
        IntPtr h = WindowFromPoint(p);
        if (h != IntPtr.Zero) { IntPtr root = GetAncestor(h, 2); if (root != IntPtr.Zero) h = root; }
        Dictionary<string, object> d = Info(h, new Dictionary<uint, string[]>(), false);
        return D("window", d);
      }
      case "foreground": return D("window", Info(GetForegroundWindow(), new Dictionary<uint, string[]>(), false));
      case "focus": {
        IntPtr h = ParseHandle(S(a, "id"));
        if (!IsWindow(h)) throw new OcFail("NOT_FOUND", "That window no longer exists.");
        if (IsIconic(h)) ShowWindow(h, 9);
        uint pid; uint fgThread = GetWindowThreadProcessId(GetForegroundWindow(), out pid); uint me = GetCurrentThreadId();
        bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
        BringWindowToTop(h); SetForegroundWindow(h);
        if (attached) AttachThreadInput(me, fgThread, false);
        for (int i = 0; i < 14; i++) { if (GetForegroundWindow() == h) return D("fg", true); Wait(25); }
        return D("fg", false);
      }
      case "capture": return CaptureScreen(a);
      case "focusedPassword": return D("password", PasswordFocused());
      case "desktopState": {
        IntPtr d = OpenInputDesktop(0, false, 0x100);
        if (d == IntPtr.Zero) return D("secure", true);
        CloseDesktop(d); return D("secure", false);
      }
      case "uacServiceStart": return UacServiceStart(S(a, "source"), S(a, "secret"), S(a, "sha256"));
      case "uacServiceStop": return UacServiceStop();
      case "uacServiceSweep": return UacServiceSweep();
      case "uacSend": UacSend(S(a, "line")); return D();
      default: throw new OcFail("BAD_ARGUMENT", "unknown op " + op);
    }
  }

  static bool IsInputOp(string op) {
    switch (op) { case "move": case "glide": case "button": case "drag": case "wheel": case "type": case "keys": case "focus": return true; default: return false; }
  }

  static void Reply(object id, Dictionary<string, object> body) { body["id"] = id; body["ok"] = true; Write(body); }
  static void Fail(object id, string code, string msg) { Write(D("id", id, "ok", false, "code", code, "error", msg)); }

  public static void Run() {
    Out = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
    Out.AutoFlush = true; Out.NewLine = "\n";
    bool dpi = InitDpi();
    // Crash sweep: delete any transient UAC service a previous (crashed) run left behind before we might create a new one.
    try { UacServiceSweep(); } catch (Exception) { }
    Write(D("ready", true, "v", 1, "elevated", Elevated(GetCurrentProcess()), "dpi", dpi));
    BlockingCollection<Dictionary<string, object>> queue = new BlockingCollection<Dictionary<string, object>>();
    Thread reader = new Thread(delegate () {
      JavaScriptSerializer ser = new JavaScriptSerializer();
      try {
        // Console.In, not a new reader on the raw stream: the PowerShell bootstrap already read the script from the first stdin line through it,
        // and both must share one buffer (requests are ASCII-only, so the console input code page does not matter).
        string line;
        while ((line = Console.In.ReadLine()) != null) {
          if (line.Length == 0) continue;
          Dictionary<string, object> m;
          try { m = (Dictionary<string, object>)ser.DeserializeObject(line); } catch (Exception) { continue; }
          if (S(m, "op") == "abort") { Aborted = true; ReleaseAll(); Reply(m.ContainsKey("id") ? m["id"] : null, D()); continue; }
          queue.Add(m);
        }
      } catch (Exception) { }
      queue.CompleteAdding();
    });
    reader.IsBackground = true; reader.Start();
    foreach (Dictionary<string, object> m in queue.GetConsumingEnumerable()) {
      object id = m.ContainsKey("id") ? m["id"] : null;
      string op = S(m, "op");
      if (op == "quit") { ReleaseAll(); UacServiceStopInner(); Reply(id, D()); break; }
      // An abort is a latch: input stays refused until the host starts a new session ("reset"), so a stop that lands between two requests still wins.
      if (op == "reset") { Aborted = false; Reply(id, D()); continue; }
      if (Aborted && IsInputOp(op)) { Fail(id, "STOPPED", "stopped"); continue; }
      try {
        Dictionary<string, object> a = m.ContainsKey("a") ? m["a"] as Dictionary<string, object> : null;
        Reply(id, Handle(op, a));
      }
      catch (OcAbort) { ReleaseAll(); Fail(id, "STOPPED", "stopped"); }
      catch (OcFail f) { Fail(id, f.Code, f.Message); }
      catch (Exception e) { Fail(id, "DRIVER", e.GetType().Name + ": " + e.Message); }
    }
    ReleaseAll();
  }
}
`;

/** The full .ps1 text. The C# lives in a literal here-string (nothing is expanded). */
export function helperScript(): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Web.Extensions",
    "Add-Type -AssemblyName System.Drawing",
    "Add-Type -ReferencedAssemblies System.Web.Extensions,System.Drawing -TypeDefinition @'",
    HELPER_CSHARP.trim(),
    "'@",
    "[OcHelper]::Run()",
    "exit 0",
    "",
  ].join("\r\n");
}

// ---------------------------------------------------------------------------------------------------
// Node client
// ---------------------------------------------------------------------------------------------------

export interface ChildLike {
  pid?: number;
  stdin: { write(chunk: string, cb?: (error?: Error | null) => void): unknown; end(): unknown; on?(event: string, listener: (...args: unknown[]) => void): unknown };
  stdout: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown; setEncoding?(encoding: string): unknown };
  stderr: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown; setEncoding?(encoding: string): unknown };
  on(event: "exit" | "error" | "close", listener: (...args: unknown[]) => void): unknown;
  kill(signal?: NodeJS.Signals | number): unknown;
}
export type SpawnFn = (file: string, args: string[]) => ChildLike;

export interface ReadyInfo { v: number; elevated: boolean; dpi: boolean }
export interface RequestOptions { timeoutMs?: number; idempotent?: boolean }

/**
 * Constant PowerShell bootstrap: reads the helper script from the first stdin line (UTF-8, base64) and runs it from memory, so no .ps1 file
 * is ever written or reopened. Passed as -EncodedCommand (UTF-16LE base64). The script's own request loop reads the following stdin lines
 * through the same [Console]::In reader (see OcHelper.Run), so no buffered input is lost between the two.
 */
export const HELPER_BOOTSTRAP = "$l=[Console]::In.ReadLine();$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($l));& ([scriptblock]::Create($s))";
export const HELPER_BOOTSTRAP_ENCODED = Buffer.from(HELPER_BOOTSTRAP, "utf16le").toString("base64");

export interface HelperClientOptions {
  /** Per-user directory (never world-writable) the host keeps its computer-use files in; the helper script itself is no longer written there. */
  dir: string;
  script?: string;
  spawn: SpawnFn;
  powershell: string;
  readyTimeoutMs?: number;
  /** Used to kill the whole tree when the child ignores quit. */
  killTree?(pid: number): void;
}

const MAX_LINE = 4 * 1024 * 1024;
const CODES = new Set<string>(["UNSUPPORTED", "PERMISSION", "DRIVER", "TIMEOUT", "STOPPED", "BAD_VIEW", "NOT_FOUND", "BLOCKED", "BUSY", "ELEVATED", "SECURE_DESKTOP", "BAD_ARGUMENT"]);

/** JSON for the helper: ASCII only, one line. */
export function encodeRequest(id: number, op: string, a: Record<string, unknown> | undefined): string {
  const json = JSON.stringify(a === undefined ? { id, op } : { id, op, a });
  return json.replace(/[\u007f-￿]/g, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`) + "\n";
}

/** Splits a stream into complete lines, keeping the partial tail. Returns null on overflow. */
export function splitLines(buffer: string, chunk: string): { lines: string[]; rest: string } | null {
  const text = buffer + chunk;
  const parts = text.split("\n");
  const rest = parts.pop() ?? "";
  if (rest.length > MAX_LINE || parts.some(line => line.length > MAX_LINE)) return null;
  return { lines: parts.map(line => line.replace(/\r$/, "")).filter(Boolean), rest };
}

interface Pending { resolve(value: Record<string, unknown>): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }

export class HelperClient {
  restarts = 0;
  lastError?: string;
  info?: ReadyInfo;
  private child?: ChildLike;
  private starting?: Promise<ReadyInfo>;
  private buffer = "";
  private stderrTail = "";
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private chain: Promise<unknown> = Promise.resolve();
  private disposed = false;
  private spawned = 0;
  /** SPEC8b-uac-service: lines forwarded from the SYSTEM worker over the transient service's named pipe ("uacServiceStart"/"uacSend"), and its exit. */
  private uacLineCb?: (line: string) => void;
  private uacExitCb?: () => void;

  constructor(private readonly options: HelperClientOptions) {}

  setUacListeners(onLine?: (line: string) => void, onExit?: () => void): void { this.uacLineCb = onLine; this.uacExitCb = onExit; }

  get running(): boolean { return !!this.child; }

  async ensure(): Promise<ReadyInfo> {
    if (this.disposed) throw new ComputerError("DRIVER", "The input helper was shut down.");
    if (this.child && this.info) return this.info;
    return this.starting ??= this.start().finally(() => { this.starting = undefined; });
  }

  private async start(): Promise<ReadyInfo> {
    const script = this.options.script ?? helperScript();
    if (this.disposed) throw new ComputerError("DRIVER", "The input helper was shut down.");
    // The script never touches the disk: PowerShell starts a constant bootstrap and reads the script from the first stdin line, so there is no file
    // a same-user process could swap between a check and the launch. The directory is still created: the UAC worker source is written there.
    await fs.mkdir(this.options.dir, { recursive: true, mode: 0o700 });
    if (this.disposed) throw new ComputerError("DRIVER", "The input helper was shut down.");
    const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", HELPER_BOOTSTRAP_ENCODED];
    let child: ChildLike;
    try { child = this.options.spawn(this.options.powershell, args); }
    catch (error) { throw this.fail(`Cannot start PowerShell: ${error instanceof Error ? error.message : String(error)}`); }
    this.child = child;
    this.spawned++;
    if (this.spawned > 1) this.restarts++;
    this.buffer = "";
    this.stderrTail = "";
    child.stdout.setEncoding?.("utf8");
    child.stderr.setEncoding?.("utf8");
    child.stdin.on?.("error", () => { /* handled by exit */ });
    // The script is the first stdin line (UTF-8 as base64, one line); the bootstrap reads it with [Console]::In.ReadLine(), and the helper's request loop reads the rest from the same reader.
    try { child.stdin.write(Buffer.from(script, "utf8").toString("base64") + "\n"); }
    catch (error) { this.kill(child); throw this.fail(`Cannot start PowerShell: ${error instanceof Error ? error.message : String(error)}`); }
    return new Promise<ReadyInfo>((resolve, reject) => {
      const timer = setTimeout(() => { this.kill(child); reject(this.fail(`The input helper did not start within ${(this.options.readyTimeoutMs ?? 10_000) / 1000}s. ${this.stderrTail.slice(0, 300)}`.trim())); }, this.options.readyTimeoutMs ?? 10_000);
      timer.unref?.();
      let ready = false;
      child.stdout.on("data", chunk => {
        if (this.child !== child) return;
        const split = splitLines(this.buffer, typeof chunk === "string" ? chunk : chunk.toString("utf8"));
        if (!split) { this.kill(child); return; }
        this.buffer = split.rest;
        for (const line of split.lines) {
          let message: Record<string, unknown>;
          try { message = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
          if (!ready && message.ready === true) {
            ready = true;
            clearTimeout(timer);
            this.info = { v: Number(message.v) || 0, elevated: message.elevated === true, dpi: message.dpi === true };
            resolve(this.info);
          } else if (typeof message.id === "number") this.settle(message.id, message);
          else if (message.uac === "line" && typeof message.line === "string") this.uacLineCb?.(message.line);
          else if (message.uac === "exit") this.uacExitCb?.();
        }
      });
      child.stderr.on("data", chunk => { this.stderrTail = (this.stderrTail + (typeof chunk === "string" ? chunk : chunk.toString("utf8"))).slice(-4096); });
      const gone = (reason: string) => {
        if (this.child === child) { this.child = undefined; this.info = undefined; }
        if (!ready) { clearTimeout(timer); reject(this.fail(`${reason} ${this.stderrTail.slice(0, 300)}`.trim())); }
        this.rejectAll(new ComputerError("DRIVER", `The input helper exited (${reason}).`));
      };
      child.on("exit", code => gone(`exit code ${String(code)}`));
      child.on("error", error => gone(error instanceof Error ? error.message : String(error)));
    });
  }

  private fail(message: string): ComputerError {
    this.lastError = message;
    return new ComputerError("DRIVER", message);
  }

  private settle(id: number, message: Record<string, unknown>): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    if (message.ok === true) entry.resolve(message);
    else {
      const code = typeof message.code === "string" && CODES.has(message.code) ? message.code as ComputerErrorCode : "DRIVER";
      entry.reject(new ComputerError(code, typeof message.error === "string" ? message.error : "input helper error"));
    }
  }

  private rejectAll(error: Error): void {
    for (const [id, entry] of [...this.pending]) { this.pending.delete(id); clearTimeout(entry.timer); entry.reject(error); }
  }

  private kill(child: ChildLike): void {
    if (this.child === child) { this.child = undefined; this.info = undefined; }
    try { child.kill(); } catch { /* already gone */ }
    if (child.pid && this.options.killTree) { try { this.options.killTree(child.pid); } catch { /* best effort */ } }
  }

  /** One request at a time; the previous request's failure never poisons the queue. */
  request<T extends Record<string, unknown> = Record<string, unknown>>(op: string, a?: Record<string, unknown>, options: RequestOptions = {}): Promise<T> {
    const run = () => this.exec(op, a, options, 0) as Promise<T>;
    const promise = this.chain.then(run, run);
    this.chain = promise.catch(() => undefined);
    return promise;
  }

  private async exec(op: string, a: Record<string, unknown> | undefined, options: RequestOptions, attempt: number): Promise<Record<string, unknown>> {
    await this.ensure();
    const child = this.child;
    if (!child) throw new ComputerError("DRIVER", "The input helper is not running.");
    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? 5000;
    try {
      return await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          this.kill(child);
          reject(new ComputerError("TIMEOUT", `The input helper did not answer "${op}" within ${Math.round(timeoutMs / 1000)}s and was restarted.`));
        }, timeoutMs);
        timer.unref?.();
        this.pending.set(id, { resolve, reject, timer });
        child.stdin.write(encodeRequest(id, op, a), error => {
          if (!error) return;
          if (this.child === child) { this.child = undefined; this.info = undefined; }
          this.settle(id, { ok: false, code: "DRIVER", error: `The input helper exited (${error.message})` });
        });
      });
    } catch (error) {
      const retriable = options.idempotent && attempt === 0 && error instanceof ComputerError && (error.code === "TIMEOUT" || (error.code === "DRIVER" && /exited/.test(error.message)));
      if (retriable) return this.exec(op, a, options, 1);
      throw error;
    }
  }

  /** Clears the helper's abort latch (a new control session starts). */
  async reset(): Promise<void> {
    if (!this.child) return;
    await this.request("reset", undefined, { timeoutMs: 3000 }).catch(() => undefined);
  }

  /** Out of band: interrupts the helper's current long operation and releases input. */
  abort(): void {
    const child = this.child;
    if (!child) return;
    const id = this.nextId++;
    try { child.stdin.write(encodeRequest(id, "abort", undefined)); } catch { /* helper already gone */ }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const child = this.child;
    this.rejectAll(new ComputerError("STOPPED", "The input helper was shut down."));
    if (child) {
      const exited = new Promise<void>(resolve => { child.on("exit", () => resolve()); child.on("error", () => resolve()); });
      try { child.stdin.write(encodeRequest(this.nextId++, "quit", undefined)); child.stdin.end(); } catch { /* ignore */ }
      const timer = new Promise<void>(resolve => { const t = setTimeout(resolve, 600); t.unref?.(); });
      await Promise.race([exited, timer]);
      this.kill(child);
    }
    this.child = undefined;
    this.info = undefined;
  }
}
