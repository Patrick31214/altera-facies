#!/usr/bin/env node
// A scripted stand-in for the Anthropic Messages API, for the iOS contract and live UI tests only
// (CI and a developer's Mac; never production). The API under test reaches it through
// ANTHROPIC_BASE_URL, which the official SDK reads. Answers are deterministic:
//
// - Voice Clinic (`record_draft` tool offered): a draft with one toxin application on the glabella.
// - Copilot asked to create a stock location ("local", "geladeira", "location"): a proposal for
//   `stock.locations.create` through the engine's propose tool, then a short closing answer.
// - Anything else: a short text answer, streamed in several deltas (realtime streaming is visible).
//
// Every request is kept in memory and listed at GET /__requests (the tests check what the model saw,
// e.g. that patient names were pseudonymised). Usage: node anthropic-double.mjs [port] (default 4319).
import http from 'node:http';

const port = Number(process.argv[2] ?? process.env.ANTHROPIC_DOUBLE_PORT ?? 4319);
const requests = [];
let counter = 0;

function lastUser(messages) {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') return messages[i];
  return null;
}

function textOf(content) {
  if (typeof content === 'string') return content;
  return (content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
}

/** The scripted reply: content blocks and the stop reason. */
function reply(body) {
  const tools = (body.tools ?? []).map((t) => t.name);
  const user = lastUser(body.messages ?? []);
  const content = user?.content;
  const answeredTool = Array.isArray(content) && content.some((b) => b.type === 'tool_result');

  if (tools.includes('record_draft')) {
    return {
      stop: 'tool_use',
      blocks: [
        {
          type: 'tool_use',
          name: 'record_draft',
          input: {
            applications: [
              {
                productKind: 'toxin',
                productName: 'Toxina botulínica',
                region: { id: 'glabella', side: 'midline' },
                quantity: { value: 20, unit: 'U' },
                lotCode: null,
                depth: null,
                technique: null,
              },
            ],
            intercurrences: null,
            returnInDays: 15,
            notes: 'Paciente tolerou bem o procedimento.',
            unparsedFragments: [],
          },
        },
      ],
    };
  }
  if (answeredTool) {
    return { stop: 'end_turn', blocks: [{ type: 'text', text: 'Pronto: a proposta está esperando a sua confirmação. Nada foi feito ainda.' }] };
  }
  const asked = textOf(content);
  const question = asked.toLowerCase();
  if (tools.includes('stock__locations__create') && /(local|geladeira|location|ubicaci)/.test(question)) {
    // The name the person gave after a colon ("…: Geladeira de apoio 3"), so every run proposes a new place.
    const named = /:\s*([^.\n]{2,80})/.exec(asked)?.[1]?.trim();
    const name = named ? named.charAt(0).toUpperCase() + named.slice(1) : 'Geladeira de apoio';
    return {
      stop: 'tool_use',
      blocks: [
        { type: 'text', text: 'Posso propor um novo local de estoque refrigerado. ' },
        {
          type: 'tool_use',
          name: 'stock__locations__create',
          input: { input: { name, refrigerated: true }, rationale: 'Você pediu um local refrigerado para os frascos abertos.' },
        },
      ],
    };
  }
  return { stop: 'end_turn', blocks: [{ type: 'text', text: 'Hoje a agenda está organizada. Posso ajudar com estoque, pacientes ou finanças.' }] };
}

function message(body) {
  const { stop, blocks } = reply(body);
  counter += 1;
  return {
    id: `msg_double_${counter}`,
    type: 'message',
    role: 'assistant',
    model: body.model ?? 'claude-double',
    content: blocks.map((b, i) => (b.type === 'tool_use' ? { ...b, id: `toolu_double_${counter}_${i}` } : b)),
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 120, output_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  };
}

function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
}

function stream(res, msg) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  sse(res, 'message_start', { message: { ...msg, content: [], stop_reason: null, usage: { ...msg.usage, output_tokens: 1 } } });
  msg.content.forEach((block, index) => {
    if (block.type === 'text') {
      sse(res, 'content_block_start', { index, content_block: { type: 'text', text: '' } });
      // Several deltas, so streaming to the realtime channel is observable.
      const words = block.text.match(/\S+\s*/g) ?? [block.text];
      for (const w of words) sse(res, 'content_block_delta', { index, delta: { type: 'text_delta', text: w } });
    } else {
      sse(res, 'content_block_start', { index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } });
      sse(res, 'content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
    }
    sse(res, 'content_block_stop', { index });
  });
  sse(res, 'message_delta', { delta: { stop_reason: msg.stop_reason, stop_sequence: null }, usage: { output_tokens: msg.usage.output_tokens } });
  sse(res, 'message_stop', {});
  res.end();
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://double');
  if (req.method === 'GET' && url.pathname === '/__requests') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(requests));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/__health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
    return;
  }
  if (req.method !== 'POST' || url.pathname !== '/v1/messages') {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: `${req.method} ${url.pathname}` } }));
    return;
  }
  let raw = '';
  req.setEncoding('utf8');
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'invalid JSON' } }));
      return;
    }
    // The SDK sends the key as x-api-key or as an Authorization bearer, depending on its version.
    if (!req.headers['x-api-key'] && !req.headers.authorization) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'API key missing' } }));
      return;
    }
    requests.push({ at: new Date().toISOString(), tools: (body.tools ?? []).map((t) => t.name), messages: body.messages, system: body.system });
    if (requests.length > 500) requests.shift();
    const msg = message(body);
    if (body.stream) stream(res, msg);
    else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(msg));
    }
  });
});

server.listen(port, '127.0.0.1', () => console.log(`anthropic double on http://127.0.0.1:${port}`));
