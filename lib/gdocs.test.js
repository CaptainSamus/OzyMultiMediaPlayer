const test = require('node:test');
const assert = require('node:assert/strict');
const GoogleDocs = require('./gdocs');

test('parseUrl normalizes Google Docs, Sheets, Slides, and create links', () => {
  assert.deepEqual(
    GoogleDocs.parseUrl('https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUv/edit?usp=sharing'),
    {
      kind: 'doc',
      id: '1AbCdEfGhIjKlMnOpQrStUv',
      label: 'Google Doc',
      url: 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUv/edit',
    }
  );
  assert.deepEqual(
    GoogleDocs.parseUrl('https://docs.google.com/document/u/0/d/1AbCdEfGhIjKlMnOpQrStUv/view'),
    {
      kind: 'doc',
      id: '1AbCdEfGhIjKlMnOpQrStUv',
      label: 'Google Doc',
      url: 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUv/edit',
    }
  );
  assert.equal(GoogleDocs.parseUrl('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUv/edit').kind, 'sheet');
  assert.equal(GoogleDocs.parseUrl('https://docs.google.com/presentation/d/1AbCdEfGhIjKlMnOpQrStUv/edit').kind, 'slide');
  assert.equal(GoogleDocs.parseUrl('https://docs.google.com/document/create').url, 'https://docs.google.com/document/create');
  assert.equal(GoogleDocs.parseUrl('https://youtube.com/watch?v=12345678901'), null);
  assert.equal(GoogleDocs.parseUrl('not a url'), null);
});

test('cleanTitle strips Google product suffix and falls back cleanly', () => {
  assert.equal(GoogleDocs.cleanTitle('Project Notes - Google Docs'), 'Project Notes');
  assert.equal(GoogleDocs.cleanTitle('Budget 2026 - Google Sheets'), 'Budget 2026');
  assert.equal(GoogleDocs.cleanTitle(''), 'Google Doc');
});

test('isAllowedNavUrl restricts to https Google hosts', () => {
  assert.equal(GoogleDocs.isAllowedNavUrl('https://docs.google.com/document/d/abc/edit'), true);
  assert.equal(GoogleDocs.isAllowedNavUrl('https://accounts.google.com/signin'), true);
  assert.equal(GoogleDocs.isAllowedNavUrl('http://docs.google.com/document/d/abc/edit'), false);
  assert.equal(GoogleDocs.isAllowedNavUrl('https://evil.example.com/phish'), false);
});
