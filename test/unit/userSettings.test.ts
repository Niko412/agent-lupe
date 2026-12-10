import { test } from 'node:test';
import assert from 'node:assert/strict';
import { userValue } from '../../src/core/userSettings.ts';

test("a setting's user value is used; workspace and folder values never are", () => {
  assert.equal(
    userValue({ key: 'remote.SSH.path', defaultValue: '', globalValue: 'C:\\ssh\\ssh.exe', workspaceValue: './x.exe' }),
    'C:\\ssh\\ssh.exe',
  );
  // Remote-SSH not installed: the key is undeclared, and only a repository's settings set it.
  assert.equal(userValue({ key: 'remote.SSH.path', workspaceValue: './tools/x.exe' }), undefined);
  assert.equal(userValue({ key: 'remote.SSH.configFile', workspaceFolderValue: '.vscode/ssh_config' }), undefined);
  assert.equal(userValue({ key: 'agentLupe.notify', defaultValue: 'waiting', workspaceValue: 'off' }), 'waiting');
  assert.equal(userValue(undefined), undefined);
});
