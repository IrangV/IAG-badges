import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
const paths: Record<string, string> = {
  photo: 'M4 4h16v16H4z M4 16l5-5 4 4 3-3 4 4 M15 8h.01',
  name: 'M3 19L8 5l5 14 M5 14h6 M16 12h5 M16 17h5',
  firstname: 'M3 19L8 5l5 14 M5 14h6 M16 12h5 M16 17h5',
  function: 'M4 5h16 M12 5v14 M8 19h8',
  text: 'M4 6h16 M4 10h16 M4 14h11 M4 18h8',
  zones: 'M12 3l8 4v6c0 4-8 8-8 8s-8-4-8-8V7z M9 12l2 2 4-4',
  qr: 'M3 3h6v6H3z M15 3h6v6h-6z M3 15h6v6H3z M15 15h2v2h4v4h-6z M12 3v3 M3 12h4 M12 10v5',
  access: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M8 12l3 3 5-6',
  badge: 'M5 4h14v17H5z M9 4V2h6v2 M9 9h6 M8 14h8 M8 17h5',
  open: 'M3 7V5h6l2 2h8v3 M3 7v12h16l3-9H6l-3 9',
  new: 'M6 3h8l4 4v14H6z M14 3v4h4 M12 11v6 M9 14h6',
  save: 'M5 3h11l3 3v15H5z M8 3v5h7V3 M8 21v-7h8v7',
  duplicate: 'M9 9h11v11H9z M5 15H4V4h11v1',
  export: 'M12 3v12 M7 10l5 5 5-5 M4 17v3h16v-3',
  import: 'M12 15V3 M7 8l5-5 5 5 M4 17v3h16v-3',
  preview: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  edit: 'M4 20h4L19 9l-4-4L4 16z M13 7l4 4',
};
@Component({
  selector: 'app-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path [attr.d]="path()" /></svg>',
  styles:
    ':host{display:inline-flex;width:19px;height:19px;flex-shrink:0}svg{width:100%;height:100%}',
})
export class IconComponent {
  name = input('badge');
  path = computed(() => paths[this.name()] || paths['text']);
}
