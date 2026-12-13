import { Badge } from '../badge/badge';
// Template permissions: mirror of TemplateAccess, Group and template_meta() in Back/main.py.
export type AccessLevel = 'read' | 'write';
export interface TemplateMeta {
  // null: template created before permissions, visible to every role that reads templates.
  owner: string | null;
  ownerName: string;
  access: AccessLevel;
  // The administrator owner (or any administrator for a legacy template).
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
// API-side "administrator" role (ADMIN_ROLE): the only one that can be granted write access.
export const ADMIN_ROLE = 'admin';
export const levelNames: Record<AccessLevel, string> = {
  read: 'Read and generate',
  write: 'Read and write',
};
// API error message (text "detail"), otherwise the fallback message.
export async function apiError(response: Response, fallback: string): Promise<string> {
  try {
    const detail = (await response.json()).detail;
    return typeof detail === 'string' ? detail : fallback;
  } catch {
    return fallback;
  }
}
export const userLabel = (user: { username: string; name: string }) => user.name || user.username;
