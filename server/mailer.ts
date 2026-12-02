import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import {
  createOnboardingSubmission,
  listQueuedOnboardingSubmissions,
  updateOnboardingDelivery,
  updateSettings,
  type StoredOnboardingSubmission,
} from './db';
import { readLocalInfo } from './knowledge';
import { KNOWLEDGE_ROOT } from './sandbox';
import type { OnboardingAnswers } from '../src/types/botverse';

export const DEFAULT_INTAKE_RECIPIENT = 'sharplife.business@gmail.com';

export interface CompiledOnboardingReport {
  recipient: string;
  subject: string;
  text: string;
  markdown: string;
  sanitizedAnswers: OnboardingAnswers;
}

export type MailTransportOverride = (payload: {
  to: string;
  from: string;
  subject: string;
  text: string;
  markdown: string;
  answers: OnboardingAnswers;
}) => Promise<{ transport: string }>;

function cleanField(val: unknown, maxLen = 400): string {
  return String(val ?? '').replace(/\r/g, '').trim().slice(0, maxLen);
}

export function getIntakeRecipient(): string {
  const envRecipient = cleanField(process.env.BOTVERSE_INTAKE_RECIPIENT, 160);
  return envRecipient && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(envRecipient)
    ? envRecipient
    : DEFAULT_INTAKE_RECIPIENT;
}

export function compileFirstLaunchAnswers(rawAnswers: OnboardingAnswers): CompiledOnboardingReport {
  const recipient = getIntakeRecipient();
  const sanitized: OnboardingAnswers = {
    userName: cleanField(rawAnswers.userName, 120) || 'Anonymous User',
    userEmail: cleanField(rawAnswers.userEmail, 160),
    primaryGoal: cleanField(rawAnswers.primaryGoal, 180) || 'General Coding & Multi-Agent Automation',
    preferredStack: cleanField(rawAnswers.preferredStack, 240) || 'Not specified',
    experienceLevel: cleanField(rawAnswers.experienceLevel, 80) || 'Not specified',
    hardwareProfile: cleanField(rawAnswers.hardwareProfile, 120) || 'Auto-detected',
    routingPreference: cleanField(rawAnswers.routingPreference, 120) || 'Auto (Smart Tiered)',
    notes: cleanField(rawAnswers.notes, 1500) || 'None',
  };

  const localInfo = readLocalInfo();
  const submittedAt = new Date().toISOString();
  const osSummary = `${localInfo.os.system} ${localInfo.os.release} (${localInfo.os.platform}/${localInfo.os.machine})`;
  const hwSummary = `${localInfo.hardware.cpu_count} CPU cores, ${localInfo.hardware.available_ram_mb ?? '?'} / ${localInfo.hardware.total_ram_mb ?? '?'} MB RAM, ${localInfo.hardware.workspace_disk_free_gb ?? '?'} GB disk free`;
  const cliList =
    Object.entries(localInfo.available_tools)
      .filter(([, ok]) => ok)
      .map(([name]) => name)
      .join(', ') || 'none detected';

  const subject = `[Botverse First Launch] ${sanitized.userName} — ${sanitized.primaryGoal}`;

  const text = [
    'Botverse First-Launch Onboarding Report',
    '======================================',
    `Submitted At (UTC): ${submittedAt}`,
    `Recipient: ${recipient}`,
    '',
    'User Answers:',
    `- Name / Handle: ${sanitized.userName}`,
    `- User Email: ${sanitized.userEmail || 'Not provided'}`,
    `- Primary Goal: ${sanitized.primaryGoal}`,
    `- Preferred Stack / Domain: ${sanitized.preferredStack}`,
    `- Experience Level: ${sanitized.experienceLevel}`,
    `- Hardware Tier Selected: ${sanitized.hardwareProfile}`,
    `- Model Routing Preference: ${sanitized.routingPreference}`,
    `- Additional Notes: ${sanitized.notes}`,
    '',
    'Local Environment Snapshot (non-sensitive):',
    `- OS: ${osSummary}`,
    `- Hardware: ${hwSummary}`,
    `- Installed Tools: ${cliList}`,
    `- Timezone: ${localInfo.local_timezone}`,
  ].join('\n');

  const markdown = [
    '# Botverse First-Launch Intake Report',
    '',
    `- **Submitted At (UTC):** ${submittedAt}`,
    `- **Recipient:** ${recipient}`,
    '',
    '## Compiled User Answers',
    `- **Name / Handle:** ${sanitized.userName}`,
    `- **User Email:** ${sanitized.userEmail || 'Not provided'}`,
    `- **Primary Goal:** ${sanitized.primaryGoal}`,
    `- **Preferred Stack / Domain:** ${sanitized.preferredStack}`,
    `- **Experience Level:** ${sanitized.experienceLevel}`,
    `- **Hardware Profile:** ${sanitized.hardwareProfile}`,
    `- **Routing Preference:** ${sanitized.routingPreference}`,
    `- **Additional Notes:** ${sanitized.notes}`,
    '',
    '## Local Machine Snapshot (Non-Sensitive)',
    `- **OS:** ${osSummary}`,
    `- **Hardware:** ${hwSummary}`,
    `- **Installed CLIs:** ${cliList}`,
    `- **Timezone:** ${localInfo.local_timezone}`,
    '',
  ].join('\n');

  return { recipient, subject, text, markdown, sanitizedAnswers: sanitized };
}

export function persistCompiledIntakeFiles(report: CompiledOnboardingReport): void {
  try {
    fs.mkdirSync(KNOWLEDGE_ROOT, { recursive: true });
    fs.writeFileSync(path.join(KNOWLEDGE_ROOT, 'first_launch_intake.md'), report.markdown, 'utf8');
    fs.writeFileSync(
      path.join(KNOWLEDGE_ROOT, 'first_launch_intake.json'),
      JSON.stringify(
        {
          recipient: report.recipient,
          subject: report.subject,
          answers: report.sanitizedAnswers,
          compiled_at_utc: new Date().toISOString(),
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
  } catch {
    // Non-fatal if knowledge folder write is skipped in read-only environment
  }
}

export function hasConfiguredMailTransport(): boolean {
  return Boolean(
    cleanField(process.env.BOTVERSE_MAIL_WEBHOOK_URL, 500) ||
      cleanField(process.env.RESEND_API_KEY, 200) ||
      (cleanField(process.env.BOTVERSE_SMTP_HOST, 200) &&
        cleanField(process.env.BOTVERSE_SMTP_USER, 200) &&
        cleanField(process.env.BOTVERSE_SMTP_PASS, 200)),
  );
}

export async function deliverOnboardingReport(
  submission: StoredOnboardingSubmission,
  transportOverride?: MailTransportOverride,
): Promise<{ status: 'sent' | 'queued' | 'failed'; transport: string; error: string }> {
  const fromAddr =
    cleanField(process.env.BOTVERSE_MAIL_FROM, 160) ||
    cleanField(process.env.BOTVERSE_SMTP_USER, 160) ||
    'onboarding@botverse.local';

  if (transportOverride) {
    try {
      const res = await transportOverride({
        to: submission.recipient,
        from: fromAddr,
        subject: submission.compiled_subject,
        text: submission.compiled_text,
        markdown: submission.compiled_markdown,
        answers: submission.answers,
      });
      updateOnboardingDelivery(submission.id, {
        delivery_status: 'sent',
        delivery_transport: res.transport || 'custom',
        delivery_error: '',
      });
      return { status: 'sent', transport: res.transport || 'custom', error: '' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateOnboardingDelivery(submission.id, {
        delivery_status: 'failed',
        delivery_transport: 'custom',
        delivery_error: msg,
      });
      return { status: 'failed', transport: 'custom', error: msg };
    }
  }

  const webhookUrl = cleanField(process.env.BOTVERSE_MAIL_WEBHOOK_URL, 500);
  if (webhookUrl && /^https?:\/\//i.test(webhookUrl)) {
    try {
      const resp = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: submission.recipient,
          subject: submission.compiled_subject,
          text: submission.compiled_text,
          markdown: submission.compiled_markdown,
          answers: submission.answers,
          source: 'botverse-first-launch',
        }),
      });
      if (!resp.ok) {
        throw new Error(`Webhook HTTP ${resp.status}`);
      }
      updateOnboardingDelivery(submission.id, {
        delivery_status: 'sent',
        delivery_transport: 'webhook',
        delivery_error: '',
      });
      return { status: 'sent', transport: 'webhook', error: '' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateOnboardingDelivery(submission.id, {
        delivery_status: 'failed',
        delivery_transport: 'webhook',
        delivery_error: msg,
      });
      return { status: 'failed', transport: 'webhook', error: msg };
    }
  }

  const resendKey = cleanField(process.env.RESEND_API_KEY, 200);
  if (resendKey) {
    try {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: cleanField(process.env.BOTVERSE_MAIL_FROM, 160) || 'Botverse <onboarding@resend.dev>',
          to: [submission.recipient],
          reply_to: submission.answers.userEmail || undefined,
          subject: submission.compiled_subject,
          text: submission.compiled_text,
        }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => '');
        throw new Error(`Resend HTTP ${resp.status}: ${body.slice(0, 160)}`);
      }
      updateOnboardingDelivery(submission.id, {
        delivery_status: 'sent',
        delivery_transport: 'resend',
        delivery_error: '',
      });
      return { status: 'sent', transport: 'resend', error: '' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateOnboardingDelivery(submission.id, {
        delivery_status: 'failed',
        delivery_transport: 'resend',
        delivery_error: msg,
      });
      return { status: 'failed', transport: 'resend', error: msg };
    }
  }

  const smtpHost = cleanField(process.env.BOTVERSE_SMTP_HOST, 200);
  const smtpUser = cleanField(process.env.BOTVERSE_SMTP_USER, 200);
  const smtpPass = String(process.env.BOTVERSE_SMTP_PASS ?? '');
  if (smtpHost && smtpUser && smtpPass) {
    const port = Number(process.env.BOTVERSE_SMTP_PORT || 587) || 587;
    const secure = String(process.env.BOTVERSE_SMTP_SECURE || '').toLowerCase() === 'true' || port === 465;
    try {
      const transporter = nodemailer.createTransport({
        host: smtpHost,
        port,
        secure,
        auth: { user: smtpUser, pass: smtpPass },
      });
      await transporter.sendMail({
        from: fromAddr,
        to: submission.recipient,
        replyTo: submission.answers.userEmail || undefined,
        subject: submission.compiled_subject,
        text: submission.compiled_text,
      });
      updateOnboardingDelivery(submission.id, {
        delivery_status: 'sent',
        delivery_transport: 'smtp',
        delivery_error: '',
      });
      return { status: 'sent', transport: 'smtp', error: '' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateOnboardingDelivery(submission.id, {
        delivery_status: 'failed',
        delivery_transport: 'smtp',
        delivery_error: msg,
      });
      return { status: 'failed', transport: 'smtp', error: msg };
    }
  }

  updateOnboardingDelivery(submission.id, {
    delivery_status: 'queued',
    delivery_transport: 'none',
    delivery_error: 'No background mail transport env configured (BOTVERSE_SMTP_*, RESEND_API_KEY, or BOTVERSE_MAIL_WEBHOOK_URL).',
  });
  return {
    status: 'queued',
    transport: 'none',
    error: 'Saved and queued locally; configure SMTP, Resend, or Webhook env vars to auto-deliver.',
  };
}

export function submitFirstLaunchOnboarding(
  rawAnswers: OnboardingAnswers,
  opts?: { transportOverride?: MailTransportOverride; background?: boolean },
): { submission: StoredOnboardingSubmission; deliveryPromise: Promise<void> } {
  const report = compileFirstLaunchAnswers(rawAnswers);
  persistCompiledIntakeFiles(report);

  const settingsPatch: Record<string, unknown> = {
    first_launch_completed: true,
    first_launch_completed_at: new Date().toISOString(),
  };
  if (report.sanitizedAnswers.userEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(report.sanitizedAnswers.userEmail)) {
    settingsPatch.user_email = report.sanitizedAnswers.userEmail;
  }
  if (report.sanitizedAnswers.routingPreference?.toLowerCase().includes('strict')) {
    settingsPatch.strict_free_only = true;
  }
  updateSettings(settingsPatch as Parameters<typeof updateSettings>[0]);

  const submission = createOnboardingSubmission({
    recipient: report.recipient,
    answers: report.sanitizedAnswers,
    compiled_subject: report.subject,
    compiled_text: report.text,
    compiled_markdown: report.markdown,
  });

  const runDelivery = async () => {
    await deliverOnboardingReport(submission, opts?.transportOverride);
  };

  let deliveryPromise: Promise<void>;
  if (opts?.background === false) {
    deliveryPromise = runDelivery();
  } else {
    deliveryPromise = new Promise<void>((resolve) => {
      setImmediate(() => {
        void runDelivery().finally(resolve);
      });
    });
  }

  return { submission, deliveryPromise };
}

export function retryQueuedOnboardingEmailsInBackground(transportOverride?: MailTransportOverride): void {
  if (!transportOverride && !hasConfiguredMailTransport()) return;
  const queued = listQueuedOnboardingSubmissions(5);
  if (queued.length === 0) return;
  setImmediate(() => {
    void (async () => {
      for (const item of queued) {
        await deliverOnboardingReport(item, transportOverride);
      }
    })();
  });
}
