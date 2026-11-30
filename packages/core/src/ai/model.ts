import Anthropic from '@anthropic-ai/sdk';
import { AppError } from '../errors';

/**
 * The AI model behind the engine: Claude through the Anthropic API. The engine (./engine.ts)
 * owns the tool loop, permissions, metering and minimisation; this interface is one model
 * call, streamed. `AnthropicModelClient` is the real one; tests use a scripted fake.
 */
export interface AiUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

export interface AiModelRequest {
  readonly model?: string;
  readonly system: Anthropic.TextBlockParam[];
  readonly tools: Anthropic.Tool[];
  readonly messages: Anthropic.MessageParam[];
  readonly maxTokens: number;
  readonly effort: 'low' | 'medium' | 'high';
  /** Streamed text as it is generated. */
  readonly onText?: (delta: string) => void;
  readonly signal?: AbortSignal;
}

export interface AiModelResponse {
  readonly model: string;
  readonly content: Anthropic.ContentBlock[];
  readonly stopReason: string | null;
  readonly usage: AiUsage;
}

export interface AiModelClient {
  /** False when no API key is configured: AI features answer `ai_unavailable` (never faked). */
  readonly configured: boolean;
  readonly defaultModel: string;
  create(request: AiModelRequest): Promise<AiModelResponse>;
}

export const DEFAULT_AI_MODEL = 'claude-opus-5-5';

export class NotConfiguredAiClient implements AiModelClient {
  readonly configured = false;
  readonly defaultModel = DEFAULT_AI_MODEL;
  create(): Promise<AiModelResponse> {
    return Promise.reject(new AppError('ai_unavailable', { details: { reason: 'not_configured' } }));
  }
}

export interface AnthropicClientOptions {
  readonly apiKey: string;
  readonly model?: string;
  readonly baseURL?: string;
  /** Server-side refusal fallback (on by default): a declined request is re-run on a fallback model. */
  readonly refusalFallback?: boolean;
  readonly timeoutMs?: number;
}

export class AnthropicModelClient implements AiModelClient {
  readonly configured = true;
  readonly defaultModel: string;
  private readonly client: Anthropic;
  private readonly fallback: boolean;

  constructor(options: AnthropicClientOptions) {
    this.client = new Anthropic({ apiKey: options.apiKey, ...(options.baseURL ? { baseURL: options.baseURL } : {}), timeout: options.timeoutMs ?? 120_000, maxRetries: 2 });
    this.defaultModel = options.model ?? DEFAULT_AI_MODEL;
    this.fallback = options.refusalFallback ?? true;
  }

  async create(request: AiModelRequest): Promise<AiModelResponse> {
    try {
      const stream = this.client.beta.messages.stream(
        {
          model: request.model ?? this.defaultModel,
          max_tokens: request.maxTokens,
          system: request.system,
          tools: request.tools as Anthropic.Beta.BetaTool[],
          messages: request.messages as Anthropic.Beta.BetaMessageParam[],
          output_config: { effort: request.effort },
          ...(this.fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
        },
        { ...(request.signal ? { signal: request.signal } : {}) },
      );
      if (request.onText) stream.on('text', (delta) => request.onText?.(delta));
      const message = await stream.finalMessage();
      return {
        model: message.model,
        content: message.content as unknown as Anthropic.ContentBlock[],
        stopReason: message.stop_reason,
        usage: {
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
          cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
        },
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (error instanceof Anthropic.RateLimitError) throw new AppError('ai_unavailable', { details: { reason: 'rate_limited' }, cause: error });
      if (error instanceof Anthropic.AuthenticationError) throw new AppError('ai_unavailable', { details: { reason: 'authentication' }, cause: error });
      if (error instanceof Anthropic.BadRequestError) throw new AppError('ai_refused', { details: { reason: 'bad_request' }, cause: error });
      if (error instanceof Anthropic.APIError) throw new AppError('ai_unavailable', { details: { reason: `status_${String(error.status)}` }, cause: error });
      throw new AppError('ai_unavailable', { details: { reason: 'connection' }, cause: error });
    }
  }
}

/** A scripted model for tests: each call pops the next response (or computes it from the request). */
export class ScriptedAiClient implements AiModelClient {
  readonly configured = true;
  readonly defaultModel = 'scripted-model';
  readonly requests: AiModelRequest[] = [];
  constructor(private readonly script: ((req: AiModelRequest, n: number) => Partial<AiModelResponse> & { content: Anthropic.ContentBlock[] })[] = []) {}
  push(step: (req: AiModelRequest, n: number) => Partial<AiModelResponse> & { content: Anthropic.ContentBlock[] }): this {
    this.script.push(step);
    return this;
  }
  async create(request: AiModelRequest): Promise<AiModelResponse> {
    this.requests.push(request);
    const step = this.script.shift();
    if (!step) throw new AppError('ai_unavailable', { details: { reason: 'script_exhausted' } });
    const out = step(request, this.requests.length);
    for (const b of out.content) if (b.type === 'text') request.onText?.(b.text);
    return {
      model: out.model ?? this.defaultModel,
      content: out.content,
      stopReason: out.stopReason ?? (out.content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn'),
      usage: out.usage ?? { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
    };
  }
}
