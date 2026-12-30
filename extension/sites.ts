export interface Site {
  name: string;
  matches: string[];
  /** Posts there can also be without a video. Then the button waits until the page has one. */
  mixed?: boolean;
  /** Chrome's store lists downloading YouTube videos as a reason for removal. */
  firefoxOnly?: boolean;
}

/** The websites of the extension, under the names that `src/lib/providers.ts` gives them. */
export const SITES: Record<string, Site> = {
  youtube: { name: 'YouTube', matches: ['https://*.youtube.com/*'], firefoxOnly: true },
  tiktok: { name: 'TikTok', matches: ['https://*.tiktok.com/*'] },
  facebook: { name: 'Facebook', matches: ['https://*.facebook.com/*'] },
  instagram: { name: 'Instagram', matches: ['https://*.instagram.com/*'], mixed: true },
  twitter: { name: 'X', matches: ['https://*.x.com/*'], mixed: true },
  reddit: { name: 'Reddit', matches: ['https://*.reddit.com/*'], mixed: true },
  vimeo: { name: 'Vimeo', matches: ['https://*.vimeo.com/*'] },
  soundcloud: { name: 'SoundCloud', matches: ['https://*.soundcloud.com/*'] },
  bilibili: { name: 'Bilibili', matches: ['https://*.bilibili.com/*', 'https://*.bilibili.tv/*'] },
  pinterest: { name: 'Pinterest', matches: ['https://*.pinterest.com/*'], mixed: true },
  douyin: { name: 'Douyin', matches: ['https://*.douyin.com/*'] },
  xiaohongshu: { name: 'XiaoHongShu', matches: ['https://*.xiaohongshu.com/*'], mixed: true },
};
