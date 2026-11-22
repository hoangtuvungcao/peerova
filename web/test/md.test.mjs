// Markdown -> HTML converter used for the developer docs (tools/md.mjs) and the page builder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { renderMarkdown, slugify } from '../tools/md.mjs';
import { build, makeResolver, splitLang, PLATFORMS, UNPUBLISHED } from '../tools/build-dev-docs.mjs';
import { scanPublic } from '../tools/check-disclosure.mjs';
import { ROOT } from './helpers.mjs';

const md = (s, opts) => renderMarkdown(s, opts).html;

test('escapes all HTML; no raw HTML passthrough; unsafe links dropped', () => {
  const h = md('<script>alert(1)</script>\n\nHi <img src=x onerror=alert(1)> & "q" \'s\'\n\n[x](javascript:alert(1)) [y](data:text/html,1) <b>bold</b>');
  assert.ok(!/<script|<img|<b>/.test(h), h);
  assert.ok(h.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(h.includes('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;q&quot; &#39;s&#39;'));
  assert.ok(!/href="(javascript|data):/i.test(h));
  assert.ok(h.includes('<span class="mdoc-ref">x</span>'));
  // attribute injection through a link / code language
  const a = md('[t](https://ex.com/"onmouseover="x)\n\n```js" onload="x\nconst a = 1;\n```');
  assert.ok(!/" onmouseover=|" onload=/.test(a), a);
  assert.ok(a.includes('href="https://ex.com/&quot;onmouseover=&quot;x"'));
  // only <br> is understood (as a line break)
  assert.equal(md('a<br>b'), '<p>a<br>b</p>');
});

test('fenced code blocks keep content verbatim (escaped) with a language class', () => {
  const h = md('Text\n\n```cpp\n#include <vector>\n# not a heading\n**not bold** [x](y)\n```\n\n~~~\nplain <i>\n~~~');
  assert.ok(h.includes('<pre><code class="language-cpp">#include &lt;vector&gt;\n# not a heading\n**not bold** [x](y)</code></pre>'), h);
  assert.ok(h.includes('<pre><code>plain &lt;i&gt;</code></pre>'));
  assert.ok(!/<h1/.test(h));
  // indented fence inside a list item
  const l = md('1. Run:\n   ```sh\n   peerova doctor\n   ```\n2. Done');
  assert.ok(l.includes('<ol><li>Run:\n<pre><code class="language-sh">peerova doctor</code></pre></li><li>Done</li></ol>'), l);
});

test('tables (alignment, inline code with pipes, escaping)', () => {
  const h = md('| A | B | C |\n|:--|:-:|--:|\n| `a|b` | **x** | <i> |\n| 1 |');
  assert.ok(h.startsWith('<div class="table-wrap"><table><thead><tr><th style="text-align:left">A</th><th style="text-align:center">B</th><th style="text-align:right">C</th></tr></thead>'), h);
  assert.ok(h.includes('<td style="text-align:left"><code>a|b</code></td><td style="text-align:center"><strong>x</strong></td><td style="text-align:right">&lt;i&gt;</td>'), h);
  assert.ok(h.includes('<tr><td style="text-align:left">1</td><td style="text-align:center"></td><td style="text-align:right"></td></tr>'));
});

test('headings, slugs (GitHub style, duplicates), inline formatting, lists, quotes', () => {
  const { html, headings } = renderMarkdown('# Tiếng Việt\n## 1. Chọn cách tích hợp\n## FAQ\n## FAQ\n\n**b** *i* _i_ `c` ~~d~~ peerova_tunnel.py\nnext **multi\nline**\n\n- a\n  - b\n- c\n\n> **Note** x\n> y\n\n---');
  assert.deepEqual(headings.map((h) => h.id), ['tiếng-việt', '1-chọn-cách-tích-hợp', 'faq', 'faq-1']);
  assert.equal(slugify('4. Game tự chạy peerova ẩn (người chơi không chạy gì)'), '4-game-tự-chạy-peerova-ẩn-người-chơi-không-chạy-gì');
  assert.ok(html.includes('<strong>b</strong> <em>i</em> <em>i</em> <code>c</code> <del>d</del> peerova_tunnel.py'), html);
  assert.ok(html.includes('<strong>multi\nline</strong>'));
  assert.ok(html.includes('<ul><li>a\n<ul><li>b</li></ul></li><li>c</li></ul>'), html);
  assert.ok(html.includes('<blockquote><p><strong>Note</strong> x\ny</p></blockquote>'));
  assert.ok(html.endsWith('<hr>'));
});

test('link resolver maps SDK files to site pages and drops unknown files', () => {
  const r = makeResolver('unity/README.md', { pubSet: new Set(['unity', 'stdio']) });
  assert.equal(r('../DEVELOPER-GUIDE.md#error-codes'), '/developers#error-codes');
  assert.equal(r('../stdio/README.md'), '/developers/stdio');
  assert.equal(r('../stdio'), '/developers/stdio');
  assert.equal(r('../rust/README.md'), null);
  assert.equal(r('PROTOCOL.md'), null);
  assert.equal(r('#english'), '?lang=en');
  assert.equal(r('#quick-start'), '#quick-start');
  assert.equal(r('https://peerova.pages.dev/connect?app=x'), '/connect?app=x');
  assert.equal(r('javascript:alert(1)'), null);
  assert.equal(r('//evil.example/x'), null);
});

test('bilingual split at the "Tiếng Việt" / "English" headings, ignoring code fences', () => {
  const p = splitLang('# T\n\n[Tiếng Việt](#tiếng-việt) · [English](#english)\n\n---\n\n## Tiếng Việt\n\nxin chào\n```\n## English\n```\n\n---\n\n## English\n\nhello');
  assert.deepEqual(p.vi, ['', 'xin chào', '```', '## English', '```']);
  assert.deepEqual(p.en, ['', 'hello']);
});

test('generated developer pages are up to date, complete and pass the disclosure scan', () => {
  const outs = build({ write: false });
  assert.ok(outs.has('developers.html'));
  for (const k of Object.keys(PLATFORMS)) {
    if (UNPUBLISHED.has(k)) { assert.ok(!outs.has(`developers/${k}.html`), k); continue; }
    assert.ok(outs.has(`developers/${k}.html`), k);
    assert.ok(existsSync(path.join(ROOT, 'public', 'developers', `${k}.html`)), `${k} not built — run node tools/build-dev-docs.mjs`);
  }
  for (const [rel, html] of outs) {
    assert.ok(html.includes('<script type="module" src="/assets/devdocs.js"></script>'), rel);
    assert.ok(!/<script(?![^>]*src="\/assets\/(?:boot|devdocs)\.js")/.test(html), rel + ': unexpected script');
    assert.ok(!/pages\.dev/.test(html), rel);
  }
  assert.ok(outs.get('developers/unity.html').includes('href="/download?sdk=unity#sdk"'));
  assert.ok(outs.get('developers/csharp.html').includes('href="/download?sdk=dotnet#sdk"'));
  assert.deepEqual(scanPublic().filter((h) => h.startsWith('developers')), []);
});
