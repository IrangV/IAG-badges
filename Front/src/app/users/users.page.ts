import { ChangeDetectionStrategy, Component, effect, inject, signal } from '@angular/core';
import { Session } from '../session';
import { UserAccount } from '../templates/access';
// Role assignment: Authentik accounts arrive without rights ("invite" role).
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
  // Fallback local account or Authentik account "oidc:<sub>".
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
      this.status.set('Unable to load users.');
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
      this.status.set(`Role "${role}" assigned to ${saved.name || saved.username}.`);
    } catch (error) {
      this.status.set((error as Error).message || 'Unable to assign the role.');
      // The menu still shows the rejected choice: reload the saved values.
      this.users.set([]);
      void this.load();
    } finally {
      this.busy.set('');
    }
  }
}
