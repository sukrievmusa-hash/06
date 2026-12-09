// Уведомления сметчику в WhatsApp (потолки). Вызывается триггером БД при назначении сметчика / времени замера. Bearer = webhook_secret.
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const norm = (v: string | null) => { const x = String(v || "").replace(/\D/g, ""); return x.length === 11 && x.startsWith("8") ? "7" + x.slice(1) : x.length === 10 ? "7" + x : x; };
const waOnly = (v: string | null) => String(v || "").split(/[,;\s]+/).map(norm).filter((x) => x.length >= 10);
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json" } });
const fmt = (iso: string) => { const t = new Date(new Date(iso).getTime() + 5 * 3600_000).toISOString(); return `${t.slice(8, 10)}.${t.slice(5, 7)} в ${t.slice(11, 16)}`; };
Deno.serve(async (req) => {
  const { data: s } = await sb.from("potolki_settings").select("*").eq("id", 1).single();
  const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!s || auth !== s.webhook_secret) return json({ ok: false }, 401);
  const b = await req.json().catch(() => ({}));
  const { data: l } = await sb.from("potolki_leads").select("*").eq("id", b.lead_id).maybeSingle();
  if (!l || !l.estimator_id) return json({ ok: true, skipped: "нет сметчика" });
  const { data: e } = await sb.from("potolki_estimators").select("*").eq("id", l.estimator_id).maybeSingle();
  const phone = norm(e?.phone || "");
  if (!e || phone.length < 10) return json({ ok: true, skipped: "у сметчика нет номера" });
  const only = waOnly(s.wa_only);
  if (only.length && !only.includes(phone)) return json({ ok: true, skipped: "тестовый режим" });
  if (!s.wa_id || !s.wa_token) return json({ ok: false, error: "WhatsApp не подключён" });
  const who = [l.name, l.phone].filter(Boolean).join(", ") || "клиент";
  const lines = [
    b.event === "measure" && l.measure_at ? `📐 Замер назначен: ${fmt(l.measure_at)}` : "🔔 Новая заявка на замер",
    `Клиент: ${who}`,
    l.district || l.address ? `Адрес: ${[l.district, l.address].filter(Boolean).join(", ")}` : "",
    l.area_m2 ? `Площадь: ${Number(l.area_m2)} м²` : l.area_text ? `Площадь: ${l.area_text}` : "",
    l.stage ? `Стадия ремонта: ${l.stage}` : "",
    l.when_text ? `Когда монтаж: ${l.when_text}` : "",
    l.note ? `Заметка: ${l.note}` : "",
    "",
    b.event === "measure" ? "Пожалуйста, подтвердите клиенту время замера." : "Позвоните или напишите клиенту и договоритесь о времени замера.",
  ].filter((x, i, a) => x !== "" || (i > 0 && a[i - 1] !== ""));
  const base = `${s.wa_api || `https://${String(s.wa_id).slice(0, 4)}.api.greenapi.com`}/waInstance${s.wa_id}`;
  const r = await fetch(`${base}/sendMessage/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: phone + "@c.us", message: lines.join("\n") }) });
  if (!r.ok) return json({ ok: false, error: "Green API " + r.status });
  await sb.from("potolki_messages").insert({ lead_id: l.id, role: "system", text: `Сметчику ${e.name} отправлено уведомление в WhatsApp` });
  return json({ ok: true, sent: true });
});
