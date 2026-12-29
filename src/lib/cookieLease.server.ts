import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { CookieStore } from './cookieStore.server';

export interface CookieLease { args: string[]; release: (succeeded: boolean) => Promise<void> }

/**
 * yt-dlp rewrites its cookie file every time it exits. Several runs sharing one file, or a run
 * stopped halfway through, could leave the saved sessions truncated. Each run gets a private copy
 * instead, and refreshed cookies replace the saved file in one step after a successful run.
 */
export class CookieLeases {
  constructor(private readonly store: CookieStore, private readonly directory: string) {}

  /** Remove copies left behind by a crash. */
  async cleanUp() {
    const names = await fs.readdir(this.directory).catch(() => [] as string[]);
    await Promise.all(names.filter((name) => /^run-cookies-[0-9a-f-]{36}\.txt$/.test(name)).map((name) => fs.rm(path.join(this.directory, name), { force: true })));
  }

  async lease(): Promise<CookieLease> {
    const version = () => { const stamp = this.store.stamp(); return stamp && `${stamp.mtimeMs}:${stamp.size}`; };
    let content = ''; const before = version();
    try { if (before) content = this.store.read(); } catch {}
    if (!content) return { args: [], release: async () => {} };
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const copy = path.join(this.directory, `run-cookies-${crypto.randomUUID()}.txt`);
    await fs.writeFile(copy, content, { encoding: 'utf8', mode: 0o600 });
    let released = false;
    return {
      args: ['--cookies', copy],
      release: async (succeeded) => {
        if (released) return;
        released = true;
        try {
          if (!succeeded) return;
          const updated = await fs.readFile(copy, 'utf8');
          // Keep the saved file when it was changed or removed in Settings while this run was active.
          if (updated === content || !/\t/.test(updated) || version() !== before) return;
          this.store.write(updated);
        } catch {} finally { await fs.rm(copy, { force: true }).catch(() => {}); }
      },
    };
  }
}
