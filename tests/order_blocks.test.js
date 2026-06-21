import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { groupOrderBlockZones } from '../src/core/data.js';

describe('pine order block grouping', () => {
  it('groups full, upper, and lower box zones into high/middle/low blocks', () => {
    const blocks = groupOrderBlockZones([
      { id: 1, high: 9.72, low: 9.11, x1: 88, x2: 101, bgColor: 440743666 },
      { id: 2, high: 9.72, low: 9.11, x1: 101, x2: 102, bgColor: 440743666 },
      { id: 3, high: 9.72, low: 9.41, x1: 88, x2: 95, bgColor: 2155976968 },
      { id: 4, high: 9.41, low: 9.11, x1: 88, x2: 93, bgColor: 2152019698 },
      { id: 5, high: 7.01, low: 6.72, x1: 89, x2: 101, bgColor: 440743666 },
      { id: 6, high: 7.01, low: 6.86, x1: 89, x2: 97, bgColor: 2155976968 },
      { id: 7, high: 6.86, low: 6.72, x1: 89, x2: 94, bgColor: 2152019698 },
    ]);

    assert.equal(blocks.length, 2);
    assert.deepEqual(
      blocks.map(block => ({ high: block.high, middle: block.middle, low: block.low })),
      [
        { high: 9.72, middle: 9.41, low: 9.11 },
        { high: 7.01, middle: 6.86, low: 6.72 },
      ]
    );
    assert.deepEqual(blocks[0].box_ids.full, [1, 2]);
    assert.deepEqual(blocks[0].box_ids.upper, [3]);
    assert.deepEqual(blocks[0].box_ids.lower, [4]);
  });
});
