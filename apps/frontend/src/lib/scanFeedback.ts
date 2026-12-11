/**
 * Sound and vibration for the door scanner: at a noisy, dark entrance the result has to be
 * felt and heard, not only read. Browsers only allow audio after a user gesture, so the
 * scanner calls primeScanFeedback() from its "scan" button.
 */
export type ScanTone = 'success' | 'error' | 'warning';

let audio: AudioContext | null = null;

export function primeScanFeedback(): void {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    audio ??= new Ctor();
    if (audio.state === 'suspended') void audio.resume();
  } catch {
    audio = null;
  }
}

const VIBRATION: Record<ScanTone, number[]> = {
  success: [90],
  warning: [150, 80, 150],
  error: [300, 100, 300],
};

/** Two short high notes for success, a low long one otherwise. */
const NOTES: Record<ScanTone, { freq: number; at: number; length: number }[]> = {
  success: [
    { freq: 880, at: 0, length: 0.09 },
    { freq: 1320, at: 0.11, length: 0.12 },
  ],
  warning: [{ freq: 520, at: 0, length: 0.25 }],
  error: [{ freq: 220, at: 0, length: 0.45 }],
};

export function signalScan(tone: ScanTone): void {
  try {
    navigator.vibrate?.(VIBRATION[tone]);
  } catch {
    // Vibration is optional (iOS has none).
  }
  if (!audio) return;
  try {
    const start = audio.currentTime;
    for (const note of NOTES[tone]) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = tone === 'success' ? 'sine' : 'square';
      osc.frequency.value = note.freq;
      gain.gain.setValueAtTime(0.0001, start + note.at);
      gain.gain.exponentialRampToValueAtTime(0.25, start + note.at + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + note.at + note.length);
      osc.connect(gain).connect(audio.destination);
      osc.start(start + note.at);
      osc.stop(start + note.at + note.length + 0.02);
    }
  } catch {
    // Sound is a nicety; never let it break a check-in.
  }
}
