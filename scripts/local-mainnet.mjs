import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, openSync, closeSync, rmSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import http from 'node:http';

const root = fileURLToPath(new URL('../', import.meta.url));
const app = join(root, 'apps/mainnet-web');
const stateDir = join(root, '.local/mainnet');
const stateFile = join(stateDir, 'server.json');
const logFile = join(stateDir, 'server.log');
const lockFile = join(stateDir, 'launcher.lock');
const url = 'http://127.0.0.1:3160/trade';
const action = process.argv[2] ?? 'start';

function command(binary, args) {
  try {
    return execFileSync(binary, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function identity(pid) {
  return command('ps', ['-p', String(pid), '-o', 'lstart=']);
}

function savedServer() {
  try {
    const state = JSON.parse(readFileSync(stateFile, 'utf8'));
    if (!Number.isSafeInteger(state.pid) || state.pid <= 0) return undefined;
    const cwd = command('lsof', ['-a', '-p', String(state.pid), '-d', 'cwd', '-Fn']);
    if (
      state.started &&
      identity(state.pid) === state.started &&
      cwd.split('\n').includes(`n${app}`)
    ) {
      return state;
    }
  } catch {
    /* No managed server. */
  }
  return undefined;
}

function healthy() {
  // Use direct loopback HTTP, regardless of the shell's external proxy variables.
  return new Promise((resolve) => {
    const request = http.get(url, { timeout: 1500 }, (response) => {
      response.resume();
      resolve(response.statusCode === 200);
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
  });
}

async function main() {
  if (!['start', 'status', 'stop'].includes(action))
    throw new Error('用法：local-mainnet.mjs start|status|stop [--open]');
  const managed = savedServer();
  if (action === 'status') {
    const listener = command('lsof', ['-nP', '-iTCP:3160', '-sTCP:LISTEN', '-t']);
    const ready =
      managed && listener.split('\n').includes(String(managed.pid)) && (await healthy());
    process.stdout.write(
      ready
        ? `主网本地预览运行中：${url}\n日志：${logFile}\n`
        : '主网本地预览未运行，执行启动命令即可恢复。\n',
    );
    process.exitCode = ready ? 0 : 1;
    return;
  }
  if (action === 'stop') {
    if (!managed) {
      process.stdout.write('没有本工具启动的服务，无需停止。\n');
      return;
    }
    process.kill(managed.pid, 'SIGTERM');
    for (let attempt = 0; attempt < 50 && identity(managed.pid) === managed.started; attempt++)
      await delay(100);
    if (identity(managed.pid) === managed.started)
      throw new Error(`服务尚未退出，请查看 ${logFile}`);
    rmSync(stateFile, { force: true });
    process.stdout.write('本地主网预览已停止。\n');
    return;
  }
  if (!managed) {
    const owner = command('lsof', ['-nP', '-iTCP:3160', '-sTCP:LISTEN', '-t']);
    if (owner) throw new Error(`3160 已由其他服务占用（PID ${owner}），未启动或停止任何进程。`);
    readFileSync(join(app, '.next/BUILD_ID'), 'utf8');
    const environment = { ...process.env, NODE_ENV: 'production' };
    // Always serve the ordinary build, never the synthetic order-test build.
    delete environment.STOCKPERP_MAINNET_E2E;
    const log = openSync(logFile, 'a', 0o600);
    writeFileSync(log, `\n[${new Date().toISOString()}] Starting local mainnet preview\n`);
    const child = spawn(
      process.execPath,
      [
        join(app, 'node_modules/next/dist/bin/next'),
        'start',
        '--hostname',
        '127.0.0.1',
        '--port',
        '3160',
      ],
      {
        cwd: app,
        env: environment,
        detached: true,
        stdio: ['ignore', log, log],
      },
    );
    closeSync(log);
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    writeFileSync(stateFile, JSON.stringify({ pid: child.pid, started: identity(child.pid) }), {
      mode: 0o600,
    });
    child.unref();
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    if (!savedServer()) throw new Error(`预览服务已退出，请查看 ${logFile}`);
    const listener = command('lsof', ['-nP', '-iTCP:3160', '-sTCP:LISTEN', '-t']);
    if (listener.split('\n').includes(String(savedServer()?.pid)) && (await healthy())) {
      process.stdout.write(
        `主网本地预览已就绪：${url}\n可关闭此启动窗口；电脑重启后需再次启动。\n日志：${logFile}\n`,
      );
      if (process.argv.includes('--open') && process.platform === 'darwin')
        execFileSync('open', [url]);
      return;
    }
    await delay(200);
  }
  throw new Error(`页面暂未就绪，请查看 ${logFile}`);
}

mkdirSync(stateDir, { recursive: true });
let locked = false;
try {
  if (!identity(process.pid)) throw new Error('无法检查本机进程，请从终端运行此入口。');
  try {
    const owner = JSON.parse(readFileSync(lockFile, 'utf8'));
    if (owner.started && identity(owner.pid) === owner.started)
      throw new Error('另一个启动/停止操作正在进行，请稍后重试。');
    rmSync(lockFile, { force: true });
  } catch (error) {
    if (error.message.includes('正在进行')) throw error;
  }
  writeFileSync(lockFile, JSON.stringify({ pid: process.pid, started: identity(process.pid) }), {
    flag: 'wx',
    mode: 0o600,
  });
  locked = true;
  await main();
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
} finally {
  if (locked) rmSync(lockFile, { force: true });
}
