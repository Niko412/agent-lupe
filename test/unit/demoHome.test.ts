import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { materialiseDemoHome } from '../support/demoHome.ts';
import { parseStatusFile } from '../../src/core/status.ts';

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

function jsonlFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? jsonlFiles(path.join(dir, e.name)) : e.name.endsWith('.jsonl') ? [path.join(dir, e.name)] : []));
}

test('a materialised demo home is live now, and dispose leaves nothing behind', async () => {
  const now = Date.now();
  const home = await materialiseDemoHome({ now });
  const { configDir } = home;
  let pids: number[] = [];
  try {
    assert.ok(configDir.startsWith(os.tmpdir()), 'the copy lives in the temp folder');
    assert.notEqual(path.resolve(configDir), path.resolve(os.homedir(), '.claude'));

    // Every status file is named after a running process and read as live without forcing it.
    const sessions = path.join(configDir, 'sessions');
    const names = fs.readdirSync(sessions);
    assert.equal(names.length, 2);
    let waiting = 0;
    for (const name of names) {
      const pid = Number(name.replace(/\.json$/, ''));
      pids.push(pid);
      const rec = parseStatusFile(name, fs.readFileSync(path.join(sessions, name), 'utf8'), isAlive(pid));
      assert.ok(rec !== null);
      assert.equal(rec.pid, pid);
      assert.equal(rec.alive, true, `${name} is not live`);
      if (rec.status === 'waiting') waiting++;
      assert.ok(now - (rec.statusUpdatedAt ?? 0) < 60 * 60_000);
    }
    assert.equal(waiting, 1);

    // Every event and every log file falls inside the 60-minute window, the newest at now, gaps kept.
    const files = jsonlFiles(path.join(configDir, 'projects'));
    assert.equal(files.length, 5);
    const stamps: number[] = [];
    for (const f of files) {
      assert.ok(now - fs.statSync(f).mtimeMs < 60 * 60_000, `${f} mtime is old`);
      for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
        if (line === '') continue;
        const t = (JSON.parse(line) as { timestamp?: string }).timestamp;
        if (t !== undefined) stamps.push(Date.parse(t));
      }
    }
    assert.equal(Math.max(...stamps), now);
    assert.equal(Math.max(...stamps) - Math.min(...stamps), 45_000);
  } finally {
    await home.dispose();
  }
  assert.ok(!fs.existsSync(configDir), 'the temp copy is removed');
  for (const pid of pids) assert.equal(isAlive(pid), false, `process ${pid} still runs`);
  pids = [];
});

test('the checked-in fixture is left as it was', async () => {
  const fixture = path.join(import.meta.dirname, '..', 'fixtures', 'demo-home', '.claude', 'sessions');
  const before = fs.readdirSync(fixture).sort();
  const home = await materialiseDemoHome();
  await home.dispose();
  assert.deepEqual(fs.readdirSync(fixture).sort(), before);
});
