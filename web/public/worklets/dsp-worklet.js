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

    const wasmBytes = options?.processorOptions?.wasmBytes;
    if (wasmBytes) {
      this.initWasm(wasmBytes);
    }

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'param' && this.ready) {
        this.applyParam(msg.name, msg.value);
      } else if (msg.type === 'chain-order' && this.ready && Array.isArray(msg.order) && msg.order.length === 11) {
        this.wasm.dsp_set_chain_order_11(
          msg.order[0], msg.order[1], msg.order[2],
          msg.order[3], msg.order[4], msg.order[5],
          msg.order[6], msg.order[7], msg.order[8],
          msg.order[9], msg.order[10]
        );
      } else if (msg.type === 'effect-bypass' && this.ready) {
        this.wasm.dsp_set_effect_bypass(msg.effectId, msg.bypassed ? 1 : 0);
      } else if (msg.type === 'clear-effect' && this.ready) {
        this.wasm.dsp_clear_effect(msg.effectId);
      } else if (msg.type === 'kill-wet' && this.ready) {
        this.wasm.dsp_panic_kill_wet();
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

  applyParam(name, value) {
    switch (name) {
      case 'inputTrimDb': this.wasm.dsp_set_input_trim_db(value); break;
      case 'outputGainDb': this.wasm.dsp_set_output_gain_db(value); break;
      case 'hpfHz': this.wasm.dsp_set_hpf_hz(value); break;
      case 'gateThresholdDb': this.wasm.dsp_set_gate_threshold_db(value); break;
      case 'gateEnabled': this.wasm.dsp_set_gate_enabled(value ? 1 : 0); break;
      case 'bypass': this.wasm.dsp_set_bypass(value ? 1 : 0); break;
      case 'panicMute': this.wasm.dsp_set_panic_mute(value ? 1 : 0); break;
      case 'pitchSemitones': this.wasm.dsp_pitch_set_semitones(value); break;
      case 'pitchBlend': this.wasm.dsp_pitch_set_blend(value); break;
      case 'pitchToneHz': this.wasm.dsp_pitch_set_tone_hz(value); break;
      case 'ringFreqHz': this.wasm.dsp_ring_set_freq_hz(value); break;
      case 'ringWaveform': this.wasm.dsp_ring_set_waveform(value); break;
      case 'ringEnvMod': this.wasm.dsp_ring_set_env_mod(value); break;
      case 'ringBlend': this.wasm.dsp_ring_set_blend(value); break;
      case 'reverbDecay': this.wasm.dsp_reverb_set_decay(value); break;
      case 'reverbDamping': this.wasm.dsp_reverb_set_damping(value); break;
      case 'reverbPreDelayMs': this.wasm.dsp_reverb_set_pre_delay_ms(value); break;
      case 'reverbModDepth': this.wasm.dsp_reverb_set_mod_depth(value); break;
      case 'reverbBlend': this.wasm.dsp_reverb_set_blend(value); break;
      case 'reverbTrails': this.wasm.dsp_reverb_set_trails(value ? 1 : 0); break;
      case 'granularMode': this.wasm.dsp_granular_set_mode(value); break;
      case 'granularBlend': this.wasm.dsp_granular_set_blend(value); break;
      case 'granularFeedback': this.wasm.dsp_granular_set_feedback(value); break;
      case 'granularDelayPitch': this.wasm.dsp_granular_set_delay_pitch(value); break;
      case 'granularParam': this.wasm.dsp_granular_set_param(value); break;
      case 'granularChop': this.wasm.dsp_granular_set_chop(value); break;
      case 'granularFreeze': this.wasm.dsp_granular_set_freeze(value ? 1 : 0); break;
      case 'granularTrails': this.wasm.dsp_granular_set_trails(value ? 1 : 0); break;
      case 'compSustain': this.wasm.dsp_comp_set_sustain(value); break;
      case 'compAttackMs': this.wasm.dsp_comp_set_attack_ms(value); break;
      case 'compLevelDb': this.wasm.dsp_comp_set_level_db(value); break;
      case 'compBlend': this.wasm.dsp_comp_set_blend(value); break;
      case 'eqLowDb': this.wasm.dsp_eq_set_low_db(value); break;
      case 'eqMidDb': this.wasm.dsp_eq_set_mid_db(value); break;
      case 'eqHighDb': this.wasm.dsp_eq_set_high_db(value); break;
      case 'eqVoicing': this.wasm.dsp_eq_set_voicing(value); break;
      case 'driveMode': this.wasm.dsp_drive_set_mode(value); break;
      case 'driveAmount': this.wasm.dsp_drive_set_drive(value); break;
      case 'driveToneHz': this.wasm.dsp_drive_set_tone_hz(value); break;
      case 'driveBlend': this.wasm.dsp_drive_set_blend(value); break;
      case 'modMode': this.wasm.dsp_mod_set_mode(value); break;
      case 'modRateHz': this.wasm.dsp_mod_set_rate_hz(value); break;
      case 'modDepth': this.wasm.dsp_mod_set_depth(value); break;
      case 'modFeedback': this.wasm.dsp_mod_set_feedback(value); break;
      case 'modBlend': this.wasm.dsp_mod_set_blend(value); break;
      case 'delayTimeMs': this.wasm.dsp_delay_set_time_ms(value); break;
      case 'delayFeedback': this.wasm.dsp_delay_set_feedback(value); break;
      case 'delayToneHz': this.wasm.dsp_delay_set_tone_hz(value); break;
      case 'delayBlend': this.wasm.dsp_delay_set_blend(value); break;
      case 'delayTrails': this.wasm.dsp_delay_set_trails(value ? 1 : 0); break;
      case 'tapeHeadMode': this.wasm.dsp_tape_set_head_mode(value); break;
      case 'tapeTimeMs': this.wasm.dsp_tape_set_time_ms(value); break;
      case 'tapeRepeats': this.wasm.dsp_tape_set_repeats(value); break;
      case 'tapeWowFlutter': this.wasm.dsp_tape_set_wow_flutter(value); break;
      case 'tapeAge': this.wasm.dsp_tape_set_tape_age(value); break;
      case 'tapeBlend': this.wasm.dsp_tape_set_blend(value); break;
      case 'tapeTrails': this.wasm.dsp_tape_set_trails(value ? 1 : 0); break;
      case 'h9Mode': this.wasm.dsp_h9_set_mode(value); break;
      case 'h9Size': this.wasm.dsp_h9_set_size(value); break;
      case 'h9Decay': this.wasm.dsp_h9_set_decay(value); break;
      case 'h9PitchAmount': this.wasm.dsp_h9_set_pitch_amount(value); break;
      case 'h9ModDepth': this.wasm.dsp_h9_set_mod_depth(value); break;
      case 'h9ToneHz': this.wasm.dsp_h9_set_tone_hz(value); break;
      case 'h9Blend': this.wasm.dsp_h9_set_blend(value); break;
      case 'h9Trails': this.wasm.dsp_h9_set_trails(value ? 1 : 0); break;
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
