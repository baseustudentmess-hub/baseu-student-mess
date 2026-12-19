// Provider-independent payment gateway abstraction supporting Razorpay, Cashfree, and PayU.
// Includes Dynamic UPI QR generation (via provider API when configured) and signature verification.
// Secret keys remain strictly inside server-side Edge Function environment variables.

export interface GatewayOrderRequest {
  amountPaise: number;
  currency: 'INR';
  receiptRef: string;
  notes: Record<string, string>;
  customer?: {
    id: string;
    name: string;
    email: string;
    phone?: string | null;
  };
}

export interface GatewayOrderResponse {
  provider: string;
  orderId: string;
  amountPaise: number;
  currency: string;
  publicKeyId: string;
  paymentSessionId?: string;
  rawPayload: Record<string, unknown>;
}

export interface DynamicQrRequest {
  amountPaise: number;
  attemptReference: string;
  description: string;
  studentId: string;
  monthlyAccountId: string;
  expiresInSeconds?: number;
}

export interface DynamicQrResponse {
  provider: string;
  qrId: string;
  imageUrl: string | null;
  qrPayload: string | null;
  expiresAt: string | null;
  rawPayload: Record<string, unknown>;
}

export interface GatewayPaymentVerificationResult {
  verified: boolean;
  isPendingClarification?: boolean;
  gatewayStatus: string;
  amountPaise: number;
  rawPayload: Record<string, unknown>;
}

export interface PaymentGatewayAdapter {
  readonly providerName: string;
  isConfigured(): boolean;
  missingEnvKeys(): string[];
  createOrder(req: GatewayOrderRequest): Promise<GatewayOrderResponse>;
  createDynamicUpiQr?(req: DynamicQrRequest): Promise<DynamicQrResponse>;
  verifyCheckoutSignature(params: {
    orderId: string;
    paymentId: string;
    signature: string;
  }): Promise<boolean>;
  fetchTrustedPaymentStatus(
    paymentId: string,
    expectedOrderId: string,
    expectedAmountPaise: number
  ): Promise<GatewayPaymentVerificationResult>;
  verifyWebhookSignature(rawBody: string, headerSignature: string): Promise<boolean>;
}

async function computeHmacSha256Hex(
  secret: string,
  payload: string
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function computeSha512Hex(payload: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-512',
    new TextEncoder().encode(payload)
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (normA.length !== normB.length || normA.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < normA.length; i++) {
    diff |= normA.charCodeAt(i) ^ normB.charCodeAt(i);
  }
  return diff === 0;
}

export class RazorpayGatewayAdapter implements PaymentGatewayAdapter {
  readonly providerName = 'razorpay';
  private readonly keyId: string;
  private readonly keySecret: string;
  private readonly webhookSecret: string;

  constructor() {
    this.keyId = Deno.env.get('RAZORPAY_KEY_ID')?.trim() ?? '';
    this.keySecret = Deno.env.get('RAZORPAY_KEY_SECRET')?.trim() ?? '';
    this.webhookSecret = Deno.env.get('RAZORPAY_WEBHOOK_SECRET')?.trim() ?? '';
  }

  isConfigured(): boolean {
    return Boolean(this.keyId && this.keySecret);
  }

  missingEnvKeys(): string[] {
    const missing: string[] = [];
    if (!this.keyId) missing.push('RAZORPAY_KEY_ID');
    if (!this.keySecret) missing.push('RAZORPAY_KEY_SECRET');
    return missing;
  }

  private getAuthHeader(): string {
    return 'Basic ' + btoa(`${this.keyId}:${this.keySecret}`);
  }

  async createOrder(req: GatewayOrderRequest): Promise<GatewayOrderResponse> {
    if (!this.isConfigured()) {
      throw new Error(
        `Razorpay gateway is not configured. Missing: ${this.missingEnvKeys().join(', ')}`
      );
    }

    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: this.getAuthHeader(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: req.amountPaise,
        currency: req.currency,
        receipt: req.receiptRef,
        notes: req.notes,
      }),
    });

    const data = await res.json();
    if (!res.ok || !data?.id) {
      throw new Error(
        data?.error?.description ?? 'Failed to create Razorpay payment order.'
      );
    }

    return {
      provider: this.providerName,
      orderId: String(data.id),
      amountPaise: Number(data.amount),
      currency: String(data.currency ?? 'INR'),
      publicKeyId: this.keyId,
      rawPayload: data as Record<string, unknown>,
    };
  }

  async createDynamicUpiQr(req: DynamicQrRequest): Promise<DynamicQrResponse> {
    if (!this.isConfigured()) {
      throw new Error(
        `Razorpay Dynamic QR is not configured. Missing: ${this.missingEnvKeys().join(', ')}`
      );
    }

    const closeBy = Math.floor(Date.now() / 1000) + (req.expiresInSeconds ?? 1800);
    const res = await fetch('https://api.razorpay.com/v1/payments/qr_codes', {
      method: 'POST',
      headers: {
        Authorization: this.getAuthHeader(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        type: 'upi_qr',
        name: 'Student-Run Mess Committee, BASEU',
        usage: 'single_use',
        fixed_amount: true,
        payment_amount: req.amountPaise,
        description: req.description,
        close_by: closeBy,
        notes: {
          attempt_reference: req.attemptReference,
          student_id: req.studentId,
          monthly_account_id: req.monthlyAccountId,
        },
      }),
    });

    const data = await res.json();
    if (!res.ok || !data?.id) {
      throw new Error(
        data?.error?.description ?? 'Failed to generate Razorpay Dynamic UPI QR.'
      );
    }

    return {
      provider: this.providerName,
      qrId: String(data.id),
      imageUrl: data.image_url ? String(data.image_url) : null,
      qrPayload: null,
      expiresAt: new Date(closeBy * 1000).toISOString(),
      rawPayload: data as Record<string, unknown>,
    };
  }

  async verifyCheckoutSignature(params: {
    orderId: string;
    paymentId: string;
    signature: string;
  }): Promise<boolean> {
    if (!this.keySecret) return false;
    const expected = await computeHmacSha256Hex(
      this.keySecret,
      `${params.orderId}|${params.paymentId}`
    );
    return timingSafeHexEqual(expected, params.signature);
  }

  async fetchTrustedPaymentStatus(
    paymentId: string,
    expectedOrderId: string,
    expectedAmountPaise: number
  ): Promise<GatewayPaymentVerificationResult> {
    if (!this.isConfigured()) {
      throw new Error('Razorpay credentials are not configured.');
    }

    const res = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: this.getAuthHeader(),
        },
      }
    );

    const data = await res.json();
    if (!res.ok || !data?.id) {
      throw new Error(
        data?.error?.description ?? 'Could not fetch payment from Razorpay.'
      );
    }

    const status = String(data.status ?? '');
    const orderMatches = String(data.order_id ?? '') === expectedOrderId;
    const amountMatches = Number(data.amount) === expectedAmountPaise;
    const isPaid = status === 'captured';
    const isDelayed = status === 'created' || status === 'authorized';

    return {
      verified: orderMatches && amountMatches && isPaid,
      isPendingClarification: orderMatches && amountMatches && isDelayed,
      gatewayStatus: status,
      amountPaise: Number(data.amount ?? 0),
      rawPayload: data as Record<string, unknown>,
    };
  }

  async verifyWebhookSignature(
    rawBody: string,
    headerSignature: string
  ): Promise<boolean> {
    if (!this.webhookSecret || !headerSignature) return false;
    const expected = await computeHmacSha256Hex(this.webhookSecret, rawBody);
    return timingSafeHexEqual(expected, headerSignature);
  }
}

export class CashfreeGatewayAdapter implements PaymentGatewayAdapter {
  readonly providerName = 'cashfree';
  private readonly appId: string;
  private readonly secretKey: string;
  private readonly env: string;

  constructor() {
    this.appId = Deno.env.get('CASHFREE_APP_ID')?.trim() ?? '';
    this.secretKey = Deno.env.get('CASHFREE_SECRET_KEY')?.trim() ?? '';
    this.env = (Deno.env.get('CASHFREE_ENV')?.trim() ?? 'sandbox').toLowerCase();
  }

  isConfigured(): boolean {
    // Disabled until Cashfree frontend checkout SDK is implemented cleanly.
    return false;
  }

  missingEnvKeys(): string[] {
    const missing: string[] = [];
    if (!this.appId) missing.push('CASHFREE_APP_ID');
    if (!this.secretKey) missing.push('CASHFREE_SECRET_KEY');
    return missing;
  }

  private baseUrl(): string {
    return this.env === 'production'
      ? 'https://api.cashfree.com/pg'
      : 'https://sandbox.cashfree.com/pg';
  }

  async createOrder(req: GatewayOrderRequest): Promise<GatewayOrderResponse> {
    if (!this.isConfigured()) {
      throw new Error(
        `Cashfree gateway is not configured. Missing: ${this.missingEnvKeys().join(', ')}`
      );
    }

    const res = await fetch(`${this.baseUrl()}/orders`, {
      method: 'POST',
      headers: {
        'x-client-id': this.appId,
        'x-client-secret': this.secretKey,
        'x-api-version': '2023-08-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        order_id: req.receiptRef,
        order_amount: Number((req.amountPaise / 100).toFixed(2)),
        order_currency: req.currency,
        customer_details: {
          customer_id: req.customer?.id ?? 'student',
          customer_name: req.customer?.name ?? 'Resident',
          customer_email: req.customer?.email ?? 'student@base.ac.in',
          customer_phone: req.customer?.phone || '9999999999',
        },
        order_note: 'Student-Run Mess Committee, BASEU',
      }),
    });

    const data = await res.json();
    if (!res.ok || !data?.order_id) {
      throw new Error(data?.message ?? 'Failed to create Cashfree payment order.');
    }

    return {
      provider: this.providerName,
      orderId: String(data.order_id),
      amountPaise: req.amountPaise,
      currency: req.currency,
      publicKeyId: this.appId,
      paymentSessionId: data.payment_session_id ? String(data.payment_session_id) : undefined,
      rawPayload: data as Record<string, unknown>,
    };
  }

  async verifyCheckoutSignature(): Promise<boolean> {
    // Disabled until full Cashfree checkout + server verification flow is wired.
    return false;
  }

  async fetchTrustedPaymentStatus(
    _paymentId: string,
    expectedOrderId: string,
    expectedAmountPaise: number
  ): Promise<GatewayPaymentVerificationResult> {
    if (!this.isConfigured()) {
      throw new Error('Cashfree credentials are not configured.');
    }

    const res = await fetch(
      `${this.baseUrl()}/orders/${encodeURIComponent(expectedOrderId)}`,
      {
        headers: {
          'x-client-id': this.appId,
          'x-client-secret': this.secretKey,
          'x-api-version': '2023-08-01',
        },
      }
    );

    const data = await res.json();
    if (!res.ok || !data?.order_id) {
      throw new Error(data?.message ?? 'Could not fetch order from Cashfree.');
    }

    const orderStatus = String(data.order_status ?? '');
    const orderPaise = Math.round(Number(data.order_amount ?? 0) * 100);
    return {
      verified: orderStatus === 'PAID' && orderPaise === expectedAmountPaise,
      isPendingClarification: orderStatus === 'ACTIVE',
      gatewayStatus: orderStatus,
      amountPaise: orderPaise,
      rawPayload: data as Record<string, unknown>,
    };
  }

  async verifyWebhookSignature(
    rawBody: string,
    headerSignature: string
  ): Promise<boolean> {
    if (!this.secretKey || !headerSignature) return false;
    const expected = await computeHmacSha256Hex(this.secretKey, rawBody);
    return timingSafeHexEqual(expected, headerSignature);
  }
}

export class PayUGatewayAdapter implements PaymentGatewayAdapter {
  readonly providerName = 'payu';
  private readonly merchantKey: string;
  private readonly merchantSalt: string;

  constructor() {
    this.merchantKey = Deno.env.get('PAYU_MERCHANT_KEY')?.trim() ?? '';
    this.merchantSalt = Deno.env.get('PAYU_SALT')?.trim() ?? '';
  }

  isConfigured(): boolean {
    // PayU disabled until official reverse-hash & Verify Payment API + frontend checkout are implemented.
    return false;
  }

  missingEnvKeys(): string[] {
    const missing: string[] = [];
    if (!this.merchantKey) missing.push('PAYU_MERCHANT_KEY');
    if (!this.merchantSalt) missing.push('PAYU_SALT');
    return missing;
  }

  async createOrder(req: GatewayOrderRequest): Promise<GatewayOrderResponse> {
    if (!this.isConfigured()) {
      throw new Error(
        `PayU gateway is not configured. Missing: ${this.missingEnvKeys().join(', ')}`
      );
    }

    const amountStr = (req.amountPaise / 100).toFixed(2);
    const productInfo = 'Student-Run Mess Committee, BASEU';
    const firstName = req.customer?.name ?? 'Resident';
    const email = req.customer?.email ?? 'student@base.ac.in';
    const hashStr = `${this.merchantKey}|${req.receiptRef}|${amountStr}|${productInfo}|${firstName}|${email}|||||||||||${this.merchantSalt}`;
    const signatureHash = await computeSha512Hex(hashStr);

    return {
      provider: this.providerName,
      orderId: req.receiptRef,
      amountPaise: req.amountPaise,
      currency: req.currency,
      publicKeyId: this.merchantKey,
      rawPayload: {
        txnid: req.receiptRef,
        amount: amountStr,
        productinfo: productInfo,
        firstname: firstName,
        email,
        hash: signatureHash,
      },
    };
  }

  async verifyCheckoutSignature(): Promise<boolean> {
    // Never accept unverified signature placeholders; reject all PayU checkout verifications.
    return false;
  }

  async fetchTrustedPaymentStatus(): Promise<GatewayPaymentVerificationResult> {
    if (!this.isConfigured()) {
      throw new Error('PayU credentials are not configured.');
    }
    throw new Error('PayU server verification requires merchant onboarding and post-callback API activation.');
  }

  async verifyWebhookSignature(
    rawBody: string,
    headerSignature: string
  ): Promise<boolean> {
    if (!this.merchantSalt || !headerSignature) return false;
    const expected = await computeHmacSha256Hex(this.merchantSalt, rawBody);
    return timingSafeHexEqual(expected, headerSignature);
  }
}

export const SUPPORTED_ONLINE_GATEWAY_PROVIDERS = ['razorpay'] as const;

export function isProviderCheckoutSupported(provider: string | null | undefined): boolean {
  const normalized = (provider ?? '').trim().toLowerCase();
  return normalized === 'razorpay';
}

export function getPaymentGatewayAdapter(
  provider: string = 'razorpay'
): PaymentGatewayAdapter {
  switch ((provider ?? 'razorpay').toLowerCase()) {
    case 'cashfree':
      return new CashfreeGatewayAdapter();
    case 'payu':
      return new PayUGatewayAdapter();
    case 'razorpay':
    default:
      return new RazorpayGatewayAdapter();
  }
}
