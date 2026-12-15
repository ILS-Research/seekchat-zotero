import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apiBase, OpenAiClient, thinkingFields } from '../src/core/llm/openai-client';
import { setLocale } from '../src/i18n';

setLocale('de');

type Call = { url: string; init: any };

/** Replaces fetch for one test: each call gets the next response; returns the calls made. */
async function withFetch(responses: (() => Response)[], fn: (calls: Call[]) => Promise<void>): Promise<void> {
  const calls: Call[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: any) => {
    calls.push({ url, init });
    const next = responses[calls.length - 1];
    if (!next) throw new Error(`unexpected fetch #${calls.length}`);
    return next();
  }) as any;
  try {
    await fn(calls);
  } finally {
    globalThis.fetch = orig;
  }
}

/** A streaming body delivered in the given chunks (split mid-line on purpose by the callers). */
function stream(chunks: string[], status = 200): () => Response {
  return () => new Response(new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(new TextEncoder().encode(ch));
      c.close();
    },
  }), { status });
}

const LOCAL = { baseUrl: 'http://127.0.0.1:11434', allowedRemoteHosts: [] };
const req = { model: 'm', messages: [{ role: 'user' as const, content: 'q' }], temperature: 0.2, maxTokens: 100 };

test('only the OpenAI interface: a bare server gets /v1, a URL with a path is kept; never num_ctx', async () => {
  assert.equal(apiBase('http://127.0.0.1:11434'), 'http://127.0.0.1:11434/v1');
  assert.equal(apiBase('https://ollama.ils.local/'), 'https://ollama.ils.local/v1');
  assert.equal(apiBase('https://llm.ils.local/v1/'), 'https://llm.ils.local/v1');
  assert.equal(apiBase('https://proxy.ils.local/openai/v1'), 'https://proxy.ils.local/openai/v1');
  await withFetch([stream(['data: {"choices":[{"delta":{"content":"Hal"}}]}\n\ndata: {"choi', 'ces":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n\n'])], async (calls) => {
    const deltas: string[] = [];
    assert.equal(await new OpenAiClient(LOCAL).streamChat(req, (d) => deltas.push(d)), 'Hallo');
    assert.deepEqual(deltas, ['Hal', 'lo']);
    assert.equal(calls[0].url, 'http://127.0.0.1:11434/v1/chat/completions');
    assert.equal(calls[0].init.redirect, 'error');
    const body = JSON.parse(calls[0].init.body);
    assert.ok(!JSON.stringify(body).includes('num_ctx') && !('options' in body), 'no context size, no Ollama options');
    assert.equal(body.max_tokens, 100);
  });
});

test('window: /v1/models first (vLLM max_model_len), else Ollama read-only via /api/show + /api/ps, else nothing', async () => {
  await withFetch([() => Response.json({ data: [{ id: 'm', max_model_len: 40960 }] })], async (calls) => {
    assert.deepEqual(await new OpenAiClient(LOCAL).modelInfo('m'), { configuredContext: 40960 });
    assert.equal(calls.length, 1);
  });
  await withFetch([
    () => Response.json({ data: [{ id: 'a' }] }),
    () => Response.json({ parameters: 'num_ctx 32768\nnum_predict 4096', model_info: { 'qwen3.context_length': 131072 } }),
    () => Response.json({ models: [{ name: 'a:latest', model: 'a:latest', context_length: 65536 }] }),
  ], async (calls) => {
    const c = new OpenAiClient({ ...LOCAL, baseUrl: 'http://127.0.0.1:11434/v1' });
    assert.deepEqual(await c.modelInfo('a'), { configuredContext: 32768, numPredict: 4096, maxContext: 131072, ollama: true, loadedContext: 65536 });
    assert.deepEqual(calls.map((x) => x.url), ['http://127.0.0.1:11434/v1/models', 'http://127.0.0.1:11434/api/show', 'http://127.0.0.1:11434/api/ps']);
    assert.equal(calls[1].init.method, 'POST');
    assert.equal(JSON.parse(calls[1].init.body).model, 'a');
  });
  await withFetch([() => Response.json({ data: [{ id: 'a' }] }), () => new Response('not found', { status: 404 })], async () => {
    assert.deepEqual(await new OpenAiClient(LOCAL).modelInfo('a'), {});
  });
  // LiteLLM in front of vLLM: max_input_tokens when Ollama does not know the model.
  await withFetch([() => Response.json({ data: [{ id: 'q', max_input_tokens: 196608 }] }), () => new Response('not found', { status: 404 })], async () => {
    assert.deepEqual(await new OpenAiClient(LOCAL).modelInfo('q'), { configuredContext: 196608 });
  });
  // LiteLLM in front of Ollama: Ollama's answer wins over the model maximum in max_input_tokens.
  await withFetch([
    () => Response.json({ data: [{ id: 'g', max_input_tokens: 262144 }] }),
    () => Response.json({ parameters: 'num_ctx 131072' }),
    () => Response.json({ models: [] }),
  ], async () => {
    assert.equal((await new OpenAiClient(LOCAL).modelInfo('g')).configuredContext, 131072);
  });
});

test('thinking switch: Ollama reasoning_effort and template kwargs; dropped once on HTTP 400 about it', async () => {
  assert.deepEqual(thinkingFields(undefined), {});
  assert.deepEqual(thinkingFields(false), { reasoning_effort: 'none', chat_template_kwargs: { enable_thinking: false } });
  assert.deepEqual(thinkingFields(true), { chat_template_kwargs: { enable_thinking: true } });
  const ok = stream(['data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n']);
  const think = { ...req, model: 'nothink-model', think: false };
  await withFetch([() => new Response('{"error":{"message":"unsupported reasoning_effort"}}', { status: 400 }), ok, ok], async (calls) => {
    const c = new OpenAiClient(LOCAL);
    assert.equal(await c.streamChat(think, () => {}), 'hi');
    assert.equal(await c.streamChat(think, () => {}), 'hi');
    const bodies = calls.map((x) => JSON.parse(x.init.body));
    assert.equal(bodies[0].reasoning_effort, 'none');
    assert.ok(!('reasoning_effort' in bodies[1]) && !('reasoning_effort' in bodies[2]), 'remembered for the server and model');
  });
  await withFetch([() => new Response('{"error":{"message":"model qwen3-thinking not found"}}', { status: 404 })], async (calls) => {
    await assert.rejects(new OpenAiClient(LOCAL).streamChat({ ...req, model: 'qwen3-thinking', think: false }, () => {}), /HTTP 404/);
    assert.equal(calls.length, 1, 'no retry');
  });
});

test('OpenAI: SSE deltas, [DONE] ends, bearer key, /v1 prefix kept', async () => {
  await withFetch([stream([
    'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n: keep-alive\ndata: {"choi',
    'ces":[{"delta":{"content":" du"}}]}\n\ndata: [DONE]\n\ndata: {"choices":[{"delta":{"content":"X"}}]}\n',
  ])], async (calls) => {
    const c = new OpenAiClient({ baseUrl: 'https://llm.ils.local/v1/', apiKey: 'sk', allowedRemoteHosts: ['llm.ils.local'] });
    assert.equal(await c.streamChat(req, () => {}), 'Hi du');
    assert.equal(calls[0].url, 'https://llm.ils.local/v1/chat/completions');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer sk');
    assert.equal(JSON.parse(calls[0].init.body).max_tokens, 100);
  });
});

test('OpenAI: error event in the stream, HTTP error, context from /models', async () => {
  await withFetch([stream(['data: {"error":{"message":"rate limited"}}\n'])], async () => {
    await assert.rejects(new OpenAiClient(LOCAL).streamChat(req, () => {}), /rate limited/);
  });
  await withFetch([() => new Response('{"error":{"message":"bad key"}}', { status: 401 })], async () => {
    await assert.rejects(new OpenAiClient(LOCAL).listModels(), /HTTP 401: bad key/);
  });
  await withFetch([() => Response.json({ data: [{ id: 'm', max_model_len: 40960 }, { id: 'n' }] })], async () => {
    assert.deepEqual(await new OpenAiClient(LOCAL).modelInfo('m'), { configuredContext: 40960 });
  });
});

test('host guard and https rule stop the request before fetch', async () => {
  await withFetch([], async (calls) => {
    await assert.rejects(new OpenAiClient({ baseUrl: 'http://evil.example', allowedRemoteHosts: [] }).listModels(), { code: 'HOST_REJECTED' });
    await assert.rejects(new OpenAiClient({ baseUrl: 'http://llm.ils.local/v1', apiKey: 'sk', allowedRemoteHosts: ['llm.ils.local'] }).listModels(), { code: 'HOST_REJECTED' });
    assert.equal(calls.length, 0);
  });
});

test('HTTP 5xx before streaming is tried once more; 4xx and a second 5xx are not', async () => {
  const ok = stream(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n']);
  const e500 = () => new Response('{"error":{"message":"XML syntax error on line 3: unexpected EOF"}}', { status: 500 });
  await withFetch([e500, ok], async (calls) => {
    assert.equal(await new OpenAiClient(LOCAL).streamChat(req, () => {}), 'ok');
    assert.equal(calls.length, 2);
  });
  await withFetch([e500, e500], async (calls) => {
    await assert.rejects(new OpenAiClient(LOCAL).streamChat(req, () => {}), /HTTP 500: XML syntax error/);
    assert.equal(calls.length, 2, 'only one repeat');
  });
  await withFetch([() => new Response('{"error":{"message":"bad"}}', { status: 404 })], async (calls) => {
    await assert.rejects(new OpenAiClient(LOCAL).streamChat(req, () => {}), /HTTP 404/);
    assert.equal(calls.length, 1);
  });
});

test('end_user: plain name or hash, only with a name', async () => {
  const { endUserValue, isStatsHost } = await import('../src/core/llm/end-user');
  assert.equal(isStatsHost('https://ollama.ils.local'), true);
  assert.equal(isStatsHost('https://ollama.ils.local:443/v1'), true);
  assert.equal(isStatsHost('https://other.example'), false);
  assert.equal(await endUserValue('Jane', true), 'Jane');
  assert.match((await endUserValue('Jane', false))!, /^[0-9a-f]{64}$/);
  assert.equal(await endUserValue('  ', true), undefined);
});

test('chat body carries the user (OpenAI `user` field), plain or hashed; none without the option', async () => {
  const ok = () => stream(['data: {"choices":[{"delta":{"content":"x"}}]}\n\ndata: [DONE]\n\n']);
  await withFetch([ok(), ok(), ok()], async (calls) => {
    await new OpenAiClient({ ...LOCAL, endUser: { name: 'Jane', plain: true } }).streamChat(req, () => {});
    await new OpenAiClient({ ...LOCAL, endUser: { name: 'Jane', plain: false } }).streamChat(req, () => {});
    await new OpenAiClient(LOCAL).streamChat(req, () => {});
    const bodies = calls.map((c) => JSON.parse(c.init.body));
    assert.equal(bodies[0].user, 'Jane');
    assert.match(bodies[1].user, /^[0-9a-f]{64}$/);
    assert.ok(!('user' in bodies[2]) && !('end_user' in bodies[2]));
  });
});

test('User-Agent names SeekChatZot once the version is set', async () => {
  const { setUserAgent } = await import('../src/core/llm/http');
  setUserAgent('1.2.3');
  try {
    await withFetch([() => Response.json({ data: [] }), () => Response.json({ data: [] })], async (calls) => {
      await new OpenAiClient(LOCAL).listModels();
      assert.equal(calls[0].init.headers['User-Agent'], 'SeekChatZot/1.2.3');
      setUserAgent('1.2.3', 'e2e');
      await new OpenAiClient(LOCAL).listModels();
      assert.equal(calls[1].init.headers['User-Agent'], 'SeekChatZot/1.2.3 (e2e)');
    });
  } finally {
    setUserAgent('');
  }
});
