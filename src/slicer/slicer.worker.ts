import { slicePlateSync } from './gcodeGenerator.ts';
import type { SlicerWorkerRequest, SlicerWorkerResponse } from '../types/slicer.ts';

self.onmessage = (event: MessageEvent<SlicerWorkerRequest>) => {
  const msg = event.data;
  if (msg.type !== 'slice') return;

  try {
    const result = slicePlateSync(
      msg.meshes,
      msg.settings,
      msg.filament,
      msg.jobName,
      (percent, stage) => {
        const update: SlicerWorkerResponse = { type: 'progress', percent, stage };
        self.postMessage(update);
      }
    );

    // Collect unique transferable ArrayBuffers for zero-copy transfer back to main thread
    const transferSet = new Set<ArrayBufferLike>();
    for (const layer of result.layers) {
      for (const batch of layer.segments) {
        if (batch.positions.buffer.byteLength > 0) transferSet.add(batch.positions.buffer);
        if (batch.speeds.buffer.byteLength > 0) transferSet.add(batch.speeds.buffer);
        if (batch.flows.buffer.byteLength > 0) transferSet.add(batch.flows.buffer);
        if (batch.durations.buffer.byteLength > 0) transferSet.add(batch.durations.buffer);
      }
    }

    const done: SlicerWorkerResponse = { type: 'done', result };
    (self as unknown as Worker).postMessage(done, Array.from(transferSet) as Transferable[]);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Slicing failed unexpectedly.';
    const fail: SlicerWorkerResponse = { type: 'error', message };
    self.postMessage(fail);
  }
};
