import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { RequestMethod, ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import * as express from 'express';
import * as cookieParser from 'cookie-parser';
import { DataSource } from 'typeorm';
import { AppModule } from './app.module';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { ErrorReporter } from './common/error-reporting/error-reporter';
import {
  isAdminCsrfProtectedRequest,
  validateAdminCsrfRequest,
} from './auth/admin-csrf';
import { getSalonTeamMode, describeSalonTeamMode } from './common/utils/salon-team-mode.util';

async function bootstrap() {
  const isProduction = (process.env.NODE_ENV ?? 'development') === 'production';

  const setEnvAlias = (target: string, sources: string[]) => {
    const existing = process.env[target];
    if (existing !== undefined && existing.trim() !== '') return;
    for (const src of sources) {
      const value = process.env[src];
      if (value !== undefined && value.trim() !== '') {
        process.env[target] = value;
        return;
      }
    }
  };

  setEnvAlias('JWT_ACCESS_SECRET', ['JWT_SECRET']);
  setEnvAlias('JWT_ACCESS_EXPIRES', ['JWT_EXPIRES_IN']);
  setEnvAlias('JWT_REFRESH_SECRET', ['REFRESH_JWT_SECRET']);
  setEnvAlias('JWT_REFRESH_EXPIRES', ['REFRESH_JWT_EXPIRES_IN']);

  setEnvAlias('R2_BUCKET_NAME', ['R2_BUCKET']);
  setEnvAlias('R2_PRIVATE_BUCKET_NAME', ['R2_PRIVATE_BUCKET']);
  setEnvAlias('R2_PUBLIC_URL', ['R2_PUBLIC_BASE_URL']);
  setEnvAlias('SMTP_FROM', ['EMAIL_FROM', 'SENDGRID_FROM_EMAIL']);
  setEnvAlias('EMAIL_FROM', ['SMTP_FROM', 'SENDGRID_FROM_EMAIL']);
  setEnvAlias('SMTP_FROM_NAME', ['EMAIL_FROM_NAME']);
  if (
    (process.env.R2_ENDPOINT === undefined || process.env.R2_ENDPOINT.trim() === '') &&
    process.env.R2_ACCOUNT_ID !== undefined &&
    process.env.R2_ACCOUNT_ID.trim() !== ''
  ) {
    process.env.R2_ENDPOINT = `https://${process.env.R2_ACCOUNT_ID.trim()}.r2.cloudflarestorage.com`;
  }

  const requireEnv = (name: string) => {
    const value = process.env[name];
    if (value === undefined || value.trim() === '') {
      throw new Error(`Missing required env var: ${name}`);
    }
    return value;
  };

  if (isProduction) {
    requireEnv('DATABASE_URL');
    requireEnv('JWT_ACCESS_SECRET');
    requireEnv('JWT_REFRESH_SECRET');
    requireEnv('CORS_ORIGIN');
    requireEnv('R2_PUBLIC_URL');
    requireEnv('R2_ACCESS_KEY_ID');
    requireEnv('R2_SECRET_ACCESS_KEY');
    requireEnv('R2_BUCKET_NAME');
    requireEnv('R2_PRIVATE_BUCKET_NAME');
    requireEnv('R2_ENDPOINT');
    requireEnv('BREVO_API_KEY');
    requireEnv('SMTP_FROM');
    requireEnv('SMTP_FROM_NAME');
  }

  if (isProduction && process.env.OTP_DEV_MODE === 'true') {
    throw new Error('OTP_DEV_MODE must be disabled in production');
  }

  // Salon & Barbershop team feature switch (spec 1.0.7 §0.1). Optional, never required.
  // Never log the provider ids themselves.
  const salonTeamMode = getSalonTeamMode();
  if (salonTeamMode.unknown) {
    console.warn('[bootstrap] WARNING: unknown SALON_TEAM_MODE value; treating as "off".');
  }
  console.log(`[bootstrap] SALON_TEAM_MODE=${describeSalonTeamMode()}`);

  const app = await NestFactory.create(AppModule);
  app.getHttpAdapter().getInstance().set('trust proxy', 1);

  app.use(helmet());
  app.use(cookieParser());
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

  app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
    const existingRequestId = req.header('x-request-id');
    const requestId =
      existingRequestId && existingRequestId.trim() !== ''
        ? existingRequestId
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    (req as any).requestId = requestId;
    res.setHeader('x-request-id', requestId);

    if (isProduction) {
      const startMs = Date.now();
      res.on('finish', () => {
        const ms = Date.now() - startMs;
        const status = res.statusCode;
        const path = (req.originalUrl ?? req.url ?? '').toString();
        if (path.startsWith('/api/v1/health')) return;

        const entry = {
          requestId,
          method: req.method,
          path,
          status,
          ms,
          ip: (req.headers['x-forwarded-for'] as string | undefined) ?? req.ip,
          ua: req.headers['user-agent'],
        };
        console.log(JSON.stringify(entry));
      });
    }

    next();
  });

  const rawCorsOrigin = process.env.CORS_ORIGIN?.trim();
  const defaultCorsOrigins = [
    'https://hairconnekt.de',
    'https://www.hairconnekt.de',
    'https://admin.hairconnekt.de',
  ];

  const configuredOrigins = rawCorsOrigin
    ? rawCorsOrigin
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
    : [];

  if (isProduction && configuredOrigins.includes('*')) {
    throw new Error('CORS_ORIGIN must not include "*" in production');
  }

  const allowedOrigins = new Set(
    isProduction ? configuredOrigins : [...configuredOrigins, ...defaultCorsOrigins],
  );

  if (!isProduction && allowedOrigins.size === 0) {
    app.enableCors({ origin: true, credentials: true });
  } else {
    app.enableCors({
      origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
        if (!origin) return callback(null, true);
        return callback(null, allowedOrigins.has(origin));
      },
      credentials: true,
    });
  }

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const errorReporter = new ErrorReporter();
  process.on('unhandledRejection', (reason) => {
    void errorReporter.report({
      status: 500,
      method: 'process',
      path: 'unhandledRejection',
      message: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error ? reason.stack : String(reason),
    });
  });
  process.on('uncaughtException', (err) => {
    void errorReporter.report({
      status: 500,
      method: 'process',
      path: 'uncaughtException',
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : String(err),
    });
  });

  app.useGlobalFilters(new GlobalExceptionFilter(errorReporter));

  const dataSource = app.get(DataSource);
  if (dataSource && typeof dataSource.runMigrations === 'function') {
    try {
      const migrations = await dataSource.runMigrations({ transaction: 'each' });
      if (migrations && migrations.length > 0) {
        console.log(`[bootstrap] Applied ${migrations.length} migration(s): ${migrations.map((m: { name?: string }) => m?.name ?? String(m)).join(', ')}`);
      } else {
        console.log('[bootstrap] No pending migrations. Schema up-to-date.');
      }
    } catch (migrationError: unknown) {
      console.error('[bootstrap] Migration runner failed. Refusing to start to avoid schema-drift data corruption.', migrationError instanceof Error ? migrationError.stack : String(migrationError));
      process.exit(1);
    }
  }

  await app.listen(process.env.PORT ?? 3000);
  console.log(`Backend running on port ${process.env.PORT ?? 3000}`);
}

bootstrap();
