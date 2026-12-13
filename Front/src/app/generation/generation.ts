import {
  Badge,
  defaultZones,
  normalize,
  Side,
  ZoneAccess,
  zoneLabel,
  ZoneOptions,
} from '../badge/badge';
import { md5 } from './md5';
// A person to issue a badge for. The interfaces mirror Person and ProjectBody in main.py.
export interface Person {
  // Content of the badge QR code: MD5 of a random 10-character code (personId).
  id: string;
  lastname: string;
  firstname: string;
  function: string;
  // Comma-separated markers ("1, 3") or "ALL" for all access.
  zones: string;
  // Codes of the free texts and access stickers to display.
  codes: string[];
  // Empty (template image), imported image (data URL) or https address.
  photo: string;
  // Code of the project template used for this person (empty: to be chosen).
  template: string;
}
// A project template: each one has its own background, fields and format. The code is the value
// entered in the "Template" column of the people file.
export interface ProjectTemplate {
  code: string;
  name: string;
  // Original server template; the project keeps its own copy.
  templateId: string | null;
  template: Badge;
}
export interface Project {
  id: string;
  name: string;
  event: string;
  // Project dates without time zone ("2026-06-12"): never converted to Date.
  startDate: string;
  endDate: string;
  // Unlimited number.
  templates: ProjectTemplate[];
  // People to badge, read from the generation file and editable one by one.
  people: Person[];
  // Last imported people file, kept with the project so it can be downloaded again.
  peopleFile: PeopleFile | null;
}
export interface PeopleFile {
  name: string;
  // Data URL of the original file (Excel or CSV), 5 MB at most.
  data: string;
  // ISO date and time of the import.
  importedAt: string;
}
export const PEOPLE_FILE_MAX = 5 * 1024 * 1024;
export const formatDate = (day: string) => day.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1');
export function formatPeriod(start: string, end: string) {
  if (!start || !end) return '';
  return start === end ? formatDate(start) : `${formatDate(start)} to ${formatDate(end)}`;
}
export const newId = () => crypto.randomUUID().replaceAll('-', '');
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
// Unique QR code identifier, never read from the import file.
export function personId() {
  const code = Array.from(crypto.getRandomValues(new Uint8Array(10)), (n) => alphabet[n % 62]);
  return md5(code.join(''));
}
export const emptyPerson = (template = ''): Person => ({
  id: personId(),
  lastname: '',
  firstname: '',
  function: '',
  zones: '',
  codes: [],
  photo: '',
  template,
});
// Template code: uppercase letters, digits, "-" and "_", at most 40 characters.
export const cleanCode = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
// Code suggested for a new template: derived from its name, made unique within the project.
export function templateCode(name: string, taken: string[]) {
  const base = cleanCode(name).slice(0, 36) || 'TEMPLATE';
  let code = base;
  for (let i = 2; taken.includes(code); i++) code = `${base}-${i}`;
  return code;
}
// Project saved before multiple templates (templateId/template) or incomplete.
export function upgradeProject(
  data: Partial<Project> & { id: string; templateId?: string | null; template?: unknown },
): Project {
  const { templateId, template, ...project } = data;
  let templates: ProjectTemplate[] = (project.templates ?? []).flatMap((t) => {
    const badge = readTemplate(t.template);
    return badge
      ? [
          {
            code: t.code,
            name: t.name || badge.name,
            templateId: t.templateId ?? null,
            template: badge,
          },
        ]
      : [];
  });
  let fallback = '';
  if (!project.templates) {
    const badge = template ? readTemplate(template) : null;
    if (badge) {
      templates = [
        { code: 'A', name: badge.name, templateId: templateId ?? null, template: badge },
      ];
      fallback = 'A';
    }
  }
  // Only the project fields: a stored project also carries "updatedAt", refused by the server.
  return {
    id: project.id,
    name: project.name ?? '',
    event: project.event ?? '',
    // Projects created before dates were added: to be completed before sending to the server.
    startDate: project.startDate ?? '',
    endDate: project.endDate ?? '',
    templates,
    people: (project.people ?? []).map((p) => ({ ...p, template: p.template || fallback })),
    peopleFile: project.peopleFile ?? null,
  };
}
// Imported template (JSON exported by the editor) or received from the server: minimal shape
// checked here, the server validates the rest when the project is saved.
export function readTemplate(data: unknown): Badge | null {
  const badge = data as Badge & { id?: string; meta?: unknown };
  if (
    !badge ||
    typeof badge !== 'object' ||
    !Array.isArray(badge.fields) ||
    !badge.backgrounds ||
    typeof badge.width !== 'number' ||
    typeof badge.height !== 'number'
  )
    return null;
  // "meta": permissions returned by the API, outside the document (rejected when saving).
  const { id: _, meta: __, ...rest } = badge;
  return normalize({
    ...rest,
    name: rest.name || 'Untitled template',
    format: rest.format || 'custom',
  });
}
// "ALL", "ALL ACCESS", "all-access"… compared ignoring case, accents and spaces.
const allAccess = ['all', 'allaccess'];
const legacyAllAccess = ['tout', 'toutacces']; // legacy values stored by earlier versions
export function zoneAccess(zones: string): ZoneAccess {
  const value = zones.trim();
  const k = key(value);
  if (value === '*' || allAccess.includes(k) || legacyAllAccess.includes(k)) return 'all';
  return value
    .toUpperCase()
    .split(/[\s,;/|+]+/)
    .filter(Boolean);
}
export const formatZones = (access: ZoneAccess) => (access === 'all' ? 'ALL' : access.join(', '));
// Markers of all the template zones, in order, with the color of their sticker.
export function zoneLabels(badge: Badge) {
  const labels = new Map<string, string>();
  for (const field of badge.fields) {
    if (field.kind !== 'zones') continue;
    const z = { ...defaultZones(), ...field.zones };
    for (let i = 0; i < z.count; i++) {
      const label = zoneLabel(i, z.labels);
      if (!labels.has(label)) labels.set(label, z.colors[i] || '#5e6d7f');
    }
  }
  return [...labels].map(([label, color]) => ({ label, color }));
}
// Zone markers of all the project templates, without duplicates.
export function projectZones(templates: ProjectTemplate[]) {
  const labels = new Map<string, string>();
  for (const t of templates)
    for (const z of zoneLabels(t.template)) if (!labels.has(z.label)) labels.set(z.label, z.color);
  return [...labels].map(([label, color]) => ({ label, color }));
}
export const projectCodes = (templates: ProjectTemplate[]) => [
  ...new Set(templates.flatMap((t) => badgeCodes(t.template))),
];
export function badgeCodes(badge: Badge) {
  return [
    ...new Set(
      badge.fields
        .filter((f) => (f.kind === 'text' || f.kind === 'access') && f.code)
        .map((f) => f.code!),
    ),
  ];
}
export interface Column {
  key: string;
  header: string;
  required: boolean;
  description: string;
  example: string;
  // Template fields fed by the column.
  fields: string[];
}
const labelsOf = (badge: Badge, test: (kind: string, code?: string) => boolean) =>
  badge.fields.filter((f) => test(f.kind, f.code)).map((f) => f.label);
// Fields fed in each template: "Staff: Name · Guests: Name".
const fieldsOf = (templates: ProjectTemplate[], test: (kind: string, code?: string) => boolean) =>
  templates.flatMap((t) => {
    const labels = labelsOf(t.template, test);
    if (!labels.length) return [];
    return [templates.length > 1 ? `${t.name}: ${labels.join(', ')}` : labels.join(', ')];
  });
const usedBy = (templates: ProjectTemplate[], test: (badge: Badge) => boolean) => {
  if (templates.length < 2) return '';
  const names = templates.filter((t) => test(t.template)).map((t) => t.name);
  return names.length === templates.length ? '' : ` Used by: ${names.join(', ')}.`;
};
// Columns of the import file: all the options of all the project templates.
export function columns(templates: ProjectTemplate[]): Column[] {
  const has = (kind: string) =>
    templates.some((t) => t.template.fields.some((f) => f.kind === kind));
  const result: Column[] = [
    {
      key: 'lastname',
      header: 'Last name',
      required: true,
      description: 'Family name.',
      example: 'MARTIN',
      fields: fieldsOf(templates, (kind) => kind === 'name'),
    },
    {
      key: 'firstname',
      header: 'First name',
      required: true,
      description: 'First name.',
      example: 'Camille',
      fields: fieldsOf(templates, (kind) => kind === 'firstname'),
    },
    {
      key: 'function',
      header: 'Function',
      required: false,
      description: 'Function or role at the event.',
      example: 'Volunteer',
      fields: fieldsOf(templates, (kind) => kind === 'function'),
    },
  ];
  if (templates.length)
    result.push({
      key: 'template',
      header: 'Template',
      required: templates.length > 1,
      description:
        templates.length > 1
          ? `Code of the person's badge template: ${templates.map((t) => `${t.code} (${t.name})`).join(', ')}.`
          : `Template code (${templates[0].code}). Optional: only one template in the project.`,
      example: templates[0].code,
      fields: ['Template choice (background, format and fields)'],
    });
  if (has('zones')) {
    const labels = projectZones(templates).map((z) => z.label);
    result.push({
      key: 'zones',
      header: 'Zones',
      required: false,
      description:
        `Allowed zones separated by commas (${labels.join(', ')}) or ALL ACCESS (or simply ALL) for all zones.` +
        (templates.length > 1
          ? ' ' +
            templates
              .filter((t) => zoneLabels(t.template).length)
              .map(
                (t) =>
                  `${t.code}: ${zoneLabels(t.template)
                    .map((z) => z.label)
                    .join(', ')}`,
              )
              .join(' · ') +
            '.'
          : ''),
      example: labels.slice(0, 2).join(', '),
      fields: fieldsOf(templates, (kind) => kind === 'zones'),
    });
  }
  for (const code of projectCodes(templates))
    result.push({
      key: 'code:' + code,
      header: 'Code ' + code,
      required: false,
      description:
        `Filled cell ("yes", "x"…) to show the fields linked to code ${code}, empty or "no" to hide them.` +
        usedBy(templates, (badge) => badgeCodes(badge).includes(code)),
      example: 'yes',
      fields: fieldsOf(templates, (_, c) => c === code),
    });
  // Neither photo nor QR code: the template image stands in for the photo and each QR code gets a
  // generated unique identifier.
  return result;
}
// Sample rows of the template file, one per project template: its zones and active codes, to show
// how to fill it in. They are ignored on import if the user leaves them.
const example = { lastname: 'EXAMPLE', firstname: 'Delete this row' };
export function exampleRows(templates: ProjectTemplate[], cols: Column[]) {
  const rows = templates.length ? templates : [null];
  return rows.map((t) => {
    const codes = t ? badgeCodes(t.template) : [];
    const values: Record<string, string> = {
      ...example,
      function: 'Volunteer',
      template: t?.code ?? '',
      zones: t
        ? zoneLabels(t.template)
            .map((z) => z.label)
            .join(', ')
        : '',
    };
    return cols.map((c) =>
      c.key.startsWith('code:')
        ? codes.includes(c.key.slice(5))
          ? 'yes'
          : ''
        : (values[c.key] ?? ''),
    );
  });
}
// Header compared ignoring case, accents, spaces and punctuation.
const key = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
const aliases: Record<string, string> = {
  lastname: 'lastname',
  surname: 'lastname',
  familyname: 'lastname',
  firstname: 'firstname',
  givenname: 'firstname',
  function: 'function',
  role: 'function',
  jobtitle: 'function',
  zone: 'zones',
  zones: 'zones',
  template: 'template',
  templatecode: 'template',
  badge: 'template',
  badgetype: 'template',
};
// Template designated by a cell: its code or its name, ignoring case, accents and spaces.
export function findTemplate(templates: ProjectTemplate[], value: string) {
  const k = key(value);
  return (
    templates.find((t) => key(t.code) === k) ?? templates.find((t) => key(t.name) === k) ?? null
  );
}
// Code cell filled in but negative: the code fields stay hidden.
const no = /^(no|false|n|0)$/i;
export interface ImportResult {
  people: Person[];
  skipped: number;
  ignored: string[];
  // Values of the "Template" column that match no project template.
  unknownTemplates: string[];
}
export function importRows(
  rows: Record<string, unknown>[],
  templates: ProjectTemplate[],
): ImportResult | string {
  const codes = projectCodes(templates);
  // A single template: it applies to every row without a "Template" column.
  const fallback = templates.length === 1 ? templates[0].code : '';
  const headers = Object.keys(rows[0] ?? {});
  const mapping = new Map<string, string>();
  for (const header of headers) {
    const k = key(header);
    const code = codes.find((c) => k === key('code' + c) || k === key(c));
    const target = aliases[k] ?? (code ? 'code:' + code : undefined);
    if (target && ![...mapping.values()].includes(target)) mapping.set(header, target);
  }
  const targets = [...mapping.values()];
  if (!targets.includes('lastname') && !targets.includes('firstname'))
    return 'Columns "Last name" and "First name" not found. Start from the downloaded template file.';
  const result: ImportResult = {
    people: [],
    skipped: 0,
    ignored: headers.filter((h) => !mapping.has(h) && h.trim() && !h.startsWith('__EMPTY')),
    unknownTemplates: [],
  };
  for (const row of rows) {
    const person = emptyPerson(fallback);
    let filled = false;
    for (const [header, target] of mapping) {
      const value = String(row[header] ?? '').trim();
      if (!value) continue;
      filled = true;
      if (target === 'template') {
        const found = findTemplate(templates, value);
        person.template = found?.code ?? '';
        if (!found && !result.unknownTemplates.includes(value)) result.unknownTemplates.push(value);
      } else if (target.startsWith('code:')) {
        if (!no.test(value)) person.codes.push(target.slice(5));
      } else if (target === 'zones') person.zones = formatZones(zoneAccess(value)).slice(0, 200);
      else person[target as 'lastname' | 'firstname' | 'function'] = value.slice(0, 200);
    }
    if (person.lastname === example.lastname && person.firstname === example.firstname) continue;
    if (!filled) {
      result.skipped++;
      continue;
    }
    result.people.push(person);
  }
  return result;
}
// Imposition: as many badges as possible on an A4 sheet (portrait or landscape, without rotating
// the badge), grid centred in the printable area (10 mm printer margins), each badge surrounded by
// a 1 mm white border (i.e. 2 mm between two badges); the badge is scaled down proportionally if
// needed, never enlarged. Without cut lines (border = 0), the badges touch. A badge larger than A4
// is printed at its own size.
export const PRINT_MARGIN = 10;
export const PRINT_BORDER = 1;
export interface Layout {
  pageWidth: number;
  pageHeight: number;
  cols: number;
  rows: number;
  perPage: number;
  left: number;
  top: number;
  // Printed badge size (mm) and scale factor applied to the original format.
  badgeWidth: number;
  badgeHeight: number;
  scale: number;
  // Space between two badges (twice the white border).
  gap: number;
  orientation: 'portrait' | 'landscape' | 'badge size';
}
export function layout(badge: Badge, border = PRINT_BORDER): Layout {
  const gap = 2 * border;
  const fit = (pageWidth: number, pageHeight: number) => {
    const cols = Math.floor((pageWidth + 0.01) / badge.width);
    const rows = Math.floor((pageHeight + 0.01) / badge.height);
    const scale = Math.min(
      1,
      (pageWidth - 2 * PRINT_MARGIN - cols * gap) / (cols * badge.width),
      (pageHeight - 2 * PRINT_MARGIN - rows * gap) / (rows * badge.height),
    );
    return { pageWidth, pageHeight, cols, rows, scale };
  };
  const options = [
    { ...fit(210, 297), orientation: 'portrait' as const },
    { ...fit(297, 210), orientation: 'landscape' as const },
  ];
  const best = options.reduce((a, b) =>
    b.cols * b.rows > a.cols * a.rows || (b.cols * b.rows === a.cols * a.rows && b.scale > a.scale)
      ? b
      : a,
  );
  if (!best.cols || !best.rows || best.scale <= 0)
    return {
      pageWidth: badge.width,
      pageHeight: badge.height,
      cols: 1,
      rows: 1,
      perPage: 1,
      left: 0,
      top: 0,
      badgeWidth: badge.width,
      badgeHeight: badge.height,
      scale: 1,
      gap: 0,
      orientation: 'badge size',
    };
  const badgeWidth = badge.width * best.scale;
  const badgeHeight = badge.height * best.scale;
  return {
    ...best,
    perPage: best.cols * best.rows,
    left: (best.pageWidth - best.cols * badgeWidth - (best.cols - 1) * gap) / 2,
    top: (best.pageHeight - best.rows * badgeHeight - (best.rows - 1) * gap) / 2,
    badgeWidth,
    badgeHeight,
    gap,
  };
}
export interface Sheet {
  side: Side;
  slots: { x: number; y: number; person: Person }[];
}
// Double-sided: each front is followed by its back, columns mirrored so that the back of each
// badge lands behind its front once the sheet is turned over.
export function sheets(badge: Badge, people: Person[], grid: Layout): Sheet[] {
  const result: Sheet[] = [];
  for (let start = 0; start < people.length; start += grid.perPage) {
    const page = people.slice(start, start + grid.perPage);
    for (const side of badge.duplex ? (['front', 'back'] as const) : (['front'] as const))
      result.push({
        side,
        slots: page.map((person, i) => {
          const col = i % grid.cols;
          return {
            x:
              grid.left +
              (side === 'back' ? grid.cols - 1 - col : col) * (grid.badgeWidth + grid.gap),
            y: grid.top + Math.floor(i / grid.cols) * (grid.badgeHeight + grid.gap),
            person,
          };
        }),
      });
  }
  return result;
}
// Similar zones named differently from one template to another: when a template is added, we offer
// to reuse the name already used in the project so that the people file keeps a single column
// (codes) and the same markers (zones).
export type Suggestion =
  | { kind: 'code'; current: string; proposed: string; source: string; detail: string }
  | {
      kind: 'zones';
      current: ZoneOptions['labels'];
      proposed: ZoneOptions['labels'];
      source: string;
      detail: string;
    };
const distance = (a: string, b: string) => {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++)
      row[j] = Math.min(
        previous[j] + 1,
        row[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    previous = row;
  }
  return previous[b.length];
};
// Closeness of two codes (smaller = closer), null if they are unrelated.
function closeness(a: string, b: string, labelsA: string[], labelsB: string[]) {
  const [x, y] = [key(a), key(b)];
  if (!x || !y) return null;
  if (x === y) return 0;
  const d = distance(x, y);
  if (d <= (Math.max(x.length, y.length) >= 6 ? 2 : 1)) return d;
  if (Math.min(x.length, y.length) >= 3 && (x.includes(y) || y.includes(x))) return 3;
  // Same field label ("VIP access") under two different codes.
  if (labelsA.some((l) => labelsB.includes(l))) return 4;
  return null;
}
const codeLabels = (badge: Badge, code: string) =>
  badge.fields
    .filter((f) => f.code === code)
    .map((f) => key(f.label))
    .filter(Boolean);
const labelNames = { numbers: 'numbers (1, 2, 3…)', letters: 'letters (A, B, C…)' };
export function suggestions(added: Badge, others: ProjectTemplate[]): Suggestion[] {
  const result: Suggestion[] = [];
  const own = badgeCodes(added);
  const existing = new Map<string, ProjectTemplate>();
  for (const t of others)
    for (const c of badgeCodes(t.template)) if (!existing.has(c)) existing.set(c, t);
  for (const code of own) {
    if (existing.has(code)) continue;
    let best: { code: string; score: number } | null = null;
    for (const [other, owner] of existing) {
      if (own.includes(other)) continue;
      const score = closeness(
        code,
        other,
        codeLabels(added, code),
        codeLabels(owner.template, other),
      );
      if (score !== null && (!best || score < best.score)) best = { code: other, score };
    }
    if (best)
      result.push({
        kind: 'code',
        current: code,
        proposed: best.code,
        source: existing.get(best.code)!.name,
        detail: labelsOf(added, (_, c) => c === code).join(', '),
      });
  }
  // Zone markers: numbers in one template, letters in another.
  const mode = (badge: Badge) =>
    badge.fields.find((f) => f.kind === 'zones')?.zones?.labels ?? null;
  const current = mode(added);
  const other = others.find((t) => mode(t.template) && mode(t.template) !== current);
  if (current && other && !others.some((t) => mode(t.template) === current))
    result.push({
      kind: 'zones',
      current,
      proposed: mode(other.template)!,
      source: other.name,
      detail: `Zones marked with ${labelNames[current]} instead of ${labelNames[mode(other.template)!]}`,
    });
  return result;
}
// Applies an accepted suggestion to the template copy kept by the project.
export function applySuggestion(badge: Badge, s: Suggestion): Badge {
  return {
    ...badge,
    fields: badge.fields.map((f) =>
      s.kind === 'code'
        ? f.code === s.current
          ? { ...f, code: s.proposed }
          : f
        : f.kind === 'zones'
          ? { ...f, zones: { ...defaultZones(), ...f.zones, labels: s.proposed } }
          : f,
    ),
  };
}
