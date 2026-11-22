#!/usr/bin/env node
// Builds the developer docs pages from the SDK Markdown (../bindings) into public/:
//   /developers            DEVELOPER-GUIDE.md + bindings/README.md + platform grid
//   /developers/<lang>     bindings/<lang>/README.md
// Usage: node tools/build-dev-docs.mjs [--check]   (--check: exit 1 if the output is stale)
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Renderer, escapeHtml, plainText } from './md.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BINDINGS = path.resolve(ROOT, '..', 'bindings');
const PUB = path.join(ROOT, 'public');

// key -> [label, group, sdk download key (download.js ?sdk=), short VI, short EN]
export const PLATFORMS = {
  unity: ['Unity', 'engine', 'unity', 'Plugin C#, chạy trên Windows/Linux/macOS standalone.', 'C# plugin for Windows/Linux/macOS standalone.'],
  godot: ['Godot 4', 'engine', 'godot', 'GDExtension, sự kiện qua signal.', 'GDExtension with signals.'],
  unreal: ['Unreal Engine 5', 'engine', 'unreal', 'Plugin C++ / Blueprint.', 'C++ / Blueprint plugin.'],
  csharp: ['C# / .NET', 'lang', 'dotnet', '.NET 6+, WinForms/WPF, console.', '.NET 6+, WinForms/WPF, console.'],
  c: ['C / C++', 'lang', 'c', 'Header C gốc + wrapper C++17.', 'Native C header + C++17 wrapper.'],
  java: ['Java', 'lang', 'java', 'Java 8+ (JNI).', 'Java 8+ (JNI).'],
  'kotlin-android': ['Kotlin / Android', 'lang', 'java', 'Kotlin, ứng dụng Android.', 'Kotlin and Android apps.'],
  python: ['Python', 'lang', 'python', 'Python 3.8+.', 'Python 3.8+.'],
  nodejs: ['Node.js / Electron', 'lang', 'nodejs', 'Node.js, Electron (main process).', 'Node.js, Electron (main process).'],
  deno: ['Deno', 'lang', 'deno-bun', 'Deno FFI.', 'Deno FFI.'],
  bun: ['Bun', 'lang', 'deno-bun', 'Bun FFI.', 'Bun FFI.'],
  go: ['Go', 'lang', 'go', 'Go (cgo).', 'Go (cgo).'],
  dart: ['Dart / Flutter', 'lang', 'dart', 'Dart FFI, Flutter desktop/mobile.', 'Dart FFI, Flutter desktop/mobile.'],
  php: ['PHP', 'lang', 'php', 'PHP FFI.', 'PHP FFI.'],
  lua: ['Lua', 'lang', 'lua', 'LuaJIT / Lua 5.x.', 'LuaJIT / Lua 5.x.'],
  ruby: ['Ruby', 'lang', 'ruby', 'Ruby FFI.', 'Ruby FFI.'],
  swift: ['Swift', 'lang', 'swift', 'iOS · macOS · Linux.', 'iOS · macOS · Linux.'],
  rust: ['Rust', 'lang', '', 'Crate Rust.', 'Rust crate.'],
  stdio: ['stdio', 'other', '', 'Mọi ngôn ngữ: điều khiển qua stdin/stdout JSON.', 'Any language: drive it over stdin/stdout JSON.'],
};
// Platforms whose README is not published (set by the disclosure review).
export const UNPUBLISHED = new Set(String(process.env.DEV_DOCS_SKIP ?? 'rust').split(',').filter(Boolean));

const bi = (vi, en) => `<span lang="vi">${vi}</span><span lang="en">${en}</span>`;
const published = () => Object.keys(PLATFORMS).filter((k) => !UNPUBLISHED.has(k) && existsSync(path.join(BINDINGS, k, 'README.md')));

/** Maps a link in a bindings Markdown file to a site URL, or null (rendered as plain text). */
export function makeResolver(srcRel, { idPrefix = '', pubSet = new Set(published()) } = {}) {
  const dir = path.posix.dirname(srcRel);
  return (url) => {
    if (!url) return null;
    if (url.startsWith('#')) {
      const frag = url.slice(1);
      if (/^(english)$/i.test(decodeURIComponent(frag))) return '?lang=en';
      if (/^(tiếng-việt|tieng-viet)$/i.test(decodeURIComponent(frag))) return '?lang=vi';
      return '#' + idPrefix + frag;
    }
    if (/^https?:\/\//i.test(url)) {
      try {
        const u = new URL(url);
        if (u.hostname === 'peerova.pages.dev') return u.pathname + u.search + u.hash || '/';
      } catch { return null; }
      return url;
    }
    if (/^mailto:/i.test(url)) return url;
    if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')) return null; // javascript:, data:, …
    const [p, frag = ''] = url.split('#');
    const target = path.posix.normalize(path.posix.join(dir, p)).replace(/\/+$/, '');
    const hash = frag ? '#' + frag : '';
    if (target === 'DEVELOPER-GUIDE.md') return '/developers' + hash;
    if (target === 'README.md' || target === '.') return '/developers' + (hash ? '#overview-' + frag : '#platforms');
    const m = /^([a-z0-9-]+)(?:\/README\.md)?$/.exec(target);
    if (m && pubSet.has(m[1])) return `/developers/${m[1]}` + hash;
    return null;
  };
}

/** Splits a bilingual doc into { pre, vi, en } at its "Tiếng Việt" / "English" headings (outside code fences). */
export function splitLang(md) {
  const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
  let fence = null, vi = -1, en = -1;
  for (let i = 0; i < lines.length; i++) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]);
    if (f) { if (!fence) fence = f[1][0]; else if (lines[i].trim().startsWith(fence)) fence = null; continue; }
    if (fence) continue;
    if (vi < 0 && /^#{1,2}\s+Tiếng Việt\s*$/.test(lines[i])) vi = i;
    else if (en < 0 && /^#{1,2}\s+English\s*$/.test(lines[i])) en = i;
  }
  const trimRule = (arr) => { while (arr.length && /^\s*(-{3,}|\*{3,})?\s*$/.test(arr[arr.length - 1])) arr.pop(); return arr; };
  if (en < 0) return { pre: [], vi: lines, en: null, viHead: null, enHead: null };
  const start = vi >= 0 && vi < en ? vi : -1;
  const pre = trimRule(lines.slice(0, start >= 0 ? start : en));
  return {
    pre, vi: start >= 0 ? trimRule(lines.slice(start + 1, en)) : [], en: lines.slice(en + 1),
    viHead: start >= 0 ? lines[start] : null, enHead: lines[en],
  };
}

/** Removes mentions of unpublished platforms from the overview (table rows, "→ [`x/`](x/README.md)" links). */
export function stripUnpublished(md) {
  let out = String(md);
  for (const k of UNPUBLISHED) {
    const label = PLATFORMS[k] ? PLATFORMS[k][0] : k;
    const L = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.split('\n').filter((l) => !(/^\s*\|/.test(l) && (new RegExp(`^\\s*\\|\\s*\\**${L}\\b`).test(l) || l.includes('`' + k + '/`')))).join('\n');
    out = out.replace(new RegExp(`\\*\\*${L}\\*\\* → \\[\`${k}/\`\\]\\(${k}/README\\.md\\);\\s*`, 'g'), '');
    if (k === 'rust') out = out.replace(/\bRust, (?=Unreal)/g, '');
  }
  return out;
}

/** Renders one bilingual Markdown document → { title, preHtml, vi, en } with TOCs. */
export function renderDoc(md, srcRel, { idPrefix = '', renderer } = {}) {
  const r = renderer || new Renderer();
  r.resolve = makeResolver(srcRel, { idPrefix });
  r.linkText = (text, href) => {
    // "../DEVELOPER-GUIDE.md", "stdio/README.md", "../unity" → readable page names
    if (!href || !/^\/developers/.test(href)) return null;
    const t = plainText(text).trim();
    const m = /^(?:\.\.\/)*(?:DEVELOPER-GUIDE\.md|README\.md)(.*)$/.exec(t);
    if (m) return escapeHtml((/README/.test(t) ? 'SDK' : 'Developer Guide') + m[1]);
    const l = /^(?:\.\.\/)*([a-z0-9-]+)(?:\/README\.md)?\/?$/.exec(t);
    if (l && PLATFORMS[l[1]]) return escapeHtml(PLATFORMS[l[1]][0]);
    return null;
  };
  const prefixIds = (html) => siteOrigin(idPrefix ? html.replace(/ id="/g, ` id="${idPrefix}`) : html);
  const parts = splitLang(String(md).replace(/[\u0000\u0001]/g, '').replace(/\t/g, '    '));
  // the document title (first "# ") becomes the page H1; language link lists are dropped
  let title = '';
  const pre = parts.pre.filter((l) => {
    if (!title && /^#\s+/.test(l)) { title = plainText(l.replace(/^#\s+/, '')); return false; }
    return !/^\s*[-*]?\s*\[(Tiếng Việt|English)\]\(#[^)]*\)(\s*·\s*\[(Tiếng Việt|English)\]\(#[^)]*\))?\s*$/.test(l);
  });
  const block = (lines, head) => {
    if (!lines) return null;
    if (head) r.slug(plainText(head.replace(/^#+\s+/, ''))); // keeps GitHub's duplicate-id numbering
    const from = r.headings.length;
    const html = prefixIds(r.blocks(lines));
    const hs = r.headings.slice(from);
    const min = Math.min(...hs.map((h) => h.level), 9);
    const toc = hs.filter((h) => h.level <= min + 1).slice(0, 80).map((h) => ({ ...h, id: idPrefix + h.id, sub: h.level > min }));
    return { html, toc };
  };
  const preHtml = prefixIds(r.blocks(pre));
  const vi = block(parts.vi, parts.viHead);
  const en = block(parts.en, parts.enHead);
  return { title, preHtml, vi, en };
}

/** The public site URL is filled in at runtime (location.origin) so pages never hard-code the hosting domain. */
const SITE = /https?:\/\/peerova\.pages\.dev/g;
export function siteOrigin(html) {
  return html
    .replace(/href="https?:\/\/peerova\.pages\.dev(\/[^"]*)?"/g, (_, p) => `href="${p || '/'}"`)
    .replace(SITE, '<span class="site-origin" data-origin="">https://…</span>');
}

const tocHtml = (toc) => toc.map((h) => `<a href="#${escapeHtml(h.id)}"${h.sub ? ' class="sub"' : ''}>${escapeHtml(h.text)}</a>`).join('');

function page({ titleVi, titleEn, desc, navHtml, bodyHtml, canonical }) {
  return `<!doctype html>
<html lang="vi" data-lang="vi" data-title-en="${escapeHtml(titleEn)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(titleVi)}</title>
<meta name="description" content="${escapeHtml(desc)}">
<meta name="theme-color" content="#070A12">
<meta property="og:type" content="website">
<meta property="og:title" content="${escapeHtml(titleEn)}">
<meta property="og:description" content="${escapeHtml(desc)}">
<meta property="og:image" content="/brand/og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="canonical" href="${escapeHtml(canonical)}">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/brand/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<link rel="stylesheet" href="/assets/style.css">
<script src="/assets/boot.js"></script>
<script type="module" src="/assets/devdocs.js"></script>
</head>
<body>
<header id="site-header"></header>
<main id="main">
<div class="wrap docs-layout dev-docs">
<nav class="docs-nav" aria-label="${escapeHtml(titleEn)}">${navHtml}</nav>
<article class="doc mdoc">
${bodyHtml}
</article>
</div>
</main>
<footer id="site-footer"></footer>
</body>
</html>
`;
}

const langBlocks = (d) => (d.en
  ? `<div lang="vi">${d.vi ? d.vi.html : ''}</div>\n<div lang="en">${d.en.html}</div>`
  : `<div>${d.vi ? d.vi.html : ''}</div>`);
const langToc = (d, headVi, headEn) => (d.en
  ? `<div lang="vi"><h4>${headVi}</h4>${tocHtml(d.vi ? d.vi.toc : [])}</div><div lang="en"><h4>${headEn}</h4>${tocHtml(d.en.toc)}</div>`
  : `<h4>${headVi}</h4>${tocHtml(d.vi ? d.vi.toc : [])}`);

function platformGrid(keys) {
  const card = (k) => {
    const [label, , , vi, en] = PLATFORMS[k];
    return `<a class="card dev-card" href="/developers/${k}"><b>${escapeHtml(label)}</b><span class="small text-2">${bi(escapeHtml(vi), escapeHtml(en))}</span></a>`;
  };
  const group = (g, vi, en) => {
    const ks = keys.filter((k) => PLATFORMS[k][1] === g);
    return ks.length ? `<h3>${bi(vi, en)}</h3><div class="dev-grid">${ks.map(card).join('')}</div>` : '';
  };
  return `<section id="platforms" class="dev-platforms">
<h2>${bi('Chọn nền tảng', 'Pick your platform')}</h2>
${group('engine', 'Game engine', 'Game engines')}${group('lang', 'Ngôn ngữ', 'Languages')}${group('other', 'Khác', 'Other')}
</section>`;
}

export function build({ write = true } = {}) {
  const keys = published();
  const outputs = new Map();
  // ---- /developers
  {
    const r = new Renderer();
    const guide = renderDoc(readFileSync(path.join(BINDINGS, 'DEVELOPER-GUIDE.md'), 'utf8'), 'DEVELOPER-GUIDE.md', { renderer: r });
    const ov = renderDoc(stripUnpublished(readFileSync(path.join(BINDINGS, 'README.md'), 'utf8')), 'README.md', { idPrefix: 'overview-' });
    const head = `<header class="dev-head">
<div class="eyebrow">SDK</div>
<h1>${bi('Tài liệu SDK cho lập trình viên', 'SDK documentation for developers')}</h1>
<p class="text-2">${bi('Tích hợp Peerova vào game hoặc ứng dụng của bạn: chọn nền tảng, làm theo hướng dẫn, chạy ví dụ có sẵn.', 'Integrate Peerova into your game or app: pick a platform, follow the guide, run the bundled examples.')}</p>
<div class="hero-cta"><a class="btn btn-primary" href="/download#sdk">${bi('Tải SDK', 'Download the SDK')}</a><a class="btn" href="/docs">${bi('Tài liệu sản phẩm', 'Product docs')}</a></div>
</header>`;
    const body = `${head}
${platformGrid(keys)}
<section id="overview" class="md-doc">
<h2>${bi('Tổng quan', 'Overview')}</h2>
${ov.preHtml}
${langBlocks(ov)}
</section>
<section id="guide" class="md-doc">
<h2>${bi('Hướng dẫn cho lập trình viên', 'Developer guide')}</h2>
${guide.preHtml}
${langBlocks(guide)}
</section>`;
    const nav = `<h4>${bi('Lập trình viên', 'Developers')}</h4><a href="#platforms">${bi('Chọn nền tảng', 'Pick your platform')}</a><a href="#overview">${bi('Tổng quan', 'Overview')}</a>${langToc(guide, 'Hướng dẫn', 'Guide')}`;
    outputs.set('developers.html', page({
      titleVi: 'Lập trình viên — Peerova', titleEn: 'Developers — Peerova', canonical: '/developers',
      desc: 'Peerova SDK documentation: integration guide, C API, and per-platform guides for Unity, Godot, Unreal, C#, C/C++, Java, Kotlin, Python, Node.js, Go and more.',
      navHtml: nav, bodyHtml: body,
    }));
  }
  // ---- /developers/<lang>
  for (const k of keys) {
    const [label, , sdkKey] = PLATFORMS[k];
    const d = renderDoc(readFileSync(path.join(BINDINGS, k, 'README.md'), 'utf8'), `${k}/README.md`);
    const dl = `/download${sdkKey ? `?sdk=${encodeURIComponent(sdkKey)}` : ''}#sdk`;
    const head = `<header class="dev-head">
<div class="eyebrow"><a href="/developers">${bi('Lập trình viên', 'Developers')}</a> / ${escapeHtml(label)}</div>
<h1>${escapeHtml(d.title || label)}</h1>
<div class="hero-cta"><a class="btn btn-primary" id="dev-download" href="${escapeHtml(dl)}">${bi('Tải SDK cho nền tảng này', 'Download this SDK')}</a><a class="btn" href="/developers#guide">${bi('Hướng dẫn chung', 'Developer guide')}</a></div>
</header>`;
    const body = `${head}
<section class="md-doc">
${d.preHtml}
${langBlocks(d)}
</section>`;
    const nav = `<h4><a href="/developers">${bi('← Lập trình viên', '← Developers')}</a></h4>${langToc(d, escapeHtml(label), escapeHtml(label))}`;
    outputs.set(`developers/${k}.html`, page({
      titleVi: `${label} — SDK Peerova`, titleEn: `${label} — Peerova SDK`, canonical: `/developers/${k}`,
      desc: `Peerova SDK for ${label}: install, quick start, events, errors and troubleshooting.`,
      navHtml: nav, bodyHtml: body,
    }));
  }
  if (write) {
    mkdirSync(path.join(PUB, 'developers'), { recursive: true });
    // drop pages of platforms that are no longer published
    for (const f of readdirSync(path.join(PUB, 'developers'))) if (!outputs.has(`developers/${f}`)) unlinkSync(path.join(PUB, 'developers', f));
    for (const [rel, html] of outputs) writeFileSync(path.join(PUB, rel), html);
  }
  return outputs;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const check = process.argv.includes('--check');
  if (check) {
    const outs = build({ write: false });
    const stale = [...outs].filter(([rel, html]) => !existsSync(path.join(PUB, rel)) || readFileSync(path.join(PUB, rel), 'utf8') !== html).map(([rel]) => rel);
    if (stale.length) { console.log('✗ developer docs are stale: ' + stale.join(', ') + ' (run node tools/build-dev-docs.mjs)'); process.exit(1); }
    console.log('✓ developer docs up to date');
  } else {
    const outs = build();
    console.log(`✓ wrote ${outs.size} pages: ${[...outs.keys()].join(', ')}`);
  }
}
