/**
 * Core data access logic.
 */
import { evaluate, evaluateAsync, KNOWN_PATHS, safeString } from '../connection.js';

const MAX_OHLCV_BARS = 500;
const MAX_TRADES = 20;
const MAX_STUDY_HISTORY_BARS = 500;
const CHART_API = KNOWN_PATHS.chartApi;
const BARS_PATH = KNOWN_PATHS.mainSeriesBars;

function buildGraphicsJS(collectionName, mapKey, filter) {
  return `
    (function() {
      var chart = window.TradingViewApi._activeChartWidgetWV.value()._chartWidget;
      var model = chart.model();
      var sources = model.model().dataSources();
      var results = [];
      var filter = ${safeString(filter || '')};
      for (var si = 0; si < sources.length; si++) {
        var s = sources[si];
        if (!s.metaInfo) continue;
        try {
          var meta = s.metaInfo();
          var name = meta.description || meta.shortDescription || '';
          if (!name) continue;
          if (filter && name.indexOf(filter) === -1) continue;
          var g = s._graphics;
          if (!g || !g._primitivesCollection) continue;
          var pc = g._primitivesCollection;
          var items = [];
          try {
            var outer = pc.${collectionName};
            if (outer) {
              var inner = outer.get('${mapKey}');
              if (inner) {
                var coll = inner.get(false);
                if (coll && coll._primitivesDataById && coll._primitivesDataById.size > 0) {
                  coll._primitivesDataById.forEach(function(v, id) { items.push({id: id, raw: v}); });
                }
              }
            }
          } catch(e) {}
          if (items.length === 0 && '${collectionName}' === 'dwgtablecells') {
            try {
              var tcOuter = pc.dwgtablecells;
              if (tcOuter) {
                var tcColl = tcOuter.get('tableCells');
                if (tcColl && tcColl._primitivesDataById && tcColl._primitivesDataById.size > 0) {
                  tcColl._primitivesDataById.forEach(function(v, id) { items.push({id: id, raw: v}); });
                }
              }
            } catch(e) {}
          }
          if (items.length > 0) results.push({name: name, count: items.length, items: items});
        } catch(e) {}
      }
      return results;
    })()
  `;
}

export async function getOhlcv({ count, summary } = {}) {
  const limit = Math.min(count || 100, MAX_OHLCV_BARS);
  let data;
  try {
    data = await evaluate(`
      (function() {
        var bars = ${BARS_PATH};
        if (!bars || typeof bars.lastIndex !== 'function') return null;
        var result = [];
        var end = bars.lastIndex();
        var start = Math.max(bars.firstIndex(), end - ${limit} + 1);
        for (var i = start; i <= end; i++) {
          var v = bars.valueAt(i);
          if (v) result.push({time: v[0], open: v[1], high: v[2], low: v[3], close: v[4], volume: v[5] || 0});
        }
        return {bars: result, total_bars: bars.size(), source: 'direct_bars'};
      })()
    `);
  } catch { data = null; }

  if (!data || !data.bars || data.bars.length === 0) {
    throw new Error('Could not extract OHLCV data. The chart may still be loading.');
  }

  if (summary) {
    const bars = data.bars;
    const highs = bars.map(b => b.high);
    const lows = bars.map(b => b.low);
    const volumes = bars.map(b => b.volume);
    const first = bars[0];
    const last = bars[bars.length - 1];
    return {
      success: true, bar_count: bars.length,
      period: { from: first.time, to: last.time },
      open: first.open, close: last.close,
      high: Math.max(...highs), low: Math.min(...lows),
      range: Math.round((Math.max(...highs) - Math.min(...lows)) * 100) / 100,
      change: Math.round((last.close - first.open) * 100) / 100,
      change_pct: Math.round(((last.close - first.open) / first.open) * 10000) / 100 + '%',
      avg_volume: Math.round(volumes.reduce((a, b) => a + b, 0) / volumes.length),
      last_5_bars: bars.slice(-5),
    };
  }

  return { success: true, bar_count: data.bars.length, total_available: data.total_bars, source: data.source, bars: data.bars };
}

export async function getIndicator({ entity_id }) {
  const data = await evaluate(`
    (function() {
      var api = ${CHART_API};
      var study = api.getStudyById(${safeString(entity_id)});
      if (!study) return { error: 'Study not found: ' + ${safeString(entity_id)} };
      var result = { name: null, inputs: null, visible: null };
      try { result.visible = study.isVisible(); } catch(e) {}
      try { result.inputs = study.getInputValues(); } catch(e) { result.inputs_error = e.message; }
      return result;
    })()
  `);

  if (data?.error) throw new Error(data.error);

  let inputs = data?.inputs;
  if (Array.isArray(inputs)) {
    inputs = inputs.filter(inp => {
      if (inp.id === 'text' && typeof inp.value === 'string' && inp.value.length > 200) return false;
      if (typeof inp.value === 'string' && inp.value.length > 500) return false;
      return true;
    });
  }
  return { success: true, entity_id, visible: data?.visible, inputs };
}

export async function getStrategyResults() {
  const results = await evaluate(`
    (function() {
      try {
        var chart = ${CHART_API}._chartWidget;
        var sources = chart.model().model().dataSources();
        var strat = null;
        for (var i = 0; i < sources.length; i++) {
          var s = sources[i];
          if (s.metaInfo && s.metaInfo().is_price_study === false && (s.reportData || s.performance)) { strat = s; break; }
        }
        if (!strat) return {metrics: {}, source: 'internal_api', error: 'No strategy found on chart. Add a strategy indicator first.'};
        var metrics = {};
        if (strat.reportData) {
          var rd = typeof strat.reportData === 'function' ? strat.reportData() : strat.reportData;
          if (rd && typeof rd === 'object') {
            if (typeof rd.value === 'function') rd = rd.value();
            if (rd) { var keys = Object.keys(rd); for (var k = 0; k < keys.length; k++) { var val = rd[keys[k]]; if (val !== null && val !== undefined && typeof val !== 'function') metrics[keys[k]] = val; } }
          }
        }
        if (Object.keys(metrics).length === 0 && strat.performance) {
          var perf = strat.performance();
          if (perf && typeof perf.value === 'function') perf = perf.value();
          if (perf && typeof perf === 'object') { var pkeys = Object.keys(perf); for (var p = 0; p < pkeys.length; p++) { var pval = perf[pkeys[p]]; if (pval !== null && pval !== undefined && typeof pval !== 'function') metrics[pkeys[p]] = pval; } }
        }
        return {metrics: metrics, source: 'internal_api'};
      } catch(e) { return {metrics: {}, source: 'internal_api', error: e.message}; }
    })()
  `);
  return { success: true, metric_count: Object.keys(results?.metrics || {}).length, source: results?.source, metrics: results?.metrics || {}, error: results?.error };
}

export async function getTrades({ max_trades } = {}) {
  const limit = Math.min(max_trades || 20, MAX_TRADES);
  const trades = await evaluate(`
    (function() {
      try {
        var chart = ${CHART_API}._chartWidget;
        var sources = chart.model().model().dataSources();
        var strat = null;
        for (var i = 0; i < sources.length; i++) {
          var s = sources[i];
          if (s.metaInfo && s.metaInfo().is_price_study === false && (s.ordersData || s.reportData)) { strat = s; break; }
        }
        if (!strat) return {trades: [], source: 'internal_api', error: 'No strategy found on chart.'};
        var orders = null;
        if (strat.ordersData) { orders = typeof strat.ordersData === 'function' ? strat.ordersData() : strat.ordersData; if (orders && typeof orders.value === 'function') orders = orders.value(); }
        if (!orders || !Array.isArray(orders)) {
          if (strat._orders) orders = strat._orders;
          else if (strat.tradesData) { orders = typeof strat.tradesData === 'function' ? strat.tradesData() : strat.tradesData; if (orders && typeof orders.value === 'function') orders = orders.value(); }
        }
        if (!orders || !Array.isArray(orders)) return {trades: [], source: 'internal_api', error: 'ordersData() returned non-array.'};
        var result = [];
        for (var t = 0; t < Math.min(orders.length, ${limit}); t++) {
          var o = orders[t];
          if (typeof o === 'object' && o !== null) {
            var trade = {};
            var okeys = Object.keys(o);
            for (var k = 0; k < okeys.length; k++) { var v = o[okeys[k]]; if (v !== null && v !== undefined && typeof v !== 'function' && typeof v !== 'object') trade[okeys[k]] = v; }
            result.push(trade);
          }
        }
        return {trades: result, source: 'internal_api'};
      } catch(e) { return {trades: [], source: 'internal_api', error: e.message}; }
    })()
  `);
  return { success: true, trade_count: trades?.trades?.length || 0, source: trades?.source, trades: trades?.trades || [], error: trades?.error };
}

export async function getEquity() {
  const equity = await evaluate(`
    (function() {
      try {
        var chart = ${CHART_API}._chartWidget;
        var sources = chart.model().model().dataSources();
        var strat = null;
        for (var i = 0; i < sources.length; i++) {
          var s = sources[i];
          if (s.metaInfo && s.metaInfo().is_price_study === false && (s.reportData || s.performance)) { strat = s; break; }
        }
        if (!strat) return {data: [], source: 'internal_api', error: 'No strategy found on chart.'};
        var data = [];
        if (strat.equityData) {
          var eq = typeof strat.equityData === 'function' ? strat.equityData() : strat.equityData;
          if (eq && typeof eq.value === 'function') eq = eq.value();
          if (Array.isArray(eq)) data = eq;
        }
        if (data.length === 0 && strat.bars) {
          var bars = typeof strat.bars === 'function' ? strat.bars() : strat.bars;
          if (bars && typeof bars.lastIndex === 'function') {
            var end = bars.lastIndex(); var start = bars.firstIndex();
            for (var i = start; i <= end; i++) { var v = bars.valueAt(i); if (v) data.push({time: v[0], equity: v[1], drawdown: v[2] || null}); }
          }
        }
        if (data.length === 0) {
          var perfData = {};
          if (strat.performance) {
            var perf = strat.performance();
            if (perf && typeof perf.value === 'function') perf = perf.value();
            if (perf && typeof perf === 'object') { var pkeys = Object.keys(perf); for (var p = 0; p < pkeys.length; p++) { if (/equity|drawdown|profit|net/i.test(pkeys[p])) perfData[pkeys[p]] = perf[pkeys[p]]; } }
          }
          if (Object.keys(perfData).length > 0) return {data: [], equity_summary: perfData, source: 'internal_api', note: 'Full equity curve not available via API; equity summary metrics returned instead.'};
        }
        return {data: data, source: 'internal_api'};
      } catch(e) { return {data: [], source: 'internal_api', error: e.message}; }
    })()
  `);
  return { success: true, data_points: equity?.data?.length || 0, source: equity?.source, data: equity?.data || [], equity_summary: equity?.equity_summary, note: equity?.note, error: equity?.error };
}

export async function getQuote({ symbol } = {}) {
  const data = await evaluate(`
    (function() {
      var api = ${CHART_API};
      var sym = ${safeString(symbol || '')};
      if (!sym) { try { sym = api.symbol(); } catch(e) {} }
      if (!sym) { try { sym = api.symbolExt().symbol; } catch(e) {} }
      var ext = {};
      try { ext = api.symbolExt() || {}; } catch(e) {}
      var bars = ${BARS_PATH};
      var quote = { symbol: sym };
      if (bars && typeof bars.lastIndex === 'function') {
        var last = bars.valueAt(bars.lastIndex());
        if (last) { quote.time = last[0]; quote.open = last[1]; quote.high = last[2]; quote.low = last[3]; quote.close = last[4]; quote.last = last[4]; quote.volume = last[5] || 0; }
      }
      try {
        var bidEl = document.querySelector('[class*="bid"] [class*="price"], [class*="dom-"] [class*="bid"]');
        var askEl = document.querySelector('[class*="ask"] [class*="price"], [class*="dom-"] [class*="ask"]');
        if (bidEl) quote.bid = parseFloat(bidEl.textContent.replace(/[^0-9.\\-]/g, ''));
        if (askEl) quote.ask = parseFloat(askEl.textContent.replace(/[^0-9.\\-]/g, ''));
      } catch(e) {}
      try {
        var hdr = document.querySelector('[class*="headerRow"] [class*="last-"]');
        if (hdr) { var hdrPrice = parseFloat(hdr.textContent.replace(/[^0-9.\\-]/g, '')); if (!isNaN(hdrPrice)) quote.header_price = hdrPrice; }
      } catch(e) {}
      if (ext.description) quote.description = ext.description;
      if (ext.exchange) quote.exchange = ext.exchange;
      if (ext.type) quote.type = ext.type;
      return quote;
    })()
  `);
  if (!data || (!data.last && !data.close)) throw new Error('Could not retrieve quote. The chart may still be loading.');
  return { success: true, ...data };
}

export async function getDepth() {
  const data = await evaluate(`
    (function() {
      var domPanel = document.querySelector('[class*="depth"]')
        || document.querySelector('[class*="orderBook"]')
        || document.querySelector('[class*="dom-"]')
        || document.querySelector('[class*="DOM"]')
        || document.querySelector('[data-name="dom"]');
      if (!domPanel) return { found: false, error: 'DOM / Depth of Market panel not found.' };
      var bids = [], asks = [];
      var rows = domPanel.querySelectorAll('[class*="row"], tr');
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        var priceEl = row.querySelector('[class*="price"]');
        var sizeEl = row.querySelector('[class*="size"], [class*="volume"], [class*="qty"]');
        if (!priceEl) continue;
        var price = parseFloat(priceEl.textContent.replace(/[^0-9.\\-]/g, ''));
        var size = sizeEl ? parseFloat(sizeEl.textContent.replace(/[^0-9.\\-]/g, '')) : 0;
        if (isNaN(price)) continue;
        var rowClass = row.className || '';
        var rowHTML = row.innerHTML || '';
        if (/bid|buy/i.test(rowClass) || /bid|buy/i.test(rowHTML)) bids.push({ price, size });
        else if (/ask|sell/i.test(rowClass) || /ask|sell/i.test(rowHTML)) asks.push({ price, size });
        else if (i < rows.length / 2) asks.push({ price, size });
        else bids.push({ price, size });
      }
      if (bids.length === 0 && asks.length === 0) {
        var cells = domPanel.querySelectorAll('[class*="cell"], td');
        var prices = [];
        cells.forEach(function(c) { var val = parseFloat(c.textContent.replace(/[^0-9.\\-]/g, '')); if (!isNaN(val) && val > 0) prices.push(val); });
        if (prices.length > 0) return { found: true, raw_values: prices.slice(0, 50), bids: [], asks: [], note: 'Could not classify bid/ask levels.' };
      }
      bids.sort(function(a, b) { return b.price - a.price; });
      asks.sort(function(a, b) { return a.price - b.price; });
      var spread = null;
      if (asks.length > 0 && bids.length > 0) spread = +(asks[0].price - bids[0].price).toFixed(6);
      return { found: true, bids: bids, asks: asks, spread: spread };
    })()
  `);

  if (!data || !data.found) throw new Error(data?.error || 'DOM panel not found.');
  return { success: true, bid_levels: data.bids?.length || 0, ask_levels: data.asks?.length || 0, spread: data.spread, bids: data.bids || [], asks: data.asks || [], raw_values: data.raw_values, note: data.note };
}

export async function getStudyValues() {
  const data = await evaluate(`
    (function() {
      var chart = window.TradingViewApi._activeChartWidgetWV.value()._chartWidget;
      var model = chart.model();
      var sources = model.model().dataSources();
      var results = [];
      for (var si = 0; si < sources.length; si++) {
        var s = sources[si];
        if (!s.metaInfo) continue;
        try {
          var meta = s.metaInfo();
          var name = meta.description || meta.shortDescription || '';
          if (!name) continue;
          var values = {};
          try {
            var dwv = s.dataWindowView();
            if (dwv) {
              var items = dwv.items();
              if (items) {
                for (var i = 0; i < items.length; i++) {
                  var item = items[i];
                  if (item._value && item._value !== '∅' && item._title) values[item._title] = item._value;
                }
              }
            }
          } catch(e) {}
          if (Object.keys(values).length > 0) results.push({ name: name, values: values });
        } catch(e) {}
      }
      return results;
    })()
  `);
  return { success: true, study_count: data?.length || 0, studies: data || [] };
}

export async function getStudyHistory({
  study_filter,
  entity_id,
  from,
  to,
  count,
  visible_only,
  include_hidden_plots,
  include_plot_types,
  raw,
  _deps,
} = {}) {
  const requestedCount = count == null ? 100 : Number(count);
  if (!Number.isFinite(requestedCount) || requestedCount < 1) {
    throw new Error(`count must be a number from 1 to ${MAX_STUDY_HISTORY_BARS}`);
  }
  const limit = Math.min(Math.floor(requestedCount), MAX_STUDY_HISTORY_BARS);
  const plotTypes = Array.isArray(include_plot_types) ? include_plot_types : [];
  const evaluateFn = _deps?.evaluate || evaluate;
  const data = await evaluateFn(`
    (function() {
      var filter = ${safeString(study_filter || '')}.toLowerCase();
      var entityId = ${safeString(entity_id || '')};
      var fromInput = ${from == null ? 'null' : safeString(from)};
      var toInput = ${to == null ? 'null' : safeString(to)};
      var limit = ${limit};
      var visibleOnly = ${visible_only === false ? 'false' : 'true'};
      var includeHidden = ${include_hidden_plots ? 'true' : 'false'};
      var includeRaw = ${raw ? 'true' : 'false'};
      var includeTypes = ${JSON.stringify(plotTypes)};
      var chartApi = ${CHART_API};
      var chart = chartApi._chartWidget;
      var bars = ${BARS_PATH};

      function toUnixSeconds(value) {
        if (value == null || value === '') return null;
        if (typeof value === 'number') return value >= 100000000000 ? Math.floor(value / 1000) : Math.floor(value);
        var str = String(value);
        if (/^\\d+$/.test(str)) {
          var n = Number(str);
          return n >= 100000000000 ? Math.floor(n / 1000) : Math.floor(n);
        }
        var parsed = Date.parse(str);
        return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
      }

      function normalizeValue(value) {
        if (value == null) return null;
        if (typeof value === 'number') return Number.isFinite(value) ? value : null;
        if (typeof value === 'string' || typeof value === 'boolean') return value;
        if (Array.isArray(value)) {
          return value.map(normalizeValue).filter(function(v) { return v !== null; });
        }
        if (typeof value === 'object') {
          if ('value' in value) return normalizeValue(value.value);
          if ('_value' in value) return normalizeValue(value._value);
          if ('price' in value) return normalizeValue(value.price);
        }
        return null;
      }

      function getSourceId(source) {
        try {
          if (typeof source.id === 'function') return source.id();
          if (source.id != null) return source.id;
          if (source._id != null) return source._id;
        } catch(e) {}
        return null;
      }

      function getStudyApiById(id) {
        if (!id) return null;
        try { return chartApi.getStudyById(id); } catch(e) { return null; }
      }

      function isSourceVisible(source, id) {
        try {
          if (typeof source.isVisible === 'function') return !!source.isVisible();
        } catch(e) {}
        var apiStudy = getStudyApiById(id);
        try {
          if (apiStudy && typeof apiStudy.isVisible === 'function') return !!apiStudy.isVisible();
        } catch(e) {}
        return true;
      }

      function getDataContainer(source) {
        try {
          if (typeof source.data === 'function') {
            var d = source.data();
            if (d) return d;
          }
        } catch(e) {}
        try {
          if (source._data) return source._data;
        } catch(e) {}
        return null;
      }

      function getRow(container, index) {
        if (!container) return null;
        try {
          if (typeof container.valueAt === 'function') return container.valueAt(index);
        } catch(e) {}
        try {
          if (container._items && typeof container._items.get === 'function') {
            var item = container._items.get(index);
            return item && item.value != null ? item.value : item;
          }
        } catch(e) {}
        return null;
      }

      function getPlotFunction(container, plotId) {
        try {
          if (container && container._plotFunctions && typeof container._plotFunctions.get === 'function') {
            return container._plotFunctions.get(plotId);
          }
        } catch(e) {}
        return null;
      }

      function getPlotValue(container, row, plot, fallbackIndex) {
        if (!row) return null;
        var id = plot.id || plot.target || plot.title || ('plot_' + fallbackIndex);
        var fn = getPlotFunction(container, id);
        if (typeof fn === 'function') {
          try { return normalizeValue(fn(row)); } catch(e) {}
        }
        if (row && typeof row === 'object' && !Array.isArray(row)) {
          if (id in row) return normalizeValue(row[id]);
          if (plot.target && plot.target in row) return normalizeValue(row[plot.target]);
          if (plot.title && plot.title in row) return normalizeValue(row[plot.title]);
        }
        if (Array.isArray(row)) {
          var idx = plot.index;
          if (idx == null && plot.plottype != null) idx = fallbackIndex + 1;
          if (idx != null && row[idx] !== undefined) return normalizeValue(row[idx]);
          if (row[fallbackIndex + 1] !== undefined) return normalizeValue(row[fallbackIndex + 1]);
        }
        return null;
      }

      function uniqueName(base, used) {
        var name = base || 'value';
        var out = name;
        var n = 2;
        while (used[out]) {
          out = name + ' ' + n;
          n++;
        }
        used[out] = true;
        return out;
      }

      function buildPlots(meta) {
        var plots = Array.isArray(meta.plots) ? meta.plots : [];
        var styles = meta.styles || {};
        var defaultStyles = meta.defaults && meta.defaults.styles ? meta.defaults.styles : {};
        var used = {};
        return plots.map(function(plot, i) {
          var id = plot.id || plot.target || ('plot_' + i);
          var style = styles[id] || defaultStyles[id] || {};
          var title = plot.title || plot.name || style.title || style.name || id;
          return {
            id: id,
            title: uniqueName(title, used),
            type: plot.type || plot.plottype || null,
            target: plot.target || null,
            index: plot.index != null ? plot.index : null,
            raw_index: plot.index != null ? plot.index : null,
          };
        });
      }

      function shouldIncludePlot(plot) {
        if (includeTypes.length > 0 && includeTypes.indexOf(String(plot.type)) === -1) return false;
        if (includeHidden) return true;
        if (!plot.type) return true;
        return !/colorer/i.test(String(plot.type));
      }

      if (!bars || typeof bars.firstIndex !== 'function' || typeof bars.lastIndex !== 'function') {
        return { error: 'Main chart bars are not available yet.' };
      }

      var first = bars.firstIndex();
      var last = bars.lastIndex();
      if (!Number.isFinite(first) || !Number.isFinite(last) || first > last) {
        return { error: 'Chart bars are not loaded yet.' };
      }
      var loadedFromBar = bars.valueAt(first);
      var loadedToBar = bars.valueAt(last);
      var loadedFrom = loadedFromBar ? loadedFromBar[0] : null;
      var loadedTo = loadedToBar ? loadedToBar[0] : null;
      var fromTime = toUnixSeconds(fromInput);
      var toTime = toUnixSeconds(toInput);
      if (fromInput != null && fromTime == null) return { error: 'Invalid from date/time: ' + fromInput };
      if (toInput != null && toTime == null) return { error: 'Invalid to date/time: ' + toInput };
      if (fromTime != null && toTime != null && fromTime > toTime) return { error: 'from must be before to.' };
      var rangeClipped = (fromTime != null && loadedFrom != null && fromTime < loadedFrom) || (toTime != null && loadedTo != null && toTime > loadedTo);

      var start = Math.max(first, last - limit + 1);
      var end = last;
      if (fromTime != null || toTime != null) {
        start = null;
        end = null;
        for (var bi = first; bi <= last; bi++) {
          var bv = bars.valueAt(bi);
          if (!bv) continue;
          var t = bv[0];
          if (fromTime != null && t < fromTime) continue;
          if (toTime != null && t > toTime) continue;
          if (start == null) start = bi;
          end = bi;
        }
        if (start == null || end == null) {
          return {
            studies: [],
            bar_count: 0,
            source: 'study_data',
            loaded_range: {
              from_index: first,
              to_index: last,
              from_time: loadedFrom,
              to_time: loadedTo
            },
            note: 'No loaded bars matched the requested date range.'
          };
        }
        if ((end - start + 1) > limit) start = end - limit + 1;
      }

      var barRows = [];
      for (var i = start; i <= end; i++) {
        var bar = bars.valueAt(i);
        if (bar) barRows.push({ index: i, time: bar[0] });
      }

      var sources = chart.model().model().dataSources();
      var allStudies = [];
      try { allStudies = chartApi.getAllStudies ? chartApi.getAllStudies() : []; } catch(e) {}
      var studyNamesById = {};
      for (var asi = 0; asi < allStudies.length; asi++) {
        if (allStudies[asi] && allStudies[asi].id) studyNamesById[allStudies[asi].id] = allStudies[asi].name || allStudies[asi].title || '';
      }

      var studies = [];
      var matchedStudies = 0;
      var unreadableStudies = 0;
      for (var si = 0; si < sources.length; si++) {
        var source = sources[si];
        if (!source || !source.metaInfo) continue;
        try {
          var meta = source.metaInfo();
          var id = getSourceId(source);
          var name = meta.description || meta.shortDescription || studyNamesById[id] || '';
          if (!name) continue;
          if (entityId && String(id) !== entityId) continue;
          if (filter && name.toLowerCase().indexOf(filter) === -1) continue;
          matchedStudies++;
          var visible = isSourceVisible(source, id);
          if (visibleOnly && !visible) continue;
          var container = getDataContainer(source);
          if (!container) { unreadableStudies++; continue; }
          var plots = buildPlots(meta).filter(shouldIncludePlot);
          if (plots.length === 0) { unreadableStudies++; continue; }

          var rows = [];
          for (var bri = 0; bri < barRows.length; bri++) {
            var br = barRows[bri];
            var row = getRow(container, br.index);
            if (!row) continue;
            var values = {};
            var nonNull = 0;
            for (var pi = 0; pi < plots.length; pi++) {
              var plot = plots[pi];
              var val = getPlotValue(container, row, plot, pi);
              if (val !== null && !(Array.isArray(val) && val.length === 0)) {
                values[plot.title] = val;
                nonNull++;
              }
            }
            if (nonNull > 0 || includeRaw) {
              var outRow = { time: br.time, bar_index: br.index, values: values };
              if (includeRaw) outRow.raw = normalizeValue(row);
              rows.push(outRow);
            }
          }

          if (rows.length > 0) {
            studies.push({
              id: id,
              name: name,
              visible: visible,
              plot_count: plots.length,
              plots: plots,
              bar_count: rows.length,
              bars: rows,
            });
          }
        } catch(e) {}
      }

      if (entityId && matchedStudies === 0) return { error: 'Study not found: ' + entityId };
      if (entityId && matchedStudies > 0 && studies.length === 0 && unreadableStudies > 0) {
        return { error: 'Study data is not readable for this indicator: ' + entityId };
      }

      return {
        studies: studies,
        study_count: studies.length,
        bar_count: barRows.length,
        source: 'study_data',
        range_clipped: rangeClipped,
        note: rangeClipped ? 'Requested date range extends outside currently loaded chart history; returned only loaded bars.' : null,
        range: {
          from_index: start,
          to_index: end,
          from_time: barRows.length ? barRows[0].time : null,
          to_time: barRows.length ? barRows[barRows.length - 1].time : null
        },
        loaded_range: {
          from_index: first,
          to_index: last,
          from_time: loadedFrom,
          to_time: loadedTo
        }
      };
    })()
  `);

  if (data?.error) throw new Error(data.error);
  return {
    success: true,
    requested: {
      study_filter: study_filter || null,
      entity_id: entity_id || null,
      from: from ?? null,
      to: to ?? null,
      count: limit,
      visible_only: visible_only !== false,
      include_hidden_plots: !!include_hidden_plots,
      include_plot_types: plotTypes,
      raw: !!raw,
    },
    ...data,
  };
}

export async function getPineLines({ study_filter, verbose } = {}) {
  const filter = study_filter || '';
  const raw = await evaluate(buildGraphicsJS('dwglines', 'lines', filter));
  if (!raw || raw.length === 0) return { success: true, study_count: 0, studies: [] };

  const studies = raw.map(s => {
    const hLevels = [];
    const seen = {};
    const allLines = [];
    for (const item of s.items) {
      const v = item.raw;
      const y1 = v.y1 != null ? Math.round(v.y1 * 100) / 100 : null;
      const y2 = v.y2 != null ? Math.round(v.y2 * 100) / 100 : null;
      if (verbose) allLines.push({ id: item.id, y1, y2, x1: v.x1, x2: v.x2, horizontal: v.y1 === v.y2, style: v.st, width: v.w, color: v.ci });
      if (y1 != null && v.y1 === v.y2 && !seen[y1]) { hLevels.push(y1); seen[y1] = true; }
    }
    hLevels.sort((a, b) => b - a);
    const result = { name: s.name, total_lines: s.count, horizontal_levels: hLevels };
    if (verbose) result.all_lines = allLines;
    return result;
  });
  return { success: true, study_count: studies.length, studies };
}

export async function getPineLabels({ study_filter, max_labels, verbose } = {}) {
  const filter = study_filter || '';
  const raw = await evaluate(buildGraphicsJS('dwglabels', 'labels', filter));
  if (!raw || raw.length === 0) return { success: true, study_count: 0, studies: [] };

  const limit = max_labels || 50;
  const studies = raw.map(s => {
    let labels = s.items.map(item => {
      const v = item.raw;
      const text = v.t || '';
      const price = v.y != null ? Math.round(v.y * 100) / 100 : null;
      if (verbose) return { id: item.id, text, price, x: v.x, yloc: v.yl, size: v.sz, textColor: v.tci, color: v.ci };
      return { text, price };
    }).filter(l => l.text || l.price != null);
    if (labels.length > limit) labels = labels.slice(-limit);
    return { name: s.name, total_labels: s.count, showing: labels.length, labels };
  });
  return { success: true, study_count: studies.length, studies };
}

export async function getPineTables({ study_filter } = {}) {
  const filter = study_filter || '';
  const raw = await evaluate(buildGraphicsJS('dwgtablecells', 'tableCells', filter));
  if (!raw || raw.length === 0) return { success: true, study_count: 0, studies: [] };

  const studies = raw.map(s => {
    const tables = {};
    for (const item of s.items) {
      const v = item.raw;
      const tid = v.tid || 0;
      if (!tables[tid]) tables[tid] = {};
      if (!tables[tid][v.row]) tables[tid][v.row] = {};
      tables[tid][v.row][v.col] = v.t || '';
    }
    const tableList = Object.entries(tables).map(([tid, rows]) => {
      const rowNums = Object.keys(rows).map(Number).sort((a, b) => a - b);
      const formatted = rowNums.map(rn => {
        const cols = rows[rn];
        const colNums = Object.keys(cols).map(Number).sort((a, b) => a - b);
        return colNums.map(cn => cols[cn]).filter(Boolean).join(' | ');
      }).filter(Boolean);
      return { rows: formatted };
    });
    return { name: s.name, tables: tableList };
  });
  return { success: true, study_count: studies.length, studies };
}

export async function getPineBoxes({ study_filter, verbose } = {}) {
  const filter = study_filter || '';
  const raw = await evaluate(buildGraphicsJS('dwgboxes', 'boxes', filter));
  if (!raw || raw.length === 0) return { success: true, study_count: 0, studies: [] };

  const studies = raw.map(s => {
    const zones = [];
    const seen = {};
    const allBoxes = [];
    for (const item of s.items) {
      const v = item.raw;
      const high = v.y1 != null && v.y2 != null ? Math.round(Math.max(v.y1, v.y2) * 100) / 100 : null;
      const low = v.y1 != null && v.y2 != null ? Math.round(Math.min(v.y1, v.y2) * 100) / 100 : null;
      if (verbose) allBoxes.push({ id: item.id, high, low, x1: v.x1, x2: v.x2, borderColor: v.c, bgColor: v.bc });
      if (high != null && low != null) { const key = high + ':' + low; if (!seen[key]) { zones.push({ high, low }); seen[key] = true; } }
    }
    zones.sort((a, b) => b.high - a.high);
    const result = { name: s.name, total_boxes: s.count, zones };
    if (verbose) result.all_boxes = allBoxes;
    return result;
  });
  return { success: true, study_count: studies.length, studies };
}

function roundPrice(value) {
  return value != null ? Math.round(value * 100) / 100 : null;
}

function priceKey(value) {
  return roundPrice(value).toFixed(2);
}

export function groupOrderBlockZones(boxes) {
  const zoneMap = new Map();
  for (const box of boxes || []) {
    if (box.high == null || box.low == null) continue;
    const high = roundPrice(Math.max(box.high, box.low));
    const low = roundPrice(Math.min(box.high, box.low));
    if (high == null || low == null || high <= low) continue;
    const key = `${priceKey(high)}:${priceKey(low)}`;
    if (!zoneMap.has(key)) {
      zoneMap.set(key, {
        high,
        low,
        boxes: [],
        x1_values: [],
        x2_values: [],
        bg_colors: [],
        border_colors: [],
      });
    }
    const zone = zoneMap.get(key);
    zone.boxes.push(box.id);
    if (box.x1 != null) zone.x1_values.push(box.x1);
    if (box.x2 != null) zone.x2_values.push(box.x2);
    if (box.bgColor != null && !zone.bg_colors.includes(box.bgColor)) zone.bg_colors.push(box.bgColor);
    if (box.borderColor != null && !zone.border_colors.includes(box.borderColor)) zone.border_colors.push(box.borderColor);
  }

  const zones = [...zoneMap.values()];
  const findZone = (high, low) => zoneMap.get(`${priceKey(high)}:${priceKey(low)}`);
  const blocks = [];
  const seen = new Set();

  for (const full of zones) {
    let best = null;
    for (const upper of zones) {
      if (priceKey(upper.high) !== priceKey(full.high)) continue;
      if (upper.low <= full.low || upper.low >= full.high) continue;
      const middle = upper.low;
      const lower = findZone(middle, full.low);
      if (!lower) continue;
      const midpoint = roundPrice((full.high + full.low) / 2);
      const distance = Math.abs(middle - midpoint);
      if (!best || distance < best.distance) best = { middle, upper, lower, distance };
    }
    if (!best) continue;
    const key = `${priceKey(full.high)}:${priceKey(best.middle)}:${priceKey(full.low)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const x1Values = [...full.x1_values, ...best.upper.x1_values, ...best.lower.x1_values];
    const x2Values = [...full.x2_values, ...best.upper.x2_values, ...best.lower.x2_values];
    blocks.push({
      high: full.high,
      middle: roundPrice(best.middle),
      low: full.low,
      height: roundPrice(full.high - full.low),
      upper: { high: best.upper.high, low: best.upper.low },
      lower: { high: best.lower.high, low: best.lower.low },
      x1: x1Values.length ? Math.min(...x1Values) : null,
      x2: x2Values.length ? Math.max(...x2Values) : null,
      box_ids: {
        full: full.boxes,
        upper: best.upper.boxes,
        lower: best.lower.boxes,
      },
      colors: {
        full_bg: full.bg_colors,
        upper_bg: best.upper.bg_colors,
        lower_bg: best.lower.bg_colors,
        full_border: full.border_colors,
      },
    });
  }

  blocks.sort((a, b) => b.high - a.high);
  return blocks;
}

export async function getPineOrderBlocks({ study_filter, verbose } = {}) {
  const filter = study_filter || '';
  const raw = await evaluate(buildGraphicsJS('dwgboxes', 'boxes', filter));
  if (!raw || raw.length === 0) return { success: true, study_count: 0, studies: [] };

  const studies = raw.map(s => {
    const allBoxes = [];
    for (const item of s.items) {
      const v = item.raw;
      const high = v.y1 != null && v.y2 != null ? roundPrice(Math.max(v.y1, v.y2)) : null;
      const low = v.y1 != null && v.y2 != null ? roundPrice(Math.min(v.y1, v.y2)) : null;
      if (high == null || low == null) continue;
      allBoxes.push({
        id: item.id,
        high,
        low,
        x1: v.x1,
        x2: v.x2,
        borderColor: v.c,
        bgColor: v.bc,
      });
    }
    const orderBlocks = groupOrderBlockZones(allBoxes);
    const result = { name: s.name, total_boxes: s.count, order_block_count: orderBlocks.length, order_blocks: orderBlocks };
    if (verbose) result.source_boxes = allBoxes;
    return result;
  }).filter(s => s.order_block_count > 0 || verbose);

  return { success: true, study_count: studies.length, studies };
}
