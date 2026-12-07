/* Brewhouse calculations. US units throughout (lb, oz, gal, °F) unless a name ends in _c / _l.
   Works in the browser (window.Calc) and in Node (module.exports) so it can be tested. */
(function (root) {
  const F2C = f => (f - 32) * 5 / 9, C2F = c => c * 9 / 5 + 32;
  const r1 = x => Math.round(x * 10) / 10, r2 = x => Math.round(x * 100) / 100, r3 = x => Math.round(x * 1000) / 1000;
  const num = (x, d = 0) => (x === '' || x == null || isNaN(+x)) ? d : +x;
  const isSugar = f => /sugar|extract/i.test(f.type || '');

  /* ---------- volumes ---------- */
  function volumes(recipe, eq) {
    const grain = (recipe.fermentables || []).filter(f => !isSugar(f)).reduce((s, f) => s + num(f.lb), 0);
    const boilMin = num(recipe.boil_min, eq.boil_min);
    const batch = num(recipe.batch_gal, eq.batch_gal);
    const cooled = batch + num(eq.trub_loss_gal);                       // wort volume after chilling
    const postBoil = cooled / (1 - num(eq.cooling_shrinkage_pct) / 100);    // hot, at end of boil
    const preBoil = postBoil + num(eq.boiloff_gal_per_hr) * boilMin / 60 - num(eq.top_up_gal);
    const absorb = grain * num(eq.grain_absorption_gal_per_lb, 0.12);
    const total = preBoil + absorb + num(eq.mash_loss_gal) + num(eq.deadspace_gal);
    const ratio = num((recipe.mash || {}).ratio_qt_lb, eq.mash_ratio_qt_per_lb || 1.5);
    let strike = grain * ratio / 4 + (eq.adjust_mash_for_deadspace ? num(eq.deadspace_gal) : 0);
    if (strike > total) strike = total;
    const sparge = Math.max(0, total - strike);
    const mashVol = strike + grain * 0.08;                                  // grain displaces ~0.08 gal/lb
    return { grain_lb: r2(grain), batch_gal: r2(batch), cooled_gal: r2(cooled), post_boil_gal: r2(postBoil), pre_boil_gal: r2(preBoil),
             absorption_gal: r2(absorb), total_water_gal: r2(total), strike_gal: r2(strike), sparge_gal: r2(sparge),
             mash_volume_gal: r2(mashVol), fits_tun: mashVol <= num(eq.mash_tun_gal, 99) };
  }

  /* strike water temperature by heat balance (grain 0.4 BTU/lb·°F, tun at grain temp) */
  function strikeTemp(recipe, eq, vol) {
    const m = recipe.mash || {}, step = (m.steps || [])[0]; if (!step || !vol.strike_gal) return null;
    const tg = num(m.grain_temp_f, eq.grain_temp_f || 68), tm = num(step.temp_f, 152);
    const water = vol.strike_gal * 8.33, heat = vol.grain_lb * 0.4 + num(eq.mash_tun_lb) * num(eq.tun_specific_heat, 0.12);
    return r1(tm + heat * (tm - tg) / water);
  }

  /* ---------- gravity, color, bitterness ---------- */
  function gravity(recipe, eq, vol) {
    const eff = num(recipe.efficiency, eq.efficiency) / 100;
    let pts = 0;
    for (const f of recipe.fermentables || []) pts += num(f.ppg) * num(f.lb) * (isSugar(f) ? 1 : eff);
    const og = 1 + pts / vol.cooled_gal / 1000;
    const pre = 1 + pts / vol.pre_boil_gal / 1000;
    const att = Math.max(0, ...((recipe.yeast || []).map(y => num(y.attenuation)))) || 75;
    const fg = 1 + (og - 1) * (1 - att / 100);
    return { og: r3(og), fg: r3(fg), pre_boil_sg: r3(pre), abv: r1((og - fg) * 131.25), attenuation: att };
  }

  function srm(recipe, vol) {
    const mcu = (recipe.fermentables || []).reduce((s, f) => s + num(f.lb) * num(f.color_l), 0) / vol.cooled_gal;
    return r1(1.4922 * Math.pow(mcu, 0.6859));
  }

  const tinsethUtil = (sg, min) => 1.65 * Math.pow(0.000125, sg - 1) * (1 - Math.exp(-0.04 * min)) / 4.15;
  const whirlpoolFactor = tf => tf <= 140 ? 0 : Math.min(1, 2.39e11 * Math.exp(-9773 / (F2C(tf) + 273.15)));

  function ibu(recipe, eq, vol, grav) {
    const boilMin = num(recipe.boil_min, eq.boil_min), sg = (grav.pre_boil_sg + grav.og) / 2;
    const wp = recipe.whirlpool || {}, util = num(eq.hop_utilization_pct, 100) / 100;
    let total = 0; const per = [];
    for (const h of recipe.hops || []) {
      const mgL = num(h.alpha) / 100 * num(h.oz) * 7490 / vol.post_boil_gal;
      let u = 0, use = (h.use || 'Boil').toLowerCase();
      if (use === 'boil') u = tinsethUtil(sg, Math.min(num(h.min), boilMin));
      else if (use === 'first wort') u = tinsethUtil(sg, boilMin) * 1.1;
      else if (use === 'mash') u = tinsethUtil(sg, boilMin) * 0.2;
      else if (use === 'whirlpool') u = tinsethUtil(sg, num(h.min, num(wp.min, 15))) * whirlpoolFactor(num(h.temp_f, num(wp.temp_f, 200) || 200));
      const x = mgL * u * util; per.push(r1(x)); total += x;
    }
    return { ibu: r1(total), per_hop: per };
  }

  /* ---------- water chemistry ---------- */
  // ppm added per gram in one gallon
  const SALTS = {
    gypsum: { label: 'Gypsum (CaSO4)', ca: 61.5, so4: 147.4 },
    cacl2: { label: 'Calcium chloride (CaCl2)', ca: 72.0, cl: 127.4 },
    epsom: { label: 'Epsom salt (MgSO4)', mg: 26.1, so4: 103.0 },
    nacl: { label: 'Canning salt (NaCl)', na: 103.9, cl: 160.3 },
    nahco3: { label: 'Baking soda (NaHCO3)', na: 72.3, hco3: 191.9 },
  };
  const IONS = ['ca', 'mg', 'na', 'so4', 'cl', 'hco3'];

  function ionsFor(src, saltsG, gal) {
    const out = {}; IONS.forEach(i => out[i] = num(src[i]));
    if (gal > 0) for (const [k, g] of Object.entries(saltsG || {})) for (const i of IONS) out[i] += num(g) * (SALTS[k]?.[i] || 0) / gal;
    IONS.forEach(i => out[i] = Math.round(out[i]));
    return out;
  }

  // Solve non-negative salt grams per gallon that best match a target (Ca, Mg, Na, SO4, Cl). Coordinate descent.
  function solveSalts(target, src) {
    const keys = ['gypsum', 'cacl2', 'epsom', 'nacl'], ions = ['ca', 'mg', 'na', 'so4', 'cl'];
    const w = { ca: 1, mg: 1, na: 1, so4: 1, cl: 1 }, x = { gypsum: 0, cacl2: 0, epsom: 0, nacl: 0 };
    const resid = () => ions.map(i => num(target[i]) - num(src[i]) - keys.reduce((s, k) => s + x[k] * (SALTS[k][i] || 0), 0));
    for (let it = 0; it < 400; it++) for (const k of keys) {
      const r = resid(); let a = 0, b = 0;
      ions.forEach((i, j) => { const c = SALTS[k][i] || 0; a += w[i] * c * c; b += w[i] * c * r[j]; });
      if (a > 0) x[k] = Math.max(0, x[k] + b / a);
    }
    return x;   // g per gallon
  }

  // Mash pH estimate: grist distilled-water pH and buffering, shifted by residual alkalinity and acid.
  function grainPH(f) {
    const n = (f.name || '').toLowerCase(), L = num(f.color_l);
    if (isSugar(f) || /rice hull/.test(n)) return null;
    if (/acidulated|acid malt|sauermalz/.test(n)) return 3.4;
    if (/roast|black|chocolate|carafa|midnight|blackprinz|coffee/.test(n) || L >= 200) return 4.71;
    if (/crystal|caramel|cara|special b|honey|aroma/.test(n) && !/carapils|carafoam/.test(n)) return 5.22 - 0.00504 * L;
    if (/flaked|torrified|oats$|corn|rice/.test(n) || (f.type || '').toLowerCase() === 'adjunct') return 5.9;
    return L <= 4 ? 5.72 : 5.6 - 0.004 * L;
  }
  function mashPH(recipe, water, acidMl, acid) {
    let B = 0, s = 0;
    for (const f of recipe.fermentables || []) {
      const ph = grainPH(f); if (ph == null) continue;
      const kg = num(f.lb) * 0.4536, b = ph < 5 ? 50 : 40;     // mEq/(kg·pH)
      B += b * kg; s += b * kg * ph;
    }
    if (!B) return { ph: null, buffer: 0, di_ph: null };
    const di = s / B, L = water.strike_gal * 3.785, ions = water.mash_ions;
    const ra = (ions.hco3 * 50 / 61) - ions.ca / 1.4 - ions.mg / 1.7;     // ppm as CaCO3
    const raMeq = ra / 50 * L;
    const ph = di + raMeq / B - num(acidMl) * num(acid.meq_per_ml, 11.8) / B;
    return { ph: r2(ph), buffer: B, di_ph: r2(di), ra_ppm: Math.round(ra), ra_meq: raMeq };
  }

  function waterPlan(recipe, eq, vol, waterCfg) {
    const w = recipe.water || {}, src = w.source || waterCfg.source, acid = waterCfg.acid;
    const perGal = w.salts_g_per_gal || {};
    const strikeSalts = {}, spargeSalts = {};
    for (const k of Object.keys(SALTS)) {
      const g = num(perGal[k]); if (!g) continue;
      strikeSalts[k] = r1(g * vol.strike_gal);
      spargeSalts[k] = w.salt_sparge === false ? 0 : r1(g * vol.sparge_gal);
    }
    const mashIons = ionsFor(src, strikeSalts, vol.strike_gal);
    const allSalts = {}; for (const k of Object.keys(SALTS)) allSalts[k] = num(strikeSalts[k]) + num(spargeSalts[k]);
    const kettleIons = ionsFor(src, allSalts, vol.total_water_gal);
    const target = num(w.target_ph, 5.4);
    const base = mashPH(recipe, { strike_gal: vol.strike_gal, mash_ions: mashIons }, 0, acid);
    let lactic = w.lactic_ml_override != null && w.lactic_ml_override !== '' ? num(w.lactic_ml_override)
      : (base.ph != null ? Math.max(0, (base.ph - target) * base.buffer / acid.meq_per_ml) : 0);
    lactic = r1(lactic);
    const est = mashPH(recipe, { strike_gal: vol.strike_gal, mash_ions: mashIons }, lactic, acid);
    const spargeAcid = w.acidify_sparge ? r1(vol.sparge_gal * num(w.sparge_lactic_ml_per_gal, 0.25)) : 0;
    return { source: src, strike: { gal: vol.strike_gal, salts_g: strikeSalts, lactic_ml: lactic },
             sparge: { gal: vol.sparge_gal, salts_g: spargeSalts, lactic_ml: spargeAcid },
             mash_ions: mashIons, kettle_ions: kettleIons, so4_cl: kettleIons.cl ? r2(kettleIons.so4 / kettleIons.cl) : null,
             ph_no_acid: base.ph, ph_est: est.ph, target_ph: target, ra_ppm: est.ra_ppm };
  }

  /* ---------- controller (Brew House Pi) recipe ---------- */
  const fmtOz = oz => (oz >= 1 ? r2(oz) : r2(oz)) + ' oz';
  function fmtAmt(m) { return (m.amount != null && m.amount !== '' ? r2(+m.amount) + ' ' + (m.unit || '') + ' ' : '').trim(); }

  function controllerRecipe(recipe, eq, c) {
    const m = recipe.mash || {}, wp = recipe.whirlpool || {}, boilMin = num(recipe.boil_min, eq.boil_min);
    const hops = [], wpAdds = [], dry = [], mashAdds = [];
    for (const h of recipe.hops || []) {
      const label = `${fmtOz(num(h.oz))} ${h.name}` + (h.alpha ? ` (${r1(+h.alpha)}% AA)` : '');
      const use = (h.use || 'Boil').toLowerCase();
      if (use === 'boil') hops.push({ name: label, min: Math.min(num(h.min), boilMin), kind: 'hop', oz: num(h.oz), alpha: num(h.alpha) });
      else if (use === 'first wort') hops.push({ name: label + ' - first wort', min: boilMin, kind: 'hop', oz: num(h.oz), alpha: num(h.alpha) });
      else if (use === 'whirlpool') wpAdds.push(label + (h.min ? ` (${h.min} min)` : ''));
      else if (use === 'mash') mashAdds.push(label);
      else if (use === 'dry hop') dry.push(label + (h.day ? ` - day ${h.day}` : ''));
    }
    for (const x of recipe.misc || []) {
      const label = `${fmtAmt(x)} ${x.name}`.trim(), use = (x.use || '').toLowerCase();
      if (use === 'boil') hops.push({ name: label, min: Math.min(num(x.min), boilMin), kind: 'misc' });
      else if (use === 'whirlpool') wpAdds.push(label);
      else if (use === 'mash') mashAdds.push(label);
    }
    hops.sort((a, b) => b.min - a.min);
    const steps = (m.steps || []).map(s => ({ name: s.name || 'Mash', temp: r2(F2C(num(s.temp_f))), min: num(s.min) }));
    const wpTemp = num(wp.temp_f);
    const wv = c.water, salts = o => Object.entries(o.salts_g).filter(([, g]) => g > 0).map(([k, g]) => `${g} g ${SALTS[k].label}`);
    return {
      name: recipe.name || 'Untitled brew', tilt: (recipe.ferment || {}).tilt || '',
      heat_enabled: true,
      hlt_temp: r2(F2C(num(m.hlt_temp_f, steps[0] ? C2F(steps[0].temp) : 152))),
      strike_temp: r2(F2C(num(m.strike_temp_f) || c.strike_temp_f || 165)),
      mash: steps.length ? steps : [{ name: 'Saccharification', temp: 66.7, min: 60 }],
      mashout: m.mashout !== false, mashout_temp: r2(F2C(num(m.mashout_temp_f, 168))), mashout_min: num(m.mashout_min, 10),
      boil_min: boilMin, boil_power: num(recipe.boil_power, eq.boil_power_pct || 70),
      hops,
      whirlpool_min: num(wp.min, 0), whirlpool_temp: wpTemp ? r2(F2C(wpTemp)) : 0,
      whirlpool_additions: wpAdds, mash_additions: mashAdds, dry_hops: dry,
      water: { strike_gal: c.volumes.strike_gal, sparge_gal: c.volumes.sparge_gal, total_gal: c.volumes.total_water_gal,
               pre_boil_gal: c.volumes.pre_boil_gal, strike_salts: salts(wv.strike), sparge_salts: salts(wv.sparge),
               strike_lactic_ml: wv.strike.lactic_ml, sparge_lactic_ml: wv.sparge.lactic_ml,
               sparge_temp_f: num(m.sparge_temp_f, 168), target_ph: wv.target_ph },
      targets: { og: c.og, fg: c.fg, abv: c.abv, ibu: c.ibu, srm: c.srm, pre_boil_sg: c.pre_boil_sg },
      ferment_temp_f: num((recipe.ferment || {}).temp_f, 0) || null,
      yeast: (recipe.yeast || []).map(y => [y.lab, y.code, y.name].filter(Boolean).join(' ')),
      source: { app: 'brewhouse', id: recipe.id, updated: recipe.updated },
    };
  }

  function computeAll(recipe, eq, waterCfg) {
    const vol = volumes(recipe, eq), g = gravity(recipe, eq, vol), b = ibu(recipe, eq, vol, g);
    const c = Object.assign({ volumes: vol }, g, { ibu: b.ibu, ibu_per_hop: b.per_hop, srm: srm(recipe, vol), strike_temp_f: strikeTemp(recipe, eq, vol) });
    c.water = waterPlan(recipe, eq, vol, waterCfg);
    c.controller = controllerRecipe(recipe, eq, c);
    return c;
  }

  const api = { F2C, C2F, SALTS, IONS, volumes, strikeTemp, gravity, srm, ibu, tinsethUtil, whirlpoolFactor, ionsFor, solveSalts,
                mashPH, grainPH, waterPlan, controllerRecipe, computeAll, num, r1, r2, r3, isSugar };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Calc = api;
})(typeof window !== 'undefined' ? window : globalThis);
