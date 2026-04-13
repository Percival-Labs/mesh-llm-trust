// MCP-T Behavioral Trace (v0.1.0 schema)

export interface McpTTrace {
  schema_version: '0.1.0';
  event_id: string;
  timestamp: string;
  source_system: 'mesh-llm-trust';
  source_instance: string;
  event_type: string;
  severity: 'info' | 'notice' | 'warning' | 'critical';
  actor: {
    type: 'agent' | 'system';
    id: string;
    role?: string;
  };
  payload: InferencePayload | Record<string, unknown>;
  tags: string[];
  trace_context: {
    trace_id?: string;
    parent_event_id?: string;
    session_id?: string;
  };
}

export interface InferencePayload {
  latency_ttfb_ms: number;
  latency_total_ms: number;
  tokens_prompt: number;
  tokens_completion: number;
  model_claimed: string;
  success: boolean;
  error_message?: string;
  request_classification: 'chat' | 'code' | 'reasoning';
  node_id: string;
  request_id: string;
  stream: boolean;
}

// Trust scoring (Vouch-compatible 0-1000 scale)

export type TrustTier = 'diamond' | 'gold' | 'silver' | 'bronze' | 'unranked';

export interface NodeTrustScore {
  node_id: string;
  composite: number;
  dimensions: {
    success_rate: number;
    latency_consistency: number;
    uptime: number;
    output_quality: number;
  };
  total_requests: number;
  last_seen: string;
  tier: TrustTier;
}

export interface NodeState {
  successes: number;
  failures: number;
  latency_samples: number[];
  quality_scores: number[];
  heartbeats: number[];      // timestamps of successful heartbeats
  heartbeat_expected: number; // count of expected heartbeats
  last_seen: number;
}

// Configuration

export interface Config {
  meshLlmHost: string;
  meshLlmPort: number;
  meshMgmtPort: number;
  proxyPort: number;
  nostrNsec?: string;
  nostrRelays: string[];
  nostrPublishIntervalMs: number;
  traceDir: string;
}

export function loadConfig(): Config {
  return {
    meshLlmHost: process.env.MESH_LLM_HOST ?? 'localhost',
    meshLlmPort: parseInt(process.env.MESH_LLM_PORT ?? '9337'),
    meshMgmtPort: parseInt(process.env.MESH_MGMT_PORT ?? '3131'),
    proxyPort: parseInt(process.env.PROXY_PORT ?? '9338'),
    nostrNsec: process.env.MESH_TRUST_NSEC,
    nostrRelays: (process.env.NOSTR_RELAYS ?? 'wss://relay.damus.io,wss://nos.lol').split(','),
    nostrPublishIntervalMs: parseInt(process.env.NOSTR_PUBLISH_INTERVAL ?? '300000'),
    traceDir: process.env.TRACE_DIR ?? './traces',
  };
}
