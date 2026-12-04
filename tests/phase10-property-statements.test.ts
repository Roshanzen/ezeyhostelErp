import assert from 'node:assert/strict';
import {
  auditServerOpenApiParity,
  extractExpressRoutePairsFromSource,
  findOpenApiRouteGaps,
} from '../src/server/contractParity.ts';
import {
  applyManualAdjustment,
  applyPaymentToInvoice,
} from '../src/server/financeRules.ts';
import {
  normalizeDecimalMoney,
  validateRoomCapacityResize,
} from '../src/server/hostelRules.ts';
import { OPENAPI_V1_SPEC } from '../src/server/openapi.ts';

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (error) {
    console.error(`FAIL: ${name}`);
    throw error;
  }
}

runTest('OpenAPI v1.10.0 achieves 100% parity across every live Express endpoint', () => {
  assert.equal(OPENAPI_V1_SPEC.info.version, '1.10.0');
  const parity = auditServerOpenApiParity(
    OPENAPI_V1_SPEC.paths as unknown as Record<string, Record<string, unknown>>
  );
  assert.ok(
    parity.totalLiveRoutes >= 102,
    `Expected at least 102 live routes, found ${parity.totalLiveRoutes}`
  );
  assert.equal(
    parity.missingRoutes.length,
    0,
    `Undocumented routes found: ${parity.missingRoutes
      .map((r) => `${r.method.toUpperCase()} ${r.path} (${r.file})`)
      .join(', ')}`
  );
});

runTest('contractParity extracts Express :param syntax into OpenAPI {param} paths accurately', () => {
  const sample = `
    hostelRouter.patch('/categories/:categoryId', handler);
    hostelRouter.patch('/buildings/:buildingId', handler);
    router.get('/docs/openapi.json', handler);
  `;
  const descriptors = extractExpressRoutePairsFromSource(sample, 'sample.ts');
  assert.equal(descriptors.length, 3);
  assert.equal(descriptors[0]?.path, '/categories/{categoryId}');
  assert.equal(descriptors[1]?.method, 'patch');

  const gapReport = findOpenApiRouteGaps(descriptors, {
    '/categories/{categoryId}': { patch: {} },
    '/buildings/{buildingId}': { get: {} },
  });
  assert.equal(gapReport.missingRoutes.length, 2);
});

runTest('Room resize guard blocks capacity shrink below existing bed count & validates Decimal money', () => {
  const shrinkBlocked = validateRoomCapacityResize(4, 3);
  assert.equal(shrinkBlocked.valid, false);
  assert.equal(shrinkBlocked.code, 'CAPACITY_BELOW_EXISTING_BEDS');

  const invalidCap = validateRoomCapacityResize(1, 0);
  assert.equal(invalidCap.valid, false);
  assert.equal(invalidCap.code, 'INVALID_CAPACITY');

  const validExpand = validateRoomCapacityResize(4, 6);
  assert.equal(validExpand.valid, true);

  assert.equal(normalizeDecimalMoney('12500.5'), '12500.50');
  assert.equal(normalizeDecimalMoney('-100.00'), null);
});

runTest('Itemized invoice statement totals preserve base + manual adjustments - paid = balanceDue', () => {
  const withDiscount = applyManualAdjustment({
    invoiceStatus: 'unpaid',
    baseAmount: '15000.00',
    currentAdjustmentAmount: '0.00',
    paidAmount: '0.00',
    adjustmentType: 'manual_discount',
    amount: '1500.50',
  });
  assert.equal(withDiscount.valid, true);
  assert.equal(withDiscount.newAdjustmentAmount, '-1500.50');
  assert.equal(withDiscount.newTotalAmount, '13499.50');
  assert.equal(withDiscount.newBalanceDue, '13499.50');

  const partialPay = applyPaymentToInvoice({
    invoiceStatus: 'unpaid',
    totalAmount: withDiscount.newTotalAmount!,
    currentPaidAmount: '0.00',
    paymentAmount: '5000.25',
  });
  assert.equal(partialPay.valid, true);
  assert.equal(partialPay.newPaidAmount, '5000.25');
  assert.equal(partialPay.newBalanceDue, '8499.25');
});

console.log('\nAll Phase 10 property edits, printable statements & OpenAPI parity tests passed.');
