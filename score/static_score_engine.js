/* 浏览器端静态只读适配器：盘面波胆面板 (唯一定型核 COM-Biv K3T + 6.3 万场严格 PIT k-NN 实时检索) */
(function () {
  const _origFetch = window.fetch.bind(window);
  const _memCache = new Map();
  const _inflight = new Map();
  const STATIC_TTL_MS = 60 * 1000;
  const KNN_TTL_MS = 60 * 60 * 1000;
  let _knnPromise = null;
  let _knnByDateCache = null;
  const _knnDayCache = new Map();
  const _rescoreDayCache = new Map();
  const WEEKDAY_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  function _jsonResp(obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  async function _loadStaticJson(relPath, opts) {
    const force = Boolean(opts && opts.force);
    const isKnn = String(relPath).includes('knn_compact') || String(relPath).includes('knn_index');
    const ttlMs = (opts && Number.isFinite(opts.ttlMs)) ? opts.ttlMs : (isKnn ? KNN_TTL_MS : STATIC_TTL_MS);
    const now = Date.now();
    const hit = _memCache.get(relPath);
    if (!force && hit && (now - hit.ts) < ttlMs) return hit.data;
    if (!force && _inflight.has(relPath)) return _inflight.get(relPath);
    const url = isKnn ? relPath : `${relPath}${relPath.includes('?') ? '&' : '?'}_ts=${now}`;
    const p = _origFetch(url, { cache: isKnn ? 'default' : 'no-store' })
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

  // ---- 数学内核：严格对齐 match_profile_readonly.py (COM-Poisson ν=1.08 + 双变量 λ3=0.04 + 温和 DC ρ=-0.02 + 2-0/0-2反扑0.06) ----
  function _comPmf(lam, nu, maxK) {
    const mu = Math.max(0.02, Number(lam));
    const v = Math.max(0.5, Number(nu));
    if (Math.abs(v - 1.0) < 1e-6) return _poisPmf(mu, maxK);
    const logFact = [0];
    for (let k = 1; k <= maxK; k++) logFact[k] = logFact[k - 1] + Math.log(k);
    // 牛顿找 logLam 使均值等于 mu（与 Python 端对齐）
    let logL = v * Math.log(Math.max(0.05, mu + (v - 1.0) / (2.0 * v)));
    for (let it = 0; it < 18; it++) {
      let mx = -1e30;
      const lp = new Array(maxK + 1);
      for (let k = 0; k <= maxK; k++) {
        lp[k] = k * logL - v * logFact[k];
        if (lp[k] > mx) mx = lp[k];
      }
      let z = 0, e1 = 0, e2 = 0;
      for (let k = 0; k <= maxK; k++) {
        const w = Math.exp(lp[k] - mx);
        z += w;
        e1 += k * w;
        e2 += k * k * w;
      }
      const mean = e1 / z;
      const vari = Math.max(1e-9, e2 / z - mean * mean);
      const diff = mean - mu;
      if (Math.abs(diff) < 1e-6) break;
      logL -= Math.max(-0.5, Math.min(0.5, diff / vari));
    }
    let mx = -1e30;
    const lp = new Array(maxK + 1);
    for (let k = 0; k <= maxK; k++) {
      lp[k] = k * logL - v * logFact[k];
      if (lp[k] > mx) mx = lp[k];
    }
    const pmf = new Array(maxK + 1);
    let z = 0;
    for (let k = 0; k <= maxK; k++) { pmf[k] = Math.exp(lp[k] - mx); z += pmf[k]; }
    for (let k = 0; k <= maxK; k++) pmf[k] /= z;
    return pmf;
  }

  function _poisPmf(lam, maxK) {
    const mu = Math.max(1e-6, Number(lam));
    const out = new Array(maxK + 1);
    out[0] = Math.exp(-mu);
    for (let k = 1; k <= maxK; k++) out[k] = out[k - 1] * mu / k;
    let s = 0;
    for (let k = 0; k <= maxK; k++) s += out[k];
    for (let k = 0; k <= maxK; k++) out[k] /= (s || 1);
    return out;
  }

  function _normEngine(_engine) {
    return 'com_biv_k3t';
  }

  function _matrixSizeJs(lh, la) {
    const dyn = Math.ceil(Math.max(lh, la) + 5.0 * Math.sqrt(Math.max(lh, la, 0.5)) + 4.0);
    const sz = Math.max(18, dyn);
    return Math.max(6, Math.min(25, sz)) - 1;
  }

  function _buildMatrix(lh, la, _engine, rhoOpt, calcAh, anchorFallback, rhoExplicit = false) {
    const eng = 'com_biv_k3t';
    const MAXG = _matrixSizeJs(lh, la);
    const isFb = Boolean(anchorFallback);
    const lam0 = lh + la;
    let nuRaw = 1.0868 - 0.0738 * (lam0 - 2.7);
    if (isFb) nuRaw -= 0.16;
    const nu = Math.min(1.25, Math.max(0.72, nuRaw));
    const bttsTheta = Math.max(-0.35, Math.min(0.35, -0.09 * (lam0 - 2.7)));
    let drawTheta = 0.0;
    if (calcAh != null && Number.isFinite(Number(calcAh))) {
      const zAh = Math.tanh((Math.abs(Number(calcAh)) - 0.875) / 0.5);
      drawTheta = Math.max(-0.15, Math.min(0.15, 0.0004 - 0.0645 * zAh));
    }
    const hasCustomRho = (
      rhoOpt != null && rhoOpt !== '' && Number.isFinite(Number(rhoOpt))
      && (rhoExplicit || Math.abs(Number(rhoOpt) - (-0.08)) > 1e-9)
    );
    const rho = hasCustomRho ? Math.max(-0.5, Math.min(0.5, Number(rhoOpt))) : -0.02;
    const cb = 0.06;
    function _once(lhC, laC) {
      const mat = Array.from({ length: MAXG + 1 }, () => new Array(MAXG + 1).fill(0));
      const lam3 = Math.min(0.04, 0.45 * Math.min(lhC, laC));
      const ph = _comPmf(Math.max(0.02, lhC - lam3), nu, MAXG);
      const pa = _comPmf(Math.max(0.02, laC - lam3), nu, MAXG);
      const p3 = _poisPmf(lam3, Math.min(5, MAXG));
      for (let x = 0; x <= MAXG; x++) {
        for (let y = 0; y <= MAXG; y++) {
          const base = ph[x] * pa[y];
          if (base <= 1e-14) continue;
          for (let z = 0; z < p3.length; z++) {
            const h = x + z, a = y + z;
            if (h > MAXG || a > MAXG) break;
            mat[h][a] += base * p3[z];
          }
        }
      }
      let rLoc = rho;
      if (rLoc < 0) {
        const limR = -0.92 / Math.max(lhC, laC, 1e-6);
        if (rLoc < limR) rLoc = limR;
      }
      mat[0][0] *= Math.max(0.05, 1.0 - lhC * laC * rLoc);
      mat[0][1] *= Math.max(0.05, 1.0 + lhC * rLoc);
      mat[1][0] *= Math.max(0.05, 1.0 + laC * rLoc);
      mat[1][1] *= Math.max(0.05, 1.0 - rLoc);
      const d20 = mat[2][0] * cb, d02 = mat[0][2] * cb;
      mat[2][0] -= d20; mat[2][1] += d20 * 0.70; mat[2][2] += d20 * 0.30;
      mat[0][2] -= d02; mat[1][2] += d02 * 0.70; mat[2][2] += d02 * 0.30;
      if (Math.abs(bttsTheta) > 1e-9) {
        const bfac = Math.exp(bttsTheta);
        for (let h = 1; h <= MAXG; h++) {
          for (let a = 1; a <= MAXG; a++) mat[h][a] *= bfac;
        }
      }
      if (Math.abs(drawTheta) > 1e-9) {
        const fac = Math.exp(drawTheta);
        for (let k = 0; k <= MAXG; k++) mat[k][k] *= fac;
      }
      let s = 0;
      for (let h = 0; h <= MAXG; h++) for (let a = 0; a <= MAXG; a++) s += mat[h][a];
      for (let h = 0; h <= MAXG; h++) for (let a = 0; a <= MAXG; a++) mat[h][a] /= (s || 1);
      return { mat, lam3, rLoc };
    }
    let lhC = lh, laC = la;
    let cur = _once(lhC, laC);
    let alignErr = 0;
    for (let it = 0; it < 9; it++) {
      let eh = 0, ea = 0;
      for (let h = 0; h <= MAXG; h++) {
        for (let a = 0; a <= MAXG; a++) {
          eh += h * cur.mat[h][a];
          ea += a * cur.mat[h][a];
        }
      }
      const dh = lh - eh, da = la - ea;
      alignErr = Math.max(Math.abs((lh + la) - (eh + ea)), Math.abs((lh - la) - (eh - ea)));
      if (Math.max(Math.abs(dh), Math.abs(da)) <= 5e-5) break;
      lhC = Math.min(9.5, Math.max(0.03, lhC + Math.max(-0.35, Math.min(0.35, dh))));
      laC = Math.min(9.5, Math.max(0.03, laC + Math.max(-0.35, Math.min(0.35, da))));
      cur = _once(lhC, laC);
    }
    let ehF = 0, eaF = 0;
    for (let h = 0; h <= MAXG; h++) {
      for (let a = 0; a <= MAXG; a++) {
        ehF += h * cur.mat[h][a];
        eaF += a * cur.mat[h][a];
      }
    }
    alignErr = Math.max(Math.abs((lh + la) - (ehF + eaF)), Math.abs((lh - la) - (ehF - eaF)));
    return {
      mat: cur.mat,
      meta: {
        engine: eng, nu: +nu.toFixed(4), lam3: +cur.lam3.toFixed(4), rho: +cur.rLoc.toFixed(4), comeback: cb,
        draw_theta: +drawTheta.toFixed(4), btts_theta: +bttsTheta.toFixed(4), anchor_fallback: isFb,
        mean_aligned: alignErr <= 2e-4, align_err: +alignErr.toFixed(6),
      },
    };
  }

  function _ahStats(mat, line) {
    // 亚盘按主让为负 (-0.5 => 主队需净胜 >= 1 球)
    const parts = (Math.abs((line * 4) % 2) === 1) ? [line - 0.25, line + 0.25] : [line];
    let hw = 0, push = 0, aw = 0;
    for (const ln of parts) {
      let w = 0, p = 0, l = 0;
      for (let h = 0; h < mat.length; h++) {
        for (let a = 0; a < mat[h].length; a++) {
          const d = (h - a) + ln;
          if (d > 1e-9) w += mat[h][a];
          else if (d < -1e-9) l += mat[h][a];
          else p += mat[h][a];
        }
      }
      hw += w / parts.length; push += p / parts.length; aw += l / parts.length;
    }
    const np = Math.max(1e-9, hw + aw);
    const pH = hw / np, pA = aw / np;
    return {
      home_cov_pct: +(pH * 100).toFixed(1),
      push_pct: +(push * 100).toFixed(1),
      fair_h: +(1 / Math.max(0.02, pH) - 1).toFixed(3),
      fair_a: +(1 / Math.max(0.02, pA) - 1).toFixed(3),
      pH,
    };
  }

  function _ouStats(mat, line) {
    const parts = (Math.abs((line * 4) % 2) === 1) ? [line - 0.25, line + 0.25] : [line];
    let ov = 0, push = 0, un = 0;
    for (const ln of parts) {
      let o = 0, p = 0, u = 0;
      for (let h = 0; h < mat.length; h++) {
        for (let a = 0; a < mat[h].length; a++) {
          const d = (h + a) - ln;
          if (d > 1e-9) o += mat[h][a];
          else if (d < -1e-9) u += mat[h][a];
          else p += mat[h][a];
        }
      }
      ov += o / parts.length; push += p / parts.length; un += u / parts.length;
    }
    const np = Math.max(1e-9, ov + un);
    const pO = ov / np, pU = un / np;
    return {
      over_cov_pct: +(pO * 100).toFixed(1),
      push_pct: +(push * 100).toFixed(1),
      fair_o: +(1 / Math.max(0.02, pO) - 1).toFixed(3),
      fair_u: +(1 / Math.max(0.02, pU) - 1).toFixed(3),
      pO,
    };
  }

  function _fmtL(v) {
    const n = Math.abs(v) < 1e-9 ? 0 : v;
    return (n > 0 ? '+' : '') + n.toFixed(2);
  }

  function _buildScoreProfileWithMat(lh, la, calcAh, ouLine, engine, rhoOpt, anchorFallback, rhoExplicit = false) {
    const { mat, meta } = _buildMatrix(lh, la, engine, rhoOpt, calcAh, anchorFallback, rhoExplicit);
    const MAXG = mat.length - 1;
    let pH = 0, pD = 0, pA = 0, pBtts = 0, pLe2 = 0, pGe3 = 0, pHge2 = 0, pAge2 = 0, expG = 0, expG2 = 0;
    const goalBinsP = new Array(8).fill(0);
    const scores = [];
    for (let h = 0; h <= MAXG; h++) {
      for (let a = 0; a <= MAXG; a++) {
        const p = mat[h][a];
        const g = h + a;
        expG += g * p; expG2 += g * g * p;
        if (h > a) pH += p; else if (h === a) pD += p; else pA += p;
        if (h > 0 && a > 0) pBtts += p;
        if (g <= 2) pLe2 += p; else pGe3 += p;
        if (h - a >= 2) pHge2 += p;
        if (a - h >= 2) pAge2 += p;
        goalBinsP[Math.min(7, g)] += p;
        scores.push({ h, a, score: `${h}-${a}`, prob_pct: +(p * 100).toFixed(2), p });
      }
    }
    scores.sort((x, y) => (y.p - x.p) || (y.h - x.h) || (y.a - x.a));
    const disp = (expG2 - expG * expG) / Math.max(1e-6, expG);
    const grid5 = Array.from({ length: 5 }, (_, h) => Array.from({ length: 5 }, (_, a) => +(mat[h][a] * 100).toFixed(2)));
    let sum5 = 0;
    for (let h = 0; h < 5; h++) for (let a = 0; a < 5; a++) sum5 += mat[h][a];
    const labels = ['0球', '1球', '2球', '3球', '4球', '5球', '6球', '7+球'];
    const goalBins = goalBinsP.map((p, i) => ({ label: labels[i], prob_pct: +(p * 100).toFixed(2), k: i }));
    const sortedGb = [...goalBins].sort((x, y) => y.prob_pct - x.prob_pct);
    const jcTtg = {
      primary: [sortedGb[0].label, sortedGb[1].label],
      backup: sortedGb[2].label,
      cover_pct: +(sortedGb[0].prob_pct + sortedGb[1].prob_pct + sortedGb[2].prob_pct).toFixed(1),
      text: `${sortedGb[0].label}、${sortedGb[1].label}（防 ${sortedGb[2].label}）`,
    };
    function _ci(target) {
      let best = { lo: 0, hi: 7, p: 1 };
      for (let lo = 0; lo <= 7; lo++) {
        let acc = 0;
        for (let hi = lo; hi <= 7; hi++) {
          acc += goalBinsP[hi];
          if (acc >= target) {
            if ((hi - lo) < (best.hi - best.lo) || ((hi - lo) === (best.hi - best.lo) && acc > best.p)) {
              best = { lo, hi, p: acc };
            }
            break;
          }
        }
      }
      const hiLbl = best.hi >= 7 ? '7+' : String(best.hi);
      const lbl = (best.lo === best.hi) ? `${hiLbl}球` : `${best.lo}~${hiLbl}球`;
      return { lo: best.lo, hi: best.hi, span: best.hi - best.lo + 1, label: lbl, prob_pct: +(best.p * 100).toFixed(1) };
    }
    // 精确对齐 Python underdog_floor(calc_ah) 与反全零封 3 席波胆规则
    const fairAhEst = Math.round((la - lh) * 4) / 4;
    const refAh = (calcAh != null && Number.isFinite(Number(calcAh))) ? Number(calcAh) : fairAhEst;
    let floor = null, flWho = '';
    if (refAh != null && Number.isFinite(refAh) && Math.abs(refAh) >= 0.25 - 1e-9) {
      const aAbs = Math.abs(refAh);
      if (refAh < 0) {
        flWho = '客(受让方)';
        floor = aAbs <= 1.0 + 1e-9 ? 0.65 : (aAbs <= 1.75 + 1e-9 ? 0.54 : 0.41);
      } else {
        flWho = '主(受让方)';
        floor = aAbs <= 1.0 + 1e-9 ? 0.68 : (aAbs <= 1.75 + 1e-9 ? 0.52 : 0.41);
      }
    }
    const dogIsAway = (refAh != null && refAh < -1e-9);
    const uLam = floor != null ? (dogIsAway ? la : lh) : null;
    const antiShutout = Boolean(floor != null && uLam != null && uLam >= floor);
    const rec3 = scores.slice(0, 3).map((x, i) => ({
      score: x.score, h: x.h, a: x.a, prob_pct: x.prob_pct,
      role: i < 2 ? '首选' : '次防',
    }));
    let antiShutoutAdjusted = false;
    if (antiShutout && rec3.length === 3) {
      const dogScored = (item) => dogIsAway ? (item.a >= 1) : (item.h >= 1);
      if (!rec3.some(dogScored)) {
        const cand = scores.find(s => dogIsAway ? (s.a >= 1) : (s.h >= 1));
        if (cand) {
          rec3[2] = { score: cand.score, h: cand.h, a: cand.a, prob_pct: cand.prob_pct, role: '次防(反零封)' };
          antiShutoutAdjusted = true;
        }
      }
    }
    // 波胆集中度 / 可预测度与厚尾宽池诊断（与 match_profile_readonly.py 保持一致）
    const pGe4 = goalBinsP[4] + goalBinsP[5] + goalBinsP[6] + goalBinsP[7];
    const pGe4Pct = +(pGe4 * 100).toFixed(1);
    const tailBins = goalBins.filter(b => b.prob_pct >= 5.0);
    const tailLabels = tailBins.map(b => b.label);
    const highTailLabels = tailBins.filter(b => b.k >= 4).map(b => b.label);
    let scoreEntropy = 0;
    let acc50 = 0;
    let n50Scores = scores.length;
    let found50 = false;
    for (let i = 0; i < scores.length; i++) {
      const pr = scores[i].p;
      if (pr > 1e-12) scoreEntropy -= pr * Math.log2(pr);
      if (!found50) {
        acc50 += pr;
        if (acc50 >= 0.50 - 1e-12) {
          n50Scores = i + 1;
          found50 = true;
        }
      }
    }
    const top3CoverPct = +(rec3.reduce((acc, x) => acc + x.prob_pct, 0)).toFixed(1);
    let predLevel = 'moderate', predLabel = '中等集中', predWarn = false;
    if (pGe4 >= 0.38 - 1e-9 || top3CoverPct < 26.0 || n50Scores >= 8) {
      predLevel = 'high_variance'; predLabel = '高离散厚尾'; predWarn = true;
    } else if (top3CoverPct >= 34.0 && pGe4 < 0.25) {
      predLevel = 'concentrated'; predLabel = '高集中度'; predWarn = false;
    }
    const predictability = {
      level: predLevel,
      label: predLabel,
      warn: predWarn,
      top3_cover_pct: top3CoverPct,
      n50_scores: n50Scores,
      score_entropy: +scoreEntropy.toFixed(2),
      p_ge4_pct: pGe4Pct,
      p_ge4_raw: +pGe4.toFixed(6),
      tail_labels: tailLabels,
      high_tail_labels: highTailLabels,
    };
    const goalGuidance = [];
    if (predWarn) {
      const htTxt = highTailLabels.length ? (' · 厚尾必含 ' + highTailLabels.join('/')) : '';
      goalGuidance.push(`⚠ 高离散厚尾场（≥4球 ${pGe4Pct.toFixed(1)}% · 3席波胆仅覆 ${top3CoverPct.toFixed(1)}% · 50%覆盖需 ${n50Scores} 席${htTxt}）：单点波胆命中率天然偏低，宜侧重宽总球区间/尾档`);
    }
    const fbNote = meta.anchor_fallback ? ' · 低返还兜底截距生效' : '';
    goalGuidance.push(`条件 COM-Biv K3T（ν=${meta.nu.toFixed(3)}, θ=${(meta.draw_theta || 0) >= 0 ? '+' : ''}${(meta.draw_theta || 0).toFixed(3)}, β=${(meta.btts_theta || 0) >= 0 ? '+' : ''}${(meta.btts_theta || 0).toFixed(3)}, 双均值对齐${fbNote}）：总球离散比 ${disp.toFixed(2)}，动态校准高球厚尾、平局与双进结构`);
    // 公平主盘
    const fairAh = Math.round((la - lh) * 4) / 4;
    const fairOu = Math.round(expG * 4) / 4;
    const mainAh = calcAh != null ? calcAh : fairAh;
    const mainOu = ouLine != null ? ouLine : fairOu;
    const ahLadder = [-0.5, -0.25, 0, 0.25, 0.5].map(d => {
      const ln = mainAh + d;
      const st = _ahStats(mat, ln);
      return { line: ln, line_txt: _fmtL(ln), is_main: Math.abs(d) < 1e-9, ...st };
    });
    const ouLadder = [-0.5, -0.25, 0, 0.25, 0.5].map(d => {
      const ln = Math.max(0.5, mainOu + d);
      const st = _ouStats(mat, ln);
      return { line: ln, line_txt: ln.toFixed(2), is_main: Math.abs(d) < 1e-9, ...st };
    });
    const po = {
      lh: +lh.toFixed(3), la: +la.toFixed(3), Lam: +(lh + la).toFixed(3),
      expected_g: +expG.toFixed(3), delta: +(lh - la).toFixed(3), dispersion: +disp.toFixed(3),
      p_home_pct: +(pH * 100).toFixed(1), p_draw_pct: +(pD * 100).toFixed(1), p_away_pct: +(pA * 100).toFixed(1),
      ph_pct: +(pH * 100).toFixed(2), pd_pct: +(pD * 100).toFixed(2), pa_pct: +(pA * 100).toFixed(2),
      p_le2_pct: +(pLe2 * 100).toFixed(1), p_ge3_pct: +(pGe3 * 100).toFixed(1), p_ge4_pct: pGe4Pct,
      p_btts_pct: +(pBtts * 100).toFixed(1), p_h_ge2_pct: +(pHge2 * 100).toFixed(1), p_a_ge2_pct: +(pAge2 * 100).toFixed(1),
      fair_ah: fairAh, fair_ou: fairOu,
      calc_ah: (calcAh != null && Number.isFinite(Number(calcAh))) ? +Number(calcAh).toFixed(3) : null,
      ou_line: (ouLine != null && Number.isFinite(Number(ouLine))) ? +Number(ouLine).toFixed(3) : null,
      custom_rho: (rhoOpt != null && rhoOpt !== '' && Number.isFinite(Number(rhoOpt)) && (rhoExplicit || Math.abs(Number(rhoOpt) - (-0.08)) > 1e-9)) ? +Math.max(-0.5, Math.min(0.5, Number(rhoOpt))).toFixed(4) : null,
      anchor_fallback: Boolean(anchorFallback),
      grid_5x5: grid5, grid_other_pct: +(Math.max(0, 1 - sum5) * 100).toFixed(2),
      goal_bins: goalBins, jc_ttg: jcTtg, goal_ci: { ci50: _ci(0.50), ci75: _ci(0.75) },
      predictability, tail_bins: tailBins,
      rec3, top8: scores.slice(0, 8).map(x => ({ score: x.score, h: x.h, a: x.a, prob_pct: x.prob_pct })),
      underdog_floor: { who: flWho, u_lam: uLam != null ? +uLam.toFixed(2) : null, floor, anti_shutout_active: antiShutout, adjusted: antiShutoutAdjusted },
      ah_ladder: ahLadder, ou_ladder: ouLadder,
      score_engine_meta: meta, goal_guidance: goalGuidance,
    };
    return { po, mat, pH, pD, pA };
  }

  function _buildScoreProfile(lh, la, calcAh, ouLine, engine, rhoOpt, rhoExplicit = false) {
    return _buildScoreProfileWithMat(lh, la, calcAh, ouLine, engine, rhoOpt, false, rhoExplicit).po;
  }

  function _buildDcMatrix(lh, la, rhoFit = -0.08) {
    if (!Number.isFinite(lh) || !Number.isFinite(la) || !Number.isFinite(rhoFit) || lh <= 0 || la <= 0) {
      return null;
    }
    const tau00 = 1.0 - lh * la * rhoFit;
    const tau01 = 1.0 + lh * rhoFit;
    const tau10 = 1.0 + la * rhoFit;
    const tau11 = 1.0 - rhoFit;
    if (!(Number.isFinite(tau00) && Number.isFinite(tau01) && Number.isFinite(tau10) && Number.isFinite(tau11)
        && tau00 > 0 && tau01 > 0 && tau10 > 0 && tau11 > 0)) {
      return null;
    }
    const MAXG = _matrixSizeJs(lh, la);
    const ph = _poisPmf(lh, MAXG);
    const pa = _poisPmf(la, MAXG);
    const mat = Array.from({ length: MAXG + 1 }, (_, h) => {
      const row = new Array(MAXG + 1);
      for (let a = 0; a <= MAXG; a++) row[a] = ph[h] * pa[a];
      return row;
    });
    mat[0][0] *= tau00;
    mat[0][1] *= tau01;
    mat[1][0] *= tau10;
    mat[1][1] *= tau11;
    let tot = 0;
    for (let h = 0; h <= MAXG; h++) for (let a = 0; a <= MAXG; a++) tot += mat[h][a];
    if (!(tot > 1e-12)) return null;
    for (let h = 0; h <= MAXG; h++) for (let a = 0; a <= MAXG; a++) mat[h][a] /= tot;
    return mat;
  }

  function _fitLambdaFromAsian(ahLine, ahHw, ahAw, ouLine, ouOw, ouUw, _engine, rhoOpt = null, rhoExplicit = false) {
    // 2D 坐标网格精化（<3ms）按经典 Dixon-Coles（默认 rho=-0.08）反推纯亚洲 (λH, λA)，与 Python _fit_period_pure_asian 对齐
    if (![ahLine, ahHw, ahAw, ouLine, ouOw, ouUw].every(Number.isFinite) || ahHw <= 0 || ahAw <= 0 || ouOw <= 0 || ouUw <= 0) {
      throw new Error('亚盘/大小球水位须为大于 0 的有限数值（若为欧式 1.xx 请勾选欧式水位）');
    }
    const rhoFit = (rhoExplicit && rhoOpt != null) ? Number(rhoOpt) : -0.08;
    if (!Number.isFinite(rhoFit)) throw new Error('rho 必须为有限数值');
    const pH_tgt = (1 / (1 + ahHw)) / ((1 / (1 + ahHw)) + (1 / (1 + ahAw)));
    const pO_tgt = (1 / (1 + ouOw)) / ((1 / (1 + ouOw)) + (1 / (1 + ouUw)));
    let lam = Math.max(1.2, Math.min(4.8, ouLine + (pO_tgt - 0.5) * 1.4));
    let del = Math.max(-3.0, Math.min(3.0, -ahLine + (pH_tgt - 0.5) * 1.2));
    let foundValid = false;
    for (const step of [0.30, 0.12, 0.04, 0.015, 0.005]) {
      for (let it = 0; it < 4; it++) {
        let bestLoss = 1e9, bLam = lam, bDel = del;
        for (const dL of [-step, 0, step]) {
          for (const dD of [-step, 0, step]) {
            const cL = Math.max(0.6, Math.min(6.0, lam + dL));
            const cD = Math.max(-4.5, Math.min(4.5, del + dD));
            const lh = Math.max(0.15, (cL + cD) / 2), la = Math.max(0.15, (cL - cD) / 2);
            const mat = _buildDcMatrix(lh, la, rhoFit);
            if (!mat) continue;
            foundValid = true;
            const eH = _ahStats(mat, ahLine).pH - pH_tgt;
            const eO = _ouStats(mat, ouLine).pO - pO_tgt;
            const loss = eH * eH + eO * eO;
            if (loss < bestLoss) { bestLoss = loss; bLam = cL; bDel = cD; }
          }
        }
        lam = bLam; del = bDel;
      }
    }
    const finalLh = Math.max(0.15, (lam + del) / 2);
    const finalLa = Math.max(0.15, (lam - del) / 2);
    if (!foundValid || !_buildDcMatrix(finalLh, finalLa, rhoFit)) {
      throw new Error(`Dixon-Coles 修正因子必须为有限正数 (>0): lh=${finalLh.toFixed(3)}, la=${finalLa.toFixed(3)}, rho=${rhoFit}`);
    }
    return [finalLh, finalLa];
  }

  function _powerDevig1x2(h, d, a) {
    // 与 Python match_profile_readonly.py:devig_1x2 对齐：按隐含概率比例去水
    if (![h, d, a].every(Number.isFinite) || Math.min(h, d, a) <= 1.0) {
      throw new Error('1X2 欧赔须均为大于 1.0 的有限数值');
    }
    const invs = [1 / h, 1 / d, 1 / a];
    const s = invs[0] + invs[1] + invs[2];
    return [invs[0] / s, invs[1] / s, invs[2] / s];
  }

  function _fitLambdaFrom1x2Ou(p1x2, ouBlk, ahBlk, _engine, rhoOpt = null, rhoExplicit = false) {
    // 与 Python _fit_period_1x2_ou 对齐：按经典 Dixon-Coles 拟合；提供 1X2 时不混入 AH 损失；
    // 仅输入大小球（无 1X2 / AH）时固定对称解 Δ=0（避免欠定条件下产生虚假主客强弱差）；无大小球时加 PRIOR_LAMBDA=2.6 / PRIOR_W=0.06 先验
    const rhoFit = (rhoExplicit && rhoOpt != null) ? Number(rhoOpt) : -0.08;
    if (!Number.isFinite(rhoFit)) throw new Error('rho 必须为有限数值');
    const pO_tgt = ouBlk ? (1 / (1 + ouBlk.w1)) / ((1 / (1 + ouBlk.w1)) + (1 / (1 + ouBlk.w2))) : null;
    const pH_ah = (!p1x2 && ahBlk) ? (1 / (1 + ahBlk.w1)) / ((1 / (1 + ahBlk.w1)) + (1 / (1 + ahBlk.w2))) : null;
    const lockSym = !p1x2 && !ahBlk;
    let lam = ouBlk ? Math.max(1.2, Math.min(4.8, ouBlk.line + (pO_tgt - 0.5) * 1.4)) : 2.6;
    let del = lockSym ? 0.0 : (p1x2 ? Math.max(-3.0, Math.min(3.0, (p1x2[0] - p1x2[2]) * 2.2)) : (ahBlk ? -ahBlk.line : 0.0));
    let foundValid = false;
    for (const step of [0.30, 0.12, 0.04, 0.015, 0.005]) {
      const dDSteps = lockSym ? [0] : [-step, 0, step];
      for (let it = 0; it < 8; it++) {
        let bestLoss = 1e9, bLam = lam, bDel = del;
        for (const dL of [-step, 0, step]) {
          for (const dD of dDSteps) {
            const cL = Math.max(0.6, Math.min(6.0, lam + dL));
            const cD = lockSym ? 0.0 : Math.max(-4.5, Math.min(4.5, del + dD));
            const lh = Math.max(0.15, (cL + cD) / 2), la = Math.max(0.15, (cL - cD) / 2);
            const mat = _buildDcMatrix(lh, la, rhoFit);
            if (!mat) continue;
            foundValid = true;
            let loss = ouBlk ? 0 : (((lh + la - 2.6) * 0.06) ** 2);
            if (p1x2) {
              let ph = 0, pd = 0, pa = 0;
              for (let h = 0; h < mat.length; h++) {
                for (let a = 0; a < mat.length; a++) {
                  if (h > a) ph += mat[h][a];
                  else if (h === a) pd += mat[h][a];
                  else pa += mat[h][a];
                }
              }
              loss += (ph - p1x2[0]) ** 2 + (pd - p1x2[1]) ** 2 + (pa - p1x2[2]) ** 2;
            }
            if (ouBlk) {
              const eO = _ouStats(mat, ouBlk.line).pO - pO_tgt;
              loss += eO * eO;
            }
            if (!p1x2 && ahBlk) {
              const eH = _ahStats(mat, ahBlk.line).pH - pH_ah;
              loss += eH * eH;
            }
            if (loss < bestLoss) { bestLoss = loss; bLam = cL; bDel = cD; }
          }
        }
        lam = bLam; del = bDel;
      }
    }
    const finalLh = Math.max(0.15, (lam + del) / 2);
    const finalLa = Math.max(0.15, (lam - del) / 2);
    if (!foundValid || !_buildDcMatrix(finalLh, finalLa, rhoFit)) {
      throw new Error(`Dixon-Coles 修正因子必须为有限正数 (>0): lh=${finalLh.toFixed(3)}, la=${finalLa.toFixed(3)}, rho=${rhoFit}`);
    }
    return [finalLh, finalLa];
  }

  function _parseNumList(v) {
    if (Array.isArray(v)) {
      return v
        .filter(x => x !== '' && x != null)
        .map(Number)
        .filter(Number.isFinite);
    }
    if (typeof v === 'string') {
      const cleaned = v.replace(/[，,/]/g, ' ').trim();
      if (!cleaned) return [];
      return cleaned.split(/\s+/).filter(Boolean).map(Number).filter(Number.isFinite);
    }
    return [];
  }

  function _wilson95(k, n) {
    if (!n) return null;
    const z = 1.95996398454, p = k / n, z2 = z * z;
    const den = 1 + z2 / n, ctr = (p + z2 / (2 * n)) / den;
    const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / den;
    return [+(Math.max(0, ctr - half) * 100).toFixed(1), +(Math.min(1, ctr + half) * 100).toFixed(1)];
  }

  async function _ensureKnn() {
    if (!_knnPromise) {
      _knnPromise = _loadStaticJson('data/knn_compact.json').catch(err => {
        _knnPromise = null;
        throw err;
      });
    }
    return _knnPromise;
  }

  function _weekdayZh(dateStr) {
    const parts = String(dateStr || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(x => !Number.isFinite(x))) return '';
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return WEEKDAY_ZH[dt.getUTCDay()] || '';
  }

  function _compute1x2Rps(pH, pD, pA, hg, ag) {
    const s = Math.max(1e-9, pH + pD + pA);
    const ph = pH / s, pd = pD / s;
    const oH = hg > ag ? 1 : 0;
    const oD = hg === ag ? 1 : 0;
    const e1 = ph - oH;
    const e2 = (ph + pd) - (oH + oD);
    return +(0.5 * (e1 * e1 + e2 * e2)).toFixed(4);
  }

  function _expectedCalibrationError(pairs, nBins) {
    const n = pairs.length;
    if (!n) return null;
    const bins = Math.max(2, nBins || 10);
    const buckets = Array.from({ length: bins }, () => []);
    for (const [p, y] of pairs) {
      const idx = Math.min(bins - 1, Math.max(0, Math.floor(p * bins)));
      buckets[idx].push([p, y]);
    }
    let ece = 0;
    for (const b of buckets) {
      if (!b.length) continue;
      let sp = 0, sy = 0;
      for (const [p, y] of b) { sp += p; sy += y; }
      ece += (b.length / n) * Math.abs((sp / b.length) - (sy / b.length));
    }
    return +ece.toFixed(4);
  }

  function _parseTsMsJs(s) {
    const raw = String(s || '').trim().replace('T', ' ');
    const m = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (!m) return null;
    const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0));
    return Number.isFinite(ms) ? ms : null;
  }

  function _isStrictPitJs(rec, origHit) {
    // 逻辑与 (AND) 且时间证据优先于显式 true，严防坏时间或赛后保存时间被显式 pit_prematch=true 绕过
    if (rec && rec.pit_prematch === false) return false;
    if (origHit && origHit.pit_prematch === false) return false;
    const svRaw = rec && rec.saved_at ? String(rec.saved_at).trim() : '';
    if (svRaw) {
      if (svRaw === '赛前PIT归档' || svRaw === '历史归档') return true;
      const svMs = _parseTsMsJs(svRaw);
      if (svMs == null) return false;
      const mt = (rec && rec.meta) || {};
      const koMs = _parseTsMsJs(rec.kickoff || mt.kickoff || '');
      if (koMs == null) return false;
      return svMs < koMs;
    }
    if (rec && rec.pit_prematch === true) return true;
    if (origHit && typeof origHit.pit_prematch === 'boolean') return origHit.pit_prematch;
    return true;
  }

  function _evaluateHitJs(po, mat, pH, pD, pA, hg, ag, origHit, rec) {
    if (rec && rec.fit_valid === false) return null;
    const g = hg + ag;
    const scStr = `${hg}-${ag}`;
    const gLbl = g < 7 ? `${g}球` : '7+球';
    const rec3 = po.rec3 || [];
    const rec3Scores = rec3.map(x => String(x.score || ''));
    const rec3Probs = rec3.map(x => Number(x.prob_pct)).filter(Number.isFinite);
    const top1Mass = rec3Probs.length ? +rec3Probs[0].toFixed(2) : null;
    const top3Mass = rec3Probs.length ? +rec3Probs.reduce((a, b) => a + b, 0).toFixed(2) : null;
    const jcTtg = po.jc_ttg || {};
    const prim = Array.isArray(jcTtg.primary) ? jcTtg.primary : [];
    const top3G = jcTtg.backup ? prim.concat([jcTtg.backup]) : prim;
    const ttg3Mass = jcTtg.cover_pct != null ? +Number(jcTtg.cover_pct).toFixed(2) : null;
    const ci75 = (po.goal_ci && po.goal_ci.ci75) || {};
    const hitCi75 = (ci75.lo != null && ci75.hi != null) ? Boolean(g >= ci75.lo && (ci75.hi >= 7 || g <= ci75.hi)) : null;
    const expG = po.expected_g != null ? Number(po.expected_g) : Number(po.Lam || 0);
    const errG = +(expG - g).toFixed(2);
    const exactP = (hg >= 0 && ag >= 0 && hg < mat.length && ag < mat[hg].length) ? mat[hg][ag] : 1e-12;
    const scoreNll = +(-Math.log(Math.max(exactP, 1e-12))).toFixed(4);
    const probs8 = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let h = 0; h < mat.length; h++) {
      for (let a = 0; a < mat[h].length; a++) {
        probs8[Math.min(h + a, 7)] += mat[h][a];
      }
    }
    const ttgNll = +(-Math.log(Math.max(probs8[Math.min(g, 7)], 1e-12))).toFixed(4);
    const rps1x2 = _compute1x2Rps(pH, pD, pA, hg, ag);
    const pOver25 = Math.max(0, Math.min(1, probs8[3] + probs8[4] + probs8[5] + probs8[6] + probs8[7]));
    const actualOver25 = g >= 3 ? 1 : 0;
    const over25Brier = +((pOver25 - actualOver25) ** 2).toFixed(4);
    const predMeta = po.predictability || {};
    let isHighTail = false;
    if (predMeta.level === 'high_variance' || predMeta.level === 'moderate' || predMeta.level === 'concentrated') {
      isHighTail = predMeta.level === 'high_variance';
    } else if (predMeta.p_ge4_raw != null && Number.isFinite(Number(predMeta.p_ge4_raw))) {
      isHighTail = Number(predMeta.p_ge4_raw) >= 0.38 - 1e-9;
    } else if (po.p_ge4_pct != null) {
      isHighTail = Number(po.p_ge4_pct) >= 38.0;
    }
    const pitPrematch = _isStrictPitJs(rec, origHit);
    return {
      ft_score: scStr,
      actual_goals: g,
      actual_bin: gLbl,
      err_g: errG,
      hit_top1: Boolean(rec3Scores.length && scStr === rec3Scores[0]),
      hit_top3: rec3Scores.includes(scStr),
      hit_ttg2: prim.includes(gLbl),
      hit_ttg3: top3G.includes(gLbl),
      hit_ci75: hitCi75,
      top1_mass_pct: top1Mass,
      top3_mass_pct: top3Mass,
      ttg3_mass_pct: ttg3Mass,
      score_nll: scoreNll,
      ttg_nll: ttgNll,
      rps_1x2: rps1x2,
      p_over25: +pOver25.toFixed(4),
      actual_over25: actualOver25,
      over25_brier: over25Brier,
      is_high_tail: isHighTail,
      pit_prematch: pitPrematch,
    };
  }

  function _summarizeHitsJs(records) {
    const allPairs = records
      .filter(r => r && r.hit_eval && r.fit_valid !== false)
      .map(r => [r, r.hit_eval]);
    const hits = [];
    let nPostKoExcl = 0;
    for (const [r, h] of allPairs) {
      if (_isStrictPitJs(r, h)) hits.push(h);
      else nPostKoExcl++;
    }
    const nFin = hits.length;
    if (!nFin) {
      return {
        n_total: records.length, n_finished: 0,
        n_finished_strict_pit: 0,
        n_post_ko_excluded: nPostKoExcl, n_finished_post_ko: nPostKoExcl,
        strict_pit_applied: true,
        n_valid_score_nll: 0, n_valid_ttg_nll: 0, n_valid_rps: 0, n_valid_brier: 0, n_valid_ci75: 0,
        top1_pct: null, top3_pct: null, ttg2_pct: null, ttg3_pct: null,
        ci75_pct: null, bias_g: null, mae_g: null,
        top1_wilson_95: null, top3_wilson_95: null, ttg3_wilson_95: null,
        top1_mass_pct: null, top3_mass_pct: null, ttg3_mass_pct: null,
        score_nll: null, ttg_nll: null, rps_1x2: null, over25_brier: null, over25_ece: null,
        by_tail_regime: null,
      };
    }
    const mean = (arr, digits) => arr.length ? +(arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(digits) : null;
    const errs = hits.map(h => h.err_g).filter(Number.isFinite);
    const ciVals = hits.map(h => h.hit_ci75).filter(v => v != null);
    const nllVals = hits.map(h => h.score_nll).filter(Number.isFinite);
    const ttgNllVals = hits.map(h => h.ttg_nll).filter(Number.isFinite);
    const rpsVals = hits.map(h => h.rps_1x2).filter(Number.isFinite);
    const brierVals = hits.map(h => h.over25_brier).filter(Number.isFinite);
    const top1Hits = hits.filter(h => h.hit_top1).length;
    const top3Hits = hits.filter(h => h.hit_top3).length;
    const ttg2Hits = hits.filter(h => h.hit_ttg2).length;
    const ttg3Hits = hits.filter(h => h.hit_ttg3).length;
    const subRegime = (sub) => {
      const ns = sub.length;
      if (!ns) return { n_finished: 0, top1_pct: null, top3_pct: null, ttg3_pct: null, score_nll: null, ttg_nll: null, bias_g: null };
      return {
        n_finished: ns,
        top1_pct: +(sub.filter(x => x.hit_top1).length / ns * 100).toFixed(1),
        top3_pct: +(sub.filter(x => x.hit_top3).length / ns * 100).toFixed(1),
        ttg3_pct: +(sub.filter(x => x.hit_ttg3).length / ns * 100).toFixed(1),
        score_nll: mean(sub.map(x => x.score_nll).filter(Number.isFinite), 4),
        ttg_nll: mean(sub.map(x => x.ttg_nll).filter(Number.isFinite), 4),
        bias_g: mean(sub.map(x => x.err_g).filter(Number.isFinite), 3),
      };
    };
    const ecePairs = hits.filter(h => h.p_over25 != null && h.actual_over25 != null).map(h => [h.p_over25, h.actual_over25]);
    return {
      n_total: records.length,
      n_finished: nFin,
      n_finished_strict_pit: nFin,
      n_post_ko_excluded: nPostKoExcl,
      n_finished_post_ko: nPostKoExcl,
      strict_pit_applied: true,
      n_valid_score_nll: nllVals.length,
      n_valid_ttg_nll: ttgNllVals.length,
      n_valid_rps: rpsVals.length,
      n_valid_brier: brierVals.length,
      n_valid_ci75: ciVals.length,
      top1_pct: +(top1Hits / nFin * 100).toFixed(1),
      top3_pct: +(top3Hits / nFin * 100).toFixed(1),
      ttg2_pct: +(ttg2Hits / nFin * 100).toFixed(1),
      ttg3_pct: +(ttg3Hits / nFin * 100).toFixed(1),
      ci75_pct: ciVals.length ? +(ciVals.filter(Boolean).length / ciVals.length * 100).toFixed(1) : null,
      bias_g: mean(errs, 3),
      mae_g: mean(errs.map(Math.abs), 3),
      top1_wilson_95: _wilson95(top1Hits, nFin),
      top3_wilson_95: _wilson95(top3Hits, nFin),
      ttg3_wilson_95: _wilson95(ttg3Hits, nFin),
      top1_mass_pct: mean(hits.map(h => h.top1_mass_pct).filter(Number.isFinite), 1),
      top3_mass_pct: mean(hits.map(h => h.top3_mass_pct).filter(Number.isFinite), 1),
      ttg3_mass_pct: mean(hits.map(h => h.ttg3_mass_pct).filter(Number.isFinite), 1),
      score_nll: mean(nllVals, 4),
      ttg_nll: mean(ttgNllVals, 4),
      rps_1x2: mean(rpsVals, 4),
      over25_brier: mean(brierVals, 4),
      over25_ece: _expectedCalibrationError(ecePairs, 10),
      by_tail_regime: {
        normal: subRegime(hits.filter(h => !h.is_high_tail)),
        high_tail: subRegime(hits.filter(h => h.is_high_tail)),
      },
    };
  }

  function _parseFtScoreJs(s) {
    const m = String(s || '').trim().match(/^(\d+)\s*[-:]\s*(\d+)$/);
    return m ? [Number(m[1]), Number(m[2])] : null;
  }

  function _stableJsonSig(val) {
    if (val === null || val === undefined) return 'null';
    if (typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) return '[' + val.map(_stableJsonSig).join(',') + ']';
    const keys = Object.keys(val).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + _stableJsonSig(val[k])).join(',') + '}';
  }

  function _rescoreDayPayload(prebuilt, engine, forceReload) {
    if (!prebuilt || !Array.isArray(prebuilt.matches) || !prebuilt.matches.length) return prebuilt;
    const eng = _normEngine(engine);
    const matches = prebuilt.matches;
    const contentSig = matches.map(m => {
      if (!m) return '';
      const p = m.poisson || {};
      const ah = p.calc_ah != null ? p.calc_ah : (m.ah && m.ah.calc_ll != null ? m.ah.calc_ll : (m.ah && m.ah.ll != null ? m.ah.ll : ''));
      const ou = p.ou_line != null ? p.ou_line : (m.ou && m.ou.ll != null ? m.ou.ll : '');
      const fb = (m.anchor_fallback || p.anchor_fallback || (p.score_engine_meta && p.score_engine_meta.anchor_fallback) || String(m.model_mode || '').includes('次级低返还')) ? 1 : 0;
      const ko = m.kickoff || (m.meta && m.meta.kickoff) || '';
      const hePit = m.hit_eval ? `${m.hit_eval.ft_score || 1}:${m.hit_eval.pit_prematch ?? ''}` : '0';
      const ttgSig = (p.ttg_compare && Array.isArray(p.ttg_compare.bins))
        ? `${p.ttg_compare.mkt_lam ?? ''}:${p.ttg_compare.bins.map(b => `${b.odds ?? ''}/${b.mkt_pct ?? ''}`).join(',')}`
        : '';
      const v534Sig = _stableJsonSig(Array.isArray(m.v534_picks) ? m.v534_picks : []);
      const ctSig = m.compact_text ? String(m.compact_text) : '';
      return `${m.mid || ''}:${m.ft_score || ''}:${p.lh ?? ''},${p.la ?? ''}:${ah}:${ou}:${p.custom_rho ?? ''}:${fb}:${m.pit_prematch ?? ''}:${m.fit_valid ?? ''}:${m.saved_at || ''}:${ko}:${hePit}:${ttgSig}:${v534Sig}:${ctSig}`;
    }).join('|');
    const allMatchEng = matches.every(m => {
      const em = m && m.poisson && m.poisson.score_engine_meta && m.poisson.score_engine_meta.engine;
      return em === eng;
    });
    const polSig = `${_stableJsonSig(prebuilt.public_policy || null)}:${prebuilt.exported_at || ''}:${prebuilt.data_updated_at || ''}`;
    const cacheKey = `${prebuilt.date || ''}::${eng}::${matches.length}::${prebuilt.updated_at || ''}::${polSig}::${contentSig}`;
    if (!forceReload && _rescoreDayCache.has(cacheKey)) return _rescoreDayCache.get(cacheKey);

    if (allMatchEng) {
      // 同核分支亦对称检查：若存在完场比分但缺 hit_eval，现场重建补算并统一严格 PIT 汇总
      const normMatches = matches.map(m => {
        if (!m || !m.poisson || m.poisson.lh == null || m.poisson.la == null) return m;
        const ft = _parseFtScoreJs(m.ft_score);
        if (!ft || m.fit_valid === false) return m.hit_eval ? Object.assign({}, m, { hit_eval: null }) : m;
        if (m.hit_eval && m.hit_eval.ft_score === `${ft[0]}-${ft[1]}`) return m;
        const po = m.poisson;
        const ahRaw = po.calc_ah != null ? po.calc_ah : (m.ah && m.ah.calc_ll != null ? m.ah.calc_ll : (m.ah && m.ah.ll != null ? m.ah.ll : null));
        const calcAh = (ahRaw != null && Number.isFinite(Number(ahRaw))) ? Number(ahRaw) : null;
        const ouRaw = po.ou_line != null ? po.ou_line : ((m.ou && m.ou.ll != null) ? m.ou.ll : null);
        const ouLine = (ouRaw != null && Number.isFinite(Number(ouRaw))) ? Number(ouRaw) : null;
        const rhoUse = po.custom_rho != null ? Number(po.custom_rho) : null;
        const isFb = Boolean(m.anchor_fallback || po.anchor_fallback || (po.score_engine_meta && po.score_engine_meta.anchor_fallback) || String(m.model_mode || '').includes('次级低返还'));
        const built = _buildScoreProfileWithMat(Math.max(0.06, Number(po.lh)), Math.max(0.06, Number(po.la)), calcAh, ouLine, eng, rhoUse, isFb, po.custom_rho != null);
        const newHit = _evaluateHitJs(po, built.mat, built.pH, built.pD, built.pA, ft[0], ft[1], m.hit_eval, m);
        return Object.assign({}, m, { hit_eval: newHit });
      });
      const resSame = Object.assign({}, prebuilt, { matches: normMatches, hit_summary: _summarizeHitsJs(normMatches) });
      if (_rescoreDayCache.size >= 24) {
        const oldestKey = _rescoreDayCache.keys().next().value;
        if (oldestKey !== undefined) _rescoreDayCache.delete(oldestKey);
      }
      _rescoreDayCache.set(cacheKey, resSame);
      return resSame;
    }

    const outMatches = matches.map(m => {
      if (!m || !m.poisson || m.poisson.lh == null || m.poisson.la == null) return m;
      const oldPo = m.poisson;
      const lh = Math.max(0.06, Number(oldPo.lh));
      const la = Math.max(0.06, Number(oldPo.la));
      const ahRaw = oldPo.calc_ah != null ? oldPo.calc_ah
        : (m.ah && m.ah.calc_ll != null ? m.ah.calc_ll
        : (m.ah && m.ah.ll != null ? m.ah.ll : null));
      const calcAh = (ahRaw != null && Number.isFinite(Number(ahRaw))) ? Number(ahRaw) : null;
      const ouRaw = oldPo.ou_line != null ? oldPo.ou_line : ((m.ou && m.ou.ll != null) ? m.ou.ll : null);
      const ouLine = (ouRaw != null && Number.isFinite(Number(ouRaw))) ? Number(ouRaw) : null;
      const rhoUse = oldPo.custom_rho != null ? Number(oldPo.custom_rho) : null;
      const isFb = Boolean(
        m.anchor_fallback
        || oldPo.anchor_fallback
        || (oldPo.score_engine_meta && oldPo.score_engine_meta.anchor_fallback)
        || String(m.model_mode || '').includes('次级低返还')
      );
      const built = _buildScoreProfileWithMat(lh, la, calcAh, ouLine, eng, rhoUse, isFb, oldPo.custom_rho != null);
      const newPo = Object.assign({}, built.po);
      // 切核后若存在 ttg_compare，完整重算所有模型依赖字段（diff_pct/fair_odds/rel_edge_pct/dutching_top2/delta_lam）
      if (oldPo.ttg_compare && Array.isArray(oldPo.ttg_compare.bins) && oldPo.ttg_compare.bins.length === 8) {
        const probs8 = new Array(8).fill(0);
        for (let h = 0; h < built.mat.length; h++) {
          for (let a = 0; a < built.mat[h].length; a++) {
            probs8[Math.min(7, h + a)] += built.mat[h][a];
          }
        }
        const refreshedBins = oldPo.ttg_compare.bins.map((b, idx) => {
          const pm = probs8[idx];
          const mp = +(pm * 100).toFixed(2);
          const mktP = b.mkt_pct != null ? Number(b.mkt_pct) : null;
          const od = b.odds != null ? Number(b.odds) : null;
          const diffPct = mktP != null ? +(mp - mktP).toFixed(2) : b.diff_pct;
          return Object.assign({}, b, {
            model_pct: mp,
            diff_pct: diffPct,
            diff_pp: diffPct,
            fair_odds: +(1 / Math.max(pm, 1e-4)).toFixed(2),
            rel_edge_pct: (od != null && Number.isFinite(od)) ? +((pm * od - 1) * 100).toFixed(1) : b.rel_edge_pct,
          });
        });
        const top2Idx = [0, 1, 2, 3, 4, 5, 6, 7].sort((i, j) => probs8[j] - probs8[i]).slice(0, 2);
        const o0 = Number(refreshedBins[top2Idx[0]].odds), o1 = Number(refreshedBins[top2Idx[1]].odds);
        let dutchObj = oldPo.ttg_compare.dutching_top2 || null;
        if (Number.isFinite(o0) && o0 > 1 && Number.isFinite(o1) && o1 > 1) {
          const dOdds = +(1 / (1 / o0 + 1 / o1)).toFixed(3);
          const pTop2 = probs8[top2Idx[0]] + probs8[top2Idx[1]];
          dutchObj = {
            bins: top2Idx.map(k => (k < 7 ? `${k}球` : '7+球')),
            odds: dOdds,
            cover_pct: +(pTop2 * 100).toFixed(1),
            ev_pct: +((pTop2 * dOdds - 1) * 100).toFixed(1),
          };
        }
        const mktLam = Number(oldPo.ttg_compare.mkt_lam);
        newPo.ttg_compare = Object.assign({}, oldPo.ttg_compare, {
          bins: refreshedBins,
          dutching_top2: dutchObj,
          model_lam: newPo.expected_g,
          delta_lam: Number.isFinite(mktLam) ? +(newPo.expected_g - mktLam).toFixed(3) : oldPo.ttg_compare.delta_lam,
        });
      } else {
        newPo.ttg_compare = null;
      }
      // 多档边缘校验依赖原始多庄报价数组，切核后清除旧核诊断避免错位展示
      newPo.ladder_compare = null;
      let newHit = null;
      const ft = _parseFtScoreJs(m.ft_score);
      if (ft && m.fit_valid !== false) {
        newHit = _evaluateHitJs(newPo, built.mat, built.pH, built.pD, built.pA, ft[0], ft[1], m.hit_eval, m);
      }
      const mt = m.meta || {};
      const home = String(mt.home || '主队'), away = String(mt.away || '客队'), lg = String(mt.league || '');
      const newCompact = `${home} vs ${away} (${lg}) | λH=${newPo.lh} λA=${newPo.la} Λ=${newPo.expected_g} | 3席波胆: ${newPo.rec3.map(x => `${x.score}(${x.prob_pct}%)`).join('/')} | 竞彩总球: ${newPo.jc_ttg.text}${m.ft_score ? ` | 完场 ${m.ft_score}` : ''}`;
      return Object.assign({}, m, { poisson: newPo, hit_eval: newHit, compact_text: newCompact });
    });
    const res = Object.assign({}, prebuilt, {
      matches: outMatches,
      hit_summary: _summarizeHitsJs(outMatches),
    });
    if (_rescoreDayCache.size >= 24) {
      const oldestKey = _rescoreDayCache.keys().next().value;
      if (oldestKey !== undefined) _rescoreDayCache.delete(oldestKey);
    }
    _rescoreDayCache.set(cacheKey, res);
    return res;
  }

  async function _ensureKnnByDate() {
    if (_knnByDateCache) return _knnByDateCache;
    const raw = await _ensureKnn();
    const lgs = raw.lgs || [];
    const rows = raw.rows || [];
    const byDate = new Map();
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const ko = String(r[1] || '');
      if (ko.length < 10) continue;
      const ds = ko.slice(0, 10);
      let bucket = byDate.get(ds);
      if (!bucket) { bucket = []; byDate.set(ds, bucket); }
      bucket.push(r);
    }
    _knnByDateCache = { lgs, byDate };
    return _knnByDateCache;
  }

  async function _buildDayFromKnn(dateStr, engine) {
    const ds = String(dateStr || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) return null;
    const eng = _normEngine(engine);
    const cacheKey = `${ds}::${eng}`;
    if (_knnDayCache.has(cacheKey)) return _knnDayCache.get(cacheKey);
    const { lgs, byDate } = await _ensureKnnByDate();
    const dayRows = byDate.get(ds);
    if (!dayRows || !dayRows.length) return null;
    const sorted = [...dayRows].sort((a, b) => {
      const c1 = String(a[1] || '').localeCompare(String(b[1] || ''));
      return c1 !== 0 ? c1 : String(a[0] || '').localeCompare(String(b[0] || ''));
    });
    const matches = [];
    for (const r of sorted) {
      // 格式: [mid, ko, lg_i, h, a, lh100, la100, ah4, ou4, hg, ag, fb?]
      const mid = String(r[0] || '');
      const ko = String(r[1] || '');
      const league = lgs[r[2]] || '';
      const home = String(r[3] || '主队');
      const away = String(r[4] || '客队');
      const lh = Math.max(0.06, Number(r[5] || 130) / 100);
      const la = Math.max(0.06, Number(r[6] || 130) / 100);
      const ahLine = r[7] != null ? Number(r[7]) / 4 : null;
      const ouLine = r[8] != null ? Number(r[8]) / 4 : null;
      const hasScore = r[9] != null && r[10] != null;
      const isFb = Boolean(r.length > 11 && Number(r[11]) === 1);
      const hg = hasScore ? Number(r[9]) : null;
      const ag = hasScore ? Number(r[10]) : null;
      const ftScore = hasScore ? `${hg}-${ag}` : '';
      const built = _buildScoreProfileWithMat(lh, la, ahLine, ouLine, eng, null, isFb);
      const po = built.po;
      const recObj = { pit_prematch: true, anchor_fallback: isFb, saved_at: '赛前PIT归档', meta: { kickoff: ko } };
      const hitEval = hasScore ? _evaluateHitJs(po, built.mat, built.pH, built.pD, built.pA, hg, ag, null, recObj) : null;
      matches.push({
        mid,
        model_mode: isFb ? '纯亚洲尖端(次级低返还·历史归档)' : '纯亚洲尖端历史归档',
        anchor_fallback: isFb,
        pit_prematch: true,
        ft_score: ftScore,
        saved_at: '赛前PIT归档',
        meta: { cp_no: mid || '历史归档', mid, league, kickoff: ko, home, away },
        latest_ts: '赛前PIT归档',
        gate: { status: 'PASS', violations: [], soft_warnings: [], fit: {} },
        consistency: { structure: '纯亚洲尖端全年历史归档（浏览器即时重建）' },
        eu: null, ah: null, ou: null,
        poisson: po,
        dLam: 0, dDelta: 0,
        core_books: [], betfair: null, swings: { asia: [], ou: [] },
        alerts: [], v534_picks: [],
        hit_eval: hitEval,
        compact_text: `${home} vs ${away} (${league}) | λH=${po.lh} λA=${po.la} Λ=${po.expected_g} | 3席波胆: ${po.rec3.map(x => `${x.score}(${x.prob_pct}%)`).join('/')} | 竞彩总球: ${po.jc_ttg.text}${ftScore ? ` | 完场 ${ftScore}` : ''}`,
      });
    }
    const wd = _weekdayZh(ds);
    const nFin = matches.filter(m => Boolean(m.hit_eval)).length;
    const res = {
      dir: `day://${ds}`,
      dir_name: `${ds} (${wd}) 历史尖端归档波胆`,
      date: ds,
      weekday: wd,
      mode: 'daily_all',
      sources_used: ['历史尖端归档(浏览器重建)'],
      n_total: matches.length,
      n_finished: nFin,
      n_upcoming: matches.length - nFin,
      n_pass: matches.length,
      n_warn: 0,
      n_v534: 0,
      hit_summary: _summarizeHitsJs(matches),
      matches,
    };
    if (_knnDayCache.size >= 24) {
      const oldestKey = _knnDayCache.keys().next().value;
      if (oldestKey !== undefined) _knnDayCache.delete(oldestKey);
    }
    _knnDayCache.set(cacheKey, res);
    return res;
  }

  async function _handleSimilar(params) {
    const lh = Number(params.get('lh') || 0), la = Number(params.get('la') || 0);
    if (!(lh > 0.05 && la > 0.05)) throw new Error('λH 与 λA 须大于 0.05');
    const lg = (params.get('league') || '').trim();
    const reqScope = (params.get('scope') || 'auto').trim().toLowerCase();
    const tol = Math.max(0.05, Math.min(0.50, Number(params.get('tol') || 0.15)));
    const lim = Math.max(5, Math.min(60, Number(params.get('limit') || 20)));
    const rawBef = (params.get('before') || '').trim().replace('T', ' ');
    const cutoffMs = rawBef ? _parseTsMsJs(rawBef) : null;
    if (rawBef && cutoffMs == null) throw new Error(`无效截止时间格式 before: ${rawBef}`);
    const effCutoffMs = cutoffMs != null ? (cutoffMs - 150 * 60 * 1000) : null;
    const cutoff = rawBef ? rawBef.slice(0, 16) : '';
    const exMid = (params.get('mid') || '').trim();
    const ahS = (params.get('ah') || '').trim();
    const ahLine = ahS !== '' ? Number(ahS) : null;
    const ouS = (params.get('ou') || '').trim();
    const ouLine = ouS !== '' ? Number(ouS) : null;
    const fbS = (params.get('fb') || '').trim().toLowerCase();
    const isFb = (fbS === '1' || fbS === 'true' || fbS === 'yes');
    const eng = _normEngine(params.get('engine') || 'com_biv_k3t');

    const raw = await _ensureKnn();
    const lgs = raw.lgs || [];
    const rows = raw.rows || [];
    const lgIdx = lg ? lgs.indexOf(lg) : -1;

    let samePoolN = 0, allPoolN = 0;
    const sameHits = [], allHits = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      // 格式: [mid, ko, lg_i, h, a, lh100, la100, ah4, ou4, hg, ag, fb?]
      if (exMid && String(r[0]) === exMid) continue;
      if (r[9] == null || r[10] == null) continue;
      if (effCutoffMs != null) {
        const candMs = _parseTsMsJs(r[1]);
        if (candMs == null || candMs > effCutoffMs) continue;
      } else if (cutoff) {
        const rKo = String(r[1] || '').trim().replace('T', ' ').slice(0, 16);
        if (!rKo || rKo >= cutoff) continue;
      }
      allPoolN++;
      const isSame = lgIdx >= 0 && r[2] === lgIdx;
      if (isSame) samePoolN++;
      const rLh = r[5] / 100, rLa = r[6] / 100;
      const dLh = Math.abs(rLh - lh), dLa = Math.abs(rLa - la);
      if (dLh <= tol + 1e-9 && dLa <= tol + 1e-9) {
        const dist = dLh + dLa;
        allHits.push([dist, r]);
        if (isSame) sameHits.push([dist, r]);
      }
    }
    const effScope = (reqScope === 'league' || (reqScope === 'auto' && sameHits.length >= 12)) ? 'league' : 'all';
    const picked = effScope === 'league' ? sameHits : allHits;
    // 同距离按较近开赛时间排前（与 Python 排序规则完全对齐）
    picked.sort((a, b) => {
      const dDiff = Math.round(a[0] * 1e6) - Math.round(b[0] * 1e6);
      if (dDiff !== 0) return dDiff;
      return String(b[1][1] || '').localeCompare(String(a[1][1] || ''));
    });

    const poRef = _buildScoreProfileWithMat(lh, la, ahLine, ouLine, eng, null, isFb).po;
    const nM = picked.length;
    const grade = nM >= 30 ? 'robust' : (nM >= 10 ? 'moderate' : 'sparse');
    const gradeLbl = nM >= 30 ? '稳健 (≥30)' : (nM >= 10 ? '参考 (10~29)' : '偏少 (<10)');

    let empirical = null, topScores = [], neighbors = [], avgDist = 0;
    if (nM > 0) {
      let hw = 0, dr = 0, aw = 0, ov25 = 0, btts = 0, gSum = 0, ahW = 0, ahP = 0, ahL = 0;
      const scCnt = new Map();
      for (const [d, r] of picked) {
        avgDist += d;
        const hg = r[9], ag = r[10], g = hg + ag;
        gSum += g;
        if (hg > ag) hw++; else if (hg === ag) dr++; else aw++;
        if (g >= 3) ov25++;
        if (hg > 0 && ag > 0) btts++;
        const sk = `${hg}-${ag}`;
        scCnt.set(sk, (scCnt.get(sk) || 0) + 1);
        if (ahLine != null && Number.isFinite(ahLine)) {
          const lines = Math.abs((ahLine * 4) % 2) === 1 ? [ahLine - 0.25, ahLine + 0.25] : [ahLine];
          const wt = 1 / lines.length;
          for (const subL of lines) {
            const diff = (hg - ag) + subL;
            if (diff > 1e-6) ahW += wt; else if (diff < -1e-6) ahL += wt; else ahP += wt;
          }
        }
      }
      avgDist = +(avgDist / nM).toFixed(3);
      const hp = +(hw / nM * 100).toFixed(1), dp = +(dr / nM * 100).toFixed(1), ap = +(aw / nM * 100).toFixed(1);
      const op = +(ov25 / nM * 100).toFixed(1), bp = +(btts / nM * 100).toFixed(1);
      empirical = {
        home_win: hw, draw: dr, away_win: aw, over25: ov25, btts,
        home_pct: hp, draw_pct: dp, away_pct: ap, over25_pct: op, btts_pct: bp,
        avg_goals: +(gSum / nM).toFixed(2),
        home_ci95: _wilson95(hw, nM), draw_ci95: _wilson95(dr, nM), away_ci95: _wilson95(aw, nM), over25_ci95: _wilson95(ov25, nM),
        home_diff_pp: +(hp - poRef.p_home_pct).toFixed(1),
        draw_diff_pp: +(dp - poRef.p_draw_pct).toFixed(1),
        away_diff_pp: +(ap - poRef.p_away_pct).toFixed(1),
        over25_diff_pp: +(op - poRef.p_ge3_pct).toFixed(1),
        btts_diff_pp: +(bp - poRef.p_btts_pct).toFixed(1),
        ah_cover: (ahLine != null && Number.isFinite(ahLine)) ? {
          line_txt: _fmtL(ahLine), home_win: +ahW.toFixed(1), push: +ahP.toFixed(1), home_loss: +ahL.toFixed(1),
          home_nonpush_pct: (ahW + ahL) > 1e-9 ? +(ahW / (ahW + ahL) * 100).toFixed(1) : null,
        } : null,
      };
      topScores = Array.from(scCnt.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([score, count]) => ({ score, count }));
      neighbors = picked.slice(0, lim).map(([d, r]) => ({
        mid: String(r[0]), ko: r[1], league: lgs[r[2]] || '', home: r[3], away: r[4],
        lh: r[5] / 100, la: r[6] / 100, ah: r[7] != null ? r[7] / 4 : null, ou: r[8] != null ? r[8] / 4 : null,
        score: `${r[9]}-${r[10]}`, result: r[9] > r[10] ? '主胜' : (r[9] === r[10] ? '平' : '客胜'), dist: +d.toFixed(3),
      }));
    }
    return {
      query: { lh, la, league: lg, scope_effective: effScope, tol, before_kickoff: cutoff || null },
      pool: { all_pool_n: allPoolN, same_league_pool_n: samePoolN, all_matched_n: allHits.length, same_league_matched_n: sameHits.length },
      n_matched: nM, avg_dist: avgDist, sample_grade: grade, sample_label: gradeLbl,
      model_ref: { home_pct: poRef.p_home_pct, draw_pct: poRef.p_draw_pct, away_pct: poRef.p_away_pct, expected_g: poRef.expected_g, over25_pct: poRef.p_ge3_pct, btts_pct: poRef.p_btts_pct, rec3: poRef.rec3.map(x => x.score) },
      empirical, top_scores: topScores, neighbors,
    };
  }

  function _handleManualCalc(payload) {
    const home = String(payload.home || '主队').trim() || '主队';
    const away = String(payload.away || '客队').trim() || '客队';
    const league = String(payload.league || '').trim();
    const eng = _normEngine(payload.score_engine || 'com_biv_k3t');
    const isEuro = Boolean(payload.euro);
    const rhoRaw = payload.rho != null ? String(payload.rho).trim() : '';
    let rho = null;
    if (rhoRaw !== '') {
      const rNum = Number(rhoRaw);
      if (!Number.isFinite(rNum)) throw new Error('Dixon-Coles ρ 须为有限数值');
      rho = Math.max(-0.5, Math.min(0.5, rNum));
    }
    const K_FALLBACK = 0.95;
    const _toAsianBlk = (seq) => {
      if (!seq || seq.length < 2) return null;
      const line = seq[0];
      const w1 = isEuro ? (seq[1] - 1.0) : seq[1];
      if (!Number.isFinite(line) || !Number.isFinite(w1) || w1 <= 0) {
        throw new Error('水位须大于 0（若为欧式 1.xx 请勾选欧式水位）');
      }
      let w2;
      if (seq.length >= 3 && seq[2] != null && Number.isFinite(seq[2])) {
        w2 = isEuro ? (seq[2] - 1.0) : seq[2];
        if (w2 <= 0) throw new Error('对侧水位须大于 0');
      } else {
        // 与 Python cop.pblk(K_FALLBACK=0.95) 等价：dm_a = w1 / K_FALLBACK => (1+w1)/(1+w2) = dm_a
        const dmA = w1 / K_FALLBACK;
        w2 = Math.max(0.05, (1.0 + w1) / Math.max(0.05, dmA) - 1.0);
      }
      return { line, w1, w2 };
    };
    const _toP1x2 = (seq) => {
      if (!seq || seq.length !== 3) return null;
      return _powerDevig1x2(seq[0], seq[1], seq[2]);
    };

    const i1x2Raw = _parseNumList(payload.init_1x2), l1x2Raw = _parseNumList(payload.live_1x2);
    const iAhRaw = _parseNumList(payload.init_ah), lAhRaw = _parseNumList(payload.live_ah);
    const iOuRaw = _parseNumList(payload.init_ou), lOuRaw = _parseNumList(payload.live_ou);
    const ttgRaw = _parseNumList(payload.ttg_odds);
    const p0 = _toP1x2(i1x2Raw), p1 = _toP1x2(l1x2Raw);
    const iah = _toAsianBlk(iAhRaw), lah = _toAsianBlk(lAhRaw);
    const iou = _toAsianBlk(iOuRaw), lou = _toAsianBlk(lOuRaw);

    const xgHRaw = payload.xg_home != null ? String(payload.xg_home).trim() : '';
    const xgARaw = payload.xg_away != null ? String(payload.xg_away).trim() : '';
    const hasXg = xgHRaw !== '' && xgARaw !== '';
    let lh = 1.4, la = 1.2, dLam = 0, dDelta = 0;
    let mode = '浏览器纯JS泊松精算', ahObj = null, ouObj = null, euObj = null, xgMeta = null;

    if (hasXg) {
      const xgH = Number(xgHRaw), xgA = Number(xgARaw);
      if (!Number.isFinite(xgH) || !Number.isFinite(xgA) || xgH <= 0.05 || xgA <= 0.05) {
        throw new Error('xG 须为大于 0.05 的有限数值');
      }
      const gamesRaw = payload.xg_games != null ? String(payload.xg_games).trim() : '';
      const xgGames = gamesRaw !== '' ? parseInt(gamesRaw, 10) : NaN;
      if (!Number.isFinite(xgGames) || xgGames <= 0) {
        throw new Error('使用 xG 模式时必须填写覆盖场次 xg_games (>0)');
      }
      const leagueMu = (payload.league_mu != null && String(payload.league_mu).trim() !== '' && Number.isFinite(Number(payload.league_mu)))
        ? Number(payload.league_mu) : 2.60;
      const defH = (payload.def_index_home != null && String(payload.def_index_home).trim() !== '' && Number.isFinite(Number(payload.def_index_home)))
        ? Number(payload.def_index_home) : 1.0;
      const defA = (payload.def_index_away != null && String(payload.def_index_away).trim() !== '' && Number.isFinite(Number(payload.def_index_away)))
        ? Number(payload.def_index_away) : 1.0;
      if (leagueMu <= 0.2 || defH <= 0.1 || defA <= 0.1) {
        throw new Error('联赛均球 μ 与防守指数须为正数');
      }
      const muTeam = leagueMu / 2.0;
      const wXg = xgGames >= 6 ? 1.0 : 0.8;
      const lhShrunk = wXg * xgH + (1.0 - wXg) * muTeam;
      const laShrunk = wXg * xgA + (1.0 - wXg) * muTeam;
      lh = Math.max(0.06, Math.min(9.5, lhShrunk * defA));
      la = Math.max(0.06, Math.min(9.5, laShrunk * defH));
      mode = `独立xG(n=${xgGames}) · 浏览器实时精算`;
      xgMeta = {
        raw_lh: +xgH.toFixed(3), raw_la: +xgA.toFixed(3),
        shrunk_lh: +lhShrunk.toFixed(3), shrunk_la: +laShrunk.toFixed(3),
        adj_lh: +lh.toFixed(3), adj_la: +la.toFixed(3),
        shrunk: xgGames < 6, games: xgGames,
      };
    } else {
      let initFit = null, liveFit = null;
      const rhoExplicit = rho != null;
      if (p0 || iou) {
        if (p0) initFit = _fitLambdaFrom1x2Ou(p0, iou, iah, eng, rho, rhoExplicit);
        else if (iah && iou) initFit = _fitLambdaFromAsian(iah.line, iah.w1, iah.w2, iou.line, iou.w1, iou.w2, eng, rho, rhoExplicit);
        else if (iou) initFit = _fitLambdaFrom1x2Ou(null, iou, iah, eng, rho, rhoExplicit);
      }
      if (p1 || lou) {
        if (p1) {
          liveFit = _fitLambdaFrom1x2Ou(p1, lou || iou, lah || iah, eng, rho, rhoExplicit);
          mode = '1X2+OU · 浏览器实时精算';
        } else if ((lah || iah) && (lou || iou)) {
          const ahU = lah || iah, ouU = lou || iou;
          liveFit = _fitLambdaFromAsian(ahU.line, ahU.w1, ahU.w2, ouU.line, ouU.w1, ouU.w2, eng, rho, rhoExplicit);
          mode = '纯亚洲(AH+OU) · 浏览器实时精算';
        } else if (lou) {
          liveFit = _fitLambdaFrom1x2Ou(p0, lou, lah || iah, eng, rho, rhoExplicit);
          mode = '1X2+OU · 浏览器实时精算';
        }
      } else if (initFit) {
        liveFit = initFit;
        mode = p0 ? '1X2+OU(初盘) · 浏览器实时精算' : '纯亚洲(初盘) · 浏览器实时精算';
      } else {
        throw new Error('静态公开模式请填写「亚盘+大小球」「1X2+大小球」或「主/客场均 xG + 覆盖场次」进行浏览器实时精算');
      }
      [lh, la] = liveFit;
      if (initFit) {
        dLam = +((lh + la) - (initFit[0] + initFit[1])).toFixed(3);
        dDelta = +((lh - la) - (initFit[0] - initFit[1])).toFixed(3);
      }
    }

    const ahUse = lah || iah;
    const ouUse = lou || iou;
    if (ahUse) {
      const a0 = iah || ahUse;
      ahObj = { n: 1, ln_on: 1, calc_il: a0.line, calc_ll: ahUse.line, ll: ahUse.line, ihw: a0.w1, iaw: a0.w2, lhw: ahUse.w1, law: ahUse.w2, k1: 0.96, mid1: 0.92, lock_ratio: Math.abs(a0.line - ahUse.line) < 1e-9 ? 1 : 0 };
    }
    if (ouUse) {
      const o0 = iou || ouUse;
      ouObj = { n: 1, ln_on: 1, il: o0.line, ll: ouUse.line, iow: o0.w1, iuw: o0.w2, low: ouUse.w1, luw: ouUse.w2, k1: 0.96, mid1: 0.92 };
    }
    if (p1 || p0) {
      const m0 = i1x2Raw.length === 3 ? i1x2Raw : l1x2Raw;
      const m1 = l1x2Raw.length === 3 ? l1x2Raw : i1x2Raw;
      euObj = { n: 1, p0: p0 || p1, p1: p1 || p0, mean_init: m0, mean_live: m1, cv1: [0, 0, 0] };
    }

    const built = _buildScoreProfileWithMat(lh, la, ahObj ? ahObj.calc_ll : null, ouObj ? ouObj.ll : null, eng, rho, false, rho != null);
    const po = built.po;
    if (ttgRaw.length === 8 && ttgRaw.every(x => Number.isFinite(x) && x > 1.0)) {
      const probs8 = new Array(8).fill(0);
      for (let h = 0; h < built.mat.length; h++) {
        for (let a = 0; a < built.mat.length; a++) probs8[Math.min(7, h + a)] += built.mat[h][a];
      }
      const invs = ttgRaw.map(o => 1 / o);
      const sInv = invs.reduce((a, b) => a + b, 0);
      const pMkt = invs.map(x => x / sInv);
      const mktLam = [0, 1, 2, 3, 4, 5, 6, 7.6].reduce((s, g, i) => s + g * pMkt[i], 0);
      const mktVar = [0, 1, 2, 3, 4, 5, 6, 7.6].reduce((s, g, i) => s + ((g - mktLam) ** 2) * pMkt[i], 0);
      const bins = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => {
        const lbl = k < 7 ? `${k}球` : '7+球';
        const modP = probs8[k];
        return {
          k, label: lbl, odds: +ttgRaw[k].toFixed(2),
          mkt_pct: +(pMkt[k] * 100).toFixed(2), model_pct: +(modP * 100).toFixed(2),
          diff_pct: +((modP - pMkt[k]) * 100).toFixed(2),
          fair_odds: +(1 / Math.max(modP, 1e-4)).toFixed(2),
          rel_edge_pct: +((modP * ttgRaw[k] - 1) * 100).toFixed(1),
        };
      });
      const top2Idx = [0, 1, 2, 3, 4, 5, 6, 7].sort((a, b) => probs8[b] - probs8[a]).slice(0, 2);
      const dInvSum = top2Idx.reduce((s, k) => s + 1 / ttgRaw[k], 0);
      const dOdds = dInvSum > 1e-9 ? +(1 / dInvSum).toFixed(3) : null;
      const dCovP = top2Idx.reduce((s, k) => s + probs8[k], 0);
      const dEv = dOdds ? +((dCovP * dOdds - 1) * 100).toFixed(1) : null;
      po.ttg_compare = {
        source: String(payload.ttg_source || '手工总进球'),
        payout_pct: +(100 / sInv).toFixed(1),
        mkt_lam: +mktLam.toFixed(3),
        init_lam: null,
        mkt_disp: +(mktVar / Math.max(0.1, mktLam)).toFixed(3),
        delta_lam: +(Number(po.expected_g || 0) - mktLam).toFixed(3),
        dutching_top2: {
          bins: top2Idx.map(k => (k < 7 ? `${k}球` : '7+球')),
          odds: dOdds,
          cover_pct: +(dCovP * 100).toFixed(1),
          ev_pct: dEv,
        },
        bins,
      };
    }
    return {
      model_mode: mode,
      meta: { cp_no: '即时精算', league, kickoff: '', home, away },
      gate: { status: 'PASS', violations: [], soft_warnings: [] },
      consistency: { structure: '浏览器端纯 JS 实时求解（零服务器写盘）' },
      poisson: po, eu: euObj, ah: ahObj, ou: ouObj, dLam, dDelta, xg_meta: xgMeta, alerts: [], core_books: [], v534_picks: [],
      compact_text: `${home} vs ${away} (${league}) | λH=${po.lh} λA=${po.la} Λ=${po.expected_g} | 3席波胆: ${po.rec3.map(x => `${x.score}(${x.prob_pct}%)`).join('/')} | 竞彩总球: ${po.jc_ttg.text}`,
    };
  }

  window.fetch = async function (input, init) {
    const urlStr = typeof input === 'string' ? input : (input && (input.url || input.href)) || '';
    const m = urlStr.match(/(?:^|\/)api\/([^?#]+)(?:\?(.*))?$/);
    if (!m) return _origFetch(input, init);
    const ep = m[1];
    const params = new URLSearchParams(m[2] || '');
    try {
      const forceReload = params.get('refresh') === '1' || params.get('_force') === '1';
      if (ep === 'days') return _jsonResp(await _loadStaticJson('data/days.json', { force: forceReload }));
      if (ep === 'day') {
        const ds = params.get('date') || '';
        const eng = _normEngine(params.get('engine') || 'com_biv_k3t');
        try {
          const prebuilt = await _loadStaticJson(`data/days/${ds}.json`, { force: forceReload });
          if (prebuilt && Number(prebuilt.n_total || 0) > 0) {
            return _jsonResp(_rescoreDayPayload(prebuilt, eng, forceReload));
          }
        } catch (_e) {
          // 超过近期预导出窗口（>30 天）时回退至浏览器端全年归档即时重建
        }
        try {
          const rebuilt = await _buildDayFromKnn(ds, eng);
          if (rebuilt) return _jsonResp(rebuilt);
        } catch (_e2) {}
        return _jsonResp({ date: ds, weekday: _weekdayZh(ds), mode: 'daily_all', dir_name: ds, n_total: 0, n_finished: 0, n_upcoming: 0, n_pass: 0, sources_used: [], hit_summary: { n_total: 0, n_finished: 0 }, matches: [] });
      }
      if (ep === 'league_calibration') {
        return _jsonResp(await _loadStaticJson('data/league_calibration_com_biv_k3t.json', { force: forceReload }));
      }
      if (ep === 'v534_recent') return _jsonResp(await _loadStaticJson('data/v534_recent.json', { force: forceReload }));
      if (ep === 'history') return _jsonResp(await _loadStaticJson('data/history.json', { force: forceReload }));
      if (ep === 'similar') return _jsonResp(await _handleSimilar(params));
      if (ep === 'score_from_lambda') {
        const lh = Number(params.get('lh')), la = Number(params.get('la'));
        if (!Number.isFinite(lh) || !Number.isFinite(la) || lh <= 0.05 || la <= 0.05 || lh > 9.5 || la > 9.5) {
          throw new Error('λH 与 λA 须为 (0.05, 9.5] 范围内的有限数值');
        }
        const ahRaw = params.get('ah'), ouRaw = params.get('ou'), rhoRaw = params.get('rho');
        const ah = (ahRaw != null && ahRaw !== '' && Number.isFinite(Number(ahRaw))) ? Number(ahRaw) : null;
        const ou = (ouRaw != null && ouRaw !== '' && Number.isFinite(Number(ouRaw))) ? Number(ouRaw) : null;
        const rho = (rhoRaw != null && rhoRaw !== '' && Number.isFinite(Number(rhoRaw))) ? Number(rhoRaw) : null;
        const eng = _normEngine(params.get('engine') || 'com_biv_k3t');
        return _jsonResp(_buildScoreProfile(lh, la, ah, ou, eng, rho, rho != null));
      }
      if (ep === 'calc') {
        const payload = JSON.parse((init && init.body) || '{}');
        return _jsonResp(_handleManualCalc(payload));
      }
      if (ep === 'paste') {
        return _jsonResp({ error: '静态托管模式请切至「表单即时精算」输入亚盘/大小球或 xG（浏览器 5ms 实时出结果）' }, 400);
      }
      return _jsonResp({ error: '静态公开模式已禁用该操作' }, 403);
    } catch (e) {
      return _jsonResp({ error: String(e && e.message ? e.message : e) }, 400);
    }
  };
})();
