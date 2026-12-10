// Автонапоминания: клиентам из списка «Напомнить» бот сам пишет в день из CRM (потолки). Вызывается по расписанию (pg_cron), Bearer = webhook_secret.
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const waOnly = (v: string | null) => String(v || "").split(/[,;\s]+/).map((x) => x.replace(/\D/g, "")).filter((x) => x.length >= 10).map((x) => x.length === 11 && x.startsWith("8") ? "7" + x.slice(1) : x.length === 10 ? "7" + x : x);
const KZ = /[әіңғүұқөһӘІҢҒҮҰҚӨҺ]|\b(сәлем|рахмет|қанша|керек|болады|жақсы|иә|жоқ)/i;
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json" } });
async function addMsg(lead: number, role: string, text: string) {
  await sb.from("potolki_messages").insert({ lead_id: lead, role, text });
  await sb.from("potolki_leads").update({ last_at: new Date().toISOString() }).eq("id", lead);
}
Deno.serve(async (req) => {
  const url = new URL(req.url);
  const { data: s } = await sb.from("potolki_settings").select("*").eq("id", 1).single();
  const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!s || auth !== s.webhook_secret) return json({ ok: false }, 401);
  const force = url.searchParams.get("force") === "1";
  const only = waOnly(s.wa_only);
  const now = new Date(Date.now() + 5 * 3600_000), hour = now.getUTCHours();
  const today = now.toISOString().slice(0, 10), from = new Date(now.getTime() - 3 * 864e5).toISOString().slice(0, 10);
  if (!force && (hour < 9 || hour >= 20)) return json({ ok: true, skipped: "вне рабочего времени" });
  // автовозврат бота, если менеджер перехватил чат и замолчал (отдельная функция, ждём её недолго)
  let revive: unknown = null;
  try { const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 25000); const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/potolki-revive`, { method: "POST", signal: ac.signal, headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.webhook_secret}` }, body: "{}" }); revive = await r.json().catch(() => null); clearTimeout(t); } catch (e) { revive = String(e).slice(0, 80); }
  let q = sb.from("potolki_leads").select("*").eq("temp", "remind").lte("next_at", today).gte("next_at", from).not("status", "in", "(deal,lost)");
  const id = Number(url.searchParams.get("id") || 0);
  if (id) q = q.eq("id", id);
  const { data: leads } = await q;
  const out: unknown[] = [];
  for (const l of leads || []) {
    if (l.reminded_for === l.next_at) continue;
    const isWa = !!l.wa_chat;
    if (isWa) { if (only.length && !only.includes(String(l.wa_chat).replace("@c.us", ""))) continue; if (!s.wa_id || !s.wa_token) continue; }
    else if (only.length || !(l.tg_chat_id > 0) || !s.tg_token) continue; // в тестовом режиме только указанные номера WhatsApp
    const { data: ms } = await sb.from("potolki_messages").select("role,text").eq("lead_id", l.id).eq("role", "client").order("id", { ascending: false }).limit(10);
    const kz = (ms || []).some((m: any) => KZ.test(String(m.text)));
    const nm = String(l.name || "").trim().split(/\s+/)[0];
    const area = l.area_m2 ? `${Number(l.area_m2)} м²` : "";
    const text = kz
      ? `Сәлеметсіз бе${nm ? ", " + nm : ""}! Келісім бойынша еске салып жатырмын: созылмалы төбе есебі${area ? ` (${area})` : ""}. Тегін өлшеуге қашан ыңғайлы?`
      : `Здравствуйте${nm ? ", " + nm : ""}! Как договаривались, напоминаю по расчёту натяжных потолков${area ? ` (${area})` : ""}. Когда вам удобно записаться на бесплатный замер?`;
    try {
      if (isWa) {
        const base = `${s.wa_api || `https://${String(s.wa_id).slice(0, 4)}.api.greenapi.com`}/waInstance${s.wa_id}`;
        const r = await fetch(`${base}/sendMessage/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: l.wa_chat, message: text }) });
        if (!r.ok) throw new Error("Green API " + r.status);
      } else {
        const r = await (await fetch(`https://api.telegram.org/bot${s.tg_token}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: l.tg_chat_id, text }) })).json();
        if (!r.ok) throw new Error(r.description);
      }
      await sb.from("potolki_leads").update({ reminded_for: l.next_at }).eq("id", l.id);
      await addMsg(l.id, "bot", text);
      await addMsg(l.id, "system", `Бот отправил напоминание по расписанию (${l.next_at})`);
      out.push({ id: l.id, sent: true, lang: kz ? "kz" : "ru" });
    } catch (e) { console.error("remind", l.id, e); out.push({ id: l.id, error: String(e).slice(0, 100) }); }
  }
  return json({ ok: true, results: out, revive });
});
