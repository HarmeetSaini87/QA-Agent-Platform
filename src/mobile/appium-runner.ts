import * as cp from 'child_process';
import * as net from 'net';

const APPIUM_START_TIMEOUT_MS = 15_000;

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForPort(port: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 500));
    const ok = await new Promise<boolean>(resolve => {
      const s = net.createConnection(port, '127.0.0.1');
      s.once('connect', () => { s.destroy(); resolve(true); });
      s.once('error', () => resolve(false));
    });
    if (ok) return;
  }
  throw new Error(`Appium did not start on port ${port} within ${timeoutMs}ms`);
}

export interface AppiumServerHandle {
  port:    number;
  baseUrl: string;
  stop():  void;
}

export async function startLocalAppiumServer(): Promise<AppiumServerHandle> {
  const port = await findFreePort();
  const proc = cp.spawn('npx', ['appium', '--port', String(port), '--log-level', 'error'], {
    stdio: 'ignore',
    shell: true,
  });

  proc.on('error', err => {
    throw new Error(`Failed to start Appium: ${err.message}. Ensure Appium is installed: npm install -g appium`);
  });

  await waitForPort(port, APPIUM_START_TIMEOUT_MS);

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    stop() { proc.kill('SIGTERM'); },
  };
}
