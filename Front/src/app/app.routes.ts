import { Routes } from '@angular/router';
export const routes: Routes = [
  // Full-screen scanner pages, outside the menu layout: /scan/<key> needs no account.
  {
    path: 'scan',
    title: 'Badge scanning',
    loadComponent: () => import('./scan/scan.page').then((m) => m.ScanPage),
  },
  {
    path: 'scan/:key',
    title: 'Badge scanning',
    loadComponent: () => import('./scan/station.page').then((m) => m.StationPage),
  },
  {
    path: '',
    loadComponent: () => import('./shell/shell.component').then((m) => m.ShellComponent),
    children: [
      {
        path: '',
        title: 'IAG badges',
        data: { crumb: 'Badges' },
        loadComponent: () => import('./editor/editor.page').then((m) => m.EditorPage),
      },
      {
        path: 'templates',
        title: 'My templates',
        data: { crumb: 'My templates' },
        loadComponent: () => import('./models/models.page').then((m) => m.ModelsPage),
      },
      {
        path: 'generation',
        title: 'Badge generation',
        data: { crumb: 'Badge generation' },
        loadComponent: () => import('./generation/generation.page').then((m) => m.GenerationPage),
      },
      {
        path: 'scan-zones',
        title: 'Scan zones',
        data: { crumb: 'Scan zones' },
        loadComponent: () => import('./scan-zones/scan-zones.page').then((m) => m.ScanZonesPage),
      },
      {
        path: 'users',
        title: 'Users',
        data: { crumb: 'Users' },
        loadComponent: () => import('./users/users.page').then((m) => m.UsersPage),
      },
      {
        path: 'groups',
        title: 'My groups',
        data: { crumb: 'My groups' },
        loadComponent: () => import('./groups/groups.page').then((m) => m.GroupsPage),
      },
    ],
  },
];
