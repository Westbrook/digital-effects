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

    // name -> [effectId, paramId], generated from the Rust schema (dsp-schema.json).
    this.paramMap = options?.processorOptions?.paramMap ?? {};

    const wasmBytes = options?.processorOptions?.wasmBytes;
    if (wasmBytes) {
      this.initWasm(wasmBytes);
    }

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'param' && this.ready) {
        this.applyParam(msg.name, msg.value);
      } else if (msg.type === 'chain-order' && this.ready && Array.isArray(msg.order)) {
        this.applyChainOrder(msg.order);
      } else if (msg.type === 'effect-bypass' && this.ready) {
        this.wasm.dsp_set_effect_bypass(msg.effectId, msg.bypassed ? 1 : 0);
      } else if (msg.type === 'clear-effect' && this.ready) {
        this.wasm.dsp_clear_effect(msg.effectId);
      } else if (msg.type === 'looper-action' && this.ready) {
        const t = msg.track ?? 0;
        if (msg.action === 'trigger') this.wasm.dsp_looper_trigger_track(t);
        else if (msg.action === 'stop') this.wasm.dsp_looper_stop_track(t);
        else if (msg.action === 'clear') this.wasm.dsp_looper_clear_track(t);
        else if (msg.action === 'undo') this.wasm.dsp_looper_undo_track(t);
        else if (msg.action === 'stop-all') this.wasm.dsp_looper_stop_all();
        else if (msg.action === 'clear-all') this.wasm.dsp_looper_clear_all();
      } else if (msg.type === 'kill-wet' && this.ready) {
        this.wasm.dsp_panic_kill_wet();
      } else if (msg.type === 'clear-notches' && this.ready) {
        this.wasm.dsp_clear_notches();
      } else if (msg.type === 'probe-latency' && this.ready) {
        this.probeActive = true;
        this.probeElapsedSamples = 0;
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

  /** Generic parameter entry point: the Rust registry owns every name, id and range. */
  applyParam(name, value) {
    const target = this.paramMap[name];
    if (!target) return;
    const v = typeof value === 'boolean' ? (value ? 1 : 0) : Number(value);
    this.wasm.dsp_set_param(target[0], target[1], v);
  }

  /** Writes the chain permutation into the module's staging buffer and commits it atomically. */
  applyChainOrder(order) {
    const len = order.length;
    if (len === 0 || len > 64) return;
    const ptr = this.wasm.dsp_get_chain_buf_ptr();
    const bytes = new Uint8Array(this.memory.buffer, ptr, len);
    for (let i = 0; i < len; i++) bytes[i] = order[i] & 0xff;
    this.wasm.dsp_commit_chain_order(len);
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
      const notchCount = this.wasm.dsp_get_notch_count();
      const notches = [];
      for (let i = 0; i < notchCount; i++) {
        notches.push(Math.round(this.wasm.dsp_get_notch_freq(i)));
      }
      this.port.postMessage({
        type: 'meters',
        inputPeak: this.wasm.dsp_get_input_peak(),
        outputPeak: this.wasm.dsp_get_output_peak(),
        inputRms: this.wasm.dsp_get_input_rms(),
        outputRms: this.wasm.dsp_get_output_rms(),
        clipped: this.wasm.dsp_get_clipped() !== 0,
        gateOpen: this.wasm.dsp_get_gate_open() !== 0,
        notches,
        looperTracks: [
          {
            state: this.wasm.dsp_looper_get_track_state(0),
            progress: this.wasm.dsp_looper_get_track_progress(0),
            lenSec: this.wasm.dsp_looper_get_track_len_sec(0),
          },
          {
            state: this.wasm.dsp_looper_get_track_state(1),
            progress: this.wasm.dsp_looper_get_track_progress(1),
            lenSec: this.wasm.dsp_looper_get_track_len_sec(1),
          },
        ],
      });
    }

    return true;
  }
}

registerProcessor('trombone-dsp-processor', TromboneDspProcessor);
