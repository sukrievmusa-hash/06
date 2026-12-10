// Автовозврат бота (потолки): менеджер перехватил чат, потом замолчал, а у клиента остался вопрос.
// Если последнее сообщение от клиента ждёт ответа дольше N минут (potolki-kb/config.json revive_min, по умолчанию 30),
// ИИ проверяет, нужен ли ответ, и бот возвращается в чат и отвечает. Вызов: Bearer webhook_secret (из potolki-remind по расписанию).
import { createClient } from "npm:@supabase/supabase-js@2";
const URL_ = Deno.env.get("SUPABASE_URL")!;
const sb = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json" } });
const waOnly = (v: string | null) => String(v || "").split(/[,;\s]+/).map((x) => x.replace(/\D/g, "")).filter((x) => x.length >= 10).map((x) => x.length === 11 && x.startsWith("8") ? "7" + x.slice(1) : x.length === 10 ? "7" + x : x);
const strip = (t: string) => String(t || "").replace(/\n?§media§\S+/g, "").slice(0, 400);
async function cfg(): Promise<Record<string, any>> {
  try { const { data } = await sb.storage.from("potolki-kb").download("config.json"); return data ? JSON.parse(await data.text()) || {} : {}; } catch { return {}; }
}
async function needsReply(chat: string): Promise<{ yes: boolean; why: string }> {
  const { data: ai } = await sb.rpc("potolki_ai");
  if (!ai?.api_key) return { yes: true, why: "нет ИИ, отвечаем по умолчанию" };
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", headers: { "content-type": "application/json", "x-api-key": ai.api_key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 200, system: "Ты проверяешь переписку компании натяжных потолков с клиентом. Менеджер перестал отвечать. Ответь строго JSON {\"reply\":true|false,\"why\":\"коротко\"}. reply=true, если в последних сообщениях клиента есть вопрос, просьба или незакрытая тема, на которую компания ещё не ответила. reply=false, если клиент только поблагодарил, попрощался, сказал «подумаю», поставил реакцию или ответ уже дан.", messages: [{ role: "user", content: chat }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return { yes: false, why: "ошибка ИИ " + r.status };
  await sb.from("potolki_usage").insert({ input_tokens: j.usage?.input_tokens || 0, output_tokens: j.usage?.output_tokens || 0 });
  const t = (j.content || []).map((c: any) => c.text || "").join("");
  try { const o = JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)); return { yes: !!o.reply, why: String(o.why || "").slice(0, 120) }; } catch { return { yes: false, why: "непонятный ответ ИИ" }; }
}
Deno.serve(async (req) => {
  const { data: s } = await sb.from("potolki_settings").select("access_code,webhook_secret,wa_only,wa_id").eq("id", 1).single();
  const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!s || auth !== s.webhook_secret) return json({ ok: false }, 401);
  const b = await req.json().catch(() => ({}));
  const c = await cfg();
  if (c.revive_off) return json({ ok: true, skipped: "выключено" });
  const wait = Math.max(5, Number(c.revive_min) || 30) * 60_000;
  const only = waOnly(s.wa_only);
  let q = sb.from("potolki_leads").select("id,wa_chat,status,bot_on,last_at").eq("bot_on", false).not("wa_chat", "is", null).not("status", "in", "(deal,lost,done)").gte("last_at", new Date(Date.now() - 2 * 864e5).toISOString()).limit(150);
  if (b.id) q = q.eq("id", Number(b.id));
  const { data: leads } = await q;
  const out: unknown[] = [];
  for (const l of leads || []) {
    if (only.length && !only.includes(String(l.wa_chat).replace("@c.us", ""))) continue; // тихий режим: только разрешённые номера
    const { data: ms } = await sb.from("potolki_messages").select("id,role,text,created_at").eq("lead_id", l.id).order("id", { ascending: false }).limit(40);
    const list = ms || [];
    const talk = list.filter((m: any) => m.role !== "system");
    const last = talk[0];
    if (!last || last.role !== "client") continue;
    if (Date.now() - new Date(last.created_at).getTime() < wait) continue;
    if (!talk.some((m: any) => m.role === "manager")) continue; // менеджер не перехватывал
    if (list.some((m: any) => m.role === "system" && String(m.text).startsWith(`revive:${last.id}`))) continue; // уже проверяли
    const chat = talk.slice(0, 14).reverse().map((m: any) => `${m.role === "client" ? "Клиент" : m.role === "manager" ? "Менеджер" : "Бот"}: ${strip(m.text)}`).join("\n");
    const v = await needsReply(chat);
    await sb.from("potolki_messages").insert({ lead_id: l.id, role: "system", text: `revive:${last.id}:${v.yes ? "yes" : "no"}` });
    if (!v.yes) { out.push({ id: l.id, revived: false, why: v.why }); continue; }
    await sb.from("potolki_messages").insert({ lead_id: l.id, role: "system", text: `Бот вернулся сам: менеджер не отвечал ${Math.round(wait / 60000)} мин, а у клиента остался вопрос (${v.why})` });
    const r = await fetch(`${URL_}/functions/v1/potolki-bot`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: s.access_code, op: "update", id: l.id, patch: { bot_on: true } }) });
    out.push({ id: l.id, revived: r.ok, why: v.why });
  }
  return json({ ok: true, results: out });
});
