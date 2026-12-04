import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  applyManualAdjustment,
  applyPaymentToInvoice,
  buildMonthlyRentLock,
  canVoidInvoice,
  centsToMoney,
  computeFinancialSummary,
  positiveMoneyToCents,
  signedMoneyToCents,
} from '../src/server/financeRules.ts';
import { evaluateTenantAuthorization } from '../src/server/auth.ts';
import { roleHasCapability } from '../src/shared/rbac.ts';

let passed = 0;

function runSuite(name: string, fn: () => void) {
  try {
    fn();
    passed += 1;
  } catch (err) {
    console.error(`FAIL [${name}]:`, err);
    process.exitCode = 1;
    throw err;
  }
}

// 1. Exact BigInt cent-precision arithmetic & partial/full payment allocation
runSuite('Exact Cent Accounting, Partial/Full Payments & Overpayment Rejection', () => {
  // Classic IEEE-754 trap: 0.10 + 0.20 must equal exact 0.30
  assert.equal(centsToMoney((positiveMoneyToCents('0.10') ?? 0n) + (positiveMoneyToCents('0.20') ?? 0n)), '0.30');
  assert.equal(signedMoneyToCents('-450.75'), -45075n);
  assert.equal(centsToMoney(-45075n), '-450.75');

  // Partial payment
  const partial = applyPaymentToInvoice({
    invoiceStatus: 'unpaid',
    totalAmount: '12500.50',
    currentPaidAmount: '0.00',
    paymentAmount: '4500.25',
  });
  assert.equal(partial.valid, true);
  assert.equal(partial.newPaidAmount, '4500.25');
  assert.equal(partial.newBalanceDue, '8000.25');
  assert.equal(partial.newStatus, 'partial');

  // Overpayment by 0.01 must be strictly rejected
  const overpay = applyPaymentToInvoice({
    invoiceStatus: 'partial',
    totalAmount: '12500.50',
    currentPaidAmount: '4500.25',
    paymentAmount: '8000.26',
  });
  assert.equal(overpay.valid, false);
  assert.equal(overpay.code, 'PAYMENT_EXCEEDS_BALANCE');

  // Exact settlement completes invoice
  const settle = applyPaymentToInvoice({
    invoiceStatus: 'partial',
    totalAmount: '12500.50',
    currentPaidAmount: '4500.25',
    paymentAmount: '8000.25',
  });
  assert.equal(settle.valid, true);
  assert.equal(settle.newPaidAmount, '12500.50');
  assert.equal(settle.newBalanceDue, '0.00');
  assert.equal(settle.newStatus, 'paid');

  // Already paid or voided invoices cannot accept payments
  const alreadyPaid = applyPaymentToInvoice({
    invoiceStatus: 'paid',
    totalAmount: '12500.50',
    currentPaidAmount: '12500.50',
    paymentAmount: '1.00',
  });
  assert.equal(alreadyPaid.valid, false);
  assert.equal(alreadyPaid.code, 'INVOICE_ALREADY_PAID');

  const voidPay = applyPaymentToInvoice({
    invoiceStatus: 'void',
    totalAmount: '12500.50',
    currentPaidAmount: '0.00',
    paymentAmount: '100.00',
  });
  assert.equal(voidPay.valid, false);
  assert.equal(voidPay.code, 'INVOICE_VOIDED');
});

// 2. Strictly manual invoice adjustments (zero automatic late fees; protects paid & non-negative invariants)
runSuite('Manual Invoice Adjustments Protect Paid Floor & Non-Negative Totals', () => {
  // Manual charge increases total & balance
  const charge = applyManualAdjustment({
    invoiceStatus: 'unpaid',
    baseAmount: '10000.00',
    currentAdjustmentAmount: '0.00',
    paidAmount: '0.00',
    adjustmentType: 'manual_charge',
    amount: '750.00',
  });
  assert.equal(charge.valid, true);
  assert.equal(charge.signedDelta, '750.00');
  assert.equal(charge.newAdjustmentAmount, '750.00');
  assert.equal(charge.newTotalAmount, '10750.00');
  assert.equal(charge.newBalanceDue, '10750.00');
  assert.equal(charge.newStatus, 'unpaid');

  // Manual discount reduces total & can settle remaining balance cleanly
  const discountSettle = applyManualAdjustment({
    invoiceStatus: 'partial',
    baseAmount: '10000.00',
    currentAdjustmentAmount: '0.00',
    paidAmount: '9000.00',
    adjustmentType: 'manual_discount',
    amount: '1000.00',
  });
  assert.equal(discountSettle.valid, true);
  assert.equal(discountSettle.signedDelta, '-1000.00');
  assert.equal(discountSettle.newTotalAmount, '9000.00');
  assert.equal(discountSettle.newBalanceDue, '0.00');
  assert.equal(discountSettle.newStatus, 'paid');

  // Cannot reduce total below amount already paid
  const belowPaid = applyManualAdjustment({
    invoiceStatus: 'partial',
    baseAmount: '10000.00',
    currentAdjustmentAmount: '0.00',
    paidAmount: '9000.00',
    adjustmentType: 'manual_credit',
    amount: '1000.01',
  });
  assert.equal(belowPaid.valid, false);
  assert.equal(belowPaid.code, 'ADJUSTMENT_BELOW_PAID_AMOUNT');

  // Cannot reduce total below 0.00
  const negativeTotal = applyManualAdjustment({
    invoiceStatus: 'unpaid',
    baseAmount: '500.00',
    currentAdjustmentAmount: '0.00',
    paidAmount: '0.00',
    adjustmentType: 'manual_discount',
    amount: '500.01',
  });
  assert.equal(negativeTotal.valid, false);
  assert.equal(negativeTotal.code, 'NEGATIVE_INVOICE_TOTAL');

  // Voided invoices cannot be adjusted
  const voidAdj = applyManualAdjustment({
    invoiceStatus: 'void',
    baseAmount: '500.00',
    currentAdjustmentAmount: '0.00',
    paidAmount: '0.00',
    adjustmentType: 'manual_charge',
    amount: '50.00',
  });
  assert.equal(voidAdj.valid, false);
  assert.equal(voidAdj.code, 'INVOICE_VOIDED');
});

// 3. Paid-invoice void protection vs unpaid void eligibility
runSuite('Void Protection Blocks Partially or Fully Paid Invoices', () => {
  assert.equal(canVoidInvoice({ invoiceStatus: 'unpaid', paidAmount: '0.00' }).allowed, true);

  const partialVoid = canVoidInvoice({ invoiceStatus: 'partial', paidAmount: '100.00' });
  assert.equal(partialVoid.allowed, false);
  assert.equal(partialVoid.code, 'CANNOT_VOID_PAID_INVOICE');

  const paidVoid = canVoidInvoice({ invoiceStatus: 'paid', paidAmount: '10000.00' });
  assert.equal(paidVoid.allowed, false);
  assert.equal(paidVoid.code, 'CANNOT_VOID_PAID_INVOICE');

  const doubleVoid = canVoidInvoice({ invoiceStatus: 'void', paidAmount: '0.00' });
  assert.equal(doubleVoid.allowed, false);
  assert.equal(doubleVoid.code, 'ALREADY_VOID');
});

// 4. Financial summary reconciliation & deterministic monthly rent lock keys
runSuite('Financial Summary Reconciliation & Monthly Rent Idempotency Keys', () => {
  const orgId = crypto.randomUUID();
  const resA = crypto.randomUUID();
  const resB = crypto.randomUUID();

  assert.equal(
    buildMonthlyRentLock(orgId, resA, '2026-12'),
    `${orgId}:${resA}:2026-12`
  );
  assert.notEqual(
    buildMonthlyRentLock(orgId, resA, '2026-12'),
    buildMonthlyRentLock(orgId, resB, '2026-12')
  );
  assert.notEqual(
    buildMonthlyRentLock(orgId, resA, '2026-12'),
    buildMonthlyRentLock(orgId, resA, '2027-01')
  );

  const summary = computeFinancialSummary(
    [
      // Paid on time
      {
        status: 'paid',
        dueDate: '2026-11-10',
        totalAmount: '12000.00',
        paidAmount: '12000.00',
        balanceDue: '0.00',
      },
      // Partial and overdue
      {
        status: 'partial',
        dueDate: '2026-11-15',
        totalAmount: '10000.00',
        paidAmount: '4000.50',
        balanceDue: '5999.50',
      },
      // Unpaid and not yet due
      {
        status: 'unpaid',
        dueDate: '2026-12-20',
        totalAmount: '8500.25',
        paidAmount: '0.00',
        balanceDue: '8500.25',
      },
      // Voided invoice — MUST be excluded from all totals
      {
        status: 'void',
        dueDate: '2026-10-01',
        totalAmount: '99999.00',
        paidAmount: '0.00',
        balanceDue: '99999.00',
      },
    ],
    [
      { status: 'approved', amount: '6250.75' },
      { status: 'recorded', amount: '1249.25' },
      // Voided expense — MUST be excluded
      { status: 'voided', amount: '50000.00' },
    ],
    '2026-12-03'
  );

  assert.equal(summary.activeInvoiceCount, 3);
  assert.equal(summary.paidInvoiceCount, 1);
  assert.equal(summary.totalInvoiced, '30500.25');
  assert.equal(summary.totalCollected, '16000.50');
  assert.equal(summary.totalReceivables, '14499.75');
  assert.equal(summary.overdueInvoiceCount, 1);
  assert.equal(summary.overdueBalance, '5999.50');
  assert.equal(summary.expenseCount, 2);
  assert.equal(summary.totalExpenses, '7500.00');
  assert.equal(summary.netOperatingSurplus, '8500.50');
});

// 5. Phase 4 RBAC Matrix & Guardian Expense / Staff Boundary Enforcement
runSuite('Phase 4 RBAC Capabilities & Guardian Financial Isolation', () => {
  const orgA = crypto.randomUUID();
  const branchA1 = crypto.randomUUID();

  // Owner & Manager have full financial & expense control
  for (const role of ['organization_owner', 'manager'] as const) {
    assert.equal(roleHasCapability(role, 'finance:read'), true);
    assert.equal(roleHasCapability(role, 'finance:manage'), true);
    assert.equal(roleHasCapability(role, 'payment:record'), true);
    assert.equal(roleHasCapability(role, 'expense:read'), true);
    assert.equal(roleHasCapability(role, 'expense:manage'), true);
  }

  // Warden can read invoices & record payments, but CANNOT adjust/void invoices or touch expenses
  assert.equal(roleHasCapability('warden', 'finance:read'), true);
  assert.equal(roleHasCapability('warden', 'payment:record'), true);
  assert.equal(roleHasCapability('warden', 'finance:manage'), false);
  assert.equal(roleHasCapability('warden', 'expense:read'), false);
  assert.equal(roleHasCapability('warden', 'expense:manage'), false);

  // Kitchen Staff has zero financial access
  assert.equal(roleHasCapability('kitchen_staff', 'finance:read'), false);
  assert.equal(roleHasCapability('kitchen_staff', 'payment:record'), false);
  assert.equal(roleHasCapability('kitchen_staff', 'expense:read'), false);

  // Resident has self-scoped finance:read only (cannot manage invoices, record payments, or view expenses)
  assert.equal(roleHasCapability('resident', 'finance:read'), true);
  assert.equal(roleHasCapability('resident', 'finance:manage'), false);
  assert.equal(roleHasCapability('resident', 'payment:record'), false);
  assert.equal(roleHasCapability('resident', 'expense:read'), false);

  // Guardian has finance:guardian_read ONLY — zero operating expenses, zero invoice/payment mutation
  assert.equal(roleHasCapability('guardian', 'finance:guardian_read'), true);
  assert.equal(roleHasCapability('guardian', 'finance:read'), false);
  assert.equal(roleHasCapability('guardian', 'finance:manage'), false);
  assert.equal(roleHasCapability('guardian', 'payment:record'), false);
  assert.equal(roleHasCapability('guardian', 'expense:read'), false);
  assert.equal(roleHasCapability('guardian', 'expense:manage'), false);

  const guardianExpenseCheck = evaluateTenantAuthorization({
    isPlatformSuperAdmin: false,
    memberships: [
      {
        organizationId: orgA,
        role: 'guardian',
        status: 'active',
        branchIds: [branchA1],
      },
    ],
    targetOrganizationId: orgA,
    capability: 'expense:read',
    targetBranchId: branchA1,
  });
  assert.equal(guardianExpenseCheck.allowed, false);
});

console.log(`ALL ${passed} PHASE 4 FINANCIAL OPERATIONS, IDEMPOTENCY & RBAC TEST SUITES PASSED (0 failures).`);
