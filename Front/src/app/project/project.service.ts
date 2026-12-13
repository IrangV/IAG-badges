import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { Session } from '../session';
import { newId, Project, upgradeProject } from '../generation/generation';
import { projectStore, StoredProject } from '../generation/project-store';
export interface ServerProject {
  id: string;
  name: string;
  event: string;
  startDate: string;
  endDate: string;
  count: number;
  templateCount?: number;
}
export interface ProjectDetails {
  name: string;
  event: string;
  startDate: string;
  endDate: string;
}
const LAST_PROJECT = 'eventflow-project-id';
// Current project, shared by every page: chosen or created from the left menu. It holds its
// templates, its people (the generation file) and that file itself; every change is saved on this
// device and can be pushed to the server.
@Injectable({ providedIn: 'root' })
export class ProjectService {
  private session = inject(Session);
  project = signal<Project | null>(null);
  id = computed(() => this.project()?.id ?? null);
  localProjects = signal<StoredProject[]>([]);
  serverProjects = signal<ServerProject[]>([]);
  status = signal('');
  busy = signal(false);
  constructor() {
    void this.restore();
    // Autosave on this device.
    effect((onCleanup) => {
      const project = this.project();
      if (!project) return;
      const timer = setTimeout(
        () =>
          projectStore
            .put(project)
            .then(() => this.refreshLocal())
            .catch(() => this.status.set('Could not save on this device. Is storage full?')),
        400,
      );
      onCleanup(() => clearTimeout(timer));
    });
    effect(() => {
      if (this.session.username() && this.session.allows('projects', 'read'))
        untracked(() => void this.loadServerProjects());
      else this.serverProjects.set([]);
    });
  }
  private async restore() {
    await this.refreshLocal();
    const last = localStorage.getItem(LAST_PROJECT);
    if (last && !this.project()) await this.openLocal(last);
  }
  async refreshLocal() {
    try {
      const projects = await projectStore.list();
      this.localProjects.set(projects.sort((a, b) => b.updatedAt - a.updatedAt));
    } catch {
      this.status.set('Device storage unavailable: projects will not be kept.');
    }
  }
  async loadServerProjects() {
    const response = await this.session.api('/api/projects').catch(() => null);
    if (response?.ok) this.serverProjects.set(await response.json());
  }
  private open(data: Project) {
    const project = upgradeProject(data);
    this.project.set(project);
    localStorage.setItem(LAST_PROJECT, project.id);
  }
  async openLocal(id: string) {
    try {
      const project = await projectStore.get(id);
      if (project) this.open(project);
      else localStorage.removeItem(LAST_PROJECT);
    } catch {
      this.status.set('Could not read the project on this device.');
    }
  }
  async openServer(id: string) {
    try {
      const response = await this.session.api('/api/projects/' + id);
      if (!response.ok) throw Error();
      this.open(await response.json());
      this.status.set('Project loaded from the server.');
    } catch {
      this.status.set('Could not load the project from the server.');
    }
  }
  // Checks a name and dates; returns an error message or ''.
  check(details: ProjectDetails) {
    if (!details.name.trim()) return 'Give the project a name.';
    if (!details.startDate || !details.endDate) return 'Enter the start and end dates.';
    // YYYY-MM-DD dates: alphabetical order is chronological order.
    if (details.endDate < details.startDate)
      return 'The end date must be on or after the start date.';
    return '';
  }
  create(details: ProjectDetails) {
    this.open({
      id: newId(),
      name: details.name.trim().slice(0, 150),
      event: details.event.trim().slice(0, 150),
      startDate: details.startDate,
      endDate: details.endDate,
      templates: [],
      people: [],
      peopleFile: null,
    });
    this.status.set('Project created. Every change is saved on this device.');
  }
  edit(details: ProjectDetails) {
    this.update({
      name: details.name.trim().slice(0, 150),
      event: details.event.trim().slice(0, 150),
      startDate: details.startDate,
      endDate: details.endDate,
    });
  }
  close() {
    this.project.set(null);
    localStorage.removeItem(LAST_PROJECT);
    this.status.set('');
  }
  update(patch: Partial<Project>) {
    this.project.update((p) => (p ? { ...p, ...patch } : p));
  }
  async saveServer() {
    const project = this.project();
    if (!project) return;
    this.busy.set(true);
    try {
      const { id, ...body } = project;
      const response = await this.session.api('/api/projects/' + id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const detail = (await response.json().catch(() => ({})))?.detail;
        throw Error(
          typeof detail === 'string'
            ? detail
            : detail?.[0]?.msg || 'Project rejected by the server',
        );
      }
      await this.loadServerProjects();
      this.status.set('Project saved to the server.');
    } catch (error) {
      this.status.set(
        `Sync failed (${(error as Error).message}). The project stays on this device.`,
      );
    } finally {
      this.busy.set(false);
    }
  }
}
