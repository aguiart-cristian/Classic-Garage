import { createContext } from 'preact';
import { useCallback, useContext, useEffect, useRef, useState } from 'preact/hooks';
import { getByVehicle, onChange, type StoreName } from '../db/idb';
import type { AppSettings, Vehicle } from '../types';

/* ------------------------------------------------------------------ */
/* Consultas "ao vivo": recarregam sozinhas quando os dados mudam      */
/* ------------------------------------------------------------------ */

export function useLive<T>(fn: () => Promise<T>, deps: unknown[], stores?: StoreName[]): { data: T | undefined; loading: boolean; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const seq = useRef(0);

  const run = useCallback(() => {
    const my = ++seq.current;
    fnRef
      .current()
      .then((d) => {
        if (my === seq.current) {
          setData(d);
          setError(null);
          setLoading(false);
        }
      })
      .catch((e) => {
        if (my === seq.current) {
          setError((e as Error)?.message || String(e));
          setLoading(false);
        }
      });
  }, []);

  useEffect(() => {
    setLoading(true);
    run();
    const off = onChange((changed) => {
      if (!stores || changed.some((s) => stores.includes(s))) run();
    });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, loading, error, reload: run };
}

/** Todos os registros de um store pertencentes ao veículo ativo. */
export function useCollection<T>(store: StoreName, vehicleId: string | null | undefined): T[] {
  const { data } = useLive<T[]>(() => (vehicleId ? getByVehicle<T>(store, vehicleId) : Promise.resolve([])), [store, vehicleId], [store]);
  return data ?? [];
}

/* ------------------------------------------------------------------ */
/* Contexto global                                                     */
/* ------------------------------------------------------------------ */

export interface AppState {
  settings: AppSettings;
  vehicle: Vehicle;
  vehicles: Vehicle[];
  online: boolean;
}

export const AppContext = createContext<AppState | null>(null);

export function useApp(): AppState {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('AppContext ausente');
  return ctx;
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export function useMediaQuery(q: string): boolean {
  const [m, setM] = useState(() => (typeof window !== 'undefined' ? window.matchMedia(q).matches : false));
  useEffect(() => {
    const mq = window.matchMedia(q);
    const h = () => setM(mq.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, [q]);
  return m;
}

/* ------------------------------------------------------------------ */
/* Roteador por hash (funciona offline e em qualquer hospedagem)       */
/* ------------------------------------------------------------------ */

export interface Route {
  path: string;
  parts: string[];
  query: URLSearchParams;
}

function parseHash(): Route {
  const raw = (typeof location !== 'undefined' ? location.hash : '').replace(/^#/, '') || '/';
  const [p, q = ''] = raw.split('?');
  const path = p.startsWith('/') ? p : '/' + p;
  return { path, parts: path.split('/').filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(q) };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(parseHash);
  useEffect(() => {
    const h = () => setRoute(parseHash());
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);
  return route;
}

export function navigate(to: string, replace = false) {
  const hash = to.startsWith('#') ? to : '#' + to;
  if (replace) history.replaceState(null, '', hash);
  else location.hash = hash;
  if (replace) window.dispatchEvent(new HashChangeEvent('hashchange'));
}

/** Atualiza um parâmetro de consulta da rota atual sem criar histórico. */
export function setQueryParam(key: string, value: string | null) {
  const r = parseHash();
  if (value === null || value === '') r.query.delete(key);
  else r.query.set(key, value);
  const qs = r.query.toString();
  navigate(r.path + (qs ? '?' + qs : ''), true);
}
