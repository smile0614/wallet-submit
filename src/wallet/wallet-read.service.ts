import { Injectable } from '@nestjs/common';
import { Decimal } from '../common/money.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  Account,
  AccountTransaction,
  Direction,
  MonthlyStat,
  TransactionStatus,
  User,
} from './wallet.models.js';

export type Db = PrismaService | Prisma.TransactionClient;

export interface AccountBalance {
  id: number;
  balance: Decimal;
  available: Decimal;
}

interface AccountRow {
  id: number;
  currency: string;
  balance: Decimal;
  available: Decimal;
}

interface AccountTransactionRow {
  account_id: number;
  id: number;
  account_from: number | null;
  account_to: number | null;
  amount: Decimal;
  status: TransactionStatus;
  parent_id: number | null;
  created_at: Date;
}

interface MonthlyStatRow {
  month: string;
  currency: string;
  income: Decimal;
  expense: Decimal;
  count: number;
}

const BALANCE_COLUMNS = Prisma.sql`
  COALESCE((SELECT SUM(t.amount) FROM transactions t
            WHERE t.account_to = a.id AND t.status = 'COMPLETED'), 0)
  - COALESCE((SELECT SUM(t.amount) FROM transactions t
              WHERE t.account_from = a.id AND t.status = 'COMPLETED'), 0)
  AS balance,
  COALESCE((SELECT SUM(h.amount) FROM transactions h
            WHERE h.account_from = a.id AND h.status = 'HELD'
              AND NOT EXISTS (SELECT 1 FROM transactions c WHERE c.parent_id = h.id)), 0)
  AS held`;

@Injectable()
export class WalletReadService {
  constructor(private readonly prisma: PrismaService) {}

  async findUserByName(name: string): Promise<User | null> {
    return this.prisma.user.findUnique({
      where: { name },
      select: { id: true, name: true },
    });
  }

  async accountsOf(userId: number): Promise<Account[]> {
    const rows = await this.prisma.$queryRaw<
      (AccountRow & { held: Decimal })[]
    >`
      SELECT a.id, a.currency, ${BALANCE_COLUMNS}
      FROM accounts a
      WHERE a.user_id = ${userId}
      ORDER BY a.id`;
    return rows.map((r) => ({
      id: r.id,
      currency: r.currency,
      balance: r.balance,
      available: r.balance.minus(r.held),
    }));
  }

  async balanceOf(db: Db, accountId: number): Promise<AccountBalance> {
    const [row] = await db.$queryRaw<
      { id: number; balance: Decimal; held: Decimal }[]
    >`SELECT a.id, ${BALANCE_COLUMNS} FROM accounts a WHERE a.id = ${accountId}`;
    if (!row) throw new Error(`Account ${accountId} does not exist`);
    return {
      id: row.id,
      balance: row.balance,
      available: row.balance.minus(row.held),
    };
  }

  async transactionsOf(
    accountIds: readonly number[],
    limit: number,
    offset: number,
  ): Promise<Map<number, AccountTransaction[]>> {
    const rows = await this.prisma.$queryRaw<AccountTransactionRow[]>`
      SELECT x.account_id, t.id, t.account_from, t.account_to, t.amount,
             t.status, t.parent_id, t.created_at
      FROM unnest(${[...accountIds]}::int[]) AS x(account_id)
      CROSS JOIN LATERAL (
        SELECT * FROM transactions t
        WHERE t.account_from = x.account_id OR t.account_to = x.account_id
        ORDER BY t.created_at DESC, t.id DESC
        LIMIT ${limit} OFFSET ${offset}
      ) t
      ORDER BY x.account_id, t.created_at DESC, t.id DESC`;

    const result = new Map<number, AccountTransaction[]>(
      accountIds.map((id) => [id, []]),
    );
    for (const r of rows) {
      const incoming = r.account_to === r.account_id;
      result.get(r.account_id)?.push({
        id: r.id,
        amount: incoming ? r.amount : r.amount.negated(),
        direction: incoming ? Direction.IN : Direction.OUT,
        status: r.status,
        counterpartyAccountId: incoming ? r.account_from : r.account_to,
        parentId: r.parent_id,
        createdAt: r.created_at,
      });
    }
    return result;
  }

  async monthlyStatsOf(
    userId: number,
    timeZone: string,
  ): Promise<MonthlyStat[]> {
    const rows = await this.prisma.$queryRaw<MonthlyStatRow[]>`
      WITH RECURSIVE
      own AS (SELECT id FROM accounts WHERE user_id = ${userId}),
      moves AS (
        SELECT t.id, t.parent_id, t.amount, t.created_at,
               CASE WHEN t.account_to IN (SELECT id FROM own) THEN 1 ELSE -1 END AS dir,
               CASE WHEN t.account_to IN (SELECT id FROM own) THEN ta.currency ELSE fa.currency END AS currency
        FROM transactions t
        LEFT JOIN accounts fa ON fa.id = t.account_from
        LEFT JOIN accounts ta ON ta.id = t.account_to
        WHERE t.status = 'COMPLETED'
          AND (fa.user_id = ${userId} OR ta.user_id = ${userId})
          AND NOT (COALESCE(fa.user_id = ${userId}, FALSE) AND COALESCE(ta.user_id = ${userId}, FALSE))
      ),
      chain AS (
        SELECT m.id AS move_id, m.id AS node_id, m.parent_id AS next_id, 0 AS depth
        FROM moves m
        UNION ALL
        SELECT c.move_id, p.id, p.parent_id, c.depth + 1
        FROM chain c JOIN transactions p ON p.id = c.next_id
        WHERE c.depth < 64
      ),
      roots AS (
        SELECT DISTINCT ON (move_id) move_id, node_id AS root_id
        FROM chain ORDER BY move_id, depth DESC
      ),
      classified AS (
        SELECT m.amount, m.created_at, m.currency, m.dir,
               CASE
                 WHEN r.account_to IN (SELECT id FROM own)
                  AND (r.account_from IS NULL OR r.account_from NOT IN (SELECT id FROM own)) THEN 1
                 WHEN r.account_from IN (SELECT id FROM own)
                  AND (r.account_to IS NULL OR r.account_to NOT IN (SELECT id FROM own)) THEN -1
                 ELSE m.dir
               END AS category
        FROM moves m
        JOIN roots ro ON ro.move_id = m.id
        JOIN transactions r ON r.id = ro.root_id
      )
      SELECT to_char(created_at AT TIME ZONE ${timeZone}, 'YYYY-MM') AS month,
             currency,
             COALESCE(SUM(CASE WHEN category = 1 THEN dir * amount END), 0)::numeric(18, 2) AS income,
             COALESCE(SUM(CASE WHEN category = -1 THEN -dir * amount END), 0)::numeric(18, 2) AS expense,
             COUNT(*)::int AS count
      FROM classified
      GROUP BY 1, 2
      ORDER BY 1, 2`;
    return rows;
  }
}
