// Догонялка (потолки, v6 16.12): бот больше НИКОГДА сам не возвращается в чат после «Перехватить» — только кнопкой «Вернуть ИИ».
// Остаётся только тихий режим (номер не в wa_only): если менеджер не перехватывал и клиент ждёт дольше revive_min, бот догоняет одним ответом,
// не включая bot_on. Вызов: Bearer webhook_secret (из potolki-remind по расписанию).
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
    body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 200, system: "Ты проверяешь переписку компании натяжных потолков с клиентом. Менеджер перестал отвечать, клиент ждёт. Ответь строго JSON {\"reply\":true|false,\"why\":\"коротко\"}. По умолчанию reply=true: клиент написал последним и компания ему не ответила, значит ответить нужно. Ответ на вопрос компании (метраж, комнаты, район, «ок», «да», «жарайды») тоже требует продолжения разговора. Голосовые, видео, фото и стикеры клиента тоже требуют ответа. reply=false ТОЛЬКО если: (1) в переписке уже согласованы дата или время замера; (2) клиент явно закончил разговор: только поблагодарил, попрощался, отказался, сказал «не надо» или «уже сделали»; (3) последнее сообщение компании уже отвечает на всё, что спросил клиент.", messages: [{ role: "user", content: chat }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return { yes: false, why: "ошибка ИИ " + r.status };
  await sb.from("potolki_usage").insert({ input_tokens: j.usage?.input_tokens || 0, output_tokens: j.usage?.output_tokens || 0 });
  const t = (j.content || []).map((c: any) => c.text || "").join("");
  try { const o = JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)); return { yes: !!o.reply, why: String(o.why || "").slice(0, 120) }; } catch { return { yes: false, why: "непонятный ответ ИИ" }; }
}
async function writeReply(s: any, talk: any[]): Promise<string> {
  const { data: ai } = await sb.rpc("potolki_ai");
  if (!ai?.api_key) throw new Error("ИИ не настроен");
  const chat = talk.map((m: any) => `${m.role === "client" ? "Клиент" : m.role === "manager" ? "Менеджер" : "Бот"}: ${strip(m.text)}`).join("\n");
  const cat = (s.catalog || []).map((c: any) => `${c.name}: ${c.price} ₸/${c.unit}${c.note ? " (" + c.note + ")" : ""}`).join("; ");
  const system = `${s.ai_rules || ""}\n\nКаталог цен: ${cat}\n\nМенеджер компании переписывался с клиентом и перестал отвечать, а клиент ждёт. Напиши клиенту следующее сообщение от лица компании: ответь на его последний вопрос или продолжи разговор с того места, где остановился менеджер, коротко и дружелюбно, на языке клиента. Веди к бесплатному замеру. Не противоречь менеджеру, не повторяй сказанное и не извиняйся за задержку длинно. Если не знаешь точного ответа, скажи, что менеджер уточнит. Не выдумывай цен и условий вне правил и каталога. Выведи ТОЛЬКО текст сообщения.`;
  const deepseek = /^deepseek/i.test(ai.model);
  const r = await fetch(deepseek ? "https://api.deepseek.com/anthropic/v1/messages" : "https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": ai.api_key, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: ai.model, max_tokens: 1000, system, messages: [{ role: "user", content: `Переписка:\n${chat}\n\nНапиши следующее сообщение клиенту.` }] }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("ИИ " + r.status);
  await sb.from("potolki_usage").insert({ input_tokens: j.usage?.input_tokens || 0, output_tokens: j.usage?.output_tokens || 0 });
  const t = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("").trim();
  if (!t) throw new Error("ИИ не вернул ответ");
  return t.slice(0, 2000);
}
const TAKE_OR = ["Бота вернули%", "Бота выключили%", "Сотрудник ответил с телефона%", "Сотрудник начал чат%", "Сотрудник отправил%", "%перехват%"].map((x) => `text.like.${x}`).join(",");
Deno.serve(async (req) => {
  const { data: s } = await sb.from("potolki_settings").select("access_code,webhook_secret,wa_only,wa_id,wa_token,wa_api,ai_rules,catalog").eq("id", 1).single();
  const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!s || auth !== s.webhook_secret) return json({ ok: false }, 401);
  const b = await req.json().catch(() => ({}));
  const c = await cfg();
  if (c.revive_off) return json({ ok: true, skipped: "выключено" });
  const wait = Math.max(5, Number(c.revive_min) || 30) * 60_000;
  const only = waOnly(s.wa_only);
  let q = sb.from("potolki_leads").select("id,wa_chat,status,bot_on,last_at,temp").eq("bot_on", false).not("wa_chat", "is", null).not("status", "in", "(deal,lost,done,measure)").gte("last_at", new Date(Date.now() - Math.min(14, Number(b.days) || Number(c.revive_days) || 14) * 864e5).toISOString()).order("last_at", { ascending: false }).limit(150);
  if (b.id) q = q.eq("id", Number(b.id));
  const { data: leads } = await q;
  const { data: est } = await sb.from("potolki_estimators").select("phone");
  const staff = new Set((est || []).map((e: any) => waOnly(e.phone)[0]).filter(Boolean));
  const out: unknown[] = [];
  let handled = 0;
  for (const l of leads || []) {
    if (staff.has(String(l.wa_chat).replace("@c.us", ""))) continue; // чаты со сметчиками не трогаем
    if (l.temp === "hot") continue; // замер назначен: дальше общается только человек, бот молчит окончательно
    const quiet = only.length > 0 && !only.includes(String(l.wa_chat).replace("@c.us", "")); // тихий режим: бот догоняет одним сообщением
    // v6 (16.12, решение владельца): после «Перехватить» бот молчит навсегда. Сам бот в чат больше не возвращается (только кнопкой «Вернуть ИИ»),
    // а в тихом режиме не догоняет чаты, где человек перехватил разговор.
    if (!quiet) continue;
    const { data: sw } = await sb.from("potolki_messages").select("text").eq("lead_id", l.id).eq("role", "system").or(TAKE_OR).order("id", { ascending: false }).limit(1);
    if (sw?.[0] && !String(sw[0].text).startsWith("Бота вернули")) continue;
    const { data: ms } = await sb.from("potolki_messages").select("id,role,text,created_at").eq("lead_id", l.id).order("id", { ascending: false }).limit(40);
    const list = ms || [];
    const talk = list.filter((m: any) => m.role !== "system");
    const last = talk[0];
    if (!last || last.role !== "client") continue;
    if (Date.now() - new Date(last.created_at).getTime() < wait) continue;
    if (!talk.some((m: any) => m.role === "manager")) continue; // менеджер не перехватывал
    if (list.some((m: any) => m.role === "system" && String(m.text).startsWith(`revive2:${last.id}`))) continue; // уже проверяли
    if (handled++ >= 12) break; // не больше 12 проверок за прогон, остальные в следующий (маркеры не дают повторов)
    const chat = talk.slice(0, 14).reverse().map((m: any) => `${m.role === "client" ? "Клиент" : m.role === "manager" ? "Менеджер" : "Бот"}: ${strip(m.text)}`).join("\n");
    const v = await needsReply(chat);
    await sb.from("potolki_messages").insert({ lead_id: l.id, role: "system", text: `revive2:${last.id}:${v.yes ? "yes" : "no"}` });
    if (!v.yes) { out.push({ id: l.id, revived: false, why: v.why }); continue; }
    await sb.from("potolki_messages").insert({ lead_id: l.id, role: "system", text: `Бот догнал клиента: менеджер не отвечал ${Math.round(wait / 60000)} мин, а у клиента остался вопрос (${v.why})` });
    try {
      const reply = await writeReply(s, talk.slice(0, 30).reverse());
      const base = `${s.wa_api || `https://${String(s.wa_id).slice(0, 4)}.api.greenapi.com`}/waInstance${s.wa_id}`;
      const sr = await fetch(`${base}/sendMessage/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: l.wa_chat, message: reply }) });
      if (!sr.ok) throw new Error("Green API " + sr.status);
      await sb.from("potolki_messages").insert({ lead_id: l.id, role: "bot", text: reply });
      await sb.from("potolki_leads").update({ last_at: new Date().toISOString() }).eq("id", l.id);
      out.push({ id: l.id, revived: true, quiet: true, why: v.why });
    } catch (e) { console.error("revive", l.id, e); out.push({ id: l.id, error: String(e).slice(0, 100) }); }
  }
  return json({ ok: true, results: out });
});
