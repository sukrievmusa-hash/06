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
  const lastId: Record<number, number> = {}, out: Record<number, boolean> = {};
  for (let from = 0; from < 40000; from += 1000) {
    const { data } = await sb.from("potolki_messages").select("id,lead_id,role").neq("role", "system").order("id", { ascending: false }).range(from, from + 999);
    if (!data || !data.length) break;
    for (const m of data) {
      if (!lastId[m.lead_id]) lastId[m.lead_id] = m.id;
      if (m.role !== "client") out[m.lead_id] = true;
    }
    if (data.length < 1000) break;
  }
  const ids = Object.values(lastId), map: Record<number, any> = {};
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await sb.from("potolki_messages").select("id,lead_id,role,text,created_at").in("id", ids.slice(i, i + 200));
    for (const m of data || []) map[m.lead_id] = { last: { role: m.role, text: String(m.text || "").slice(0, 300), created_at: m.created_at }, out: !!out[m.lead_id] };
  }
  return json({ ok: true, map, wa_only: waOnly(s.wa_only) });
});
