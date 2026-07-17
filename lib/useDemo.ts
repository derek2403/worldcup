"use client";

import { useCallback, useEffect, useState } from "react";

export interface DemoState {
  fixtureId: number;
  lockTs: number | null;
  lockSeconds: number;
  fresh: boolean;
}

export interface DemoApi extends DemoState {
  loading: boolean;
  /** True while a reset is rebuilding the room — 20–40s of devnet round-trips. */
  resetting: boolean;
  settling: boolean;
  error: string | null;
  steps: string[];
  reset: () => Promise<void>;
  settle: () => Promise<void>;
  refresh: () => Promise<void>;
}

/**
 * The demo's on-chain namespace, and the two operations that move it.
 *
 * The fixture id is served rather than baked in: a reset mints a NEW fixture at
 * runtime, because a settled pool can never be reopened and a pool PDA can only be
 * created once. Everything that derives a PDA has to read from here.
 */
export function useDemo(): DemoApi {
  const [state, setState] = useState<DemoState>({
    fixtureId: 0,
    lockTs: null,
    lockSeconds: 120,
    fresh: false,
  });
  const [loading, setLoading] = useState(true);
  const [resetting, setResetting] = useState(false);
  const [settling, setSettling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [steps, setSteps] = useState<string[]>([]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/demo/state");
      setState(await res.json());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const reset = useCallback(async () => {
    setResetting(true);
    setError(null);
    setSteps([]);
    try {
      const res = await fetch("/api/demo/reset", { method: "POST" });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      setSteps(data.steps ?? []);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setResetting(false);
    }
  }, [refresh]);

  const settle = useCallback(async () => {
    setSettling(true);
    setError(null);
    try {
      const res = await fetch("/api/demo/settle", { method: "POST" });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      setSteps(data.settled ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSettling(false);
    }
  }, []);

  return { ...state, loading, resetting, settling, error, steps, reset, settle, refresh };
}
