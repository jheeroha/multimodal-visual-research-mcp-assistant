import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelFailureDetails } from '../src/agent/model-error.ts';

test('model diagnostics classify failures without copying sensitive payloads', () => {
  const canary = 'SYNTHETIC-PRIVATE-CANARY';
  for (const [error, category] of [
    [new TypeError(`Cannot convert ${canary} to a ByteString`), 'INVALID_HEADER'],
    [new TypeError(`fetch failed ${canary}`, { cause: { code: 'ENOTFOUND' } }), 'NETWORK_ERROR'],
    [new Error(canary, { cause: new AggregateError([{ code: 'EPERM', message: canary }]) }), 'NETWORK_ERROR'],
    [new Error(`timeout ${canary}`), 'REQUEST_TIMEOUT'],
    [{ status: 403, message: canary, body: canary }, 'HTTP_ERROR'],
    [{ name: canary, message: canary, cause: { code: canary }, status: canary }, 'UNKNOWN'],
  ] as const) {
    const result = modelFailureDetails(error);
    assert.equal(result.category, category);
    assert.ok(!JSON.stringify(result).includes(canary));
  }
  assert.equal(modelFailureDetails(new Error('Synthetic outer', {
    cause: new AggregateError([{ code: 'EPERM' }]),
  })).causeCode, 'EPERM');
});
