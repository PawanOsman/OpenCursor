/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Lexical highlighting of bash and PowerShell snippets: the command being run, its options, variables, strings and
// comments. Output contains only escaped input and fixed <span class="code-token-*"> wrappers.

const SHELL_KEYWORDS = new Set("if then else elif fi for while until do done case esac in function select time return exit break continue export local readonly declare unset source alias".split(" "));
const POWERSHELL_KEYWORDS = new Set("if else elseif switch foreach for while do until function filter param begin process end return exit break continue try catch finally throw trap in using class enum".split(" "));
/** Words after which the next word is a command again. */
const COMMAND_LEADS = new Set("if then else elif while until do time ! { (".split(" "));

const TOKEN = new RegExp([
  "(?:^|(?<=\\s))#[^\\n]*", // comment
  "\"(?:\\\\[\\s\\S]|[^\"\\\\])*\"", // double-quoted string
  "'[^']*'", // single-quoted string
  "`[^`\\n]*`",
  "\\$\\{[^}\\n]*\\}", // ${var}
  "\\$\\([^)\\n]*\\)?", // $(subshell
  "\\$[A-Za-z_][\\w:]*", // $var, $env:NAME
  "\\$[?!#@*$\\d]", // $? $1
  "(?:^|(?<=\\s))--?[A-Za-z][\\w-]*", // -o --option -Path
  "&&|\\|\\||[|;&]", // command separators
  "\\d+(?:\\.\\d+)?\\b", // number
  "[A-Za-z_.~\\/][\\w.\\/:\\\\~@+%-]*", // word, path
  "\\n",
].join("|"), "gm");

export function highlightShell(input: string, language: "bash" | "powershell", escape: (value: string) => string): string {
  const reserved = language === "bash" ? SHELL_KEYWORDS : POWERSHELL_KEYWORDS;
  let output = "", offset = 0, command = true;
  for (const match of input.matchAll(TOKEN)) {
    const token = match[0], index = match.index!;
    output += escape(input.slice(offset, index));
    offset = index + token.length;
    if (token === "\n") { command = true; output += "\n"; continue; }
    let kind = "";
    if (token.startsWith("#")) kind = "comment";
    else if (/^["'`]/.test(token)) { kind = "string"; command = false; }
    else if (token.startsWith("$")) {
      kind = "variable";
      // "$x = ..." keeps the line open for the command that follows the assignment.
      if (!(command && /^\s*=/.test(input.slice(offset, offset + 3)))) command = false;
    } else if (/^--?[A-Za-z]/.test(token)) kind = "option";
    else if (token === "&&" || token === "||" || token === "|" || token === ";" || token === "&") command = true;
    else if (/^\d/.test(token)) { kind = "number"; command = false; }
    else {
      const word = language === "powershell" ? token.toLowerCase() : token;
      if (reserved.has(word)) {
        kind = "keyword";
        command = COMMAND_LEADS.has(word) || language === "powershell" && /^(?:else|try|finally|do|begin|process|end)$/.test(word);
      } else if (command && input[offset] === "=" && /^[A-Za-z_]\w*$/.test(token)) kind = "variable"; // FOO=bar cmd
      else if (command) { kind = "function"; command = false; }
      else if (language === "powershell" && /^[A-Za-z]+-[A-Za-z]+$/.test(token)) kind = "function"; // Verb-Noun
    }
    output += kind ? `<span class="code-token-${kind}">${escape(token)}</span>` : escape(token);
  }
  return output + escape(input.slice(offset));
}
