import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getStudyHistory } from '../src/core/data.js';

describe('data_get_study_history core', () => {
  it('rejects invalid count before browser evaluation', async () => {
    let called = false;

    await assert.rejects(
      () => getStudyHistory({
        count: 0,
        _deps: {
          evaluate: async () => {
            called = true;
            return {};
          },
        },
      }),
      /count must be a number from 1 to 500/
    );

    assert.equal(called, false);
  });

  it('caps count at 500 and preserves request metadata', async () => {
    let expression = '';
    const result = await getStudyHistory({
      study_filter: 'LuxAlgo',
      from: '2026-06-17',
      to: '2026-06-18',
      count: 900,
      visible_only: false,
      include_hidden_plots: true,
      include_plot_types: ['line', 'alertcondition'],
      raw: true,
      _deps: {
        evaluate: async (expr) => {
          expression = expr;
          return {
            studies: [],
            study_count: 0,
            bar_count: 0,
            source: 'study_data',
            range_clipped: false,
            range: {},
            loaded_range: {},
          };
        },
      },
    });

    assert.equal(result.success, true);
    assert.equal(result.requested.count, 500);
    assert.equal(result.requested.study_filter, 'LuxAlgo');
    assert.equal(result.requested.visible_only, false);
    assert.deepEqual(result.requested.include_plot_types, ['line', 'alertcondition']);
    assert.match(expression, /var limit = 500;/);
    assert.match(expression, /var includeHidden = true;/);
    assert.match(expression, /var includeRaw = true;/);
  });

  it('surfaces browser-side extraction errors', async () => {
    await assert.rejects(
      () => getStudyHistory({
        entity_id: 'missing',
        _deps: {
          evaluate: async () => ({ error: 'Study not found: missing' }),
        },
      }),
      /Study not found: missing/
    );
  });
});
