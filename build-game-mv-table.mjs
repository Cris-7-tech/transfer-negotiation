// 从游戏 data.js 抽取球员身价，生成自包含 HTML 表
// 用法: node build-game-mv-table.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 本脚本就在项目根 ⟹ 自身目录即 ROOT（2026-09-30 由硬编码绝对路径改为自适应，便于 clone 后直接运行）
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const TMP = path.join(ROOT, '.tmp-data-import.mjs');
fs.copyFileSync(path.join(ROOT, 'data.js'), TMP);

const { PLAYERS, LEAGUES } = await import('file:///' + TMP.replace(/\\/g, '/'));
fs.unlinkSync(TMP);

const ACCENT = { '英超': '#6C2BD9', '西甲': '#D97706', '德甲': '#DC2626', '意甲': '#2563EB', '法甲': '#059669', '美职联': '#0891B2', '沙特联': '#65A30D' };
const esc = s => String(s ?? '').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
const m1 = n => n == null ? '—' : (+n).toFixed(1);

const rows = PLAYERS.map((p, i) => ({
  i: i + 1,
  cn: p.cn || p.name,
  en: p.name,
  pos: p.pos,
  age: p.age,
  club: p.club,
  league: p.league,
  ask: p.askPrice,
  real: p.realFee,
  floor: p.floorPrice,
  contract: p.contractLeft,
  wage: p.wage,
}));

const total = rows.length;
const sumAsk = rows.reduce((a, r) => a + (r.ask || 0), 0);
const maxAsk = Math.max(...rows.map(r => r.ask || 0));
const byLeague = {};
for (const r of rows) {
  (byLeague[r.league] ??= { n: 0, sum: 0, max: 0, top: null });
  const L = byLeague[r.league];
  L.n++; L.sum += r.ask || 0;
  if ((r.ask || 0) > L.max) { L.max = r.ask; L.top = r; }
}
const leagueOrder = ['英超', '西甲', '意甲', '德甲', '法甲', '美职联', '沙特联'].filter(l => byLeague[l]);
const posOrder = [...new Set(rows.map(r => r.pos))].sort((a, b) => rows.filter(r => r.pos === b).length - rows.filter(r => r.pos === a).length);

const tr = r => `
<tr data-cn="${esc(r.cn)}" data-en="${esc(r.en)}" data-club="${esc(r.club)}" data-league="${esc(r.league)}" data-pos="${esc(r.pos)}"
    data-ask="${r.ask}" data-real="${r.real ?? 0}" data-age="${r.age ?? 0}" data-floor="${r.floor ?? 0}">
  <td class="c-no"></td>
  <td class="pname"><b>${esc(r.cn)}</b><span class="en">${esc(r.en)}</span></td>
  <td class="pos">${esc(r.pos)}</td>
  <td class="num">${r.age ?? '—'}</td>
  <td class="club">${esc(r.club)}</td>
  <td class="league"><span class="dot" style="background:${ACCENT[r.league] || '#888'}"></span>${esc(r.league)}</td>
  <td class="val"><span class="bar" style="width:${Math.max(3, ((r.ask || 0) / maxAsk) * 100)}%"></span><span class="vtxt">${m1(r.ask)}</span></td>
  <td class="num real">${m1(r.real)}</td>
  <td class="num ct">${r.contract ?? '—'}</td>
  <td class="num floor" hidden>${m1(r.floor)}</td>
</tr>`;

const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>五大联赛转会谈判 · 球员身价表</title>
<style>
:root{--bg:#F7F7F8;--card:#fff;--line:#E6E6EA;--ink:#18191C;--sub:#71717A;--accent:#6C2BD9}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 -apple-system,"PingFang SC","Microsoft YaHei",Inter,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:1180px;margin:0 auto;padding:28px 20px 60px}
h1{font-size:24px;margin:0 0 6px;letter-spacing:-.3px}
.sub{color:var(--sub);font-size:13px;margin:0 0 18px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 14px}
.card .k{font-size:11px;color:var(--sub);letter-spacing:.4px}
.card .v{font-size:20px;font-weight:650;margin-top:2px;font-variant-numeric:tabular-nums}
.card .v small{font-size:12px;font-weight:400;color:var(--sub);margin-left:3px}
.lgbar{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:16px}
.lgchip{background:var(--card);border:1px solid var(--line);border-radius:999px;padding:4px 11px;font-size:12px;color:var(--sub);font-variant-numeric:tabular-nums}
.lgchip b{color:var(--ink);font-weight:600}
.tools{position:sticky;top:0;z-index:5;background:var(--bg);padding:10px 0 12px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;border-bottom:1px solid var(--line);margin-bottom:12px}
input[type=search],select{border:1px solid var(--line);background:var(--card);border-radius:8px;padding:7px 10px;font:inherit;font-size:13px;color:var(--ink);outline:none}
input[type=search]{flex:1;min-width:180px}
input[type=search]:focus,select:focus{border-color:var(--accent)}
.tbtn{border:1px solid var(--line);background:var(--card);border-radius:8px;padding:7px 11px;font:inherit;font-size:13px;color:var(--sub);cursor:pointer}
.tbtn.on{background:#FEF2F2;border-color:#FCA5A5;color:#B91C1C}
.count{margin-left:auto;font-size:12px;color:var(--sub);font-variant-numeric:tabular-nums}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:10px;overflow:hidden}
th{position:sticky;top:60px;background:#FAFAFB;text-align:left;font-size:11.5px;color:var(--sub);font-weight:600;letter-spacing:.4px;padding:9px 10px;border-bottom:1px solid var(--line);white-space:nowrap}
th.sortable{cursor:pointer;user-select:none}
th.sortable:hover{color:var(--ink)}
th.act{color:var(--accent)}
th.act::after{content:' ▾';font-size:9px}
th.act.asc::after{content:' ▴'}
td{padding:8px 10px;border-bottom:1px solid #F1F1F4;font-size:13px}
tbody tr:hover{background:#FAFAFF}
tbody tr.hide{display:none}
.c-no{width:38px;color:var(--sub);font-variant-numeric:tabular-nums;font-size:12px}
.pname b{font-weight:600}
.pname .en{display:block;font-size:11px;color:var(--sub);margin-top:1px}
.pos{color:var(--sub);white-space:nowrap}
.num{text-align:right;font-variant-numeric:tabular-nums;color:var(--sub)}
.club{white-space:nowrap}
.league{white-space:nowrap;color:var(--sub)}
.dot{display:inline-block;width:6px;height:6px;border-radius:50%;margin-right:5px;vertical-align:1px}
.val{position:relative;width:130px}
.val .bar{position:absolute;left:0;top:50%;transform:translateY(-50%);height:18px;background:linear-gradient(90deg,#EDE9FE,#DDD6FE);border-radius:3px;opacity:.9}
.val .vtxt{position:relative;font-weight:650;font-variant-numeric:tabular-nums;padding-left:4px}
td.floor{color:#B91C1C;font-weight:600}
.note{margin-top:18px;font-size:12px;color:var(--sub);line-height:1.7}
.note b{color:var(--ink)}
@media print{.tools,.lgbar{display:none}th{position:static}table{border-radius:0}}
</style></head><body><div class="wrap">
<h1>球员身价表</h1>
<p class="sub">取自《五大联赛转会谈判》游戏数据 · 共 ${total} 人 / ${new Set(rows.map(r => r.club)).size} 家俱乐部 · 生成于 ${new Date().toISOString().slice(0, 10)}</p>

<div class="cards">
  <div class="card"><div class="k">球员总数</div><div class="v">${total}</div></div>
  <div class="card"><div class="k">身价总额</div><div class="v">${(sumAsk / 1000).toFixed(2)}<small>十亿</small></div></div>
  <div class="card"><div class="k">最高身价</div><div class="v">${m1(maxAsk)}<small>m</small></div></div>
  <div class="card"><div class="k">身价中位数</div><div class="v">${m1(rows.map(r => r.ask).sort((a, b) => a - b)[Math.floor(total / 2)])}<small>m</small></div></div>
</div>

<div class="lgbar">${leagueOrder.map(l => `<span class="lgchip">${esc(l)} <b>${byLeague[l].n}</b> 人 · 总额 <b>${byLeague[l].sum >= 1000 ? (byLeague[l].sum / 1000).toFixed(2) + 'B' : (byLeague[l].sum / 1).toFixed(0) + 'm'}</b> · 最高 <b>${byLeague[l].top.cn} ${m1(byLeague[l].max)}m</b></span>`).join('')}</div>

<div class="tools">
  <input type="search" id="q" placeholder="搜球员 / 俱乐部…">
  <select id="lg"><option value="">全部联赛</option>${leagueOrder.map(l => `<option>${esc(l)}</option>`).join('')}</select>
  <select id="ps"><option value="">全部位置</option>${posOrder.map(p => `<option>${esc(p)}</option>`).join('')}</select>
  <select id="so">
    <option value="ask">排序：身价 高→低</option>
    <option value="ask-asc">排序：身价 低→高</option>
    <option value="real">排序：真实成交价 高→低</option>
    <option value="age-asc">排序：年龄 小→大</option>
    <option value="age">排序：年龄 大→小</option>
    <option value="cn">排序：姓名</option>
    <option value="club">排序：俱乐部</option>
  </select>
  <button class="tbtn" id="fl">显示底价</button>
  <span class="count" id="cnt"></span>
</div>

<table id="tb">
  <thead><tr>
    <th class="c-no">#</th>
    <th class="sortable act" data-k="cn">球员</th>
    <th>位置</th>
    <th class="num sortable" data-k="age">年龄</th>
    <th>俱乐部</th>
    <th>联赛</th>
    <th class="sortable" data-k="ask">身价（£m）</th>
    <th class="num sortable" data-k="real">真实成交价</th>
    <th class="num">合同</th>
    <th class="num floor" hidden>底价</th>
  </tr></thead>
  <tbody>${rows.sort((a, b) => (b.ask || 0) - (a.ask || 0)).map(tr).join('')}</tbody>
</table>

<p class="note">
<b>读法</b>：身价 = 游戏内要价（<code>askPrice</code>），数值取自德转（Transfermarkt）身价，1:1 欧元口径，界面按 £m 显示；真实成交价 = 该球员历史上真实发生过的转会费；合同 = 剩余年数；底价 = 引擎谈判下限，默认隐藏以免剧透。<br>
<b>与德转表的差别</b>：这份是游戏内 419 人的口径，与另那份 96 队 / 1152 人的德转全表不是同一份数据 —— 那边是每队 Top12 的真实名单，这边是可谈判的市场池。<br>
<b>零编造</b>：所有数字直接来自 <code>data.js</code>，无补值；缺失字段一律显示 —。
</p>
</div>
<script>
const tb=document.querySelector('#tb tbody'),rows=[...tb.rows];
const q=document.getElementById('q'),lg=document.getElementById('lg'),ps=document.getElementById('ps'),so=document.getElementById('so'),cnt=document.getElementById('cnt'),fl=document.getElementById('fl');
const cmp={ask:(a,b)=>b.ask-a.ask,'ask-asc':(a,b)=>a.ask-b.ask,real:(a,b)=>b.real-a.real,'age-asc':(a,b)=>a.age-b.age,age:(a,b)=>b.age-a.age,cn:(a,b)=>a.cn.localeCompare(b.cn,'zh'),club:(a,b)=>a.club.localeCompare(b.club,'zh')||b.ask-a.ask};
const key=r=>({ask:+r.dataset.ask,real:+r.dataset.real,age:+r.dataset.age,cn:r.dataset.cn,club:r.dataset.club});
function apply(){
  const s=q.value.trim().toLowerCase(),L=lg.value,P=ps.value;
  let n=0;
  for(const r of rows){
    const ok=(!s||r.dataset.cn.toLowerCase().includes(s)||r.dataset.en.toLowerCase().includes(s)||r.dataset.club.toLowerCase().includes(s))
      &&(!L||r.dataset.league===L)&&(!P||r.dataset.pos===P);
    r.classList.toggle('hide',!ok); if(ok)n++;
  }
  rows.sort((a,b)=>{const f=cmp[so.value];return f?f(key(a),key(b)):0}).forEach(r=>tb.appendChild(r));
  let i=0; for(const r of rows) if(!r.classList.contains('hide')) r.cells[0].textContent=++i;
  cnt.textContent=n+' / '+rows.length+' 人';
}
[q,lg,ps,so].forEach(el=>el.addEventListener('input',apply));
document.querySelectorAll('th.sortable').forEach(th=>th.addEventListener('click',()=>{
  const k=th.dataset.k; so.value=(k==='ask'||k==='real'||k==='age')?(so.value===k?k+'-asc':k):k;
  document.querySelectorAll('th.sortable').forEach(x=>x.classList.remove('act','asc'));
  th.classList.add('act'); if(so.value.endsWith('-asc'))th.classList.add('asc');
  apply();
}));
fl.addEventListener('click',()=>{
  const on=fl.classList.toggle('on');
  fl.textContent=on?'隐藏底价':'显示底价';
  document.querySelectorAll('.floor').forEach(e=>e.hidden=!on);
});
apply();
</script></body></html>`;

fs.writeFileSync(path.join(ROOT, '游戏球员身价表.html'), html);
console.log('OK', total, 'players ->', '游戏球员身价表.html', html.length, 'bytes');
