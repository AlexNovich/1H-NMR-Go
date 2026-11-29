import assert from "node:assert/strict";
import { test } from "node:test";
import { area, changeRegions, DocumentHistory, reference, replaceSignal, start, value, withCalibration } from "../src/document/state.ts";
import { bounds, envelope, rectangleMaxima, roundEven } from "../src/science/grid.ts";

const spectrum = {
  mode: "operator" as const, grid: { offset: 4, step: 0.5, size: 8 },
  real: new Float64Array([1, 7, 7, 1, -4, -3, 1, 0]),
  name: "Synthetic", caption: "Synthetic", acq: {}, proc: {}, issues: [],
};
test("full-grid signed ranges use half-open bins and ties to even", () => {
  assert.deepEqual([0.5, 1.5, 2.5, 3.5, -1.5, -2.5].map(roundEven), [0, 2, 2, 4, -2, -2]);
  const state = start(spectrum);
  const positive = { ...bounds(state.grid, 3.5, 2.5), id: 1 };
  const negative = { ...bounds(state.grid, 2, 1), id: 2 };
  assert.equal(area(state, positive), 7);
  assert.equal(area(state, negative), -3.5);
  const added = changeRegions(state, [positive, negative], positive);
  const assigned = { ...added, normalization: reference(added, positive, 2) };
  assert.equal(value(assigned, negative), -1);
  const deleted = changeRegions(assigned, [negative]);
  assert.equal(deleted.normalization.kind, "frozen");
  assert.equal(value(deleted, negative), -1);
  assert.equal(area(withCalibration(assigned, -3.5), positive), 7);
});
test("native indices survive calibration and annotation state survives transform/undo", () => {
  const initial = start(spectrum);
  const history = new DocumentHistory(initial);
  for (let i = 1; i <= 24; i++) history.commit({ ...history.state, lineWidth: i });
  const before = history.state;
  const range = { left: 1, right: 3, id: 2 };
  const annotated = changeRegions(before, [range], range);
  const phased = replaceSignal(annotated, { ...initial, real: initial.real.slice() }, "phase");
  assert.equal(phased.regions[0], range);
  assert.equal(phased.lineWidth, before.lineWidth);
  assert.equal(value(phased, range), 1);
  history.commit(phased);
  history.history(true);
  assert.equal(history.state, before);
  history.navigate({ ...history.view, xMin: history.view.xMin + 0.1 });
  history.history(false);
  assert.equal(history.state, phased);
  history.reset();
  assert.equal(history.state, initial);
});
test("screen reduction preserves signed extrema and plateau picking", () => {
  const { grid, real } = spectrum;
  assert.deepEqual(envelope(grid, real, 0.5, 4, 1), [0, 1, 4, 7]);
  assert.deepEqual(rectangleMaxima(grid, real, { xMin: 2.5, xMax: 4, yMin: 0, yMax: 9 }), [1]);
  assert.deepEqual(rectangleMaxima({ offset: 10, step: 1, size: 11 },
    new Float64Array([0, 2, 2, 2, 2, 2, 2, 0, 0, 0, 0]), { xMin: 6.8, xMax: 7.2, yMin: 0, yMax: 3 }), [3]);
});
