/** Short, local UI tones. No remote assets, telemetry, speech or background replay. */
export class TradeSound {
  enabled = true;
  private context: AudioContext | null = null;
  private played = new Set<string>();
  loadPreference() {
    try {
      this.enabled = localStorage.getItem('stockperp.ui.sound') !== 'off';
    } catch {
      /* optional preference */
    }
    return this.enabled;
  }
  toggle() {
    this.enabled = !this.enabled;
    try {
      localStorage.setItem('stockperp.ui.sound', this.enabled ? 'on' : 'off');
    } catch {
      /* optional preference */
    }
    return this.enabled;
  }
  play(id: string, kind: 'tap' | 'success' | 'attention') {
    const key = id + ':' + kind;
    if (this.played.has(key)) return;
    this.played.add(key);
    if (this.played.size > 512) this.played.delete(this.played.values().next().value!);
    if (!this.enabled || document.hidden) return;
    try {
      this.context ??= new AudioContext();
      const ctx = this.context;
      // Only the tap from a user gesture may unlock audio; status updates never resume it.
      const ready = kind === 'tap' && ctx.state === 'suspended' ? ctx.resume() : Promise.resolve();
      void ready
        .then(() => {
          if (!this.enabled || document.hidden || ctx.state !== 'running') return;
          const tones = kind === 'success' ? [660, 880] : kind === 'attention' ? [330] : [520];
          tones.forEach((frequency, index) => {
            const oscillator = ctx.createOscillator(),
              gain = ctx.createGain();
            const at = ctx.currentTime + index * 0.075;
            oscillator.type = 'sine';
            oscillator.frequency.value = frequency;
            gain.gain.setValueAtTime(0, at);
            gain.gain.linearRampToValueAtTime(kind === 'tap' ? 0.025 : 0.04, at + 0.008);
            gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.07);
            oscillator.connect(gain);
            gain.connect(ctx.destination);
            oscillator.start(at);
            oscillator.stop(at + 0.08);
            oscillator.onended = () => {
              oscillator.disconnect();
              gain.disconnect();
            };
          });
        })
        .catch(() => undefined);
    } catch {
      /* Audio must never affect an order or its visual feedback. */
    }
  }
  close() {
    void this.context?.close().catch(() => undefined);
    this.context = null;
  }
}
