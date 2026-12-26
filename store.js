/* ==========================================================================
   Dados: regras de negócio (stock, valores, margem) e os dois "motores":
     - Local: guarda tudo neste browser (localStorage) — para testar.
     - Google: Google Sheets como base de dados (google.js).
   A app só fala com `Store`; o motor ativo decide onde os dados ficam.
   ========================================================================== */

/** Tipos de movimento e o efeito no stock. */
const TYPES = {
  Encomenda: { sign: +1, label: 'Encomenda', hint: 'Entrada: produtos que chegaram', client: false, price: true, defDisc: 50 },
  Venda:     { sign: -1, label: 'Venda', hint: 'Saída: vendido a uma cliente', client: true, price: true, defDisc: 0 },
  Oferta:    { sign: -1, label: 'Oferta', hint: 'Saída: oferecido a uma cliente', client: true, price: false, defDisc: 100 },
  Amostra:   { sign: -1, label: 'Uso / amostras', hint: 'Saída: uso próprio, amostras, demonstrações', client: false, price: false, defDisc: 100 },
  Ajuste:    { sign: 0, label: 'Acerto', hint: 'Correção após contagem (+ ou −)', client: false, price: false, defDisc: 100 },
};

const round2 = v => Math.round((Number(v) || 0) * 100) / 100;
/** Quanto o movimento muda o stock (Acerto guarda a quantidade já com sinal). */
const effectOf = m => (m.type === 'Ajuste' ? Number(m.qty) || 0 : (TYPES[m.type] ? TYPES[m.type].sign : 0) * (Number(m.qty) || 0));
/** Valor pago: na encomenda é o custo, na venda é o que a cliente pagou. */
const valueOf = m => (m.type === 'Ajuste' ? 0 : round2(Math.abs(m.qty) * m.pvp * (1 - (Number(m.disc) || 0))));
/** Custo estimado de uma venda (por omissão, 50% do PVP). */
const costOf = (m, costPct) => round2(Math.abs(m.qty) * m.pvp * (costPct / 100));
const marginOf = (m, costPct) => (m.type === 'Venda' ? round2(valueOf(m) - costOf(m, costPct)) : 0);

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const todayYmd = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const stamp = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

function normProduct(p) {
  return { code: String(p.code || '').trim(), cat: String(p.cat || '').trim(), line: String(p.line || '').trim(), name: String(p.name || '').trim(),
    pvp: round2(p.pvp), min: Math.max(0, Number(p.min) || 0), active: p.active !== false, notes: String(p.notes || '') };
}
function normClient(c) {
  return { code: String(c.code || '').trim(), name: String(c.name || '').trim(), phone: String(c.phone || '').trim(), email: String(c.email || '').trim(), notes: String(c.notes || '') };
}
function normMove(m) {
  const type = TYPES[m.type] ? m.type : 'Venda';
  const t = TYPES[type];
  let qty = Math.round(Number(m.qty) || 0);
  if (type !== 'Ajuste') qty = Math.abs(qty);
  return { id: m.id || uid(), group: m.group || m.id || uid(), date: m.date || todayYmd(), type, code: String(m.code || ''),
    client: t.client ? String(m.client || '') : '', qty, pvp: round2(m.pvp),
    disc: t.price ? Math.min(1, Math.max(0, Number(m.disc) || 0)) : 1,
    // só nas vendas: desconto com que a consultora comprou o produto (0–1); null = não indicado
    buy: type === 'Venda' && m.buy !== '' && m.buy != null && !isNaN(Number(m.buy)) ? Math.min(1, Math.max(0, Number(m.buy))) : null,
    notes: String(m.notes || ''), by: String(m.by || ''), created: m.created || stamp() };
}

/* ------------------------------ Motor local ------------------------------ */

const LOCAL_KEY = 'mk_local_v1';
const Local = {
  name: 'local',
  data: null,
  fromSeed() {
    const s = JSON.parse(JSON.stringify(window.SEED || { products: [], clients: [], moves: [], config: {} }));
    return { products: s.products.map(normProduct), clients: s.clients.map(normClient), moves: s.moves.map(normMove), config: Object.assign({ costPct: 50 }, s.config) };
  },
  persist() {
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify(this.data)); }
    catch (e) { throw new Error('Não foi possível guardar neste browser (armazenamento cheio ou bloqueado).'); }
  },
  async load() {
    let d = null;
    try { d = JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null'); } catch (e) { d = null; }
    if (!d || !Array.isArray(d.products)) { d = this.fromSeed(); this.data = d; this.persist(); }
    this.data = d;
    return JSON.parse(JSON.stringify(d));
  },
  async reset() { this.data = this.fromSeed(); this.persist(); },
  async saveProduct(p, isNew) {
    const i = this.data.products.findIndex(x => x.code === p.code);
    if (isNew) { if (i >= 0) throw new Error('Já existe um produto com o código ' + p.code); this.data.products.push(p); }
    else { if (i < 0) throw new Error('Produto não encontrado'); this.data.products[i] = p; }
    this.persist();
  },
  async deleteProduct(code) { this.data.products = this.data.products.filter(x => x.code !== code); this.persist(); },
  async saveClient(c, isNew) {
    const i = this.data.clients.findIndex(x => x.code === c.code);
    if (isNew) { if (i >= 0) throw new Error('Já existe uma cliente com o código ' + c.code); this.data.clients.push(c); }
    else { if (i < 0) throw new Error('Cliente não encontrada'); this.data.clients[i] = c; }
    this.persist();
  },
  async deleteClient(code) { this.data.clients = this.data.clients.filter(x => x.code !== code); this.persist(); },
  async addMoves(list) { this.data.moves.push(...list); this.persist(); },
  async updateMove(m) {
    const i = this.data.moves.findIndex(x => x.id === m.id);
    if (i < 0) throw new Error('Movimento não encontrado'); this.data.moves[i] = m; this.persist();
  },
  async deleteMoves(ids) { const s = new Set(ids); this.data.moves = this.data.moves.filter(x => !s.has(x.id)); this.persist(); },
  async setConfig(k, v) { this.data.config[k] = v; this.persist(); },
};

/* --------------------------- Fachada usada pela app ---------------------- */

const MODE_KEY = 'mk_mode';
const Store = {
  backend: Local,
  get mode() { return this.backend.name; },
  savedMode() { try { return localStorage.getItem(MODE_KEY); } catch (e) { return null; } },
  use(name) {
    this.backend = name === 'google' ? GoogleBackend : Local;
    try { localStorage.setItem(MODE_KEY, this.backend.name); } catch (e) {}
  },
  load() { return this.backend.load(); },
  saveProduct(p, isNew) { return this.backend.saveProduct(normProduct(p), isNew); },
  deleteProduct(code) { return this.backend.deleteProduct(code); },
  saveClient(c, isNew) { return this.backend.saveClient(normClient(c), isNew); },
  deleteClient(code) { return this.backend.deleteClient(code); },
  addMoves(list) { const l = list.map(normMove); return this.backend.addMoves(l).then(() => l); },
  updateMove(m) { const n = normMove(m); return this.backend.updateMove(n).then(() => n); },
  deleteMoves(ids) { return this.backend.deleteMoves(ids); },
  setConfig(k, v) { return this.backend.setConfig(k, v); },
};
