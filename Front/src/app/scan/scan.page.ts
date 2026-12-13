import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { Session } from '../session';
import { postScan, ScanRequest, ScanZone } from './scan';
import { ScannerComponent } from './scanner.component';
const LAST_ZONE = 'eventflow-scan-zone';
// Scanner for signed-in users with the "scans" grant: the zone is chosen at the top of the screen.
@Component({
  selector: 'app-scan-page',
  imports: [ScannerComponent, RouterLink],
  template: `
    <app-scanner [check]="check" [enabled]="!!zone()?.active" [suggestedAgent]="session.name()">
      <div class="bar">
        <a
          [routerLink]="session.allows('scans', 'read') ? '/scan-zones' : '/'"
          aria-label="Back to the application"
          title="Back"
          >‹</a
        >
        @if (!session.token()) {
          <div><strong>Badge scanning</strong><small>Sign in to choose a scan zone</small></div>
          <button type="button" class="sign-in" (click)="session.sso('/scan')">Sign in</button>
        } @else if (!session.username()) {
          <div><strong>Signing in…</strong></div>
        } @else if (!session.allows('scans', 'read')) {
          <div>
            <strong>Badge scanning</strong><small>Your role does not allow scanning badges.</small>
          </div>
        } @else if (zones().length) {
          <label class="sr-only" for="scan-zone">Scan zone</label>
          <select id="scan-zone" [value]="zoneId()" (change)="choose($any($event.target).value)">
            <option value="" disabled [selected]="!zone()">Choose a scan zone…</option>
            @for (z of zones(); track z.id) {
              <option [value]="z.id" [selected]="z.id === zoneId()">
                {{ z.name }} · {{ z.event || z.projectName }}{{ z.active ? '' : ' (closed)' }}
              </option>
            }
          </select>
        } @else {
          <div>
            <strong>No scan zone</strong
            ><small>{{ status() || 'Create one on the Scan zones page.' }}</small>
          </div>
        }
      </div>
    </app-scanner>
  `,
  styleUrls: ['./scan-bar.scss'],
  styles: `
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ScanPage {
  session = inject(Session);
  zones = signal<ScanZone[]>([]);
  zoneId = signal(localStorage.getItem(LAST_ZONE) || '');
  zone = computed(() => this.zones().find((z) => z.id === this.zoneId()) ?? null);
  status = signal('');
  check = (request: ScanRequest) => {
    const id = this.zoneId();
    return postScan(
      (body) =>
        this.session.api(`/api/scans/zones/${encodeURIComponent(id)}/check`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
        }),
      request,
    );
  };
  constructor() {
    effect(() => {
      if (this.session.allows('scans', 'read')) void this.load();
      else this.zones.set([]);
    });
  }
  choose(id: string) {
    this.zoneId.set(id);
    localStorage.setItem(LAST_ZONE, id);
  }
  private async load() {
    try {
      const response = await this.session.api('/api/scans/zones');
      if (!response.ok) throw Error();
      const zones: ScanZone[] = await response.json();
      this.zones.set(zones);
      // A single zone is chosen at once; a forgotten zone is dropped.
      if (!zones.some((z) => z.id === this.zoneId()))
        this.choose(zones.length === 1 ? zones[0].id : '');
    } catch {
      this.status.set('Unable to load the scan zones.');
    }
  }
}
