/* 浏览器端静态只读适配器：v5.3.4 主看板（实时筛选 + 五态分布 + 账本曲线 + 分联赛 CLV） */
(function () {
  const _origFetch = window.fetch.bind(window);
  const _memCache = new Map();
  const _inflight = new Map();
  const STATIC_TTL_MS = 45 * 1000;

  function _jsonResp(obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  async function _loadStaticJson(relPath, opts) {
    const force = Boolean(opts && opts.force);
    const ttlMs = (opts && Number.isFinite(opts.ttlMs)) ? opts.ttlMs : STATIC_TTL_MS;
    const now = Date.now();
    const hit = _memCache.get(relPath);
    if (!force && hit && (now - hit.ts) < ttlMs) return hit.data;
    if (!force && _inflight.has(relPath)) return _inflight.get(relPath);
    const sep = relPath.includes('?') ? '&' : '?';
    const url = `${relPath}${sep}_ts=${now}`;
    const p = _origFetch(url, { cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw new Error('静态数据未找到: ' + relPath);
        const d = await r.json();
        _memCache.set(relPath, { data: d, ts: Date.now() });
        return d;
      })
      .catch((err) => {
        if (hit) return hit.data;
        throw err;
      })
      .finally(() => {
        _inflight.delete(relPath);
      });
    _inflight.set(relPath, p);
    return p;
  }

  function _parseLocalTs(s) {
    if (!s) return null;
    const m = String(s).trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return null;
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
    return Number.isNaN(dt.getTime()) ? null : dt.getTime();
  }

  function _enrichDaemonFreshness(dm) {
    const out = Object.assign({}, dm || {});
    const now = Date.now();
    const endTs = _parseLocalTs(out.last_cycle_end);
    if (endTs != null && now >= endTs) {
      out.last_update_age_min = +((now - endTs) / 60000).toFixed(1);
    }
    const nextTs = _parseLocalTs(out.next_cycle_at);
    const ivMin = Math.max(10, Number(out.interval_min || 15));
    if (out.running && nextTs != null) {
      const overdueMin = (now - nextTs) / 60000;
      if (overdueMin > ivMin) {
        out.running = false;
        out.status = 'stale';
        out.stale = true;
        out.stale_minutes = +overdueMin.toFixed(1);
      }
    }
    return out;
  }

  function _calcStats(arr) {
    const dist = { win: 0, half_win: 0, push: 0, half_loss: 0, loss: 0 };
    const settled = arr.filter(x => x.outcome !== 'open').sort((a, b) => {
      const ta = String(a.match_time || a.placed_at || '').slice(0, 16);
      const tb = String(b.match_time || b.placed_at || '').slice(0, 16);
      if (ta !== tb) return ta < tb ? -1 : 1;
      return Number(a.id || 0) - Number(b.id || 0);
    });
    const open = arr.filter(x => x.outcome === 'open');
    for (const x of settled) if (dist[x.outcome] != null) dist[x.outcome]++;
    const nSet = settled.length;
    let pnlU = 0, pnlP = 0, clvSum = 0, clvN = 0;
    let cum = 0, pk = 0, mdd = 0, cEq = 1, cPk = 1, cMdd = 0;
    const byKo = [];
    for (const x of settled) {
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

  const STAKE_MODE_LABELS = {
    tier: '实盘三档 1.0/1.5/2.0%',
    two_tier: '两档精选 1.0/1.5%',
    flat_10: '纯平注 1.0%',
    flat_05: '纯平注 0.5%',
    flat_15: '纯平注 1.5%',
  };

  function _effStake(origPct, smode) {
    const kp = Number(origPct || 0);
    if (smode === 'flat_05') return { pct: 0.5, lbl: '纯平注 0.5%' };
    if (smode === 'flat_10') return { pct: 1.0, lbl: '纯平注 1.0%' };
    if (smode === 'flat_15') return { pct: 1.5, lbl: '纯平注 1.5%' };
    if (smode === 'two_tier') return kp >= 1.49 ? { pct: 1.5, lbl: '两档·核心' } : { pct: 1.0, lbl: '两档·常规' };
    return { pct: kp, lbl: kp >= 1.99 ? '顶级档' : (kp >= 1.49 ? '强档' : '标准档') };
  }

  function _parseDayMs(s) {
    const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  function _recalcLedgerForStakeMode(base, smode) {
    if (!smode || smode === 'tier' || !base || !Array.isArray(base.curve)) return base;
    const out = JSON.parse(JSON.stringify(base));
    const curve = out.curve || [];
    let cumPct = 0, cumExp = 0, peak = 0, maxDd = 0;
    let cEq = 1, cPk = 1, cMdd = 0, stakeSum = 0;
    let compPeakDayMs = null, maxUwDays = 0;
    const byKo = [];
    for (const c of curve) {
      const tk = String(c.time || c.date || '').slice(0, 16);
      if (byKo.length && byKo[byKo.length - 1][0] === tk) byKo[byKo.length - 1][1].push(c);
      else byKo.push([tk, [c]]);
    }
    const monthBuckets = new Map();
    const leagueBuckets = new Map();
    const tierPnlPct = { '1.0': 0, '1.5': 0, '2.0': 0 };
    for (const [tk, batch] of byKo) {
      const startEq = cEq;
      let batchDelta = 0;
      for (const c of batch) {
        const st = _effStake(c.stake_pct, smode);
        const pu = Number(c.pnl_unit || 0);
        batchDelta += startEq * (st.pct / 100) * pu;
      }
      const eqAfter = Math.max(0, startEq + batchDelta);
      const dayMs = _parseDayMs(tk || (batch[0] && batch[0].date));
      if (eqAfter >= cPk) {
        cPk = eqAfter;
        if (dayMs != null) compPeakDayMs = dayMs;
      } else if (compPeakDayMs != null && dayMs != null) {
        const uw = Math.floor((dayMs - compPeakDayMs) / 86400000);
        if (uw > maxUwDays) maxUwDays = uw;
      }
      const ddBatch = cPk > 1e-12 ? (cPk - eqAfter) / cPk * 100 : 0;
      cMdd = Math.max(cMdd, ddBatch);
      let runEq = startEq;
      for (const c of batch) {
        const origSt = Number(c.stake_pct || 0);
        const origTk = origSt >= 1.99 ? '2.0' : (origSt >= 1.49 ? '1.5' : '1.0');
        const st = _effStake(origSt, smode);
        const pu = Number(c.pnl_unit || 0);
        const pp = st.pct * pu;
        const scale = origSt > 1e-9 ? (st.pct / origSt) : 1;
        const ep = Number(c.exp_pct || 0) * scale;
        stakeSum += st.pct;
        cumPct += pp;
        cumExp += ep;
        peak = Math.max(peak, cumPct);
        const dd = peak - cumPct;
        maxDd = Math.max(maxDd, dd);
        runEq = Math.max(0, runEq + startEq * (st.pct / 100) * pu);
        c.stake_pct = st.pct;
        c.stake_tier = st.lbl;
        c.pnl_pct = +pp.toFixed(4);
        c.exp_pct = +ep.toFixed(4);
        c.cum_pct = +cumPct.toFixed(4);
        c.comp_pct = +((runEq - 1) * 100).toFixed(4);
        c.cum_exp_pct = +cumExp.toFixed(4);
        c.dd_pct = +dd.toFixed(4);
        c.comp_dd_pct = +ddBatch.toFixed(4);
        tierPnlPct[origTk] += pp;
        const ym = String(c.time || c.date || '').slice(0, 7) || '未知';
        if (!monthBuckets.has(ym)) monthBuckets.set(ym, []);
        monthBuckets.get(ym).push({ st: st.pct, pu, pp });
        const lg = String(c.league || '未分类联赛').trim() || '未分类联赛';
        leagueBuckets.set(lg, (leagueBuckets.get(lg) || 0) + pp);
      }
      cEq = eqAfter;
    }

    if (Array.isArray(out.tier_stats)) {
      for (const ts of out.tier_stats) {
        if (ts && ts.tier != null && tierPnlPct[String(ts.tier)] != null) {
          ts.pnl_pct = +tierPnlPct[String(ts.tier)].toFixed(2);
        }
      }
    }
    if (Array.isArray(out.monthly)) {
      for (const m of out.monthly) {
        const arrM = monthBuckets.get(m.month) || [];
        let spM = 0, eqM = 1, pkM = 1, mddM = 0;
        for (const x of arrM) {
          spM += x.pp;
          eqM = Math.max(0, eqM * (1 + (x.st / 100) * x.pu));
          if (eqM > pkM) pkM = eqM;
          if (pkM > 1e-12) mddM = Math.max(mddM, (pkM - eqM) / pkM * 100);
        }
        m.simple_pct = +spM.toFixed(2);
        m.comp_pct = +((eqM - 1) * 100).toFixed(2);
        m.max_dd_pct = +mddM.toFixed(2);
      }
    }
    if (Array.isArray(out.league_stats)) {
      for (const lg of out.league_stats) {
        const key = String(lg.league || '未分类联赛').trim() || '未分类联赛';
        if (leagueBuckets.has(key)) lg.simple_pct = +leagueBuckets.get(key).toFixed(2);
      }
      out.league_stats.sort((a, b) => (Number(b.settled || 0) - Number(a.settled || 0)) || (Number(b.simple_pct || 0) - Number(a.simple_pct || 0)) || String(a.league || '').localeCompare(String(b.league || '')));
    }
    if (Array.isArray(out.rows)) {
      for (const r of out.rows) {
        const st = _effStake(r.actual_stake_pct || r.rec_kelly_pct, smode);
        r.actual_stake_pct = +st.pct.toFixed(2);
        r.effective_stake_label = st.lbl;
        if (r.realized_pnl_unit != null) {
          r.realized_pnl_pct = +(st.pct * Number(r.realized_pnl_unit || 0)).toFixed(4);
        }
      }
    }

    const s = out.summary || {};
    const compRet = (cEq - 1) * 100;
    s.stake_mode = smode;
    s.stake_mode_label = STAKE_MODE_LABELS[smode] || smode;
    s.total_pnl_pct = +cumPct.toFixed(4);
    s.comp_return_pct = +compRet.toFixed(2);
    s.comp_max_dd_pct = +cMdd.toFixed(2);
    s.max_dd_pct = +maxDd.toFixed(4);
    s.max_uw_days = maxUwDays;
    s.comp_calmar = cMdd > 1e-6 ? +(compRet / cMdd).toFixed(2) : (compRet > 0 ? 99 : 0);
    s.simple_calmar = maxDd > 1e-6 ? +(cumPct / maxDd).toFixed(2) : (cumPct > 0 ? 99 : 0);
    if (curve.length) s.avg_stake_pct = +(stakeSum / curve.length).toFixed(2);
    if (s.exp_obs_cnt > 0) {
      s.total_exp_pct = +cumExp.toFixed(4);
      s.luck_gap_pct = +(cumPct - cumExp).toFixed(4);
    }
    const openRowsSrc = Array.isArray(out.open_rows_summary)
      ? out.open_rows_summary.map(r => Object.assign({}, r, { actual_stake_pct: +_effStake(r.actual_stake_pct || r.rec_kelly_pct, smode).pct.toFixed(2) }))
      : (out.rows || []).filter(r => r.realized_pnl_unit == null);
    s.open_stake_pct = +openRowsSrc.reduce((a, r) => a + Number(r.actual_stake_pct || 0), 0).toFixed(3);
    const openByDay = new Map();
    for (const r of openRowsSrc) {
      const dk = String(r.match_time || r.placed_at || '').slice(0, 10) || 'unknown';
      openByDay.set(dk, (openByDay.get(dk) || 0) + Number(r.actual_stake_pct || 0));
    }
    s.daily_open_max_pct = openByDay.size ? +Math.max(...openByDay.values()).toFixed(2) : 0;
    out.summary = s;
    return out;
  }

  window.fetch = async function (input, init) {
    const urlStr = typeof input === 'string' ? input : (input && (input.url || input.href)) || '';
    const m = urlStr.match(/(?:^|\/)api\/([^?#]+)(?:\?(.*))?$/);
    if (!m) return _origFetch(input, init);
    const ep = m[1];
    const params = new URLSearchParams(m[2] || '');
    try {
      const forceReload = params.get('refresh') === '1' || params.get('_force') === '1';
      if (ep === 'overview') return _jsonResp(await _loadStaticJson('data/overview.json', { force: forceReload }));
      if (ep === 'live_ledger') {
        const base = await _loadStaticJson('data/live_ledger.json', { force: forceReload });
        const smode = (params.get('stake_mode') || 'tier').toLowerCase();
        return _jsonResp(_recalcLedgerForStakeMode(base, smode));
      }
      if (ep === 'radar_feed') {
        const base = await _loadStaticJson('data/radar_feed.json', { force: forceReload });
        const allItems = base.items || [];
        const fk = (params.get('filter') || 'all').toLowerCase();
        const mk = (params.get('mkt') || 'all').toLowerCase();
        const sg = (params.get('stage') || 'all').toLowerCase();
        const mo = (params.get('month') || 'all').trim();
        const q = (params.get('q') || '').trim().toLowerCase();
        const limRaw = Number(params.get('limit') || 300);
        const lim = Number.isFinite(limRaw) ? Math.max(1, Math.min(1000, limRaw)) : 300;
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
        const allMonths = Array.from(new Set(allItems.map(x => String(x.match_time || x.placed_at || '').slice(0, 7)).filter(s => s.length >= 7))).sort().reverse();
        const filtMonths = Array.from(new Set(filtered.map(x => String(x.match_time || x.placed_at || '').slice(0, 7)).filter(s => s.length >= 7))).sort().reverse();
        const monthlyBk = filtMonths.map(ym => {
          const mArr = filtered.filter(x => String(x.match_time || x.placed_at || '').startsWith(ym));
          const ms = _calcStats(mArr);
          ms.month = ym;
          ms.v52s_n = mArr.filter(x => x.grade === 'V52-S').length;
          return ms;
        });
        const breakdown = {
          v52s: _calcStats(filtered.filter(x => x.grade === 'V52-S')),
          v52a: _calcStats(filtered.filter(x => x.grade === 'V52-A')),
          asia: _calcStats(filtered.filter(x => x.mkt === 'asia')),
          ou: _calcStats(filtered.filter(x => x.mkt === 'ou')),
          early: _calcStats(filtered.filter(x => x.stage_group === 'early')),
          mid: _calcStats(filtered.filter(x => x.stage_group === 'mid')),
          late: _calcStats(filtered.filter(x => x.stage_group === 'late')),
          tier_10: _calcStats(filtered.filter(x => Number(x.kelly_pct || 0) < 1.49)),
          tier_15: _calcStats(filtered.filter(x => Number(x.kelly_pct || 0) >= 1.49 && Number(x.kelly_pct || 0) < 1.99)),
          tier_20: _calcStats(filtered.filter(x => Number(x.kelly_pct || 0) >= 1.99)),
          reversal: _calcStats(filtered.filter(x => x.reversal)),
          non_reversal: _calcStats(filtered.filter(x => !x.reversal)),
        };
        const st = Object.assign({}, base.stats || {}, _calcStats(filtered), {
          all_total: allItems.length,
          months: allMonths,
          monthly: monthlyBk,
          breakdown,
        });
        const dm = _enrichDaemonFreshness(base.daemon || {});
        return _jsonResp(Object.assign({}, base, { daemon: dm, stats: st, items: filtered.slice(0, lim) }));
      }
      return _jsonResp({ error: '静态公开模式已禁用该操作' }, 403);
    } catch (e) {
      return _jsonResp({ error: String(e && e.message ? e.message : e) }, 400);
    }
  };
})();
