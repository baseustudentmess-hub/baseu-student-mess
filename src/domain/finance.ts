import type {
  ComponentPaymentStatus,
  FlexiblePaymentOptionView,
  MessFeeConfigurationRecord,
  MonthlyAccountPaymentStatus,
  MonthlyAccountRecord,
  MonthlyReconciliationSummary,
  PaymentMethod,
  PaymentReceiptRecord,
  PaymentRecord,
  PaymentStatus,
  StudentFinancialInput,
  StudentFinancialSummary,
} from '../types/portal';

/**
 * All monetary amounts are stored and calculated in integer paise (1 INR = 100 paise)
 * to eliminate floating-point rounding discrepancies.
 */
export const PAISE_PER_INR = 100;
export const COMMITTEE_NAME = 'Student-Run Mess Committee, BASEU';

export const MONTHLY_FIXED_CHARGES_PAISE = 170_000; // ₹1,700 compulsory fixed charges
export const BASE_FOOD_WALLET_PAISE = 300_000; // ₹3,000 monthly base food wallet
export const TOTAL_MONTHLY_PAYABLE_PAISE =
  MONTHLY_FIXED_CHARGES_PAISE + BASE_FOOD_WALLET_PAISE; // ₹4,700
export const REDUCTION_CREDIT_PER_DAY_PAISE = 10_000; // ₹100 per approved day
export const REPRESENTATIVE_BENEFIT_DAYS = 10; // Mess Representative receives 10 × daily meal rate

export function calculateRepresentativeBenefitPaise(
  dailyMealPricePaise: number
): number {
  const safeRate = Math.max(0, Math.round(dailyMealPricePaise));
  return REPRESENTATIVE_BENEFIT_DAYS * safeRate;
}

export function resolveFeeConfigurationForMonth(
  configs: MessFeeConfigurationRecord[],
  targetBillingMonth: string
): MessFeeConfigurationRecord | null {
  if (configs.length === 0) return null;
  const activePool = configs.filter((c) => c.is_active_version !== false);
  const pool = activePool.length > 0 ? activePool : configs;
  const active = pool
    .filter(
      (c) =>
        c.effective_from <= targetBillingMonth &&
        (!c.effective_to || c.effective_to >= targetBillingMonth)
    )
    .sort((a, b) => {
      const cmp = b.effective_from.localeCompare(a.effective_from);
      return cmp !== 0 ? cmp : b.created_at.localeCompare(a.created_at);
    });

  if (active.length > 0) return active[0];

  const priorOrEqual = pool
    .filter((c) => c.effective_from <= targetBillingMonth)
    .sort((a, b) => {
      const cmp = b.effective_from.localeCompare(a.effective_from);
      return cmp !== 0 ? cmp : b.created_at.localeCompare(a.created_at);
    });
  if (priorOrEqual.length > 0) return priorOrEqual[0];

  // Fallback to earliest if querying before the earliest recorded effective_from
  return [...pool].sort((a, b) =>
    a.effective_from.localeCompare(b.effective_from)
  )[0];
}

export function resolveUpcomingFeeConfigurations(
  configs: MessFeeConfigurationRecord[],
  currentIstBillingMonth: string
): MessFeeConfigurationRecord[] {
  return [...configs]
    .filter(
      (c) =>
        c.is_active_version !== false &&
        c.effective_from > currentIstBillingMonth
    )
    .sort((a, b) => a.effective_from.localeCompare(b.effective_from));
}

export const UNIVERSITY_NAME =
  'Dr. B. R. Ambedkar School of Economics University';
export const UNIVERSITY_SHORT_NAME = 'BASE University';
export const UNIVERSITY_CITY = 'Bengaluru';
export const PORTAL_TIMEZONE = 'Asia/Kolkata';

export function getApprovedEmailDomains(): string[] {
  const envRaw =
    typeof import.meta !== 'undefined'
      ? (import.meta.env?.VITE_APPROVED_EMAIL_DOMAINS as string | undefined)
      : undefined;

  if (!envRaw || !envRaw.trim()) {
    return [];
  }

  return envRaw
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
}

export const ACCEPTED_UNIVERSITY_DOMAINS = getApprovedEmailDomains();

export function isValidUniversityEmail(
  email: string,
  allowedDomains: string[] = getApprovedEmailDomains()
): boolean {
  const normalized = email.trim().toLowerCase();
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex <= 0) return false;
  const localPart = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  if (!/^[a-z0-9._%+-]+$/.test(localPart)) return false;
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return false;
  if (!allowedDomains || allowedDomains.length === 0) {
    return true;
  }
  return allowedDomains.some((allowed) => domain === allowed.toLowerCase());
}

/**
 * Confirmed month-end credit destination rule:
 * Approved one-day mess reductions always credit the calendar month immediately
 * following the requested_date (YYYY-MM-01).
 */
export function resolveCreditDestinationMonth(requestedDateISO: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(requestedDateISO.trim());
  if (!match) {
    throw new Error(`Invalid requested_date format: ${requestedDateISO}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) {
    throw new Error(`Invalid month in requested_date: ${requestedDateISO}`);
  }

  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;
}

export function getCurrentIstDateString(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: PORTAL_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  return `${year}-${month}-${day}`;
}

export function getCurrentIstBillingMonth(now: Date = new Date()): string {
  return `${getCurrentIstDateString(now).slice(0, 7)}-01`;
}

export function isDateEligibleForReduction(
  requestedDateISO: string,
  now: Date = new Date()
): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(requestedDateISO)) return false;
  const todayIst = getCurrentIstDateString(now);
  return requestedDateISO > todayIst;
}

export function getTomorrowIstDateString(now: Date = new Date()): string {
  const todayIst = getCurrentIstDateString(now);
  const [y, m, d] = todayIst.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + 1));
  return utc.toISOString().slice(0, 10);
}

/**
 * Validates UPI UTR / transaction reference format (alphanumeric 8-40 chars).
 */
export function normalizeUpiUtr(rawUtr: string): string {
  return rawUtr.trim().replace(/\s+/g, '').toUpperCase();
}

export function isValidUpiUtr(rawUtr: string): boolean {
  const clean = normalizeUpiUtr(rawUtr);
  return clean.length >= 8 && clean.length <= 40 && /^[A-Z0-9_-]+$/.test(clean);
}

/**
 * Digital receipts are strictly permitted ONLY for verified payments with an issued receipt.
 */
export function canDownloadReceipt(
  payment: Pick<PaymentRecord, 'payment_status'> | null | undefined,
  receipt: PaymentReceiptRecord | null | undefined
): receipt is PaymentReceiptRecord {
  return Boolean(payment && payment.payment_status === 'verified' && receipt);
}

/**
 * Computes monthly financial reconciliation strictly distinguishing expected vs verified
 * collections. Pending, pending_verification, failed, cancelled, and rejected payments
 * are NEVER included in actualVerifiedCollectionPaise.
 */
export function computeMonthlyReconciliation(
  billingMonth: string,
  accounts: MonthlyAccountRecord[],
  payments: PaymentRecord[]
): MonthlyReconciliationSummary {
  const monthAccounts = accounts.filter((a) => a.billing_month === billingMonth);
  const monthAccountIds = new Set(monthAccounts.map((a) => a.id));
  const monthPayments = payments.filter((p) =>
    monthAccountIds.has(p.monthly_account_id)
  );

  const expectedCollectionPaise = monthAccounts.reduce((sum, a) => {
    const netFixed = Math.max(0, a.fixed_charge_paise + (a.admin_fixed_adjustment_paise ?? 0));
    const appliedBenefits = Math.min(
      a.base_food_wallet_paise,
      (a.reduction_credit_paise ?? 0) + (a.representative_benefit_paise ?? 0)
    );
    const netWallet = Math.max(
      0,
      a.base_food_wallet_paise - appliedBenefits + (a.admin_wallet_adjustment_paise ?? 0)
    );
    return sum + netFixed + netWallet;
  }, 0);

  const actualVerifiedCollectionPaise = monthPayments
    .filter((p) => ['verified', 'partially_refunded'].includes(p.payment_status))
    .reduce((sum, p) => {
      const gross = p.effective_amount_paise ?? p.amount_paise;
      const refunded = p.refunded_paise ?? 0;
      return sum + Math.max(0, gross - refunded);
    }, 0);

  const outstandingCollectionPaise = monthAccounts.reduce(
    (sum, a) => sum + (a.amount_payable_paise ?? 0),
    0
  );

  const fixedChargeAllocationPaise = monthAccounts.reduce(
    (sum, a) => sum + a.fixed_charge_paise,
    0
  );
  const baseFoodWalletAllocationPaise = monthAccounts.reduce(
    (sum, a) => sum + a.base_food_wallet_paise,
    0
  );
  const reductionCreditsAllocatedPaise = monthAccounts.reduce(
    (sum, a) => sum + a.reduction_credit_paise,
    0
  );

  const pendingVerificationCount = monthPayments.filter(
    (p) => p.payment_status === 'pending_verification'
  ).length;
  const failedOrCancelledCount = monthPayments.filter(
    (p) => p.payment_status === 'failed' || p.payment_status === 'cancelled'
  ).length;

  return {
    billingMonth,
    accountCount: monthAccounts.length,
    expectedCollectionPaise,
    actualVerifiedCollectionPaise,
    outstandingCollectionPaise,
    fixedChargeAllocationPaise,
    baseFoodWalletAllocationPaise,
    reductionCreditsAllocatedPaise,
    pendingVerificationCount,
    failedOrCancelledCount,
  };
}

export interface CombinedBenefitAllocation {
  baseFoodWalletPaise: number;
  grossRepBenefitPaise: number;
  grossReductionCreditPaise: number;
  appliedRepBenefitPaise: number;
  appliedReductionCreditPaise: number;
  appliedCombinedBenefitPaise: number;
  forfeitedExcessPaise: number;
  netFoodWalletChargePaise: number;
}

/**
 * Deterministic Phase 3 Wallet Cap Rule (Decisions 2 & 6, Section 15):
 * 1. Mess Representative benefit applies first up to baseFoodWalletPaise.
 * 2. Finalized Mess Reduction credit fills remaining room up to baseFoodWalletPaise.
 * 3. Excess beyond baseFoodWalletPaise is forfeited and NEVER carried forward.
 * 4. Fixed establishment charges remain unreduced.
 */
export function calculateCombinedBenefitAllocation(params: {
  baseFoodWalletPaise: number;
  grossRepBenefitPaise: number;
  grossReductionCreditPaise: number;
  adminWalletAdjustmentPaise?: number;
}): CombinedBenefitAllocation {
  const cap = Math.max(0, Math.round(params.baseFoodWalletPaise));
  const grossRep = Math.max(0, Math.round(params.grossRepBenefitPaise));
  const grossRed = Math.max(0, Math.round(params.grossReductionCreditPaise));
  const walletAdj = Math.round(params.adminWalletAdjustmentPaise ?? 0);

  const appliedRep = Math.min(cap, grossRep);
  const remainingRoom = Math.max(0, cap - appliedRep);
  const appliedRed = Math.min(remainingRoom, grossRed);
  const appliedCombined = appliedRep + appliedRed;
  const forfeited = Math.max(0, grossRep + grossRed - appliedCombined);
  const netCharge = Math.max(0, cap - appliedCombined + walletAdj);

  return {
    baseFoodWalletPaise: cap,
    grossRepBenefitPaise: grossRep,
    grossReductionCreditPaise: grossRed,
    appliedRepBenefitPaise: appliedRep,
    appliedReductionCreditPaise: appliedRed,
    appliedCombinedBenefitPaise: appliedCombined,
    forfeitedExcessPaise: forfeited,
    netFoodWalletChargePaise: netCharge,
  };
}

export function calculateStudentMessSummary(
  input: StudentFinancialInput
): StudentFinancialSummary {
  const fixedChargesPaise = input.monthlyFixedChargesPaise;
  const baseFoodWalletPaise = input.baseFoodWalletPaise;
  const totalMonthlyFeePaise = fixedChargesPaise + baseFoodWalletPaise;
  const carriedForwardCreditsPaise = input.carriedForwardCreditsPaise;
  const representativeBenefitsPaise = input.representativeBenefitsPaise ?? 0;

  const alloc = calculateCombinedBenefitAllocation({
    baseFoodWalletPaise,
    grossRepBenefitPaise: representativeBenefitsPaise,
    grossReductionCreditPaise: carriedForwardCreditsPaise,
  });

  const totalAvailableWalletPaise = baseFoodWalletPaise;

  const remainingWalletBalancePaise = Math.max(
    0,
    totalAvailableWalletPaise - input.spentFromWalletPaise
  );

  const potentialNextCycleCreditPaise =
    input.pendingReductionDays *
    (input.dailyCreditPerDayPaise ?? REDUCTION_CREDIT_PER_DAY_PAISE);

  return {
    fixedChargesPaise,
    baseFoodWalletPaise,
    totalMonthlyFeePaise,
    carriedForwardCreditsPaise: alloc.appliedReductionCreditPaise,
    representativeBenefitsPaise: alloc.appliedRepBenefitPaise,
    appliedCombinedBenefitPaise: alloc.appliedCombinedBenefitPaise,
    forfeitedExcessPaise: alloc.forfeitedExcessPaise,
    netFoodWalletChargePaise: alloc.netFoodWalletChargePaise,
    totalAvailableWalletPaise,
    remainingWalletBalancePaise,
    spentFromWalletPaise: input.spentFromWalletPaise,
    approvedReductionDays: input.approvedReductionDays,
    pendingReductionDays: input.pendingReductionDays,
    potentialNextCycleCreditPaise,
  };
}

export function calculateReductionCreditPaise(
  days: number,
  dailyRatePaise: number = REDUCTION_CREDIT_PER_DAY_PAISE
): number {
  const safeDays = Math.max(0, Math.floor(days));
  const safeRate = Math.max(0, Math.round(dailyRatePaise));
  return safeDays * safeRate;
}

export function formatINR(
  paise: number,
  options: { showDecimals?: boolean; showSign?: boolean } = {}
): string {
  const { showDecimals = false, showSign = false } = options;
  const sign = paise < 0 ? '-' : showSign && paise > 0 ? '+' : '';
  const absRupees = Math.abs(paise) / PAISE_PER_INR;

  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: showDecimals ? 2 : 0,
  }).format(absRupees);

  return `${sign}₹${formatted}`;
}

export function formatShortDate(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return isoDate;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: PORTAL_TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function formatBillingMonth(billingMonthISO: string): string {
  const match = /^(\d{4})-(\d{2})/.exec(billingMonthISO);
  if (!match) return billingMonthISO;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  }).format(date);
}

export function formatPaymentMethodLabel(method: PaymentMethod | string): string {
  switch (method) {
    case 'razorpay_online':
      return 'Razorpay Online';
    case 'cashfree_online':
      return 'Cashfree Online';
    case 'payu_online':
      return 'PayU Online';
    case 'dynamic_upi_qr':
      return 'Dynamic UPI QR';
    case 'upi_qr':
    case 'upi':
      return 'UPI QR';
    case 'bank_qr':
      return 'Direct Bank QR';
    case 'rep_qr':
      return 'Batch Representative QR';
    case 'cc_qr':
      return 'CC — Central Collection';
    case 'bank_transfer':
      return 'Bank Transfer';
    case 'cash':
      return 'Cash';
    case 'campus_desk':
      return 'Mess Desk';
    case 'other':
      return 'Other Official Mode';
    default:
      return method.replace(/_/g, ' ');
  }
}

export function formatPaymentStatusLabel(
  status: PaymentStatus | MonthlyAccountPaymentStatus | string
): string {
  switch (status) {
    case 'initiated':
      return 'Initiated';
    case 'paid':
    case 'verified':
      return 'Successful';
    case 'partially_paid':
      return 'Partially Paid';
    case 'pending_verification':
      return 'Pending Verification';
    case 'correction_required':
      return 'Correction Required';
    case 'pending':
      return 'Pending';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
    case 'rejected':
      return 'Rejected';
    case 'refunded':
      return 'Refunded';
    case 'partially_refunded':
      return 'Partially Refunded';
    default:
      return status.replace(/_/g, ' ');
  }
}

export function paymentStatusToBadgeTone(
  status: string
): 'approved' | 'pending' | 'rejected' | 'posted' {
  switch (status) {
    case 'paid':
    case 'verified':
    case 'successful':
      return 'approved';
    case 'partially_paid':
    case 'partially_refunded':
    case 'refunded':
    case 'initiated':
      return 'posted';
    case 'pending_verification':
    case 'correction_required':
    case 'pending':
    case 'unpaid':
    case 'requested_by_admin':
    case 'processing':
      return 'pending';
    case 'failed':
    case 'rejected':
    case 'cancelled':
      return 'rejected';
    default:
      return 'posted';
  }
}

export function getEffectivePaymentSnapshot(p: PaymentRecord) {
  return {
    amountPaise: p.effective_amount_paise ?? p.amount_paise,
    component: p.effective_component ?? p.payment_component ?? 'both',
    fixedComponentPaise:
      p.effective_fixed_component_paise ?? p.fixed_component_paise ?? 0,
    walletComponentPaise:
      p.effective_wallet_component_paise ?? p.wallet_component_paise ?? 0,
    method: p.effective_method ?? p.payment_method,
    reference:
      p.effective_reference ??
      p.gateway_payment_id ??
      p.upi_utr ??
      p.payment_reference ??
      p.attempt_reference ??
      null,
    paidAt: p.effective_paid_at ?? p.paid_at ?? p.created_at,
  };
}

export function resolveEffectiveReceipt(
  receipt: PaymentReceiptRecord,
  payments: PaymentRecord[]
): PaymentReceiptRecord {
  const match = payments.find((p) => p.id === receipt.payment_id);
  if (!match || !match.is_corrected) {
    return {
      ...receipt,
      university_name: COMMITTEE_NAME,
      committee_name: receipt.committee_name ?? COMMITTEE_NAME,
      verification_status: receipt.verification_status ?? 'Verified',
    };
  }
  const eff = getEffectivePaymentSnapshot(match);
  return {
    ...receipt,
    university_name: COMMITTEE_NAME,
    committee_name: COMMITTEE_NAME,
    verification_status:
      match.payment_status === 'partially_refunded'
        ? 'Verified (Partially Refunded)'
        : match.payment_status === 'refunded'
        ? 'Refunded'
        : 'Verified (Corrected)',
    amount_paise: eff.amountPaise,
    payment_component: eff.component,
    fixed_component_paise: eff.fixedComponentPaise,
    wallet_component_paise: eff.walletComponentPaise,
    payment_method: eff.method,
    transaction_reference: eff.reference ?? receipt.transaction_reference,
    paid_at: eff.paidAt,
    is_corrected: true,
    verification_token: receipt.verification_token ?? null,
    batch_name_snapshot: receipt.batch_name_snapshot ?? null,
    recipient_label_snapshot: receipt.recipient_label_snapshot ?? null,
    verified_at: receipt.verified_at ?? null,
  };
}

export function formatComponentStatusLabel(
  status: ComponentPaymentStatus | undefined,
  optedOut?: boolean
): string {
  if (optedOut) return 'Opted Out';
  switch (status) {
    case 'paid':
      return 'Paid';
    case 'pending_verification':
      return 'Pending Verification';
    case 'failed':
      return 'Failed';
    default:
      return 'Unpaid';
  }
}

export function isFullCalendarMonthRange(
  fromDateISO: string,
  toDateISO: string
): boolean {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(fromDateISO) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(toDateISO)
  ) {
    return false;
  }
  const [fy, fm, fd] = fromDateISO.split('-').map(Number);
  if (fd !== 1) return false;
  const lastDay = new Date(Date.UTC(fy, fm, 0)).getUTCDate();
  const expectedTo = `${fy}-${String(fm).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return toDateISO === expectedTo;
}

export interface FullMonthOptOutAdjustment {
  fixedChargePaise: number;
  creditOffsetPaise: number;
  fixedRemainingPaise: number;
  signedFixedBalancePaise: number;
  excessCreditCarriedForwardPaise: number;
}

/**
 * Computes fixed-charge adjustment and indefinite excess carry-forward for a
 * full-month food opt-out (preserving ₹1,700 fixed charge base while waiving ₹3,000 wallet).
 */
export function computeFullMonthOptOutAdjustment(params: {
  fixedChargePaise: number;
  eligibleReductionCreditPaise: number;
  carriedInExcessCreditPaise?: number;
}): FullMonthOptOutAdjustment {
  const fixedChargePaise = Math.max(0, Math.round(params.fixedChargePaise));
  const totalOffset =
    Math.max(0, Math.round(params.eligibleReductionCreditPaise)) +
    Math.max(0, Math.round(params.carriedInExcessCreditPaise ?? 0));
  const signedFixedBalancePaise = fixedChargePaise - totalOffset;
  return {
    fixedChargePaise,
    creditOffsetPaise: totalOffset,
    fixedRemainingPaise: Math.max(0, signedFixedBalancePaise),
    signedFixedBalancePaise,
    excessCreditCarriedForwardPaise: Math.max(0, -signedFixedBalancePaise),
  };
}

/**
 * Derives the three strict component payment options (Option A: Fixed Charges,
 * Option B: Food Wallet, Option C: Both Together) with no custom or partial instalment amounts.
 */
export function computeFlexiblePaymentOptions(
  account: MonthlyAccountRecord | null,
  fallbackConfig?: MessFeeConfigurationRecord | null
): FlexiblePaymentOptionView[] {
  const fixedCharge =
    account?.fixed_charge_paise ??
    fallbackConfig?.fixed_charge_paise ??
    MONTHLY_FIXED_CHARGES_PAISE;
  const fixedPayable =
    account?.fixed_payable_paise ??
    Math.max(
      0,
      fixedCharge +
        (account?.admin_fixed_adjustment_paise ?? 0) -
        (account?.fixed_paid_paise ?? 0)
    );
  const baseWallet =
    account?.base_food_wallet_paise ??
    fallbackConfig?.monthly_meal_allocation_paise ??
    BASE_FOOD_WALLET_PAISE;
  const appliedBenefits = Math.min(
    baseWallet,
    (account?.reduction_credit_paise ?? 0) +
      (account?.representative_benefit_paise ?? 0)
  );
  const netWalletCharge = Math.max(
    0,
    baseWallet - appliedBenefits + (account?.admin_wallet_adjustment_paise ?? 0)
  );
  const walletPayable =
    account?.wallet_payable_paise ??
    Math.max(0, netWalletCharge - (account?.wallet_paid_paise ?? 0));

  const fixedStatus: ComponentPaymentStatus =
    account?.fixed_payment_status ??
    (fixedPayable === 0
      ? 'paid'
      : account?.payment_status === 'paid'
      ? 'paid'
      : account?.payment_status === 'pending_verification'
      ? 'pending_verification'
      : account?.payment_status === 'failed'
      ? 'failed'
      : 'unpaid');

  const walletStatus: ComponentPaymentStatus =
    account?.wallet_payment_status ??
    (walletPayable === 0
      ? 'paid'
      : account?.payment_status === 'paid'
      ? 'paid'
      : account?.payment_status === 'pending_verification'
      ? 'pending_verification'
      : account?.payment_status === 'failed'
      ? 'failed'
      : 'unpaid');

  const fixedEligible =
    Boolean(account) &&
    fixedPayable > 0 &&
    fixedStatus !== 'paid' &&
    fixedStatus !== 'pending_verification';

  const walletEligible =
    Boolean(account) &&
    walletPayable > 0 &&
    walletStatus !== 'paid' &&
    walletStatus !== 'pending_verification';

  const bothEligible = fixedEligible && walletEligible;

  return [
    {
      component: 'fixed_only',
      label: 'Option A — Fixed Charges Only',
      description: 'Settle compulsory fixed establishment charges separately.',
      amountPaise: fixedPayable,
      fixedPartPaise: fixedPayable,
      walletPartPaise: 0,
      eligible: fixedEligible,
      statusLabel:
        fixedPayable === 0
          ? 'Paid'
          : formatComponentStatusLabel(fixedStatus),
      disabledReason: !account
        ? 'Monthly billing account is initializing.'
        : fixedPayable === 0
        ? 'Fixed charges are already verified and Paid.'
        : fixedStatus === 'paid'
        ? 'Fixed charges are already verified and Paid.'
        : fixedStatus === 'pending_verification'
        ? 'Fixed charges UPI submission is Pending Verification.'
        : null,
    },
    {
      component: 'wallet_only',
      label: 'Option B — Food Wallet Only',
      description: 'Fund your net monthly dining food wallet separately.',
      amountPaise: walletPayable,
      fixedPartPaise: 0,
      walletPartPaise: walletPayable,
      eligible: walletEligible,
      statusLabel:
        walletPayable === 0 && appliedBenefits >= baseWallet
          ? 'Covered by Benefits (₹0)'
          : formatComponentStatusLabel(walletStatus),
      disabledReason: !account
        ? 'Monthly billing account is initializing.'
        : walletPayable === 0 && appliedBenefits >= baseWallet
        ? 'Food wallet charge is 100% covered by finalized reduction / representative benefits.'
        : walletStatus === 'paid' || walletPayable === 0
        ? 'Food wallet allocation is already verified and Paid.'
        : walletStatus === 'pending_verification'
        ? 'Food wallet UPI submission is Pending Verification.'
        : null,
    },
    {
      component: 'both',
      label: 'Option C — Both Together',
      description: 'Settle Fixed Charges and Net Food Wallet in a single payment.',
      amountPaise: fixedPayable + walletPayable,
      fixedPartPaise: fixedPayable,
      walletPartPaise: walletPayable,
      eligible: bothEligible,
      statusLabel:
        fixedStatus === 'paid' && walletStatus === 'paid'
          ? 'Paid'
          : fixedStatus === 'pending_verification' ||
            walletStatus === 'pending_verification'
          ? 'Pending Verification'
          : fixedStatus === 'paid' || walletStatus === 'paid'
          ? 'Partially Paid'
          : 'Unpaid',
      disabledReason: !account
        ? 'Monthly billing account is initializing.'
        : fixedStatus === 'paid' && walletStatus === 'paid'
        ? 'Both components are already Paid.'
        : walletPayable === 0 && fixedEligible
        ? 'Food wallet is already covered; select Option A — Fixed Charges Only.'
        : fixedStatus === 'paid' || walletStatus === 'paid'
        ? 'One component is already Paid; select the remaining unpaid component above.'
        : fixedStatus === 'pending_verification' ||
          walletStatus === 'pending_verification'
        ? 'A pending UPI submission already covers one or both components.'
        : null,
    },
  ];
}

export interface DateRangeCreditAllocation {
  destinationMonth: string; // YYYY-MM-01
  dayCount: number;
  creditPaise: number;
}

/**
 * Expands [fromDateISO, toDateISO] inclusively into YYYY-MM-DD calendar strings.
 */
export function expandDateRangeInclusive(
  fromDateISO: string,
  toDateISO: string
): string[] {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(fromDateISO) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(toDateISO)
  ) {
    return [];
  }
  const [fy, fm, fd] = fromDateISO.split('-').map(Number);
  const [ty, tm, td] = toDateISO.split('-').map(Number);
  const start = new Date(Date.UTC(fy, fm - 1, fd));
  const end = new Date(Date.UTC(ty, tm - 1, td));
  if (end.getTime() < start.getTime()) return [];

  const diffDays = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  if (diffDays > 62) return [];

  const result: string[] = [];
  for (let i = 0; i < diffDays; i++) {
    const dt = new Date(start);
    dt.setUTCDate(start.getUTCDate() + i);
    result.push(dt.toISOString().slice(0, 10));
  }
  return result;
}

/**
 * Groups selected reduction dates by their next-calendar-month wallet credit destination.
 */
export function groupDatesByCreditDestination(
  datesISO: string[],
  creditPerDayOrResolver:
    | number
    | ((dateISO: string) => number) = REDUCTION_CREDIT_PER_DAY_PAISE
): DateRangeCreditAllocation[] {
  const counts = new Map<string, { dayCount: number; creditPaise: number }>();
  for (const d of datesISO) {
    const dest = resolveCreditDestinationMonth(d);
    const rate =
      typeof creditPerDayOrResolver === 'function'
        ? creditPerDayOrResolver(d)
        : creditPerDayOrResolver;
    const prev = counts.get(dest) ?? { dayCount: 0, creditPaise: 0 };
    counts.set(dest, {
      dayCount: prev.dayCount + 1,
      creditPaise: prev.creditPaise + rate,
    });
  }
  return Array.from(counts.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([destinationMonth, info]) => ({
      destinationMonth,
      dayCount: info.dayCount,
      creditPaise: info.creditPaise,
    }));
}

export function isDateRangeCancellable(
  status: string,
  fromDateISO: string,
  now: Date = new Date()
): boolean {
  if (!['pending', 'approved', 'partially_cancelled'].includes(status)) return false;
  return isDateEligibleForReduction(fromDateISO, now);
}

export function isDateCancellableForStudent(
  status: string,
  requestedDateISO: string,
  settlementStatus?: string,
  now: Date = new Date()
): boolean {
  if (!['pending', 'approved'].includes(status)) return false;
  if (settlementStatus === 'applied') return false;
  return isDateEligibleForReduction(requestedDateISO, now);
}

/**
 * Neutralizes spreadsheet formula injection in CSV exports (OWASP CSV Injection)
 * by prefixing leading '=', '+', '-', '@', tab, or carriage-return characters
 * (even after leading spaces) with a single apostrophe before RFC 4180 quoting.
 */
export function sanitizeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  const trimmedStart = raw.replace(/^ +/, '');
  const neutralized =
    /^[=+\-@\t\r]/.test(raw) || /^[=+\-@\t\r]/.test(trimmedStart)
      ? `'${raw}`
      : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

/**
 * Validates standard UPI VPA format (local@psp), disallowing whitespace or invalid characters.
 */
export function isValidUpiId(rawUpiId: string): boolean {
  const clean = rawUpiId.trim();
  return /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$/.test(clean);
}

/**
 * Builds an NPCI-compatible UPI payment URI kept strictly compact (<= 100 bytes)
 * so qrCode.ts (Versions 2..6 EC M) encodes it deterministically without overflow.
 */
export function buildUpiPaymentUri(params: {
  upiId: string;
  payeeName: string;
  amountPaise: number;
  referenceNote?: string;
}): string {
  const pa = params.upiId.trim();
  const pn = params.payeeName.trim().slice(0, 18) || 'BASEU Mess';
  const am = (Math.max(0, Math.round(params.amountPaise)) / 100).toFixed(2);
  const tn = (params.referenceNote ?? 'BASEU Mess Fee').trim().slice(0, 16);
  const q = new URLSearchParams({ pa, pn, am, cu: 'INR', tn });
  return `upi://pay?${q.toString()}`;
}

export function validatePaymentProofFile(file: {
  name: string;
  type?: string;
  size: number;
}): string | null {
  const maxBytes = 2 * 1024 * 1024;
  if (file.size <= 0) return 'Uploaded file is empty.';
  if (file.size > maxBytes) {
    return 'Proof image must be 2 MB or smaller (JPEG, PNG, or WebP).';
  }
  const cleanName = file.name.trim();
  if (!cleanName || cleanName.includes('..') || cleanName.includes('/') || cleanName.includes('\\')) {
    return 'Invalid file name.';
  }
  const ext = cleanName.split('.').pop()?.toLowerCase() ?? '';
  const allowedExt = ['jpg', 'jpeg', 'png', 'webp'];
  const allowedMime = ['image/jpeg', 'image/png', 'image/webp'];
  if (!allowedExt.includes(ext) && !(file.type && allowedMime.includes(file.type.toLowerCase()))) {
    return 'Unsupported file format. Please upload JPG, PNG, or WebP.';
  }
  return null;
}

export interface ExpandedFinancialDashboardSummary {
  grossVerifiedPaise: number;
  correctionsNetDeltaPaise: number;
  refundsTotalPaise: number;
  netVerifiedPaise: number;
  pendingVerificationPaise: number;
  correctionRequiredCount: number;
  paidStudentsCount: number;
  partiallyPaidStudentsCount: number;
  unpaidStudentsCount: number;
  collectionRatePct: number;
  dailyTrend: Array<{ date: string; amountPaise: number; count: number }>;
  monthlyTrend: Array<{ billingMonth: string; expectedPaise: number; collectedPaise: number }>;
}

export function computeExpandedFinancialOverview(params: {
  billingMonth: string;
  accounts: MonthlyAccountRecord[];
  payments: PaymentRecord[];
  refunds?: Array<{ payment_id?: string; monthly_account_id?: string; refund_amount_paise: number; refund_status: string }>;
}): ExpandedFinancialDashboardSummary {
  const monthAccounts = params.accounts.filter((a) => a.billing_month === params.billingMonth);
  const monthAccountIds = new Set(monthAccounts.map((a) => a.id));
  const monthPayments = params.payments.filter((p) => monthAccountIds.has(p.monthly_account_id));

  const settledPayments = monthPayments.filter((p) =>
    ['verified', 'partially_refunded', 'refunded'].includes(p.payment_status)
  );
  const grossVerifiedPaise = settledPayments.reduce((sum, p) => sum + p.amount_paise, 0);
  const correctionsNetDeltaPaise = settledPayments.reduce(
    (sum, p) => sum + ((p.effective_amount_paise ?? p.amount_paise) - p.amount_paise),
    0
  );
  const paymentIdsInMonth = new Set(monthPayments.map((p) => p.id));
  const refundsTotalPaise = (params.refunds ?? [])
    .filter(
      (r) =>
        r.refund_status === 'successful' &&
        ((r.monthly_account_id && monthAccountIds.has(r.monthly_account_id)) ||
          (r.payment_id && paymentIdsInMonth.has(r.payment_id)))
    )
    .reduce((sum, r) => sum + r.refund_amount_paise, 0);

  const netVerifiedPaise = Math.max(0, grossVerifiedPaise + correctionsNetDeltaPaise - refundsTotalPaise);

  const pendingVerificationPaise = monthPayments
    .filter((p) => p.payment_status === 'pending_verification')
    .reduce((sum, p) => sum + p.amount_paise, 0);
  const correctionRequiredCount = monthPayments.filter(
    (p) => p.payment_status === 'correction_required'
  ).length;

  let paidStudentsCount = 0;
  let partiallyPaidStudentsCount = 0;
  let unpaidStudentsCount = 0;
  let totalExpectedBilledPaise = 0;
  for (const acct of monthAccounts) {
    const netFixed = Math.max(0, acct.fixed_charge_paise + (acct.admin_fixed_adjustment_paise ?? 0));
    const appliedBenefits = Math.min(
      acct.base_food_wallet_paise,
      (acct.reduction_credit_paise ?? 0) + (acct.representative_benefit_paise ?? 0)
    );
    const netWallet = Math.max(
      0,
      acct.base_food_wallet_paise - appliedBenefits + (acct.admin_wallet_adjustment_paise ?? 0)
    );
    totalExpectedBilledPaise += netFixed + netWallet;
    if (acct.payment_status === 'paid') paidStudentsCount += 1;
    else if (acct.payment_status === 'partially_paid') partiallyPaidStudentsCount += 1;
    else unpaidStudentsCount += 1;
  }
  const collectionRatePct =
    totalExpectedBilledPaise > 0
      ? Math.min(100, Math.round((netVerifiedPaise / totalExpectedBilledPaise) * 1000) / 10)
      : 0;

  const dailyMap = new Map<string, { amountPaise: number; count: number }>();
  for (const p of settledPayments) {
    const dt = (p.effective_paid_at ?? p.paid_at ?? p.created_at).slice(0, 10);
    const cur = dailyMap.get(dt) ?? { amountPaise: 0, count: 0 };
    cur.amountPaise += Math.max(0, p.effective_amount_paise ?? p.amount_paise);
    cur.count += 1;
    dailyMap.set(dt, cur);
  }
  const dailyTrend = Array.from(dailyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-14)
    .map(([date, v]) => ({ date, amountPaise: v.amountPaise, count: v.count }));

  const acctByMonth = new Map<string, { expected: number; collected: number }>();
  const acctMonthLookup = new Map<string, string>();
  for (const a of params.accounts) {
    acctMonthLookup.set(a.id, a.billing_month);
    const cur = acctByMonth.get(a.billing_month) ?? { expected: 0, collected: 0 };
    cur.expected += a.amount_payable_paise ?? a.fixed_charge_paise + a.base_food_wallet_paise;
    acctByMonth.set(a.billing_month, cur);
  }
  for (const p of params.payments) {
    if (!['verified', 'partially_refunded'].includes(p.payment_status)) continue;
    const bm = acctMonthLookup.get(p.monthly_account_id);
    if (!bm) continue;
    const cur = acctByMonth.get(bm);
    if (cur) cur.collected += Math.max(0, p.effective_amount_paise ?? p.amount_paise);
  }
  const monthlyTrend = Array.from(acctByMonth.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-6)
    .map(([billingMonth, v]) => ({
      billingMonth,
      expectedPaise: v.expected,
      collectedPaise: v.collected,
    }));

  return {
    grossVerifiedPaise,
    correctionsNetDeltaPaise,
    refundsTotalPaise,
    netVerifiedPaise,
    pendingVerificationPaise,
    correctionRequiredCount,
    paidStudentsCount,
    partiallyPaidStudentsCount,
    unpaidStudentsCount,
    collectionRatePct,
    dailyTrend,
    monthlyTrend,
  };
}
