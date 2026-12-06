/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor, AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Composes docs/images/banner.png, showcase-extension.png, showcase-desktop.png and
// architecture.png from the captured screenshots. Run the capture scripts first.
const path = require('node:path');
const sharp = require('sharp');

const dir = path.resolve(__dirname, '../../../docs/images');
const F = 'Segoe UI, Inter, Arial, sans-serif';
const logo = (x, y, s, c = '#8b7cf8') => `<g transform="translate(${x} ${y}) scale(${s})" fill="${c}"><path d="M6 3l9.5 9-4.2.6 2.4 5-2.3 1-2.3-5-3.1 2.6V3z"/><path d="M18.5 3l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9.9-2.1z"/><circle cx="20.5" cy="11" r="1.1"/><rect x="4" y="19.5" width="5" height="2" rx="1"/></g>`;
const bg = (w, h) => `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#17181d"/><stop offset="1" stop-color="#241f3d"/></linearGradient><radialGradient id="r" cx="0.85" cy="0.1" r="0.7"><stop offset="0" stop-color="#8b7cf8" stop-opacity="0.28"/><stop offset="1" stop-color="#8b7cf8" stop-opacity="0"/></radialGradient></defs><rect width="${w}" height="${h}" rx="28" fill="url(#g)"/><rect width="${w}" height="${h}" rx="28" fill="url(#r)"/><rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="27.5" fill="none" stroke="#3b3c47"/>`;
const round = (w, h, r) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${r}"/></svg>`);

async function framed(file, width, radius) {
  const img = sharp(path.join(dir, file)).resize({ width });
  const buf = await img.png().toBuffer();
  const meta = await sharp(buf).metadata();
  const masked = await sharp(buf).composite([{ input: round(meta.width, meta.height, radius), blend: 'dest-in' }]).png().toBuffer();
  return { buf: masked, w: meta.width, h: meta.height };
}

async function banner() {
  const w = 1440, h = 520;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" font-family="${F}">${bg(w, h)}
${logo(80, 70, 2.4)}
<text x="150" y="122" font-size="44" font-weight="700" fill="#f5f5f8">OpenCursor</text>
<text x="80" y="260" font-size="64" font-weight="700" letter-spacing="-2" fill="#f5f5f8">An open-source AI coding agent.</text>
<text x="80" y="335" font-size="64" font-weight="700" letter-spacing="-2" fill="#a89afa">In VS Code. On your desktop.</text>
<text x="82" y="395" font-size="26" fill="#adaebc">Bring your own models, work in your workspace, and keep every change reviewable.</text>
<g font-size="20" fill="#d4cfef">
<rect x="80" y="430" width="200" height="44" rx="22" fill="#292536" stroke="#474054"/><text x="180" y="459" text-anchor="middle">VS Code extension</text>
<rect x="296" y="430" width="170" height="44" rx="22" fill="#292536" stroke="#474054"/><text x="381" y="459" text-anchor="middle">Desktop app</text>
<rect x="482" y="430" width="134" height="44" rx="22" fill="#292536" stroke="#474054"/><text x="549" y="459" text-anchor="middle">MIT licensed</text></g></svg>`;
  await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(path.join(dir, 'banner.png'));
}

async function extensionShowcase() {
  const w = 1440, h = 1020, pw = 420;
  const a = await framed('chat-dark.png', pw, 18), b = await framed('workflow-dark.png', pw, 18), c = await framed('menu-slash.png', pw, 18);
  const top = 190;
  const caption = (x, t, s) => `<text x="${x}" y="${top + a.h + 52}" font-size="24" font-weight="650" fill="#f5f5f8">${t}</text><text x="${x}" y="${top + a.h + 84}" font-size="18" fill="#adaebc">${s}</text>`;
  const gap = (w - 3 * pw) / 4;
  const xs = [0, 1, 2].map(i => Math.round(gap + i * (pw + gap)));
  const H = top + a.h + 120;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${H}" font-family="${F}">${bg(w, H)}
${logo(60, 52, 1.6)}<text x="106" y="82" font-size="28" font-weight="650" fill="#f5f5f8">The VS Code extension</text>
<text x="62" y="136" font-size="20" fill="#adaebc">Chat, edit, run and review inside the editor sidebar.</text>
${caption(xs[0], 'Read, edit, verify', 'Highlighted code, tool activity, keep or undo.')}
${caption(xs[1], 'Goals, worktrees, queues', 'Steer a run and track its checks.')}
${caption(xs[2], 'Slash commands', 'Compact, switch mode, review, and more.')}</svg>`;
  await sharp(Buffer.from(svg)).composite([a, b, c].map((p, i) => ({ input: p.buf, left: xs[i], top }))).png({ compressionLevel: 9 }).toFile(path.join(dir, 'showcase-extension.png'));
}

async function desktopShowcase() {
  const w = 1440, pad = 60;
  const d = await framed('desktop-window.png', w - 2 * pad, 14);
  const top = 170, H = top + d.h + 60;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${H}" font-family="${F}">${bg(w, H)}
${logo(60, 52, 1.6)}<text x="106" y="82" font-size="28" font-weight="650" fill="#f5f5f8">The desktop app</text>
<text x="62" y="136" font-size="20" fill="#adaebc">The same agent in its own window, with a task sidebar, background tasks and a changes panel.</text>
<rect x="${pad - 1}" y="${top - 1}" width="${d.w + 2}" height="${d.h + 2}" rx="15" fill="none" stroke="#4c4c59"/></svg>`;
  await sharp(Buffer.from(svg)).composite([{ input: d.buf, left: pad, top }]).png({ compressionLevel: 9 }).toFile(path.join(dir, 'showcase-desktop.png'));
}

async function settingsShowcase() {
  const w = 1440, pad = 60;
  const d = await framed('settings-dark.png', w - 2 * pad, 14);
  const top = 170, H = top + d.h + 60;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${H}" font-family="${F}">${bg(w, H)}
${logo(60, 52, 1.6)}<text x="106" y="82" font-size="28" font-weight="650" fill="#f5f5f8">One settings surface</text>
<text x="62" y="136" font-size="20" fill="#adaebc">Providers, models, agents, rules, MCP tools, hooks and indexing, shared by the extension and the desktop app.</text>
<rect x="${pad - 1}" y="${top - 1}" width="${d.w + 2}" height="${d.h + 2}" rx="15" fill="none" stroke="#4c4c59"/></svg>`;
  await sharp(Buffer.from(svg)).composite([{ input: d.buf, left: pad, top }]).png({ compressionLevel: 9 }).toFile(path.join(dir, 'showcase-settings.png'));
}

async function architecture() {
  const w = 1440, h = 640;
  const box = (x, y, bw, bh, title, sub, fill = '#292536', stroke = '#474054') => `<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="18" fill="${fill}" stroke="${stroke}"/><text x="${x + bw / 2}" y="${y + 42}" text-anchor="middle" font-size="26" font-weight="650" fill="#f5f5f8">${title}</text><text x="${x + bw / 2}" y="${y + 76}" text-anchor="middle" font-size="18" fill="#adaebc">${sub}</text>`;
  const line = (x, y1, y2) => `<path d="M${x} ${y1}L${x} ${y2}" stroke="#6f6a8f" stroke-width="2" stroke-dasharray="6 6"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" font-family="${F}">${bg(w, h)}
<text x="70" y="82" font-size="28" font-weight="650" fill="#f5f5f8">One agent, two shells</text>
${box(90, 120, 600, 110, 'VS Code extension', 'Editor sidebar. VS Code APIs and SecretStorage.')}
${box(750, 120, 600, 110, 'Desktop app', 'Electron window. Tasks, browser pane, remote access, computer use.')}
${line(390, 230, 290)}${line(1050, 230, 290)}
${box(90, 290, 1260, 100, '@opencursor/ui', 'React chat and settings, shared by both shells', '#2b2748', '#6f62d6')}
${line(720, 390, 450)}
${box(90, 450, 1260, 100, '@opencursor/core', 'Agent loop, tools (files, shell, search, MCP, browser), providers, stores', '#2b2748', '#6f62d6')}
</svg>`;
  await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(path.join(dir, 'architecture.png'));
}

(async () => {
  await banner(); await extensionShowcase(); await desktopShowcase(); await settingsShowcase(); await architecture();
  console.log('showcase images written to docs/images');
})().catch(e => { console.error(e); process.exitCode = 1; });
