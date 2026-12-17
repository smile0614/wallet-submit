import { GraphQLError } from 'graphql';

export type WalletErrorCode =
  | 'BAD_USER_INPUT'
  | 'ACCOUNT_NOT_FOUND'
  | 'INSUFFICIENT_FUNDS'
  | 'CURRENCY_MISMATCH'
  | 'SAME_ACCOUNT'
  | 'IDEMPOTENCY_KEY_REUSED';

export function userError(
  code: WalletErrorCode,
  message: string,
): GraphQLError {
  return new GraphQLError(message, { extensions: { code } });
}
