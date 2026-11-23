import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { Session } from '../session';
import { apiError, UserAccount, UserGroup, userLabel } from '../templates/access';
// Groupes d’utilisateurs de l’administrateur connecté, pour partager ses modèles en une fois.
@Component({
  selector: 'app-groups-page',
  templateUrl: './groups.page.html',
  styleUrl: './groups.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GroupsPage {
  session = inject(Session);
  groups = signal<UserGroup[]>([]);
  users = signal<UserAccount[]>([]);
  // Groupe en cours d’édition ('' : création) ; null : aucun formulaire ouvert.
  editing = signal<string | null>(null);
  name = signal('');
  members = signal<string[]>([]);
  candidate = signal('');
  busy = signal(false);
  status = signal('');
  error = signal('');
  userLabel = userLabel;
  candidates = computed(() => {
    const chosen = new Set(this.members());
    return this.users().filter((u) => !chosen.has(u.username));
  });
  constructor() {
    effect(() => {
      if (this.session.admin()) void this.load();
      else this.groups.set([]);
    });
  }
  label(username: string) {
    const user = this.users().find((u) => u.username === username);
    return user ? userLabel(user) : username;
  }
  async load() {
    try {
      const [groups, users] = await Promise.all([
        this.session.api('/api/groups'),
        this.session.api('/api/participants'),
      ]);
      if (!groups.ok || !users.ok) throw Error();
      this.groups.set(await groups.json());
      this.users.set(await users.json());
    } catch {
      this.status.set('Impossible de charger les groupes.');
    }
  }
  create() {
    this.edit(null);
  }
  edit(group: UserGroup | null) {
    this.editing.set(group?.id ?? '');
    this.name.set(group?.name ?? '');
    this.members.set(group?.members.map((m) => m.username) ?? []);
    this.candidate.set('');
    this.error.set('');
  }
  cancel() {
    this.editing.set(null);
  }
  addMember() {
    const username = this.candidate();
    if (!username || this.members().includes(username)) return;
    this.members.update((members) => [...members, username]);
    this.candidate.set('');
  }
  removeMember(username: string) {
    this.members.update((members) => members.filter((m) => m !== username));
  }
  async submit() {
    const name = this.name().trim();
    if (!name) {
      this.error.set('Donnez un nom au groupe.');
      return;
    }
    const id = this.editing();
    this.busy.set(true);
    this.error.set('');
    try {
      const response = await this.session.api(id ? `/api/groups/${id}` : '/api/groups', {
        method: id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, members: this.members() }),
      });
      if (!response.ok)
        throw Error(await apiError(response, 'Enregistrement du groupe impossible.'));
      const saved: UserGroup = await response.json();
      this.groups.update((groups) =>
        (id ? groups.map((g) => (g.id === id ? saved : g)) : [...groups, saved]).sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
      );
      this.editing.set(null);
      this.status.set(`Groupe « ${saved.name} » enregistré.`);
    } catch (error) {
      this.error.set(
        (!(error instanceof TypeError) && (error as Error).message) ||
          'Enregistrement du groupe impossible.',
      );
    } finally {
      this.busy.set(false);
    }
  }
  // Suppression en deux temps : le premier clic demande confirmation.
  confirming = signal('');
  async remove(group: UserGroup) {
    if (this.confirming() !== group.id) {
      this.confirming.set(group.id);
      return;
    }
    this.confirming.set('');
    this.busy.set(true);
    try {
      const response = await this.session.api(`/api/groups/${group.id}`, { method: 'DELETE' });
      if (!response.ok) throw Error(await apiError(response, ''));
      this.groups.update((groups) => groups.filter((g) => g.id !== group.id));
      if (this.editing() === group.id) this.editing.set(null);
      this.status.set(`Groupe « ${group.name} » supprimé. Ses partages de modèles sont retirés.`);
    } catch (error) {
      this.status.set((error as Error).message || 'Suppression du groupe impossible.');
    } finally {
      this.busy.set(false);
    }
  }
}
