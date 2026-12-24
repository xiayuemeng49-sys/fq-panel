/* 浏览器端静态只读适配器：v5.3.4 主看板（实时筛选 + 五态分布 + 账本曲线 + 分联赛 CLV） */
(function () {
  const _origFetch = window.fetch.bind(window);
  const _memCache = new Map();

  function _jsonResp(obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  async function _loadStaticJson(relPath) {
    if (_memCache.has(relPath)) return _memCache.get(relPath);
    const r = await _origFetch(relPath, { cache: 'no-store' });
    if (!r.ok) throw new Error('静态数据未找到: ' + relPath);
    const d = await r.json();
    _memCache.set(relPath, d);
    return d;
  }

  function _calcStats(arr) {
    const dist = { win: 0, half_win: 0, push: 0, half_loss: 0, loss: 0 };
    const settled = arr.filter(x => x.outcome !== 'open');
    const open = arr.filter(x => x.outcome === 'open');
    for (const x of settled) if (dist[x.outcome] != null) dist[x.outcome]++;
    const nSet = settled.length;
    let pnlU = 0, pnlP = 0, clvSum = 0, clvN = 0;
    let cum = 0, pk = 0, mdd = 0, cEq = 1, cPk = 1, cMdd = 0;
    // settled 需按时间升序算回撤与复利
    const asc = [...settled].reverse();
    const byKo = [];
    for (const x of asc) {
      const pu = Number(x.pnl_unit || 0), pp = Number(x.pnl_pct || 0);
      pnlU += pu; pnlP += pp;
      if (x.clv_pct != null) { clvSum += Number(x.clv_pct); clvN++; }
      cum += pp; pk = Math.max(pk, cum); mdd = Math.max(mdd, pk - cum);
      const tk = String(x.match_time || x.placed_at || '').slice(0, 16);
      if (byKo.length && byKo[byKo.length - 1][0] === tk) byKo[byKo.length - 1][1].push(x);
      else byKo.push([tk, [x]]);
    }
    for (const [, batch] of byKo) {
      let delta = 0;
      for (const x of batch) delta += cEq * (Number(x.kelly_pct || 0) / 100) * Number(x.pnl_unit || 0);
      cEq = Math.max(0, cEq + delta);
      cPk = Math.max(cPk, cEq);
      if (cPk > 1e-12) cMdd = Math.max(cMdd, (cPk - cEq) / cPk * 100);
    }
    const tierCounts = { '1.0': 0, '1.5': 0, '2.0': 0 };
    for (const x of arr) {
      const kp = Number(x.kelly_pct || 0);
      if (kp >= 1.99) tierCounts['2.0']++;
      else if (kp >= 1.49) tierCounts['1.5']++;
      else if (kp > 0) tierCounts['1.0']++;
    }
    const distPct = {};
    for (const k of Object.keys(dist)) distPct[k] = nSet > 0 ? +(dist[k] / nSet * 100).toFixed(1) : 0;
    return {
      total: arr.length, settled: nSet, open: open.length,
      open_stake_pct: +open.reduce((s, x) => s + Number(x.kelly_pct || 0), 0).toFixed(2),
      tier_counts: tierCounts,
      reversals: arr.filter(x => x.reversal).length,
      dist, dist_pct: distPct,
      flat_roi_pct: nSet > 0 ? +(pnlU / nSet * 100).toFixed(2) : null,
      total_pnl_unit: +pnlU.toFixed(3),
      total_pnl_pct: +pnlP.toFixed(2),
      comp_ret_pct: +((cEq - 1) * 100).toFixed(2),
      comp_dd_pct: +cMdd.toFixed(2),
      max_dd_pct: +mdd.toFixed(2),
      avg_clv_pct: clvN > 0 ? +(clvSum / clvN).toFixed(2) : null,
    };
  }

  window.fetch = async function (input, init) {
    const urlStr = typeof input === 'string' ? input : (input && input.url) || '';
    const m = urlStr.match(/(?:^|\/)api\/([^?#]+)(?:\?(.*))?$/);
    if (!m) return _origFetch(input, init);
    const ep = m[1];
    const params = new URLSearchParams(m[2] || '');
    try {
      if (ep === 'overview') return _jsonResp(await _loadStaticJson('data/overview.json'));
      if (ep === 'live_ledger') return _jsonResp(await _loadStaticJson('data/live_ledger.json'));
      if (ep === 'radar_feed') {
        const base = await _loadStaticJson('data/radar_feed.json');
        const allItems = base.items || [];
        const fk = (params.get('filter') || 'all').toLowerCase();
        const mk = (params.get('mkt') || 'all').toLowerCase();
        const sg = (params.get('stage') || 'all').toLowerCase();
        const mo = (params.get('month') || 'all').trim();
        const q = (params.get('q') || '').trim().toLowerCase();
        const lim = Math.max(1, Math.min(1000, Number(params.get('limit') || 300)));
        const filtered = allItems.filter(it => {
          if (fk === 'v52s' && it.grade !== 'V52-S') return false;
          if (fk === 'v52a' && it.grade !== 'V52-A') return false;
          if (fk === 'open' && it.outcome !== 'open') return false;
          if (fk === 'settled' && it.outcome === 'open') return false;
          if (fk === 'reversal' && !it.reversal) return false;
          if ((mk === 'asia' || mk === 'ou') && it.mkt !== mk) return false;
          if ((sg === 'early' || sg === 'mid' || sg === 'late') && it.stage_group !== sg) return false;
          if (mo && mo.toLowerCase() !== 'all' && !String(it.match_time || it.placed_at || '').startsWith(mo)) return false;
          if (q) {
            const hay = `${it.mid} ${it.match_time} ${it.league} ${it.home_team} ${it.away_team} ${it.pick_str} ${it.rec_book} ${it.grade}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
        const st = Object.assign({}, base.stats || {}, _calcStats(filtered));
        return _jsonResp(Object.assign({}, base, { stats: st, items: filtered.slice(0, lim) }));
      }
      return _jsonResp({ error: '静态公开模式已禁用该操作' }, 403);
    } catch (e) {
      return _jsonResp({ error: String(e && e.message ? e.message : e) }, 400);
    }
  };
})();
