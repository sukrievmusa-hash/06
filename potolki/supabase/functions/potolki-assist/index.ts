// Кнопка «ИИ: разобрать чат» (потолки): менеджер открыл чат, который бот не разобрал. ИИ читает переписку, ставит группу (Замер/Напомнить/Интересуются),
// заполняет пустые поля заявки (не перезаписывает заполненные) и пишет черновик ответа. Клиенту ничего не отправляет: черновик вставляет менеджер.
// Вызов: {code, lead_id, after_manager?:true}. Ответ: {ok, summary, group, date, filled:[...], draft}
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const GROUP: Record<string, string> = { hot: "Замер назначен", remind: "Напомнить", info: "Интересуется" };
const TEMP: Record<string, string> = { measure: "hot", remind: "remind", info: "info" };
const strip = (t: string) => String(t || "").replace(/\n?§media§\S+/g, " [файл]").replace(/\s+/g, " ").trim();
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b = await req.json();
    const { data: s } = await sb.from("potolki_settings").select("access_code,staff_code,company,city,ai_rules,catalog").eq("id", 1).single();
    const code = String(b.code || "");
    if (!code || (code !== s?.access_code && code !== s?.staff_code)) return json({ error: "Неверный код" }, 401);
    const { data: ai } = await sb.rpc("potolki_ai");
    if (!ai?.api_key) throw new Error("ИИ не настроен");
    const { data: l } = await sb.from("potolki_leads").select("*").eq("id", b.lead_id).single();
    if (!l) throw new Error("Клиент не найден");
    const { data: ms } = await sb.from("potolki_messages").select("role,text,created_at").eq("lead_id", l.id).neq("role", "system").order("id", { ascending: false }).limit(50);
    const chat = (ms || []).reverse().map((m: any) => `${m.role === "client" ? "клиент" : m.role === "manager" ? "менеджер" : "бот"}: ${strip(m.text).slice(0, 400)}`).join("\n");
    if (!chat) throw new Error("В чате пока нет сообщений");
    const today = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
    const cat = (s?.catalog || []).map((c: any) => `${c.name}: ${c.price} ₸/${c.unit}`).join("; ");
    const have = { name: l.name, district: l.district, address: l.address, area_m2: l.area_m2, stage: l.stage, when_text: l.when_text, note: l.note };
    const system = `Ты помощник менеджера компании «${s?.company || "NS Taraz"}» (натяжные потолки, ${s?.city || "Тараз"}). Менеджер зашёл в чат, который бот не смог правильно обработать. Прочитай переписку и сделай:
1) group: measure (клиент договорился о замере, замер впереди; нужна дата), remind (просит подождать/подумает/ушёл, нужна дата напоминания), info (просто интересуется).
2) date: YYYY-MM-DD для measure/remind или null. Сегодня ${today} (Алматы), считай от неё.
3) fields: только то, что клиент ЯВНО сообщил (не выдумывай): name, district, address, area_m2 (число), stage (стадия ремонта), when_text (когда монтаж), note (важное в 1 фразе). Остальное null.
4) summary: 2-3 коротких предложения по-русски: что хочет клиент, на чём остановились, что делать менеджеру.
${b.after_manager ? "ВАЖНО: клиента уже вёл сам менеджер/мастер (его реплики помечены «менеджер»). Учти всё, о чём они договорились (замер, дата, время, цена, адрес), и поставь группу по итогу его работы. draft оставь пустой строкой.\n" : ""}5) draft: черновик следующего ответа клиенту на ЕГО языке (русский/казахский), коротко, тепло, без выдуманных цен, акций и гарантий; цены только из каталога: ${cat || "каталога нет"}. Заканчивай одним следующим шагом (обычно бесплатный замер). Если отвечать не нужно, draft пустая строка.
Уже заполнено в карточке: ${JSON.stringify(have)}.
Ответь ТОЛЬКО JSON: {"group":"measure|remind|info","date":null,"fields":{"name":null,"district":null,"address":null,"area_m2":null,"stage":null,"when_text":null,"note":null},"summary":"","draft":""}`;
    const deepseek = /^deepseek/i.test(ai.model);
    const r = await fetch(deepseek ? "https://api.deepseek.com/anthropic/v1/messages" : "https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": ai.api_key, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: ai.model, max_tokens: 1800, system, messages: [{ role: "user", content: chat }] }) });
    const j = await r.json();
    if (!r.ok) throw new Error("ИИ " + r.status);
    const text = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("ИИ не вернул ответ");
    const o = JSON.parse(m[0]);
    await sb.from("potolki_usage").insert({ lead_id: l.id, input_tokens: j.usage?.input_tokens || 0, output_tokens: j.usage?.output_tokens || 0 });
    // применить: группа + пустые поля (заполненное не трогаем)
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    const temp = TEMP[o.group];
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(o.date || "")) ? o.date : null;
    let group = "";
    if (temp && !["deal", "lost"].includes(l.status) && (temp !== "hot" || date)) { patch.temp = temp; patch.next_at = date; group = GROUP[temp]; }
    const filled: string[] = [];
    const f = o.fields || {};
    const lab: Record<string, string> = { name: "имя", district: "район", address: "адрес", area_m2: "площадь", stage: "стадия ремонта", when_text: "когда монтаж", note: "заметка" };
    for (const k of Object.keys(lab)) {
      const v = f[k];
      if (v === null || v === undefined || v === "") continue;
      if (l[k] !== null && l[k] !== undefined && String(l[k]).trim() !== "") continue;
      patch[k] = k === "area_m2" ? (Number(v) > 0 ? Number(v) : undefined) : String(v).slice(0, 200);
      if (patch[k] === undefined) delete patch[k]; else filled.push(lab[k]);
    }
    await sb.from("potolki_leads").update(patch).eq("id", l.id);
    await sb.from("potolki_messages").insert({ lead_id: l.id, role: "system", text: `ИИ по кнопке менеджера: ${group || "группа не изменена"}${date ? ", дата " + date : ""}${filled.length ? ". Заполнено: " + filled.join(", ") : ""}` });
    return json({ ok: true, summary: String(o.summary || ""), group, date, filled, draft: String(o.draft || "") });
  } catch (e) { return json({ error: e instanceof Error ? e.message : String(e) }, 400); }
});
