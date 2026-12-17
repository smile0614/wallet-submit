import { GraphQLScalarType, Kind } from 'graphql';
import { Prisma } from '../generated/prisma/client.js';
import { userError } from './errors.js';

export type Decimal = Prisma.Decimal;
export const Decimal = Prisma.Decimal;

const MONEY_PATTERN = /^-?\d{1,16}(\.\d{1,2})?$/;

export function parseMoney(value: unknown): Decimal {
  const text =
    typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  if (typeof text !== 'string' || !MONEY_PATTERN.test(text)) {
    throw userError(
      'BAD_USER_INPUT',
      'Money must be a decimal string with at most 2 fractional digits, e.g. "10.50"',
    );
  }
  return new Decimal(text);
}

function serializeMoney(value: unknown): string {
  if (Decimal.isDecimal(value)) return value.toFixed(2);
  if (typeof value === 'string' || typeof value === 'number') {
    return new Decimal(value).toFixed(2);
  }
  throw new TypeError(`Cannot serialize ${typeof value} as Money`);
}

export const MoneyScalar = new GraphQLScalarType<Decimal, string>({
  name: 'Money',
  description:
    'Exact decimal amount with 2 fractional digits, serialized as a string, e.g. "2500.10".',
  serialize: serializeMoney,
  parseValue: parseMoney,
  parseLiteral(ast) {
    if (
      ast.kind === Kind.STRING ||
      ast.kind === Kind.FLOAT ||
      ast.kind === Kind.INT
    ) {
      return parseMoney(ast.value);
    }
    throw userError('BAD_USER_INPUT', 'Money must be a string or a number');
  },
});
