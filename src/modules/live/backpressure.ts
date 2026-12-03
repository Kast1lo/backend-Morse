import type { ConnectionBuffers } from './interfaces/backpressure.interface';

/** Packets queued above the transport that mean the client is not reading. */
export const MAX_QUEUED_PACKETS = 1000;

/**
 * True when a connection has more waiting to be sent than a healthy client ever lets pile
 * up: packets queued in engine.io, or bytes the WebSocket could not hand to the network yet.
 */
export function isBackedUp(conn: unknown, maxBytes: number): boolean {
  const c = conn as ConnectionBuffers | undefined;
  const packets = c?.writeBuffer?.length ?? 0;
  const bytes = c?.transport?.socket?.bufferedAmount ?? 0;
  return packets > MAX_QUEUED_PACKETS || bytes > maxBytes;
}
