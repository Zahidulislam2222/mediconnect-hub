import { describe, expect, it } from 'vitest';
import { isRefillAwaitingPayment, payableBillFrom, prescriptionBillsPath, pharmacyRoutes, pickupFrom, prescriptionsFrom, refillAcknowledged, refillDenialFrom } from '@/lib/pharmacy-contract';

const bill = { billId: 'test-bill', referenceId: 'test-rx', patientId: 'test-patient', amount: 12.34, status: 'PENDING' };
const response = (changes = {}, outer = {}) => ({ currency: 'USD', transactions: [{ ...bill, ...changes }], ...outer });
describe('Pharmacy boundary contracts', () => {
  it('uses the authoritative bill amount', () => expect(payableBillFrom(response(), 'test-rx', 'test-patient').amount).toBe(12.34));
  it.each([
    { patientId: 'test-other' }, { referenceId: 'test-other' }, { amount: 0 }, { amount: -1 },
    { amount: Infinity }, { amount: 1.001 }, { amount: Number.MAX_SAFE_INTEGER },
    { amount: 'invalid' }, { status: 'PAID' }, { status: 'PROCESSING' }, { status: 'UNKNOWN' },
    { paymentAttemptId: 'test-attempt' }, { reviewReason: 'TEST_REVIEW' }, { status: 'FAILED', paymentIntentId: 'test-intent', reviewReason: 'TEST_REVIEW' }, { billId: '' },
  ])('rejects an unsafe bill %j', changes => expect(() => payableBillFrom(response(changes), 'test-rx', 'test-patient')).toThrow());
  it.each([
    { currency: 'EUR' }, { currency: undefined }, { lastEvaluatedKey: { billId: 'test-next' } },
    { transactions: [] }, { transactions: [bill, { ...bill, billId: 'test-second' }] },
  ])('rejects ambiguous/incomplete billing %j', outer => expect(() => payableBillFrom(response({}, outer), 'test-rx', 'test-patient')).toThrow());
  // D-40: a denied refill leaves a CANCELLED bill with the same reference; the next refill must still be payable.
  it.each(['PAID', 'CANCELLED', 'REFUNDED', 'PARTIALLY_REFUNDED'])('is not confused by an earlier %s bill, but still refuses two open ones', status => {
    const old = { ...bill, billId: 'test-old', status };
    expect(payableBillFrom(response({}, { transactions: [old, bill] }), 'test-rx', 'test-patient').billId).toBe('test-bill');
    expect(() => payableBillFrom(response({}, { transactions: [old] }), 'test-rx', 'test-patient')).toThrow();
    expect(() => payableBillFrom(response({}, { transactions: [old, bill, { ...bill, billId: 'test-second', status: 'FAILED' }] }), 'test-rx', 'test-patient')).toThrow('AMBIGUOUS_BILL');
  });
  it('ignores a previous paid bill when identifying the single new bill', () => {
    const data = response({}, { transactions: [{ ...bill, billId: 'test-old', status: 'PAID' }, bill] });
    expect(payableBillFrom(data, 'test-rx', 'test-patient').billId).toBe('test-bill');
  });
  it.each([null, [], {}, { qrPayload: 12 }, { qrPayload: 'PICKUP-test-other' }, { qrPayload: ' PICKUP-test-rx' }])('rejects invalid pickup payload %j', payload => expect(() => pickupFrom(payload, 'test-rx')).toThrow());
  it('preserves the exact response token', () => expect(pickupFrom({ qrPayload: 'PICKUP-test-rx' }, 'test-rx')).toBe('PICKUP-test-rx'));
  it('requires the actual refill acknowledgement', () => {
    expect(refillAcknowledged({ message: 'Refill authorized' })).toBe(true);
    expect(refillAcknowledged({ success: true })).toBe(false);
  });
  it('rejects duplicated and malformed prescriptions', () => {
    const rx = { prescriptionId: 'test-rx', medication: 'Test medication', status: 'ISSUED' };
    expect(() => prescriptionsFrom({ prescriptions: [rx, rx] })).toThrow();
    expect(() => prescriptionsFrom({ prescriptions: [{ ...rx, medication: null }] })).toThrow();
  });
  it('accepts only the confirmed denial of the same prescription (T3-12)', () => {
    expect(pharmacyRoutes.denyRefill).toBe('/pharmacy/deny-refill');
    expect(refillDenialFrom({ status: 'DISPENSED', prescriptionId: 'test-rx', message: 'ok' }, 'test-rx').status).toBe('DISPENSED');
    for (const value of [null, {}, { status: 'DISPENSED' }, { status: 'DISPENSED', prescriptionId: 'test-other' },
      { status: 'PENDING', prescriptionId: 'test-rx' }, { status: 'CANCELLED', prescriptionId: 'test-rx' }]) {
      expect(() => refillDenialFrom(value, 'test-rx')).toThrow();
    }
    expect(isRefillAwaitingPayment('PENDING')).toBe(true);
    expect(['REFILL_REQUESTED', 'ISSUED', 'DISPENSED', undefined].some(isRefillAwaitingPayment)).toBe(false);
  });
});

// D-35: the service returns every bill of one prescription; an older release ignores the parameter and pages all bills.
describe('bills of one prescription', () => {
  it('asks for them by reference', () => expect(prescriptionBillsPath('rx/1 &a', 'test-patient')).toBe('/billing?patientId=test-patient&referenceId=rx%2F1+%26a'));
  const row = (referenceId: string) => ({ billId: `bill-${referenceId}`, referenceId, patientId: 'test-patient', amount: 12.5, status: 'FAILED' });
  it('still filters, for a service that ignores the reference', () =>
    expect(payableBillFrom({ currency: 'USD', transactions: [row('other-rx'), row('test-rx')] }, 'test-rx', 'test-patient').billId).toBe('bill-test-rx'));
  it('still refuses a list that was cut', () =>
    expect(() => payableBillFrom({ currency: 'USD', transactions: [row('test-rx')], lastEvaluatedKey: { billId: 'x' } }, 'test-rx', 'test-patient')).toThrow('INCOMPLETE_BILLING'));
});
