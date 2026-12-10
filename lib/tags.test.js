const test = require('node:test');
const assert = require('node:assert/strict');
const Tags = require('./tags');

test('clean & parseInput normalize tags cleanly', () => {
  assert.equal(Tags.clean('  #Architecture  '), 'architecture');
  assert.equal(Tags.clean('Cool   Art'), 'cool art');
  assert.equal(Tags.clean('###'), '');
  assert.deepEqual(Tags.parseInput('#architecture, music, Cool Art, ARCHITECTURE; #blender'), [
    'architecture', 'music', 'cool art', 'blender',
  ]);
});

test('fromRecord, add, remove, has preserve uniqueness and order', () => {
  assert.deepEqual(Tags.fromRecord({ tags: ['Music', '#music', '  blender ', 123] }), ['music', 'blender']);
  assert.deepEqual(Tags.fromRecord({}), []);
  assert.deepEqual(Tags.add(['music'], 'architecture, music, cool art'), ['music', 'architecture', 'cool art']);
  assert.deepEqual(Tags.remove(['music', 'blender'], '#MUSIC'), ['blender']);
  assert.equal(Tags.has(['music', 'blender'], 'Blender'), true);
  assert.equal(Tags.has(['music', 'blender'], 'art'), false);
});

test('colorFor is deterministic and summary sorts by count then name', () => {
  assert.equal(Tags.colorFor('architecture'), Tags.colorFor('#Architecture '));
  assert.ok(Tags.PALETTE.includes(Tags.colorFor('blender')));
  const sum = Tags.summary([
    { id: '1', tags: ['music', 'cool art'] },
    { id: '2', tags: ['architecture', 'music'] },
    { id: '3', tags: ['architecture'] },
    { id: '4', tags: ['blender'] },
  ]);
  assert.deepEqual(sum.map((s) => [s.tag, s.count]), [
    ['architecture', 2],
    ['music', 2],
    ['blender', 1],
    ['cool art', 1],
  ]);
  assert.deepEqual(sum[0].ids, ['2', '3']);
});

test('searchText and findOpenOrigin work as expected', () => {
  assert.equal(Tags.searchText(['architecture', 'music']), '#architecture architecture #music music');
  assert.deepEqual(Tags.findOpenOrigin([]), { x: 0, y: 0 });
  assert.deepEqual(Tags.findOpenOrigin([
    { x: 100, y: 50, w: 200, h: 150 },
    { x: 400, y: 20, w: 300, h: 100 },
  ], 80), { x: 780, y: 20 });
});

test('pushAwayFrames pushes overlapping nearby frames cleanly and cascades', () => {
  const expanded = { x: 0, y: 0, w: 500, h: 400 };
  const others = [
    { id: 'near', x: 420, y: 50, w: 300, h: 250 },
    { id: 'far', x: 1500, y: 0, w: 300, h: 250 },
  ];
  const shifts = Tags.pushAwayFrames(expanded, others, 40);
  assert.equal(shifts.length, 1);
  assert.equal(shifts[0].id, 'near');
  assert.ok(420 + shifts[0].dx >= 540); // pushed cleanly past 500 + 40 gap
  assert.equal(shifts[0].dy, 0);
});
