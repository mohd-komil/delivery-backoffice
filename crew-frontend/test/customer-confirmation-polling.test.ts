import assert from 'node:assert/strict';
import test from 'node:test';
import { visitAwaitingCustomerConfirmation, routeAwaitingCustomerConfirmation } from '../src/shared/api/confirmation-polling';
import { pollWhileVisible } from '../src/shared/api/visible-polling';

void test('confirmation refresh only applies to booked visits still waiting for the customer', () => {
  assert.equal(visitAwaitingCustomerConfirmation({ status: 'booked', confirmationStatus: 'awaiting_customer_confirmation' }), true);
  for (const status of ['in_progress', 'completed', 'cancelled', 'failed'] as const) {
    assert.equal(visitAwaitingCustomerConfirmation({ status, confirmationStatus: 'awaiting_customer_confirmation' }), false);
  }
  assert.equal(visitAwaitingCustomerConfirmation({ status: 'booked', confirmationStatus: 'customer_confirmed' }), false);
  assert.equal(visitAwaitingCustomerConfirmation({ status: 'booked', confirmationStatus: null }), false);
  assert.equal(routeAwaitingCustomerConfirmation({ status: 'returned', stops: [] }), false);
});

void test('visible confirmation polling waits five seconds, stops in background and disposes without leaks', (context) => {
  context.mock.timers.enable({ apis: ['setInterval'] });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const document = new EventTarget();
  let visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { get: () => visibility });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
  let calls = 0;
  const dispose = pollWhileVisible(() => { calls += 1; return Promise.resolve(); }, 5000);
  try {
    context.mock.timers.tick(4999); assert.equal(calls, 0);
    context.mock.timers.tick(1); assert.equal(calls, 1);
    visibility = 'hidden'; document.dispatchEvent(new Event('visibilitychange'));
    context.mock.timers.tick(20000); assert.equal(calls, 1, 'Hidden apps do not send polling requests');
    visibility = 'visible'; document.dispatchEvent(new Event('visibilitychange'));
    context.mock.timers.tick(5000); assert.equal(calls, 2);
    dispose();
    context.mock.timers.tick(10000); assert.equal(calls, 2, 'Unmount cancels the timer');
    document.dispatchEvent(new Event('visibilitychange'));
    context.mock.timers.tick(10000); assert.equal(calls, 2, 'Unmount removes the visibility listener');
  } finally {
    dispose();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
    context.mock.timers.reset();
  }
});
