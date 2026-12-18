/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// electron-builder signing hook (build.win.signtoolOptions.sign) that signs Windows files with an SSL.com eSigner
// certificate through SSL.com's CodeSignTool. electron-builder calls it once for every file it wants signed: the app exe,
// helper exes, the NSIS uninstaller, the installer and the portable exe. Only file hashes leave the machine.
//
// Environment (nothing is stored in the repository):
//   ES_USERNAME, ES_PASSWORD   SSL.com account login
//   ES_TOTP_SECRET             optional; the TOTP secret saved when eSigner was enrolled. Without it CodeSignTool asks for the
//                              one-time code for every file it signs (type it into the terminal)
//   ES_CREDENTIAL_ID           optional; needed only when the account has more than one eSigner certificate
//   CODESIGNTOOL_PATH          folder where the CodeSignTool zip was extracted (the one holding CodeSignTool.bat and jar/)
//   CODESIGNTOOL_JAVA          optional java executable; defaults to the JDK bundled in that folder, JAVA_HOME, then PATH
//   CODESIGNTOOL_COMMAND(_ARGS) optional replacement for "java -jar <jar>" (an executable and a JSON array of leading args)
//   OPENCURSOR_REQUIRE_SIGNING=1  fail the build instead of skipping when the variables above are missing (use for releases)
//   ESIGNER_VERIFY=0           skip the Authenticode check that follows each signature
//   ESIGNER_ARGFILE=0          pass the password and TOTP secret as command-line arguments (the old behaviour). By default they
//                              go in a private temporary argument file (@file), so they do not show in the process list; if
//                              the tool rejects that, the hook falls back to arguments once and says so
// Without the credentials the build still works and produces unsigned files, with a warning.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const REQUIRED = ['ES_USERNAME', 'ES_PASSWORD', 'CODESIGNTOOL_PATH'];
const TOTP_STEP_MS = 30_000;
const OTP_RETRIES = 2;

function missingSettings(env = process.env) {
  return REQUIRED.filter(name => !env[name]);
}

/** The executable and leading arguments that start CodeSignTool, or an error that says what to set. */
function toolCommand(env = process.env, platform = process.platform) {
  if (env.CODESIGNTOOL_COMMAND) {
    let args = [];
    if (env.CODESIGNTOOL_COMMAND_ARGS) args = JSON.parse(env.CODESIGNTOOL_COMMAND_ARGS);
    return { command: env.CODESIGNTOOL_COMMAND, args };
  }
  const dir = env.CODESIGNTOOL_PATH;
  const jarDir = path.join(dir, 'jar');
  const jar = fs.existsSync(jarDir) ? fs.readdirSync(jarDir).find(name => /^code_sign_tool-.*\.jar$/i.test(name)) : undefined;
  if (!jar) throw new Error(`CodeSignTool was not found in ${dir} (expected jar/code_sign_tool-*.jar). Extract the SSL.com CodeSignTool zip there.`);
  const exe = platform === 'win32' ? 'java.exe' : 'java';
  let java = env.CODESIGNTOOL_JAVA;
  if (!java) {
    const bundled = fs.readdirSync(dir).filter(name => /^(jdk|jre)/i.test(name)).map(name => path.join(dir, name, 'bin', exe)).find(file => fs.existsSync(file));
    java = bundled ?? (env.JAVA_HOME ? path.join(env.JAVA_HOME, 'bin', exe) : 'java');
  }
  return { command: java, args: ['-jar', path.join(jarDir, jar)] };
}

/** The options that hold secrets. */
function secretArguments(env) {
  return [
    `-password=${env.ES_PASSWORD}`,
    // Without a TOTP secret CodeSignTool asks for the one-time code itself (terminal prompt or SSL.com's dialog).
    ...(env.ES_TOTP_SECRET ? [`-totp_secret=${env.ES_TOTP_SECRET}`] : []),
  ];
}

/**
 * One argv entry per option, so a password with quotes or symbols needs no shell quoting. With `secretsFile` the secret
 * options are read by the tool from that file (an "@file" argument) and are not on the command line.
 */
function signArguments(env, input, outputDir, secretsFile) {
  return [
    'sign',
    `-username=${env.ES_USERNAME}`,
    ...(secretsFile ? [`@${secretsFile}`] : secretArguments(env)),
    ...(env.ES_CREDENTIAL_ID ? [`-credential_id=${env.ES_CREDENTIAL_ID}`] : []),
    `-input_file_path=${input}`,
    `-output_dir_path=${outputDir}`,
  ];
}

/** Text of an argument file: one quoted argument per line (quotes and backslashes escaped; "#" would start a comment unquoted). */
function argumentFileText(args) {
  return args.map(arg => `"${String(arg).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join('\n') + '\n';
}

/** Writes the secret options to a file only this user can read, in a folder of its own. Returns the file and a cleanup. */
function writeSecretsFile(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-esigner-args-'));
  const file = path.join(dir, 'args.txt');
  fs.writeFileSync(file, argumentFileText(secretArguments(env)), { mode: 0o600 });
  return { file, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** `interactive` lets the tool prompt for the one-time code: it shares the terminal's input and its output is shown live. */
function runProcess(command, args, cwd, interactive = false) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: !interactive, stdio: [interactive ? 'inherit' : 'ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; if (interactive) process.stderr.write(chunk); });
    child.stderr.on('data', chunk => { output += chunk; if (interactive) process.stderr.write(chunk); });
    child.once('error', reject);
    child.once('close', code => resolve({ code, output }));
  });
}

/** The informative part of CodeSignTool's output: no Java stack frames, secrets masked, first lines kept. */
function failureSummary(output) {
  const lines = String(output)
    .replace(/-(password|totp_secret)=\S+/g, '-$1=***')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^at\s/.test(line) && !/^\.\.\. \d+ more$/.test(line) && !/^WARNING: /.test(line));
  return (lines.slice(0, 12).join(' | ') || 'no output').slice(0, 900);
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function verifySignature(file) {
  if (process.platform !== 'win32') return;
  // With -Command, extra arguments are appended to the script text, not passed as $args, so the path is quoted inline.
  const script = `$s = Get-AuthenticodeSignature -LiteralPath '${file.replace(/'/g, "''")}'; "$($s.Status)|$($s.SignerCertificate.Subject)"`;
  const { output } = await runProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
  const [status, subject] = output.trim().split('|');
  if (status !== 'Valid') throw new Error(`${path.basename(file)} is not validly signed after signing (${status || 'no status'}).`);
  return subject;
}

/**
 * `run(command, args)` and `verify(file)` are injectable so the flow can be tested without CodeSignTool or a certificate.
 * Files are signed one at a time: each signature uses the account's current one-time code.
 */
function createSigner({ env = process.env, run = runProcess, verify = verifySignature, sleep = wait, now = Date.now, log = console } = {}) {
  let queue = Promise.resolve();
  let warned = false;
  // Whether this CodeSignTool reads "@file" arguments: assumed until one run with a file fails and the same run without it works.
  let argFile = env.ESIGNER_ARGFILE !== '0';

  async function signOne(requested) {
    const file = path.resolve(requested);
    const missing = missingSettings(env);
    if (missing.length) {
      if (env.OPENCURSOR_REQUIRE_SIGNING === '1') throw new Error(`Code signing is required but ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} not set.`);
      if (!warned) { warned = true; log.warn(`  • code signing skipped: set ${missing.join(', ')} to sign with eSigner`); }
      return;
    }
    const { command, args } = toolCommand(env);
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-esigner-'));
    try {
      const signed = path.join(outDir, path.basename(file));
      for (let attempt = 0; ; attempt++) {
        // CodeSignTool loads .\conf\code_sign_tool.properties relative to the working directory, so run it from its own folder.
        const secrets = argFile ? writeSecretsFile(env) : undefined;
        let result;
        try { result = await run(command, [...args, ...signArguments(env, file, outDir, secrets?.file)], env.CODESIGNTOOL_PATH, !env.ES_TOTP_SECRET); }
        finally { secrets?.remove(); }
        // CodeSignTool has been known to exit 0 after printing an error, so a signed copy must exist as well.
        if (result.code === 0 && fs.existsSync(signed)) break;
        // A tool that does not read argument files fails before it contacts the service: try once the old way and remember.
        if (secrets && !/\b(otp|totp|one[- ]time)\b/i.test(result.output)) {
          argFile = false;
          log.warn('  • CodeSignTool did not accept the argument file; passing the password as an argument instead (set ESIGNER_ARGFILE=0 to skip this try)');
          attempt--;
          continue;
        }
        // A one-time code is good for one 30 second window; if the tool rejected it, wait for the next window.
        if (attempt >= OTP_RETRIES || !/\b(otp|totp|one[- ]time)\b/i.test(result.output)) {
          throw new Error(`CodeSignTool could not sign ${path.basename(file)} (exit ${result.code}): ${failureSummary(result.output)}`);
        }
        await sleep(TOTP_STEP_MS - (now() % TOTP_STEP_MS) + 1000);
      }
      fs.copyFileSync(signed, file);
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
    if (env.ESIGNER_VERIFY !== '0') await verify(file);
    log.log(`  • signed  file=${path.basename(file)}`);
  }

  return function sign(configuration) {
    const result = queue.then(() => signOne(configuration.path));
    queue = result.catch(() => undefined);
    return result;
  };
}

const sign = createSigner();
module.exports = sign;
module.exports.default = sign;
module.exports.createSigner = createSigner;
module.exports.missingSettings = missingSettings;
module.exports.toolCommand = toolCommand;
module.exports.signArguments = signArguments;
module.exports.argumentFileText = argumentFileText;
