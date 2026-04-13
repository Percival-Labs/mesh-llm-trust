# mesh-llm-trust

Behavioral trust layer for [mesh-llm](https://github.com/michaelneale/mesh-llm). Transparent proxy that captures per-node behavioral traces using [MCP-T](https://github.com/Percival-Labs/mcp-t) and computes rolling trust scores published via Nostr — the same protocol mesh-llm already uses for node discovery.

## The Problem

mesh-llm pools GPU compute across machines to run large open models. But when you join a public mesh via `--auto`, there's no way to:

- **Verify** a node actually ran the model it claims
- **Score** node reliability over time
- **Audit** inference requests for quality or correctness
- **Detect** degraded or malicious nodes before they affect your output

Today, public meshes are trust-me-bro architecture.

## How This Works

```
Client (:9338)                    mesh-llm (:9337)
    │                                  │
    ▼                                  │
┌────────────────────────────┐         │
│  mesh-llm-trust proxy     │────────►│
│                            │◄────────│
│  ┌────────┐  ┌──────────┐ │         │
│  │ tracer │  │  scorer  │ │
│  └───┬────┘  └────┬─────┘ │
│      │            │        │
│  traces/*.jsonl   │        │
│               ┌───┴────┐   │
│               │ nostr  │   │
│               └────────┘   │
└────────────────────────────┘
         │
    NIP-85 trust scores
    → relay.damus.io
    → nos.lol
```

The proxy sits between your client and mesh-llm. It passes requests through unchanged and captures behavioral traces on every inference:

1. **Captures** latency (TTFB + total), token counts, model claimed, success/failure
2. **Classifies** requests (chat/code/reasoning) for quality context
3. **Scores** nodes on 4 dimensions with a rolling window
4. **Publishes** scores as [NIP-85](https://github.com/nostr-protocol/nips/blob/master/85.md) events to the same Nostr relays mesh-llm uses for discovery
5. **Stores** every trace as append-only JSONL for offline analysis

## Quick Start

```bash
git clone https://github.com/Percival-Labs/mesh-llm-trust
cd mesh-llm-trust
bun install
bun run start
```

Then point your client at `http://localhost:9338` instead of `http://localhost:9337`.

## Trust Score Model

Each node gets a composite score on a 0-1000 scale with four dimensions:

| Dimension | Weight | What It Measures |
|-----------|--------|------------------|
| **Success Rate** | 35% | Ratio of successful responses to total requests |
| **Latency Consistency** | 25% | Low variance in response times (coefficient of variation) |
| **Uptime** | 20% | Heartbeat reliability over 30-minute windows |
| **Output Quality** | 20% | Non-empty completions, reasonable token ratios, model reported |

Scores map to tiers: **Diamond** (850+), **Gold** (700+), **Silver** (400+), **Bronze** (200+), **Unranked** (<200).

## Trace Format (MCP-T v0.1.0)

Every inference request produces a behavioral trace in the [MCP-T schema](https://github.com/Percival-Labs/mcp-t):

```json
{
  "schema_version": "0.1.0",
  "event_id": "a2b5bde8-e570-4812-be27-60bd5849c7dc",
  "timestamp": "2026-04-13T04:17:12.348Z",
  "source_system": "mesh-llm-trust",
  "event_type": "mesh-llm.inference.trace",
  "severity": "info",
  "actor": {
    "type": "agent",
    "id": "npub1abc...def",
    "role": "inference-provider"
  },
  "payload": {
    "latency_ttfb_ms": 142,
    "latency_total_ms": 347,
    "tokens_prompt": 142,
    "tokens_completion": 89,
    "model_claimed": "llama-3.1-70b",
    "success": true,
    "request_classification": "chat",
    "node_id": "npub1abc...def",
    "stream": false
  },
  "tags": ["mesh-llm", "inference", "chat"],
  "trace_context": {
    "trace_id": "4b52003b-...",
    "session_id": "43f62a2e-..."
  }
}
```

## Nostr Integration

Trust scores are published as **kind 30382** (NIP-85) events to the same relays mesh-llm uses for mesh discovery. This means:

- Existing Nostr clients can display node reputation alongside mesh listings
- No new infrastructure required — reuses mesh-llm's relay connections
- Scores are signed with Schnorr signatures (secp256k1), same as all Nostr events
- Each node gets a replaceable event keyed by its pubkey

## Configuration

| Env Var | Default | Description |
|---------|---------|-------------|
| `MESH_LLM_HOST` | `localhost` | mesh-llm API host |
| `MESH_LLM_PORT` | `9337` | mesh-llm API port |
| `MESH_MGMT_PORT` | `3131` | mesh-llm management port |
| `PROXY_PORT` | `9338` | Trust proxy listen port |
| `MESH_TRUST_NSEC` | *(generated)* | Nostr private key for signing scores |
| `NOSTR_RELAYS` | `wss://relay.damus.io,wss://nos.lol` | Comma-separated relay URLs |
| `TRACE_DIR` | `./traces` | JSONL output directory |

## What a Deeper Integration Could Look Like

This proxy demonstrates the concept externally. A native integration into mesh-llm could:

1. **Plugin API**: Trust scoring as a mesh-llm plugin via `config.toml`, scoring nodes at the gossip layer
2. **Blackboard assertions**: Publish trust attestations through mesh-llm's existing blackboard messaging system
3. **Routing decisions**: Route inference to higher-trust nodes first, with fallback to untrusted nodes
4. **Cross-mesh reputation**: Trust scores portable across meshes via Nostr — a node's reputation follows it
5. **Complementary to hardware attestation**: Behavioral trust (this) + hardware attestation (Intel TDX) = defense in depth

## Dependencies

Only two, both audited zero-dependency crypto primitives:

- `@noble/curves` — secp256k1 Schnorr signatures
- `@scure/base` — bech32 encoding for Nostr keys

## License

MIT
