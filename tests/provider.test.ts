import { describe, expect, it } from 'vitest';
import { checkKeyForAddress, isLoopbackUrl, maskKey, normalizeBaseUrl, readModelList } from '@/lib/provider';

describe('provider base URL rules', () => {
  it('accepts an ordinary provider endpoint', () => {
    expect(normalizeBaseUrl('https://api.openai.com/v1')).toEqual({ ok: true, url: 'https://api.openai.com/v1' });
    expect(normalizeBaseUrl('https://openrouter.ai/api/v1/')).toEqual({ ok: true, url: 'https://openrouter.ai/api/v1' });
  });

  it('accepts a URL pasted straight from documentation', () => {
    // People copy the full endpoint far more often than the base.
    const result = normalizeBaseUrl('https://api.groq.com/openai/v1/chat/completions');
    expect(result).toEqual({ ok: true, url: 'https://api.groq.com/openai/v1' });
  });

  it('refuses plain http anywhere but this machine', () => {
    // The key travels in a header; http would expose it at every hop.
    expect(normalizeBaseUrl('http://api.example.com/v1').ok).toBe(false);
    expect(normalizeBaseUrl('http://localhost:11434/v1')).toEqual({ ok: true, url: 'http://localhost:11434/v1' });
    expect(normalizeBaseUrl('http://127.0.0.1:1234/v1').ok).toBe(true);
  });

  it('refuses addresses inside a private network', () => {
    // Choosing where the server sends a request is server-side request forgery.
    // The classic target is a cloud metadata endpoint; any listener that simply
    // records the Authorization header works just as well for the attacker.
    for (const url of [
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5/v1',
      'https://192.168.1.10/v1',
      'https://172.16.4.4/v1',
      'https://printer.local/v1',
      'https://vault.internal/v1',
    ]) {
      expect(normalizeBaseUrl(url).ok, url).toBe(false);
    }
  });

  it('refuses credentials smuggled into the URL', () => {
    expect(normalizeBaseUrl('https://user:secret@api.example.com/v1').ok).toBe(false);
  });

  it('refuses anything that is not http or https', () => {
    for (const url of ['ftp://api.example.com', 'file:///etc/passwd', 'javascript:alert(1)']) {
      expect(normalizeBaseUrl(url).ok, url).toBe(false);
    }
  });

  it('explains the refusal instead of just saying no', () => {
    const result = normalizeBaseUrl('http://api.example.com/v1');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/https/i);
  });
});

describe('key masking', () => {
  it('shows enough to recognise a key and not enough to use it', () => {
    const masked = maskKey('provider-abcdefghijklmnopqrstuvwxyz0123');
    expect(masked).toBe('prov••••0123');
    expect(masked).not.toContain('efghij');
  });

  it('reveals nothing at all from a short key', () => {
    expect(maskKey('sk-123')).toBe('••••');
  });
});

describe('a key is required everywhere except on this machine', () => {
  const realKey = 'r'.repeat(24);

  it('knows the loopback addresses and nothing else', () => {
    for (const url of ['http://localhost:11434/v1', 'http://127.0.0.1:11434/v1', 'http://[::1]:11434/v1', 'https://LOCALHOST/v1']) {
      expect(isLoopbackUrl(url), url).toBe(true);
    }
    for (const url of ['https://ollama.com/v1', 'https://localhost.example.com/v1', 'http://127.0.0.2:11434', 'not a url']) {
      expect(isLoopbackUrl(url), url).toBe(false);
    }
  });

  it('lets a provider on this machine go without a key', () => {
    expect(checkKeyForAddress('http://localhost:11434/v1', '')).toEqual({ ok: true });
    expect(checkKeyForAddress('http://127.0.0.1:11434/v1', '   ')).toEqual({ ok: true });
  });

  it('asks for a key everywhere else, Ollama cloud included', () => {
    for (const url of ['https://ollama.com/v1', 'https://api.openai.com/v1']) {
      const check = checkKeyForAddress(url, '');
      expect(check.ok, url).toBe(false);
      expect(!check.ok && check.reason).toMatch(/Only a provider running on this computer/);
    }
  });

  it('refuses a key too short to be real, even on this machine', () => {
    expect(checkKeyForAddress('http://localhost:11434/v1', 'abc').ok).toBe(false);
    expect(checkKeyForAddress('https://api.openai.com/v1', 'abc').ok).toBe(false);
  });

  it('accepts a real key anywhere', () => {
    expect(checkKeyForAddress('https://api.openai.com/v1', realKey)).toEqual({ ok: true });
    expect(checkKeyForAddress('http://localhost:11434/v1', realKey)).toEqual({ ok: true });
  });

  it('shows a keyless connection as having no key', () => {
    expect(maskKey('')).toBe('No key');
  });
});

describe('model list — providers disagree about the envelope', () => {
  it('reads the OpenAI shape', () => {
    const models = readModelList({ data: [{ id: 'gpt-5' }, { id: 'gpt-4o' }] });
    expect(models.map((m) => m.id)).toEqual(['gpt-4o', 'gpt-5']);
  });

  it('reads a bare array and a models key', () => {
    expect(readModelList(['a', 'b']).map((m) => m.id)).toEqual(['a', 'b']);
    expect(readModelList({ models: [{ id: 'c' }] }).map((m) => m.id)).toEqual(['c']);
  });

  it('prefers a human name when the provider gives one', () => {
    const [model] = readModelList({ data: [{ id: 'meta/llama-4', name: 'Llama 4' }] });
    expect(model).toEqual({ id: 'meta/llama-4', label: 'Llama 4' });
  });

  it('reads the display name in the shape Anthropic lists models', () => {
    const [model] = readModelList({ data: [{ type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }], has_more: false });
    expect(model).toEqual({ id: 'claude-opus-5-5', label: 'Claude Opus 5.5' });
  });

  // The list is stored in D1 as this function's output and read back with it,
  // so the names have to survive the round trip.
  it('keeps the names when it reads back a list it produced', () => {
    const stored = JSON.parse(JSON.stringify(readModelList({ data: [{ id: 'meta/llama-4', name: 'Llama 4' }, { id: 'plain' }] })));
    expect(readModelList(stored)).toEqual([{ id: 'meta/llama-4', label: 'Llama 4' }, { id: 'plain', label: 'plain' }]);
  });

  it('drops duplicates and empty entries instead of passing them on', () => {
    const models = readModelList({ data: [{ id: 'a' }, { id: 'a' }, { id: '  ' }, {}, null] });
    expect(models.map((m) => m.id)).toEqual(['a']);
  });

  it('survives a response that is not a list at all', () => {
    for (const payload of [null, undefined, 'nope', { error: 'unauthorized' }]) {
      expect(readModelList(payload)).toEqual([]);
    }
  });
});
