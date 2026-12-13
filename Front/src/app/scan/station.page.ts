import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Title } from '@angular/platform-browser';
import { postScan, ScanRequest } from './scan';
import { ScannerComponent } from './scanner.component';
interface Station {
  name: string;
  active: boolean;
  projectName: string;
  event: string;
}
// Public scanning link /scan/<key>: no account, the secret key designates the zone.
@Component({
  selector: 'app-station-page',
  imports: [ScannerComponent],
  template: `
    <app-scanner [check]="check" [enabled]="!!station()?.active">
      <div class="bar">
        @if (station(); as s) {
          <div>
            <strong>{{ s.name }}</strong>
            <small>{{ s.event || s.projectName }}</small>
          </div>
          @if (!s.active) {
            <span class="closed">Closed</span>
          }
        } @else {
          <strong>{{ error() || 'Loading the scan zone…' }}</strong>
        }
      </div>
    </app-scanner>
  `,
  styleUrl: './scan-bar.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StationPage {
  station = signal<Station | null>(null);
  error = signal('');
  private title = inject(Title);
  private url = `/api/station/${encodeURIComponent(inject(ActivatedRoute).snapshot.paramMap.get('key') ?? '')}`;
  check = (request: ScanRequest) =>
    postScan(
      (body) =>
        fetch(this.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }),
      request,
    );
  constructor() {
    void this.load();
  }
  private async load() {
    try {
      const response = await fetch(this.url);
      if (response.status === 404) throw Error('This scanning link is not valid or has expired.');
      if (!response.ok) throw Error('Server unreachable. Reload the page.');
      const station: Station = await response.json();
      this.station.set(station);
      this.title.setTitle(`Scan · ${station.name}`);
    } catch (error) {
      this.error.set((error as Error).message);
    }
  }
}
