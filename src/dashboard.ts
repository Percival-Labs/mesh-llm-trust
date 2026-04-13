/**
 * Terminal Dashboard
 *
 * ANSI-based status display. No dependencies.
 * Renders node trust scores, recent traces, and mesh stats.
 */

import type { McpTTrace, InferencePayload, NodeTrustScore, TrustTier } from './types.js';
import { getAllScores, getTotalRequests } from './scorer.js';
import { getRecentTraces } from './tracer.js';
import { getIdentity } from './nostr.js';

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const BOLD = '\x1b[1m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';
const CYAN = '\x1b[36m';
const WHITE = '\x1b[37m';
const BLUE = '\x1b[34m';

const tierColor: Record<TrustTier, string> = {
  diamond: CYAN,
  gold: YELLOW,
  silver: WHITE,
  bronze: DIM,
  unranked: RED,
};

let startTime = Date.now();
let dashboardInterval: ReturnType<typeof setInterval>;
let proxyPort = 9338;

function formatUptime(): string {
  const ms = Date.now() - startTime;
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h > 0) return `${h}h ${m % 60}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

function pad(str: string, len: number): string {
  return str.length >= len ? str.slice(0, len) : str + ' '.repeat(len - str.length);
}

function truncateId(id: string, len = 16): string {
  if (id.length <= len) return id;
  return id.slice(0, len - 3) + '...';
}

function renderScoreRow(score: NodeTrustScore): string {
  const color = tierColor[score.tier];
  const successRate = score.total_requests > 0
    ? ((score.dimensions.success_rate / 10).toFixed(1) + '%')
    : '-';
  const avgLatency = score.total_requests > 0
    ? Math.round(1000 - score.dimensions.latency_consistency) + 'ms'
    : '-';

  return ` ${color}${pad(truncateId(score.node_id), 18)}${RESET} ` +
    `${color}${pad(String(score.composite), 6)}${RESET} ` +
    `${color}${pad(score.tier, 9)}${RESET} ` +
    `${pad(successRate, 9)} ` +
    `${pad(avgLatency, 8)} ` +
    `${pad(String(score.total_requests), 6)}`;
}

function renderTraceRow(trace: McpTTrace): string {
  const payload = trace.payload as InferencePayload;
  const time = trace.timestamp.slice(11, 19);
  const ok = payload.success ? `${GREEN}OK${RESET}` : `${RED}FAIL${RESET}`;
  const tokens = `${payload.tokens_prompt}/${payload.tokens_completion}tk`;

  return ` ${DIM}${time}${RESET}  ` +
    `${pad(payload.request_classification, 5)}  ` +
    `${pad(truncateId(payload.node_id, 10), 10)}  ` +
    `${pad(payload.latency_total_ms + 'ms', 7)}  ` +
    `${ok}  ` +
    `${pad(truncateId(payload.model_claimed, 12), 12)}  ` +
    `${DIM}${tokens}${RESET}`;
}

function render(): void {
  const scores = getAllScores().sort((a, b) => b.composite - a.composite);
  const traces = getRecentTraces().slice(0, 5);
  const totalReqs = getTotalRequests();
  const identity = getIdentity();

  const lines: string[] = [];

  lines.push('');
  lines.push(`${BLUE}${BOLD} mesh-llm trust layer ${RESET}${DIM}${'─'.repeat(42)}${RESET}`);
  lines.push(` Nodes: ${BOLD}${scores.length}${RESET}  ${DIM}│${RESET}  Requests: ${BOLD}${totalReqs.toLocaleString()}${RESET}  ${DIM}│${RESET}  Uptime: ${BOLD}${formatUptime()}${RESET}  ${DIM}│${RESET}  Proxy: ${BOLD}:${proxyPort}${RESET}`);
  lines.push('');

  if (scores.length > 0) {
    lines.push(` ${DIM}${pad('Node', 18)} ${pad('Score', 6)} ${pad('Tier', 9)} ${pad('Success', 9)} ${pad('Latency', 8)} ${pad('Reqs', 6)}${RESET}`);
    lines.push(` ${DIM}${'─'.repeat(62)}${RESET}`);
    for (const score of scores) {
      lines.push(renderScoreRow(score));
    }
  } else {
    lines.push(` ${DIM}No nodes discovered yet. Waiting for inference requests...${RESET}`);
  }

  lines.push('');

  if (traces.length > 0) {
    lines.push(` ${DIM}Recent ${'─'.repeat(56)}${RESET}`);
    for (const trace of traces) {
      lines.push(renderTraceRow(trace));
    }
  }

  lines.push('');
  const relayInfo = identity ? `Nostr: ${identity.npub.slice(0, 20)}...` : 'Nostr: not configured';
  lines.push(` ${DIM}Traces: traces/  │  ${relayInfo}${RESET}`);
  lines.push('');

  // Clear screen and render
  process.stdout.write('\x1b[2J\x1b[H');
  process.stdout.write(lines.join('\n'));
}

export function startDashboard(port: number) {
  startTime = Date.now();
  proxyPort = port;
  dashboardInterval = setInterval(render, 2_000);
  render(); // initial render
}

export function stopDashboard() {
  clearInterval(dashboardInterval);
}
