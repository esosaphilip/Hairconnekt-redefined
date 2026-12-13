import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule, minutes } from '@nestjs/throttler';
import { FixedWindowThrottlerStorage } from './common/throttle/fixed-window-throttler.storage';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from './auth/auth.module';
import { IpThrottlerGuard } from './auth/guards/ip-throttler.guard';
import { InvitationsModule } from './invitations/invitations.module';
import { BookingsModule } from './bookings/bookings.module';
import { ReviewsModule } from './reviews/reviews.module';
import { UsersModule } from './users/users.module';
import { FavouritesModule } from './favourites/favourites.module';
import { ProvidersModule } from './providers/providers.module';
import { ChatModule } from './chat/chat.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PortfolioModule } from './portfolio/portfolio.module';
import { ServicesModule } from './services/services.module';
import { AvailabilityModule } from './availability/availability.module';
import { StorageModule } from './common/storage/storage.module';
import { AdminModule } from './admin/admin.module';
import { PopularStylesModule } from './popular-styles/popular-styles.module';
import { HealthModule } from './health/health.module';
import { AppRedirectModule } from './app-redirect/app-redirect.module';
import { getDatabaseSslConfig } from './common/database/database-ssl';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    // BUG-107 / HAI-22: three named throttlers instead of one anonymous
    // (`default`) bucket, so route-level `@Throttle({ ip | user | admin })`
    // never collides with the global IP safety net.
    //   - ip:    300 requests / minute per IP (global safety net, every route)
    //   - user:   60 requests / minute per user (authenticated routes)
    //   - admin:   5 requests / 15 minutes per admin identifier (admin login)
    // The storage is ours: the library's in-memory storage leaks keys and, after
    // any block ends, stops expiring every other key (see the storage file).
    ThrottlerModule.forRoot({
      throttlers: [
        { name: 'ip', ttl: minutes(1), limit: 300 },
        { name: 'user', ttl: minutes(1), limit: 60 },
        { name: 'admin', ttl: minutes(15), limit: 5 },
      ],
      storage: new FixedWindowThrottlerStorage(),
    }),
    TypeOrmModule.forRoot({
      type: 'postgres',
      url: process.env.DATABASE_URL,
      ssl: getDatabaseSslConfig(),
      autoLoadEntities: true,
      synchronize: false, // Disable auto-sync in production
      migrations: [`${__dirname}/migrations/*{.ts,.js}`],
      logging:
        (process.env.NODE_ENV ?? 'development') === 'development'
          ? 'all'
          : ['error', 'warn'],
      retryAttempts: 5,
      retryDelay: 3000,
      extra: {
        max: 8,
        connectionTimeoutMillis: 3000,
        idleTimeoutMillis: 10000,
      },
    }),
    AuthModule,
    InvitationsModule,
    BookingsModule,
    ReviewsModule,
    UsersModule,
    FavouritesModule,
    ProvidersModule,
    ChatModule,
    NotificationsModule,
    PortfolioModule,
    ServicesModule,
    AvailabilityModule,
    StorageModule,
    AdminModule,
    PopularStylesModule,
    HealthModule,
    AppRedirectModule,
  ],
  // BUG-107: the global guard is IP-keyed and answers in German on 429.
  providers: [{ provide: APP_GUARD, useClass: IpThrottlerGuard }],
})
export class AppModule {}
