# Phase 0: original image-to-lookup experiment

This directory preserves the feasibility experiment: can Gemini read an identifier
from a picture, request a genuine MCP lookup, and answer using its result?
The sample records and pictures are synthetic. The full original prompt-v2 matrix
passed before relocation; see [the accepted evidence](../../docs/PHASE1B_HANDOFF.md).

Maintained production code now lives in `server/src`, production tests in
`server/test`, and live/diagnostic runners in `scripts`. There is one npm setup at
the repository root. See the [root README](../../README.md) for current setup,
architecture, production entry points and live commands. Earlier commits and
checkpoint handoffs preserve the previous combined-directory setup.

## Files retained here

- `driver.ts`: original Gemini/stdio MCP experiment with prompt v2, call validation
  and bounded execution. The model receives only the synthetic lookup declaration.
- `server.ts`: original stdio fixture server and lookup operation. It imports the
  maintained paper/note registrations for discovery/regression compatibility;
  its note registry remains empty, so writes are denied.
- `lookup-data.json` and `fixtures/`: original nonsensitive records and PNG images.
- `answer-checks.ts` and `answer-checks.test.ts`: regressions for the real wording
  error that confused an empty successful lookup with execution failure.
- `results/`: ignored timestamped JSONL evidence. Existing files were not moved,
  rewritten or deleted, including failures and the actual HTTP 429 observation.

## Current commands

From the repository root after installing root dependencies:

```text
npm run check
npm test
npm run spike:local
npm run spike:model -- --runs=3 --edge-cases
```

The model command requires a privately configured key and available quota in that
terminal. Local checks need neither model credentials nor external searches.
Do not start a second server manually; the driver starts its stdio child.

Direct execution from this directory remains supported:

```text
node driver.ts
node driver.ts --model --runs=3 --edge-cases
```

In Git Bash, use `command node` if a `winpty` alias interferes. npm commands from
this directory also resolve the single root package. There is no separate local
package, lockfile, node_modules or TypeScript configuration to maintain here.
New experiment evidence continues to be written to this directory's `results/`.

The original cases are image-only reading; three success repetitions with LAB-742;
missing LAB-999; and intentional LAB-ERR failure. Expected lookup facts remain test
assertions rather than model input. Treat recorded timings as individual runs,
not benchmarks. Read final suite events before claiming PASS.

Historical milestones: [Phase 0](../../docs/PHASE0_HANDOFF.md),
[paper search](../../docs/PAPER_SEARCH_HANDOFF.md),
[persistent notes](../../docs/PHASE1A_HANDOFF.md),
[agent integration](../../docs/PHASE1B_HANDOFF.md).
