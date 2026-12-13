// Badge scanning. The interfaces mirror ScanZoneBody, zone_view and record_scan in main.py.
export type ScanDisplay = 'function' | 'template' | 'zones' | 'codes' | 'photo';
export type ScanRepeat = 'once' | 'daily';
export interface ScanZoneBody {
  projectId: string;
  name: string;
  // "once": orange from the second scan of the event; "daily": once a day (meals).
  repeat: ScanRepeat;
  // Access rules (empty: anyone of the project): badge zones, codes and template codes.
  zones: string[];
  codes: string[];
  templates: string[];
  // Shown under the names on green and orange results, in this order.
  display: ScanDisplay[];
  active: boolean;
}
export interface ScanZone extends ScanZoneBody {
  id: string;
  // Secret of the public scanning link /scan/<key>.
  key: string;
  projectName: string;
  event: string;
  // Accepted scans and distinct badges.
  scans: number;
  people: number;
}
export interface ScanProject {
  id: string;
  name: string;
  event: string;
  people: number;
  templates: { code: string; name: string }[];
  zones: string[];
  codes: string[];
}
export interface ScannedPerson {
  lastname: string;
  firstname: string;
  function?: string;
  template?: string;
  zones?: string;
  codes?: string[];
  photo?: string;
}
// "error": the server could not be reached (shown apart from a refused badge).
export type ScanStatus = 'valid' | 'already' | 'invalid' | 'error';
export interface ScanResult {
  status: ScanStatus;
  reason: string;
  zone: string;
  // UTC times of the earlier accepted scans (orange results).
  previous: string[];
  person: ScannedPerson | null;
}
export interface ScanLogEntry {
  code: string;
  status: Exclude<ScanStatus, 'error'>;
  reason: string;
  at: string;
  // Username, or "link" for the public scanning link.
  by: string;
  device: string;
  agent: string;
  userAgent: string;
  ip: string;
  // QR content as read, for invalid scans.
  raw: string | null;
  lastname: string;
  firstname: string;
}
// What the scanner sends for each code read (ScanBody in main.py).
export interface ScanRequest {
  code: string;
  day: string;
  device: string;
  agent: string;
}
const DEVICE_KEY = 'eventflow-scan-device';
const AGENT_KEY = 'eventflow-scan-agent';
// Random id of this browser, created on its first scan page: it identifies the device in the log.
export function deviceId() {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
    id = crypto.randomUUID().replaceAll('-', '');
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}
// Short form shown to the agent and in the log ("Device 3F2A9C").
export const shortDevice = (id: string) => id.slice(0, 6).toUpperCase();
export const savedAgent = () => localStorage.getItem(AGENT_KEY) || '';
export function saveAgent(agent: string) {
  localStorage.setItem(AGENT_KEY, agent);
}
// Test mode of the scanner (outputs/test-qr): checked in the browser only, nothing is sent or logged.
// Only TEST_VALID_CODE is accepted; scanning it again is orange until the test is reset.
export const TEST_VALID_CODE = 'IAG-TEST-VALID-0001';
export function testScan(code: string, seen: string[]): ScanResult {
  const result = { zone: 'Test mode', previous: [] as string[], person: null };
  if (code !== TEST_VALID_CODE)
    return { ...result, status: 'invalid', reason: 'Test mode: only the TEST 1 QR code is valid' };
  const person = { lastname: 'Test', firstname: 'Valid badge', function: 'Test mode' };
  return seen.length
    ? { ...result, status: 'already', reason: '', previous: seen, person }
    : { ...result, status: 'valid', reason: '', person };
}
export const DISPLAY_OPTIONS: { key: ScanDisplay; label: string }[] = [
  { key: 'function', label: 'Function' },
  { key: 'template', label: 'Badge type' },
  { key: 'zones', label: 'Zones' },
  { key: 'codes', label: 'Codes' },
  { key: 'photo', label: 'Photo' },
];
export const ZONE_NAMES = [
  'Sign-in desk',
  'Opening ceremony',
  'Lunch',
  'Dinner',
  'Closing ceremony',
];
// Day of the device, without time zone ("2026-06-12"): "once a day" zones compare it.
export function localDay(date = new Date()) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
export const scanLink = (key: string) => `${location.origin}/scan/${key}`;
// Sends a scan; any network or server failure becomes an "error" result.
export async function postScan(
  send: (body: string) => Promise<Response>,
  request: ScanRequest,
): Promise<ScanResult> {
  try {
    const response = await send(JSON.stringify(request));
    if (response.status === 404)
      return failure('This scanning link is no longer valid. Ask for a new one.');
    if (!response.ok) throw Error();
    return await response.json();
  } catch {
    return failure('Server unreachable. Check the connection and scan again.');
  }
}
const failure = (reason: string): ScanResult => ({
  status: 'error',
  reason,
  zone: '',
  previous: [],
  person: null,
});
