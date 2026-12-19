// Motor de combate (compartido por el servidor). rnd() devuelve [0,1)
const K = { f: 0.022, fMax: 1.0, a: 0.019, aMax: 0.30, v: 0.025, vMax: 0.45, d: 0.029, dMax: 0.65, critBase: 0.05, critMul: 1.8, base: 13, lvlDmg: 0.2, poolBase: 65, poolHp: 0.35, poolLvl: 2 };
function derive(p) {
  const a = p.at;
  return {
    base: (K.base + K.lvlDmg * (p.lvl - 1)) * (1 + Math.min(K.fMax, K.f * a.f)),
    dodge: Math.min(K.aMax, K.a * a.a),
    dbl: Math.min(K.vMax, K.v * a.v),
    crit: K.critBase + Math.min(K.dMax, K.d * a.d),
    pool: Math.round(K.poolBase + K.poolHp * p.hp + K.poolLvl * p.lvl),
  };
}
function simulate(A, D, rnd) {
  const S = [derive(A), derive(D)], pool = [S[0].pool, S[1].pool], max = [S[0].pool, S[1].pool], ev = [];
  let turn = rnd() < 0.5 ? 0 : 1, rounds = 0;
  const dealt = [0, 0];
  const attack = (s, dbl) => {
    const t = 1 - s;
    if (rnd() < S[t].dodge) { ev.push({ s, t: "d", m: 0, pa: pool[0], pd: pool[1], x: dbl ? 1 : 0 }); return; }
    const isCrit = rnd() < S[s].crit;
    let m = Math.max(1, Math.round(S[s].base * (0.7 + 0.6 * rnd()) * (isCrit ? K.critMul : 1)));
    m = Math.min(m, pool[t]);
    pool[t] -= m; dealt[s] += m;
    ev.push({ s, t: isCrit ? "c" : "h", m, pa: pool[0], pd: pool[1], x: dbl ? 1 : 0 });
  };
  while (pool[0] > 0 && pool[1] > 0 && rounds < 40) {
    attack(turn, false);
    if (pool[1 - turn] > 0 && rnd() < S[turn].dbl) attack(turn, true);
    if (pool[1 - turn] <= 0) break;
    turn = 1 - turn; rounds++;
  }
  let win;
  if (pool[0] <= 0) win = 1; else if (pool[1] <= 0) win = 0;
  else { const r0 = pool[0] / max[0], r1 = pool[1] / max[1]; win = r0 === r1 ? (rnd() < 0.5 ? 0 : 1) : (r0 > r1 ? 0 : 1); }
  return { ev, win, dealt, taken: [dealt[1], dealt[0]], pool, max };
}
// Generador pseudoaleatorio determinista: misma semilla => mismo combate (cliente y servidor)
function seedRnd(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909);
  let a = (h ^ (h >>> 16)) >>> 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const reward = (win, myLv, opLv) => Math.round((win ? 400 : 150) * clamp(1 + 0.1 * (opLv - myLv), 0.6, 1.5));
const hpLoss = (win, taken) => (win ? clamp(Math.round(taken * 0.3), 1, 15) : clamp(Math.round(taken * 0.5) + 5, 8, 35));
module.exports = { simulate, derive, K, seedRnd, reward, hpLoss };
