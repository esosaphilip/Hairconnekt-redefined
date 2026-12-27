import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  NotFoundException,
  BadRequestException,
  GoneException,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { Repository, IsNull } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';
import * as disposableEmailDomains from 'disposable-email-domains';
import { sendEmail } from '../common/email/mailer';
import { User } from '../entities/user.entity';
import { Provider } from '../entities/provider.entity';
import { RefreshToken } from './entities/refresh-token.entity';
import { PasswordResetRequest } from './entities/password-reset-request.entity';
import { AuthResponseDto } from './dto/auth-response.dto';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { GoogleAuthDto } from './dto/google-auth.dto';
import { JwtPayload } from './strategies/jwt.strategy';

/**
 * BUG-109 (HAI-57) / HAI-61: a 6-digit code allows at most this many attempts.
 * Each attempt is reserved atomically before the code is compared, so a correct
 * guess on the last reserved attempt still works but a 6th attempt is locked.
 */
const MAX_CODE_ATTEMPTS = 5;

/**
 * BUG-109 (HAI-57): wrong and locked codes keep one generic message so a guesser
 * cannot tell what went wrong. Once a code is locked, we additionally tell the
 * user to request a new one.
 */
const TOO_MANY_ATTEMPTS_MESSAGE =
  'Zu viele Versuche. Bitte fordere einen neuen Code an.';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  private intEnv(name: string, fallback: number, min?: number, max?: number): number {
    const raw = process.env[name];
    const parsed = raw !== undefined ? parseInt(raw, 10) : NaN;
    let value = Number.isFinite(parsed) ? parsed : fallback;
    if (typeof min === 'number') value = Math.max(min, value);
    if (typeof max === 'number') value = Math.min(max, value);
    return value;
  }

  private hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,

    @InjectRepository(Provider)
    private readonly providerRepo: Repository<Provider>,

    @InjectRepository(RefreshToken)
    private readonly refreshTokenRepo: Repository<RefreshToken>,

    @InjectRepository(PasswordResetRequest)
    private readonly passwordResetRepo: Repository<PasswordResetRequest>,

    private readonly jwtService: JwtService,
  ) {}

  // ─── REGISTER ──────────────────────────────────────────────────────────────
  async register(dto: RegisterDto): Promise<{
    message: string;
    needsEmailVerification: boolean;
    emailDeliveryFailed: boolean;
    onboardingToken: string;
    accessToken?: string;
    refreshToken?: string;
    devVerificationCode?: string;
    user: { id: string; email: string; firstName: string; role: string };
  }> {
    const isProd = (process.env.NODE_ENV ?? 'development') === 'production';
    if (isProd && dto.role === 'admin') {
      throw new BadRequestException('Ungültige Rolle.');
    }

    const email = dto.email.toLowerCase();
    const emailDomain = email.split('@')[1]?.trim()?.toLowerCase();
    if (!emailDomain) {
      throw new BadRequestException('Bitte verwende eine echte E-Mail-Adresse.');
    }
    const rawDisposable: any =
      (disposableEmailDomains as any)?.default ?? (disposableEmailDomains as any);
    const list: string[] | null = Array.isArray(rawDisposable)
      ? rawDisposable
      : Array.isArray(rawDisposable?.domains)
        ? rawDisposable.domains
        : null;
    if (list && list.includes(emailDomain)) {
      throw new BadRequestException('Bitte verwende eine echte E-Mail-Adresse.');
    }

    const existing = await this.userRepo
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .where('u.email = :email', { email })
      .getOne();

    if (existing) {
      if (existing.isEmailVerified === false) {
        throw new ConflictException({
          message: 'Diese E-Mail-Adresse ist bereits registriert.',
          errorCode: 'EMAIL_NOT_VERIFIED',
          email,
          role: dto.role,
        });
      }

      // Recovery path for verified providers who have not completed provider profile creation
      if (dto.role === 'provider' && existing.role === 'provider') {
        const providerProfile = await this.providerRepo.findOne({
          where: { userId: existing.id },
        });
        if (!providerProfile) {
          if (!existing.passwordHash) {
            throw new UnauthorizedException(
              'Dieses Konto wurde mit Google erstellt. Bitte melde dich mit Google an.',
            );
          }
          const isMatch = await bcrypt.compare(dto.password, existing.passwordHash);
          if (!isMatch) {
            throw new UnauthorizedException('E-Mail oder Passwort falsch.');
          }

          if (dto.firstName || dto.lastName || dto.phone) {
            await this.userRepo.update(existing.id, {
              firstName: dto.firstName ?? existing.firstName,
              lastName: dto.lastName ?? existing.lastName,
              phone: dto.phone ?? existing.phone,
            });
            existing.firstName = dto.firstName ?? existing.firstName;
            existing.lastName = dto.lastName ?? existing.lastName;
            if (dto.phone) existing.phone = dto.phone;
          }

          const onboardingPayload: any = {
            sub: existing.id,
            email: existing.email,
            role: existing.role,
            scope: 'onboarding',
          };
          const onboardingToken = this.jwtService.sign(onboardingPayload, {
            secret: process.env.JWT_ACCESS_SECRET,
            expiresIn: '15m',
          });

          const authResponse = await this.generateAuthResponse(existing);

          return {
            message: 'Registrierung wird fortgesetzt.',
            needsEmailVerification: false,
            emailDeliveryFailed: false,
            onboardingToken,
            accessToken: authResponse.accessToken,
            refreshToken: authResponse.refreshToken,
            user: {
              id: existing.id,
              email: existing.email,
              firstName: existing.firstName,
              role: existing.role,
            },
          };
        }
      }

      throw new ConflictException('Diese E-Mail-Adresse ist bereits registriert.');
    }

    const rounds = this.intEnv('BCRYPT_ROUNDS', 12, 10, 14);
    const passwordHash = await bcrypt.hash(dto.password, rounds);

    const user = this.userRepo.create({
      firstName: dto.firstName,
      lastName: dto.lastName,
      email,
      phone: dto.phone,
      passwordHash,
      role: dto.role,
      acceptedTerms: true,
      acceptedTermsAt: new Date(),
    });

    const verificationCode = Math.floor(100000 + Math.random() * 900000).toString();
    const hashedCode = await bcrypt.hash(verificationCode, 10);
    user.emailVerificationCode = hashedCode;
    user.emailVerificationExpires = new Date(Date.now() + 30 * 60 * 1000);

    await this.userRepo.save(user);

    let emailDeliveryFailed = false;
    try {
      await this.sendVerificationEmail(user.email, user.firstName, verificationCode);
      // BUG-114 (HAI-60): only a delivered email may start the resend cooldown.
      user.emailVerificationSentAt = new Date();
      await this.userRepo.update(
        { id: user.id },
        { emailVerificationSentAt: user.emailVerificationSentAt },
      );
    } catch (err) {
      this.logger.error(
        'Verification email send failed',
        err instanceof Error ? err.message : undefined,
      );
      emailDeliveryFailed = true;
    }

    const onboardingPayload: any = {
      sub: user.id,
      email: user.email,
      role: user.role,
      scope: 'onboarding',
    };
    const onboardingToken = this.jwtService.sign(onboardingPayload, {
      secret: process.env.JWT_ACCESS_SECRET,
      expiresIn: '15m',
    });

    const isDev =
      (process.env.NODE_ENV ?? 'development') !== 'production' &&
      process.env.OTP_DEV_MODE === 'true';

    return {
      message: isDev
        ? `Registrierung erfolgreich. Bitte bestätige deine E-Mail-Adresse. (DEV Code: ${verificationCode})`
        : 'Registrierung erfolgreich. Bitte bestätige deine E-Mail-Adresse.',
      needsEmailVerification: true,
      emailDeliveryFailed,
      onboardingToken,
      ...(isDev ? { devVerificationCode: verificationCode } : {}),
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        role: user.role,
      },
    };
  }

  // ─── LOGIN ─────────────────────────────────────────────────────────────────
  async login(dto: LoginDto): Promise<AuthResponseDto> {
    // Identify by email or phone
    const user = await this.userRepo
      .createQueryBuilder('u')
      .addSelect('u.passwordHash') // select:false — must be explicit
      .where('u.email = :identifier OR u.phone = :identifier', {
        identifier: dto.identifier.toLowerCase(),
      })
      .andWhere('u.isActive = true')
      .getOne();

    if (!user) throw new UnauthorizedException('E-Mail oder Passwort falsch.');

    // Guard against Google-only accounts (must come before bcrypt.compare since
    // accounts with no passwordHash would otherwise throw on bcrypt)
    if (!user.passwordHash) {
      throw new UnauthorizedException(
        'Dieses Konto wurde mit Google erstellt. Bitte melde dich mit Google an.',
      );
    }

    const isMatch = await bcrypt.compare(dto.password, user.passwordHash);
    if (!isMatch) throw new UnauthorizedException('E-Mail oder Passwort falsch.');

    if (!user.isEmailVerified) {
      throw new UnauthorizedException({
        message: 'Bitte bestätige zuerst deine E-Mail-Adresse.',
        errorCode: 'EMAIL_NOT_VERIFIED',
        email: user.email,
        role: user.role,
      });
    }

    return this.generateAuthResponse(user);
  }

  // ─── ADMIN LOGIN ───────────────────────────────────────────────────────────
  async adminLogin(dto: LoginDto): Promise<AuthResponseDto> {
    const user = await this.userRepo
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .where('u.email = :identifier', {
        identifier: dto.identifier.toLowerCase(),
      })
      .andWhere('u.isActive = true')
      .getOne();

    if (!user || user.role !== 'admin') {
      throw new UnauthorizedException('Kein Admin-Zugang.');
    }

    if (!user.isEmailVerified) {
      throw new UnauthorizedException('Kein Admin-Zugang.');
    }

    if (!user.passwordHash) {
      throw new UnauthorizedException('Kein Admin-Zugang.');
    }

    const isMatch = await bcrypt.compare(dto.password, user.passwordHash);
    if (!isMatch) {
      throw new UnauthorizedException('Kein Admin-Zugang.');
    }

    return this.generateAuthResponse(user);
  }

  // ─── GOOGLE AUTH ───────────────────────────────────────────────────────────
  async googleAuth(dto: GoogleAuthDto): Promise<AuthResponseDto> {
    // Phase 1: Basic Google auth via ID token — verify with Google OAuth2 client
    // In production, verify the idToken against Google's servers
    // For now, decode the payload (full verification added when integrating expo-auth-session)
    throw new BadRequestException('Google-Auth in Konfiguration. Bitte E-Mail verwenden.');
    // Full implementation: const payload = await verifyGoogleToken(dto.idToken);
    // Then find-or-create user from payload.email + payload.sub
  }

  // ─── REFRESH TOKEN ─────────────────────────────────────────────────────────
  async refresh(dto: RefreshTokenDto): Promise<AuthResponseDto> {
    // Verify the refresh JWT signature
    let payload: JwtPayload;
    try {
      payload = this.jwtService.verify<JwtPayload>(dto.refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET,
      });
    } catch {
      throw new UnauthorizedException('Refresh-Token ungültig oder abgelaufen.');
    }

    const tokenHash = this.hashRefreshToken(dto.refreshToken);

    // Check token exists in DB and is not revoked
    const stored = await this.refreshTokenRepo.findOne({
      where: [
        { token: tokenHash, userId: payload.sub, isRevoked: false },
        { token: dto.refreshToken, userId: payload.sub, isRevoked: false },
      ],
    });
    if (!stored || stored.expiresAt < new Date()) {
      throw new UnauthorizedException('Refresh-Token ungültig oder abgelaufen.');
    }

    // Rotate — revoke old, issue new
    stored.isRevoked = true;
    await this.refreshTokenRepo.save(stored);

    const user = await this.userRepo.findOne({ where: { id: payload.sub } });
    if (!user) throw new UnauthorizedException();

    if (!user.isEmailVerified) {
      throw new UnauthorizedException(
        'Bitte bestätige zuerst deine E-Mail-Adresse.',
      );
    }

    return this.generateAuthResponse(user);
  }

  // ─── LOGOUT ────────────────────────────────────────────────────────────────
  async logout(userId: string, refreshToken?: string): Promise<void> {
    if (refreshToken) {
      const tokenHash = this.hashRefreshToken(refreshToken);
      await this.refreshTokenRepo.update(
        [
          { userId, token: tokenHash },
          { userId, token: refreshToken },
        ],
        { isRevoked: true },
      );
    } else {
      // Revoke ALL refresh tokens for this user (logout all devices)
      await this.refreshTokenRepo.update({ userId }, { isRevoked: true });
    }
  }

  // ─── FORGOT PASSWORD ───────────────────────────────────────────────────────
  async forgotPassword(dto: ForgotPasswordDto): Promise<{ message: string }> {
    const email = dto.email.toLowerCase();
    const user = await this.userRepo.findOne({ where: { email } });

    const message =
      'Falls ein Konto mit dieser E-Mail existiert, wurde ein Code gesendet.';

    if (!user) return { message };

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(
      Date.now() +
        this.intEnv('OTP_EXPIRES_MINUTES', 10, 5, 30) * 60 * 1000,
    );

    const rounds = this.intEnv('BCRYPT_ROUNDS', 12, 10, 14);
    const otpHash = await bcrypt.hash(otp, rounds);

    const reset = this.passwordResetRepo.create({
      userId: user.id,
      otpHash,
      resetTokenHash: null,
      expiresAt,
      otpVerifiedAt: null,
      usedAt: null,
    });
    await this.passwordResetRepo.save(reset);

    await this.sendOtpEmail(user.email, otp).catch((error: unknown) => {
      this.logger.warn(
        `Password reset OTP email failed for ${user.email}: ${
          error instanceof Error ? error.message : 'Unknown error'
        }`,
      );
    });

    const isDev =
      (process.env.NODE_ENV ?? 'development') !== 'production' &&
      process.env.OTP_DEV_MODE === 'true';
    if (isDev) {
      return { message: `${message} (DEV Code: ${otp})` };
    }

    return { message };
  }

  // ─── VERIFY OTP ────────────────────────────────────────────────────────────
  async verifyOtp(dto: VerifyOtpDto): Promise<{ resetToken: string }> {
    const email = dto.email.toLowerCase();
    const user = await this.userRepo.findOne({ where: { email } });
    if (!user) {
      throw new BadRequestException('Ungültiger Code. Bitte versuche es erneut.');
    }

    const req = await this.passwordResetRepo.findOne({
      where: { userId: user.id, usedAt: IsNull() },
      order: { createdAt: 'DESC' },
    });

    if (!req) {
      throw new BadRequestException('Ungültiger Code. Bitte versuche es erneut.');
    }

    if (req.expiresAt < new Date()) {
      throw new GoneException('Code abgelaufen. Bitte fordere einen neuen an.');
    }

    // BUG-109 (HAI-57/HAI-61): reserve the attempt BEFORE comparing, and only while
    // below the limit. A single atomic statement means a burst of parallel guesses
    // cannot all read the old count, pass the check, and then run bcrypt.compare —
    // the code is locked as soon as the 5 slots are taken.
    // TypeORM's Postgres driver returns `[rows, rowCount]` for UPDATE statements,
    // so the returned rows are the first element of the tuple.
    const [reservedRows]: [Array<{ failedAttempts: number }>, number] =
      await this.passwordResetRepo.query(
        `UPDATE "password_reset_requests" SET "failedAttempts" = "failedAttempts" + 1 WHERE "id" = $1 AND "failedAttempts" < $2 RETURNING "failedAttempts"`,
        [req.id, MAX_CODE_ATTEMPTS],
      );
    if (!reservedRows || reservedRows.length === 0) {
      throw new BadRequestException(TOO_MANY_ATTEMPTS_MESSAGE);
    }
    const attempts = Number(reservedRows[0].failedAttempts);

    const ok = await bcrypt.compare(dto.otp, req.otpHash);
    if (!ok) {
      if (attempts >= MAX_CODE_ATTEMPTS) {
        throw new BadRequestException(TOO_MANY_ATTEMPTS_MESSAGE);
      }
      throw new BadRequestException('Ungültiger Code. Bitte versuche es erneut.');
    }

    const resetToken = randomBytes(32).toString('hex');
    const resetTokenHash = createHash('sha256')
      .update(resetToken)
      .digest('hex');

    // Write only the fields this path sets — never rewrite the reserved counter.
    await this.passwordResetRepo.update(req.id, {
      resetTokenHash,
      otpVerifiedAt: new Date(),
    });

    return { resetToken };
  }

  // ─── RESET PASSWORD ────────────────────────────────────────────────────────
  async resetPassword(dto: ResetPasswordDto): Promise<{ message: string }> {
    const tokenHash = createHash('sha256')
      .update(dto.resetToken)
      .digest('hex');

    const req = await this.passwordResetRepo.findOne({
      where: { resetTokenHash: tokenHash, usedAt: IsNull() },
      order: { createdAt: 'DESC' },
    });

    if (!req || req.expiresAt < new Date() || !req.otpVerifiedAt) {
      throw new BadRequestException(
        'Code-Verifizierung fehlgeschlagen. Bitte starte den Vorgang neu.',
      );
    }

    const user = await this.userRepo
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .where('u.id = :id', { id: req.userId })
      .getOne();

    if (!user) throw new NotFoundException('Konto nicht gefunden.');

    const rounds = parseInt(process.env.BCRYPT_ROUNDS ?? '12');
    user.passwordHash = await bcrypt.hash(dto.password, rounds);
    await this.userRepo.save(user);

    await this.refreshTokenRepo.update({ userId: user.id }, { isRevoked: true });

    req.usedAt = new Date();
    await this.passwordResetRepo.save(req);

    return { message: 'Passwort wurde erfolgreich geändert.' };
  }

  async verifyEmail(
    emailRaw: string,
    code: string,
  ): Promise<AuthResponseDto & { success: true; alreadyVerified?: boolean }> {
    const email = String(emailRaw ?? '').toLowerCase();

    const user = await this.userRepo
      .createQueryBuilder('u')
      .addSelect(['u.emailVerificationCode', 'u.emailVerificationExpires'])
      .where('u.email = :email', { email })
      .andWhere('u.isActive = true')
      .andWhere('u.deletedAt IS NULL')
      .getOne();

    if (!user) {
      throw new BadRequestException('Ungültiger Code.');
    }

    if (!user.emailVerificationCode || !user.emailVerificationExpires) {
      const auth = await this.generateAuthResponse(user);
      return { ...auth, success: true, alreadyVerified: true };
    }

    if (user.emailVerificationExpires < new Date()) {
      throw new GoneException('Code abgelaufen. Bitte fordere einen neuen an.');
    }

    // BUG-109 (HAI-57/HAI-61): reserve the attempt BEFORE comparing, and only while
    // below the limit, so a burst of parallel guesses cannot all pass the check and
    // then be compared. The success path below is a targeted update, so the reserved
    // counter is never written back with a stale value.
    // TypeORM's Postgres driver returns `[rows, rowCount]` for UPDATE statements,
    // so the returned rows are the first element of the tuple.
    const [reservedRows]: [Array<{ emailVerificationFailedAttempts: number }>, number] =
      await this.userRepo.query(
        `UPDATE "users" SET "emailVerificationFailedAttempts" = "emailVerificationFailedAttempts" + 1 WHERE "id" = $1 AND "emailVerificationFailedAttempts" < $2 RETURNING "emailVerificationFailedAttempts"`,
        [user.id, MAX_CODE_ATTEMPTS],
      );
    if (!reservedRows || reservedRows.length === 0) {
      throw new BadRequestException(TOO_MANY_ATTEMPTS_MESSAGE);
    }
    const attempts = Number(reservedRows[0].emailVerificationFailedAttempts);

    const ok = await bcrypt.compare(code, user.emailVerificationCode);
    if (!ok) {
      if (attempts >= MAX_CODE_ATTEMPTS) {
        throw new BadRequestException(TOO_MANY_ATTEMPTS_MESSAGE);
      }
      throw new BadRequestException('Ungültiger Code.');
    }

    await this.userRepo.update(
      { id: user.id },
      {
        isEmailVerified: true,
        emailVerificationCode: null,
        emailVerificationExpires: null,
      },
    );

    const updated = await this.userRepo.findOne({ where: { id: user.id } });
    const auth = await this.generateAuthResponse(updated!);
    return { ...auth, success: true };
  }

  async resendEmailVerification(
    emailRaw: string,
  ): Promise<{ success: boolean; alreadyVerified?: boolean; devVerificationCode?: string }> {
    const email = String(emailRaw ?? '').toLowerCase();
    const user = await this.userRepo
      .createQueryBuilder('u')
      .addSelect(['u.emailVerificationSentAt'])
      .where('u.email = :email', { email })
      .andWhere('u.isActive = true')
      .andWhere('u.deletedAt IS NULL')
      .getOne();

    if (!user) {
      return { success: true };
    }

    if (user.isEmailVerified) {
      return { success: true, alreadyVerified: true };
    }

    // BUG-114 (HAI-60): the cooldown only counts an email that was actually
    // delivered. `emailVerificationSentAt` is null for a failed send or a row
    // created before the migration → no cooldown.
    if (user.emailVerificationSentAt) {
      const elapsedMs = Date.now() - user.emailVerificationSentAt.getTime();
      const cooldownMs = 2 * 60 * 1000;
      if (elapsedMs < cooldownMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 1000));
        throw new HttpException(
          {
            message: `Bitte warte ${retryAfterSeconds} Sekunden vor dem erneuten Senden.`,
            errorCode: 'RESEND_COOLDOWN',
            retryAfterSeconds,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    const verificationCode = Math.floor(100000 + Math.random() * 900000).toString();
    const hashedCode = await bcrypt.hash(verificationCode, 10);

    await this.userRepo.update(
      { id: user.id },
      {
        emailVerificationCode: hashedCode,
        emailVerificationExpires: new Date(Date.now() + 30 * 60 * 1000),
        // BUG-109 (HAI-57): a freshly issued code starts with a clean attempt count.
        emailVerificationFailedAttempts: 0,
      },
    );

    try {
      await this.sendVerificationEmail(user.email, user.firstName, verificationCode);
    } catch (err) {
      this.logger.error(
        'Email verification resend failed',
        err instanceof Error ? err.message : undefined,
      );
      // BUG-114 (HAI-60): a failed send is NOT a success — do not start the
      // cooldown, and tell the app so it can offer another try at once.
      throw new HttpException(
        {
          message:
            'Die Bestätigungs-E-Mail konnte nicht gesendet werden. Bitte versuche es später erneut.',
          errorCode: 'EMAIL_DELIVERY_FAILED',
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    // Only mark it sent once the provider accepted the email.
    await this.userRepo.update({ id: user.id }, { emailVerificationSentAt: new Date() });

    const isDev =
      (process.env.NODE_ENV ?? 'development') !== 'production' &&
      process.env.OTP_DEV_MODE === 'true';

    return {
      success: true,
      ...(isDev ? { devVerificationCode: verificationCode } : {}),
    };
  }

  // ─── PRIVATE HELPERS ───────────────────────────────────────────────────────
  private async sendVerificationEmail(to: string, firstName: string, code: string): Promise<void> {
    await sendEmail({
      to,
      subject: 'HairConnekt – E-Mail bestätigen',
      html: `
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#f7f7f7;padding:24px 12px;">
          <tr>
            <td align="center">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="520" style="max-width:520px;background:#ffffff;border-radius:16px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;">
                <tr>
                  <td style="padding:22px 24px 8px 24px;">
                    <div style="font-size:14px;letter-spacing:0.08em;text-transform:uppercase;color:#777777;">
                      HairConnekt
                    </div>
                    <div style="font-size:22px;line-height:1.25;color:#111111;margin-top:8px;font-weight:700;">
                      E-Mail bestätigen
                    </div>
                  </td>
                </tr>
                <tr>
                  <td style="padding:0 24px 22px 24px;color:#222222;font-size:15px;line-height:1.5;">
                    <div style="margin-top:6px;">Hallo ${firstName},</div>
                    <div style="margin-top:10px;">Bitte bestätige deine E-Mail-Adresse mit diesem Code:</div>
                    <div style="margin-top:16px;padding:14px 16px;border-radius:12px;background:#f3f4f6;text-align:center;">
                      <div style="font-size:36px;letter-spacing:0.22em;font-weight:800;color:#111111;">
                        ${code}
                      </div>
                    </div>
                    <div style="margin-top:14px;color:#444444;">
                      Der Code ist <strong>30 Minuten</strong> gültig.
                    </div>
                    <div style="margin-top:22px;color:#555555;font-size:13px;line-height:1.5;">
                      Falls du dich nicht bei HairConnekt registriert hast, ignoriere diese E-Mail.
                    </div>
                  </td>
                </tr>
                <tr>
                  <td style="padding:14px 24px 22px 24px;border-top:1px solid #eeeeee;color:#666666;font-size:12px;line-height:1.5;">
                    <div>Liebe Grüße</div>
                    <div style="font-weight:700;color:#444444;">Dein HairConnekt Team</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      `,
      text:
        `Hallo ${firstName},\n\n` +
        `Bitte bestätige deine E-Mail-Adresse mit diesem Code:\n\n` +
        `${code}\n\n` +
        `Der Code ist 30 Minuten gültig.\n\n` +
        `Falls du dich nicht bei HairConnekt registriert hast, ignoriere diese E-Mail.\n\n` +
        `Liebe Grüße\nDein HairConnekt Team`,
    });
  }

  private async sendOtpEmail(to: string, otp: string): Promise<void> {
    const subject = 'Dein HairConnekt Sicherheitscode';

    const text = [
      'Hallo,',
      '',
      'hier ist dein Sicherheitscode für HairConnekt:',
      '',
      `${otp}`,
      '',
      'Gültig für 10 Minuten.',
      '',
      'Wenn du diese Anfrage nicht gestellt hast, kannst du diese E-Mail ignorieren.',
      '',
      'Liebe Grüße',
      'Dein HairConnekt Team',
    ].join('\n');

    await sendEmail({
      to,
      subject,
      text,
      html: `<!doctype html>
<html lang="de">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${subject}</title>
  </head>
  <body style="margin:0;padding:0;background:#f7f7f7;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">
      Dein Code ist ${otp} (10 Minuten gültig).
    </div>
    <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:#f7f7f7;padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" cellpadding="0" cellspacing="0" width="520" style="max-width:520px;background:#ffffff;border-radius:16px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;">
            <tr>
              <td style="padding:22px 24px 8px 24px;">
                <div style="font-size:14px;letter-spacing:0.08em;text-transform:uppercase;color:#777777;">
                  HairConnekt
                </div>
                <div style="font-size:22px;line-height:1.25;color:#111111;margin-top:8px;font-weight:700;">
                  Sicherheitscode
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:0 24px 18px 24px;color:#222222;font-size:15px;line-height:1.5;">
                <div style="margin-top:6px;">Hallo,</div>
                <div style="margin-top:10px;">hier ist dein Sicherheitscode für HairConnekt:</div>
                <div style="margin-top:16px;padding:14px 16px;border-radius:12px;background:#f3f4f6;text-align:center;">
                  <div style="font-size:28px;letter-spacing:0.22em;font-weight:800;color:#111111;">
                    ${otp}
                  </div>
                </div>
                <div style="margin-top:14px;color:#444444;">
                  Gültig für <strong>10 Minuten</strong>.
                </div>
                <div style="margin-top:18px;color:#555555;font-size:13px;line-height:1.5;">
                  Wenn du diese Anfrage nicht gestellt hast, kannst du diese E-Mail ignorieren.
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:14px 24px 22px 24px;border-top:1px solid #eeeeee;color:#666666;font-size:12px;line-height:1.5;">
                <div>Liebe Grüße</div>
                <div style="font-weight:700;color:#444444;">Dein HairConnekt Team</div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`,
    });
  }

  private async generateAuthResponse(user: User): Promise<AuthResponseDto> {
    const payload: JwtPayload = { sub: user.id, email: user.email, role: user.role };

    const accessToken = this.jwtService.sign(payload, {
      secret: process.env.JWT_ACCESS_SECRET,
      expiresIn: (process.env.JWT_ACCESS_EXPIRES ?? '15m') as any,
    });

    const refreshTokenStr = this.jwtService.sign(payload, {
      secret: process.env.JWT_REFRESH_SECRET,
      expiresIn: (process.env.JWT_REFRESH_EXPIRES ?? '30d') as any,
    });

    // Persist refresh token for rotation
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30);

    await this.refreshTokenRepo.delete({ userId: user.id });

    const refreshTokenEntity = this.refreshTokenRepo.create({
      userId: user.id,
      token: this.hashRefreshToken(refreshTokenStr),
      expiresAt,
    });
    await this.refreshTokenRepo.save(refreshTokenEntity);

    return AuthResponseDto.fromUser(user, accessToken, refreshTokenStr);
  }
}
