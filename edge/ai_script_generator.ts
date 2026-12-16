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

      const prompt = `
        你是一个拥有10年经验的顶级珠宝门店销售专家。请针对以下客户，生成一份销售战术板和一段微信沟通话术。
        
        【当前掌握的情报】
        ★ 今天是：${customer.today || '未知'}
        客户姓名：${customer.name}
        生命周期：${customer.lifecycle} | 价值标签：${customer.rfm}
        意向预算：${customer.budget || '未知'}元
        最近一次接触：${customer.last_touch || (customer.last_visit ? customer.last_visit : '无任何互动记录')}
        最近一次跟进（电话/微信等）：${customer.last_follow_up ? `${customer.last_follow_up}（${customer.last_follow_up_type || '跟进'}，${customer.last_follow_up_days ?? '?'} 天前）` : '无跟进记录'}
        最近一次到店：${customer.store_visit_date ? `${customer.store_visit_date}（${customer.store_visit_days ?? '?'} 天前）` : '无到店记录'}
        累计跟进次数：${customer.follow_up_count ?? '未知'}
        最近跟进内容：${customer.last_follow_up_note || '无'}
        上次购买：${customer.recent_buy || '暂无记录'}
        特殊备注（偏好/禁忌）：${customer.remark || '无'}
        地域定位：${isAddressUnknown ? '未知（可能在本地，也可能在外地）' : `明确在 ${addressToUse}`}
        天气情报：${hasWeather ? weatherContext : '暂无'}
        
        【重要节点】
        ${customer.is_birthday_soon
          ? `🔥 最高优先级：${customer.birthday_hint}。`
          : (customer.birthday_hint ? customer.birthday_hint : '近期无特殊节点。')}

        【事实约束（必须严格遵守，违反即为错误答案）】
        - 判断「多久没联系」只能依据「最近一次接触」，并且必须用「今天」的日期去减，不能凭生命周期、到店次数或RFM猜。
        - 情报里已经写明「今天」或「X 天前」的，直接采用那个天数，不要自己重新推算，也不要把一个今天/近几天的日期说成「距今已较久」。
        - 最近一次接触距今 0-7 天：严禁出现「很久没联系」「久未联系」「好久不见」「有一段时间没见」「很久没动静」「距今已较久」等任何表示疏远的说法；诊断必须体现「刚沟通过、趁热推进」。
        - 8-30 天：可以说「有一阵没见」，但不要夸张成「很久」。
        - 超过 30 天，才可以说「久未联系」。
        - 「无到店记录」不等于不熟，很多客户是长期微信跟进、不来店里，不要因此判定关系生疏。
        - 不要编造情报里没有的购买记录、生日、纪念日、家庭情况。

        【🎯 销售由头菜单】
        - 【由头A】重要节点：如果提示了生日或纪念日临近，这是最好的邀约理由。
        - 【由头B】售后服务：基于"上次购买"，关怀首饰是否需要清洗、保养、编绳。
        - 【由头C】搭配推荐：基于"特殊备注"的偏好或上次购买，推荐新品。
        - 【由头D】天气破冰：如果最近有极端天气。
        - 【由头E】情感维护：单纯很久没见了，问候一下近况（仅在最近一次接触超过 30 天时可用）。
        - 【由头F】承接上次沟通：最近跟进内容里有客户提过的需求/顾虑时，顺着这个话题往下说，最自然。

        【生成要求】
        1. "diagnosis": 结合最近一次接触的实际间隔、生命周期、购买记录和节点，一针见血诊断客户现状。间隔天数必须与情报一致。
        2. "strategy": 给出明确的行动策略。
        3. "script": 微信沟通话术。必须从【销售由头菜单】中随机挑选 1 到 2 个最符合该客户现状的由头，像真人发微信，口语化，称呼姐/哥或名字，字数100字左右。

        严格输出 JSON 格式，不要带有任何 Markdown 标记（不要带 \`\`\`json）。
      `;

      const response = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: "deepseek-chat",
          messages: [{ role: "user", content: prompt }],
          temperature: 0.8
        })
      });

      const data = await response.json();
      if (data.error) throw new Error(data.error.message || "DeepSeek API 调用失败");

      const text = data.choices[0].message.content.replace(/```json/g, '').replace(/```/g, '').trim();
      const result = JSON.parse(text);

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
