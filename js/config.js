// ==========================================
// config.js - 全局业务规则常量
//
// 这里只放真正被代码读取的配置。业务口径写死在各自逻辑里，
// 不要在这里放假定义，否则会让人以为改配置就能生效。
//
// 引用处：
//   ACTIVE_DAYS / FOLLOW_DAYS / LOST_DAYS → app-bi.js（活跃度五档）、
//                                           app-customer.js（列表超期标红）
//   PAGE_SIZE  → app-customer.js、app-order-list.js（列表默认每页条数）
//
// 活跃度判定基准 = 最后成交、最后到店、最后跟进三者取最晚。
// 其中「最后到店」只认 last_visit_staff_id 非空的记录：
// 存量客户的 last_visit 是旧系统迁移值，不代表本店真实到店。
// ==========================================
// 静态资源版本号：tools\build-min.ps1 每次压缩时自动改成当前时间。
// index.html 的 ?v= 与这里必须一致，否则懒加载的脚本会拿到旧缓存。
// （Service Worker 用完整 URL 做缓存 key，版本号就是它的隔离手段。）
const ASSET_VER = '202612191422';

window.CONFIG = {
  RULES: {
    ACTIVE_DAYS: 90,      // 活跃：最后互动 ≤90 天
    FOLLOW_DAYS: 180,     // 待跟进：91–180 天
    LOST_DAYS: 365,       // 流失：>365 天；181–365 天为沉睡
    PAGE_SIZE: 10         // 列表默认每页条数
  }
};