import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

// run.js is CommonJS (the extension host requires suite.js, which requires run.js).
const require = createRequire(import.meta.url);
const { isolatedEnv, assertIsolated } = require('../integration/run.js') as {
  isolatedEnv(tmp: string, platform: string): Record<string, string>;
  assertIsolated(env: Record<string, string>, tmp: string, realHome: string): void;
};

const TMP = path.resolve('/tmp/al-it-x');
const inside = (p: string): boolean => path.resolve(p).startsWith(TMP + path.sep);

test('the launched VS Code gets its own home and app folders on Windows', () => {
  const env = isolatedEnv(TMP, 'win32');
  for (const k of ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA']) {
    assert.ok(env[k] !== undefined && inside(env[k]), `${k} is inside the temp folder`);
  }
});

test('the launched VS Code gets its own home and XDG folders on Linux and macOS', () => {
  for (const platform of ['linux', 'darwin']) {
    const env = isolatedEnv(TMP, platform);
    for (const k of ['HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME']) {
      assert.ok(env[k] !== undefined && inside(env[k]), `${platform}: ${k} is inside the temp folder`);
    }
  }
});

test('a launch whose home is the real home is refused', () => {
  const realHome = path.resolve('/home/someone');
  assert.throws(() => assertIsolated({ HOME: realHome, USERPROFILE: realHome }, TMP, realHome), /real home/);
  assert.throws(() => assertIsolated({}, TMP, realHome), /real home|temp folder/);
  assert.doesNotThrow(() => assertIsolated(isolatedEnv(TMP, process.platform), TMP, realHome));
});

const more = require('../integration/run.js') as {
  vsCodeArgs(platform: string, userData: string, extensions: string, trace: boolean): string[];
  within<T>(promise: Promise<T>, ms: number, what: string, onTimeout: () => void): Promise<T>;
  progressReport(file: string): string;
};

test('on macOS the launched VS Code uses a mock keychain, never a real one', () => {
  // With its own HOME there is no login keychain, and Electron's safe storage blocks VS Code's main process on
  // the Security framework; with the real one it would write a "Code Safe Storage" item to the user's keychain.
  const mac = more.vsCodeArgs('darwin', '/t/u', '/t/x', false);
  assert.ok(mac.includes('--use-mock-keychain'));
  assert.ok(mac.includes('--user-data-dir=/t/u') && mac.includes('--extensions-dir=/t/x'));
  for (const platform of ['win32', 'linux']) assert.ok(!more.vsCodeArgs(platform, '/t/u', '/t/x', false).includes('--use-mock-keychain'));
});

test('VS Code logs at trace level only when asked', () => {
  assert.ok(!more.vsCodeArgs('linux', '/t/u', '/t/x', false).some((a) => a.startsWith('--log')));
  assert.ok(more.vsCodeArgs('linux', '/t/u', '/t/x', true).includes('--log=trace'));
});

test('within settles with the promise, or fails with its message after calling onTimeout', async () => {
  assert.equal(await more.within(Promise.resolve(7), 1000, 'x', () => assert.fail('timed out')), 7);
  let called = false;
  await assert.rejects(
    more.within(new Promise(() => {}), 20, 'VS Code did not finish', () => (called = true)),
    /VS Code did not finish/,
  );
  assert.ok(called);
});

test('the progress report names the last step, or says the suite never started', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'al-pr-'));
  try {
    const file = path.join(dir, 'progress');
    assert.match(more.progressReport(file), /never started/);
    fs.writeFileSync(file, 'suite started\nstep: the extension activates when the view opens\n');
    assert.match(more.progressReport(file), /step: the extension activates when the view opens$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
