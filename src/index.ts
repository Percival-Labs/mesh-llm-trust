/**
 * mesh-llm-trust — Behavioral Trust Layer for mesh-llm
 *
 * Transparent proxy that captures MCP-T behavioral traces,
 * computes per-node trust scores, and publishes them via Nostr.
 */

import { loadConfig } from './types.js';
import { initTracer } from './tracer.js';
import { startProxy, stopProxy } from './proxy.js';
import { startNostrPublisher, stopNostrPublisher } from './nostr.js';
import { startDashboard, stopDashboard } from './dashboard.js';

const config = loadConfig();

// Initialize modules
initTracer(config);

// Start proxy
const server = startProxy(config);

// Start Nostr publisher
startNostrPublisher(config);

// Start dashboard
startDashboard(config.proxyPort);

console.log(`[mesh-llm-trust] Proxy listening on :${config.proxyPort} → :${config.meshLlmPort}`);
console.log(`[mesh-llm-trust] Traces → ${config.traceDir}/`);
console.log(`[mesh-llm-trust] Nostr relays: ${config.nostrRelays.join(', ')}`);

// Graceful shutdown
function shutdown() {
  console.log('\n[mesh-llm-trust] Shutting down...');
  stopDashboard();
  stopProxy();
  stopNostrPublisher();
  server.stop();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
