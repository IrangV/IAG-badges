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
  untracked,
  viewChild,
} from '@angular/core';
import QRCode from 'qrcode';
import { Badge, contrast } from '../badge/badge';
import { BadgeViewComponent } from '../badge/badge-view.component';
import { Session } from '../session';
import {
  applySuggestion,
  badgeCodes,
  cleanCode,
  columns,
  emptyPerson,
  exampleRows,
  formatPeriod,
  formatZones,
  importRows,
  Layout,
  layout,
  PRINT_BORDER,
  PEOPLE_FILE_MAX,
  PeopleFile,
  Person,
  Project,
  projectCodes,
  ProjectTemplate,
  projectZones,
  readTemplate,
  Sheet,
  sheets,
  Suggestion,
  suggestions,
  templateCode,
  zoneAccess,
  zoneLabels,
} from './generation';
import { ProjectService } from '../project/project.service';
// Template filter value for people without a valid template.
const NO_TEMPLATE = '';
const slug = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'badges';
type TextColumn = 'lastname' | 'firstname' | 'function';
type SortKey = TextColumn | 'zones';
// Zone filter values for "All access" and "No zone" (markers are never empty).
const ALL_ACCESS = '*';
const NO_ZONE = '';
// Case- and accent-insensitive comparison for search and filters.
const fold = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
// Number of template file rows preformatted as text: Excel does not turn "1, 3" into a number.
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
  imports: [BadgeViewComponent, DecimalPipe, NgTemplateOutlet, PercentPipe],
  templateUrl: './generation.page.html',
  styleUrl: './generation.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GenerationPage {
  session = inject(Session);
  private injector = inject(Injector);
  private projects = inject(ProjectService);
  // Current project, chosen or created from the left menu (shared by every page).
  project = this.projects.project;
  serverTemplates = signal<(Badge & { id: string })[]>([]);
  status = signal('');
  // Collapsed sections, remembered on this device.
  collapsed = signal<ReadonlySet<string>>(new Set(readCollapsed()));
  busy = signal(false);
  // People table: global search, column filters, sorting and pagination.
  filter = signal('');
  textColumns: { key: TextColumn; label: string }[] = [
    { key: 'lastname', label: 'Last name' },
    { key: 'firstname', label: 'First name' },
    { key: 'function', label: 'Function' },
  ];
  columnFilters = signal<Record<TextColumn, string>>({ lastname: '', firstname: '', function: '' });
  zoneFilter = signal<ReadonlySet<string>>(new Set());
  // Filter by template code (null: all).
  templateFilter = signal<string | null>(null);
  sort = signal<{ key: SortKey; direction: 1 | -1 } | null>(null);
  pageSizes = [25, 50, 75, 100, 150, 200];
  pageSize = signal(25);
  // Back to the first page as soon as the search, filters, sorting or page size change.
  page = linkedSignal({
    source: () => [
      this.filter(),
      this.columnFilters(),
      this.zoneFilter(),
      this.templateFilter(),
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
  printSheets = signal<(Sheet & { badge: Badge; grid: Layout; page: number })[]>([]);
  // Template waiting to be added: similar names to be confirmed by the user.
  pendingTemplate = signal<{
    entry: ProjectTemplate;
    origin: string;
    suggestions: Suggestion[];
    accepted: boolean[];
  } | null>(null);
  suggestDialog = viewChild<ElementRef<HTMLDialogElement>>('suggestDialog');
  printQr = signal<Record<string, string>>({});
  editDialog = viewChild<ElementRef<HTMLDialogElement>>('editDialog');
  previewDialog = viewChild<ElementRef<HTMLDialogElement>>('previewDialog');
  printArea = viewChild<ElementRef<HTMLElement>>('printArea');
  templates = computed(() => this.project()?.templates ?? []);
  people = computed(() => this.project()?.people ?? []);
  columns = computed(() => columns(this.templates()));
  // Codes and zones of all templates (filters); a person's form only shows those of their template.
  codes = computed(() => projectCodes(this.templates()));
  zones = computed(() => projectZones(this.templates()));
  zoneColors = computed(() => Object.fromEntries(this.zones().map((z) => [z.label, z.color])));
  cutLines = signal(true);
  grids = computed(() => {
    const border = this.cutLines() ? PRINT_BORDER : 0;
    return Object.fromEntries(this.templates().map((t) => [t.code, layout(t.template, border)]));
  });
  templatesByCode = computed(() => Object.fromEntries(this.templates().map((t) => [t.code, t])));
  // People per template (empty code: no valid template).
  counts = computed(() => {
    const counts: Record<string, number> = {};
    for (const p of this.people()) {
      const code = this.templateOf(p)?.code ?? NO_TEMPLATE;
      counts[code] = (counts[code] ?? 0) + 1;
    }
    return counts;
  });
  withoutTemplate = computed(() => this.counts()[NO_TEMPLATE] ?? 0);
  zoneOptions = computed(() => [
    { value: ALL_ACCESS, label: 'All access' },
    ...this.zones().map((z) => ({ value: z.label, label: z.label })),
    { value: NO_ZONE, label: 'No zone' },
  ]);
  zoneFilterLabel = computed(() => {
    const chosen = this.zoneOptions().filter((o) => this.zoneFilter().has(o.value));
    if (!chosen.length) return 'All';
    return chosen.length > 3 ? `${chosen.length} selected` : chosen.map((o) => o.label).join(', ');
  });
  filtersActive = computed(
    () =>
      !!this.filter().trim() ||
      this.zoneFilter().size > 0 ||
      this.templateFilter() !== null ||
      Object.values(this.columnFilters()).some((v) => v.trim()),
  );
  filteredPeople = computed(() => {
    const words = fold(this.filter()).split(/\s+/).filter(Boolean);
    const columns = Object.entries(this.columnFilters())
      .map(([key, value]) => [key as TextColumn, fold(value.trim())] as const)
      .filter(([, value]) => value);
    const zones = this.zoneFilter();
    const template = this.templateFilter();
    const people = this.people().filter((p) => {
      if (template !== null && (this.templateOf(p)?.code ?? NO_TEMPLATE) !== template) return false;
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
      // Search across all information: every word must appear somewhere.
      const text = fold(
        [
          p.lastname,
          p.firstname,
          p.function,
          access === 'all' ? 'All access' : access.join(' '),
          p.codes.join(' '),
          this.templateOf(p)?.name ?? '',
          p.template,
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
        // Empty values always at the end of the list, whatever the direction.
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
  // Preview navigation in the order of the displayed list (filters and sorting), else of the whole list.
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
  templateOf(person: Person): ProjectTemplate | undefined {
    return this.templatesByCode()[person.template];
  }
  personZones(person: Person) {
    const t = this.templateOf(person);
    return t ? zoneLabels(t.template) : [];
  }
  personCodes(person: Person) {
    const t = this.templateOf(person);
    return t ? badgeCodes(t.template) : [];
  }
  hasKind(person: Person, kind: string) {
    return !!this.templateOf(person)?.template.fields.some((f) => f.kind === kind);
  }
  codeFields(person: Person, code: string) {
    return (
      this.templateOf(person)
        ?.template.fields.filter((f) => f.code === code)
        .map((f) => f.label)
        .join(', ') ?? ''
    );
  }
  faces(badge: Badge) {
    return {
      front: badge.fields.filter((f) => f.side === 'front').length,
      back: badge.fields.filter((f) => f.side === 'back').length,
    };
  }
  contrast = contrast;
  formatPeriod = formatPeriod;
  constructor() {
    // Another project chosen in the left menu: selection and filters start again.
    effect(() => {
      this.projects.id();
      untracked(() => {
        this.selected.set(new Set());
        this.clearFilters();
        this.sort.set(null);
        this.status.set('');
      });
    });
    effect(() => {
      if (!this.session.username()) {
        this.serverTemplates.set([]);
        return;
      }
      if (this.session.allows('templates', 'read')) void this.loadServerTemplates();
    });
    afterRenderEffect(() => {
      for (const dialog of [this.editDialog(), this.previewDialog(), this.suggestDialog()])
        if (dialog && !dialog.nativeElement.open) dialog.nativeElement.showModal();
    });
  }
  // Table of contents: sections 03 to 06 only exist once a template is chosen.
  sections = computed(() => [
    { key: 'template', label: 'Templates' },
    ...(this.templates().length
      ? [
          { key: 'info', label: 'Information' },
          { key: 'import', label: 'Import' },
          { key: 'people', label: 'Badges' },
          { key: 'print', label: 'Printing' },
        ]
      : []),
  ]);
  goToSection(key: string) {
    if (this.collapsed().has(key)) this.toggleSection(key);
    const section = document.getElementById(key + '-section');
    if (!section) return;
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    section.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    // Focus follows for screen readers and keyboard navigation.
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
  update(patch: Partial<Project>) {
    this.projects.update(patch);
  }
  async loadServerTemplates() {
    const response = await this.session.api('/api/templates');
    if (!response.ok) return;
    const models: (Badge & { id: string })[] = await response.json();
    this.serverTemplates.set(
      models.filter((m) => m.fields && m.backgrounds && m.format && m.width && m.height),
    );
  }
  // Project badge templates: unlimited number, each with its own name and code.
  private addTemplate(template: Badge | null, templateId: string | null, origin: string) {
    if (!template) {
      this.status.set('This file is not a badge template exported from the editor.');
      return;
    }
    const others = this.templates();
    const entry: ProjectTemplate = {
      code: templateCode(
        template.name,
        others.map((t) => t.code),
      ),
      name: template.name,
      templateId,
      template,
    };
    const found = suggestions(template, others);
    if (found.length)
      this.pendingTemplate.set({
        entry,
        origin,
        suggestions: found,
        accepted: found.map(() => true),
      });
    else this.confirmTemplate(entry, origin, 0);
  }
  // Added once the user has answered about the similar names.
  acceptSuggestions() {
    const pending = this.pendingTemplate();
    if (!pending) return;
    let template = pending.entry.template;
    pending.suggestions.forEach((s, i) => {
      if (pending.accepted[i]) template = applySuggestion(template, s);
    });
    this.pendingTemplate.set(null);
    this.confirmTemplate(
      { ...pending.entry, template },
      pending.origin,
      pending.accepted.filter(Boolean).length,
    );
  }
  setSuggestion(index: number, value: boolean) {
    this.pendingTemplate.update((p) =>
      p ? { ...p, accepted: p.accepted.map((v, i) => (i === index ? value : v)) } : p,
    );
  }
  cancelTemplate() {
    this.pendingTemplate.set(null);
    this.status.set('Template addition cancelled.');
  }
  private confirmTemplate(entry: ProjectTemplate, origin: string, renamed: number) {
    const first = !this.templates().length;
    this.update({
      templates: [...this.templates(), entry],
      // First template: it applies to the people already present without a template.
      people: first
        ? this.people().map((p) => (p.template ? p : { ...p, template: entry.code }))
        : this.people(),
    });
    this.status.set(
      `Template "${entry.name}" ${origin} (code ${entry.code})` +
        (renamed
          ? `, ${renamed} name${renamed > 1 ? 's' : ''} reused from the other templates.`
          : '.'),
    );
  }
  useServerTemplate(event: Event) {
    const select = event.target as HTMLSelectElement;
    const model = this.serverTemplates().find((m) => m.id === select.value);
    select.value = '';
    if (model)
      this.addTemplate(readTemplate(structuredClone(model)), model.id, 'added from the server');
  }
  useEditorDraft() {
    try {
      const draft = JSON.parse(localStorage.getItem('eventflow-badge') || 'null');
      this.addTemplate(readTemplate(draft), null, 'added from the editor');
    } catch {
      this.addTemplate(null, null, '');
    }
  }
  async uploadTemplate(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      this.addTemplate(readTemplate(JSON.parse(await file.text())), null, 'imported');
    } catch {
      this.addTemplate(null, null, '');
    }
  }
  renameTemplate(entry: ProjectTemplate, event: Event) {
    const input = event.target as HTMLInputElement;
    const name = input.value.trim().slice(0, 150);
    if (!name) {
      input.value = entry.name;
      return;
    }
    this.update({
      // The badge keeps the same name: the editor shows it as the template name.
      templates: this.templates().map((t) =>
        t.code === entry.code ? { ...t, name, template: { ...t.template, name } } : t,
      ),
    });
  }
  // New code: the template's people follow.
  recodeTemplate(entry: ProjectTemplate, event: Event) {
    const input = event.target as HTMLInputElement;
    const code = cleanCode(input.value);
    if (code === entry.code) {
      input.value = code;
      return;
    }
    if (!code || this.templates().some((t) => t.code === code)) {
      this.status.set(
        code
          ? `Code ${code} is already used by another template of the project.`
          : 'The template code is required (letters, digits, "-" or "_").',
      );
      input.value = entry.code;
      return;
    }
    this.update({
      templates: this.templates().map((t) => (t.code === entry.code ? { ...t, code } : t)),
      people: this.people().map((p) => (p.template === entry.code ? { ...p, template: code } : p)),
    });
    if (this.templateFilter() === entry.code) this.templateFilter.set(code);
    this.status.set(`Code of template "${entry.name}" changed to ${code}.`);
  }
  removeTemplate(entry: ProjectTemplate) {
    const count = this.counts()[entry.code] ?? 0;
    if (
      count &&
      !confirm(
        `${count} ${count > 1 ? 'people use' : 'person uses'} the template "${entry.name}". Remove it? ${count > 1 ? 'These people' : 'This person'} will need another template.`,
      )
    )
      return;
    this.update({
      templates: this.templates().filter((t) => t.code !== entry.code),
      people: this.people().map((p) => (p.template === entry.code ? { ...p, template: '' } : p)),
    });
    if (this.templateFilter() === entry.code) this.templateFilter.set(null);
    this.status.set(`Template "${entry.name}" removed from the project.`);
  }
  // Template file and import
  async downloadTemplateFile(type: 'xlsx' | 'csv') {
    const project = this.project();
    const cols = this.columns();
    const templates = this.templates();
    if (!project || !templates.length) return;
    const name = `${slug(project.name)}-people.${type}`;
    const examples = exampleRows(templates, cols);
    if (type === 'csv') {
      // Comma and UTF-8 BOM: opens directly in Excel with an English locale.
      const line = (cells: string[]) =>
        cells.map((v) => `"${v.replaceAll('"', '""')}"`).join(',') + '\r\n';
      const csv = '﻿' + line(cols.map((c) => c.header)) + examples.map(line).join('');
      this.download(new Blob([csv], { type: 'text/csv' }), name);
      return;
    }
    const XLSX = await import('xlsx');
    const sheet = XLSX.utils.aoa_to_sheet([cols.map((c) => c.header)]);
    for (let col = 0; col < cols.length; col++)
      for (let row = 1; row <= templateRows; row++)
        sheet[XLSX.utils.encode_cell({ r: row, c: col })] = {
          t: 's',
          v: examples[row - 1]?.[col] ?? '',
          z: '@',
        };
    sheet['!ref'] = XLSX.utils.encode_range({
      s: { r: 0, c: 0 },
      e: { r: templateRows, c: cols.length - 1 },
    });
    sheet['!cols'] = cols.map((c) => ({ wch: Math.max(14, c.header.length + 4) }));
    const help = XLSX.utils.aoa_to_sheet([
      ['Column', 'Required', 'Expected content', 'Example', 'Template fields'],
      ...cols.map((c) => [
        c.header,
        c.required ? 'yes' : 'no',
        c.description,
        c.example,
        c.fields.join(', '),
      ]),
    ]);
    help['!cols'] = [{ wch: 18 }, { wch: 12 }, { wch: 70 }, { wch: 14 }, { wch: 30 }];
    // Codes to enter in the "Template" column and options of each template.
    const templateSheet = XLSX.utils.aoa_to_sheet([
      ['Code', 'Template', 'Format', 'Printing', 'Zones', 'Access codes and mentions'],
      ...templates.map((t) => [
        t.code,
        t.name,
        `${t.template.format === 'custom' ? 'Custom' : t.template.format} (${t.template.width} × ${t.template.height} mm)`,
        t.template.duplex ? 'Double-sided' : 'Front only',
        zoneLabels(t.template)
          .map((z) => z.label)
          .join(', '),
        badgeCodes(t.template).join(', '),
      ]),
    ]);
    templateSheet['!cols'] = [
      { wch: 16 },
      { wch: 30 },
      { wch: 24 },
      { wch: 14 },
      { wch: 24 },
      { wch: 40 },
    ];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'People');
    XLSX.utils.book_append_sheet(book, help, 'Help');
    XLSX.utils.book_append_sheet(book, templateSheet, 'Templates');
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
    const templates = this.templates();
    if (!file || !templates.length) return;
    this.busy.set(true);
    try {
      const XLSX = await import('xlsx');
      const buffer = await file.arrayBuffer();
      let book;
      if (/\.(csv|txt)$/i.test(file.name)) {
        // Excel saves CSV files in Windows-1252: fallback if the file is not UTF-8.
        let text: string;
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
        } catch {
          text = new TextDecoder('windows-1252').decode(buffer);
        }
        book = XLSX.read(text.replace(/^﻿/, ''), { type: 'string', raw: true });
      } else book = XLSX.read(buffer, { type: 'array' });
      const sheet = book.Sheets['People'] ?? book.Sheets[book.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
        defval: '',
        raw: false,
      });
      const result = importRows(rows, templates);
      if (typeof result === 'string') {
        this.status.set(result);
        return;
      }
      this.update({ people: result.people, peopleFile: await this.keepFile(file) });
      this.selected.set(new Set());
      this.deleted.set(null);
      this.status.set(
        [
          `${result.people.length} ${result.people.length > 1 ? 'people' : 'person'} imported`,
          result.skipped ? `${result.skipped} empty row(s) ignored` : '',
          result.ignored.length ? `unrecognised columns: ${result.ignored.join(', ')}` : '',
          result.unknownTemplates.length
            ? `unknown templates: ${result.unknownTemplates.join(', ')} (people to complete)`
            : '',
          !result.unknownTemplates.length && result.people.some((p) => !p.template)
            ? '"Template" column empty for some people (to complete)'
            : '',
        ]
          .filter(Boolean)
          .join(' · ') + '.',
      );
    } catch {
      this.status.set('Could not read the file. Import an Excel (.xlsx) or CSV file.');
    } finally {
      this.busy.set(false);
    }
  }
  // The imported file is kept in the project (re-downloadable), within the size limit.
  private async keepFile(file: File): Promise<PeopleFile | null> {
    if (file.size > PEOPLE_FILE_MAX) return null;
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    return { name: file.name.slice(0, 255), data, importedAt: new Date().toISOString() };
  }
  async downloadPeopleFile() {
    const file = this.project()?.peopleFile;
    if (!file) return;
    this.download(await (await fetch(file.data)).blob(), file.name);
  }
  // People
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
    const order = this.personZones(person).map((z) => z.label);
    next.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    this.updatePerson(person.id, { zones: formatZones(next) });
  }
  toggleAllAccess(person: Person, event: Event) {
    const checked = (event.target as HTMLInputElement).checked;
    this.updatePerson(person.id, { zones: checked ? 'ALL' : '' });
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
      this.status.set('Choose a PNG, JPEG or WebP image under 5 MB.');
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
      this.status.set('Invalid photo address: it must start with https://');
      input.value = person.photo.startsWith('https://') ? person.photo : '';
      return;
    }
    this.updatePerson(person.id, { photo: value });
  }
  setTemplate(person: Person, event: Event) {
    this.updatePerson(person.id, { template: (event.target as HTMLSelectElement).value });
  }
  addPerson() {
    const templates = this.templates();
    const filtered = this.templateFilter();
    const person = emptyPerson(
      filtered && this.templatesByCode()[filtered] ? filtered : (templates[0]?.code ?? ''),
    );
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
    this.status.set(`${person.firstname} ${person.lastname} removed from the list.`.trim());
  }
  undo() {
    const deleted = this.deleted();
    if (!deleted) return;
    const people = [...this.people()];
    people.splice(deleted.index, 0, deleted.person);
    this.update({ people });
    this.deleted.set(null);
    this.status.set('Deletion undone.');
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
  // Search, filters and sorting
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
    this.templateFilter.set(null);
  }
  setTemplateFilter(event: Event) {
    const value = (event.target as HTMLSelectElement).value;
    this.templateFilter.set(value === '*' ? null : value);
  }
  // Popover menu (top layer): placed under its button, outside the table scroll.
  placeZoneMenu(event: Event) {
    const button = this.zoneButton()?.nativeElement;
    if ((event as ToggleEvent).newState !== 'open' || !button) return;
    const rect = button.getBoundingClientRect();
    const panel = event.target as HTMLElement;
    panel.style.top = `${rect.bottom + 4}px`;
    panel.style.left = `${rect.left}px`;
    panel.style.minWidth = `${rect.width}px`;
  }
  // Ascending, then descending, then back to the import order.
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
  // All access first, then by marker in template order, no zone last.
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
    return [person.firstname, person.lastname].filter(Boolean).join(' ') || 'Unnamed person';
  }
  // Printing: each template keeps its own format and imposition.
  pages(code: string, count: number) {
    const grid = this.grids()[code];
    return grid ? Math.ceil(count / grid.perPage) : 0;
  }
  sheetCount(people: Person[]) {
    const counts: Record<string, number> = {};
    for (const p of people)
      if (this.templateOf(p)) counts[p.template] = (counts[p.template] ?? 0) + 1;
    return Object.entries(counts).reduce((sum, [code, n]) => sum + this.pages(code, n), 0);
  }
  async generate(selection: boolean) {
    const project = this.project();
    if (!project) return;
    const chosen = selection
      ? this.people().filter((p) => this.selected().has(p.id))
      : this.people();
    const people = chosen.filter((p) => this.templateOf(p));
    const missing = chosen.length - people.length;
    if (!people.length) {
      if (missing) this.status.set('Assign a template to the people before generating the PDF.');
      return;
    }
    this.busy.set(true);
    this.status.set(`Preparing ${people.length} badge(s)…`);
    try {
      const qr = Object.fromEntries(
        await Promise.all(
          people
            .filter((p) => this.hasKind(p, 'qr'))
            .map(
              async (p) => [p.id, await QRCode.toDataURL(p.id, { margin: 2, width: 256 })] as const,
            ),
        ),
      );
      this.printQr.set(qr);
      // One named page per template: each sheet keeps the format computed for its template.
      const used = this.templates().filter((t) => people.some((p) => p.template === t.code));
      const grids = this.grids();
      this.printSheets.set(
        used.flatMap((t, page) =>
          sheets(
            t.template,
            people.filter((p) => p.template === t.code),
            grids[t.code],
          ).map((sheet) => ({ ...sheet, badge: t.template, grid: grids[t.code], page })),
        ),
      );
      await new Promise<void>((resolve) =>
        afterNextRender(() => resolve(), { injector: this.injector }),
      );
      const images = this.printArea()?.nativeElement.querySelectorAll('img') ?? [];
      await Promise.all([...images].map((img) => img.decode().catch(() => undefined)));
      const style = document.createElement('style');
      style.textContent = used
        .map((t, page) => {
          const g = grids[t.code];
          return `@page template-${page} { size: ${g.pageWidth}mm ${g.pageHeight}mm; margin: 0; } .print-sheets .sheet.page-${page} { page: template-${page}; }`;
        })
        .join('\n');
      document.head.append(style);
      // The document title becomes the name suggested for the PDF.
      const title = document.title;
      document.title = `${slug(project.name)}-badges`;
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
        (missing
          ? `${missing} ${missing > 1 ? 'people' : 'person'} without a template ignored. `
          : '') + 'Choose "Save as PDF", margins "None" and enable background graphics.',
      );
      window.print();
    } finally {
      this.busy.set(false);
    }
  }
}
