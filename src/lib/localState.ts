let onChange: () => void = () => {};

/** The desktop app also keeps this storage on disk, so it needs to know about changes. */
export function watchLocalState(listener: () => void) { onChange = listener; }

/** Save a value on this device. Throws when the browser does not allow it. */
export function saveLocal(name: string, value: string) { localStorage.setItem(name, value); onChange(); }
export function removeLocal(name: string) { localStorage.removeItem(name); onChange(); }
