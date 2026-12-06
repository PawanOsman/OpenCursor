/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The former hidden record of new-session defaults (`ocursor.sessionDefaults.v1`). The defaults now live in the real Settings
// values (see newChatDefaults.ts); this module only reads that record once so the provider can migrate it into Settings.

export const SESSION_DEFAULTS_KEY = "ocursor.sessionDefaults.v1";
/** Set once the legacy record was migrated (or found absent), so the migration never runs twice. */
export const SESSION_DEFAULTS_MIGRATED_KEY = "ocursor.sessionDefaults.migrated";

interface Memento {
  get<T>(key: string, fallback?: T): T | undefined;
  update(key: string, value: unknown): PromiseLike<void> | Promise<void>;
}

/** The legacy record (unvalidated) if the migration has not run yet; undefined when there is nothing to migrate. */
export function readLegacySessionDefaults(memento: Memento): unknown {
  try {
    if (memento.get<boolean>(SESSION_DEFAULTS_MIGRATED_KEY)) return undefined;
    return memento.get<unknown>(SESSION_DEFAULTS_KEY);
  } catch { return undefined; }
}

/** Remove the legacy record and remember that the migration is done. */
export async function clearLegacySessionDefaults(memento: Memento): Promise<void> {
  await memento.update(SESSION_DEFAULTS_KEY, undefined);
  await memento.update(SESSION_DEFAULTS_MIGRATED_KEY, true);
}
