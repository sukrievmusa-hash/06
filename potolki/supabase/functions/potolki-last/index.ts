// Для списка клиентов: по каждому лиду последнее сообщение (не системное) и признак «нам/клиенту отвечали» (был ответ сотрудника или бота).
// Вызов: {code}. Заменяет ограниченный выбор в potolki-bot list, который не охватывает все чаты после импорта.
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const waOnly = (v: string | null) => String(v || "").split(/[,;\s]+/).map((x) => x.replace(/\D/g, "")).filter((x) => x.length >= 10).map((x) => x.length === 11 && x.startsWith("8") ? "7" + x.slice(1) : x.length === 10 ? "7" + x : x);
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" } });
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({});
  const { data: s } = await sb.from("potolki_settings").select("access_code,staff_code,wa_only").eq("id", 1).single();
  const b = await req.json().catch(() => ({}));
  if (!s || !b.code || (b.code !== s.access_code && b.code !== s.staff_code)) return json({ error: "Нет доступа" }, 401);
  const lastId: Record<number, number> = {}, out: Record<number, boolean> = {}, mgr: Record<number, number> = {};
  for (let from = 0; from < 40000; from += 1000) {
    const { data } = await sb.from("potolki_messages").select("id,lead_id,role").neq("role", "system").order("id", { ascending: false }).range(from, from + 999);
    if (!data || !data.length) break;
    for (const m of data) {
      if (!lastId[m.lead_id]) lastId[m.lead_id] = m.id;
      if (m.role !== "client") out[m.lead_id] = true;
      if (m.role === "manager" && !mgr[m.lead_id]) mgr[m.lead_id] = m.id;
    }
    if (data.length < 1000) break;
  }
  // «Нужна помощь боту»: последний вызов менеджера, на который не было ответа человека или «Вернуть ИИ»
  const call: Record<number, { id: number; text: string; at: string }> = {}, done: Record<number, number> = {};
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  for (let from = 0; from < 5000; from += 1000) {
    const { data } = await sb.from("potolki_messages").select("id,lead_id,text,created_at").eq("role", "system").or("text.like.Бот позвал менеджера%,text.like.ИИ по кнопке менеджера%,text.like.Подсказка боту:%").gte("created_at", since).order("id", { ascending: false }).range(from, from + 999);
    if (!data || !data.length) break;
    for (const m of data) {
      const t = String(m.text || "");
      if (t.startsWith("ИИ по кнопке") || t.startsWith("Подсказка боту:")) { if (!done[m.lead_id]) done[m.lead_id] = m.id; }
      else if (!call[m.lead_id]) call[m.lead_id] = { id: m.id, text: t.replace(/^Бот позвал менеджера:\s*/, "").slice(0, 200), at: m.created_at };
    }
    if (data.length < 1000) break;
  }
  const help: Record<number, { text: string; at: string }> = {};
  for (const k of Object.keys(call)) { const id = +k, c = call[id]; if (c.id > (mgr[id] || 0) && c.id > (done[id] || 0)) help[id] = { text: c.text, at: c.at }; }
  const ids = Object.values(lastId), map: Record<number, any> = {};
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await sb.from("potolki_messages").select("id,lead_id,role,text,created_at").in("id", ids.slice(i, i + 200));
    for (const m of data || []) map[m.lead_id] = { last: { role: m.role, text: String(m.text || "").slice(0, 300), created_at: m.created_at }, out: !!out[m.lead_id], help: help[m.lead_id] || null };
  }
  return json({ ok: true, map, wa_only: waOnly(s.wa_only) });
});
