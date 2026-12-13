import { ChangeDetectionStrategy, Component, effect, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Session } from '../session';
import { IconComponent } from '../editor/icon.component';
import { apiError, ServerTemplate } from '../templates/access';
// Server templates visible to the user: rename, delete, open in the editor.
@Component({
  selector: 'app-models-page',
  imports: [IconComponent],
  templateUrl: './models.page.html',
  styleUrl: './models.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ModelsPage {
  session = inject(Session);
  private router = inject(Router);
  models = signal<ServerTemplate[]>([]);
  loading = signal(false);
  // Template being renamed and the name typed.
  renaming = signal('');
  name = signal('');
  // Two-step deletion: the first click asks for confirmation.
  confirming = signal('');
  busy = signal('');
  status = signal('');
  constructor() {
    effect(() => {
      if (this.session.allows('templates', 'read')) void this.load();
      else this.models.set([]);
    });
  }
  async load() {
    this.loading.set(true);
    try {
      const response = await this.session.api('/api/templates');
      if (!response.ok) throw Error();
      const models: ServerTemplate[] = await response.json();
      this.models.set(
        models
          .filter((m) => m.fields && m.backgrounds && m.format && m.width && m.height)
          .sort((a, b) => (a.name || '').localeCompare(b.name || '')),
      );
    } catch {
      this.status.set('Unable to load templates from the server.');
    } finally {
      this.loading.set(false);
    }
  }
  owner(model: ServerTemplate) {
    const meta = model.meta;
    if (!meta?.owner) return 'Shared template (legacy)';
    return meta.owner === this.session.username() ? 'Me' : meta.ownerName;
  }
  canWrite(model: ServerTemplate) {
    return model.meta?.access === 'write';
  }
  canDelete(model: ServerTemplate) {
    return !!model.meta?.manage;
  }
  edit(model: ServerTemplate) {
    // The editor opens the template passed as a parameter, then removes it from the URL.
    void this.router.navigate(['/'], { queryParams: { template: model.id } });
  }
  startRename(model: ServerTemplate) {
    this.renaming.set(model.id);
    this.name.set(model.name);
    this.confirming.set('');
  }
  cancelRename() {
    this.renaming.set('');
  }
  async rename(model: ServerTemplate) {
    const name = this.name().trim();
    if (!name) {
      this.status.set('Give the template a name.');
      return;
    }
    if (name === model.name) {
      this.renaming.set('');
      return;
    }
    this.busy.set(model.id);
    try {
      const response = await this.session.api('/api/templates/' + model.id, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      if (!response.ok) throw Error(await apiError(response, ''));
      const saved: ServerTemplate = await response.json();
      this.models.update((models) => models.map((m) => (m.id === saved.id ? saved : m)));
      this.renaming.set('');
      this.status.set(`Template renamed to "${saved.name}".`);
    } catch (error) {
      this.status.set(
        (!(error instanceof TypeError) && (error as Error).message) || 'Unable to rename.',
      );
    } finally {
      this.busy.set('');
    }
  }
  async remove(model: ServerTemplate) {
    if (this.confirming() !== model.id) {
      this.confirming.set(model.id);
      return;
    }
    this.confirming.set('');
    this.busy.set(model.id);
    try {
      const response = await this.session.api('/api/templates/' + model.id, { method: 'DELETE' });
      if (!response.ok) throw Error(await apiError(response, ''));
      this.models.update((models) => models.filter((m) => m.id !== model.id));
      this.status.set(`Template "${model.name}" deleted.`);
    } catch (error) {
      this.status.set(
        (!(error instanceof TypeError) && (error as Error).message) || 'Unable to delete.',
      );
    } finally {
      this.busy.set('');
    }
  }
}
