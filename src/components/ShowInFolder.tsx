import { useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { showInFolder } from '../lib/desktop';

/** Desktop app only: finished files are already in the download folder, so this shows them there. Without an ID it opens the folder. */
export default function ShowInFolder({ id, name, className }: { id?: string; name?: string; className: string }) {
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const show = async () => {
    setIsBusy(true); setError(null);
    setError(await showInFolder(id));
    setIsBusy(false);
  };

  return (
    <>
      <button type="button" onClick={() => void show()} disabled={isBusy} aria-label={id ? `Show ${name} in its folder` : undefined} className={`${className} disabled:opacity-60`}>
        <FolderOpen className="size-3.5" /> {id ? 'Show in folder' : 'Open folder'}
      </button>
      {error && <p role="alert" className="basis-full text-xs text-amber-200">{error}</p>}
    </>
  );
}
