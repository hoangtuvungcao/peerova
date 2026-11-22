// Small, safe Markdown -> HTML converter for the developer docs (no dependencies).
// Supports: ATX headings (GitHub-style ids), paragraphs, ordered/unordered (nested) lists, GFM tables,
// fenced code blocks (``` / ~~~, language class), blockquotes, horizontal rules, inline code, bold/italic,
// strikethrough, links / autolinks / bare URLs, images (rendered as their alt text).
// Every character of the source is HTML-escaped; raw HTML is never passed through.
// Link targets go through `opts.resolveLink(url)` which returns a safe href or null (= render text only).

export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** GitHub-style heading slug from plain text (unicode letters kept). */
export function slugify(text) {
  return String(text).trim().toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/** Plain text of an inline markdown string (for slugs / TOC). */
export function plainText(md) {
  return String(md)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/(\*\*|__|\*|_|~~)/g, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1');
}

const SAFE_SCHEME = /^(https?:|mailto:)/i;
function defaultResolve(url) {
  if (url.startsWith('#')) return url;
  if (SAFE_SCHEME.test(url)) return url;
  return null;
}

const FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const HR = /^ {0,3}([-*_])([ \t]*\1){2,}[ \t]*$/;
const BULLET = /^( *)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;

export class Renderer {
  constructor(opts = {}) {
    this.resolve = opts.resolveLink || defaultResolve;
    this.slugs = new Map();
    this.headings = []; // { level, id, text }
  }

  slug(text) {
    const base = slugify(text) || 'section';
    const n = this.slugs.get(base);
    this.slugs.set(base, n === undefined ? 1 : n + 1);
    return n === undefined ? base : `${base}-${n}`;
  }

  // ------------------------------------------------------------- inline
  inline(src) {
    const toks = [];
    const ph = (html) => { toks.push(html); return `\u0000${toks.length - 1}\u0000`; };
    let out = '';
    let i = 0;
    const s = String(src).replace(/\u0000/g, '');
    while (i < s.length) {
      const ch = s[i];
      if (ch === '\\' && i + 1 < s.length && /[\\`*_{}[\]()#+\-.!|>~<]/.test(s[i + 1])) { out += ph(escapeHtml(s[i + 1])); i += 2; continue; }
      if (ch === '`') {
        let n = 0; while (s[i + n] === '`') n++;
        const fence = '`'.repeat(n);
        const end = s.indexOf(fence, i + n);
        if (end > -1 && s[end + n] !== '`') {
          let code = s.slice(i + n, end);
          if (/^ .* $/.test(code)) code = code.slice(1, -1);
          out += ph(`<code>${escapeHtml(code)}</code>`); i = end + n; continue;
        }
        out += ph(escapeHtml(fence)); i += n; continue;
      }
      if (ch === '!' && s[i + 1] === '[') {
        const l = this.parseLink(s, i + 1);
        if (l) { out += ph(escapeHtml(l.text)); i = l.end; continue; }
      }
      if (ch === '[') {
        const l = this.parseLink(s, i);
        if (l) {
          const href = this.resolve(l.url);
          const inner = (this.linkText && this.linkText(l.text, href)) || this.inline(l.text);
          out += ph(href ? `<a href="${escapeHtml(href)}"${/^https?:/i.test(href) ? ' rel="noopener"' : ''}>${inner}</a>` : `<span class="mdoc-ref">${inner}</span>`);
          i = l.end; continue;
        }
      }
      if (ch === '\u0001') { out += ph('\u0001'); i++; continue; }
      if (ch === '<') {
        if (/^<br\s*\/?>/i.test(s.slice(i, i + 6))) { const m = /^<br\s*\/?>/i.exec(s.slice(i)); out += ph('<br>'); i += m[0].length; continue; }
        const m = /^<(https?:\/\/[^\s<>]+)>/.exec(s.slice(i));
        if (m) { out += ph(`<a href="${escapeHtml(m[1])}" rel="noopener">${escapeHtml(m[1])}</a>`); i += m[0].length; continue; }
      }
      if ((ch === 'h' || ch === 'H') && /^https?:\/\//i.test(s.slice(i, i + 8)) && (i === 0 || /[\s(*_]/.test(s[i - 1]))) {
        const m = /^https?:\/\/[^\s<>()`]*[^\s<>()`.,;:!?'"*_]/i.exec(s.slice(i));
        if (m) { out += ph(`<a href="${escapeHtml(m[0])}" rel="noopener">${escapeHtml(m[0])}</a>`); i += m[0].length; continue; }
      }
      out += ch; i++;
    }
    let h = escapeHtml(out);
    h = h.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
      .replace(/\*(?=[^\s*])([^*]*?[^\s*])\*/g, '<em>$1</em>')
      .replace(/\*(?=[^\s*])([^*])\*/g, '<em>$1</em>')
      .replace(/(^|[^\w])_(?=[^\s_])([^_]*?[^\s_]|[^\s_])_(?!\w)/g, '$1<em>$2</em>')
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
    // tokens can nest (links contain rendered inline); expand until stable
    for (let k = 0; k < 5 && h.includes('\u0000'); k++) h = h.replace(/\u0000(\d+)\u0000/g, (_, n) => toks[+n]);
    return h;
  }

  /** Parses [text](url "title") at s[i] === '['. Returns { text, url, end } or null. */
  parseLink(s, i) {
    let depth = 0, j = i;
    for (; j < s.length; j++) {
      if (s[j] === '\\') { j++; continue; }
      if (s[j] === '`') { const e = s.indexOf('`', j + 1); if (e > -1) { j = e; continue; } }
      if (s[j] === '[') depth++;
      else if (s[j] === ']') { depth--; if (depth === 0) break; }
    }
    if (depth !== 0 || s[j + 1] !== '(') return null;
    let k = j + 2, pd = 1;
    for (; k < s.length; k++) { if (s[k] === '(') pd++; else if (s[k] === ')') { pd--; if (pd === 0) break; } }
    if (pd !== 0) return null;
    let url = s.slice(j + 2, k).trim();
    const t = /^(\S+)\s+["'(].*["')]$/.exec(url);
    if (t) url = t[1];
    if (url.startsWith('<') && url.endsWith('>')) url = url.slice(1, -1);
    return { text: s.slice(i + 1, j), url, end: k + 1 };
  }

  // ------------------------------------------------------------- blocks
  render(md) { return this.blocks(String(md).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n')); }

  blocks(lines) {
    const out = [];
    let i = 0;
    const isBlank = (l) => /^\s*$/.test(l);
    const startsBlock = (l, next) => FENCE.test(l) || HEADING.test(l) || HR.test(l) || QUOTE.test(l) || BULLET.test(l) || (l.includes('|') && next !== undefined && TABLE_SEP.test(next) && next.includes('-'));
    while (i < lines.length) {
      const line = lines[i];
      if (isBlank(line)) { i++; continue; }
      let m;
      if ((m = FENCE.exec(line))) {
        const [, indent, fence, langRaw] = m;
        const body = [];
        i++;
        while (i < lines.length && !(new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(lines[i]))) {
          body.push(indent ? lines[i].replace(new RegExp(`^ {0,${indent.length}}`), '') : lines[i]); i++;
        }
        i++;
        const lang = langRaw.toLowerCase().replace(/[^a-z0-9+#_-]/g, '').slice(0, 20);
        out.push(`<pre><code${lang ? ` class="language-${escapeHtml(lang)}"` : ''}>${escapeHtml(body.join('\n'))}</code></pre>`);
        continue;
      }
      if ((m = HEADING.exec(line))) {
        const level = m[1].length; const text = m[2];
        const id = this.slug(plainText(text));
        this.headings.push({ level, id, text: plainText(text) });
        out.push(`<h${level} id="${escapeHtml(id)}">${this.inline(text)}</h${level}>`);
        i++; continue;
      }
      if (HR.test(line)) { out.push('<hr>'); i++; continue; }
      if (QUOTE.test(line)) {
        const q = [];
        while (i < lines.length && !isBlank(lines[i]) && (QUOTE.test(lines[i]) || !startsBlock(lines[i], lines[i + 1]))) {
          const mm = QUOTE.exec(lines[i]); q.push(mm ? mm[1] : lines[i]); i++;
        }
        out.push(`<blockquote>${this.blocks(q)}</blockquote>`);
        continue;
      }
      if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
        const head = splitRow(line);
        const align = splitRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : /^:-+/.test(c) ? 'left' : ''));
        i += 2;
        const rows = [];
        while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) { rows.push(splitRow(lines[i])); i++; }
        const cell = (tag, c, k) => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${this.inline(c)}</${tag}>`;
        out.push(`<div class="table-wrap"><table><thead><tr>${head.map((c, k) => cell('th', c, k)).join('')}</tr></thead><tbody>${
          rows.map((r) => `<tr>${head.map((_, k) => cell('td', r[k] || '', k)).join('')}</tr>`).join('')}</tbody></table></div>`);
        continue;
      }
      if ((m = BULLET.exec(line))) {
        const ordered = /\d/.test(m[2]);
        const baseIndent = m[1].length;
        const items = [];
        let cur = null;
        while (i < lines.length) {
          const l = lines[i];
          const b = BULLET.exec(l);
          if (b && b[1].length <= baseIndent + 1 && /\d/.test(b[2]) === ordered && b[1].length >= baseIndent - 1) {
            cur = { lines: [b[3]], start: ordered ? parseInt(b[2], 10) : 0, contentIndent: b[1].length + b[2].length + 1 }; items.push(cur); i++; continue;
          }
          if (isBlank(l)) {
            // a list continues across a blank line only if the next non-blank line is indented or another item
            let j = i + 1; while (j < lines.length && isBlank(lines[j])) j++;
            const nx = lines[j];
            const nb = nx !== undefined && BULLET.exec(nx);
            if (nx !== undefined && ((/^\s+/.exec(nx) || [''])[0].length > baseIndent || (nb && nb[1].length <= baseIndent + 1 && /\d/.test(nb[2]) === ordered))) { cur.lines.push(''); i++; continue; }
            break;
          }
          const ind = (/^ */.exec(l) || [''])[0].length;
          if (ind > baseIndent) { cur.lines.push(l.slice(Math.min(ind, cur.contentIndent))); i++; continue; }
          if (b || startsBlock(l, lines[i + 1])) break;
          cur.lines.push(l.trim()); i++; // lazy continuation
        }
        const lis = items.map((it) => {
          let html = this.blocks(it.lines);
          const single = /^<p>([\s\S]*)<\/p>$/.exec(html);
          if (single && !single[1].includes('<p>')) html = single[1];
          else html = html.replace(/^<p>([\s\S]*?)<\/p>/, '$1');
          return `<li>${html}</li>`;
        }).join('');
        const start = ordered && items[0].start !== 1 ? ` start="${items[0].start}"` : '';
        out.push(ordered ? `<ol${start}>${lis}</ol>` : `<ul>${lis}</ul>`);
        continue;
      }
      // paragraph
      const para = [];
      while (i < lines.length && !isBlank(lines[i]) && (para.length === 0 || !startsBlock(lines[i], lines[i + 1]))) { para.push(lines[i]); i++; }
      // inline formatting may span lines; hard breaks (two spaces / backslash) become <br>
      const html = this.inline(para.map((l, k) => {
        const hard = k < para.length - 1 && (/ {2,}$/.test(l) || /\\$/.test(l));
        return l.replace(/\\$/, '').trim() + (hard ? '\u0001' : '');
      }).join('\n')).replace(/\u0001/g, '<br>');
      out.push(`<p>${html}</p>`);
    }
    return out.join('\n');
  }
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = []; let cur = ''; let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
    if (c === '`') inCode = !inCode;
    if (c === '|' && !inCode) { cells.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

/** Convenience: render a markdown string; returns { html, headings }. */
export function renderMarkdown(md, opts) {
  const r = new Renderer(opts);
  const html = r.render(md);
  return { html, headings: r.headings };
}
