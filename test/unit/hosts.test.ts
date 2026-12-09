import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidTarget, parseRemoteFolder, parseSshConfigHosts } from '../../src/core/hosts.ts';

const none = (): string[] => [];
const hex = (s: string): string => Buffer.from(s, 'utf8').toString('hex');

test('ssh config hosts, skipping patterns', () => {
  const text = [
    '# comment',
    'Host *',
    '  ServerAliveInterval 30',
    'Host ubuntu-ci-2 build-box',
    '  HostName 10.0.0.2',
    'host=lower',
    'Host web-* !secret ?x good',
    'Host "quoted"',
    'Host -oProxyCommand=x',
    'Host ubuntu-ci-2',
  ].join('\n');
  assert.deepEqual(parseSshConfigHosts(text, none), ['ubuntu-ci-2', 'build-box', 'lower', 'good', 'quoted']);
});

test('Include is followed and cycles stop at depth 5', () => {
  const seen: string[] = [];
  const files: Record<string, string> = { 'conf.d/*': 'Host from-include\nInclude conf.d/*' };
  const read = (p: string): string[] => {
    seen.push(p);
    return files[p] === undefined ? [] : [files[p]];
  };
  const hosts = parseSshConfigHosts('Host top\nInclude conf.d/*', read);
  assert.deepEqual(hosts, ['top', 'from-include']);
  assert.equal(seen.length, 5);
  assert.ok(seen.every((p) => p === 'conf.d/*'));
});

test('Include passes each raw pattern to readInclude, quotes removed', () => {
  const seen: string[] = [];
  parseSshConfigHosts('Include ~/.ssh/a "b c/*" d', (p) => (seen.push(p), []));
  assert.deepEqual(seen, ['~/.ssh/a', 'b c/*', 'd']);
});

test('plain ssh-remote authority', () => {
  assert.deepEqual(parseRemoteFolder('vscode-remote://ssh-remote+ubuntu-ci-2/home/ci/repo'), {
    host: 'ubuntu-ci-2',
    path: '/home/ci/repo',
  });
  assert.deepEqual(parseRemoteFolder('vscode-remote://ssh-remote%2Bci@box/home/a%20b'), {
    host: 'ci@box',
    path: '/home/a b',
  });
});

test('hex-encoded ssh-remote authority with user', () => {
  const auth = hex('{"hostName":"ubuntu-ci-2","user":"ci"}');
  assert.deepEqual(parseRemoteFolder(`vscode-remote://ssh-remote+${auth}/srv/app`), {
    host: 'ci@ubuntu-ci-2',
    path: '/srv/app',
  });
  const noUser = hex('{"hostName":"box"}');
  assert.equal(parseRemoteFolder(`vscode-remote://ssh-remote+${noUser}/x`)?.host, 'box');
});

test('a plain host that happens to be hex is not decoded', () => {
  assert.equal(parseRemoteFolder('vscode-remote://ssh-remote+cafe/x')?.host, 'cafe');
});

test('non-ssh remote URIs are ignored', () => {
  assert.equal(parseRemoteFolder('vscode-remote://wsl+Ubuntu/home/a'), null);
  assert.equal(parseRemoteFolder('vscode-remote://dev-container+abc/work'), null);
  assert.equal(parseRemoteFolder('file:///c%3A/x'), null);
  assert.equal(parseRemoteFolder('vscode-remote://ssh-remote+-oProxyCommand=x/p'), null);
});

test('isValidTarget', () => {
  for (const ok of ['ci@ubuntu-ci-2', 'host:2222', '[::1]', 'a.b_c-d']) assert.equal(isValidTarget(ok), true, ok);
  for (const bad of ['-oProxyCommand=x', 'a b', 'a;b', '', 'a$(x)']) assert.equal(isValidTarget(bad), false, bad);
});
