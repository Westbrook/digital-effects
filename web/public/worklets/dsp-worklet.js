class TromboneDspProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.ready = false;
    this.wasm = null;
    this.memory = null;
    this.inPtr = 0;
    this.outPtr = 0;
    this.frameCount = 0;

    // Loopback latency probe state
    this.probeActive = false;
    this.probeElapsedSamples = 0;
    this.probeTimeoutSamples = Math.floor(sampleRate * 0.6);
    this.probeCooldownSamples = 0;

    const wasmBytes = options?.processorOptions?.wasmBytes;
    if (wasmBytes) {
      this.initWasm(wasmBytes);
    }

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'param' && this.ready) {
        this.applyParam(msg.name, msg.value);
      } else if (msg.type === 'probe-latency' && this.ready) {
        this.probeActive = true;
        this.probeElapsedSamples = 0;
        this.probeCooldownSamples = Math.floor(sampleRate * 0.015); // Ignore first 15ms electrical crosstalk if any
      }
    };
  }

  async initWasm(wasmBytes) {
    try {
      const { instance } = await WebAssembly.instantiate(wasmBytes, {});
      this.wasm = instance.exports;
      this.memory = this.wasm.memory;
      this.wasm.dsp_init(sampleRate);
      this.inPtr = this.wasm.dsp_get_input_ptr();
      this.outPtr = this.wasm.dsp_get_output_ptr();
      this.ready = true;
      this.port.postMessage({ type: 'ready', sampleRate });
    } catch (err) {
      this.port.postMessage({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  applyParam(name, value) {
    switch (name) {
      case 'inputTrimDb':
        this.wasm.dsp_set_input_trim_db(value);
        break;
      case 'outputGainDb':
        this.wasm.dsp_set_output_gain_db(value);
        break;
      case 'hpfHz':
        this.wasm.dsp_set_hpf_hz(value);
        break;
      case 'gateThresholdDb':
        this.wasm.dsp_set_gate_threshold_db(value);
        break;
      case 'gateEnabled':
        this.wasm.dsp_set_gate_enabled(value ? 1 : 0);
        break;
      case 'bypass':
        this.wasm.dsp_set_bypass(value ? 1 : 0);
        break;
      case 'panicMute':
        this.wasm.dsp_set_panic_mute(value ? 1 : 0);
        break;
      case 'probeDelayEnabled':
        this.wasm.dsp_set_probe_delay_enabled(value ? 1 : 0);
        break;
    }
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outCh0 = output[0];
    const numSamples = outCh0.length;

    if (!this.ready) {
      for (let ch = 0; ch < output.length; ch++) {
        output[ch].fill(0);
      }
      return true;
    }

    const input = inputs[0];
    const inCh0 = input && input.length > 0 ? input[0] : null;

    const heap = new Float32Array(this.memory.buffer);
    const inOffset = this.inPtr >> 2;
    const outOffset = this.outPtr >> 2;

    if (inCh0) {
      heap.set(inCh0, inOffset);
    } else {
      heap.fill(0, inOffset, inOffset + numSamples);
    }

    // Loopback latency probe detection on input
    if (this.probeActive && inCh0) {
      for (let i = 0; i < numSamples; i++) {
        const sampleIdx = this.probeElapsedSamples + i;
        if (sampleIdx > 32 && Math.abs(inCh0[i]) > 0.12) {
          const latencyMs = (sampleIdx / sampleRate) * 1000.0;
          this.probeActive = false;
          this.port.postMessage({ type: 'latency-result', latencyMs, samples: sampleIdx });
          break;
        }
      }
      if (this.probeActive) {
        this.probeElapsedSamples += numSamples;
        if (this.probeElapsedSamples > this.probeTimeoutSamples) {
          this.probeActive = false;
          this.port.postMessage({ type: 'latency-timeout' });
        }
      }
    }

    this.wasm.dsp_process(numSamples);

    const processed = heap.subarray(outOffset, outOffset + numSamples);
    for (let ch = 0; ch < output.length; ch++) {
      output[ch].set(processed);
    }

    // Emit short click pulse on first block of loopback probe
    if (this.probeActive && this.probeElapsedSamples <= numSamples) {
      for (let i = 0; i < Math.min(16, numSamples); i++) {
        const pulse = 0.55 * Math.sin((i / 16) * Math.PI * 2);
        for (let ch = 0; ch < output.length; ch++) {
          output[ch][i] = pulse;
        }
      }
    }

    this.frameCount++;
    if (this.frameCount % 12 === 0) {
      this.port.postMessage({
        type: 'meters',
        inputPeak: this.wasm.dsp_get_input_peak(),
        outputPeak: this.wasm.dsp_get_output_peak(),
        inputRms: this.wasm.dsp_get_input_rms(),
        outputRms: this.wasm.dsp_get_output_rms(),
        clipped: this.wasm.dsp_get_clipped() !== 0,
        gateOpen: this.wasm.dsp_get_gate_open() !== 0,
      });
    }

    return true;
  }
}

registerProcessor('trombone-dsp-processor', TromboneDspProcessor);
