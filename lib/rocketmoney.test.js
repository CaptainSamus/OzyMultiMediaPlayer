const test = require('node:test');
const assert = require('node:assert/strict');
const RM = require('./rocketmoney');

test('parseIsoDate and parseAmount handle Rocket Money formats including relative dates', () => {
  const ref = new Date(2026, 11, 2); // Dec 2, 2026
  assert.deepEqual(RM.parseIsoDate('2026-12-05', ref), { year: 2026, month: 12, day: 5 });
  assert.deepEqual(RM.parseIsoDate('2026-12-05T14:30:00.000Z', ref), { year: 2026, month: 12, day: 5 });
  assert.deepEqual(RM.parseIsoDate('12/5/2026', ref), { year: 2026, month: 12, day: 5 });
  assert.deepEqual(RM.parseIsoDate('12/15', ref), { year: 2026, month: 12, day: 15 });
  assert.deepEqual(RM.parseIsoDate('Dec 5, 2026', ref), { year: 2026, month: 12, day: 5 });
  assert.deepEqual(RM.parseIsoDate('Thu, Dec 18', ref), { year: 2026, month: 12, day: 18 });
  assert.deepEqual(RM.parseIsoDate('Today', ref), { year: 2026, month: 12, day: 2 });
  assert.deepEqual(RM.parseIsoDate('Tomorrow', ref), { year: 2026, month: 12, day: 3 });
  assert.deepEqual(RM.parseIsoDate('In 5 days', ref), { year: 2026, month: 12, day: 7 });
  assert.deepEqual(RM.parseIsoDate('In 2 weeks', ref), { year: 2026, month: 12, day: 16 });
  assert.equal(RM.parseIsoDate(42, ref), null);

  assert.equal(RM.cleanMerchantName('Adobe logo'), 'Adobe');
  assert.equal(RM.cleanMerchantName('Discord Nitro Logo'), 'Discord Nitro');

  assert.equal(RM.parseAmount('$15.99'), 15.99);
  assert.equal(RM.parseAmount(-12.5), 12.5);
  assert.equal(RM.parseAmount({ cents: 999 }), 9.99);
  assert.equal(RM.formatAmount(15.99), '$15.99');
  assert.equal(RM.formatAmount(12), '$12.00');
  assert.equal(RM.formatAmount(1000), '$1,000.00');
});

test('occurrencesForMonth projects monthly with end-of-month clamping and leap years', () => {
  const subs = [
    RM.normalizeSub({ id: 'a', name: 'Rent', amount: 1800, cadence: 'monthly', dayOfMonth: 31, anchorDate: '2026-01-31' }),
    RM.normalizeSub({ id: 'b', name: 'Netflix', amount: 15.99, cadence: 'monthly', dayOfMonth: 5, anchorDate: '2026-01-05' }),
  ];

  const feb2026 = RM.occurrencesForMonth(subs, 2026, 2);
  assert.equal(feb2026.byDay[28].length, 1);
  assert.equal(feb2026.byDay[28][0].displayName, 'Rent');
  assert.equal(feb2026.byDay[5][0].displayName, 'Netflix');
  assert.equal(feb2026.totalAmount, 1815.99);

  const feb2028 = RM.occurrencesForMonth(subs, 2028, 2); // leap year
  assert.equal(feb2028.byDay[29][0].displayName, 'Rent');
});

test('occurrencesForMonth projects weekly, biweekly, quarterly, yearly, and exact dates', () => {
  const subs = [
    RM.normalizeSub({ id: 'w', name: 'Meal Box', amount: 50, cadence: 'biweekly', anchorDate: '2026-12-03' }),
    RM.normalizeSub({ id: 'y', name: 'Prime', amount: 139, cadence: 'yearly', anchorDate: '2026-12-12' }),
    RM.normalizeSub({ id: 'q', name: 'Water', amount: 90, cadence: 'quarterly', anchorDate: '2026-09-10' }),
    RM.normalizeSub({
      id: 'ex',
      source: 'rocketmoney',
      name: 'Spotify',
      amount: 11.99,
      cadence: 'monthly',
      dayOfMonth: 15,
      anchorDate: '2026-12-15',
      occurrences: ['2026-12-16'], // exact shifted business day
    }),
  ];

  const dec = RM.occurrencesForMonth(subs, 2026, 12);
  assert.ok(dec.byDay[3].some((x) => x.id === 'w'));
  assert.ok(dec.byDay[17].some((x) => x.id === 'w'));
  assert.ok(dec.byDay[31].some((x) => x.id === 'w'));
  assert.ok(dec.byDay[12].some((x) => x.id === 'y'));
  assert.ok(dec.byDay[10].some((x) => x.id === 'q'));
  assert.ok(dec.byDay[16].some((x) => x.id === 'ex'));
  assert.equal(dec.byDay[15], undefined);

  const jan = RM.occurrencesForMonth(subs, 2027, 1);
  assert.ok(jan.byDay[15].some((x) => x.id === 'ex'));
  assert.equal(jan.byDay[12], undefined);
  assert.equal(jan.byDay[10], undefined);
  assert.ok(jan.byDay[14].some((x) => x.id === 'w'));
  assert.ok(jan.byDay[28].some((x) => x.id === 'w'));
});

test('mergeSync updates synced items while keeping manual items and local overrides', () => {
  const existing = RM.normalizeStore({
    subscriptions: [
      {
        id: 'rm-netflix',
        source: 'rocketmoney',
        name: 'Netflix',
        amount: 15.99,
        cadence: 'monthly',
        dayOfMonth: 5,
        anchorDate: '2026-11-05',
        occurrences: ['2026-11-05'],
        iconUrl: 'https://cdn.example.com/netflix.png',
        iconDataUrl: 'data:image/png;base64,AAAA',
        customName: 'Netflix 4K',
        hidden: true,
      },
      {
        id: 'manual-gym',
        source: 'manual',
        name: 'Local Gym',
        amount: 40,
        cadence: 'monthly',
        dayOfMonth: 1,
        anchorDate: '2026-11-01',
      },
    ],
  });

  const incoming = [
    {
      id: 'rm-netflix',
      name: 'Netflix',
      amount: 17.99,
      cadence: 'monthly',
      dayOfMonth: 5,
      anchorDate: '2026-12-05',
      occurrences: ['2026-12-05'],
      iconUrl: 'https://cdn.example.com/netflix.png',
    },
    {
      id: 'rm-hulu',
      name: 'Hulu',
      amount: 9.99,
      cadence: 'monthly',
      dayOfMonth: 20,
      anchorDate: '2026-12-20',
      occurrences: ['2026-12-20'],
    },
  ];

  const merged = RM.mergeSync(existing, incoming, '2026-12-02T00:00:00Z');
  assert.equal(merged.lastSyncedAt, '2026-12-02T00:00:00Z');
  assert.equal(merged.subscriptions.length, 3);

  const nf = merged.subscriptions.find((s) => s.id === 'rm-netflix');
  assert.equal(nf.amount, 17.99);
  assert.equal(nf.customName, 'Netflix 4K');
  assert.equal(nf.hidden, true);
  assert.equal(nf.iconDataUrl, 'data:image/png;base64,AAAA');
  assert.deepEqual(nf.occurrences, ['2026-11-05', '2026-12-05']);

  assert.ok(merged.subscriptions.some((s) => s.id === 'rm-hulu'));
  assert.ok(merged.subscriptions.some((s) => s.id === 'manual-gym'));
});

test('extractFromJsonPayloads parses camelCase, snake_case, nested nextCharge, and date-keyed calendar maps', () => {
  const samplePayloads = [
    {
      url: 'https://app.rocketmoney.com/graphql',
      body: {
        data: {
          accounts: [
            { __typename: 'Account', id: 'acct-1', name: 'Checking', balance: 5000, date: '2026-12-01' },
          ],
          recurringTransactions: [
            {
              id: 'rec_1',
              merchantName: 'Spotify',
              expectedAmount: 11.99,
              frequency: 'MONTHLY',
              nextPaymentDate: '2026-12-08',
              merchant: { logoUrl: 'https://logos.rocketmoney.com/spotify.png' },
            },
            {
              id: 'rec_2',
              name: 'Old Magazine',
              amount: 4.99,
              frequency: 'MONTHLY',
              nextDate: '2026-12-10',
              status: 'CANCELED',
            },
            {
              recurring_id: 'rec_3',
              merchant_name: 'Adobe',
              amount_cents: 7681,
              billing_cycle: 'monthly',
              next_bill_date: '2026-12-14',
              logo_url: 'https://logos.rocketmoney.com/adobe.png',
            },
            {
              id: 'rec_4',
              name: 'Discord Nitro',
              frequency: 'MONTHLY',
              nextCharge: { date: '2026-12-23', amount: 10.96 },
              iconUrl: 'https://logos.rocketmoney.com/discord.png',
            },
          ],
          calendarByDate: {
            '2026-12-27': [
              { id: 'rec_5', name: 'Twitch', amount: 6.57, logoUrl: 'https://logos.rocketmoney.com/twitch.png' },
            ],
          },
        },
      },
    },
  ];

  const extracted = RM.extractFromJsonPayloads(samplePayloads);
  assert.equal(extracted.length, 4);
  assert.equal(extracted.find((x) => x.name === 'Spotify').dayOfMonth, 8);
  assert.equal(extracted.find((x) => x.name === 'Adobe').dayOfMonth, 14);
  assert.equal(extracted.find((x) => x.name === 'Adobe').amount, 76.81);
  assert.equal(extracted.find((x) => x.name === 'Discord Nitro').dayOfMonth, 23);
  assert.equal(extracted.find((x) => x.name === 'Twitch').dayOfMonth, 27);
});

test('extractFromJsonPayloads converts Rocket Money Relay GraphQL integer-cents amounts to dollars', () => {
  const relayPayload = {
    url: 'https://app.rocketmoney.com/graphql',
    body: {
      data: {
        subscriptions: [
          { __typename: 'Subscription', id: 'U3Vic2NyaXB0aW9uOjEyMDE5NzUwNzA=', name: 'Adobe', amount: 7681, frequency: 'MONTHLY', nextDate: '2026-12-21' },
          { __typename: 'Subscription', id: 'U3Vic2NyaXB0aW9uOjExMDYyNjY2NDk=', name: 'GROK XAI', amount: 1000, frequency: 'MONTHLY', nextDate: '2026-12-21' },
          { __typename: 'Subscription', id: 'U3Vic2NyaXB0aW9uOjEwMjYwNDgzMDE=', name: 'Patreon', amount: 329, frequency: 'MONTHLY', nextDate: '2026-12-01' },
        ],
      },
    },
  };
  const out = RM.extractFromJsonPayloads([relayPayload]);
  assert.equal(out.find((x) => x.name === 'Adobe').amount, 76.81);
  assert.equal(out.find((x) => x.name === 'GROK XAI').amount, 10);
  assert.equal(RM.formatAmount(out.find((x) => x.name === 'GROK XAI').amount), '$10.00');
  assert.equal(out.find((x) => x.name === 'Patreon').amount, 3.29);
});

test('normalizeStore auto-migrates v1 Relay integer-cents cache to v2 idempotently without touching manual items', () => {
  const v1 = {
    version: 1,
    lastSyncedAt: '2026-12-02T10:09:39.669Z',
    subscriptions: [
      { id: 'rm-U3Vic2NyaXB0aW9uOjEyMDE5NzUwNzA=', source: 'rocketmoney', name: 'Adobe', amount: 7681, dayOfMonth: 21 },
      { id: 'rm-U3Vic2NyaXB0aW9uOjExMDYyNjY2NDk=', source: 'rocketmoney', name: 'GROK XAI', amount: 1000, dayOfMonth: 21 },
      { id: 'manual-rent', source: 'manual', name: 'Rent', amount: 1200, dayOfMonth: 1 },
    ],
  };
  const v2 = RM.normalizeStore(v1);
  assert.equal(v2.version, 2);
  assert.equal(v2.subscriptions.find((s) => s.name === 'Adobe').amount, 76.81);
  assert.equal(v2.subscriptions.find((s) => s.name === 'GROK XAI').amount, 10);
  assert.equal(v2.subscriptions.find((s) => s.name === 'Rent').amount, 1200);

  // Idempotent on second pass
  const v2Again = RM.normalizeStore(v2);
  assert.equal(v2Again.subscriptions.find((s) => s.name === 'Adobe').amount, 76.81);
  assert.equal(v2Again.subscriptions.find((s) => s.name === 'GROK XAI').amount, 10);
});

test('extractTransactionsFromJsonPayloads captures Rocket Money charges without polluting recurring subscriptions', () => {
  const payload = {
    url: 'https://app.rocketmoney.com/graphql',
    body: {
      data: {
        transactions: [
          { __typename: 'Transaction', id: 'VHJhbnNhY3Rpb246MQ==', name: 'BlenderKit', amount: 1000, date: '2026-11-20', isRecurring: false, logoUrl: 'https://logos.rocketmoney.com/blenderkit.png' },
          { __typename: 'Transaction', id: 'VHJhbnNhY3Rpb246Mg==', name: 'Coffee Shop', amount: 545, date: '2026-11-22', isRecurring: false },
        ],
      },
    },
  };
  // Must NOT show up as automatic recurring subscriptions
  assert.equal(RM.extractFromJsonPayloads([payload]).length, 0);

  // MUST show up in extracted transactions with cents converted to dollars
  const txs = RM.extractTransactionsFromJsonPayloads([payload]);
  assert.equal(txs.length, 2);
  const bk = txs.find((t) => t.name === 'BlenderKit');
  assert.equal(bk.date, '2026-11-20');
  assert.equal(bk.amount, 10);
  assert.equal(bk.iconUrl, 'https://logos.rocketmoney.com/blenderkit.png');
  assert.equal(txs.find((t) => t.name === 'Coffee Shop').amount, 5.45);
});

test('isTrial and endDate mark trial end day and stop recurring projections after endDate', () => {
  const trial = RM.normalizeSub({
    id: 'manual-bk',
    source: 'manual',
    name: 'BlenderKit',
    amount: 10,
    cadence: 'once',
    dayOfMonth: 20,
    anchorDate: '2026-11-20',
    isTrial: true,
    endDate: '2026-12-20',
  });
  const nov = RM.occurrencesForMonth([trial], 2026, 11);
  assert.equal(nov.byDay[20].length, 1);
  assert.equal(nov.byDay[20][0].isTrialEnd, false);

  const dec = RM.occurrencesForMonth([trial], 2026, 12);
  assert.equal(dec.byDay[20].length, 1);
  assert.equal(dec.byDay[20][0].isTrialEnd, true);

  const jan = RM.occurrencesForMonth([trial], 2027, 1);
  assert.equal(jan.byDay[20], undefined);
});

test('extractFromDomItems drops dateless scraps, strips logo suffix, and combineExtracted prefers JSON list', () => {
  const ref = new Date(2026, 11, 2);
  const domSubs = RM.extractFromDomItems([
    { name: 'Adobe logo', date: 'Dec 14', amount: '$76.81', iconUrl: 'https://logos.rocketmoney.com/adobe.png' },
    { name: 'Spotify logo', date: 'In 5 days', amount: '$7.65', iconUrl: 'https://logos.rocketmoney.com/spotify.png' },
    { name: 'Unknown bank logo', amount: '$76.81' }, // no date or day -> dropped!
  ], ref);
  assert.equal(domSubs.length, 2);
  assert.equal(domSubs.find((x) => x.name === 'Adobe').dayOfMonth, 14);
  assert.equal(domSubs.find((x) => x.name === 'Spotify').dayOfMonth, 7);

  // When JSON items exist, DOM bank logos don't get added as bogus subscriptions
  const jsonSubs = [
    RM.normalizeSub({ id: 'rm-1', source: 'rocketmoney', name: 'Adobe', amount: 76.81, dayOfMonth: 14, anchorDate: '2026-12-14' }),
  ];
  const combined = RM.combineExtracted(jsonSubs, domSubs);
  assert.equal(combined.length, 1);
  assert.equal(combined[0].iconUrl, 'https://logos.rocketmoney.com/adobe.png');
});
