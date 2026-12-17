import { Module } from '@nestjs/common';
import { AccountResolver } from './account.resolver.js';
import { LedgerResolver } from './ledger.resolver.js';
import { LedgerService } from './ledger.service.js';
import { UserResolver } from './user.resolver.js';
import { WalletReadService } from './wallet-read.service.js';

@Module({
  providers: [
    WalletReadService,
    LedgerService,
    UserResolver,
    AccountResolver,
    LedgerResolver,
  ],
  exports: [WalletReadService],
})
export class WalletModule {}
