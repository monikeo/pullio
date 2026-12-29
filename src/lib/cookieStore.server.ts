import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SEAL_HEADER = Buffer.from('PULLIO1\n');

/** Encrypt text with a 32-byte key (AES-256-GCM), so a changed or foreign file is noticed. */
export function seal(key: Buffer, text: string): Buffer {
  const iv = crypto.randomBytes(12); const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([SEAL_HEADER, iv, cipher.getAuthTag(), body]);
}

export function unseal(key: Buffer, data: Buffer): string {
  const start = SEAL_HEADER.length;
  if (data.length < start + 28 || !data.subarray(0, start).equals(SEAL_HEADER)) throw new Error('This file was not written by Pullio.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(start, start + 12));
  decipher.setAuthTag(data.subarray(start + 12, start + 28));
  return Buffer.concat([decipher.update(data.subarray(start + 28)), decipher.final()]).toString('utf8');
}

/**
 * The saved cookies. The web server keeps a plain cookies.txt that people can also edit themselves.
 * The desktop app passes a key, and then the file is encrypted.
 */
export class CookieStore {
  private warned = false;
  constructor(readonly file: string, private readonly key: Buffer | null = null, private readonly warn: (message: string) => void = () => {}) {}

  /** Changes whenever the saved cookies do. Null when there are none. */
  stamp(): { mtimeMs: number; size: number } | null {
    try { const { mtimeMs, size } = fs.statSync(this.file); return { mtimeMs, size }; } catch { return null; }
  }

  /** The cookies as Netscape text, or an empty text when there are none. */
  read(): string {
    if (!this.stamp()) return '';
    const data = fs.readFileSync(this.file);
    if (!this.key) return data.toString('utf8');
    try { return unseal(this.key, data); } catch {
      // The key belongs to one Windows account, so a copied file cannot be read. New cookies replace it.
      if (!this.warned) { this.warned = true; this.warn('The saved cookies belong to another Windows account or are damaged. Add them again in Settings.'); }
      return '';
    }
  }

  /** Replace the saved cookies in one step. */
  write(content: string) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, this.key ? seal(this.key, content) : content, { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }

  remove() { fs.rmSync(this.file, { force: true }); }
}
