/**
 * The page in the desktop app's small window next to the clock, which offers one link.
 *
 * It is separate from the real page, because it has to appear at once and must cost little. It asks
 * `/api/desktop/offer` what to show, and starts a download the same way the real page does.
 */
export const OFFER_PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Download with Pullio</title>
    <link rel="stylesheet" href="/desktop/offer.css">
  </head>
  <body>
    <main role="dialog" aria-labelledby="title" aria-describedby="text" hidden>
      <header>
        <img src="/favicon.svg" alt="" width="18" height="18">
        <h1 id="title"></h1>
        <button type="button" id="close" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </header>
      <p id="text" role="status"></p>
      <div id="actions">
        <button type="button" data-type="video">Video</button>
        <button type="button" data-type="audio">Audio</button>
        <button type="button" id="open">Open in Pullio</button>
      </div>
    </main>
    <script src="/desktop/offer.js"></script>
  </body>
</html>
`;

export const OFFER_STYLE = `html { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; background: #111; color: #f5f5f5; font: 13px/1.4 "Segoe UI", system-ui, sans-serif; user-select: none; }
main { min-height: 100vh; padding: 6px 14px 14px; display: flex; flex-direction: column; }
main[hidden] { display: none; }
header { display: flex; align-items: center; gap: 8px; margin-right: -8px; }
h1 { flex: 1; margin: 0; font-size: 14px; font-weight: 700; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
p { margin: 0 0 12px; color: #b8b8b8; font-size: 12px; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
p.error { color: #fca5a5; }
#actions { display: flex; gap: 8px; margin-top: auto; }
button { font: inherit; font-weight: 700; font-size: 12px; min-height: 44px; border-radius: 8px; border: 1px solid rgb(255 255 255 / 14%); background: rgb(255 255 255 / 6%); color: inherit; cursor: pointer; }
button:hover { background: rgb(255 255 255 / 12%); }
button:disabled { opacity: .5; cursor: default; }
button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
#actions button { flex: 1; white-space: nowrap; padding: 0 10px; }
#actions .main { background: #fff; border-color: #fff; color: #050505; }
#actions .main:hover { background: #dcdcdc; }
#close { width: 44px; border-color: transparent; background: none; display: grid; place-items: center; flex: none; }
#close svg { width: 16px; stroke: currentColor; stroke-width: 2; stroke-linecap: round; }
[hidden] { display: none !important; }
`;

export const OFFER_SCRIPT = `(async () => {
  const at = (id) => document.getElementById(id);
  const choices = [...document.querySelectorAll('[data-type]')], buttons = [...document.querySelectorAll('#actions button')];
  const post = (address, body) => fetch(address, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const offer = await fetch('/api/desktop/offer', { cache: 'no-store' }).then((answer) => answer.ok ? answer.json() : null).catch(() => null);
  const tell = (action) => post('/api/desktop/offer', { id: offer ? offer.id : '', action }).catch(() => {});
  if (!offer) return tell('close');

  const say = (text, isError) => { at('text').textContent = text; at('text').className = isError ? 'error' : ''; };
  at('title').textContent = offer.label; say(offer.note || offer.url.replace(/^https?:\\/\\/(www\\.)?/, ''));
  for (const button of choices) button.hidden = !offer.downloads[button.dataset.type];
  at('open').hidden = Boolean(offer.note);
  const first = buttons.find((button) => !button.hidden); if (first) first.classList.add('main');
  document.querySelector('main').hidden = false;

  // It goes away by itself, but never while someone is using it.
  const WAIT = 12; let left = WAIT, busy = false;
  setInterval(() => {
    if (busy || document.querySelector('main:hover') || document.hasFocus() && !at('actions').hidden) left = Math.max(left, at('actions').hidden ? 3 : WAIT);
    else if (--left <= 0) tell('close');
  }, 1000);

  const download = async (type) => {
    busy = true; for (const button of buttons) button.disabled = true;
    say('Getting it ready…');
    let answer, data = {};
    try { answer = await post('/api/queue/direct', offer.downloads[type]); data = await answer.json(); } catch {}
    busy = false; for (const button of buttons) button.disabled = false;
    if (!answer || !answer.ok) return say(data.error || 'Pullio did not answer. Try again.', true);
    at('title').textContent = data.duplicate ? 'Already in your downloads' : 'Added to your downloads';
    say(data.title || offer.label); at('actions').hidden = true; left = 3;
  };
  for (const button of choices) button.addEventListener('click', () => download(button.dataset.type));
  at('open').addEventListener('click', () => tell('open'));
  at('close').addEventListener('click', () => tell('close'));
  addEventListener('keydown', (event) => { if (event.key === 'Escape') tell('close'); });
})();
`;
