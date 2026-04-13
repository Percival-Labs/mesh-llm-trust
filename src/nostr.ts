/**
 * Nostr NIP-85 Trust Score Publisher
 *
 * Publishes per-node trust scores as kind 30382 events to Nostr relays.
 * Uses the same relays mesh-llm uses for node discovery.
 * Inline schnorr signing — no dependency on vouch-sdk.
 */

import { schnorr } from '@noble/curves/secp256k1';
import { bech32 } from '@scure/base';
import type { Config, NodeTrustScore } from './types.js';
import { getAllScores } from './scorer.js';

// -- Nostr Identity --

interface NostrIdentity {
  secretKeyHex: string;
  pubkeyHex: string;
  npub: string;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  return bytes;
}

function generateKeypair(): NostrIdentity {
  const sk = schnorr.utils.randomPrivateKey();
  const secretKeyHex = bytesToHex(sk);
  const pubkeyHex = bytesToHex(schnorr.getPublicKey(sk));
  const npub = bech32.encode('npub', bech32.toWords(hexToBytes(pubkeyHex)));
  return { secretKeyHex, pubkeyHex, npub };
}

function identityFromNsec(nsec: string): NostrIdentity {
  const { prefix, words } = bech32.decode(nsec as `${string}1${string}`);
  if (prefix !== 'nsec') throw new Error('Invalid nsec');
  const secretKeyHex = bytesToHex(new Uint8Array(bech32.fromWords(words)));
  const pubkeyHex = bytesToHex(schnorr.getPublicKey(hexToBytes(secretKeyHex)));
  const npub = bech32.encode('npub', bech32.toWords(hexToBytes(pubkeyHex)));
  return { secretKeyHex, pubkeyHex, npub };
}

// -- Event Signing (NIP-01) --

interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

async function signEvent(pubkey: string, kind: number, tags: string[][], content: string, secretKeyHex: string): Promise<NostrEvent> {
  const created_at = Math.floor(Date.now() / 1000);
  const serialized = JSON.stringify([0, pubkey, created_at, kind, tags, content]);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serialized));
  const id = bytesToHex(new Uint8Array(hash));
  const sig = bytesToHex(schnorr.sign(hexToBytes(id), hexToBytes(secretKeyHex)));
  return { id, pubkey, created_at, kind, tags, content, sig };
}

// -- Trust Score → NIP-85 Event --

function buildTrustEvent(score: NodeTrustScore, identity: NostrIdentity): Promise<NostrEvent> {
  const tags: string[][] = [
    ['d', score.node_id],
    ['c', 'success_rate', String(score.dimensions.success_rate)],
    ['c', 'latency_consistency', String(score.dimensions.latency_consistency)],
    ['c', 'uptime', String(score.dimensions.uptime)],
    ['c', 'output_quality', String(score.dimensions.output_quality)],
    ['c', 'composite', String(score.composite)],
    ['c', 'tier', score.tier],
    ['c', 'total_requests', String(score.total_requests)],
    ['context', 'mesh-llm behavioral trust — inference reliability scoring'],
  ];

  const content = JSON.stringify({
    protocol: 'mcp-t',
    version: '0.1.0',
    subject: score.node_id,
    composite: score.composite,
    tier: score.tier,
    dimensions: score.dimensions,
    total_requests: score.total_requests,
    last_seen: score.last_seen,
  });

  return signEvent(identity.pubkeyHex, 30382, tags, content, identity.secretKeyHex);
}

// -- Relay Connection --

class RelayConnection {
  private ws: WebSocket | null = null;
  private url: string;

  constructor(url: string) {
    this.url = url;
  }

  connect(): void {
    try {
      this.ws = new WebSocket(this.url);
      this.ws.onclose = () => { this.ws = null; };
      this.ws.onerror = () => { this.ws = null; };
    } catch {
      this.ws = null;
    }
  }

  send(event: NostrEvent): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.connect();
      return false;
    }
    try {
      this.ws.send(JSON.stringify(['EVENT', event]));
      return true;
    } catch {
      return false;
    }
  }

  close(): void {
    this.ws?.close();
    this.ws = null;
  }
}

// -- Publisher --

let identity: NostrIdentity;
let relays: RelayConnection[] = [];
let publishInterval: ReturnType<typeof setInterval>;

export function startNostrPublisher(config: Config) {
  // Load or generate identity
  if (config.nostrNsec) {
    identity = identityFromNsec(config.nostrNsec);
  } else {
    identity = generateKeypair();
    console.log(`[nostr] Generated ephemeral identity: ${identity.npub}`);
  }

  // Connect to relays
  relays = config.nostrRelays.map(url => {
    const r = new RelayConnection(url);
    r.connect();
    return r;
  });

  // Publish scores on interval
  publishInterval = setInterval(publishAllScores, config.nostrPublishIntervalMs);
}

export function stopNostrPublisher() {
  clearInterval(publishInterval);
  relays.forEach(r => r.close());
}

export function getIdentity(): NostrIdentity | null {
  return identity ?? null;
}

async function publishAllScores() {
  const scores = getAllScores();
  if (scores.length === 0) return;

  for (const score of scores) {
    if (score.total_requests === 0) continue;
    try {
      const event = await buildTrustEvent(score, identity);
      let published = 0;
      for (const relay of relays) {
        if (relay.send(event)) published++;
      }
    } catch {
      // Fire-and-forget
    }
  }
}
