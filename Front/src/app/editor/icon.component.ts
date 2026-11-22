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
