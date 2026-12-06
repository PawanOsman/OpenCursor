/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanConfigHosts, tokenizeLine } from "./configHosts";
import { parseSshG } from "./resolve";
import { HostStore, HostValidationError, validateSavedHost } from "./hostStore";
import { buildSshArgs, previewCommand, withCommand } from "./argv";
import { classifySshFailure, parseFingerprint, scrubLog, trimLog } from "./classify";
import { tmpDir } from "./testSupport/helpers";

const dirs: string[] = [];
const mk = () => { const d = tmpDir("oc-hosts-"); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe("ssh config host listing", () => {
	it("tokenizes quotes, = separators, comments and case", () => {
		expect(tokenizeLine('  HOST  a "b c" d # note')).toEqual({ key: "host", args: ["a", "b c", "d"] });
		expect(tokenizeLine("Host=web")).toEqual({ key: "host", args: ["web"] });
		expect(tokenizeLine("  # nothing")).toBeUndefined();
	});

	it("lists concrete hosts, skips wildcards/negations/Match, follows Include, dedupes, handles CRLF", () => {
		const home = mk();
		const ssh = path.join(home, ".ssh");
		fs.mkdirSync(path.join(ssh, "conf.d"), { recursive: true });
		fs.writeFileSync(path.join(ssh, "config"), [
			"Include conf.d/*.conf", "Include loop", "", "Host alpha beta *.wild !neg", "  HostName a.example", "Match host gamma", "  User x",
			"Host \"quoted\"", "Host alpha", "Host *", "  ServerAliveInterval 5", ""].join("\r\n"));
		fs.writeFileSync(path.join(ssh, "conf.d", "one.conf"), "Host included\n  HostName i.example\n");
		fs.writeFileSync(path.join(ssh, "loop"), `Include ${path.join(ssh, "config")}\nHost looped\n`);
		const hosts = scanConfigHosts({ home, systemConfigPath: null });
		expect(hosts.map((h) => h.alias).sort()).toEqual(["alpha", "beta", "included", "looped", "quoted"]);
		const alpha = hosts.find((h) => h.alias === "alpha")!;
		expect(alpha.line).toBe(4);
		expect(alpha.sourceFile).toBe(path.join(ssh, "config"));
	});

	it("returns an empty list for a missing config", () => {
		expect(scanConfigHosts({ home: mk(), systemConfigPath: null })).toEqual([]);
	});

	it("reads the real config read-only if there is one (host names only)", () => {
		const real = scanConfigHosts({});
		expect(Array.isArray(real)).toBe(true);
		for (const h of real) expect(h.alias).not.toMatch(/[*?!]/);
	});
});

describe("ssh -G parsing", () => {
	it("parses lists, none values and defaults", () => {
		const r = parseSshG("user bob\nhostname h.example\nport 2200\nidentityfile ~/.ssh/a\nidentityfile ~/.ssh/b\nproxyjump jump@j:22\nproxycommand none\nhostkeyalias none\nstricthostkeychecking no\n");
		expect(r).toMatchObject({ user: "bob", hostName: "h.example", port: 2200, identityFiles: ["~/.ssh/a", "~/.ssh/b"], proxyJump: "jump@j:22", strictHostKeyChecking: "no" });
		expect(r.proxyCommand).toBeUndefined();
		expect(parseSshG("").port).toBe(22);
	});
});

describe("saved host store", () => {
	const base = { alias: "prod", hostName: "10.0.0.5", user: "deploy", port: 2222 };
	it("validates and normalises", () => {
		const h = validateSavedHost({ ...base, identityFile: " C:\\keys\\id ", proxyJump: "j@bastion:22,b2" });
		expect(h.id).toMatch(/^saved:/);
		expect(h.identityFile).toBe("C:\\keys\\id");
		for (const bad of [{ alias: "-oProxyCommand=x" }, { alias: "a b" }, { ...base, hostName: "-evil" }, { ...base, port: 70000 }, { ...base, user: "a b" }, { ...base, proxyJump: "x;rm" }, { ...base, extraOptions: { ProxyCommand: "nc" } }, { ...base, extraOptions: { Compression: "maybe" } }, { ...base, defaultFolder: "rel" }]) {
			expect(() => validateSavedHost(bad)).toThrow(HostValidationError);
		}
		expect(validateSavedHost({ ...base, extraOptions: { Compression: "yes" } }).extraOptions).toEqual({ Compression: "yes" });
	});

	it("persists atomically, rejects duplicates and config alias collisions, survives corruption", () => {
		const dir = mk();
		const s = new HostStore(dir);
		const saved = s.save(base, ["cfg-host"]);
		expect(new HostStore(dir).list()).toHaveLength(1);
		expect(() => s.save({ ...base }, [])).toThrow(/already saved/);
		expect(() => s.save({ ...base, alias: "cfg-host" }, ["cfg-host"])).toThrow(/SSH config/);
		const updated = s.save({ ...saved, port: 22 }, []);
		expect(updated.createdAt).toBe(saved.createdAt);
		expect(new HostStore(dir).get(saved.id)?.port).toBe(22);
		expect(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
		fs.writeFileSync(path.join(dir, "hosts.json"), "{not json");
		const again = new HostStore(dir);
		expect(again.list()).toEqual([]);
		expect(fs.readdirSync(dir).some((n) => n.startsWith("hosts.json.bad-"))).toBe(true);
		expect(s.remove(saved.id)).toBe(true);
	});
});

describe("ssh argv", () => {
	const saved = validateSavedHost({ alias: "box", hostName: "h.example", user: "u", port: 2200, identityFile: "/k/id", proxyJump: "j", hostKeyPolicy: "strict", knownHostsMode: "app" });
	it("builds hardened args for saved hosts and never contains forwards", () => {
		const a = buildSshArgs({ id: saved.id, alias: "box", saved }, { purpose: "exec", batch: true, platform: "linux", controlDir: "/c", appKnownHosts: "/d/known_hosts" });
		const joined = a.join(" ");
		for (const want of ["-T", "ClearAllForwardings=yes", "ForwardX11=no", "RemoteCommand=none", "PermitLocalCommand=no", "BatchMode=yes", "HostName=h.example", "Port=2200", "User=u", "IdentityFile=/k/id", "IdentitiesOnly=yes", "ProxyJump=j", "StrictHostKeyChecking=yes", "UserKnownHostsFile=/d/known_hosts", "ControlMaster=auto", "ControlPersist=10m"]) expect(joined).toContain(want);
		expect(joined).not.toMatch(/ -[LRDXA] |ForwardAgent=yes/);
	});
	it("omits ControlMaster on Windows and for tty, and never overrides config hosts", () => {
		const win = buildSshArgs({ id: "cfg:x", alias: "x" }, { purpose: "exec", batch: false, platform: "win32", controlDir: "/c" }).join(" ");
		expect(win).not.toContain("ControlMaster");
		expect(win).not.toContain("HostName=");
		expect(win).not.toContain("BatchMode");
		expect(buildSshArgs({ id: "cfg:x", alias: "x" }, { purpose: "tty", batch: false, platform: "linux", controlDir: "/c" })).toContain("-tt");
	});
	it("rejects dangerous aliases and always puts -- before them", () => {
		expect(() => withCommand([], "-oProxyCommand=x")).toThrow();
		expect(() => withCommand([], "a b")).toThrow();
		expect(withCommand(["-T"], "ok", "cmd")).toEqual(["-T", "--", "ok", "cmd"]);
	});
	it("previews a readable command", () => {
		expect(previewCommand({ id: saved.id, alias: "box", saved })).toBe("ssh -o StrictHostKeyChecking=yes -o UserKnownHostsFile= -o HostName=h.example -o Port=2200 -o User=u -o IdentityFile=/k/id -o IdentitiesOnly=yes -o ProxyJump=j box".replace(" -o UserKnownHostsFile=", ""));
	});
});

describe("failure classification", () => {
	const cases: [string, string][] = [
		["ssh: Could not resolve hostname nope: Name or service not known", "dns"],
		["ssh: connect to host x port 22: Connection refused", "refused"],
		["ssh: connect to host x port 22: Connection timed out", "timeout"],
		["ssh: connect to host x port 22: No route to host", "unreachable"],
		["@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @", "hostkey-changed"],
		["The authenticity of host 'h' can't be established.\nED25519 key fingerprint is SHA256:abc/DEF+123.", "hostkey-unknown"],
		["u@h: Permission denied (publickey,password).", "auth"],
		["Load key \"/k\": incorrect passphrase supplied to decrypt private key", "key-passphrase"],
		["Permissions 0644 for '/k' are too open.\nWARNING: UNPROTECTED PRIVATE KEY FILE!", "key-perms"],
		["channel 0: open failed: stdio forwarding failed", "proxyjump"],
		["Unable to negotiate with 1.2.3.4: no matching key exchange method found.", "protocol"],
		["Connection to h closed by remote host.", "lost"],
		["something odd", "unknown"],
	];
	for (const [text, kind] of cases) it(`classifies ${kind}`, () => { expect(classifySshFailure(text).kind).toBe(kind); });
	it("reports a missing binary and cancellation", () => {
		expect(classifySshFailure("", { spawnError: "spawn ssh ENOENT" }).kind).toBe("no-ssh");
		expect(classifySshFailure("x", { cancelled: true }).kind).toBe("cancelled");
		expect(classifySshFailure("auth", { timedOut: true }).kind).toBe("timeout");
	});
	it("parses fingerprints and scrubs secrets from logs", () => {
		expect(parseFingerprint("ED25519 key fingerprint is SHA256:Zk0w+/9=.")).toEqual({ keyType: "ED25519", fingerprint: "SHA256:Zk0w+/9=" });
		expect(scrubLog("password: hunter2 and OC_ASKPASS_TOKEN=abc")).not.toMatch(/hunter2|=abc/);
		expect(trimLog("a\nb\nc\nd", 2)).toBe("c\nd");
	});
});

describe("review fixes: option quoting and validation", () => {
	const host = (over: Record<string, unknown>) => validateSavedHost({ alias: "box", hostName: "h.example", ...over });
	it("quotes -o values that contain spaces (key file, app known_hosts, ControlPath)", () => {
		const s = host({ identityFile: String.raw`C:\Users\John Smith\.ssh\id ed`, auth: "key" });
		const win = buildSshArgs({ id: s.id, alias: "box", saved: s }, { purpose: "exec", batch: false, platform: "win32", appKnownHosts: String.raw`C:\Users\John Smith\data\known_hosts` });
		expect(win).toContain('IdentityFile="C:/Users/John Smith/.ssh/id ed"');
		const sUser = host({ knownHostsMode: "app" });
		const win2 = buildSshArgs({ id: sUser.id, alias: "box", saved: sUser }, { purpose: "exec", batch: false, platform: "win32", appKnownHosts: String.raw`C:\Users\John Smith\data\known_hosts` });
		expect(win2).toContain('UserKnownHostsFile="C:/Users/John Smith/data/known_hosts"');
		const mac = buildSshArgs({ id: "cfg:x", alias: "x" }, { purpose: "exec", batch: false, platform: "darwin", controlDir: "/Users/a/Library/Application Support/oc/ctl" });
		expect(mac.find((a) => a.startsWith("ControlPath="))).toMatch(/^ControlPath="[^"]*Application Support[^"]*%C"$/);
		// plain paths stay unquoted
		expect(buildSshArgs({ id: "cfg:x", alias: "x" }, { purpose: "exec", batch: false, platform: "linux", controlDir: "/c/ctl" }).find((a) => a.startsWith("ControlPath="))).toMatch(/^ControlPath="?[^" ]+%C"?$/);
	});
	it("rejects quotes and newlines in the identity file, '@' in aliases and option-like jump hosts", () => {
		expect(() => host({ identityFile: '/k/"id' })).toThrow(HostValidationError);
		expect(() => host({ identityFile: "/k/id\nProxyCommand x" })).toThrow(HostValidationError);
		expect(() => host({ alias: "evil@host" })).toThrow(HostValidationError);
		expect(() => host({ proxyJump: "-vvv" })).toThrow(HostValidationError);
		expect(() => host({ proxyJump: "ok@jump,-F" })).toThrow(HostValidationError);
		expect(host({ proxyJump: "ok@jump:22,j2" }).proxyJump).toBe("ok@jump:22,j2");
	});
	it("skips config Host entries that cannot be used as an alias", () => {
		const d = mk();
		const cfg = path.join(d, "config");
		fs.writeFileSync(cfg, "Host good ::1 user@box +odd\n  HostName x\nHost *\n");
		expect(scanConfigHosts({ configPath: cfg, home: d, systemConfigPath: null }).map((e) => e.alias)).toEqual(["good"]);
	});
});
