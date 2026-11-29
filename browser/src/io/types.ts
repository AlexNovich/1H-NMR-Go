export interface Candidate {
  id: string;
  experiment: string;
  processing: string;
  location: string;
  processed: boolean;
  raw: boolean;
  issues: string[];
}

export interface Grid { offset: number; step: number; size: number }
export interface Region {
  left: number;
  right: number;
  value?: number;
  bias?: number;
  slope?: number;
  operatorValue?: number;
  operatorTolerance?: number;
}
export interface Peak { ppm: number; intensity: number; type: number; labelVisible?: boolean; needsReview?: boolean }
export interface Normalization { kind: string; scale?: number; anchor?: number; protons?: number }
export interface Annotations {
  regions: Region[];
  peaks: Peak[];
  normalization: Normalization;
  calibration?: number;
  referenced?: boolean;
  markersVisible?: boolean;
  labelMode?: string;
  issues: string[];
}
export type Params = Record<string, unknown>;
export interface Processed extends Annotations {
  grid: Grid;
  real: Float64Array;
  imaginary?: Float64Array;
  acqus: Params;
  procs: Params;
  title: string;
}
export interface Fid { real: Float64Array; imaginary: Float64Array; acqus: Params }

export class InputError extends Error {}
export function fail(code: string): never { throw new InputError(code); }
export function issue(error: unknown, fallback: string, signal?: AbortSignal): string {
  signal?.throwIfAborted();
  return error instanceof InputError ? error.message : fallback;
}
