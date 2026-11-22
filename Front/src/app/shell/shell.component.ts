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
@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, FormField],
  templateUrl: './shell.component.html',
  styleUrl: './shell.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ShellComponent {
  session = inject(Session);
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
      const dialog = this.loginDialog()?.nativeElement;
      if (dialog && !dialog.open) dialog.showModal();
    });
  }
  activated() {
    this.crumb.set(this.route.firstChild?.snapshot.data['crumb'] ?? '');
  }
  // Un lien « #workspace » serait résolu par rapport à <base href="/"> et quitterait la page courante.
  skip(event: Event) {
    event.preventDefault();
    document.getElementById('workspace')?.focus();
  }
  async login() {
    if (await this.session.login(this.credentials()))
      this.credentials.set({ username: '', password: '' });
  }
}
