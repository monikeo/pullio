/** The menu behind the Pullio icon in the browser's toolbar. */
import { CHECK, hideOn, lines, make, offerLink, type Here } from './shared';

const DOWNLOAD = 'M12 4v11M7 10.5l5 5 5-5M5 20h14';
const COPY = 'M9 9h11v11H9zM5 15H4V4h11v1';
const names = Object.values(__SITES__).map(({ name }) => name);

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
// Only the button's own script answers, so there is no answer on other websites.
const here = await chrome.tabs.sendMessage(tab.id, 'here').catch(() => null) as Here | null;
const status = make('p', { role: 'status' });

if (here?.url) {
  const url = here.url;
  const row = (drawing: string, text: string, onclick: () => void) => make('button', { type: 'button', onclick }, lines(18, drawing), text);
  document.body.append(
    row(DOWNLOAD, 'Download with Pullio', async () => { await chrome.tabs.update(tab.id, { url: offerLink(url) }); window.close(); }),
    row(COPY, 'Copy clean link', async () => { await navigator.clipboard.writeText(url); status.replaceChildren(lines(16, CHECK), 'Copied without tracking parts'); }));
} else {
  document.body.append(make('p', {}, here ? 'Open the page of one video first.' : `Open a video on ${names.slice(0, -1).join(', ')} or ${names.at(-1)}. If it was already open, reload the page once.`));
}

if (here) {
  const { hidden } = await chrome.storage.local.get({ hidden: [] as string[] });
  const box = make('input', { type: 'checkbox', checked: !hidden.includes(here.site) });
  box.addEventListener('change', () => void hideOn(here.site, !box.checked));
  document.body.append(make('label', {}, box, `Show the button on ${__SITES__[here.site].name}`));
}
document.body.append(status);
