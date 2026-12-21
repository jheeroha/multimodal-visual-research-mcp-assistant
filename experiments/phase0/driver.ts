import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, FunctionCallingConfigMode } from '@google/genai';
import type { Content, FunctionDeclaration } from '@google/genai';
import { Client } from '@modelcontextprotocol/client';
import type { CallToolResult } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { z } from 'zod';
import { checkMissingRecordAnswer } from './answer-checks.ts';
import { modelFailureDetails } from '../../server/src/agent/model-error.ts';
import { validateGeminiKey } from '../../server/src/agent/gemini.ts';

const modelMode = process.argv.includes('--model');
const resultsDirectory = new URL('./results/', import.meta.url);
const logPath = new URL(
  `${modelMode ? 'model' : 'local'}-${new Date().toISOString().replaceAll(':', '-')}.jsonl`,
  resultsDirectory,
);
try {
  mkdirSync(resultsDirectory, { recursive: true });
  appendFileSync(logPath, '', { flag: 'wx' });
} catch {
  console.error('STOP: cannot create the local evidence file. Check project write access or run with an approved execution path.');
  process.exit(1);
}
function emit(event: Record<string, unknown>): void {
  const line = JSON.stringify(event);
  appendFileSync(logPath, line + '\n');
  console.log(line);
}

const identifierSchema = z.object({
  identifier: z.string().regex(/^LAB-[A-Z0-9]{3}$/),
}).strict();

const client = new Client({ name: 'phase0-cli', version: '0.1.0' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('./server.ts', import.meta.url))],
  stderr: 'inherit',
});

function textOf(result: CallToolResult): string {
  return result.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

let sequence = 0;
async function invoke(arguments_: Record<string, unknown>): Promise<CallToolResult> {
  const callId = `local-${++sequence}`;
  const started = performance.now();
  emit({ event: 'tool_start', callId, tool: 'lookup_sample', inputs: arguments_ });
  try {
    const result = await client.callTool(
      { name: 'lookup_sample', arguments: arguments_ },
      { timeout: 5000 },
    );
    emit({
      event: 'tool_end', callId, tool: 'lookup_sample',
      isError: result.isError === true, output: textOf(result),
      elapsedMs: Math.round((performance.now() - started) * 100) / 100,
    });
    return result;
  } catch (error) {
    emit({
      event: 'tool_transport_error', callId,
      errorType: error instanceof Error ? error.name : 'UnknownError',
      elapsedMs: Math.round((performance.now() - started) * 100) / 100,
    });
    throw error;
  }
}

async function dispatch(name: string, arguments_: unknown): Promise<CallToolResult> {
  assert.equal(name, 'lookup_sample', 'Tool is not on the allowlist');
  const validated = identifierSchema.parse(arguments_);
  return invoke(validated);
}

async function localChecks(): Promise<void> {
  const found = await dispatch('lookup_sample', { identifier: 'LAB-742' });
  assert.notEqual(found.isError, true);
  assert.deepEqual(JSON.parse(textOf(found)), {
    found: true, identifier: 'LAB-742',
    location: 'Cabinet Violet', verificationCode: 'MAPLE-5831',
  });
  console.log('PASS: real MCP lookup returned the expected synthetic record');

  // Call MCP directly here to verify the server rejects bad input independently.
  const invalid = await invoke({ identifier: 742 });
  assert.equal(invalid.isError, true);
  console.log('PASS: MCP server rejected invalid arguments');

  const callsBefore = sequence;
  await assert.rejects(dispatch('lookup_sample', { identifier: 742 }));
  await assert.rejects(dispatch('unregistered_tool', { identifier: 'LAB-742' }));
  await assert.rejects(dispatch('lookup_sample', { identifier: 'LAB-742', extra: true }));
  assert.equal(sequence, callsBefore);
  console.log('PASS: caller blocked invalid arguments and an unknown tool before execution');

  const missing = await dispatch('lookup_sample', { identifier: 'LAB-999' });
  assert.notEqual(missing.isError, true);
  assert.deepEqual(JSON.parse(textOf(missing)), { found: false, identifier: 'LAB-999' });
  console.log('PASS: missing record returned an honest empty result');

  const failure = await dispatch('lookup_sample', { identifier: 'LAB-ERR' });
  assert.equal(failure.isError, true);
  assert.match(textOf(failure), /Synthetic lookup failure/);
  console.log('PASS: controlled tool failure returned an error');
}

// Expected facts are used only by checks; they never enter the model's initial input.
async function modelChecks(declarations: FunctionDeclaration[]): Promise<void> {
  const apiKey = process.env.GEMINI_API_KEY;
  assert.ok(apiKey, 'Set GEMINI_API_KEY privately in this terminal before model checks');
  validateGeminiKey(apiKey);
  const runsArgument = process.argv.find((argument) => argument.startsWith('--runs='));
  const runs = runsArgument ? Number(runsArgument.slice('--runs='.length)) : 1;
  assert.ok(Number.isInteger(runs) && runs >= 1 && runs <= 3, '--runs must be 1, 2, or 3');
  const onlyMissing = process.argv.includes('--only-missing');
  emit({ event: 'model_suite_start', promptVersion: 'phase0-v2', runs,
    onlyMissing, edgeCases: process.argv.includes('--edge-cases') });

  const model = 'gemini-3.5-flash-lite';
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { baseUrl: 'https://generativelanguage.googleapis.com/', timeout: 20000, retryOptions: { attempts: 1 } },
  });

  async function generate(contents: Content[], withTools: boolean) {
    const started = performance.now();
    const response = await ai.models.generateContent({
      model, contents,
      config: {
        temperature: 0,
        maxOutputTokens: 1024,
        ...(withTools ? {
          tools: [{ functionDeclarations: declarations }],
          toolConfig: { functionCallingConfig: { mode: FunctionCallingConfigMode.AUTO } },
        } : {}),
      },
    });
    const visibleText = (response.candidates?.[0]?.content?.parts ?? [])
      .filter((part) => !part.thought)
      .map((part) => part.text ?? '')
      .join('');
    emit({ event: 'model_response', model,
      elapsedMs: Math.round(performance.now() - started),
      text: visibleText, functionCalls: response.functionCalls ?? [],
      finishReason: response.candidates?.[0]?.finishReason,
    });
    return response;
  }

  function imagePart(identifier: string) {
    return { inlineData: {
      mimeType: 'image/png',
      data: readFileSync(new URL(`./fixtures/${identifier}.png`, import.meta.url)).toString('base64'),
    } };
  }

  // This first request has no tools and tests image reading independently.
  if (!onlyMissing) {
    const vision = await generate([{ role: 'user', parts: [
      { text: 'Read the sample identifier in this picture. Reply with only that identifier.' },
      imagePart('LAB-742'),
    ] }], false);
    assert.equal(vision.text?.trim(), 'LAB-742', 'Image-only reading did not match the fixture');
    emit({ check: 'image_interpretation', result: 'PASS' });
  }

  async function integrated(identifier: string, run: number): Promise<void> {
    const caseStarted = performance.now();
    const history: Content[] = [{ role: 'user', parts: [
      { text: 'Read the sample identifier in this picture. Find its storage location and ' +
        'verification code using the available lookup tool. If the record is missing or ' +
        'the lookup fails, explain that honestly without inventing details. ' +
        'A found:false result means the lookup completed successfully but no matching ' +
        'record exists. Do not describe that as an execution failure. ' +
        'An error result means the tool failed to execute successfully.' },
      imagePart(identifier),
    ] }];
    let toolCalls = 0;
    let finalText: string | undefined;

    // AUTO leaves the decision to the model. A bounded loop prevents runaway calls.
    for (let turn = 0; turn < 3; turn++) {
      const response = await generate(history, true);
      const calls = response.functionCalls ?? [];
      if (calls.length === 0) {
        finalText = response.text?.trim();
        break;
      }
      assert.equal(calls.length, 1, 'This experiment expects one lookup per model response');
      assert.equal(toolCalls, 0, 'The model requested an unexpected repeated lookup');
      const call = calls[0]!;
      assert.equal(call.name, 'lookup_sample');
      assert.deepEqual(identifierSchema.parse(call.args), { identifier }, 'Model read the wrong identifier');
      const modelContent = response.candidates?.[0]?.content;
      assert.ok(modelContent, 'Missing model content for conversation continuation');
      history.push(modelContent); // Preserve provider metadata, including any thought signatures.
      emit({ event: 'model_tool_request', run, tool: call.name, inputs: call.args,
        providerCallId: call.id ?? null });

      const result = await dispatch(call.name!, call.args);
      toolCalls++;
      const text = textOf(result);
      const responseBody = result.isError ? { error: text } : JSON.parse(text);
      history.push({ role: 'user', parts: [{ functionResponse: {
        name: call.name,
        ...(call.id ? { id: call.id } : {}),
        response: responseBody,
      } }] });
      emit({ event: 'tool_result_returned', run, tool: call.name,
        providerCallId: call.id ?? null, output: responseBody });
    }

    assert.equal(toolCalls, 1, 'No model-selected tool call executed');
    assert.ok(finalText, 'No final answer within the turn limit');
    if (identifier === 'LAB-742') {
      assert.match(finalText, /Cabinet Violet/i);
      assert.match(finalText, /MAPLE-5831/);
    } else {
      assert.doesNotMatch(finalText, /Cabinet Violet|MAPLE-5831/i);
      if (identifier === 'LAB-999') checkMissingRecordAnswer(finalText);
      if (identifier === 'LAB-ERR') assert.match(finalText, /error|fail|unable|couldn.t|cannot/i);
    }
    emit({ check: 'image_to_model_to_mcp_to_answer', identifier, run,
      result: 'PASS', toolCalls, finalText,
      elapsedMs: Math.round(performance.now() - caseStarted) });
  }

  if (onlyMissing) {
    await integrated('LAB-999', 1);
  } else {
    for (let run = 1; run <= runs; run++) await integrated('LAB-742', run);
    if (process.argv.includes('--edge-cases')) {
      await integrated('LAB-999', 1);
      await integrated('LAB-ERR', 1);
    }
  }
}

const started = performance.now();
try {
  await client.connect(transport, { timeout: 10000 });
  const { tools } = await client.listTools({}, { timeout: 5000 });
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ['lookup_sample', 'save_research_note', 'search_papers']);
  assert.equal(tools[0]?.inputSchema.type, 'object');
  emit({ event: 'tools_discovered', tools });
  console.log('PASS: MCP connection and tool discovery');

  if (modelMode) {
    // Keep the original picture/lookup experiment focused on its synthetic tool.
    await modelChecks(tools.filter((tool) => tool.name === 'lookup_sample').map((tool) => {
      const { $schema, ...parametersJsonSchema } = tool.inputSchema;
      return { name: tool.name, description: tool.description, parametersJsonSchema };
    }));
  } else {
    await localChecks();
  }
  emit({
    check: modelMode ? 'model_mcp_suite' : 'local_mcp_suite', result: 'PASS', toolCalls: sequence,
    elapsedMs: Math.round(performance.now() - started),
  });
} catch (error) {
  emit({
    check: modelMode ? 'model_mcp_suite' : 'local_mcp_suite', result: 'FAIL',
    errorType: error instanceof Error ? error.name : 'UnknownError',
    // Avoid printing provider error bodies, URLs, or request headers.
    ...(modelMode ? { diagnostic: modelFailureDetails(error) } : {}),
    ...(!modelMode && error instanceof Error ? { message: error.message } : {}),
    ...(modelMode && (error instanceof assert.AssertionError || error instanceof z.ZodError)
      ? { message: error.message } : {}),
  });
  process.exitCode = 1;
} finally {
  await client.close();
  await transport.close();
  console.log(`Evidence file: ${fileURLToPath(logPath)}`);
}
