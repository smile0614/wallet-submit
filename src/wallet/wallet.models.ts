import {
  Field,
  GraphQLISODateTime,
  Int,
  ObjectType,
  registerEnumType,
} from '@nestjs/graphql';
import { Decimal, MoneyScalar } from '../common/money.js';
import { TransactionStatus } from '../generated/prisma/enums.js';

export { TransactionStatus };

export enum Direction {
  IN = 'IN',
  OUT = 'OUT',
}

registerEnumType(TransactionStatus, {
  name: 'TransactionStatus',
  valuesMap: {
    HELD: { description: 'Funds reserved; resolved by a child transaction.' },
    COMPLETED: { description: 'Money has moved.' },
    FAILED: { description: 'Nothing has moved.' },
  },
});
registerEnumType(Direction, { name: 'Direction' });

@ObjectType()
export class User {
  @Field(() => Int)
  id!: number;

  @Field()
  name!: string;
}

@ObjectType()
export class Account {
  @Field(() => Int)
  id!: number;

  @Field({ description: 'ISO 4217 currency code.' })
  currency!: string;

  @Field(() => MoneyScalar, {
    description: 'Sum of COMPLETED incoming minus COMPLETED outgoing.',
  })
  balance!: Decimal;

  @Field(() => MoneyScalar, {
    description: 'Balance minus outgoing holds that are not yet resolved.',
  })
  available!: Decimal;
}

@ObjectType({ description: 'A transaction as seen from one account.' })
export class AccountTransaction {
  @Field(() => Int)
  id!: number;

  @Field(() => MoneyScalar, {
    description: 'Signed: positive for money in, negative for money out.',
  })
  amount!: Decimal;

  @Field(() => Direction)
  direction!: Direction;

  @Field(() => TransactionStatus)
  status!: TransactionStatus;

  @Field(() => Int, {
    nullable: true,
    description: 'The other account; null for money from/to outside.',
  })
  counterpartyAccountId!: number | null;

  @Field(() => Int, { nullable: true })
  parentId!: number | null;

  @Field(() => GraphQLISODateTime)
  createdAt!: Date;
}

@ObjectType()
export class Transaction {
  @Field(() => Int)
  id!: number;

  @Field(() => Int, { nullable: true })
  fromAccountId!: number | null;

  @Field(() => Int, { nullable: true })
  toAccountId!: number | null;

  @Field(() => MoneyScalar)
  amount!: Decimal;

  @Field(() => TransactionStatus)
  status!: TransactionStatus;

  @Field(() => Int, { nullable: true })
  parentId!: number | null;

  @Field(() => GraphQLISODateTime)
  createdAt!: Date;
}

@ObjectType({
  description:
    "Income and expense of one calendar month in one currency. Transfers between the user's own accounts are excluded; refunds and reversals are netted against the income or expense they reverse.",
})
export class MonthlyStat {
  @Field({ description: 'YYYY-MM in the requested time zone.' })
  month!: string;

  @Field()
  currency!: string;

  @Field(() => MoneyScalar)
  income!: Decimal;

  @Field(() => MoneyScalar)
  expense!: Decimal;

  @Field(() => Int, { description: 'Number of transactions counted.' })
  count!: number;
}
