// Уведомления сметчику в WhatsApp (потолки). Режимы: {sweep:true} — найти заявки с новым сметчиком/временем замера и разослать (вызывают CRM и webhook), {lead_id,event} — одна заявка. Auth: Bearer webhook_secret или code CRM.
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const norm = (v: string | null) => { const x = String(v || "").replace(/\D/g, ""); return x.length === 11 && x.startsWith("8") ? "7" + x.slice(1) : x.length === 10 ? "7" + x : x; };
const waOnly = (v: string | null) => String(v || "").split(/[,;\s]+/).map(norm).filter((x) => x.length >= 10);
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json" } });
const fmt = (iso: string) => { const t = new Date(new Date(iso).getTime() + 5 * 3600_000).toISOString(); return `${t.slice(8, 10)}.${t.slice(5, 7)} в ${t.slice(11, 16)}`; };
const MARK = "отправлено уведомление в WhatsApp";
async function notifyLead(s: any, l: any, event: string) {
  const { data: e } = await sb.from("potolki_estimators").select("*").eq("id", l.estimator_id).maybeSingle();
  const phone = norm(e?.phone || "");
  if (!e || phone.length < 10) return { skipped: "у сметчика нет номера" };
  const only = waOnly(s.wa_only);
  if (only.length && !only.includes(phone)) return { skipped: "тестовый режим" };
  if (!s.wa_id || !s.wa_token) return { error: "WhatsApp не подключён" };
  const who = [l.name, l.phone].filter(Boolean).join(", ") || "клиент";
  const lines = [
    event === "measure" && l.measure_at ? `📐 Замер назначен: ${fmt(l.measure_at)}` : "🔔 Новая заявка на замер",
    `Клиент: ${who}`,
    l.district || l.address ? `Адрес: ${[l.district, l.address].filter(Boolean).join(", ")}` : "",
    l.area_m2 ? `Площадь: ${Number(l.area_m2)} м²` : l.area_text ? `Площадь: ${l.area_text}` : "",
    l.stage ? `Стадия ремонта: ${l.stage}` : "",
    l.when_text ? `Когда монтаж: ${l.when_text}` : "",
    l.note ? `Заметка: ${l.note}` : "",
    "",
    event === "measure" ? "Пожалуйста, подтвердите клиенту время замера." : "Позвоните или напишите клиенту и договоритесь о времени замера.",
  ].filter((x, i, a) => x !== "" || (i > 0 && a[i - 1] !== ""));
  const base = `${s.wa_api || `https://${String(s.wa_id).slice(0, 4)}.api.greenapi.com`}/waInstance${s.wa_id}`;
  const r = await fetch(`${base}/sendMessage/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: phone + "@c.us", message: lines.join("\n") }) });
  if (!r.ok) return { error: "Green API " + r.status };
  const tail = event === "measure" && l.measure_at ? `замер ${fmt(l.measure_at)}` : "заявка";
  await sb.from("potolki_messages").insert({ lead_id: l.id, role: "system", text: `Сметчику ${e.name} ${MARK}: ${tail}` });
  return { sent: true };
}
Deno.serve(async (req) => {
  const { data: s } = await sb.from("potolki_settings").select("*").eq("id", 1).single();
  const b = await req.json().catch(() => ({}));
  const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const okCode = b.code && (b.code === s?.access_code || (s?.staff_code && b.code === s.staff_code));
  if (!s || !(auth === s.webhook_secret || okCode)) return json({ ok: false }, 401);
  if (b.test) {
    // Проверка уведомлений: тестовое сообщение каждому сметчику с номером (только владелец, режим wa_only не учитывается — владелец просит явно)
    if (!(b.code && b.code === s.access_code)) return json({ ok: false, error: "Только владелец" }, 403);
    if (!s.wa_id || !s.wa_token) return json({ ok: false, error: "WhatsApp не подключён" });
    const { data: ests } = await sb.from("potolki_estimators").select("id,name,phone").order("id");
    const base = `${s.wa_api || `https://${String(s.wa_id).slice(0, 4)}.api.greenapi.com`}/waInstance${s.wa_id}`;
    const results: unknown[] = [];
    for (const e of ests || []) {
      const phone = norm(e.phone);
      if (phone.length < 10) { results.push({ name: e.name, status: "skipped", info: "номер не указан" }); continue; }
      try {
        const c = await fetch(`${base}/checkWhatsapp/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phoneNumber: Number(phone) }) });
        const cj = await c.json().catch(() => ({}));
        if (c.ok && cj.existsWhatsapp === false) { results.push({ name: e.name, phone: "+" + phone, status: "error", info: "номера нет в WhatsApp" }); continue; }
        const r = await fetch(`${base}/sendMessage/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: phone + "@c.us", message: `🔔 ТЕСТ уведомлений CRM. Если вы видите это сообщение, вам будут приходить заявки на замер. Отвечать не нужно.` }) });
        if (r.ok) results.push({ name: e.name, phone: "+" + phone, status: "sent" });
        else results.push({ name: e.name, phone: "+" + phone, status: "error", info: "Green API " + r.status });
      } catch (err) { results.push({ name: e.name, phone: "+" + phone, status: "error", info: String(err).slice(0, 80) }); }
    }
    return json({ ok: true, results });
  }
  if (b.sweep) {
    // заодно: ИИ ставит этапы клиентам по смыслу переписки (отдельная функция)
    try {
      const st = fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/potolki-stage`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + s.webhook_secret }, body: JSON.stringify({ sweep: true }) }).catch(() => {});
      // @ts-ignore EdgeRuntime
      if (typeof EdgeRuntime !== "undefined" && EdgeRuntime.waitUntil) EdgeRuntime.waitUntil(st);
    } catch (_) { /* не критично */ }
    const since = new Date(Date.now() - 2 * 864e5).toISOString();
    const { data: leads } = await sb.from("potolki_leads").select("*").not("estimator_id", "is", null).not("status", "in", "(deal,lost)").gte("updated_at", since).order("updated_at", { ascending: false }).limit(40);
    const { data: ests } = await sb.from("potolki_estimators").select("id,name,phone");
    const withPhone = new Map((ests || []).filter((e: any) => norm(e.phone).length >= 10).map((e: any) => [e.id, e.name]));
    const out: unknown[] = [];
    for (const l of leads || []) {
      const nm = withPhone.get(l.estimator_id);
      if (!nm) continue;
      const { data: ms } = await sb.from("potolki_messages").select("text").eq("lead_id", l.id).eq("role", "system").like("text", `Сметчику ${nm} ${MARK}%`);
      const sent = (ms || []).map((m: any) => String(m.text));
      if (!sent.some((t: string) => t.endsWith(": заявка"))) { out.push({ id: l.id, event: "assign", ...(await notifyLead(s, l, "assign")) }); continue; }
      if (l.measure_at && !sent.some((t: string) => t.endsWith(`: замер ${fmt(l.measure_at)}`))) out.push({ id: l.id, event: "measure", ...(await notifyLead(s, l, "measure")) });
    }
    return json({ ok: true, results: out });
  }
  const { data: l } = await sb.from("potolki_leads").select("*").eq("id", b.lead_id).maybeSingle();
  if (!l || !l.estimator_id) return json({ ok: true, skipped: "нет сметчика" });
  return json({ ok: true, ...(await notifyLead(s, l, b.event === "measure" ? "measure" : "assign")) });
});
