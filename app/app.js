/* Brewhouse recipe app. Data lives in the private GitHub repo:
   recipes/<id>.json, data/inventory.json, data/equipment.json, data/water.json, data/ingredients/*.json, brewday/next.json */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const { num, r1, r2 } = Calc;
const HOP_USES = ['Boil', 'First Wort', 'Mash', 'Whirlpool', 'Dry Hop'];
const MISC_USES = ['Boil', 'Mash', 'Sparge', 'Whirlpool', 'Primary', 'Secondary', 'Bottling'];
const FERM_TYPES = ['Grain', 'Adjunct', 'Sugar', 'Extract'];

const S = { tab: 'recipes', recipes: [], recipe: null, dirty: false, db: { fermentables: [], hops: [], yeasts: [], misc: [] },
            inventory: { items: [] }, equipment: {}, water: {}, next: {}, ingTab: 'fermentables', imports: [] };

function toast(msg, ms = 2500) { const t = $('toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(t._h); t._h = setTimeout(() => t.style.display = 'none', ms); }
function status(msg) { $('status').textContent = msg || ''; }
async function guard(fn, busy) { try { if (busy) status(busy); return await fn(); } catch (e) { console.error(e); toast(e.message, 5000); status('⚠ ' + e.message); } finally { if (busy) status(''); } }

/* ---------- loading ---------- */
async function loadAll() {
  const c = GH.cfg();
  if (!c.repo || !c.token) { S.tab = 'settings'; render(); return; }
  await guard(async () => {
    const [eq, water, inv, next, f, h, y, m] = await Promise.all([
      GH.readJSON('data/equipment.json', {}), GH.readJSON('data/water.json', {}), GH.readJSON('data/inventory.json', { items: [] }),
      GH.readJSON('brewday/next.json', {}), GH.readJSON('data/ingredients/fermentables.json', []), GH.readJSON('data/ingredients/hops.json', []),
      GH.readJSON('data/ingredients/yeasts.json', []), GH.readJSON('data/ingredients/misc.json', [])]);
    Object.assign(S, { equipment: eq, water: water, inventory: inv, next: next || {}, db: { fermentables: f, hops: h, yeasts: y, misc: m } });
    await loadRecipeList();
  }, 'Loading from GitHub…');
  fillDatalists(); render();
}
function loadCached() {
  S.equipment = GH.cacheGet('data/equipment.json', {}); S.water = GH.cacheGet('data/water.json', {});
  S.inventory = GH.cacheGet('data/inventory.json', { items: [] }); S.next = GH.cacheGet('brewday/next.json', {});
  ['fermentables', 'hops', 'yeasts', 'misc'].forEach(k => S.db[k] = GH.cacheGet(`data/ingredients/${k}.json`, []));
  S.recipes = GH.cacheGet('recipes:list', []);
}
async function loadRecipeList() {
  const files = (await GH.list('recipes')).filter(f => f.name.endsWith('.json'));
  const out = await Promise.all(files.map(async f => { try { const r = await GH.readJSON(f.path); return { path: f.path, id: r.id, name: r.name, style: r.style, updated: r.updated, c: r.computed ? { og: r.computed.og, abv: r.computed.abv, ibu: r.computed.ibu, srm: r.computed.srm } : null }; } catch (e) { return null; } }));
  S.recipes = out.filter(Boolean).sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
  localStorage.setItem('bh_cache:recipes:list', JSON.stringify(S.recipes));
}
function fillDatalists() {
  $('dl_ferm').innerHTML = S.db.fermentables.map(f => `<option value="${esc(f.name)}${f.maker ? ' - ' + esc(f.maker) : ''}">`).join('');
  $('dl_hops').innerHTML = S.db.hops.map(h => `<option value="${esc(h.name)}">`).join('');
  $('dl_yeast').innerHTML = S.db.yeasts.map(y => `<option value="${esc(y.lab + ' ' + y.code + ' ' + y.name)}">`).join('');
  $('dl_misc').innerHTML = S.db.misc.map(m => `<option value="${esc(m.name)}">`).join('');
}

/* ---------- tabs ---------- */
document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => {
  if (S.dirty && S.tab === 'recipes' && S.recipe && !confirm('Leave without saving this recipe?')) return;
  if (S.tab === 'recipes') { S.recipe = null; S.dirty = false; }
  S.tab = b.dataset.tab; render();
});
function render() {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
  const v = $('view');
  ({ recipes: () => S.recipe ? renderEditor() : renderRecipeList(), inventory: renderInventory, ingredients: renderIngredients,
     import: renderImport, setup: renderSetup, settings: renderSettings })[S.tab](v);
}
window.addEventListener('beforeunload', e => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });

/* ---------- recipe list ---------- */
function srmColor(srm) {   // approximate SRM -> RGB
  const s = Math.min(40, Math.max(1, srm || 1)); const r = Math.round(Math.min(255, Math.max(0, 255 * Math.pow(0.975, s)))), g = Math.round(Math.min(255, Math.max(0, 245 * Math.pow(0.88, s)))), b = Math.round(Math.min(255, Math.max(0, 220 * Math.pow(0.7, s))));
  return `rgb(${r},${g},${b})`;
}
function renderRecipeList(v = $('view')) {
  v.innerHTML = `<div class="card"><h3>Recipes <span class="sp"></span><button onclick="refresh()">Refresh</button><button class="pri" onclick="newRecipe()">+ New recipe</button></h3>
   <input class="w" id="rq" placeholder="Search recipes" oninput="filterRecipes()">
   <div class="list" id="rlist"></div></div>`;
  filterRecipes();
}
function filterRecipes() {
  const q = ($('rq')?.value || '').toLowerCase(), nextPath = S.next && S.next.path;
  const rows = S.recipes.filter(r => !q || (r.name + ' ' + (r.style || '')).toLowerCase().includes(q));
  $('rlist').innerHTML = rows.length ? rows.map(r => `<div class="item" onclick="openRecipe('${esc(r.path)}')">
    <span class="swatch" style="background:${srmColor(r.c?.srm)}"></span>
    <div class="grow"><b>${esc(r.name)}</b> ${r.path === nextPath ? '<span class="pill next">next brew day</span>' : ''}<div class="mut small">${esc(r.style || '')}</div></div>
    <div class="small mut hide-sm">${r.c ? `OG ${r.c.og.toFixed(3)} · ${r.c.abv}% · ${r.c.ibu} IBU` : ''}</div></div>`).join('')
    : `<div class="mut" style="padding:8px">No recipes yet. Create one, or bring them in from the Import tab.</div>`;
}
async function refresh() { await loadAll(); toast('Up to date with GitHub'); }

/* ---------- recipe editor ---------- */
function blankRecipe() {
  const eq = S.equipment;
  return { id: '', name: 'New recipe', style: '', author: '', notes: '', batch_gal: eq.batch_gal || 5.25, boil_min: eq.boil_min || 60, efficiency: eq.efficiency || 70,
    fermentables: [], hops: [], misc: [], yeast: [],
    mash: { steps: [{ name: 'Saccharification', temp_f: 152, min: 60 }], mashout: true, mashout_temp_f: 168, mashout_min: 10, sparge_temp_f: 168, ratio_qt_lb: eq.mash_ratio_qt_per_lb || 1.5, grain_temp_f: eq.grain_temp_f || 68 },
    whirlpool: { min: eq.whirlpool_min || 15, temp_f: 180 }, water: { target: 'Balanced', target_ph: 5.4, salts_g_per_gal: {}, salt_sparge: true }, ferment: { temp_f: 66, tilt: '' } };
}
function normalize(r) {
  const b = blankRecipe();
  for (const k of Object.keys(b)) if (r[k] == null) r[k] = b[k];
  r.mash = Object.assign({}, b.mash, r.mash); r.whirlpool = Object.assign({}, b.whirlpool, r.whirlpool);
  r.water = Object.assign({}, b.water, r.water); r.ferment = Object.assign({}, b.ferment, r.ferment);
  if (!r.efficiency) r.efficiency = S.equipment.efficiency || 70;
  return r;
}
function newRecipe() { S.recipe = blankRecipe(); S.recipePath = null; S.dirty = true; render(); }
async function openRecipe(path) {
  await guard(async () => { const r = await GH.readJSON(path); S.recipe = normalize(r); S.recipePath = path; S.dirty = false; render(); window.scrollTo(0, 0); }, 'Opening…');
}
const R = () => S.recipe;
function setv(path, value, rerender = true) {
  const keys = path.split('.'); let o = S.recipe;
  for (let i = 0; i < keys.length - 1; i++) o = o[keys[i]];
  o[keys.at(-1)] = value; S.dirty = true;
  if (rerender) renderEditor(); else updateStats();
}
const inp = (path, val, type = 'text', extra = '') => `<input type="${type}" ${type === 'number' ? 'step="any"' : ''} value="${esc(val ?? '')}" onchange="setv('${path}', ${type === 'number' ? 'this.value===\'\'?null:+this.value' : 'this.value'})" ${extra}>`;
const sel = (path, val, opts) => `<select onchange="setv('${path}', this.value)">${opts.map(o => `<option ${o === val ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;

function compute() { return Calc.computeAll(S.recipe, S.equipment, S.water); }

function have(kind, name) {   // amount on hand in inventory, matched by name
  const n = (name || '').toLowerCase();
  return S.inventory.items.filter(i => i.kind === kind && i.name.toLowerCase() === n).reduce((s, i) => s + num(i.amount), 0);
}
function stockTag(kind, name, need) {
  const h = have(kind, name); if (!S.inventory.items.length) return '';
  return h >= need - 1e-9 ? `<span class="ok small" title="${r2(h)} on hand">✓</span>` : `<span class="warn small" title="${r2(h)} on hand">short ${r2(need - h)}</span>`;
}

function renderEditor(v = $('view')) {
  const r = R(), c = compute(), eq = S.equipment, w = c.water;
  const totalLb = r.fermentables.reduce((s, f) => s + num(f.lb), 0) || 1;
  const nextPath = S.next && S.next.path;
  const tgtNames = (S.water.targets || []).map(t => t.name);
  let h = `<div class="card"><h3><button onclick="closeRecipe()">&larr; Recipes</button><span class="sp"></span>
    ${S.recipePath && S.recipePath === nextPath ? '<span class="pill next">next brew day</span>' : ''}
    <button onclick="dupRecipe()">Duplicate</button>${S.recipePath ? '<button class="danger" onclick="delRecipe()">Delete</button>' : ''}
    <button onclick="brewedDeduct()" title="Subtract this recipe's ingredients from inventory">Brewed: deduct inventory</button>
    <button onclick="sendToBrewhouse()">Send to Brewhouse</button><button class="pri" onclick="saveRecipe()">Save${S.dirty ? ' *' : ''}</button></h3>
   <div class="grid">
    <label class="f">Name ${inp('name', r.name)}</label><label class="f">Style ${inp('style', r.style)}</label>
    <label class="f">Batch into fermenter (gal) ${inp('batch_gal', r.batch_gal, 'number')}</label>
    <label class="f">Boil (min) ${inp('boil_min', r.boil_min, 'number')}</label>
    <label class="f">Brewhouse efficiency (%) ${inp('efficiency', r.efficiency, 'number')}</label>
    <label class="f">Author ${inp('author', r.author)}</label></div>
   <div class="stats" id="stats" style="margin-top:10px"></div></div>`;

  // fermentables
  h += `<div class="card"><h3>Grain bill &amp; fermentables<span class="sp"></span><button onclick="addRow('fermentables')">+ Add</button></h3>
   <table><tr><th>Ingredient</th><th>lb</th><th class="hide-sm">%</th><th>°L</th><th class="hide-sm">PPG</th><th class="hide-sm">Type</th><th></th><th></th></tr>
   ${r.fermentables.map((f, i) => `<tr><td><input list="dl_ferm" value="${esc(f.name)}" onchange="pickFerm(${i}, this.value)"></td>
    <td>${inp(`fermentables.${i}.lb`, f.lb, 'number')}</td><td class="hide-sm mut">${r1(num(f.lb) / totalLb * 100)}%</td>
    <td>${inp(`fermentables.${i}.color_l`, f.color_l, 'number')}</td><td class="hide-sm">${inp(`fermentables.${i}.ppg`, f.ppg, 'number')}</td>
    <td class="hide-sm">${sel(`fermentables.${i}.type`, f.type || 'Grain', FERM_TYPES)}</td><td>${stockTag('fermentable', f.name, num(f.lb))}</td>
    <td><button onclick="delRow('fermentables', ${i})">&times;</button></td></tr>`).join('')}</table></div>`;

  // hops
  h += `<div class="card"><h3>Hops<span class="sp"></span><button onclick="addRow('hops')">+ Add</button></h3>
   <table><tr><th>Hop</th><th>oz</th><th>AA %</th><th>Use</th><th>Time</th><th class="hide-sm">IBU</th><th></th><th></th></tr>
   ${r.hops.map((x, i) => { const u = x.use || 'Boil';
     const time = u === 'Dry Hop' ? `day ${inp(`hops.${i}.day`, x.day, 'number')}` : u === 'Whirlpool' ? `${inp(`hops.${i}.min`, x.min, 'number')} min @ ${inp(`hops.${i}.temp_f`, x.temp_f ?? r.whirlpool.temp_f, 'number')}°F` : u === 'Boil' ? `${inp(`hops.${i}.min`, x.min, 'number')} min left` : '<span class="mut small">' + (u === 'First Wort' ? 'full boil' : 'in mash') + '</span>';
     return `<tr><td><input list="dl_hops" value="${esc(x.name)}" onchange="pickHop(${i}, this.value)"></td><td>${inp(`hops.${i}.oz`, x.oz, 'number')}</td>
     <td>${inp(`hops.${i}.alpha`, x.alpha, 'number')}</td><td>${sel(`hops.${i}.use`, u, HOP_USES)}</td><td style="white-space:nowrap">${time}</td>
     <td class="hide-sm mut">${c.ibu_per_hop[i] ?? ''}</td><td>${stockTag('hop', x.name, num(x.oz))}</td><td><button onclick="delRow('hops', ${i})">&times;</button></td></tr>`; }).join('')}</table></div>`;

  // misc + yeast
  h += `<div class="cols"><div class="card"><h3>Other additions<span class="sp"></span><button onclick="addRow('misc')">+ Add</button></h3>
   <table><tr><th>Item</th><th>Amount</th><th>Unit</th><th>Use</th><th>Min</th><th></th></tr>
   ${r.misc.map((x, i) => `<tr><td><input list="dl_misc" value="${esc(x.name)}" onchange="pickMisc(${i}, this.value)"></td><td>${inp(`misc.${i}.amount`, x.amount, 'number')}</td>
    <td style="width:5em">${inp(`misc.${i}.unit`, x.unit)}</td><td>${sel(`misc.${i}.use`, x.use || 'Boil', MISC_USES)}</td><td>${inp(`misc.${i}.min`, x.min, 'number')}</td>
    <td><button onclick="delRow('misc', ${i})">&times;</button></td></tr>`).join('')}</table>
   <div class="mut small">Boil additions are timed on the controller like hops. Water salts and acid are calculated in the Water section, not here.</div></div>
   <div class="card"><h3>Yeast &amp; fermentation<span class="sp"></span><button onclick="addRow('yeast')">+ Add</button></h3>
   <table><tr><th>Yeast</th><th>Atten. %</th><th></th><th></th></tr>
   ${r.yeast.map((y, i) => `<tr><td><input list="dl_yeast" value="${esc([y.lab, y.code, y.name].filter(Boolean).join(' '))}" onchange="pickYeast(${i}, this.value)"></td>
    <td>${inp(`yeast.${i}.attenuation`, y.attenuation, 'number')}</td><td>${stockTag('yeast', y.name, 1)}</td><td><button onclick="delRow('yeast', ${i})">&times;</button></td></tr>`).join('')}</table>
   <div class="row"><label class="f">Ferment temp (°F) ${inp('ferment.temp_f', r.ferment.temp_f, 'number')}</label>
    <label class="f">Tilt colour ${sel('ferment.tilt', r.ferment.tilt || '', ['', 'red', 'green', 'black', 'purple', 'orange', 'blue', 'yellow', 'pink'])}</label></div></div></div>`;

  // mash
  const strikeAuto = c.strike_temp_f;
  h += `<div class="cols"><div class="card"><h3>Mash<span class="sp"></span><button onclick="addStep()">+ Step</button></h3>
   <table><tr><th>Step</th><th>°F</th><th>Min</th><th></th></tr>
   ${r.mash.steps.map((s, i) => `<tr><td>${inp(`mash.steps.${i}.name`, s.name)}</td><td>${inp(`mash.steps.${i}.temp_f`, s.temp_f, 'number')}</td><td>${inp(`mash.steps.${i}.min`, s.min, 'number')}</td>
    <td><button onclick="delStep(${i})">&times;</button></td></tr>`).join('')}</table>
   <div class="row"><label><input type="checkbox" ${r.mash.mashout ? 'checked' : ''} onchange="setv('mash.mashout', this.checked)"> Mash out</label>
    ${inp('mash.mashout_temp_f', r.mash.mashout_temp_f, 'number')}°F for ${inp('mash.mashout_min', r.mash.mashout_min, 'number')} min</div>
   <div class="grid"><label class="f">Water to grain (qt/lb) ${inp('mash.ratio_qt_lb', r.mash.ratio_qt_lb, 'number')}</label>
    <label class="f">Grain temp (°F) ${inp('mash.grain_temp_f', r.mash.grain_temp_f, 'number')}</label>
    <label class="f">Strike temp (°F) <input type="number" step="any" placeholder="auto ${strikeAuto ?? ''}" value="${esc(r.mash.strike_temp_f ?? '')}" onchange="setv('mash.strike_temp_f', this.value===''?null:+this.value)"></label>
    <label class="f">HLT hold during heat-up (°F) <input type="number" step="any" placeholder="auto ${r.mash.steps[0]?.temp_f ?? ''}" value="${esc(r.mash.hlt_temp_f ?? '')}" onchange="setv('mash.hlt_temp_f', this.value===''?null:+this.value)"></label>
    <label class="f">Sparge water (°F) ${inp('mash.sparge_temp_f', r.mash.sparge_temp_f, 'number')}</label></div>
   <div class="mut small">Strike temp is calculated from the grain, water and mash tun (${eq.mash_tun_lb ?? '?'} lb, specific heat ${eq.tun_specific_heat ?? '?'}). Leave it blank to use the calculated ${strikeAuto ?? '-'}°F.</div></div>
   <div class="card"><h3>Whirlpool</h3><div class="row"><label class="f">Minutes (0 = none) ${inp('whirlpool.min', r.whirlpool.min, 'number')}</label>
    <label class="f">Hold temp °F (0 = no heat) ${inp('whirlpool.temp_f', r.whirlpool.temp_f, 'number')}</label></div>
   <div class="mut small">Whirlpool hops and additions show on the controller's whirlpool step. Its timer starts when the wort reaches the hold temperature.</div>
   <h3 style="margin-top:14px">Notes</h3><textarea onchange="setv('notes', this.value, false)">${esc(r.notes)}</textarea></div></div>`;

  // water
  const salts = Object.entries(Calc.SALTS);
  const tg = (S.water.targets || []).find(t => t.name === r.water.target);
  const ionRow = (lbl, o) => `<tr><td>${lbl}</td>${['ca', 'mg', 'na', 'so4', 'cl', 'hco3'].map(i => `<td>${o ? (o[i] ?? '') : ''}</td>`).join('')}</tr>`;
  h += `<div class="card"><h3>Water (${esc((w.source || {}).name || 'source')} + ${esc((S.water.acid || {}).name || 'acid')})</h3>
   <div class="row"><label class="f">Target profile <select onchange="setv('water.target', this.value)"><option value="">(none)</option>${tgtNames.map(n => `<option ${n === r.water.target ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
    <button onclick="autoSalts()" ${tg ? '' : 'disabled'}>Calculate salts for target</button>
    <label class="f">Target mash pH ${inp('water.target_ph', r.water.target_ph, 'number')}</label>
    <label class="f">Lactic acid override (ml) <input type="number" step="any" placeholder="auto" value="${esc(r.water.lactic_ml_override ?? '')}" onchange="setv('water.lactic_ml_override', this.value===''?null:+this.value)"></label>
    <label><input type="checkbox" ${r.water.salt_sparge !== false ? 'checked' : ''} onchange="setv('water.salt_sparge', this.checked)"> Add salts to sparge water too</label>
    <label><input type="checkbox" ${r.water.acidify_sparge ? 'checked' : ''} onchange="setv('water.acidify_sparge', this.checked)"> Acidify sparge</label>
    ${r.water.acidify_sparge ? `<label class="f">Lactic per gal sparge (ml) ${inp('water.sparge_lactic_ml_per_gal', r.water.sparge_lactic_ml_per_gal ?? 0.25, 'number')}</label>` : ''}</div>
   <table style="margin-top:8px"><tr><th>Salt</th><th>g per gal</th><th>Strike: ${w.strike.gal} gal</th><th>Sparge: ${w.sparge.gal} gal</th><th>Total</th></tr>
   ${salts.map(([k, s]) => { const g = num(r.water.salts_g_per_gal[k]); return `<tr><td>${s.label}</td><td><input type="number" step="0.01" value="${g || ''}" onchange="setSalt('${k}', this.value)"></td>
     <td>${w.strike.salts_g[k] ? w.strike.salts_g[k] + ' g' : ''}</td><td>${w.sparge.salts_g[k] ? w.sparge.salts_g[k] + ' g' : ''}</td>
     <td>${(num(w.strike.salts_g[k]) + num(w.sparge.salts_g[k])) ? r1(num(w.strike.salts_g[k]) + num(w.sparge.salts_g[k])) + ' g' : ''}</td></tr>`; }).join('')}
   <tr><td><b>Lactic acid ${(S.water.acid || {}).strength_pct || 88}%</b></td><td></td><td><b>${w.strike.lactic_ml} ml</b></td><td>${w.sparge.lactic_ml ? w.sparge.lactic_ml + ' ml' : ''}</td><td>${r1(w.strike.lactic_ml + w.sparge.lactic_ml)} ml</td></tr></table>
   <div class="row" style="margin-top:8px"><span>Estimated mash pH: <b class="${w.ph_est == null ? '' : Math.abs(w.ph_est - w.target_ph) < 0.08 ? 'ok' : 'warn'}">${w.ph_est ?? '-'}</b></span>
    <span class="mut">(without acid ${w.ph_no_acid ?? '-'})</span><span>SO4:Cl ${w.so4_cl ?? '-'}</span></div>
   <table class="small" style="margin-top:6px"><tr><th>ppm</th><th>Ca</th><th>Mg</th><th>Na</th><th>SO4</th><th>Cl</th><th>HCO3</th></tr>
    ${ionRow('Mash (strike water)', w.mash_ions)}${ionRow('Kettle (all water)', w.kettle_ions)}${tg ? ionRow('Target', tg) : ''}</table>
   <div class="mut small">The pH is an estimate from a simple grist model. Check it with a meter on brew day and adjust the acid override if needed.</div></div>`;

  // volumes + brew day preview
  const v2 = c.volumes, k = c.controller;
  h += `<div class="cols"><div class="card"><h3>Water volumes</h3><table>
    <tr><td>Strike water (mash)</td><td><b>${v2.strike_gal} gal</b> at ${k.strike_temp ? r1(Calc.C2F(k.strike_temp)) : '-'}°F</td></tr>
    <tr><td>Sparge water</td><td><b>${v2.sparge_gal} gal</b> at ${r.mash.sparge_temp_f}°F</td></tr>
    <tr><td>Total water</td><td>${v2.total_water_gal} gal</td></tr>
    <tr><td>Grain absorption</td><td>${v2.absorption_gal} gal (${v2.grain_lb} lb grain)</td></tr>
    <tr><td>Pre-boil</td><td>${v2.pre_boil_gal} gal at ${c.pre_boil_sg.toFixed(3)}</td></tr>
    <tr><td>Post-boil (hot)</td><td>${v2.post_boil_gal} gal</td></tr>
    <tr><td>Into fermenter</td><td>${v2.batch_gal} gal</td></tr>
    <tr><td>Mash volume</td><td class="${v2.fits_tun ? '' : 'bad'}">${v2.mash_volume_gal} gal of ${eq.mash_tun_gal ?? '?'} gal tun${v2.fits_tun ? '' : ' (too full!)'}</td></tr></table>
    <div class="mut small">From the equipment profile: ${eq.deadspace_gal} gal deadspace, ${eq.mash_loss_gal} gal mash losses, ${eq.boiloff_gal_per_hr} gal/hr boil-off, ${eq.cooling_shrinkage_pct}% shrinkage.</div></div>
   <div class="card"><h3>What the Brewhouse controller gets</h3>${previewHTML(k)}</div></div>`;

  v.innerHTML = h; updateStats(c);
}
function previewHTML(k) {
  const F = c => r1(Calc.C2F(c)) + '°F';
  const li = [];
  li.push(`<li><b>Heat water</b>: HLT ${F(k.hlt_temp)}, strike ${k.water.strike_gal} gal to ${F(k.strike_temp)}${k.water.strike_salts.length || k.water.strike_lactic_ml ? ' + ' + [...k.water.strike_salts, k.water.strike_lactic_ml ? k.water.strike_lactic_ml + ' ml lactic' : ''].filter(Boolean).join(', ') : ''}</li>`);
  if (k.mash_additions.length) li.push(`<li><b>Dough in</b> with ${k.mash_additions.map(esc).join(', ')}</li>`);
  k.mash.forEach(m => li.push(`<li><b>${esc(m.name)}</b>: ${F(m.temp)} for ${m.min} min</li>`));
  if (k.mashout) li.push(`<li><b>Mash out</b>: ${F(k.mashout_temp)} for ${k.mashout_min} min</li>`);
  li.push(`<li><b>Sparge</b>: ${k.water.sparge_gal} gal at ${k.water.sparge_temp_f}°F${k.water.sparge_salts.length ? ' + ' + k.water.sparge_salts.join(', ') : ''}${k.water.sparge_lactic_ml ? ', ' + k.water.sparge_lactic_ml + ' ml lactic' : ''}, collect ${k.water.pre_boil_gal} gal</li>`);
  li.push(`<li><b>Boil</b> ${k.boil_min} min at ${k.boil_power}%:<ul>${k.hops.map(h => `<li>${h.min} min: ${esc(h.name)}</li>`).join('') || '<li class="mut">no additions</li>'}</ul></li>`);
  if (k.whirlpool_min) li.push(`<li><b>Whirlpool</b> ${k.whirlpool_min} min${k.whirlpool_temp ? ' at ' + F(k.whirlpool_temp) : ''}${k.whirlpool_additions.length ? ': ' + k.whirlpool_additions.map(esc).join(', ') : ''}</li>`);
  li.push(`<li><b>Record</b>: target OG ${k.targets.og.toFixed(3)}${k.ferment_temp_f ? `, ferment at ${k.ferment_temp_f}°F` : ''}${k.tilt ? `, Tilt ${esc(k.tilt)}` : ''}</li>`);
  if (k.dry_hops.length) li.push(`<li><b>Dry hop</b>: ${k.dry_hops.map(esc).join(', ')}</li>`);
  return `<ul class="preview">${li.join('')}</ul>`;
}
function updateStats(c = compute()) {
  const st = (l, v) => `<div class="stat"><span>${l}</span><b>${v}</b></div>`;
  $('stats').innerHTML = st('OG', c.og.toFixed(3)) + st('FG', c.fg.toFixed(3)) + st('ABV', c.abv + '%') + st('IBU', c.ibu) +
    `<div class="stat"><span>SRM</span><b><span class="swatch" style="background:${srmColor(c.srm)}"></span> ${c.srm}</b></div>` +
    st('Pre-boil', c.pre_boil_sg.toFixed(3)) + st('Strike', c.volumes.strike_gal + ' gal') + st('Sparge', c.volumes.sparge_gal + ' gal') + st('Mash pH', c.water.ph_est ?? '-');
}
function closeRecipe() { if (S.dirty && !confirm('Leave without saving this recipe?')) return; S.recipe = null; S.dirty = false; render(); }

function addRow(kind) {
  const r = R();
  ({ fermentables: () => r.fermentables.push({ name: '', type: 'Grain', lb: 1, color_l: 2, ppg: 37 }),
     hops: () => r.hops.push({ name: '', oz: 1, alpha: 10, use: 'Boil', min: 60 }),
     misc: () => r.misc.push({ name: '', amount: 1, unit: 'each', use: 'Boil', min: 10 }),
     yeast: () => r.yeast.push({ name: '', lab: '', code: '', attenuation: 75 }) })[kind]();
  S.dirty = true; renderEditor();
}
function delRow(kind, i) { R()[kind].splice(i, 1); S.dirty = true; renderEditor(); }
function addStep() { const s = R().mash.steps; s.push({ name: 'Step', temp_f: s.at(-1)?.temp_f || 152, min: 15 }); S.dirty = true; renderEditor(); }
function delStep(i) { R().mash.steps.splice(i, 1); S.dirty = true; renderEditor(); }
function setSalt(k, v) { R().water.salts_g_per_gal[k] = v === '' ? 0 : +v; S.dirty = true; renderEditor(); }
function autoSalts() {
  const tg = (S.water.targets || []).find(t => t.name === R().water.target); if (!tg) return;
  const x = Calc.solveSalts(tg, R().water.source || S.water.source);
  for (const k of Object.keys(x)) R().water.salts_g_per_gal[k] = r2(x[k]);
  R().water.salts_g_per_gal.nahco3 = 0; S.dirty = true; renderEditor(); toast('Salts set for ' + tg.name);
}
function pickFerm(i, v) {
  const f = R().fermentables[i], m = S.db.fermentables.find(x => v === x.name + (x.maker ? ' - ' + x.maker : '')) || S.db.fermentables.find(x => x.name.toLowerCase() === v.toLowerCase());
  if (m) Object.assign(f, { name: m.name, maker: m.maker, type: m.type, color_l: m.color_l, ppg: m.ppg }); else f.name = v;
  S.dirty = true; renderEditor();
}
function pickHop(i, v) { const h = R().hops[i], m = S.db.hops.find(x => x.name.toLowerCase() === v.toLowerCase()); h.name = v; if (m) h.alpha = m.alpha; S.dirty = true; renderEditor(); }
function pickMisc(i, v) { const x = R().misc[i], m = S.db.misc.find(y => y.name.toLowerCase() === v.toLowerCase()); x.name = v; if (m) Object.assign(x, { use: m.use, min: m.time, unit: m.unit, type: m.type }); S.dirty = true; renderEditor(); }
function pickYeast(i, v) {
  const y = R().yeast[i], m = S.db.yeasts.find(x => (x.lab + ' ' + x.code + ' ' + x.name) === v);
  if (m) Object.assign(y, { name: m.name, lab: m.lab, code: m.code, attenuation: m.attenuation }); else Object.assign(y, { name: v, lab: '', code: '' });
  if (m && !R().ferment.temp_f) R().ferment.temp_f = Math.round((m.temp_min_f + m.temp_max_f) / 2);
  S.dirty = true; renderEditor();
}

async function saveRecipe() {
  const r = R(); if (!r.name.trim()) { toast('Give the recipe a name'); return; }
  await guard(async () => {
    if (!r.id) { let id = Importers.slug(r.name), n = 2; while (S.recipes.some(x => x.id === id)) id = Importers.slug(r.name) + '-' + n++; r.id = id; }
    r.updated = new Date().toISOString();
    r.computed = compute();
    const path = S.recipePath || `recipes/${r.id}.json`;
    await GH.writeJSON(path, r, `Save recipe: ${r.name}`);
    S.recipePath = path; S.dirty = false;
    const entry = { path, id: r.id, name: r.name, style: r.style, updated: r.updated, c: { og: r.computed.og, abv: r.computed.abv, ibu: r.computed.ibu, srm: r.computed.srm } };
    S.recipes = [entry, ...S.recipes.filter(x => x.path !== path)];
    renderEditor(); toast('Saved to GitHub');
  }, 'Saving…');
}
function dupRecipe() { const r = JSON.parse(JSON.stringify(R())); r.id = ''; r.name += ' (copy)'; delete r.source; S.recipe = r; S.recipePath = null; S.dirty = true; renderEditor(); }
async function delRecipe() {
  if (!confirm(`Delete "${R().name}"? It stays in the repo's history.`)) return;
  await guard(async () => { await GH.remove(S.recipePath, `Delete recipe: ${R().name}`); S.recipes = S.recipes.filter(x => x.path !== S.recipePath); S.recipe = null; S.dirty = false; render(); toast('Deleted'); }, 'Deleting…');
}
async function sendToBrewhouse() {
  if (S.dirty || !S.recipePath) await saveRecipe();
  if (S.dirty || !S.recipePath) return;
  await guard(async () => {
    S.next = { path: S.recipePath, name: R().name, sent: new Date().toISOString() };
    await GH.writeJSON('brewday/next.json', S.next, `Next brew day: ${R().name}`);
    renderEditor(); toast('Queued. On the controller, open Recipe and tap "Load next brew".', 5000);
  }, 'Sending…');
}
async function brewedDeduct() {
  const r = R(), uses = [...r.fermentables.map(f => ['fermentable', f.name, num(f.lb), 'lb']), ...r.hops.map(h => ['hop', h.name, num(h.oz), 'oz']), ...r.yeast.map(y => ['yeast', y.name, 1, 'pkg'])];
  const lines = uses.map(([k, n, a, u]) => `${a} ${u} ${n} (have ${r2(have(k, n))})`).join('\n');
  if (!confirm('Subtract from inventory?\n\n' + lines)) return;
  for (const [k, n, a] of uses) {
    let left = a;
    for (const it of S.inventory.items.filter(i => i.kind === k && i.name.toLowerCase() === n.toLowerCase())) { const take = Math.min(num(it.amount), left); it.amount = r2(num(it.amount) - take); left -= take; if (left <= 0) break; }
  }
  S.inventory.items = S.inventory.items.filter(i => num(i.amount) > 0);
  await guard(() => GH.writeJSON('data/inventory.json', S.inventory, `Brewed ${r.name}: deduct inventory`), 'Saving inventory…');
  renderEditor(); toast('Inventory updated');
}

/* ---------- inventory ---------- */
const INV_KINDS = { fermentable: { db: 'fermentables', unit: 'lb', dl: 'dl_ferm' }, hop: { db: 'hops', unit: 'oz', dl: 'dl_hops' }, yeast: { db: 'yeasts', unit: 'pkg', dl: 'dl_yeast' }, misc: { db: 'misc', unit: '', dl: 'dl_misc' } };
function renderInventory(v = $('view')) {
  const items = S.inventory.items;
  v.innerHTML = Object.entries(INV_KINDS).map(([k, d]) => `<div class="card"><h3>${{ fermentable: 'Grain & fermentables', hop: 'Hops', yeast: 'Yeast', misc: 'Other' }[k]}<span class="sp"></span><button onclick="invAdd('${k}')">+ Add</button></h3>
    <table><tr><th>Name</th><th>Amount</th><th>Unit</th><th class="hide-sm">Notes (lot, AA, date)</th><th></th></tr>
    ${items.map((it, i) => it.kind !== k ? '' : `<tr><td><input list="${d.dl}" value="${esc(it.name)}" onchange="invSet(${i},'name',this.value)"></td>
      <td><input type="number" step="any" value="${esc(it.amount)}" onchange="invSet(${i},'amount',+this.value)"></td>
      <td style="width:5em"><input value="${esc(it.unit)}" onchange="invSet(${i},'unit',this.value)"></td>
      <td class="hide-sm"><input value="${esc(it.notes || '')}" onchange="invSet(${i},'notes',this.value)"></td><td><button onclick="invDel(${i})">&times;</button></td></tr>`).join('')}</table></div>`).join('')
    + `<div class="row"><button class="pri" onclick="invSave()">Save inventory${S.invDirty ? ' *' : ''}</button><span class="mut small">Recipes show ✓ or "short" next to each ingredient based on this list (matched by name).</span></div>`;
}
function invAdd(k) { S.inventory.items.push({ kind: k, name: '', amount: 0, unit: INV_KINDS[k].unit }); S.invDirty = true; renderInventory(); }
function invSet(i, f, v) {
  const it = S.inventory.items[i]; it[f] = v; S.invDirty = true;
  if (f === 'name' && it.kind === 'yeast') { const m = S.db.yeasts.find(x => (x.lab + ' ' + x.code + ' ' + x.name) === v); if (m) it.name = m.name; renderInventory(); }
  if (f === 'name' && it.kind === 'fermentable') { const m = S.db.fermentables.find(x => v === x.name + (x.maker ? ' - ' + x.maker : '')); if (m) { it.name = m.name; it.notes = it.notes || m.maker; renderInventory(); } }
}
function invDel(i) { S.inventory.items.splice(i, 1); S.invDirty = true; renderInventory(); }
async function invSave() { await guard(async () => { await GH.writeJSON('data/inventory.json', S.inventory, 'Update inventory'); S.invDirty = false; renderInventory(); toast('Inventory saved'); }, 'Saving…'); }

/* ---------- ingredient databases ---------- */
const ING = {
  fermentables: { title: 'Grain & fermentables', cols: [['name', 'Name'], ['maker', 'Maker'], ['type', 'Type'], ['color_l', '°L', 1], ['ppg', 'PPG', 1]], blank: { name: '', maker: '', type: 'Grain', color_l: 2, ppg: 37 } },
  hops: { title: 'Hops', cols: [['name', 'Name'], ['origin', 'Origin'], ['alpha', 'AA %', 1], ['beta', 'Beta %', 1], ['purpose', 'Purpose']], blank: { name: '', origin: '', alpha: 10, beta: 4, purpose: 'Dual' } },
  yeasts: { title: 'Yeast', cols: [['name', 'Name'], ['lab', 'Lab'], ['code', 'Code'], ['attenuation', 'Atten %', 1], ['temp_min_f', 'Min °F', 1], ['temp_max_f', 'Max °F', 1], ['flocculation', 'Floc'], ['form', 'Form']], blank: { name: '', lab: '', code: '', attenuation: 75, temp_min_f: 62, temp_max_f: 70, flocculation: 'Medium', form: 'Dry' } },
  misc: { title: 'Other additions', cols: [['name', 'Name'], ['type', 'Type'], ['use', 'Default use'], ['time', 'Min', 1], ['unit', 'Unit']], blank: { name: '', type: 'Other', use: 'Boil', time: 10, unit: 'g' } },
};
function renderIngredients(v = $('view')) {
  const k = S.ingTab, d = ING[k], list = S.db[k];
  v.innerHTML = `<div class="card"><h3>${Object.entries(ING).map(([kk, dd]) => `<button class="${kk === k ? 'pri' : ''}" onclick="S.ingTab='${kk}';renderIngredients()">${dd.title}</button>`).join('')}<span class="sp"></span>
    <button onclick="ingAdd()">+ Add</button><button class="pri" onclick="ingSave()">Save${S.ingDirty ? ' *' : ''}</button></h3>
    <input class="w" id="iq" placeholder="Filter ${list.length} items" value="${esc(S.ingQ || '')}" oninput="S.ingQ=this.value;ingRows()">
    <table><tr>${d.cols.map(c => `<th>${c[1]}</th>`).join('')}<th></th></tr><tbody id="irows"></tbody></table></div>`;
  ingRows();
}
function ingRows() {
  const k = S.ingTab, d = ING[k], q = (S.ingQ || '').toLowerCase();
  $('irows').innerHTML = S.db[k].map((x, i) => (!q || JSON.stringify(x).toLowerCase().includes(q)) ? `<tr>${d.cols.map(([f, , n]) => `<td><input ${n ? 'type="number" step="any"' : ''} value="${esc(x[f])}" onchange="ingSet(${i},'${f}',${n ? '+this.value' : 'this.value'})"></td>`).join('')}<td><button onclick="ingDel(${i})">&times;</button></td></tr>` : '').join('');
}
function ingAdd() { S.db[S.ingTab].unshift(Object.assign({}, ING[S.ingTab].blank)); S.ingDirty = true; S.ingQ = ''; renderIngredients(); }
function ingSet(i, f, v) { S.db[S.ingTab][i][f] = v; S.ingDirty = true; }
function ingDel(i) { S.db[S.ingTab].splice(i, 1); S.ingDirty = true; ingRows(); }
async function ingSave() {
  await guard(async () => { const k = S.ingTab; S.db[k].sort((a, b) => a.name.localeCompare(b.name)); await GH.writeJSON(`data/ingredients/${k}.json`, S.db[k], `Update ${k} database`); S.ingDirty = false; fillDatalists(); renderIngredients(); toast('Saved'); }, 'Saving…');
}

/* ---------- import ---------- */
function renderImport(v = $('view')) {
  v.innerHTML = `<div class="cols"><div class="card"><h3>BeerXML or Brewfather file</h3>
    <p class="mut small">Pick one or more .xml (BeerXML) or .json (Brewfather export) files. They're converted and shown below before anything is saved.</p>
    <input type="file" multiple accept=".xml,.json,.beerxml" onchange="importFiles(this.files)"></div>
   <div class="card"><h3>Brewfather account</h3>
    <p class="mut small">Pulls every recipe from your Brewfather account using the API key stored as a GitHub secret (never in this app). Takes about a minute.</p>
    <button class="pri" onclick="pullBrewfather()">Pull from Brewfather</button> <button onclick="listBrewfather()">Show last pull</button> <span id="bfstat" class="mut small"></span></div></div>
   <div class="card"><h3>Ready to import<span class="sp"></span><button onclick="S.imports.forEach(x=>x.on=true);renderImportList()">Select all</button><button class="pri" onclick="saveImports()">Import selected</button></h3><div class="list" id="implist"></div></div>`;
  renderImportList();
}
function renderImportList() {
  const el = $('implist'); if (!el) return;
  el.innerHTML = S.imports.length ? S.imports.map((x, i) => { const exists = S.recipes.find(r => r.name.toLowerCase() === x.r.name.toLowerCase());
    return `<div class="item"><input type="checkbox" ${x.on ? 'checked' : ''} onchange="S.imports[${i}].on=this.checked"><div class="grow"><b>${esc(x.r.name)}</b> <span class="pill">${x.r.source.type}</span>${exists ? ' <span class="pill warn">already in recipes, will save as a new copy</span>' : ''}
     <div class="mut small">${esc(x.r.style)} · ${x.r.fermentables.length} fermentables · ${x.r.hops.length} hops · ${x.r.batch_gal} gal</div></div><button onclick="previewImport(${i})">Open</button></div>`; }).join('')
    : '<div class="mut" style="padding:8px">Nothing waiting.</div>';
}
async function importFiles(files) {
  for (const f of files) {
    try {
      const t = await f.text(); let rs;
      if (/^\s*</.test(t)) rs = Importers.parseBeerXML(t); else rs = Importers.parseBrewfather(JSON.parse(t));
      rs.forEach(r => S.imports.push({ r: normalize(Importers.enrich(r, S.db)), on: true }));
    } catch (e) { toast(f.name + ': ' + e.message, 5000); }
  }
  renderImportList();
}
function previewImport(i) { const r = S.imports[i].r; S.imports.splice(i, 1); S.recipe = r; r.id = ''; S.recipePath = null; S.dirty = true; S.tab = 'recipes'; render(); toast('Review it, then Save'); }
async function saveImports() {
  const pick = S.imports.filter(x => x.on); if (!pick.length) return;
  await guard(async () => {
    for (const x of pick) {
      const r = x.r; let id = Importers.slug(r.name), n = 2; while (S.recipes.some(y => y.id === id)) id = Importers.slug(r.name) + '-' + n++;
      r.id = id; r.updated = new Date().toISOString(); S.recipe = r; r.computed = compute(); S.recipe = null;
      const path = `recipes/${id}.json`; await GH.writeJSON(path, r, `Import recipe: ${r.name}`);
      S.recipes.unshift({ path, id, name: r.name, style: r.style, updated: r.updated, c: { og: r.computed.og, abv: r.computed.abv, ibu: r.computed.ibu, srm: r.computed.srm } });
    }
    S.imports = S.imports.filter(x => !x.on); renderImportList(); toast(`Imported ${pick.length} recipe(s)`);
  }, 'Importing…');
}
async function pullBrewfather() {
  const st = $('bfstat');
  await guard(async () => {
    const before = await GH.runs('brewfather-import.yml'); const prevId = before?.workflow_runs?.[0]?.id;
    await GH.dispatch('brewfather-import.yml'); st.textContent = 'Started…';
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 5000));
      const run = (await GH.runs('brewfather-import.yml'))?.workflow_runs?.[0];
      if (!run || run.id === prevId) { st.textContent = 'Waiting for GitHub to start the job…'; continue; }
      st.textContent = `GitHub job: ${run.status}${run.conclusion ? ' (' + run.conclusion + ')' : ''}`;
      if (run.status === 'completed') { if (run.conclusion !== 'success') throw new Error('Brewfather pull failed. Check the Actions tab on GitHub (is the API key secret set?)'); break; }
    }
    await listBrewfather();
  });
}
async function listBrewfather() {
  await guard(async () => {
    const files = (await GH.list('imports/brewfather')).filter(f => f.name.endsWith('.json'));
    for (const f of files) { const o = await GH.readJSON(f.path); Importers.parseBrewfather(o).forEach(r => { if (!S.imports.some(x => x.r.source.id && x.r.source.id === r.source.id)) S.imports.push({ r: normalize(Importers.enrich(r, S.db)), on: !S.recipes.some(y => y.name.toLowerCase() === r.name.toLowerCase()) }); }); }
    $('bfstat') && ($('bfstat').textContent = `${files.length} Brewfather recipes found`); renderImportList();
  }, 'Reading Brewfather recipes…');
}

/* ---------- equipment & water ---------- */
const EQ_FIELDS = [['name', 'Profile name', 0], ['batch_gal', 'Batch into fermenter (gal)'], ['fermenter_loss_gal', 'Fermenter loss (gal)'], ['efficiency', 'Brewhouse efficiency (%)'],
  ['mash_tun_gal', 'Mash tun volume (gal)'], ['mash_tun_lb', 'Mash tun weight (lb)'], ['tun_specific_heat', 'Tun specific heat'], ['deadspace_gal', 'Recoverable deadspace (gal)'],
  ['mash_loss_gal', 'Mash/lauter losses (gal)'], ['grain_absorption_gal_per_lb', 'Grain absorption (gal/lb)'], ['mash_ratio_qt_per_lb', 'Default water:grain (qt/lb)'], ['grain_temp_f', 'Grain temp (°F)'],
  ['boil_min', 'Boil time (min)'], ['boiloff_gal_per_hr', 'Boil-off (gal/hr)'], ['cooling_shrinkage_pct', 'Cooling shrinkage (%)'], ['trub_loss_gal', 'Trub/chiller loss (gal)'],
  ['top_up_gal', 'Kettle top-up (gal)'], ['elevation_ft', 'Elevation (ft)'], ['whirlpool_min', 'Default whirlpool (min)'], ['boil_power_pct', 'Boil power on controller (%)'], ['hop_utilization_pct', 'Hop utilization (%)']];
function renderSetup(v = $('view')) {
  const e = S.equipment, w = S.water, src = w.source || {}, acid = w.acid || {};
  v.innerHTML = `<div class="card"><h3>Equipment profile<span class="sp"></span><button class="pri" onclick="saveSetup()">Save</button></h3><div class="grid">
    ${EQ_FIELDS.map(([k, l, n]) => `<label class="f">${l}<input ${n === 0 ? '' : 'type="number" step="any"'} value="${esc(e[k] ?? '')}" onchange="S.equipment['${k}']=${n === 0 ? 'this.value' : '+this.value'}"></label>`).join('')}
    <label class="f">Adjust mash for deadspace<select onchange="S.equipment.adjust_mash_for_deadspace=this.value==='yes'"><option ${e.adjust_mash_for_deadspace ? 'selected' : ''}>yes</option><option ${e.adjust_mash_for_deadspace ? '' : 'selected'}>no</option></select></label></div></div>
   <div class="card"><h3>Source water &amp; acid</h3><div class="grid"><label class="f">Name<input value="${esc(src.name)}" onchange="S.water.source.name=this.value"></label>
    ${['ca', 'mg', 'na', 'so4', 'cl', 'hco3'].map(i => `<label class="f">${i.toUpperCase()} ppm<input type="number" step="any" value="${esc(src[i])}" onchange="S.water.source['${i}']=+this.value"></label>`).join('')}
    <label class="f">Acid<input value="${esc(acid.name)}" onchange="S.water.acid.name=this.value"></label>
    <label class="f">Strength %<input type="number" step="any" value="${esc(acid.strength_pct)}" onchange="S.water.acid.strength_pct=+this.value"></label>
    <label class="f">mEq per ml<input type="number" step="any" value="${esc(acid.meq_per_ml)}" onchange="S.water.acid.meq_per_ml=+this.value"></label></div></div>
   <div class="card"><h3>Target water profiles<span class="sp"></span><button onclick="S.water.targets.push({name:'New profile',ca:50,mg:5,na:10,so4:75,cl:75});renderSetup()">+ Add</button></h3>
    <table><tr><th>Name</th><th>Ca</th><th>Mg</th><th>Na</th><th>SO4</th><th>Cl</th><th></th></tr>
    ${(w.targets || []).map((t, i) => `<tr><td><input value="${esc(t.name)}" onchange="S.water.targets[${i}].name=this.value"></td>${['ca', 'mg', 'na', 'so4', 'cl'].map(k => `<td><input type="number" value="${esc(t[k])}" onchange="S.water.targets[${i}]['${k}']=+this.value"></td>`).join('')}<td><button onclick="S.water.targets.splice(${i},1);renderSetup()">&times;</button></td></tr>`).join('')}</table></div>`;
}
async function saveSetup() {
  await guard(async () => { await GH.writeJSON('data/equipment.json', S.equipment, 'Update equipment profile'); await GH.writeJSON('data/water.json', S.water, 'Update water settings'); toast('Saved'); }, 'Saving…');
}

/* ---------- settings ---------- */
function renderSettings(v = $('view')) {
  const c = GH.cfg();
  v.innerHTML = `<div class="card"><h3>GitHub connection</h3>
   <div class="grid"><label class="f">Repository (owner/name)<input id="g_repo" value="${esc(c.repo || 'touristbob76/brewhouse')}"></label>
    <label class="f">Branch<input id="g_branch" value="${esc(c.branch || 'main')}"></label>
    <label class="f">Access token<input id="g_token" type="password" value="${esc(c.token || '')}" placeholder="github_pat_…"></label></div>
   <div class="row"><button class="pri" onclick="saveSettings()">Save &amp; connect</button><button onclick="GH.setCfg({});location.reload()">Sign out on this device</button><span id="g_stat" class="mut small"></span></div>
   <div class="mut small"><p>Make a <b>fine-grained personal access token</b> at GitHub → Settings → Developer settings → Fine-grained tokens:
    Repository access: <i>Only select repositories</i> → brewhouse. Permissions: <b>Contents: Read and write</b> and <b>Actions: Read and write</b> (for the Brewfather pull).
    The token is stored only in this browser on this device; enter it once on each computer and phone.</p></div></div>
   <div class="card"><h3>Install on this device</h3><div class="mut small">Desktop Chrome/Edge: click the install icon in the address bar. iPhone: Share → Add to Home Screen. Android: menu → Install app.</div></div>`;
}
async function saveSettings() {
  const c = { repo: $('g_repo').value.trim(), branch: $('g_branch').value.trim() || 'main', token: $('g_token').value.trim() };
  GH.setCfg(c);
  try { const r = await GH.whoami(); $('g_stat').textContent = `Connected to ${r.full_name}${r.private ? ' (private)' : ''}`; S.tab = 'recipes'; await loadAll(); }
  catch (e) { $('g_stat').textContent = e.message; }
}

loadCached(); fillDatalists(); render(); loadAll();
