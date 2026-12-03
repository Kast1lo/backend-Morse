/** The parts of an engine.io connection that show how much waits to be sent. */
export interface ConnectionBuffers {
  writeBuffer?: readonly unknown[];
  transport?: { socket?: { bufferedAmount?: number } };
}
