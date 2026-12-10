// Launches a real VS Code (VSCODE_VERSION, default stable) with the extension and runs suite.js inside it.
// The local machine reads a live copy of the demo home (test/support/demoHome.ts: timestamps shifted to now,
// placeholder processes for the status files' pids); `fake-box`, an added machine, is reached through a wrapper
// that stands in for ssh and runs test/fake-ssh.mjs. VS Code gets its own user data and extensions folders in a
// temp folder, its own home (isolatedEnv), and every other extension is disabled. Run with `npm run test:integration`
// after `npm run build`. VS Code is stopped after AGENT_LUPE_IT_TIMEOUT_MS (10 minutes); run.js then prints the
// suite's last step and VS Code's logs (AGENT_LUPE_IT_TRACE=1 makes them trace level).
//
// CommonJS (test/integration/package.json) because the extension host loads suite.js with require; demoHome.ts is
// imported dynamically, so Node needs --experimental-strip-types, as `npm test` does.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { runTests } = require('@vscode/test-electron');

const ROOT = path.join(__dirname, '..', '..');
const FAKE_SSH = path.join(ROOT, 'test', 'fake-ssh.mjs');

/** Paths, sizes and modification times of every file under dir, sorted. */
function snapshot(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const s = fs.statSync(p);
        out.push({ path: path.relative(dir, p), size: s.size, mtimeMs: s.mtimeMs });
      }
    }
  };
  walk(dir);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

const csharpString = (s) => '@"' + s.replace(/"/g, '""') + '"';

/**
 * The ssh stand-in that agentLupe.sshPath names. It runs `node test/fake-ssh.mjs <args>` and appends the fake
 * ssh's pid to `pids`, so the suite can check a disconnect stopped it.
 * POSIX: a sh script that execs node (same pid). Windows: Node refuses to spawn a .cmd without a shell
 * (EINVAL), and the extension never uses one, so the wrapper is a small .exe compiled here with the C# compiler
 * that ships with Windows (.NET Framework); it passes its own command line on unchanged. A Windows machine has no
 * `sh`, so it fails `sh -s` the way such a machine does (FAKE_SSH_MODE=nosh) and the extension falls back to
 * PowerShell, as it would over real ssh.
 */
function writeSshWrapper(dir, pids) {
  if (process.platform !== 'win32') {
    const file = path.join(dir, 'ssh');
    const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
    fs.writeFileSync(file, `#!/bin/sh\necho $$ >> ${q(pids)}\nexec ${q(process.execPath)} ${q(FAKE_SSH)} "$@"\n`, { mode: 0o755 });
    return file;
  }
  const src = path.join(dir, 'fake-ssh.cs');
  const exe = path.join(dir, 'ssh.exe');
  fs.writeFileSync(
    src,
    `using System;
using System.Diagnostics;
using System.IO;

static class FakeSsh {
  static int Main() {
    string line = Environment.CommandLine;
    int i = 0;
    if (line.StartsWith("\\"")) i = line.IndexOf('"', 1) + 1;
    else while (i < line.Length && line[i] != ' ' && line[i] != '\\t') i++;
    ProcessStartInfo psi = new ProcessStartInfo(${csharpString(process.execPath)}, "\\"" + ${csharpString(FAKE_SSH)} + "\\"" + line.Substring(i));
    psi.UseShellExecute = false;
    psi.EnvironmentVariables["FAKE_SSH_MODE"] = "nosh";
    Process p = Process.Start(psi);
    File.AppendAllText(${csharpString(pids)}, p.Id + "\\n");
    p.WaitForExit();
    return p.ExitCode;
  }
}
`,
  );
  const fw = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET');
  const csc = ['Framework64', 'Framework']
    .map((d) => path.join(fw, d, 'v4.0.30319', 'csc.exe'))
    .find((f) => fs.existsSync(f));
  if (csc === undefined) throw new Error('the .NET Framework C# compiler (csc.exe) was not found');
  execFileSync(csc, ['/nologo', '/target:exe', `/out:${exe}`, src], { stdio: ['ignore', 'ignore', 'inherit'] });
  return exe;
}

/**
 * Removes the temp folder. On Windows, Chromium's sandboxed network service leaves cache folders in VS Code's user
 * data folder that grant access only to its AppContainer, not to the user, so the user (their owner) is granted
 * full control first with icacls. A file still held by a VS Code helper is retried (rmSync waits retryDelay
 * longer on each retry: about 9 s in all); a folder that cannot be removed is reported, not failed on.
 */
function removeTemp(dir) {
  if (process.platform === 'win32') {
    const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : process.env.USERNAME;
    try {
      execFileSync('icacls', [dir, '/grant', `${user}:(OI)(CI)F`, '/T', '/C', '/Q'], { stdio: 'ignore' });
    } catch {
      // rmSync below reports what is left
    }
  }
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  } catch (e) {
    console.warn(`Could not remove ${dir}: ${e.message}`);
  }
}

/**
 * The environment the launched VS Code gets on top of this one: its own home and app-data folders inside the test's
 * temp folder. VS Code 1.150 keeps an application-wide shared storage at ~/.vscode-shared, outside
 * --user-data-dir, holding among other things the recently opened folders; with the real home, the extension would
 * list this PC's real Remote-SSH machines, and the run could write to the user's own VS Code state. On macOS,
 * ~/Library follows HOME; on Linux the XDG folders are moved as well.
 */
function isolatedEnv(tmp, platform) {
  const home = path.join(tmp, 'home');
  const env = { HOME: home };
  if (platform === 'win32') {
    env.USERPROFILE = home;
    env.APPDATA = path.join(home, 'AppData', 'Roaming');
    env.LOCALAPPDATA = path.join(home, 'AppData', 'Local');
  } else {
    env.XDG_CONFIG_HOME = path.join(home, '.config');
    env.XDG_DATA_HOME = path.join(home, '.local', 'share');
    env.XDG_CACHE_HOME = path.join(home, '.cache');
  }
  return env;
}

/** Throws unless every home and app-data folder in env lies inside tmp and none is the real home. */
function assertIsolated(env, tmp, realHome) {
  const root = path.resolve(tmp) + path.sep;
  const keys = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME'];
  if (env.HOME === undefined) throw new Error('the launched VS Code would use the real home: HOME is not set');
  for (const k of keys) {
    const v = env[k];
    if (v === undefined) continue;
    if (path.resolve(v) === path.resolve(realHome)) throw new Error(`the launched VS Code would use the real home (${k})`);
    if (!path.resolve(v).startsWith(root)) throw new Error(`${k} is outside the temp folder`);
  }
}

/**
 * VS Code's command line: its own user data and extensions folders, no other extension, no first-run pages.
 * macOS: --use-mock-keychain. With its own HOME there is no login keychain, and the first read of a secret
 * (github-authentication's, at startup) calls Electron's safeStorage.isEncryptionAvailable(), which blocks VS Code's
 * main process on the Security framework for good; the window and the extension host then wait on it forever. With
 * Chromium's mock keychain the key lives in memory, so no keychain is touched, the user's own included.
 * trace (AGENT_LUPE_IT_TRACE=1): VS Code logs at trace level, for a run that hangs; its logs are printed when it does.
 */
function vsCodeArgs(platform, userData, extensions, trace) {
  const args = [
    `--user-data-dir=${userData}`,
    `--extensions-dir=${extensions}`,
    '--disable-extensions',
    '--disable-workspace-trust',
    '--skip-welcome',
    '--skip-release-notes',
  ];
  if (platform === 'darwin') args.push('--use-mock-keychain');
  if (trace) args.push('--log=trace');
  return args;
}

/**
 * Ends every process started with the given user data folder (the launched VS Code and its helpers), so a run that
 * timed out does not leave VS Code behind.
 */
function killVsCode(userData) {
  try {
    if (process.platform === 'win32') {
      const q = userData.replace(/'/g, "''");
      execFileSync(
        'powershell',
        ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${q}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
        { stdio: 'ignore' },
      );
    } else {
      execFileSync('pkill', ['-KILL', '-f', '--', userData], { stdio: 'ignore' });
    }
  } catch {
    // nothing left to end
  }
}

/** The last lines of every log VS Code wrote under userData/logs, and its processes, for a run that hung. */
function diagnose(userData, out) {
  const lines = [];
  const logs = path.join(userData, 'logs');
  if (fs.existsSync(logs)) {
    for (const f of snapshot(logs).map((e) => e.path)) {
      if (!f.endsWith('.log')) continue;
      const text = fs.readFileSync(path.join(logs, f), 'utf8').split('\n').filter((l) => l !== '');
      lines.push(`--- ${f} (last 40 of ${text.length} lines)`, ...text.slice(-40));
    }
  } else lines.push(`--- no logs folder in ${userData}`);
  if (process.platform !== 'win32') {
    try {
      lines.push('--- processes', execFileSync('ps', ['-axww', '-o', 'pid,ppid,stat,etime,command'], { encoding: 'utf8' }));
    } catch {
      // ps is optional
    }
  }
  out(lines.join('\n'));
}

/** Rejects with `what` if promise has not settled within ms; calls onTimeout first. */
function within(promise, ms, what, onTimeout) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new Error(what));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** What the suite wrote to its progress file: the steps it started, or that it never started. */
function progressReport(file) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
  if (text === '') return 'the suite never started: VS Code did not load suite.js';
  const lines = text.split('\n');
  return `the suite's last progress: ${lines[lines.length - 1]}`;
}

async function main() {
  const { materialiseDemoHome } = await import('../support/demoHome.ts');
  // Short names: VS Code puts its IPC socket in the user data folder, and a socket path has a length limit.
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'al-it-')));
  let home;
  let failed = false;
  try {
    home = await materialiseDemoHome();
    const userData = path.join(tmp, 'u');
    const extensions = path.join(tmp, 'x');
    const pids = path.join(tmp, 'ssh-pids');
    const sshConfig = path.join(tmp, 'ssh_config');
    const snapshotFile = path.join(tmp, 'config-snapshot.json');
    const progress = path.join(tmp, 'progress');
    fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
    fs.mkdirSync(extensions);
    fs.writeFileSync(pids, '');
    // An empty ssh config, so the machines on this PC's own ~/.ssh/config never show up.
    fs.writeFileSync(sshConfig, '');
    fs.writeFileSync(
      path.join(userData, 'User', 'settings.json'),
      JSON.stringify(
        {
          'agentLupe.sshPath': writeSshWrapper(tmp, pids),
          'agentLupe.hosts': [{ target: 'fake-box' }],
          'agentLupe.notify': 'off',
          'remote.SSH.configFile': sshConfig,
          // Nothing in VS Code itself should reach the network during the run.
          'update.mode': 'none',
          'extensions.autoCheckUpdates': false,
          'extensions.autoUpdate': false,
          'telemetry.telemetryLevel': 'off',
          'workbench.enableExperiments': false,
          'workbench.settings.enableNaturalLanguageSearch': false,
          'chat.disableAIFeatures': true,
          'workbench.startupEditor': 'none',
          'security.workspace.trust.enabled': false,
        },
        null,
        2,
      ),
    );
    // Taken after the demo home is live (placeholder pids and shifted times are already in place).
    fs.writeFileSync(snapshotFile, JSON.stringify(snapshot(home.configDir)));

    const isolated = isolatedEnv(tmp, process.platform);
    assertIsolated(isolated, tmp, os.homedir());
    for (const k of Object.keys(isolated)) if (k !== 'HOME') fs.mkdirSync(isolated[k], { recursive: true });
    fs.mkdirSync(isolated.HOME, { recursive: true });

    const limitMs = Number(process.env.AGENT_LUPE_IT_TIMEOUT_MS) || 10 * 60 * 1000;
    const run = runTests({
      version: process.env.VSCODE_VERSION || 'stable',
      extensionDevelopmentPath: ROOT,
      extensionTestsPath: path.join(__dirname, 'suite.js'),
      extensionTestsEnv: {
        CLAUDE_CONFIG_DIR: home.configDir,
        AGENT_LUPE_IT_SNAPSHOT: snapshotFile,
        AGENT_LUPE_IT_PIDS: pids,
        AGENT_LUPE_IT_TMP: tmp,
        AGENT_LUPE_IT_REAL_HOME: os.homedir(),
        AGENT_LUPE_IT_PROGRESS: progress,
        ...isolated,
      },
      launchArgs: vsCodeArgs(process.platform, userData, extensions, process.env.AGENT_LUPE_IT_TRACE === '1'),
    });
    await within(run, limitMs, `VS Code did not finish within ${limitMs / 1000} s`, () => {
      console.error(`VS Code did not finish within ${limitMs / 1000} s; ${progressReport(progress)}`);
      diagnose(userData, (t) => console.error(t));
      killVsCode(userData);
    });
  } catch (e) {
    console.error('Integration tests failed:', e);
    failed = true;
  } finally {
    if (home !== undefined) await home.dispose();
    removeTemp(tmp);
  }
  if (failed) process.exit(1);
}

module.exports = { snapshot, isolatedEnv, assertIsolated, vsCodeArgs, within, progressReport };

// suite.js requires this file for snapshot(); only `node run.js` runs the tests.
if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
