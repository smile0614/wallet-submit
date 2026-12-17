import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

const urls = (process.env.API_URLS ?? 'http://localhost:3000/graphql')
  .split(',')
  .map((url) => url.trim());

interface GraphQLResponse<T> {
  data?: T;
  errors?: { message: string; extensions?: { code?: string } }[];
}

let next = 0;
async function gql<T>(
  query: string,
  variables: Record<string, unknown> = {},
): Promise<GraphQLResponse<T>> {
  const url = urls[next++ % urls.length];
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  return (await response.json()) as GraphQLResponse<T>;
}

const toCents = (money: string): number => Math.round(Number(money) * 100);

async function available(accountId: number): Promise<number> {
  const result = await gql<{
    user: { accounts: { id: number; available: string }[] } | null;
  }>(
    `query ($name: String!) { user(name: $name) { accounts { id available } } }`,
    { name: ownerOf[accountId] },
  );
  const account = result.data?.user?.accounts.find((a) => a.id === accountId);
  assert.ok(account, `account ${accountId} not found`);
  return toCents(account.available);
}

const ownerOf: Record<number, string> = {
  1001: 'Alice Jr',
  401: 'alice',
  802: 'Corner Store',
};

const DEPOSIT = `mutation ($input: DepositInput!) {
  deposit(input: $input) { id amount status fromAccountId toAccountId } }`;
const WITHDRAW = `mutation ($input: WithdrawInput!) {
  withdraw(input: $input) { id amount } }`;
const TRANSFER = `mutation ($input: TransferInput!) {
  transfer(input: $input) { id amount fromAccountId toAccountId } }`;

describe('user query', () => {
  it('returns exact balances for Alice', async () => {
    const result = await gql<{
      user: {
        name: string;
        accounts: { id: number; balance: string; available: string }[];
      };
    }>(`{ user(name: "Alice") { name accounts { id balance available } } }`);
    assert.equal(result.errors, undefined);
    const account101 = result.data?.user.accounts.find((a) => a.id === 101);
    assert.deepEqual(account101, {
      id: 101,
      balance: '5723.68',
      available: '5423.68',
    });
  });

  it('returns timestamps in UTC whatever the session time zone', async () => {
    const result = await gql<{
      user: {
        accounts: { transactions: { id: number; createdAt: string }[] }[];
      };
    }>(
      `{ user(name: "Charlie") { accounts { transactions { id createdAt } } } }`,
    );
    const all = result.data?.user.accounts.flatMap((a) => a.transactions) ?? [];
    assert.equal(
      all.find((t) => t.id === 63)?.createdAt,
      '2026-03-03T10:00:00.000Z',
    );
    assert.equal(
      all.find((t) => t.id === 58)?.createdAt,
      '2026-01-01T01:00:00.000Z',
    );
  });

  it('cuts months in the requested time zone', async () => {
    const query = (tz: string) =>
      gql<{ user: { monthlyStats: { month: string; currency: string }[] } }>(
        `{ user(name: "Charlie") { monthlyStats(timeZone: "${tz}") { month currency } } }`,
      );
    const utc = await query('UTC');
    const ny = await query('America/New_York');
    assert.equal(utc.data?.user.monthlyStats[0]?.month, '2026-01');
    assert.equal(ny.data?.user.monthlyStats[0]?.month, '2025-12');
  });

  it('matches names exactly', async () => {
    const result = await gql<{ user: { name: string } | null }>(
      `{ a: user(name: "alice") { name } b: user(name: "Alic") { name } }`,
    );
    assert.deepEqual(result.data, { a: { name: 'alice' }, b: null });
  });

  it('rejects an unknown time zone', async () => {
    const result = await gql(
      `{ user(name: "Alice") { monthlyStats(timeZone: "Mars/Olympus") { month } } }`,
    );
    assert.equal(result.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
  });
});

describe('mutations', () => {
  it('deposits and withdraws exact amounts', async () => {
    const before = await available(1001);
    const deposit = await gql<{ deposit: { amount: string; status: string } }>(
      DEPOSIT,
      { input: { accountId: 1001, amount: '0.10' } },
    );
    assert.deepEqual(deposit.data?.deposit.amount, '0.10');
    assert.equal(deposit.data?.deposit.status, 'COMPLETED');
    await gql(DEPOSIT, { input: { accountId: 1001, amount: '0.20' } });
    assert.equal(await available(1001), before + 30);

    await gql(WITHDRAW, { input: { accountId: 1001, amount: '0.30' } });
    assert.equal(await available(1001), before);
  });

  it('refuses to withdraw more than is available', async () => {
    const before = await available(1001);
    const result = await gql(WITHDRAW, {
      input: { accountId: 1001, amount: ((before + 1) / 100).toFixed(2) },
    });
    assert.equal(result.errors?.[0]?.extensions?.code, 'INSUFFICIENT_FUNDS');
    assert.equal(await available(1001), before);
  });

  it('validates input', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ accountId: 1001, amount: '0' }, 'BAD_USER_INPUT'],
      [{ accountId: 1001, amount: '-5' }, 'BAD_USER_INPUT'],
      [{ accountId: 1001, amount: '1.001' }, 'BAD_USER_INPUT'],
      [{ accountId: 999999, amount: '1' }, 'ACCOUNT_NOT_FOUND'],
    ];
    for (const [input, code] of cases) {
      const result = await gql(DEPOSIT, { input });
      assert.equal(
        result.errors?.[0]?.extensions?.code,
        code,
        JSON.stringify(input),
      );
    }
  });

  it('transfers between accounts of the same currency only', async () => {
    const [from, to] = [await available(1001), await available(401)];
    const ok = await gql<{
      transfer: { fromAccountId: number; toAccountId: number };
    }>(TRANSFER, {
      input: { fromAccountId: 1001, toAccountId: 401, amount: '1.50' },
    });
    assert.equal(ok.errors, undefined);
    assert.equal(await available(1001), from - 150);
    assert.equal(await available(401), to + 150);

    const fx = await gql(TRANSFER, {
      input: { fromAccountId: 1001, toAccountId: 802, amount: '1.00' },
    });
    assert.equal(fx.errors?.[0]?.extensions?.code, 'CURRENCY_MISMATCH');

    const self = await gql(TRANSFER, {
      input: { fromAccountId: 1001, toAccountId: 1001, amount: '1.00' },
    });
    assert.equal(self.errors?.[0]?.extensions?.code, 'SAME_ACCOUNT');
  });

  it('applies a repeated idempotency key once', async () => {
    const before = await available(1001);
    const input = {
      accountId: 1001,
      amount: '7.00',
      idempotencyKey: randomUUID(),
    };
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        gql<{ deposit: { id: number } }>(DEPOSIT, { input }),
      ),
    );
    const ids = new Set(results.map((r) => r.data?.deposit.id));
    assert.equal(ids.size, 1, JSON.stringify(results));
    assert.equal(await available(1001), before + 700);

    const reused = await gql(DEPOSIT, { input: { ...input, amount: '8.00' } });
    assert.equal(
      reused.errors?.[0]?.extensions?.code,
      'IDEMPOTENCY_KEY_REUSED',
    );
  });

  it('never overdraws under concurrent withdrawals and transfers', async () => {
    await gql(DEPOSIT, { input: { accountId: 1001, amount: '1000.00' } });
    const start = await available(1001);
    const step = 10_000;
    const fits = Math.floor(start / step);
    const attempts = fits + 10;

    const results = await Promise.all(
      Array.from({ length: attempts }, (_, i) =>
        i % 2 === 0
          ? gql(WITHDRAW, { input: { accountId: 1001, amount: '100.00' } })
          : gql(TRANSFER, {
              input: {
                fromAccountId: 1001,
                toAccountId: 401,
                amount: '100.00',
              },
            }),
      ),
    );
    const succeeded = results.filter((r) => !r.errors).length;
    const refused = results.filter(
      (r) => r.errors?.[0]?.extensions?.code === 'INSUFFICIENT_FUNDS',
    ).length;

    assert.equal(succeeded, fits);
    assert.equal(refused, attempts - fits);
    assert.equal(await available(1001), start - fits * step);
  });
});
