import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mediaPageIn, sentPage } from '../src/lib/mediaPage';

const ID = '7300000000000000000';

test('copied links to one video, post or track are recognized on every platform', () => {
  const pages: Record<string, string[]> = {
    'YouTube video': ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ?si=abc', 'https://m.youtube.com/watch?app=desktop&v=dQw4w9WgXcQ', 'https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RD1', 'https://www.youtube.com/shorts/dQw4w9WgXcQ', 'https://youtube.com/live/dQw4w9WgXcQ?feature=share'],
    'TikTok video': [`https://www.tiktok.com/@some.one/video/${ID}?is_from_webapp=1`, 'https://vt.tiktok.com/ZSabc123/', 'https://vm.tiktok.com/ZMabc123/', 'https://www.tiktok.com/t/ZT8abc123/'],
    'Douyin video': [`https://www.douyin.com/video/${ID}`, `https://www.douyin.com/user/self?modal_id=${ID}`, 'https://v.douyin.com/iRNBho6u/'],
    'Facebook video': ['https://www.facebook.com/watch/?v=123456789', 'https://m.facebook.com/watch?ref=x&v=123456789', 'https://www.facebook.com/watch/live/?ref=x&v=123456789', 'https://www.facebook.com/reel/123456789', 'https://www.facebook.com/share/v/AbC123/', 'https://www.facebook.com/share/r/AbC123/', 'https://www.facebook.com/some.page/videos/a-title/123456789/', 'https://fb.watch/aBc_1/'],
    'Instagram post': ['https://www.instagram.com/p/CaBc_1-x/', 'https://www.instagram.com/reel/CaBc/?igsh=x', 'https://www.instagram.com/reels/CaBc/', 'https://www.instagram.com/some.one/reel/CaBc/'],
    'Bilibili video': ['https://www.bilibili.com/video/BV1xx411c7mD/?spm_id_from=333', 'https://www.bilibili.com/en/video/BV1xx411c7mD/', 'https://b23.tv/aBc123', 'https://www.bilibili.com/bangumi/play/ep12345'],
    'X post': ['https://x.com/someone/status/1234567890?s=20', 'https://twitter.com/i/web/status/1234567890'],
    'Reddit post': ['https://www.reddit.com/r/videos/comments/abc123/a_title/', 'https://www.reddit.com/r/videos/s/AbC123', 'https://v.redd.it/abc123', 'https://redd.it/abc123'],
    'Vimeo video': ['https://vimeo.com/76979871', 'https://vimeo.com/channels/staffpicks/76979871', 'https://player.vimeo.com/video/76979871'],
    'Pinterest pin': ['https://www.pinterest.com/pin/123456789/', 'https://nl.pinterest.com/pin/123456789/', 'https://www.pinterest.co.uk/pin/123456789/', 'https://pin.it/abc123'],
    'XiaoHongShu post': ['https://www.xiaohongshu.com/explore/64b1f0c2000000001201a2b3?xsec_token=x', 'https://www.xiaohongshu.com/discovery/item/64b1f0c2000000001201a2b3', 'http://xhslink.com/a/AbC123'],
    'SoundCloud track': ['https://soundcloud.com/artist-name/track-name', 'https://on.soundcloud.com/AbC123', 'https://m.soundcloud.com/artist/track?in=artist/sets/x', 'https://soundcloud.com/artist/track/s-AbC123'],
  };
  assert.equal(Object.keys(pages).length, 12);
  for (const [label, links] of Object.entries(pages)) for (const link of links) {
    const page = mediaPageIn(` ${link}\n`); assert.equal(page?.label, label, link);
    assert.deepEqual(page?.choices, label === 'SoundCloud track' ? ['audio'] : ['video', 'audio'], link); assert.match(page!.url, /^https?:\/\//);
    // The browser extension copies and sends the clean link.
    assert.deepEqual(mediaPageIn(page!.url), page, `the clean link of ${link}`);
  }
  assert.deepEqual(mediaPageIn('https://www.youtube.com/playlist?list=PLabc'), { url: 'https://www.youtube.com/playlist?list=PLabc', label: 'YouTube playlist', choices: [] });
  assert.deepEqual(mediaPageIn('https://soundcloud.com/artist/sets/album')?.choices, []);
  assert.equal(mediaPageIn('7.53 复制打开抖音，看看【作品】 https://v.douyin.com/iRNBho6u/ KjP:/ 10/28')?.url, 'https://v.douyin.com/iRNBho6u/', 'text that an app shares');
});

test('a link keeps only the parts that it needs', () => {
  const links: [string, string][] = [
    ['https://www.reddit.com/r/videos/comments/abc123/a_title/?share_id=me&utm_name=ios&utm_term=1&utm_content=2', 'https://www.reddit.com/r/videos/comments/abc123/a_title/'],
    ['https://x.com/someone/status/1234567890?s=20&t=me', 'https://x.com/someone/status/1234567890'],
    [`https://www.tiktok.com/@some.one/video/${ID}?_t=me&_r=1&lang=en`, `https://www.tiktok.com/@some.one/video/${ID}`],
    ['https://www.instagram.com/p/CaBc/?igshid=me', 'https://www.instagram.com/p/CaBc/'],
    ['https://www.facebook.com/watch/?v=123456789&__cft__[0]=me&__tn__=x', 'https://www.facebook.com/watch/?v=123456789'],
    ['https://www.xiaohongshu.com/explore/64b1f0c2000000001201a2b3?xsec_token=key&xsec_source=pc_feed&share_id=me', 'https://www.xiaohongshu.com/explore/64b1f0c2000000001201a2b3?xsec_token=key&xsec_source=pc_feed'],
    ['https://www.bilibili.com/video/BV1xx411c7mD/?p=2&t=30&share_session_id=me', 'https://www.bilibili.com/video/BV1xx411c7mD/?p=2&t=30'],
    ['https://player.vimeo.com/video/76979871?h=key&share=copy', 'https://player.vimeo.com/video/76979871?h=key'],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&si=me&ab_channel=x', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s'],
    ['https://www.youtube.com/playlist?list=PLabc&si=me', 'https://www.youtube.com/playlist?list=PLabc'],
  ];
  for (const [link, clean] of links) assert.equal(mediaPageIn(link)?.url, clean);
});

test('other copied text is left alone', () => {
  const others = [
    'https://www.youtube.com/', 'https://www.youtube.com/@channel', 'https://www.youtube.com/results?search_query=cats', 'https://www.youtube.com/feed/subscriptions', 'https://www.youtube.com/watch?list=PLabc',
    'https://www.tiktok.com/@some.one', 'https://www.douyin.com/', 'https://www.facebook.com/some.page', 'https://www.facebook.com/watch/', 'https://www.instagram.com/some.one/', 'https://www.bilibili.com/', 'https://x.com/someone', 'https://www.reddit.com/r/videos/', 'https://vimeo.com/', 'https://vimeo.com/features',
    'https://www.pinterest.com/search/pins/?q=x', 'https://www.xiaohongshu.com/explore', 'https://soundcloud.com/artist', 'https://soundcloud.com/artist/tracks', 'https://soundcloud.com/discover/new', 'https://soundcloud.com/search/sounds?q=x',
    'https://help.soundcloud.com/hc/en-us/articles/115003446307', 'https://soundcloud.com/tags/house', 'https://soundcloud.com/artist/track/recommended', 'https://www.instagram.com/reels/audio/123456789/',
    'https://example.com/watch?v=dQw4w9WgXcQ', 'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ', 'https://evil.example/?next=youtube.com/watch?v=dQw4w9WgXcQ', 'javascript:alert(1)//youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ https://youtu.be/aaaaaaaaaaa', `${'x'.repeat(2000)} https://youtu.be/dQw4w9WgXcQ`, 'correct horse battery staple', '', null, 42,
  ];
  for (const text of others) assert.equal(mediaPageIn(text), null, String(text).slice(0, 80));
  const start = Date.now(); mediaPageIn(`https://www.youtube.com/watch?${'&'.repeat(1900)}`); mediaPageIn(`https://www.facebook.com/${'a/'.repeat(900)}`); mediaPageIn(`https://vimeo.com/groups/${'video/'.repeat(300)}`);
  assert.ok(Date.now() - start < 200, 'unusual links take no time');
});

test('a page sent on purpose can be on any website', () => {
  assert.equal(sentPage('https://www.youtube.com/watch?v=dQw4w9WgXcQ')?.label, 'YouTube video');
  assert.deepEqual(sentPage('https://www.example.com/clips/7?x=1'), { url: 'https://www.example.com/clips/7?x=1', label: 'Page on example.com', choices: ['video', 'audio'] });
  for (const link of ['https://www.youtube.com/', 'https://example.com', 'file:///C:/Windows/win.ini', 'javascript:alert(1)', 'https://name:secret@example.com/clip', `https://example.com/${'x'.repeat(5000)}`, 'text', undefined]) assert.equal(sentPage(link), null, String(link).slice(0, 60));
});

test('the bookmark sends the whole address of the page to the small window', () => {
  const html = fs.readFileSync('src-tauri/bookmark.html', 'utf8'); const code = /href="javascript:([^"]+)"/.exec(html)?.[1];
  const link = 'https://www.example.com/watch?v=a&list=b c#d=ទឹក'; const location = { href: link };
  // A value would replace the page the person is on.
  assert.equal(new Function('location', `return ${code}`)(location), undefined);
  const sent = new URL(location.href); assert.equal(sent.protocol, 'pullio:'); assert.equal(sent.host, 'offer'); assert.equal(sent.searchParams.get('url'), link);
  assert.doesNotMatch(html, /https?:\/\//, 'the page loads nothing from outside');
});
