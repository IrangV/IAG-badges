import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import {
  deviceId,
  DISPLAY_OPTIONS,
  localDay,
  saveAgent,
  savedAgent,
  ScanRequest,
  ScanResult,
  shortDevice,
  TEST_VALID_CODE,
  testScan,
} from './scan';
type Decoder = (video: HTMLVideoElement) => Promise<string | null>;
interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
interface BarcodeDetectorClass {
  new (options: { formats: string[] }): BarcodeDetectorLike;
  getSupportedFormats(): Promise<string[]>;
}
interface WakeLockLike {
  release(): Promise<void>;
}
// The same badge kept in front of the camera is not read again during this delay.
const SAME_CODE_DELAY = 5000;
// How long each result stays on screen before going back to "ready" (the next badge read replaces
// it at once; a tap clears it).
const SHOW_FOR = { valid: 3000, already: 5000, invalid: 5000, error: 5000 };
const TONES = { valid: [880], already: [520, 520], invalid: [220], error: [220] };
// Live QR scanner: a small camera square at the top reads continuously, without any button, and
// every code read is sent to `check` with this device's id and agent; the result fills the lower
// two thirds in green, orange or red. The agent's name or code is asked once per device.
@Component({
  selector: 'app-scanner',
  imports: [DatePipe],
  templateUrl: './scanner.component.html',
  styleUrl: './scanner.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ScannerComponent {
  check = input.required<(request: ScanRequest) => Promise<ScanResult>>();
  // False while no zone is chosen: the camera runs but nothing is sent.
  enabled = input(true);
  // Proposed agent name (signed-in user) when the device has none yet.
  suggestedAgent = input('');
  device = deviceId();
  deviceLabel = shortDevice(this.device);
  agent = signal(savedAgent());
  // Agent form open: on first use of the device, or to change agent.
  askAgent = signal(!this.agent());
  agentDraft = signal('');
  // Codes are only sent once the device knows who scans.
  // Test mode: codes are checked locally (testScan), without zone, server or log.
  testMode = signal(false);
  // Times the valid test code was accepted since the last reset (Init).
  private testSeen: string[] = [];
  ready = computed(() => !!this.agent() && !this.askAgent() && (this.testMode() || this.enabled()));
  video = viewChild.required<ElementRef<HTMLVideoElement>>('video');
  state = signal<'starting' | 'running' | 'denied' | 'unsupported' | 'failed'>('starting');
  result = signal<ScanResult | null>(null);
  busy = signal(false);
  manualOpen = signal(false);
  manual = signal('');
  displayLabels = Object.fromEntries(DISPLAY_OPTIONS.map((o) => [o.key, o.label]));
  private stream: MediaStream | null = null;
  private decode: Decoder | null = null;
  private loop?: ReturnType<typeof setTimeout>;
  private hideTimer?: ReturnType<typeof setTimeout>;
  private last = { code: '', at: 0 };
  private wakeLock: WakeLockLike | null = null;
  private audio: AudioContext | null = null;
  private destroyed = false;
  constructor() {
    // The signed-in user's name arrives after /api/me: proposed while the field is empty.
    effect(() => {
      const suggestion = this.suggestedAgent();
      if (suggestion && !untracked(this.agentDraft)) this.agentDraft.set(suggestion);
    });
    afterNextRender(() => void this.start());
    // Phones cut the camera of a hidden page: restart it when the page comes back.
    const visibility = () => (document.hidden ? this.stop() : void this.start());
    document.addEventListener('visibilitychange', visibility);
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      document.removeEventListener('visibilitychange', visibility);
      clearTimeout(this.hideTimer);
      this.stop();
      void this.audio?.close();
    });
  }
  async start() {
    if (this.stream || this.destroyed) return;
    if (!isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      this.state.set('unsupported');
      return;
    }
    this.state.set('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
      });
      if (this.destroyed || document.hidden) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      const video = this.video().nativeElement;
      video.srcObject = stream;
      await video.play();
      this.decode ??= await decoder();
      this.state.set('running');
      void this.keepAwake();
      this.tick();
    } catch (error) {
      this.stop();
      const name = (error as DOMException)?.name;
      this.state.set(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'failed');
    }
  }
  private stop() {
    clearTimeout(this.loop);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.wakeLock?.release().catch(() => undefined);
    this.wakeLock = null;
  }
  private tick() {
    clearTimeout(this.loop);
    this.loop = setTimeout(async () => {
      if (!this.stream) return;
      // Reading goes on while a result is shown: the next badge replaces it.
      if (this.ready() && !this.busy() && this.decode) {
        const code = await this.decode(this.video().nativeElement).catch(() => null);
        if (code) await this.handle(code);
      }
      this.tick();
    }, 120);
  }
  private async handle(code: string) {
    const now = Date.now();
    if (code === this.last.code && now - this.last.at < SAME_CODE_DELAY) return;
    this.last = { code, at: now };
    this.busy.set(true);
    try {
      if (this.testMode()) {
        const result = testScan(code, this.testSeen);
        if (code === TEST_VALID_CODE) this.testSeen = [...this.testSeen, new Date().toISOString()];
        this.show(result);
      } else
        this.show(
          await this.check()({ code, day: localDay(), device: this.device, agent: this.agent() }),
        );
    } finally {
      this.busy.set(false);
    }
  }
  submitManual() {
    const code = this.manual().trim();
    if (!code || this.busy() || !this.ready()) return;
    this.manual.set('');
    this.last = { code: '', at: 0 };
    void this.handle(code);
  }
  private show(result: ScanResult) {
    this.result.set(result);
    navigator.vibrate?.(result.status === 'valid' ? 90 : [160, 90, 160]);
    this.beep(TONES[result.status]);
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.dismiss(), SHOW_FOR[result.status]);
  }
  dismiss() {
    clearTimeout(this.hideTimer);
    this.result.set(null);
    // The badge may still be in front of the camera: its delay starts now.
    this.last = { ...this.last, at: Date.now() };
  }
  toggleTest() {
    this.testMode.update((on) => !on);
    this.resetTest();
  }
  // Init: the valid test code becomes green again, to test repeated scans.
  resetTest() {
    this.testSeen = [];
    this.last = { code: '', at: 0 };
    this.dismiss();
  }
  changeAgent() {
    this.agentDraft.set(this.agent() || this.suggestedAgent());
    this.askAgent.set(true);
  }
  submitAgent() {
    const agent = this.agentDraft().trim().slice(0, 120);
    if (!agent) return;
    saveAgent(agent);
    this.agent.set(agent);
    this.askAgent.set(false);
    this.result.set(null);
  }
  // Browsers only allow sound after a user gesture: the first tap unlocks it.
  unlockAudio() {
    if (this.audio) return;
    try {
      this.audio = new AudioContext();
    } catch {
      this.audio = null;
    }
  }
  private beep(frequencies: number[]) {
    const audio = this.audio;
    if (!audio || audio.state !== 'running') return;
    frequencies.forEach((frequency, i) => {
      const start = audio.currentTime + i * 0.18;
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.25, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.15);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.16);
    });
  }
  // The screen must not go to sleep between two badges.
  private async keepAwake() {
    const wakeLock = (
      navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockLike> } }
    ).wakeLock;
    this.wakeLock = (await wakeLock?.request('screen').catch(() => null)) ?? null;
  }
  // Displayed values of a green or orange result, in the zone's order (photo apart).
  details(result: ScanResult) {
    const person = result.person;
    if (!person) return [];
    return Object.entries(person)
      .filter(([key]) => !['lastname', 'firstname', 'photo'].includes(key))
      .map(([key, value]) => ({
        label: this.displayLabels[key] ?? key,
        value: Array.isArray(value) ? value.join(', ') : String(value ?? ''),
      }))
      .filter((item) => item.value);
  }
  retry() {
    this.stop();
    void this.start();
  }
}
// Native BarcodeDetector when it reads QR codes (Android Chrome), jsQR otherwise (iOS Safari…).
async function decoder(): Promise<Decoder> {
  const Detector = (globalThis as { BarcodeDetector?: BarcodeDetectorClass }).BarcodeDetector;
  if (Detector) {
    const formats = await Detector.getSupportedFormats().catch(() => [] as string[]);
    if (formats.includes('qr_code')) {
      const detector = new Detector({ formats: ['qr_code'] });
      return async (video) => (await detector.detect(video))[0]?.rawValue || null;
    }
  }
  const jsQR = (await import('jsqr')).default;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  return async (video) => {
    if (!video.videoWidth) return null;
    // Downscaled frame: fast enough on a phone, still sharp enough for a badge QR code.
    const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    return (
      jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' })?.data || null
    );
  };
}
