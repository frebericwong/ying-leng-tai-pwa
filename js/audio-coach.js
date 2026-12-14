/**
 * CantoneseAudioCoach: Zero-dependency Offline Web Speech + Synthesized WebAudio Coach.
 *
 * Modes:
 * - 'voice': Cantonese (zh-HK / yue-HK) TTS guidance with 2.8s anti-spam cooldown + chimes/shutter
 * - 'chime': Silent TTS, WebAudio chimes + heartbeat + mechanical shutter only
 * - 'mute':  Completely silent
 */

const VALID_MODES = new Set(['voice', 'chime', 'mute']);
const SPEAK_COOLDOWN_MS = 2800;
const SAME_TEXT_COOLDOWN_MS = 5600;

export class CantoneseAudioCoach {
  constructor() {
    this._mode = 'voice';
    this._audioCtx = null;
    this._noiseBuffer = null;
    this._unlocked = false;

    this._cantoneseVoice = null;
    this._lastSpeakMs = -Infinity;
    this._lastSpokenText = '';
    this._lastChimeMs = -Infinity;
    this._lastHeartbeatMs = -Infinity;

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      this._refreshVoices();
      window.speechSynthesis.addEventListener?.('voiceschanged', () => {
        this._refreshVoices();
      });
    }
  }

  _now() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  _ensureAudioContext() {
    if (typeof window === 'undefined') return null;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;

    if (!this._audioCtx) {
      try {
        this._audioCtx = new Ctor();
      } catch {
        return null;
      }
    }
    if (this._audioCtx.state === 'suspended') {
      try {
        this._audioCtx.resume();
      } catch {
        // ignore
      }
    }
    return this._audioCtx;
  }

  _refreshVoices() {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      const voices = window.speechSynthesis.getVoices?.() || [];
      const normalize = (s) => (s || '').toLowerCase().replace(/_/g, '-');
      this._cantoneseVoice =
        voices.find((v) => normalize(v.lang) === 'zh-hk') ||
        voices.find((v) => normalize(v.lang).startsWith('yue')) ||
        voices.find((v) => /cantonese|hong kong|粵語|廣東話|sin-ji/i.test(v.name || '')) ||
        voices.find((v) => normalize(v.lang).startsWith('zh-')) ||
        null;
    } catch {
      this._cantoneseVoice = null;
    }
  }

  /**
   * Synchronously unlocks WebAudio & iOS Safari SpeechSynthesis inside a user tap gesture.
   */
  unlockInGesture() {
    const ctx = this._ensureAudioContext();
    if (ctx) {
      try {
        const buffer = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(ctx.destination);
        src.start(0);
      } catch {
        // ignore
      }
    }

    if (
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      typeof SpeechSynthesisUtterance !== 'undefined'
    ) {
      try {
        this._refreshVoices();
        window.speechSynthesis.cancel();
        const prime = new SpeechSynthesisUtterance('');
        prime.lang = this._cantoneseVoice?.lang || 'zh-HK';
        prime.volume = 0;
        if (this._cantoneseVoice) {
          prime.voice = this._cantoneseVoice;
        }
        window.speechSynthesis.speak(prime);
      } catch {
        // ignore
      }
    }

    this._unlocked = true;
    return true;
  }

  setMode(mode) {
    const next = VALID_MODES.has(mode) ? mode : 'voice';
    this._mode = next;
    if (next !== 'voice' && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }

  getMode() {
    return this._mode;
  }

  speakCue(voiceText, { force = false } = {}) {
    if (this._mode !== 'voice') return false;
    if (!voiceText || typeof voiceText !== 'string') return false;
    const text = voiceText.trim();
    if (!text) return false;

    if (
      typeof window === 'undefined' ||
      !('speechSynthesis' in window) ||
      typeof SpeechSynthesisUtterance === 'undefined'
    ) {
      return false;
    }

    const now = this._now();
    if (!force) {
      if (now - this._lastSpeakMs < SPEAK_COOLDOWN_MS) return false;
      if (
        text === this._lastSpokenText &&
        now - this._lastSpeakMs < SAME_TEXT_COOLDOWN_MS
      ) {
        return false;
      }
      if (window.speechSynthesis.speaking) return false;
    } else {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }

    try {
      if (!this._cantoneseVoice) {
        this._refreshVoices();
      }
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = this._cantoneseVoice?.lang || 'zh-HK';
      if (this._cantoneseVoice) {
        utter.voice = this._cantoneseVoice;
      }
      utter.rate = 1.06;
      utter.pitch = 1.02;
      utter.volume = 0.96;

      this._lastSpeakMs = now;
      this._lastSpokenText = text;
      window.speechSynthesis.speak(utter);
      return true;
    } catch {
      return false;
    }
  }

  playAlignChime() {
    if (this._mode === 'mute') return false;
    const now = this._now();
    if (now - this._lastChimeMs < 400) return false;
    this._lastChimeMs = now;

    const ctx = this._ensureAudioContext();
    if (!ctx) return false;

    const t = ctx.currentTime;
    this._playTone(ctx, 1046.5, t, 0.14, 0.12, 'sine'); // C6
    this._playTone(ctx, 1318.51, t + 0.07, 0.18, 0.13, 'sine'); // E6
    return true;
  }

  playLockHeartbeat() {
    if (this._mode === 'mute') return false;
    const now = this._now();
    if (now - this._lastHeartbeatMs < 320) return false;
    this._lastHeartbeatMs = now;

    const ctx = this._ensureAudioContext();
    if (!ctx) return false;

    const t = ctx.currentTime;
    // Double subtle tactile pulse ("lub-dub")
    this._playTone(ctx, 175, t, 0.08, 0.16, 'triangle');
    this._playTone(ctx, 235, t + 0.11, 0.09, 0.18, 'triangle');
    return true;
  }

  playShutterSound(shotIndex = 0, totalShots = 3) {
    if (this._mode === 'mute') return false;
    const ctx = this._ensureAudioContext();
    if (!ctx) return false;

    const t = ctx.currentTime;

    // 1. Crisp filtered mechanical shutter noise transient
    const noiseLen = Math.floor(ctx.sampleRate * 0.035);
    if (!this._noiseBuffer || this._noiseBuffer.length !== noiseLen) {
      this._noiseBuffer = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
      const data = this._noiseBuffer.getChannelData(0);
      for (let i = 0; i < noiseLen; i += 1) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (noiseLen * 0.28));
      }
    }

    try {
      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = this._noiseBuffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(2400, t);
      filter.Q.setValueAtTime(1.4, t);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.35, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.034);

      noiseSrc.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      noiseSrc.start(t);

      // 2. First curtain metallic snap
      const osc1 = ctx.createOscillator();
      const g1 = ctx.createGain();
      osc1.type = 'triangle';
      osc1.frequency.setValueAtTime(1650, t);
      osc1.frequency.exponentialRampToValueAtTime(280, t + 0.025);
      g1.gain.setValueAtTime(0.2, t);
      g1.gain.exponentialRampToValueAtTime(0.001, t + 0.026);
      osc1.connect(g1);
      g1.connect(ctx.destination);
      osc1.start(t);
      osc1.stop(t + 0.03);

      // 3. Second curtain settle click (+45ms)
      const osc2 = ctx.createOscillator();
      const g2 = ctx.createGain();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(980, t + 0.045);
      osc2.frequency.exponentialRampToValueAtTime(210, t + 0.07);
      g2.gain.setValueAtTime(0.14, t + 0.045);
      g2.gain.exponentialRampToValueAtTime(0.001, t + 0.072);
      osc2.connect(g2);
      g2.connect(ctx.destination);
      osc2.start(t + 0.045);
      osc2.stop(t + 0.075);

      // 4. Final shot bright confirmation ping
      if (shotIndex >= Math.max(1, totalShots)) {
        this._playTone(ctx, 1567.98, t + 0.09, 0.16, 0.1, 'sine'); // G6
      }
      return true;
    } catch {
      return false;
    }
  }

  _playTone(ctx, freq, startTime, durationSec, peakGain, type = 'sine') {
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, startTime);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(startTime);
      osc.stop(startTime + durationSec + 0.01);
    } catch {
      // ignore
    }
  }
}
