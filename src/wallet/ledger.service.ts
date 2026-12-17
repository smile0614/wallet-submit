import { Injectable } from '@nestjs/common';
import { userError } from '../common/errors.js';
import { Decimal } from '../common/money.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WalletReadService } from './wallet-read.service.js';
import { Transaction, TransactionStatus } from './wallet.models.js';

interface Movement {
  fromAccountId: number | null;
  toAccountId: number | null;
  amount: Decimal;
  idempotencyKey: string | null;
}

interface LockedAccount {
  id: number;
  currency: string;
}

const TRANSACTION_SELECT = {
  id: true,
  accountFromId: true,
  accountToId: true,
  amount: true,
  status: true,
  parentId: true,
  createdAt: true,
} satisfies Prisma.TransactionSelect;

type TransactionRecord = Prisma.TransactionGetPayload<{
  select: typeof TRANSACTION_SELECT;
}>;

const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

@Injectable()
export class LedgerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reads: WalletReadService,
  ) {}

  deposit(
    accountId: number,
    amount: Decimal,
    idempotencyKey?: string | null,
  ): Promise<Transaction> {
    return this.move(
      {
        fromAccountId: null,
        toAccountId: accountId,
        amount,
        idempotencyKey: idempotencyKey ?? null,
      },
      async (tx) => {
        await this.findAccount(tx, accountId);
      },
    );
  }

  withdraw(
    accountId: number,
    amount: Decimal,
    idempotencyKey?: string | null,
  ): Promise<Transaction> {
    return this.move(
      {
        fromAccountId: accountId,
        toAccountId: null,
        amount,
        idempotencyKey: idempotencyKey ?? null,
      },
      async (tx) => {
        await this.lockAccount(tx, accountId);
        await this.ensureAvailable(tx, accountId, amount);
      },
    );
  }

  transfer(
    fromAccountId: number,
    toAccountId: number,
    amount: Decimal,
    idempotencyKey?: string | null,
  ): Promise<Transaction> {
    if (fromAccountId === toAccountId) {
      throw userError('SAME_ACCOUNT', 'Cannot transfer to the same account');
    }
    return this.move(
      {
        fromAccountId,
        toAccountId,
        amount,
        idempotencyKey: idempotencyKey ?? null,
      },
      async (tx) => {
        const to = await this.findAccount(tx, toAccountId);
        const from = await this.lockAccount(tx, fromAccountId);
        if (from.currency !== to.currency) {
          throw userError(
            'CURRENCY_MISMATCH',
            `Cannot transfer ${from.currency} to a ${to.currency} account`,
          );
        }
        await this.ensureAvailable(tx, fromAccountId, amount);
      },
    );
  }

  private async move(
    movement: Movement,
    check: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<Transaction> {
    validate(movement);

    const replayed = await this.replay(movement);
    if (replayed) return replayed;

    try {
      const created = await this.prisma.$transaction(
        async (tx) => {
          await check(tx);
          return tx.transaction.create({
            data: {
              accountFromId: movement.fromAccountId,
              accountToId: movement.toAccountId,
              amount: movement.amount,
              status: TransactionStatus.COMPLETED,
              idempotencyKey: movement.idempotencyKey,
            },
            select: TRANSACTION_SELECT,
          });
        },
        { maxWait: 5_000, timeout: 10_000 },
      );
      return toTransaction(created);
    } catch (error) {
      if (movement.idempotencyKey && isUniqueViolation(error)) {
        const winner = await this.replay(movement);
        if (winner) return winner;
      }
      throw error;
    }
  }

  private async replay(movement: Movement): Promise<Transaction | null> {
    if (!movement.idempotencyKey) return null;
    const existing = await this.prisma.transaction.findUnique({
      where: { idempotencyKey: movement.idempotencyKey },
      select: TRANSACTION_SELECT,
    });
    if (!existing) return null;
    const same =
      existing.accountFromId === movement.fromAccountId &&
      existing.accountToId === movement.toAccountId &&
      existing.amount.equals(movement.amount);
    if (!same) {
      throw userError(
        'IDEMPOTENCY_KEY_REUSED',
        'This idempotency key was already used for a different operation',
      );
    }
    return toTransaction(existing);
  }

  private async findAccount(
    tx: Prisma.TransactionClient,
    accountId: number,
  ): Promise<LockedAccount> {
    const account = await tx.account.findUnique({
      where: { id: accountId },
      select: { id: true, currency: true },
    });
    if (!account) throw accountNotFound(accountId);
    return account;
  }

  private async lockAccount(
    tx: Prisma.TransactionClient,
    accountId: number,
  ): Promise<LockedAccount> {
    const [account] = await tx.$queryRaw<LockedAccount[]>`
      SELECT id, currency FROM accounts WHERE id = ${accountId} FOR UPDATE`;
    if (!account) throw accountNotFound(accountId);
    return account;
  }

  private async ensureAvailable(
    tx: Prisma.TransactionClient,
    accountId: number,
    amount: Decimal,
  ): Promise<void> {
    const { available } = await this.reads.balanceOf(tx, accountId);
    if (available.lessThan(amount)) {
      throw userError(
        'INSUFFICIENT_FUNDS',
        `Account ${accountId} has ${available.toFixed(2)} available, ${amount.toFixed(2)} requested`,
      );
    }
  }
}

function validate(movement: Movement): void {
  if (!movement.amount.isPositive() || movement.amount.isZero()) {
    throw userError('BAD_USER_INPUT', 'Amount must be greater than 0');
  }
  const key = movement.idempotencyKey;
  if (
    key !== null &&
    (key.length === 0 || key.length > MAX_IDEMPOTENCY_KEY_LENGTH)
  ) {
    throw userError(
      'BAD_USER_INPUT',
      `idempotencyKey must be 1 to ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
    );
  }
}

function accountNotFound(accountId: number) {
  return userError('ACCOUNT_NOT_FOUND', `Account ${accountId} does not exist`);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

function toTransaction(record: TransactionRecord): Transaction {
  return {
    id: record.id,
    fromAccountId: record.accountFromId,
    toAccountId: record.accountToId,
    amount: record.amount,
    status: record.status,
    parentId: record.parentId,
    createdAt: record.createdAt,
  };
}
