import { extractMediaUrlFromText } from './mediaUrls';
import { detectProviderFromUrl } from './providers';

/** A page Pullio can offer to download, recognized from its address alone. Nothing is looked up. */
export interface MediaPage {
  url: string;
  /** What it is, such as "YouTube video". */
  label: string;
  /** Empty for playlists, which need a look in Pullio first. */
  choices: Array<'video' | 'audio'>;
}

const BOTH: MediaPage['choices'] = ['video', 'audio'];

/**
 * Addresses of one video, post or track on each platform, compared without `https://`. Start pages,
 * channels and searches do not match. Short share links do, because they lead to one item.
 */
const PAGES: Record<string, { label: string; page: RegExp; choices?: MediaPage['choices'] }> = {
  tiktok: { label: 'TikTok video', page: /^(?:v[mt]\.tiktok\.com\/\w+|(?:[\w-]+\.)?tiktok\.com\/(?:@[^/]+\/(?:video|photo)\/\d+|t\/\w+))/ },
  douyin: { label: 'Douyin video', page: /^(?:v\.douyin\.com\/[\w-]+|(?:[\w-]+\.)?douyin\.com\/video\/\d+)/ },
  facebook: { label: 'Facebook video', page: /^(?:fb\.watch\/[\w-]+|(?:[\w-]+\.)?facebook\.com\/(?:watch(?:\/live)?\/?\?(?:.*&)?v=\d+|video\.php\?(?:.*&)?v=\d+|reel\/\d+|share\/[vr]\/[\w-]+|[^/]+\/videos\/(?:[^/]+\/)?\d+))/ },
  instagram: { label: 'Instagram post', page: /^(?:[\w-]+\.)?(?:instagram\.com|instagr\.am)\/(?:[\w.]+\/)?(?:p|reel|tv)\/(?!audio\/)[\w-]+/ },
  bilibili: { label: 'Bilibili video', page: /^(?:b23\.tv\/\w+|(?:[\w-]+\.)?bilibili\.com\/(?:video\/(?:BV\w+|av\d+)|bangumi\/play\/\w+)|(?:[\w-]+\.)?bilibili\.tv\/(?:\w+\/)?(?:video|play)\/\d+)/i },
  twitter: { label: 'X post', page: /^(?:[\w-]+\.)?(?:twitter|x)\.com\/\w+\/(?:web\/)?status\/\d+/ },
  reddit: { label: 'Reddit post', page: /^(?:(?:v\.)?redd\.it\/\w+|(?:[\w-]+\.)?reddit\.com\/(?:(?:r|u|user)\/[\w-]+\/(?:comments|s)\/\w+|comments\/\w+))/ },
  vimeo: { label: 'Vimeo video', page: /^(?:player\.vimeo\.com\/video\/\d+|(?:[\w-]+\.)?vimeo\.com\/(?:(?:channels|groups|showcase)\/[^/]+\/(?:videos?\/)?)?\d+)/ },
  pinterest: { label: 'Pinterest pin', page: /^(?:pin\.it\/\w+|(?:[\w-]+\.)*pinterest\.[a-z.]+\/pin\/[\w-]+)/ },
  xiaohongshu: { label: 'XiaoHongShu post', page: /^(?:xhslink\.com\/[\w/-]+|(?:[\w-]+\.)?xiaohongshu\.com\/(?:explore|discovery\/item)\/[0-9a-f]{16,})/ },
  soundcloud: {
    label: 'SoundCloud track', choices: ['audio'],
    // A private track ends with its own key, such as /s-AbC123.
    page: /^(?:on\.soundcloud\.com\/\w+|(?:(?:www|m)\.)?soundcloud\.com\/(?!(?:discover|search|you|stream|upload|charts|settings|messages|notifications|pages|tags)\/)[\w-]+\/(?!(?:tracks|popular-tracks|albums|sets|reposts|likes|followers|following|comments)(?:$|[/?]))[\w-]+(?:\/s-\w+)?\/?(?:[?#]|$))/,
  },
};

const PLAYLISTS: Record<string, { label: string; page: RegExp }> = {
  soundcloud: { label: 'SoundCloud playlist', page: /^(?:[\w-]+\.)?soundcloud\.com\/[\w-]+\/sets\/[\w-]+/ },
};

/** The parts after the `?` that a link needs, or that say where to start. All others only tell who shared it, and where. */
const NEEDED: Record<string, string[]> = { facebook: ['v'], vimeo: ['h'], bilibili: ['p', 't'], xiaohongshu: ['xsec_token', 'xsec_source'] };

// The browser extension for Chrome and Edge is built without everything that has this label.
YOUTUBE: NEEDED.youtube = ['v', 'list', 'index', 't'];
YOUTUBE: PAGES.youtube = { label: 'YouTube video', page: /^(?:[\w-]+\.)?youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=[\w-]{6,}|(?:shorts|live|embed|clip)\/[\w-]{6,})/ };
YOUTUBE: PLAYLISTS.youtube = { label: 'YouTube playlist', page: /^(?:[\w-]+\.)?youtube\.com\/playlist\?(?:.*&)?list=[\w-]+/ };

/** The longest copied text that is looked at. A link with its title is much shorter. */
const MAX_TEXT = 2000;

/** The media page in copied text. Null when the text has no link, several links, or a link to something else. */
export function mediaPageIn(text: unknown): MediaPage | null {
  if (typeof text !== 'string' || text.length > MAX_TEXT || text.match(/https?:\/\//gi)?.length !== 1) return null;
  const link = extractMediaUrlFromText(text); const provider = detectProviderFromUrl(link);
  const address = link.replace(/^https?:\/\//i, '').replace(/^[^/?#]+/, (host) => host.toLowerCase());
  const playlist = PLAYLISTS[provider]?.page.test(address) ? PLAYLISTS[provider] : null; const item = PAGES[provider];
  if (!playlist && !item?.page.test(address)) return null;
  // As text, because extensions in Firefox cannot loop over `searchParams`.
  const url = new URL(link); url.search = url.search.slice(1).split('&').filter((part) => NEEDED[provider]?.includes(part.split('=')[0])).join('&');
  return { url: url.href, label: (playlist || item).label, choices: playlist ? [] : item.choices || BOTH };
}

/** The page a person explicitly sent to Pullio. Any website may work, so only a start page is refused, as null. */
export function sentPage(link: unknown): MediaPage | null {
  if (typeof link !== 'string' || link.length > 4096) return null;
  let parsed: URL;
  try { parsed = new URL(link); } catch { return null; }
  if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) return null;
  return mediaPageIn(link) || (parsed.pathname === '/' && !parsed.search ? null : { url: parsed.href, label: `Page on ${parsed.hostname.replace(/^www\./, '')}`, choices: BOTH });
}
