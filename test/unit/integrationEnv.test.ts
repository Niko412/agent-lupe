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
