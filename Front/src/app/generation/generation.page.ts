import { DecimalPipe, NgTemplateOutlet, PercentPipe } from '@angular/common';
import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { form, FormField, maxLength, required } from '@angular/forms/signals';
import QRCode from 'qrcode';
import { Badge, contrast } from '../badge/badge';
import { BadgeViewComponent } from '../badge/badge-view.component';
import { Session } from '../session';
import {
  badgeCodes,
  columns,
  emptyPerson,
  exampleRow,
  formatPeriod,
  formatZones,
  importRows,
  layout,
  PRINT_BORDER,
  newId,
  Person,
  Project,
  readTemplate,
  Sheet,
  sheets,
  zoneAccess,
  zoneLabels,
} from './generation';
import { projectStore, StoredProject } from './project-store';
const defaultEvent = 'Volley Experience — Édition 2026';
const slug = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'accreditations';
type TextColumn = 'lastname' | 'firstname' | 'function';
type SortKey = TextColumn | 'zones';
// Valeurs du filtre des zones pour « Tout accès » et « Aucune zone » (les repères ne sont jamais vides).
const ALL_ACCESS = '*';
const NO_ZONE = '';
// Comparaison sans casse ni accents pour la recherche et les filtres.
const fold = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const collator = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });
// Nombre de lignes du fichier modèle préformatées en texte : Excel ne transforme pas « 1, 3 » en nombre.
const templateRows = 1000;
const COLLAPSED_KEY = 'eventflow-generation-collapsed';
const readCollapsed = (): string[] => {
  try {
    const value = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]');
    return Array.isArray(value) ? value.filter((key) => typeof key === 'string') : [];
  } catch {
    return [];
  }
};
@Component({
  selector: 'app-generation',
  imports: [FormField, BadgeViewComponent, DecimalPipe, NgTemplateOutlet, PercentPipe],
  templateUrl: './generation.page.html',
  styleUrl: './generation.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GenerationPage {
  session = inject(Session);
  private injector = inject(Injector);
  project = signal<Project | null>(null);
  localProjects = signal<StoredProject[]>([]);
  serverProjects = signal<
    { id: string; name: string; event: string; startDate: string; endDate: string; count: number }[]
  >([]);
  serverTemplates = signal<(Badge & { id: string })[]>([]);
  draft = signal({ name: '', startDate: '', endDate: '' });
  draftForm = form(this.draft, (s) => {
    required(s.name, { message: 'Donnez un nom au projet.' });
    maxLength(s.name, 150);
    required(s.startDate, { message: 'Indiquez la date de début.' });
    required(s.endDate, { message: 'Indiquez la date de fin.' });
  });
  status = signal('');
  // Sections repliées, mémorisées sur cet appareil.
  collapsed = signal<ReadonlySet<string>>(new Set(readCollapsed()));
  busy = signal(false);
  // Tableau des personnes : recherche globale, filtres par colonne, tri et pagination.
  filter = signal('');
  textColumns: { key: TextColumn; label: string }[] = [
    { key: 'lastname', label: 'Nom' },
    { key: 'firstname', label: 'Prénom' },
    { key: 'function', label: 'Fonction' },
  ];
  columnFilters = signal<Record<TextColumn, string>>({ lastname: '', firstname: '', function: '' });
  zoneFilter = signal<ReadonlySet<string>>(new Set());
  sort = signal<{ key: SortKey; direction: 1 | -1 } | null>(null);
  pageSizes = [25, 50, 75, 100, 150, 200];
  pageSize = signal(25);
  // Retour à la première page dès que la recherche, les filtres, le tri ou la taille changent.
  page = linkedSignal({
    source: () => [
      this.filter(),
      this.columnFilters(),
      this.zoneFilter(),
      this.sort(),
      this.pageSize(),
    ],
    computation: () => 0,
  });
  zoneButton = viewChild<ElementRef<HTMLButtonElement>>('zoneButton');
  selected = signal<ReadonlySet<string>>(new Set());
  editingId = signal<string | null>(null);
  previewId = signal<string | null>(null);
  deleted = signal<{ person: Person; index: number } | null>(null);
  printSheets = signal<Sheet[]>([]);
  printQr = signal<Record<string, string>>({});
  editDialog = viewChild<ElementRef<HTMLDialogElement>>('editDialog');
  previewDialog = viewChild<ElementRef<HTMLDialogElement>>('previewDialog');
  printArea = viewChild<ElementRef<HTMLElement>>('printArea');
  template = computed(() => this.project()?.template ?? null);
  people = computed(() => this.project()?.people ?? []);
  columns = computed(() => {
    const template = this.template();
    return template ? columns(template) : [];
  });
  codes = computed(() => {
    const template = this.template();
    return template ? badgeCodes(template) : [];
  });
  zones = computed(() => {
    const template = this.template();
    return template ? zoneLabels(template) : [];
  });
  zoneColors = computed(() => Object.fromEntries(this.zones().map((z) => [z.label, z.color])));
  cutLines = signal(true);
  grid = computed(() => {
    const template = this.template();
    return template ? layout(template, this.cutLines() ? PRINT_BORDER : 0) : null;
  });
  zoneOptions = computed(() => [
    { value: ALL_ACCESS, label: 'Tout accès' },
    ...this.zones().map((z) => ({ value: z.label, label: z.label })),
    { value: NO_ZONE, label: 'Aucune zone' },
  ]);
  zoneFilterLabel = computed(() => {
    const chosen = this.zoneOptions().filter((o) => this.zoneFilter().has(o.value));
    if (!chosen.length) return 'Toutes';
    return chosen.length > 3 ? `${chosen.length} choix` : chosen.map((o) => o.label).join(', ');
  });
  filtersActive = computed(
    () =>
      !!this.filter().trim() ||
      this.zoneFilter().size > 0 ||
      Object.values(this.columnFilters()).some((v) => v.trim()),
  );
  filteredPeople = computed(() => {
    const words = fold(this.filter()).split(/\s+/).filter(Boolean);
    const columns = Object.entries(this.columnFilters())
      .map(([key, value]) => [key as TextColumn, fold(value.trim())] as const)
      .filter(([, value]) => value);
    const zones = this.zoneFilter();
    const people = this.people().filter((p) => {
      const access = this.access(p);
      if (
        zones.size &&
        !(access === 'all'
          ? zones.has(ALL_ACCESS)
          : access.length
            ? access.some((z) => zones.has(z))
            : zones.has(NO_ZONE))
      )
        return false;
      if (columns.some(([key, value]) => !fold(p[key]).includes(value))) return false;
      if (!words.length) return true;
      // Recherche sur toutes les informations : chaque mot doit apparaître quelque part.
      const text = fold(
        [
          p.lastname,
          p.firstname,
          p.function,
          access === 'all' ? 'Tout accès' : access.join(' '),
          p.codes.join(' '),
          p.id,
        ].join(' '),
      );
      return words.every((w) => text.includes(w));
    });
    const sort = this.sort();
    if (!sort) return people;
    const { key, direction } = sort;
    return [...people].sort((a, b) => {
      let order: number;
      if (key === 'zones') order = this.compareZones(a, b);
      else {
        const [x, y] = [a[key].trim(), b[key].trim()];
        // Valeurs vides toujours en fin de liste, quel que soit le sens.
        if (!x !== !y) return x ? -1 : 1;
        order = collator.compare(x, y);
      }
      return direction * order || collator.compare(this.displayName(a), this.displayName(b));
    });
  });
  pageCount = computed(() =>
    Math.max(1, Math.ceil(this.filteredPeople().length / this.pageSize())),
  );
  currentPage = computed(() => Math.min(this.page(), this.pageCount() - 1));
  visiblePeople = computed(() => {
    const start = this.currentPage() * this.pageSize();
    return this.filteredPeople().slice(start, start + this.pageSize());
  });
  allFilteredSelected = computed(() =>
    this.filteredPeople().every((p) => this.selected().has(p.id)),
  );
  editing = computed(() => this.people().find((p) => p.id === this.editingId()));
  previewed = computed(() => this.people().find((p) => p.id === this.previewId()));
  // Navigation de l’aperçu dans l’ordre de la liste affichée (filtres et tri), sinon de toute la liste.
  previewNeighbours = computed(() => {
    const id = this.previewId();
    const filtered = this.filteredPeople();
    const list = filtered.some((p) => p.id === id) ? filtered : this.people();
    const index = list.findIndex((p) => p.id === id);
    return {
      previous: index > 0 ? list[index - 1] : undefined,
      next: index >= 0 && index < list.length - 1 ? list[index + 1] : undefined,
      position: index + 1,
      total: list.length,
    };
  });
  previewStep(step: -1 | 1) {
    const { previous, next } = this.previewNeighbours();
    const target = step < 0 ? previous : next;
    if (target) this.previewId.set(target.id);
  }
  previewKey(event: KeyboardEvent) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    this.previewStep(event.key === 'ArrowLeft' ? -1 : 1);
  }
  selectedCount = computed(() => this.people().filter((p) => this.selected().has(p.id)).length);
  allSelected = computed(
    () =>
      this.visiblePeople().length > 0 &&
      this.visiblePeople().every((p) => this.selected().has(p.id)),
  );
  sides = computed(() => (this.template()?.duplex ? 2 : 1));
  hasPhoto = computed(() => !!this.template()?.fields.some((f) => f.kind === 'photo'));
  hasQr = computed(() => !!this.template()?.fields.some((f) => f.kind === 'qr'));
  codeFields = computed(() =>
    Object.fromEntries(
      this.columns()
        .filter((c) => c.key.startsWith('code:'))
        .map((c) => [c.key.slice(5), c.fields.join(', ')]),
    ),
  );
  faces = computed(() => {
    const template = this.template();
    if (!template) return { front: 0, back: 0 };
    return {
      front: template.fields.filter((f) => f.side === 'front').length,
      back: template.fields.filter((f) => f.side === 'back').length,
    };
  });
  contrast = contrast;
  formatPeriod = formatPeriod;
  constructor() {
    void this.refreshLocal();
    const last = localStorage.getItem('eventflow-project-id');
    if (last) void this.openLocal(last);
    // Sauvegarde automatique de chaque action sur l’appareil.
    effect((onCleanup) => {
      const project = this.project();
      if (!project) return;
      const timer = setTimeout(
        () =>
          projectStore
            .put(project)
            .then(() => this.refreshLocal())
            .catch(() =>
              this.status.set(
                'Enregistrement sur l’appareil impossible. Espace de stockage plein ?',
              ),
            ),
        400,
      );
      onCleanup(() => clearTimeout(timer));
    });
    effect(() => {
      if (!this.session.username()) {
        this.serverProjects.set([]);
        this.serverTemplates.set([]);
        return;
      }
      if (this.session.allows('projects', 'read')) void this.loadServerProjects();
      if (this.session.allows('templates', 'read')) void this.loadServerTemplates();
    });
    afterRenderEffect(() => {
      for (const dialog of [this.editDialog(), this.previewDialog()])
        if (dialog && !dialog.nativeElement.open) dialog.nativeElement.showModal();
    });
  }
  // Projets
  async refreshLocal() {
    try {
      const projects = await projectStore.list();
      this.localProjects.set(projects.sort((a, b) => b.updatedAt - a.updatedAt));
    } catch {
      this.status.set('Stockage de l’appareil indisponible : les projets ne seront pas conservés.');
    }
  }
  private open(project: Project) {
    const { id, name, event, startDate, endDate, templateId, template, people } = project;
    this.project.set({
      id,
      name,
      event: event ?? '',
      // Projets créés avant l’ajout des dates : à compléter avant l’envoi au serveur.
      startDate: startDate ?? '',
      endDate: endDate ?? '',
      templateId: templateId ?? null,
      template: template ? readTemplate(template) : null,
      people: people ?? [],
    });
    this.selected.set(new Set());
    this.clearFilters();
    this.sort.set(null);
    localStorage.setItem('eventflow-project-id', id);
  }
  createProject() {
    if (this.draftForm().invalid()) {
      this.status.set('Donnez un nom et des dates au projet pour sauvegarder vos actions.');
      return;
    }
    const { name, startDate, endDate } = this.draft();
    if (endDate < startDate) {
      this.status.set('La date de fin doit être postérieure ou égale à la date de début.');
      return;
    }
    this.open({
      id: newId(),
      name: name.trim(),
      event: defaultEvent,
      startDate,
      endDate,
      templateId: null,
      template: null,
      people: [],
    });
    this.draft.set({ name: '', startDate: '', endDate: '' });
    this.status.set('Projet créé. Chaque action est enregistrée sur cet appareil.');
  }
  async openLocal(id: string) {
    try {
      const project = await projectStore.get(id);
      if (project) this.open(project);
      else localStorage.removeItem('eventflow-project-id');
    } catch {
      this.status.set('Impossible de lire le projet sur cet appareil.');
    }
  }
  async openServer(id: string) {
    try {
      const response = await this.session.api('/api/projects/' + id);
      if (!response.ok) throw Error();
      this.open(await response.json());
      this.status.set('Projet chargé depuis le serveur.');
    } catch {
      this.status.set('Impossible de charger le projet depuis le serveur.');
    }
  }
  // Sommaire : les sections 03 à 06 n’existent qu’une fois le modèle choisi.
  sections = computed(() => [
    { key: 'project', label: 'Projet' },
    { key: 'template', label: 'Modèle' },
    ...(this.template()
      ? [
          { key: 'info', label: 'Informations' },
          { key: 'import', label: 'Import' },
          { key: 'people', label: 'Accréditations' },
          { key: 'print', label: 'Impression' },
        ]
      : []),
  ]);
  goToSection(key: string) {
    if (this.collapsed().has(key)) this.toggleSection(key);
    const section = document.getElementById(key + '-section');
    if (!section) return;
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    section.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    // Le focus suit pour les lecteurs d’écran et la navigation au clavier.
    const title = document.getElementById(key + '-title');
    title?.setAttribute('tabindex', '-1');
    title?.focus({ preventScroll: true });
  }
  toggleSection(key: string) {
    const next = new Set(this.collapsed());
    if (!next.delete(key)) next.add(key);
    this.collapsed.set(next);
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
    } catch {}
  }
  closeProject() {
    this.project.set(null);
    localStorage.removeItem('eventflow-project-id');
    void this.refreshLocal();
  }
  update(patch: Partial<Project>) {
    this.project.update((p) => (p ? { ...p, ...patch } : p));
  }
  rename(event: Event) {
    const name = (event.target as HTMLInputElement).value.trim().slice(0, 150);
    if (name) this.update({ name });
    else (event.target as HTMLInputElement).value = this.project()?.name ?? '';
  }
  // Dates AAAA-MM-JJ : l’ordre alphabétique est l’ordre chronologique.
  changeDate(key: 'startDate' | 'endDate', event: Event) {
    const input = event.target as HTMLInputElement;
    const project = this.project();
    if (!project) return;
    const next = { ...project, [key]: input.value };
    const error = !input.value
      ? 'Les dates de début et de fin du projet sont obligatoires.'
      : next.startDate && next.endDate && next.endDate < next.startDate
        ? 'La date de fin doit être postérieure ou égale à la date de début.'
        : '';
    if (error) {
      this.status.set(error);
      input.value = project[key];
      return;
    }
    this.update({ [key]: input.value });
  }
  async loadServerProjects() {
    const response = await this.session.api('/api/projects');
    if (response.ok) this.serverProjects.set(await response.json());
  }
  async loadServerTemplates() {
    const response = await this.session.api('/api/templates');
    if (!response.ok) return;
    const models: (Badge & { id: string })[] = await response.json();
    this.serverTemplates.set(
      models.filter((m) => m.fields && m.backgrounds && m.format && m.width && m.height),
    );
  }
  async saveServer() {
    const project = this.project();
    if (!project) return;
    if (!project.startDate || !project.endDate) {
      this.status.set('Renseignez les dates de début et de fin du projet avant de l’enregistrer.');
      return;
    }
    this.busy.set(true);
    try {
      const { id, ...body } = project;
      const response = await this.session.api('/api/projects/' + id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const detail = (await response.json().catch(() => ({})))?.detail;
        throw Error(
          typeof detail === 'string' ? detail : detail?.[0]?.msg || 'Projet refusé par le serveur',
        );
      }
      await this.loadServerProjects();
      this.status.set('Projet enregistré sur le serveur.');
    } catch (error) {
      this.status.set(
        `Synchronisation impossible (${(error as Error).message}). Le projet reste sur cet appareil.`,
      );
    } finally {
      this.busy.set(false);
    }
  }
  // Modèle d’accréditation
  private useTemplate(template: Badge | null, templateId: string | null, origin: string) {
    if (!template) {
      this.status.set('Ce fichier n’est pas un modèle d’accréditation exporté depuis l’éditeur.');
      return;
    }
    this.update({ template, templateId });
    this.status.set(`Modèle « ${template.name} » ${origin}.`);
  }
  useServerTemplate(event: Event) {
    const model = this.serverTemplates().find(
      (m) => m.id === (event.target as HTMLSelectElement).value,
    );
    if (model)
      this.useTemplate(readTemplate(structuredClone(model)), model.id, 'chargé du serveur');
  }
  useEditorDraft() {
    try {
      const draft = JSON.parse(localStorage.getItem('eventflow-badge') || 'null');
      this.useTemplate(readTemplate(draft), null, 'repris de l’éditeur');
    } catch {
      this.useTemplate(null, null, '');
    }
  }
  async uploadTemplate(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      this.useTemplate(readTemplate(JSON.parse(await file.text())), null, 'importé');
    } catch {
      this.useTemplate(null, null, '');
    }
  }
  // Fichier modèle et import
  async downloadModel(type: 'xlsx' | 'csv') {
    const project = this.project();
    const cols = this.columns();
    if (!project || !cols.length) return;
    const name = `${slug(project.name)}-personnes.${type}`;
    const example = exampleRow(project.template!, cols);
    if (type === 'csv') {
      // Point-virgule et BOM UTF-8 : ouverture directe dans Excel en français.
      const line = (cells: string[]) =>
        cells.map((v) => `"${v.replaceAll('"', '""')}"`).join(';') + '\r\n';
      const csv = '﻿' + line(cols.map((c) => c.header)) + line(example);
      this.download(new Blob([csv], { type: 'text/csv' }), name);
      return;
    }
    const XLSX = await import('xlsx');
    const sheet = XLSX.utils.aoa_to_sheet([cols.map((c) => c.header)]);
    for (let col = 0; col < cols.length; col++)
      for (let row = 1; row <= templateRows; row++)
        sheet[XLSX.utils.encode_cell({ r: row, c: col })] = {
          t: 's',
          v: row === 1 ? example[col] : '',
          z: '@',
        };
    sheet['!ref'] = XLSX.utils.encode_range({
      s: { r: 0, c: 0 },
      e: { r: templateRows, c: cols.length - 1 },
    });
    sheet['!cols'] = cols.map((c) => ({ wch: Math.max(14, c.header.length + 4) }));
    const help = XLSX.utils.aoa_to_sheet([
      ['Colonne', 'Obligatoire', 'Contenu attendu', 'Exemple', 'Champs du modèle'],
      ...cols.map((c) => [
        c.header,
        c.required ? 'oui' : 'non',
        c.description,
        c.example,
        c.fields.join(', '),
      ]),
    ]);
    help['!cols'] = [{ wch: 18 }, { wch: 12 }, { wch: 70 }, { wch: 14 }, { wch: 30 }];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Personnes');
    XLSX.utils.book_append_sheet(book, help, 'Aide');
    XLSX.writeFile(book, name);
  }
  private download(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    URL.revokeObjectURL(url);
  }
  async importFile(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    const template = this.template();
    if (!file || !template) return;
    this.busy.set(true);
    try {
      const XLSX = await import('xlsx');
      const buffer = await file.arrayBuffer();
      let book;
      if (/\.(csv|txt)$/i.test(file.name)) {
        // Excel enregistre les CSV en Windows-1252 : repli si le fichier n’est pas en UTF-8.
        let text: string;
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
        } catch {
          text = new TextDecoder('windows-1252').decode(buffer);
        }
        book = XLSX.read(text.replace(/^﻿/, ''), { type: 'string', raw: true });
      } else book = XLSX.read(buffer, { type: 'array' });
      const sheet = book.Sheets['Personnes'] ?? book.Sheets[book.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
        defval: '',
        raw: false,
      });
      const result = importRows(rows, template);
      if (typeof result === 'string') {
        this.status.set(result);
        return;
      }
      this.update({ people: result.people });
      this.selected.set(new Set());
      this.deleted.set(null);
      this.status.set(
        [
          `${result.people.length} personne${result.people.length > 1 ? 's' : ''} importée${result.people.length > 1 ? 's' : ''}`,
          result.skipped ? `${result.skipped} ligne(s) vide(s) ignorée(s)` : '',
          result.ignored.length ? `colonnes non reconnues : ${result.ignored.join(', ')}` : '',
        ]
          .filter(Boolean)
          .join(' · ') + '.',
      );
    } catch {
      this.status.set('Lecture impossible. Importez un fichier Excel (.xlsx) ou CSV.');
    } finally {
      this.busy.set(false);
    }
  }
  // Personnes
  updatePerson(id: string, patch: Partial<Person>) {
    this.update({ people: this.people().map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  }
  text(person: Person, key: 'lastname' | 'firstname' | 'function', event: Event) {
    this.updatePerson(person.id, { [key]: (event.target as HTMLInputElement).value.slice(0, 200) });
  }
  access(person: Person) {
    return zoneAccess(person.zones);
  }
  hasZone(person: Person, label: string) {
    const access = this.access(person);
    return access === 'all' || access.includes(label);
  }
  toggleZone(person: Person, label: string) {
    const access = this.access(person);
    const current = access === 'all' ? [] : access;
    const next = current.includes(label) ? current.filter((l) => l !== label) : [...current, label];
    const order = this.zones().map((z) => z.label);
    next.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    this.updatePerson(person.id, { zones: formatZones(next) });
  }
  toggleAllAccess(person: Person, event: Event) {
    const checked = (event.target as HTMLInputElement).checked;
    this.updatePerson(person.id, { zones: checked ? 'TOUT' : '' });
  }
  toggleCode(person: Person, code: string) {
    const codes = person.codes.includes(code)
      ? person.codes.filter((c) => c !== code)
      : [...person.codes, code];
    this.updatePerson(person.id, { codes });
  }
  photo(person: Person, event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (
      !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
      file.size > 5 * 1024 * 1024
    ) {
      this.status.set('Choisissez une image PNG, JPEG ou WebP de moins de 5 Mo.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => this.updatePerson(person.id, { photo: String(reader.result) });
    reader.readAsDataURL(file);
  }
  photoUrl(person: Person, event: Event) {
    const input = event.target as HTMLInputElement;
    const value = input.value.trim();
    if (value && !/^https:\/\/\S{1,2000}$/.test(value)) {
      this.status.set('Adresse de photo invalide : elle doit commencer par https://');
      input.value = person.photo.startsWith('https://') ? person.photo : '';
      return;
    }
    this.updatePerson(person.id, { photo: value });
  }
  addPerson() {
    const person = emptyPerson();
    this.update({ people: [...this.people(), person] });
    this.editingId.set(person.id);
  }
  removePerson(person: Person) {
    const index = this.people().findIndex((p) => p.id === person.id);
    this.update({ people: this.people().filter((p) => p.id !== person.id) });
    this.selected.update((s) => new Set([...s].filter((id) => id !== person.id)));
    this.deleted.set({ person, index });
    this.editingId.set(null);
    this.previewId.set(null);
    this.status.set(`${person.firstname} ${person.lastname} supprimé(e) de la liste.`.trim());
  }
  undo() {
    const deleted = this.deleted();
    if (!deleted) return;
    const people = [...this.people()];
    people.splice(deleted.index, 0, deleted.person);
    this.update({ people });
    this.deleted.set(null);
    this.status.set('Suppression annulée.');
  }
  toggleSelected(id: string) {
    this.selected.update((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
  toggleAll() {
    const ids = this.visiblePeople().map((p) => p.id);
    const all = this.allSelected();
    this.selected.update((s) => {
      const next = new Set(s);
      for (const id of ids) {
        if (all) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }
  selectFiltered() {
    this.selected.update((s) => new Set([...s, ...this.filteredPeople().map((p) => p.id)]));
  }
  // Recherche, filtres et tri
  setColumnFilter(key: TextColumn, event: Event) {
    const value = (event.target as HTMLInputElement).value;
    this.columnFilters.update((f) => ({ ...f, [key]: value }));
  }
  toggleZoneFilter(value: string) {
    this.zoneFilter.update((s) => {
      const next = new Set(s);
      if (!next.delete(value)) next.add(value);
      return next;
    });
  }
  clearZoneFilter() {
    this.zoneFilter.set(new Set());
  }
  clearFilters() {
    this.filter.set('');
    this.columnFilters.set({ lastname: '', firstname: '', function: '' });
    this.zoneFilter.set(new Set());
  }
  // Menu en popover (couche supérieure) : placé sous son bouton, hors du défilement du tableau.
  placeZoneMenu(event: Event) {
    const button = this.zoneButton()?.nativeElement;
    if ((event as ToggleEvent).newState !== 'open' || !button) return;
    const rect = button.getBoundingClientRect();
    const panel = event.target as HTMLElement;
    panel.style.top = `${rect.bottom + 4}px`;
    panel.style.left = `${rect.left}px`;
    panel.style.minWidth = `${rect.width}px`;
  }
  // Croissant, puis décroissant, puis retour à l’ordre d’import.
  toggleSort(key: SortKey) {
    const sort = this.sort();
    this.sort.set(
      sort?.key !== key
        ? { key, direction: 1 }
        : sort.direction === 1
          ? { key, direction: -1 }
          : null,
    );
  }
  ariaSort(key: SortKey) {
    const sort = this.sort();
    return sort?.key !== key ? 'none' : sort.direction === 1 ? 'ascending' : 'descending';
  }
  // Tout accès d’abord, puis par repère dans l’ordre du modèle, sans zone en dernier.
  private compareZones(a: Person, b: Person) {
    const order = this.zones().map((z) => z.label);
    const ranks = (person: Person) => {
      const access = this.access(person);
      if (access === 'all') return [-1];
      const values = access
        .map((label) => (order.includes(label) ? order.indexOf(label) : order.length))
        .sort((x, y) => x - y);
      return values.length ? values : [Infinity];
    };
    const [x, y] = [ranks(a), ranks(b)];
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
    return x.length - y.length;
  }
  displayName(person: Person) {
    return [person.firstname, person.lastname].filter(Boolean).join(' ') || 'Personne sans nom';
  }
  // Impression
  pages(count: number) {
    const grid = this.grid();
    return grid ? Math.ceil(count / grid.perPage) : 0;
  }
  async generate(selection: boolean) {
    const template = this.template();
    const grid = this.grid();
    const project = this.project();
    if (!template || !grid || !project) return;
    const people = selection
      ? this.people().filter((p) => this.selected().has(p.id))
      : this.people();
    if (!people.length) return;
    this.busy.set(true);
    this.status.set(`Préparation de ${people.length} accréditation(s)…`);
    try {
      const qr = template.fields.some((f) => f.kind === 'qr')
        ? Object.fromEntries(
            await Promise.all(
              people.map(
                async (p) =>
                  [p.id, await QRCode.toDataURL(p.id, { margin: 2, width: 256 })] as const,
              ),
            ),
          )
        : {};
      this.printQr.set(qr);
      this.printSheets.set(sheets(template, people, grid));
      await new Promise<void>((resolve) =>
        afterNextRender(() => resolve(), { injector: this.injector }),
      );
      const images = this.printArea()?.nativeElement.querySelectorAll('img') ?? [];
      await Promise.all([...images].map((img) => img.decode().catch(() => undefined)));
      const style = document.createElement('style');
      style.textContent = `@page { size: ${grid.pageWidth}mm ${grid.pageHeight}mm; margin: 0; }`;
      document.head.append(style);
      // Le titre du document devient le nom proposé pour le PDF.
      const title = document.title;
      document.title = `${slug(project.name)}-accreditations`;
      window.addEventListener(
        'afterprint',
        () => {
          style.remove();
          document.title = title;
          this.printSheets.set([]);
          this.printQr.set({});
        },
        { once: true },
      );
      this.status.set(
        'Choisissez « Enregistrer au format PDF », marges « Aucune » et activez les graphiques d’arrière-plan.',
      );
      window.print();
    } finally {
      this.busy.set(false);
    }
  }
}
