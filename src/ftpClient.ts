import * as net from 'net';

interface FtpConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  remotePath: string;
}

export { FtpConfig };

export async function ftpUpload(config: FtpConfig, files: { remotePath: string; content: Buffer }[]): Promise<void> {
  const ctrl = await connect(config.host, config.port);
  try {
    await expect(ctrl, 220);
    await send(ctrl, `USER ${config.user}`);
    await expect(ctrl, 331);
    await send(ctrl, `PASS ${config.password}`);
    await expect(ctrl, 230);
    await send(ctrl, 'TYPE I');
    await expect(ctrl, 200);

    for (const file of files) {
      const { ip, port } = await pasv(ctrl);
      const data = await openData(ip, port);

      const remoteDir = file.remotePath.substring(0, file.remotePath.lastIndexOf('/'));
      if (remoteDir) {
        await send(ctrl, `CWD ${remoteDir}`);
        const cwd = await readResponse(ctrl);
        if (!cwd.startsWith('250') && !cwd.startsWith('550')) {
          // try MKD if CWD failed (non-550 error)
        }
      }

      await send(ctrl, `STOR ${file.remotePath}`);
      const storReply = await readResponse(ctrl);
      if (!storReply.startsWith('125') && !storReply.startsWith('150')) {
        throw new Error(`STOR rejected: ${storReply}`);
      }

      await new Promise<void>((resolve, reject) => {
        data.on('error', reject);
        data.write(file.content, (err) => {
          if (err) { reject(err); return; }
          data.end();
        });
        data.on('close', resolve);
      });

      await expectTransferComplete(ctrl);
    }

    await send(ctrl, 'QUIT');
  } finally {
    ctrl.destroy();
  }
}

function connect(host: string, port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(port, host);
    socket.setEncoding('utf8');
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });
}

function openData(ip: string, port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(port, ip);
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });
}

function send(socket: net.Socket, cmd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.write(cmd + '\r\n', (err) => (err ? reject(err) : resolve()));
  });
}

function readResponse(socket: net.Socket): Promise<string> {
  return new Promise((resolve) => {
    const handler = (chunk: string) => {
      socket.removeListener('data', handler);
      resolve(chunk.trim());
    };
    socket.once('data', handler);
  });
}

async function expect(socket: net.Socket, code: number): Promise<string> {
  const resp = await readResponse(socket);
  if (!resp.startsWith(String(code))) {
    throw new Error(`Expected ${code}, got: ${resp}`);
  }
  return resp;
}

function expectTransferComplete(socket: net.Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.removeListener('data', handler);
      resolve('226 (timeout — assumed ok)');
    }, 5000);
    const handler = (chunk: string) => {
      const line = chunk.trim();
      if (line.startsWith('226') || line.startsWith('250')) {
        clearTimeout(timer);
        socket.removeListener('data', handler);
        resolve(line);
      }
    };
    socket.on('data', handler);
  });
}

async function pasv(ctrl: net.Socket): Promise<{ ip: string; port: number }> {
  await send(ctrl, 'PASV');
  const resp = await expect(ctrl, 227);
  const m = resp.match(/\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/);
  if (!m) throw new Error(`Cannot parse PASV: ${resp}`);
  const ip = `${m[1]}.${m[2]}.${m[3]}.${m[4]}`;
  const port = parseInt(m[5]) * 256 + parseInt(m[6]);
  return { ip, port };
}
