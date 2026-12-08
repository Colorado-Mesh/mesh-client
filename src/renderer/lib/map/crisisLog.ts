/**
 * Local crisis-mode note log (no RF side effects).
 */

export interface CrisisLogEntry {
  id: string;
  at: number;
  text: string;
}

export const CRISIS_LOG_MAX_ENTRIES = 500;

export class CrisisLog {
  private entries: CrisisLogEntry[] = [];

  get size(): number {
    return this.entries.length;
  }

  snapshot(): readonly CrisisLogEntry[] {
    return this.entries;
  }

  append(text: string, at: number = Date.now()): CrisisLogEntry {
    const entry: CrisisLogEntry = {
      id: `crisis-${at}-${Math.random().toString(36).slice(2, 8)}`,
      at,
      text: text.trim().slice(0, 2000),
    };
    this.entries.push(entry);
    if (this.entries.length > CRISIS_LOG_MAX_ENTRIES) {
      this.entries = this.entries.slice(this.entries.length - CRISIS_LOG_MAX_ENTRIES);
    }
    return entry;
  }

  exportJson(): string {
    return JSON.stringify(this.entries, null, 2);
  }

  exportCsv(): string {
    const header = 'at,iso,text';
    const lines = this.entries.map((e) => {
      const iso = new Date(e.at).toISOString();
      const text = `"${e.text.replaceAll('"', '""')}"`;
      return `${e.at},${iso},${text}`;
    });
    return [header, ...lines].join('\n');
  }
}

let shared: CrisisLog | null = null;

export function getCrisisLog(): CrisisLog {
  shared ??= new CrisisLog();
  return shared;
}

/** Same-file wrapper so snapshot stays a used class member under fallow. */
export function listCrisisLogEntries(): readonly CrisisLogEntry[] {
  return getCrisisLog().snapshot();
}

/** @internal */
export function resetCrisisLogForTests(): void {
  shared = null;
}
