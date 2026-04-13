/**
 * Trust Scoring Engine
 *
 * Maintains rolling trust scores per mesh-llm node.
 * 0-1000 scale compatible with Vouch trust tiers.
 * Four dimensions: success_rate, latency_consistency, uptime, output_quality.
 */

import type { McpTTrace, InferencePayload, NodeTrustScore, NodeState, TrustTier } from './types.js';

const WINDOW_SIZE = 100;       // rolling window for latency samples
const UPTIME_WINDOW_MS = 30 * 60 * 1000; // 30 minutes
const MIN_REQUESTS = 5;        // minimum requests before scoring with confidence

const nodes = new Map<string, NodeState>();

function getOrCreate(nodeId: string): NodeState {
  let state = nodes.get(nodeId);
  if (!state) {
    state = {
      successes: 0,
      failures: 0,
      latency_samples: [],
      quality_scores: [],
      heartbeats: [],
      heartbeat_expected: 0,
      last_seen: Date.now(),
    };
    nodes.set(nodeId, state);
  }
  return state;
}

// -- Dimension Calculators --

function calcSuccessRate(state: NodeState): number {
  const total = state.successes + state.failures;
  if (total < MIN_REQUESTS) return 500; // neutral until confident
  return Math.round((state.successes / total) * 1000);
}

function calcLatencyConsistency(state: NodeState): number {
  if (state.latency_samples.length < 3) return 500;
  const samples = state.latency_samples;
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  if (mean === 0) return 1000;
  const variance = samples.reduce((sum, s) => sum + (s - mean) ** 2, 0) / samples.length;
  const stddev = Math.sqrt(variance);
  const cv = stddev / mean; // coefficient of variation
  return Math.max(0, Math.min(1000, Math.round(1000 - cv * 2000)));
}

function calcUptime(state: NodeState): number {
  if (state.heartbeat_expected === 0) return 500;
  const now = Date.now();
  const recentHeartbeats = state.heartbeats.filter(t => now - t < UPTIME_WINDOW_MS).length;
  const expectedInWindow = Math.max(1, state.heartbeat_expected);
  return Math.min(1000, Math.round((recentHeartbeats / expectedInWindow) * 1000));
}

function calcOutputQuality(state: NodeState): number {
  if (state.quality_scores.length === 0) return 500;
  const recent = state.quality_scores.slice(-WINDOW_SIZE);
  const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
  return Math.round(avg);
}

// -- Tier Assignment (matches Vouch thresholds) --

function scoreTier(score: number): TrustTier {
  if (score >= 850) return 'diamond';
  if (score >= 700) return 'gold';
  if (score >= 400) return 'silver';
  if (score >= 200) return 'bronze';
  return 'unranked';
}

// -- Public API --

export function recordTrace(trace: McpTTrace): void {
  const payload = trace.payload as InferencePayload;
  if (!payload.node_id) return;

  const state = getOrCreate(payload.node_id);
  state.last_seen = Date.now();

  if (payload.success) {
    state.successes++;
  } else {
    state.failures++;
  }

  // Rolling latency window
  state.latency_samples.push(payload.latency_total_ms);
  if (state.latency_samples.length > WINDOW_SIZE) {
    state.latency_samples.shift();
  }

  // Output quality: 4 sub-signals, 250 points each
  let quality = 0;
  if (payload.success) quality += 250;                                    // no error
  if (payload.tokens_completion > 0) quality += 250;                     // non-empty completion
  if (payload.tokens_completion > 0 && payload.tokens_prompt > 0 &&
      payload.tokens_completion < payload.tokens_prompt * 10) quality += 250; // reasonable ratio
  if (payload.model_claimed && payload.model_claimed.length > 0) quality += 250; // model reported

  state.quality_scores.push(quality);
  if (state.quality_scores.length > WINDOW_SIZE) {
    state.quality_scores.shift();
  }
}

export function recordHeartbeat(nodeId: string): void {
  const state = getOrCreate(nodeId);
  state.heartbeats.push(Date.now());
  state.heartbeat_expected++;

  // Trim old heartbeats
  const cutoff = Date.now() - UPTIME_WINDOW_MS;
  state.heartbeats = state.heartbeats.filter(t => t > cutoff);
}

export function getScore(nodeId: string): NodeTrustScore {
  const state = getOrCreate(nodeId);
  const dims = {
    success_rate: calcSuccessRate(state),
    latency_consistency: calcLatencyConsistency(state),
    uptime: calcUptime(state),
    output_quality: calcOutputQuality(state),
  };

  const composite = Math.round(
    dims.success_rate * 0.35 +
    dims.latency_consistency * 0.25 +
    dims.uptime * 0.20 +
    dims.output_quality * 0.20
  );

  return {
    node_id: nodeId,
    composite,
    dimensions: dims,
    total_requests: state.successes + state.failures,
    last_seen: new Date(state.last_seen).toISOString(),
    tier: scoreTier(composite),
  };
}

export function getAllScores(): NodeTrustScore[] {
  return Array.from(nodes.keys()).map(getScore);
}

export function getTotalRequests(): number {
  let total = 0;
  for (const state of nodes.values()) {
    total += state.successes + state.failures;
  }
  return total;
}
