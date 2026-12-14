import { connect } from 'node:net';

// The malware scan (Architecture 5.1, Uploads; ADR 0008: ClamAV). clamd's INSTREAM command over TCP: the
// file goes in chunks, each prefixed with its length, and a zero-length chunk ends it. clamd answers
// "stream: OK" or "stream: <signature> FOUND". Anything else, or no answer, is an error, never a pass.
export type ScanResult = { clean: true } | { clean: false; signature: string };

export interface Scanner {
  scan(file: Buffer): Promise<ScanResult>;
}

export const SCANNER = Symbol('SCANNER');

export class ScannerUnavailable extends Error {}

// Used when no scanner is configured outside production: every scan fails, so nothing passes unchecked.
export class NoScanner implements Scanner {
  scan(): Promise<ScanResult> {
    return Promise.reject(new ScannerUnavailable('no malware scanner is configured (CLAMAV_HOST)'));
  }
}

const CHUNK = 64 * 1024;

export class ClamdScanner implements Scanner {
  constructor(private readonly options: { host: string; port: number; timeoutMs: number }) {}

  scan(file: Buffer): Promise<ScanResult> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: this.options.host, port: this.options.port });
      const reply: Buffer[] = [];
      let settled = false;
      const fail = (e: Error) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(e instanceof ScannerUnavailable ? e : new ScannerUnavailable(`malware scanner: ${e.message}`));
      };
      socket.setTimeout(this.options.timeoutMs, () => fail(new Error('no answer in time')));
      socket.on('error', fail);
      socket.on('data', (d: Buffer) => reply.push(d));
      socket.on('end', () => {
        if (settled) return;
        settled = true;
        socket.destroy();
        const text = Buffer.concat(reply).toString('utf8').replace(/\0/g, '').trim();
        if (text === 'stream: OK') return resolve({ clean: true });
        const found = /^stream: (.+) FOUND$/.exec(text);
        if (found?.[1] !== undefined) return resolve({ clean: false, signature: found[1] });
        reject(new ScannerUnavailable(`malware scanner answered: ${text || '(nothing)'}`));
      });
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        for (let i = 0; i < file.length; i += CHUNK) {
          const part = file.subarray(i, i + CHUNK);
          const size = Buffer.alloc(4);
          size.writeUInt32BE(part.length);
          socket.write(size);
          socket.write(part);
        }
        socket.write(Buffer.alloc(4));
      });
    });
  }
}
