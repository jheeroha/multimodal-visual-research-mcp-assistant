import { GoogleGenAI, FunctionCallingConfigMode } from '@google/genai';
import type { Generate } from './research-agent.ts';

export const researchModel = 'gemini-3.5-flash-lite';

export function validateGeminiKey(apiKey: string | undefined): string {
  if (!apiKey) throw new Error('Set GEMINI_API_KEY privately before live model checks.');
  if (!/^[\x21-\x7e]+$/.test(apiKey)) {
    throw new Error('Invalid API key header format; re-enter the key privately using printable ASCII characters.');
  }
  return apiKey;
}

export function createGeminiGenerate(apiKey: string): Generate {
  validateGeminiKey(apiKey);
  const ai = new GoogleGenAI({ apiKey,
    httpOptions: { baseUrl: 'https://generativelanguage.googleapis.com/', timeout: 20_000, retryOptions: { attempts: 1 } },
  });
  return async ({ contents, declarations, systemInstruction, signal }) => {
    const response = await ai.models.generateContent({
      model: researchModel, contents,
      config: { systemInstruction, temperature: 0, maxOutputTokens: 1536, abortSignal: signal,
        tools: [{ functionDeclarations: declarations }],
        toolConfig: { functionCallingConfig: { mode: FunctionCallingConfigMode.AUTO } },
      },
    });
    const content = response.candidates?.[0]?.content;
    if (!content) throw new Error('No model candidate returned.');
    return { content, usage: response.usageMetadata };
  };
}
