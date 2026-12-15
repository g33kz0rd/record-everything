import { ALL_FORMATS, AudioBufferSink, BlobSource, Input } from "mediabunny";

async function forEachDecodedBuffer(blob, onBuffer) {
  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(blob),
  });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error("This recording has no audio to convert.");
    const sink = new AudioBufferSink(track);
    for await (const wrapped of sink.buffers()) {
      if (wrapped?.buffer) await onBuffer(wrapped.buffer);
    }
  } finally {
    input.dispose();
  }
}

globalThis.forEachDecodedBuffer = forEachDecodedBuffer;
