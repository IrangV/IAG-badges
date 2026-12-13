import { inject, Injectable, signal } from '@angular/core';
import { Router } from '@angular/router';
const RETURN_TO = 'eventflow-return-to';
export type Grants = Record<string, Record<string, string[]>>;
// Server session shared by every module: JWT token (sessionStorage) and the role's grants.
@Injectable({ providedIn: 'root' })
export class Session {
  token = signal(sessionStorage.getItem('eventflow-token') || '');
  // Filled by /api/me: the session is ready to query the API.
  username = signal('');
  name = signal('');
  grants = signal<Grants>({});
  // "admin" role: groups, template sharing and write access to shared templates.
  admin = signal(false);
  loginOpen = signal(false);
  busy = signal(false);
  message = signal('');
  constructor() {
    // Back from Authentik: the API returns its token (or the error) in the fragment, cleared at once.
    const params = new URLSearchParams(location.hash.slice(1));
    const token = params.get('access_token');
    const error = params.get('login_error');
    if (token || error)
      history.replaceState(history.state, '', location.pathname + location.search);
    // Page to go back to after SSO (the API always returns to the home page).
    const back = sessionStorage.getItem(RETURN_TO);
    sessionStorage.removeItem(RETURN_TO);
    if (token && back?.startsWith('/') && !back.startsWith('//')) {
      const router = inject(Router);
      setTimeout(() => void router.navigateByUrl(back));
    }
    if (token) {
      this.token.set(token);
      sessionStorage.setItem('eventflow-token', token);
      this.message.set('Signed in successfully');
    } else if (error) {
      this.message.set(error);
      this.loginOpen.set(true);
    }
    if (this.token()) void this.loadGrants();
  }
  // SSO sign-in: full navigation to the API, which redirects to Authentik. `back`: page to reopen
  // once signed in.
  sso(back?: string) {
    this.busy.set(true);
    if (back) sessionStorage.setItem(RETURN_TO, back);
    // Going back from Authentik: the page restored from cache must not stay stuck.
    addEventListener('pageshow', () => this.busy.set(false), { once: true });
    location.assign('/api/auth/login');
  }
  api(path: string, init: RequestInit = {}) {
    return fetch(path, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${this.token()}` },
    });
  }
  // Same coarse rule as the middleware: at least one rule for the resource and the action.
  allows(resource: string, action: 'read' | 'write') {
    return !!this.username() && !!this.grants()[resource]?.[action]?.length;
  }
  async loadGrants() {
    try {
      const response = await this.api('/api/me');
      if (!response.ok) throw Error();
      const me = await response.json();
      this.grants.set(me.grants);
      this.username.set(me.username);
      this.name.set(me.name);
      this.admin.set(!!me.admin);
      if (!Object.keys(me.grants).length)
        this.message.set(
          'Signed-in account has no rights. An administrator must assign you a role.',
        );
    } catch {
      this.clear();
      this.message.set('Session expired. Sign in again to sync.');
    }
  }
  async login(credentials: { username: string; password: string }) {
    this.busy.set(true);
    try {
      const response = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials),
      });
      if (!response.ok) throw Error();
      this.token.set((await response.json()).access_token);
      sessionStorage.setItem('eventflow-token', this.token());
      await this.loadGrants();
      if (!this.username()) return false;
      this.loginOpen.set(false);
      this.message.set('Signed in successfully');
      return true;
    } catch {
      this.message.set('Unable to sign in. Check your credentials and the server.');
      return false;
    } finally {
      this.busy.set(false);
    }
  }
  logout() {
    const sso = this.username().startsWith('oidc:');
    this.clear();
    this.loginOpen.set(false);
    this.message.set('Signed out. Drafts stay on this device.');
    // Also ends the Authentik session, which would otherwise sign back in without a password.
    if (sso) location.assign('/api/auth/logout');
  }
  private clear() {
    this.token.set('');
    this.username.set('');
    this.name.set('');
    this.grants.set({});
    this.admin.set(false);
    sessionStorage.removeItem('eventflow-token');
  }
}
