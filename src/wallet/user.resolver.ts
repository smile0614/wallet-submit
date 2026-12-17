import { Args, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import { userError } from '../common/errors.js';
import { WalletReadService } from './wallet-read.service.js';
import { Account, MonthlyStat, User } from './wallet.models.js';

@Resolver(() => User)
export class UserResolver {
  constructor(private readonly reads: WalletReadService) {}

  @Query(() => User, {
    nullable: true,
    description: 'A user by exact, case-sensitive name; null if none.',
  })
  user(@Args('name') name: string): Promise<User | null> {
    return this.reads.findUserByName(name);
  }

  @ResolveField(() => [Account])
  accounts(@Parent() user: User): Promise<Account[]> {
    return this.reads.accountsOf(user.id);
  }

  @ResolveField(() => [MonthlyStat])
  monthlyStats(
    @Parent() user: User,
    @Args('timeZone', {
      defaultValue: 'UTC',
      description: 'IANA time zone that months are cut in.',
    })
    timeZone: string,
  ): Promise<MonthlyStat[]> {
    if (!isTimeZone(timeZone)) {
      throw userError('BAD_USER_INPUT', `Unknown time zone "${timeZone}"`);
    }
    return this.reads.monthlyStatsOf(user.id, timeZone);
  }
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
