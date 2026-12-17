import {
  Args,
  Context,
  Int,
  Parent,
  ResolveField,
  Resolver,
} from '@nestjs/graphql';
import { userError } from '../common/errors.js';
import type { GraphQLContext } from './wallet.loaders.js';
import { Account, AccountTransaction } from './wallet.models.js';

const MAX_PAGE_SIZE = 500;

@Resolver(() => Account)
export class AccountResolver {
  @ResolveField(() => [AccountTransaction], {
    description: 'Newest first.',
  })
  transactions(
    @Parent() account: Account,
    @Context() context: GraphQLContext,
    @Args('limit', { type: () => Int, defaultValue: 100 }) limit: number,
    @Args('offset', { type: () => Int, defaultValue: 0 }) offset: number,
  ): Promise<AccountTransaction[]> {
    if (limit < 1 || limit > MAX_PAGE_SIZE || offset < 0) {
      throw userError(
        'BAD_USER_INPUT',
        `limit must be 1..${MAX_PAGE_SIZE} and offset must be >= 0`,
      );
    }
    return context.loaders.transactions(limit, offset).load(account.id);
  }
}
