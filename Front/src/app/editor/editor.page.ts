import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { form, FormField, required, min, max, maxLength, readonly } from '@angular/forms/signals';
import QRCode from 'qrcode';
import { IconComponent } from './icon.component';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Session } from '../session';
import {
  applySuggestion,
  cleanCode,
  ProjectTemplate,
  readTemplate,
  Suggestion,
  suggestions,
  templateCode,
} from '../generation/generation';
import { ProjectService } from '../project/project.service';
// Template of the current project last edited here.
const ACTIVE_TEMPLATE = 'eventflow-project-template';
import {
  AccessEntry,
  AccessLevel,
  ADMIN_ROLE,
  apiError,
  levelNames,
  ServerTemplate,
  UserAccount,
  UserGroup,
  userLabel,
} from '../templates/access';
import {
  Badge,
  BadgeField,
  borderStyles,
  contrast,
  defaultSticker,
  defaultZones,
  initial,
  Kind,
  layoutSticker,
  layoutZones,
  normalize,
  StickerLayout,
  StickerOptions,
  StickerShape,
  stickerShapes,
  stickerPath,
  Side,
  squareShape,
  ZoneLayout,
  ZoneOptions,
  zoneFonts,
  zonePalette,
  ZoneShape,
  zoneShapeNames,
} from '../badge/badge';
@Component({
  selector: 'app-editor',
  imports: [FormField, IconComponent, RouterLink],
  templateUrl: './editor.page.html',
  styleUrl: './editor.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EditorPage {
  badge = signal<Badge>(this.restore());
  settings = form(this.badge, (s) => {
    required(s.name);
    maxLength(s.name, 150);
    min(s.width, 30);
    max(s.width, 500);
    min(s.height, 30);
    max(s.height, 500);
    readonly(s.width, { when: () => !this.canWrite('width') });
    readonly(s.height, { when: () => !this.canWrite('height') });
  });
  side = signal<Side>('front');
  selectedId = signal('4');
  selected = computed(() => this.badge().fields.find((f) => f.id === this.selectedId()));
  duplicateCode = computed(() => {
    const field = this.selected();
    return (
      field?.kind === 'access' &&
      !!field.code &&
      this.badge().fields.some(
        (f) => f.kind === 'access' && f.id !== field.id && f.code === field.code,
      )
    );
  });
  visible = computed(() => this.badge().fields.filter((f) => f.side === this.side()));
  zoneFonts = zoneFonts;
  contrast = contrast;
  shapeNames = zoneShapeNames;
  stickerShapes = stickerShapes;
  borderStyles = borderStyles;
  stickerLayouts = computed(() => {
    const badge = this.badge();
    const layouts: Record<string, StickerLayout> = {};
    for (const field of badge.fields)
      if (field.kind === 'access') layouts[field.id] = layoutSticker(field, badge);
    return layouts;
  });
  zoneLayouts = computed(() => {
    const badge = this.badge();
    const layouts: Record<string, ZoneLayout> = {};
    for (const field of badge.fields)
      if (field.kind === 'zones') layouts[field.id] = layoutZones(field, badge);
    return layouts;
  });
  status = signal('Draft saved on this device');
  zoom = signal(100);
  preview = signal(false);
  qr = signal('');
  canvasArea = viewChild<ElementRef<HTMLElement>>('canvasArea');
  area = signal({ width: 0, height: 0 });
  // The badge fills the canvas with a 5 % margin on every side (width or height, whichever limits
  // first, minus the ~25px paper label above it); zoom applies on top.
  badgeWidth = computed(() => {
    const { width, height } = this.area();
    const badge = this.badge();
    const fit =
      width && height
        ? Math.min(width * 0.9, ((height - 25) * 0.9 * badge.width) / badge.height)
        : 395;
    return Math.max(120, Math.round(fit * (this.zoom() / 100)));
  });
  sections = signal<Record<string, boolean>>(this.restoreSections());
  session = inject(Session);
  private router = inject(Router);
  // 'Edit' from 'My templates': /?template=<id>, opened as soon as the server list is loaded.
  private pendingOpen = inject(ActivatedRoute).snapshot.queryParamMap.get('template');
  token = this.session.token;
  grants = this.session.grants;
  busy = signal(false);
  templateId = signal(localStorage.getItem('eventflow-model-id') || 'default');
  templates = signal<ServerTemplate[]>([]);
  templatesOpen = signal(false);
  templatesLoading = signal(false);
  templatesError = signal('');
  templatesDialog = viewChild<ElementRef<HTMLDialogElement>>('templatesDialog');
  // Server template matching the draft (absent: never saved, copy or import).
  current = computed(() => this.templates().find((m) => m.id === this.templateId()));
  readOnly = computed(() => this.current()?.meta?.access === 'read');
  // 'Save' dialog: update or new template, and permissions.
  saveOpen = signal(false);
  saveDialog = viewChild<ElementRef<HTMLDialogElement>>('saveDialog');
  saveMode = signal<'update' | 'new'>('new');
  saveName = signal('');
  saveError = signal('');
  accessLoading = signal(false);
  access = signal<AccessEntry[]>([]);
  groups = signal<UserGroup[]>([]);
  users = signal<UserAccount[]>([]);
  principal = signal('');
  principalLevel = signal<AccessLevel>('read');
  levelNames = levelNames;
  userLabel = userLabel;
  canUpdate = computed(() => this.current()?.meta?.access === 'write');
  // Sharing: an administrator, on a new template or on a template whose permissions they manage.
  canShare = computed(
    () => this.session.admin() && (this.saveMode() === 'new' || !!this.current()?.meta?.manage),
  );
  // Users and groups not yet in the permission list (never oneself).
  principals = computed(() => {
    const taken = new Set(this.access().map((e) => `${e.type}:${e.id}`));
    return {
      groups: this.groups().filter((g) => !taken.has('group:' + g.id)),
      users: this.users().filter(
        (u) => u.username !== this.session.username() && !taken.has('user:' + u.username),
      ),
    };
  });
  deleted: BadgeField | undefined;
  // Project open in the editor: its templates are edited here one at a time (the active one), and
  // the same project is used by the badge generation page.
  private projects = inject(ProjectService);
  // Current project, chosen or created from the left menu (shared by every page).
  project = this.projects.project;
  activeCode = signal<string | null>(null);
  addMenu = viewChild<ElementRef<HTMLDetailsElement>>('addMenu');
  // Template waiting to be added: similar names to confirm.
  pendingTemplate = signal<{
    entry: ProjectTemplate;
    suggestions: Suggestion[];
    accepted: boolean[];
  } | null>(null);
  suggestDialog = viewChild<ElementRef<HTMLDialogElement>>('suggestDialog');
  activeEntry = computed(() => this.project()?.templates.find((t) => t.code === this.activeCode()));
  // Similar code or zone markers already used in another template of the project.
  private otherTemplates = computed(() =>
    (this.project()?.templates ?? []).filter((t) => t.code !== this.activeCode()),
  );
  projectSuggestions = computed(() =>
    this.activeEntry() ? suggestions(this.badge(), this.otherTemplates()) : [],
  );
  fieldSuggestion = computed(() => {
    const field = this.selected();
    if (!field) return undefined;
    return this.projectSuggestions().find((s) =>
      field.kind === 'zones' ? s.kind === 'zones' : s.kind === 'code' && s.current === field.code,
    );
  });
  readonly library: { kind: Kind; label: string; symbol: string }[] = [
    { kind: 'photo', label: 'Photo', symbol: '▧' },
    { kind: 'name', label: 'Last name', symbol: 'Aa' },
    { kind: 'firstname', label: 'First name', symbol: 'Aa' },
    { kind: 'function', label: 'Function', symbol: 'T' },
    { kind: 'text', label: 'Free text', symbol: '≡' },
    { kind: 'zones', label: 'Security zones', symbol: '◇' },
    { kind: 'qr', label: 'QR code', symbol: '▦' },
    { kind: 'access', label: 'Access sticker', symbol: '●' },
  ];
  private gesture?: {
    id: string;
    px: number;
    py: number;
    x: number;
    y: number;
    width: number;
    height: number;
    rect: DOMRect;
    mode: 'move' | 'resize' | 'rotate';
    // Centre of the field on screen, for rotation.
    cx: number;
    cy: number;
  };
  constructor() {
    effect((onCleanup) => {
      const element = this.canvasArea()?.nativeElement;
      if (!element) return;
      const observer = new ResizeObserver(([entry]) =>
        this.area.set({ width: entry.contentRect.width, height: entry.contentRect.height }),
      );
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    });
    // As soon as the session is ready: template list (permissions of the open draft, 'Open' dialog).
    effect(() => {
      if (!this.session.username()) this.templates.set([]);
      else if (this.session.allows('templates', 'read')) untracked(() => void this.loadTemplates());
    });
    afterRenderEffect(() => {
      for (const ref of [this.templatesDialog(), this.saveDialog(), this.suggestDialog()]) {
        const dialog = ref?.nativeElement;
        if (dialog && !dialog.open) dialog.showModal();
      }
    });
    effect(() => {
      const message = this.session.message();
      if (message) this.status.set(message);
    });
    effect(() => {
      try {
        localStorage.setItem('eventflow-badge', JSON.stringify(this.badge()));
      } catch {
        this.status.set('Local storage is full. Export the template to keep your changes.');
      }
    });
    // Every change of the badge is copied into the active template of the open project.
    effect(() => {
      const badge = this.badge();
      untracked(() => {
        const code = this.activeCode();
        if (!code) return;
        this.project.update((p) =>
          p
            ? {
                ...p,
                templates: p.templates.map((t) =>
                  t.code === code ? { ...t, name: badge.name || t.name, template: badge } : t,
                ),
              }
            : p,
        );
      });
    });
    // Another project chosen in the left menu: its last edited template (or the first) is opened.
    effect(() => {
      this.projects.id();
      untracked(() => {
        const project = this.project();
        if (!project) {
          this.activeCode.set(null);
          return;
        }
        const stored = localStorage.getItem(ACTIVE_TEMPLATE);
        const entry = project.templates.find((t) => t.code === stored) ?? project.templates[0];
        if (entry) this.selectProjectTemplate(entry.code);
        else this.setActive(null);
      });
    });
    void QRCode.toDataURL('f6a39c012f3a49ffb49f151df5b09177', { margin: 2, width: 256 }).then(
      (url) => this.qr.set(url),
    );
  }
  private restore(): Badge {
    try {
      const data = JSON.parse(localStorage.getItem('eventflow-badge') || 'null');
      return data?.fields && data?.backgrounds ? normalize(data) : structuredClone(initial);
    } catch {
      return structuredClone(initial);
    }
  }
  private restoreSections(): Record<string, boolean> {
    try {
      return JSON.parse(localStorage.getItem('eventflow-sections') || '{}');
    } catch {
      return {};
    }
  }
  isOpen(key: string): boolean {
    return this.sections()[key] ?? true;
  }
  toggleSection(key: string, event: Event) {
    const open = (event.target as HTMLDetailsElement).open;
    if (open === this.isOpen(key)) return;
    this.sections.update((s) => ({ ...s, [key]: open }));
    try {
      localStorage.setItem('eventflow-sections', JSON.stringify(this.sections()));
    } catch {}
  }
  stickerOptions(field: BadgeField): StickerOptions {
    return { ...defaultSticker(), ...field.sticker };
  }
  stickerIcon(shape: StickerShape) {
    return stickerPath(shape, 2, 2, 20, 16);
  }
  updateSticker(patch: Partial<StickerOptions>) {
    const field = this.selected();
    if (!field || field.kind !== 'access' || !this.canWrite('fields')) return;
    const sticker = { ...this.stickerOptions(field), ...patch };
    this.badge.update((b) => ({
      ...b,
      fields: b.fields.map((f) => {
        if (f.id !== field.id) return f;
        const updated = { ...f, sticker: sticker };
        return squareShape(sticker.shape) ? { ...updated, ...this.squared(updated, b) } : updated;
      }),
    }));
  }
  angle(value: number) {
    return ((Math.round(value) % 360) + 360) % 360;
  }
  stickerRotation(event: Event) {
    const value = Number((event.target as HTMLInputElement).value);
    if (!Number.isFinite(value)) return;
    this.updateSticker({ rotation: this.angle(value) });
  }
  stickerBorder(event: Event) {
    const value = Number((event.target as HTMLInputElement).value);
    if (!Number.isFinite(value)) return;
    this.updateSticker({ borderWidth: Math.max(0.1, Math.min(5, value)) });
  }
  // Rounds and squares: height (in %) recomputed to match the width in mm, within the badge bounds.
  private squared(field: BadgeField, badge: Badge, width = field.width) {
    const ratio = badge.width / badge.height;
    const size = Math.min(width, 100 - field.x, (100 - field.y) / ratio);
    return { width: size, height: size * ratio };
  }
  private keepsRatio(field: BadgeField) {
    return field.kind === 'access' && squareShape(this.stickerOptions(field).shape);
  }
  zoneOptions(field: BadgeField): ZoneOptions {
    return { ...defaultZones(), ...field.zones };
  }
  updateZones(patch: Partial<ZoneOptions>) {
    const field = this.selected();
    if (!field || field.kind !== 'zones' || !this.canWrite('fields')) return;
    const zones = { ...this.zoneOptions(field), ...patch };
    zones.colors = Array.from(
      { length: Math.max(zones.count, zones.colors.length) },
      (_, i) => zones.colors[i] || zonePalette[i % zonePalette.length],
    );
    zones.rows = Math.min(zones.rows, zones.count);
    this.badge.update((b) => ({
      ...b,
      fields: b.fields.map((f) => (f.id === field.id ? { ...f, zones } : f)),
    }));
  }
  zoneNumber(key: 'count' | 'rows' | 'margin' | 'padding', event: Event) {
    const value = Number((event.target as HTMLInputElement).value);
    if (!Number.isFinite(value)) return;
    const [lower, upper] =
      key === 'count'
        ? [1, 26]
        : key === 'rows'
          ? [1, this.selected()?.zones?.count ?? 26]
          : [0, 20];
    const bounded = Math.max(lower, Math.min(upper, value));
    this.updateZones({ [key]: key === 'count' || key === 'rows' ? Math.round(bounded) : bounded });
  }
  allAccessSize(event: Event) {
    const raw = (event.target as HTMLInputElement).value;
    const value = Number(raw);
    if (raw === '' || !Number.isFinite(value) || value <= 0) {
      this.updateZones({ allAccessSize: null });
      return;
    }
    this.updateZones({ allAccessSize: Math.round(Math.max(8, Math.min(72, value))) });
  }
  allAccessScale(key: 'allAccessScaleX' | 'allAccessScaleY', event: Event) {
    const value = Number((event.target as HTMLInputElement).value);
    if (!Number.isFinite(value)) return;
    this.updateZones({ [key]: Math.round(Math.max(10, Math.min(100, value))) });
  }
  allAccessBorder(event: Event) {
    const value = Number((event.target as HTMLInputElement).value);
    if (!Number.isFinite(value)) return;
    this.updateZones({ allAccessBorderWidth: Math.max(0, Math.min(5, value)) });
  }
  trianglePoints(zone: { x: number; y: number; size: number }) {
    const { x, y, size } = zone;
    return `${x + size / 2},${y} ${x + size},${y + size} ${x},${y + size}`;
  }
  cycleZoneShape(index: number) {
    const field = this.selected();
    if (!field) return;
    const zones = this.zoneOptions(field);
    const order = Object.keys(zoneShapeNames) as ZoneShape[];
    const current = zones.shapes[index] || zones.shape;
    const next = order[(order.indexOf(current) + 1) % order.length];
    const shapes = [...zones.shapes];
    shapes[index] = next === zones.shape ? null : next;
    this.updateZones({ shapes });
  }
  zoneColor(index: number, event: Event) {
    const field = this.selected();
    if (!field) return;
    const colors = [...this.zoneOptions(field).colors];
    colors[index] = (event.target as HTMLInputElement).value;
    this.updateZones({ colors });
  }
  canWrite(field: string): boolean {
    if (!this.token()) return true;
    const rules = this.grants()['templates']?.['write'] || [];
    return rules.includes('*') || rules.includes(field);
  }
  updateField(key: keyof BadgeField, value: string | number) {
    if (!this.canWrite('fields')) return;
    this.badge.update((b) => ({
      ...b,
      fields: b.fields.map((f) => (f.id === this.selectedId() ? { ...f, [key]: value } : f)),
    }));
  }
  numeric(key: 'x' | 'y' | 'width' | 'height' | 'size', event: Event) {
    const f = this.selected();
    if (!f) return;
    const value = Number((event.target as HTMLInputElement).value);
    if (!Number.isFinite(value)) return;
    const max =
      key === 'x'
        ? 100 - f.width
        : key === 'y'
          ? 100 - f.height
          : key === 'width'
            ? 100 - f.x
            : key === 'height'
              ? 100 - f.y
              : 72;
    if ((key === 'width' || key === 'height') && this.keepsRatio(f)) {
      if (!this.canWrite('fields')) return;
      const badge = this.badge();
      const width = key === 'width' ? value : (value * badge.height) / badge.width;
      const size = this.squared(f, badge, Math.max(1, width));
      this.badge.update((b) => ({
        ...b,
        fields: b.fields.map((item) => (item.id === f.id ? { ...item, ...size } : item)),
      }));
      return;
    }
    this.updateField(
      key,
      Math.max(key === 'x' || key === 'y' ? 0 : key === 'size' ? 8 : 1, Math.min(max, value)),
    );
  }
  text(event: Event) {
    this.updateField('value', (event.target as HTMLInputElement).value);
  }
  code(event: Event) {
    const input = event.target as HTMLInputElement;
    const code = input.value
      .toUpperCase()
      // NFD separates accents from letters; the final filter removes them.
      .normalize('NFD')
      .replace(/\s+/g, '_')
      .replace(/[^A-Z0-9_-]/g, '')
      .slice(0, 40);
    input.value = code;
    if (!this.canWrite('fields')) return;
    this.badge.update((b) => ({
      ...b,
      fields: b.fields.map((f) => {
        if (f.id !== this.selectedId()) return f;
        const { code: _, ...rest } = f;
        return code ? { ...rest, code } : rest;
      }),
    }));
  }
  color(event: Event) {
    this.updateField('color', (event.target as HTMLInputElement).value);
  }
  format(event: Event) {
    const value = (event.target as HTMLSelectElement).value;
    const dimensions: Record<string, number[]> = {
      A5: [148, 210],
      A6: [105, 148],
      A7: [74, 105],
      custom: [this.badge().width, this.badge().height],
    };
    this.badge.update((b) => ({
      ...b,
      format: value,
      width: dimensions[value][0],
      height: dimensions[value][1],
    }));
  }
  add(kind: Kind) {
    if (!this.canWrite('fields')) return;
    const id = crypto.randomUUID();
    const label = this.library.find((f) => f.kind === kind)!.label;
    this.badge.update((b) => ({
      ...b,
      fields: [
        ...b.fields,
        {
          id,
          kind,
          label,
          value: kind === 'zones' ? 'ZONE A · ZONE B' : kind === 'access' ? 'VIP' : label,
          x: 10,
          y: 38,
          width: kind === 'qr' || kind === 'photo' ? 28 : kind === 'access' ? 20 : 80,
          // Round sticker by default: same height as width, in mm.
          height:
            kind === 'qr' || kind === 'photo'
              ? 20
              : kind === 'access'
                ? (20 * b.width) / b.height
                : 8,
          size: 18,
          color: '#13213d',
          side: this.side(),
          ...(kind === 'zones' ? { zones: defaultZones() } : {}),
          ...(kind === 'access' ? { sticker: defaultSticker() } : {}),
        },
      ],
    }));
    this.selectedId.set(id);
  }
  remove() {
    if (!this.canWrite('fields')) return;
    this.deleted = this.selected();
    this.badge.update((b) => ({
      ...b,
      fields: b.fields.filter((f) => f.id !== this.selectedId()),
    }));
    this.status.set('Field deleted. You can undo.');
  }
  undo() {
    if (this.deleted) {
      const field = this.deleted;
      this.badge.update((b) => ({ ...b, fields: [...b.fields, field] }));
      this.deleted = undefined;
    }
  }
  start(event: PointerEvent, field: BadgeField, mode: 'move' | 'resize' | 'rotate' = 'move') {
    if (this.preview() || !this.canWrite('fields')) return;
    event.preventDefault();
    event.stopPropagation();
    this.selectedId.set(field.id);
    const target = event.currentTarget as HTMLElement;
    const box = target.closest('.badge-field')!.getBoundingClientRect();
    this.gesture = {
      id: field.id,
      px: event.clientX,
      py: event.clientY,
      x: field.x,
      y: field.y,
      width: field.width,
      height: field.height,
      rect: target.closest('.badge')!.getBoundingClientRect(),
      mode,
      cx: box.left + box.width / 2,
      cy: box.top + box.height / 2,
    };
    target.setPointerCapture(event.pointerId);
  }
  move(event: PointerEvent) {
    const g = this.gesture;
    if (!g) return;
    if (g.mode === 'rotate') {
      // 0° when the pointer is above the centre; Shift snaps in 15° steps.
      const angle = (Math.atan2(event.clientY - g.cy, event.clientX - g.cx) * 180) / Math.PI + 90;
      const step = event.shiftKey ? 15 : 1;
      this.updateSticker({ rotation: this.angle(Math.round(angle / step) * step) });
      return;
    }
    const dx = ((event.clientX - g.px) / g.rect.width) * 100,
      dy = ((event.clientY - g.py) / g.rect.height) * 100;
    this.badge.update((b) => ({
      ...b,
      fields: b.fields.map((f) =>
        f.id !== g.id
          ? f
          : g.mode === 'resize' && this.keepsRatio(f)
            ? {
                ...f,
                // Follows the dominant movement (horizontal or vertical) while keeping proportions.
                ...this.squared(
                  f,
                  b,
                  Math.max(
                    5,
                    Math.abs(dx) >= Math.abs((dy * b.height) / b.width)
                      ? g.width + dx
                      : g.width + (dy * b.height) / b.width,
                  ),
                ),
              }
            : g.mode === 'resize'
              ? {
                  ...f,
                  width: Math.max(5, Math.min(100 - f.x, g.width + dx)),
                  height: Math.max(3, Math.min(100 - f.y, g.height + dy)),
                }
              : {
                  ...f,
                  x: Math.max(0, Math.min(100 - f.width, g.x + dx)),
                  y: Math.max(0, Math.min(100 - f.height, g.y + dy)),
                },
      ),
    }));
  }
  stop() {
    this.gesture = undefined;
  }
  keyboard(event: KeyboardEvent, field: BadgeField) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.selectedId.set(field.id);
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    this.selectedId.set(field.id);
    const delta = event.shiftKey ? 5 : 1;
    this.updateField(
      'x',
      Math.max(
        0,
        Math.min(
          100 - field.width,
          field.x + (event.key === 'ArrowRight' ? delta : event.key === 'ArrowLeft' ? -delta : 0),
        ),
      ),
    );
    this.updateField(
      'y',
      Math.max(
        0,
        Math.min(
          100 - field.height,
          field.y + (event.key === 'ArrowDown' ? delta : event.key === 'ArrowUp' ? -delta : 0),
        ),
      ),
    );
  }
  async upload(event: Event, photo = false) {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    if (
      !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
      file.size > 5 * 1024 * 1024
    ) {
      this.status.set('Choose a PNG, JPEG or WebP image smaller than 5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (photo) this.updateField('value', String(reader.result));
      else
        this.badge.update((b) => ({
          ...b,
          backgrounds: { ...b.backgrounds, [this.side()]: String(reader.result) },
        }));
    };
    reader.readAsDataURL(file);
  }
  duplex(event: Event) {
    const enabled = (event.target as HTMLInputElement).checked;
    this.badge.update((b) => ({ ...b, duplex: enabled }));
    if (!enabled) this.side.set('front');
  }
  export() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(this.badge(), null, 2)], { type: 'application/json' }),
    );
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'badge.json';
    anchor.click();
    URL.revokeObjectURL(url);
  }
  // Imports an exported template ('Export') under a new id,
  // so as not to overwrite the server template currently open.
  async importTemplate(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    let badge: Badge | null = null;
    try {
      badge = readTemplate(JSON.parse(await file.text()));
    } catch {}
    if (!badge) {
      this.status.set('This file is not a valid badge template.');
      return;
    }
    if (this.project()) {
      this.addToProject(badge, null);
      return;
    }
    const id = crypto.randomUUID().replaceAll('-', '');
    this.templateId.set(id);
    localStorage.setItem('eventflow-model-id', id);
    this.badge.set(badge);
    this.side.set('front');
    this.selectedId.set(badge.fields[0]?.id || '');
    this.status.set('Template imported. The previous draft has been replaced.');
  }
  print() {
    window.print();
  }
  showTemplates() {
    this.templatesOpen.set(true);
    if (this.token()) void this.loadTemplates();
  }
  login() {
    this.session.loginOpen.set(true);
  }
  async loadTemplates() {
    if (this.templatesLoading()) return;
    this.templatesLoading.set(true);
    this.templatesError.set('');
    try {
      const response = await this.session.api('/api/templates');
      if (!response.ok) throw Error();
      const templates: ServerTemplate[] = await response.json();
      this.templates.set(
        templates.filter(
          (model) =>
            model.fields && model.backgrounds && model.format && model.width && model.height,
        ),
      );
      if (this.pendingOpen) {
        const model = this.templates().find((m) => m.id === this.pendingOpen);
        this.pendingOpen = null;
        void this.router.navigate([], { queryParams: {}, replaceUrl: true });
        if (model) this.openTemplate(model);
        else this.status.set('This template cannot be found or is not shared with you.');
      }
    } catch {
      this.templatesError.set('Unable to load templates from the server.');
    } finally {
      this.templatesLoading.set(false);
    }
  }
  openTemplate(model: ServerTemplate) {
    const badge = readTemplate(structuredClone(model));
    if (!badge) return;
    this.templatesOpen.set(false);
    if (this.project()) {
      this.addToProject(badge, model.id);
      return;
    }
    this.useTemplateId(model.id);
    this.badge.set(badge);
    this.side.set('front');
    this.selectedId.set(badge.fields[0]?.id || '');
    this.status.set(
      model.meta?.access === 'read'
        ? 'Template loaded read-only: save your changes as a new template.'
        : 'Template loaded. The previous draft has been replaced.',
    );
  }
  private useTemplateId(id: string) {
    this.templateId.set(id);
    localStorage.setItem('eventflow-model-id', id);
  }
  private newId() {
    return crypto.randomUUID().replaceAll('-', '');
  }
  newTemplate() {
    if (this.project()) {
      this.addBlank();
      return;
    }
    this.useTemplateId(this.newId());
    this.badge.set(structuredClone(initial));
    this.side.set('front');
    this.selectedId.set(initial.fields[0]?.id || '');
    this.status.set('New template. Save it to create it on the server.');
  }
  duplicateTemplate() {
    if (this.project()) {
      this.addToProject(
        { ...structuredClone(this.badge()), name: this.badge().name + ' — copy' },
        null,
      );
      return;
    }
    this.useTemplateId(this.newId());
    this.badge.update((b) => ({ ...b, name: b.name + ' — copy' }));
    this.status.set('Copy created. Save to synchronise it.');
  }
  ownerLabel(model: ServerTemplate) {
    const meta = model.meta;
    if (!meta?.owner) return 'Shared template';
    return meta.owner === this.session.username() ? 'My template' : `By ${meta.ownerName}`;
  }
  // 'Save' dialog: checks the draft then offers an update or a new template.
  async save() {
    if (this.settings().invalid()) {
      this.status.set('Check the badge name and dimensions (30 to 500 mm).');
      return;
    }
    if (!this.badge().name.trim()) {
      this.status.set('Give the template a name before saving it.');
      return;
    }
    const codes = this.badge()
      .fields.filter((f) => f.kind === 'access' && f.code)
      .map((f) => f.code);
    if (new Set(codes).size !== codes.length) {
      this.status.set('Two access stickers have the same code. Make each code unique.');
      return;
    }
    if (!this.token()) {
      this.status.set('Draft saved locally. Sign in to synchronise.');
      return;
    }
    this.saveError.set('');
    this.saveName.set(this.badge().name);
    this.access.set([]);
    this.principal.set('');
    this.saveOpen.set(true);
    // Up-to-date list: whether the draft exists on the server and with which permissions.
    await this.loadTemplates();
    if (this.session.admin()) void this.loadPrincipals();
    this.setSaveMode(this.canUpdate() ? 'update' : 'new');
  }
  closeSave() {
    if (!this.busy()) this.saveOpen.set(false);
  }
  setSaveMode(mode: 'update' | 'new') {
    this.saveMode.set(mode);
    this.saveError.set('');
    this.access.set([]);
    // Update: start from the saved permissions; new template: private by default.
    if (mode === 'update' && this.canShare()) void this.loadAccess();
  }
  private async loadAccess() {
    this.accessLoading.set(true);
    try {
      const response = await this.session.api(`/api/templates/${this.templateId()}/access`);
      if (!response.ok) throw Error(await apiError(response, ''));
      this.access.set((await response.json()).entries);
    } catch (error) {
      this.saveError.set((error as Error).message || 'Unable to load the template permissions.');
    } finally {
      this.accessLoading.set(false);
    }
  }
  private async loadPrincipals() {
    try {
      const [groups, users] = await Promise.all([
        this.session.api('/api/groups'),
        this.session.api('/api/participants'),
      ]);
      if (!groups.ok || !users.ok) throw Error();
      this.groups.set(await groups.json());
      this.users.set(await users.json());
    } catch {
      this.saveError.set('Unable to load users and groups.');
    }
  }
  // Only administrators can be granted write access (groups: for their admin members).
  canGrantWrite(entry: { type: 'user' | 'group'; id: string }) {
    return (
      entry.type === 'group' ||
      this.users().find((u) => u.username === entry.id)?.role === ADMIN_ROLE
    );
  }
  addAccess() {
    const [type, ...rest] = this.principal().split(':');
    const id = rest.join(':');
    if (type !== 'user' && type !== 'group') return;
    const name =
      type === 'group'
        ? this.groups().find((g) => g.id === id)?.name
        : this.users().find((u) => u.username === id);
    if (!name) return;
    const level = this.canGrantWrite({ type, id }) ? this.principalLevel() : 'read';
    this.access.update((entries) => [
      ...entries,
      { type, id, level, name: typeof name === 'string' ? name : userLabel(name) },
    ]);
    this.principal.set('');
    this.principalLevel.set('read');
  }
  setLevel(entry: AccessEntry, level: string) {
    if (level !== 'read' && level !== 'write') return;
    this.access.update((entries) =>
      entries.map((e) => (e.type === entry.type && e.id === entry.id ? { ...e, level } : e)),
    );
  }
  removeAccess(entry: AccessEntry) {
    this.access.update((entries) =>
      entries.filter((e) => !(e.type === entry.type && e.id === entry.id)),
    );
  }
  async confirmSave() {
    const name = this.saveName().trim();
    if (!name) {
      this.saveError.set('Give the template a name.');
      return;
    }
    const update = this.saveMode() === 'update' && this.canUpdate();
    const share = this.canShare();
    const id = update ? this.templateId() : this.newId();
    this.busy.set(true);
    this.saveError.set('');
    try {
      const response = await this.session.api('/api/templates/' + id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...this.badge(), name }),
      });
      if (!response.ok) throw Error(await apiError(response, 'Unable to save the template.'));
      this.useTemplateId(id);
      this.badge.update((b) => ({ ...b, name }));
      // The project keeps the link to the server template.
      const code = this.activeCode();
      if (code)
        this.project.update((p) =>
          p
            ? {
                ...p,
                templates: p.templates.map((t) => (t.code === code ? { ...t, templateId: id } : t)),
              }
            : p,
        );
      if (share) {
        const entries = this.access().map(({ type, id, level }) => ({ type, id, level }));
        const saved = await this.session.api(`/api/templates/${id}/access`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entries }),
        });
        if (!saved.ok) {
          // The template is saved: stay in update mode to fix the permissions.
          await this.loadTemplates();
          this.saveMode.set('update');
          throw Error(
            'Template saved, but permissions were rejected: ' +
              (await apiError(saved, 'unknown error.')),
          );
        }
      }
      await this.loadTemplates();
      this.saveOpen.set(false);
      this.status.set(
        update ? 'Template updated on the server' : 'New template saved on the server',
      );
    } catch (error) {
      // TypeError: server unreachable (browser message).
      this.saveError.set(
        (!(error instanceof TypeError) && (error as Error).message) ||
          'Unable to synchronise. Your draft remains saved on this device.',
      );
    } finally {
      this.busy.set(false);
    }
  }
  private setActive(code: string | null) {
    this.activeCode.set(code);
    if (code) localStorage.setItem(ACTIVE_TEMPLATE, code);
    else localStorage.removeItem(ACTIVE_TEMPLATE);
  }
  selectProjectTemplate(code: string) {
    const entry = this.project()?.templates.find((t) => t.code === code);
    if (!entry) return;
    // Badge and active template change together: the copy effect then sees a consistent pair.
    this.setActive(code);
    this.badge.set(normalize(structuredClone(entry.template)));
    this.useTemplateId(entry.templateId ?? this.newId());
    this.side.set('front');
    this.selectedId.set(entry.template.fields[0]?.id || '');
  }
  private closeAddMenu() {
    const menu = this.addMenu()?.nativeElement;
    if (menu) menu.open = false;
  }
  addBlank() {
    const count = (this.project()?.templates.length ?? 0) + 1;
    this.addToProject({ ...structuredClone(initial), name: `Template ${count}` }, null);
  }
  addServerTemplate(model: ServerTemplate) {
    const badge = readTemplate(structuredClone(model));
    if (badge) this.addToProject(badge, model.id);
  }
  addToProject(badge: Badge, templateId: string | null) {
    this.closeAddMenu();
    const project = this.project();
    if (!project) return;
    const entry: ProjectTemplate = {
      code: templateCode(
        badge.name,
        project.templates.map((t) => t.code),
      ),
      name: badge.name,
      templateId,
      template: badge,
    };
    const found = suggestions(badge, project.templates);
    if (found.length)
      this.pendingTemplate.set({ entry, suggestions: found, accepted: found.map(() => true) });
    else this.confirmTemplate(entry, 0);
  }
  setSuggestion(index: number, value: boolean) {
    this.pendingTemplate.update((p) =>
      p ? { ...p, accepted: p.accepted.map((v, i) => (i === index ? value : v)) } : p,
    );
  }
  acceptSuggestions() {
    const pending = this.pendingTemplate();
    if (!pending) return;
    let template = pending.entry.template;
    pending.suggestions.forEach((s, i) => {
      if (pending.accepted[i]) template = applySuggestion(template, s);
    });
    this.pendingTemplate.set(null);
    this.confirmTemplate({ ...pending.entry, template }, pending.accepted.filter(Boolean).length);
  }
  cancelTemplate() {
    this.pendingTemplate.set(null);
    this.status.set('Template not added.');
  }
  private confirmTemplate(entry: ProjectTemplate, renamed: number) {
    const first = !this.project()?.templates.length;
    this.project.update((p) =>
      p
        ? {
            ...p,
            templates: [...p.templates, entry],
            // First template: it applies to the people already in the project.
            people: first
              ? p.people.map((person) =>
                  person.template ? person : { ...person, template: entry.code },
                )
              : p.people,
          }
        : p,
    );
    this.selectProjectTemplate(entry.code);
    this.status.set(
      `Template "${entry.name}" added to the project (code ${entry.code})` +
        (renamed ? `, ${renamed} name${renamed > 1 ? 's' : ''} reused from other templates.` : '.'),
    );
  }
  // New code: the template's people follow.
  recodeActive(event: Event) {
    const input = event.target as HTMLInputElement;
    const entry = this.activeEntry();
    if (!entry) return;
    const code = cleanCode(input.value);
    if (code === entry.code) {
      input.value = code;
      return;
    }
    if (!code || this.project()!.templates.some((t) => t.code === code)) {
      this.status.set(
        code
          ? `Code ${code} is already used by another template of the project.`
          : 'The template code is required (letters, digits, "-" or "_").',
      );
      input.value = entry.code;
      return;
    }
    this.project.update((p) =>
      p
        ? {
            ...p,
            templates: p.templates.map((t) => (t.code === entry.code ? { ...t, code } : t)),
            people: p.people.map((person) =>
              person.template === entry.code ? { ...person, template: code } : person,
            ),
          }
        : p,
    );
    this.setActive(code);
    this.status.set(`Template code changed to ${code}.`);
  }
  removeActive() {
    const entry = this.activeEntry();
    const project = this.project();
    if (!entry || !project) return;
    const count = project.people.filter((p) => p.template === entry.code).length;
    if (
      !confirm(
        `Remove the template "${entry.name}" from the project?` +
          (count
            ? ` ${count} ${count > 1 ? 'people use' : 'person uses'} it and will need another template.`
            : ''),
      )
    )
      return;
    const templates = project.templates.filter((t) => t.code !== entry.code);
    this.setActive(null);
    this.project.set({
      ...project,
      templates,
      people: project.people.map((p) => (p.template === entry.code ? { ...p, template: '' } : p)),
    });
    if (templates[0]) this.selectProjectTemplate(templates[0].code);
    this.status.set(`Template "${entry.name}" removed from the project.`);
  }
  // Reuses the name already used by another template of the project.
  applyFieldSuggestion(s: Suggestion) {
    if (!this.canWrite('fields')) return;
    this.badge.update((b) => applySuggestion(b, s));
    this.status.set(
      s.kind === 'code'
        ? `Code ${s.current} replaced by ${s.proposed}, as in "${s.source}".`
        : `Zone markers aligned with "${s.source}".`,
    );
  }
}
