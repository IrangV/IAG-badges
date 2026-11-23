import { Badge, defaultZones, normalize, Side, ZoneAccess, zoneLabel } from '../badge/badge';
import { md5 } from './md5';
// Une personne à accréditer. Les interfaces reflètent Person et ProjectBody de main.py.
export interface Person {
  // Contenu du QR code de l’accréditation : MD5 d’un code aléatoire de 10 caractères (personId).
  id: string;
  lastname: string;
  firstname: string;
  function: string;
  // Repères séparés par des virgules (« 1, 3 ») ou « TOUT » pour tout accès.
  zones: string;
  // Codes des textes libres et pastilles d’accès à afficher.
  codes: string[];
  // Vide (image du modèle), image importée (data URL) ou adresse https.
  photo: string;
}
export interface Project {
  id: string;
  name: string;
  event: string;
  // Dates du projet sans fuseau horaire (« 2026-06-12 ») : jamais converties en Date.
  startDate: string;
  endDate: string;
  templateId: string | null;
  template: Badge | null;
  people: Person[];
}
export const formatDate = (day: string) => day.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1');
export function formatPeriod(start: string, end: string) {
  if (!start || !end) return '';
  return start === end ? formatDate(start) : `du ${formatDate(start)} au ${formatDate(end)}`;
}
export const newId = () => crypto.randomUUID().replaceAll('-', '');
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
// Identifiant unique du QR code, jamais lu dans le fichier d’import.
export function personId() {
  const code = Array.from(crypto.getRandomValues(new Uint8Array(10)), (n) => alphabet[n % 62]);
  return md5(code.join(''));
}
export const emptyPerson = (): Person => ({
  id: personId(),
  lastname: '',
  firstname: '',
  function: '',
  zones: '',
  codes: [],
  photo: '',
});
// Modèle importé (JSON exporté par l’éditeur) ou reçu du serveur : forme minimale vérifiée ici,
// le serveur valide le reste à l’enregistrement du projet.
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
  // « meta » : autorisations renvoyées par l’API, hors du document (refusées à l’enregistrement).
  const { id: _, meta: __, ...rest } = badge;
  return normalize({
    ...rest,
    name: rest.name || 'Modèle sans nom',
    format: rest.format || 'custom',
  });
}
// « TOUT », « TOUT ACCÈS », « tout-acces », « ALL »… comparés sans casse, accents ni espaces.
const allAccess = ['tout', 'toutacces', 'all', 'allaccess'];
export function zoneAccess(zones: string): ZoneAccess {
  const value = zones.trim();
  if (value === '*' || allAccess.includes(key(value))) return 'all';
  return value
    .toUpperCase()
    .split(/[\s,;/|+]+/)
    .filter(Boolean);
}
export const formatZones = (access: ZoneAccess) => (access === 'all' ? 'TOUT' : access.join(', '));
// Repères de toutes les zones du modèle, dans l’ordre, avec la couleur de leur pastille.
export function zoneLabels(badge: Badge) {
  const labels = new Map<string, string>();
  for (const field of badge.fields) {
    if (field.kind !== 'zones') continue;
    const z = { ...defaultZones(), ...field.zones };
    for (let i = 0; i < z.count; i++) {
      const label = zoneLabel(i, z.labels);
      if (!labels.has(label)) labels.set(label, z.colors[i] || '#68756e');
    }
  }
  return [...labels].map(([label, color]) => ({ label, color }));
}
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
  // Champs du modèle alimentés par la colonne.
  fields: string[];
}
const labelsOf = (badge: Badge, test: (kind: string, code?: string) => boolean) =>
  badge.fields.filter((f) => test(f.kind, f.code)).map((f) => f.label);
// Colonnes du fichier d’import, déduites des champs du modèle.
export function columns(badge: Badge): Column[] {
  const has = (kind: string) => badge.fields.some((f) => f.kind === kind);
  const result: Column[] = [
    {
      key: 'lastname',
      header: 'Nom',
      required: true,
      description: 'Nom de famille.',
      example: 'MARTIN',
      fields: labelsOf(badge, (kind) => kind === 'name'),
    },
    {
      key: 'firstname',
      header: 'Prénom',
      required: true,
      description: 'Prénom.',
      example: 'Camille',
      fields: labelsOf(badge, (kind) => kind === 'firstname'),
    },
    {
      key: 'function',
      header: 'Fonction',
      required: false,
      description: 'Fonction ou rôle sur l’événement.',
      example: 'Bénévole',
      fields: labelsOf(badge, (kind) => kind === 'function'),
    },
  ];
  if (has('zones')) {
    const labels = zoneLabels(badge).map((z) => z.label);
    result.push({
      key: 'zones',
      header: 'Zones',
      required: false,
      description: `Zones autorisées séparées par des virgules (${labels.join(', ')}) ou TOUT ACCÈS (ou simplement TOUT) pour toutes les zones.`,
      example: labels.slice(0, 2).join(', '),
      fields: labelsOf(badge, (kind) => kind === 'zones'),
    });
  }
  for (const code of badgeCodes(badge))
    result.push({
      key: 'code:' + code,
      header: 'Code ' + code,
      required: false,
      description: `Case remplie (« oui », « x »…) pour afficher les champs associés au code ${code}, vide ou « non » pour les masquer.`,
      example: 'oui',
      fields: labelsOf(badge, (_, c) => c === code),
    });
  // Ni photo ni QR code : l’image du modèle tient lieu de photo et chaque QR code reçoit un
  // identifiant unique généré.
  return result;
}
// Ligne de test du fichier modèle : toutes les zones et tous les codes actifs, pour montrer comment
// remplir. Elle est ignorée à l’import si l’utilisateur la laisse.
const example = { lastname: 'EXEMPLE', firstname: 'Ligne à supprimer' };
export function exampleRow(badge: Badge, cols: Column[]) {
  const values: Record<string, string> = {
    ...example,
    function: 'Bénévole',
    zones: zoneLabels(badge)
      .map((z) => z.label)
      .join(', '),
  };
  return cols.map((c) => (c.key.startsWith('code:') ? 'oui' : (values[c.key] ?? '')));
}
// En-tête comparé sans casse, accents, espaces ni ponctuation.
const key = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
const aliases: Record<string, string> = {
  nom: 'lastname',
  nomdefamille: 'lastname',
  prenom: 'firstname',
  fonction: 'function',
  role: 'function',
  zone: 'zones',
  zones: 'zones',
};
// Case de code remplie mais négative : les champs du code restent masqués.
const no = /^(no|non|false|faux|n|0)$/i;
export interface ImportResult {
  people: Person[];
  skipped: number;
  ignored: string[];
}
export function importRows(rows: Record<string, unknown>[], badge: Badge): ImportResult | string {
  const codes = badgeCodes(badge);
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
    return 'Colonnes « Nom » et « Prénom » introuvables. Partez du fichier modèle téléchargé.';
  const result: ImportResult = {
    people: [],
    skipped: 0,
    ignored: headers.filter((h) => !mapping.has(h) && h.trim() && !h.startsWith('__EMPTY')),
  };
  for (const row of rows) {
    const person = emptyPerson();
    let filled = false;
    for (const [header, target] of mapping) {
      const value = String(row[header] ?? '').trim();
      if (!value) continue;
      filled = true;
      if (target.startsWith('code:')) {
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
// Imposition : autant d’accréditations que possible sur une feuille A4 (portrait ou paysage,
// sans rotation du badge), grille centrée dans la zone imprimable (marges imprimante de 10 mm),
// chaque accréditation entourée d’un trait blanc de 1 mm (soit 2 mm entre deux accréditations) ;
// le badge est réduit proportionnellement si besoin, jamais agrandi. Sans traits de coupe
// (border = 0), les accréditations se touchent. Un badge plus grand que l’A4 est imprimé à sa taille.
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
  // Taille imprimée du badge (mm) et facteur de réduction appliqué au format d’origine.
  badgeWidth: number;
  badgeHeight: number;
  scale: number;
  // Espace entre deux accréditations (deux fois le trait blanc).
  gap: number;
  orientation: 'portrait' | 'paysage' | 'format du badge';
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
    { ...fit(297, 210), orientation: 'paysage' as const },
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
      orientation: 'format du badge',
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
// Recto-verso : chaque recto est suivi de son verso, colonnes inversées pour que le dos de chaque
// accréditation tombe derrière sa face une fois la feuille retournée.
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
