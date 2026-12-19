// Se ejecuta cada ~10 min en GitHub Actions: compara el estado actual con el anterior y envía notificaciones push.
const admin = require("firebase-admin");
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore(), FV = admin.firestore.FieldValue;
const APP_URL = process.env.APP_URL || "https://cerves-2ecdc.web.app/";
const TIPOS = ["c", "q", "t", "m", "cb", "ch"];
const pad = n => String(n).padStart(2, "0");
const pd = s => new Date(s + "T12:00:00");
const fd = x => x.getFullYear() + "-" + pad(x.getMonth() + 1) + "-" + pad(x.getDate());
const addDays = (s, n) => { const x = pd(s); x.setDate(x.getDate() + n); return fd(x); };

// Misma lógica de logros que la app
function logros(d) {
  const days = d.days || {}, kinds = d.kinds || {}, ds = Object.keys(days).filter(x => days[x] > 0).sort();
  let total = 0, maxDay = 0, streak = 0, run = 0, prev = null, week = 0, cbDay = 0, cana = 0, all = false;
  ds.forEach(x => {
    total += days[x]; maxDay = Math.max(maxDay, days[x]);
    run = prev && addDays(prev, 1) === x ? run + 1 : 1; streak = Math.max(streak, run); prev = x;
    let s = 0; for (let i = 0; i < 7; i++) s += days[addDays(x, -i)] || 0; week = Math.max(week, s);
  });
  for (const x in kinds) {
    const k = kinds[x]; cbDay = Math.max(cbDay, k.cb || 0); cana += k.c || 0;
    if (TIPOS.every(t => k[t] > 0)) all = true;
  }
  return [
    ["inicio", "🍻", "Primera ronda", total > 0],
    ["racha7", "🔥", "Semana sin parar", streak >= 7],
    ["racha30", "📅", "Mes imparable", streak >= 30],
    ["sem10", "🪣", "10 L en una semana", week >= 10000],
    ["dia5", "🏃", "Maratón", maxDay >= 5000],
    ["cub10", "🍹", "Cubatero", cbDay >= 10],
    ["combo", "🎰", "Combo completo", all],
    ["cana50", "🍺", "Cañero", cana >= 50],
    ["l100", "🏆", "Club de los 100 L", total >= 100000],
    ["l500", "👑", "Leyenda", total >= 500000],
  ].map(([id, e, name, ok]) => ({ id, e, name, ok }));
}

(async () => {
  const [sc, tk, st] = await Promise.all([db.collection("scores").get(), db.collection("tokens").get(), db.doc("meta/notify").get()]);
  const prev = st.exists ? st.data() : null;
  const prevRank = prev ? prev.rank || [] : [];
  const pi = id => { const i = prevRank.indexOf(id); return i < 0 ? 999 : i; };
  const users = sc.docs.map(d => {
    const x = d.data(); let total = 0; for (const k in x.days || {}) total += x.days[k];
    return { id: d.id, name: x.name, total, ach: logros(x).filter(l => l.ok) };
  }).filter(u => u.name);
  users.sort((a, b) => b.total - a.total || pi(a.id) - pi(b.id) || a.id.localeCompare(b.id));
  const rank = users.map(u => u.id);
  const everAch = { ...(prev && prev.ach || {}) };
  const msgs = {}, push = (uid, line) => (msgs[uid] = msgs[uid] || []).push(line);

  if (prev) {
    // 1) Adelantamientos
    const lost = {};
    users.forEach((b, ib) => users.forEach((a, ia) => {
      if (a.id === b.id || !prevRank.includes(a.id) || !prevRank.includes(b.id)) return;
      if (prevRank.indexOf(a.id) < prevRank.indexOf(b.id) && ib < ia && b.total > a.total) (lost[a.id] = lost[a.id] || []).push(b.name);
    }));
    for (const uid in lost) push(uid, "😤 " + lost[uid].join(", ") + (lost[uid].length > 1 ? " te han adelantado" : " te ha adelantado") + " en el ranking");
    // 2) Nuevo líder
    const oldLeader = users.find(u => u.id === prevRank[0]);
    if (users[0] && users[0].total > 0 && prevRank[0] && users[0].id !== prevRank[0] && (!oldLeader || users[0].total > oldLeader.total)) {
      users.filter(u => u.id !== users[0].id && !lost[u.id]).forEach(u => push(u.id, "👑 " + users[0].name + " es el nuevo líder"));
    }
    // 3) Logros nuevos (solo se notifica una vez por logro y persona)
    users.forEach(u => {
      const had = new Set(everAch[u.id] || []);
      u.ach.forEach(l => {
        if (!had.has(l.id) && l.id !== "inicio") users.filter(o => o.id !== u.id).forEach(o => push(o.id, "🏆 " + u.name + " ha desbloqueado " + l.e + " " + l.name));
      });
    });
  }
  // Combates nuevos (se resuelven al instante en la app): aquí solo se avisa por push a quien fue atacado
  let bt = (prev && prev.bt) || Date.now();
  if (prev) {
    const bs = await db.collection("battles").where("ts", ">", admin.firestore.Timestamp.fromMillis(bt)).orderBy("ts").limit(30).get();
    bs.docs.forEach(d => {
      const b = d.data(), ms = b.ts.toMillis(); if (ms > bt) bt = ms;
      push(b.did, "⚔️ " + b.an + " atacó a tu mascota: " + (b.win === "a" ? "has perdido" : "¡has ganado!") + " (−" + b.lossD + " vida, +" + b.xpD + " XP)");
    });
  }
  users.forEach(u => { everAch[u.id] = [...new Set([...(everAch[u.id] || []), ...u.ach.map(l => l.id)])]; });

  const tokens = {}; tk.docs.forEach(d => (tokens[d.id] = d.data().t || []));
  for (const uid in msgs) {
    const t = tokens[uid] || []; if (!t.length) continue;
    const lines = msgs[uid], body = lines.slice(0, 3).join("\n") + (lines.length > 3 ? "\n…y " + (lines.length - 3) + " más" : "");
    try {
      const r = await admin.messaging().sendEachForMulticast({
        tokens: t,
        notification: { title: "🍺 Miserables", body },
        webpush: { fcmOptions: { link: APP_URL }, notification: { icon: APP_URL + "icon-192.png" } },
      });
      const bad = [];
      r.responses.forEach((x, i) => { if (!x.success && /not-registered|invalid-registration|invalid-argument/.test((x.error && x.error.code) || "")) bad.push(t[i]); });
      if (bad.length) await db.doc("tokens/" + uid).update({ t: FV.arrayRemove(...bad) });
      console.log("Enviado a", uid, "ok:", r.successCount, "fallos:", r.failureCount);
    } catch (e) { console.error("Error enviando a", uid, e.message); }
  }
  await db.doc("meta/notify").set({ rank, bt, ach: everAch, updated: new Date().toISOString() });
  console.log("Listo. Usuarios:", users.length, "avisos:", Object.keys(msgs).length);
})().catch(e => { console.error(e); process.exit(1); });
