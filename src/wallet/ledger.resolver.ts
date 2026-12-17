import { Args, Mutation, Resolver } from '@nestjs/graphql';
import { LedgerService } from './ledger.service.js';
import { DepositInput, TransferInput, WithdrawInput } from './wallet.inputs.js';
import { Transaction } from './wallet.models.js';

@Resolver(() => Transaction)
export class LedgerResolver {
  constructor(private readonly ledger: LedgerService) {}

  @Mutation(() => Transaction, { description: 'Money in from outside.' })
  deposit(@Args('input') input: DepositInput): Promise<Transaction> {
    return this.ledger.deposit(
      input.accountId,
      input.amount,
      input.idempotencyKey,
    );
  }

  @Mutation(() => Transaction, {
    description: 'Money out; fails with INSUFFICIENT_FUNDS above available.',
  })
  withdraw(@Args('input') input: WithdrawInput): Promise<Transaction> {
    return this.ledger.withdraw(
      input.accountId,
      input.amount,
      input.idempotencyKey,
    );
  }

  @Mutation(() => Transaction, {
    description: 'Between two accounts of the same currency.',
  })
  transfer(@Args('input') input: TransferInput): Promise<Transaction> {
    return this.ledger.transfer(
      input.fromAccountId,
      input.toAccountId,
      input.amount,
      input.idempotencyKey,
    );
  }
}
