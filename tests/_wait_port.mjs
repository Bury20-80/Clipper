/**
 * Sprawdza, czy port TCP nasluchuje (bez zewnetrznych zaleznosci).
 *
 * Uzycie:
 *   node tests/_wait_port.mjs [port] [timeoutSec]
 * Kod wyjscia 0 = port otwarty, 1 = timeout.
 */
import net from 'node:net';

const port = Number(process.argv[2] || process.env.PORT || 3000);
const timeoutSec = Number(process.argv[3] || 20);
const host = '127.0.0.1';

function tryConnect() {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (ok) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.setTimeout(1000, () => done(false));
  });
}

const startedAt = Date.now();
for (;;) {
  if (await tryConnect()) {
    console.log(`PORT_OPEN ${host}:${port} after ${Date.now() - startedAt}ms`);
    process.exit(0);
  }
  if (Date.now() - startedAt > timeoutSec * 1000) {
    console.log(`PORT_TIMEOUT ${host}:${port} after ${timeoutSec}s`);
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, 250));
}
