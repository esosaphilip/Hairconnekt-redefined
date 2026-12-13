import './env-guard'; // MUST be first (R10, R11)
import 'reflect-metadata';

// Mock load-esm so NestJS FileTypeValidator can inspect magic numbers in CommonJS Jest
jest.mock('load-esm', () => ({
  loadEsm: jest.fn().mockResolvedValue({
    fileTypeFromBuffer: async (buf: Buffer) => {
      if (buf && buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
        return { ext: 'png', mime: 'image/png' };
      }
      if (buf && buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        return { ext: 'jpg', mime: 'image/jpeg' };
      }
      if (buf && buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
        return { ext: 'webp', mime: 'image/webp' };
      }
      return undefined;
    },
  }),
}));
import { INestApplication, RequestMethod, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import helmet from 'helmet';
import * as express from 'express';
import * as cookieParser from 'cookie-parser';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { R2Service } from '../src/common/storage/r2.service';
import { GeocodingService } from '../src/common/geocoding/geocoding.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { GlobalExceptionFilter } from '../src/common/filters/global-exception.filter';
import { ErrorReporter } from '../src/common/error-reporting/error-reporter';
import {
  isAdminCsrfProtectedRequest,
  validateAdminCsrfRequest,
} from '../src/auth/admin-csrf';
import { FakeMailer, FakeR2Service, FakeGeocodingService, fakeMailer } from './fake-services';

export interface TestAppContext {
  app: INestApplication;
  module: TestingModule;
  dataSource: DataSource;
  fakeR2Service: FakeR2Service;
  fakeGeocodingService: FakeGeocodingService;
  fakeMailer: FakeMailer;
}

let cachedContext: TestAppContext | null = null;

/**
 * HAI-21: the app-wide throttler counts requests per client IP (and per route).
 * Every supertest request therefore gets its own `X-Forwarded-For` by default, so
 * unrelated tests never share one counter. `trust proxy` is 1, so `req.ip` follows
 * that header. A test that needs a fixed IP simply sets the header itself and the
 * default is left untouched.
 */
let testClientIpSeq = 0;
export function nextDefaultClientIp(): string {
  testClientIpSeq += 1;
  const n = testClientIpSeq;
  return `198.18.${Math.floor(n / 256) % 256}.${n % 256}`;
}

export async function isDatabaseAvailable(): Promise<boolean> {
  const isCI = process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true';
  const { Client } = require('pg');
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 1000,
  });
  try {
    await client.connect();
    await client.end();
    return true;
  } catch (err) {
    if (isCI) {
      throw new Error(
        `CRITICAL CI FAILURE: Database connection failed at ${process.env.DATABASE_URL}. Skipping tests is forbidden in CI environment. (${(err as any)?.message})`,
      );
    }
    return false;
  }
}

export async function createTestApp(): Promise<TestAppContext> {
  if (cachedContext) {
    return cachedContext;
  }

  // Fast test config: Set TypeORM retryAttempts to 1 and short connection timeout
  try {
    const imports = Reflect.getMetadata('imports', AppModule) || [];
    for (const imp of imports) {
      if (imp?.imports?.[0]?.module?.name === 'TypeOrmCoreModule') {
        const optProvider = imp.imports[0].providers?.find(
          (p: any) => p?.provide === 'TYPEORM_MODULE_OPTIONS',
        );
        if (optProvider?.useValue) {
          optProvider.useValue.retryAttempts = 1;
          optProvider.useValue.retryDelay = 500;
          if (optProvider.useValue.extra) {
            optProvider.useValue.extra.connectionTimeoutMillis = 1000;
          }
        }
      }
    }
  } catch (_) {}

  // Install fake mailer
  fakeMailer.install();

  const fakeR2Service = new FakeR2Service();
  const fakeGeocodingService = new FakeGeocodingService();

  const moduleBuilder = Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(R2Service)
    .useValue(fakeR2Service)
    .overrideProvider(GeocodingService)
    .useValue(fakeGeocodingService);

  const module = await moduleBuilder.compile();
  const app = module.createNestApplication();

  // Replicate main.ts configuration EXACTLY (copy, not a refactor, per Audit Q3)
  app.getHttpAdapter().getInstance().set('trust proxy', 1);

  // HAI-21: give every request its own IP unless the test sets `X-Forwarded-For` itself.
  app.use((req: express.Request, _res: express.Response, next: express.NextFunction) => {
    if (!req.headers['x-forwarded-for']) {
      req.headers['x-forwarded-for'] = nextDefaultClientIp();
    }
    next();
  });

  app.use(helmet());
  const cookieMiddleware = typeof cookieParser === 'function' ? cookieParser : (cookieParser as any).default;
  app.use(cookieMiddleware());

  app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!isAdminCsrfProtectedRequest(req as any)) {
      return next();
    }

    if (!validateAdminCsrfRequest(req as any)) {
      return res.status(403).json({
        message: 'CSRF validation failed.',
      });
    }

    return next();
  });

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  app.setGlobalPrefix('api/v1', {
    exclude: [{ path: 'app', method: RequestMethod.GET }],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const errorReporter = new ErrorReporter();
  app.useGlobalFilters(new GlobalExceptionFilter(errorReporter));

  // Stub expo push in notifications service to never attempt real HTTP calls
  try {
    const notifService = app.get(NotificationsService);
    if (notifService) {
      (notifService as any).getExpoClient = async () => ({
        chunkPushNotifications: (msgs: any[]) => [msgs],
        sendPushNotificationsAsync: async () => [{ status: 'ok' }],
      });
    }
  } catch (_) {
    // Ignore if not found
  }

  await app.init();

  // HAI-21: bind one stable listener for the whole suite.
  //
  // When supertest is handed a server that is not listening yet, its `Test`
  // binds and closes an ephemeral port for EVERY single request
  // (`node_modules/supertest/lib/test.js`: `serverAddress()` calls
  // `app.listen(0)`, `end()` runs `server.close()` then
  // `serverStates.delete(server)`). t27 issues >1000 requests per run, i.e.
  // >1000 bind/close cycles. On a machine with many other local listeners that
  // churn occasionally let a request be answered by a foreign local socket
  // instead of this app — the reply carried none of helmet's headers and no
  // `X-RateLimit-*` header, and its body was not produced by any code in this
  // repo or its dependency tree.
  //
  // Listening once here makes supertest reuse this address: `app.address()` is
  // already set, so it never calls `listen(0)` and never owns the server, and
  // therefore never closes it. `app.close()` still shuts it down.
  const httpServer = app.getHttpServer();
  if (!httpServer.address()) {
    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(0, () => {
        httpServer.removeListener('error', reject);
        resolve();
      });
    });
  }

  const dataSource = app.get(DataSource);

  // Run migrations to ensure schema is fully up to date
  if (dataSource && typeof dataSource.runMigrations === 'function') {
    try {
      await dataSource.runMigrations({ transaction: 'each' });
    } catch (err) {
      console.warn('Migration run warning in test bootstrap:', err);
    }
  }

  cachedContext = {
    app,
    module,
    dataSource,
    fakeR2Service,
    fakeGeocodingService,
    fakeMailer,
  };

  return cachedContext;
}

export async function closeTestApp(): Promise<void> {
  if (cachedContext) {
    try {
      if (cachedContext.dataSource && cachedContext.dataSource.isInitialized) {
        await cachedContext.dataSource.destroy();
      }
    } catch (_) {}
    try {
      await cachedContext.app.close();
    } catch (_) {}
    fakeMailer.restore();
    cachedContext = null;
  }
}

/**
 * Truncates all tables except reference data (service_categories, popular_styles) and migrations table.
 */
export async function truncateAllTables(dataSource: DataSource): Promise<void> {
  const queryRunner = dataSource.createQueryRunner();
  await queryRunner.connect();
  try {
    const tables: Array<{ tablename: string }> = await queryRunner.query(`
      SELECT tablename 
      FROM pg_tables 
      WHERE schemaname = 'public' 
        AND tablename NOT IN ('service_categories', 'popular_styles', 'migrations', 'spatial_ref_sys')
    `);

    if (tables.length > 0) {
      const tableNames = tables.map((t) => `"${t.tablename}"`).join(', ');
      await queryRunner.query(`TRUNCATE TABLE ${tableNames} RESTART IDENTITY CASCADE`);
    }
  } finally {
    await queryRunner.release();
  }
}
