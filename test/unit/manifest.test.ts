import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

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
  const used = [...allSource.matchAll(/\.get(?:<[^>]*>)?\(\s*'([A-Za-z.]+)'/g)].map((m) => 'agentLupe.' + m[1]);
  for (const s of new Set(used)) assert.ok(declared.includes(s), `${s} is read but not declared`);
});

// Skipped until MARKETPLACE.md exists (task 13); it switches itself on once the file is there.
const marketplaceMissing = !fs.existsSync(path.join(root, 'MARKETPLACE.md'));
test('every declared setting is documented in the Marketplace README', { skip: marketplaceMissing }, () => {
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
  assert.deepEqual(pkg.activationEvents, ['onView:agentLupe.sidebar']);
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
