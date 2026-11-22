export type Side = 'front' | 'back';
export type Kind = 'photo' | 'text' | 'name' | 'firstname' | 'function' | 'zones' | 'qr' | 'access';
export type ZoneShape = 'round' | 'square' | 'triangle';
export const zoneShapeNames: Record<ZoneShape, string> = {
  round: 'ronde',
  square: 'carrée',
  triangle: 'triangle',
};
export interface ZoneOptions {
  count: number;
  shape: ZoneShape;
  shapes: (ZoneShape | null)[];
  labels: 'numbers' | 'letters';
  rows: number;
  margin: number;
  padding: number;
  colors: string[];
  allAccess: boolean;
  allAccessColor: string;
  allAccessTextColor: string | null;
  allAccessSize: number | null;
  allAccessFont: string;
  allAccessStyle: 'pill' | 'rounded' | 'square';
  allAccessBorderWidth: number;
  allAccessBorderColor: string;
  allAccessText: 'TOUT ACCÈS' | 'ALL ACCESS';
  allAccessScaleX: number;
  allAccessScaleY: number;
}
export interface ZoneLayout {
  width: number;
  height: number;
  label: string;
  items: {
    x: number;
    y: number;
    size: number;
    fontSize: number;
    label: string;
    color: string;
    text: string;
    shape: ZoneShape;
  }[];
  band?: {
    x: number;
    y: number;
    width: number;
    height: number;
    fontSize: number;
    color: string;
    text: string;
    font: string;
    label: string;
    radius: number;
    border: number;
    borderColor: string;
  };
}
export const zonePalette = [
  '#c8102e',
  '#0057b8',
  '#00843d',
  '#f2a900',
  '#6d2077',
  '#00a3ad',
  '#e35205',
];
export const defaultZones = (): ZoneOptions => ({
  count: 4,
  shape: 'round',
  shapes: [],
  labels: 'numbers',
  rows: 1,
  margin: 1.5,
  padding: 1,
  colors: zonePalette.slice(0, 4),
  allAccess: false,
  allAccessColor: '#19372e',
  allAccessTextColor: null,
  allAccessSize: null,
  allAccessFont: "'Segoe UI', sans-serif",
  allAccessStyle: 'pill',
  allAccessBorderWidth: 0,
  allAccessBorderColor: '#ffffff',
  allAccessText: 'TOUT ACCÈS',
  allAccessScaleX: 100,
  allAccessScaleY: 100,
});
export const zoneFonts = [
  { label: 'Segoe UI', value: "'Segoe UI', sans-serif" },
  { label: 'Arial', value: 'Arial, sans-serif' },
  { label: 'Impact', value: 'Impact, sans-serif' },
  { label: 'Georgia', value: 'Georgia, serif' },
  { label: 'Courier New', value: "'Courier New', monospace" },
];
export const zoneLabel = (index: number, labels: ZoneOptions['labels']) => {
  if (labels === 'numbers') return String(index + 1);
  let label = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    label = String.fromCharCode(65 + ((n - 1) % 26)) + label;
  return label;
};
export const contrast = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? '#19372e' : '#ffffff';
};
export type PastilleShape = 'round' | 'oval' | 'square' | 'triangle' | 'star' | 'star6';
export type BorderStyle = 'none' | 'solid' | 'dashed' | 'dotted' | 'double';
export interface PastilleOptions {
  shape: PastilleShape;
  background: string;
  borderStyle: BorderStyle;
  borderColor: string;
  borderWidth: number;
  // Degrés, sens horaire, de 0 à 359.
  rotation: number;
}
export interface PastilleLayout {
  width: number;
  height: number;
  path: string;
  fill: string;
  stroke: string | null;
  strokeWidth: number;
  dash: string | null;
  double: boolean;
}
export const pastilleShapes: { value: PastilleShape; label: string }[] = [
  { value: 'round', label: 'Rond' },
  { value: 'oval', label: 'Ovale' },
  { value: 'square', label: 'Carré' },
  { value: 'triangle', label: 'Triangle' },
  { value: 'star', label: 'Étoile 5' },
  { value: 'star6', label: 'Étoile 6' },
];
export const borderStyles: { value: BorderStyle; label: string }[] = [
  { value: 'none', label: 'Aucune' },
  { value: 'solid', label: 'Pleine' },
  { value: 'dashed', label: 'Tirets' },
  { value: 'dotted', label: 'Pointillés' },
  { value: 'double', label: 'Double' },
];
export const defaultPastille = (): PastilleOptions => ({
  shape: 'round',
  background: '#d7ebad',
  borderStyle: 'none',
  borderColor: '#19372e',
  borderWidth: 0.5,
  rotation: 0,
});
// Rond et carré gardent des proportions égales (en mm) ; les autres formes remplissent le cadre.
export const squareShape = (shape: PastilleShape) => shape === 'round' || shape === 'square';
// Contour SVG d’une forme dans le cadre (x, y, w, h), en mm.
export const pastillePath = (shape: PastilleShape, x: number, y: number, w: number, h: number) => {
  if (squareShape(shape)) {
    const side = Math.min(w, h);
    x += (w - side) / 2;
    y += (h - side) / 2;
    w = h = side;
  }
  const f = (n: number) => +n.toFixed(3);
  if (shape === 'round' || shape === 'oval') {
    const [rx, ry, cy] = [w / 2, h / 2, y + h / 2];
    return `M${f(x)},${f(cy)}a${f(rx)},${f(ry)} 0 1,0 ${f(w)},0a${f(rx)},${f(ry)} 0 1,0 ${f(-w)},0Z`;
  }
  if (shape === 'square') return `M${f(x)},${f(y)}h${f(w)}v${f(h)}h${f(-w)}Z`;
  if (shape === 'triangle') return `M${f(x + w / 2)},${f(y)}L${f(x + w)},${f(y + h)}H${f(x)}Z`;
  // Étoiles : sommets sur le cercle unité (pointe en haut), puis étirés pour remplir le cadre.
  const branches = shape === 'star6' ? 6 : 5;
  const inner = shape === 'star6' ? 1 / Math.sqrt(3) : 0.382;
  const unit = Array.from({ length: branches * 2 }, (_, i) => {
    const angle = -Math.PI / 2 + (i * Math.PI) / branches;
    const radius = i % 2 ? inner : 1;
    return [radius * Math.cos(angle), radius * Math.sin(angle)];
  });
  const [minX, maxX] = [Math.min(...unit.map((p) => p[0])), Math.max(...unit.map((p) => p[0]))];
  const [minY, maxY] = [Math.min(...unit.map((p) => p[1])), Math.max(...unit.map((p) => p[1]))];
  const points = unit.map(([ux, uy]) => [
    x + ((ux - minX) * w) / (maxX - minX),
    y + ((uy - minY) * h) / (maxY - minY),
  ]);
  return 'M' + points.map(([px, py]) => `${f(px)},${f(py)}`).join('L') + 'Z';
};
export interface BadgeField {
  id: string;
  kind: Kind;
  label: string;
  // Texte libre et pastille d’accès : code utilisé par la génération en masse pour afficher ou masquer
  // le champ. Unique parmi les pastilles d’accès d’un modèle.
  code?: string;
  value: string;
  x: number;
  y: number;
  width: number;
  height: number;
  size: number;
  color: string;
  side: Side;
  zones?: ZoneOptions;
  pastille?: PastilleOptions;
}
export interface Badge {
  name: string;
  format: string;
  width: number;
  height: number;
  duplex: boolean;
  backgrounds: Record<Side, string | null>;
  fields: BadgeField[];
}
export const initial: Badge = {
  name: 'Accréditation équipe organisatrice',
  format: 'A6',
  width: 105,
  height: 148,
  duplex: false,
  backgrounds: { front: null, back: null },
  fields: [
    {
      id: '1',
      kind: 'text',
      label: 'Événement',
      value: 'VOLLEY\nEXPERIENCE',
      x: 9,
      y: 8,
      width: 82,
      height: 19,
      size: 27,
      color: '#ffffff',
      side: 'front',
    },
    {
      id: '2',
      kind: 'photo',
      label: 'Photo du participant',
      value: '',
      x: 34,
      y: 30,
      width: 32,
      height: 23,
      size: 16,
      color: '#233e35',
      side: 'front',
    },
    {
      id: '3',
      kind: 'firstname',
      label: 'Prénom',
      value: 'Camille',
      x: 10,
      y: 57,
      width: 80,
      height: 8,
      size: 20,
      color: '#19372e',
      side: 'front',
    },
    {
      id: '4',
      kind: 'name',
      label: 'Nom',
      value: 'MARTIN',
      x: 10,
      y: 65,
      width: 80,
      height: 8,
      size: 25,
      color: '#19372e',
      side: 'front',
    },
    {
      id: '5',
      kind: 'function',
      label: 'Fonction',
      value: 'ÉQUIPE ORGANISATRICE',
      x: 10,
      y: 75,
      width: 80,
      height: 5,
      size: 10,
      color: '#52665d',
      side: 'front',
    },
    {
      id: '6',
      kind: 'qr',
      label: 'QR code',
      value: '',
      x: 39,
      y: 82,
      width: 22,
      height: 15.6,
      size: 12,
      color: '#19372e',
      side: 'front',
    },
  ],
};
export function normalize(badge: Badge): Badge {
  return {
    ...badge,
    fields: badge.fields.map((f) =>
      f.kind === 'zones'
        ? { ...f, zones: { ...defaultZones(), ...f.zones } }
        : f.kind === 'access'
          ? { ...f, pastille: { ...defaultPastille(), ...f.pastille } }
          : // Ancien type « Titre » : devient un texte libre.
            (f.kind as string) === 'title'
            ? { ...f, kind: 'text' }
            : f,
    ),
  };
}
export function layoutPastille(field: BadgeField, badge: Badge): PastilleLayout {
  const p = { ...defaultPastille(), ...field.pastille };
  const width = (field.width / 100) * badge.width;
  const height = (field.height / 100) * badge.height;
  const border = p.borderStyle === 'none' ? 0 : Math.min(p.borderWidth, width / 4, height / 4);
  // Le trait est centré sur le contour : on réduit la forme pour que la bordure reste dans le cadre.
  const path = pastillePath(
    p.shape,
    border / 2,
    border / 2,
    Math.max(0.1, width - border),
    Math.max(0.1, height - border),
  );
  return {
    width,
    height,
    path,
    fill: p.background,
    stroke: border ? p.borderColor : null,
    strokeWidth: border,
    dash:
      p.borderStyle === 'dashed'
        ? `${border * 3} ${border * 2}`
        : p.borderStyle === 'dotted'
          ? `0 ${border * 2}`
          : null,
    double: p.borderStyle === 'double',
  };
}
// Génération : « all » affiche le bandeau tout accès, une liste ne garde que ces repères (les autres
// emplacements restent vides pour que chaque zone garde sa place sur toutes les accréditations).
export type ZoneAccess = 'all' | string[];
export function layoutZones(field: BadgeField, badge: Badge, access?: ZoneAccess): ZoneLayout {
  const z = {
    ...defaultZones(),
    ...field.zones,
    ...(access ? { allAccess: access === 'all' } : {}),
  };
  const width = (field.width / 100) * badge.width;
  const height = (field.height / 100) * badge.height;
  const count = Math.max(1, z.count);
  const cols = Math.ceil(count / Math.min(Math.max(1, z.rows), count));
  const rows = Math.ceil(count / cols);
  const padding = Math.min(z.padding, width / 2, height / 2);
  const gap = z.margin;
  const innerWidth = width - 2 * padding;
  const innerHeight = height - 2 * padding;
  const size = Math.max(
    0.5,
    Math.min((innerWidth - (cols - 1) * gap) / cols, (innerHeight - (rows - 1) * gap) / rows),
  );
  const top = padding + (innerHeight - rows * size - (rows - 1) * gap) / 2;
  const left = padding + (innerWidth - cols * size - (cols - 1) * gap) / 2;
  const labels = Array.from({ length: count }, (_, i) => zoneLabel(i, z.labels));
  if (z.allAccess) {
    const scale = (value: number) => Math.max(10, Math.min(100, value)) / 100;
    const bandWidth = Math.max(innerWidth * scale(z.allAccessScaleX), 0.5);
    const bandHeight = Math.max(innerHeight * scale(z.allAccessScaleY), 0.5);
    const border = Math.min(z.allAccessBorderWidth, bandWidth / 2, bandHeight / 2);
    const band = {
      x: padding + (innerWidth - bandWidth) / 2 + border / 2,
      y: padding + (innerHeight - bandHeight) / 2 + border / 2,
      width: bandWidth - border,
      height: bandHeight - border,
      fontSize: z.allAccessSize
        ? (badge.width * z.allAccessSize) / 296
        : Math.min(bandHeight * 0.45, bandWidth / 7),
      color: z.allAccessColor,
      text: z.allAccessTextColor || contrast(z.allAccessColor),
      font: z.allAccessFont,
      label: z.allAccessText === 'ALL ACCESS' ? 'ALL ACCESS' : 'TOUT ACCÈS',
      radius:
        z.allAccessStyle === 'pill'
          ? (bandHeight - border) / 2
          : z.allAccessStyle === 'rounded'
            ? Math.min(bandWidth, bandHeight) * 0.15
            : 0,
      border,
      borderColor: z.allAccessBorderColor,
    };
    return { width, height, label: band.label, items: [], band };
  }
  const items = labels.flatMap((label, i) => {
    if (Array.isArray(access) && !access.includes(label)) return [];
    const row = Math.floor(i / cols);
    const inRow = row === rows - 1 ? count - row * cols : cols;
    const color = z.colors[i] || zonePalette[i % zonePalette.length];
    const shape = z.shapes[i] || z.shape;
    return [
      {
        x: left + ((cols - inRow) * (size + gap)) / 2 + (i % cols) * (size + gap),
        y: top + row * (size + gap),
        size,
        fontSize: size * (label.length > 1 ? 0.4 : 0.55) * (shape === 'triangle' ? 0.75 : 1),
        label,
        color,
        text: contrast(color),
        shape,
      },
    ];
  });
  return {
    width,
    height,
    label: items.length ? `Zones ${items.map((item) => item.label).join(', ')}` : 'Aucune zone',
    items,
  };
}
