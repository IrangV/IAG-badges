import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import QRCode from 'qrcode';
import { Session } from '../session';
import { ProjectService } from '../project/project.service';
import { newId } from '../generation/generation';
import { apiError } from '../templates/access';
import {
  DISPLAY_OPTIONS,
  ScanDisplay,
  ScanLogEntry,
  ScanProject,
  ScanZone,
  ScanZoneBody,
  scanLink,
  shortDevice,
  ZONE_NAMES,
} from '../scan/scan';
type Editing = ScanZoneBody & { id: string; isNew: boolean };
const emptyZone = (projectId: string): Editing => ({
  id: newId(),
  isNew: true,
  projectId,
  name: '',
  repeat: 'once',
  zones: [],
  codes: [],
  templates: [],
  display: ['function'],
  active: true,
});
// Scan zones of the server projects (sign-in desk, ceremonies, meals…): access rules, fields shown
// on the scanner and public scanning link.
@Component({
  selector: 'app-scan-zones-page',
  imports: [DatePipe, RouterLink],
  templateUrl: './scan-zones.page.html',
  styleUrl: './scan-zones.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ScanZonesPage {
  session = inject(Session);
  private currentProject = inject(ProjectService);
  private router = inject(Router);
  zones = signal<ScanZone[]>([]);
  projects = signal<ScanProject[]>([]);
  editing = signal<Editing | null>(null);
  busy = signal(false);
  status = signal('');
  error = signal('');
  // Zone whose link QR code or log is open.
  qr = signal<{ zone: ScanZone; image: string } | null>(null);
  log = signal<{ zone: ScanZone; entries: ScanLogEntry[] } | null>(null);
  displayOptions = DISPLAY_OPTIONS;
  zoneNames = ZONE_NAMES;
  project = computed(() => this.projects().find((p) => p.id === this.editing()?.projectId));
  byProject = computed(() => {
    const groups = new Map<string, ScanZone[]>();
    for (const zone of this.zones())
      groups.set(zone.projectId, [...(groups.get(zone.projectId) ?? []), zone]);
    return [...groups].map(([id, zones]) => ({
      id,
      name: zones[0].projectName || id,
      event: zones[0].event,
      zones,
    }));
  });
  constructor() {
    effect(() => {
      if (this.session.allows('scans', 'read')) void this.load();
      else this.zones.set([]);
    });
  }
  async load() {
    try {
      const [zones, projects] = await Promise.all([
        this.session.api('/api/scans/zones'),
        this.session.api('/api/scans/projects'),
      ]);
      if (!zones.ok || !projects.ok) throw Error();
      this.zones.set(await zones.json());
      this.projects.set(await projects.json());
    } catch {
      this.status.set('Unable to load the scan zones.');
    }
  }
  create() {
    // The current project by default, when it is saved on the server.
    const current = this.currentProject.id();
    const id = this.projects().some((p) => p.id === current) ? current! : this.projects()[0]?.id;
    this.error.set('');
    this.editing.set(emptyZone(id ?? ''));
  }
  edit(zone: ScanZone) {
    this.error.set('');
    this.editing.set({
      id: zone.id,
      isNew: false,
      projectId: zone.projectId,
      name: zone.name,
      repeat: zone.repeat,
      zones: zone.zones,
      codes: zone.codes,
      templates: zone.templates,
      display: zone.display,
      active: zone.active,
    });
  }
  patch(change: Partial<Editing>) {
    this.editing.update((zone) => zone && { ...zone, ...change });
  }
  // A new project: its zone labels, codes and templates differ.
  setProject(projectId: string) {
    this.patch({ projectId, zones: [], codes: [], templates: [] });
  }
  toggle(key: 'zones' | 'codes' | 'templates', value: string, on: boolean) {
    const zone = this.editing();
    if (!zone) return;
    const list = zone[key].filter((v) => v !== value);
    this.patch({ [key]: on ? [...list, value] : list });
  }
  // Displayed fields keep the order of the options.
  toggleDisplay(key: ScanDisplay, on: boolean) {
    const zone = this.editing();
    if (!zone) return;
    const chosen = new Set(zone.display);
    if (on) chosen.add(key);
    else chosen.delete(key);
    this.patch({ display: DISPLAY_OPTIONS.map((o) => o.key).filter((k) => chosen.has(k)) });
  }
  async submit() {
    const zone = this.editing();
    if (!zone) return;
    if (!zone.projectId || !zone.name.trim()) {
      this.error.set('Choose a project and enter a name.');
      return;
    }
    const { id, isNew: _, ...body } = zone;
    const saved = await this.put(id, { ...body, name: body.name.trim() });
    if (saved) {
      this.editing.set(null);
      this.status.set(`Scan zone "${saved.name}" saved.`);
    }
  }
  async setActive(zone: ScanZone, active: boolean) {
    const { id, key: _k, projectName: _p, event: _e, scans: _s, people: _n, ...body } = zone;
    const saved = await this.put(id, { ...body, active });
    if (saved) this.status.set(`"${saved.name}" is ${active ? 'open' : 'closed'}.`);
  }
  private async put(id: string, body: ScanZoneBody) {
    this.busy.set(true);
    this.error.set('');
    try {
      const response = await this.session.api(`/api/scans/zones/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw Error(await apiError(response, 'Unable to save the scan zone.'));
      const saved: ScanZone = await response.json();
      this.replace(saved);
      return saved;
    } catch (error) {
      this.error.set((error as Error).message);
      this.status.set((error as Error).message);
      return null;
    } finally {
      this.busy.set(false);
    }
  }
  private replace(saved: ScanZone) {
    this.zones.update((zones) =>
      zones.some((z) => z.id === saved.id)
        ? zones.map((z) => (z.id === saved.id ? saved : z))
        : [...zones, saved],
    );
  }
  scan(zone: ScanZone) {
    localStorage.setItem('eventflow-scan-zone', zone.id);
    void this.router.navigateByUrl('/scan');
  }
  async copyLink(zone: ScanZone) {
    try {
      await navigator.clipboard.writeText(scanLink(zone.key));
      this.status.set(`Scanning link of "${zone.name}" copied.`);
    } catch {
      this.status.set(`Scanning link: ${scanLink(zone.key)}`);
    }
  }
  async showQr(zone: ScanZone) {
    const image = await QRCode.toDataURL(scanLink(zone.key), { margin: 2, width: 320 });
    this.qr.set({ zone, image });
  }
  async renew(zone: ScanZone) {
    if (!confirm(`Create a new link for "${zone.name}"? The current link will stop working.`))
      return;
    const response = await this.session.api(`/api/scans/zones/${encodeURIComponent(zone.id)}/key`, {
      method: 'POST',
    });
    if (!response.ok) {
      this.status.set(await apiError(response, 'Unable to renew the link.'));
      return;
    }
    const saved: ScanZone = await response.json();
    this.replace(saved);
    if (this.qr()?.zone.id === saved.id) await this.showQr(saved);
    this.status.set(`New scanning link for "${saved.name}": the previous one no longer works.`);
  }
  async showLog(zone: ScanZone) {
    const response = await this.session.api(`/api/scans/zones/${encodeURIComponent(zone.id)}/log`);
    if (!response.ok) {
      this.status.set(await apiError(response, 'Unable to load the scans.'));
      return;
    }
    this.log.set({ zone, entries: await response.json() });
  }
  async remove(zone: ScanZone) {
    if (!confirm(`Delete "${zone.name}" and its ${zone.scans} recorded scans?`)) return;
    const response = await this.session.api(`/api/scans/zones/${encodeURIComponent(zone.id)}`, {
      method: 'DELETE',
    });
    if (!response.ok) {
      this.status.set(await apiError(response, 'Unable to delete the scan zone.'));
      return;
    }
    this.zones.update((zones) => zones.filter((z) => z.id !== zone.id));
    if (this.log()?.zone.id === zone.id) this.log.set(null);
    if (this.qr()?.zone.id === zone.id) this.qr.set(null);
    this.status.set(`"${zone.name}" deleted.`);
  }
  link(zone: ScanZone) {
    return scanLink(zone.key);
  }
  rules(zone: ScanZone) {
    const templates = this.projects().find((p) => p.id === zone.projectId)?.templates ?? [];
    const names = zone.templates.map((c) => templates.find((t) => t.code === c)?.name || c);
    const parts = [
      zone.zones.length ? `Zones ${zone.zones.join(', ')}` : '',
      zone.codes.length ? `Codes ${zone.codes.join(', ')}` : '',
      names.length ? `Badges ${names.join(', ')}` : '',
    ].filter(Boolean);
    return parts.length ? parts.join(' · ') : 'Every person of the project';
  }
  shown(zone: ScanZone) {
    const labels = zone.display.map((k) => DISPLAY_OPTIONS.find((o) => o.key === k)?.label ?? k);
    return ['Name', ...labels].join(', ');
  }
  shortDevice = shortDevice;
  // Short browser and system name from the user agent ("Chrome · Android").
  browser(userAgent: string) {
    const name = /Edg\//.test(userAgent)
      ? 'Edge'
      : /Firefox\//.test(userAgent)
        ? 'Firefox'
        : /Chrome\//.test(userAgent)
          ? 'Chrome'
          : /Safari\//.test(userAgent)
            ? 'Safari'
            : '';
    const system = /Android/.test(userAgent)
      ? 'Android'
      : /iPhone|iPad/.test(userAgent)
        ? 'iOS'
        : /Windows/.test(userAgent)
          ? 'Windows'
          : /Mac OS/.test(userAgent)
            ? 'macOS'
            : '';
    return [name, system].filter(Boolean).join(' · ');
  }
  statusLabel(status: ScanLogEntry['status']) {
    return { valid: 'Valid', already: 'Already scanned', invalid: 'Not valid' }[status];
  }
}
