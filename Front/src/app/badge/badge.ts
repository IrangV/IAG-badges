export type Side = 'front' | 'back';
export type Kind = 'photo' | 'text' | 'name' | 'firstname' | 'function' | 'zones' | 'qr' | 'access';
export type ZoneShape = 'round' | 'square' | 'triangle';
export const zoneShapeNames: Record<ZoneShape, string> = {
  round: 'round',
  square: 'square',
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
  allAccessText: 'ALL ACCESS';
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
  allAccessColor: '#13213d',
  allAccessTextColor: null,
  allAccessSize: null,
  allAccessFont: "'Segoe UI', sans-serif",
  allAccessStyle: 'pill',
  allAccessBorderWidth: 0,
  allAccessBorderColor: '#ffffff',
  allAccessText: 'ALL ACCESS',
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
  return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? '#13213d' : '#ffffff';
};
export type StickerShape = 'round' | 'oval' | 'square' | 'triangle' | 'star' | 'star6';
export type BorderStyle = 'none' | 'solid' | 'dashed' | 'dotted' | 'double';
export interface StickerOptions {
  shape: StickerShape;
  background: string;
  borderStyle: BorderStyle;
  borderColor: string;
  borderWidth: number;
  // Degrees, clockwise, from 0 to 359.
  rotation: number;
}
export interface StickerLayout {
  width: number;
  height: number;
  path: string;
  fill: string;
  stroke: string | null;
  strokeWidth: number;
  dash: string | null;
  double: boolean;
}
export const stickerShapes: { value: StickerShape; label: string }[] = [
  { value: 'round', label: 'Round' },
  { value: 'oval', label: 'Oval' },
  { value: 'square', label: 'Square' },
  { value: 'triangle', label: 'Triangle' },
  { value: 'star', label: '5-point star' },
  { value: 'star6', label: '6-point star' },
];
export const borderStyles: { value: BorderStyle; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'solid', label: 'Solid' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'dotted', label: 'Dotted' },
  { value: 'double', label: 'Double' },
];
export const defaultSticker = (): StickerOptions => ({
  shape: 'round',
  background: '#a3d6f5',
  borderStyle: 'none',
  borderColor: '#13213d',
  borderWidth: 0.5,
  rotation: 0,
});
// Round and square keep equal proportions (in mm); the other shapes fill the frame.
export const squareShape = (shape: StickerShape) => shape === 'round' || shape === 'square';
// SVG outline of a shape inside the frame (x, y, w, h), in mm.
export const stickerPath = (shape: StickerShape, x: number, y: number, w: number, h: number) => {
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
  // Stars: vertices on the unit circle (tip up), then stretched to fill the frame.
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
  // Free text and access sticker: code used by bulk generation to show or hide
  // the field. Unique among the access stickers of a template.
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
  sticker?: StickerOptions;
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
  name: 'Organising team badge',
  format: 'A6',
  width: 105,
  height: 148,
  duplex: false,
  backgrounds: { front: null, back: null },
  fields: [
    {
      id: '1',
      kind: 'text',
      label: 'Event',
      value: 'MY\nEVENT',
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
      label: 'Participant photo',
      value: '',
      x: 34,
      y: 30,
      width: 32,
      height: 23,
      size: 16,
      color: '#1c2a45',
      side: 'front',
    },
    {
      id: '3',
      kind: 'firstname',
      label: 'First name',
      value: 'Camille',
      x: 10,
      y: 57,
      width: 80,
      height: 8,
      size: 20,
      color: '#13213d',
      side: 'front',
    },
    {
      id: '4',
      kind: 'name',
      label: 'Last name',
      value: 'MARTIN',
      x: 10,
      y: 65,
      width: 80,
      height: 8,
      size: 25,
      color: '#13213d',
      side: 'front',
    },
    {
      id: '5',
      kind: 'function',
      label: 'Function',
      value: 'ORGANISING TEAM',
      x: 10,
      y: 75,
      width: 80,
      height: 5,
      size: 10,
      color: '#49596f',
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
      color: '#13213d',
      side: 'front',
    },
  ],
};
function normalizeZones(zones?: ZoneOptions): ZoneOptions {
  const merged = { ...defaultZones(), ...zones };
  // legacy value stored by earlier versions
  return (merged.allAccessText as string) === 'TOUT ACCÈS'
    ? { ...merged, allAccessText: 'ALL ACCESS' }
    : merged;
}
// Access sticker options; drafts, projects and JSON files saved by earlier versions keep them
// under the legacy key below.
const LEGACY_STICKER_KEY = 'pastille';
function withSticker(field: BadgeField): BadgeField {
  const { [LEGACY_STICKER_KEY]: legacy, ...rest } = field as BadgeField & Record<string, unknown>;
  return {
    ...rest,
    sticker: { ...defaultSticker(), ...(legacy as Partial<StickerOptions>), ...field.sticker },
  };
}
export function normalize(badge: Badge): Badge {
  return {
    ...badge,
    fields: badge.fields.map((f) =>
      f.kind === 'zones'
        ? { ...f, zones: normalizeZones(f.zones) }
        : f.kind === 'access'
          ? withSticker(f)
          : // Legacy 'title' kind: becomes a free text.
            (f.kind as string) === 'title'
            ? { ...f, kind: 'text' }
            : f,
    ),
  };
}
export function layoutSticker(field: BadgeField, badge: Badge): StickerLayout {
  const p = { ...defaultSticker(), ...field.sticker };
  const width = (field.width / 100) * badge.width;
  const height = (field.height / 100) * badge.height;
  const border = p.borderStyle === 'none' ? 0 : Math.min(p.borderWidth, width / 4, height / 4);
  // The stroke is centred on the outline: shrink the shape so the border stays inside the frame.
  const path = stickerPath(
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
// Generation: 'all' shows the all-access band, a list keeps only those markers (the other
// slots stay empty so that each zone keeps its place on every badge).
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
      label: 'ALL ACCESS',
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
    label: items.length ? `Zones ${items.map((item) => item.label).join(', ')}` : 'No zone',
    items,
  };
}
