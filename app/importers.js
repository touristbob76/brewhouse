/* Convert BeerXML and Brewfather recipes into Brewhouse recipes (US units). Browser: window.Importers; Node: module.exports. */
(function (root) {
  const KG2LB = 2.20462, G2OZ = 1 / 28.3495, L2GAL = 1 / 3.78541;
  const C2F = c => c * 9 / 5 + 32, r2 = x => Math.round(x * 100) / 100, r1 = x => Math.round(x * 10) / 10;
  const num = (x, d = 0) => (x === '' || x == null || isNaN(+x)) ? d : +x;
  const slug = s => (s || 'recipe').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'recipe';

  function hopUse(u, temp) {
    u = (u || '').toLowerCase();
    if (u.includes('dry')) return 'Dry Hop';
    if (u.includes('first')) return 'First Wort';
    if (u.includes('mash')) return 'Mash';
    if (u.includes('aroma') || u.includes('whirlpool') || u.includes('hopstand') || u.includes('hop stand')) return 'Whirlpool';
    return 'Boil';
  }
  function fermType(t, name) {
    t = (t || '').toLowerCase(); name = (name || '').toLowerCase();
    if (t.includes('sugar') || /sugar|honey|syrup|lactose|dextrose/.test(name)) return 'Sugar';
    if (t.includes('extract') || /\b(dme|lme)\b|extract/.test(name)) return 'Extract';
    if (t.includes('adjunct') || /flaked|torrified|rice hull/.test(name)) return 'Adjunct';
    return 'Grain';
  }
  function miscUse(u) {
    u = (u || '').toLowerCase();
    if (u.includes('mash')) return 'Mash';
    if (u.includes('sparge')) return 'Sparge';
    if (u.includes('whirl') || u.includes('flameout') || u.includes('aroma')) return 'Whirlpool';
    if (u.includes('boil')) return 'Boil';
    if (u.includes('bottl')) return 'Bottling';
    if (u.includes('secondary')) return 'Secondary';
    if (u.includes('primary') || u.includes('ferment')) return 'Primary';
    return 'Boil';
  }
  // convert a metric misc amount to a friendlier US unit
  function miscAmount(amount, unit, isWeight) {
    unit = (unit || '').toLowerCase();
    if (unit === 'g' || unit === 'kg' || isWeight === true) {
      const g = unit === 'kg' || (isWeight === true && !unit) ? amount * 1000 : amount;
      return g >= 56 ? { amount: r2(g * G2OZ), unit: 'oz' } : { amount: r2(g), unit: 'g' };
    }
    if (unit === 'l') return { amount: r2(amount * 1000), unit: 'ml' };
    if (unit === 'items' || unit === 'item' || unit === 'pkg') return { amount: r2(amount), unit: 'each' };
    return { amount: r2(amount), unit: unit || '' };
  }

  function base(name) {
    return { id: slug(name), name: name || 'Imported recipe', style: '', author: '', notes: '',
             batch_gal: 5.25, boil_min: 60, efficiency: null, fermentables: [], hops: [], misc: [], yeast: [],
             mash: { steps: [], mashout: true, mashout_temp_f: 168, mashout_min: 10, sparge_temp_f: 168 },
             whirlpool: { min: 0, temp_f: 0 }, water: { target_ph: 5.4, salts_g_per_gal: {} }, ferment: { temp_f: null, tilt: '' } };
  }

  /* ---------- BeerXML 1.0 ---------- */
  function parseBeerXML(text) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('Not a valid XML file');
    const kids = (el, tag) => el ? Array.from(el.childNodes).filter(c => c.nodeType === 1 && c.tagName.toUpperCase() === tag) : [];
    const one = (el, tag) => kids(el, tag)[0];
    const val = (el, tag) => { const x = one(el, tag); return x ? x.textContent.trim() : ''; };
    const recs = doc.getElementsByTagName('RECIPE');
    if (!recs.length) throw new Error('No <RECIPE> found in this file');
    return Array.from(recs).map(R => {
      const r = base(val(R, 'NAME'));
      r.author = val(R, 'BREWER'); r.notes = val(R, 'NOTES');
      r.style = val(one(R, 'STYLE'), 'NAME');
      r.batch_gal = r2(num(val(R, 'BATCH_SIZE'), 19.87) * L2GAL);
      r.boil_min = num(val(R, 'BOIL_TIME'), 60);
      const eff = num(val(R, 'EFFICIENCY'), 0); if (eff) r.efficiency = eff;
      for (const f of kids(one(R, 'FERMENTABLES'), 'FERMENTABLE')) {
        const yld = num(val(f, 'YIELD'), 75), type = fermType(val(f, 'TYPE'), val(f, 'NAME'));
        r.fermentables.push({ name: val(f, 'NAME'), maker: val(f, 'SUPPLIER'), type, color_l: r1(num(val(f, 'COLOR'))),
                              ppg: r1(yld * 46.21 / 100), lb: r2(num(val(f, 'AMOUNT')) * KG2LB) });
      }
      for (const h of kids(one(R, 'HOPS'), 'HOP')) {
        const use = hopUse(val(h, 'USE')), t = num(val(h, 'TIME'));
        const hop = { name: val(h, 'NAME'), alpha: num(val(h, 'ALPHA')), oz: r2(num(val(h, 'AMOUNT')) * 1000 * G2OZ), use, min: t };
        if (use === 'Dry Hop') { hop.day = Math.round(t / 1440) || null; hop.min = 0; }
        if (use === 'Whirlpool') { const tc = num(val(h, 'HOPSTAND_TEMP') || val(h, 'TEMPERATURE'), 0); hop.temp_f = tc ? r1(C2F(tc)) : null; }
        r.hops.push(hop);
      }
      for (const m of kids(one(R, 'MISCS'), 'MISC')) {
        const isW = val(m, 'AMOUNT_IS_WEIGHT').toUpperCase() === 'TRUE', disp = val(m, 'DISPLAY_AMOUNT').match(/^([\d.]+)\s*([a-zA-Z ]*)/);
        let a = disp ? miscAmount(+disp[1], /item|each|tab|pkg/i.test(disp[2]) ? 'items' : disp[2].trim(), null) : miscAmount(num(val(m, 'AMOUNT')), isW ? 'kg' : 'l', isW);
        if (!disp && !isW && /tablet|whirlfloc|campden|servomyces/i.test(val(m, 'NAME')) && num(val(m, 'AMOUNT')) >= 0.5) a = { amount: num(val(m, 'AMOUNT')), unit: 'each' };
        r.misc.push(Object.assign({ name: val(m, 'NAME'), type: val(m, 'TYPE'), use: miscUse(val(m, 'USE')), min: num(val(m, 'TIME')) }, a));
      }
      for (const y of kids(one(R, 'YEASTS'), 'YEAST'))
        r.yeast.push({ name: val(y, 'NAME'), lab: val(y, 'LABORATORY'), code: val(y, 'PRODUCT_ID'), attenuation: num(val(y, 'ATTENUATION'), 75) });
      const steps = kids(one(one(R, 'MASH'), 'MASH_STEPS'), 'MASH_STEP');
      for (const s of steps) {
        const name = val(s, 'NAME'), tf = r1(C2F(num(val(s, 'STEP_TEMP'))));
        if (/mash ?out/i.test(name)) { r.mash.mashout = true; r.mash.mashout_temp_f = tf; r.mash.mashout_min = num(val(s, 'STEP_TIME'), 10); continue; }
        if (/sparge/i.test(name)) { r.mash.sparge_temp_f = tf; continue; }
        r.mash.steps.push({ name: name || 'Mash', temp_f: tf, min: num(val(s, 'STEP_TIME'), 60) });
      }
      const sp = num(val(one(R, 'MASH'), 'SPARGE_TEMP'), 0); if (sp) r.mash.sparge_temp_f = r1(C2F(sp));
      const gt = num(val(one(R, 'MASH'), 'GRAIN_TEMP'), 0); if (gt) r.mash.grain_temp_f = r1(C2F(gt));
      const ft = num(val(R, 'PRIMARY_TEMP'), 0); if (ft) r.ferment.temp_f = r1(C2F(ft));
      finishWhirlpool(r);
      r.source = { type: 'beerxml' };
      return r;
    });
  }

  /* ---------- Brewfather (API v2 "complete" recipe or exported JSON) ---------- */
  function parseBrewfather(o) {
    if (Array.isArray(o)) return o.flatMap(parseBrewfather);
    if (o.recipe && !o.fermentables) o = o.recipe;         // batch export wraps the recipe
    const r = base(o.name);
    r.author = o.author || ''; r.notes = o.notes || o.teaser || '';
    r.style = (o.style && o.style.name) || '';
    const eq = o.equipment || {};
    r.batch_gal = r2(num(o.batchSize || eq.batchSize, 19.87) * L2GAL);
    r.boil_min = num(o.boilTime || eq.boilTime, 60);
    if (o.efficiency || eq.efficiency) r.efficiency = num(o.efficiency || eq.efficiency);
    for (const f of o.fermentables || []) {
      // Brewfather: amount in kg, color in °L (Lovibond), potential as SG (e.g. 1.037)
      const pot = num(f.potential, 0), ppg = pot > 1 ? (pot - 1) * 1000 : num(f.potentialPercentage, 75) * 46.21 / 100;
      r.fermentables.push({ name: f.name, maker: f.supplier || '', type: fermType(f.type || f.grainCategory, f.name),
                            color_l: r1(num(f.color)), ppg: r1(ppg), lb: r2(num(f.amount) * KG2LB) });
    }
    for (const h of o.hops || []) {
      const use = hopUse(h.use, h.temp), hop = { name: h.name, alpha: num(h.alpha), oz: r2(num(h.amount) * G2OZ), use, min: num(h.time) };
      if (use === 'Dry Hop') { hop.day = h.day || (h.time ? (num(h.time) <= 30 ? num(h.time) : Math.round(num(h.time) / 1440)) : null); hop.min = 0; }
      if (use === 'Whirlpool') hop.temp_f = h.temp ? r1(C2F(num(h.temp))) : null;
      r.hops.push(hop);
    }
    for (const m of o.miscs || []) {
      const a = miscAmount(num(m.amount), m.unit, null);
      r.misc.push(Object.assign({ name: m.name, type: m.type || '', use: miscUse(m.use), min: num(m.time) }, a));
    }
    for (const y of o.yeasts || [])
      r.yeast.push({ name: y.name, lab: y.laboratory || '', code: y.productId || '', attenuation: num(y.attenuation, 75) });
    for (const s of (o.mash && o.mash.steps) || []) {
      const name = s.name || s.type || 'Mash', tf = r1(C2F(num(s.stepTemp)));
      if (/mash ?out/i.test(name)) { r.mash.mashout = true; r.mash.mashout_temp_f = tf; r.mash.mashout_min = num(s.stepTime, 10); continue; }
      if (/sparge/i.test(name) || /sparge/i.test(s.type || '')) { r.mash.sparge_temp_f = tf; continue; }
      r.mash.steps.push({ name, temp_f: tf, min: num(s.stepTime, 60) });
    }
    const fs = ((o.fermentation && o.fermentation.steps) || [])[0]; if (fs && fs.stepTemp) r.ferment.temp_f = r1(C2F(num(fs.stepTemp)));
    if (o.mashPh) r.water.target_ph = num(o.mashPh, 5.4);
    finishWhirlpool(r);
    r.source = { type: 'brewfather', id: o._id || '' };
    return [r];
  }

  // If whirlpool hops exist, set the whirlpool hold from them (longest time, first temperature found)
  function finishWhirlpool(r) {
    const wp = r.hops.filter(h => h.use === 'Whirlpool');
    if (!r.mash.steps.length) r.mash.steps.push({ name: 'Saccharification', temp_f: 152, min: 60 });
    if (!wp.length) return;
    r.whirlpool.min = Math.max(15, ...wp.map(h => num(h.min)));
    const t = wp.find(h => h.temp_f); r.whirlpool.temp_f = t ? t.temp_f : 180;
  }

  // Fill missing ppg / colour / alpha from the ingredient database by name
  function enrich(recipe, db) {
    const find = (list, name) => {
      const n = (name || '').toLowerCase();
      return list.find(x => x.name.toLowerCase() === n) || list.find(x => n && (x.name.toLowerCase().includes(n) || n.includes(x.name.toLowerCase())));
    };
    for (const f of recipe.fermentables) { const m = find(db.fermentables || [], f.name); if (m) { if (!f.ppg) f.ppg = m.ppg; if (!f.color_l && f.color_l !== 0) f.color_l = m.color_l; } }
    for (const h of recipe.hops) { const m = find(db.hops || [], h.name); if (m && !h.alpha) h.alpha = m.alpha; }
    return recipe;
  }

  const api = { parseBeerXML, parseBrewfather, enrich, slug };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Importers = api;
})(typeof window !== 'undefined' ? window : globalThis);
