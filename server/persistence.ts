import fs from 'node:fs';
import path from 'node:path';
import type {
  ActiveSprint,
  AgentPlan,
  ArtifactFile,
  RecoveryPreferences,
  SprintHistoryRecord,
  WorkflowTaskState,
} from '../src/shared/models.js';
import type { StoredMemoryEntry } from './memory.js';

export interface PersistedWorkspacePayload {
  email: string;
  provider: 'local_dev' | 'workspace';
  activeTaskId: string | null;
  tasks: Array<[string, WorkflowTaskState]>;
  plans: Array<[string, AgentPlan]>;
  artifacts: Array<[string, ArtifactFile]>;
  activeSprint: ActiveSprint | null;
  sprintHistory: SprintHistoryRecord[];
  memories: StoredMemoryEntry[];
  defaultSprintMinutes: number;
  showDevDiagnostics: boolean;
  recoveryPreferences?: RecoveryPreferences;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_FILE = path.join(DATA_DIR, 'workspaces.json');

function isPersistenceDisabled(): boolean {
  return process.env.DONESPRINT_DISABLE_PERSIST === 'true';
}

export function loadPersistedWorkspaces(): Map<string, PersistedWorkspacePayload> {
  const result = new Map<string, PersistedWorkspacePayload>();
  if (isPersistenceDisabled()) return result;
  try {
    if (!fs.existsSync(STORE_FILE)) return result;
    const raw = fs.readFileSync(STORE_FILE, 'utf-8');
    if (!raw.trim()) return result;
    const parsed = JSON.parse(raw) as Record<string, PersistedWorkspacePayload>;
    if (!parsed || typeof parsed !== 'object') return result;
    for (const [userId, payload] of Object.entries(parsed)) {
      if (userId && payload && typeof payload === 'object') {
        result.set(userId, payload);
      }
    }
  } catch {
    // Graceful fallback: start with empty in-memory workspaces if file is unreadable
  }
  return result;
}

let writeTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSerializer: (() => Record<string, PersistedWorkspacePayload>) | null = null;

function flushNow(serializer: () => Record<string, PersistedWorkspacePayload>): void {
  if (isPersistenceDisabled()) return;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const serialized = JSON.stringify(serializer());
    const tmpFile = `${STORE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, serialized, 'utf-8');
    fs.renameSync(tmpFile, STORE_FILE);
  } catch {
    // Keep serving requests safely in memory if filesystem persistence fails
  }
}

export function schedulePersistWorkspaces(
  serializer: () => Record<string, PersistedWorkspacePayload>
): void {
  if (isPersistenceDisabled()) return;
  pendingSerializer = serializer;
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    const fn = pendingSerializer;
    pendingSerializer = null;
    if (fn) flushNow(fn);
  }, 150);
  if (typeof writeTimer.unref === 'function') {
    writeTimer.unref();
  }
}

export function flushPersistedWorkspacesNow(
  serializer: () => Record<string, PersistedWorkspacePayload>
): void {
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  pendingSerializer = null;
  flushNow(serializer);
}
