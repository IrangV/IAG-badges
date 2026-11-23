import { ChangeDetectionStrategy, Component, effect, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Session } from '../session';
import { IconComponent } from '../editor/icon.component';
import { apiError, ServerTemplate } from '../templates/access';
// Modèles du serveur visibles par l’utilisateur : renommer, supprimer, ouvrir dans l’éditeur.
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
  // Modèle en cours de renommage et nom saisi.
  renaming = signal('');
  name = signal('');
  // Suppression en deux temps : le premier clic demande confirmation.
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
      this.status.set('Impossible de charger les modèles depuis le serveur.');
    } finally {
      this.loading.set(false);
    }
  }
  owner(model: ServerTemplate) {
    const meta = model.meta;
    if (!meta?.owner) return 'Modèle partagé (historique)';
    return meta.owner === this.session.username() ? 'Moi' : meta.ownerName;
  }
  canWrite(model: ServerTemplate) {
    return model.meta?.access === 'write';
  }
  canDelete(model: ServerTemplate) {
    return !!model.meta?.manage;
  }
  edit(model: ServerTemplate) {
    // L’éditeur ouvre le modèle passé en paramètre, puis retire le paramètre de l’adresse.
    void this.router.navigate(['/'], { queryParams: { modele: model.id } });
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
      this.status.set('Donnez un nom au modèle.');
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
      this.status.set(`Modèle renommé en « ${saved.name} ».`);
    } catch (error) {
      this.status.set(
        (!(error instanceof TypeError) && (error as Error).message) || 'Renommage impossible.',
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
      this.status.set(`Modèle « ${model.name} » supprimé.`);
    } catch (error) {
      this.status.set(
        (!(error instanceof TypeError) && (error as Error).message) || 'Suppression impossible.',
      );
    } finally {
      this.busy.set('');
    }
  }
}
