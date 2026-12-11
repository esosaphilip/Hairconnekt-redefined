import { InternalServerErrorException, Logger } from '@nestjs/common';
import { BrevoClient } from '@getbrevo/brevo';

const logger = new Logger('EmailProvider');
let brevoClient: BrevoClient | null = null;
let configuredApiKey: string | null = null;

type MailerConfig = {
  apiKey: string;
  fromEmail: string;
  fromName: string;
};

/** HAI-18 §6 rule 2: a base64 Brevo attachment (e.g. the `.ics` calendar file). */
export type SendEmailAttachment = {
  name: string;
  content: string;
  contentType?: string;
};

export type SendEmailParams = {
  to: string;
  subject: string;
  text?: string;
  html?: string;
  from?: string;
  /** HAI-18 §6 rule 3: e.g. the one-click `List-Unsubscribe` headers. */
  headers?: Record<string, string>;
  /** HAI-18 §6 rule 2: additive — existing callers pass nothing and are unchanged. */
  attachments?: SendEmailAttachment[];
};

function getConfig(): MailerConfig | null {
  const apiKey = process.env.BREVO_API_KEY?.trim() ?? '';
  const fromEmail = (process.env.SMTP_FROM ?? process.env.EMAIL_FROM)?.trim() ?? '';
  const fromName = process.env.SMTP_FROM_NAME?.trim() ?? '';

  if (!apiKey || !fromEmail || !fromName) return null;

  return { apiKey, fromEmail, fromName };
}

function getBrevoClient(apiKey: string): BrevoClient {
  if (brevoClient && configuredApiKey === apiKey) return brevoClient;

  configuredApiKey = apiKey;
  brevoClient = new BrevoClient({
    apiKey,
    timeoutInSeconds: 30,
    maxRetries: 2,
  });

  return brevoClient;
}

export async function sendEmail(params: SendEmailParams): Promise<void> {
  const config = getConfig();
  if (!config) {
    logger.warn('Transactional email skipped because Brevo email config is incomplete.');
    return;
  }

  const fromEmail = (params.from ?? config.fromEmail).trim();
  if (!fromEmail) return;

  try {
    // HAI-18 §6 rule 2: the base payload keeps exactly its five keys for existing callers;
    // `attachment` and `headers` are only added when a caller supplies them.
    const payload: Record<string, unknown> = {
      sender: {
        email: fromEmail,
        name: config.fromName,
      },
      to: [{ email: params.to }],
      subject: params.subject,
      htmlContent: params.html,
      textContent: params.text,
    };

    if (params.headers) payload.headers = params.headers;
    if (params.attachments) payload.attachment = params.attachments;

    // The generated Brevo request type does not (yet) declare `attachment`/`headers`,
    // so the payload is cast; the wire shape is Brevo's documented transaction payload.
    await getBrevoClient(config.apiKey).transactionalEmails.sendTransacEmail(payload as any);
  } catch (error) {
    logger.error(
      'Brevo transactional email send failed',
      error instanceof Error ? error.stack ?? error.message : String(error),
    );
    throw new InternalServerErrorException('E-Mail konnte nicht gesendet werden.');
  }
}
