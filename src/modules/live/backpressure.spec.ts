import { isBackedUp, MAX_QUEUED_PACKETS } from './backpressure';

describe('isBackedUp', () => {
  const MAX = 1024 * 1024;
  const conn = (packets: number, bytes?: number) => ({
    writeBuffer: Array.from({ length: packets }, () => 'p'),
    transport: {
      socket: bytes === undefined ? undefined : { bufferedAmount: bytes },
    },
  });

  it('a client that keeps up is fine', () => {
    expect(isBackedUp(conn(3, 2048), MAX)).toBe(false);
    expect(isBackedUp(conn(MAX_QUEUED_PACKETS, MAX), MAX)).toBe(false);
  });

  it('too many bytes stuck in the WebSocket', () => {
    expect(isBackedUp(conn(0, MAX + 1), MAX)).toBe(true);
  });

  it('too many packets queued above it', () => {
    expect(isBackedUp(conn(MAX_QUEUED_PACKETS + 1), MAX)).toBe(true);
  });

  it('a connection without these details is not cut off', () => {
    expect(isBackedUp(undefined, MAX)).toBe(false);
    expect(isBackedUp({}, MAX)).toBe(false);
    expect(isBackedUp({ transport: {} }, MAX)).toBe(false);
  });
});
