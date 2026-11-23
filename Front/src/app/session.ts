import { Injectable, signal } from '@angular/core';
export type Grants = Record<string, Record<string, string[]>>;
// Session serveur partagée par tous les modules : jeton JWT (sessionStorage) et droits du rôle.
@Injectable({ providedIn: 'root' })
export class Session {
  token = signal(sessionStorage.getItem('eventflow-token') || '');
  // Renseigné par /api/me : la session est prête à interroger l’API.
  username = signal('');
  name = signal('');
  grants = signal<Grants>({});
  // Rôle « admin » : groupes, partage des modèles et écriture sur les modèles partagés.
  admin = signal(false);
  loginOpen = signal(false);
  busy = signal(false);
  message = signal('');
  constructor() {
    // Retour d’Authentik : l’API renvoie son jeton (ou l’erreur) dans le fragment, effacé aussitôt.
    const params = new URLSearchParams(location.hash.slice(1));
    const token = params.get('access_token');
    const error = params.get('login_error');
    if (token || error)
      history.replaceState(history.state, '', location.pathname + location.search);
    if (token) {
      this.token.set(token);
      sessionStorage.setItem('eventflow-token', token);
      this.message.set('Connexion réussie');
    } else if (error) {
      this.message.set(error);
      this.loginOpen.set(true);
    }
    if (this.token()) void this.loadGrants();
  }
  // Connexion FFvolley : navigation complète vers l’API, qui redirige vers Authentik.
  sso() {
    this.busy.set(true);
    // Retour arrière depuis Authentik : la page restaurée du cache ne doit pas rester bloquée.
    addEventListener('pageshow', () => this.busy.set(false), { once: true });
    location.assign('/api/auth/login');
  }
  api(path: string, init: RequestInit = {}) {
    return fetch(path, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${this.token()}` },
    });
  }
  // Même règle grossière que le middleware : au moins une règle pour la ressource et l’action.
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
          'Compte connecté sans droit. Un administrateur doit vous attribuer un rôle.',
        );
    } catch {
      this.clear();
      this.message.set('Session expirée. Reconnectez-vous pour synchroniser.');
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
      this.message.set('Connexion réussie');
      return true;
    } catch {
      this.message.set('Connexion impossible. Vérifiez vos identifiants et le serveur.');
      return false;
    } finally {
      this.busy.set(false);
    }
  }
  logout() {
    const sso = this.username().startsWith('oidc:');
    this.clear();
    this.loginOpen.set(false);
    this.message.set('Session fermée. Les brouillons restent sur cet appareil.');
    // Ferme aussi la session Authentik, qui sinon reconnecterait sans mot de passe.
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
