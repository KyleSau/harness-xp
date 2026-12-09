// Unit tests for what My Computer shows, as far as it can be checked without asking the PC: reading the graphics
// card's line, and the processor load between two looks.  node --test test/sysinfo.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { parseGpu, cpuLoad } = require('../mux/sysinfo');

test('graphics memory line', () => {
  assert.deepEqual(parseGpu('Example GPU 9000, 2048, 8192, 7\r\n'), [{ name: 'Example GPU 9000', usedMb: 2048, totalMb: 8192, load: 7 }]);
  assert.deepEqual(parseGpu(''), []);
});

test('each card has its own line; a line that is not a card is left out', () => {
  assert.deepEqual(parseGpu('Card A, 100, 8192, 5\nCard B, 0, 4096\n'), [
    { name: 'Card A', usedMb: 100, totalMb: 8192, load: 5 },
    { name: 'Card B', usedMb: 0, totalMb: 4096, load: null }, // no load figure in the line
  ]);
  assert.deepEqual(parseGpu('Card C, 10, 0, 3\n'), [], 'a card with no memory of its own');
  assert.deepEqual(parseGpu('The graphics driver could not be reached.\n'), [], 'a message instead of figures');
});

test('a card that does not report its load has no load figure, not a broken number', () => {
  // nvidia-smi prints "[N/A]" for a figure a card does not report.
  assert.deepEqual(parseGpu('Example GPU 9000, 2048, 8192, [N/A]\n'), [{ name: 'Example GPU 9000', usedMb: 2048, totalMb: 8192, load: null }]);
  assert.equal(parseGpu('Example GPU 9000, 2048, 8192, \n')[0].load, null);
  // An idle card does report: nought is a figure.
  assert.equal(parseGpu('Example GPU 9000, 2048, 8192, 0\n')[0].load, 0);
});

test('processor load is measured between two looks, so the first look has no answer', async () => {
  assert.equal(cpuLoad(), null);
  await new Promise((r) => setTimeout(r, 250));
  const load = cpuLoad();
  // null again when the processor's counters have not moved in between.
  assert.ok(load === null || (Number.isInteger(load) && load >= 0 && load <= 100), String(load));
});
