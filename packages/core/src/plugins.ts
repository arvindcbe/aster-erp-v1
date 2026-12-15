import type { Readable } from 'node:stream';
import type { Money } from './money.js';

export interface ProviderContext {
  integrationId: string;
  tenantId: string;
  config: Record<string, unknown>;
  secrets: Record<string, string>;
}

export interface StoragePutInput {
  storageKey: string;
  contentType: string;
  data: Buffer;
}

export interface StorageAdapter {
  readonly backend: 'FS' | 'S3';
  put(input: StoragePutInput): Promise<void>;
  getStream(storageKey: string): Promise<Readable>;
  delete(storageKey: string): Promise<void>;
  getSignedUrl?(storageKey: string, ttlSeconds: number): Promise<string>;
  healthCheck(): Promise<boolean>;
}

export type ProviderPaymentStatus = 'CREATED' | 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';

export interface PaymentProvider {
  readonly code: 'UPI_DIRECT' | 'RAZORPAY' | 'CASHFREE' | 'PHONEPE' | 'STRIPE' | (string & {});
  readonly capabilities: {
    dynamicQr: boolean;
    paymentLink: boolean;
    webhooks: boolean;
    statusPolling: boolean;
    refunds: boolean;
    currencies: string[];
  };
  createIntent(
    ctx: ProviderContext,
    req: {
      intentId: string;
      amount: Money;
      purpose: string;
      reference: string;
      customer: { name: string; phone?: string; email?: string };
      expiresAt: Date;
    },
  ): Promise<{ providerRef: string; upiUri?: string; qrPayload?: string; hostedUrl?: string }>;
  getStatus(ctx: ProviderContext, providerRef: string): Promise<ProviderPaymentStatus>;
  verifyWebhook(
    ctx: ProviderContext,
    raw: { headers: Record<string, string>; body: Buffer },
  ): Promise<{
    eventId: string;
    type: string;
    providerRef?: string;
    status?: ProviderPaymentStatus;
  }>;
  refund?(
    ctx: ProviderContext,
    providerTxnId: string,
    amount: Money,
  ): Promise<{ providerRefundId: string }>;
}

export interface MessagingProvider {
  readonly code: 'META_WHATSAPP' | 'GUPSHUP' | 'MSG91_SMS' | 'SMTP' | (string & {});
  readonly channel: 'WHATSAPP' | 'SMS' | 'EMAIL';
  sendTemplate(
    ctx: ProviderContext,
    msg: {
      to: string;
      template: string;
      language: string;
      params: string[];
      buttonUrlSuffix?: string;
      documentUrl?: string;
      subject?: string;
    },
  ): Promise<{ providerMessageId: string }>;
  verifyWebhook(
    ctx: ProviderContext,
    raw: { headers: Record<string, string>; body: Buffer },
  ): Promise<
    Array<{
      kind: 'status' | 'inbound';
      providerMessageId: string;
      status?: string;
      from?: string;
      text?: string;
    }>
  >;
}

export interface AccountingExporter {
  readonly code: 'TALLY_XML' | (string & {});
  exportSalesVouchers(
    ctx: ProviderContext,
    invoices: ReadonlyArray<Record<string, unknown>>,
  ): Promise<string>;
}

export interface EInvoiceProvider {
  readonly code: string;
  generateIrn(
    ctx: ProviderContext,
    invoice: Record<string, unknown>,
  ): Promise<{ irn: string; ackNo: string; ackDate: string; signedQr: string }>;
}
