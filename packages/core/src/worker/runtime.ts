/**
 * Worker-side request handler, implemented as a PURE function over the
 * codec so the real thread entry (worker/entry.ts) and the in-process test
 * double drive IDENTICAL code (D2: one implementation, never duplicated).
 *
 * First cargo: `derive-columnar` — the acceptance rules over
 * transferred acceptance inputs. Dictionaries arrive as UTF-8 string tables
 * (transferables, decoded off-main); results leave as keep bitmaps, the
 * survivor remap, resolved links, and object-lane-identical diagnostics
 * every heavy field a transferable.
 *
 * Second cargo (same op, discriminated by `payload.channels[]`): channel
 * PROJECTION — a FieldAccessor descriptor's per-row values arrive already
 * evaluated by the main lane, and this side runs the shared projection kernel
 * (parse/coerce/fallback) over them. The reply carries typed channel buffers
 * back as transferables; both lanes import the SAME kernel, so bytes match.
 *
 * No thread machinery here: input envelope in, reply envelope + transfer
 * list out. Unknown ops and malformed payloads reply with an 'error' op
 * (never throw — a worker that dies on one bad message kills every pending
 * request behind it).
 */

import { acceptColumnar } from '../columnarValidate';
import { deriveColorChannel, deriveSizeChannel } from '../projection';
import type { DeriveChannel } from '../projection';
import type { ColumnarGraphSnapshot, GraphDiagnostic } from '../types';
import {
  EnvelopeSequencer,
  collectTransfers,
  decodeStringTable,
  isWellFormedEnvelope,
} from '../workerProtocol';
import type { EncodedStringTable, WorkerEnvelope } from '../workerProtocol';

/** Wire payload for 'derive-columnar' — the acceptance inputs ONLY (attr
 * columns never cross; materialization stays main-side this slice). */
export interface DeriveColumnarRequest {
  nodeIdTable: EncodedStringTable;
  nodeIdCodes: Uint32Array;
  nodeCount: number;
  edgeIdTable: EncodedStringTable;
  edgeIdCodes: Uint32Array;
  edgeSource: Uint32Array;
  edgeTarget: Uint32Array;
  edgeCount: number;
}

export interface DeriveColumnarResult {
  keepNodes: Uint8Array;
  keepEdges: Uint8Array;
  acceptedNodeCount: number;
  acceptedEdgeCount: number;
  nodeAcceptedIndex: Int32Array;
  links: Uint32Array;
  diagnostics: GraphDiagnostic[];
}

// ---------------------------------------------------------------------------
// derive-columnar channel projection cargo.
//
// The acceptance cargo above judges IDENTITY/topology; this cargo derives
// styling CHANNELS (node/edge color + size) from FIELD DESCRIPTORS. The main
// lane evaluates a descriptor's field lookup per row (it owns the accepted
// roster); the WORKER runs the parse/coerce/fallback pass over the
// already-evaluated per-row VALUES. Both lanes funnel through the SAME
// projection kernel in projection.ts, so the worker's bytes equal the
// synchronous main-lane bytes exactly (the parity suite pins it).
//
// A descriptor is the ONLY eligible form: a caller accessor is a function and
// cannot cross a thread; a Scale needs the metric domain join, which stays on
// the main lane. Eligible descriptor channels derive here; everything else
// derives synchronously and never sends a request.
// ---------------------------------------------------------------------------

/** One channel derivation request inside a 'derive-columnar' payload. Rows are
 * the PHYSICAL roster (synthetic super-node / meta-edge slots are composed on
 * the main lane AFTER the reply). */
export interface DeriveChannelSpec {
  channel: DeriveChannel;
  kind: 'color' | 'size';
  /** Per-row EVALUATED source values in PHYSICAL roster order. Color rows hold
   * CSS strings (or invalid junk); size rows hold numbers. `null`/`undefined`
   * is a valid "invalid" value (falls back). */
  values: Array<string | number | null>;
  /** Diagnostic sample ids (entity ids or indices), parallel to `values`. */
  sampleIds: string[];
  /** Fallback color (RGBA 0..1) for color channels; ignored for sizes. */
  fallbackColor?: readonly number[];
  /** Fallback size for size channels; ignored for colors. */
  fallbackSize?: number;
}

/**
 * Wire payload for a CHANNEL derivation 'derive-columnar' request. The
 * acceptance cargo and the channel cargo are DISTINCT payload shapes sharing
 * one op name, discriminated by the presence of `channels`. `epoch` is the
 * instance acceptance epoch — a reply is judged against it (dispatch order:
 * stale epochs drop, future epochs are protocol violations).
 */
export interface DeriveChannelsRequest {
  /** Marker that selects the channel cargo over the acceptance cargo. */
  channels: DeriveChannelSpec[];
  /** The roster kind these channel rows address (reply envelope entity). */
  entity: 'nodes' | 'edges';
}

export interface DerivedChannelResult {
  channel: DeriveChannel;
  buffer: Float32Array;
  diagnostics: GraphDiagnostic[];
}

export interface DeriveChannelsResult {
  channels: DerivedChannelResult[];
}

/** typeof guard: does this 'derive-columnar' payload carry the CHANNEL cargo? */
function isChannelsPayload(payload: unknown): payload is DeriveChannelsRequest {
  return (
    payload !== null &&
    typeof payload === 'object' &&
    Array.isArray((payload as { channels?: unknown }).channels)
  );
}

/** Derive every requested channel through the shared kernel. Throws on a
 * malformed spec (the caller turns it into an 'error' reply — data, never a
 * dead worker). */
function deriveChannels(payload: DeriveChannelsRequest): DerivedChannelResult[] {
  const out: DerivedChannelResult[] = [];
  for (const spec of payload.channels) {
    if (
      spec === null ||
      typeof spec !== 'object' ||
      !Array.isArray(spec.values) ||
      (spec.kind !== 'color' && spec.kind !== 'size')
    ) {
      throw new Error('derive-columnar: malformed channel spec');
    }
    const values = spec.values;
    const sampleIds = Array.isArray(spec.sampleIds) ? spec.sampleIds : [];
    const rows = {
      length: values.length,
      sampleId: (i: number) => sampleIds[i] ?? String(i),
      value: (i: number) => values[i],
    };
    const derived =
      spec.kind === 'size'
        ? deriveSizeChannel(rows, spec.channel, spec.fallbackSize ?? 4)
        : deriveColorChannel(rows, spec.channel, spec.fallbackColor ?? [0.66, 0.66, 0.66, 1]);
    out.push({ channel: spec.channel, buffer: derived.buffer, diagnostics: derived.diagnostics });
  }
  return out;
}

export interface HandledReply {
  reply: WorkerEnvelope;
  transfers: ArrayBuffer[];
}

/** Handle ONE request envelope. The sequencer is the worker's own outbound
 * direction (per-direction monotonic ids). */
export function handleWorkerRequest(
  request: unknown,
  sequencer: EnvelopeSequencer,
): HandledReply {
  if (!isWellFormedEnvelope(request)) {
    const reply = sequencer.make(0, 'scene', 'error', {
      message: 'malformed envelope (protocol violation)',
    });
    return { reply, transfers: [] };
  }

  if (request.op === 'derive-columnar') {
    // Channel cargo: discriminated by `payload.channels[]`. Both cargoes
    // share this op and both reply 'result'; the kind is unambiguous from
    // the payload shape the caller built.
    if (isChannelsPayload(request.payload)) {
      try {
        const result: DeriveChannelsResult = {
          channels: deriveChannels(request.payload),
        };
        const reply = sequencer.make(
          request.epoch,
          request.entity,
          'result',
          result,
          request.msgId,
        );
        return {
          reply,
          transfers: collectTransfers(result.channels.map((c) => c.buffer)),
        };
      } catch (err) {
        const reply = sequencer.make(
          request.epoch,
          request.entity,
          'error',
          { message: err instanceof Error ? err.message : String(err) },
          request.msgId,
        );
        return { reply, transfers: [] };
      }
    }
    try {
      const p = request.payload as DeriveColumnarRequest;
      // Rebuild the snapshot SHAPE acceptColumnar expects — same module the
      // main lane uses (D2), fed decoded-off-main dictionaries.
      const snapshot: ColumnarGraphSnapshot<unknown, unknown> = {
        kind: 'columnar',
        datasetKey: 'worker', // acceptance rules never read the coordinate
        sourceRevision: 0,
        nodes: {
          ids: {
            kind: 'string',
            dictionary: decodeStringTable(p.nodeIdTable),
            codes: p.nodeIdCodes,
          },
          columns: {},
          length: p.nodeCount,
        },
        edges: {
          ids: {
            kind: 'string',
            dictionary: decodeStringTable(p.edgeIdTable),
            codes: p.edgeIdCodes,
          },
          source: p.edgeSource,
          target: p.edgeTarget,
          columns: {},
          length: p.edgeCount,
        },
      };
      const acceptance = acceptColumnar(snapshot);
      const result: DeriveColumnarResult = {
        keepNodes: acceptance.keepNodes,
        keepEdges: acceptance.keepEdges,
        acceptedNodeCount: acceptance.acceptedNodeCount,
        acceptedEdgeCount: acceptance.acceptedEdgeCount,
        nodeAcceptedIndex: acceptance.nodeAcceptedIndex,
        links: acceptance.links,
        diagnostics: acceptance.diagnostics,
      };
      const reply = sequencer.make(
        request.epoch,
        request.entity,
        'result',
        result,
        request.msgId,
      );
      return {
        reply,
        transfers: collectTransfers([
          result.keepNodes,
          result.keepEdges,
          result.nodeAcceptedIndex,
          result.links,
        ]),
      };
    } catch (err) {
      const reply = sequencer.make(
        request.epoch,
        request.entity,
        'error',
        { message: err instanceof Error ? err.message : String(err) },
        request.msgId,
      );
      return { reply, transfers: [] };
    }
  }

  const reply = sequencer.make(
    request.epoch,
    request.entity,
    'error',
    { message: `unknown op '${request.op}'` },
    request.msgId,
  );
  return { reply, transfers: [] };
}
