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
  assert.equal(v2.version, 3);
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
    RM.normalizeSub({ id: 'rm-1', source: 'rocketmoney', name: 'Adobe', amount: 76.81, dayOfMonth: 14, anchorDate: '2026-12-14', occurrences: ['2026-12-14'] }),
  ];
  const combined = RM.combineExtracted(jsonSubs, [
    ...domSubs,
    // Even if DOM scraper misattributes another card's date (Dec 21) to Adobe, JSON dates must win!
    ...RM.extractFromDomItems([{ name: 'Adobe', date: 'Dec 21', amount: '$76.81' }], ref),
  ]);
  assert.equal(combined.length, 1);
  assert.equal(combined[0].iconUrl, 'https://logos.rocketmoney.com/adobe.png');
  assert.deepEqual(combined[0].occurrences, ['2026-12-14']);
});

test('Relay edges/node bills without nextDate, yearly cadence inference, stale occurrence cleanup, and diagnostics', () => {
  const payload = {
    url: 'https://app.rocketmoney.com/graphql',
    body: {
      data: {
        viewer: {
          subscriptions: {
            edges: [
              {
                // Active Relay Subscription with yearly lastDate->nextDate gap and no explicit cadence key
                node: {
                  __typename: 'Subscription',
                  id: 'U3Vic2NyaXB0aW9uOjE3OTAwNTg4OA==',
                  name: 'Apple - App Store Subscriptions',
                  amount: 999,
                  startDate: '2020-12-23',
                  lastDate: '2026-11-30',
                  nextDate: '2027-11-30',
                },
              },
              {
                // Active Relay Bill inside edges[].node with nextDate: null and only lastDate
                node: {
                  __typename: 'Bill',
                  id: 'QmlsbDoxMjM0NQ==',
                  name: 'Comcast (Xfinity)',
                  amount: 8980,
                  status: 'ACTIVE',
                  nextDate: null,
                  lastDate: '2026-07-09',
                },
              },
              {
                // Inactive Relay Subscription — must stay filtered out AND appear in sanitized diagnostics
                node: {
                  __typename: 'Subscription',
                  id: 'U3Vic2NyaXB0aW9uOjk5OQ==',
                  name: 'Old Canceled Bill',
                  amount: 1499,
                  status: 'INACTIVE',
                  lastDate: '2026-04-01',
                },
              },
            ],
          },
        },
      },
    },
  };

  const subs = RM.extractFromJsonPayloads([payload]);
  assert.equal(subs.length, 2);

  const apple = subs.find((s) => s.name.includes('Apple'));
  assert.equal(apple.cadence, 'yearly');
  assert.equal(apple.amount, 9.99);
  // Yearly Apple should appear in Nov 2026/2027, NOT Dec 2026!
  assert.equal(RM.occurrencesForMonth([apple], 2026, 12).count, 0);
  assert.equal(RM.occurrencesForMonth([apple], 2027, 11).byDay[30].length, 1);

  const comcast = subs.find((s) => s.name.includes('Comcast'));
  assert.equal(comcast.amount, 89.8);
  assert.equal(comcast.dayOfMonth, 9);
  assert.equal(comcast.cadence, 'monthly');

  // mergeSync should scrub previously polluted dates (e.g. 2026-12-21) inside the fresh span
  const pollutedStore = RM.normalizeStore({
    subscriptions: [
      {
        id: 'rm-U3Vic2NyaXB0aW9uOjE3OTAwNTg4OA==',
        source: 'rocketmoney',
        name: 'Apple - App Store Subscriptions',
        amount: 9.99,
        cadence: 'monthly',
        dayOfMonth: 30,
        anchorDate: '2027-11-30',
        occurrences: ['2020-12-23', '2026-11-30', '2026-12-21', '2027-11-30'],
      },
    ],
  });
  const cleaned = RM.mergeSync(pollutedStore, subs, '2026-12-05T00:00:00Z');
  const cleanedApple = cleaned.subscriptions.find((s) => s.name.includes('Apple'));
  assert.equal(cleanedApple.cadence, 'yearly');
  assert.deepEqual(cleanedApple.occurrences, ['2020-12-23', '2026-11-30', '2027-11-30']);

  // Sanitized diagnostics must report skipped inactive entity without leaking merchant names/amounts
  const diag = RM.inspectRecurringDiagnostics([payload]);
  assert.equal(diag.matchedCount, 2);
  assert.equal(diag.skippedCount, 1);
  assert.equal(diag.skipped[0].reason, 'inactive');
  assert.equal(diag.skipped[0].status, 'INACTIVE');
  assert.equal(JSON.stringify(diag).includes('Old Canceled Bill'), false);
});

test('payment card detection (Discover vs Debit), accountId resolution, manual override, and mergeSync preservation', () => {
  const payload = {
    url: 'https://app.rocketmoney.com/graphql',
    body: {
      data: {
        accounts: [
          { __typename: 'Account', id: 'QWNjb3VudDox', name: 'Discover it Cash Back', type: 'CREDIT' },
          { __typename: 'Account', id: 'QWNjb3VudDoy', name: 'Everyday Checking', type: 'DEPOSITORY', subtype: 'CHECKING' },
        ],
        subscriptions: [
          {
            __typename: 'Subscription',
            id: 'U3Vic2NyaXB0aW9uOjEwMQ==',
            name: 'Spotify',
            amount: 765,
            nextDate: '2026-12-05',
            accountId: 'QWNjb3VudDox',
          },
          {
            __typename: 'Subscription',
            id: 'U3Vic2NyaXB0aW9uOjEwMg==',
            name: 'Discord Nitro',
            amount: 1096,
            nextDate: '2026-12-10',
            account: { name: 'Chase Debit Checking', subtype: 'checking' },
          },
        ],
        transactions: [
          {
            __typename: 'Transaction',
            id: 'VHJhbnNhY3Rpb246NTA=',
            name: 'BlenderKit',
            amount: 1000,
            date: '2026-11-20',
            accountId: 'QWNjb3VudDox',
          },
        ],
      },
    },
  };

  const subs = RM.extractFromJsonPayloads([payload]);
  const spotify = RM.effectiveSub(subs.find((s) => s.name === 'Spotify'));
  const discord = RM.effectiveSub(subs.find((s) => s.name === 'Discord Nitro'));
  assert.equal(spotify.displayCard, 'discover');
  assert.equal(spotify.displayCardInfo.shortLabel, 'Discover');
  assert.equal(discord.displayCard, 'debit');
  assert.equal(discord.displayCardInfo.shortLabel, 'Debit');

  const txs = RM.extractTransactionsFromJsonPayloads([payload]);
  assert.equal(txs[0].paymentCard, 'discover');

  // Local card override ('debit' or 'none') survives Rocket Money re-sync
  const existing = RM.normalizeStore({
    subscriptions: [
      { ...subs.find((s) => s.name === 'Spotify'), customPaymentCard: 'debit' },
      { ...subs.find((s) => s.name === 'Discord Nitro'), customPaymentCard: 'none' },
    ],
  });
  const resynced = RM.mergeSync(existing, subs, '2026-12-05T00:00:00Z');
  const sp2 = RM.effectiveSub(resynced.subscriptions.find((s) => s.name === 'Spotify'));
  const dc2 = RM.effectiveSub(resynced.subscriptions.find((s) => s.name === 'Discord Nitro'));
  assert.equal(sp2.displayCard, 'debit');
  assert.equal(dc2.displayCard, '');

  // Automatic card inference across underscore enums, account masks ("ENDING IN 5238"), DOM bank logos, and transaction cross-enrichment
  assert.equal(RM.inferPaymentCard('Wells Fargo', 'CHECKING_ACCOUNT'), 'debit');
  assert.equal(RM.inferPaymentCard('Main', 'BANK_ACCOUNT'), 'debit');
  assert.equal(RM.inferPaymentCard('Discover Bank', 'CREDIT_CARD'), 'discover');

  const multiPayload = {
    url: 'https://app.rocketmoney.com/graphql',
    body: {
      data: {
        accounts: [
          { __typename: 'Account', id: 'QWNjb3VudDoz', name: 'PNC Virtual Wallet', type: 'BANK_ACCOUNT', mask: '5238', logoUrl: 'https://d123.cloudfront.net/pnc.png' },
          { __typename: 'Account', id: 'QWNjb3VudDo0', name: 'Discover it', type: 'CREDIT_CARD', mask: '9012', logoUrl: 'https://d123.cloudfront.net/discover.png' },
        ],
        subscriptions: [
          // Subscription whose name only has "ENDING IN 5238" -> matched via Account.mask!
          { __typename: 'Subscription', id: 'U3Vic2NyaXB0aW9uOjIwMQ==', name: 'INTERNET THINGS APPLE PAY ENDING IN 5238', amount: 999, nextDate: '2026-12-16' },
          // Subscription with NO account field -> matched via DOM bank badge logoUrl!
          { __typename: 'Subscription', id: 'U3Vic2NyaXB0aW9uOjIwMg==', name: 'Adobe', amount: 7681, nextDate: '2026-12-21' },
          // Subscription with NO account field and NO DOM badge -> matched via Transaction!
          { __typename: 'Subscription', id: 'U3Vic2NyaXB0aW9uOjIwMw==', name: 'Patreon', amount: 329, nextDate: '2026-12-01' },
        ],
        transactions: [
          { __typename: 'Transaction', id: 'VHJhbnNhY3Rpb246OTk=', name: 'Patreon', amount: 329, date: '2026-12-01', accountId: 'QWNjb3VudDo0' },
        ],
      },
    },
  };
  const jSubs = RM.extractFromJsonPayloads([multiPayload]);
  const dSubs = RM.extractFromDomItems([
    { name: 'Adobe', date: 'Dec 21', amount: '$76.81', accountIconUrl: 'https://d123.cloudfront.net/discover.png?size=64' },
  ], new Date(2026, 11, 4), [multiPayload]);
  const txs2 = RM.extractTransactionsFromJsonPayloads([multiPayload]);
  const enriched = RM.enrichSubsFromTransactions(RM.combineExtracted(jSubs, dSubs), txs2);
  assert.equal(enriched.find((s) => s.name.includes('5238')).paymentCard, 'debit');
  assert.equal(enriched.find((s) => s.name === 'Adobe').paymentCard, 'discover');
  assert.equal(enriched.find((s) => s.name === 'Patreon').paymentCard, 'discover');
});

test('Rocket Money numeric frequency=12 is monthly (not biweekly) and v2->v3 store migration heals biweekly monthly subs', () => {
  const payload = {
    url: 'https://client-api.rocketmoney.com/graphql',
    body: {
      data: {
        subscriptions: [
          {
            __typename: 'Subscription',
            id: 'U3Vic2NyaXB0aW9uOjEyMDE5NzUwNzA=',
            name: 'Adobe',
            amount: 7681,
            frequency: 12,
            lastDate: '2026-11-21',
            nextDate: '2026-12-21',
            liabilityAccount: { name: 'Discover it', type: 'CREDIT' },
          },
          {
            __typename: 'Subscription',
            id: 'U3Vic2NyaXB0aW9uOjE3OTAwNTg4OA==',
            name: 'Apple',
            amount: 999,
            frequency: 1,
            lastDate: '2026-11-30',
            nextDate: '2027-11-30',
          },
        ],
      },
    },
  };
  const subs = RM.extractFromJsonPayloads([payload]);
  const adobe = subs.find((s) => s.name === 'Adobe');
  const apple = subs.find((s) => s.name === 'Apple');
  assert.equal(adobe.cadence, 'monthly');
  assert.equal(adobe.paymentCard, 'discover');
  assert.equal(apple.cadence, 'yearly');
  // Adobe must appear ONCE in Jan 2027 (not twice as biweekly!)
  const jan = RM.occurrencesForMonth([adobe], 2027, 1);
  assert.equal(jan.count, 1);
  assert.equal(jan.byDay[21].length, 1);

  // Self-healing v2 -> v3 store migration fixes previously-corrupted biweekly monthly subs
  const badV2 = {
    version: 2,
    subscriptions: [
      {
        id: 'rm-U3Vic2NyaXB0aW9uOjEwMjYwNDgzMDE=',
        source: 'rocketmoney',
        name: 'Patreon',
        amount: 3.29,
        cadence: 'biweekly',
        dayOfMonth: 1,
        anchorDate: '2027-01-01',
        occurrences: ['2026-01-01', '2026-12-01', '2027-01-01'],
      },
    ],
  };
  const fixedV3 = RM.normalizeStore(badV2);
  assert.equal(fixedV3.version, 3);
  assert.equal(fixedV3.subscriptions[0].cadence, 'monthly');
  assert.equal(RM.occurrencesForMonth(fixedV3.subscriptions, 2026, 11).count, 1);
});

test('parseRocketMoneyCsv imports official Rocket Money CSV with quoted fields, custom names, and Discover/Debit card detection', () => {
  const csv = '\uFEFFDate,Original Date,Account Type,Account Name,Account Number,Institution Name,Name,Custom Name,Amount,Description,Category,Note\r\n'
    + '2026-11-20,2026-11-20,Credit Card,Discover it Card,1234,Discover,"BlenderKit, Inc.",BlenderKit,10.00,BLENDERKIT SUBSCRIPTION,Software & Tech,\r\n'
    + '2026-11-23,2026-11-23,Checking,Everyday Checking,5238,My Bank,Twitch,,6.57,TWITCH INTERACTIVE,Entertainment,\r\n'
    + '2026-11-21,2026-11-21,Credit Card,Discover it Card,1234,Discover,Adobe,,"$76.81",ADOBE SYSTEMS,Software & Tech,\r\n';

  const parsed = RM.parseRocketMoneyCsv(csv);
  assert.equal(parsed.rowCount, 3);
  assert.equal(parsed.transactions.length, 3);

  const bk = parsed.transactions.find((t) => t.name === 'BlenderKit');
  assert.equal(bk.date, '2026-11-20');
  assert.equal(bk.amount, 10);
  assert.equal(bk.paymentCard, 'discover');
  assert.equal(bk.category, 'Software & Tech');

  const tw = parsed.transactions.find((t) => t.name === 'Twitch');
  assert.equal(tw.amount, 6.57);
  assert.equal(tw.paymentCard, 'debit');

  const ad = parsed.transactions.find((t) => t.name === 'Adobe');
  assert.equal(ad.amount, 76.81);
  assert.equal(ad.paymentCard, 'discover');

  // Free Discover.com CSV export (no Account column -> auto-detects Discover from filename!)
  const discoverCsv = 'Trans. Date,Post Date,Description,Amount,Category\n11/20/2026,11/21/2026,BLENDERKIT,10.00,Merchandise\n';
  const dParsed = RM.parseRocketMoneyCsv(discoverCsv, { fileName: 'Discover-RecentActivity-20261204.csv' });
  assert.equal(dParsed.transactions.length, 1);
  assert.equal(dParsed.transactions[0].date, '2026-11-20');
  assert.equal(dParsed.transactions[0].paymentCard, 'discover');
});
