// ============================================================
// app_api 补丁：驾驶舱聚合接口 cockpit_bundle
// 作用：把原本 4 个云函数调用（cockpit_summary / rank_board / summary / ticket_board）
//       合并成 1 次 HTTP 请求，冷启动只发生一次，进驾驶舱不再等 5~8 秒
//
// 部署步骤（Supabase Dashboard → Edge Functions → app_api → 编辑）：
//   1. 在 PERMISSIONS 对象里加一行（约第 15~50 行之间，任意位置）：
//        'bi_cockpit_bundle': ['超级管理员', '店长', '销售顾问', '财务'],
//   2. 找到  if (module === 'bi') {  这一行，
//      把本文件从「// ---- 补丁开始 ----」到「// ---- 补丁结束 ----」之间的代码
//      整段粘贴到  if (module === 'bi') {  的下一行。
//   3. Deploy。
//
// 前端已做兼容：接口不存在或调用失败时，会自动退回原来的 4 个单接口，不会白屏。
// ============================================================


// ---- 补丁开始 ----
      // 驾驶舱聚合：一次请求返回「本月业绩 / 导购排行 / 迷你趋势 / 售后工单」四份数据
      if (action === 'cockpit_bundle') {
        const {
          monthStart, monthEnd, lastMonthStart, lastMonthEnd,
          owner_staff_id, todayStart, todayEnd,
          rankStart, rankEnd,
        } = body;

        let staffFilter: string | null = null;
        if (userRole === '销售顾问') staffFilter = userId;
        else if (owner_staff_id) staffFilter = owner_staff_id;

        // 成交统计（本月 / 上月）
        const orderStat = async (s: string, e: string) => {
          let q = supabaseAdmin.from('orders')
            .select('id, total_amount')
            .eq('is_deleted', false).eq('status', '已完成')
            .gte('order_date', s).lte('order_date', e);
          if (staffFilter) q = q.eq('staff_user_id', staffFilter);
          const { data, error } = await q;
          if (error) throw error;
          return {
            count: (data || []).length,
            sum: (data || []).reduce((acc: number, x: any) => acc + Number(x.total_amount || 0), 0),
          };
        };

        // 售后退 / 换
        const afterSaleStat = async (s: string, e: string) => {
          try {
            let q = supabaseAdmin.from('aftersale_orders')
              .select('aftersale_type, refund_amount, add_amount')
              .gte('created_at', s).lte('created_at', e);
            if (staffFilter) q = q.eq('created_by', staffFilter);
            const { data } = await q;
            let return_count = 0, return_amount = 0, exchange_count = 0, exchange_add_amount = 0;
            for (const row of data || []) {
              if (row.aftersale_type === 'return') {
                return_count += 1; return_amount += Number(row.refund_amount || 0);
              } else if (row.aftersale_type === 'exchange') {
                exchange_count += 1; exchange_add_amount += Number(row.add_amount || 0);
              }
            }
            return { return_count, return_amount, exchange_count, exchange_add_amount, aftersale_net: return_amount - exchange_add_amount };
          } catch {
            return { return_count: 0, return_amount: 0, exchange_count: 0, exchange_add_amount: 0, aftersale_net: 0 };
          }
        };

        // 今日新增成交客户数
        const todayNewCustP = (async () => {
          const s = todayStart ? String(todayStart) : (localDateStr(new Date()) as string);
          let e = todayEnd ? String(todayEnd) : '';
          if (!e) {
            const d2 = new Date(s + 'T00:00:00');
            d2.setDate(d2.getDate() + 1);
            e = localDateStr(d2) as string;
          }
          let q = supabaseAdmin.from('orders').select('customer_id')
            .eq('is_deleted', false).eq('status', '已完成')
            .gte('order_date', s).lt('order_date', e);
          if (staffFilter) q = q.eq('staff_user_id', staffFilter);
          const { data } = await q;
          return new Set((data || []).map((o: any) => o.customer_id).filter(Boolean)).size;
        })();

        // 计价（足金）/ 计件 拆分
        const splitP = (async () => {
          let q = supabaseAdmin.from('orders')
            .select('id, order_items(category, item_amount)')
            .eq('is_deleted', false).eq('status', '已完成')
            .gte('order_date', monthStart).lte('order_date', monthEnd);
          if (staffFilter) q = q.eq('staff_user_id', staffFilter);
          const { data } = await q;
          let weight_amount = 0, piece_amount = 0;
          for (const ord of data || []) {
            for (const item of (ord.order_items || [])) {
              const amt = Number(item.item_amount || 0);
              if (item.category === '足金') weight_amount += amt;
              else piece_amount += amt;
            }
          }
          return { weight_amount, piece_amount };
        })();

        // 客户列表（前端算 RFM / 预警用）
        const custP = (async () => {
          let q = supabaseAdmin.from('customers')
            .select('id,name,owner_id,last_visit_staff_id,lifecycle,last_visit,birthday,anniversary,source,referrer_customer_id,total_spend')
            .eq('is_deleted', false);
          if (staffFilter) q = q.eq('owner_id', staffFilter);
          const { data, error } = await q;
          if (error) throw error;
          return data || [];
        })();

        // 导购人效排行
        const rankP = (async () => {
          let q = supabaseAdmin.from('orders')
            .select('id, staff_user_id, created_by, total_amount')
            .eq('is_deleted', false).eq('status', '已完成');
          if (rankStart) q = q.gte('order_date', rankStart);
          if (rankEnd) q = q.lte('order_date', rankEnd);
          if (staffFilter) q = q.eq('staff_user_id', staffFilter);
          const { data, error } = await q;
          if (error) return [];
          const agg = new Map<string, { sum: number; count: number }>();
          for (const o of data || []) {
            // 历史单可能没写 staff_user_id，退回建单人，避免整批被跳过
            const sid = o.staff_user_id || o.created_by;
            if (!sid) continue;
            const cur = agg.get(sid) || { sum: 0, count: 0 };
            cur.sum += Number(o.total_amount || 0);
            cur.count += 1;
            agg.set(sid, cur);
          }
          const ids = Array.from(agg.keys());
          const nameMap = new Map<string, string>();
          if (ids.length) {
            const { data: staffList } = await supabaseAdmin
              .from('staff_roles').select('user_id, full_name').in('user_id', ids);
            (staffList || []).forEach((s: any) => nameMap.set(s.user_id, s.full_name));
          }
          const list = ids.map(u => {
            const a = agg.get(u)!;
            return { name: nameMap.get(u) || '未知导购', sum: a.sum, count: a.count, target: null };
          });
          list.sort((a, b) => b.sum - a.sum);
          return list;
        })();

        // 迷你趋势（逐日，按业务日期）
        const miniP = (async () => {
          const out: Array<{ stat_date: string; total_amount: number }> = [];
          const s = String(monthStart), e = String(monthEnd);
          const cur = new Date(s + 'T00:00:00');
          const end = new Date(e + 'T00:00:00');
          while (cur <= end) {
            const ds = localDateStr(cur);
            if (ds) out.push({ stat_date: ds, total_amount: 0 });
            cur.setDate(cur.getDate() + 1);
            if (out.length > 400) break;
          }
          if (!out.length) return out;
          const sd = out[0].stat_date, ed = out[out.length - 1].stat_date;
          let q = supabaseAdmin.from('orders').select('order_date, total_amount')
            .eq('is_deleted', false).eq('status', '已完成')
            .gte('order_date', sd).lte('order_date', ed);
          if (staffFilter) q = q.eq('staff_user_id', staffFilter);
          const { data } = await q;
          const mp = new Map<string, number>();
          (data || []).forEach((r: any) => mp.set(r.order_date, (mp.get(r.order_date) || 0) + Number(r.total_amount || 0)));
          out.forEach(it => { it.total_amount = mp.get(it.stat_date) || 0; });
          return out;
        })();

        // 售后工单看板汇总
        const ticketP = (async () => {
          try {
            const { data } = await supabaseAdmin.from('after_sales_tickets')
              .select('id, status, repair_fee, finished_at')
              .in('status', ['pending', 'processing', 'ready']);
            const rows = data || [];
            const ready = rows.filter((t: any) => t.status === 'ready');
            const nowMs = Date.now();
            const overdue = ready.filter((t: any) =>
              t.finished_at && Math.floor((nowMs - new Date(t.finished_at).getTime()) / 86400000) >= 7);
            return {
              total_open: rows.length,
              ready_count: ready.length,
              overdue_count: overdue.length,
              overdue_fee: overdue.reduce((a: number, t: any) => a + Number(t.repair_fee || 0), 0),
            };
          } catch {
            return null;
          }
        })();

        const [curStat, lastStat, asStat, todayNewCust, split, customers, rank, mini14, ticket] = await Promise.all([
          orderStat(monthStart, monthEnd),
          orderStat(lastMonthStart, lastMonthEnd),
          afterSaleStat(monthStart, monthEnd),
          todayNewCustP, splitP, custP, rankP, miniP, ticketP,
        ]);

        return json(200, {
          success: true,
          result: {
            summary: {
              todayNewCust,
              curOrderCount: curStat.count,
              curOrderAmount: curStat.sum,
              lastOrderCount: lastStat.count,
              lastOrderAmount: lastStat.sum,
              customers,
              weight_amount: split.weight_amount,
              piece_amount: split.piece_amount,
              staff_target: {
                monthly_target: staffData.monthly_target,
                staff_target_weight: staffData.staff_target_weight,
                staff_target_piece: staffData.staff_target_piece,
              },
              ...asStat,
            },
            rank,
            mini14,
            ticketBoard: ticket,
          },
        });
      }
// ---- 补丁结束 ----


// ============================================================
// 附：PERMISSIONS 里要加的一行（单独加在对象里，不要放进上面的代码块）
// ============================================================
//   'bi_cockpit_bundle': ['超级管理员', '店长', '销售顾问', '财务'],