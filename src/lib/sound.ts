"use client";

/**
 * In-App Sound Synthesizer (macOS Style)
 * Uses Web Audio API to generate authentic, crystal-clear macOS-style chimes
 * without external audio files or network dependencies.
 */

class SoundEngine {
  private ctx: AudioContext | null = null;
  private enabled: boolean = true;
  private volume: number = 0.8;
  private listeners: Set<() => void> = new Set();

  constructor() {
    if (typeof window !== "undefined") {
      try {
        const stored = localStorage.getItem("calibrain_sound_enabled");
        if (stored !== null) this.enabled = stored === "true";
        const storedVol = localStorage.getItem("calibrain_sound_volume");
        if (storedVol !== null) {
          const v = parseFloat(storedVol);
          if (!isNaN(v)) this.volume = Math.max(0, Math.min(1, v));
        }
      } catch {
        // ignore localStorage errors
      }

      // Automatically unlock AudioContext on the first user interaction
      const unlock = () => {
        this.resume();
        window.removeEventListener("pointerdown", unlock);
        window.removeEventListener("keydown", unlock);
      };
      window.addEventListener("pointerdown", unlock, { passive: true });
      window.addEventListener("keydown", unlock, { passive: true });
    }
  }

  private getContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public resume(): void {
    this.getContext();
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(val: boolean): void {
    this.enabled = val;
    try {
      localStorage.setItem("calibrain_sound_enabled", String(val));
    } catch {
      // ignore
    }
    this.notify();
  }

  public toggle(): boolean {
    this.setEnabled(!this.enabled);
    return this.enabled;
  }

  public getVolume(): number {
    return this.volume;
  }

  public setVolume(val: number): void {
    this.volume = Math.max(0, Math.min(1, val));
    try {
      localStorage.setItem("calibrain_sound_volume", String(this.volume));
    } catch {
      // ignore
    }
    this.notify();
  }

  public subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    this.listeners.forEach((fn) => fn());
  }

  /**
   * macOS Glass Chime: Bell-like resonance with harmonic overtone decay
   */
  private playChimeTone(
    freqs: number[],
    delays: number[],
    decay = 0.55,
    type: OscillatorType = "sine",
    harmonic = false
  ): void {
    if (!this.enabled || this.volume <= 0) return;
    const ctx = this.getContext();
    if (!ctx) return;

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(this.volume * 0.45, ctx.currentTime);
    masterGain.connect(ctx.destination);

    freqs.forEach((freq, idx) => {
      const startAt = ctx.currentTime + (delays[idx] || 0);

      // Fundamental oscillator
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, startAt);

      // Mallet attack and smooth exponential decay (avoid clicks with a floor value)
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(0.7, startAt + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + decay);

      osc.connect(gain);
      gain.connect(masterGain);

      osc.start(startAt);
      osc.stop(startAt + decay + 0.05);

      // High glass harmonic shimmer for macOS signature glass bell sound
      if (harmonic) {
        const harmOsc = ctx.createOscillator();
        const harmGain = ctx.createGain();
        harmOsc.type = "sine";
        harmOsc.frequency.setValueAtTime(freq * 2.76, startAt);

        harmGain.gain.setValueAtTime(0.0001, startAt);
        harmGain.gain.exponentialRampToValueAtTime(0.25, startAt + 0.006);
        harmGain.gain.exponentialRampToValueAtTime(0.0001, startAt + decay * 0.4);

        harmOsc.connect(harmGain);
        harmGain.connect(masterGain);

        harmOsc.start(startAt);
        harmOsc.stop(startAt + decay * 0.4 + 0.05);
      }
    });

    const maxDelay = delays.length ? Math.max(...delays) : 0;
    setTimeout(() => {
      try {
        masterGain.disconnect();
      } catch {
        // ignore disconnect errors
      }
    }, Math.ceil((maxDelay + decay + 0.15) * 1000));
  }

  /**
   * Signal Generated Sound:
   * - Long: Bright ascending macOS glass chime [659Hz, 880Hz, 1318Hz] (E5 -> A5 -> E6)
   * - Short: Crisp descending glass bell [1046Hz, 784Hz, 587Hz] (C6 -> G5 -> D5)
   * - Flat / Waiting: Soft resonant single droplet ping [880Hz]
   */
  public playSignalSound(action?: string): void {
    if (!this.enabled) return;
    const act = String(action || "").toLowerCase();

    if (act === "long") {
      // Ascending double glass chime with overtone shimmer
      this.playChimeTone([659.25, 880.0, 1318.51], [0, 0.07, 0.14], 0.65, "sine", true);
    } else if (act === "short") {
      // Descending dual glass chime
      this.playChimeTone([1046.5, 783.99, 587.33], [0, 0.07, 0.14], 0.65, "sine", true);
    } else {
      // Neutral glass droplet ping
      this.playChimeTone([880.0], [0], 0.45, "sine", true);
    }
  }

  /**
   * Auto Trade Triggered Sound:
   * Rich, affirmative macOS "Hero" / execution arpeggio chord
   * Played when an order is submitted or filled by the bot.
   */
  public playTradeSound(type: "open" | "close" | "maker" | "error" = "open"): void {
    if (!this.enabled || this.volume <= 0) return;
    const ctx = this.getContext();
    if (!ctx) return;

    if (type === "error") {
      // Low dual thud (like macOS Basso)
      this.playChimeTone([196.0, 146.83], [0, 0.06], 0.4, "triangle", false);
      return;
    }

    if (type === "close") {
      // Double bright exit chime
      this.playChimeTone([783.99, 1174.66], [0, 0.09], 0.7, "sine", true);
      return;
    }

    // "open" or "maker": Triumphant, rich 4-tone chord with gentle delay strum
    // [523Hz (C5), 659Hz (E5), 784Hz (G5), 1046Hz (C6)]
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(this.volume * 0.5, ctx.currentTime);
    masterGain.connect(ctx.destination);

    const notes = [523.25, 659.25, 783.99, 1046.5];
    const delays = [0, 0.035, 0.07, 0.11];

    notes.forEach((freq, idx) => {
      const startAt = ctx.currentTime + delays[idx];
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, startAt);

      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(0.65, startAt + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.85);

      osc.connect(gain);
      gain.connect(masterGain);

      osc.start(startAt);
      osc.stop(startAt + 0.9);
    });

    // Subtly layered high ping for crisp metallic strike
    const sparkOsc = ctx.createOscillator();
    const sparkGain = ctx.createGain();
    sparkOsc.type = "triangle";
    sparkOsc.frequency.setValueAtTime(2093.0, ctx.currentTime + 0.11);
    sparkGain.gain.setValueAtTime(0.0001, ctx.currentTime + 0.11);
    sparkGain.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + 0.12);
    sparkGain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.5);

    sparkOsc.connect(sparkGain);
    sparkGain.connect(masterGain);

    sparkOsc.start(ctx.currentTime + 0.11);
    sparkOsc.stop(ctx.currentTime + 0.55);

    setTimeout(() => {
      try {
        masterGain.disconnect();
      } catch {
        // ignore disconnect errors
      }
    }, 1200);
  }
}

export const sound = new SoundEngine();
