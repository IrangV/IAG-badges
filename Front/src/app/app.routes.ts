import { Routes } from '@angular/router';
export const routes: Routes = [
  {
    path: '',
    loadComponent: () => import('./shell/shell.component').then((m) => m.ShellComponent),
    children: [
      {
        path: '',
        title: 'EventFlow — Atelier d’accréditations',
        data: { crumb: 'Accréditations' },
        loadComponent: () => import('./editor/editor.page').then((m) => m.EditorPage),
      },
      {
        path: 'generation',
        title: 'EventFlow — Génération d’accréditation',
        data: { crumb: 'Génération d’accréditation' },
        loadComponent: () => import('./generation/generation.page').then((m) => m.GenerationPage),
      },
      {
        path: 'utilisateurs',
        title: 'EventFlow — Utilisateurs',
        data: { crumb: 'Utilisateurs' },
        loadComponent: () => import('./users/users.page').then((m) => m.UsersPage),
      },
    ],
  },
];
