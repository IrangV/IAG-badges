import { ChangeDetectionStrategy, Component, computed, effect, input, signal } from '@angular/core';
import QRCode from 'qrcode';
import { Badge, layoutSticker, layoutZones, StickerLayout, Side, ZoneLayout } from './badge';
import { Person, zoneAccess } from '../generation/generation';
// Final read-only badge: template fields filled with a person's data.
@Component({
  selector: 'app-badge-view',
  templateUrl: './badge-view.component.html',
  styleUrl: './badge-view.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BadgeViewComponent {
  badge = input.required<Badge>();
  side = input<Side>('front');
  person = input<Person>();
  // CSS length of the width ('320px', '105mm'); the height follows the badge proportions.
  width = input('320px');
  // Precomputed QR (bulk printing); otherwise generated from the person's id.
  qr = input<string>();
  private generated = signal('');
  qrSource = computed(() => this.qr() || this.generated());
  fields = computed(() => {
    const person = this.person();
    return this.badge()
      .fields.filter((f) => f.side === this.side())
      .filter(
        (f) =>
          !person ||
          !(f.kind === 'text' || f.kind === 'access') ||
          !f.code ||
          person.codes.includes(f.code),
      )
      .map((f) => {
        if (!person) return f;
        const value =
          f.kind === 'name'
            ? person.lastname
            : f.kind === 'firstname'
              ? person.firstname
              : f.kind === 'function'
                ? person.function
                : f.kind === 'photo'
                  ? person.photo || f.value
                  : f.value;
        return { ...f, value };
      });
  });
  zoneLayouts = computed(() => {
    const badge = this.badge();
    const person = this.person();
    const layouts: Record<string, ZoneLayout> = {};
    for (const field of badge.fields)
      if (field.kind === 'zones')
        layouts[field.id] = layoutZones(
          field,
          badge,
          person ? zoneAccess(person.zones) : undefined,
        );
    return layouts;
  });
  stickerLayouts = computed(() => {
    const badge = this.badge();
    const layouts: Record<string, StickerLayout> = {};
    for (const field of badge.fields)
      if (field.kind === 'access') layouts[field.id] = layoutSticker(field, badge);
    return layouts;
  });
  constructor() {
    effect(() => {
      if (this.qr() || !this.badge().fields.some((f) => f.kind === 'qr')) return;
      const content = this.person()?.id || 'f6a39c012f3a49ffb49f151df5b09177';
      void QRCode.toDataURL(content, { margin: 2, width: 256 }).then((url) =>
        this.generated.set(url),
      );
    });
  }
  trianglePoints(zone: { x: number; y: number; size: number }) {
    const { x, y, size } = zone;
    return `${x + size / 2},${y} ${x + size},${y + size} ${x},${y + size}`;
  }
  isImage(value: string) {
    return value.startsWith('data:image/') || value.startsWith('https://');
  }
}
