import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { webviewHtml } from '../../src/extension/webviewHtml.ts';

const root = path.join(import.meta.dirname, '..', '..');
const read = (p: string): string => fs.readFileSync(path.join(root, p), 'utf8');
const pkg = JSON.parse(read('package.json'));
const changelog = read('CHANGELOG.md');
const declared: string[] = Object.keys(pkg.contributes.configuration.properties);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...sourceFiles(rel));
    else if (entry.name.endsWith('.ts')) out.push(rel);
  }
  return out;
}

const allSource = sourceFiles('src').map(read).join('\n');
const extensionSource = sourceFiles('src/extension').map(read).join('\n');

test('every setting the code reads is declared', () => {
  const used = [...allSource.matchAll(/\blupe(?:<[^>]*>)?\(\s*'([A-Za-z.]+)'/g)].map((m) => 'agentLupe.' + m[1]);
  assert.ok(used.length >= 7, 'the settings are read through lupe()');
  for (const s of new Set(used)) assert.ok(declared.includes(s), `${s} is read but not declared`);
});

test("settings are read from the user's own settings only, never a workspace's or folder's", () => {
  // getConfiguration(...).get() merges workspace and folder values in, and for a setting no installed extension
  // declares (remote.SSH.* without Remote-SSH) they apply; inspect(...).globalValue is the user's own value.
  const calls = [...extensionSource.matchAll(/getConfiguration\([^)]*\)/g)].length;
  const uses = [...extensionSource.matchAll(/getConfiguration\([^)]*\)\s*\.(\w+)/g)].map((m) => m[1]);
  assert.equal(uses.length, calls, 'every getConfiguration() is used at once, never kept in a variable');
  for (const u of uses) assert.ok(u === 'inspect' || u === 'update', `getConfiguration().${u}`);
  assert.ok(extensionSource.includes('userValue('), 'reads go through userValue');
});

test('every declared setting is documented in the Marketplace README', () => {
  const readme = read('MARKETPLACE.md');
  for (const s of declared) assert.ok(readme.includes('`' + s + '`'), `${s} is missing from MARKETPLACE.md`);
});

test('every declared command is registered', () => {
  for (const { command } of pkg.contributes.commands ?? []) {
    assert.ok(extensionSource.includes(`registerCommand('${command}'`), `${command} is declared but not registered`);
  }
});

test('the Marketplace fields are present and equal', () => {
  for (const k of ['name', 'displayName', 'description', 'version', 'publisher', 'license', 'icon', 'repository']) {
    assert.ok(pkg[k], `package.json has no ${k}`);
  }
  assert.equal(pkg.name, 'agent-lupe');
  assert.equal(pkg.displayName, 'Agent Lupe');
  assert.equal(pkg.publisher, 'NikolayChernuha');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.author.name, 'Nikolay Chernuha');
  assert.equal(pkg.engines.vscode, '^1.85.0');
  assert.deepEqual(pkg.extensionKind, ['ui']);
  // R38: it starts with VS Code, so the status bar and notifications work before the sidebar is opened;
  // agentLupe.startWith = sidebarOpen defers everything to the view (onView).
  assert.deepEqual(pkg.activationEvents, ['onView:agentLupe.sidebar', 'onStartupFinished']);
  assert.equal(pkg.main, './dist/extension.js');
  assert.equal(pkg.icon, 'images/icon-256.png');
  assert.deepEqual(pkg.categories, ['Other', 'Visualization']);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.ok(!/claude|anthropic/i.test(pkg.name + pkg.displayName), 'the name must not use Claude or Anthropic');
});

test('the icon is a 256x256 PNG', () => {
  const buf = fs.readFileSync(path.join(root, pkg.icon));
  assert.equal(buf.subarray(1, 4).toString('latin1'), 'PNG');
  assert.equal(buf.subarray(12, 16).toString('latin1'), 'IHDR');
  assert.equal(buf.readUInt32BE(16), 256);
  assert.equal(buf.readUInt32BE(20), 256);
});

test('the LICENSE exists', () => {
  assert.ok(fs.existsSync(path.join(root, 'LICENSE')), 'LICENSE is missing');
});

test('package-lock.json carries the same name and version', () => {
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.name, pkg.name);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
});

test('the CHANGELOG has an entry for the current version', () => {
  const newest = changelog.match(/^## (\d+\.\d+\.\d+)/m);
  assert.ok(newest, 'CHANGELOG.md has no version entry');
  assert.equal(newest[1], pkg.version);
});

test('the extension has no runtime dependencies', () => {
  assert.ok(!pkg.dependencies || Object.keys(pkg.dependencies).length === 0);
});

test('agentLupe.startWith chooses between starting with VS Code and with the sidebar', () => {
  const s = pkg.contributes.configuration.properties['agentLupe.startWith'];
  assert.ok(s, 'agentLupe.startWith is declared');
  assert.deepEqual(s.enum, ['vscodeStart', 'sidebarOpen']);
  assert.equal(s.default, 'vscodeStart');
  assert.deepEqual(s.enumDescriptions, [
    'When VS Code starts: the status bar and notifications work before the sidebar is opened.',
    'When the sidebar is first opened: nothing is read until then.',
  ]);
  assert.match(s.description, /next time VS Code starts/);
});

test('every setting is application-scoped', () => {
  for (const [name, def] of Object.entries<{ scope?: string }>(pkg.contributes.configuration.properties)) {
    assert.equal(def.scope, 'application', `${name} must have scope application`);
  }
});

test('the activity bar icon uses currentColor and no other colour', () => {
  const svg = read('media/agent-lupe.svg');
  assert.ok(svg.includes('currentColor'));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(svg), 'hex colour in the icon');
  assert.ok(!/\b(?:rgb|hsl)a?\(/i.test(svg), 'rgb/hsl colour in the icon');
  for (const m of svg.matchAll(/\b(?:stroke|fill|color)="([^"]*)"/g)) {
    assert.ok(['currentColor', 'none'].includes(m[1]!), `colour value ${m[1]}`);
  }
});

test('no innerHTML or eval in src/webview', () => {
  const files = sourceFiles('src/webview');
  assert.ok(files.length > 0, 'src/webview has no scripts');
  const banned = [
    /\binnerHTML\b/,
    /\bouterHTML\b/,
    /\binsertAdjacentHTML\b/,
    /\bdocument\.write/,
    /\beval\s*\(/,
    /\bnew\s+Function\b/,
    /\bsetAttribute\(\s*['"]style['"]/,
    /\bsetAttribute\(\s*['"]on/i,
  ];
  for (const f of files) {
    const text = read(f);
    for (const re of banned) assert.ok(!re.test(text), `${f} uses ${re}`);
  }
});

test('the CSP has no remote source', () => {
  const html = webviewHtml({ cspSource: 'CSPSOURCE', nonce: 'N0nce', scriptUri: 'SCRIPT', styleUri: 'STYLE', title: 'T' });
  const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html);
  assert.ok(meta, 'no CSP meta tag');
  const directives = new Map(
    meta[1]!
      .split(';')
      .map((d) => d.trim().split(/\s+/))
      .filter((d) => d[0] !== '')
      .map((d) => [d[0]!, d.slice(1)] as const),
  );
  assert.deepEqual([...directives.keys()].sort(), ['default-src', 'img-src', 'script-src', 'style-src']);
  assert.deepEqual(directives.get('default-src'), ["'none'"]);
  assert.deepEqual(directives.get('script-src'), ["'nonce-N0nce'"]);
  assert.deepEqual(directives.get('style-src'), ['CSPSOURCE']);
  assert.deepEqual(directives.get('img-src'), ['CSPSOURCE']);
  // The only resources the page loads are the two it was given, and the script carries the nonce.
  assert.deepEqual([...html.matchAll(/\b(?:src|href)="([^"]*)"/g)].map((m) => m[1]).sort(), ['SCRIPT', 'STYLE']);
  assert.match(html, /<script nonce="N0nce" src="SCRIPT"><\/script>/);
  assert.ok(!/<script(?![^>]*\bsrc=)/.test(html), 'an inline script');
  assert.ok(!/\bstyle="/.test(html) && !/<style/.test(html), 'an inline style');
  for (const f of sourceFiles('src/extension')) {
    assert.ok(!/connect-src|unsafe-(?:inline|eval)/.test(read(f)), `${f} widens the CSP`);
  }
});

test('each webview row menu names a declared command and a webview section', () => {
  const commands = new Set((pkg.contributes.commands ?? []).map((c: { command: string }) => c.command));
  const items: { command: string; when?: string }[] = pkg.contributes.menus['webview/context'] ?? [];
  assert.ok(items.length > 0, 'no webview/context menus');
  for (const i of items) {
    assert.ok(commands.has(i.command), `${i.command} is not declared`);
    assert.match(i.when ?? '', /webviewId == 'agentLupe\.sidebar'/);
    assert.match(i.when ?? '', /webviewSection == '(?:machine|project|session)'/);
  }
});

test('the detail footer says exactly what is read, and where', () => {
  const footer = /const FOOTER =\s*'([^']*)'/.exec(read('src/webview/detail.ts'))?.[1] ?? '';
  assert.equal(
    footer,
    'Read-only. Reads ~/.claude/projects/**/*.jsonl and sessions/*.json on this PC and on the machines you connected, every 3 s. No AI calls, nothing written.',
  );
  assert.ok(read('docs/mock/approved-mock.dc.html').includes(footer), 'the approved mock carries the same footer');
});

test('the no-result setting is described with the state the UI shows', () => {
  const d: string = pkg.contributes.configuration.properties['agentLupe.noResultSeconds'].description;
  assert.match(d, /`no result`|no result/);
  assert.ok(!/waiting/.test(d), 'it says waiting, which is another state');
});
