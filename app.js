import { WINDOW, S, SCOUT_ACTIONS, CHIP_DISCOUNT_CAP, MAX_ABANDONS, TUNING, SELL, TERMS, LOAN, TERM_LABEL, log, valuation, startGame, scout, relationRisk, relationTier, availableChips, chipPlan, recommendOffer, beginNegotiation, makeOffer, acceptAsk, termsLimits, termKeys, loanWageCost, fmtTerm, termsProgress, beginTerms, beginLoan, exerciseBuyout, makeTermsOffer, abandonTerms, completeSigning, abandonNegotiation, windowOpen, advanceWeek, releaseClause, squad, listForSale, unlistPlayer, listForRent, unlistRent, counterCeiling, rentCounterCeiling, respondOffer, payClause, renewContract, needsCoverage, finish } from './engine.js';

const app = document.getElementById('app');
const bar = document.getElementById('bar');

// ---------- 工具 ----------
const money = n => `£${(+n).toFixed(1)}m`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const RISK_COLOR = r => r >= 8 ? '#b91c1c' : r >= 6 ? '#b45309' : r >= 3 ? '#a16207' : '#15803d';
const RISK_LABEL = r => r >= 8 ? '极高风险' : r >= 6 ? '高风险' : r >= 3 ? '中等风险' : '低风险';

// 价格评级 → 颜色（S/A 绿、B 蓝、C 橙、D 红）
const GRADE_TONE = g => ({ S: 'green', A: 'green', B: 'blue', C: 'amber', D: 'red' }[g] || 'gray');
const GRADE_TEXT = g => ({ S: '#15803d', A: '#15803d', B: '#1d4ed8', C: '#b45309', D: '#b91c1c' }[g] || '#64748b');

const INJ_PILL = lv => ({
  catastrophic: ['red', '毁灭性伤病'],
  severe: ['red', '重大伤病'],
  medium: ['amber', '软组织隐患'],
  low: ['green', '伤病记录干净'],
}[lv] || ['gray', '未知']);

function renderBar() {
  if (!S.team) { bar.innerHTML = ''; return; }
  const left = S.budget - S.budgetUsed;
  const scoutPct = (S.scoutPoints / Math.max(S.scoutMax, S.scoutPoints)) * 100;
  bar.innerHTML = `
    <div class="stat"><span class="k">球队</span><span class="v">${esc(S.team.name)}</span></div>
    <div class="stat"><span class="k">剩余预算</span><span class="v ${left < 30 ? 'warn' : ''}">${money(left)}</span></div>
    <div class="stat"><span class="k">薪资空间</span><span class="v ${S.wageRoom < 100 ? 'warn' : ''}">£${S.wageRoom}k</span></div>
    <div class="stat"><span class="k">球探点</span><span class="v ${S.scoutPoints <= 2 ? 'bad' : ''}">${S.scoutPoints}</span></div>
    <div class="stat"><span class="k">已签约</span><span class="v">${S.signed.length} 人</span></div>
    ${S.sold.length ? `<div class="stat"><span class="k">已出售</span><span class="v">${S.sold.length} 人</span></div>` : ''}
    <div class="stat"><span class="k">夏窗第</span><span class="v ${S.day >= S.maxDay ? 'bad' : ''}">${S.day}/${S.maxDay} 天</span></div>
    <div style="display:flex;align-items:center;gap:8px">
      ${S.terms && S.phase === 'terms' ? `<button class="btn btn-sm btn-primary" id="btn-terms-back">${S.terms.kind === 'loan' ? '🤝 租借谈判中' : '⚖️ 个人条款谈判中'}</button>` : ''}
      ${S.phase !== 'select' && S.phase !== 'result' ? `<button class="btn btn-sm${S.pendingOffers.length ? ' btn-primary' : ''}" id="btn-squad">我的阵容${S.pendingOffers.length ? ` · 📨 ${S.pendingOffers.length}` : ''}</button>` : ''}
      ${S.phase !== 'select' && S.phase !== 'result' ? `<button class="btn btn-sm" id="btn-finish">结束转会窗</button>` : ''}
      ${S.phase === 'scout' && S.day < S.maxDay ? `<button class="btn btn-sm btn-primary" id="btn-week">推进一周</button>` : ''}
    </div>`;
  const bs = document.getElementById('btn-squad');
  if (bs) bs.onclick = () => { renderSquad(); renderBar(); };
  const bf = document.getElementById('btn-finish');
  if (bf) bf.onclick = () => {
    // 条款 / 租借桌挂着一半就收工 = 那张桌上的东西全作废（引擎里 finish 只结算已签约的人）。
    // 不明说的话，玩家会以为"关窗"能保住这笔交易。
    const pend = S.terms
      ? (S.terms.kind === 'loan'
        ? '\n\n⚠️ 你有一笔租借谈判还没谈完 —— 结束转会窗会把它一起作废。'
        : '\n\n⚠️ 你有一笔个人条款谈判还没谈完 —— 结束转会窗会把它一起作废（转会费白谈）。')
      : '';
    if (confirm(`确定要结束本次转会窗并查看结算吗？${pend}`)) { renderResult(finish()); }
  };
  const bt = document.getElementById('btn-terms-back');
  if (bt) bt.onclick = () => { renderTerms(); renderBar(); renderSide(); };
  const bw = document.getElementById('btn-week');
  // ⚠️ 这里原本硬编码 renderScout()。加入「我的阵容」后它的副作用暴露了：
  //    你在阵容页点「推进一周」（等报价的常见操作），会被直接甩回球探室。
  //    改成走视图分发 —— 时间推进只该刷新当前视图，不该换视图。
  if (bw) bw.onclick = () => { advanceWeek(); refreshView(); };
}
// ⚠️ 「结束转会窗」按钮从"只在 scout 阶段出现"改成"非 select/result 就出现"。
// 原因：关窗可能发生在谈判桌里（一次报价把天数推到 42），此时报价全部被拒、
// 「推进一周」也不可用 —— 如果按钮不见了，玩家会被困在谈判桌里出不去（软锁）。

// ---------- 视图切换时的滚动位置 ----------
// 真浏览器验证发现（缺陷 D2）：球员名单文档高 18,277px，玩家滚到中后段点「进入谈判桌」时，
// 滚动偏移被带进谈判桌；而谈判桌每轮重绘都在变高（每轮多一条「谈判记录」），
// 浏览器的滚动锚定会让 scrollY 每轮贴到新的 maxScroll —— 实测第 5 轮时
// 「最后一轮 · 永久作废」预警条落在 top = −174.4，**整条在视口上方，玩家根本看不到**。
// 这正是我上一轮刚加的那条预警，等于白加了。
//
// 反过来，无脑"每次 render 都 scrollTo(0,0)"也不行：renderScout() 在"刚考察完某名球员"、
// "推进一周"、"报价失败重绘"时都会被调用，那属于【同视图重绘】，
// 每次都跳回顶部会把玩家甩离他正在看的球员卡。
//
// 所以：只在【视图真的变了】的时候动滚动，并且每个视图各记各的偏移 ——
// 从谈判桌退回名单时能回到原先浏览的位置。
//
// 两个实现细节都是有原因的，别顺手简化：
//   ① 延到本轮渲染结束之后再滚（setTimeout 0）。在 innerHTML 之前滚，
//      会被滚动锚定重新拉走 —— 那样等于没修。
//   ② 只有【视图变化】才滚。同视图重绘必须原地不动。
const VIEW_SCROLL = {};
let LAST_VIEW = null;

// 还价输入的行内草稿 { id, value } | null。
// ⚠️ 不要用原生 `window.prompt` —— 运行环境（Electron / 内置预览）不实现它，
// 点「还价」会静默返回、界面毫无反应（用户 2026-09-23 报的 bug 就是这个）。
// 改成收件箱卡片里的内联输入框，与条款桌同一套写法。
let COUNTER_DRAFT = null;
function markView(view) {
  if (LAST_VIEW === view) return;
  const from = LAST_VIEW;
  if (from) VIEW_SCROLL[from] = window.scrollY || 0;
  LAST_VIEW = view;
  const target = VIEW_SCROLL[view] || 0;
  setTimeout(() => {
    // 只在"页面真的能滚"时才动它。
    // 这不只是省事：jsdom 的 scrollTo 是"未实现"桩，调用会往虚拟控制台写
    // "Not implemented: Window's scrollTo()" —— try/catch 拦不住，它不是抛异常，
    // 是 jsdom 内部往 virtualConsole 发通知（本轮测试输出真的被它弄脏了）。
    // 而 jsdom 的 scrollHeight 恒为 0，这个判断天然把测试环境排除掉；
    // 真实浏览器里页面没溢出时调用它本来也是空操作。
    const de = document.documentElement;
    if (typeof window.scrollTo === 'function' &&
        de && de.scrollHeight > (window.innerHeight || 0)) {
      window.scrollTo(0, target);
    }
  }, 0);
}

// ---------- 选队 ----------
function renderSelect() {
  S.phase = 'select';
  markView('select');
  bar.innerHTML = '';
  app.innerHTML = `
    <div style="text-align:center;margin-bottom:26px">
      <div class="pill blue">2026 年夏窗 · 五大联赛</div>
      <h1 style="font-size:26px;font-weight:800;letter-spacing:-.6px;margin:14px 0 8px">转会谈判：关窗倒计时</h1>
      <p class="muted" style="max-width:660px;margin:0 auto;font-size:13.5px">
        你被任命为体育总监。五大联赛的球员都在市场上 —— 每个球员的赛季数据、伤病史、合同状况，
        都对应 2025-26 赛季的真实情况。选一支球队接手，考察目标，然后在谈判桌上把价格打下来。<br>
        <strong style="color:var(--warn)">窗口是真的会关的</strong>：${WINDOW.maxDay} 天，每报一次价花 ${WINDOW.daysPerOffer} 天（成交那一次也算），
        而且每过一周就会有人被别的队抢走 —— 看准了就动手。
      </p>
    </div>
    ${LEAGUES.map(lg => {
      const teams = TEAMS.filter(t => t.league === lg.id);
      if (!teams.length) return '';
      return `
        <div class="league-block">
          <div class="league-head">
            <span class="lg-flag">${lg.flag}</span>
            <strong>${esc(lg.name)}</strong>
            <span class="lg-note">${esc(lg.note)}</span>
          </div>
          <div class="team-grid">
            ${teams.map(t => `
              <div class="card team-card" data-team="${t.id}">
                <div class="crest">${esc(t.name.slice(0, 2))}</div>
                <h3>${esc(t.name)}</h3>
                <p class="muted tiny" style="min-height:74px">${esc(t.brief)}</p>
                <div class="nums">
                  <div><div class="k">转会预算</div><div class="v">${money(t.budget)}</div></div>
                  <div><div class="k">薪资空间</div><div class="v">${t.wageRoom}k</div></div>
                  <div><div class="k">需要位置</div><div class="v" style="font-size:13px">${t.needs.join(' / ')}</div></div>
                </div>
                <button class="btn btn-primary" style="width:100%">接手 ${esc(t.name)}</button>
              </div>`).join('')}
          </div>
        </div>`;
    }).join('')}
    <div class="card card-pad" style="margin-top:24px">
      <h3 style="margin-bottom:10px">玩法说明</h3>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:16px;font-size:12.5px" class="muted">
        <div><strong style="color:var(--text)">① 考察三维度</strong><br>赛季表现、年龄、伤病 —— 但公开数据往往只给你看好看的一面。想看到真相，得花球探点数深挖。</div>
        <div><strong style="color:var(--text)">② 谈判压价</strong><br>卖家有隐藏的心理底价。用考察挖到的筹码（伤病报告、合同年、球员逼宫）把价格往下推。</div>
        <div><strong style="color:var(--text)">③ 别把对方逼急</strong><br>报价太离谱会让卖家失去耐心直接翻脸。谈判轮数取决于你解锁的筹码数（2 个 3 轮，4 个及以上 5 轮封顶），夏窗 ${WINDOW.maxDay} 天 —— 每报一次价花 ${WINDOW.daysPerOffer} 天（成交那一次也算），每过一周还会有人被别的队买走。</div>
        <div><strong style="color:var(--text)">④ 当心陷阱</strong><br>同一个数字背后可能是完全不同的故事：有人被体系埋了，有人被烂环境拖累，也有人真的不行了。看穿它。</div>
      </div>
    </div>`;
  app.querySelectorAll('[data-team]').forEach(el => {
    el.onclick = () => { COUNTER_DRAFT = null; startGame(el.dataset.team); renderScout(); renderBar(); renderSide(); };
  });
}

// ---------- 球探室 ----------

// 搜索筛选状态（不进入 S，避免污染游戏存档语义）
const FILTER = { league: '全部', pos: '全部', q: '' };

// 位置筛选 tab 的固定顺序（精确匹配 p.pos；计数从池里现算，不写死）
const POS_ORDER = ['中锋', '前锋', '左边锋', '右边锋', '前腰', '中场', '后腰', '中卫', '左后卫', '右后卫', '门将'];

// 归一化：去掉空格和常见标点，便于"穆阿尼"这类不完全匹配
const norm = s => String(s).toLowerCase().replace(/[\s·・\-—–_.]/g, '');

// 判断一名球员是否命中关键词
function matchPlayer(p, q) {
  if (!q) return true;
  const nq = norm(q);
  if (!nq) return true;
  const hay = [
    p.cn, p.name, p.club, p.league, p.pos,
    p.public.tag, p.agency,
  ].map(norm).join('|');
  // 位置别名：让"前锋"这类泛称也能命中具体位置
  const POS_ALIAS = {
    前锋: ['中锋', '前锋', '左边锋', '右边锋'],
    中锋: ['中锋', '前锋'],
    边锋: ['左边锋', '右边锋'],
    中场: ['前腰', '中场', '后腰'],
    后腰: ['后腰', '中场'],
    前腰: ['前腰', '中场'],
    后卫: ['中卫', '左后卫', '右后卫'],
    中卫: ['中卫'],
    边卫: ['左后卫', '右后卫'],
    左后卫: ['左后卫'], 右后卫: ['右后卫'],
    // 门将是独立位置，别名只指向自己。上面的别名全是白名单枚举，
    // 不会把"门将"当成后卫/中场/前锋的泛称吃掉。
    门将: ['门将'],
  };
  for (const [k, v] of Object.entries(POS_ALIAS)) {
    if (norm(k).includes(nq) || nq.includes(norm(k))) {
      if (v.includes(p.pos)) return true;
    }
  }
  return hay.includes(nq) || nq.split('|').some(t => t && hay.includes(t));
}

// 应用联赛 + 位置 + 关键词筛选
// 注意：搜索池里不含本队现役球员（_available === false 的一律不出现）
function applyFilter(list) {
  return list.filter(p => {
    if (p._available === false) return false;
    if (FILTER.league !== '全部' && p.league !== FILTER.league) return false;
    if (FILTER.pos !== '全部' && p.pos !== FILTER.pos) return false;
    return matchPlayer(p, FILTER.q);
  });
}

function playerCard(p) {
  const r = p._revealed || {};
  const signedRec = S.signed.find(s => s.id === p.id);
  // ⚠️ 这里**不能**再按 `p._available === false` 分支（"你的现役球员 / 本窗已租入 / 本窗签下"那一套）：
  //    本卡只由 applyFilter 出来的名单渲染，而它第一行就是 `if (p._available === false) return false;`
  //    ⟹ 那几条分支永远不可达（2026-09-23 实测：签下的人 `_available` 仍为 true，照旧上名单带「已签约」；
  //    租进来的人被滤掉，回馈走「我的阵容 → 本窗租借」）。已删除，别再加回来。
  const header = `
    <div class="pc-head">
      <div class="pc-avatar">${esc(p.pos)}</div>
      <div class="pc-main">
        <div class="pc-name">
          <strong>${esc(p.cn)}</strong>
          <span class="pill blue">${esc(p.league)}</span>
          <span class="pill gray">${p.age} 岁</span>
          <span class="pill gray">${esc(p.club)}</span>
          <span class="pill gray">合同剩 ${p.contractLeft} 年</span>
          ${signedRec ? '<span class="pill green">已签约</span>' : ''}
          ${p._walked ? '<span class="pill red">谈判破裂</span>' : ''}
          ${(r.history && relationRisk(p) >= 2) ? `<span class="pill ${relationTier(p).key === 'hostile' ? 'red' : 'amber'}">📰 ${relationTier(p).label}</span>` : ''}
        </div>
        <div class="pc-sub">${esc(p.name)}</div>
      </div>
      <div class="pc-price">
        <div class="v">${money(p.askPrice)}</div>
        <div class="k">球员身价</div>
      </div>
    </div>`;

  let body = '';
  if (signedRec) {
    body = `<div class="reveal good"><span class="rt">签约完成</span>
      成交价 ${money(signedRec.fee)}，相对身价节省 ${signedRec.saving}%${signedRec.how ? `（${esc(signedRec.how)}）` : ''}。</div>`;
  }

  if (r.data) {
    const pub = p.public;
    // 门将没有进球助攻，"每 N 分钟进一球"这一句对门将没有意义 —— 改用自己的数据。
    const dataLine = p.pos === '门将'
      ? `联赛 ${pub.apps} 场 ${pub.minutes} 分钟，${p.gk.cleanSheets} 次零封、失球 ${p.gk.ga}，扑救成功率 ${(p.gk.savePct * 100).toFixed(0)}%，平均评分 ${pub.rating}。`
      : `联赛 ${pub.apps} 场 ${pub.minutes} 分钟，${pub.goals} 球 ${pub.assists} 助，平均评分 ${pub.rating}。
      每 ${Math.round(pub.minutes / Math.max(pub.goals, 1))} 分钟进一球，每场 ${Math.round(pub.minutes / pub.apps)} 分钟。`;
    body += `<div class="reveal"><span class="rt">📊 数据核实（2025-26 赛季）</span>
      ${dataLine}
      ${p.deep ? `<br><em class="tiny">${esc(p.deep.healthNote)}</em>` : ''}</div>`;
  }
  if (r.live) {
    body += `<div class="reveal good"><span class="rt">🔭 现场考察报告</span>${esc(p.deep.verdict)}</div>`;
  }
  if (r.medical) {
    const [cls, label] = INJ_PILL(p.injury.level);
    body += `<div class="reveal ${p.injury.level === 'low' ? 'good' : p.injury.level === 'medium' ? 'warn' : 'bad'}">
      <span class="rt">🩺 医疗评估 · ${label}</span>${esc(p.injury.record)}<br><em>${esc(p.injury.riskText)}</em></div>`;
  }
  if (r.interview) {
    body += `<div class="reveal ${p.motivation.wantsMove ? 'good' : 'warn'}">
      <span class="rt">🎙️ 背景访谈</span>${esc(p.motivation.note)}</div>`;
  }
  // 第 5 维度：关系史调查 —— 决定这笔交易能不能谈、卖家会不会翻脸
  if (r.history) {
    const tier = relationTier(p);
    const risk = relationRisk(p);
    const cls = tier.key === 'hostile' ? 'bad' : tier.key === 'strained' ? 'warn' : tier.key === 'normal' ? 'info' : 'good';
    body += `<div class="reveal ${cls}">
      <span class="rt">📰 关系史调查 · ${tier.label}</span>
      ${esc(p.history.summary || '暂未发现异常。')}
      <br><em>${esc(p.history.detail || '')}</em>
      <div class="rel-flags">${
        [['playerWantsOut', '已公开示好下家'], ['strike', '有罢训/拒训前科'], ['fanBacklash', '与球迷关系破裂'],
         ['clubRefusesSale', '俱乐部公开拒卖'], ['contractDispute', '合同纠纷/续约破裂'], ['rivalry', '买卖双方是死敌']]
          .map(([k, label]) => `<span class="rel-flag ${p.history[k] ? 'on' : 'off'}">${p.history[k] ? '⚠' : '·'} ${label}</span>`).join('')
      }</div>
      <div class="rel-note">关系风险 <strong>${risk}/5</strong> —— ${esc(tier.open)}</div>
    </div>`;
  }

  // 风险条（仅在医疗评估后显示）
  if (r.medical) {
    const risk = p.deep.hiddenRisk;
    body += `<div class="risk-meter">
      <span class="muted">综合风险</span>
      <div class="risk-bar"><i style="width:${risk * 10}%;background:${RISK_COLOR(risk)}"></i></div>
      <span style="color:${RISK_COLOR(risk)};font-weight:700">${RISK_LABEL(risk)} ${risk}/10</span>
    </div>`;
  }

  // 估值判断（考察后解锁）—— 这是考察的核心回报。
  // 2026-09-18 用户拍板：不显示"公允身价"点值、也不显示"合理报价区间"数字，
  // 只给方向性判断（要价偏低/偏高/适中）。球探给的是"这人值不值这个价"的方向，
  // 不是可以直接照着出价的精确数字 —— 精确数字会泄底价、让谈判退化成按计算器。
  const val = valuation(p);
  if (val) {
    const overpriced = p.askPrice > val.high;
    const bargain = p.askPrice < val.low;
    const tone = bargain ? 'good' : overpriced ? 'bad' : 'warn';
    const label = bargain ? '身价偏低 —— 值得果断出手' : overpriced ? '身价明显偏高 —— 有压价空间' : '身价适中 —— 可争取小幅折扣';
    body += `<div class="reveal ${tone}" style="margin-top:10px">
      <span class="rt">💰 估值判断 · 基于 ${val.known} 项考察</span>
      球员身价 ${money(p.askPrice)}。<br>
      <strong>${label}</strong>
      ${val.note ? `<br><em class="tiny">⚠ ${val.note}</em>` : ''}
    </div>`;
  }

  // 考察按钮（本队现役不进这张名单，见 playerCard 顶部注）
  if (!signedRec && !p._walked) {
    const btns = Object.values(SCOUT_ACTIONS).map(a => {
      const done = r[a.key];
      const poor = S.scoutPoints < a.cost;
      return `<button class="btn btn-sm" data-scout="${a.key}" data-player="${p.id}"
        ${done || poor ? 'disabled' : ''} title="${esc(a.desc)}　【对估值的作用】${esc(a.est)}">
        ${a.icon} ${done ? '已考察' : a.name}<span class="cost">${a.cost} 点</span></button>`;
    }).join('');
    body += `<div class="scout-bar">${btns}</div>`;
    // 说清"哪一项才真的提升估值精度"。五项里只有医疗评估能收窄区间，
    // 不说清的话玩家会花点数换来一堆"估值纹丝不动"的报告，以为考察是骗人的。
    body += `<div class="scout-legend">
      <strong>对估值的作用</strong>：` +
      Object.values(SCOUT_ACTIONS).map(a => `${a.icon} ${esc(a.name)} —— ${esc(a.est)}`).join('　·　') +
      `</div>`;

    const canTalk = r.data || r.live || r.medical || r.interview;
    if (!windowOpen()) {
      // 2026-09-21：关窗后不再渲染谈判入口（引擎本就会拒绝，但按钮可见会误导）。
      // 注意：关窗可能发生在谈判桌内，桌内按钮保持可用以免软锁（见 L47 注释）——只动名单卡。
      body += `<div class="reveal warn" style="margin-top:10px">
        <span class="rt">⏰ 转会窗已关闭</span>
        夏窗已经关窗，无法再开启新的谈判。已开局未完成的谈判仍可在谈判桌内了结。
      </div>`;
    } else {
      body += `<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-primary btn-sm" data-nego="${p.id}" style="flex:1">
          ${p._negotiation
            ? `回到谈判桌（第 ${p._negotiation.round} 轮）`
            : canTalk ? '进入谈判桌' : '直接进入谈判（未考察，风险自负）'}
        </button>
        ${releaseClause(p) != null
          ? `<button class="btn btn-sm" data-clause="${p.id}"
              title="触发违约金条款：跳过整场谈判，只花 ${SELL.clauseDays} 天直接成交。价格是他的真实解约金 £${releaseClause(p).toFixed(1)}m —— 贵，但省时间。还要占用 £${termsLimits(p).wage.ask}k/周 薪资空间。">
              💸 付违约金 ${money(releaseClause(p))}</button>`
          : ''}
        ${S.terms && S.terms.kind === 'loan' && S.terms.playerId === p.id
          ? `<button class="btn btn-sm btn-primary" data-loan="${p.id}">🤝 回到租借桌（第 ${S.terms.round} 轮）</button>`
          : `<button class="btn btn-sm" data-loan="${p.id}"
              title="租借：不花转会费、不占预算，你只承担一部分薪水。桌上谈三样 —— 承担比例、租期（一赛季 / 半赛季）、要不要买断（含买断金）。所有球员都谈得上；要价按他的处境分档：${LOAN.youngAge} 岁及以下算新星（薪水底线高，但接受纯租借），${LOAN.youngAge} 岁以上算冗员（薪水底线低，但要求买断）。">
              🤝 租借（不花转会费）</button>`}
      </div>`;
    }
  }

  return `<div class="card player-card ${signedRec ? 'signed' : ''} ${p._walked ? 'walked' : ''}">
    ${header}${body}</div>`;
}

function renderScout() {
  if (!S.team) return renderSelect();
  markView('scout');

  // 可选目标（不含本队现役球员）
  const all = PLAYERS.filter(p => p._available !== false);
  const market = all;

  // 搜索范围：五大联赛所有球队的球员，但排除本队现役
  const searched = applyFilter(PLAYERS);
  const searching = FILTER.league !== '全部' || FILTER.pos !== '全部' || !!FILTER.q.trim();
  const sorted = searched;

  // 董事会要求达成情况 —— 判据在引擎里（needsCoverage），界面不自己算。
  // ⚠️ 这里原本有一份自己的 needMatch；2026-09-23 加了租借之后它与结算的口径立刻分叉
  //    （结算认租进来的人、这里只认买下的）。同一事实只在一处登记。
  //    文案里"已补"三个字要保持出现在**所有已覆盖**的状态上（半赛季租入是"折半"，
  //    它仍然是补上了，只是分少一半）—— 闸门按 /已补|待补/ 数 pills。
  const cov = needsCoverage();
  const needsHtml = cov.needs.map((pos, i) => {
    const w = cov.coverage[i];
    const txt = w >= 1 ? '✓ 已补' : w > 0 ? '◐ 已补（折半）' : '待补';
    return `<span class="pill ${w > 0 ? 'green' : 'amber'}">${pos} ${txt}</span>`;
  }).join(' ');

  // 联赛标签，带各联赛球员数（计数尊重当前的位置筛选，反之亦然）
  const leagueFiltered = FILTER.league === '全部' ? all : all.filter(p => p.league === FILTER.league);
  const posFiltered = FILTER.pos === '全部' ? all : all.filter(p => p.pos === FILTER.pos);
  const leagueTabs = ['全部', ...LEAGUES.map(l => l.id)];
  const tabsHtml = leagueTabs.map(lg => {
    const n = lg === '全部' ? posFiltered.length : posFiltered.filter(p => p.league === lg).length;
    const label = lg === '全部' ? '全部' : (LEAGUES.find(l => l.id === lg)?.flag + ' ' + lg);
    return `<button class="lg-tab ${FILTER.league === lg ? 'on' : ''}" data-lg="${esc(lg)}">
      ${esc(label)}<span class="n">${n}</span></button>`;
  }).join('');

  const posTabs = ['全部', ...POS_ORDER];
  const posInPool = new Set(all.map(p => p.pos)); // 池里根本没有的位置不显示 tab（联赛内 0 人仍显示）
  const posTabsHtml = posTabs.map(pos => {
    if (pos !== '全部' && !posInPool.has(pos)) return '';
    const n = pos === '全部' ? leagueFiltered.length : leagueFiltered.filter(p => p.pos === pos).length;
    return `<button class="lg-tab ${FILTER.pos === pos ? 'on' : ''}" data-pos="${esc(pos)}">
      ${esc(pos)}<span class="n">${n}</span></button>`;
  }).join('');

  app.innerHTML = `
    <div class="layout">
      <div>
        <div class="card card-pad" style="margin-bottom:14px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px">
          <div>
            <h2>球探室</h2>
            <p class="muted tiny" style="margin-top:3px">市场上 ${market.filter(p => !p._signed).length} 名可选目标 · 董事会要求：${needsHtml}</p>
          </div>
          <div class="tiny muted">球探点 <strong style="color:var(--text)">${S.scoutPoints}</strong> / ${S.scoutMax}</div>
        </div>

        <div class="card card-pad search-panel">
          <div class="search-row">
            <div class="search-box">
              <span class="s-icon">🔍</span>
              <input id="q" type="text" placeholder="搜索球员名、球队、位置、经纪公司…（如：穆阿尼 / 曼联 / 前锋）"
                     value="${esc(FILTER.q)}" autocomplete="off">
              <button class="s-clear" id="q-clear" title="清空" ${FILTER.q ? '' : 'hidden'}>✕</button>
            </div>
            <button class="btn btn-sm btn-ghost" id="q-reset" ${searching ? '' : 'hidden'}>重置</button>
          </div>
          <div class="lg-tabs">${tabsHtml}</div>
          <div class="lg-tabs" style="margin-top:6px">${posTabsHtml}</div>
          <div class="search-hint" ${searching ? '' : 'hidden'}>${searchHintHtml(sorted)}</div>
        </div>

        <div class="player-list">
          ${sorted.length ? sorted.map(playerCard).join('') : emptyStateHtml(PLAYERS.length)}
        </div>
      </div>
      <div class="side" id="side"></div>
    </div>`;

  // ---- 搜索交互 ----
  const q = document.getElementById('q');
  if (q) {
    q.oninput = () => {
      FILTER.q = q.value;
      // 只重绘列表区与提示，避免输入框失焦
      rerenderList();
    };
    q.onkeydown = e => {
      if (e.key === 'Escape') { FILTER.q = ''; renderScout(); }
    };
  }
  const clearBtn = document.getElementById('q-clear');
  if (clearBtn) clearBtn.onclick = () => { FILTER.q = ''; renderScout(); q && q.focus(); };
  const resetBtn = document.getElementById('q-reset');
  if (resetBtn) resetBtn.onclick = () => { FILTER.q = ''; FILTER.league = '全部'; FILTER.pos = '全部'; renderScout(); };

  app.querySelectorAll('[data-lg]').forEach(b => {
    b.onclick = () => { FILTER.league = b.dataset.lg; renderScout(); };
  });
  app.querySelectorAll('[data-pos]').forEach(b => {
    b.onclick = () => { FILTER.pos = b.dataset.pos; renderScout(); };
  });

  bindCardActions();
  renderSide();
}

// 搜索提示文案
function searchHintHtml(sorted) {
  return `找到 <strong>${sorted.length}</strong> 名球员` +
    (FILTER.league !== '全部' ? ` · ${esc(FILTER.league)}` : '') +
    (FILTER.pos !== '全部' ? ` · 位置：${esc(FILTER.pos)}` : '') +
    (FILTER.q.trim() ? ` · 关键词"${esc(FILTER.q.trim())}"` : '');
}

// 空结果提示
function emptyStateHtml(total) {
  return `
    <div class="card card-pad empty-state">
      <div style="font-size:28px;margin-bottom:8px">🔍</div>
      <div><strong>没有找到匹配的球员</strong></div>
      <div class="muted tiny" style="margin-top:6px">
        搜索范围是五大联赛各队的 ${total} 名球员，本队现役球员不在其中。换个关键词试试，或者点"重置"看全部名单。
      </div>
    </div>`;
}

// 只重绘球员列表与辅助控件状态（关键词输入时用，保证输入框不失焦）
function rerenderList() {
  const searched = applyFilter(PLAYERS);
  const sorted = searched;
  const searching = FILTER.league !== '全部' || FILTER.pos !== '全部' || !!FILTER.q.trim();
  const total = PLAYERS.length;

  const list = document.querySelector('.player-list');
  if (!list) return renderScout();
  list.innerHTML = sorted.length ? sorted.map(playerCard).join('') : emptyStateHtml(total);

  // 同步"清空""重置"按钮与结果提示的显隐
  const clr = document.getElementById('q-clear');
  if (clr) clr.hidden = !FILTER.q;
  const rst = document.getElementById('q-reset');
  if (rst) rst.hidden = !searching;
  const hint = document.querySelector('.search-hint');
  if (hint) {
    hint.hidden = !searching;
    hint.innerHTML = searchHintHtml(sorted);
  }
  // 同步联赛 / 位置标签高亮
  app.querySelectorAll('[data-lg]').forEach(b => {
    b.classList.toggle('on', b.dataset.lg === FILTER.league);
  });
  app.querySelectorAll('[data-pos]').forEach(b => {
    b.classList.toggle('on', b.dataset.pos === FILTER.pos);
  });

  bindCardActions();
}

// 绑定球员卡上的考察 / 谈判按钮
function bindCardActions() {
  app.querySelectorAll('[data-scout]').forEach(b => {
    b.onclick = () => {
      const res = scout(b.dataset.player, b.dataset.scout);
      if (!res.ok) alert(res.msg);
      renderScout(); renderBar(); renderSide();
    };
  });
  app.querySelectorAll('[data-nego]').forEach(b => {
    b.onclick = () => {
      const res = beginNegotiation(b.dataset.nego);
      if (!res.ok) { alert(res.msg); return; }
      renderNegotiation(); renderBar(); renderSide();
    };
  });
  app.querySelectorAll('[data-clause]').forEach(b => {
    b.onclick = () => {
      const id = b.dataset.clause;
      const p = PLAYERS.find(x => x.id === id);
      const fee = releaseClause(p);
      if (!confirm(`直接支付 ${p.cn} 的违约金 ${money(fee)}？\n\n` +
        `· 跳过整场谈判，只花 ${SELL.clauseDays} 天（正常谈一轮要 ${WINDOW.daysPerOffer} 天，通常要谈好几轮）\n` +
        `· 占用 £${termsLimits(p).wage.ask}k/周 薪资空间\n` +
        `· 价格是身价的 ${(fee / p.askPrice).toFixed(2)} 倍，价格评级会是 D —— 你买的是时间`)) return;
      const res = payClause(id);
      if (!res.ok) { alert(res.msg); return; }
      if (res.grade) alert(signingAlert(p, fee, res.grade));
      renderScout(); renderBar(); renderSide();
    };
  });
  // 租借（2026-09-23）：开一张租借桌。桌上已经有同一个人的租借桌时 beginLoan 会接着谈，
  // 不重建 —— 所以这里不需要（也不该）自己判"是不是重进"，那是引擎的单一入口。
  app.querySelectorAll('[data-loan]').forEach(b => {
    b.onclick = () => {
      const res = beginLoan(b.dataset.loan);
      if (!res.ok) { alert(res.msg); return; }
      renderTerms(); renderBar(); renderSide();
    };
  });
}

// ---------- 我的阵容（挂牌 / 续约 / 收款）----------
// 出售机制的全部入口。卡片把三样真机制全摊开：
// 周薪（卖人返还薪资空间）、合同年数（决定卖价折扣与违约金倍数）、违约金（别人付了你就得放人）。
function renderSquad() {
  if (!S.team) return renderSelect();
  markView('squad');
  const sq = squad();
  const totalWage = sq.reduce((a, p) => a + p.wage, 0);
  const totalAsk = sq.reduce((a, p) => a + p.askPrice, 0);
  const discOf = p => SELL.contractDiscount[Math.max(1, p.contractLeft || 1)] ?? 1;

  app.innerHTML = `
    <div class="layout">
      <div>
        <div class="card card-pad" style="margin-bottom:14px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px">
          <div>
            <h2>我的阵容</h2>
            <p class="muted tiny" style="margin-top:3px">
              ${sq.length} 名球员 · 身价合计 ${money(totalAsk)} · 周薪合计 £${totalWage}k
              · 薪资空间剩 £${S.wageRoom}k/周${S.sold.length ? ` · 本窗已卖出 ${S.sold.length} 人` : ''}${S.loanedIn.length ? ` · 已租入 ${S.loanedIn.length} 人` : ''}${S.loanedOut.length ? ` · 已租出 ${S.loanedOut.length} 人` : ''}
            </p>
          </div>
          <button class="btn btn-sm btn-ghost" id="btn-back-scout">← 回到球探室</button>
        </div>

        <div class="card card-pad" style="margin-bottom:14px">
          <h3 style="margin-bottom:8px">怎么卖 / 怎么租出去</h3>
          <p class="muted tiny" style="margin:0">
            <strong>挂牌</strong>会招来买家的报价（每个周边界 ${(SELL.offerChanceListed * 100).toFixed(0)}% 概率来一份），代价是每份报价被压 ${((1 - SELL.listedDiscount) * 100).toFixed(0)}%；
            <strong>不挂牌</strong>也有人问，但概率低（${(SELL.offerChanceIdle * 100).toFixed(0)}%，且身价需 ≥ ${money(SELL.offerIdleMin)}），
            好处是对方反而加价 ${((SELL.idlePremium - 1) * 100).toFixed(0)}%。报价 ${SELL.offerLifeDays} 天不处理即作废，同时最多挂 ${SELL.maxPending} 份。<br>
            <strong>合同时长直接决定卖价</strong>：剩 1 年只值 ${(SELL.contractDiscount[1] * 100).toFixed(0)}%、剩 2 年 ${(SELL.contractDiscount[2] * 100).toFixed(0)}%、≥3 年不打折 —— 所以"先续约再卖"是正经打法。<br>
            <strong>违约金是双向的</strong>：你能付别人的（市场卡片上的「付违约金」，只对真实带条款的球员出现），别人也能付你的 ——
            现实里带解约金条款的球员是少数（西甲法律强制人人都有、英超全联赛只有 4 人），没条款的人这条快速通道对谁都关闭。
            带真实条款且没挂牌的球员，每周有 ${(SELL.clausePoach * 100).toFixed(0)}% 概率被直接付条款带走，<b>你无权拒绝</b>（条款是写死的法律事实，不看身价）。
            续约能把违约金抬到 ${SELL.renewClauseMult} 倍（真被挖走时拿到的钱也更多）。
          </p>
          <p class="muted tiny" style="margin:8px 0 0">
            <strong>出租走的是另一张牌</strong>（卡上的「挂出租牌」）：不换钱、换租 —— 每个周边界
            ${(LOAN.rentOfferChanceListed * 100).toFixed(0)}% 概率有俱乐部上门谈条件（承担多少薪水、租一赛季还是半赛季、要不要买断），
            你只能接受或把承担比例往上还一次（最多抬 ${(LOAN.rentCounterRoom * 100).toFixed(0)}%）。
            腾出的薪资空间是<strong>对方承担的那部分</strong>，不是全额 —— 而租期内他不在你的阵容里：卖不掉、续不了约。
            出租<strong>不计分</strong>（没有卖价就没有可比价格）。
          </p>
        </div>

        ${(S.loanedIn.length || S.loanedOut.length) ? `
        <div class="card card-pad" style="margin-bottom:14px">
          <h3 style="margin-bottom:8px">本窗租借</h3>
          ${S.loanedIn.length ? `
          <div class="tiny muted" style="margin-bottom:4px">租进来的（${S.loanedIn.length} 人 · 关键位置达成按租期算：一赛季算满、半赛季减半）</div>
          ${S.loanedIn.map(l => `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 0;border-bottom:1px solid var(--border);flex-wrap:wrap">
            <span class="tiny" style="min-width:0"><strong>${esc(l.name)}</strong> · 从 ${esc(l.club)} ·
              ${l.spell ? '一赛季' : '半赛季'} · 承担他 ${l.pct}% 薪水（占用 £${l.wageCost}k/周）·
              ${l.buyout > 0 ? `买断 <strong>${money(l.buyout)}</strong>` : '纯租借'}
            </span>
            ${l.buyout > 0
              ? `<button class="btn btn-sm btn-primary" data-buyout="${l.id}"
                  title="花买断金正式买下他：退还租借占用的薪资空间，改按他的合同计。与付违约金同一条路——跳过个人条款谈判、按他的首轮要求签。">
                  💼 行使买断（${money(l.buyout)}）</button>`
              : '<span class="tiny muted">无买断条款</span>'}
          </div>`).join('')}` : ''}
          ${S.loanedOut.length ? `
          <div class="tiny muted" style="margin:8px 0 4px">租出去的（${S.loanedOut.length} 人 · 租期内他不在你的阵容里）</div>
          ${S.loanedOut.map(l => `<div class="tiny" style="padding:6px 0;border-bottom:1px solid var(--border)">
            <strong>${esc(l.name)}</strong> · 租给 ${esc(l.to)} · ${l.spell ? '一赛季' : '半赛季'} ·
            对方承担 ${l.pct}% 薪水（腾出 £${l.wageCost}k/周）·
            ${l.buyout > 0 ? `含买断条款 ${money(l.buyout)}（他行使就照价收钱）` : '纯租借，租期结束他会回来'}
          </div>`).join('')}` : ''}
        </div>` : ''}

        <div class="player-list">
          ${sq.length ? sq.map(p => squadCard(p, discOf(p))).join('') : '<div class="empty">你的阵容已经清空了。</div>'}
        </div>
      </div>
      <div class="side" id="side"></div>
    </div>`;

  document.getElementById('btn-back-scout').onclick = () => renderScout();
  bindSquadActions();
  renderSide();
}

function squadCard(p, disc) {
  const clause = releaseClause(p);
  const offers = S.pendingOffers.filter(o => o.playerId === p.id);
  return `<div class="card player-card">
    <div class="pc-head">
      <div class="pc-avatar">${esc(p.pos)}</div>
      <div class="pc-main">
        <div class="pc-name">
          <strong>${esc(p.cn)}</strong>
          <span class="pill gray">${p.age} 岁</span>
          <span class="pill gray">合同剩 ${p.contractLeft} 年</span>
          ${p._listed ? '<span class="pill blue">挂牌中</span>' : ''}
          ${p._rentListed ? '<span class="pill blue">出租牌中</span>' : ''}
          ${offers.length ? `<span class="pill green">收到 ${offers.length} 份报价</span>` : ''}
        </div>
        <div class="pc-sub">${esc(p.name)}</div>
      </div>
      <div class="pc-price">
        <div class="v">${money(p.askPrice)}</div>
        <div class="k">身价</div>
      </div>
    </div>
    <div class="kv" style="margin-top:10px">
      <div><div class="k">周薪</div><div class="v">£${p.wage}k</div></div>
      <div><div class="k">违约金</div><div class="v" style="color:var(--bad)">${clause != null ? money(clause) : '无条款'}</div></div>
      <div><div class="k">按现状约能卖到</div><div class="v">${money(p.askPrice * disc)}</div></div>
      <div><div class="k">合同折价</div><div class="v" style="color:${disc < 1 ? 'var(--warn)' : 'var(--good)'}">×${disc}</div></div>
    </div>
    <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      ${p._listed
        ? `<button class="btn btn-sm" data-unlist="${p.id}">撤下挂牌</button>`
        : `<button class="btn btn-sm" data-list="${p.id}">挂牌出售</button>`}
      ${p._rentListed
        ? `<button class="btn btn-sm" data-unrent="${p.id}">撤下出租牌</button>`
        : `<button class="btn btn-sm" data-rent="${p.id}"
            title="挂出租牌：不换钱、换租 —— 腾出的是对方承担的那部分薪水（不是全额）。有俱乐部想租就会上门谈条件，条件由你接受或还价。">
            🔄 挂出租牌</button>`}
      <button class="btn btn-sm" data-renew="${p.id}"
        title="花 ${SELL.renewDayCost} 天，涨薪 ${(SELL.renewWageRaise * 100).toFixed(0)}%（从薪资空间扣 £${Math.round(p.wage * SELL.renewWageRaise)}k/周），合同 +${SELL.renewYears} 年${clause != null ? `，违约金 ×${SELL.renewClauseMult}` : ''}">
        📝 续约 → 合同 ${p.contractLeft + SELL.renewYears} 年${clause != null ? ` / 违约金 ${money(clause * SELL.renewClauseMult)}` : ''}</button>
    </div>
  </div>`;
}

function bindSquadActions() {
  app.querySelectorAll('[data-list]').forEach(b => {
    b.onclick = () => { const r = listForSale(b.dataset.list); if (!r.ok) alert(r.msg); renderSquad(); renderBar(); };
  });
  app.querySelectorAll('[data-unlist]').forEach(b => {
    b.onclick = () => { const r = unlistPlayer(b.dataset.unlist); if (!r.ok) alert(r.msg); renderSquad(); };
  });
  app.querySelectorAll('[data-renew]').forEach(b => {
    b.onclick = () => {
      const r = renewContract(b.dataset.renew);
      if (!r.ok) { alert(r.msg); return; }
      alert(`📝 续约完成：合同剩 ${r.contractLeft} 年，周薪 £${r.wage}k${r.clause != null ? `，违约金抬到 ${money(r.clause)}` : ''}。`);
      renderSquad(); renderBar();
    };
  });
  // 出租牌（2026-09-23）：与出售挂牌是两张牌 —— 不换钱、换租（外加腾一份薪水）。
  app.querySelectorAll('[data-rent]').forEach(b => {
    b.onclick = () => { const r = listForRent(b.dataset.rent); if (!r.ok) alert(r.msg); renderSquad(); };
  });
  app.querySelectorAll('[data-unrent]').forEach(b => {
    b.onclick = () => { const r = unlistRent(b.dataset.unrent); if (!r.ok) alert(r.msg); renderSquad(); };
  });
  // 行使租借买断条款：走引擎的 exerciseBuyout（一笔真实买入），界面不自己算账。
  app.querySelectorAll('[data-buyout]').forEach(b => {
    b.onclick = () => {
      const p = PLAYERS.find(x => x.id === b.dataset.buyout);
      const rec = S.loanedIn.find(l => l.id === b.dataset.buyout);
      if (!p || !rec) { renderSquad(); return; }
      if (!confirm(`行使 ${p.cn} 的买断条款？\n\n· 花 £${rec.buyout.toFixed(1)}m 从 ${rec.club} 正式买下他\n` +
        `· 退还租借占用的 £${rec.wageCost}k/周，改按他自己的合同计 £${termsLimits(p).wage.ask}k/周\n` +
        `· 花 ${SELL.clauseDays} 天 —— 与付违约金同一条路，**跳过个人条款谈判**，按他的首轮要求签\n` +
        `· 本窗买进的人不能转卖（他也不会回 ${rec.club} 了）`)) return;
      const r = exerciseBuyout(b.dataset.buyout);
      if (!r.ok) { alert(r.msg); return; }
      if (r.grade) alert(signingAlert(p, rec.buyout, r.grade));
      renderSquad(); renderBar(); renderSide();
    };
  });
}

// 时间或账目变了之后重绘当前视图（报价处理完要立刻看到预算/空间的变化）
function refreshView() {
  renderBar();
  if (S.phase === 'result') return;
  if (S.phase === 'terms') return renderTerms();
  if (LAST_VIEW === 'squad') renderSquad();
  else if (LAST_VIEW === 'negotiate') renderNegotiation();
  else renderScout();
}

// ---------- 侧栏（日志 + 战报）----------
function renderSide() {
  const side = document.getElementById('side');
  if (!side) return;
  const budgetPct = (S.budgetUsed / S.budget) * 100;
  // 收件箱里混着两种报价（卖价单 / 求租单）——它们的"价"不是同一个东西：一个是金额（m）、
  // 一个是**他承担的薪水比例**（%）。下面三个按钮的路径**都还是 respondOffer** —— UI 不另算价格。
  const isRent = o => o.kind === 'rent';
  const offerHead = o => (isRent(o)
    ? `承担 ${o.pct}% 薪水`
    : money(o.amount));
  const offerSub = o => (isRent(o)
    ? `${o.spell ? '一赛季' : '半赛季'} · ${o.buyout > 0 ? `买断金 ${money(o.buyout)}` : '纯租借（不含买断）'}`
    : '');
  const offerCeil = o => (isRent(o) ? `最多能还到 ${rentCounterCeiling(o)}%` : `最多能还到 ${money(counterCeiling(o))}`);

  side.innerHTML = `
    ${S.pendingOffers.length ? `
    <div class="card card-pad">
      <h3 style="margin-bottom:10px">📨 上门报价 / 求租 · ${S.pendingOffers.length}</h3>
      ${S.pendingOffers.map(o => `<div style="padding:8px 0;border-bottom:1px solid var(--border)">
        <div class="tiny" style="display:flex;justify-content:space-between;gap:8px">
          <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><strong>${esc(o.playerName)}</strong> · ${esc(o.club)}${isRent(o) ? ' <span class="pill gray">求租</span>' : ''}</span>
          <span style="font-variant-numeric:tabular-nums;font-weight:700">${offerHead(o)}</span>
        </div>
        ${offerSub(o) ? `<div class="tiny muted" style="margin-top:3px">${offerSub(o)}</div>` : ''}
        <div class="tiny muted" style="margin:3px 0 6px">
          第 ${o.expiresDay} 天前有效（还剩 ${Math.max(0, o.expiresDay - S.day)} 天）· ${offerCeil(o)}${o.countered ? ' · 已还过价' : ''}
        </div>
        <div style="display:flex;gap:6px">
          <button class="btn btn-sm btn-primary" data-acc="${o.id}">接受</button>
          <button class="btn btn-sm" data-cnt="${o.id}">还价</button>
          <button class="btn btn-sm btn-ghost" data-rej="${o.id}">拒绝</button>
        </div>
        ${COUNTER_DRAFT && COUNTER_DRAFT.id === o.id ? `
        <div style="display:flex;gap:6px;align-items:center;margin-top:8px">
          <input class="offer-input" id="cnt-inp" type="number" step="${isRent(o) ? '1' : '0.5'}" min="${isRent(o) ? '1' : '0.5'}"
                 style="max-width:110px" value="${COUNTER_DRAFT.value}" />
          <span class="tiny muted">${isRent(o) ? '%' : 'm'}</span>
          <button class="btn btn-sm btn-primary" data-cnt-ok="${o.id}">确认还价</button>
          <button class="btn btn-sm btn-ghost" data-cnt-cancel="1">取消</button>
        </div>
        <div class="tiny muted" style="margin-top:4px">还价一次就定生死：他接了成交，超上限直接撤回。</div>` : ''}
      </div>`).join('')}
    </div>` : ''}
    <div class="card card-pad">
      <h3 style="margin-bottom:10px">预算使用</h3>
      <div class="tiny muted">已用 ${money(Math.max(0, S.budgetUsed))} / 预算 ${money(S.budget)}</div>
      <div class="progress"><i style="width:${Math.max(0, Math.min(100, budgetPct))}%"></i></div>
      <div class="tiny muted" style="margin-top:6px">可用 ${money(S.budget - S.budgetUsed)}${S.sold.length ? '（含卖人回笼的资金）' : ''}</div>
      <div style="display:flex;justify-content:space-between;margin-top:10px" class="tiny muted">
        <span>薪资空间（供新援）</span><span>£${S.wageRoom}k / 周</span>
      </div>
      <div style="display:flex;justify-content:space-between;margin-top:10px" class="tiny muted">
        <span>夏窗进度</span><span>第 ${S.day} / ${S.maxDay} 天（第 ${S.week} 周）</span>
      </div>
      <div class="progress"><i style="width:${(S.day / S.maxDay) * 100}%;background:var(--warn)"></i></div>
      <div style="display:flex;justify-content:space-between;margin-top:8px" class="tiny muted">
        <span>每次报价 +${WINDOW.daysPerOffer} 天</span><span>${S.tradedAway ? `${S.tradedAway} 人被别队买走` : '市场上目标充足'}</span>
      </div>
    </div>
    ${S.signed.length ? `
    <div class="card card-pad">
      <h3 style="margin-bottom:10px">你的签约</h3>
      ${S.signed.map(s => `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--border)" class="tiny">
        <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><strong>${esc(s.name)}</strong></span>
        <span style="display:flex;align-items:center;gap:6px;flex:none">
          <span class="pill ${GRADE_TONE(s.grade)}" title="${esc(s.gradeLabel || '')}">${s.grade || '—'}</span>
          <span style="font-variant-numeric:tabular-nums">${money(s.fee)}
          <span style="color:${s.saving > 10 ? 'var(--good)' : s.saving > 0 ? 'var(--warn)' : 'var(--bad)'}">${s.saving > 0 ? '↓' : '↑'}${Math.abs(s.saving)}%</span></span>
        </span>
      </div>`).join('')}
    </div>` : ''}
    ${S.sold.length ? `
    <div class="card card-pad">
      <h3 style="margin-bottom:10px">你的出售</h3>
      ${S.sold.map(s => `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--border)" class="tiny">
        <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><strong>${esc(s.name)}</strong>${s.forced ? ' <span class="pill red">被挖</span>' : ''}</span>
        <span style="display:flex;align-items:center;gap:6px;flex:none">
          <span style="font-variant-numeric:tabular-nums">${money(s.fee)}
          <span style="color:${s.premium >= 0 ? 'var(--good)' : 'var(--bad)'}">${s.premium >= 0 ? '↑' : '↓'}${Math.abs(s.premium)}%</span></span>
        </span>
      </div>`).join('')}
      <div class="tiny muted" style="margin-top:8px">回笼 ${money(S.sold.reduce((a, s) => a + s.fee, 0))} · 腾出 £${S.sold.reduce((a, s) => a + s.wage, 0)}k/周</div>
    </div>` : ''}
    <div class="card card-pad">
      <h3 style="margin-bottom:10px">总监日志</h3>
      <div class="log">
        ${S.log.map(l => `<div class="log-item ${l.kind}"><div class="t">${l.t}</div>${esc(l.text)}</div>`).join('') || '<div class="muted tiny">暂无记录</div>'}
      </div>
    </div>`;

  // 报价收件箱的三个按钮。所有路径都走引擎的 respondOffer —— 不在 UI 里另算价格。
  // 成交提示（接受 / 还价成功两条路共用）。两种报价的返回值字段不同 —— 求租单没有 fee / premium，
  // 它回传的是 wageCost / pct。判 wageCost 分派，别在 UI 里按 kind 重算一遍。
  const doneAlert = o => r => alert(r.wageCost !== undefined
    ? `🔄 出租成交：${o.playerName} 租给 ${o.club} —— 对方承担 ${r.pct}% 薪水（${r.spell ? '一赛季' : '半赛季'}），腾出 £${r.wageCost}k/周 薪资空间。`
    : `💰 成交：${money(r.fee)}（相对身价${r.premium >= 0 ? '溢价' : '折价'} ${Math.abs(r.premium)}%）`);

  side.querySelectorAll('[data-acc]').forEach(b => {
    b.onclick = () => {
      const o = S.pendingOffers.find(x => x.id === +b.dataset.acc);
      const r = respondOffer(+b.dataset.acc, 'accept');
      if (!r.ok) { alert(r.msg); renderSide(); return; }
      if (r.withdrawn) alert(`对方撤回了报价（他们的上限是 ${money(r.ceiling)}）。`);
      else if (o) doneAlert(o)(r);
      refreshView();
    };
  });
  side.querySelectorAll('[data-cnt]').forEach(b => {
    b.onclick = () => {
      const o = S.pendingOffers.find(x => x.id === +b.dataset.cnt);
      if (!o) { renderSide(); return; }
      // 打开这张卡片自己的输入框（默认填到他的上限，改小就是让步）。
      // ⚠️ 两种报价的上限不是同一个函数：卖价单是金额（counterCeiling），求租单是比例（rentCounterCeiling）。
      COUNTER_DRAFT = { id: o.id, value: isRent(o) ? rentCounterCeiling(o) : counterCeiling(o) };
      renderSide();
      const el = document.getElementById('cnt-inp');
      if (el) el.focus();
    };
  });
  side.querySelectorAll('[data-cnt-cancel]').forEach(b => {
    b.onclick = () => { COUNTER_DRAFT = null; renderSide(); };
  });
  side.querySelectorAll('[data-cnt-ok]').forEach(b => {
    const submit = () => {
      const o = S.pendingOffers.find(x => x.id === +b.dataset.cntOk);
      if (!o) { COUNTER_DRAFT = null; renderSide(); return; }
      const el = document.getElementById('cnt-inp');
      const want = el ? parseFloat(el.value) : NaN;
      if (!isFinite(want) || want <= 0) { alert(`请输入有效的还价${isRent(o) ? '比例（%）' : '金额（m）'}`); return; }
      COUNTER_DRAFT = null;
      const r = respondOffer(o.id, 'counter', want);
      if (!r.ok) { alert(r.msg); renderSide(); return; }
      if (r.withdrawn) alert(`对方撤回了报价（他们的上限是 ${isRent(o) ? `${r.ceiling}%` : money(r.ceiling)}）。${o.playerName} 还在你队里。`);
      else doneAlert(o)(r);
      refreshView();
    };
    b.onclick = submit;
    const inp = document.getElementById('cnt-inp');
    if (inp) inp.onkeydown = e => { if (e.key === 'Enter') submit(); };
  });
  side.querySelectorAll('[data-rej]').forEach(b => {
    b.onclick = () => {
      const r = respondOffer(+b.dataset.rej, 'reject');
      if (!r.ok) alert(r.msg);
      renderSide();
    };
  });
}

// ---------- 谈判桌 ----------
function renderNegotiation() {
  const p = S.activePlayer, n = S.deal;
  if (!p || !n) return renderScout();
  markView('negotiate');
  const chips = availableChips(p);
  const selected = new Set();
  const rec = recommendOffer(p) || { amount: +(n.currentAsk * 0.8).toFixed(1), low: 0, high: n.currentAsk, basis: 'first', note: '' };

  const border = t => t === 'left' ? 'var(--accent)' : 'var(--accent)';
  app.innerHTML = `
    <div class="neg-wrap">
      <button class="btn btn-sm btn-ghost" id="btn-back" style="margin-bottom:14px">← 离开谈判桌</button>
      <div class="card card-pad">
        <div class="neg-head">
          <div class="pc-avatar" style="width:64px;height:52px;font-size:14px">${esc(p.pos)}</div>
          <div style="flex:1;min-width:180px">
            <h2>${esc(p.cn)} <span class="pill blue">${esc(p.league)}</span> <span class="pill gray">${p.age} 岁</span></h2>
            <p class="muted tiny">${esc(p.club)} 体育总监 · 合同剩 ${p.contractLeft} 年 · 球员身价 ${money(p.askPrice)}</p>
          </div>
        </div>
        <div class="neg-head" style="margin-bottom:0">
          <div class="neg-ask">
            <div class="k">对方当前报价</div>
            <div class="v" id="ask-val">${money(n.currentAsk)}</div>
          </div>
          <div class="patience">
            <div style="display:flex;justify-content:space-between" class="tiny muted">
              <span>对方耐心</span><span id="pat-val">${n.patience}%</span>
            </div>
            <div class="bar"><i id="pat-bar" style="width:${n.patience}%;background:${n.patience > 60 ? 'var(--good)' : n.patience > 30 ? 'var(--warn)' : 'var(--bad)'}"></i></div>
            <div class="round-track" style="margin:12px 0 0">
              ${Array.from({ length: n.maxRound }, (_, i) => `<i class="${i < n.round - 1 ? 'done' : ''}"></i>`).join('')}
            </div>
            <div class="tiny muted" style="margin-top:6px">第 ${n.round} / ${n.maxRound} 轮谈判
              <span title="轮数上限按你解锁的磨价筹码数动态决定：筹码 2 个 3 轮 / 3 个 4 轮 / 4 个及以上 5 轮。想多磨，先把功课做足。">（${n.chipsUnlocked} 个筹码 → ${n.maxRound} 轮）</span></div>
          </div>
        </div>
        <!-- 末轮预警条。三处措辞都是真浏览器实测出来的，改动前先读这段。
             ⚠️ 本文是写在 JS 模板字符串里的 HTML 注释：这里绝不能出现反引号，也不能出现美元加大括号
             （连"提到这个符号本身"都不行 —— 注释里写出来照样会被当成插值起点）。
             第一版就因为在注释里引用了带反引号的代码片段，模板字符串被提前闭合，整个内联脚本
             SyntaxError、游戏白屏；第二版想解释这个坑，又在注释里写出了那个符号组合，第二次白屏。
             要引用代码请用【】包起来。
             ① 「报价到当前要价 → 必定成交」【只在没勾筹码时成立】。
                engine.js 的两条成交判定都带 !angry 前置（line 784 / 789），
                而 angry 的来源之一是筹码（line 684 逐筹码掷风险 + line 706 overChip 生效筹码 ≥3 个时额外 45%）。
                实测（.workbuddy/probe-angry-fullask.mjs，安苏·法蒂，各 4000 次）：
                  不勾筹码、报要价          → 4000/4000 成交
                  勾满 5 个筹码、报要价      → 1119/4000（28.0%），失败全部是"被施压战术激怒"
                  勾满筹码、报要价 × 3       → 28.9%（【加价救不回来】：angry 是先决条件）
                  勾最低风险的 2 个筹码      → 97.8%；勾到第 3 个 → 47.4%（overChip 门槛）
                  全池 66 名 ≥3 筹码的球员   → 成交率 17.9%~52%，平均 39.6%
                这是上一轮我自己写进去的坑：文案承诺"必定成交"，玩家照做却有约六成概率
                把球员永久弄丢，而末轮叠筹码省下的折扣通常是 0（已顶 30% 上限）。
             ② 「接受要价」不走筹码所以必定成交，但有预算闸门（completeSigning 里）——
                所以下面按剩余预算动态补一句，别写死"必定成交"。
             ③ "只加 1% 有 5/19 作废" 来自 .workbuddy/lastround-rescue.mjs 的 r5:plus1pct。
             ④ 2026-09-18 UI 改为【每轮只能打一个筹码】（radio 单选）。上面"勾满 5 个""勾到第 3 个"
                这些多筹码数据只在引擎层可达（makeOffer 仍接受数组，测试直接喂多个筹码），
                玩家界面勾不到多个 —— 所以下方显示文案已改成单筹码语境（"每个筹码都有翻脸风险，最高 34%"）。 -->
        ${n.round >= n.maxRound ? `
        <div class="harden-note last-round">
          ⚠️ <strong>这是最后一轮。</strong>再谈不拢，这笔交易<strong>在本局内永久作废</strong> ——
          同一局里 ${esc(p.club)} 不会再打开这条通道（球员也会从市场上划掉）。<br>
          <strong>确定的止损动作</strong>：把报价填到 <strong>${money(n.currentAsk)}</strong>
          （也就是对方当前报价）<strong>并且风险筹码一个都别勾</strong>，或者直接点下面的<strong>「接受对方报价」</strong>（它不走筹码）
          —— <strong>这两个动作必定成交</strong>。<br>
          ⚠️ <strong>末轮勾筹码要分风险看，别一刀切。</strong>每个筹码的翻脸判定都排在成交判定<strong>前面</strong>：一旦翻脸，报价再高也不认。
          高风险筹码（如"强调死敌关系"）翻脸概率高达 <strong>34%</strong>，而末轮一次不成就永久作废 ——
          省下的那点折扣远不值这个险。<strong>但零风险的「附加大额浮动条款」(9%) 是例外</strong>：
          它不掷翻脸，<strong>只要还没用掉</strong>，就跟报价一起挂上 —— 白赚 9%。<br>
          只往上抬一点点也是不够的：实测<strong>只加 1% 有 5/19 会直接作废</strong>，
          因为够不到成交线。要救就救得干脆，或者认了这个结果。
          ${(S.budget - S.budgetUsed) < n.currentAsk ? `<br>
          ⚠️ 另外：你现在的<strong>剩余预算只有 ${money(S.budget - S.budgetUsed)}</strong>，低于他当前报价 ——
          连「接受对方报价」也走不通。除非能一路压到剩余预算以内，否则这笔交易完不成。` : ''}
        </div>` : ''}
        ${n.abandons ? `
        <div class="harden-note">
          ⚠️ 你先前中断过 <strong>${n.abandons}</strong> 次这笔谈判（最多 ${MAX_ABANDONS} 次）。${esc(p.club)} 把开场价抬高了
          <strong>${Math.min(25, n.abandons * 5)}%</strong>、初始耐心压到 <strong>${n.patience}/100</strong> ——
          反复重开不是免费的重来，对方会记得。${MAX_ABANDONS - n.abandons > 0
            ? `再中断 <strong>${MAX_ABANDONS - n.abandons}</strong> 次，对方就彻底不谈了。`
            : `<strong>这是最后一次机会。</strong>`}
        </div>` : ''}
      </div>

      <div class="card card-pad" style="margin-top:16px">
        <h3 style="margin-bottom:4px">谈判筹码</h3>
        <p class="muted tiny" style="margin-bottom:12px">先考察才能解锁。每项只能用一次，<strong>每轮只能打一个</strong>。每个筹码都有翻脸风险 —— 威力越大，风险越高。<br>
        ⚠️ <strong>筹码只在打出它的那一轮算数，报价被拒也照样消耗。</strong>筹码少时尤其致命 ——
        照推荐报价走，成交通常落在<strong>第 3 轮前后</strong>，前两轮打出去的牌<strong>全部白费</strong>，成交那轮反而无牌可打。
        零风险的「附加大额浮动条款」(9%) 最适合留着垫底：挂到成交那一轮，白赚 9%，成交率一点不掉。</p>
        <div class="chips" id="chips">
          ${chips.map(c => {
            const spent = n.usedChips.includes(c.key);
            return `<label class="chip ${spent ? 'spent' : ''}" data-chip="${c.key}">
              <input type="radio" name="chip-select" ${spent ? 'disabled' : ''} data-cb="${c.key}">
              <div>
                <div class="cn">${esc(c.name)}<span class="chip-pw">−${(c.power * 100).toFixed(0)}%</span>${spent ? ' <span class="pill gray">已使用</span>' : ''}</div>
                <div class="cd">${esc(c.desc)}</div>
                <div class="cg" data-gain="${c.key}"></div>
              </div>
            </label>`;
          }).join('')}
        </div>

        <div class="chip-sum" id="chip-sum">
          <div class="cs-top">
            <span class="cs-k">本轮筹码总折扣</span>
            <span class="cs-v" id="cs-v">0%</span>
            <span class="cs-cap" id="cs-cap">上限 ${(CHIP_DISCOUNT_CAP * 100).toFixed(0)}%</span>
          </div>
          <div class="cs-note" id="cs-note">还没选筹码 —— 实付就是你报的数字。</div>
        </div>

        <div class="rec-row">
          <div>
            <span class="rec-k">推荐报价</span>
            <span class="rec-v">${money(rec.amount)}</span>
            <span class="rec-range">${rec.basis === 'converge' ? `区间 ${money(rec.low)} – ${money(rec.high)}` : `试探区间 ${money(rec.low)} – ${money(rec.high)}`}</span>
          </div>
          <button class="btn btn-sm" id="btn-rec">填入推荐价</button>
        </div>
        <p class="muted tiny" style="margin:6px 0 12px">📐 ${esc(rec.note)}</p>

        <div class="offer-row">
          <input class="offer-input" id="offer" type="number" step="0.5" min="1"
                 value="${rec.amount}" />
          <button class="btn btn-primary" id="btn-offer" style="padding:10px 22px">正式报价</button>
          <button class="btn btn-sm" id="btn-accept">接受对方报价 ${money(n.currentAsk)}</button>
        </div>
        <div class="accept-note" id="accept-note"></div>
        <p class="muted tiny" style="margin-top:8px">💡 报价低于对方底价且差距过大，会让对方觉得被羞辱 —— 耐心掉到 0 谈判就崩了。<br>
        ⚖️ 这一桌谈的是<strong>转会费</strong>。谈成之后<strong>还没签下</strong> —— 还要跟球员本人谈<strong>个人条款</strong>（周薪 / 合同时长 / 违约金），那一桌谈崩的话，这里谈定的转会费一起作废。</p>
      </div>

      ${n.history.length ? `
      <div class="card card-pad" style="margin-top:16px">
        <h3 style="margin-bottom:10px">谈判记录</h3>
        <div class="hist">
          ${n.history.slice().reverse().map(h => `
            <div class="hist-item">
              <div class="r">第 ${h.round} 轮 · 你出价 ${money(h.offer)}${h.chips.length ? ` · 筹码：${esc(h.chips.join('、'))}` : ''}</div>
              <div>对方反应：<strong>${esc(h.reaction)}</strong>${h.chips.length ? `（筹码 −${((h.discount || 0) * 100).toFixed(1)}%，实付降到 ${money(h.effective)}${h.capHit ? ' · 已触顶' : ''}）` : ''}</div>
            </div>`).join('')}
        </div>
      </div>` : ''}
    </div>`;

  document.getElementById('btn-back').onclick = () => {
    if (confirm('离开谈判桌？本次谈判进度将清空。')) { abandonNegotiation(p.id); renderScout(); renderBar(); }
  };
  app.querySelectorAll('[data-cb]').forEach(cb => {
    cb.onchange = () => {
      // 每轮只能打一个筹码（radio 语义）：选中一个就清掉之前选的
      selected.clear();
      if (cb.checked) {
        selected.add(cb.dataset.cb);
        // 真实浏览器里同 name 的 radio 会自动取消其他项，jsdom 不会 —— 手动清，
        // 保证 DOM 视觉与 selected 集合始终一致（否则 jsdom 里会出现两个 radio 同时 checked）。
        app.querySelectorAll('[data-cb]').forEach(o => { if (o !== cb) o.checked = false; });
      }
      app.querySelectorAll('[data-cb]').forEach(o => o.closest('.chip').classList.toggle('on', o.checked));
      refreshChipSummary();
    };
  });

  // 实时显示"本轮总折扣"和每个筹码的边际增益。
  // 上限存在之后，边际增益会归零 —— 不显式告诉玩家，他就会白打筹码、白吃翻脸风险。
  function refreshChipSummary() {
    const sel = [...selected];
    const plan = chipPlan(p, sel, n.usedChips);
    const pct = plan.total * 100;

    document.getElementById('cs-v').textContent = pct.toFixed(1) + '%';
    document.getElementById('chip-sum').classList.toggle('capped', plan.capped);
    // 上限不是恒定的 —— 单个筹码威力超过 CHIP_DISCOUNT_CAP 时以筹码为准（见 chipPlan）。
    // 不跟着改，那 2 个灾难性伤病的人会看到"上限 30%"却实际拿到 34%，读作 bug。
    const capEl = document.getElementById('cs-cap');
    if (capEl) {
      capEl.textContent = plan.cap > CHIP_DISCOUNT_CAP + 1e-9
        ? `上限 ${(plan.cap * 100).toFixed(0)}%（以本轮最强筹码为准）`
        : `上限 ${(CHIP_DISCOUNT_CAP * 100).toFixed(0)}%`;
    }
    document.getElementById('cs-note').textContent = sel.length === 0
      ? '还没选筹码 —— 实付就是你报的数字。'
      : plan.capped
        ? `⚠️ 已顶到 ${(plan.cap * 100).toFixed(0)}% 上限 —— 再多打筹码只会增加翻脸概率和耐心消耗，不会更省。`
        : `实付 = 你的报价 × ${(1 - plan.total).toFixed(3)}${plan.headroom > 0 ? ` · 距离上限还有 ${(plan.headroom * 100).toFixed(1)}% 空间` : ''} · 对方耐心 −${Math.round(plan.total * TUNING.chipPatiencePerDiscount)}`;

    app.querySelectorAll('[data-gain]').forEach(el => {
      const k = el.dataset.gain;
      if (n.usedChips.includes(k)) { el.textContent = '这张已经用掉了，后面轮次用不了'; el.className = 'cg dead'; return; }
      if (selected.has(k)) { el.textContent = '✓ 已计入本轮'; el.className = 'cg on'; return; }
      const c = chips.find(x => x.key === k);
      el.textContent = c ? `用它：折扣 −${(c.power * 100).toFixed(0)}%` : '不可用';
      el.className = 'cg';
    });

    // 「接受要价」这条路不消耗筹码 —— 必须在勾选的当下就说清楚。
    // 两条成交路径的差别（确定性 vs 折扣）是刻意的设计，但不能是静默的。
    // 两条路都要花 WINDOW.daysPerOffer 天：时间成本对等了，所以那句话这里不提也罢 ——
    // 但"立刻成交"必须去掉，它暗示不要钱的时间（2026-09-20 用户拍板后已经不成立）。
    const an = document.getElementById('accept-note');
    if (an) {
      const cnt = sel.length;
      an.className = 'accept-note' + (cnt ? ' warn' : '');
      an.innerHTML = cnt
        ? `⚠️ 你勾了 ${cnt} 个筹码，但「接受对方报价」<strong>不使用筹码</strong> —— 实付是全额 ${money(n.currentAsk)}，最多比用筹码贵 ${(plan.cap * 100).toFixed(0)}%。想用筹码省钱，请点「正式报价」并把金额填成 ${money(n.currentAsk)}。`
        : `「接受对方报价」是确定性路径：按他的报价全额付就能<strong>谈定转会费</strong>（之后还要跟球员本人谈个人条款），价格评级会偏低，花 ${WINDOW.daysPerOffer} 天。用筹码压价是折扣路径，代价是翻脸风险 —— 两条路的差别就在这里。`;
    }
  }
  refreshChipSummary();

  document.getElementById('btn-rec').onclick = () => {
    document.getElementById('offer').value = rec.amount;
  };
  document.getElementById('btn-offer').onclick = () => {
    const amt = parseFloat(document.getElementById('offer').value);
    if (!amt || amt <= 0) { alert('请输入有效的报价金额'); return; }
    const res = makeOffer(p.id, amt, [...selected]);
    // 2026-09-22：转会费谈成**不等于签下** —— 引擎转入个人条款阶段，这里跟着换视图。
    // ⚠️ 原来这里接的是 completeSigning（转会费成交即签约）；个人条款上线后那条路
    //    已经归引擎的 makeTermsOffer 了，UI 再调一次就是给同一笔签约开两套口径。
    if (res.terms) {
      renderTerms(); renderBar(); renderSide();
      const note = windowOpen() ? '' : '\n\n⏰ 报价之后转会窗关闭了 —— 个人条款也得赶在关窗前谈完。';
      setTimeout(() => alert(res.msg + note), 60);
      return;
    }
    if (res.accepted) {
      // 报价被接受了，但实付装不进剩余预算 —— 引擎刻意**不进**条款阶段，
      // 让你还留在谈判桌上改报一个更低的数字（否则条款谈完才发现付不起）。
      const hint = windowOpen()
        ? '改报一个更低的数字再试。'
        : '转会窗已经关了，这笔交易来不及了 —— 点「结束转会窗」看结算。';
      alert(`${res.msg}\n\n${hint}`);
      renderNegotiation(); renderBar(); renderSide();
      return;
    }
    if (res.broken) {
      renderScout(); renderBar();
      setTimeout(() => alert(res.msg), 60);
    } else {
      renderNegotiation(); renderBar(); renderSide();
    }
  };
  document.getElementById('btn-accept').onclick = () => {
    const fee = n.currentAsk;
    const cnt = selected.size;
    // 勾了筹码还点"接受要价"是最容易踩的坑：这条路径不走筹码，实付是全额。
    // 与其静默多收钱，不如明确拦一次并告诉玩家该怎么做。
    const tip = cnt
      ? `\n\n⚠️ 你勾选了 ${cnt} 个筹码，但这条路径不使用筹码 —— 实付是全额 ${money(fee)}。\n想用筹码省钱：点「正式报价」，金额填 ${money(fee)}。`
      : '';
    if (!confirm(`接受对方报价 ${money(fee)}？${tip}\n\n这条路径会花掉 ${WINDOW.daysPerOffer} 天 —— 和正式报到这个价一样。`)) return;
    // ⚠️ 必须走引擎的 acceptAsk，不能自己调 completeSigning：
    // 时间成本与 how 的记录都在 acceptAsk 里，自己调就等于给同一条规则开第二套口径
    const done = acceptAsk(p.id, cnt ? '接受了对方报价（未使用筹码）' : '接受了对方报价');
    if (done.ok) {
      // 2026-09-22：转会费谈成 → 转【个人条款】阶段（acceptAsk 接的就是 beginTerms），
      // 不再从这里直接签约 —— 签约归 makeTermsOffer。
      renderTerms(); renderBar(); renderSide();
      const note = windowOpen() ? '' : '\n\n⏰ 报价之后转会窗关闭了 —— 个人条款也得赶在关窗前谈完。';
      setTimeout(() => alert(done.msg + note), 60);
    } else {
      // done.msg 已经说了原因（未开始谈判 / 窗已关 / 预算不足），这里只补"接下来能做什么"
      const hint = !windowOpen()
        ? '转会窗已经关了，这笔交易来不及了 —— 点「结束转会窗」看结算。'
        : '对方报价超出了你的剩余预算。试试压价，或者离开谈判桌。';
      alert(`${done.msg}\n\n${hint}`);
      renderNegotiation(); renderBar(); renderSide();
    }
  };
  renderSide();
}

// ---------- 个人条款谈判桌（2026-09-22）----------
// 转会费谈成之后才轮到这一桌：各项条款（周薪 / 合同时长，有真实解约金的还有违约金）各有【首轮要求】与【底线】。
// 界面只写【球员现有合同】的客观事实（现周薪 / 现合同剩几年 / 现解约金）与"他现在的口风"——
// 他的首轮要求与底线都不给看，靠你自己试探着压（这是这一桌的玩法；2026-09-23 用户拍板
// 「不要显示对方要价，只展示球员当前薪资」）。
// 机制全在引擎里（engine.js 的 TERMS 一节）：三样一起报，他每轮朝你的要求挪一步；
// 挪到你的要求 tol(25%) 以内那项就算谈成并锁定；首轮只有"照他开口的给"能当场成交；
// 压过头（越过他底线）那项白谈、还额外掉耐心；耐心归零 = 他走人，整笔交易作废。
// ⚠️ 三样的方向不同（周薪越低越好、年限与违约金越高越好），引擎里是同一个式子（termsProgress），
//    界面别自己算"还差多少" —— 那会变成第二套口径。
// 租借桌（2026-09-23）复用同一张表 —— 键名与条款桌不重合，所以一张表装得下两桌。
// 多开一张"租借版"迟早分叉（这个项目已经栽过三次"两套口径"）。
const TERM_ARROW = {
  wage: '越低越好', years: '越长越好', clause: '越高越好',
  pct: '越低越好', spell: '越短越好', buyout: '越低越好',
};
const TERM_UNIT = { wage: 'k/周', years: '年', clause: 'm', pct: '%', buyout: 'm' };
// 租期是**二值键**（引擎侧的 `BINARY_KEYS`），所以不填数字、直接选 —— 2026-09-29 用户要求。
// 取值仍是 1 / 0（`NORM.spell` 与 `LOAN.halfSpellCost` 认的就是这两个），控件只负责别让人猜。
const SPELL_OPTS = [[1, '一赛季'], [0, '半赛季']];
// 左侧那行的前缀：写的全是**球员现在的合同事实**，不是他的要求（见 renderTerms 里的 oref）。
const TERM_REF = { wage: '现合同', years: '现合同剩', clause: '现解约金' };
// 租借桌左侧那行的参照物：同样是公开的现状事实。`pct` 参照他现在的周薪、`buyout` 参照身价 ——
// 租借是你跟他之间的一张新桌子，他没有"现租约"这种参照，所以这三项都拿身价/工资当锚。
const LOAN_REF = {
  pct: p => `现周薪 £${p.wage}k/周`,
  spell: p => `现合同剩 ${p.contractLeft} 年`,
  buyout: p => `现身价 ${money(p.askPrice)}`,
};
// 租借桌的 placeholder：条款桌放的是球员现状（客观事实），租借桌没有"现状"可放 ——
// 只有 buyout 的 0 值得提示（**填 0 = 纯租借**，这是他买断底线上那个分水岭）。
const LOAN_PH = { pct: '', buyout: '0' };

function renderTerms() {
  const p = S.activePlayer, T = S.terms;
  if (!p || !T) return renderScout();
  markView('terms');
  const fee = +T.fee;
  const pat = T.patience;
  const pTone = pat > 60 ? 'var(--good)' : pat > 30 ? 'var(--warn)' : 'var(--bad)';

  // ⚠️ 桌上有什么，一律读引擎存下的 `T.keys`（它就是 beginTerms 里那份 tk），
  //    别在界面重算 `termKeys(p)` —— 那是第二份"这桌上有什么"的真值源，租借桌一进来就分叉。
  const tk = T.keys;
  const isLoan = T.kind === 'loan';
  // 左边那列只写**客观参照** —— 球员现在这份合同的三个事实：现周薪 / 现合同剩几年 / 现解约金。
  // ⚠️ 2026-09-23 用户拍板「不要显示对方要价，只展示球员当前薪资」：这三项一律读球员自身字段
  //    （p.wage / p.contractLeft / p.release），**绝不读 T.limits** —— 那是他的要求（ask），
  //    读它就是换个名字把要价漏出来。他的要价只从"他现在的口风"里露（首轮即他的开口、之后随谈判走）。
  const oref = { wage: p.wage, years: p.contractLeft, clause: p.release };
  const refTxt = k => (isLoan ? LOAN_REF[k](p) : `${TERM_REF[k]} ${fmtTerm(k, oref[k])}`);
  const rows = tk.map(k => {
    const locked = T.settled[k];
    // 输入框：第二轮起预填**你自己上一轮报的数**；首轮空着，用 placeholder 提示他的现状。
    // ⚠️ 首轮不预填现状值（2026-09-23 用户拍板改 placeholder）：用 value 填了现状，
    //    "不看就提交"= 报了他的现合同，而多半低于他的底线（底线 = 现周薪×1.1）
    //    ⟹ 首轮白谈一轮 + 掉耐心。空框提交会被下面的 isFinite 检查拦下，逼玩家自己定数。
    const val = T.demand ? T.demand[k] : '';
    // 租期：二选一，直接点 —— 填数字那条路已经拆了（用户 2026-09-29）。控件自己的值就是答案，
    // 所以不预填、不需要 placeholder（两个选项都摆在眼前）。id 仍是 `t-spell`，提交侧 `value` 照读。
    const cell = k === 'spell'
      ? `<select class="offer-input" id="t-spell" style="max-width:126px">` +
        SPELL_OPTS.map(([v, txt]) => `<option value="${v}"${T.demand && +T.demand.spell === v ? ' selected' : ''}>${txt}</option>`).join('') +
        `</select>`
      : `<input class="offer-input" id="t-${k}" type="number"
                 step="${k === 'clause' || k === 'buyout' ? '0.5' : '1'}" min="${isLoan ? '0' : '1'}"
                 style="max-width:126px" value="${val}" placeholder="${isLoan ? LOAN_PH[k] ?? '' : oref[k] ?? ''}" />`;
    return `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:11px 0;border-bottom:1px solid var(--border)">
      <div style="min-width:124px">
        <strong>${TERM_LABEL[k]}</strong>
        <div class="tiny muted">${refTxt(k)}</div>
      </div>
      <div style="flex:1;min-width:140px" class="tiny">
        ${locked
          ? `<span class="pill green">已谈成 ${fmtTerm(k, T.done[k])}</span>`
          : `他现在的口风：<strong id="cur-${k}">${fmtTerm(k, T.cur[k])}</strong>`}
      </div>
      ${locked
        ? `<span class="tiny muted" style="min-width:150px">已锁定，改不动了</span>`
        : `${cell}
           <span class="tiny muted" style="min-width:44px">${TERM_UNIT[k] ?? ''}</span>
           <span class="tiny" style="color:var(--text-dim);min-width:56px">${TERM_ARROW[k]}</span>`}
    </div>`;
  }).join('');

  app.innerHTML = `
    <div class="neg-wrap">
      <div class="card card-pad">
        <div class="neg-head">
          <div class="pc-avatar" style="width:64px;height:52px;font-size:14px">${esc(p.pos)}</div>
          <div style="flex:1;min-width:180px">
            <h2>${esc(p.cn)} <span class="pill blue">${esc(p.league)}</span> <span class="pill gray">${p.age} 岁</span></h2>
            <p class="muted tiny">${isLoan
              ? `${esc(p.club)} 同意把 ${esc(p.cn)} 租给你（他 ${p.age} 岁、合同剩 ${p.contractLeft} 年 —— 这是他们肯外租的原因）· 现在谈租借条件`
              : `${esc(p.club)} 接受了 £${fee.toFixed(1)}m 的转会费 · 现在轮到球员本人谈个人条款`}</p>
          </div>
        </div>
        <div class="neg-head" style="margin-bottom:0">
          <div class="neg-ask">
            <div class="k">${isLoan ? '转会费' : '已谈定转会费'}</div>
            <div class="v">${isLoan ? '不花' : money(fee)}</div>
          </div>
          <div class="patience">
            <div style="display:flex;justify-content:space-between" class="tiny muted">
              <span>球员耐心</span><span>${pat}%</span>
            </div>
            <div class="bar"><i style="width:${pat}%;background:${pTone}"></i></div>
            <div class="tiny muted" style="margin-top:6px">第 ${T.round} 轮${isLoan ? '租借' : '条款'}谈判 · 每轮 +${T.days} 天（他${p.age}岁 —— ${isLoan
              ? `年龄决定他要不要买断、以及要多少（${p.age <= LOAN.youngAge ? '年轻 = 他们还想留人' : '这岁数 = 他们想脱手'}）`
              : `年龄决定他在年限上的偏好`}）</div>
          </div>
        </div>
        <div class="harden-note">
          ⚠️ 耐心掉到 0 他就走人 —— <strong>这笔${isLoan ? '租借' : '交易'}整笔作废</strong>：${isLoan
            ? '你什么也没损失（不花转会费、不占预算、薪资空间也没动），但他<strong>本局内不会再跟你谈</strong>。'
            : `与 ${esc(p.club)} 谈定的 ${money(fee)} 转会费白谈（预算不花、薪资空间也不占），但这名球员<strong>本局内不会再跟你谈</strong>。`}
        </div>
      </div>

      <div class="card card-pad" style="margin-top:16px">
        <h3 style="margin-bottom:4px">${isLoan ? '租借条件' : '个人条款'}</h3>
        <p class="muted tiny" style="margin-bottom:6px">
          ${tk.length}样<strong>各自有底线、不能互换</strong>。同一轮里一起报，他会朝你的要求挪一步；
          挪到<strong>你的要求 ${(TERMS.tol * 100).toFixed(0)}% 以内</strong>那一项就算谈成并<strong>锁定</strong>（之后改不动）。
          首轮只有<strong>照他开口的给</strong>能当场成交；<strong>压过头</strong>（越过他的底线）那一项白谈、还额外掉耐心。
          ${isLoan ? '<strong>租期直接选（一赛季 / 半赛季）；买断金填 0 = 纯租借。</strong>' : '<strong>合同时长只能填整年。</strong>'}
        </p>
        <p class="muted tiny" style="margin-bottom:6px">
          ${isLoan
            ? `压得越狠耐心掉得越快（照他开口的给几乎不掉）。<strong>半赛季是笔真权衡</strong> —— ` +
              `薪资空间占用和关键位置达成都按 ${LOAN.halfSpellCost} 打折（便宜一半、也少一半）。` +
              `<strong>买断金填 0 = 纯租借</strong>：他还想留人的话，这个数会撞在他的底线上。`
            : `压得越狠耐心掉得越快（照他开口的给几乎不掉）。${tk.includes('clause')
              ? '<strong>违约金是你的反挖保护</strong> —— 谈得越高，别人要用违约金挖走他时得付的钱就越多（结算里这项会加分）。'
              : '他现实合同里没有解约金条款，所以这一桌上没有违约金可谈 —— 也没人能靠付条款把他挖走。'}`}
        </p>
        ${rows}
        <div class="accept-note" id="terms-note"></div>
        <div class="offer-row">
          <button class="btn btn-primary" id="btn-t-submit" style="padding:10px 22px">提交条件</button>
          <button class="btn btn-sm" id="btn-t-his">全部照他开口的给</button>
          <button class="btn btn-sm btn-ghost" id="btn-t-walk">放弃（整笔作废）</button>
        </div>
        <p class="muted tiny" style="margin-top:8px">
          剩余预算 ${money(S.budget - S.budgetUsed)} · 薪资空间 £${S.wageRoom}k/周
          ${isLoan
            ? '—— 租借不花预算，占的是薪资空间（他承担的那部分不算你的）。谈崩了什么都不损失。'
            : '—— 转会费已经谈定，签不下来就是白谈。'}
        </p>
      </div>
    </div>`;

  // 「全部照他开口的给」：各项都填他的首轮要求。u = 0 → 首轮必成交、几乎不掉耐心，
  // 这就是"跳过条款谈判"（付违约金那条路）拿到的同一份条件 —— 界面必须让玩家能一比一复现。
  document.getElementById('btn-t-his').onclick = () => {
    for (const k of tk) {
      const el = document.getElementById('t-' + k);
      // 租期是 `<select>`：它的 ask 是 1 或 0，正好落在两个选项上 ⟹ 照设即可。
      if (el) el.value = T.limits[k].ask;
    }
    const note = document.getElementById('terms-note');
    note.className = 'accept-note';
    note.textContent = isLoan
      ? `已填成他开口的${tk.length === 3 ? '三个数' : '两个数'} —— 这一轮他就会答应（等于不压），但这是他能给的最差条件：你薪水全包、租满一赛季${tk.includes('buyout') ? '、买断金最高' : ''}。`
      : `已填成他开口的${tk.length === 3 ? '三个数' : '两个数'} —— 这一轮他就会答应（等于不压），但这是他能给的最差条件：周薪最高${tk.includes('clause') ? '、违约金最低' : ''}。`;
  };

  document.getElementById('btn-t-submit').onclick = () => {
    const d = {};
    for (const k of tk) {
      const el = document.getElementById('t-' + k);
      if (!el) continue;                       // 已谈成的项没有输入框，由引擎按锁定值处理
      const v = parseFloat(el.value);
      // ⚠️ 租期可以是 0（半赛季），不能用 `v <= 0` 拦 —— 那是给"填数字"那几项定的下界。
      //    引擎侧 `NORM.spell` 只认 ≥0.5 为 1，所以 0 传下去就是半赛季，没问题。
      if (!isFinite(v) || (k !== 'spell' && v <= 0)) { alert(`请输入有效的${TERM_LABEL[k]}`); return; }
      // 合同时长只能是整年（2026-09-23 用户要求）。引擎那边也要 Math.round，但**界面先拦**：
      // 静默把 3.5 变成 4 会让玩家以为自己报的就是 3.5。周薪取整、违约金到 0.5m 仍由引擎管。
      if (k === 'years' && !Number.isInteger(v)) { alert('合同时长只能是整数年 —— 请填一个整年数。'); el.focus(); return; }
      d[k] = v;
    }
    const r = makeTermsOffer(p.id, d);
    if (!r.ok) { alert(r.msg); renderTerms(); renderBar(); renderSide(); return; }

    // 租借桌的出口**不是签约**（不花钱、人还是人家的），所以单独一条 —— 别塞进 r.signed 里。
    if (r.loaned) {
      const ag = r.agreed;
      const cost = loanWageCost(p, ag.pct, ag.spell);
      renderScout(); renderBar();
      setTimeout(() => alert(`🔄 租借完成：${p.cn} 从 ${p.club} 租借加盟（${ag.spell ? '一赛季' : '半赛季'}）。\n\n` +
        `· 你承担他 ${ag.pct}% 的薪水 —— 占用 £${cost}k/周，剩 £${S.wageRoom}k/周\n` +
        (ag.buyout > 0
          ? `· 含买断选项 £${ag.buyout.toFixed(1)}m —— 随时可在「我的阵容」里行使\n`
          : `· 纯租借，租期结束他回 ${p.club}\n`) +
        `\n他还不是你的人：不能卖、不能续约，别人也挖不走 —— 本窗内他只替你踢球。`), 60);
      return;
    }
    // 三样都谈成了却在最后一步落不了笔（薪资空间）。与合同桌 r.signed === false 同一条出路 ——
    // 否则「提交了也签不成」会把玩家卡在死循环里（点一次没用、条款又已经锁死）。
    if (r.loaned === false) {
      alert(`${r.msg}\n\n各项条件都已经谈成，但这笔租借落不了笔 —— 点「放弃（整笔作废）」脱身。`);
      renderTerms(); renderBar(); renderSide();
      return;
    }

    if (r.signed) {
      const termsTxt = `\n\n【个人条款】${tk.map(k => `${TERM_LABEL[k]} ${fmtTerm(k, r.agreed[k])}`).join(' · ')}`;
      renderScout(); renderBar();
      setTimeout(() => alert(signingAlert(p, fee, r.grade) + termsTxt), 60);
      return;
    }
    if (r.walked) {
      renderScout(); renderBar();
      setTimeout(() => alert(r.msg), 60);
      return;
    }
    if (r.signed === false) {
      // 三样都谈成了却在最后一步签不下来（预算 / 薪资空间）。引擎里已经有两道前置拦截，
      // 正常走不到这里；真到了也必须给一条出路 —— 否则玩家会卡在"提交了也签不成"的死循环里。
      alert(`${r.msg}\n\n各项条款都已经谈成，但这笔交易签不下来 —— 点「放弃（整笔作废）」脱身。`);
      renderTerms(); renderBar(); renderSide();
      return;
    }
    // 继续谈：重绘看他的新口风（他的挪动与耐心都在引擎的 log 与返回值里）
    renderTerms(); renderBar(); renderSide();
  };

  document.getElementById('btn-t-walk').onclick = () => {
    if (!confirm(isLoan
      ? `放弃 ${p.cn} 的租借谈判？\n\n你什么也不损失（不花转会费、不占预算、薪资空间没动），` +
        `但这次的"走开"对方会记住 —— 下次重开这张桌子更贵、耐心更低。`
      : `放弃 ${p.cn} 的个人条款谈判？\n\n与 ${p.club} 谈定的 ${money(fee)} 转会费会一起作废，` +
        `这笔交易要从头再谈（而且你这次的"走开"对方会记住，下次登场价更高、耐心更低）。`)) return;
    abandonTerms(p.id);
    renderScout(); renderBar(); renderSide();
  };
  renderSide();
}

// 成交弹窗文案（含价格评级）
function signingAlert(p, fee, g) {
  if (!g) return `✅ 成交！${p.cn} 以 ${money(fee)} 加盟。`;
  return `✅ 成交！${p.cn} 以 ${money(fee)} 加盟。\n\n` +
    `【价格评级 ${g.grade} · ${g.label}】\n` +
    `球员身价 ${money(p.askPrice)}，你省下 ${money(g.discountVsAsk)}（${g.saving}%）。\n` +
    `${g.verdict}`;
}

// ---------- 结算 ----------
function renderResult(r) {
  S.phase = 'result';
  markView('result');
  renderBar();
  const rankColor = r.score >= 85 ? 'var(--good)' : r.score >= 60 ? 'var(--accent)' : r.score >= 35 ? 'var(--warn)' : 'var(--bad)';
  app.innerHTML = `
    <div style="max-width:820px;margin:0 auto">
      <div class="card card-pad result-hero">
        <div class="pill blue">2025-26 夏窗结算</div>
        <div class="result-rank" style="color:${rankColor}">${esc(r.rank)}</div>
        <div class="result-score">综合评分 <strong style="font-size:16px;color:var(--text)">${r.score}</strong> 分 · ${esc(S.team.name)}</div>
        <p class="muted" style="margin-top:12px;font-size:13.5px;max-width:520px;margin-left:auto;margin-right:auto">${esc(r.verdict)}</p>
      </div>

      <div class="card card-pad" style="margin-top:16px">
        <h3 style="margin-bottom:12px">关键指标</h3>
        <div class="kv">
          <div><div class="k">总支出</div><div class="v">${money(r.totalFee)}</div></div>
          <div><div class="k">对手总身价</div><div class="v">${money(r.totalAsk)}</div></div>
          <div><div class="k">压价幅度</div><div class="v" style="color:${r.totalSaving > 10 ? 'var(--good)' : 'var(--text)'}">${r.totalSaving}%</div></div>
          <div><div class="k">平均风险</div><div class="v" style="color:${RISK_COLOR(Math.round(r.avgRisk))}">${r.avgRisk}/10</div></div>
          <div><div class="k">年度摊销</div><div class="v">${money(r.totalAmort)}</div></div>
          <div><div class="k">剩余预算</div><div class="v">${money(r.remaining)}</div></div>
          <div><div class="k">更衣室风险</div><div class="v" style="color:${r.lockerRisk ? 'var(--warn)' : 'var(--good)'}">${r.lockerRisk ? '⚠ ' + r.lockerRisk + ' 项' : '无'}</div></div>
          <div><div class="k">球迷风险</div><div class="v" style="color:${r.fanRisk ? 'var(--bad)' : 'var(--good)'}">${r.fanRisk ? '⚠ ' + r.fanRisk + ' 项' : '无'}</div></div>
          <div><div class="k">卖出回收</div><div class="v">${money(r.soldFee)}</div></div>
          <div><div class="k">出售溢价率</div><div class="v" style="color:${r.salePremium > 0 ? 'var(--good)' : r.salePremium < 0 ? 'var(--bad)' : 'var(--text)'}">${r.soldCount ? `${r.salePremium > 0 ? '+' : ''}${r.salePremium}%` : '—'}</div></div>
        </div>
        ${r.relationRiskTotal ? `<div class="reveal warn" style="margin-top:12px">
          <span class="rt">📰 关系史遗留问题</span>
          你签下的球员里，有人带着未了结的旧账进来 ——
          ${r.lockerRisk ? `更衣室层面有 ${r.lockerRisk} 项隐患（罢训前科 / 合同撕破脸）` : ''}${r.lockerRisk && r.fanRisk ? '，' : ''}${r.fanRisk ? `球迷层面有 ${r.fanRisk} 项隐患（与球迷关系破裂 / 死敌背景）` : ''}。
          这些球员往往是你用低价拿下的 —— 但省下的钱，要在更衣室和看台上慢慢还。
        </div>` : `<div class="reveal good" style="margin-top:12px">
          <span class="rt">📰 关系史干净</span>
          你这次签下的球员，没有一个是带着旧账进来的。更衣室安静，看台也不会有人拉横幅。
        </div>`}
        <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <span class="tiny muted">董事会位置要求：</span>
          ${r.needs.map(pos => `<span class="pill ${r.filled.includes(pos) ? 'green' : 'red'}">${pos} ${r.filled.includes(pos) ? '✓ 已补强' : '✗ 未完成'}</span>`).join('')}
          ${r.walkAways ? `<span class="pill red">谈判破裂 ${r.walkAways} 次</span>` : ''}
        </div>
      </div>

      <div class="card card-pad" style="margin-top:16px">
        <h3 style="margin-bottom:12px">引援明细</h3>
        ${r.signed.length ? `
        <div class="table-wrap">
        <table>
          <thead><tr><th>球员</th><th class="num">身价</th><th class="num">成交价</th><th class="num">节省</th><th>价格评级</th><th class="num">风险</th><th class="num">摊销/年</th></tr></thead>
          <tbody>
            ${r.signed.map(s => `<tr>
              <td><strong>${esc(s.name)}</strong></td>
              <td class="num">${money(s.ask)}</td>
              <td class="num">${money(s.fee)}</td>
              <td class="num" style="color:${s.saving > 10 ? 'var(--good)' : s.saving > 0 ? 'var(--warn)' : 'var(--bad)'}">${s.saving > 0 ? '-' : '+'}${Math.abs(s.saving)}%</td>
              <td><span class="grade-tag ${GRADE_TONE(s.grade)}" title="${esc(s.gradeVerdict || '')}"><b>评级${s.grade || '—'}</b><i>${esc(s.gradeLabel || '')}</i></span></td>
              <td class="num" style="color:${RISK_COLOR(s.risk)}">${s.risk}/10</td>
              <td class="num">${money(s.amort)}</td>
            </tr>`).join('')}
          </tbody>
        </table>
        </div>` : '<div class="empty">你在这个窗口没有完成任何签约。</div>'}
      </div>

      ${r.sold.length ? `
      <div class="card card-pad" style="margin-top:16px">
        <h3 style="margin-bottom:4px">出售明细</h3>
        <p class="muted tiny" style="margin-bottom:12px">
          卖出 ${r.soldCount} 人，回收 ${money(r.soldFee)}（身价合计 ${money(r.soldAsk)}，整体${r.salePremium >= 0 ? '溢价' : '折价'} ${Math.abs(r.salePremium)}%，计入评分 <strong>${r.saleScore >= 0 ? '+' : ''}${r.saleScore}</strong> 分）。
          ${r.forcedSales.length ? `另有 ${r.forcedSales.length} 人被违约金强挖（${money(r.forcedSales.reduce((a, s) => a + s.fee, 0))}）—— 你无权拒绝，因此不计分。` : ''}
        </p>
        <div class="table-wrap">
        <table>
          <thead><tr><th>球员</th><th class="num">身价</th><th class="num">成交价</th><th class="num">溢价</th><th>方式</th><th class="num">腾出周薪</th></tr></thead>
          <tbody>
            ${r.sold.map(s => `<tr>
              <td><strong>${esc(s.name)}</strong>${s.forced ? ' <span class="pill red">被挖</span>' : ''}</td>
              <td class="num">${money(s.ask)}</td>
              <td class="num">${money(s.fee)}</td>
              <td class="num" style="color:${s.premium >= 0 ? 'var(--good)' : 'var(--bad)'}">${s.premium >= 0 ? '+' : ''}${s.premium}%</td>
              <td class="tiny">${esc(s.how)}</td>
              <td class="num">£${s.wage}k</td>
            </tr>`).join('')}
          </tbody>
        </table>
        </div>
      </div>` : ''}

      ${(r.loanedIn.length || r.loanedOut.length) ? `
      <div class="card card-pad" style="margin-top:16px">
        <h3 style="margin-bottom:4px">租借明细</h3>
        <p class="muted tiny" style="margin-bottom:12px">
          租借<strong>不进评分</strong> —— 没有转会费、也没有卖价，硬造一个"租借收益率"就是第二套口径。
          它换到的是省下的预算、腾出的薪资空间，以及关键位置上的那份达成（<strong>半赛季只算一半</strong>）。
        </p>
        ${r.loanedIn.length ? `
        <div class="tiny muted" style="margin-bottom:6px">租入 ${r.loanedIn.length} 人</div>
        <div class="table-wrap">
        <table>
          <thead><tr><th>球员</th><th>原俱乐部</th><th>租期</th><th class="num">承担薪水</th><th class="num">占用周薪</th><th class="num">买断金</th></tr></thead>
          <tbody>
            ${r.loanedIn.map(l => `<tr>
              <td><strong>${esc(l.name)}</strong></td>
              <td class="tiny">${esc(l.club)}</td>
              <td class="tiny">${l.spell ? '一赛季' : '半赛季'}</td>
              <td class="num">${l.pct}%</td>
              <td class="num">£${l.wageCost}k</td>
              <td class="num">${l.buyout > 0 ? money(l.buyout) : '纯租借'}</td>
            </tr>`).join('')}
          </tbody>
        </table>
        </div>` : ''}
        ${r.loanedOut.length ? `
        <div class="tiny muted" style="margin:${r.loanedIn.length ? '14px' : '0'} 0 6px">租出 ${r.loanedOut.length} 人</div>
        <div class="table-wrap">
        <table>
          <thead><tr><th>球员</th><th>租给</th><th>租期</th><th class="num">对方承担</th><th class="num">腾出周薪</th><th class="num">买断条款</th></tr></thead>
          <tbody>
            ${r.loanedOut.map(l => `<tr>
              <td><strong>${esc(l.name)}</strong></td>
              <td class="tiny">${esc(l.to)}</td>
              <td class="tiny">${l.spell ? '一赛季' : '半赛季'}</td>
              <td class="num">${l.pct}%</td>
              <td class="num">£${l.wageCost}k</td>
              <td class="num">${l.buyout > 0 ? money(l.buyout) : '纯租借'}</td>
            </tr>`).join('')}
          </tbody>
        </table>
        </div>` : ''}
      </div>` : ''}

      ${r.signed.length ? `
      <div class="card card-pad" style="margin-top:16px">
        <h3 style="margin-bottom:4px">价格评分</h3>
        <p class="muted tiny" style="margin-bottom:12px">评级衡量的是"成交价落在对方底价与身价之间的哪个位置" —— S 是压在底线上，D 是几乎照单全收。</p>
        <div class="grade-row">
          ${['S', 'A', 'B', 'C', 'D'].map(g => {
            const n = r.gradeCount[g];
            return `<div class="grade-cell ${n ? 'has' : ''}">
              <div class="gg" style="color:${GRADE_TEXT(g)}">${g}</div>
              <div class="gn">${n} 笔</div>
            </div>`;
          }).join('')}
        </div>
        <div class="grade-bar" title="平均成交位置">
          <!-- 这里是 left: 不是 width:。
               style.css 里 .grade-bar i 是 position:absolute + width:3px + height:17px +
               transform:translate(-50%,-50%) —— 它期待的坐标是 left 百分比。
               写成内联 width 会覆盖掉 3px，让这个刻度变成一根 455.9px 宽的黑条，
               再被 translate(-50%) 整体左移自身宽度的一半，于是横跨半张卡片、
               溢出卡片左边界 210.9px（真浏览器实测几何）。 -->
          <i style="left:${Math.round(r.avgGradePos * 100)}%"></i>
          <span class="gb-lo">底线价</span><span class="gb-hi">全价</span>
        </div>
        <p class="muted tiny" style="margin-top:8px">
          平均成交位置 <strong>${(r.avgGradePos * 100).toFixed(0)}%</strong> ——
          ${r.avgGradePos <= 0.35 ? '整体压价非常成功，你几乎没有多付。'
            : r.avgGradePos <= 0.62 ? '整体处在合理区间，没有明显吃亏的交易。'
            : r.avgGradePos <= 0.88 ? '整体偏贵，你有几笔出手太急。'
            : '整体几乎没压价 —— 这个窗口你在给别人送钱。'}
        </p>
      </div>` : ''}

      <div style="display:flex;gap:10px;margin-top:20px;justify-content:center">
        <button class="btn btn-primary" id="btn-restart">再玩一次</button>
      </div>
    </div>`;
  document.getElementById('btn-restart').onclick = renderSelect;
}

// ---------- 启动 ----------
renderSelect();
