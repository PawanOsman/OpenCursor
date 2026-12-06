/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The user's manual order of the sidebar folder groups (SPEC6 item 19). Host-side, in globalState, so it lives in the data root
// next to the sessions (portable mode moves it with them). Keys are stable group keys `folder:<groupId>`; the Pinned group is
// never part of it (it always stays first). Pinned-chat order lives on the sessions themselves (`pinOrder`).
import { normalizeGroupOrder } from "../shared/sessionManage";

export const SIDEBAR_GROUP_ORDER_KEY = "ocursor.sidebarGroupOrder.v1";

interface Memento {
  get<T>(key: string, fallback?: T): T | undefined;
  update(key: string, value: unknown): PromiseLike<void> | Promise<void>;
}

export class SidebarOrderStore {
  private listeners = new Set<() => void>();
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly memento: Memento) {}

  /** Stored order, validated on every read (hand-edited data cannot break the sidebar). */
  get(): string[] {
    try { return normalizeGroupOrder(this.memento.get<unknown>(SIDEBAR_GROUP_ORDER_KEY)); } catch { return []; }
  }

  /** Replace the order. An empty list clears the manual order. Resolves once stored; listeners run only when it changed. */
  set(order: unknown): Promise<void> {
    const run = this.chain.catch(() => {}).then(async () => {
      const next = normalizeGroupOrder(order);
      if (JSON.stringify(next) === JSON.stringify(this.get())) return;
      await this.memento.update(SIDEBAR_GROUP_ORDER_KEY, next.length ? next : undefined);
      for (const listener of [...this.listeners]) { try { listener(); } catch { /* a bad listener must not break the write */ } }
    });
    this.chain = run;
    return run;
  }

  /**
   * Store a new order for the groups currently shown, keeping groups that are hidden right now (all chats archived...) at their
   * previous relative slot: each hidden key stays right after the nearest key before it in the old order.
   */
  merge(visible: unknown): Promise<void> {
    const shown = normalizeGroupOrder(visible);
    const old = this.get();
    if (!shown.length) return this.set([]);
    const shownSet = new Set(shown);
    const hidden = old.filter((key) => !shownSet.has(key));
    if (!hidden.length) return this.set(shown);
    const out = [...shown];
    for (const key of hidden) {
      // Anchor: the closest preceding key of the old order that is still placed.
      let at = old.indexOf(key) - 1;
      while (at >= 0 && !out.includes(old[at])) at--;
      out.splice(at >= 0 ? out.indexOf(old[at]) + 1 : 0, 0, key);
    }
    return this.set(out);
  }

  onDidChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }
}
