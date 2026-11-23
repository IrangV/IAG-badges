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
import { ActivatedRoute, Router } from '@angular/router';
import { Session } from '../session';
import { readTemplate } from '../generation/generation';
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
  defaultPastille,
  defaultZones,
  initial,
  Kind,
  layoutPastille,
  layoutZones,
  normalize,
  PastilleLayout,
  PastilleOptions,
  PastilleShape,
  pastilleShapes,
  pastillePath,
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
  imports: [FormField, IconComponent],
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
  pastilleShapes = pastilleShapes;
  borderStyles = borderStyles;
  pastilleLayouts = computed(() => {
    const badge = this.badge();
    const layouts: Record<string, PastilleLayout> = {};
    for (const field of badge.fields)
      if (field.kind === 'access') layouts[field.id] = layoutPastille(field, badge);
    return layouts;
  });
  zoneLayouts = computed(() => {
    const badge = this.badge();
    const layouts: Record<string, ZoneLayout> = {};
    for (const field of badge.fields)
      if (field.kind === 'zones') layouts[field.id] = layoutZones(field, badge);
    return layouts;
  });
  status = signal('Brouillon enregistré sur cet appareil');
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
  // « Éditer » depuis « Mes modèles » : /?modele=<id>, ouvert dès que la liste du serveur est chargée.
  private pendingOpen = inject(ActivatedRoute).snapshot.queryParamMap.get('modele');
  token = this.session.token;
  grants = this.session.grants;
  busy = signal(false);
  modelId = signal(localStorage.getItem('eventflow-model-id') || 'default');
  models = signal<ServerTemplate[]>([]);
  modelsOpen = signal(false);
  modelsLoading = signal(false);
  modelsError = signal('');
  modelsDialog = viewChild<ElementRef<HTMLDialogElement>>('modelsDialog');
  // Modèle serveur correspondant au brouillon (absent : jamais enregistré, copie ou import).
  current = computed(() => this.models().find((m) => m.id === this.modelId()));
  readOnly = computed(() => this.current()?.meta?.access === 'read');
  // Fenêtre « Enregistrer » : mise à jour ou nouveau modèle, et autorisations.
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
  // Partager : un administrateur, sur un nouveau modèle ou sur un modèle dont il gère les droits.
  canShare = computed(
    () => this.session.admin() && (this.saveMode() === 'new' || !!this.current()?.meta?.manage),
  );
  // Utilisateurs et groupes pas encore dans la liste des autorisations (jamais soi-même).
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
  readonly library: { kind: Kind; label: string; symbol: string }[] = [
    { kind: 'photo', label: 'Photo', symbol: '▧' },
    { kind: 'name', label: 'Nom', symbol: 'Aa' },
    { kind: 'firstname', label: 'Prénom', symbol: 'Aa' },
    { kind: 'function', label: 'Fonction', symbol: 'T' },
    { kind: 'text', label: 'Texte libre', symbol: '≡' },
    { kind: 'zones', label: 'Zones de sécurité', symbol: '◇' },
    { kind: 'qr', label: 'QR code', symbol: '▦' },
    { kind: 'access', label: 'Pastille d’accès', symbol: '●' },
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
    // Centre du champ à l’écran, pour la rotation.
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
    // Dès que la session est prête : liste des modèles (droits du brouillon ouvert, fenêtre « Ouvrir »).
    effect(() => {
      if (!this.session.username()) this.models.set([]);
      else if (this.session.allows('templates', 'read')) untracked(() => void this.loadModels());
    });
    afterRenderEffect(() => {
      for (const ref of [this.modelsDialog(), this.saveDialog()]) {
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
        this.status.set(
          'Stockage local plein. Exportez le modèle pour conserver vos modifications.',
        );
      }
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
  pastilleOptions(field: BadgeField): PastilleOptions {
    return { ...defaultPastille(), ...field.pastille };
  }
  pastilleIcon(shape: PastilleShape) {
    return pastillePath(shape, 2, 2, 20, 16);
  }
  updatePastille(patch: Partial<PastilleOptions>) {
    const field = this.selected();
    if (!field || field.kind !== 'access' || !this.canWrite('fields')) return;
    const pastille = { ...this.pastilleOptions(field), ...patch };
    this.badge.update((b) => ({
      ...b,
      fields: b.fields.map((f) => {
        if (f.id !== field.id) return f;
        const updated = { ...f, pastille };
        return squareShape(pastille.shape) ? { ...updated, ...this.squared(updated, b) } : updated;
      }),
    }));
  }
  angle(value: number) {
    return ((Math.round(value) % 360) + 360) % 360;
  }
  pastilleRotation(event: Event) {
    const value = Number((event.target as HTMLInputElement).value);
    if (!Number.isFinite(value)) return;
    this.updatePastille({ rotation: this.angle(value) });
  }
  pastilleBorder(event: Event) {
    const value = Number((event.target as HTMLInputElement).value);
    if (!Number.isFinite(value)) return;
    this.updatePastille({ borderWidth: Math.max(0.1, Math.min(5, value)) });
  }
  // Ronds et carrés : hauteur (en %) recalculée pour égaler la largeur en mm, dans les limites du badge.
  private squared(field: BadgeField, badge: Badge, width = field.width) {
    const ratio = badge.width / badge.height;
    const size = Math.min(width, 100 - field.x, (100 - field.y) / ratio);
    return { width: size, height: size * ratio };
  }
  private keepsRatio(field: BadgeField) {
    return field.kind === 'access' && squareShape(this.pastilleOptions(field).shape);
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
      // NFD sépare les accents des lettres ; le filtre final les retire.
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
          // Pastille ronde par défaut : même hauteur que la largeur, en mm.
          height:
            kind === 'qr' || kind === 'photo'
              ? 20
              : kind === 'access'
                ? (20 * b.width) / b.height
                : 8,
          size: 18,
          color: '#19372e',
          side: this.side(),
          ...(kind === 'zones' ? { zones: defaultZones() } : {}),
          ...(kind === 'access' ? { pastille: defaultPastille() } : {}),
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
    this.status.set('Champ supprimé. Vous pouvez annuler.');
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
      // 0° quand le pointeur est au-dessus du centre ; Maj aimante par pas de 15°.
      const angle = (Math.atan2(event.clientY - g.cy, event.clientX - g.cx) * 180) / Math.PI + 90;
      const step = event.shiftKey ? 15 : 1;
      this.updatePastille({ rotation: this.angle(Math.round(angle / step) * step) });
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
                // Suit le déplacement dominant (horizontal ou vertical) en gardant les proportions.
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
      this.status.set('Choisissez une image PNG, JPEG ou WebP de moins de 5 Mo.');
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
    anchor.download = 'accreditation.json';
    anchor.click();
    URL.revokeObjectURL(url);
  }
  // Importe un modèle exporté (« Exporter ») sous un nouvel identifiant,
  // pour ne pas écraser le modèle serveur actuellement ouvert.
  async importModel(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    let badge: Badge | null = null;
    try {
      badge = readTemplate(JSON.parse(await file.text()));
    } catch {}
    if (!badge) {
      this.status.set('Ce fichier n’est pas un modèle de badge valide.');
      return;
    }
    const id = crypto.randomUUID().replaceAll('-', '');
    this.modelId.set(id);
    localStorage.setItem('eventflow-model-id', id);
    this.badge.set(badge);
    this.side.set('front');
    this.selectedId.set(badge.fields[0]?.id || '');
    this.status.set('Modèle importé. Le précédent brouillon a été remplacé.');
  }
  print() {
    window.print();
  }
  showModels() {
    this.modelsOpen.set(true);
    if (this.token()) void this.loadModels();
  }
  login() {
    this.session.loginOpen.set(true);
  }
  async loadModels() {
    if (this.modelsLoading()) return;
    this.modelsLoading.set(true);
    this.modelsError.set('');
    try {
      const response = await this.session.api('/api/templates');
      if (!response.ok) throw Error();
      const models: ServerTemplate[] = await response.json();
      this.models.set(
        models.filter(
          (model) =>
            model.fields && model.backgrounds && model.format && model.width && model.height,
        ),
      );
      if (this.pendingOpen) {
        const model = this.models().find((m) => m.id === this.pendingOpen);
        this.pendingOpen = null;
        void this.router.navigate([], { queryParams: {}, replaceUrl: true });
        if (model) this.openModel(model);
        else this.status.set('Ce modèle est introuvable ou ne vous est pas partagé.');
      }
    } catch {
      this.modelsError.set('Impossible de charger les modèles depuis le serveur.');
    } finally {
      this.modelsLoading.set(false);
    }
  }
  openModel(model: ServerTemplate) {
    const badge = readTemplate(structuredClone(model));
    if (!badge) return;
    this.modelsOpen.set(false);
    this.useModelId(model.id);
    this.badge.set(badge);
    this.side.set('front');
    this.selectedId.set(badge.fields[0]?.id || '');
    this.status.set(
      model.meta?.access === 'read'
        ? 'Modèle chargé en lecture seule : enregistrez vos modifications comme nouveau modèle.'
        : 'Modèle chargé. Le précédent brouillon a été remplacé.',
    );
  }
  private useModelId(id: string) {
    this.modelId.set(id);
    localStorage.setItem('eventflow-model-id', id);
  }
  private newId() {
    return crypto.randomUUID().replaceAll('-', '');
  }
  newModel() {
    this.useModelId(this.newId());
    this.badge.set(structuredClone(initial));
    this.side.set('front');
    this.selectedId.set(initial.fields[0]?.id || '');
    this.status.set('Nouveau modèle. Enregistrez-le pour le créer sur le serveur.');
  }
  duplicateModel() {
    this.useModelId(this.newId());
    this.badge.update((b) => ({ ...b, name: b.name + ' — copie' }));
    this.status.set('Copie créée. Enregistrez pour la synchroniser.');
  }
  ownerLabel(model: ServerTemplate) {
    const meta = model.meta;
    if (!meta?.owner) return 'Modèle partagé';
    return meta.owner === this.session.username() ? 'Mon modèle' : `De ${meta.ownerName}`;
  }
  // Fenêtre « Enregistrer » : vérifie le brouillon puis propose la mise à jour ou un nouveau modèle.
  async save() {
    if (this.settings().invalid()) {
      this.status.set('Vérifiez le nom et les dimensions du badge (30 à 500 mm).');
      return;
    }
    if (!this.badge().name.trim()) {
      this.status.set('Donnez un nom au modèle avant de l’enregistrer.');
      return;
    }
    const codes = this.badge()
      .fields.filter((f) => f.kind === 'access' && f.code)
      .map((f) => f.code);
    if (new Set(codes).size !== codes.length) {
      this.status.set('Deux pastilles d’accès ont le même code. Rendez chaque code unique.');
      return;
    }
    if (!this.token()) {
      this.status.set('Brouillon enregistré localement. Connectez-vous pour synchroniser.');
      return;
    }
    this.saveError.set('');
    this.saveName.set(this.badge().name);
    this.access.set([]);
    this.principal.set('');
    this.saveOpen.set(true);
    // Liste à jour : savoir si le brouillon existe sur le serveur et avec quels droits.
    await this.loadModels();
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
    // Mise à jour : on repart des autorisations enregistrées ; nouveau modèle : privé par défaut.
    if (mode === 'update' && this.canShare()) void this.loadAccess();
  }
  private async loadAccess() {
    this.accessLoading.set(true);
    try {
      const response = await this.session.api(`/api/templates/${this.modelId()}/access`);
      if (!response.ok) throw Error(await apiError(response, ''));
      this.access.set((await response.json()).entries);
    } catch (error) {
      this.saveError.set(
        (error as Error).message || 'Impossible de charger les autorisations du modèle.',
      );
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
      this.saveError.set('Impossible de charger les utilisateurs et les groupes.');
    }
  }
  // Seuls les administrateurs peuvent recevoir l’écriture (les groupes : pour leurs membres admin).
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
      this.saveError.set('Donnez un nom au modèle.');
      return;
    }
    const update = this.saveMode() === 'update' && this.canUpdate();
    const share = this.canShare();
    const id = update ? this.modelId() : this.newId();
    this.busy.set(true);
    this.saveError.set('');
    try {
      const response = await this.session.api('/api/templates/' + id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...this.badge(), name }),
      });
      if (!response.ok)
        throw Error(await apiError(response, 'Enregistrement du modèle impossible.'));
      this.useModelId(id);
      this.badge.update((b) => ({ ...b, name }));
      if (share) {
        const entries = this.access().map(({ type, id, level }) => ({ type, id, level }));
        const saved = await this.session.api(`/api/templates/${id}/access`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entries }),
        });
        if (!saved.ok) {
          // Le modèle est enregistré : on reste en mise à jour pour corriger les autorisations.
          await this.loadModels();
          this.saveMode.set('update');
          throw Error(
            'Modèle enregistré, mais autorisations refusées : ' +
              (await apiError(saved, 'erreur inconnue.')),
          );
        }
      }
      await this.loadModels();
      this.saveOpen.set(false);
      this.status.set(
        update ? 'Modèle mis à jour sur le serveur' : 'Nouveau modèle enregistré sur le serveur',
      );
    } catch (error) {
      // TypeError : serveur injoignable (message du navigateur, en anglais).
      this.saveError.set(
        (!(error instanceof TypeError) && (error as Error).message) ||
          'Synchronisation impossible. Votre brouillon reste enregistré sur cet appareil.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
