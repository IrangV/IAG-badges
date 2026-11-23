import { Routes } from '@angular/router';
export const routes: Routes = [
  {
    path: '',
    loadComponent: () => import('./shell/shell.component').then((m) => m.ShellComponent),
    children: [
      {
        path: '',
        title: 'Atelier d’accréditations',
        data: { crumb: 'Accréditations' },
        loadComponent: () => import('./editor/editor.page').then((m) => m.EditorPage),
      },
      {
        path: 'modeles',
        title: 'Mes modèles',
        data: { crumb: 'Mes modèles' },
        loadComponent: () => import('./models/models.page').then((m) => m.ModelsPage),
      },
      {
        path: 'generation',
        title: 'Génération d’accréditation',
        data: { crumb: 'Génération d’accréditation' },
        loadComponent: () => import('./generation/generation.page').then((m) => m.GenerationPage),
      },
      {
        path: 'utilisateurs',
        title: 'Utilisateurs',
        data: { crumb: 'Utilisateurs' },
        loadComponent: () => import('./users/users.page').then((m) => m.UsersPage),
      },
      {
        path: 'groupes',
        title: 'Mes groupes',
        data: { crumb: 'Mes groupes' },
        loadComponent: () => import('./groups/groups.page').then((m) => m.GroupsPage),
      },
    ],
  },
];
