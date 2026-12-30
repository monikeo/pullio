/** Puts the Pullio button on the page of a video. It only reads the page's address and never changes the page. */
import { mediaPageIn } from '../src/lib/mediaPage';
import { detectProviderFromUrl } from '../src/lib/providers';
import { CHECK, hiddenSites, hideOn, icon, lines, make, offerLink, type Here } from './shared';

const GET_PULLIO = 'https://github.com/monikeo/pullio/releases/latest';
/** How long a message stays. */
const MESSAGE_MS = 8000;

const STYLE = `
  * { box-sizing: border-box; margin: 0; }
  .pill, .card { background: #111318; color: #f7f7f5; border: 1px solid #5a5e68; border-right: 0; box-shadow: 0 2px 10px rgb(0 0 0 / 35%); font: 500 14px/1.4 "Segoe UI", system-ui, sans-serif; text-align: left; direction: ltr; }
  .pill { display: flex; align-items: center; min-height: 44px; max-width: 320px; border-radius: 22px 0 0 22px; overflow: hidden; }
  .card { width: 290px; padding: 14px 16px; border-radius: 14px 0 0 14px; }
  .text { padding: 8px 4px 8px 14px; }
  button { font: inherit; color: inherit; background: none; border: 0; min-height: 44px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 8px; }
  button:hover { background: rgb(255 255 255 / 12%); }
  button:focus-visible, a:focus-visible { outline: 2px solid #fff; outline-offset: -4px; border-radius: 22px; }
  .send { padding: 0 8px 0 14px; }
  .small { width: 40px; color: #c4c6cc; }
  .link { padding: 0 14px 0 8px; font-weight: 400; text-decoration: underline; white-space: nowrap; }
  svg { flex: none; }
  strong { font-weight: 600; }
  ul { padding: 0; margin: 8px 0 4px; list-style: none; font-weight: 400; display: grid; gap: 8px; }
  a { color: inherit; }
  .card button { margin: 0 -8px -8px; padding: 0 8px; }
  .spoken { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  @media print { :host { display: none !important; } }
`;

const site = detectProviderFromUrl(location.href);
const { name, mixed } = __SITES__[site];

const host = document.createElement('pullio-button');
const shadow = host.attachShadow({ mode: 'open' });
const box = make('div'); const spoken = make('p', { className: 'spoken', role: 'status' });
shadow.append(make('style', { textContent: STYLE }), box, spoken);
// Set one by one, because websites with strict rules refuse a style attribute. No style of the page wins over these.
for (const [property, value] of Object.entries({ all: 'initial', position: 'fixed', right: '0', bottom: '18vh', 'z-index': '2147483647' })) host.style.setProperty(property, value, 'important');
// The page has its own keyboard shortcuts, such as Space for pause. They are not meant here.
for (const type of ['click', 'dblclick', 'pointerdown', 'mousedown', 'keydown', 'keypress', 'keyup']) host.addEventListener(type, (event) => event.stopPropagation());
// A click leaves the keyboard where it was, such as in the video player.
host.addEventListener('mousedown', (event) => event.preventDefault());
// Holding Enter would press again and again.
host.addEventListener('keydown', (event) => { if (event.repeat && event.key === 'Enter') event.preventDefault(); });

let isHidden = false;
/** The address that the button belongs to. These websites change it without loading a new page. */
let address = '';
/** This address has shown a video. Scrolling can remove it later. */
let sawVideo = false;
/** Showing a message instead of the button. */
let isTalking = false;
let timer: ReturnType<typeof setTimeout> | undefined;

/** The one video, post or track that this page is about. */
function videoHere(): string | null {
  const page = mediaPageIn(location.href);
  // A playlist has nothing to choose from.
  if (!page?.choices.length) return null;
  return !mixed || sawVideo && address === location.href ? page.url : null;
}

/** Replaces what is shown. Someone who uses the keyboard stays inside. */
function show(content: HTMLElement, words = '') {
  const hadFocus = Boolean(shadow.activeElement);
  clearTimeout(timer); isTalking = Boolean(words);
  box.replaceChildren(content); spoken.textContent = words;
  if (hadFocus) box.querySelector('button')?.focus();
}

/** Only a real person can press, not the page's own code. The second half of a double click would hit whatever comes next. */
const press = (work: () => void) => (event: MouseEvent) => { if (event.isTrusted && event.detail < 2) work(); };
const back = () => { showButton(); check(); };

function showButton() {
  const logo = icon(20, '0 0 512 512', { d: 'M103 416V96h160c94 0 146 50 146 134S357 364 263 364h-74v52h-86Zm86-122h70c42 0 64-22 64-64s-22-64-64-64h-70v128Z', fill: '#f7f7f5', 'fill-rule': 'evenodd' }, { d: 'm239 208 54 22-54 22v-44Z', fill: '#f97316' });
  show(make('div', { className: 'pill' },
    make('button', { type: 'button', className: 'send', title: 'Download with Pullio', onclick: press(send) }, logo, 'Download'),
    make('button', { type: 'button', className: 'small', title: `Hide on ${name}`, ariaLabel: `Hide the Pullio button on ${name}`, onclick: press(hide) }, lines(14, 'M6 6l12 12M18 6L6 18'))));
}

function send() {
  const url = videoHere();
  if (!url) return check();
  location.href = offerLink(url);
  show(make('div', { className: 'pill' },
    make('span', { className: 'text' }, 'Sent to Pullio'), lines(18, CHECK),
    make('button', { type: 'button', className: 'link', onclick: press(help) }, 'Nothing happened?')), 'Sent to Pullio');
  timer = setTimeout(back, MESSAGE_MS);
}

function help() {
  show(make('div', { className: 'card' },
    make('strong', {}, 'Nothing happened?'),
    make('ul', {},
      make('li', {}, 'Your browser may have asked first. Allow it to open Pullio.'),
      make('li', {}, 'In Pullio, open Settings, Windows app, and turn on “Browser button”.'),
      make('li', {}, 'No Pullio on this computer? ', make('a', { href: GET_PULLIO, target: '_blank', rel: 'noopener noreferrer' }, 'Get it for Windows'))),
    make('button', { type: 'button', onclick: press(back) }, 'Close')), 'Help is open');
}

function hide() {
  show(make('div', { className: 'pill' },
    make('span', { className: 'text' }, `Hidden on ${name}. The Pullio icon in the toolbar shows it again.`),
    make('button', { type: 'button', className: 'link', onclick: press(() => { isHidden = false; back(); void hideOn(site, false); }) }, 'Undo')), `Hidden on ${name}`);
  timer = setTimeout(back, MESSAGE_MS);
  isHidden = true; void hideOn(site, true);
}

/** Shows the button on the page of a video, and takes it away on every other page. */
function check() {
  // Someone has updated or removed the extension. A new one brings its own button.
  if (!chrome.runtime?.id) { clearInterval(clock); return host.remove(); }
  // The video of the last address can still be there for a moment, so a new address is looked at next time.
  if (address !== location.href) { address = location.href; sawVideo = false; if (isTalking) showButton(); }
  else sawVideo ||= Boolean(document.querySelector('video, shreddit-player, shreddit-player-2'));
  if (isTalking) return;
  if (!videoHere() || isHidden || document.fullscreenElement) host.remove(); else if (!host.isConnected) document.documentElement.append(host);
}

const readSettings = async () => { isHidden = (await hiddenSites()).includes(site); check(); };

// After an update, Firefox leaves the button of the old version behind, and nothing answers it.
for (const old of document.querySelectorAll('pullio-button')) old.remove();
showButton();
const clock = setInterval(() => { if (!document.hidden) check(); }, 1000);
chrome.runtime.onMessage.addListener((message, _sender, answer) => { if (message === 'here') answer({ site, url: videoHere() } satisfies Here); });
chrome.storage.onChanged.addListener(() => void readSettings());
// A page that comes back with the Back button has missed the changes.
addEventListener('pageshow', () => void readSettings());
void readSettings();
