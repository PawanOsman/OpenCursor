/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Dev launcher that starts the Electron app ELEVATED (as administrator) on Windows, so the computer-use / UAC
// behaviour can be tested straight from the dev build without packaging. It triggers one UAC prompt to elevate,
// then the app runs as administrator (main.ts detects this and sets OPENCURSOR_DESKTOP_ELEVATED=1). On non-Windows
// there is nothing to elevate, so it falls through to the normal launcher.
const { spawn } = require("node:child_process");

if (process.platform !== "win32") {
  require("./launch.cjs");
} else {
  // require("electron") resolves to the electron.exe path when loaded in a plain Node process (as here).
  const electronExe = require("electron");
  const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const argList = [".", ...process.argv.slice(2)].map(quote).join(",");
  // Start-Process -Verb RunAs shows the UAC consent dialog and launches the app elevated in its own process.
  const command = `Start-Process -FilePath ${quote(electronExe)} -WorkingDirectory ${quote(__dirname)} -Verb RunAs -ArgumentList ${argList}`;
  const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], { stdio: "inherit" });
  child.on("error", (error) => { console.error(error); process.exitCode = 1; });
  child.on("exit", (code) => {
    if (code) { process.exitCode = code; return; }
    console.log("OpenCursor is starting as administrator in a separate elevated process. Approve the UAC prompt if it appears.");
  });
}
