/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The sign-in page script. A link like https://host/#token=... signs in with one click: the fragment never reaches a server
// or a log, and it is removed from the address bar right away.
import { tokenFromInput } from "./loginToken";

const form = document.getElementById("form") as HTMLFormElement;
const input = document.getElementById("token") as HTMLInputElement;
const submit = document.getElementById("submit") as HTMLButtonElement;
const error = document.getElementById("error") as HTMLDivElement;

async function signIn(value: string): Promise<void> {
  submit.disabled = true;
  error.textContent = "";
  try {
    const response = await fetch("/api/login", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: tokenFromInput(value) }) });
    if (response.ok) { location.replace("/"); return; }
    error.textContent = (await response.text()) || "Sign-in failed.";
  } catch { error.textContent = "OpenCursor is not reachable."; }
  submit.disabled = false;
  input.focus();
}

form.addEventListener("submit", event => { event.preventDefault(); void signIn(input.value); });
function signInFromLink(): void {
  const fromLink = new URLSearchParams(location.hash.slice(1)).get("token");
  if (!fromLink) return;
  history.replaceState(null, "", location.pathname);
  input.value = fromLink;
  void signIn(fromLink);
}
signInFromLink();
// A sign-in link pasted into this already-open page changes only the fragment.
window.addEventListener("hashchange", signInFromLink);
