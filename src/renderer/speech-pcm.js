(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.speechPcm = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const SPEECH_RATE = 16000;
  const MIN_SPEECH_SAMPLES = 1600;

  function createSpeechResampler(targetRate) {
    const rateOut = Number(targetRate) || SPEECH_RATE;
    let pending = new Float32Array(0);
    let sourceRate = 0;

    function downmix(audioBuffer) {
      const count = Number(audioBuffer?.numberOfChannels) || 0;
      const length = Number(audioBuffer?.length) || 0;
      if (!count || !length) return new Float32Array(0);
      const channels = [];
      for (let index = 0; index < count; index += 1) channels.push(audioBuffer.getChannelData(index));
      const mono = new Float32Array(length);
      for (let index = 0; index < length; index += 1) {
        let sum = 0;
        for (let channel = 0; channel < count; channel += 1) sum += Number(channels[channel][index]) || 0;
        mono[index] = sum / count;
      }
      return mono;
    }

    function convert(samples, rate, flush) {
      if (!samples.length || !rate) return new Int16Array(0);
      const ratio = rate / rateOut;
      const pcm = new Int16Array(Math.max(1, Math.ceil(samples.length / ratio)));
      let produced = 0;
      let consumed = 0;
      for (let index = 0; index < pcm.length; index += 1) {
        const start = Math.floor(index * ratio);
        const end = Math.floor((index + 1) * ratio);
        if (start >= samples.length) break;
        if (!flush && end > samples.length) break;
        const stop = Math.min(samples.length, Math.max(start + 1, end));
        let sum = 0;
        for (let cursor = start; cursor < stop; cursor += 1) sum += samples[cursor];
        const value = sum / (stop - start);
        const clamped = value < -1 ? -1 : value > 1 ? 1 : value;
        pcm[produced] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
        produced += 1;
        consumed = stop;
      }
      pending = flush ? new Float32Array(0) : samples.slice(consumed);
      return pcm.slice(0, produced);
    }

    return {
      push(audioBuffer) {
        const rate = Number(audioBuffer?.sampleRate) || 0;
        if (!rate) return new Int16Array(0);
        const mono = downmix(audioBuffer);
        if (sourceRate && rate !== sourceRate && pending.length) {
          const flushed = convert(pending, sourceRate, true);
          sourceRate = rate;
          const next = convert(mono, rate, false);
          if (!flushed.length) return next;
          const merged = new Int16Array(flushed.length + next.length);
          merged.set(flushed, 0);
          merged.set(next, flushed.length);
          return merged;
        }
        sourceRate = rate;
        if (!pending.length) return convert(mono, rate, false);
        const combined = new Float32Array(pending.length + mono.length);
        combined.set(pending, 0);
        combined.set(mono, pending.length);
        return convert(combined, rate, false);
      },
      flush() {
        if (!pending.length || !sourceRate) return new Int16Array(0);
        return convert(pending, sourceRate, true);
      },
    };
  }

  return { SPEECH_RATE, MIN_SPEECH_SAMPLES, createSpeechResampler };
});
