import { ApolloServerPluginLandingPageLocalDefault } from '@apollo/server/plugin/landingPage/default';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { Logger, Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { GraphQLFormattedError } from 'graphql';
import { HealthController } from './health/health.controller.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { WalletLoaders, type GraphQLContext } from './wallet/wallet.loaders.js';
import { WalletReadService } from './wallet/wallet-read.service.js';
import { WalletModule } from './wallet/wallet.module.js';

const logger = new Logger('GraphQL');

function formatError(
  formatted: GraphQLFormattedError,
  error: unknown,
): GraphQLFormattedError {
  const code = formatted.extensions?.code;
  if (code !== 'INTERNAL_SERVER_ERROR') return formatted;
  logger.error(error);
  return {
    message: 'Internal server error',
    locations: formatted.locations,
    path: formatted.path,
    extensions: { code },
  };
}

@Module({
  imports: [
    PrismaModule,
    WalletModule,
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: ApolloDriver,
      imports: [WalletModule],
      inject: [WalletReadService],
      useFactory: (reads: WalletReadService) => ({
        autoSchemaFile: true,
        sortSchema: true,
        playground: false,
        plugins: [ApolloServerPluginLandingPageLocalDefault()],
        includeStacktraceInErrorResponses: false,
        formatError,
        context: (): GraphQLContext => ({ loaders: new WalletLoaders(reads) }),
      }),
    }),
  ],
  controllers: [HealthController],
})
export class AppModule {}
