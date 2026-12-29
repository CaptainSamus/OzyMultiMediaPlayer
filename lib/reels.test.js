const test = require('node:test');
const assert = require('node:assert/strict');
const Reels = require('./reels');

test('extractReelUrls and normalizeReelUrl parse Instagram reel, post, user-reel, and share links', () => {
  assert.equal(
    Reels.normalizeReelUrl('https://www.instagram.com/reel/CxYz12345/?igsh=MzRlODBiNWFlZA=='),
    'https://www.instagram.com/reel/CxYz12345/'
  );
  assert.equal(
    Reels.normalizeReelUrl('https://instagram.com/reels/AbCd67890/?utm_source=ig_web'),
    'https://www.instagram.com/reel/AbCd67890/'
  );
  assert.equal(
    Reels.normalizeReelUrl('https://www.instagram.com/somecreator/reel/ZzYy11223/'),
    'https://www.instagram.com/reel/ZzYy11223/'
  );
  assert.equal(
    Reels.normalizeReelUrl('https://www.instagram.com/share/reel/BAcDef1234/'),
    'https://www.instagram.com/share/reel/BAcDef1234/'
  );
  assert.equal(Reels.normalizeReelUrl('https://youtube.com/watch?v=abc'), '');

  const found = Reels.extractReelUrls('Check this out! https://www.instagram.com/reel/CxYz12345/?igsh=foo and https://www.instagram.com/p/Post9999/');
  assert.deepEqual(found, [
    'https://www.instagram.com/reel/CxYz12345/',
    'https://www.instagram.com/p/Post9999/',
  ]);
});

test('parseNtfyLine extracts queued Instagram URLs and ignores non-message keepalives', () => {
  assert.equal(Reels.parseNtfyLine('{"id":"1","event":"keepalive"}'), null);
  const msg = Reels.parseNtfyLine(JSON.stringify({
    id: 'abc123',
    event: 'message',
    message: 'https://www.instagram.com/reel/DemoReel99/?igsh=xyz',
  }));
  assert.deepEqual(msg, {
    msgId: 'abc123',
    urls: ['https://www.instagram.com/reel/DemoReel99/'],
    attachmentUrl: '',
    rawMessage: 'https://www.instagram.com/reel/DemoReel99/?igsh=xyz',
  });

  // Apple Shortcuts with Request Body=File uploads Instagram HTML as an attachment
  const attMsg = Reels.parseNtfyLine(JSON.stringify({
    id: '9MliEja8OVvq',
    event: 'message',
    message: 'You received a file: attachment.html',
    attachment: { name: 'attachment.html', type: 'text/html; charset=utf-8', size: 693779, url: 'https://ntfy.sh/file/9MliEja8OVvq.html' },
  }));
  assert.equal(attMsg.attachmentUrl, 'https://ntfy.sh/file/9MliEja8OVvq.html');
  assert.equal(
    Reels.extractReelUrlFromHtml('<html><head><link rel="canonical" href="https://www.instagram.com/reel/DgdT1j1xgok/"></head></html>'),
    'https://www.instagram.com/reel/DgdT1j1xgok/'
  );
  // Instagram SPA shell HTML with escaped JSON route (no canonical/og:url tags)
  assert.equal(
    Reels.extractReelUrlFromHtml('<script>{"url":"\\/reel\\/DdDYECFNzyw\\/?avpt=MWZocGtpcWRkcjBw"}</script>'),
    'https://www.instagram.com/reel/DdDYECFNzyw/'
  );
  assert.equal(
    Reels.extractReelUrlFromHtml('<script>{"url":"\\/reel\\/De1WPMMtxM3\\/?bqrl=MWpoN2J4eW04\\u00253D"}</script>'),
    'https://www.instagram.com/reel/De1WPMMtxM3/'
  );
});

test('upsertReel deduplicates by shortcode, preserves metadata, and filterReels searches creator/title', () => {
  let store = Reels.normalizeStore({}, 'ozy-reels-0123456789abcdef');
  assert.equal(Reels.endpointUrl(store.topic), 'https://ntfy.sh/ozy-reels-0123456789abcdef');

  const r1 = Reels.upsertReel(store, { url: 'https://www.instagram.com/reel/ReelOne12/?igsh=a', status: 'queued' });
  assert.equal(r1.added, true);
  store = r1.store;

  const r2 = Reels.upsertReel(store, {
    url: 'https://www.instagram.com/reel/ReelOne12/',
    title: 'Cool VHS Transition',
    creator: '@vhsartist',
    duration: 14.5,
    status: 'ready',
    filePath: 'C:/reels/ig-ReelOne12.mp4',
  });
  assert.equal(r2.added, false);
  assert.equal(r2.store.reels.length, 1);
  assert.equal(r2.reel.creator, '@vhsartist');
  assert.equal(Reels.filterReels(r2.store.reels, 'vhs').length, 1);
  assert.equal(Reels.filterReels(r2.store.reels, 'nomatch').length, 0);

  const rem = Reels.removeReel(r2.store, r2.reel.id);
  assert.equal(rem.store.reels.length, 0);
  assert.equal(rem.removed.id, 'ig-ReelOne12');
});
