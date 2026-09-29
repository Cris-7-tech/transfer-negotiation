import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 数据在脚本自己所在的 mv-data/，产物写到项目根（2026-09-30 由硬编码绝对路径改为自适应）
const DIR = path.dirname(fileURLToPath(import.meta.url));
const OUT_ROOT = path.resolve(DIR, '..');
const FILES = ['premier-league.json', 'laliga.json', 'bundesliga.json', 'serie-a.json', 'ligue-1.json'];
const ACCENT = {
  '英超': '#6C2BD9', '西甲': '#D97706', '德甲': '#DC2626', '意甲': '#2563EB', '法甲': '#059669',
};

const leagues = FILES.map(f => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')));

const eur = n => n == null ? '—' : '€' + n.toLocaleString('en-US');
const short = n => {
  if (n == null) return '数据缺失';
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e8 ? 1 : 2) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(0) + 'K';
  return String(n);
};

let totalPlayers = 0, totalClubs = 0, grandValue = 0;
const topStar = { v: -1 };

for (const L of leagues) {
  L.sum = 0;
  for (const c of L.clubs) {
    c.sum = c.players.reduce((a, p) => a + (p.valueEur || 0), 0);
    c.max = Math.max(...c.players.map(p => p.valueEur || 0), 1);
    L.sum += c.sum;
    for (const p of c.players) {
      totalPlayers++; grandValue += (p.valueEur || 0);
      if ((p.valueEur || 0) > topStar.v) { topStar.v = p.valueEur; topStar.name = p.name; topStar.club = c.clubZh; topStar.league = L.league; }
    }
  }
  totalClubs += L.clubs.length;
}

const esc = s => String(s ?? '').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));

const clubCard = (L, c, i) => `
<section class="club" data-club="${esc(c.clubZh)}" style="--accent:${ACCENT[L.league]}">
  <header class="club-hd">
    <span class="rank-no">${i + 1}</span>
    <h3>${esc(c.clubZh)}<span class="club-en">${esc(c.club)}</span></h3>
    <span class="club-sum">Top12 合计 <b>€${(c.sum / 1e6).toFixed(0)}M</b></span>
  </header>
  <table>
    <thead><tr><th class="c-no">#</th><th>球员</th><th>位置</th><th class="num">年龄</th><th>国籍</th><th class="val">身价（欧元）</th></tr></thead>
    <tbody>
      ${c.players.map((p, k) => `
      <tr data-name="${esc(p.name)} ${esc(c.clubZh)} ${esc(p.pos)} ${esc(p.nat)}">
        <td class="c-no">${k + 1}</td>
        <td class="pname">${p.no != null ? `<span class="shirt">${p.no}</span>` : ''}${esc(p.name)}</td>
        <td class="pos">${esc(p.pos)}</td>
        <td class="num">${p.age ?? '—'}</td>
        <td class="nat">${esc(p.nat || '数据缺失')}</td>
        <td class="val">
          <span class="bar" style="width:${Math.max(4, ((p.valueEur || 0) / c.max) * 100)}%"></span>
          <span class="vtxt">${p.valueEur == null ? '<em class="miss">数据缺失</em>' : eur(p.valueEur)}</span>
        </td>
      </tr>`).join('')}
    </tbody>
  </table>
</section>`;

const leagueBlock = L => `
<div class="league" id="lg-${L.league}" style="--accent:${ACCENT[L.league]}">
  <div class="lg-hd">
    <h2>${esc(L.leagueZh)}<span class="lg-tag">${esc(L.league)}</span></h2>
    <div class="lg-meta">
      <span>身价更新 <b>${L.valueAsOf}</b></span>
      <span>${L.clubs.length} 队</span>
      <span>${L.clubs.reduce((a, c) => a + c.players.length, 0)} 人</span>
      <span>Top12 总额 <b>€${(L.sum / 1e9).toFixed(2)}B</b></span>
    </div>
  </div>
  <div class="clubs">${L.clubs.map(clubCard.bind(null, L)).join('')}</div>
</div>`;

const nav = leagues.map(L => `<a href="#lg-${L.league}" style="--accent:${ACCENT[L.league]}">${esc(L.league)}</a>`).join('');

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>五大联赛球员德转身价表 · 2025/26</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
:root{--bg:#F6F7F9;--card:#FFF;--ink:#12151A;--ink2:#5A6472;--ink3:#8B95A3;--line:#E5E8ED;--miss:#B3261E}
body{background:var(--bg);color:var(--ink);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:1180px;margin:0 auto;padding:0 24px 80px}

.hero{padding:52px 0 28px;border-bottom:1px solid var(--line);margin-bottom:8px}
.hero h1{font-size:30px;letter-spacing:-.5px;font-weight:700}
.hero .sub{color:var(--ink2);margin-top:8px;font-size:14px}
.stats{display:flex;flex-wrap:wrap;gap:28px;margin-top:24px}
.stat .n{font-size:24px;font-weight:700;letter-spacing:-.5px;font-variant-numeric:tabular-nums}
.stat .l{font-size:12px;color:var(--ink3);margin-top:2px}

.notes{background:#FFF8E6;border:1px solid #F2DFAE;border-radius:10px;padding:16px 18px;margin:22px 0 8px;font-size:13px;color:#6B5518}
.notes b{color:#3D3007}
.notes ul{margin:8px 0 0 18px}
.notes li{margin:3px 0}

.navwrap{position:sticky;top:0;z-index:20;background:rgba(246,247,249,.92);backdrop-filter:blur(10px);border-bottom:1px solid var(--line);margin:24px -24px 28px;padding:12px 24px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.navwrap a{color:var(--accent);text-decoration:none;font-weight:600;font-size:13px;padding:6px 12px;border-radius:6px;border:1px solid var(--accent)}
.navwrap a:hover{background:var(--accent);color:#fff}
.search{margin-left:auto;display:flex;align-items:center;gap:6px}
.search input{border:1px solid var(--line);background:#fff;border-radius:6px;padding:6px 10px;font-size:13px;width:190px;outline:none;color:var(--ink)}
.search input:focus{border-color:#98A2B3}
.search .cnt{font-size:12px;color:var(--ink3);min-width:52px}

.league{margin-bottom:52px;scroll-margin-top:76px}
.lg-hd{display:flex;align-items:baseline;gap:14px;flex-wrap:wrap;padding:0 0 14px;border-bottom:2px solid var(--accent);margin-bottom:20px}
.lg-hd h2{font-size:20px;font-weight:700}
.lg-tag{font-size:11px;font-weight:600;color:#fff;background:var(--accent);border-radius:4px;padding:2px 7px;margin-left:8px;vertical-align:2px}
.lg-meta{margin-left:auto;display:flex;gap:16px;font-size:12px;color:var(--ink2)}
.lg-meta b{color:var(--ink);font-variant-numeric:tabular-nums}

.clubs{display:grid;grid-template-columns:repeat(auto-fill,minmax(540px,1fr));gap:16px}
.club{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px 18px 8px;break-inside:avoid}
.club.hide{display:none}
.club-hd{display:flex;align-items:center;gap:10px;margin-bottom:10px}
.rank-no{width:22px;height:22px;border-radius:5px;background:var(--accent);color:#fff;font-size:11px;font-weight:700;display:grid;place-items:center;flex:none;font-variant-numeric:tabular-nums}
.club-hd h3{font-size:15px;font-weight:700}
.club-en{font-size:11px;color:var(--ink3);font-weight:400;margin-left:7px}
.club-sum{margin-left:auto;font-size:11px;color:var(--ink3);font-variant-numeric:tabular-nums}
.club-sum b{color:var(--ink2);font-size:12px}

table{width:100%;border-collapse:collapse}
thead th{font-size:11px;color:var(--ink3);font-weight:600;text-align:left;padding:0 8px 7px;border-bottom:1px solid var(--line);white-space:nowrap}
tbody td{padding:6px 8px;border-bottom:1px solid #F1F3F6;font-size:13px;vertical-align:middle}
tbody tr:last-child td{border-bottom:none}
tbody tr.hide{display:none}
.c-no{width:26px;color:var(--ink3);font-size:11px;font-variant-numeric:tabular-nums}
.num{text-align:right;font-variant-numeric:tabular-nums;width:44px}
.pname{font-weight:600}
.shirt{display:inline-block;min-width:18px;font-size:10px;color:var(--ink3);background:#F1F3F6;border-radius:3px;padding:1px 4px;margin-right:6px;font-weight:400;font-variant-numeric:tabular-nums}
.pos{color:var(--ink2);white-space:nowrap}
.nat{color:var(--ink2);white-space:nowrap}
.val{position:relative;width:150px;text-align:right;font-variant-numeric:tabular-nums;font-weight:600;white-space:nowrap}
.bar{position:absolute;right:0;top:50%;transform:translateY(-50%);height:16px;background:color-mix(in srgb,var(--accent) 13%,transparent);border-radius:3px;pointer-events:none}
.vtxt{position:relative}
.miss{color:var(--miss);font-style:normal;font-weight:400;font-size:12px}

footer{margin-top:48px;padding-top:20px;border-top:1px solid var(--line);font-size:12px;color:var(--ink3);line-height:1.7}
@media (max-width:1140px){.clubs{grid-template-columns:1fr}}
@media print{
  body{background:#fff}
  .navwrap,.search{display:none}
  .club{break-inside:avoid;page-break-inside:avoid;border-color:#ccc}
  .league{margin-bottom:24px}
}
</style>
</head>
<body>
<div class="wrap">
  <div class="hero">
    <h1>五大联赛球员德转身价表</h1>
    <div class="sub">数据口径：2025/26 赛季各队注册名单 · 身价取值时点为 2026 年夏季转会窗开启（6/15）前最后一次德转联赛级更新</div>
    <div class="stats">
      <div class="stat"><div class="n">${totalClubs}</div><div class="l">俱乐部</div></div>
      <div class="stat"><div class="n">${totalPlayers}</div><div class="l">球员</div></div>
      <div class="stat"><div class="n">€${(grandValue / 1e9).toFixed(2)}B</div><div class="l">身价总额</div></div>
      <div class="stat"><div class="n" style="font-size:16px">${esc(topStar.name)} · €${short(topStar.v)}</div><div class="l">全表最高 ${esc(topStar.club)}（${esc(topStar.league)}）</div></div>
    </div>
  </div>

  <div class="notes">
    <b>关于数据时点，有三点必须说明：</b>
    <ul>
      <li><b>德转不提供历史快照</b>，公开页只显示当前值。但五大联赛最后一次联赛级大面积更新全部早于 6/15 开窗 —— 德甲 05-27、意甲 05-29、法甲 06-01、英超 06-03、西甲 06-05，因此当前显示值即窗前值。</li>
      <li><b>已排除的干扰</b>：2026-07-22 的世界杯更新改写了 99 名顶星，以及穆德里克（09-04）等个别球员更新。这批人被世界杯改写过的数值与窗前值不同，本表未做剔除，阅表时请留意榜首几位。<b>本表未对任何人做手工修正。</b></li>
      <li><b>名单范围</b>：2025/26 赛季（共 ${totalClubs} 队），每队取身价最高的 12 人，队内按身价降序。历史赛季页面不显示球衣号，故号码列多为空，这是德转页面的真实状态，非数据缺失。</li>
    </ul>
  </div>

  <div class="navwrap">${nav}
    <div class="search"><input id="q" placeholder="搜索球员 / 球队 / 国籍" autocomplete="off"><span class="cnt" id="cnt"></span></div>
  </div>

  ${leagues.map(leagueBlock).join('\n')}

  <footer>
    数据来源：Transfermarkt（德转）各俱乐部 2025/26 赛季阵容页。身价为德转对球员的估算市值，不等同于转会费。<br>
    各联赛更新日期：德甲 2026-05-27 · 意甲 2026-05-29 · 法甲 2026-06-01 · 英超 2026-06-03 · 西甲 2026-06-05。<br>
    生成时间：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}。若个别字段无法获取，一律标注「数据缺失」，不做估算填充。
  </footer>
</div>
<script>
const q=document.getElementById('q'), cnt=document.getElementById('cnt');
q.addEventListener('input',()=>{
  const s=q.value.trim().toLowerCase();
  let hit=0;
  document.querySelectorAll('.club').forEach(club=>{
    let vis=0;
    club.querySelectorAll('tbody tr').forEach(tr=>{
      const ok=!s||tr.dataset.name.toLowerCase().includes(s)||club.dataset.club.toLowerCase().includes(s);
      tr.classList.toggle('hide',!ok); if(ok)vis++;
    });
    hit+=vis;
    club.classList.toggle('hide',s&&vis===0);
  });
  cnt.textContent=s?hit+' 人':'';
});
</script>
</body>
</html>`;

const out = path.join(OUT_ROOT, '五大联赛德转身价表.html');
fs.writeFileSync(out, html);
console.log('written', out, (html.length / 1024).toFixed(0) + 'KB', '| players', totalPlayers, '| clubs', totalClubs, '| total €' + (grandValue / 1e9).toFixed(2) + 'B');
