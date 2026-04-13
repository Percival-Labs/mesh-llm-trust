/**
 * Transparent HTTP Proxy
 *
 * Sits between clients and mesh-llm (9338 → 9337).
 * Passes through requests unchanged, captures behavioral traces.
 * Supports both streaming and non-streaming responses.
 */

import type { Config } from './types.js';
import { emitTrace, pushRecent, type TraceData } from './tracer.js';
import { recordTrace, recordHeartbeat } from './scorer.js';

let config: Config;
let meshBaseUrl: string;
let mgmtBaseUrl: string;
let statusInterval: ReturnType<typeof setInterval>;

export function startProxy(cfg: Config): ReturnType<typeof Bun.serve> {
  config = cfg;
  meshBaseUrl = `http://${config.meshLlmHost}:${config.meshLlmPort}`;
  mgmtBaseUrl = `http://${config.meshLlmHost}:${config.meshMgmtPort}`;

  // Poll mesh-llm status for node discovery
  statusInterval = setInterval(pollStatus, 30_000);
  pollStatus(); // initial check

  const server = Bun.serve({
    port: config.proxyPort,
    async fetch(req) {
      return handleRequest(req);
    },
  });

  return server;
}

export function stopProxy() {
  clearInterval(statusInterval);
}

// -- Request Classification --

function classifyRequest(messages: Array<{ role: string; content: string }>): 'chat' | 'code' | 'reasoning' {
  const text = messages.map(m => m.content ?? '').join(' ').toLowerCase();
  if (/```|function |class |import |def |const |let |var |=>/.test(text)) return 'code';
  if (/reason|think|step by step|analyze|explain why|proof|derive/.test(text)) return 'reasoning';
  return 'chat';
}

// -- Request Handler --

async function handleRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const targetUrl = `${meshBaseUrl}${url.pathname}${url.search}`;

  // For non-inference endpoints, simple passthrough
  if (!url.pathname.includes('/v1/chat/completions')) {
    try {
      const resp = await fetch(targetUrl, {
        method: req.method,
        headers: req.headers,
        body: req.body,
      });
      return new Response(resp.body, {
        status: resp.status,
        headers: resp.headers,
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: 'mesh-llm unreachable' }), { status: 502 });
    }
  }

  // Inference endpoint — capture behavioral trace
  const tStart = Date.now();
  let body: any;
  let rawBody: string | undefined;

  try {
    rawBody = await req.text();
    body = JSON.parse(rawBody);
  } catch {
    body = {};
  }

  const isStream = body.stream === true;
  const classification = classifyRequest(body.messages ?? []);
  const nodeId = 'mesh'; // default; updated by status polling if available

  try {
    const resp = await fetch(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawBody,
    });

    const tTtfb = Date.now() - tStart;

    if (isStream) {
      return handleStreamingResponse(resp, tStart, tTtfb, body, classification, nodeId);
    }

    // Non-streaming: read full response
    const respBody = await resp.text();
    const tTotal = Date.now() - tStart;

    let parsed: any = {};
    try { parsed = JSON.parse(respBody); } catch { /* ignore */ }

    const traceData: TraceData = {
      latency_ttfb_ms: tTtfb,
      latency_total_ms: tTotal,
      tokens_prompt: parsed.usage?.prompt_tokens ?? 0,
      tokens_completion: parsed.usage?.completion_tokens ?? 0,
      model_claimed: parsed.model ?? body.model ?? 'unknown',
      success: resp.status >= 200 && resp.status < 400,
      error_message: resp.status >= 400 ? (parsed.error?.message ?? resp.statusText) : undefined,
      request_classification: classification,
      node_id: nodeId,
      stream: false,
    };

    const trace = emitTrace(traceData);
    pushRecent(trace);
    recordTrace(trace);

    return new Response(respBody, {
      status: resp.status,
      headers: resp.headers,
    });
  } catch (err) {
    const tTotal = Date.now() - tStart;
    const traceData: TraceData = {
      latency_ttfb_ms: tTotal,
      latency_total_ms: tTotal,
      tokens_prompt: 0,
      tokens_completion: 0,
      model_claimed: body.model ?? 'unknown',
      success: false,
      error_message: err instanceof Error ? err.message : 'connection failed',
      request_classification: classification,
      node_id: nodeId,
      stream: isStream,
    };

    const trace = emitTrace(traceData);
    pushRecent(trace);
    recordTrace(trace);

    return new Response(JSON.stringify({ error: 'mesh-llm unreachable' }), { status: 502 });
  }
}

// -- Streaming Response Handler --

function handleStreamingResponse(
  resp: Response,
  tStart: number,
  tTtfb: number,
  body: any,
  classification: 'chat' | 'code' | 'reasoning',
  nodeId: string,
): Response {
  let tokensCompletion = 0;
  let model = body.model ?? 'unknown';
  let success = true;

  const reader = resp.body!.getReader();
  const decoder = new TextDecoder();

  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          // Emit trace on stream end
          const traceData: TraceData = {
            latency_ttfb_ms: tTtfb,
            latency_total_ms: Date.now() - tStart,
            tokens_prompt: 0, // not available in streaming until usage chunk
            tokens_completion: tokensCompletion,
            model_claimed: model,
            success,
            request_classification: classification,
            node_id: nodeId,
            stream: true,
          };
          const trace = emitTrace(traceData);
          pushRecent(trace);
          recordTrace(trace);
          return;
        }

        // Pass through chunk unchanged
        controller.enqueue(value);

        // Try to extract token count from SSE data
        const text = decoder.decode(value, { stream: true });
        for (const line of text.split('\n')) {
          if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
          try {
            const chunk = JSON.parse(line.slice(6));
            if (chunk.model) model = chunk.model;
            if (chunk.usage?.completion_tokens) tokensCompletion = chunk.usage.completion_tokens;
            if (chunk.choices?.[0]?.delta?.content) tokensCompletion++;
          } catch { /* ignore parse errors in SSE chunks */ }
        }
      } catch (err) {
        success = false;
        controller.error(err);
      }
    },
  });

  return new Response(stream, {
    status: resp.status,
    headers: resp.headers,
  });
}

// -- Status Polling (Node Discovery) --

async function pollStatus() {
  try {
    const resp = await fetch(`${mgmtBaseUrl}/api/status`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (resp.ok) {
      const status = await resp.json() as any;
      // Record heartbeat for each discovered node
      if (status.nodes && Array.isArray(status.nodes)) {
        for (const node of status.nodes) {
          const id = node.pubkey ?? node.id ?? 'mesh';
          recordHeartbeat(id);
        }
      } else {
        recordHeartbeat('mesh');
      }
    }
  } catch {
    // mesh-llm management API not available — expected when not running
  }
}
