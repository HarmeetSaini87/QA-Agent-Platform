import OpenAI from 'openai';
import { readAll, SETTINGS } from '../data/store';

export interface LLMConfig {
  enabled:   boolean;
  provider:  string;
  model:     string;
  apiKey:    string;
  baseURL:   string;
  timeoutMs: number;
}

const PROVIDER_BASE_URLS: Record<string, string> = {
  groq:       'https://api.groq.com/openai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  opencode:   'https://opencode.ai/zen/go/v1',
  openai:     'https://api.openai.com/v1',
  gemini:     'https://generativelanguage.googleapis.com/v1beta/openai',
  ollama:     'http://localhost:11434/v1',
  anthropic:  '',
  compatible: '',
};

const PROVIDER_DEFAULT_MODELS: Record<string, string> = {
  groq:       'llama-3.3-70b-versatile',
  openrouter: 'meta-llama/llama-3.3-70b-instruct:free',
  opencode:   'kimi-k2.6',
  openai:     'gpt-4o-mini',
  gemini:     'gemini-2.0-flash',
  anthropic:  'claude-haiku-4-5-20251001',
  ollama:     'llama3.2',
  compatible: 'custom',
};

export function getLLMConfig(): LLMConfig | null {
  const rows = readAll<any>(SETTINGS);
  const settings = rows[0] ?? {};
  const t4 = settings.t4LlmConfig ?? {};
  if (!t4.enabled) return null;
  const provider = t4.provider || 'groq';
  const baseURL  = t4.baseUrl || PROVIDER_BASE_URLS[provider] || '';
  const model    = t4.model   || PROVIDER_DEFAULT_MODELS[provider] || '';
  const apiKey   = t4.apiKey  || '';
  if (!apiKey) return null;
  return { enabled: true, provider, model, baseURL, apiKey, timeoutMs: t4.timeoutMs || 30000 };
}

export function createLLMClient(cfg: LLMConfig): OpenAI {
  const opts: ConstructorParameters<typeof OpenAI>[0] = { apiKey: cfg.apiKey };
  if (cfg.baseURL) opts.baseURL = cfg.baseURL;
  // OpenRouter requires an app name header
  if (cfg.provider === 'openrouter') {
    opts.defaultHeaders = { 'HTTP-Referer': 'https://testforge.local', 'X-Title': 'TestForge Self-Heal' };
  }
  return new OpenAI(opts);
}
