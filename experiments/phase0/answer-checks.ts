import assert from 'node:assert/strict';

// A narrow wording check for this experiment, not a general correctness judge.
export function checkMissingRecordAnswer(text: string): void {
  assert.match(text, /not found|no (?:matching )?record|couldn.t find|cannot find|not (?:in|available)|missing/i);
  assert.doesNotMatch(
    text,
    /\b(?:lookup|search|tool|request)\s+(?:has\s+)?failed\b|\b(?:lookup|tool)\s+(?:error|failure)\b/i,
    'The lookup succeeded with no match; do not describe it as an execution failure',
  );
}
