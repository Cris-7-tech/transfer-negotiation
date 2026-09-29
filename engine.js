// ============================================================
// 转会谈判游戏 —— 引擎层
// 核心：信息不对称 + 多轮还价 + 筹码压价 + 卖家心理底价
// ============================================================

import { PLAYERS, TEAMS, LEAGUES } from './data.js';

// ---------- 原始值快照 ----------
// 底价会被两种机制改写：① 随机事件（±3%~6%）② 关系史加成（最高 ×1.175）。
// 如果不留底稿，这些改写会跨局累积 —— 第二局开始所有人的底价都停在上一局结束时的值。
// 所以在模块加载时（数据还干净）快照一次，每次开局还原。
// 2026-09-21 扩了两个字段：续约会改写 `wage` 与 `contractLeft`（涨薪 20%、合同 +2 年），
// 不还原的话第二局一开局你的球员就是上一局续约后的状态 —— 跟底价漂移是同一个病。
const PRISTINE = new Map(PLAYERS.map(p => [p.id, {
  floorPrice: p.floorPrice,
  injuryDiscount: p.injury && p.injury.discount,
  wage: p.wage,
  contractLeft: p.contractLeft,
}]));

// ---------- 全局状态 ----------
// ⚠️ 时间单位从"周"改成了"天"（2026-09-18 用户拍板：让时间成为真约束）。
// 旧版 6 周只是个摆设 —— 全库没有任何一处读 S.week 去拦人，磨价 therefore 零时间成本，
// 这是「磨价 + 收网」缺陷能成立的一半原因（另一半是 0.94 的收网通道，见 makeOffer）。
// 新版：窗口 42 天，**每次报价 +2 天**、医疗评估 +3 天、每跨一周（7 天）做一次"球员被交易"结算。
// 这样磨价第一次有了真实的机会成本：你在一个人身上多磨 2 轮，就是别处少了 2 天。
export const WINDOW = {
  maxDay: 42,            // 6 周 = 42 天，8 月 31 日关窗这句文案从这轮起是真的
  daysPerOffer: 2,       // 每次报价消耗的天数（磨价的机会成本就在这个数上）。2026-09-18 用户拍板 +1 -> +2：10% 流失下磨价流太接近无代价，抬高每轮报价的时间成本
  daysPerMedical: 3,     // 医疗评估耗时（旧版是 +1 整周，改成天数后按比例缩）
  leaveRatePerWeek: 0.10, // 每跨一周，市场上每名球员被别队买走的概率（谈判中的目标受保护）。2026-09-18 用户拍板 12% -> 10%：12% 纯推进丢 55% 太猛
};

export const S = {
  team: null,
  budget: 0,
  budgetUsed: 0,
  wageRoom: 0,
  scoutPoints: 0,
  scoutMax: 12,
  day: 1,                  // 夏窗第几天（1 起），maxDay 关窗
  maxDay: 42,
  week: 1,                 // 由 day 推导（ceil(day/7)），保留给旧显示/测试用
  maxWeek: 6,
  tradedAway: 0,           // 已被其他队买走的人数（结算与侧栏显示用）
  shortlist: [],           // 目标球员 id
  signed: [],              // {id, fee, wages, risk, round}
  sold: [],                // 你卖掉的人（2026-09-21）：{id, name, fee, ask, premium, wage, how, forced}
  loanedIn: [],            // 你租进来的人（2026-09-23）：{id, name, club, pct, spell, buyout, wageCost, day, how}
  loanedOut: [],           // 你租出去的人（同上）：同构，wageCost 是**对方替你承担**的那部分
  pendingOffers: [],       // 待处理的上门报价（出售/出租侧）：见 runSellOffers
  sellLockouts: [],        // 拒绝过报价的俱乐部（该队 N 天内不再为同一名球员报价）
  sellOfferSeq: 0,         // 报价单自增 id
  log: [],
  phase: 'select',         // select | scout | negotiate | terms | result
  activePlayer: null,
  deal: null,
  terms: null,             // 个人条款谈判状态（2026-09-22）：转会费谈成后进入，见 beginTerms
  events: [],
  offersThisWindow: 0,
  walkAways: 0,
};

export const CTX = {
  onLog: null,
  onRender: null,
  onEvent: null,
};

export function log(text, kind = 'info') {
  S.log.unshift({ text, kind, t: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) });
  CTX.onLog && CTX.onLog();
}

// ---------- 考察系统 ----------
// 每项都带一个 `est` 字段，说明它**对估值精度**的作用。
// 加这个字段的原因：五项考察里其实只有医疗评估能真正收窄估值区间，
// 另外四项各自的回报在别处（解锁筹码 / 拿谈判资格）。但界面上不说清的话，
// 玩家会花点数换来一堆"估值纹丝不动"的报告，误以为考察是骗人的。
export const SCOUT_ACTIONS = {
  data: {
    key: 'data', name: '数据检索', cost: 1, icon: '📊',
    desc: '调取过去两个赛季的官方数据、出场分布与效率指标。',
    est: '不改变区间宽度，但把估值锚上修 6%（没核实过数据时估值系统性偏低）',
    reveals: ['perf'],
  },
  live: {
    key: 'live', name: '现场考察', cost: 2, icon: '🔭',
    desc: '派球探连续观看 3 场完整比赛，评估真实状态与战术适配。',
    est: '不改变估值区间 —— 换来的是状态评估与三个压价筹码',    reveals: ['verdict'],
  },
  medical: {
    key: 'medical', name: '医疗评估', cost: 3, icon: '🩺',
    desc: '获取完整伤病档案与复发风险报告 —— 谈判桌上最强的压价筹码。',
    est: '唯一能收窄估值区间的：±24% → ±10%，并计入伤病折价',
    reveals: ['injury'],
  },
  interview: {
    key: 'interview', name: '背景访谈', cost: 2, icon: '🎙️',
    desc: '接触球员团队与经纪圈，摸清转会意愿、合同年限与更衣室风评。',
    est: '不改变估值区间 —— 换来的是解锁合同年 / 球员逼宫两个筹码',
    reveals: ['motivation'],
  },
  history: {
    key: 'history', name: '关系史调查', cost: 2, icon: '📰',
    desc: '翻查球员与原俱乐部的恩怨档案，以及买卖两家俱乐部的历史关系 —— 决定这笔交易能不能谈、卖家会不会翻脸。',
    est: '不改变估值区间 —— 它决定的是"这笔交易还能不能谈"',
    reveals: ['history'],
  },
};

// 估价引擎：根据已揭示的信息，给出"合理身价"与"建议出价区间"
// 这正是考察的价值 —— 信息越全，估值越准
export function valuation(p) {
  const r = p._revealed || {};
  const known = Object.keys(r).length;
  if (known === 0) return null;

  const pub = p.public;
  const nineties = Math.max(0.5, pub.minutes / 90);
  const involvement90 = (pub.goals + pub.assists) / nineties;

  // 位置基准：后卫的进球参与天然极低，不能套用前锋的效率模型
  const isDefender = ['中卫', '左后卫', '右后卫'].includes(p.pos);
  // 门将没有进球助攻，效率模型在这里没有定义 —— 能力评估整件事交给德转身价，
  // 引擎把 effAdj 固定为 0，不再重复定价（年龄修正 ageAdj 照常保留）。
  const isGK = p.pos === '门将';
  const baseline = isDefender ? 0.08 : 0.50;
  const sens = isDefender ? 0.6 : 0.35;      // 后卫对进球数据不敏感
  const cap = isDefender ? 0.10 : 0.14;

  // 效率修正：以 2025-26 赛季的每 90 分钟产出为基准
  const effAdj = isGK ? 0 : Math.max(-0.12, Math.min(cap, (involvement90 - baseline) * sens));
  // 年龄修正
  const ageAdj = p.age <= 23 ? 0.08 : p.age <= 25 ? 0.04 : p.age <= 27 ? 0.0 : -0.06;

  // 估值锚定在【公开要价】上，绝不能用藏着 floorPrice ——
  // 旧版写的是 fair = floorPrice × (1 + 修正)，等于把底价印在卡面上：
  // 做了医疗评估后误差带只有 ±6%，玩家照着这个数报就能稳拿 S 档，谈判失去意义。
  // 现实里球探估的是"这球员值多少钱"，不是"卖家肯收多少钱" ——
  // 后者取决于卖家的处境（急不急套现、有没有别的买家），是真正的私有信息。
  //
  // 诚实说明现在的泄漏程度（.workbuddy/probe-anchor.mjs + valuation-leak-impact.mjs 实测）：
  //   MARKET_ANCHOR = 0.78 折出来的估值中心，落在"底价/要价"的中位（0.758）附近，
  //   所以中位球员的估值中心离底价只有约 7%（以底价为分母），28/65 人甚至相差 ≤5% 要价。
  //   **也就是说"中心值"仍然是个不错的参考 —— 但泄漏在【结果层面】已经堵住了：**
  //   评级看的是"成交价落在【底价, 要价】之间的位置"，不是"你猜得准不准"。
  //   只要还差着一截，你就得真金白银地把卖家的口风磨下来，而每轮都是稀缺资源。
  //   实测（首轮报价 + 之后照推荐报价跟进，无筹码，65 人）：
  //     报估值中心      → 成交 100%，实付 86.4% 要价，评级 S0  A18 B43 C4
  //     报估值下限      → 成交  88%，实付 84.5% 要价，评级 S0  A18 B38 C1
  //     只信估值、死守下限 → 成交  26%，实付 76.5% 要价，评级 S7 A9 B1
  //     不看估值、照推荐报价走 → 成交 100%，实付 86.0% 要价，评级 S0 A19 B44 C2
  //     全知报恰好底价   → 成交  69%，实付 78.4% 要价，评级 S41 A3 B1
  //   结论：**照着公开估值报价拿不到 S**。S 档只能靠真底价（或等价信息）换，
  //   而那条路要磨 4.5 轮、且有 31% 直接谈崩。
  //   真正被挡住的是"区间宽度"与"横向散布"：误差带 ±24%（旧版 ±6%）、
  //   22/66 人的底价落在区间之外、"底价 ÷ 估值下限"在球员之间散布 1.71 倍。
  let fair = p.askPrice * MARKET_ANCHOR * (1 + effAdj + ageAdj);

  // 伤病折价：只有做了医疗评估才计入（否则是估值盲区）
  if (r.medical) fair *= (1 - p.injury.discount * 0.55);

  // 未做医疗评估 → 区间放宽；数据核实后才能算出效率模型
  const uncertainty = r.medical ? 0.10 : 0.24;
  const sampleIdx = r.data ? 1.0 : 0.94;
  fair *= sampleIdx;

  // 公允价下限：2026-09-21 起要价=德转身价 1:1，池内出现身价 <€4m 的小球员，下限从 4 降到 1，
  // 否则他们的公允价被硬顶到高于要价（validation: 公允/要价 >100%）。
  fair = Math.max(1, fair);

  const low = +(fair * (1 - uncertainty)).toFixed(1);
  const high = +(fair * (1 + uncertainty)).toFixed(1);

  let note = '';
  if (!r.medical) {
    note = '未做医疗评估 —— 估值可能偏差，隐藏伤病风险未被计入。';
  } else if (r.live && r.data) {
    if (isGK) {
      note = `门将估值锚定德国转会市场身价：${pub.apps} 场 ${pub.minutes} 分钟，${p.gk.cleanSheets} 次零封、失球 ${p.gk.ga}，扑救成功率 ${(p.gk.savePct * 100).toFixed(0)}%。`;
    } else if (isDefender) {
      note = `后卫估值以出场稳定性与防守数据为主：${pub.apps} 场 ${pub.minutes} 分钟，平均评分 ${pub.rating}。`;
    } else {
      const effTxt = effAdj === 0 ? '持平' : `${effAdj > 0 ? '+' : ''}${(effAdj * 100).toFixed(0)}%`;
      note = `基于 2025-26 实际产出：每 90 分钟 ${involvement90.toFixed(2)} 次进球参与，效率修正 ${effTxt}。`;
    }
  }

  return {
    known,
    fair: +fair.toFixed(1),
    low, high,
    confident: r.medical && r.data && r.live,
    note,
  };
}

export function startGame(teamId) {
  const t = TEAMS.find(x => x.id === teamId);
  S.team = t;
  S.budget = t.budget;
  S.budgetUsed = 0;
  S.wageRoom = t.wageRoom;
  S.scoutPoints = S.scoutMax;
  S.day = 1;
  S.maxDay = WINDOW.maxDay;
  S.week = 1;
  S.tradedAway = 0;
  S.shortlist = [];
  S.signed = [];
  S.sold = [];
  S.loanedIn = [];
  S.loanedOut = [];
  S.pendingOffers = [];
  S.sellLockouts = [];
  S.sellOfferSeq = 0;
  S.log = [];
  S.events = [];
  S.phase = 'scout';
  S.activePlayer = null;
  S.deal = null;
  S.terms = null;
  S.offersThisWindow = 0;
  S.walkAways = 0;

  // 初始化球员运行时状态
  PLAYERS.forEach(p => {
    p._revealed = {};
    p._negotiation = null;
    p._signed = false;
    p._walked = false;
    p._relationApplied = false;
    p._abandonCount = 0;
    p._traded = false;
    // 出售/合同相关（2026-09-21）
    p._listed = false;        // 是否挂上了转会名单
    p._sold = false;          // 本局已卖出
    p._clauseMult = 1;        // 续约把违约金抬高后的倍数（不落盘，每局从 1 起）
    // 租借（2026-09-23）—— 两个方向各一个标记，语义完全不同，别合并：
    //   _loaned = 是你**租进来**的（人还是人家的，不在 squad() 里，租约到期走人）
    //   _rented = 是你**租出去**的（人还是你的，但不在 squad() 里 —— 租走了就卖不掉、也谈不了续约）
    p._loaned = false;
    p._rented = false;
    p._rentListed = false;    // 挂上出租牌（与出售挂牌 _listed 两回事：一个换租、一个换钱）
    // 谈定的违约金绝对值（2026-09-22 个人条款）。它跨越"本局"—— 必须显式清掉，
    // 否则第二局这个人一上来就顶着上一局谈定的条款（与底价漂移是同一个病）。
    delete p._negotiatedClause;
    // 还原被随机事件/关系史/续约改写过的数值 —— 否则会跨局累积漂移
    const base = PRISTINE.get(p.id);
    if (base) {
      p.floorPrice = base.floorPrice;
      if (p.injury && base.injuryDiscount !== undefined) p.injury.discount = base.injuryDiscount;
      if (base.wage !== undefined) p.wage = base.wage;
      if (base.contractLeft !== undefined) p.contractLeft = base.contractLeft;
    }
    // 评级基准：关系史会抬高 floorPrice，但那是"外部难度"，不该算进玩家的谈判表现
    p._baseFloor = p.floorPrice;
    // 你所在球队的现役球员不在市场上（总不可能自己跟自己谈）
    p._available = p.club !== t.name;
  });

  const ownCount = PLAYERS.filter(p => !p._available).length;
  if (ownCount) {
    log(`注：${ownCount} 名球员是 ${t.name} 的现役队员，不在本窗的目标名单内 —— 他们是你的阵容，` +
        `可以挂牌出售或续约（顶栏「我的阵容」）。`, 'hint');
  }

  log(`你正式接任 ${t.name} 体育总监。主席给了你 £${t.budget}m 的转会预算和 £${t.wageRoom}k/周的薪资空间。`, 'good');
  log(`财务规则：本窗需遵守 ${t.scr} 的 SCR 摊销上限。转会费会按合同年限分摊到每年账目。`, 'hint');
  log(`董事会的要求：${t.brief}`, 'info');
  log(`你有 ${S.scoutMax} 点球探资源、${S.maxDay} 天窗口（8 月 31 日关窗）。` +
      `每谈一轮报价要花 ${WINDOW.daysPerOffer} 天，市场上的人也会被别的队抢走 —— 看准了就动手，磨太多代价是真金白银的时间。`, 'hint');
}

// 执行考察
export function scout(playerId, actionKey) {
  const p = PLAYERS.find(x => x.id === playerId);
  const a = SCOUT_ACTIONS[actionKey];
  if (!p || !a) return { ok: false, msg: '无效操作' };
  if (S.scoutPoints < a.cost) return { ok: false, msg: `球探点数不足（需要 ${a.cost} 点，剩余 ${S.scoutPoints} 点）` };
  if (p._revealed[actionKey]) return { ok: false, msg: '这项考察已经做过了' };

  S.scoutPoints -= a.cost;
  p._revealed[actionKey] = true;
  // 医疗评估耗时改按天计（旧版是 +1 整周）。考察本身不花天数的只有前三项 ——
  // 这是有意的：桌面工作（查数据/打电话）不该和"真刀真枪的谈判轮次"抢同一个预算。
  if (actionKey === 'medical') consumeDays(WINDOW.daysPerMedical);

  let msg = '';
  if (actionKey === 'data') msg = `${p.cn}：官方数据已归档。表面看是个漂亮的赛季 —— ${p.public.goals} 球 ${p.public.assists} 助。`;
  if (actionKey === 'live') msg = `${p.cn}：球探组回报了完整报告 —— ${p.deep.verdict}`;
  if (actionKey === 'medical') msg = `${p.cn}：医疗组给出了体检档案 —— ${p.injury.record}`;
  if (actionKey === 'interview') msg = `${p.cn}：经纪人话说得很直白 —— ${p.motivation.note}`;
  if (actionKey === 'history') {
    const h = p.history || {};
    msg = `${p.cn}：关系史档案已归档 —— ${h.summary || '暂未发现异常。'}`;
  }

  log(msg, 'scout');
  randomEvent();
  return { ok: true, msg };
}

// ---------- 随机事件（夏窗的意外）----------
function randomEvent() {
  if (S.phase !== 'scout') return;
  if (Math.random() > 0.16) return;
  const pool = [
    { t: '对手俱乐部出手', d: '有竞争对手对窗内的目标提高了报价，卖家的心理价位随之上涨。', f: () => { PLAYERS.forEach(p => { if (!p._signed && !p._walked) p.floorPrice = +(p.floorPrice * 1.03).toFixed(1); }); } },
    { t: '媒体施压', d: '本地媒体开始造势，球迷要求俱乐部尽快完成引援。董事会耐心略降。', f: () => { S.wageRoom = Math.max(0, S.wageRoom - 10); } },
    { t: '卖家财务好转', d: '一位卖家刚卖出球员获得现金流，不再急于套现。', f: () => { const c = PLAYERS.filter(p => !p._signed && !p._walked); if (c.length) { const p = c[Math.floor(Math.random() * c.length)]; p.floorPrice = +(p.floorPrice * 1.06).toFixed(1); } } },
    { t: '球员主动示好', d: '有球员通过经纪渠道向你表达了加盟意愿，谈判立场的松动对你有利。', f: () => { PLAYERS.forEach(p => { if (!p._signed && !p._walked && p.motivation.wantsMove) p.floorPrice = +(p.floorPrice * 0.94).toFixed(1); }); } },
    { t: '伤病复查', d: '某目标球员的旧伤在季前训练中复发，风险上调，压价空间变大。', f: () => { const c = PLAYERS.filter(p => !p._signed && !p._walked && p.injury.level !== 'low'); if (c.length) { const p = c[Math.floor(Math.random() * c.length)]; p.injury.discount = Math.min(0.35, p.injury.discount + 0.03); p.floorPrice = +(p.floorPrice * 0.95).toFixed(1); } } },
    { t: '经纪人主动接触', d: '有经纪人主动把你的俱乐部推荐给了球员团队，对方俱乐部感到压力。', f: () => { const c = PLAYERS.filter(p => !p._signed && !p._walked); if (c.length) { const p = c[Math.floor(Math.random() * c.length)]; p.floorPrice = +(p.floorPrice * 0.95).toFixed(1); } } },
  ];

  // ---- 关系史驱动的剧情事件 ----
  // 只有当市场上真存在这类球员时才可能触发，所以小池子里不会凭空出现
  const strained = PLAYERS.filter(p => !p._signed && !p._walked && relationRisk(p) >= 2 && !p._revealed.history);
  const hostile = PLAYERS.filter(p => !p._signed && !p._walked && relationRisk(p) >= 4 && !p._revealed.history);

  if (hostile.length && Math.random() < 0.45) {
    const p = hostile[Math.floor(Math.random() * hostile.length)];
    pool.push({
      t: `${p.cn} 与俱乐部彻底闹翻`,
      d: `${p.club} 内部已经放弃他了。据 ${p.club} 当地媒体消息，球员连续缺席合练，更衣室气氛降到冰点 —— 但也意味着只要有人接盘，卖家的姿态可能比想象中软。`,
      f: () => { p.floorPrice = +(p.floorPrice * 0.93).toFixed(1); },
    });
  }
  if (strained.length && Math.random() < 0.4) {
    const p = strained[Math.floor(Math.random() * strained.length)];
    const reasons = [];
    if (p.history.strike) reasons.push('要求交易前先谈妥个人条款');
    if (p.history.clubRefusesSale) reasons.push('公开重申不会卖给竞争对手');
    if (p.history.contractDispute) reasons.push('把续约谈判冻结');
    if (p.history.fanBacklash) reasons.push('在一次活动中被自家球迷当面质问');
    pool.push({
      t: `${p.club} 态度生变`,
      d: `围绕 ${p.cn} 的传闻在发酵 —— ${p.club} ${reasons[0] || '提高了报价门槛'}。这类关系紧张的球员，行情最容易被舆论推着走。`,
      f: () => { p.floorPrice = +(p.floorPrice * (Math.random() < 0.5 ? 0.96 : 1.05)).toFixed(1); },
    });
  }

  const ev = pool[Math.floor(Math.random() * pool.length)];
  ev.f();
  S.events.push({ title: ev.t, desc: ev.d });
  log(`【突发】${ev.t} —— ${ev.d}`, 'event');
  CTX.onEvent && CTX.onEvent(ev);
}

// ---------- 关系史（第五维度）----------
// 两个层面：① 球员与原俱乐部的恩怨 ② 买卖两家俱乐部的历史关系
// 用 0-4 分的"风险指数"量化，直接决定成交难度、可用筹码与签约后风险
//
// 参考真实案例：阿尔瓦雷斯 2026 夏窗转会闹剧
//   —— 公开示好巴萨、连续三天罢训、被马竞球迷全场嘘、
//      拒阿森纳 1.35 亿欧报价、马竞坚决不卖死敌、最终留队

// 把一段关系史折算成"卖家警惕值"（0 = 毫无芥蒂，4 = 已彻底破裂）
export function relationRisk(p) {
  const h = p.history;
  if (!h) return 0;
  let risk = 0;
  if (h.playerWantsOut) risk += 1;       // 球员已公开示好下家
  if (h.strike) risk += 1;               // 罢训/拒训前科
  if (h.fanBacklash) risk += 1;          // 球迷关系已破裂
  if (h.clubRefusesSale) risk += 1;      // 俱乐部公开放话不卖给特定对手
  if (h.contractDispute) risk += 1;      // 拒绝续约/与高层破裂
  if (h.rivalry) risk += 1;              // 买卖双方是死敌
  return Math.min(risk, 5);
}

// 关系史档位：决定卖家初始态度与谈判能不能开
export function relationTier(p) {
  const r = relationRisk(p);
  if (r >= 4) return {
    key: 'hostile', label: '关系已破裂', color: 'bad',
    open: '卖家大概率直接拒绝会谈。即便开口，也会把姿态摆到最强硬。',
  };
  if (r === 3) return {
    key: 'strained', label: '紧张', color: 'warn',
    open: '卖家心存芥蒂，谈判会异常艰难，筹码也更容易激怒对方。',
  };
  if (r <= 1) return {
    key: 'clean', label: '无芥蒂', color: 'good',
    open: '双方关系干净，交易可以正常推进。',
  };
  return {
    key: 'normal', label: '略有摩擦', color: 'info',
    open: '有些小摩擦但不影响大局，正常谈判即可。',
  };
}

// 关系史对底价的影响：卖家越警惕，越不肯松动
// 返回一个乘数（>1 表示底价被抬高）
export function relationFloorFactor(p) {
  const r = relationRisk(p);
  return 1 + r * 0.035;   // 最高 +14%
}

// ---------- 谈判系统 ----------
// 玩家可用筹码（必须先考察解锁）
export function availableChips(p) {
  const chips = [];
  if (p._revealed.medical && p.injury.discount > 0) {
    chips.push({
      key: 'injury', name: '出示伤病报告', power: p.injury.discount,
      risk: p.injury.level === 'catastrophic' ? 0.35 : p.injury.level === 'severe' ? 0.25 : 0.08,
      desc: `用体检报告证明风险，要求折价 ${(p.injury.discount * 100).toFixed(0)}%。对方有一定概率强硬否认。`,
    });
  }
  if (p._revealed.interview && p.contractLeft <= 1) {
    chips.push({
      key: 'contract', name: '施压合同年', power: 0.15, risk: 0.12,
      desc: `强调合同仅剩 1 年，明夏人财两空。折价约 15%。`,
    });
  }
  if (p._revealed.interview && p.motivation.wantsMove) {
    chips.push({
      key: 'player', name: '球员逼宫', power: 0.19, risk: 0.20,
      desc: `让球员本人公开表达离队意愿，折价约 19%。但可能激怒俱乐部高层。`,
    });
  }
  chips.push({
    key: 'cash', name: '现金一次付清', power: 0.06, risk: 0.02,
    desc: '不分期，一次性付清，卖家愿意让利 6%。',
  });
  chips.push({
    key: 'addon', name: '附加大额浮动条款', power: 0.09, risk: 0.0,
    desc: '固定费用降低约 9%，但总价不变 —— 只看固定费的账面游戏。',
  });

  // ---- 关系史解锁的专属筹码 ----
  // 这些筹码威力更大，但翻脸风险也高：因为你在揭对方的伤疤
  const h = p.history;
  if (p._revealed.history && h) {
    if (h.fanBacklash) {
      chips.push({
        key: 'fans', name: '球迷已不容他', power: 0.16, risk: 0.26,
        desc: '指出球员与自家球迷关系已破裂，留着只会持续贬值。折价约 16%，但可能被斥为"趁火打劫"。',
      });
    }
    if (h.strike) {
      chips.push({
        key: 'strike', name: '拿罢训前科说事', power: 0.14, risk: 0.30,
        desc: '点出他有罢训逼宫的历史，暗示留队风险。折价约 14%，风险较高 —— 等于当面质疑对方管理能力。',
      });
    }
    if (h.clubRefusesSale) {
      chips.push({
        key: 'refuse', name: '逼他履行"绝不卖"的公开承诺', power: 0.13, risk: 0.22,
        desc: '俱乐部曾公开表态不卖，如今又在和你谈 —— 要求为此让价。折价约 13%。',
      });
    }
    if (h.rivalry) {
      chips.push({
        key: 'rival', name: '强调死敌关系', power: 0.11, risk: 0.34,
        desc: '提醒对方你们是死敌，卖给你在球迷层面代价极大。折价约 11%，但极易激怒对方。',
      });
    }
  }
  return chips;
}

// ---------- 筹码折扣的上限 ----------
// 筹码的折扣是逐个相乘的，等于复利：叠到第 5 个以上，总折扣能突破 50% ——
// 报到卖家底价再叠满筹码，就能用半价把人带走，预算和 SCR 摊销的约束会形同虚设。
// 实测（.workbuddy/chip-balance.mjs）：
//   无上限 → 全池平均实付/要价 50.1%，34/68 人能压到半价以下，最低 24.9%
//   30% 上限 → 平均 54.0%，只有 10/68 人能压过半价，最低 40.0%
// 30% 还顺带让"叠 3~4 个筹码"成为最优解，正好落在 overChip（≥3 个有 45% 概率激怒对方）
// 这条惩罚线的位置上 —— 打满筹码不再是无脑最优，玩家得挑性价比最高的几个。
//
// ⚠️ 2026-09-22 起它不是**恒定**上限，而是**默认**上限：单个筹码威力超过它时，
//    上限以筹码为准（见 chipPlan 里的 cap 推导）。这条只影响全池 2 个人（灾难性伤病），
//    上面那组实测读数（30% → 平均实付 54.0%）因此不再逐字成立 —— 但它仍描述
//    "大多数人的上限是多少"，扩池前有效。
export const CHIP_DISCOUNT_CAP = 0.30;

// 同一个球员最多允许你走开几次，超过就永久关门。
// 见 beginNegotiation 里的说明：抬价有上限，挡不住无限重开，必须有个终止条件。
export const MAX_ABANDONS = 4;

// ---------- 谈判手感参数 ----------
// 卖家每轮愿意让掉"你的报价与他当前口风之间差距"的比例。
// 旧值是 0.85 —— 也就是你只要报到底价，他一轮就让掉 85% 的差距，
// 下一轮必定成交。实测（.workbuddy/strategy-sim.mjs）：连报底价 = 100% 成交、
// 平均 2.00 轮、实付仅 75.6% 要价、零随机风险拿到 S 档 —— 谈判退化成一个可解的谜题，
// 玩家刚拿到的价格评级也就失去区分度。
// 压到 0.30 之后，"连报底价"在 5 轮内谈不下来，玩家必须自己让步才可能成交，
// 于是评级重新变成"你敢压多狠"的度量。
export const TUNING = {
  concede: 0.30,
  // 报价低于其底价时的让步比例。设 0 = 一分不让（否则反复低报既能探到底价、又能推进谈判）
  concedeBelowFloor: 0,
  // 筹码折扣每 1 点，对方【额外】掉多少耐心（2026-09-22 新增，用户拍板"影响越大耐心减少越多"）。
  // 单位是"折扣 100% → 多少点耐心"：150 ⟹ 打出一个 26% 的筹码额外掉 39 点耐心
  //（比"低于底价被羞辱"的 26 点还重 —— 有意的：用手段压价本来就比报价失误更招人烦）。
  // 这是"增加谈判难度"的落点：高威力筹码以前只赌一道"翻脸概率"（当轮不成交），
  // 现在还要付耐心 —— 而耐心归零是【永久丢单】（_walked 一置，本局内再也谈不了）。
  // 与 reaction 那套耐心损失**独立叠加**：一套是"你报价没诚意"，一套是"你在用手段压我"。
  //
  // 取值依据（.workbuddy/chip-balance.mjs 第四节，419 人池 · 全解锁 · 每轮都打最大筹码的极限打法）：
  //   不打筹码（对照） 成交时剩 89% 耐心，0 人被打到 40% 以下
  //   K=40             剩 74%，  8 人
  //   K=80             剩 65%， 22 人
  //   K=150 ←选定      剩 47%，139 人；永久丢单 1.4%
  //   K=250            剩 29%，217 人；永久丢单 11.7%
  // 选 150 的判据：一局里最多打得起 2 个大筹码，第 3 个就在崩的边缘 ——
  // 筹码从"每轮顺手打"变成"要挑时机"，但极限打法仍只有 1.4% 永久丢单，没把筹码流打死。
  chipPatiencePerDiscount: 150,
};

// 公开要价 → 市场公允价 的通用折算系数。
// 只用来把"公开要价"折算成一个参考价，不参与任何成交判定。
export const MARKET_ANCHOR = 0.78;

// 推荐报价每轮向对方口风靠拢的比例。见 recommendOffer 里的实测数据。
export const CONVERGE_STEP = 0.25;

// ---------- 出售 / 合同（2026-09-21 新增，参考 FC26 生涯模式）----------
// 用户拍板：周薪 / 合同时长 / 违约金三样都做成**真机制**（不是摆设字段），
// 挂牌与 AI 上门两条通道都要，违约金双向（你能付别人的，别人也能付你的）。
// 三根线各自接到哪：
//   周薪   → 买入扣 wageRoom、卖人返还 wageRoom、续约从 wageRoom 里扣涨幅
//   合同年数 → 决定卖价折扣（剩 1 年 = 惨价）与违约金倍数
//   违约金 → 你付别人的＝跳过谈判强买；别人付你的＝成交、你无权拒绝
// ⚠️ 本节所有旋钮**必须同步 `.workbuddy/_balance-baseline.json`** —— 由 verify-window-freeze.mjs 逐键比对。
export const SELL = {
  // —— 违约金：推导值，不是真实条款（见下方说明）——
  // 真实世界只有西甲强制设解约金，且金额离谱（亚马尔 €10 亿），英超/德甲/意甲/法甲没这制度，
  // 绝大多数球员的条款无从查证 —— 所以一律按公式推导，与 floorPrice 同一性质（推导量、单一出口），
  // **不写进 data.js**（419 条重复就是一个新的真值源，迟早分叉）。
  // 合同剩 1~5 年 → 1.66× ~ 1.90× 要价（用户 2026-09-21 选定这个区间）。
  // 2026-09-22：clauseBase / clausePerYear（违约金推导公式）已删 —— 现实口径下违约金只有两个来源
  //（真实条款 / 本局谈定），"按身价推导"那条路没了，留着就是死旋钮 + 第二个真值源。
  clauseDays: 1,           // 付违约金买人只花 1 天（正常谈判至少 2 天 × 若干轮）
  clausePoach: 0.03,       // 每个周边界，AI 对一名【未挂牌】带真实条款的球员触发违约金挖人的概率
  // 2026-09-22 二次拍板：clausePoachMin（挖人的身价门槛 60）已删 —— 有真实条款本身就是前提，
  // 条款是写死的法律事实不看身价（B 费 €65m 条款 / 身价 35，带门槛他永远挖不动）。

  // —— 报价生成：挂在 consumeDays 的周结算里，与 runAttrition 共用同一个时间钩子 ——
  offerChanceListed: 0.18, // 挂牌球员：每个周边界收到一份报价的概率
  offerChanceIdle: 0.04,   // 未挂牌球员（仅身价 ≥ offerIdleMin 的）
  offerIdleMin: 30,
  listedDiscount: 0.94,    // 挂牌 = 你有求于人 → 每份报价被压价 6%
  idlePremium: 1.06,       // 没挂牌 = 你没急事 → 买方反而要加价 6%
  offerSpread: 0.15,       // 报价浮动 ±15%
  offerLifeDays: 7,        // 报价 7 天不处理即作废
  maxPending: 3,           // 同时挂着的报价上限，到顶就不再生成
  counterRoom: 0.12,       // 还价上限：最多抬到原报价 +12%，且【一份报价只能还一次】
  sellDays: 1,             // 接受报价 / 还价谈成，成交那次花 1 天

  // —— 合同 ——
  contractDiscount: { 1: 0.72, 2: 0.90 },  // 卖价按剩余合同折价；≥3 年不打折
  renewDayCost: 1,         // 续约花 1 天
  renewWageRaise: 0.20,    // 涨薪 20%（涨幅从 wageRoom 扣 —— 这是续约的真实代价）
  renewYears: 2,           // 合同 +2 年
  renewClauseMult: 1.8,    // 违约金 ×1.8（≈把条款拆掉重设）

  // —— 结算 ——
  // 卖人的代价按【卖价】算（用户 2026-09-21 拍板："按照卖掉的价格进行评分"），
  // 与买入侧的 totalSaving×1.6 对称 —— 卖到身价 = 0 分，卖高 10% = +16 分，折价卖倒扣。
  // 权重与买入侧同量级，让"卖"和"买"落在同一个尺度上比。
  saleWeight: 1.6,
};

// ---------- 个人条款谈判（2026-09-22 新增）----------
// 用户原话：「转会费谈判完成后增加球员个人条款谈判，内容包括签约时长 球员周薪 违约金」。
// 形状与转会费谈判同构：**他有一个首轮要求 + 一条不肯越过的底线（底线不显示），你逐轮压，
// 压太猛他掉耐心；耐心归零 = 整笔交易作废（转会费白谈）**。
// 三样各自独立、不可互换（用户拍板 #4）—— 所以"用高薪换低违约金"这条路是故意堵死的。
//
// 三样都折算到同一条一维标尺上，`u` = 你的要求推进到了哪：
//     u = 0   他的首轮要求（等于"照他要的签"）
//     u = 1   他的底线（对你最有利的落点）
//     u > 1   压过头了，他不可能接受（还白扣耐心）
// 周薪往下压、年限与违约金往上压，但 `u = (他的要求 − 你的要求) / (他的要求 − 他的底线)`
// 这一个式子对三个方向都成立，所以判定逻辑只有一份。
// 他每轮朝你的要求在这条标尺上挪 concede（= 0.25，与 CONVERGE_STEP 同构）。
// 该项锁定 ⟺ 他已经挪到 `u − tol` 以内（"他松口松到了你站的位置附近"）。
//   ⟹ 你要得越狠，他挪的步数越多：u ≤ 0.5 → 2 轮；u = 0.75 → 3 轮；u = 1（顶格）→ 5 轮
//   ⟹ 压狠和压慢是同一个预算（耐心）的两种花法。
// ⚠️ 本节所有旋钮**必须同步 `.workbuddy/_balance-baseline.json`** —— 由 verify-window-freeze.mjs 逐键比对。
export const TERMS = {
  // —— 三样的首轮要求 / 底线 ——
  wageAskMult: 1.2,        // 首轮周薪要求 = p.wage × 1.2（用户拍板 #9）
  wageFloorMult: 1.1,      // 他的周薪底线 = p.wage × 1.1（同上）
  clauseAskMult: 1.0,      // 首轮违约金要求 = 真实解约金 × 1.0（他开口就是现实合同里那个数，2026-09-22 用户拍板「以现实为标准」）
  clauseFloorMult: 2.2,    // 他的违约金底线 = 真实解约金 × 2.2。锚从身价换成真实值但比例不变（旧版 1.0→2.2×身价），
                           // 标尺代数（u 的分子分母）完全同构，concede/tol/耐心全套不用重调。
  // 年限按年龄档（1 = ≤23 / 2 = 24–28 / 3 = ≥29）。⚠️ 方向与引擎原先的自动值**相反**：
  // 老将反而要长约（用户拍板 #8）—— 你本想给老将短约、他偏要长；你想锁死新星、他不肯。
  yearsAsk: { 1: 2, 2: 3, 3: 4 },
  yearsMax: { 1: 3, 2: 4, 3: 5 },

  // —— 时间与耐心：耐心是条款阶段的唯一限速器，不限轮数（用户拍板 #6）——
  daysPerOffer: 1,         // 每次出价 1 天（球员就坐在楼上办公室，比俱乐部对俱乐部快）
  patience: 100,
  patienceBase: 5,         // 每次出价的固定耐心成本（哪怕你的要求原地不动）
  patiencePerPressure: 13, // 每 1.0 的 `u`（对未谈成的那几项取平均）额外扣的耐心
  insultPatience: 12,      // 有任一项被压过底线（u>1）时的额外扣减 —— 他会当场觉得没得谈
  concede: 0.25,           // 他每轮朝你的要求挪多少（与 CONVERGE_STEP 同构）
  tol: 0.25,               // 锁定容差：他已经挪到 `u − 0.25` 以内就算谈成该项

  // —— 结算 ——
  clauseWeight: 2.0,       // 反挖保护：Σ(谈定违约金 / 身价，封顶 2.2) × 本权重。无真实条款 = 0，
                           // 真实天价条款（€1bn / 身价 ≈ 5.6）封顶在 2.2 —— 原公式里 2.2 本来就是每人上限，
                           // 不封顶的话贝林厄姆一人就是 11 分，直接爆掉 110 的满分线。
  // 周薪谈成度：Σ(该项的 u，0~1) × 本权重。
  // ⚠️ 刻意**不用**「Σ 谈定周薪」这种水平值 —— 那会把"签得多/签得贵"本身变成扣分项，
  //    量级还随签约人数漂（4 人 ×200k ×0.05 = 40 分，直接压过其它所有项，最高档线才 110）。
  //    改成 u 之后它衡量的是"你压下去多少"，与省钱率/出售溢价率同一个性质，且天然封顶（每人 ≤ 3 分）。
  // ⚖️ 权重取值：2026-09-22 designlab（9 档 × 60 窗）实测 8 时 H（顶到底线）场均总分 68.3
  //    vs A（照单全收）52.9，压条款成支配策略（+15.4/+29%）—— 用户拍板 8 → **3**，H≈A 打平。
  wageScoreWeight: 3,
};

// ---------- 球员租借（2026-09-23 新增）----------
// 用户原话：「增加球员租借功能 内容包括：租期（一赛季或半赛季） 承担薪水比例 是否包括买断选项 买断金多少」。
// 四项拍板见 `.workbuddy/loan-spec.md`；核心决策是**复用条款桌那套标尺**，不另造第二套判定：
//
//   租借桌的四项 → 三个键，全部落在 `u = (ask − v) / (ask − floor)` 上
//     pct    承担薪水比例 %   ask 100（你全包） / floor 冗员 30、新星 70
//     spell  租期             ask 1 = 一赛季  / floor 0 = 半赛季
//     buyout 买断金           ask 身价×1.3   / floor 冗员 身价×0.8、新星 0
//
// ⚠️ **「含不含买断」不是开关，就是 buyout 的取值（0 = 纯租借）** ——
//    他要求买断时 floor > 0，玩家报 0 得 u > 1，引擎自己判「压过他的底线」。
//    做成布尔键就必须为布尔另写一套判定，那是第二个真值源。
// ⚠️ 本节旋钮**必须同步 `.workbuddy/_balance-baseline.json`** —— 由 verify-window-freeze.mjs 逐键比对。
export const LOAN = {
  // —— 新星 / 冗员的分界（**不是"可租性"门槛**）——
  // 2026-09-25 用户拍板「所有球员都可以租借」：原先那道"外租稀缺门"
  // （年龄 ≤21 / ≥30 / 合同剩 ≤1 年 三选一）连同 vetAge、shortContract 一起删了。
  // 现在**谁都谈得上** —— 拦人的只剩桌上的真代价：非新星必须接受买断金（floor 0.8×身价）、
  // pct/spell 各自的底线，以及 maxLoanedIn 与 wageRoom 两道门。
  youngAge: 21,      // ≤ 此岁数算"新星"：薪水底线高（不急着脱手），但接受纯租借

  // —— 承担薪水比例 %（你承担的那部分）——
  pctAsk: 100,             // 他的首轮要求：你全包
  pctFloorIdle: 30,        // 冗员（新星以外的所有人）的底线 —— 他急着脱手
  pctFloorProspect: 70,    // 新星（年轻）的底线 —— 他要的是锻炼机会，不急着脱手

  // —— 租期：1 = 一赛季（他要的），0 = 半赛季（他的底线）——
  // 双方立场不同构：他想要一赛季（冗员租久点省心、新星租久点有锻炼价值），
  // 你想要半赛季（wageRoom 占用减半）—— 代价是关键位置分也减半。两边都是真代价，权衡才成立。
  spellAsk: 1,
  spellFloor: 0,
  halfSpellCost: 0.5,      // 半赛季的 wageRoom 占用与位置分权重

  // —— 买断金（相对身价）——
  buyoutAskMult: 1.3,        // 首轮要求 = 身价 × 1.3
  buyoutFloorMult: 0.8,      // 冗员的底线 = 身价 × 0.8（低于此免谈，所以纯租借对他 u > 1）
  buyoutFloorProspect: 0,    // 新星接受纯租借（底线 0，报 0 即顶到底线）

  // —— 时间与人头 ——
  daysPerOffer: 1,           // 每次出价 1 天（与条款桌同速）
  maxLoanedIn: 3,            // 租入人数上限（半赛季打对折后 wageRoom 那道门会松，需要显式上限）

  // —— 计分（2026-09-28 用户拍板：把租入补进"完成数量"分）——
  // 租入折算成"完成数量"时的权重（相对买断）。租来的人不归你、赛季末走人，所以只算"半个新援"。
  // ⚠️ 给足 1.0 会让"先租后买"全面压过"全买断"（designlab M 档实测 62.8 > 全买最高 53.6
  //    ⟹ 支配策略），压到 0.5 后 M 回落到与 A 持平。改这个数必须先复跑 designlab。
  // ⚠️ 与 halfSpellCost 是**两个维度**：那个折的是租期（半赛季），这个折的是所有权（租来的）。
  scoreWeight: 0.5,

  // —— 出租侧（我方球员被别人租走）：与出售侧同构的周界钩子 ——
  rentOfferChanceListed: 0.18,  // 挂牌出租：每个周边界收到求租的概率
  rentOfferSpread: 0.15,        // 求租条件的随机浮动 ±15%
  rentCounterRoom: 0.15,        // 出租侧还价上限（最多把他的承担比例抬这么多）
};

// 报价低于底价时，对方的反应文案从这里随机取一条。
// 关键：其中"表示报价缺乏诚意"与"到线了但离他口风还远"共用同一句话 ——
// 于是单次观察无法判断自己是在线上还是线下，藏着的底价不再被反应文案直接泄漏。
// 想摸清就必须多试几次，而每次试探都要付耐心与轮次 —— 信息变成要花钱买的。
const BELOW_FLOOR_REACTIONS = ['表示报价"缺乏诚意"', '认为被羞辱'];

/**
 * 算一组筹码实际能拿到多少折扣。UI 与引擎共用，避免两边算出不同的数。
 * @param p        球员
 * @param usedKeys 本轮想打出的筹码 key
 * @param exclude  前面轮次已经消耗掉的筹码 key（不能再用）
 * @returns { list, raw, cap, total, capped, headroom }
 *   list     实际生效的筹码对象数组
 *   raw      未受上限约束的总折扣（0~1）
 *   cap      本轮的上限（0~1）—— 默认 CHIP_DISCOUNT_CAP，被单筹码顶高时以筹码为准
 *   total    受上限约束后的总折扣（0~1），实付 = 报价 × (1 - total)
 *   capped   是否已顶到上限
 *   headroom 距离上限还剩多少折扣空间（0~1）
 */
export function chipPlan(p, usedKeys = [], exclude = []) {
  const all = availableChips(p);
  const list = [];
  let keep = 1;

  usedKeys.forEach(k => {
    if (exclude.includes(k)) return;   // 前面轮次已消耗，本轮无效
    const c = all.find(x => x.key === k);
    if (!c) return;
    list.push(c);
    keep *= (1 - c.power);
  });

  const raw = 1 - keep;

  // 上限【以筹码为准】（2026-09-22 用户拍板）：
  // 若本轮有一个筹码**单独**就超过 CHIP_DISCOUNT_CAP，上限抬到那个筹码的威力。
  // 现实里只有灾难性伤病的「出示伤病报告」会踩到：全池 419 人里仅 2 人
  // （Ekitike 0.34 / Onana 0.32），其余最高 0.26 —— 以前这 2 人的最强筹码被夹回 30%，
  // 等于"打出全池最贵的一张牌，折扣却和别人一样"。
  //
  // ⚠️ 是"抬到该筹码的威力"，**不是**"取消上限"。
  //    完全取消会让叠筹码的复利失控 —— 实测（.workbuddy/chip-balance.mjs，68 人池）：
  //    无上限时平均实付/要价 50.1%、34/68 人能压到半价以下（最低 24.9%）。
  //    那与本次"增加谈判难度"的方向正好相反。抬上限时，超额部分仍只来自那一个筹码本身，
  //    叠更多筹码依然会被它挡住。
  const cap = +Math.max(CHIP_DISCOUNT_CAP, ...list.map(c => c.power)).toFixed(4);
  return {
    list,
    raw: +raw.toFixed(4),
    cap,
    total: +Math.min(raw, cap).toFixed(4),
    capped: raw > cap + 1e-9,
    headroom: +Math.max(0, cap - raw).toFixed(4),
  };
}

// ---------- 推荐报价 ----------
// 谈判的本质是双方轮流让步。所以每一轮的推荐值必须落在
// 【我方上次报价, 对方当前要价】这个区间里 —— 低了等于原地踏步（甚至倒退），
// 高了等于白送钱。只有向对方靠拢，谈判才会有进展。
export function recommendOffer(p) {
  const n = p._negotiation;
  if (!n) return null;

  const ask = n.currentAsk;
  const last = n.lastPlayerOffer;

  // 首轮：还没有"我方上次报价"这个锚，只能给一个试探价位
  if (!last) {
    return {
      amount: +(ask * 0.8).toFixed(1),
      low: +(ask * 0.7).toFixed(1),
      high: +(ask * 0.9).toFixed(1),
      basis: 'first',
      // 这一轮的真实取舍必须说清楚：低价不再"纯赚"，因为低于底价时对方一分不让。
      // 而有一部分球员的底价 ≥ 0.8 × 要价（要现测就跑 .workbuddy/count-above80.mjs ——
      // 这个数随球员池变化，别在注释里写死）—— 对他们这个起点是零进展，不是"占便宜"。
      // 引擎那边已经让首轮不计"试探"，这里负责把代价讲明白。
      // 口径是 ≥ 不是 >：确实存在底价恰好等于要价 80.0% 的球员，条件收严该数会腰斩。
      note: '首轮没有"你上次报价"这个锚，只能给个起点。这一轮的取舍是：' +
            '报得低，他不至于当场翻脸，但你一分钱进展也拿不到（报价低于他底线时他一动不动）；' +
            '报得高，他的报价反而会被你顶上去 —— 他的还价是朝你的报价靠的。' +
            '最理想是踩在他底线附近，而底线你猜不到。' +
            // 2026-09-21 补：原来的说法只说"零进展"，漏了这一轮的时间也要付。
            // 实测（.workbuddy/probe-rub-risk.mjs）报价落到线下时口风**完全不动**（concedeBelowFloor=0），
            // 于是那一轮是净亏：白过 2 天，且最终成交价 = 0.94 × 未下降的口风，比报到线以上更贵。
            `另外这一轮本身要花掉 ${WINDOW.daysPerOffer} 天：报价落在他底线以下的那一轮是净亏 —— ` +
            '他不会松口，你却白过了两天，最后反而比一开始就报在线以上花得更多。',
    };
  }

  // 后续轮：向你上次的报价与对方要价之间取一个点。
  // 步长刻意取得小（0.25 而不是中点 0.5）：卖家每轮只让掉 TUNING.concede 的差距，
  // 所以战线拖得越久、最后付得越少 —— 抬得快等于自己把价格往上顶。
  // 实测（.workbuddy/step-sweep.mjs，起步取估值中位）：
  //   step 0.5（中点）→ 成交 100%，均价 89.7% 要价
  //   step 0.2        → 成交  92%，均价 85.8% 要价，A 档明显更多
  // 0.25 是"便宜"与"磨到关窗的风险"之间的折中。
  const lo = +Math.min(last, ask).toFixed(1);
  const hi = +Math.max(last, ask).toFixed(1);
  const stepped = last + (ask - last) * CONVERGE_STEP;
  // 先取整再夹回区间 —— 避免浮点舍入把推荐值推到区间外
  let amount = Math.min(hi, Math.max(lo, +stepped.toFixed(1)));
  // 上限锁死在对方当前要价：报得比要价还高纯属白送钱
  // （仅当你上次报价已经超过要价时才会触发，此时推荐的正是"报要价即可"）
  amount = Math.min(amount, +ask.toFixed(1));

  // 让价率会被 insults 打折（见 makeOffer 里的 harden = 1 + 0.4 × insults）。
  // 文案必须报【实际】的让价率：写 30% 而实际只有 21.4%，玩家就会按 30% 排轮次，
  // 最后在关窗前才发现差得远 —— 这是"系统说的数不可信"，比不说更糟。
  const insults = n.insults || 0;
  const realConcede = TUNING.concede / (1 + 0.4 * insults);
  const concedeLine = insults
    ? `他本来每轮肯让 ${(TUNING.concede * 100).toFixed(0)}%，但你已经低报过 ${insults} 次，` +
      `现在只肯让 ${(realConcede * 100).toFixed(1)}% —— 你抬得越快，最后付得越多；`
    : `他每轮只肯让 ${(TUNING.concede * 100).toFixed(0)}%，你抬得越快，最后付得越多；`;

  return {
    amount: +amount.toFixed(1),
    low: lo,
    high: hi,
    basis: 'converge',
    note: `介于你上次报价 ${money2(last)} 与对方报价 ${money2(ask)} 之间 —— 只小幅上探。` +
          concedeLine +
          `但守得太死会磨到关窗，这笔交易就黄了。`,
  };
}

// 每轮向对方靠拢的比例。见 recommendOffer 里的实测数据。


// 内部用的小额格式化（引擎层不该依赖 UI 的 money()）
function money2(n) { return `£${(+n).toFixed(1)}m`; }

// ---------- 转会价格评分 ----------
// 用"成交价落在【底价, 要价】区间的什么位置"打分。
// 0 = 正好压在对方底线上（极限压价），1 = 一分没砍（照单全收）。
// 这样评出来的分对每一名球员都公平 —— 不同量级的交易可以直接横向比较。
export function gradePrice(p, fee) {
  const ask = p.askPrice;
  // 基准一律用【原始底价】（_baseFloor），不用谈判时被关系史上浮过的 floorPrice。
  // 理由：关系史抬高底价属于"外部难度"，不该算进玩家的谈判表现 ——
  // 否则同样是砍 20%，关系干净的球员评 A、关系破裂的球员评 S，
  // "不同量级的交易可以横向比较"这条设计就废了。
  const floor = p._baseFloor ?? p.floorPrice;
  const span = Math.max(ask * 0.02, ask - floor);
  // 防御：底价顶到甚至超过要价时，这笔交易根本没有压价空间，
  // 不该因为 pos 为负数就判成"捡漏"（正常数据下不会出现，靠校验器和底价上限双重保证）
  const noRoom = ask - floor <= 0;
  const pos = noRoom ? 1 : (fee - floor) / span;
  const saving = ask > 0 ? ((ask - fee) / ask) * 100 : 0;

  let grade, label, tone, verdict;
  if (pos <= 0.12) {
    grade = 'S'; label = '捡漏之王'; tone = 'good';
    verdict = '你把对方按在了底线上。这种价格不是谈出来的，是打出来的。';
  } else if (pos <= 0.35) {
    grade = 'A'; label = '超值'; tone = 'good';
    verdict = '压价相当到位 —— 卖家心里在骂人，嘴上还得说欢迎。';
  } else if (pos <= 0.62) {
    grade = 'B'; label = '标准'; tone = 'info';
    verdict = '双方都能接受的数字，标准的市场价成交。';
  } else if (pos <= 0.88) {
    grade = 'C'; label = '略溢价'; tone = 'warn';
    verdict = '你多付了一些，但没到难看的程度 —— 大概是太想要他了。';
  } else {
    grade = 'D'; label = '被宰了'; tone = 'bad';
    verdict = '几乎是照单全收。对方挂电话的时候应该笑了很久。';
  }

  return {
    grade, label, tone, verdict,
    pos: +pos.toFixed(3),
    saving: +saving.toFixed(1),
    discountVsAsk: +(ask - fee).toFixed(1),
  };
}

export function beginNegotiation(playerId) {
  const p = PLAYERS.find(x => x.id === playerId);
  if (!p || p._signed) return { ok: false, msg: '该球员已不在市场' };
  if (p._available === false) return { ok: false, msg: `${p.cn} 是你自己的现役球员，不能谈判。` };
  if (p._walked) return { ok: false, msg: '对方俱乐部已经拒绝与你会谈' };
  // 个人条款谈到一半就跑开去开新谈判，会把 S.terms 覆盖掉（见 termsPendingBlock）
  { const blk = termsPendingBlock(); if (blk) return blk; }

  // 桌上已经有这张谈判时就**接着谈**，不重建（2026-09-23 修）。
  // 原来无条件重建 ⟹ 任何"回到球探室再点一次谈判"的路径都等于白送：轮次回 1、耐心回满、
  // 对方口风回开场价，而 _abandonCount 一动不动 —— 下面那两段注释（"_abandonCount 是给反复重开
  // 定价的"、`MAX_ABANDONS` 是终止条件）就被整块绕过去了，低球试探与刷筹码变成零成本、无上限。
  // 修在这里而不是界面：入口不止一个（球探室、我的阵容→回到球探室…），挡在唯一的收口处才不漏。
  // 关窗后不拦：桌上这张谈不成了（makeOffer 自己会拒），拦住只会让玩家看着桌子点不动。
  if (p._negotiation) {
    S.activePlayer = p;
    S.deal = p._negotiation;
    S.phase = 'negotiate';
    log(`你回到与 ${p.club} 的谈判桌 —— 第 ${p._negotiation.round} 轮，耐心 ${p._negotiation.patience}/100。`, 'info');
    return { ok: true, resumed: true };
  }

  // 关系史门槛：没做关系史调查就谈，等于闭着眼睛上桌
  const risk = relationRisk(p);
  const tier = relationTier(p);

  // 你走开过几次，卖家就记得几次 —— 这是"反复重开"的代价。
  // 没有它，玩家可以零成本反复重开：叠筹码刷到不翻脸、或者靠反复试探套出藏着的底价。
  const abandons = p._abandonCount || 0;

  // 光靠抬价挡不住：抬价有上限（+25%），而"报到刚好底价 + 叠满筹码"的收益（-30%）
  // 比这个上限还大 —— 只要允许无限重开，重开就始终划算。所以必须有个终止条件。
  if (abandons >= MAX_ABANDONS) {
    p._walked = true;
    S.walkAways++;
    log(`${p.club} 不再接你的电话 —— 这笔谈判你已经中断过 ${abandons} 次。`, 'bad');
    return { ok: false, msg: `${p.club} 拒绝再谈。你已经中断过 ${abandons} 次这笔谈判，对方认为你在浪费时间。` };
  }

  // 关系彻底破裂（4 分）+ 未做调查 → 直接吃闭门羹
  // 做了调查就有心理准备，可以硬着头皮谈（但对方态度极冷）
  if (risk >= 4 && !p._revealed.history && Math.random() < 0.5) {
    p._walked = true;
    log(`${p.club} 的体育总监拒绝与你通话 —— 你没有事先搞清楚两家的关系。`, 'bad');
    return { ok: false, msg: `${p.club} 拒绝与你会谈。你在没有做关系史调查的情况下贸然接触，被对方视为不专业。` };
  }

  // 转会窗关了就开不了新谈判（已经开着的还能把最后一轮谈完）
  if (!windowOpen()) {
    return { ok: false, msg: '转会窗已关闭，不能再开启新的谈判。' };
  }

  // 评级基准：用未被关系史改写的原始底价（没走过 startGame 时从快照兜底）
  if (p._baseFloor === undefined) {
    p._baseFloor = PRISTINE.get(p.id)?.floorPrice ?? p.floorPrice;
  }

  // 你走开过几次，卖家就记得几次 —— 这是"反复重开"的代价。
  // 要价与底价同时上浮，所以重开不只是难看，是真的更贵。
  const harden = 1 + Math.min(0.25, 0.05 * abandons);

  // 底价一律从【原始底价】重算，而不是在当前值上乘系数 ——
  // 这样反复进谈判天然幂等，不再依赖 _relationApplied 那个"只生效一次"的开关。
  // 关系史会把底价顶高；上限锁死在要价的 98%，否则可谈空间（ask - floor）归零，
  // 评级的位置系数会退化（照付要价也判 S 级）。
  p.floorPrice = +Math.min(
    p._baseFloor * relationFloorFactor(p) * harden,
    p.askPrice * 0.98
  ).toFixed(1);
  p._relationApplied = true;   // 保留标记：语义上表示"本次谈判已计入关系史"

  // 轮数上限【按你手上的磨价筹码数动态调整】（2026-09-18 用户拍板的设计方向）：
  // 你解锁的筹码越多，对方越有理由陪你多谈几轮 —— 反过来，什么功课都没做就来谈，
  // 对方给 3 轮已经是给面子。这个设计的真正作用是把"磨价"从免费变成**要预先付费**：
  // 想多磨，就得先花球探点和天数把筹码挖出来。
  //   chips = 2（cash/addon 永远在）          → 3 轮
  //   chips = 3（+ 医疗或访谈解锁的一个）      → 4 轮
  //   chips ≥ 4                               → 5 轮（封顶在 5，不给磨价无限制的空间）
  // 注意 availableChips 读的是 _revealed，所以这里的数字在开谈那一刻就定死了。
  const chips = availableChips(p).length;
  const maxRound = Math.min(5, 1 + chips);
  p._negotiation = {
    round: 1,
    maxRound,
    chipsUnlocked: chips,        // 供 UI 解释"为什么是这几轮"
    // 关系越差、被放鸽子越多，初始耐心越低。下限 40 —— 还得谈得下去
    patience: Math.max(40, 100 - risk * 8 - 12 * abandons),
    usedChips: [],
    currentAsk: +(p.askPrice * harden).toFixed(1),
    counter: +(p.askPrice * harden).toFixed(1),
    lastPlayerOffer: null,
    tone: tier.key === 'hostile' ? 'cold' : 'neutral',
    history: [],
    insults: 0,                  // 低于底价的试探次数：越多他越不肯松口
    abandons,                    // 供 UI 提示
  };
  S.activePlayer = p;
  S.deal = p._negotiation;
  S.phase = 'negotiate';

  log(`你接通了 ${p.club} 体育总监的电话。对方开场价：£${p._negotiation.currentAsk}m。`, 'info');
  if (abandons > 0) {
    log(`⚠️ 你先前中断过 ${abandons} 次 —— ${p.club} 把开场价抬高了 ${((harden - 1) * 100).toFixed(0)}%，耐心也只有 ${p._negotiation.patience}/100。`, 'bad');
  }
  if (risk >= 2) log(`关系史提示：${tier.label} —— 对方开场语气偏冷，初始耐心 ${p._negotiation.patience}/100。`, 'hint');
  return { ok: true };
}

// 玩家出价
export function makeOffer(playerId, amount, chipsUsed = []) {
  const p = PLAYERS.find(x => x.id === playerId);
  const n = p._negotiation;
  if (!n) return { ok: false, msg: '尚未开始谈判' };
  // 窗口关了，桌上的谈判也停 —— 8 月 31 日当天可以签，过了就不行。
  // （这里的措辞要跟「接受要价」保持一致，别让两条路径一个能走一个不能。）
  if (!windowOpen()) return { ok: false, msg: '转会窗已关闭，这笔交易来不及了。' };

  // 金额先验（2026-09-23 修）：非有限数 / ≤ 0 一律不收。
  // 界面拦过一道，但引擎不能把正确性押在界面上：NaN 会顺着下面的 `Math.max(floor, NaN)` 把
  // currentAsk 永久写成 NaN —— 此后所有阈值比较恒假，**这个人本局再也签不下来**，每句提示显示
  // £NaNm，改报正常金额也救不回来；0 会被当成普通低球白烧 2 天；负数还会进 history
  // （界面「谈判记录」里显示"你出价 £-50m"）。
  // 就地重新赋值而不是改名：下面的 amount 有十几处用途（lastPlayerOffer / effective / gap /
  // history / 成交价…），改名就是十几处改动十几个出错机会，而这一步已经把值收敛成合法数字。
  amount = +amount;
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, msg: '报价必须是一个大于 0 的数字。' };
  }

  // 同一条规则要在两处长得一样（2026-09-23 修）：beginNegotiation 有 termsPendingBlock 这道门，
  // makeOffer 原来没有 —— 于是在条款阶段再报一次转会费，会走 beginTerms 把条款桌**整块重谈**
  // （谈定的周薪/违约金一笔勾销、耐心回满），等于用一次报价把个人条款的进度洗掉。
  // 界面进不到这条路（条款桌里没有报价框），但"缺门"本身就是缺陷，补在引擎里才不漏。
  { const blk = termsPendingBlock(); if (blk) return blk; }

  // 筹码：先算出这轮实际生效的折扣（含 30% 上限），UI 与引擎共用同一套算法
  const plan = chipPlan(p, chipsUsed, n.usedChips);
  let angry = false;

  plan.list.forEach(c => {
    n.usedChips.push(c.key);
    if (Math.random() < c.risk) angry = true;
  });

  const chipDesc = plan.list.map(c => c.name);
  const capHit = plan.capped;
  // 筹码对转会费的影响越大，对方越肉疼 —— 本轮额外掉的耐心（2026-09-22 新增）。
  // 只在这里算一次，成交 / 未成交两条 return 共用同一个数（别在别处再算，那是"两套口径"）。
  const chipPatience = Math.round(plan.total * TUNING.chipPatiencePerDiscount);
  // 账面报价经筹码打折后，才是真正要掏的钱
  const effective = amount * (1 - plan.total);

  n.lastPlayerOffer = amount;

  // 首轮很难直接成交：卖家总要"磨一磨"，除非你出价接近他的要价
  const firstRound = n.history.length === 0;
  const askNow = n.currentAsk;

  // 判定一律基于【账面报价 amount】，不是打折后的 effective。
  // 卖家看到的就是你报的数字；筹码的作用是让你最终少掏钱（见下方 effective）。
  // 反过来的话筹码会变成纯负收益 —— 报得越高"有效价值"才够门槛，但你付的也越多。
  const gap = (askNow - amount) / askNow;

  // 同时打出 3 个以上筹码容易被视为"施压过头"
  // 用 plan.list（真正生效的筹码）而不是 chipsUsed —— 已消耗的筹码会被丢弃，不该算进来
  // 2026-09-18 UI 改为【每轮只能打一个筹码】（radio 单选），所以真实游戏里 list 最多 1 个、
  // 这条分支不再触发；引擎仍接受数组（测试直接喂多筹码覆盖此行为），故保留。
  const overChip = plan.list.length >= 3;
  if (overChip && Math.random() < 0.45) angry = true;

  // 卖方反应逻辑
  // 每一档除了耐心损失，还要决定"他这轮愿意让多少"（concede）。
  // 分界严格按【底价】：
  //   amount >= 底价 → 是笔能谈的生意，他按 concede 让步
  //   amount <  底价 → 他在你身上看不到成交可能，一分不让（concedeBelowFloor = 0）
  // 后者很关键：否则反复低报既能套出底价、又能推进谈判，试探就成了稳赚的事。
  // 说明：这里曾有一个 `insult` 局部变量（声明后赋值、从不读取）。
  // 它不是"没写完的功能"而是历史残留时留下的死代码 —— 真正要记的是 n.insults（见上），
  // 删除它对行为完全中性。留着会让后面读代码的人以为还有一条没接上的分支。
  let reaction, accepted = false, patienceLoss = 0;

  const aboveFloor = amount >= p.floorPrice;
  // 首轮不计"试探"。原因有两个，都站得住：
  //   ① 界面首轮推荐价是 ask × 0.8，而确实有一部分球员的底价 ≥ 要价 × 0.8
  //      （rho 最高 0.871）—— 玩家照系统自己给的建议出价，
  //      不该被偷偷记一笔"没诚意"然后每轮让价都被打折。这是"系统挖坑让玩家踩"。
  //   ② 语义上也不对：第一轮还价本来就是正常谈判动作，反复低报才读作恶意。
  // 代价仅仅是浪费一个轮次（concedeBelowFloor = 0，对方口风当轮不动），
  // 而这个代价是玩家看得见的 —— 比分不清来源的永久惩罚公平得多。
  if (!aboveFloor && !firstRound) n.insults = (n.insults || 0) + 1;
  const harden = 1 + 0.4 * (n.insults || 0);
  const concede = aboveFloor ? +(TUNING.concede / harden).toFixed(4) : TUNING.concedeBelowFloor;

  if (angry) {
    patienceLoss = 25;
    reaction = '被施压战术激怒，态度转冷';
  } else if (firstRound && gap > 0.04) {
    // 首轮除接近全额要价外，一律还价
    reaction = gap > 0.2 ? '表示这个价格需要"再谈谈"' : '还价，态度礼貌但立场坚定';
    patienceLoss = gap > 0.2 ? 10 : 3;
  } else if (aboveFloor && gap <= 0.01) {
    accepted = true;
    reaction = '接受报价';
  } else if (aboveFloor && gap <= 0.07) {
    reaction = '几乎同意，要求小幅加价';
    patienceLoss = 2;
  } else if (aboveFloor && gap <= 0.15) {
    reaction = '还价，但语气松动';
    patienceLoss = 4;
  } else if (aboveFloor) {
    // 已经到线了，但离他嘴上说的价格还远 —— 他觉得你在磨，愿意谈但让得有限
    reaction = '表示报价"缺乏诚意"';
    patienceLoss = 14;
  } else {
    // 低于他的底价。反应文案从同一个池子里随机取 ——
    // "缺乏诚意"与上一档共用，所以单次观察读不出自己是在线上还是线下。
    // 想摸清底价就得反复试，而每次试探都要付耐心与轮次，还会让他越来越不肯让。
    reaction = BELOW_FLOOR_REACTIONS[Math.random() < 0.55 ? 0 : 1];
    patienceLoss = reaction === '认为被羞辱' ? 26 : 14;
  }

  n.patience = Math.max(0, n.patience - patienceLoss - chipPatience);

  // 对方的还价：向"你的报价"与底价之间靠拢，让步幅度由 concede 决定
  if (!accepted) {
    const anchor = Math.max(amount, p.floorPrice);
    n.currentAsk = +(n.currentAsk + (anchor - n.currentAsk) * concede).toFixed(1);
  }
  n.currentAsk = Math.max(p.floorPrice, n.currentAsk);

  // 成交判定：报价达到底价，且与当前口风足够接近
  //
  // ⚠️ 关于 0.94：这是**同一条规则的两个参照系**，别搞混，也别说其中一个是错的。
  //   这里的 `n.currentAsk` 已经被上面那一行朝 anchor 让过一步了，所以 0.94 乘的是
  //   "他刚松口之后的"要价，不是玩家屏幕上那个。两种写法等价：
  //     · 对内的写法：floor ≥ 0.94 × 让步【后】的口风
  //         ⟹ floor ≥ 0.94(0.7·askNow + 0.3·floor) ⟹ floor ≥ 0.9164·askNow
  //     · 玩家视角的写法：报价 ≥ 屏幕上那个口风 × 0.9164（容差 9.12%）
  //   README 里那个 6.38%（= 1/0.94 − 1）用的是【让步后】的口风，数学上没错；
  //   但玩家手里没有"让步后"的数，只有屏幕上的数 —— 所以**对外只该引用 9.12%**，
  //   引用 6.38% 会让玩家按错的差额出价。
  //   实测（.workbuddy/lastround-rescue.mjs boundary：19 个末轮现场逐个按 0.1 精度扫描）：
  //     真实最低可成交报价 / 屏幕显示的口风 = 91.88% 均值（区间 91.5% – 92.6%）
  //     容差 1/0.9164 − 1 = 9.12%（和实测 8.84% 的差是 0.1 取整带来的）
  //   若哪天改成"先判后让"，对外的容差才会真正收成 6.38%，
  //   硬边界随之从 27.5% 收紧到约 21.0%（永久丢单的人变多）。那是产品决定，不是修 bug。
  if (!angry && !firstRound && amount >= p.floorPrice && amount >= n.currentAsk * 0.94) {
    accepted = true;
    if (!reaction.includes('接受')) reaction = '反复权衡后同意';
  }
  // 报价直接覆盖对方口风（首轮也接受）
  //
  // ⚠️ 伏笔（general-purpose-8 实测，.workbuddy/verify-rounding.mjs）：这条"零容差通道"
  //    目前【物理上不可达】—— 全知玩家每轮报底价时 amount = floor ≤ askNow 恒成立，
  //    要走通它必须口风恰好落到**等于**底价，而 0.94 通道（上一条）总在它之前接住报价。
  //    实测 66 人连报底价：47 人全部走 0.94 通道，这条 0 次；去掉口风取整反而多成交 3 人
  //    （取整是在轻微地卡成交，不是送成交），±0.4pp 属可接受噪声，不修。
  //    但 2026-09-18 起【轮数上限是动态的】（min(5, 1+筹码数)）：哪天把封顶放宽、
  //    或调大 TUNING.concede、或减轻 insults 硬化，让口风能在窗口内收敛到 == 底价，
  //    这条就会变成一条不依赖 0.94 的"磨到口风=底价再报"收网路径 —— 改参数前先想到它。
  if (!angry && amount >= askNow) accepted = true;

  const rec = {
    round: n.round, offer: amount, effective: +effective.toFixed(1), chips: chipDesc,
    reaction, accepted, discount: plan.total, capHit,
    chipPatience, patience: n.patience,
  };
  n.history.push(rec);

  // 筹码省下的钱 = 账面报价 - 实付
  const chipSaved = +(amount - effective).toFixed(1);
  // 顶到上限时的提示：再叠筹码只会白担翻脸风险。
  // ⚠️ 上限读 plan.cap 而不是常量 —— 单筹码超过 CHIP_DISCOUNT_CAP 时上限会被顶高，
  //    写死常量会在那 2 个人身上显示成错误的数字。
  //    守卫在 `pricing-test.mjs:412`「文案提示已触顶」（实测：只哑掉这一条它立刻报红）；
  //    `chipPlan` 的 cap 本身由 `verify-pricing` 8c 守。
  //    ⚠️ 这里原写的是"已由 verify-sell ⑧ 组守" —— 全库搜不到任何引用，是句假话（2026-09-22 改）。
  const capNote = capHit
    ? `（筹码总折扣已顶到 ${(plan.cap * 100).toFixed(0)}% 上限，再叠筹码不会更省）`
    : '';
  // 上限被单筹码顶高时的说明 —— 不说的话，玩家会以为界面上的 30% 是错的
  const liftNote = plan.cap > CHIP_DISCOUNT_CAP + 1e-9
    ? `（本轮最强筹码单独就有 ${(plan.cap * 100).toFixed(0)}%，超过 ${(CHIP_DISCOUNT_CAP * 100).toFixed(0)}% 常规上限 —— 本轮上限以它为准）`
    : '';

  // ⏱️ 每一次报价都消耗 WINDOW.daysPerOffer 天 —— **包括成交那一次**（2026-09-20 用户拍板）。
  // 全函数只有这一个计时入口：放在"这一轮的判定都已经做完"之后、两条 return 之前，
  // 所以成交路径与未成交路径走的是同一行代码，不存在"两条口径"。
  const timeTick = consumeDays(WINDOW.daysPerOffer);
  const closedNote = timeTick.closed ? ' ⏰ 转会窗在这次报价后关闭了。' : '';

  let msg = '';
  if (accepted) {
    msg = chipSaved > 0.05
      ? `${p.club} 接受了你的 £${amount}m 报价 —— 筹码让对方松口，你实际只需支付 £${effective.toFixed(1)}m（省下 £${chipSaved}m）。`
      : `${p.club} 接受了你的 £${amount}m 报价。`;
    if (capNote) msg += capNote;
    if (liftNote) msg += liftNote;
    // ⚠️ 2026-09-22：转会费成交**不再等于签下**（用户新增的"个人条款谈判"）。
    //    fee 必须在这里落到 S.terms 上 —— 下一步 S.terms 会接管，S.deal 也可能被清。
    //    `fee` 是按筹码打折后的实付价。
    const tr = beginTerms(p, +effective.toFixed(1), '经过谈判');
    // ⚠️ beginTerms 的两道门（预算 / 薪资空间）会把交易拦下。那时 S.terms 仍是 null，
    //    所以原因**必须**从这里带出去 —— 否则调用方看到 `terms: true` 会去渲染条款桌、
    //    发现没有桌子，然后把玩家丢回球探页，一句解释都没有。
    //    acceptAsk 一直是直接 return res 的（带原因），这里漏了 —— 同一条规则不许两个行为。
    if (!tr.ok) {
      return { ok: true, accepted: true, blocked: true, msg: msg + closedNote + ' ' + tr.msg,
               rec, effective: +effective.toFixed(1), fee: +effective.toFixed(1) };
    }
    return { ok: true, accepted: true, msg: msg + closedNote, rec, effective: +effective.toFixed(1), fee: +effective.toFixed(1), terms: true };
  }

  msg = `${p.club} 的反应：${reaction}。他们现在的报价是 £${n.currentAsk}m。`;
  if (chipDesc.length) {
    msg += `（你打出了：${chipDesc.join('、')}${angry ? '，但对方态度转冷' : ''}）`;
    if (!angry && chipSaved > 0.05) msg += ` 这轮若成交，你实际只需付 £${effective.toFixed(1)}m。`;
    // 筹码的耐心代价必须明说 —— 它是本轮新加的机制，不说玩家只会觉得"耐心怎么掉这么快"。
    // 与 reaction 那份分开报，玩家才能分清"这 14 点是报价没诚意"、"这 10 点是筹码的账"。
    if (chipPatience > 0) {
      msg += ` 压价是有代价的：对方为你这 ${(plan.total * 100).toFixed(1)}% 的折扣额外耗掉 ${chipPatience} 点耐心（现 ${n.patience}/100）。`;
    }
    // 被激怒时也要说 —— 筹码已经消耗掉了，不提示玩家根本不知道自己白打了
    if (capNote) msg += ` ${capNote}`;
    if (liftNote) msg += ` ${liftNote}`;
  }

  // 这是最后一轮，必须明说。否则玩家会一路报底价磨到第 5 轮，
  // 然后**毫无征兆地**收到"转会窗时间耗尽"，而且这笔交易是永久作废
  // （`_walked` 一置，beginNegotiation 之后一律 ok:false）。
  // 实测：报恰好底价的打法里有 19 名球员必然走到这一步，但他们其实只差 1~5 个百分点
  // 就能成交 —— 玩家有权在最后一轮知道"要么现在加价，要么这人就没了"。
  const lastChance = n.round >= n.maxRound;
  if (lastChance) {
    // 措辞说"本局内永久"，不说"永久" —— 见下方注释里的范围说明（验证工实测：
    // startGame() 会复位 _walked，所以跨局不成立；本作没有存档，重开就是全新一局）。
    msg += ` ⚠️ 这是与 ${p.club} 的最后一轮谈判 —— 再谈不拢，这笔交易在本局内永久作废（` +
           `同一局里这条通道不会再打开，不是"改天再来"）。`;
    // 光说"要么加价"不够操作。实测（.workbuddy/lastround-rescue.mjs）：
    //   第 5 轮只加"原要价的 1%"         → 14/19，失手的 5 个报价都低于成交门槛
    //   第 5 轮报到【对方当前要价】      → 19/19，实付 = 原要价的 76.6%
    //   第 5 轮报到【估值中心】          → 19/19，但实付更高（原要价的 78.0%），
    //                                      而且估值中心只是"恰好"够高，不是确定性动作
    // 所以给出的止损动作必须是"报到当前要价"这一类确定性动作。
    //
    // ⚠️ 「必定成交」必须带限定词：**不勾筹码**才算数。
    //    这一次的教训（真浏览器验证工报的 D3-a）：上一轮我在这里写了"这一步必定成交"，
    //    但两条成交判定（下方 line 784 / 789）都以 `!angry` 为前提，而 angry 有一处来源就是筹码：
    //    line 684 逐筹码掷 c.risk、line 706 overChip（本轮 ≥3 个筹码）再额外掷 45%。
    //    实测（.workbuddy/probe-angry-fullask.mjs，安苏·法蒂，每格 4000 次）：
    //      不勾筹码、报到要价        → 100%（这条承诺只在这个前提下为真）
    //      勾满 5 个筹码、报到要价    → 28.0%，失败全部是"被施压战术激怒"
    //      勾满筹码、报到要价 × 3     → 28.9% —— **加价救不回来**，angry 是先决条件
    //      勾最低风险的 2 个筹码      → 97.8%；勾到第 3 个 → 47.4%
    //      全池 66 名 ≥3 筹码的球员   → 17.9%~52%，平均 39.6%
    //    而末轮一次不成交就 _walked 永久出局，叠筹码省下的折扣通常还是 0（已顶 30% 上限）——
    //    等于用"六成概率永久丢人"去换"一分钱不省"。所以限定词不是免责话术，是必须给的操作信息。
    // 刻意**不写**"报当前要价的 92% 就行" —— 那个门槛常数（0.9164）玩家可以自己试出来，
    // 但不该由系统白送：白送之后每一轮都会退化成按计算器。
    //
    // ⚠️ 2026-09-22：下面这句原写"末轮勾筹码会把这张保单作废"，是**一刀切** —— 它顺手把白赚的那份也禁掉了。
    //    angry 只可能来自筹码（本文件里只有两处来源：逐筹码掷 c.risk、overChip 需 ≥3 个），
    //    而 addon（附加大额浮动条款，power 0.09）的 risk 是 **0.0** ⟹ 挂上去根本不掷翻脸，纯赚。
    //    成因：筹码只保它被打出的那一轮（见上面 plan.list.forEach 那三行，报价被拒也照样消耗），
    //    所以**牌会先于成交就打完** —— 而照推荐报价走，成交落在第 3 轮左右，不在第 1、2 轮。
    //    实测（.workbuddy/probe-chip-timing.mjs，阿森纳视角 150 名可谈球员，连跑 3 次验稳定）：
    //      · 未考察口径（只有 cash/addon 两张牌 → maxRound 3）：
    //          不勾筹码         → 成交 143~144，B=126/A=16，平均实付 = 身价的 85.5%
    //          每轮都挂最强筹码  → 与上一行**逐字节相同**（同一次运行内完全一致）⟹ 两张牌全烧在
    //                             没成交的前两轮，第 3 轮无牌可用
    //          第 3 轮才挂 addon → 成交 143~144（±1 是噪声，不是"变少"），A=111~112 / **S=30**，77.7%
    //      · 已考察口径（医疗+访谈 → 5 张牌 → maxRound 5）：
    //          成交仍在第 3 轮（144/150），**不是末轮**（末轮成交只占 1%）—— 5 张牌时"每轮都勾"
    //          反而有效（第 3 轮还剩一张），而"只在末轮勾"完全落空。同一个机制，两种表象。
    //      ⟹ 对外文案的正确说法是"留到**成交那一轮**（照推荐走约第 3 轮）"，不是"留到末轮"。
    //         写成"末轮"只在 maxRound 恰好等于 3 时才对 —— 那是巧合，不是机制。
    //    ⚠️ "第 3 轮"这个数随 CONVERGE_STEP / TUNING.concede 变；界面写的是"第 3 轮前后"，
    //       给漂移留了余地，而 pricing-test 有断言钉住"照推荐走时成交轮次 = 3"，改了会报红。
    //    这就是用户 2026-09-21 报的「一直按推荐报价只能得 B」「勾筹码也只能得 B」。
    msg += ` 最稳的止损是报价到对方当前报价 £${n.currentAsk}m【并且风险筹码一个都别勾】，` +
    `或直接点「接受对方报价」（它不走筹码）—— 这两个动作必定成交，也都花 ${WINDOW.daysPerOffer} 天。` +
           ` ⚠️ 末轮勾【有风险的】筹码会把这张保单作废：每个筹码的翻脸判定都排在成交判定之前，一旦翻脸报价再高也不认` +
           `（高风险筹码翻脸概率高达 34%），而末轮一次不成就永久出局。` +
           `零风险的「附加大额浮动条款」(9%) 是例外 —— 它不掷翻脸，只要还没用掉，挂在报价上就是白赚的 9%` +
           `（筹码只保打出它的那一轮，提前打掉才是白扔）。` +
           `想再压也可以，但他不会无限让步：只抬一点点的话，` +
           `很可能还是够不到成交线，然后这条路就永久关了。`;
  }

  // ⚠️ 只能在"报价没成交"的路径上自增 —— 成交那条 return 在上面（`if (accepted) { ... }`），
  //    根本走不到这里。这是**故意**的，不是漏写：`completeSigning` 把 `n.round` 原样记进
  //    `S.signed[].round`（"你用了第几轮"），首轮成交必须读作 round 1。
  //    若哪天"顺手补齐"把 `n.round++` 提到成交 return 之前/之上，首轮成交会变成 round 2，
  //    结算面板与实际轮次对不上。
  n.round++;

  // ⏱️ 现行规则（2026-09-20 用户拍板）：**每一次报价都消耗 WINDOW.daysPerOffer 天，成交那次也一样**。
  // 计时入口只有一个 —— 在上方 `if (accepted)` 之前的那一处 `consumeDays(...)`（全函数唯一一行），
  // 成交与未成交走的是同一行代码。这里只把"这次报价是否把窗口关上了"拼进 msg，
  // 位置留在末轮提示文案之后，与改动前的拼接顺序一致。
  msg += closedNote;

  // 窗口在这次报价中被关上也不要紧 —— 已开着的谈判/已谈成的签约还能走完：
  // `completeSigning` 不判 `windowOpen()`（调用点是 app.js「正式报价」按钮与下方 acceptAsk），
  // 所以"关窗后仍能完成已谈成的签约"；关的只是"开新谈判"和"再报价"。
  // 相应地，`n.round++` 留在"未成交"路径上：成交那一次不占"下一轮"，也没机会再报一次。

  // 破裂判定
  if (n.patience <= 0) {
    p._walked = true;
    S.walkAways++;
    msg += ` ⚠️ 对方失去耐心，谈判破裂，${p.club} 拒绝再谈。`;
    S.phase = 'scout';
    log(msg, 'bad');
    return { ok: true, accepted: false, broken: true, msg, rec };
  }
  if (n.round > n.maxRound) {
    p._walked = true;
    S.walkAways++;
    msg += ` ⚠️ 谈判轮数耗尽，这笔交易没能完成 —— 你在这名球员身上用光了全部 ${n.maxRound} 轮，` +
           `${p.club} 不会再给你机会了。`;
    S.phase = 'scout';
    log(msg, 'bad');
    return { ok: true, accepted: false, broken: true, msg, rec };
  }

  log(msg, 'info');
  return { ok: true, accepted: false, msg, rec, ask: n.currentAsk };
}

// 接受对方当前要价
// `how` 由调用方给（UI 想区分"勾了筹码但不用"这种情况），默认是标准文案。
// ⚠️ 这里是「报出对方要价」这条路的**唯一**入口 —— app.js 的「接受要价」按钮必须走它，
//    不能自己调 completeSigning，否则时间成本与 `how` 记录都会分叉成两套口径。
export function acceptAsk(playerId, how = '接受了对方报价') {
  const p = PLAYERS.find(x => x.id === playerId);
  const n = p._negotiation;
  if (!n) return { ok: false, msg: '尚未开始谈判' };
  if (!windowOpen()) return { ok: false, msg: '转会窗已关闭，这笔交易来不及了。' };
  const fee = n.currentAsk;
  // 2026-09-22：转会费谈成后进【个人条款】阶段，不再直接签约。
  const res = beginTerms(p, fee, how);
  // 「接受要价」与"报到对方要价"在玩法上等价（末轮提示把两者并列），时间成本也必须一样。
  // 计时放在转会费谈成之后：报价被对方接受却没谈成个人条款时，这两天照样该花
  // （转会费那次谈判确实发生了）—— 但**条款阶段谈崩不再重复扣**，它自己按 daysPerOffer 扣。
  if (res.ok) {
    const t = consumeDays(WINDOW.daysPerOffer);
    if (t.closed) res.msg += ' ⏰ 转会窗随之关闭。';
  }
  return res;
}

// ---------- 个人条款谈判（2026-09-22）----------
// 年龄档 → 年限偏好。1 = 年轻（想留退路，要短约）/ 2 = 当打 / 3 = 老将（要保障，要长约）
export function termsTier(p) { return p.age <= 23 ? 1 : p.age >= 29 ? 3 : 2; }

// 他在这三样上的首轮要求（界面可见）与底线（只给引擎判，**不给玩家看**）。纯函数、不落盘。
// ⚠️ 违约金（2026-09-22 用户拍板「以现实为标准」）：**没有真实解约金（p.release）的人没有这一项**
//    —— limits.clause 为 null，条款桌只剩周薪与年限。现实里英超全联赛只有 4 人有条款、
//    MLS 干脆禁止；西班牙法律强制每人都有，所以池内真实条款集中在西甲（见 data.js 的 release 字段）。
export function termsLimits(p) {
  const t = termsTier(p);
  return {
    wage: { ask: Math.round(p.wage * TERMS.wageAskMult), floor: Math.round(p.wage * TERMS.wageFloorMult) },
    years: { ask: TERMS.yearsAsk[t], floor: TERMS.yearsMax[t] },
    clause: p.release != null
      ? {
          ask: Math.round(p.release * TERMS.clauseAskMult * 2) / 2,
          floor: Math.round(p.release * TERMS.clauseFloorMult * 2) / 2,
        }
      : null,
  };
}

export const TERMS_KEYS = ['wage', 'years', 'clause'];
// 这个人的条款桌上有哪几项 —— 没有真实解约金的人没有违约金一项。**别直接用 TERMS_KEYS**：
// 那是全集；迭代条款项一律走这里，否则无条款的人会被塞进一个不存在的违约金谈判。
export function termKeys(p) {
  return p.release != null ? TERMS_KEYS : TERMS_KEYS.filter(k => k !== 'clause');
}

// ---------- 租借（2026-09-23）—— 与条款桌共用标尺，只有"桌上有什么、怎么落笔"不同 ----------

// 租借资格（2026-09-25 用户拍板「所有球员都可以租借」）。
// 原先这里有一道"外租稀缺门"：年龄 ≤21 / ≥30 / 合同剩 ≤1 年 三选一，不满足就谈都不让谈。
// 现在**没有这道门了** —— 谁都谈得上。**这是拍板结果，不是漏写**：
// 别再把"某类球员不可租"的判据加回来（要加先拍板）。
// 拦人的是桌上那几样真代价：非新星必须接受买断金（floor 0.8×身价）、pct/spell 各自的底线、
// `maxLoanedIn` 人头上限、以及落笔时的 wageRoom 检查。
// ⚠️ 留白说明：`loanable()` 这个唯一出口也一并删了 —— 恒真的函数是"抽象谎言"，
// 留着只会让人以为还有一道门在读它。UI 与引擎两侧的调用点都已摘掉。

// 租借桌固定三项。⚠️ 与 termKeys 的区别：**这里不做键裁剪** ——
// 「要不要买断」由 buyout 的取值表达（0 = 纯租借），不是把这一项从桌上拿掉。
// 做成"含买断 / 不含买断"两套键，就得为布尔项另写一套判定（第二处真值源）。
export const LOAN_KEYS = ['pct', 'spell', 'buyout'];

// 「冗员」还是「新星」—— 决定他的两条底线（薪比 / 买断金）。
// 年轻 = 俱乐部还想留人（薪比底线高、且接受纯租借）；其余 = 想脱手（底线低、要求买断）。
export function loanIdle(p) { return !(p.age <= LOAN.youngAge); }

// 他在租借三项上的首轮要求（界面可见）与底线（只给引擎判，**不给玩家看**）。纯函数、不落盘。
export function loanLimits(p) {
  const idle = loanIdle(p);
  const a = p.askPrice;
  return {
    pct: { ask: LOAN.pctAsk, floor: idle ? LOAN.pctFloorIdle : LOAN.pctFloorProspect },
    spell: { ask: LOAN.spellAsk, floor: LOAN.spellFloor },
    buyout: {
      ask: Math.round(a * LOAN.buyoutAskMult * 2) / 2,
      floor: Math.round(a * (idle ? LOAN.buyoutFloorMult : LOAN.buyoutFloorProspect) * 2) / 2,
    },
  };
}

// 租借占用多少 wageRoom。**唯一出口** —— 进桌的门、成交、买断退还三处必须读同一个数，
// 各算一遍迟早分叉（这个项目已经栽过三次"两套口径"）。
// 半赛季按 halfSpellCost 打折：只承担半个赛季的薪水，那正是"选半赛季"换来的好处。
export function loanWageCost(p, pct, spell) {
  return Math.round(p.wage * pct / 100 * (spell ? 1 : LOAN.halfSpellCost));
}

export const TERM_LABEL = {
  wage: '周薪', years: '合同时长', clause: '违约金',
  // 租借桌（2026-09-23）：键名与条款桌不重合，所以共用一张表 —— 多开一张迟早分叉
  pct: '承担薪水比例', spell: '租期', buyout: '买断金',
};
// 显示用格式。**UI 与引擎共用** —— 各写一份迟早分叉成两套口径。
export function fmtTerm(k, v) {
  if (k === 'wage') return `£${(+v).toFixed(0)}k/周`;
  if (k === 'years') return `${(+v).toFixed(+v % 1 ? 2 : 0)} 年`;
  if (k === 'pct') return `承担 ${(+v).toFixed(0)}%`;
  // 租期是二值（1 = 一赛季 / 0 = 半赛季），别显示成 "1 赛季 / 0 赛季"
  if (k === 'spell') return (+v) >= 0.5 ? '一赛季' : '半赛季';
  // 买断金 0 = 纯租借，显示成 "£0.0m" 是自相矛盾的文案
  if (k === 'buyout') return (+v) > 0 ? `£${(+v).toFixed(1)}m` : '不含买断';
  return `£${(+v).toFixed(1)}m`;
}

// 每个谈判项的取整/合法化规则。合同桌与租借桌共用这一张表 —— 判定循环只认 `NORM[k]`。
// ⚠️ 同一张表里各键的上下限**刻意不同**：违约金不许是 0（现实条款没有"零违约金"），
//    而买断金 0 是合法取值（= 纯租借）。别为了"统一"把它们合成一个函数。
const NORM = {
  wage: v => Math.max(1, Math.round(v)),
  years: v => Math.max(1, Math.round(v)),
  clause: v => Math.max(0.5, Math.round(v * 2) / 2),
  pct: v => Math.max(0, Math.min(100, Math.round(v))),
  spell: v => (+v >= 0.5 ? 1 : 0),
  buyout: v => Math.max(0, Math.round(v * 2) / 2),
};

// **二值键**：只有两档、没有"中间状态"的谈判项。它们不能参与连续插值（见 makeTermsOffer 里那段）。
// ⚠️ 这份清单**必须与上面 `NORM` 各键的语义一致** —— 判断依据是"这个量的合法取值是不是只有两个"。
//    目前只有 `spell`（一赛季 / 半赛季）。`buyout` 虽然常常是 0 或某个数，但它是连续量
//    （报 0.5×身价 是一个真实立场），不能算二值。`years` 是整数但有三档以上（按年龄档），同理。
export const BINARY_KEYS = new Set(['spell']);
const isBinaryKey = k => BINARY_KEYS.has(k);

// 把一组数值折算到同一条 0~1 标尺：0 = 他的首轮要求，1 = 他的底线。一个式子覆盖所有方向
// （双方各自"想要哪边"已经体现在 ask/floor 的取值里，标尺本身不需要知道方向）。
// ⚠️ 遍历 `Object.keys(limits)` 而不是某个硬编码键清单 —— 条款桌与租借桌的键完全不同，
//    写死清单就得维护第二份"这桌上有什么"的真值源（`if (!limits[k]) continue` 已经处理缺项）。
export function termsProgress(limits, vals) {
  const out = {};
  for (const k of Object.keys(limits)) {
    if (!limits[k]) continue;               // 这个人没有的项（无真实解约金 → clause: null）不进标尺
    const a = limits[k].ask, f = limits[k].floor;
    out[k] = Math.abs(f - a) < 1e-9 ? 1 : (a - vals[k]) / (a - f);
  }
  return out;
}

// 有一笔个人条款谈判挂着时，会写 S.terms 的两条旁路都要拦：beginNegotiation（另开一笔）
// 与 payClause（付违约金买别人）。它们最终都会走 completeSigning，而 completeSigning
// 会把 S.terms 清成 null —— 那笔已经谈定的转会费就无声消失了，玩家只会觉得"怎么没了"。
// 文案只在这里写一份（两处各写一遍迟早分叉）。
function termsPendingBlock() {
  if (!S.terms) return null;
  const pend = PLAYERS.find(x => x.id === S.terms.playerId);
  const who = pend ? pend.cn : '一名球员';
  // 合同桌那半句文案被 verify-terms / playthrough 钉着（`/先把他的个人条款谈完/`），别顺手改；
  // 租借桌是另一张桌子 —— 说"转会费"会把玩家指去找一个不存在的数（租借压根没有转会费）。
  return { ok: false, msg: S.terms.kind === 'loan'
    ? `你已经和 ${who} 开着租借桌，先把租借条件谈完（入口在顶栏）。`
    : `你已经和 ${who} 谈定了转会费，先把他的个人条款谈完（入口在顶栏）。` };
}

// 进入个人条款阶段。fee / how 必须显式传进来 —— 此时 S.deal 还指着转会费那份谈判对象，两者不能混。
export function beginTerms(p, fee, how, kind = 'contract') {
  const isLoan = kind === 'loan';
  // 桌型只决定两件事：**桌上有什么**（limits/keys）与**落笔时走哪个出口**。
  // 判定循环（逐轮 concede / 锁定 / 耐心 / 压过头）完全不知道桌型的存在 —— 这是复用的前提。
  const limits = isLoan ? loanLimits(p) : termsLimits(p);
  const tk = isLoan ? LOAN_KEYS : termKeys(p);
  // —— 两道「进不去的门」。防的是软锁，不是记账 ——
  // 为什么必须拦在这里：转会费一旦谈定，条款阶段就没有「改报转会费」这个动作了 ——
  // 玩家只能一路谈到最后，然后收到一句「预算不足」，而那时三样条款已经全部锁死，
  // 既改不动也退不回谈判桌（唯一的出口是放弃，那会把整笔转会费谈判一起作废）。
  // 用现在的账拦在最前面，玩家还留在转会费谈判桌上，可以改报一个更低的数字。
  // ⚠️ 预算判据与 completeSigning 逐字相同（`budgetUsed + fee > budget`），只是提前一步；
  //    周薪这里比的是**他的底线**（他能接受的最低值）—— 连底线都装不下才是真没救，
  //    装得下就放他进来谈（谈高了 completeSigning 还会再拦一次，见 wageRoom 那条）。
  //    ⚠️ 条款阶段的 daysPerOffer 会触发周界钩子，你的球员可能被 AI 买走，
  //       所以 budgetUsed / wageRoom 只会往**宽**的方向变 —— 现在装得下，之后也装得下。
  if (S.budgetUsed + fee > S.budget) {
    return { ok: false, msg: `预算不足：谈定的转会费 £${(+fee).toFixed(1)}m 超出你的剩余预算（£${(S.budget - S.budgetUsed).toFixed(1)}m）—— 这笔交易签不下来，改报一个更低的数字。` };
  }
  if (isLoan) {
    // 租借不花转会费（fee 恒为 0，上面那道门天然通过），要拦的是薪资空间。
    // 判据同构于合同桌那句"连他的底线都装不下才是真没救"，只是租借的最有利落点是
    // 【最低薪比 + 半赛季】的组合 —— 按 `loanWageCost` 唯一出口算，不在这里另写一份乘式。
    const minCost = loanWageCost(p, limits.pct.floor, LOAN.spellFloor);
    if (minCost > S.wageRoom) {
      return { ok: false, msg: `薪资空间不足：就算他只让你承担 ${limits.pct.floor}% 的薪水、还只租半赛季，也要占 £${minCost}k/周，而你的空间只剩 £${S.wageRoom}k/周 —— 先卖人腾空间，或者换个人。` };
    }
  } else if (limits.wage.floor > S.wageRoom) {
    return { ok: false, msg: `薪资空间不足：他的周薪要求是 £${limits.wage.ask}k/周，而你的空间只剩 £${S.wageRoom}k/周 —— 就算一路压到他能接受的最低值也装不下，先卖人腾空间，或者换个人。` };
  }
  S.terms = {
    kind,
    playerId: p.id, fee, how, round: 1,
    patience: TERMS.patience,
    limits,
    keys: tk,
    // 租借与合同的出价节奏各自登记（LOAN.daysPerOffer / TERMS.daysPerOffer），
    // 存进状态里，判定循环就不用再判桌型
    days: isLoan ? LOAN.daysPerOffer : TERMS.daysPerOffer,
    cur: Object.fromEntries(tk.map(k => [k, limits[k].ask])),   // 他当前的口风
    demand: null,                                  // 你的现行要求（首轮结束才有值）
    done: {},                                      // 每一项谈成时的落点
    settled: Object.fromEntries(tk.map(k => [k, false])),
  };
  S.phase = 'terms';
  // ⚠️ 桌上那一名球员必须在这里一起落定。合同桌那条路由 acceptAsk 带过来（S.activePlayer 早就是 p），
  //    但**租借桌没有转会费那一环** —— beginLoan 直接进这里，不写就等于让界面去读上一位球员
  //    （renderTerms 开头 `if (!p || !T) return renderScout()`，表现是"点了租借，页面回球探室"）。
  //    2026-09-23 由 artifact-ui-check 的租借段抓出来。
  S.activePlayer = p;
  if (isLoan) {
    // ⚠️ 这两句进**玩家可见的日志**：租借桌上要说的机制与合同桌不同（三项、以及"0 = 纯租借"），
    //    所以文案分桌写。改之前先想清楚它会出现在哪。
    log(`🤝 ${p.club} 同意把 ${p.cn} 租给你 —— 现在谈租借条件。`, 'info');
    log(`三项各有底线、**不能互换**：承担薪水比例往下压、租期往短压、买断金往下压。` +
        `**买断金填 0 = 纯租借**（他未必肯，能不能成就看他的底线了）。` +
        `压得越狠他耐心掉得越快（现 ${TERMS.patience}/100）。`, 'hint');
  } else {
    // ⚠️ 同理：这两句也进玩家可见的日志，里面不能有他的首轮要求 ——
    //    2026-09-23 用户拍板「不要显示对方要价，只展示球员当前薪资」。要价只能从条款桌上
    //    "他现在的口风"里露（那是谈判机制本身）。
    log(`⚖️ ${p.club} 接受了 £${(+fee).toFixed(1)}m 的转会费 —— 现在轮到 ${p.cn} 本人谈个人条款。`, 'info');
    log(`各项有底线、**不能互换**：周薪往下压、合同往长压${limits.clause ? '、违约金往高压' : ''}，` +
        `压得越狠他耐心掉得越快（现 ${TERMS.patience}/100）。` +
        (limits.clause ? '' : '（他现实合同里没有解约金条款，这一项没法谈。）'), 'hint');
  }
  return { ok: true, msg: isLoan ? '转入租借条件谈判' : '转入个人条款谈判', terms: S.terms };
}

// 开一张租借桌。**不走转会费谈判** —— 租借没有转会费，四项（薪比 / 租期 / 买断 / 买断金）一次在桌上谈。
// 与 beginNegotiation 一样收在引擎的**唯一入口**上：桌上已经有这张桌子就接着谈，不重建
// （否则从球探室重进一次就能把轮次与耐心刷回去 —— 那是 2026-09-23 修掉的那类漏洞）。
export function beginLoan(playerId) {
  const p = PLAYERS.find(x => x.id === playerId);
  if (!p) return { ok: false, msg: '无效球员' };
  if (!windowOpen()) return { ok: false, msg: '转会窗已关闭。' };

  // 桌上已经摆着同一个人的租借桌 → 接着谈。放在所有拒绝判据之前：重进不该被自己的桌子拦住。
  if (S.terms && S.terms.kind === 'loan' && S.terms.playerId === p.id) {
    S.activePlayer = p;
    S.phase = 'terms';
    log(`你回到与 ${p.club} 的租借谈判 —— 第 ${S.terms.round} 轮，耐心 ${S.terms.patience}/100。`, 'info');
    return { ok: true, resumed: true };
  }

  // 你走开过几次，对方就记得几次 —— 与 beginNegotiation 同一常数、同一语义。
  // 租借没有转会费谈判那一环，这道终止条件必须在这里也开一次，否则「放弃 → 重开」没有上限。
  const abandons = p._abandonCount || 0;
  if (abandons >= MAX_ABANDONS) {
    p._walked = true;
    S.walkAways++;
    log(`${p.club} 不再接你的电话 —— 租借这件事你已经中断过 ${abandons} 次。`, 'bad');
    return { ok: false, msg: `${p.club} 拒绝再谈。你已经中断过 ${abandons} 次，对方认为你在浪费时间。` };
  }

  const blk = termsPendingBlock();
  if (blk) return blk;
  // 2026-09-25 起无"可租性"判据 —— 所有球员都进得了这张桌（见文件里 loanable 那段留白说明）。
  if (p._available === false) return { ok: false, msg: `${p.cn} 现在不在可交易名单里。` };
  if (p._loaned || p._signed || p._walked || p._traded || p._sold) {
    return { ok: false, msg: `${p.cn} 在这个窗口里已经有归属了。` };
  }
  if (S.loanedIn.length >= LOAN.maxLoanedIn) {
    return { ok: false, msg: `一个窗口最多同时租入 ${LOAN.maxLoanedIn} 人 —— 你先送走一个再谈。` };
  }
  return beginTerms(p, 0, '租借', 'loan');
}

// 租借落笔。**不是签约**：不花钱、不占预算、人还是人家的 —— 所以不能走 completeSigning
// （那会凭空产生一笔 fee=0 的 signed 记录，还会把 wageRoom 按全额合同扣）。
function completeLoan(p, agreed, how) {
  const wageCost = loanWageCost(p, agreed.pct, agreed.spell);
  if (wageCost > S.wageRoom) {
    log(`薪资空间不足：这笔租借要占 £${wageCost}k/周，你只剩 £${S.wageRoom}k/周。`, 'bad');
    return { ok: false, msg: '薪资空间不足。' };
  }
  p._loaned = true;
  p._available = false;   // 复用现有过滤：所有"可购买 / 可谈判"名单都看这个字段
  S.wageRoom = +(S.wageRoom - wageCost).toFixed(1);
  S.loanedIn.push({
    id: p.id, name: p.cn, club: p.club, pct: agreed.pct, spell: agreed.spell,
    buyout: agreed.buyout, wageCost, day: S.day, how,
  });
  S.terms = null;
  S.phase = 'scout';
  S.activePlayer = null;

  const spellTxt = agreed.spell ? '一赛季' : '半赛季';
  log(`✅ 租借谈成：${p.cn} 从 ${p.club} 租借加盟 ${S.team.name}（${spellTxt}），` +
      `你承担他 ${agreed.pct}% 的薪水 —— 占用 £${wageCost}k/周，还剩 £${S.wageRoom}k/周。` +
      (agreed.buyout > 0
        ? `租约含买断选项：£${agreed.buyout.toFixed(1)}m —— 租借期内你随时可在「我的阵容」里行使（${how}）。`
        : `这是纯租借，没有买断选项 —— 租期结束他回 ${p.club}（${how}）。`), 'good');
  if (!agreed.spell) {
    log(`⚠️ 半赛季租借：他的关键位置达成只算半个 —— 便宜一半、也少一半。`, 'hint');
  }
  return { ok: true, msg: '租借完成' };
}

// 行使租借买断条款（2026-09-23）。买断 = 一笔真实的买入，所以走 completeSigning，
// **不传 terms** —— 按他的首轮要求签，与 payClause（付违约金强买）**同一条路**：
// "跳过条款谈判"的代价不需要另造机制。买下的人照旧不进 squad()（本窗买进的人不能卖）。
export function exerciseBuyout(playerId) {
  const p = PLAYERS.find(x => x.id === playerId);
  if (!p) return { ok: false, msg: '无效球员' };
  const rec = S.loanedIn.find(l => l.id === p.id);
  if (!rec) return { ok: false, msg: `${p.cn} 不是你在这个窗口租进来的球员。` };
  if (!(rec.buyout > 0)) return { ok: false, msg: `这笔租借是纯租借，没有买断选项 —— 租期结束他会回 ${p.club}。` };
  if (!windowOpen()) return { ok: false, msg: '转会窗已关闭，来不及了。' };
  { const blk = termsPendingBlock(); if (blk) return blk; }

  // ⚠️ 先退租借占用的薪资空间，再拿退还后的数当判定基准。
  //    不退的话新合同的周薪会撞上他自己那笔租借占用，报一次假的"薪资不足"。
  //    两道预检与 completeSigning 里那两道**逐字同式**（只是提前一步给具体数字），
  //    真记账的权威仍在 completeSigning，不在这里重记一次。
  const wageRoomNow = +(S.wageRoom + rec.wageCost).toFixed(1);
  const askWage = termsLimits(p).wage.ask;
  if (S.budgetUsed + rec.buyout > S.budget) {
    return { ok: false, msg: `预算不足：买断金 £${rec.buyout.toFixed(1)}m，你只剩 £${(S.budget - S.budgetUsed).toFixed(1)}m。` };
  }
  if (askWage > wageRoomNow) {
    return { ok: false, msg: `薪资空间不足：买断后他按新合同计 £${askWage}k/周 —— 退还租借占用的 £${rec.wageCost}k 之后你也只有 £${wageRoomNow}k/周。先卖人腾空间。` };
  }

  S.wageRoom = wageRoomNow;
  S.loanedIn = S.loanedIn.filter(l => l.id !== p.id);
  p._loaned = false;    // 他不再是你"租来的"，而是你"买下的"（completeSigning 会置 _signed）
  log(`💼 你行使了租借买断条款：£${rec.buyout.toFixed(1)}m 把 ${p.cn} 从 ${p.club} 正式买下` +
      `（退还租借占用的 £${rec.wageCost}k/周，改按他的合同计）。`, 'good');

  const res = completeSigning(p, rec.buyout, '行使租借买断条款');
  if (res.ok) {
    const t = consumeDays(SELL.clauseDays);
    if (t.closed) res.msg += ' ⏰ 转会窗随之关闭。';
  }
  return res;
}

/**
 * 个人条款出价。demand = { wage, years, clause }。已谈成的项自动锁定（重新提交也改不动）。
 * @returns { ok, msg, patience, newly?, settled?, agreed?, signed?, walked? }
 *   agreed = 谈成时最终落笔的三样条款；状态本身始终读 S.terms（成交/谈崩后为 null）
 */
export function makeTermsOffer(playerId, demand = {}) {
  const T = S.terms;
  const p = PLAYERS.find(x => x.id === playerId);
  if (!p || !T || T.playerId !== playerId) return { ok: false, msg: '现在没有正在进行的个人条款谈判' };
  if (!windowOpen()) return { ok: false, msg: '转会窗已关闭，这笔交易来不及了。' };
  // 合同桌的前置：转会费那条谈判必须还在 —— 它一没，这笔签约就作废了。
  // ⚠️ 租借桌**没有** `_negotiation`（它压根不走转会费谈判那一环），所以这道门必须按桌型开：
  //    漏判的话租借桌从第 2 轮起一律报"交易作废"（2026-09-23 由 probe-loan 抓出来）。
  if (T.kind !== 'loan' && (p._negotiation === null || p._negotiation === undefined)) {
    return { ok: false, msg: '转会费那条谈判已经不在了 —— 这笔交易作废。' };
  }

  const L = T.limits, firstRound = T.round === 1, tk = T.keys;
  // 体检 + 取整：规则见模块级 NORM（合同桌与租借桌共用一张表）。
  // 缺项沿用上一轮的要求（首轮没有则用他当前的口风）。
  const d = {};
  for (const k of tk) {
    const raw = T.settled[k] ? T.demand[k] : demand[k];
    const v = Number(raw);
    d[k] = isFinite(v) ? NORM[k](v) : (T.demand ? T.demand[k] : T.cur[k]);
  }
  for (const k of tk) if (T.settled[k]) d[k] = T.demand[k];   // 锁定的项一律用当初谈成的值
  T.demand = d;

  const u = termsProgress(L, d);            // 你的要求推进到了哪（0 = 他的首轮要求，1 = 他的底线）
  const costKeys = tk.filter(k => !T.settled[k]);

  // 他往你的要求挪一步（不会越过自己的底线；你退让他就不动）
  // ⚠️ **二值项（spell）只跳档、不做连续插值** —— 它只有"一赛季/半赛季"两档，线性挪步会造出
  //    0.75 / 0.56 / 0.42 这种没有意义的中间值，而界面把它投影回两档显示 ⟹ 玩家看到的是
  //    "他口风一直写一赛季"（其实已经挪到 0.51）、然后某一轮**突然**跳成"半赛季"（0.49），
  //    看起来像他随机反悔。实测：玩家报 0.2 压租期，界面连着两轮显示"一赛季"、第三轮才变。
  //    判定与落笔读的都是 `NORM.spell`（0/1），中间值对结果零影响 —— 纯显示噪声。
  //    处置：二值项**直接跳到我方要求那一档**（等价于插值的极限），但**至少要谈够一轮**才放行 ——
  //    否则首轮就能同时锁掉三样，等于把"压租期要花时间"这个代价抹掉。判据用 `T.round`，
  //    与 §"首轮只有照他开口的给能当场成交"同一条时间线。
  //    ⚠️ 别把它从 costKeys 里摘出去：那样 `v` 与耐心都少算一项，等于偷偷改了平衡。
  for (const k of costKeys) {
    const f = L[k].floor;
    const target = u[k] <= 0 ? T.cur[k] : (u[k] > 1 ? f : d[k]);
    if (isBinaryKey(k)) {
      // 首轮不跳档（他要的就是他开口的；玩家报同一档时 target === cur，天然不动）。
      // ⚠️ 首轮用 `NORM[k]` 归一（0.75 → 一赛季），**别用 Math.round** —— 0.4 会被四舍五入成 0、
      //    首轮就跳档，等于把"压租期要花一轮"抹掉。
      T.cur[k] = firstRound ? NORM[k](T.cur[k] + (target - T.cur[k]) * TERMS.concede) : target;
    } else {
      T.cur[k] = +(T.cur[k] + (target - T.cur[k]) * TERMS.concede).toFixed(2);
    }
  }
  const v = termsProgress(L, T.cur);        // 他挪到了哪

  // 压过头（越过他的底线）会被顶回来：那项不可能谈成，还白扣耐心 —— 他要的是底线以内的数
  const insult = costKeys.some(k => u[k] > 1 + 1e-9);

  // 锁定判定。首轮除"照他要的签"（u ≤ 0）外一律不成交 —— 与转会费谈判的 `!firstRound` 同理。
  const newly = [];
  let roomBlock = 0;   // 周薪谈成了、但薪资空间装不下（见下）。只为给玩家一句明确的解释。
  for (const k of costKeys) {
    const ok = u[k] <= 0
      ? true
      : (!firstRound && u[k] <= 1 + 1e-9 && v[k] >= u[k] - TERMS.tol);
    if (!ok) continue;
    // 落点：你退让了就用他当前的口风（你不会真的给得比他开口更多），否则就是你要的数
    const land = u[k] <= 0 ? T.cur[k] : d[k];
    // ⚠️ 薪资空间装不下的周薪**不算谈成**。不拦的话会一路锁死三样、最后在 completeSigning
    //    报「薪资空间不足」—— 而那时周薪已经锁定、再也压不动，玩家只能放弃整笔交易。
    //    判据与 completeSigning 里 `wage > S.wageRoom` 同一个（这里比的是即将落笔的那个值）。
    if (k === 'wage' && NORM.wage(land) > S.wageRoom) { roomBlock = NORM.wage(land); continue; }
    T.settled[k] = true;
    T.done[k] = land;
    newly.push(k);
  }

  // 耐心：压得越狠掉得越快；三样取平均（已谈成的不再收费）
  const mean = costKeys.length
    ? costKeys.reduce((a, k) => a + Math.min(u[k], 1), 0) / costKeys.length
    : 0;
  const cost = TERMS.patienceBase + TERMS.patiencePerPressure * mean + (insult ? TERMS.insultPatience : 0);
  T.patience = Math.max(0, Math.round(T.patience - cost));

  const t = consumeDays(T.days);
  const closedNote = t.closed ? ' ⏰ 转会窗在这次出价后关闭了。' : '';

  // —— 全部谈成 → 落笔。出口按桌型分派 ——
  // ⚠️ 租借**不进 completeSigning**：它既不花钱（没有转会费）、也不签合同（人还是人家的）。
  //    两条出口各自单一，别为了"统一"把租借硬塞进签约口（那会凭空产生一笔 fee=0 的 signed 记录）。
  if (tk.every(k => T.settled[k])) {
    const agreed = Object.fromEntries(tk.map(k => [k, NORM[k](T.done[k])]));
    if (T.kind === 'loan') {
      const res = completeLoan(p, agreed, T.how);
      return { ok: true, loaned: res.ok, msg: res.msg + closedNote, agreed, patience: T.patience };
    }
    const terms = {
      wage: agreed.wage,
      years: agreed.years,
      clause: tk.includes('clause') ? agreed.clause : null,   // 没这项就没有违约金
    };
    const res = completeSigning(p, T.fee, T.how + '，个人条款谈成', terms);
    if (res.ok) {
      // 只报谈成的条件，不再回述"他开头要的是…"（同上：日志不给看要价）
      log(`个人条款：${tk.map(k => `${TERM_LABEL[k]} ${fmtTerm(k, terms[k])}`).join('、')}。`, 'good');
    }
    return { ok: true, signed: res.ok, msg: res.msg + closedNote, agreed: terms, patience: T.patience, grade: res.grade };
  }

  // —— 耐心归零：他走人，整笔交易作废 ——
  if (T.patience <= 0) {
    p._walked = true;
    S.walkAways++;
    const feeTxt = (+T.fee).toFixed(1);
    S.terms = null;
    S.phase = 'scout'; S.activePlayer = null; S.deal = null;
    log(`⚠️ ${p.cn} 失去了耐心，谈个人条款谈崩了 —— 这笔交易作废：` +
        `与 ${p.club} 谈好的 £${feeTxt}m 转会费白费，预算没花、薪资空间也没占，但这名球员本局内不会再跟你谈。` +
        `（你压得太狠，他一轮掉 ${cost} 点耐心）`, 'bad');
    return { ok: true, walked: true, patience: 0, msg: '对方失去耐心，谈判破裂。' + closedNote };
  }

  T.round++;
  const openTxt = costKeys.filter(k => !T.settled[k])
    .map(k => `${TERM_LABEL[k]} 你报 ${fmtTerm(k, d[k])}`).join('，');
  const doneTxt = newly.length ? ` ✅ 已谈成：${newly.map(k => `${TERM_LABEL[k]} ${fmtTerm(k, T.done[k])}`).join('、')}。` : '';
  const curTxt = tk.map(k => `${TERM_LABEL[k]} ${fmtTerm(k, T.cur[k])}`).join('、');
  const roomTxt = roomBlock
    ? ` ⚠️ 周薪这一项你的薪资空间装不下（£${roomBlock}k/周 ＞ 你剩的 £${S.wageRoom}k/周）—— 它不算谈成：继续压周薪，或者先卖人腾空间。`
    : '';
  const msg = `${p.cn} 听完了你的条件（${openTxt}）。${doneTxt} 他现在的口风：${curTxt}。` +
    roomTxt +
    (insult ? ` ⚠️ 你有条件压过了他的底线，他直接说"这个数没得谈"。` : '') +
    ` 耐心 ${T.patience}/100（这轮掉了 ${cost} 点）。` + closedNote;
  log(msg, newly.length ? 'good' : 'info');
  return { ok: true, msg, newly, settled: { ...T.settled }, patience: T.patience };
}

// 放弃条款 / 租借谈判。走的是和 abandonNegotiation 同一条"你走开过"的记账，不另造口径。
// ⚠️ **这里刻意不清 `S.terms`** —— 交给 abandonNegotiation 统一清：它靠 `S.terms` 判
//    「你确实是开着桌子走开的」，从而计一次中断。提前清掉的话，放弃租借桌会变成零代价
//    （租借没有 `_negotiation`，那道判据会落空）。
export function abandonTerms(playerId) {
  const p = PLAYERS.find(x => x.id === playerId);
  if (!p || !S.terms || S.terms.playerId !== playerId) return { ok: false, msg: '没有正在进行的条款谈判' };
  const isLoan = S.terms.kind === 'loan';
  const fee = +S.terms.fee;
  log(isLoan
    ? `你放弃了对 ${p.cn} 的租借谈判 —— ${p.club} 会记得这次时间浪费。`
    : `你放弃了对 ${p.cn} 的个人条款谈判 —— 与 ${p.club} 谈好的 £${fee.toFixed(1)}m 转会费作废，这笔交易要从头再谈。`, 'bad');
  return abandonNegotiation(playerId);
}

// 完成签约
export function completeSigning(p, fee, how, terms = null) {
  const n = p._negotiation || {};
  // 个人条款（2026-09-22）。`terms = null` 表示**跳过了条款谈判** —— 目前只有"付违约金强买"走这条路，
  // 那就按【他的首轮要求】签：这就是"跳过谈判"的隐含代价（高薪 + 短约 + 低违约金）。
  const L = termsLimits(p);
  const wage = terms ? terms.wage : L.wage.ask;
  const years = terms ? terms.years : L.years.ask;
  // 没有真实解约金的人没有这一项 —— terms=null（付违约金强买）现在只可能发生在有条款的人身上
  // （payClause 已拦），但这里仍按 limits 判而不是按 terms 传没传，保持单一判据。
  const clause = terms ? terms.clause : (L.clause ? L.clause.ask : null);
  // 周薪谈成度：他开价 → 你签下的位置，在"他开价到他的底线"这条标尺上走了多远。结算用它，0~1。
  // ⚠️ 与 makeTermsOffer 里的 `u` 是同一个函数算的 —— 别在这里另写一份折算公式。
  const wageScore = Math.max(0, Math.min(1, termsProgress(L, { wage, years, clause }).wage));
  const amort = +(fee / years).toFixed(1);
  const saving = +(((p.askPrice - fee) / p.askPrice) * 100).toFixed(1);
  const pg = gradePrice(p, fee);

  if (S.budgetUsed + fee > S.budget) {
    log(`预算不足：签下 ${p.cn} 需要 £${fee.toFixed(1)}m，你只剩 £${(S.budget - S.budgetUsed).toFixed(1)}m。`, 'bad');
    return { ok: false, msg: '预算不足。' };
  }
  // 薪资空间（2026-09-21 接线）：wageRoom 是主席给本窗新援的周薪额度，与 budget 同性质。
  // ⚠️ 它不是"总工资 − 现役工资"的余额 —— 阿森纳现役 5 人周薪合计 955k > wageRoom 760，
  //    按余额口径开局就是负数。所以现役球员的周薪不占这个额度，**只有新援占**。
  // ⚠️ 2026-09-22 起这里比的是**谈定的周薪**（terms.wage），不再是数据里写死的 p.wage。
  if (wage > S.wageRoom) {
    log(`薪资空间不足：${p.cn} 要求 £${wage}k/周，你只剩 £${S.wageRoom}k/周 —— ` +
        `卖人腾空间，或者换个便宜点的目标。`, 'bad');
    return { ok: false, msg: '薪资空间不足。' };
  }

  p._signed = true;
  // ⚠️ 签约后把 `_available` 复位（2026-09-25 修）。它的语义是"留在球探名单上"，
  //    **不是"还能买"** —— 能不能再谈由上面的 `_signed` 判，每个入口的第一道守卫就是它。
  //    三条签约入口里两条天然为 true（正常谈判 / 付违约金），只有「租借买断」是例外：
  //    买断前他正被 `completeLoan` 置成 `_available = false`（要从市场上摘掉），买断走的
  //    就是这个出口，于是买下的人永远进不了名单、球探页看不到「已签约」卡
  //    （2026-09-25 fuzz 抓到：DOM=0 而 S.signed=1）。
  //    钉在这里而不是 `exerciseBuyout`：`S.signed.push` 全库只有这一处，约定就该钉在这一处。
  p._available = true;
  // 谈定的违约金是**合同事实**，存到球员对象上；但读它的人仍然只有 releaseClause() 一个口。
  // ⚠️ 这是对"违约金是推导值、不落盘"的有意例外 —— 落的是本局运行时对象，不是 data.js。
  // ⚠️ 2026-09-22 起：没有真实解约金的人签约后**没有违约金**（不落 _negotiatedClause），
  //    releaseClause() 对他返回 null —— 别人也没法用违约金挖他（现实里没条款就没这条快速通道）。
  if (clause != null) p._negotiatedClause = clause;
  p.contractLeft = years;
  S.budgetUsed += fee;
  S.wageRoom = +(S.wageRoom - wage).toFixed(1);
  S.signed.push({
    id: p.id, name: p.cn, fee: +fee.toFixed(1), ask: p.askPrice,
    saving, risk: p.deep.hiddenRisk, amort, wage, wageAsk: L.wage.ask, wageScore, years, clause,
    how, round: n.round || '-',
    grade: pg.grade, gradeLabel: pg.label, gradeTone: pg.tone,
    gradeVerdict: pg.verdict, gradePos: pg.pos,
  });
  S.phase = 'scout';
  S.activePlayer = null;
  S.deal = null;
  S.terms = null;

  // 付违约金买人时 saving 是负数（1.66~1.90× 身价），"节省 -66%" 是自相矛盾的文案。
  // ⚠️ 原注释写「闸门里有钉死这条日志的断言」—— 2026-09-22 全库 grep **查无此事**（无任何闸门
  //    匹配 `成交！` / `年度摊销` / `savingTxt`），是凭印象写的假守卫注释。已删掉这句声明；
  //    文案改了不会被任何闸门拦，**改它要靠人看**（2026-09-22「要价 → 身价」口径统一时改过一次）。
  const savingTxt = saving >= 0 ? `节省 ${saving}%` : `溢价 ${Math.abs(saving)}%`;
  log(`✅ 成交！${p.cn} 以 £${fee.toFixed(1)}m 加盟 ${S.team.name}。相对身价 £${p.askPrice}m ${savingTxt}。（${how}）年度摊销 £${amort}m。`, 'good');
  log(`价格评级：${pg.grade} · ${pg.label} —— ${pg.verdict}`, pg.tone === 'good' ? 'good' : pg.tone === 'bad' ? 'bad' : 'hint');
  log(`个人条款：周薪 £${wage}k/周（他开 £${L.wage.ask}k）、合同 ${years} 年` +
      (clause != null
        ? `、违约金 £${clause.toFixed(1)}m（若被人付违约金挖走，成交价就是这个数）。`
        : '。他现实合同里没有解约金条款，这一项签不了 —— 也没人能靠付条款把他挖走。'), 'hint');
  log(`薪资空间占用 £${wage}k/周，还剩 £${S.wageRoom}k/周。`, 'hint');
  return { ok: true, msg: '签约完成', grade: pg };
}

// 放弃谈判
// 走开是有代价的：卖家会记得你浪费过他的时间。
// 没有这条，"反复重开"就是零成本的 —— 玩家可以一直重开到不翻脸（把筹码刷卡成稳赢），
// 也可以反复用低价试探，把藏着的底价套出来（实测 30 次重开全部成功，平均只要 2.63 次）。
// 代价加大后这两条路都不再划算：每中断一次，再接触时开场价与底价同时 +5%，耐心 -12。
export function abandonNegotiation(playerId) {
  const p = PLAYERS.find(x => x.id === playerId);
  let count = 0;
  // ⚠️ 判据必须把 `S.terms` 也算上：租借**没有**转会费谈判，从租借桌走开时 `p._negotiation` 恒为 null ——
  //    只看它的话「放弃租借桌」就是零代价（不计中断、也就没有次数上限），
  //    "反复开桌把耐心刷回去"这条路又活了（形状与 2026-09-23 修掉的那个漏洞完全相同）。
  if (p._negotiation || S.terms) {
    p._abandonCount = (p._abandonCount || 0) + 1;
    p._negotiation = null;
    count = p._abandonCount;
  }
  S.phase = 'scout';
  S.activePlayer = null;
  S.deal = null;
  S.terms = null;   // 防御：条款阶段直接被中止时也要清干净（abandonTerms 也走这里）
  log(`你中止了与 ${p.club} 关于 ${p.cn} 的谈判。`, 'info');
  if (count) {
    const left = MAX_ABANDONS - count;
    log(`⚠️ ${p.club} 记住了这次中断（第 ${count} 次）。` +
        (left > 0
          ? `再中断 ${left} 次，对方就会彻底拒绝与你谈这笔交易。`
          : `这是最后一次机会了。`), 'hint');
  }
  return { ok: true, abandonCount: count, left: Math.max(0, MAX_ABANDONS - count) };
}

// 推进一周（关窗倒计时）
// ---------- 时间流逝（窗口真实化的核心） ----------
// 所有的时间消耗都走这一个口子：报价 +2 天、医疗评估 +3 天、推进一周 +7 天。
// 每跨过一个 7 天的边界（= 进入新的一周），就做一次"球员被其他队买走"的结算。
// 这样做的原因：如果只有「推进一周」按钮会流失球员，玩家完全可以不点它、
// 靠反复报价磨价 —— 时间又变成摆设。**只要时间在走，池子就该在变浅。**
export function weekOf(day) { return Math.floor((day - 1) / 7) + 1; }

function runAttrition() {
  if (S.phase === 'result' || S.phase === 'select') return 0;
  const active = S.activePlayer;
  const pool = PLAYERS.filter(p => p._available !== false && !p._signed && !p._walked && !p._traded);
  let gone = 0;
  for (const p of pool) {
    // 正在谈判的目标受保护：你已经在跟他谈了，半路被人截胡只会让玩家觉得被抢劫。
    // 代价是"开谈 = 冻结一名球员"，这本身也是一种策略资源（见 README 设计说明）。
    // ⚠️ active 是【球员对象】不是 id 字符串（S.activePlayer = p，见 beginNegotiation），
    //    比较时要用 active.id 而不是 p.id === active —— 后者恒为 false，保护形同虚设。
    //    2026-09-18 +2 天改动把跨周次数放大后，这个 bug 才被 pricing-test 的偶发失败暴露出来。
    if (active && p.id === active.id) continue;
    if (Math.random() < WINDOW.leaveRatePerWeek) {
      p._traded = true;
      p._available = false;      // 复用现有过滤：所有"可购买"名单都看这个字段
      if (p._negotiation) p._negotiation = null;
      gone++;
      S.tradedAway++;
      log(`🔁 ${p.cn} 被其他俱乐部买走，退出了你的候选名单。`, 'bad');
    }
  }
  if (gone) log(`本周市场上少了 ${gone} 名目标（累计 ${S.tradedAway} 人被别队买走）。`, 'hint');
  return gone;
}

// 推进 n 天。返回 { closed } —— closed = 这次推进让窗口到了尽头。
export function consumeDays(n) {
  if (S.phase === 'result') return { closed: true };
  const weekBefore = weekOf(S.day);
  S.day = Math.min(S.maxDay, S.day + n);
  // 过期必须按【天数】判，不能只挂周界钩子（2026-09-23 修）。
  // 原来唯一调用点在下边的 runSellOffers 里，而它只在跨周那一瞬跑一次；可一次报价(+2) /
  // 个人条款(+1) / 医疗评估(+3) 都能在**同一周内**把天数推过 expiresDay —— 那次检查根本不会
  // 发生，报价于是活过截止日，并且 respondOffer 那时不查 expiresDay，点【接受】真的能成交。
  // 现在挂在唯一的 S.day 推进口上（S.day 全仓只有这里和 startGame 赋值），位置在跨周循环之前，
  // 与新报价的生成次序不变（先清旧的、再出新的）。
  expireOffers();
  const weekAfter = weekOf(S.day);
  for (let w = weekBefore + 1; w <= weekAfter; w++) {
    runAttrition();
    runSellOffers();   // 出售侧与市场流失共用这一个周界钩子
  }
  S.week = weekAfter;
  const closed = S.day >= S.maxDay;
  if (closed) log('⏰ 8 月 31 日，转会窗关闭 —— 没谈成的交易就此作废。', 'bad');
  return { closed };
}

export function windowOpen() { return S.day < S.maxDay && S.phase !== 'result'; }

export function advanceWeek() {
  if (!windowOpen()) {
    log('转会窗已经关闭，没有下一周了。', 'bad');
    return S.week;
  }
  consumeDays(7);
  S.scoutPoints = Math.min(S.scoutMax + 4, S.scoutPoints + 2);
  log(`时间推进到第 ${S.day} 天（第 ${S.week} 周）。球探资源补充 +2 点。`, 'hint');
  if (S.day >= S.maxDay) {
    log('⏰ 转会窗即将关闭，只剩最后的机会。', 'bad');
  }
  randomEvent();
  return S.week;
}

// ---------- 出售 / 合同（2026-09-21 新增）----------
// 你的阵容 = 本队现役球员（startGame 里被判成 _available = false 的那批，5~13 人）。
// ⚠️ 本窗**买进**的人不在可卖名单里。不是因为难做，是因为卖掉一个刚买的人会让同一笔交易
//    同时出现在 S.signed（摊销 / 达成度）与 S.sold（卖价评分）两处 —— 双重记账。
//    这条限制写在 squad() 里，UI 也不该给这个入口。

// 违约金（2026-09-22 现实口径重写）：
//   ① 谈定过的新约条款（p._negotiatedClause）优先 —— 那是本局里签下的合同事实；
//   ② 现实合同里的真实解约金（data.js 的 p.release，仅 15 人有，见 merge-release.mjs 头注）；
//   ③ 都没有 → **null = 他没有解约金条款**。现实里英超全联赛只有 4 人有条款、MLS 直接禁止，
//      用户拍板「没有真实值 = 没条款」：没有条款的人付违约金买不动、也没人能这么挖走他。
//   续约抬价（_clauseMult）对 ② 同样生效 —— 续约就是重谈合同，条款可以抬高。
// **纯函数、唯一出口** —— 展示、"付违约金买人"（payClause）、续约、结算全部读它，没有第二条计算路径。
export function releaseClause(p) {
  if (p._negotiatedClause !== undefined) return p._negotiatedClause;
  if (p.release != null) return Math.round(p.release * (p._clauseMult || 1) * 2) / 2;
  return null;
}

// 本队现役（已卖出的不算）。⚠️ 租出去的（_rented）**不在你的阵容里** —— 人确实还是你的，
// 但租期内他替别人踢球：卖不掉、续不了约、违约金也挖不走。这是唯一一处判据，别再各写一份。
export function squad() {
  if (!S.team) return [];
  return PLAYERS.filter(p => p.club === S.team.name && !p._sold && !p._rented);
}

// 「这名球员是你的、并且现在能操作」—— 挂牌 / 撤牌 / 续约三条入口都走它。
// ⚠️ 判据必须与 squad() 一致（_sold / _rented）：租出去的人还是你的，但租期内你动不了他。
//    这里比 squad() 多给一句具体原因 —— 玩家点「续约」失败时要知道是"卖了"还是"租走了"。
function findSquadPlayer(playerId) {
  const p = PLAYERS.find(x => x.id === playerId);
  if (!p) return { ok: false, msg: '无效球员' };
  if (p._sold) return { ok: false, msg: `${p.cn} 已经卖掉了。` };
  if (p._rented) return { ok: false, msg: `${p.cn} 已经租出去了 —— 租期内他替别人踢球，卖不掉也续不了约。` };
  if (!S.team || p.club !== S.team.name) return { ok: false, msg: `${p.cn} 不是你队里的人。` };
  return { ok: true, player: p };
}

// 挂牌：免费、不花时间。代价是每份报价被压价 6%（listedDiscount）——
// 你把"我想卖"摆上台面，买方就有了要价的底气。
export function listForSale(playerId) {
  const r = findSquadPlayer(playerId);
  if (!r.ok) return r;
  const p = r.player;
  if (p._listed) return { ok: false, msg: '他已经在挂牌名单里了。' };
  p._listed = true;
  log(`📋 ${p.cn} 被放上转会名单。有俱乐部感兴趣就会带着报价上门 —— ` +
      `但挂牌本身就意味着你想卖，报价会被压 6%。`, 'hint');
  return { ok: true, msg: '已挂牌' };
}

export function unlistPlayer(playerId) {
  const r = findSquadPlayer(playerId);
  if (!r.ok) return r;
  r.player._listed = false;
  log(`你撤回了 ${r.player.cn} 的挂牌。`, 'info');
  return { ok: true };
}

// 挂出租牌（2026-09-23）。与出售挂牌是**两张不同的牌**：一张换钱、一张换租（外加腾一份薪水）。
// 与 listForSale 一样免费、不花时间 —— 唯一的入口是周界钩子里的求租生成。
export function listForRent(playerId) {
  const r = findSquadPlayer(playerId);
  if (!r.ok) return r;
  const p = r.player;
  if (p._rentListed) return { ok: false, msg: '他已经挂着出租牌了。' };
  p._rentListed = true;
  log(`🔄 ${p.cn} 被放上出租名单。有俱乐部想租就会上门谈条件 —— ` +
      `腾出的薪资空间是对方承担的那部分，不是全额。`, 'hint');
  return { ok: true, msg: '已挂出租牌' };
}

export function unlistRent(playerId) {
  const r = findSquadPlayer(playerId);
  if (!r.ok) return r;
  r.player._rentListed = false;
  log(`你撤下了 ${r.player.cn} 的出租牌。`, 'info');
  return { ok: true };
}

// 报价金额：要价 × 合同折扣 × 挂牌系数 × (1 ± spread)，取整 0.5m。
// 合同折扣是关键那条线 —— 剩 1 年的球员只值 72%，所以"续约再卖"是有意义的操作。
function offerPrice(p, listed) {
  const disc = SELL.contractDiscount[Math.max(1, p.contractLeft || 1)] ?? 1;
  const base = p.askPrice * disc * (listed ? SELL.listedDiscount : SELL.idlePremium);
  const spread = 1 + (Math.random() * 2 - 1) * SELL.offerSpread;
  return Math.round(base * spread * 2) / 2;
}

// 求租条件（2026-09-23）。三种形态各有一条取向，全部落在 loanLimits 那两条线之间：
//   pct    他想少承担 → 报低；落点取「他的底线 ↔ 全包」的**中点**（贴着底线报你一眼就拒了）
//   spell  五五开 —— 这一项没有系统性偏好，是本次求租的运气成分（半赛季他冬窗还得再找人）
//   buyout 他要买断选项 → 也要压价，同样取那条区间的中点
// 复用 loanLimits 而不是另写一套：同一个球员的处境（年龄 / 身价）就该产生同一组数，
// 两处各算一遍迟早分叉（这个项目已经栽过三次"两套口径"）。
export function rentProposal(p) {
  const L = loanLimits(p);
  const jitter = () => 1 + (Math.random() * 2 - 1) * LOAN.rentOfferSpread;
  const pct = Math.max(L.pct.floor, Math.min(LOAN.pctAsk, Math.round(((L.pct.floor + LOAN.pctAsk) / 2) * jitter())));
  const spell = Math.random() < 0.5 ? 1 : 0;
  const buyout = Math.max(0, Math.round(((L.buyout.floor + L.buyout.ask) / 2) * jitter() * 2) / 2);
  return { pct, spell, buyout };
}

// 买家取真实俱乐部名（TEAMS 里除你之外的 16 家），避开近期被你拒过的那几家
function pickBuyer(playerId) {
  const locked = S.sellLockouts.filter(l => l.playerId === playerId && l.untilDay > S.day).map(l => l.club);
  const pool = TEAMS.filter(t => t.id !== S.team.id && !locked.includes(t.name));
  if (!pool.length) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

function expireOffers() {
  const dead = S.pendingOffers.filter(o => S.day >= o.expiresDay);
  if (!dead.length) return;
  S.pendingOffers = S.pendingOffers.filter(o => S.day < o.expiresDay);
  // ⚠️ 收件箱里混着两种报价（卖价单 / 求租单），"价"不是同一个字段：求租单没有 amount，
  //    直接读它会抛 TypeError（不是渲染成 NaN —— 是整条时间推进炸掉）。按 kind 分派。
  dead.forEach(o => log(o.kind === 'rent'
    ? `⌛ ${o.club} 对 ${o.playerName} 的求租（承担 ${o.pct}% 薪水）已过期作废。`
    : `⌛ ${o.club} 对 ${o.playerName} 的 £${o.amount.toFixed(1)}m 报价已过期作废。`, 'hint'));
}

// 卖出的唯一入口。所有回款/记账都走这里，避免"两套口径"。
function completeSale(p, fee, how, forced = false) {
  const ask = p.askPrice;
  const premium = ask > 0 ? +(((fee - ask) / ask) * 100).toFixed(1) : 0;
  p._sold = true;
  p._available = false;   // 复用现有过滤：所有"可购买/可谈判"名单都看这个字段
  p._listed = false;
  S.pendingOffers = S.pendingOffers.filter(o => o.playerId !== p.id);
  // 回笼资金直接冲减 budgetUsed —— 剩余可用额度的**唯一**口径是 budget - budgetUsed，
  // 不再造一个 soldIncome 之类的第二个来源（"两套口径"病在这个项目已经犯过三次）。
  // 卖在买之前时它会变成负数，那是正确的：可用额度确实超过了主席给的初始预算。
  S.budgetUsed = +(S.budgetUsed - fee).toFixed(1);
  S.wageRoom = +(S.wageRoom + p.wage).toFixed(1);   // 刻意的 FC26 口径：卖人腾出的周薪空间能给新援用
  S.sold.push({ id: p.id, name: p.cn, fee: +fee.toFixed(1), ask, premium, wage: p.wage, how, forced });
  log(`💰 ${p.cn} 以 £${fee.toFixed(1)}m 转出（身价 £${ask}m，${premium >= 0 ? '溢价' : '折价'} ${Math.abs(premium)}%）。` +
      `回笼 £${fee.toFixed(1)}m 预算，腾出 £${p.wage}k/周 薪资空间。`, forced ? 'bad' : 'good');
  return { ok: true, msg: '出售完成', premium, fee: +fee.toFixed(1) };
}

// 出租的落笔口（与 completeSale 同构的"唯一入口"）。**不计分** —— 出售侧那条评分是
// "卖价 / 身价"，租借根本没有卖价，没有可比价格就不该硬造一个。
export function completeRentalOut(p, q, club, how) {
  const wageCost = loanWageCost(p, q.pct, q.spell);
  p._rented = true;
  p._rentListed = false;
  p._listed = false;    // 人要走了，出售挂牌与挂在它上面的报价一起作废
  S.pendingOffers = S.pendingOffers.filter(o => o.playerId !== p.id);
  // 腾出的是**对方承担的那部分**（与卖人腾全额相对照）—— 这也是"租出去值不值"的全部收益
  S.wageRoom = +(S.wageRoom + wageCost).toFixed(1);
  S.loanedOut.push({
    id: p.id, name: p.cn, club: p.club, to: club,
    pct: q.pct, spell: q.spell, buyout: q.buyout, wageCost, day: S.day, how,
  });
  log(`🔄 ${p.cn} 租借转出至 ${club}（${q.spell ? '一赛季' : '半赛季'}）：对方承担他 ${q.pct}% 的薪水，` +
      `腾出 £${wageCost}k/周，还剩 £${S.wageRoom}k/周。` +
      (q.buyout > 0
        ? `租约含买断选项 £${q.buyout.toFixed(1)}m —— 他若行使，你照价收钱。`
        : `纯租借，租期结束他会回来。`), 'good');
  // pct / spell 原样回传：UI 要报"成交在哪个数上"（还价成功后成交的不是报价里那个 pct），
  // 让界面自己从 o 里取就会报出错的值 —— 回传的是真正落笔的那一个。
  return { ok: true, msg: '出租完成', wageCost, pct: q.pct, spell: q.spell };
}

// 每个周边界跑一次 —— 挂在 consumeDays 里 runAttrition 旁边，**同一个时间钩子，不新造节拍**。
function runSellOffers() {
  if (S.phase === 'result' || S.phase === 'select') return;

  // ① 违约金挖人：只挖【没挂牌】的（挂出来了直接报价就行，何必付条款）。
  //    2026-09-22 二次拍板：身价门槛（原 clausePoachMin）删掉 —— **有真实条款本身就是前提**
  //    （条款是写死的法律事实，不看身价：B 费 €65m 条款 / 身价 35，以前永远挖不动是机制死区）。
  //    玩家侧 payClause 本来就没有身价门槛，两侧口径就此一致。
  //    玩家无权拒绝（FC26 口径）—— 所以这笔成交**不计入卖价评分**：你控制不了的事不该加分，
  //    同一个道理写在 gradePrice 里（关系史抬高的底价不算玩家表现）。
  //    而且单笔 €1bn 级条款会产生天文数字的"溢价"，直接压过整个买人侧的量级（满分线才 110）。
  for (const p of squad()) {
    if (p._listed) continue;
    const fee = releaseClause(p);
    if (fee == null) continue;   // 2026-09-22 现实口径：没有解约金条款的人，谁都付不了条款挖他
    if (Math.random() >= SELL.clausePoach) continue;
    const buyer = pickBuyer(p.id) || TEAMS.find(t => t.id !== S.team.id);
    completeSale(p, fee, `${buyer.name} 支付违约金`, true);
    log(`⚡ ${buyer.name} 直接支付了 ${p.cn} 的违约金（£${fee.toFixed(1)}m）—— ` +
        `违约金条款就是这样，你无权拒绝。这笔钱照单收下，人会立刻走。`, 'bad');
  }

  // ② 上门报价：一次时间推进最多出 1 份
  // 关窗当天不再生成（2026-09-23 修）：本函数是周界钩子，一次推进正好落在第 42 天时照样会跑，
  // 而 windowOpen() 那天已经为假 —— 玩家会收到一份"永远点不开"的报价（收到通知、点不动）。
  if (!windowOpen()) return;
  if (S.pendingOffers.length >= SELL.maxPending) return;
  const cands = squad().filter(p => p._sold === false);
  cands.sort(() => Math.random() - 0.5);
  for (const p of cands) {
    const chance = p._listed
      ? SELL.offerChanceListed
      : (p.askPrice >= SELL.offerIdleMin ? SELL.offerChanceIdle : 0);
    if (!chance || Math.random() >= chance) continue;
    const buyer = pickBuyer(p.id);
    if (!buyer) continue;
    const amount = offerPrice(p, p._listed);
    S.pendingOffers.push({
      id: ++S.sellOfferSeq, playerId: p.id, playerName: p.cn, club: buyer.name,
      amount, createdDay: S.day, expiresDay: S.day + SELL.offerLifeDays,
      listed: p._listed, countered: false,
    });
    log(`📨 ${buyer.name} 为 ${p.cn} 报价 £${amount.toFixed(1)}m` +
        (p._listed ? '（挂牌中，价被压了 6%）' : '（你没挂牌，他反而加价 6%）') +
        ` —— ${SELL.offerLifeDays} 天内有效。`, 'hint');
    return;
  }

  // ③ 求租（2026-09-23）：挂了出租牌的人等对方上门。**同一个收件箱、同一份上限** ——
  //    收件箱是玩家一屏能处理完的队列，卖价单与求租单在这一点上没有区别，所以共用一个 maxPending。
  //    放在 ② 之后：一次推进最多出 1 份，与 ② 的 return 一起构成那个约束。
  if (S.pendingOffers.length >= SELL.maxPending) return;
  const rentCands = squad().filter(p => p._rentListed);
  rentCands.sort(() => Math.random() - 0.5);
  for (const p of rentCands) {
    if (Math.random() >= LOAN.rentOfferChanceListed) continue;
    const buyer = pickBuyer(p.id);
    if (!buyer) continue;
    const q = rentProposal(p);
    S.pendingOffers.push({
      id: ++S.sellOfferSeq, kind: 'rent', playerId: p.id, playerName: p.cn, club: buyer.name,
      pct: q.pct, spell: q.spell, buyout: q.buyout,
      createdDay: S.day, expiresDay: S.day + SELL.offerLifeDays, countered: false,
    });
    log(`📨 ${buyer.name} 想租借 ${p.cn}：提出承担 ${q.pct}% 薪水、${q.spell ? '一赛季' : '半赛季'}` +
        (q.buyout > 0 ? `、买断金 £${q.buyout.toFixed(1)}m` : '、纯租借（不含买断）') +
        ` —— ${SELL.offerLifeDays} 天内有效。`, 'hint');
    return;
  }
}

// 还价的上限金额（UI 要用它做输入框提示）
export function counterCeiling(offer) {
  return Math.round(offer.amount * (1 + SELL.counterRoom) * 2) / 2;
}

// 求租还价的上限比例（UI 同上）。两份报价的"价"不同 —— 卖价单是金额、求租单是**他承担的薪水比例**。
export function rentCounterCeiling(offer) {
  return Math.min(LOAN.pctAsk, Math.round(offer.pct + LOAN.rentCounterRoom * 100));
}

// 处理一份求租：accept | counter | reject。与售价单同构 —— 同样是「一份报价只能还一次」。
// 这里的"价"是**他承担的薪水比例**：越高越好（他承担得多，你腾出的薪资空间就多）。
export function respondRentOffer(o, p, action, counter) {
  if (action === 'reject') {
    S.pendingOffers = S.pendingOffers.filter(x => x.id !== o.id);
    S.sellLockouts.push({ club: o.club, playerId: p.id, untilDay: S.day + 14 });
    log(`你拒绝了 ${o.club} 对 ${p.cn} 的求租（他承担 ${o.pct}% 薪水）。他们家两周内不会再来问了。`, 'info');
    return { ok: true, rejected: true };
  }

  if (action === 'counter') {
    if (o.countered) return { ok: false, msg: '一份报价只能还一次价。' };
    o.countered = true;
    const want = NORM.pct(+counter);
    const ceiling = rentCounterCeiling(o);
    if (!(want > 0)) return { ok: false, msg: '还价比例无效。' };
    if (want > ceiling) {
      S.pendingOffers = S.pendingOffers.filter(x => x.id !== o.id);
      S.sellLockouts.push({ club: o.club, playerId: p.id, untilDay: S.day + 14 });
      log(`你要求 ${o.club} 承担 ${want}% 的薪水 —— 超出他们愿意加到的上限 ${ceiling}%，` +
          `对方直接撤回了求租。${o.playerName} 还在你队里。`, 'bad');
      return { ok: true, withdrawn: true, ceiling };
    }
    const res = completeRentalOut(p, { ...o, pct: want }, o.club, `还价到让他承担 ${want}% 薪水`);
    if (res.ok) {
      const t = consumeDays(SELL.sellDays);
      if (t.closed) res.msg += ' ⏰ 转会窗随之关闭。';
    }
    return res;
  }

  // accept
  const res = completeRentalOut(p, o, o.club, `接受了 ${o.club} 的求租条件`);
  if (res.ok) {
    const t = consumeDays(SELL.sellDays);
    if (t.closed) res.msg += ' ⏰ 转会窗随之关闭。';
  }
  return res;
}

// 处理一份上门报价：accept | counter | reject
// 「一份报价只能还一次」在这里是**结构性成立**的：还价无论成败都会消耗掉这份报价
// （谈成就成交、谈崩就撤回），所以没有"反复还价把价格磨上去"的空间 —— 那正是
// 买入侧 chipPlan/abandon 那一串补丁想堵的"磨价平台"病。countered 标记额外兜一道。
export function respondOffer(offerId, action, counter = 0) {
  const o = S.pendingOffers.find(x => x.id === offerId);
  if (!o) return { ok: false, msg: '这份报价已经不在了。' };
  if (!windowOpen()) return { ok: false, msg: '转会窗已关闭，来不及了。' };
  const p = PLAYERS.find(x => x.id === o.playerId);
  if (!p || p._sold || p._rented) {
    S.pendingOffers = S.pendingOffers.filter(x => x.id !== offerId);
    return { ok: false, msg: '这名球员已经不在你队里了。' };
  }

  // 收件箱里混着两种报价（卖价单 / 求租单）。它们的"价"不是同一个东西，
  // 所以在这里**一次分派**到各自的处理函数 —— 往下每个分支里再判 kind 就是四路交叉。
  if (o.kind === 'rent') return respondRentOffer(o, p, action, counter);

  if (action === 'reject') {
    S.pendingOffers = S.pendingOffers.filter(x => x.id !== offerId);
    S.sellLockouts.push({ club: o.club, playerId: p.id, untilDay: S.day + 14 });
    log(`你拒绝了 ${o.club} 对 ${p.cn} 的 £${o.amount.toFixed(1)}m 报价。他们家两周内不会再来问了。`, 'info');
    return { ok: true, rejected: true };
  }

  if (action === 'counter') {
    if (o.countered) return { ok: false, msg: '一份报价只能还一次价。' };
    o.countered = true;
    const want = +(+counter).toFixed(1);
    const ceiling = counterCeiling(o);
    if (!(want > 0)) return { ok: false, msg: '还价金额无效。' };
    if (want > ceiling) {
      S.pendingOffers = S.pendingOffers.filter(x => x.id !== offerId);
      S.sellLockouts.push({ club: o.club, playerId: p.id, untilDay: S.day + 14 });
      log(`你向 ${o.club} 还价 £${want.toFixed(1)}m —— 超出他们愿意加到的上限 £${ceiling.toFixed(1)}m，` +
          `对方直接撤回了报价。${o.playerName} 还在你队里。`, 'bad');
      return { ok: true, withdrawn: true, ceiling };
    }
    const res = completeSale(p, want, `还价 £${want.toFixed(1)}m 谈成`);
    if (res.ok) {
      const t = consumeDays(SELL.sellDays);
      if (t.closed) res.msg += ' ⏰ 转会窗随之关闭。';
    }
    return res;
  }

  // accept
  const res = completeSale(p, o.amount, `接受了 ${o.club} 的报价`);
  if (res.ok) {
    const t = consumeDays(SELL.sellDays);
    if (t.closed) res.msg += ' ⏰ 转会窗随之关闭。';
  }
  return res;
}

// 你付别人的违约金：跳过整场谈判，花 clauseDays 天直接成交。
// 价格远高于要价（1.66~1.90×），gradePrice 自然给 D —— "贵但省时间"的代价不用另造机制。
export function payClause(playerId) {
  const p = PLAYERS.find(x => x.id === playerId);
  if (!p) return { ok: false, msg: '无效球员' };
  if (p._signed || p._available === false) return { ok: false, msg: `${p.cn} 不在可交易名单里。` };
  if (!windowOpen()) return { ok: false, msg: '转会窗已关闭，来不及了。' };
  // 付违约金买别人会把 S.terms 清掉（completeSigning），那笔谈定的转会费不能就这么没了
  { const blk = termsPendingBlock(); if (blk) return blk; }
  const fee = releaseClause(p);
  // 2026-09-22 现实口径：没有真实解约金的人（全池 404/419）根本没有这条路 —— 现实里英超
  // 德甲几乎不给条款，没有条款就付无可付，只能坐下来正常谈。
  if (fee == null) {
    return { ok: false, msg: `${p.cn} 没有解约金条款 —— 这条快速通道走不通，只能正常谈判。` };
  }
  // 这两道是为了给具体数字的提示；真正的记账权威仍在 completeSigning（不重复记账）
  if (S.budgetUsed + fee > S.budget) {
    return { ok: false, msg: `预算不足：违约金要 £${fee.toFixed(1)}m，你只剩 £${(S.budget - S.budgetUsed).toFixed(1)}m。` };
  }
  // ⚠️ 2026-09-22：这里比的是**他的首轮周薪要求**（个人条款那一档），不再是数据里写死的 p.wage ——
  //    付违约金 = 跳过整场谈判，签的就是他开的那份条件（见 completeSigning 的 terms=null 分支）。
  //    提示文字必须跟着用同一个数，否则"通过了检查却在签约时报薪资不足"。
  const askWage = termsLimits(p).wage.ask;
  if (askWage > S.wageRoom) {
    return { ok: false, msg: `薪资空间不足：他要求 £${askWage}k/周，你只剩 £${S.wageRoom}k/周。` };
  }
  const res = completeSigning(p, fee, '触发违约金条款');
  if (res.ok) {
    const t = consumeDays(SELL.clauseDays);
    if (t.closed) res.msg += ' ⏰ 转会窗随之关闭。';
  }
  return res;
}

// 续约：花 1 天 + 涨薪 20%（从 wageRoom 扣）+ 合同 +2 年 + 违约金 ×1.8。
// 一石三鸟 —— 卖价里的合同折扣改善（1 年 0.72 → 3 年不打折）、违约金抬高、
// wageRoom 被真实消耗（所以它不是免费操作）。这也是违约金唯一的防御手段。
export function renewContract(playerId) {
  const r = findSquadPlayer(playerId);
  if (!r.ok) return r;
  const p = r.player;
  if (!windowOpen()) return { ok: false, msg: '转会窗已关闭，来不及了。' };
  const newWage = Math.round(p.wage * (1 + SELL.renewWageRaise));
  const raise = newWage - p.wage;
  if (raise > S.wageRoom) {
    return { ok: false, msg: `薪资空间不足：续约要涨 £${raise}k/周，你只剩 £${S.wageRoom}k/周。` };
  }
  S.wageRoom = +(S.wageRoom - raise).toFixed(1);
  p.wage = newWage;
  p.contractLeft = Math.max(1, p.contractLeft || 1) + SELL.renewYears;
  // 违约金 ×1.8 —— 谈定过违约金的（个人条款新援）抬的是那个绝对值，没谈过但有真实条款的
  // 抬真实值（续约就是重谈合同）；**没有条款的人续约也变不出条款**（2026-09-22 现实口径）。
  if (p._negotiatedClause !== undefined) {
    p._negotiatedClause = Math.round(p._negotiatedClause * SELL.renewClauseMult * 2) / 2;
  } else if (p.release != null) {
    p._clauseMult = +((p._clauseMult || 1) * SELL.renewClauseMult).toFixed(2);
  }
  const t = consumeDays(SELL.renewDayCost);
  const rc = releaseClause(p);
  log(`📝 你与 ${p.cn} 完成续约：合同 +${SELL.renewYears} 年（剩 ${p.contractLeft} 年），` +
      `周薪涨到 £${p.wage}k（+£${raise}k，已从薪资空间扣除）` +
      (rc != null ? `，违约金抬到 £${rc.toFixed(1)}m。` : '。他没有解约金条款，续约也变不出这一项。'), 'good');
  if (t.closed) log('⏰ 转会窗随之关闭。', 'bad');
  return { ok: true, wage: p.wage, contractLeft: p.contractLeft, clause: rc };
}

// 「董事会那几项需求补上了没有」—— **唯一出口**。结算的位置分与球探室的「已补/待补」标签
// 都读它：这两处原本各写一份 needMatch，2026-09-23 加了租借之后立刻分叉
// （结算认租进来的人、界面只认买下的）—— 正是这个项目犯过三次的"两套口径"。
// 中锋位可由"中锋"或"前锋"任一满足，泛称同理。
export function needsCoverage() {
  const needMatch = (need, plPos) => {
    if (need === plPos) return true;
    if (need === '中锋' && (plPos === '前锋' || plPos === '中锋')) return true;
    if (need === '边锋' && (plPos === '左边锋' || plPos === '右边锋')) return true;
    if (need === '后卫' && ['中卫', '左后卫', '右后卫'].includes(plPos)) return true;
    if (need === '中场' && ['前腰', '中场', '后腰'].includes(plPos)) return true;
    // 门将是独立位置，只与门将互相满足 —— 上面几个别名都是白名单枚举，
    // 不会把"门将"吞进后卫/中场/前锋。
    if (need === '门将' && plPos === '门将') return true;
    return false;
  };
  // 权重**买下满、租入按租期打折**（半赛季 = LOAN.halfSpellCost）—— 那是"半赛季只占一半
  // 薪资空间"的另一面，两边必须对称，否则半赛季就是纯赚。同一位置取**最高**的那个权重：
  // 一个位置不能被两个半份凑成一个整份。
  // ⚠️ 一赛季租入目前算满 12 分。会不会因此变成"绕过转会费的廉价通道"由 designlab 验
  //    （旋钮 halfSpellCost / maxLoanedIn），别凭感觉在这里加门槛。
  const needs = (S.team && S.team.needs) || [];
  const coverage = needs.map(pos => {
    let best = 0;
    for (const s of S.signed) {
      const pl = PLAYERS.find(x => x.id === s.id);
      if (pl && needMatch(pos, pl.pos)) { best = 1; break; }
    }
    if (!best) {
      for (const l of S.loanedIn) {
        const pl = PLAYERS.find(x => x.id === l.id);
        if (pl && needMatch(pos, pl.pos)) best = Math.max(best, l.spell ? 1 : LOAN.halfSpellCost);
      }
    }
    return best;
  });
  return {
    needs,
    coverage,
    filled: needs.filter((_, i) => coverage[i] > 0),
    positionScore: +(coverage.reduce((a, w) => a + w, 0) * 12).toFixed(1),
  };
}

// ---------- 结算 ----------
export function finish(force = false) {
  S.phase = 'result';
  const totalAsk = S.signed.reduce((a, s) => a + s.ask, 0);
  const totalFee = S.signed.reduce((a, s) => a + s.fee, 0);
  const totalSaving = totalAsk > 0 ? +(((totalAsk - totalFee) / totalAsk) * 100).toFixed(1) : 0;
  const avgRisk = S.signed.length ? +(S.signed.reduce((a, s) => a + s.risk, 0) / S.signed.length).toFixed(1) : 0;
  const totalAmort = +S.signed.reduce((a, s) => a + s.amort, 0).toFixed(1);

  const { needs: positions, filled, positionScore } = needsCoverage();

  // 关系史带来的签约后风险（更衣室 / 球迷）
  // 一个关系破裂的球员进来了，更衣室会不安、球迷会质疑 —— 这是省下的转会费换不回来的
  let lockerRisk = 0;    // 更衣室风险：罢训前科、合同撕破脸
  let fanRisk = 0;       // 球迷风险：与自家球迷关系破裂、死敌背景
  S.signed.forEach(s => {
    const pl = PLAYERS.find(x => x.id === s.id);
    if (!pl) return;
    const h = pl.history || {};
    if (h.strike) lockerRisk += 1;
    if (h.contractDispute) lockerRisk += 1;
    if (h.fanBacklash) fanRisk += 1;
    if (h.rivalry) fanRisk += 1;
  });
  const relationRiskTotal = lockerRisk + fanRisk;

  // 价格评级汇总（S/A/B/C/D 各几笔）
  const ORDER = ['S', 'A', 'B', 'C', 'D'];
  const gradeCount = {};
  ORDER.forEach(g => { gradeCount[g] = 0; });
  S.signed.forEach(s => { if (gradeCount[s.grade] !== undefined) gradeCount[s.grade]++; });
  // 平均价格位置：0 = 全部压在底线成交，1 = 全部照单全收
  const avgGradePos = S.signed.length
    ? +(S.signed.reduce((a, s) => a + (s.gradePos ?? 1), 0) / S.signed.length).toFixed(3)
    : null;

  // 出售侧（2026-09-21）：按【卖价】评分，与买入侧的 totalSaving 对称。
  // ⚠️ 被违约金强挖的成交（forced）**不计分** —— 那笔交易玩家无权拒绝，奖励它等于奖励运气；
  //    而且单笔 1.9× 就是 +144 分，会直接压过整个买人侧的量级（最高档线才 110）。
  //    与 gradePrice 用 _baseFloor 而非 floorPrice 是同一条原则：外部难度不计入玩家表现。
  const voluntary = S.sold.filter(s => !s.forced);
  const forcedSales = S.sold.filter(s => s.forced);
  const soldAsk = +voluntary.reduce((a, s) => a + s.ask, 0).toFixed(1);
  const soldFee = +voluntary.reduce((a, s) => a + s.fee, 0).toFixed(1);
  // 汇总口径用"总卖价 / 总身价"而不是"逐笔溢价的平均" —— 后者会被一笔小额交易带偏
  const salePremium = soldAsk > 0 ? +(((soldFee - soldAsk) / soldAsk) * 100).toFixed(1) : 0;

  // 个人条款（2026-09-22）
  //   反挖保护：谈定的违约金 / 身价（封顶 2.2）× clauseWeight —— 与"省钱率""出售溢价率"并列的成绩。
  //     没有真实解约金的人没有这一项（贡献 0）；真实天价条款（€1bn / 身价 ≈ 5.6）封顶在 2.2，
  //     即原公式的每人上限 —— 不封顶的话贝林厄姆一人 11 分，直接压过整条评分轴。
  //   周薪谈成度：每人在"他开价 → 他的底线"这条标尺上走了多远（0~1）× wageScoreWeight。
  // ⚠️ 加周薪这一项的原因：wageRoom 实测几乎不咬人（17 队各只有 1 人工资超空间），
  //    只靠它的话"周薪"在结算层面完全没有存在感，那就成了摆设字段。
  // ⚠️ 用"谈成度"而不是"Σ 谈定周薪"：后者把"签得多/签得贵"本身变成扣分项，量级还随人数漂。
  const clauseSum = +S.signed.reduce((a, s) => a + (s.clause != null ? Math.min(2.2, s.clause / s.ask) : 0), 0).toFixed(2);
  const wageGain = +S.signed.reduce((a, s) => a + (s.wageScore || 0), 0).toFixed(2);
  const clauseScore = +(clauseSum * TERMS.clauseWeight).toFixed(1);
  const wageScore = +(wageGain * TERMS.wageScoreWeight).toFixed(1);

  // 评分
  let score = 0;
  score += totalSaving * 1.6;                         // 省钱率
  // 完成数量：买断满算、租入按租期折算后再乘所有权权重（2026-09-28 用户拍板）。
  // ⚠️ 为什么把租入补进来：designlab 新加的租借档（J/K/L）实测场均总分只有 4.6–12.2，
  //    而买断档是 49.8–52.2 —— 租入的人只顶 positionScore（3 个需求位 ×12 = 上限 36），
  //    拿不到"完成数量"分，于是"租满 3 人"几乎等于没做事，租借通道成了摆设。
  //    租期折算与 needsCoverage 的 positionScore **同构**（全季 ×1、半季 ×halfSpellCost）——
  //    同一把尺子，两处各写一份迟早分叉，所以这里读的也是 LOAN.halfSpellCost。
  // ⚠️ 租入**不给省钱率分**（它压根没花转会费，"省了多少"无从谈起）—— 租借仍明显弱于买断，
  //    别顺手把 totalSaving 也算到租入头上。
  const loanUnits = +S.loanedIn.reduce((a, l) => a + (l.spell ? 1 : LOAN.halfSpellCost), 0).toFixed(2);
  score += (S.signed.length + loanUnits * LOAN.scoreWeight) * 8;
  score += positionScore;                             // 补上关键位置（买满 12 / 半赛季租入 6）
  score -= avgRisk * 3.2;                             // 平均风险
  score -= S.walkAways * 6;                           // 谈崩次数
  score -= lockerRisk * 5 + fanRisk * 6;              // 关系史带来的更衣室/球迷风险
  score -= Math.max(0, totalAmort - S.team.budget * 0.32) * 1.2; // 摊销压力
  score += salePremium * SELL.saleWeight;             // 出售溢价率（折价卖出为负）
  score += clauseScore + wageScore;                   // 个人条款：反挖保护 + 周薪谈成度
  score = Math.max(0, Math.round(score));

  let rank, verdict;
  if (score >= 110) { rank = '转会窗之神'; verdict = '你的操作会写进俱乐部史册。卖家怕你，经纪人敬你。'; }
  else if (score >= 85) { rank = '谈判鬼才'; verdict = '低成本、高质量、可控风险 —— 这是顶级体育总监的水平。'; }
  else if (score >= 60) { rank = '合格体育总监'; verdict = '工作扎实，虽有几笔溢价，但阵容确实变强了。'; }
  else if (score >= 35) { rank = '实习生水平'; verdict = '你完成了任务，但花了不少冤枉钱。'; }
  else { rank = '业余爱好者'; verdict = '主席刚才给律师打了电话。你的合同可能要重新谈谈。'; }

  return {
    signed: S.signed,
    totalAsk: +totalAsk.toFixed(1),
    totalFee: +totalFee.toFixed(1),
    totalSaving,
    avgRisk,
    lockerRisk,
    fanRisk,
    relationRiskTotal,
    gradeCount,
    avgGradePos,
    totalAmort,
    filled,
    positionScore,
    needs: positions,
    walkAways: S.walkAways,
    // 租借（2026-09-23）—— 出租侧**不进评分**：没有卖价就没有可比价格，
    // 硬造一个"租借收益率"只会多出第二套口径（收益已经体现在腾出的薪资空间上）。
    loanedIn: S.loanedIn,
    loanedOut: S.loanedOut,
    // 租入折算成的"完成数量"当量（全季 1 / 半季 halfSpellCost）—— 2026-09-28 起计入 score
    loanUnits,
    // 出售侧
    sold: S.sold,
    soldCount: voluntary.length,
    soldAsk,
    soldFee,
    salePremium,
    saleScore: +(salePremium * SELL.saleWeight).toFixed(1),
    forcedSales,
    // 个人条款
    clauseSum,
    wageGain,
    clauseScore,
    wageScore,
    score,
    rank,
    verdict,
    remaining: +(S.budget - S.budgetUsed).toFixed(1),
  };
}

export { PLAYERS, TEAMS, LEAGUES };
