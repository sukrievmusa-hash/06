// «Ответить боту» (потолки): сотрудник подсказывает боту ответ на вопрос клиента. Подсказка пишется в чат как служебная строка (не клиенту),
// ИИ по правилам бота формирует ответ клиенту, и бот отправляет его (WhatsApp/Telegram). Если бот в тихом режиме для этого номера, клиенту ничего не уходит,
// возвращается черновик. Вызов: {code, lead_id, text}. Ответ: {ok, sent, quiet, reply}
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const norm = (v: string | null) => { const x = String(v || "").replace(/\D/g, ""); return x.length === 11 && x.startsWith("8") ? "7" + x.slice(1) : x.length === 10 ? "7" + x : x; };
const waOnly = (v: string | null) => String(v || "").split(/[,;\s]+/).map(norm).filter((x) => x.length >= 10);
const strip = (t: string) => String(t || "").replace(/\n?§media§\S+/g, " [файл]").replace(/\s+/g, " ").trim();
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b = await req.json();
    const { data: s } = await sb.from("potolki_settings").select("*").eq("id", 1).single();
    const code = String(b.code || "");
    if (!code || (code !== s?.access_code && code !== s?.staff_code)) return json({ error: "Неверный код" }, 401);
    const hint = String(b.text || "").trim().slice(0, 1500);
    if (!hint) throw new Error("Введите подсказку");
    const { data: l } = await sb.from("potolki_leads").select("*").eq("id", b.lead_id).single();
    if (!l) throw new Error("Клиент не найден");
    if (!l.wa_chat && !(l.tg_chat_id && l.tg_chat_id != 0)) throw new Error("У клиента нет чата");
    const { data: ai } = await sb.rpc("potolki_ai");
    if (!ai?.api_key) throw new Error("ИИ не настроен");
    const { data: ms } = await sb.from("potolki_messages").select("role,text").eq("lead_id", l.id).neq("role", "system").order("id", { ascending: false }).limit(30);
    const chat = (ms || []).reverse().map((m: any) => `${m.role === "client" ? "Клиент" : m.role === "manager" ? "Менеджер" : "Бот"}: ${strip(m.text).slice(0, 500)}`).join("\n");
    const cat = (s?.catalog || []).map((c: any) => `${c.name}: ${c.price} ₸/${c.unit}${c.note ? " (" + c.note + ")" : ""}`).join("; ");
    const system = `${s?.ai_rules || ""}\n\nКаталог цен: ${cat}\n\nСейчас сотрудник компании подсказал тебе ответ на вопрос клиента, который ты не знал. Напиши клиенту следующее сообщение от своего лица как бот: по сути подсказки сотрудника, коротко, дружелюбно, на языке клиента (русский или казахский, как в переписке). Не выдумывай то, чего нет в подсказке и правилах. Не упоминай, что тебе подсказали. Выведи ТОЛЬКО текст сообщения клиенту.`;
    const user = `Переписка:\n${chat}\n\nПодсказка сотрудника: ${hint}\n\nНапиши ответ клиенту.`;
    const deepseek = /^deepseek/i.test(ai.model);
    const r = await fetch(deepseek ? "https://api.deepseek.com/anthropic/v1/messages" : "https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": ai.api_key, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: ai.model, max_tokens: 1000, system, messages: [{ role: "user", content: user }] }) });
    const j = await r.json();
    if (!r.ok) throw new Error("ИИ " + r.status);
    const reply = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("").trim();
    if (!reply) throw new Error("ИИ не вернул ответ");
    await sb.from("potolki_usage").insert({ lead_id: l.id, input_tokens: j.usage?.input_tokens || 0, output_tokens: j.usage?.output_tokens || 0 });
    await sb.from("potolki_messages").insert({ lead_id: l.id, role: "system", text: `Подсказка боту: ${hint}` });
    // тихий режим: номер не в списке разрешённых → клиенту не отправляем
    const only = waOnly(s.wa_only);
    const quiet = !!l.wa_chat && only.length > 0 && !only.includes(norm(String(l.wa_chat).replace("@c.us", "")));
    if (quiet) return json({ ok: true, sent: false, quiet: true, reply });
    let ok = false;
    if (l.wa_chat) {
      if (!s.wa_id || !s.wa_token) throw new Error("WhatsApp не подключён");
      const base = `${s.wa_api || `https://${String(s.wa_id).slice(0, 4)}.api.greenapi.com`}/waInstance${s.wa_id}`;
      const sr = await fetch(`${base}/sendMessage/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: l.wa_chat, message: reply }) });
      ok = sr.ok;
    } else if (s.tg_token) {
      const sr = await fetch(`https://api.telegram.org/bot${s.tg_token}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: l.tg_chat_id, text: reply }) });
      ok = sr.ok;
    }
    if (!ok) throw new Error("Не удалось отправить клиенту");
    await sb.from("potolki_messages").insert({ lead_id: l.id, role: "bot", text: reply });
    await sb.from("potolki_leads").update({ last_at: new Date().toISOString() }).eq("id", l.id); // bot_on не трогаем: после «Перехватить» бот молчит (16.12)
    return json({ ok: true, sent: true, quiet: false, reply });
  } catch (e) { return json({ error: e instanceof Error ? e.message : String(e) }, 400); }
});
