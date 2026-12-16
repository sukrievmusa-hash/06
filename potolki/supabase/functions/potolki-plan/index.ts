// Планировщик клиентов: категория (горячий / напомнить / интересуется), дата следующего контакта, дата монтажа (mount_at).
// Отдельная функция, чтобы не трогать основного бота. Деплой: --no-verify-jwt
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b = await req.json();
    const { data: s } = await sb.from("potolki_settings").select("access_code,staff_code").eq("id", 1).single();
    const code = String(b.code || "");
    if (!code || (code !== s?.access_code && code !== s?.staff_code)) return json({ error: "Неверный код" }, 401);
    const id = Number(b.id);
    if (!id) return json({ error: "Нет заявки" }, 400);
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if ("temp" in b) { if (b.temp !== null && !["hot", "remind", "info"].includes(b.temp)) return json({ error: "Неверная группа" }, 400); patch.temp = b.temp; }
    if ("next_at" in b) { if (b.next_at !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(b.next_at))) return json({ error: "Неверная дата" }, 400); patch.next_at = b.next_at || null; }
    // Монтаж: дата и время (ISO) или null — снять. Статус не меняем.
    if ("mount_at" in b) { if (b.mount_at !== null && isNaN(Date.parse(String(b.mount_at)))) return json({ error: "Неверная дата монтажа" }, 400); patch.mount_at = b.mount_at ? new Date(String(b.mount_at)).toISOString() : null; }
    if ("mount_team" in b) { const n = b.mount_team === null ? null : Number(b.mount_team); if (n !== null && !(n >= 1 && n <= 6)) return json({ error: "Бригада 1–6" }, 400); patch.mount_team = n; }
    const { error } = await sb.from("potolki_leads").update(patch).eq("id", id);
    if (error) throw error;
    if ("mount_at" in b) {
      const t = patch.mount_at ? new Date(String(patch.mount_at)).toLocaleString("ru-RU", { timeZone: "Asia/Almaty", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) : "";
      await sb.from("potolki_messages").insert({ lead_id: id, role: "system", text: t ? `Монтаж назначен на ${t}${patch.mount_team ? `, бригада ${patch.mount_team}` : ""}` : "Монтаж снят" });
    }
    return json({ ok: true });
  } catch (e) { return json({ error: e instanceof Error ? e.message : String(e) }, 400); }
});
