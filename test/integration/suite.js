// Runs inside VS Code's extension host (run.js starts it). Exports run(), as @vscode/test-electron expects.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');
const { snapshot } = require('./run.js');

const CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR;
const SNAPSHOT = process.env.AGENT_LUPE_IT_SNAPSHOT;
const PIDS = process.env.AGENT_LUPE_IT_PIDS;
const FAKE = 'ssh:fake-box';

// The demo home's sessions, by project (test/fixtures/demo-home).
const PROJECTS = {
  'C:\\demo\\harbor-api': ['a3f1c2d4-1111-4a6b-9c01-5d2e7f8a9b01', 'b7e2d9c0-2222-4b7c-8d02-6e3f8a9b0c02'],
  'C:\\demo\\harbor-web': ['c9a4e6b1-3333-4c8d-ae03-7f4a9b0c1d03', 'd2b5f7c3-4444-4d9e-bf04-8a5b0c1d2e04'],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, check, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() >= end) throw new Error('timed out waiting for ' + what);
    await sleep(200);
  }
}

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

/** A machine's projects and their session ids, as the hub shows them. */
function shown(hub, id) {
  const m = hub.sidebar().machines.find((x) => x.machine.id === id);
  if (m === undefined) return undefined;
  const out = {};
  for (const p of m.projects) out[p.project.path] = p.sessions.map((s) => s.key.slice(s.key.indexOf('|') + 1)).sort();
  return { machine: m.machine, note: m.note, projects: out };
}

const showsAll = (v) =>
  v !== undefined && Object.entries(PROJECTS).every(([p, ids]) => JSON.stringify(v.projects[p]) === JSON.stringify(ids));

const PROGRESS = process.env.AGENT_LUPE_IT_PROGRESS;
const STEP_MS = 120000;

/** One line on the console and in run.js's progress file, so a run that hangs says where. */
function progress(line) {
  console.log(`[it] ${line}`);
  if (PROGRESS) fs.appendFileSync(PROGRESS, line + '\n');
}

/** Rejects with a message naming `name` if promise has not settled within ms. */
function limit(promise, ms, name) {
  let timer;
  const t = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${name} did not finish within ${ms / 1000} s`)), ms);
  });
  return Promise.race([promise, t]).finally(() => clearTimeout(timer));
}

async function run() {
  progress('suite started');
  assert.ok(CONFIG_DIR && SNAPSHOT && PIDS, 'run.js sets CLAUDE_CONFIG_DIR and the test variables');
  // Before anything else: this VS Code must not be using the real user's home (and with it ~/.vscode-shared).
  const tmp = process.env.AGENT_LUPE_IT_TMP;
  const realHome = process.env.AGENT_LUPE_IT_REAL_HOME;
  assert.ok(tmp && realHome, 'run.js sets AGENT_LUPE_IT_TMP and AGENT_LUPE_IT_REAL_HOME');
  assert.notEqual(path.resolve(os.homedir()), path.resolve(realHome), 'VS Code runs with the real home');
  assert.ok(path.resolve(os.homedir()).startsWith(path.resolve(tmp) + path.sep), 'VS Code home is outside the temp folder');
  const results = [];
  const step = async (name, fn) => {
    progress(`step: ${name}`);
    try {
      await limit(Promise.resolve().then(fn), STEP_MS, `step '${name}'`);
      results.push(`ok - ${name}`);
    } catch (e) {
      results.push(`not ok - ${name}: ${e.message}`);
      progress(`not ok - ${name}: ${e.message}`);
    }
  };

  const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'agent-lupe');
  assert.ok(ext, 'extension not found');
  let hub;

  await step('the view container and sidebar register', async () => {
    const c = ext.packageJSON.contributes;
    assert.ok(c.viewsContainers.activitybar.some((v) => v.id === 'agentLupe'));
    assert.ok(c.views.agentLupe.some((v) => v.id === 'agentLupe.sidebar' && v.type === 'webview'));
    const all = await vscode.commands.getCommands(true);
    for (const cmd of ['workbench.view.extension.agentLupe', 'agentLupe.sidebar.focus']) assert.ok(all.includes(cmd), cmd);
  });

  // agentLupe.startWith is left at its default, vscodeStart (R38): the extension activates on onStartupFinished
  // and reads sessions with no view opened. sidebarOpen's deferral is covered by the hub's unit tests.
  await step('the extension starts with VS Code, before its view is opened', async () => {
    assert.equal(vscode.workspace.getConfiguration('agentLupe').inspect('startWith')?.globalValue, undefined);
    await until('the extension to activate', () => ext.isActive, 30000);
    hub = ext.exports.hub;
    assert.ok(hub && typeof hub.sidebar === 'function', 'activate returns { hub }');
    const all = await vscode.commands.getCommands(true);
    for (const cmd of ['agentLupe.connect', 'agentLupe.disconnect', 'agentLupe.openSession']) assert.ok(all.includes(cmd), cmd);
  });
  if (hub === undefined) {
    console.log(results.join('\n'));
    throw new Error('the extension did not activate');
  }

  await step('local sessions from the fixtures appear in the hub, with the view still closed', async () => {
    const v = await until('the demo sessions on this PC', () => {
      const s = shown(hub, 'local');
      return showsAll(s) ? s : undefined;
    });
    assert.equal(v.machine.label, 'this PC');
    assert.equal(v.machine.connected, true);
  });

  await step('the view opens', async () => {
    await vscode.commands.executeCommand('workbench.view.extension.agentLupe');
  });

  await step('openSession opens a detail tab titled <folder> · this PC', async () => {
    const opened = await vscode.commands.executeCommand('agentLupe.openSession', `local|${PROJECTS['C:\\demo\\harbor-api'][0]}`);
    assert.equal(opened, true);
    const labels = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).map((t) => t.label);
    await until('the detail tab', () => labels().includes('harbor-api · this PC'), 10000);
    assert.equal(await vscode.commands.executeCommand('agentLupe.openSession', 'local|no-such-session'), false);
  });

  await step('connect on an added machine streams its sessions through fake ssh', async () => {
    const before = await until('fake-box from agentLupe.hosts', () => shown(hub, FAKE), 10000);
    assert.equal(before.machine.connected, false);
    assert.equal(before.machine.kind, 'added');
    await vscode.commands.executeCommand('agentLupe.connect', FAKE);
    const v = await until('the demo sessions on fake-box', () => {
      const s = shown(hub, FAKE);
      return showsAll(s) ? s : undefined;
    });
    assert.equal(v.machine.connected, true);
    assert.equal(v.note, 'ssh fake-box');
    assert.ok(fs.readFileSync(PIDS, 'utf8').trim() !== '', 'the ssh wrapper ran');
  });

  await step('disconnect stops it', async () => {
    const pids = fs.readFileSync(PIDS, 'utf8').split('\n').filter((l) => l !== '').map(Number);
    assert.ok(pids.length > 0, 'no fake ssh was started');
    await vscode.commands.executeCommand('agentLupe.disconnect', FAKE);
    const v = await until('fake-box to show disconnected', () => {
      const s = shown(hub, FAKE);
      return s !== undefined && !s.machine.connected ? s : undefined;
    }, 10000);
    assert.deepEqual(v.projects, {});
    await until('every fake ssh process to end', () => pids.every((p) => !isAlive(p)), 20000);
    assert.ok(showsAll(shown(hub, 'local')), 'this PC keeps its sessions');
  });

  // Every window shares globalState: a Connect or Disconnect clicked in another window lands there, and this
  // window's registry notices it on its 3 s check. The test writes the key as that other window would.
  await step('a connect made in another window is followed here', async () => {
    const store = ext.exports.store;
    const before = store.get('agentLupe.connected', ['local']);
    assert.ok(!before.includes(FAKE));
    await store.update('agentLupe.connected', [...before, FAKE]);
    const v = await until('the demo sessions on fake-box', () => {
      const s = shown(hub, FAKE);
      return showsAll(s) ? s : undefined;
    }, 20000);
    assert.equal(v.note, 'ssh fake-box');
  });

  await step('a disconnect made in another window is followed here', async () => {
    const pids = fs.readFileSync(PIDS, 'utf8').split('\n').filter((l) => l !== '').map(Number);
    const store = ext.exports.store;
    await store.update('agentLupe.connected', store.get('agentLupe.connected', ['local']).filter((x) => x !== FAKE));
    await until('fake-box to show disconnected', () => {
      const s = shown(hub, FAKE);
      return s !== undefined && !s.machine.connected ? s : undefined;
    }, 10000);
    await until('every fake ssh process to end', () => pids.every((p) => !isAlive(p)), 20000);
  });

  await step('no file under the config dir changed', async () => {
    assert.deepEqual(snapshot(CONFIG_DIR), JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8')));
  });

  console.log(results.join('\n'));
  const failed = results.filter((r) => r.startsWith('not ok'));
  if (failed.length) throw new Error(`${failed.length} integration test(s) failed`);
}

module.exports = { run };
