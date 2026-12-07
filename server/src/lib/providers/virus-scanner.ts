import { connect } from 'node:net';
import type { Config } from '../../config.js';
import type { Logger } from '../logger.js';

/** Antivirus adapter (doc 05 §6, doc 03 §1 "ClamAV"). */
export type ScanVerdict = { status: 'CLEAN' } | { status: 'INFECTED'; signature: string };

export interface VirusScanner {
  readonly name: string;
  /** Throws when the scan could not run (the job retries, the file stays PENDING). */
  scan(data: Buffer): Promise<ScanVerdict>;
}

/** Chunk size of the INSTREAM protocol (clamd's StreamMaxLength applies to the total). */
const CHUNK = 64 * 1024;

/**
 * ClamAV through clamd's TCP `INSTREAM` command: `zINSTREAM\0`, then `<uint32 BE length><bytes>`
 * chunks, then a zero length. Reply `stream: OK`, `stream: <signature> FOUND` or `… ERROR`.
 * No dependency: plain `node:net`.
 */
export class ClamdScanner implements VirusScanner {
  readonly name = 'clamav';

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs = 30_000,
  ) {}

  scan(data: Buffer): Promise<ScanVerdict> {
    return new Promise<ScanVerdict>((resolve, reject) => {
      const socket = connect({ host: this.host, port: this.port });
      const chunks: Buffer[] = [];
      let settled = false;
      const done = (err: Error | null, v?: ScanVerdict) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (err) reject(err);
        else resolve(v!);
      };
      socket.setTimeout(this.timeoutMs, () => done(new Error('clamd timeout')));
      socket.on('error', (e) => done(new Error(`clamd unreachable: ${e.message}`)));
      socket.on('data', (d: Buffer) => {
        chunks.push(d);
        if (d.includes(0)) socket.end();
      });
      socket.on('close', () => {
        if (settled) return;
        try {
          done(null, parseClamdReply(Buffer.concat(chunks).toString('utf8')));
        } catch (e) {
          done(e as Error);
        }
      });
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        for (let i = 0; i < data.length; i += CHUNK) {
          const part = data.subarray(i, i + CHUNK);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(part.length);
          socket.write(len);
          socket.write(part);
        }
        socket.write(Buffer.alloc(4));
      });
    });
  }
}

export function parseClamdReply(raw: string): ScanVerdict {
  const reply = raw.replace(/\0/g, '').trim();
  if (/:\s*OK$/.test(reply)) return { status: 'CLEAN' };
  const found = /:\s*(.+)\s+FOUND$/.exec(reply);
  if (found) return { status: 'INFECTED', signature: found[1]!.trim() };
  throw new Error(`clamd error: ${reply.slice(0, 200) || 'empty reply'}`);
}

/** Development only: no scan, every file CLEAN, with a warning in the logs. */
export class NoneScanner implements VirusScanner {
  readonly name = 'none';
  constructor(private readonly logger: Logger) {}
  scan(data: Buffer): Promise<ScanVerdict> {
    this.logger.warn('antivirus disabled (VIRUS_SCANNER=none): file marked CLEAN without scan', {
      bytes: data.length,
    });
    return Promise.resolve({ status: 'CLEAN' });
  }
}

/** The standard EICAR antivirus test string. */
export const EICAR =
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

/** Tests: EICAR → INFECTED (`Eicar-Test-Signature`, like ClamAV), anything else CLEAN. */
export class FakeScanner implements VirusScanner {
  readonly name = 'fake';
  scan(data: Buffer): Promise<ScanVerdict> {
    return Promise.resolve(
      data.includes(Buffer.from(EICAR, 'latin1'))
        ? { status: 'INFECTED', signature: 'Eicar-Test-Signature' }
        : { status: 'CLEAN' },
    );
  }
}

export function createVirusScanner(config: Config, logger: Logger): VirusScanner {
  switch (config.VIRUS_SCANNER) {
    case 'clamav':
      return new ClamdScanner(config.CLAMAV_HOST, config.CLAMAV_PORT, config.CLAMAV_TIMEOUT_MS);
    case 'fake':
      return new FakeScanner();
    default:
      return new NoneScanner(logger);
  }
}
