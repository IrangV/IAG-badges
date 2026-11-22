import { ChangeDetectionStrategy, Component, effect, inject, signal } from '@angular/core';
import { Session } from '../session';
export interface UserAccount {
  username: string;
  name: string;
  email: string;
  role: string;
}
// Attribution des rôles : les comptes Authentik arrivent sans droit (rôle « invite »).
@Component({
  selector: 'app-users-page',
  templateUrl: './users.page.html',
  styleUrl: './users.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UsersPage {
  session = inject(Session);
  users = signal<UserAccount[]>([]);
  roles = signal<string[]>([]);
  busy = signal('');
  status = signal('');
  constructor() {
    effect(() => {
      if (this.session.allows('participants', 'read')) void this.load();
      else this.users.set([]);
    });
  }
  // Compte local de secours ou compte Authentik « oidc:<sub> ».
  local(user: UserAccount) {
    return !user.username.startsWith('oidc:');
  }
  async load() {
    try {
      const [users, roles] = await Promise.all([
        this.session.api('/api/participants'),
        this.session.api('/api/roles'),
      ]);
      if (!users.ok || !roles.ok) throw Error();
      this.users.set(await users.json());
      this.roles.set(((await roles.json()) as { name: string }[]).map((role) => role.name));
    } catch {
      this.status.set('Impossible de charger les utilisateurs.');
    }
  }
  async assign(user: UserAccount, role: string) {
    this.busy.set(user.username);
    try {
      const response = await this.session.api(
        `/api/participants/${encodeURIComponent(user.username)}/role`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role }),
        },
      );
      if (!response.ok) throw Error((await response.json()).detail);
      const saved: UserAccount = await response.json();
      this.users.update((users) => users.map((u) => (u.username === saved.username ? saved : u)));
      this.status.set(`Rôle « ${role} » attribué à ${saved.name || saved.username}.`);
    } catch (error) {
      this.status.set((error as Error).message || 'Attribution du rôle impossible.');
      // Le menu affiche encore le choix refusé : on recharge les valeurs enregistrées.
      this.users.set([]);
      void this.load();
    } finally {
      this.busy.set('');
    }
  }
}
