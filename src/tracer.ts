/**
 * MCP-T Behavioral Trace Emitter
 *
 * Builds MCP-T v0.1.0 trace envelopes and appends to daily JSONL files.
 * Fire-and-forget: never throws, never blocks the proxy.
 */

import { appendFileSync, mkdirSync, existsSync } from 'fs';
import { join } from 'path';
import type { McpTTrace, InferencePayload, Config } from './types.js';

export interface TraceData {
  latency_ttfb_ms: number;
  latency_total_ms: number;
  tokens_prompt: number;
  tokens_completion: number;
  model_claimed: string;
  success: boolean;
  error_message?: string;
  request_classification: 'chat' | 'code' | 'reasoning';
  node_id: string;
  stream: boolean;
}

let traceDir = './traces';
let sessionTraceId = crypto.randomUUID();

export function initTracer(config: Config) {
  traceDir = config.traceDir;
  if (!existsSync(traceDir)) {
    mkdirSync(traceDir, { recursive: true });
  }
}

export function buildTrace(data: TraceData): McpTTrace {
  const requestId = crypto.randomUUID();
  const payload: InferencePayload = {
    ...data,
    request_id: requestId,
  };

  return {
    schema_version: '0.1.0',
    event_id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    source_system: 'mesh-llm-trust',
    source_instance: 'proxy',
    event_type: 'mesh-llm.inference.trace',
    severity: data.success ? 'info' : 'warning',
    actor: {
      type: 'agent',
      id: data.node_id,
      role: 'inference-provider',
    },
    payload,
    tags: ['mesh-llm', 'inference', data.request_classification],
    trace_context: {
      trace_id: sessionTraceId,
      session_id: requestId,
    },
  };
}

export function writeTrace(trace: McpTTrace): void {
  try {
    const date = new Date().toISOString().slice(0, 10);
    const filepath = join(traceDir, `${date}_mesh-llm_trace.jsonl`);
    appendFileSync(filepath, JSON.stringify(trace) + '\n');
  } catch {
    // Fire-and-forget: never crash over a trace write failure
  }
}

// Convenience: build + write in one call
export function emitTrace(data: TraceData): McpTTrace {
  const trace = buildTrace(data);
  writeTrace(trace);
  return trace;
}

// Recent traces buffer for dashboard
const recentTraces: McpTTrace[] = [];
const MAX_RECENT = 20;

export function pushRecent(trace: McpTTrace) {
  recentTraces.unshift(trace);
  if (recentTraces.length > MAX_RECENT) recentTraces.pop();
}

export function getRecentTraces(): McpTTrace[] {
  return recentTraces;
}
