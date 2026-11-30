import { connect } from 'node:net';
import type { Readable } from 'node:stream';

/**
 * Malware scanning with ClamAV's clamd (INSTREAM over TCP). Every file is scanned before it
 * becomes available; a file is never served when the scanner is unreachable (fail closed).
 */
export interface ScanResult {
  readonly clean: boolean;
  readonly signature: string | null;
  readonly engine: string;
}

export interface MalwareScanner {
  scan(stream: Readable): Promise<ScanResult>;
}

export class ClamdScanner implements MalwareScanner {
  constructor(
    private readonly host: string,
    private readonly port = 3310,
    private readonly timeoutMs = 120_000,
  ) {}

  static fromUrl(url: string): ClamdScanner {
    const u = new URL(url);
    if (u.protocol !== 'tcp:' && u.protocol !== 'clamd:') throw new Error('CLAMAV_URL must be tcp://host:port');
    return new ClamdScanner(u.hostname, Number(u.port || 3310));
  }

  scan(stream: Readable): Promise<ScanResult> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: this.host, port: this.port });
      let reply = '';
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        fn();
      };
      socket.setTimeout(this.timeoutMs, () => done(() => reject(new Error('clamd timeout'))));
      socket.on('error', (error) => done(() => reject(error)));
      socket.on('data', (d: Buffer) => {
        reply += d.toString('utf8');
      });
      socket.on('end', () =>
        done(() => {
          const line = reply.replace(/\0/g, '').trim();
          if (/: OK$/.test(line)) resolve({ clean: true, signature: null, engine: 'clamav' });
          else if (/ FOUND$/.test(line)) resolve({ clean: false, signature: line.replace(/^stream: /, '').replace(/ FOUND$/, ''), engine: 'clamav' });
          else reject(new Error(`clamd: ${line || 'empty reply'}`));
        }),
      );
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        stream.on('data', (chunk: Buffer) => {
          for (let i = 0; i < chunk.length; i += 64 * 1024) {
            const part = chunk.subarray(i, i + 64 * 1024);
            const size = Buffer.alloc(4);
            size.writeUInt32BE(part.length);
            socket.write(Buffer.concat([size, part]));
          }
        });
        stream.on('error', (error) => done(() => reject(error)));
        stream.on('end', () => socket.write(Buffer.alloc(4)));
      });
    });
  }

  ping(): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = connect({ host: this.host, port: this.port });
      socket.setTimeout(3000, () => {
        socket.destroy();
        resolve(false);
      });
      socket.on('error', () => resolve(false));
      socket.on('data', (d: Buffer) => {
        socket.destroy();
        resolve(d.toString().includes('PONG'));
      });
      socket.on('connect', () => socket.write('zPING\0'));
    });
  }
}

/**
 * Development only (refused in production): detects the EICAR test file so the whole flow can
 * run on a laptop without clamd. Every result says which engine produced it.
 */
export class DevelopmentScanner implements MalwareScanner {
  async scan(stream: Readable): Promise<ScanResult> {
    const eicar = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
    let tail = '';
    let found = false;
    for await (const chunk of stream) {
      const s = tail + (chunk as Buffer).toString('latin1');
      if (s.includes(eicar)) found = true;
      tail = s.slice(-eicar.length);
    }
    return { clean: !found, signature: found ? 'Eicar-Test-Signature' : null, engine: 'development-eicar-only' };
  }
}
