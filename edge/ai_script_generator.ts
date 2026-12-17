import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3"

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// 🌟 获取天气环境的辅助函数
async function getWeatherContext(city: string) {
  if (!city) return "";
  try {
    let cleanCity = city.replace(/(省|市|区|县|镇|街道|路|号)/g, ' ').trim().split(/\s+/)[0];
    if (!cleanCity) return "";

    const res = await fetch(`https://wttr.in/${encodeURIComponent(cleanCity)}?format=j1`);
    if (!res.ok) return "";

    const data = await res.json();
    const current = data.current_condition[0];
    const desc = current.lang_zh ? current.lang_zh[0].value : current.weatherDesc[0].value;
    const temp = current.temp_C;

    return `地区：${cleanCity}。实时天气：${desc}，气温 ${temp}℃。`;
  } catch (e) {
    console.error("天气查询失败:", e);
    return "";
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    // ==========================================
    // 🛡️ 新增鉴权：防止匿名白嫖 DeepSeek API
    // ==========================================
    const token = req.headers.get('authorization')?.replace('Bearer ', '');
    if (!token) {
      return new Response(JSON.stringify({ error: '未登录，缺少 Token' }), { status: 401, headers: corsHeaders });
    }
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const supabaseAuth = createClient(supabaseUrl, supabaseAnonKey);
    const { data: { user }, error: authErr } = await supabaseAuth.auth.getUser(token);
    if (authErr || !user) {
      return new Response(JSON.stringify({ error: 'Token 无效或已过期' }), { status: 401, headers: corsHeaders });
    }
    // 必须是内部员工才能用 AI（防止外部用户刷额度）
    const supabase = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: staff } = await supabase.from('staff_roles').select('role').eq('user_id', user.id).maybeSingle();
    if (!staff) {
      return new Response(JSON.stringify({ error: '非内部员工无权使用 AI 话术生成' }), { status: 403, headers: corsHeaders });
    }

    // ==========================================
    // 业务逻辑（和原来完全一样，未改动）
    // ==========================================
    const body = await req.json();
    const apiKey = Deno.env.get("DEEPSEEK_API_KEY");
    if (!apiKey) throw new Error("云函数中未配置 DEEPSEEK_API_KEY 环境变量");

    // 分支 1：批量生成话术
    if (body.mode === 'batch_generate') {
      const { category, count = 3, requirement = '' } = body;
      const prompt = `
        你是一个顶级的珠宝销售培训导师。请生成 ${count} 条关于【${category}】分类的微信沟通话术。
        特殊要求：${requirement || '无'}。
        注意：如果特殊要求中包含了具体的客户生命周期（如潜客期、成长期、成熟期、衰退期等），请务必在话术中体现出针对该阶段客户的沟通策略。
        要求：
        1. 语气亲切自然，像真人聊天，不要有强烈的推销感。
        2. 每条话术大约 50-100 字。
        3. 必须严格返回 JSON 格式的数组，不要带有任何 Markdown 标记（不要带 \`\`\`json）。
      `;

      const response = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: "deepseek-chat",
          messages: [{ role: "user", content: prompt }],
          temperature: 0.7
        })
      });

      const data = await response.json();
      if (data.error) throw new Error(data.error.message || "DeepSeek API 调用失败");
      const text = data.choices[0].message.content.replace(/```json/g, '').replace(/```/g, '').trim();

      return new Response(JSON.stringify({ scripts: JSON.parse(text) }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    // ==========================================
    // 分支 1.5：SOP 待办「换个说法」（2026-12-16 新增）
    // SOP 引擎批量生成任务时只能用模板/句式拼，读起来难免有点"系统味"。
    // 销售在待办里点「✨ 换个说法」时才调一次模型，把那一句改写成真人话。
    // 调用量 = 销售实际点开的次数，不会因为一次扫描几千条把额度烧光。
    // ==========================================
    if (body.mode === 'sop_reword') {
      const { customer, sop } = body;
      if (!customer) throw new Error('缺少客户信息');

      const draft = String((sop && sop.current_draft) || '').trim();
      const taskName = String((sop && sop.task_name) || '客户跟进');
      const taskDate = String((sop && sop.task_date) || '').slice(0, 10);

      // 归一化：模型给的 key 未必按约定（也可能给中文 key / 数组 / 单个字符串）
      const pick = (obj: any, keys: string[]): string => {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return '';
        for (const k of keys) {
          const v = obj[k];
          if (typeof v === 'string' && v.trim()) return v.trim();
          if (v && typeof v === 'object' && typeof v.text === 'string' && v.text.trim()) return v.text.trim();
        }
        return '';
      };

      const purchaseLine = customer.has_purchase
        ? `成交 ${customer.purchase_count} 单 / 累计 ${customer.purchase_total} 元 / 最近一单 ${customer.last_purchase_date || '未知'}（${(customer.last_purchase_items || []).join('、') || customer.recent_buy || '无商品名'}，${customer.last_purchase_amount || 0} 元）`
        : '无任何成交记录（新客，或看过没买）';
      const followList = (customer.recent_follow_ups || []).length
        ? (customer.recent_follow_ups || []).map((f: any, i: number) => `  ${i + 1}. ${f.date}（${f.type}，${f.days ?? '?'} 天前）${f.note || ''}`).join('\n')
        : '  无';

      const prompt = `
你是周大福门店的王牌珠宝销售。系统给这位客户派了一条待办任务，已经生成了一版话术，但那是模板批量套出来的，读起来像群发。请你把它改写成真人发微信的感觉。

【今天是】${customer.today || '未知'}
【待办任务】${taskName}${taskDate ? `（任务日期 ${taskDate}）` : ''}

【系统原稿（要改的就是这段）】
${draft || '（无，按任务名称自己写）'}

【客户档案】
姓名：${customer.name} | 性别：${customer.gender || '未知'} | 年龄段：${customer.age_band || '未知'}
称呼建议：熟人叫「${customer.salutation || customer.name}」，正式用「${customer.formal_salutation || '您'}」
生命周期：${customer.lifecycle} | 价值标签：${customer.rfm} | 会员等级：${customer.vip_level || '未成交'}
当前可用积分：${customer.points ?? 0} 分

【成交事实】
${purchaseLine}
常买商品：${(customer.top_items || []).join('、') || '无'}
距上次成交：${customer.days_since_order == null ? '无成交记录' : customer.days_since_order + ' 天'}

【关系与互动】
最近一次接触：${customer.last_touch || '无任何互动记录'}
最近一次跟进：${customer.last_follow_up ? `${customer.last_follow_up}（${customer.last_follow_up_type || '跟进'}，${customer.last_follow_up_days ?? '?'} 天前）` : '无跟进记录'}
累计跟进：${customer.follow_up_count ?? 0} 次
最近 3 条跟进记录（新→旧）：
${followList}

【偏好与雷区】
偏好标签：${customer.tags || '无'} | 特殊备注（喜好/禁忌）：${customer.remark || '无'}

【改写要求（逐条照做）】
1. 任务意图不能变：原稿要提醒的事（积分到期、生日、节日、保养、邀约）必须还在，只是换成真人的说法。
2. 必须落一处具体细节：上次买的品类或件数、距上次成交天数、积分数字、节日名、或她上次提过的事。没有细节的问候等于群发。
3. 不许照抄原稿：与原稿连续重复不得超过 8 个字；原稿里「最近店里到了很多新款」「有空来看看呀」这类空话一句都不许出现。
4. 不要出现「系统」「提醒您」「本次任务」这类字眼，也不要一上来就报自己是谁。
5. 称呼用上面的熟人称呼；禁止「尊敬的」「亲爱的」「亲」「宝子」。
6. 不过 7 天刚联系过的，禁止写「好久不见」「很久没联系」。

【三版话术：三版必须逐字不同，两版写成一样就是错误】
"steady" 稳妥版（60-80 字）：正式称呼 + 「您」，第一句直接说明来意，不用「呀/哈/啦」，结尾「您方便的时候回复我就好」这类礼貌收尾。
"friendly" 熟络版（40-60 字）：熟人称呼，先关心或寒暄再进正题，允许一个语气词，结尾给一句退路。
"playful" 轻俏版（40 字以内、最多 2 句）：可以自嘲一句切入，细节压成半句，结尾短促。

共同底线：像真人在手机上打字、不分段、不超过 3 句；各含一处具体细节；各给一句退路；不许承诺折扣、编造活动或价格、提她没买过的东西；无成交记录的客户不许提「上次购买/复购/售后保养」。

严格输出 JSON，不要 Markdown 代码块，不要任何解释文字：
{"main_hook":"由头","avoid":["别踩的话"],"diagnosis":"两句、60字内、含一个具体事实","strategy":"一个动作+一个时间点，50字内","scripts":{"steady":"","friendly":"","playful":""}}
      `;

      const response = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: "deepseek-chat",
          messages: [{ role: "user", content: prompt }],
          temperature: 0.9
        })
      });

      const data = await response.json();
      if (data.error) throw new Error(data.error.message || "DeepSeek API 调用失败");
      if (!data.choices || !data.choices.length) throw new Error("DeepSeek 返回了空结果");

      const text = String(data.choices[0].message.content || '').replace(/```json/g, '').replace(/```/g, '').trim();
      const result = JSON.parse(text);

      let rawSc = result.scripts;
      let sc: any = {};
      if (Array.isArray(rawSc)) {
        const arr = rawSc.map((x: any) => (typeof x === 'string' ? x : (x && (x.text || x.content || x.script)) || '')).filter(Boolean);
        sc = { steady: arr[0] || '', friendly: arr[1] || '', playful: arr[2] || '' };
      } else if (typeof rawSc === 'string') {
        sc = { friendly: rawSc };
      } else if (rawSc && typeof rawSc === 'object') {
        sc = rawSc;
      }
      const one = result.script || result.text || '';
      const steady = pick(sc, ['steady', '稳妥版', '稳妥', 'formal', 'safe']);
      const friendly = pick(sc, ['friendly', '熟络版', '熟络', 'warm']);
      const playful = pick(sc, ['playful', '轻俏版', '轻俏', 'light', 'casual']);
      const scripts = {
        steady: steady || (friendly ? '' : one) || '',
        friendly: friendly || one || '',
        playful: playful || ''
      };
      if (!scripts.steady && !scripts.friendly && !scripts.playful) throw new Error('模型没返回可用话术，请再试一次');

      return new Response(JSON.stringify({
        scripts,
        main_hook: result.main_hook || '',
        avoid: Array.isArray(result.avoid) ? result.avoid : (result.avoid ? [String(result.avoid)] : []),
        diagnosis: result.diagnosis || '',
        strategy: result.strategy || '',
        from_draft: draft
      }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // 分支 2：单客精准生成战术板 (AI 销售导师)
    const { customer } = body;

    if (body.mode === 'tactics') {
      if (!customer) throw new Error("缺少客户信息");

      const storeCity = customer.store_city || '温州';
      const addressToUse = customer.address || customer.native_place || "";
      const isAddressUnknown = !addressToUse;
      const cityToQuery = isAddressUnknown ? storeCity : addressToUse;
      const weatherContext = await getWeatherContext(cityToQuery);
      const hasWeather = weatherContext && weatherContext.length > 5;

      // 本次沟通目的：销售在界面上选，没选就由模型判断
      const purpose = customer.purpose && customer.purpose !== 'auto' ? customer.purpose : '由你判断最合适的一个';
      // 成交事实：全店绝大多数客户没成交过，必须让模型看见，否则它只会反复写"售后保养"
      const purchaseLine = customer.has_purchase
        ? `成交 ${customer.purchase_count} 单 / 累计 ${customer.purchase_total} 元 / 首单 ${customer.first_purchase_date || '未知'} / 最近一单 ${customer.last_purchase_date || '未知'}（${(customer.last_purchase_items || []).join('、') || customer.recent_buy || '无商品名'}，${customer.last_purchase_amount || 0} 元）`
        : '无任何成交记录（新客，或看过没买）';
      const followList = (customer.recent_follow_ups || []).length
        ? (customer.recent_follow_ups || []).map((f, i) => `  ${i + 1}. ${f.date}（${f.type}，${f.days ?? '?'} 天前）${f.note || ''}`).join('\n')
        : '  无';

      const prompt = `
你是周大福门店的王牌珠宝销售，带过很多新人。下面是系统里这位客户的真实档案。请先根据档案把事实算清楚，再动笔写话术。

【今天与事实（最重要）】
★ 今天是：${customer.today || '未知'}
- 下面出现的「X 天前」「距今 X 天」都是系统已经算好的，直接采用，不要自己重算，更不要把近几天的日期说成"距今已较久"。
- 不超过 7 天就是刚联系过，绝对不能出现「很久没联系」「好久不见」「久未联系」「距今已较久」这类说法。
- 「无到店记录」不等于不熟：很多客户长期微信跟进、不来店里。

【客户档案】
姓名：${customer.name} | 性别：${customer.gender || '未知'} | 年龄段：${customer.age_band || '未知'}
称呼建议：熟人叫「${customer.salutation || customer.name}」，正式称呼用「${customer.formal_salutation || '您'}」
生命周期：${customer.lifecycle} | 价值标签：${customer.rfm} | 会员等级：${customer.vip_level || '未成交'}
意向预算：${customer.budget || '未知'}元

【成交事实】
${purchaseLine}
常买商品：${(customer.top_items || []).join('、') || '无'}

【关系与互动】
最近一次接触：${customer.last_touch || (customer.last_visit ? customer.last_visit : '无任何互动记录')}
最近一次跟进：${customer.last_follow_up ? `${customer.last_follow_up}（${customer.last_follow_up_type || '跟进'}，${customer.last_follow_up_days ?? '?'} 天前）` : '无跟进记录'}
最近一次到店：${customer.store_visit_date ? `${customer.store_visit_date}（${customer.store_visit_days ?? '?'} 天前）` : '无到店记录'}（累计到店 ${customer.store_visit_count ?? 0} 次）
累计跟进：${customer.follow_up_count ?? 0} 次
最近 3 条跟进记录（新→旧）：
${followList}
已排的下次任务：${customer.next_sop || '无'}

【偏好与雷区】
偏好标签：${customer.tags || '无'} | 特殊备注（喜好/禁忌）：${customer.remark || '无'}
地域：${isAddressUnknown ? '未知（可能在本地，也可能在外地）' : `明确在 ${addressToUse}`}
天气：${hasWeather ? weatherContext : '暂无'}

【重要节点】
${customer.is_birthday_soon
  ? `🔥 最高优先级：${customer.birthday_hint}。`
  : (customer.birthday_hint ? customer.birthday_hint : '近期无特殊节点。')}

【本次沟通目的】${purpose}

【第一步：先算事实，再说话。必须按顺序输出这些字段】
1. "days_since_touch"：最近一次接触距今天数，整数；完全没有记录填 null。必须与档案一致。
2. "relation_stage"：只能填「陌生」「初识」「熟络」「老友」之一。有复购=熟络以上；来过但没成交=初识；从未接触=陌生。
3. "main_hook"：这次开口用什么由头，只能从下面菜单里选一个，写菜单名。
4. "avoid"：数组，1 到 2 条这次绝对不能说的话（如"别提价格""别催到店""别提上次没买的那款"）。
5. "diagnosis"：两句话、不超过 60 字，必须含一个具体事实（距今天数，或上次买的品类/金额）。禁止写"客户粘性低""意向不明确"这类没有信息的空话。
6. "strategy"：只给一个动作 + 一个时间点，不超过 50 字。不要给一串选项。
7. "scripts"：三版微信话术，见下方要求。

【由头菜单（main_hook 只能选一个）】
A 重要节点：生日/纪念日/节日临近
B 售后保养：有成交记录才可用，围绕上次买的那一件（清洗、编绳、改圈、翻新）
C 搭配推荐：按她的偏好或上次买的款，推一件能搭的
D 天气关怀：天气有明显变化时用
E 沉睡唤醒：最近一次接触超过 30 天才可用
F 承接上次沟通：跟进记录里她提过需求或顾虑，顺着这话往下说（最自然，优先用）
G 首次破冰：无成交、无跟进记录时用，只做认识，不推销

【三版话术：必须三版逐字不同。两版写成一样就是错误答案，必须重写】
三个字段都必须有内容，并且必须满足下面的差异要求（这是硬限制，不满足就是错）：

"steady" 稳妥版（60-80 字）：用正式称呼，如「${customer.formal_salutation || '您'}」/「您」；第一句直接说明来意，不寒暄；不用"哈、呀、哦、啦"这类语气词；结尾用「您方便的时候回复我就好」这类礼貌收尾。

"friendly" 熟络版（40-60 字）：用熟人称呼，如「${customer.salutation || customer.name}」；第一句先关心或寒暄再进正题；允许一个语气词；结尾用「不买也没关系，你忙你的」这类随意收尾。

"playful" 轻俏版（40 字以内、最多 2 句）：可以自嘲一句切入（如「又来打扰你啦」），细节压成半句，结尾一句短的（如「就这些，不啰嗦啦」）。

三版共同的底线（每版都要满足）：
- 像真人在手机上打字，不分段，不超过 3 句。
- 各含一处具体细节：上次买的东西、她的偏好、天气，或她上次提过的事。没有细节的问候就是群发。
- 各给一句退路。
- 不许：用"尊敬的"、连用感叹号、承诺折扣、编造活动和价格、提她没买过的东西、用"亲"。
- 无成交记录的客户，不许提"上次购买""售后保养""复购"，改用首次破冰或天气关怀。

输出前自查：三版是否逐字不同？字数是否落在各自梯度内？是否各有细节和退路？任何一项不满足，先在内部重写再输出。

严格输出 JSON，不要 Markdown 代码块，不要任何解释文字。字段顺序：days_since_touch, relation_stage, main_hook, avoid, diagnosis, strategy, scripts。
      `;

      const response = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: "deepseek-chat",
          messages: [{ role: "user", content: prompt }],
          temperature: 0.85
        })
      });

      const data = await response.json();
      if (data.error) throw new Error(data.error.message || "DeepSeek API 调用失败");

      const text = data.choices[0].message.content.replace(/```json/g, '').replace(/```/g, '').trim();
      const result = JSON.parse(text);

      // 兼容处理：模型给的 key 未必叫 steady/friendly/playful（也可能给数组、给「稳妥版」这种中文 key）。
      // 以前这里取不到就都回落成同一个 script，前端三个 tab 点开一模一样，就是这个原因。
      const _pick = (obj, keys) => {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return '';
        for (const k of keys) {
          const v = obj[k];
          if (typeof v === 'string' && v.trim()) return v.trim();
          if (v && typeof v === 'object' && typeof v.text === 'string' && v.text.trim()) return v.text.trim();
        }
        return '';
      };
      let rawSc = result.scripts;
      let sc = {};
      if (Array.isArray(rawSc)) {
        const arr = rawSc.map(x => (typeof x === 'string' ? x : (x && (x.text || x.content || x.script)) || '')).filter(Boolean);
        sc = { steady: arr[0] || '', friendly: arr[1] || '', playful: arr[2] || '' };
      } else if (typeof rawSc === 'string') {
        sc = { friendly: rawSc };
      } else if (rawSc && typeof rawSc === 'object') {
        sc = rawSc;
      }
      const one = result.script || result.text || '';
      const steady = _pick(sc, ['steady', '稳妥版', '稳妥', 'formal', 'safe', 'steady_script']);
      const friendly = _pick(sc, ['friendly', '熟络版', '熟络', 'warm', 'friendly_script']);
      const playful = _pick(sc, ['playful', '轻俏版', '轻俏', 'light', 'casual', 'playful_script']);
      result.scripts = {
        steady: steady || (friendly ? '' : one) || '',
        friendly: friendly || one || '',
        playful: playful || ''
      };
      result.script = result.scripts.friendly || result.scripts.steady || result.scripts.playful || '';
      if (!Array.isArray(result.avoid)) result.avoid = result.avoid ? [String(result.avoid)] : [];

      return new Response(JSON.stringify(result), {
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    // 分支 3：旧的单客话术生成（兜底兼容）
    if (!customer) throw new Error("缺少客户信息");

    const addressToUse = customer.address || customer.native_place || "";
    const weatherContext = await getWeatherContext(addressToUse);

    const prompt = `
      你是一个顶级的珠宝销售专家。请针对以下客户生成一条微信回访/邀约话术：
      
      【基础画像】
      ★ 今天是：${customer.today || '未知'}
      客户姓名：${customer.name} | 生命周期：${customer.lifecycle} | 价值标签：${customer.rfm}
      偏好标签：${customer.tags || '暂无标签'} | 最近一次接触：${customer.last_touch || (customer.last_visit ? customer.last_visit : '无任何互动记录')}
      最近一次跟进：${customer.last_follow_up ? `${customer.last_follow_up}（${customer.last_follow_up_type || '跟进'}，${customer.last_follow_up_days ?? '?'} 天前）` : '无跟进记录'} | 最近一次到店：${customer.store_visit_date ? `${customer.store_visit_date}（${customer.store_visit_days ?? '?'} 天前）` : '无到店记录'}
      
      【独家私域情报】
      上次购买商品：${customer.recent_buy || '暂无记录'}
      客户特殊备注：${customer.remark || '无特殊偏好'}
      ${weatherContext ? `\n【天气情报】\n${weatherContext}\n(如果适用，请自然带出天气关怀)` : ''}
      
      【沟通要求】
      1. 结合"上次购买商品"，可自然引出搭配建议或售后回访。
      2. 务必避开"客户特殊备注"里的雷区。
      3. 语气亲切自然、像真人聊天，无推销感。
      4. 最近一次接触在 7 天以内时，禁止出现「很久没联系/好久不见」这类疏远说法。
      5. 字数在 100 字以内，直接输出话术内容，不要带任何多余的解释。
      6. 该客户无成交记录时，禁止提"上次购买""售后保养""复购"，改用首次破冰或天气关怀。
    `;

    const response = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: "deepseek-chat",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.7
      })
    });

    const data = await response.json();
    if (data.error) throw new Error(data.error.message || "DeepSeek API 调用失败");
    if (!data.choices || data.choices.length === 0) throw new Error("DeepSeek 返回了空结果");

    return new Response(JSON.stringify({ text: data.choices[0].message.content }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    })

  } catch (error) {
    console.error("AI生成异常:", error.message);
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    })
  }
})
