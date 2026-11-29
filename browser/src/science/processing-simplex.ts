import { checkpoint } from './processing-numeric';

export interface Vertex {
  p0: number;
  p1: number;
  score: number;
}

function clamp(value: number, bound: number): number {
  return Math.max(-bound, Math.min(bound, value));
}

export async function optimizePhase(
  seed: Vertex, score: (p0: number, p1: number) => number, signal?: AbortSignal,
) {
  let evaluations = 0;
  const evaluate = (p0: number, p1: number): Vertex => {
    if (evaluations >= 1000) throw new RangeError('Evaluation budget reached');
    evaluations++;
    p0 = clamp(p0, 540);
    p1 = clamp(p1, 360);
    return { p0, p1, score: score(p0, p1) };
  };
  const perturb = (value: number, bound: number) => {
    const next = value ? value * 1.05 : .00025;
    return next > bound ? 2 * bound - next : next;
  };
  const simplex = [
    evaluate(seed.p0, seed.p1),
    evaluate(perturb(seed.p0, 540), seed.p1),
    evaluate(seed.p0, perturb(seed.p1, 360)),
  ];
  let converged = false;
  try {
    while (evaluations < 1000) {
      simplex.sort((a, b) => a.score - b.score);
      const [best, middle, worst] = simplex;
      if (Math.max(Math.abs(middle.p0 - best.p0), Math.abs(worst.p0 - best.p0),
          Math.abs(middle.p1 - best.p1), Math.abs(worst.p1 - best.p1)) <= .002 &&
          worst.score - best.score <= 1e-8) {
        converged = true;
        break;
      }
      const center0 = (best.p0 + middle.p0) * .5;
      const center1 = (best.p1 + middle.p1) * .5;
      const trial = (factor: number) => evaluate(
        center0 + factor * (center0 - worst.p0), center1 + factor * (center1 - worst.p1),
      );
      const reflected = trial(1);
      if (reflected.score < best.score) {
        const expanded = trial(2);
        simplex[2] = expanded.score < reflected.score ? expanded : reflected;
      } else if (reflected.score < middle.score) {
        simplex[2] = reflected;
      } else {
        const outside = reflected.score < worst.score;
        const contracted = trial(outside ? .5 : -.5);
        if (outside ? contracted.score <= reflected.score : contracted.score < worst.score) {
          simplex[2] = contracted;
        } else {
          simplex[1] = evaluate((best.p0 + middle.p0) * .5, (best.p1 + middle.p1) * .5);
          simplex[2] = evaluate((best.p0 + worst.p0) * .5, (best.p1 + worst.p1) * .5);
        }
      }
      if (evaluations % 32 < 4) await checkpoint(signal);
    }
  } catch (error) {
    if (!(error instanceof RangeError) || evaluations < 1000) throw error;
  }
  simplex.sort((a, b) => a.score - b.score);
  return { ...simplex[0], converged };
}
