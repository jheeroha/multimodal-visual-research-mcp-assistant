import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkMissingRecordAnswer } from './answer-checks.ts';

test('rejects the actual model answer that called an empty lookup a failure', () => {
  const observedAnswer = 'The sample identifier shown in the image is **LAB-999**. ' +
    'When looking up this identifier in the synthetic test dataset, the record ' +
    'was not found (the lookup failed).';
  assert.throws(() => checkMissingRecordAnswer(observedAnswer), /lookup succeeded/);
});

test('accepts an answer that distinguishes no match from execution failure', () => {
  checkMissingRecordAnswer(
    'The lookup completed successfully, but no matching record was found for LAB-999.',
  );
});
