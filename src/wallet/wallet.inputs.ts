import { Field, InputType, Int } from '@nestjs/graphql';
import { Decimal, MoneyScalar } from '../common/money.js';

@InputType()
export class DepositInput {
  @Field(() => Int)
  accountId!: number;

  @Field(() => MoneyScalar, { description: 'Positive, e.g. "100.00".' })
  amount!: Decimal;

  @Field({
    nullable: true,
    description:
      'Client-generated key; repeating a request with the same key returns the original transaction instead of moving money twice.',
  })
  idempotencyKey?: string;
}

@InputType()
export class WithdrawInput {
  @Field(() => Int)
  accountId!: number;

  @Field(() => MoneyScalar)
  amount!: Decimal;

  @Field({ nullable: true })
  idempotencyKey?: string;
}

@InputType()
export class TransferInput {
  @Field(() => Int)
  fromAccountId!: number;

  @Field(() => Int)
  toAccountId!: number;

  @Field(() => MoneyScalar)
  amount!: Decimal;

  @Field({ nullable: true })
  idempotencyKey?: string;
}
