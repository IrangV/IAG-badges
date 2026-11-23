import { Badge } from '../badge/badge';
// Autorisations des modèles : miroir de TemplateAccess, Group et template_meta() dans Back/main.py.
export type AccessLevel = 'read' | 'write';
export interface TemplateMeta {
  // null : modèle antérieur aux autorisations, visible de tous les rôles qui lisent les modèles.
  owner: string | null;
  ownerName: string;
  access: AccessLevel;
  // Le propriétaire administrateur (ou tout administrateur pour un modèle historique).
  manage: boolean;
}
export type ServerTemplate = Badge & { id: string; meta?: TemplateMeta };
export interface AccessEntry {
  type: 'user' | 'group';
  id: string;
  level: AccessLevel;
  name?: string;
}
export interface GroupMember {
  username: string;
  name: string;
}
export interface UserGroup {
  id: string;
  name: string;
  members: GroupMember[];
}
export interface UserAccount {
  username: string;
  name: string;
  email: string;
  role: string;
}
// Rôle « administrateur » côté API (ADMIN_ROLE) : seul à pouvoir recevoir l’écriture.
export const ADMIN_ROLE = 'admin';
export const levelNames: Record<AccessLevel, string> = {
  read: 'Lecture et génération',
  write: 'Lecture et écriture',
};
// Message d’erreur de l’API (« detail » texte), sinon le message par défaut.
export async function apiError(response: Response, fallback: string): Promise<string> {
  try {
    const detail = (await response.json()).detail;
    return typeof detail === 'string' ? detail : fallback;
  } catch {
    return fallback;
  }
}
export const userLabel = (user: { username: string; name: string }) => user.name || user.username;
