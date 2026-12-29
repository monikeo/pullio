import fs from 'node:fs';
import path from 'node:path';

const MAX_REMEMBERED = 2000;
const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

/** A file name that Windows, macOS and Linux accept, short enough for the folder it goes into. */
export function safeFileName(name: string, maxLength = 200): string {
  const clean = path.basename(name.replace(/\\/g, '/')).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '') || 'media';
  const extension = path.extname(clean).slice(0, 10);
  const base = clean.slice(0, clean.length - path.extname(clean).length).slice(0, Math.max(8, maxLength - extension.length)).trimEnd();
  return `${RESERVED_NAME.test(clean) ? '_' : ''}${base}${extension}`;
}

/** OneDrive and similar programs cannot upload a file that has a second name outside their folder. */
export function isCloudFolder(folder: string, environment: NodeJS.ProcessEnv = process.env): boolean {
  const inside = (parent: string | undefined) => {
    if (!parent) return false;
    const relative = path.relative(path.resolve(parent), path.resolve(folder));
    return !relative.startsWith('..') && !path.isAbsolute(relative);
  };
  return ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial'].some((name) => inside(environment[name]))
    || path.resolve(folder).split(path.sep).some((part) => /^(?:onedrive|dropbox|icloud ?drive|google ?drive|my drive|nextcloud|box)(?: .*)?$/i.test(part));
}

/**
 * Puts finished files into the folder the person chose, and remembers where each one went so it can
 * be shown later. Only the desktop app uses this; a browser saves files by itself.
 */
export class SavedFiles {
  private paths = new Map<string, string>();
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly journal: string) {
    try {
      const saved = JSON.parse(fs.readFileSync(journal, 'utf8'));
      if (Array.isArray(saved)) for (const [id, file] of saved.slice(-MAX_REMEMBERED)) if (typeof id === 'string' && typeof file === 'string' && path.isAbsolute(file)) this.paths.set(id, file);
    } catch { /* The first start, or a damaged list: files already saved are not affected. */ }
  }

  /** Where a file was saved, or null when it is unknown or no longer there. */
  find(id: string): string | null {
    const file = this.paths.get(id);
    return file && fs.existsSync(file) ? file : null;
  }

  async save(id: string, source: string, folder: string, name: string): Promise<string> {
    await fs.promises.mkdir(folder, { recursive: true });
    const { name: base, ext } = path.parse(safeFileName(name, Math.max(40, Math.min(200, 235 - folder.length))));
    for (let copy = 1; copy <= 9999; copy++) {
      const target = path.join(folder, `${base}${copy > 1 ? ` (${copy})` : ''}${ext}`);
      try {
        // A second name for the same data takes no time and no extra space. It needs the same drive.
        if (isCloudFolder(folder)) throw new Error('copy');
        await fs.promises.link(source, target);
      } catch (error: any) {
        if (error?.code === 'EEXIST') continue;
        try { await fs.promises.copyFile(source, target, fs.constants.COPYFILE_EXCL); } catch (copyError: any) {
          if (copyError?.code === 'EEXIST') continue;
          throw copyError;
        }
      }
      this.remember(id, target);
      return target;
    }
    throw new Error('The folder already has too many files with this name.');
  }

  flush() { return this.writing; }

  private remember(id: string, file: string) {
    this.paths.delete(id); this.paths.set(id, file);
    for (const oldest of this.paths.keys()) { if (this.paths.size <= MAX_REMEMBERED) break; this.paths.delete(oldest); }
    this.writing = this.writing.then(() => writeInOneStep(this.journal, JSON.stringify([...this.paths]))).catch(() => {});
  }
}

export async function writeInOneStep(file: string, content: string) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(`${file}.tmp`, content, { encoding: 'utf8', mode: 0o600 });
  await fs.promises.rename(`${file}.tmp`, file);
}

/** Why a file could not be saved, in words that help. */
export function saveErrorMessage(error: unknown): string {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === 'ENOSPC') return 'The drive of your download folder is full. Free some space, then choose "Show in folder" to save it again.';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'Pullio is not allowed to write to your download folder. Choose another folder in Settings.';
  if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EIO' || code === 'UNKNOWN') return 'Your download folder is not available. Connect its drive, or choose another folder in Settings.';
  return 'The file could not be saved to your download folder. Choose another folder in Settings, then try "Show in folder".';
}
