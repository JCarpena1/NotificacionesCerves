// Resuelve los combates PvP pendientes. Se ejecuta en GitHub Actions con permisos de administrador:
// ni los resultados, ni el daño, ni la XP, ni los límites diarios pueden ser manipulados desde el navegador.
const admin = require("firebase-admin");
const { simulate, seedRnd, reward, hpLoss } = require("./sim.js");
if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();
const LIM = 3, DECAY = 15 / 24, MAXLOG = 40;
const ML = { c: 250, q: 200, t: 330, m: 500, cb: 300, ch: 40, cp: 50 };
const dayKey = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const lvlOf = xp => Math.floor(Math.sqrt(xp / 2000)) + 1;

// XP de alimentación validada: no puede superar lo que corresponde a las bebidas registradas
function feedXp(s) {
  const p = s.pet || {}, fed = p.fed || {}, tot = {};
  for (const d in s.kinds || {}) for (const k in s.kinds[d]) tot[k] = (tot[k] || 0) + s.kinds[d][k];
  let max = 0; for (const k in fed) max += Math.min(fed[k] || 0, tot[k] || 0) * (ML[k] || 0);
  return Math.min(p.xp || 0, max);
}
function effHp(s, c, now) {
  const p = s.pet; if (!p || p.dead) return 0;
  const ts = Math.min(p.ts || now, now);
  let hp = clamp(p.hp == null ? 60 : p.hp, 0, 100) - (now - ts) / 36e5 * DECAY;
  hp -= Math.max(0, (c.dmg || 0) - (p.cd || 0));
  return Math.max(0, hp);
}
function attrsFor(a, points) { // recorta atributos al máximo permitido por el nivel
  const o = { f: 0, a: 0, v: 0, d: 0 }; let left = points;
  for (const k of ["f", "a", "v", "d"]) { const v = clamp(Math.floor((a && a[k]) || 0), 0, left); o[k] = v; left -= v; }
  return o;
}
const dayCtr = (c, today) => (c.day === today ? { atk: c.atk || 0, def: c.def || 0 } : { atk: 0, def: 0 });

async function resolve(ch) {
  const aid = ch.aid, did = ch.did, now = Date.now(), today = dayKey();
  const chRef = db.doc("duels/" + ch.id);
  let out = null;
  await db.runTransaction(async tx => {
    out = null;
    const R = { sa: "scores/" + aid, sd: "scores/" + did, ca: "combat/" + aid, cd: "combat/" + did, aa: "attrs/" + aid, ad: "attrs/" + did, ha: "history/" + aid, hd: "history/" + did };
    const S = {}; for (const k in R) S[k] = await tx.get(db.doc(R[k]));
    const sa = S.sa.exists ? S.sa.data() : null, sd = S.sd.exists ? S.sd.data() : null;
    const ca = S.ca.exists ? S.ca.data() : {}, cd = S.cd.exists ? S.cd.data() : {};
    const reject = text => { tx.set(db.doc(R.ca), { note: { ts: now, text } }, { merge: true }); tx.delete(chRef); };
    if (ch.id !== aid || aid === did) return tx.delete(chRef);
    if (!sa || !sd || !sa.name || !sd.name) return reject("Rival no válido.");
    if (!sa.pet) return reject("Primero abre la pestaña Mascota para crear la tuya.");
    if (!sd.pet) return reject(sd.name + " todavía no tiene mascota.");
    const ka = dayCtr(ca, today), kd = dayCtr(cd, today);
    if (ka.atk >= LIM) return reject("Has agotado tus " + LIM + " ataques de hoy.");
    if (kd.def >= LIM) return reject("La mascota de " + sd.name + " ya ha recibido " + LIM + " ataques hoy.");
    const hpA = effHp(sa, ca, now), hpD = effHp(sd, cd, now);
    if (hpA <= 0) return reject("Tu mascota está muerta: aliméntala para resucitarla.");
    if (hpD <= 0) return reject("La mascota de " + sd.name + " está muerta.");
    const xpA = feedXp(sa) + (ca.xp || 0), xpD = feedXp(sd) + (cd.xp || 0), lvA = lvlOf(xpA), lvD = lvlOf(xpD);
    const atA = attrsFor(S.aa.exists ? S.aa.data() : {}, 5 + lvA - 1), atD = attrsFor(S.ad.exists ? S.ad.data() : {}, 5 + lvD - 1);
    // La semilla sale de la hora del servidor al crear el desafío: el atacante no puede elegirla.
    // Si los datos que usó la app para la vista previa coinciden con los reales, el resultado oficial es idéntico.
    const seed = ch.aid + "|" + ch.did + "|" + ch.ts.seconds + "|" + ch.ts.nanoseconds;
    const pick = (real, prov) => {
      if (!prov) return real;
      const same = prov.l === real.lvl && ["f", "a", "v", "d"].every(k => prov[k] === real.at[k]) && Math.abs(prov.h - real.hp) <= 4 && prov.h >= 0 && prov.h <= 100;
      return same ? { lvl: real.lvl, hp: prov.h, at: real.at } : real;
    };
    const pA = pick({ lvl: lvA, hp: hpA, at: atA }, ch.s && ch.s.a), pD = pick({ lvl: lvD, hp: hpD, at: atD }, ch.s && ch.s.d);
    const r = simulate(pA, pD, seedRnd(seed));
    const winA = r.win === 0;
    const lossA = hpLoss(winA, r.taken[0]), lossD = hpLoss(!winA, r.taken[1]);
    const gainA = reward(winA, lvA, lvD), gainD = reward(!winA, lvD, lvA);
    const bref = db.collection("battles").doc();
    const battle = { ts: now, day: today, aid, did, an: sa.name, dn: sd.name, al: lvA, dl: lvD, aat: atA, dat: atD, ahp: Math.round(pA.hp), dhp: Math.round(pD.hp),
      a0: r.max[0], d0: r.max[1], ev: r.ev, win: winA ? "a" : "d", dealtA: r.dealt[0], dealtD: r.dealt[1], lossA, lossD, xpA: gainA, xpD: gainD };
    tx.set(bref, battle);
    const upd = (c, k, side) => ({ ...c, day: today, atk: k.atk + (side === "a" ? 1 : 0), def: k.def + (side === "d" ? 1 : 0), note: c.note || null });
    const mine = (c, k, side, win, gain, loss, dealt, taken) => ({ ...upd(c, k, side), xp: (c.xp || 0) + gain, dmg: (c.dmg || 0) + loss, wins: (c.wins || 0) + (win ? 1 : 0), losses: (c.losses || 0) + (win ? 0 : 1),
      dmgDealt: (c.dmgDealt || 0) + dealt, dmgTaken: (c.dmgTaken || 0) + taken });
    tx.set(db.doc(R.ca), mine(ca, ka, "a", winA, gainA, lossA, r.dealt[0], r.taken[0]));
    tx.set(db.doc(R.cd), mine(cd, kd, "d", !winA, gainD, lossD, r.dealt[1], r.taken[1]));
    const hist = (S, own, opp, oppN, oppLv, win, dealt, taken, xp, loss, role) => {
      const list = (S.exists && S.data().list) || [];
      return { list: [{ id: bref.id, ts: now, opp, oppName: oppN, oppLvl: oppLv, res: win ? "w" : "l", dealt, taken, xp, loss, role }, ...list].slice(0, MAXLOG) };
    };
    tx.set(db.doc(R.ha), hist(S.ha, aid, did, sd.name, lvD, winA, r.dealt[0], r.taken[0], gainA, lossA, "att"));
    tx.set(db.doc(R.hd), hist(S.hd, did, aid, sa.name, lvA, !winA, r.dealt[1], r.taken[1], gainD, lossD, "def"));
    tx.delete(chRef);
    tx.set(db.collection("log").doc(), { uid: "server", name: "⚔️", ts: now, bt: bref.id, label: (winA ? sa.name + " venció a " + sd.name : sd.name + " se defendió de " + sa.name) });
    out = { battle, aid, did };
  });
  return out;
}

async function push(uid, body) {
  try {
    const t = (await db.doc("tokens/" + uid).get()).data(); const tokens = (t && t.t) || []; if (!tokens.length) return;
    await admin.messaging().sendEachForMulticast({ tokens, notification: { title: "⚔️ Miserables", body }, webpush: { fcmOptions: { link: process.env.APP_URL || "https://cerves-2ecdc.web.app/" } } });
  } catch (e) { console.error("push", uid, e.message); }
}

async function main() {
  const snap = await db.collection("duels").get();
  const list = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.ts && a.ts.toMillis ? a.ts.toMillis() : 0) - (b.ts && b.ts.toMillis ? b.ts.toMillis() : 0));
  console.log("Desafíos pendientes:", list.length);
  for (const ch of list) {
    try {
      const o = await resolve(ch); if (!o) continue;
      const b = o.battle, wa = b.win === "a";
      console.log("Combate", b.an, "vs", b.dn, "->", wa ? b.an : b.dn, "| eventos", b.ev.length);
      await push(o.aid, (wa ? "¡Victoria" : "Derrota") + " contra " + b.dn + ": −" + b.lossA + " vida, +" + b.xpA + " XP");
      await push(o.did, b.an + " atacó a tu mascota: " + (wa ? "has perdido" : "¡has ganado!") + " (−" + b.lossD + " vida, +" + b.xpD + " XP)");
    } catch (e) { console.error("Error en desafío", ch.id, e.message); }
  }
}
if (require.main === module) main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
module.exports = { resolve, lvlOf, feedXp, effHp, attrsFor, hpLoss, reward };
