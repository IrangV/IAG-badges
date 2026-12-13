import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { form, FormField, required } from '@angular/forms/signals';
import { Session } from '../session';
import { ProjectDetails, ProjectService } from '../project/project.service';
import { formatPeriod } from '../generation/generation';
@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, FormField],
  templateUrl: './shell.component.html',
  styleUrl: './shell.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ShellComponent {
  session = inject(Session);
  projects = inject(ProjectService);
  formatPeriod = formatPeriod;
  // Project dialog: creation or edition of the current project.
  projectMode = signal<'new' | 'edit' | null>(null);
  details = signal<ProjectDetails>({ name: '', event: '', startDate: '', endDate: '' });
  detailsError = signal('');
  projectDialog = viewChild<ElementRef<HTMLDialogElement>>('projectDialog');
  private route = inject(ActivatedRoute);
  crumb = signal('');
  credentials = signal({ username: '', password: '' });
  loginForm = form(this.credentials, (s) => {
    required(s.username);
    required(s.password);
  });
  loginDialog = viewChild<ElementRef<HTMLDialogElement>>('loginDialog');
  constructor() {
    afterRenderEffect(() => {
      for (const ref of [this.loginDialog(), this.projectDialog()]) {
        const dialog = ref?.nativeElement;
        if (dialog && !dialog.open) dialog.showModal();
      }
    });
  }
  activated() {
    this.crumb.set(this.route.firstChild?.snapshot.data['crumb'] ?? '');
  }
  // A "#workspace" link would resolve against <base href="/"> and leave the current page.
  skip(event: Event) {
    event.preventDefault();
    document.getElementById('workspace')?.focus();
  }
  async login() {
    if (await this.session.login(this.credentials()))
      this.credentials.set({ username: '', password: '' });
  }
  // Project selector: "local:<id>", "server:<id>" or "new".
  chooseProject(event: Event) {
    const select = event.target as HTMLSelectElement;
    const value = select.value;
    // The select always shows the current project; a choice is applied through the service.
    select.value = this.projects.id() ? 'local:' + this.projects.id() : '';
    if (value === 'new') this.showProject('new');
    else if (value.startsWith('local:')) void this.projects.openLocal(value.slice(6));
    else if (value.startsWith('server:')) void this.projects.openServer(value.slice(7));
  }
  showProject(mode: 'new' | 'edit') {
    const project = this.projects.project();
    this.details.set(
      mode === 'edit' && project
        ? {
            name: project.name,
            event: project.event,
            startDate: project.startDate,
            endDate: project.endDate,
          }
        : { name: '', event: '', startDate: '', endDate: '' },
    );
    this.detailsError.set('');
    this.projectMode.set(mode);
  }
  setDetail(key: keyof ProjectDetails, event: Event) {
    const value = (event.target as HTMLInputElement).value;
    this.details.update((d) => ({ ...d, [key]: value }));
  }
  confirmProject() {
    const error = this.projects.check(this.details());
    if (error) {
      this.detailsError.set(error);
      return;
    }
    if (this.projectMode() === 'new') this.projects.create(this.details());
    else this.projects.edit(this.details());
    this.projectMode.set(null);
  }
}
