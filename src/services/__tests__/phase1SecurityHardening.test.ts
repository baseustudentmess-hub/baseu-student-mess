import { describe, expect, it } from 'vitest';
import esslSource from '../../../supabase/functions/essl-attendance-sync/index.ts?raw';
import addonCreateSource from '../../../supabase/functions/addon-create-order/index.ts?raw';
import addonVerifySource from '../../../supabase/functions/addon-verify-payment/index.ts?raw';
import webhookSource from '../../../supabase/functions/payment-webhook/index.ts?raw';
import corsSource from '../../../supabase/functions/_shared/cors.ts?raw';
import studentOnbSource from '../../../supabase/functions/student-onboarding/index.ts?raw';
import adminOnbSource from '../../../supabase/functions/admin-onboarding-actions/index.ts?raw';
import gatewaySource from '../../../supabase/functions/_shared/gateway.ts?raw';
import mig16Sql from '../../../supabase/migrations/202612200016_phase1_security_and_stabilisation.sql?raw';
import vercelRaw from '../../../vercel.json?raw';
import authServiceSource from '../authService.ts?raw';
import settingsUiSource from '../../components/AdminPaymentSettingsAndReps.tsx?raw';
import financeUiSource from '../../components/AdminFinanceView.tsx?raw';

describe('Phase 1 Security Hardening & Vercel Configuration Regressions', () => {
  it('enforces mandatory ESSL_ADMS_SHARED_SECRET on both GET and POST ADMS endpoints', () => {
    expect(esslSource).toContain('if (!admsSecret)');
    expect(esslSource).toContain('status: 503');
    expect(esslSource).toContain('if (!timingSafeEqual(providedSecret, admsSecret))');
    expect(esslSource).toContain('status: 401');
    expect(esslSource).toContain('isValidDeviceSerial(snParam)');
  });

  it('requires single-use publicCancelToken for unauthenticated public add-on cancellation', () => {
    expect(addonCreateSource).toContain('publicCancelTokenHash');
    expect(addonCreateSource).toContain('p_public_cancel_token_hash');
    expect(addonVerifySource).toContain('paymentRow.public_cancel_token_hash');
    expect(addonVerifySource).toContain('timingSafeEqualHex(suppliedHash, storedHash)');
    expect(addonVerifySource).toContain('status: 403');
  });

  it('verifies monthly payment amount, currency, and webhook idempotency in webhook + migration 0016', () => {
    expect(webhookSource).toContain("from('payments')");
    expect(webhookSource).toContain('Number(paymentEntity.amount) !== Number(messPayment.amount_paise)');
    expect(webhookSource).toContain("capturedCurrency !== 'INR'");
    expect(webhookSource).toContain("dedupErr.code === '23505'");
    expect(mig16Sql).toContain('v_payload_amount <> v_pay.amount_paise');
    expect(mig16Sql).toContain("v_payload_currency <> 'INR'");
  });

  it('revokes anonymous portal_settings read access and uses sanitized get_public_login_metadata RPC', () => {
    expect(mig16Sql).toContain('REVOKE SELECT ON public.portal_settings FROM anon');
    expect(mig16Sql).toContain('CREATE OR REPLACE FUNCTION public.get_public_login_metadata()');
    expect(mig16Sql).toContain('GRANT EXECUTE ON FUNCTION public.get_public_login_metadata() TO anon, authenticated');
    expect(authServiceSource).toContain("supabase.rpc('get_public_login_metadata')");
    expect(authServiceSource).not.toContain(".from('portal_settings')");
  });

  it('prevents arbitrary body.appOrigin trust and enforces CORS allowlist across onboarding functions', () => {
    expect(corsSource).toContain('requireTrustedPortalAppUrl');
    expect(corsSource).not.toContain("'Access-Control-Allow-Origin': '*'");
    expect(studentOnbSource).not.toContain('body.appOrigin');
    expect(adminOnbSource).not.toContain('body.appOrigin');
    expect(studentOnbSource).toContain('buildValidatedPortalUrl');
    expect(adminOnbSource).toContain('buildValidatedPortalUrl');
  });

  it('disables incomplete PayU and Cashfree providers cleanly while preserving Razorpay', () => {
    expect(gatewaySource).not.toContain('params.signature.length >= 64');
    expect(gatewaySource).toContain('isProviderCheckoutSupported');
    expect(settingsUiSource).toContain('<option value="payu" disabled>');
    expect(settingsUiSource).toContain('<option value="cashfree" disabled>');
    expect(financeUiSource).toContain('<option value="payu" disabled>');
    expect(financeUiSource).toContain('<option value="cashfree" disabled>');
  });

  it('configures Vercel SPA fallback rewrite and required production security headers', () => {
    const vercel = JSON.parse(vercelRaw) as {
      rewrites: Array<{ source: string; destination: string }>;
      headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
    };

    expect(vercel.rewrites[0]?.destination).toBe('/index.html');
    const headerKeys = vercel.headers[0]?.headers.map((h) => h.key) ?? [];
    expect(headerKeys).toContain('X-Content-Type-Options');
    expect(headerKeys).toContain('X-Frame-Options');
    expect(headerKeys).toContain('Referrer-Policy');
    expect(headerKeys).toContain('Content-Security-Policy');
    expect(headerKeys).toContain('Permissions-Policy');
  });
});
