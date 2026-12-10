// Stands in for ssh in tests: checks the fixed arguments, then runs the remote command on this machine with the
// script on stdin. FAKE_SSH_MODE makes it fail the way ssh does: auth, hostkey, timeout, nosh, noidentity, noshells.
import { spawn } from 'node:child_process';

const argv = process.argv.slice(2);
const dd = argv.indexOf('--');
const fail = (msg) => {
  process.stderr.write(`fake-ssh: ${msg}\n`);
  process.exit(2);
};
if (dd === -1 || argv.length !== dd + 3) fail('expected `-- <target> <command>` at the end');
const opts = argv.slice(0, dd);
const [target, command] = argv.slice(dd + 1);
let i = 0;
if (opts[0] === '-F') i = 2;
const rest = opts.slice(i).join(' ');
if (rest !== '-o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15') fail(`unexpected options: ${rest}`);
if (target.startsWith('-')) fail('target looks like an option');

const mode = process.env.FAKE_SSH_MODE ?? '';
const die = (text, code) => {
  process.stderr.write(text + '\n');
  process.exit(code);
};
if (mode === 'auth') die('Permission denied (publickey).', 255);
if (mode === 'hostkey') die('Host key verification failed.', 255);
if (mode === 'timeout') die(`ssh: connect to host ${target} port 22: Connection timed out`, 255);
if (mode === 'nosh' && command === 'sh -s') die('sh: not found', 127);
// ssh's own "No such file" for a missing IdentityFile, before the server refuses the key: not a missing shell.
if (mode === 'noidentity') die('no such identity: /home/u/.ssh/id_x: No such file or directory\nu@dev-box: Permission denied (publickey).', 255);
// A machine with neither shell: sh is missing, and so is powershell.
if (mode === 'noshells') die(`bash: ${command.split(' ')[0]}: command not found`, 127);

const words = command.split(' ');
const child = spawn(words[0], words.slice(1), { stdio: ['pipe', 'inherit', 'inherit'], env: process.env });
child.on('error', (e) => die(`${words[0]}: ${e.code === 'ENOENT' ? 'not found' : e.message}`, 127));
child.on('close', (code) => process.exit(code ?? 1));
child.stdin.on('error', () => undefined);
process.stdin.pipe(child.stdin);
process.stdin.on('end', () => child.kill());
process.on('SIGTERM', () => child.kill());
