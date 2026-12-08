/**
 * Serverns egna tillägg till protokollet (protokoll.ts ändras inte).
 *
 * Tillägg server → klient:
 *   ögonblicksmeddelandet får ett extra fält `server: ServerInfo`
 *     { typ: 'ogonblick', data: Ogonblick, server: ServerInfo }
 * Tillägg klient → server:
 *   { typ: 'struktur' }           begär strukturen igen
 *   { typ: 'stega', ms: number }  kör ms simulerad tid när simuleringen är pausad
 *
 * Hastighet: kommandot { typ: 'hastighet', faktor } tolkas av servern; faktor ≥ MAX_FAKTOR
 * betyder "så fort som möjligt" (max).
 */

import type { Kommando, Ogonblick, Struktur } from './protokoll.ts';

export const MAX_FAKTOR = 1000;
export const STEP_MAX_BYTE = 20 * 1024 * 1024;

export interface ServerInfo {
  /** Inställd faktor (simulerad tid / väggtid). */
  faktor: number;
  /** Kör så fort som möjligt. */
  max: boolean;
  paus: boolean;
  /** Uppmätt faktor senaste sekunden. */
  uppmatt: number;
  klienter: number;
  /** Vilket system som körs: 'attrapp' eller 'system'. */
  system: string;
  systemText: string;
  /** Satt om simuleringen stoppats av ett undantag i systemet. */
  fel?: string;
  /** Simulerad tid som servern kört totalt (ms). */
  simMs: number;
  /** Väggtid sedan start (ms). */
  upptid: number;
}

export type ServerMeddelande =
  | { typ: 'struktur'; data: Struktur }
  | { typ: 'ogonblick'; data: Ogonblick; server: ServerInfo }
  | { typ: 'svar'; id: number | string; ok: boolean; fel?: string };

export type KlientMeddelande =
  | { typ: 'kommando'; id: number | string; kommando: Kommando }
  | { typ: 'prenumerera'; io: boolean }
  | { typ: 'struktur' }
  | { typ: 'stega'; ms: number };

export interface Svar {
  ok: boolean;
  fel?: string;
}
