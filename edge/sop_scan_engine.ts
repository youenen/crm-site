// ============================================================
// SOP 扫描引擎 Edge Function（东八区修正+智能话术+积分临期版）
// v4 · 2026-12-12
// ============================================================
// 本轮修正 8 处：
//  1. RFM 分支补 is_deleted=false，不再给已删除客户建任务
//  2. 无归属（公海）客户不再丢弃，兜底派给店长（无店长退超管），保证触达
//  3. 公海客户的任务在 customer_name 上加「公海·」前缀，店长一眼能区分来源
//  4. 客户被认领后，未完成任务自动转给新归属人，并去掉「公海·」前缀
//  5. 任务名撞车时自动拼 rule_code，避免不同规则互相判重造成漏生成
//  6. sop_tasks 写入失败不再静默，逐块打错误日志（含 code）
//  7. 超时提前终止改用游标轮转，靠后的规则不再永远轮不到（游标存 system_settings.sop_scan_cursor）
//  8. 可选鉴权：配置了环境变量 SOP_CRON_SECRET 才校验 x-cron-secret 头；不配则行为与旧版一致
// ============================================================

import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
);

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
};

// ============ 东八区日期工具 ============
const CN_OFFSET_MS = 8 * 60 * 60 * 1000;

// 公海客户在待办里的标记，便于店长区分来源；客户被认领后会自动去掉
const POOL_PREFIX = '公海·';

function getCnDate(base: Date = new Date()): string {
  return new Date(base.getTime() + CN_OFFSET_MS).toISOString().split('T')[0];
}
function getCnMMDD(base: Date = new Date()): string {
  return new Date(base.getTime() + CN_OFFSET_MS).toISOString().slice(5, 10);
}

// 规则对应的任务名，同时充当去重键（sop_tasks 没有 rule_code 列）
// 2026-12-18：节日规则改成优先用 rule.task_name。
// 起因：面板里能改「任务标题」，但节日规则一直用 `${target_value}关怀` 覆盖，
// 导致店长改了标题没反应；而且 3.8 女版/男版共用「女神节关怀」一个去重键会互相判重。
function baseTaskName(rule: any): string {
  const t = rule.trigger_type;
  const custom = String(rule.task_name || '').trim();
  if (t === 'holiday' && custom) return custom;
  if (t === 'points_expire') return '积分临期提醒';
  if (t === 'holiday') return `${rule.target_value}关怀`;
  if (t === 'rfm_upgrade') return 'VIP客户升级关怀';
  return custom || rule.rule_name || 'SOP任务';
}

// ============================================================
// 话术引擎（L1 模板参数化 + L2 句式组合 + 同规则轮换）
// 2026-12-16 新增。原实现是「一条模板套全店」，同一规则命中的几百个客户
// 拿到一字不差的同一段话；现在按客户真实档案填充，并按序号轮换候选句。
// ============================================================

function dayDiff(fromDate?: string | null): number | null {
  if (!fromDate) return null;
  const t = new Date(String(fromDate).slice(0, 10) + 'T00:00:00+08:00').getTime();
  if (isNaN(t)) return null;
  const todayTs = new Date(getCnDate() + 'T00:00:00+08:00').getTime();
  return Math.max(0, Math.round((todayTs - t) / 86400000));
}

function chunkArr<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// 按性别筛客户（2026-12-18）
// 起因：3.8 这类节日，女客户要的是「节日问好」，男客户要的是「该给太太/妈妈备礼了」，
// 同一条话术发给所有人等于白派。规则表用 sop_rules.gender_scope 标注：
//   ALL 全部（默认）｜F 只发女客户｜M 只发男客户
// 性别一律回查 customers 拿最新值（RPC 不一定带 gender），查不到就当「未知」处理：
// 未知性别的客户只在 ALL 规则里收到任务，避免女版男版都发、一个人收两条。
async function filterByGender(rows: any[], scope: string): Promise<any[]> {
  const s = String(scope || 'ALL').toUpperCase();
  if ((s !== 'F' && s !== 'M') || !rows.length) return rows;
  const want = s === 'F' ? '女' : '男';
  const genderMap = new Map<any, string>();
  for (const part of chunkArr(rows.map((r: any) => r.id), 200)) {
    const { data, error } = await supabase.from('customers').select('id, gender').in('id', part);
    if (error) {
      console.warn('[性别筛选] 回查 customers 失败，本条规则退回全量:', error.message);
      return rows;
    }
    for (const r of data || []) genderMap.set(r.id, String(r.gender || '').trim());
  }
  return rows.filter((r: any) => (genderMap.get(r.id) || '').includes(want));
}

// 称呼与前端 _aiSalutation 同一套叫法：三字名取后两字（李少清→少清姐），两字名取姓（张伟→张姐）
function salutationOf(name: string, gender: string): string {
  const nm = String(name || '').replace(/\s+/g, '');
  if (!nm) return '您';
  const g = String(gender || '');
  const suffix = g.includes('女') ? '姐' : (g.includes('男') ? '哥' : '');
  if (!suffix) return nm;
  return (nm.length >= 3 ? nm.slice(1) : nm.slice(0, 1)) + suffix;
}

// 「您上次挑的那条手链」——量词不能乱，不然一眼假
const MEASURE_MAP: Array<[string, string]> = [
  ['手链', '条'], ['手镯', '只'], ['戒指', '枚'], ['项链', '条'],
  ['耳钉', '对'], ['耳环', '对'], ['耳坠', '对'], ['吊坠', '个'],
  ['金条', '根'], ['转运珠', '颗'], ['吊牌', '个'], ['链', '条'],
  ['镯', '只'], ['戒', '枚'], ['坠', '个'], ['珠', '颗'], ['耳', '对'],
];
function measureOf(productName?: string): string {
  const nm = String(productName || '');
  for (const [k, v] of MEASURE_MAP) if (nm.includes(k)) return v;
  return '件';
}

// L1：支持英文变量名和中文别名，店主怎么顺手怎么打；没定义的变量原样保留，方便发现打错字
function fillVars(tpl: string, f: any, rule: any): string {
  const pts = Math.floor(Number(f.points) || 0);
  const map: Record<string, string> = {
    name: f.name || '', '姓名': f.name || '',
    call: f.call || '您', '称谓': f.call || '您',
    days: f.daysSinceOrder == null ? '' : String(f.daysSinceOrder),
    '距上次天数': f.daysSinceOrder == null ? '' : String(f.daysSinceOrder),
    last_cat: f.lastItem || '', '上次购买': f.lastItem || '',
    last_amt: f.lastAmount ? String(Math.round(Number(f.lastAmount))) : '',
    points: String(pts), '积分': String(pts),
    spend: String(Math.round(Number(f.spend) || 0)), '累计消费': String(Math.round(Number(f.spend) || 0)),
    rfm: f.rfm || '',
    lifecycle: f.lifecycle || '', '生命周期': f.lifecycle || '',
    holiday: rule.target_value || '', '节日': rule.target_value || '',
    task: rule.rule_name || '', '任务': rule.rule_name || '',
    today: getCnDate(),
  };
  return String(tpl).replace(/\{\{\s*([a-zA-Z_\u4e00-\u9fa5]+)\s*\}\}/g,
    (m, k) => (map[k] !== undefined ? map[k] : m));
}

function hasVars(tpl: string): boolean {
  return /\{\{\s*[a-zA-Z_\u4e00-\u9fa5]+\s*\}\}/.test(String(tpl || ''));
}

// L2：内置句式库。每个场景 3 句，同一规则内按客户序号轮换，避免全店同一条
function scriptBank(rule: any, f: any): string[] {
  const call = f.call || '您';
  const item = String(f.lastItem || '');
  const unit = measureOf(item);
  const days = f.daysSinceOrder;
  const hasOrder = !!f.lastOrderDate;
  const pts = Math.floor(Number(f.points) || 0);
  const t = rule.trigger_type;
  const target = String(rule.target_value || '');
  const thing = item ? `那${unit}${item}` : '那件';

  if (t === 'points_expire') {
    return [
      `${call}，您账上还有 ${pts} 积分，月底就到期清零了。到店能直接抵现金，新到的款我先给您留着，您看哪天方便？`,
      `${call}，提醒您一句：${pts} 积分快过期了，别白扔了。过来我帮您挑一件刚好能抵掉的，省下的都是赚的。`,
      `${call}，趁积分还没清零跟您说一声，您那 ${pts} 分能直接当钱花。柜台有几件小克重的正合适，您有空过来试试？`,
    ];
  }

  if (t === 'holiday') {
    const h = target || '节日';
    // 2026-12-18：节日差异化。男客户不推「节日快乐」，改走「你该给太太/妈妈备礼了」的思路——
    // 真实场景里男人进店九成是替别人买，先把「买给谁」点破，比空喊节日快乐有效。
    const gScope = String(rule.gender_scope || 'ALL').toUpperCase();
    if (gScope === 'M') {
      return [
        `${call}，${h}就快到了，先说一句：这时候给太太（或妈妈）备一份最省心，别等到当天柜台挤、好款也没了。我给您留了几款，您过来十分钟就能定。`,
        `${call}，${h}前提醒您一下，这两周是挑礼物的高峰，热门款走得快。您要是想给家里那位添一件，跟我说个预算，我按她平时戴的风格配两套，您直接选。`,
        `${call}，${h}送什么最稳妥？一件她平时舍不得自己买的。您把太太的年纪和喜好告我，我先挑好放柜台，您有空过来看看就行。`,
      ];
    }
    return [
      `${call}，${h}快乐！店里给老客户备了份小心意，您有空过来拿就行，顺便看看新到的款。`,
      `${call}，${h}好呀～每年这时候都想着您，柜台给您留了份小礼，不忙的时候过来坐坐。`,
      `${call}，过${h}啦，先祝您节日开心。要是想添置点什么，这两天到的新款我给您留一眼。`,
    ];
  }

  if (t === 'rfm_upgrade') {
    const lvl = f.rfm || '重要';
    return [
      `${call}，跟您说个好消息，您已经是我们${lvl}级客户啦。有份专属礼遇给您留着，哪天方便我提前备好。`,
      `${call}，您的会员等级升上来了，往后保养翻新都给您优先安排。这周有空过来，我给您留了份心意。`,
      `${call}，谢谢您一直照顾生意。待遇给您升级了，有些款只留给老客户，您过来我陪您慢慢挑。`,
    ];
  }

  if (t === 'anniversary') {
    if (target.includes('birthday')) {
      // 生日话术（2026-12-18 重写）：分「有上次购买 / 很久没来 / 信息少」三档，
      // 每档 4 句轮换。基调是像人说话、只留一句轻邀约，不要一上来就喊优惠。
      const longGone = days != null && days >= 120;
      if (item) {
        return [
          `${call}，生日快乐！今天想起您了。上次您挑的${thing}还喜欢吧？生日月过来我帮您免费清洗保养一次，位置我给您留着。`,
          `${call}，祝您生日快乐！新的一岁，愿您被生活温柔对待。店里给寿星备了份小心意，不着急，哪天路过进来拿就行。`,
          `${call}，生日快乐！不打扰您过节，就说一句真心的：一年比一年顺。生日礼我给您留着，什么时候方便什么时候来。`,
          `${call}，生日快乐！认识您挺开心的。生日月到店有份专属礼遇，您有空时言语一声，我提前给您备好。`,
        ];
      }
      if (longGone) {
        return [
          `${call}，生日快乐！算了算有 ${days} 天没见您了，不知道最近忙不忙。今天先祝您顺顺当当，有空回店里坐坐。`,
          `${call}，今天是您生日，先祝您生日快乐。好久没见，不推销，就想说声祝福。首饰要保养随时来，我给您排个不用等的时段。`,
          `${call}，生日快乐！这一年辛苦了。生日月给自己挑点什么也好，什么都不买也行，进来喝杯茶我都高兴。`,
          `${call}，祝您生日快乐！今天不说买卖，只想说声谢谢您以前的照顾，愿您往后都顺。`,
        ];
      }
      return [
        `${call}，生日快乐！没什么事，就想跟您说声祝福：新的一岁，平安、健康、心里踏实。店里有份生日小礼，您哪天方便过来拿就好。`,
        `${call}，生日这天想起您啦，先祝您一年顺顺当当。柜台上给您留了份礼物，路过就进来坐坐。`,
        `${call}，祝您生日快乐呀！礼物给您留着，什么时候顺路过来都行，我在店里。`,
        `${call}，今天您生日，愿这一年少操心、多开心。生日礼我给您留着，随时来取，不用特意挑日子。`,
      ];
    }
    return [
      `${call}，纪念日快乐！今年也给您留了份小心意，什么时候方便过来拿？`,
      `${call}，又到您的纪念日啦，祝二位一直好好的。柜台给您留了个小礼物，路过进来拿一下。`,
      `${call}，纪念日快乐～想着您就给您留了份心意，不忙的时候过来坐坐。`,
    ];
  }

  if (t === 'days_since_last_order') {
    if (!hasOrder) {
      return [
        `${call}，之前您看的那几款我留意着，最近到了同风格的新批次，您什么时候方便过来我陪您慢慢看？`,
        `${call}，上次没挑中也不打紧，这周到的几件我觉得挺合您，先给您留个位子，有空来试试。`,
        `${call}，有阵子没见您了，也不知道您还惦记着哪一款。您说个时间，我提前给您挑出来备着。`,
      ];
    }
    if (days != null && days < 60) {
      return [
        `${call}，上次您挑的${thing}戴着还顺手吗？新到一批同风格的，我先给您留一眼看看。`,
        `${call}，您${thing}要是想清洗或者调一下圈口，随时拿来我给您弄，顺带看看新款。`,
        `${call}，前阵子您买${thing}，配条细链更好看。这周到了几条，我给您留着呢。`,
      ];
    }
    if (days != null && days < 120) {
      return [
        `${call}，好一阵没见您了。${thing}戴着还行吗？要保养随时拿来，我顺手给您弄好。`,
        `${call}，有段时间没见了，最近上了新系列，想到您之前喜欢的风格，就给您留个信儿。`,
        `${call}，您上回挑的${item || '那件'}，这季又出了类似的新款，我给您比着留了两件，有空过来挑。`,
      ];
    }
    return [
      `${call}，好久不见了。新到的款里有几件挺对您的路子，想着您就发个消息，有空过来坐坐，不着急买。`,
      `${call}，有一阵没联系啦，最近还好吗？柜台换了新货，您喜欢的那种风格还在，随时来看看。`,
      `${call}，一直没见您过来，怕您以为我们没新款。这周到的几件我都留意着，您哪天方便我给您留着。`,
    ];
  }

  if (t === 'lifecycle') {
    if (target.includes('潜客') || target.includes('新客')) {
      return [
        `${call}，上次您看的那几款还在柜里，最近有小幅调整，您哪天方便我一件件拿出来给您看？`,
        `${call}，不催您，就是想跟您说那几款还留着。您想好了随时来，我给您备着。`,
        `${call}，您上次问的那件我记着呢，这周到货了，您有空过来试试，不合适也不勉强。`,
      ];
    }
    if (target.includes('成长')) {
      return [
        `${call}，您${thing}配一条同色系的会更出彩。我给您留了两条，过来比一下？`,
        `${call}，最近新到的系列跟您之前挑的风格很搭，我挑了几件放柜台，您有空过来看看。`,
        `${call}，这段时间戴得怎么样？要是想换个搭法，我这儿有几套现成的，过来试试。`,
      ];
    }
    if (target.includes('成熟')) {
      return [
        `${call}，您${thing}该做次保养了，拿来我给您清洗翻新，顺便看看新到的款。`,
        `${call}，这季的新款我按您的喜好挑了几件留着，您哪天方便过来，我一件件给您看。`,
        `${call}，老客户专属的那几件到了，我先给您留着，您有空过来挑，不急。`,
      ];
    }
    return [
      `${call}，好久不见，最近还好吗？店里上了新系列，想到您之前喜欢的风格，就给您留个信儿。`,
      `${call}，有阵子没见您了，柜台给您留了几件合适的，什么时候顺路过来坐坐？`,
      `${call}，怕您以为我们没新款，这周到的几件我都记着了，您有空过来我给您留着看。`,
    ];
  }

  if (t === 'rfm') {
    return [
      `${call}，给您留了几件合您身份的款，都是刚到的，您方便的时候过来看看？`,
      `${call}，这季的新品我按您的喜好挑好了，您哪天有空，我一件件给您拿出来。`,
      `${call}，有批只给老客户的款到了，想着您就先留着了，您过来慢慢挑。`,
    ];
  }

  return [
    `${call}，最近到了一批新款，想到您就发个消息，有空过来看看？`,
    `${call}，店里有几件我觉得挺合您，给您留着了，您什么时候方便过来？`,
    `${call}，有阵子没联系，最近还好吗？有空来店里坐坐，喝杯茶。`,
  ];
}

// 批量取客户事实：一次查完，客户循环里不再碰库（函数有 55 秒上限，逐条查必炸）
async function loadFacts(custIds: any[]): Promise<Map<string, any>> {
  const map = new Map<string, any>();
  const ids = [...new Set(custIds.map((x: any) => Number(x)).filter((n: number) => Number.isFinite(n) && n > 0))];
  if (!ids.length) return map;

  // ① 客户档案
  for (const part of chunkArr(ids, 200)) {
    try {
      const { data, error } = await supabase
        .from('customers')
        .select('id,name,gender,birthday,rfm,lifecycle,current_points,total_spend,order_count,last_visit,created_at')
        .in('id', part);
      if (error) throw error;
      (data || []).forEach((c: any) => {
        if (map.has(String(c.id))) return;
        map.set(String(c.id), { ...c });
      });
    } catch (e) {
      console.warn('[话术] 取客户档案失败（降级为通用句式）:', (e as Error).message);
    }
  }

  // ② 每客户最近一张已完成单
  for (const part of chunkArr(ids, 200)) {
    try {
      const { data, error } = await supabase
        .from('orders')
        .select('id,customer_id,order_date,total_amount')
        .in('customer_id', part)
        .eq('status', '已完成')
        .or('is_deleted.is.null,is_deleted.eq.false')
        .order('order_date', { ascending: false });
      if (error) throw error;
      (data || []).forEach((o: any) => {
        const cur = map.get(String(o.customer_id));
        if (!cur) return;
        const d = String(o.order_date || '').slice(0, 10);
        if (!cur.lastOrderDate || d > cur.lastOrderDate) {
          cur.lastOrderDate = d;
          cur.lastOrderId = o.id;
          cur.lastAmount = Number(o.total_amount) || 0;
        }
      });
    } catch (e) {
      console.warn('[话术] 取最近订单失败:', (e as Error).message);
    }
  }

  // ③ 最近一单的主商品名（取该单金额最大的那行，用来写「您上次挑的那条手链」）
  const orderIds = [...map.values()].map((v: any) => v.lastOrderId).filter(Boolean);
  const itemByOrder = new Map<string, any>();
  for (const part of chunkArr(orderIds, 200)) {
    try {
      const { data, error } = await supabase
        .from('order_items')
        .select('order_id,product_name,subtotal')
        .in('order_id', part);
      if (error) throw error;
      (data || []).forEach((it: any) => {
        const k = String(it.order_id);
        const sub = Number(it.subtotal) || 0;
        const cur = itemByOrder.get(k);
        if (!cur || sub > cur.subtotal) itemByOrder.set(k, { name: it.product_name, subtotal: sub });
      });
    } catch (e) {
      console.warn('[话术] 取订单商品失败:', (e as Error).message);
    }
  }

  map.forEach((v: any) => {
    const it = v.lastOrderId ? itemByOrder.get(String(v.lastOrderId)) : null;
    v.lastItem = it && it.name ? String(it.name) : '';
    v.daysSinceOrder = dayDiff(v.lastOrderDate);
    v.call = salutationOf(v.name, v.gender);
    v.points = v.current_points;
    v.spend = v.total_spend;
  });
  return map;
}

// 话术库一次拉全表（几百条），按分类分组；拉不到就全部走内置句式
let _scriptLibCache: Record<string, any[]> | null = null;
async function loadScriptLibrary(): Promise<Record<string, any[]>> {
  if (_scriptLibCache) return _scriptLibCache;
  const out: Record<string, any[]> = {};
  try {
    const { data, error } = await supabase
      .from('scripts')
      .select('category,content,lifecycle_target')
      .order('created_at', { ascending: false });
    if (error) throw error;
    (data || []).forEach((s: any) => {
      const k = String(s.category || '');
      if (!out[k]) out[k] = [];
      out[k].push(s);
    });
  } catch (e) {
    console.warn('[话术] 取话术库失败（全部走内置句式）:', (e as Error).message);
  }
  _scriptLibCache = out;
  return out;
}

// 只在「含占位符」的模板里挑：一整段写死的文案就是群发稿，直接跳过
function pickLibraryScript(
  lib: Record<string, any[]>, category: string, lifecycle: string, f: any, rule: any, idx: number
): string {
  const list = (lib[category] || []).filter((s: any) => s && hasVars(s.content));
  if (!list.length) return '';
  const lc = String(lifecycle || '');
  const matched = lc ? list.filter((s: any) => s.lifecycle_target && String(s.lifecycle_target).includes(lc)) : [];
  const generic = list.filter((s: any) => !s.lifecycle_target || String(s.lifecycle_target).trim() === '');
  const pool = matched.length ? matched : (generic.length ? generic : list);
  const tpl = pool[idx % pool.length];
  return fillVars(String(tpl.content || '').trim(), f, rule);
}

function buildTaskScript(
  rule: any, facts: any, idx: number, lib: Record<string, any[]>,
  targetCategory: string, targetLifecycle: string
): string {
  const fromLib = targetCategory
    ? pickLibraryScript(lib, targetCategory, targetLifecycle, facts, rule, idx)
    : '';
  if (fromLib) return fromLib;
  const bank = scriptBank(rule, facts);
  return bank[idx % bank.length];
}

// ============================================================
// 每日配额 / 优先级（2026-12-16）
// 一个客户一天只联系一次，一个顾问一天只排 N 条 —— 否则待办变广告。
// ============================================================
type Cand = {
  task: any;        // 待写入的行
  score: number;    // 只用于当天排序，不落库
  isEvent: boolean; // 生日/纪念日/节日：时效强，直通不占配额
  custKey: string;
  assignee: string;
  ruleCode: string;
};

const EVENT_TRIGGERS = new Set(['anniversary', 'holiday']);

async function loadDailyCap(): Promise<number> {
  try {
    const { data } = await supabase
      .from('system_settings').select('value').eq('key', 'sop_daily_cap').maybeSingle();
    const v = Number(data?.value);
    if (Number.isFinite(v) && v > 0) return Math.floor(v);
  } catch (e) {
    console.warn('[配额] 读取 sop_daily_cap 失败，按 8 处理', (e as Error).message);
  }
  return 8;
}

// 今天已经生成过的待办数（按顾问）——重复扫描时从配额里扣，避免越滚越多
async function loadTodayCounts(): Promise<Map<string, number>> {
  const m = new Map<string, number>();
  try {
    const { data, error } = await supabase
      .from('sop_tasks')
      .select('assignee_user_id')
      .eq('status', '待完成')
      .eq('task_date', getCnDate());
    if (error) throw error;
    (data || []).forEach((r: any) => {
      if (!r.assignee_user_id) return;
      const k = String(r.assignee_user_id);
      m.set(k, (m.get(k) || 0) + 1);
    });
  } catch (e) {
    console.warn('[配额] 读取今日已有待办失败，按 0 计', (e as Error).message);
  }
  return m;
}

// 存量导入名单不参与每日待办的分界线（2026-12-16）
// 2026-11 一次性导入了 2318 个只有姓名手机号的客户，全部无成交，
// 于是「潜客首次联系」「30-60天未开单」对他们全部成立，一天堆出 2363 条待办。
// 口径：建档日期早于这个分界线、且从未成交的客户，不进每日待办（走单独外呼名单）。
// 想让他们回来，把这里的日期调后或直接删掉这行配置即可。
async function loadNoOrderCutoff(): Promise<string> {
  try {
    const { data } = await supabase
      .from('system_settings').select('value').eq('key', 'sop_no_order_cutoff').maybeSingle();
    const v = String(data?.value || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  } catch (e) {
    console.warn('[名单] 读取 sop_no_order_cutoff 失败，按 2026-12-01 处理', (e as Error).message);
  }
  return '2026-12-01';
}

// 冷却期：同一客户同一规则，N 天内已完成过就不再重复生成（默认 30 天）
// 没有这道闸，客户完成「30-60天未开单」后第二天仍在窗口内 → 又冒一条，
// 待办会变成「每天催同一个人」。名单划走后池子只剩几十人，这个毛病会立刻暴露。
async function loadCooldownDays(): Promise<number> {
  try {
    const { data } = await supabase
      .from('system_settings').select('value').eq('key', 'sop_cooldown_days').maybeSingle();
    const v = Number(data?.value);
    if (Number.isFinite(v) && v >= 0) return Math.floor(v);
  } catch (e) {
    console.warn('[冷却] 读取 sop_cooldown_days 失败，按 30 天处理', (e as Error).message);
  }
  return 30;
}

// 超期待办：先打「过期」标记，满 keepDays 天才物理删除（默认 14 天过期 / 180 天删除）
// 以前是直接 delete，删了就查不到，店长想复盘「这条到底有没有人跟」没有痕迹。
async function loadStaleDays(): Promise<number> {
  try {
    const { data } = await supabase
      .from('system_settings').select('value').eq('key', 'sop_stale_days').maybeSingle();
    const v = Number(data?.value);
    if (Number.isFinite(v) && v >= 0) return Math.floor(v);
  } catch (e) {
    console.warn('[过期] 读取 sop_stale_days 失败，按 14 天处理', (e as Error).message);
  }
  return 14;
}

// 过期后还留多少天才物理删除（默认 180 天）
async function loadKeepDays(): Promise<number> {
  try {
    const { data } = await supabase
      .from('system_settings').select('value').eq('key', 'sop_stale_keep_days').maybeSingle();
    const v = Number(data?.value);
    if (Number.isFinite(v) && v >= 0) return Math.floor(v);
  } catch (e) {
    console.warn('[保留] 读取 sop_stale_keep_days 失败，按 180 天处理', (e as Error).message);
  }
  return 180;
}

// 触达频控：同一客户多少天内最多被打扰一次（生日/节日/纪念日不受限，默认 7 天）
async function loadTouchGapDays(): Promise<number> {
  try {
    const { data } = await supabase
      .from('system_settings').select('value').eq('key', 'sop_touch_gap_days').maybeSingle();
    const v = Number(data?.value);
    if (Number.isFinite(v) && v >= 0) return Math.floor(v);
  } catch (e) {
    console.warn('[频控] 读取 sop_touch_gap_days 失败，按 7 天处理', (e as Error).message);
  }
  return 7;
}

// 效果回写：任务完成满 30 天的，查该客户这 30 天内有没有成交 → 有效 / 无效
// 有了这个字段，「哪种任务真的带来成交」才有数据，不再只按天数拍脑袋排序。
async function backfillOutcome(): Promise<number> {
  try {
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const { data: done, error } = await supabase
      .from('sop_tasks')
      .select('id, customer_id, completed_at')
      .eq('status', '已完成')
      .is('outcome', null)
      .gte('completed_at', since)
      .not('completed_at', 'is', null)
      .limit(200);
    if (error) { console.warn('[闭环] 查询待回写任务失败（字段可能还没加）:', error.message); return 0; }
    if (!done || !done.length) return 0;

    const cids = [...new Set(done.map((t: any) => Number(t.customer_id)).filter((n: number) => Number.isFinite(n) && n > 0))];
    const hits = new Set<string>();
    for (const part of chunkArr(cids, 200)) {
      const { data: orders } = await supabase
        .from('orders')
        .select('customer_id, order_date')
        .in('customer_id', part)
        .eq('status', '已完成')
        .or('is_deleted.is.null,is_deleted.eq.false');
      (orders || []).forEach((o: any) => {
        const d = String(o.order_date || '').slice(0, 10);
        if (d) hits.add(`${String(o.customer_id)}|${d}`);
      });
    }

    let filled = 0;
    for (const t of done as any[]) {
      const cid = String(t.customer_id);
      const from = String(t.completed_at).slice(0, 10);
      const to = new Date(new Date(t.completed_at).getTime() + 30 * 86400000).toISOString().slice(0, 10);
      let ok = false;
      for (const k of hits) {
        const [c, d] = k.split('|');
        if (c === cid && d >= from && d <= to) { ok = true; break; }
      }
      const { error: upErr } = await supabase
        .from('sop_tasks')
        .update({ outcome: ok ? '有效' : '无效', outcome_checked_at: new Date().toISOString() })
        .eq('id', t.id);
      if (!upErr) filled++;
    }
    if (filled) console.log(`📈 效果回写：${filled} 条任务已标记 有效/无效`);
    return filled;
  } catch (e) {
    console.warn('[闭环] 效果回写异常:', (e as Error).message);
    return 0;
  }
}

// 打分量：只决定「今天先打给谁」，不写进任何字段，可以随时调
function scoreCandidate(rule: any, f: any): number {
  let s = 0;
  const t = rule.trigger_type;
  if (t === 'anniversary') s += 30;
  if (t === 'holiday') s += 28;
  if (t === 'rfm_upgrade') s += 22;
  if (t === 'points_expire') s += 18 + 10;

  const rfm = String(f.rfm || '');
  if (rfm.includes('重要价值')) s += 25;
  else if (rfm.includes('重要发展')) s += 20;
  else if (rfm.includes('重要保持')) s += 18;
  else if (rfm.includes('重要挽留')) s += 15;
  else if (rfm) s += 5;

  const spend = Number(f.spend) || 0;
  if (spend >= 50000) s += 20;
  else if (spend >= 20000) s += 12;
  else if (spend > 0) s += 6;

  const d = f.daysSinceOrder;
  if (d != null) {
    if (d >= 61 && d <= 120) s += 20;
    else if (d >= 30 && d < 61) s += 15;
    else if (d > 120) s += 10;
  }
  return s;
}

// 统一落库：同客户只留一条 → 按顾问分配额 → 分批写
async function flushPending(
  pending: Cand[], cap: number, alreadyToday: Map<string, number>
): Promise<{ inserted: number; deduped: number; capped: number }> {
  // ① 同一客户当天只留一条：事件型优先，其次分数高
  const byCust = new Map<string, Cand>();
  for (const c of pending) {
    const cur = byCust.get(c.custKey);
    if (!cur) { byCust.set(c.custKey, c); continue; }
    if (c.isEvent !== cur.isEvent) {
      if (c.isEvent) byCust.set(c.custKey, c);
      continue;
    }
    if (c.score > cur.score) byCust.set(c.custKey, c);
  }
  const deduped = pending.length - byCust.size;

  // ② 按顾问分组：事件型直通，其余按分数取到配额
  const byAssignee = new Map<string, Cand[]>();
  for (const c of byCust.values()) {
    const k = c.assignee || 'unassigned';
    const arr = byAssignee.get(k) || [];
    arr.push(c);
    byAssignee.set(k, arr);
  }

  const picked: any[] = [];
  let capped = 0;
  for (const [uid, list] of byAssignee) {
    list.sort((a, b) => (b.score - a.score) || (a.ruleCode < b.ruleCode ? -1 : 1));
    const evs = list.filter(x => x.isEvent);
    const rest = list.filter(x => !x.isEvent);
    const used = alreadyToday.get(uid) || 0;
    const room = Math.max(0, cap - used - evs.length);
    const take = Math.min(rest.length, room);
    picked.push(...evs.map(x => x.task), ...rest.slice(0, take).map(x => x.task));
    const drop = rest.length - take;
    if (drop > 0) {
      capped += drop;
      console.log(`[配额] ${uid} 今日已有 ${used} 条，本次放行 ${evs.length + take} 条，挡下 ${drop} 条（明天再评估）`);
    }
  }

  let inserted = 0;
  for (let i = 0; i < picked.length; i += 500) {
    const chunk = picked.slice(i, i + 500);
    const { error } = await supabase.from('sop_tasks').insert(chunk);
    if (error) {
      console.error(`❌ 写入 sop_tasks 失败 (${chunk.length} 条):`, error.code, error.message);
    } else {
      inserted += chunk.length;
    }
  }
  console.log(`📥 落库：候选 ${pending.length} → 同客户去重后 ${byCust.size} → 写入 ${inserted}（挡下 ${capped}）`);
  return { inserted, deduped, capped };
}

// 游标读写：只为让每轮超时断掉的规则下一轮能轮到，失败不影响主流程
async function readCursor(): Promise<number> {
  try {
    const { data } = await supabase
      .from('system_settings')
      .select('value')
      .eq('key', 'sop_scan_cursor')
      .maybeSingle();
    const v = Number(data?.value);
    return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
  } catch (e) {
    console.warn('[游标] 读取失败，按 0 处理', (e as Error).message);
    return 0;
  }
}

async function writeCursor(v: number) {
  try {
    await supabase
      .from('system_settings')
      .upsert({ key: 'sop_scan_cursor', value: String(v) }, { onConflict: 'key' });
  } catch (e) {
    console.warn('[游标] 写入失败（不影响本轮结果）', (e as Error).message);
  }
}

// 公海客户兜底接单人：优先店长，没有店长退超级管理员
async function loadFallbackAssignee(): Promise<{ user_id: string; email: string | null; label: string } | null> {
  for (const role of ['店长', '超级管理员']) {
    try {
      const { data, error } = await supabase
        .from('staff_roles')
        .select('user_id, email, full_name')
        .eq('role', role)
        .neq('is_active', false)
        .order('id', { ascending: true })
        .limit(1);
      if (error) {
        console.warn(`[兜底接单人] 查询${role}失败`, error.message);
        continue;
      }
      const row = (data || [])[0];
      if (row?.user_id) {
        console.log(`👤 公海客户兜底接单人：${row.full_name || role}（${role}）`);
        return { user_id: row.user_id, email: row.email || null, label: row.full_name || role };
      }
    } catch (e) {
      console.warn(`[兜底接单人] 查询${role}异常`, (e as Error).message);
    }
  }
  console.warn('⚠️ 未找到可用的店长/超管账号，公海客户的 SOP 任务本轮跳过');
  return null;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  try {
    // ========== 0. 可选鉴权 ==========
    // 只有配了 SOP_CRON_SECRET 才校验；不配就保持旧版行为，现有 cron 不会因此失效
    const cronSecret = Deno.env.get('SOP_CRON_SECRET');
    if (cronSecret) {
      const provided = req.headers.get('x-cron-secret') || '';
      if (provided !== cronSecret) {
        console.warn('⛔ 鉴权失败：x-cron-secret 不匹配');
        return new Response(JSON.stringify({ error: 'unauthorized' }), {
          status: 401, headers: corsHeaders
        });
      }
    }

    console.log("✅ SOP扫描引擎启动...");
    const startTime = Date.now();
    const MAX_EXEC_TIME_MS = 55000;

    const today = getCnDate();
    const monthStart = today.slice(0, 8) + '01';
    console.log(`📅 今日(东八区)=${today}, 当月起始=${monthStart}`);

    const { data: rulesRaw, error: rulesErr } = await supabase
      .from('sop_rules')
      .select('*')
      .eq('is_active', true);

    if (rulesErr || !rulesRaw?.length) {
      console.log("ℹ️ 无生效规则");
      return new Response(JSON.stringify({ msg: '无生效规则', generated: 0, skipped: 0, matched: 0 }), {
        status: 200, headers: corsHeaders
      });
    }

    // 固定按 id 排序，配合游标保证遍历顺序稳定、可续跑
    const rules = [...rulesRaw].sort((a: any, b: any) => Number(a.id || 0) - Number(b.id || 0));
    const ruleTotal = rules.length;

    // 任务名撞车检测：同名规则在去重键后追加 rule_code，避免互相判重
    const nameCount = new Map<string, number>();
    for (const r of rules) {
      const k = baseTaskName(r);
      nameCount.set(k, (nameCount.get(k) || 0) + 1);
    }
    const taskNameOf = (rule: any): string => {
      const base = baseTaskName(rule);
      if ((nameCount.get(base) || 0) <= 1) return base;
      const suffix = rule.rule_code || rule.id;
      const name = `${base}-${suffix}`;
      console.warn(`⚠️ 任务名重复「${base}」，本规则改用去重键「${name}」`);
      return name;
    };

    const fallback = await loadFallbackAssignee();
    // 话术库只拉一次，整轮扫描复用（几百条，别在规则循环里反复拉）
    const scriptLib = await loadScriptLibrary();

    // ========== 每日容量与优先级（2026-12-16 新增） ==========
    // 问题：每条规则命中一个客户就建一条，同一个客户能被 3-5 条规则各建一条
    //      （实测「章」挂 5 条：潜客首次联系 + 潜客三日跟进 + 重要保持唤醒 + 新成交致谢 + 30-60天未开单）。
    //      一个人名下几百条时，销售就一条都不看了。
    // 做法：先把所有候选收进内存 → 同客户只留一条 → 按顾问分配额（默认 8 条/人/天）→ 再统一写入。
    const dailyCap = await loadDailyCap();
    const noOrderCutoff = await loadNoOrderCutoff();
    const cooldownDays = await loadCooldownDays();

    // 开扫前先处理超期待办：先打「过期」标记（前端不再显示，但记录留着），
    // 满了 keepDays 天才真正物理删除。不点完成的任务不会自己走，不清会永久占用待办并阻塞新任务。
    let staleRemoved = 0;
    let stalePurged = 0;
    const staleDays = await loadStaleDays();
    const keepDays = await loadKeepDays();
    const outcomeFilled = await backfillOutcome();
    if (staleDays > 0) {
      const staleBefore = getCnDate(new Date(Date.now() - staleDays * 86400000));
      const { data: markedRows, error: markErr } = await supabase
        .from('sop_tasks')
        .update({ expired_at: new Date().toISOString() })
        .eq('status', '待完成')
        .lt('task_date', staleBefore)
        .is('expired_at', null)
        .select('id');
      if (markErr) {
        // expired_at 还没加（用户没跑迁移）→ 退回老行为，直接删，别让整轮扫描挂掉
        console.warn('[过期] 标记失败，退回物理删除:', markErr.code, markErr.message);
        const { count: delCount } = await supabase
          .from('sop_tasks')
          .delete({ count: 'exact' })
          .eq('status', '待完成')
          .lt('task_date', staleBefore);
        staleRemoved = delCount || 0;
      } else {
        staleRemoved = (markedRows || []).length;
        if (staleRemoved > 0) {
          console.log(`🗂️ 标记 ${staleRemoved} 条超过 ${staleDays} 天未完成的待办为「已过期」（task_date < ${staleBefore}）`);
        }
      }
      // 过期满 keepDays 天才物理删除
      if (keepDays > 0) {
        const purgeBefore = new Date(Date.now() - keepDays * 86400000).toISOString();
        const { count: purgeCount, error: purgeErr } = await supabase
          .from('sop_tasks')
          .delete({ count: 'exact' })
          .not('expired_at', 'is', null)
          .lt('expired_at', purgeBefore);
        if (!purgeErr) stalePurged = purgeCount || 0;
        if (stalePurged > 0) console.log(`🧹 物理删除 ${stalePurged} 条过期满 ${keepDays} 天的待办`);
      }
    }
    const pending: Cand[] = [];
    const alreadyToday = await loadTodayCounts();   // 今天已经有的待办，从配额里扣掉

    let totalMatched = 0;
    let totalSkipped = 0;
    let totalGenerated = 0;
    let totalPool = 0;
    let totalDeduped = 0;
    let totalCapped = 0;
    let totalParked = 0;    // 被划到「外呼名单」、不进每日待办的人数

    // 从上次中断的位置开始，跑满一圈
    const startIdx = (await readCursor()) % ruleTotal;
    let nextCursor = 0;      // 正常跑完整圈就回到 0
    let cutOff = false;      // 是否因超时被截断

    for (let step = 0; step < ruleTotal; step++) {
      const idx = (startIdx + step) % ruleTotal;
      const rule = rules[idx];

      if (Date.now() - startTime > MAX_EXEC_TIME_MS) {
        console.warn(`⚠️ 执行时间接近上限，第 ${step + 1}/${ruleTotal} 条规则起留到下一轮`);
        nextCursor = idx;    // 下次从这条没跑的开始
        cutOff = true;
        break;
      }

      const targetValue = rule.target_value;
      let matchedCustomers: any[] = [];

      // ========== 1. 生命周期匹配 ==========
      if (rule.trigger_type === 'lifecycle') {
        const { data, error } = await supabase.rpc('get_lifecycle_matched_customers', {
          p_lifecycle: targetValue,
          p_rule_code: rule.rule_code,
          p_delay_days: rule.delay_days ?? 0
        });
        if (error) {
          console.error(`[生命周期] ${rule.rule_code} 匹配失败:`, error.message);
          continue;
        }
        matchedCustomers = data || [];
      }
      // ========== 2. 纪念日匹配 ==========
      else if (rule.trigger_type === 'anniversary') {
        let dateField: string;
        if (targetValue === 'wedding_date') dateField = 'anniversary';
        else if (targetValue === 'birthday') dateField = 'birthday';
        else {
          console.warn(`[纪念日] ${rule.rule_code} 未知target_value:${targetValue}`);
          continue;
        }
        const delayDays = rule.delay_days || 0;
        const targetDate = new Date();
        targetDate.setDate(targetDate.getDate() + delayDays);
        const targetMMDD = getCnMMDD(targetDate);
        const { data, error } = await supabase.rpc('get_anniversary_matched_customers', {
          p_date_field: dateField,
          p_target_mmdd: targetMMDD,
          p_rule_code: rule.rule_code
        });
        if (error) {
          console.error(`[纪念日] ${rule.rule_code} 匹配失败:`, error.message);
          continue;
        }
        matchedCustomers = data || [];
      }
      // ========== 3. RFM 标签匹配 ==========
      else if (rule.trigger_type === 'rfm') {
        const { data, error } = await supabase
          .from('customers')
          .select('id, name, owner_id, rfm')
          .eq('rfm', targetValue)
          .eq('is_deleted', false);           // 修正①：已删除客户不参与
        if (error) {
          console.error(`[RFM] ${rule.rule_code} 匹配失败:`, error.message);
          continue;
        }
        matchedCustomers = data || [];
      }
      // ========== 4. 积分临期匹配 ==========
      else if (rule.trigger_type === 'points_expire') {
        const daysBefore = parseInt(targetValue) || 30;
        const { data, error } = await supabase.rpc('get_points_expiring_customers', {
          p_days_before: daysBefore
        });
        if (error) {
          console.error(`[积分临期] ${rule.rule_code} 匹配失败:`, error.message);
          continue;
        }
        matchedCustomers = data || [];
      }
      // ========== 5. 沉默开单（距上次「已完成」单 ≥ N 天） ==========
      else if (rule.trigger_type === 'days_since_last_order') {
        const days = parseInt(targetValue) || 30;
        // delay_days 在此表示“区间上界”：如 30 + delay_days=60 => 30~60 天未开单
        const daysTo = (rule.delay_days && rule.delay_days > days) ? rule.delay_days : (days + 60);
        const { data, error } = await supabase.rpc('get_silent_order_customers', {
          p_days_before: days,
          p_days_to: daysTo
        });
        if (error) {
          console.error(`[沉默开单] ${rule.rule_code} 匹配失败:`, error.message);
          continue;
        }
        matchedCustomers = data || [];
      }
      // ========== 6. 节日关怀（按营销日历 marketing_events 的 auto_sop 事件） ==========
      else if (rule.trigger_type === 'holiday') {
        const { data, error } = await supabase.rpc('get_holiday_matched_customers', {
          p_holiday_name: targetValue,
          p_days_before: rule.delay_days ?? 7
        });
        if (error) {
          console.error(`[节日] ${rule.rule_code} 匹配失败:`, error.message);
          continue;
        }
        matchedCustomers = data || [];
        // 节日差异化：同一天可以挂两条规则（女版问好 / 男版送礼提醒），靠性别分流
        const gScope = String(rule.gender_scope || 'ALL').toUpperCase();
        if (gScope === 'F' || gScope === 'M') {
          const before = matchedCustomers.length;
          matchedCustomers = await filterByGender(matchedCustomers, gScope);
          console.log(`[节日·性别] ${rule.rule_code} ${gScope === 'F' ? '仅女' : '仅男'}：${matchedCustomers.length}/${before}`);
        }
      }
      // ========== 7. RFM 升级（近 N 天内档位提升） ==========
      else if (rule.trigger_type === 'rfm_upgrade') {
        const lookback = rule.delay_days ?? 7;
        const { data, error } = await supabase.rpc('get_rfm_upgrade_customers', {
          p_lookback_days: lookback
        });
        if (error) {
          console.error(`[RFM升级] ${rule.rule_code} 匹配失败:`, error.message);
          continue;
        }
        matchedCustomers = data || [];
      }

      if (!matchedCustomers.length) {
        continue;
      }

      // 修正②：无归属客户（公海/已释放）不丢弃，兜底派给店长。
      // 若直接跳过，这些客户永远收不到关怀；若保留空 assignee，销售待办按 assignee 过滤又看不见。
      // 公海客户的 customer_name 会加「公海·」前缀，便于店长在待办里区分来源。
      let poolCount = 0;
      const poolIds = new Set<any>();
      matchedCustomers = matchedCustomers
        .map((c: any) => {
          if (c.owner_id) return c;
          poolCount += 1;
          poolIds.add(c.id);
          return { ...c, owner_id: fallback?.user_id || null };
        })
        .filter((c: any) => c.owner_id);   // 连店长都没有的情况才会被过滤掉

      if (poolCount > 0) {
        if (fallback) {
          console.warn(`[公海兜底] ${rule.rule_code} 有 ${poolCount} 个无主客户，派给 ${fallback.label}`);
          totalPool += poolCount;
        } else {
          console.warn(`[公海兜底] ${rule.rule_code} 有 ${poolCount} 个无主客户，但无店长/超管可派，已跳过`);
          totalSkipped += poolCount;
        }
      }
      if (!matchedCustomers.length) continue;

      totalMatched += matchedCustomers.length;
      const cIds = matchedCustomers.map((c: any) => c.id);

      // 修正④：任务名撞车时用「任务名-rule_code」作为去重键
      const ruleTaskName = taskNameOf(rule);

      let existQuery = supabase
        .from('sop_tasks')
        .select('id, customer_id, assignee_user_id, customer_name')
        .eq('task_name', ruleTaskName)
        .in('customer_id', cIds);

      // 去重策略：按触发类型选择时间/状态窗口
      if (rule.trigger_type === 'lifecycle' || rule.trigger_type === 'days_since_last_order') {
        existQuery = existQuery.eq('status', '待完成');                 // 有未完成任务就不再重复生成
      } else if (rule.trigger_type === 'holiday' || rule.trigger_type === 'rfm_upgrade') {
        const winDays = rule.delay_days ?? 7;
        const winStart = getCnDate(new Date(Date.now() - winDays * 86400000));
        existQuery = existQuery.gte('task_date', winStart);              // 事件窗口内只生成一次
      } else if (rule.rule_name?.includes('月度') || rule.rule_code?.includes('MONTHLY')) {
        existQuery = existQuery.gte('task_date', monthStart);            // monthly
      } else {
        existQuery = existQuery.eq('task_date', today);                  // daily
      }

      const { data: existTasks, error: existErr } = await existQuery;
      if (existErr) {
        console.error(`❌ ${rule.rule_code} 查重失败`, existErr.message);
        totalSkipped += matchedCustomers.length;
        continue;
      }

      const existRows = existTasks || [];

      // 补一道去重：只要这个客户还有同名「待完成」任务（不管哪天生成的），就不再新建。
      // 原因：holiday / rfm_upgrade 走的是「回看 delay_days 天」的日期窗口，
      // 当 delay_days 是 0 或很小时，窗口每天往前滚一格，未完成的任务不会被窗口覆盖，
      // 结果就是同一个客户连续几天各生成一条完全一样的待办（实测 4 天 4 条）。
      const { data: openRows, error: openErr } = await supabase
        .from('sop_tasks')
        .select('id, customer_id, assignee_user_id, customer_name')
        .eq('task_name', ruleTaskName)
        .eq('status', '待完成')
        .in('customer_id', cIds);
      if (openErr) {
        console.warn(`⚠️ ${rule.rule_code} 查未完成任务失败，本轮按日期窗口结果处理`, openErr.code, openErr.message);
      } else if (openRows?.length) {
        const known = new Set(existRows.map((t: any) => String(t.customer_id)));
        for (const r of openRows) {
          if (known.has(String(r.customer_id))) continue;
          existRows.push(r);
          known.add(String(r.customer_id));
        }
      }

      const existSet = new Set(existRows.map((t: any) => t.customer_id));
      const existByCust = new Map<string, any>();
      for (const t of existRows) {
        if (!existByCust.has(t.customer_id)) existByCust.set(t.customer_id, t);
      }

      // 冷却期：同一客户同一规则，最近 cooldownDays 天内已完成过 → 本轮不再生成。
      // 单独一个 Set 装，不并进 existRows —— 那批已完成任务不参与归属同步。
      const cooldownSet = new Set<string>();
      if (cooldownDays > 0) {
        const sinceIso = new Date(Date.now() - cooldownDays * 86400000).toISOString();
        const { data: doneRows, error: doneErr } = await supabase
          .from('sop_tasks')
          .select('customer_id')
          .eq('task_name', ruleTaskName)
          .eq('status', '已完成')
          .gte('completed_at', sinceIso)
          .in('customer_id', cIds);
        if (doneErr) {
          console.warn(`⚠️ ${rule.rule_code} 查冷却期失败，本轮按无冷却处理`, doneErr.code, doneErr.message);
        } else {
          for (const r of doneRows || []) cooldownSet.add(String(r.customer_id));
        }
      }

      const needInsert = matchedCustomers.filter(
        (c: any) => !existSet.has(c.id) && !cooldownSet.has(String(c.id))
      );
      totalSkipped += (matchedCustomers.length - needInsert.length);

      // 归属人邮箱表：既要用于新建任务，也要用于下面的归属同步
      const ownerIds = [...new Set(matchedCustomers.map((x: any) => x.owner_id).filter(Boolean))];
      const { data: staffs } = await supabase
        .from('staff_roles')
        .select('user_id, email')
        .in('user_id', ownerIds);
      const emailMap = new Map((staffs || []).map((s: any) => [String(s.user_id), s.email]));

      // 修正③：客户被认领后（owner 从店长变成销售），把未完成任务转给新归属人，
      // 否则任务永远挂在店长名下，销售看不到。
      // 同时把「公海·」前缀去掉——客户已经有归属了，名字不能再挂着公海。
      // 只需改归属的按人分组批量 update；需要改名字的逐条 update（量很小）。
      const batchByAssignee = new Map<string, any[]>();
      const perTask: Array<{ id: any; assignee: string; name?: string }> = [];
      for (const c of matchedCustomers) {
        const row = existByCust.get(c.id);
        if (!row) continue;
        if (String(row.assignee_user_id || '') === String(c.owner_id || '')) continue;
        const oldName = String(row.customer_name || '');
        if (oldName.startsWith(POOL_PREFIX)) {
          perTask.push({ id: row.id, assignee: String(c.owner_id), name: oldName.slice(POOL_PREFIX.length) });
        } else {
          const arr = batchByAssignee.get(String(c.owner_id)) || [];
          arr.push(row.id);
          batchByAssignee.set(String(c.owner_id), arr);
        }
      }
      for (const [assignee, ids] of batchByAssignee) {
        const { error } = await supabase
          .from('sop_tasks')
          .update({
            assignee_user_id: assignee,
            assignee_email: emailMap.get(assignee) || null
          })
          .in('id', ids);
        if (error) {
          console.error(`↪️ ${rule.rule_code} 任务归属同步失败 (${ids.length} 条):`, error.code, error.message);
        } else {
          console.log(`↪️ ${rule.rule_code} 任务归属同步 ${ids.length} 条 → ${assignee}`);
        }
      }
      for (const t of perTask) {
        const { error } = await supabase
          .from('sop_tasks')
          .update({
            assignee_user_id: t.assignee,
            assignee_email: emailMap.get(t.assignee) || null,
            customer_name: t.name
          })
          .eq('id', t.id);
        if (error) {
          console.error(`↪️ ${rule.rule_code} 任务归属+名称同步失败 (id=${t.id}):`, error.code, error.message);
        } else {
          console.log(`↪️ ${rule.rule_code} 任务转给 ${t.assignee} 并去掉公海前缀：${t.name}`);
        }
      }

      if (needInsert.length === 0) continue;

      // ========== 核心：智能匹配推荐话术 ==========
      let targetCategory = '';
      if (rule.trigger_type === 'lifecycle') {
        const target = rule.target_value || '';
        if (target.includes('潜客') || target.includes('新客')) targetCategory = '到店接待·初访';
        else if (target.includes('成长')) targetCategory = '首购转化·逼单跟进';
        else if (target.includes('成熟')) targetCategory = '售后维护·复购跟进';
        else if (target.includes('衰退') || target.includes('流失') || target.includes('挽留')) targetCategory = '沉睡召回·流失激活';
      } else if (rule.trigger_type === 'anniversary') {
        targetCategory = (rule.target_value || '').includes('birthday') ? '生日祝福' : '纪念日关怀';
      } else if (rule.trigger_type === 'rfm') {
        targetCategory = '售后维护·复购跟进'; // 兜底分类
      } else if (rule.trigger_type === 'days_since_last_order') {
        const days = parseInt(rule.target_value) || 30;
        targetCategory = days >= 90 ? '沉睡召回·流失激活' : '售后维护·复购跟进';
      } else if (rule.trigger_type === 'holiday') {
        targetCategory = '节日关怀';
      } else if (rule.trigger_type === 'rfm_upgrade') {
        targetCategory = 'VIP关怀';
      }

      let targetLifecycle = '';
      if (rule.trigger_type === 'lifecycle') {
        targetLifecycle = rule.target_value;
      }

      // ========== 核心：智能话术（批量取事实 → L1 模板填充 → L2 句式组合 → 轮换） ==========
      const factsMap = await loadFacts(needInsert.map((c: any) => c.id));

      // 积分临期规则优先用 RPC 算出的临期积分数（比 current_points 更贴题）
      if (rule.trigger_type === 'points_expire') {
        for (const c of needInsert) {
          const f = factsMap.get(String(c.id));
          const exp = Math.floor(Number((c as any).total_expiring_points) || 0);
          if (f && exp > 0) f.points = exp;
        }
      }

      const isEventRule = EVENT_TRIGGERS.has(rule.trigger_type);
      needInsert.forEach((c: any, i: number) => {
        const f = factsMap.get(String(c.id)) || { name: c.name, call: '您' };
        if (!f.name) f.name = c.name || '未知客户';
        if (!f.call) f.call = salutationOf(f.name, f.gender || '');

        // 存量导入名单闸门：从未成交 + 建档早于分界线 → 不进每日待办（走单独外呼名单）
        // 生日/纪念日/节日属事件型，照常放行，不能因为他在名单里就漏掉祝福
        const createdD = String(f.created_at || '').slice(0, 10);
        const hasOrder = Number(f.order_count) > 0 || !!f.lastOrderDate;
        if (!isEventRule && !hasOrder && createdD && createdD < noOrderCutoff) {
          totalParked += 1;
          return;
        }

        pending.push({
          custKey: String(c.id),
          assignee: String(c.owner_id || ''),
          score: scoreCandidate(rule, f),
          isEvent: isEventRule,
          ruleCode: String(rule.rule_code || rule.id || ''),
          task: {
            customer_id: c.id,
            customer_name: (poolIds.has(c.id) ? POOL_PREFIX : '') + (c.name || '未知客户'),
            task_name: ruleTaskName,
            assignee_email: emailMap.get(String(c.owner_id)) || null,
            assignee_user_id: c.owner_id || null,   // 前端“我的待办”靠此字段认领
            script_snippet: buildTaskScript(rule, f, i, scriptLib, targetCategory, targetLifecycle),
            status: '待完成',
            task_date: today
          }
        });
      });
      // 注意：这里不再直接 insert，统一在规则循环结束后按配额落库（见 flushPending）
    }

    // ---------- 触达频控：同一客户 N 天内只打扰一次 ----------
    // 事件型（生日/纪念日/节日）不占这个闸门：那几天不能不祝福。
    const gapDays = await loadTouchGapDays();
    let totalGapped = 0;
    let pendingFinal = pending;
    if (gapDays > 0 && pending.length) {
      const gapStart = getCnDate(new Date(Date.now() - gapDays * 86400000));
      const gapCust = [...new Set(pending.filter(p => !p.isEvent).map(p => p.custKey))];
      const touched = new Set<string>();
      for (const part of chunkArr(gapCust, 200)) {
        const idsPart = part.map((x: any) => Number(x)).filter((n: number) => Number.isFinite(n) && n > 0);
        if (!idsPart.length) continue;
        const { data, error } = await supabase
          .from('sop_tasks')
          .select('customer_id')
          .in('customer_id', idsPart)
          .gte('task_date', gapStart);
        if (error) { console.warn('[频控] 查近期任务失败，本轮不拦截:', error.message); continue; }
        (data || []).forEach((r: any) => touched.add(String(r.customer_id)));
      }
      pendingFinal = pending.filter(p => p.isEvent || !touched.has(p.custKey));
      totalGapped = pending.length - pendingFinal.length;
      if (totalGapped > 0) {
        console.log(`⏳ 触达频控：${totalGapped} 条候选因客户 ${gapDays} 天内已被安排过任务而跳过`);
      }
    }

    // 统一落库：同客户去重 + 每顾问每日配额
    const flushed = await flushPending(pendingFinal, dailyCap, alreadyToday);
    totalGenerated = flushed.inserted;
    totalDeduped = flushed.deduped;
    totalCapped = flushed.capped;

    // 修正⑥：正常跑完整圈就复位游标；被超时截断则记下起点，下一轮从那里续
    await writeCursor(cutOff ? nextCursor : 0);

    console.log(`✅ 本轮扫描结束，匹配:${totalMatched} 生成:${totalGenerated} 同客户去重:${totalDeduped} 配额挡下:${totalCapped} 划入外呼名单:${totalParked} 跳过:${totalSkipped} 公海兜底:${totalPool}${cutOff ? '（本轮被时间上限截断）' : ''}`);
    return new Response(JSON.stringify({
      success: true,
      generated: totalGenerated,
      matched: totalMatched,
      deduped_by_customer: totalDeduped,
      capped_by_quota: totalCapped,
      parked_to_calllist: totalParked,
      stale_removed: staleRemoved,
      stale_purged: stalePurged,
      outcome_filled: outcomeFilled,
      touch_gapped: totalGapped,
      touch_gap_days: gapDays,
      stale_days: staleDays,
      stale_keep_days: keepDays,
      daily_cap: dailyCap,
      cooldown_days: cooldownDays,
      no_order_cutoff: noOrderCutoff,
      skipped: totalSkipped,
      pool_assigned: totalPool,
      rule_total: ruleTotal,
      cut_off: cutOff
    }), { status: 200, headers: corsHeaders });

  } catch (err: any) {
    console.error('❌ 引擎崩溃:', err);
    return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
  }
});