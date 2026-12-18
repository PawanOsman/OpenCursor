/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// oc-askpass.exe: the program ssh starts (SSH_ASKPASS) on Windows in the packaged desktop app.
//
// Why a separate program: the app's Electron fuses runAsNode and enableNodeOptionsEnvironmentVariable are off, so the app
// executable cannot run a helper script as node. It cannot answer itself either: on Windows every Electron main process writes
// a line break to standard output before any JavaScript runs, and ssh keeps only the first line of what its askpass program
// prints, so the answer would always be empty. A .cmd/.bat launcher is not an option (cmd.exe would re-parse the prompt, which
// the server partly chooses).
//
// What it does, and nothing else: read the pipe name and the one-time token from the environment, send the prompt (its command
// line arguments, never interpreted) to the app's prompt bridge as one JSON line, print the answer and exit.
// Exit codes: 0 answer printed, 1 no answer (cancelled, refused, bridge gone, any error), 2 the environment does not name one
// of the app's own pipes. Same protocol as HELPER_JS in packages/core/src/remote/askpass.ts.
//
// Plain C# 5 against .NET Framework 4 (part of every Windows 10/11), so the csc.exe that ships with Windows builds it:
// see buildHelper.cjs. Built as a window-less program (winexe): no console window can flash.

using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Text.RegularExpressions;

internal static class OcAskpass
{
    private const int MaxReply = 512 * 1024;

    private static int Main(string[] args)
    {
        try
        {
            AppDomain.CurrentDomain.UnhandledException += delegate { Environment.Exit(1); };
            string pipe = Environment.GetEnvironmentVariable("OC_ASKPASS_PIPE");
            string token = Environment.GetEnvironmentVariable("OC_ASKPASS_TOKEN");
            if (pipe == null || token == null) return 2;
            // Only a pipe the app creates, named the way the app names it: this program connects nowhere else.
            Match name = Regex.Match(pipe, @"\A\\\\\.\\pipe\\(oc-askpass-[0-9a-f]{12})\z");
            if (!name.Success || !Regex.IsMatch(token, @"\A[0-9a-f]{36}\z")) return 2;
            string prompt = string.Join(" ", args);
            byte[] reply;
            using (NamedPipeClientStream client = new NamedPipeClientStream(".", name.Groups[1].Value, PipeDirection.InOut, PipeOptions.None))
            {
                client.Connect(5000);
                byte[] request = new UTF8Encoding(false).GetBytes("{\"token\":\"" + token + "\",\"prompt\":" + Quote(prompt) + "}\n");
                client.Write(request, 0, request.Length);
                client.Flush();
                reply = ReadLine(client);
            }
            if (reply == null) return 1;
            string answer = Answer(new UTF8Encoding(false).GetString(reply));
            Array.Clear(reply, 0, reply.Length);
            if (answer == null) return 1;
            byte[] output = new UTF8Encoding(false).GetBytes(answer + "\n");
            using (Stream stdout = Console.OpenStandardOutput())
            {
                stdout.Write(output, 0, output.Length);
                stdout.Flush();
            }
            Array.Clear(output, 0, output.Length);
            return 0;
        }
        catch (Exception)
        {
            return 1;
        }
    }

    /** Bytes up to the first line feed; null when the pipe closes first or the reply is too long. No time limit: a person is typing. */
    private static byte[] ReadLine(Stream stream)
    {
        using (MemoryStream line = new MemoryStream())
        {
            byte[] chunk = new byte[4096];
            while (true)
            {
                int read = stream.Read(chunk, 0, chunk.Length);
                if (read <= 0) return null;
                int end = Array.IndexOf(chunk, (byte)'\n', 0, read);
                line.Write(chunk, 0, end < 0 ? read : end);
                Array.Clear(chunk, 0, chunk.Length);
                if (end >= 0) return line.ToArray();
                if (line.Length > MaxReply) return null;
            }
        }
    }

    /** A JSON string literal. */
    private static string Quote(string text)
    {
        StringBuilder sb = new StringBuilder(text.Length + 16);
        sb.Append('"');
        foreach (char c in text)
        {
            if (c == '"') sb.Append("\\\"");
            else if (c == '\\') sb.Append("\\\\");
            else if (c < 0x20 || c == 0x7f || char.IsSurrogate(c) || c == (char)0x2028 || c == (char)0x2029) sb.Append("\\u").Append(((int)c).ToString("x4"));
            else sb.Append(c);
        }
        sb.Append('"');
        return sb.ToString();
    }

    /** The value of `{"answer":"..."}` (what the bridge's JSON.stringify writes); null for anything else, such as `{"cancel":true}`. */
    private static string Answer(string json)
    {
        const string head = "{\"answer\":\"";
        if (!json.StartsWith(head, StringComparison.Ordinal)) return null;
        StringBuilder sb = new StringBuilder();
        int i = head.Length;
        while (true)
        {
            if (i >= json.Length) return null;
            char c = json[i++];
            if (c == '"') break;
            if (c != '\\') { sb.Append(c); continue; }
            if (i >= json.Length) return null;
            char e = json[i++];
            switch (e)
            {
                case '"': sb.Append('"'); break;
                case '\\': sb.Append('\\'); break;
                case '/': sb.Append('/'); break;
                case 'b': sb.Append('\b'); break;
                case 'f': sb.Append('\f'); break;
                case 'n': sb.Append('\n'); break;
                case 'r': sb.Append('\r'); break;
                case 't': sb.Append('\t'); break;
                case 'u':
                    if (i + 4 > json.Length) return null;
                    int code;
                    if (!int.TryParse(json.Substring(i, 4), System.Globalization.NumberStyles.AllowHexSpecifier, System.Globalization.CultureInfo.InvariantCulture, out code)) return null;
                    sb.Append((char)code);
                    i += 4;
                    break;
                default: return null;
            }
        }
        return json.Substring(i).Trim() == "}" ? sb.ToString() : null;
    }
}
