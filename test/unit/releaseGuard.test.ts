// Runs scripts/release-guard.sh against throwaway git repositories, with a fake `gh` on the PATH.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const GUARD = path.join(here, '..', '..', 'scripts', 'release-guard.sh');
const noBash = spawnSync('bash', ['-c', 'command -v git >/dev/null && command -v unzip >/dev/null'], { stdio: 'ignore' }).status !== 0 && 'needs bash with git and unzip';

interface Repo {
  work: string;
  git: (...args: string[]) => string;
  env: NodeJS.ProcessEnv;
}

interface RepoOptions {
  version?: string;
  changelog?: string;
  lock?: string;
  tags?: string[];
  released?: boolean;
  /** The body of the newest CHANGELOG section; earlier sections keep "- change". */
  notes?: string;
}

function sh(cwd: string, cmd: string, args: string[]): string {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

// A repo with an origin, package.json at `version`, a CHANGELOG entry, and the given earlier tags.
function makeRepo(options: RepoOptions = {}): Repo {
  const version = options.version ?? '1.2.0';
  const changelog = options.changelog ?? version;
  const lockVersion = options.lock ?? version;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
  const origin = path.join(dir, 'origin.git');
  const work = path.join(dir, 'work');
  const bin = path.join(dir, 'bin');
  sh(dir, 'git', ['init', '-q', '--bare', '-b', 'main', origin]);
  sh(dir, 'git', ['init', '-q', '-b', 'main', work]);
  const git = (...a: string[]): string => sh(work, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'tag.gpgSign=false', '-c', 'commit.gpgSign=false', ...a]);
  git('remote', 'add', 'origin', origin);
  const commit = (v: string, c: string, l: string = v, notes = '- change'): void => {
    fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'x', version: v }));
    fs.writeFileSync(path.join(work, 'package-lock.json'), JSON.stringify({ name: 'x', version: l, packages: { '': { version: l } } }));
    fs.writeFileSync(path.join(work, 'CHANGELOG.md'), `# Changelog\n\n## ${c}\n\n${notes}\n\n## 0.0.1\n\nUnreleased at first.\n`);
    git('add', '-A');
    git('commit', '-q', '-m', v);
  };
  for (const t of options.tags ?? []) {
    commit(t.slice(1), t.slice(1));
    git('tag', t);
  }
  commit(version, changelog, lockVersion, options.notes);
  git('push', '-q', 'origin', 'main', '--tags');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nexit ${options.released === true ? 0 : 1}\n`, { mode: 0o755 });
  return { work, git, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` } };
}

function guard(repo: Repo, ...args: string[]): { code: number | null; out: string } {
  const r = spawnSync('bash', [GUARD, ...args], { cwd: repo.work, env: repo.env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

function tagAndPush(repo: Repo, tag: string): void {
  repo.git('tag', tag);
  repo.git('push', '-q', 'origin', tag);
}

// A zip with stored (uncompressed) entries: enough for `unzip -p`, with no zip tool needed.
function zip(file: string, entries: Record<string, string>): void {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.from(text, 'utf8');
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const centralDir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(file, Buffer.concat([...locals, centralDir, end]));
}

function makeVsix(dir: string, pkgVersion: string, manifestVersion: string): string {
  const file = path.join(dir, 'x.vsix');
  const manifest = `<PackageManifest><Metadata><Identity Language="en-US" Id="x" Version="${manifestVersion}" Publisher="p"/></Metadata></PackageManifest>`;
  zip(file, { 'extension/package.json': JSON.stringify({ version: pkgVersion }), 'extension.vsixmanifest': manifest });
  return file;
}

void test('a new, higher tag on main that every version field agrees with passes', { skip: noBash }, () => {
  const repo = makeRepo({ version: '1.2.0', tags: ['v1.0.0', 'v1.1.0'] });
  tagAndPush(repo, 'v1.2.0');
  const r = guard(repo, 'tag', 'v1.2.0');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /passes/);
});

void test('a tag that is not vX.Y.Z is refused', { skip: noBash }, () => {
  const repo = makeRepo();
  for (const t of ['1.2.0', 'v1.2', 'v1.2.0-beta', 'v01.2.0', 'release']) {
    const r = guard(repo, 'tag', t);
    assert.notEqual(r.code, 0, t);
    assert.match(r.out, /not vX\.Y\.Z/);
  }
});

void test('package.json disagreeing with the tag is refused', { skip: noBash }, () => {
  const repo = makeRepo({ version: '1.2.0' });
  tagAndPush(repo, 'v1.3.0');
  const r = guard(repo, 'tag', 'v1.3.0');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /package\.json says 1\.2\.0/);
});

void test('a package-lock.json disagreeing with the tag is refused', { skip: noBash }, () => {
  const repo = makeRepo({ version: '1.2.0', lock: '1.1.0' });
  tagAndPush(repo, 'v1.2.0');
  const r = guard(repo, 'tag', 'v1.2.0');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /package-lock\.json says '1\.1\.0 1\.1\.0'/);
});

void test('a CHANGELOG without an entry for the version is refused', { skip: noBash }, () => {
  const repo = makeRepo({ version: '1.2.0', changelog: '1.1.0' });
  tagAndPush(repo, 'v1.2.0');
  const r = guard(repo, 'tag', 'v1.2.0');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /CHANGELOG\.md's newest entry is '1\.1\.0'/);
});

void test('a CHANGELOG whose newest entry still says Unreleased is refused', { skip: noBash }, () => {
  for (const notes of ['Unreleased. The first version.', '- change\n\n_unreleased_']) {
    const repo = makeRepo({ version: '1.2.0', notes });
    tagAndPush(repo, 'v1.2.0');
    const r = guard(repo, 'tag', 'v1.2.0');
    assert.notEqual(r.code, 0, notes);
    assert.match(r.out, /CHANGELOG\.md's 1\.2\.0 entry still says Unreleased/);
  }
});

void test('a tag on a commit that is not on main is refused', { skip: noBash }, () => {
  const repo = makeRepo({ version: '1.2.0' });
  repo.git('switch', '-q', '-c', 'side');
  repo.git('commit', '-q', '--allow-empty', '-m', 'side');
  tagAndPush(repo, 'v1.2.0');
  const r = guard(repo, 'tag', 'v1.2.0');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /is not on origin\/main/);
});

void test('a tag lower than the latest release is refused', { skip: noBash }, () => {
  const repo = makeRepo({ version: '1.1.5', tags: ['v1.0.0', 'v1.2.0'] });
  tagAndPush(repo, 'v1.1.5');
  const r = guard(repo, 'tag', 'v1.1.5');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /not higher than the latest release v1\.2\.0/);
});

void test('versions compare as numbers, not text', { skip: noBash }, () => {
  const repo = makeRepo({ version: '1.10.0', tags: ['v1.9.0'] });
  tagAndPush(repo, 'v1.10.0');
  const r = guard(repo, 'tag', 'v1.10.0');
  assert.equal(r.code, 0, r.out);
});

void test('a version already released is refused', { skip: noBash }, () => {
  const repo = makeRepo({ version: '1.2.0', released: true });
  tagAndPush(repo, 'v1.2.0');
  const r = guard(repo, 'tag', 'v1.2.0');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /already released/);
});

void test('a .vsix built at the tag version passes', { skip: noBash }, () => {
  const repo = makeRepo();
  const r = guard(repo, 'vsix', 'v1.2.0', makeVsix(repo.work, '1.2.0', '1.2.0'));
  assert.equal(r.code, 0, r.out);
});

void test('a .vsix whose package.json or manifest disagrees with the tag is refused', { skip: noBash }, () => {
  const repo = makeRepo();
  let r = guard(repo, 'vsix', 'v1.2.0', makeVsix(repo.work, '1.1.0', '1.2.0'));
  assert.notEqual(r.code, 0);
  assert.match(r.out, /\.vsix package\.json says 1\.1\.0/);
  r = guard(repo, 'vsix', 'v1.2.0', makeVsix(repo.work, '1.2.0', '1.1.0'));
  assert.notEqual(r.code, 0);
  assert.match(r.out, /\.vsix manifest says 1\.1\.0/);
});
