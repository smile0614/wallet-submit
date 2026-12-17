import DataLoader from 'dataloader';
import { WalletReadService } from './wallet-read.service.js';
import { AccountTransaction } from './wallet.models.js';

export class WalletLoaders {
  private readonly transactionPages = new Map<
    string,
    DataLoader<number, AccountTransaction[]>
  >();

  constructor(private readonly reads: WalletReadService) {}

  transactions(
    limit: number,
    offset: number,
  ): DataLoader<number, AccountTransaction[]> {
    const key = `${limit}:${offset}`;
    let loader = this.transactionPages.get(key);
    if (!loader) {
      loader = new DataLoader(async (accountIds) => {
        const pages = await this.reads.transactionsOf(
          accountIds,
          limit,
          offset,
        );
        return accountIds.map((id) => pages.get(id) ?? []);
      });
      this.transactionPages.set(key, loader);
    }
    return loader;
  }
}

export interface GraphQLContext {
  loaders: WalletLoaders;
}
