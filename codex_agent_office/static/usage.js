'use strict';

const Usage = (()=>{
  const $=id=>document.getElementById(id);
  const {esc,date,kinds,lamp,status}=Views;
  const periods={'30m':'近 30 分钟','1h':'近 1 小时','5h':'近 5 小时',today:'今天','24h':'近 24 小时','7d':'近 7 天',all:'累计'};
  const missing={index:'仅有累计索引',empty:'暂无用量记录',indexing:'正在索引',saved:'保留的用量记录',events:'逐次记录'};
  const signals={check:'持续消耗，待查',working:'有改动，待看交付',reported:'有回报与文件'};
  const number=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
  const exact=n=>n==null?'—':number.format(n);
  const credits=n=>n===null || n===undefined?'—': n>0 && n<.01?'<0.01':exact(n);
  const short=n=>n===null || n===undefined?'—':n>=1e8?exact(n/1e8)+' 亿':n>=1e4?exact(n/1e4)+' 万':exact(n);
  const amount=s=>s.priced? s.cost : s.requests?null:0;
  const known=d=>!!d && ['events','saved'].includes(d.source);
  const hasPrice=d=>known(d) && amount(d.scope)!==null;
  const weight=t=>details(t)?.scope.cost||0;
  const moment=ts=>ts?date(ts,'full').slice(5):'—';
  const viewName=r=>r.name+(r.nickname && r.name!==r.nickname?' · '+r.nickname:'');
  let api,index=new Map(),children=new Map(),roots=[],summary,period='1h',mode='all',sort='team',currentId='';
  let inspection='',proofs=null,proofVersion=0,loading=0,requestId=0,lastRead=0,focusedId='';
  let initial=true,rollup=new Map(),signature='',failure=false,plans={},boardKey='';
  const expanded=new Set();
  const url=new URL(location.href);
  let showHeat=url.searchParams.get('heat')==='1';
  const hallPath=()=>'?view=hall'+(showHeat?'&heat=1&period='+period:'')+($('hall-attached').getAttribute('aria-pressed')==='true'?'&side=1':'');
  let target=url.searchParams.get('view')==='usage'?url.searchParams.get('thread'):'';
  let selectedRun=null;
  const usagePath=(id='')=>'?view=usage&period='+period+(mode!=='all'?'&filter='+mode:'')+
    (id?'&thread='+id:'')+'#'+currentId;
  const minutes=run=>Math.floor((run.last-run.first)/60);
  if (Object.hasOwn(periods,url.searchParams.get('period'))) period=url.searchParams.get('period');
  else if (url.searchParams.get('pane')==='side') period='today';
  const details=r=>summary?.items[r.id];
  const kids=r=>children.get(r.id)||[];
  function lineage(t) {
    const names=[];
    for (let p=index.get(t.parent);p;p=index.get(p.parent)) names.unshift(p.name);
    return names.join(' › ');
  }
  function subtotal(r) {
    if (rollup.has(r.id)) return rollup.get(r.id);
    const d=details(r);
    const s={sum:weight(r),agent:0,attached:0,priced:hasPrice(d)?1:0,agentPriced:0,agents:0,attachedCount:0,attachedPriced:0,
      partial:!d || d.scope.requests!==d.scope.priced || d.scope.gaps>0 || d.source!=='events',warning:d?.review||''};
    for (const child of kids(r)) {
      const sub=subtotal(child);
      s.sum+=sub.sum;
      s.priced+=sub.priced;
      s.partial=s.partial||sub.partial;
      s.agent+=sub.agent+(child.kind==='agent'?weight(child):0);
      s.agentPriced+=sub.agentPriced+(child.kind==='agent' && hasPrice(details(child))?1:0);
      s.agents+=sub.agents+(child.kind==='agent'?1:0);
      s.attached+=sub.attached+(child.kind==='attached'?weight(child):0);
      s.attachedCount+=sub.attachedCount+(child.kind==='attached'?1:0);
      s.attachedPriced+=sub.attachedPriced+(child.kind==='attached' && hasPrice(details(child))?1:0);
      if (sub.warning && (!s.warning||sub.warning==='check')) s.warning=sub.warning;
    }
    rollup.set(r.id,s);
    return s;
  }
  function trace(values) {
    const max=Math.max(...values,.00001);
    return '<span class="spark" aria-hidden="true">'+values.map(v=>'<i style="height:'+(v?Math.max(10,Math.round(100*v/max)):4)+'%" class="'+(v?'filled':'')+'"></i>').join('')+'</span>';
  }
  function warn(d) {
    return d?.review?'<span class="flag '+d.review+'">'+signals[d.review]+'</span>':'';
  }
  function ownTag(d) {
    if (!d) return '同步中';
    if (!known(d)) return missing[d.source];
    const b=d.scope;
    if (!b.requests) return '时段内无请求';
    return exact(b.requests)+' 次 · '+short(b.tokens)+' Token';
  }
  function sync(trees,force=false) {
    index=trees.index;children=trees.children;roots=trees.roots;currentId=trees.selected;
    plans=trees.plans;
    const pending=roots.filter(r=>r.zone==='待分组');
    const title=pending.length?'待分组 '+pending.length:'新会话与工位';
    $('seating').textContent=title;
    $('seating').classList.toggle('awaiting',!!pending.length);
    $('hall-unplaced').hidden=false;
    $('hall-unplaced').classList.toggle('awaiting',!!pending.length);
    $('hall-unplaced').textContent=title;
    if ($('seat-planning').open) board();
    if (initial) {
      initial=false;
      if (url.searchParams.get('view')==='usage') {
        const filter=url.searchParams.get('filter');
        if(['agent','attached','interval','review','active'].includes(filter)) setMode(filter);
        open();
      }
      if (url.searchParams.get('view')==='seats') planning();
    }
    rollup.clear();
    quick();
    if ($('projects').open && !$('projects').querySelector('[data-lane="side"][aria-pressed="true"]')) return;
    if (force || Date.now()-lastRead>4500 || Object.keys(summary?.items||{}).length!==index.size ||
        [...index.keys()].some(id=>!summary?.items[id])) fetchStats(force);
  }
  function quick() {
    heat();
    const r=index.get(currentId), d=r && details(r);
    if (!r) return;
    const last=summary?.window===period && !failure;
    const tag=d && known(d)?credits(amount(d.scope))+' 分':d?missing[d.source]:'读取中';
    const alerts=[...index.values()].filter(t=>details(t)?.review);
    $('quick-usage').innerHTML='<span>'+periods[period]+' · 自身折算</span><b>'+esc(last?tag:failure?'待重连':'读取中')+' ›</b>';
    for (const id of ['usage-open','hall-usage']) {
      $(id).textContent='用量'+(alerts.length?' · '+alerts.length+' 待看':'与成果');
      $(id).classList.toggle('has-alert',alerts.length>0);
    }
  }
  function heat() {
    if (!$('hall').open) return;
    $('hall').classList.toggle('show-cost',showHeat);
    $('hall-key').hidden=!showHeat;
    $('hall-cost').setAttribute('aria-pressed',showHeat);
    if (!showHeat) return;
    $('hall-window').value=period;
    const seats=[...$('hall-rows').querySelectorAll('.hall-seat')];
    const current=summary?.window===period && !failure;
    const value=b=>current?summary.items[b.dataset.id]:null;
    const costs=seats.map(b=>value(b)).filter(hasPrice).map(d=>d.scope.cost);
    const max=Math.max(.01,...costs);
    $('heat-summary').textContent=current?'可见合计 '+credits(costs.length?costs.reduce((a,b)=>a+b,0):null)+' 分 · '+costs.length+'/'+seats.length+' 有明细':failure?'等待重连':'用量读取中…';
    for (const seat of seats) {
      let badge=seat.querySelector('.desk-bill');
      if (!badge) {
        badge=document.createElement('span');
        seat.append(badge);
      }
      const d=value(seat),n=hasPrice(d)?d.scope.cost:null;
      const state=n===null?'missing':!n?'zero':n>=.70*max?'high':n>=.35*max?'mid':'low';
      const label=n===null?(d?d.source==='index'?'仅索引':d.source==='indexing'?'同步中':'—':'…'):
        n>=10000?short(n):credits(n);
      const hint=periods[period]+' · '+(n===null?(d?missing[d.source]:'同步中'):'自身折合 '+credits(n)+' 分')+
        (d?.review?' · '+signals[d.review]:'');
      badge.className='desk-bill '+state+(d?.review==='check'?' check':'');
      badge.title=hint;
      badge.textContent=(d?.review==='check'?'! ':'')+label;
    }
  }
  function inspectDesk(id) {
    if (!showHeat) return false;
    if (summary?.window===period && summary.items[id]) inspect(id);
    else { target=id; open() }
    return true;
  }
  async function fetchStats(force=false) {
    if (loading && !force) return;
    const token=loading=++requestId;
    const requested=period;
    lastRead=Date.now();
    try {
      const data=await api.request('/api/usage?window='+requested);
      if (token!==loading || requested!==period) return;
      failure=false;
      summary=data;
      rollup.clear();
      quick();
      Projects.refreshSide();
      if ($('usage').open) render();
      if (target && $('usage').open && index.has(target)) {
        const requestedId=target;
        target='';
        inspect(requestedId);
      }
      if (inspection && $('charge').open) inspect(inspection,false);
    } catch {
      if (token!==loading) return;
      failure=true;
      quick();
      $('usage-sync').textContent='用量暂不可读，等待重连';
      $('usage-sync').classList.add('off');
    } finally {if (token===loading) loading=0}
  }
  function account() {
    const q=summary.quota;
    if (!q?.windows?.length) return '<strong>—</strong><small>未记录共享额度</small>';
    const parts=q.windows.map(w=>{
      const period=w.minutes===10080?'周':w.minutes===300?'5 小时':w.minutes/60+' 小时';
      const stale=w.reset && w.reset<=summary.now;
      const reset=w.reset?'下次重置 '+date(w.reset,'full'):'未记录重置时间';
      return '<div class="account-value" title="'+esc(reset)+'"><strong>'+(stale?'待更新':exact(w.used)+'%')+'</strong> '+period+'已用</div>';
    });
    return parts.join('')+'<small title="'+date(q.ts,'full')+'">账号快照 · '+(summary.now-q.ts>86400?moment(q.ts):date(q.ts,'clock'))+'</small>';
  }
  function kpis(){
    const a=Object.values(summary.items), counted=a.filter(known).length, legacy=a.filter(d=>d.source==='index').length;
    const costCard=(type,label)=>{
      const group=[...index.values()].filter(t=>t.kind===type).map(details).filter(Boolean);
      const valid=group.filter(known).length,all=group.length;
      const measurable=valid && (group.some(d=>d.scope.priced) || !group.some(d=>d.scope.requests));
      return '<div><span>'+label+'</span><strong>'+esc(credits(measurable?summary.byKind[type]:null))+
        '</strong><small>'+valid+' / '+all+' 有明细</small></div>';
    };
    const priced=a.reduce((n,d)=>n+d.scope.priced,0), raw=a.reduce((n,d)=>n+d.scope.requests,0);
    const pending=a.filter(d=>d.source==='indexing').length, empty=a.filter(d=>d.source==='empty').length;
    $('usage-cards').innerHTML='<div class="primary-cost"><span>项目折合积分</span><strong>'+esc(credits(counted && (priced||!raw)?summary.cost:null))+
      '</strong><small>'+exact(priced)+' 次可折算请求</small></div>'+costCard('root','主会话自身')+
      costCard('agent','子 Agent')+costCard('attached','侧边会话')+'<div class="quota"><span>账号共享额度</span>'+account()+'</div>';
    $('coverage').textContent=[periods[period]+' · Standard 费率折算，非实际扣款',counted+' 个会话有明细',
      legacy?legacy+' 个仅有索引':'',empty?empty+' 个暂无记录':'',pending?pending+' 个索引中':'',
      raw>priced?(raw-priced)+' 次无可用费率或拆分':'',summary.warning].filter(Boolean).join('　');
    const review=[...index.values()].filter(t=>details(t)?.review).sort((a,b)=>{
      const rank={check:0,working:1,reported:2};
      return rank[details(a).review]-rank[details(b).review] || details(b).watch.cost-details(a).watch.cost;
    });
    const needed=review.filter(t=>details(t).review==='check').length;
    const reported=review.filter(t=>details(t).review==='reported').length;
    $('alert-count').textContent=review.length?needed+' 个持续消耗待查 · '+(review.length-needed-reported)+' 个有改动待看'+(reported?' · '+reported+' 个有回报与文件':''):
      counted?'有明细的会话中，暂未发现持续消耗且缺少交付记录的情况':'暂无可复核的用量明细';
    $('attention').classList.toggle('attention-on',review.length>reported);
    $('usage-interval').textContent=mode==='interval'?'退出回看':'回看长时消耗 · '+a.filter(d=>d.interval).length;
    $('usage-interval').setAttribute('aria-pressed',mode==='interval');
    $('alert-names').innerHTML=review.slice(0,3).map(t=>'<button data-inspect="'+t.id+'">'+esc(t.name)+' ›</button>').join('');
    $('usage-sync').textContent='更新于 '+date(summary.now,'clock');
    $('usage-sync').classList.remove('off');
  }
  function render() {
    if (!summary || summary.window!==period) return;
    kpis();
    const q=$('usage-query').value.toLowerCase().trim();
    const grouped=!q && mode==='all';
    const visible=grouped?roots:[...index.values()].filter(t=>{
      if (mode==='review' && !details(t)?.review) return false;
      if (mode==='interval' && !details(t)?.interval) return false;
      if (mode==='active' && t.status!=='active') return false;
      if (['agent','attached'].includes(mode) && t.kind!==mode) return false;
      return !q || [t.name,t.title,t.nickname,t.id,t.label,t.summary,lineage(t)].some(v=>v?.toLowerCase().includes(q));
    });
    function score(t) {
      if (sort==='interval') return details(t)?.interval?.cost||0;
      if (sort==='recent') return details(t)?.watch.cost||0;
      if (sort==='calls') return details(t)?.scope.requests||0;
      if (sort==='own') return weight(t);
      return subtotal(t).sum;
    }
    const ordered=visible.slice().sort((a,b)=>score(b)-score(a)||a.name.localeCompare(b.name,'zh-CN'));
    const max=Math.max(1,...ordered.map(t=>subtotal(t).sum));
    const allOpen=Array.from(children.keys()).every(k=>expanded.has(k));
    $('usage-expand').textContent=allOpen?'收起成员':'展开成员';
    $('usage-expand').disabled=!grouped;
    $('usage-review').setAttribute('aria-pressed',mode==='review');
    $('usage-review').textContent=mode==='review'?'查看全部':'筛选提示';
    $('proof-heading').textContent=mode==='interval'?'长时消耗最高的一段':'时段内成果线索';
    const draw=(r,depth=0)=>{
      const d=details(r);
      if (!d) return '';
      const s=d.scope, group=subtotal(r), team=kids(r), hasChildren=!!team.length;
      const badge=hasChildren && grouped?'<button class="twist" data-branch="'+r.id+'" aria-expanded="'+expanded.has(r.id)+'" aria-label="展开或收起'+esc(r.name)+'">'+(expanded.has(r.id)?'▾':'▸')+'</button>':'<i class="branch-gap"></i>';
      const who=r.kind==='root'?r.zone:grouped?kinds[r.kind]:lineage(r)+' › '+kinds[r.kind];
      const childInfo=(group.agents?' · '+group.agents+' 子 Agent':'')+(group.attachedCount?' · '+group.attachedCount+' 侧边':'');
      const agentCost=group.agents?'<b>'+esc(credits(group.agentPriced?group.agent:null))+'</b><small>'+group.agentPriced+' / '+group.agents+' 有明细</small>':'<span class="muted">—</span>';
      const groupAmount=group.priced?group.sum:null;
      const bill=hasPrice(d)?amount(s):null;
      const signature=s.replies+' 答复 · '+s.shares+' 分享';
      const current=mode==='interval'?'':warn(d)||(group.warning && grouped?'<span class="flag working">下级需复核</span>':'');
      const span=d.interval;
      const proof=mode==='interval'?'<b class="interval-mark">'+minutes(span)+' 分钟 · '+esc(credits(span.cost))+' 分</b><small>'+
        (span.edits+span.reports)+' 个文件 · '+(span.followed?'后有答复/分享':'未见后续答复')+'</small>':
        known(d)?'<b>'+signature+'</b><small>'+s.edits+' 改动 · '+s.errors+' 失败'+(s.images?' · '+s.images+' 出图':'')+'</small>':
        '<small>'+missing[d.source]+'</small>';
      const rnote=known(d)?ownTag(d):d.raw?'原始索引 '+short(d.raw):missing[d.source];
      const cache=s.fresh+s.cached+s.writes;
      const byToken=cache?Math.round(100*s.cached/cache)+'% 缓存命中':'';
      const id=' data-inspect="'+r.id+'"';
      return '<div class="cost-row '+(depth?'nested':'')+(d.review?' warn-row':'')+'" style="--indent:'+depth+'">'+
        '<div class="cost-name">'+badge+'<button'+id+' title="'+esc(viewName(r)+' · '+r.id)+'"><b>'+lamp(r)+'<span class="clip">'+esc(viewName(r))+'</span></b><small class="clip">'+esc(who+childInfo)+'</small></button></div>'+
        '<button class="cost-total"'+id+'><small class="compact-label">含下级</small><b>'+esc(credits(groupAmount))+(group.partial && groupAmount!==null?' *':'')+'</b>'+
        '<span class="meter-bar"><i style="width:'+Math.min(100,100*group.sum/max)+'%"></i></span></button>'+
        '<button class="cost-own"'+id+' title="'+esc(byToken)+'"><small class="compact-label">自身折合积分</small><b>'+esc(credits(bill))+
        '</b><small>'+esc(rnote)+'</small></button><button class="cost-child"'+id+'>'+agentCost+'</button>'+
        '<button class="cost-pulse"'+id+' title="最近 30 分钟 · 每格 2.5 分钟">'+(known(d)?trace(d.watch.spark)+'<small>'+esc(credits(amount(d.watch)))+' 分</small>':'—')+'</button>'+
        '<button class="cost-proof"'+id+'>'+current+proof+'</button>'+
        '<button class="line-link" data-workstation="'+r.id+'" title="查看工位与实际成果">工位 ›</button></div>'+
        (grouped && expanded.has(r.id)?team.slice().sort((a,b)=>(b.kind==='agent')-(a.kind==='agent')||score(b)-score(a)).map(t=>draw(t,depth+1)).join(''):'');
    };
    const html=ordered.map(t=>draw(t)).join('')||Views.notice(mode==='review'?'当前没有达到持续消耗复核条件的会话。':
      mode==='interval'?'未发现符合条件的连续请求。可扩大所选时段。':'没有匹配的会话。');
    if (html!==signature) {
      signature=html;
      const node=$('cost-list'),scroll=node.scrollTop;
      node.innerHTML=html;
      node.scrollTop=scroll;
    }
  }

  function phaseRange(){
    return moment(summary.since)+' — '+moment(summary.now);
  }
  function renderEvidence(data) {
    $('charge-files').hidden=!data.related.length;
    $('charge-clues').innerHTML=data.related.map(a=>'<button data-proof="'+a.key+'" title="'+esc(a.path)+'">'+
      '<small>'+esc(a.source)+'</small><span class="clip">'+esc(a.name)+'</span><time>'+moment(a.modified)+'</time></button>').join('');
    const files=new Map(data.assets.map(a=>[a.key,a]));
    $('charge-proof').innerHTML=data.events.map(e=>{
      const label={final:'答复',message:'分享',change:'改动',tool:'出图'}[e.kind]||'记录';
      const buttons=e.assets.map(k=>{
        const a=files.get(k);
        return a?'<button class="mini" data-proof="'+k+'" title="'+esc(a.path)+'">'+esc(a.caption)+'</button>':'';
      }).join('');
      return '<div class="log"><div class="line"><b>'+label+'</b><time>'+moment(e.ts)+'</time></div>'+
        '<p>'+esc(e.text)+'</p>'+(buttons?'<div class="group">'+buttons+'</div>':'')+'</div>';
    }).join('')||Views.notice('这段时间内没有定位到交付或改动明细。可到工位看进度，或回原会话核实。');
  }
  async function inspect(id,reset=true) {
    const r=index.get(id),d=summary?.items[id];
    if (!r || !d || summary.window!==period) return;
    const s=d.scope, w=d.watch, g=subtotal(r);
    const view=$('charge');
    inspection=id;
    if (reset && $('usage').open) history.replaceState(null,'',usagePath(id));
    if (reset) selectedRun=null;
    const value=(label,n,hint='')=>'<div><small>'+label+'</small><b>'+esc(n)+'</b>'+(hint?'<small>'+esc(hint)+'</small>':'')+'</div>';
    const ratio=s.fresh+s.cached+s.writes?exact(100*s.cached/(s.fresh+s.cached+s.writes))+'% 命中':'';
    $('charge-title').textContent=viewName(r);
    $('charge-place').textContent=(lineage(r)||r.zone)+' · '+kinds[r.kind]+' · '+periods[period]+' · '+phaseRange();
    $('charge-go').dataset.workstation=id;
    $('charge-origin').href=Views.codex(r);
    $('charge-origin').dataset.open=id;
    const own=hasPrice(d)?credits(amount(s)):'—';
    const qualified=known(d);
    const share=summary.cost && s.priced?'已知积分占比 '+exact(100*s.cost/summary.cost)+'%':'';
    const measurements=qualified?'<div class="charge-counts">'+
      value('自身折合积分',own,share||exact(s.priced)+' / '+exact(s.requests)+' 次可折算')+
      value('本组含下级',g.priced?credits(g.sum):'—',g.partial?'部分成员缺明细':'含自身，按 ID 去重')+
      value('下级子 Agent',g.agentPriced?credits(g.agent):'—',g.agentPriced+' / '+g.agents+' 有明细')+
      value('自身 Token',exact(s.tokens),exact(s.requests)+' 次请求'+(s.priced!==s.requests?'，'+exact(s.priced)+' 次可折算':''))+
      value('未命中输入',exact(s.fresh))+
      value('缓存输入',exact(s.cached),ratio)+value('输出',exact(s.output),'含已计入的推理用量')+
      value('缓存写入',exact(s.writes),'不另计费')+'</div>':'';
    const note=[];
    if (d.source==='index') note.push('只剩 Codex 累计索引。无法按时间拆分或核实继承量，未计入项目积分。');
    if (d.source==='empty') note.push('未读到用量记录。未按零消耗处理。');
    if (d.source==='indexing') note.push('正在建立本地索引，请稍候。');
    if (d.source==='saved') note.push('当前日志缺失，显示已保存的历史读数。');
    if (d.raw!==null) note.push('Codex 原始累计索引 '+exact(d.raw)+' Token，独立于时段。');
    if (d.base) note.push('首笔前已有 '+exact(d.base)+' Token，可能来自旧记录或分支继承，已排除。');
    if (s.gaps || d.skipped || s.priced<s.requests) note.push('部分记录缺失或无法折算，仅统计可核实的请求。');
    const rate=Object.entries(s.models).map(([model,n])=>{
      const cost=summary.rates[model];
      return model+' · '+n+' 次 · '+(cost?cost.join(' / ')+' 分每百万 Token':'无匹配费率');
    }).join('，');
    const counts=b=>b.replies+' 答复　'+b.shares+' 分享　'+b.edits+' 个改动文件　'+b.reports+' 份回报改动　'+b.images+' 出图　'+b.errors+' 次操作失败';
    const labels=qualified?'<div class="cost-breakdown">'+trace(w.spark)+'<div><b>最近 30 分钟 · '+esc(credits(amount(w)))+
      ' 分 · '+w.requests+' 次</b><small>每 10 分钟请求数，从早到晚　'+w.bins.join(' / ')+'</small></div>'+warn(d)+'</div>'+
      '<div class="proof-counts">近 30 分钟 · '+counts(w)+(d.recentReport?'<br>磁盘上有近期专项回报，关联 '+d.linked+' 个同期更新文件':'')+
      (period!=='30m'?'<br>'+periods[period]+' · '+counts(s):'')+'</div>':'';
    const side=g.attachedCount?'<div class="sub-bill"><span>本组侧边会话 · '+g.attachedPriced+' / '+g.attachedCount+' 有明细</span><b>'+
      esc(credits(g.attachedPriced?g.attached:null))+' 分</b></div>':'';
    const messages=side+'<div class="calc-note">'+esc(note.join(' '))+(rate?'<br>'+esc(rate)+'（未命中输入 / 缓存输入 / 输出）':'')+'</div>';
    $('charge-meters').innerHTML=measurements+labels+messages;
    const span=selectedRun||d.interval;
    $('charge-interval').hidden=!span;
    if (span) {
      $('interval-toggle').textContent=selectedRun?'恢复所选时段':'只看该段文件';
      $('interval-detail').textContent=moment(span.first)+' 至 '+moment(span.last)+'，'+minutes(span)+' 分钟内 '+span.requests+
        ' 次请求，折合 '+credits(span.cost)+' 分。记录到 '+span.edits+' 个改动文件、'+span.reports+' 份回报改动、'+span.errors+
        ' 次失败。'+(span.followed?'随后于 '+moment(span.followed)+' 有答复、分享或出图。':'截至统计时未见后续答复、分享或出图。')+
        (span.requests>span.priced?'有请求缺少费率或拆分。':'');
    }
    $('charge-range').textContent=(selectedRun?'该段内的改动':'所选时段的答复、分享和改动')+' · 最近 16 条';
    $('charge-latest').textContent=r.summary||r.recent||'没有可读进度。';
    $('charge-recent').textContent=moment(r.last);
    if (!view.open) view.showModal();
    const focus=selectedRun?'&from='+selectedRun.first+'&to='+selectedRun.through:'';
    const key=[id,period,focus,s.lastProof,s.shares,s.replies,s.edits,d.source,d.review,r.revision,Math.floor(summary.now/30)].join('/');
    if (!reset && focusedId===key) return;
    if (reset) {
      $('charge-body').scrollTop=0;
      proofs=null;
      $('charge-files').hidden=true;
      $('charge-proof').innerHTML=Views.notice('正在查找本时段的记录与文件…');
    }
    focusedId=key;
    const token=++proofVersion;
    try {
      const data=await api.request('/api/proofs/'+id+'?window='+period+focus);
      if (token!==proofVersion || inspection!==id) return;
      proofs=[...data.assets,...data.related].sort((a,b)=>b.modified-a.modified);
      renderEvidence(data);
    } catch {
      if (token===proofVersion) {
        focusedId='';
        $('charge-proof').innerHTML=Views.notice('无法读取明细。可打开原会话核实。');
      }
    }
  }
  function exportReport() {
    if (!summary || summary.window!==period) return;
    const csvValue=v=>{
      const text=String(v??'');
      return '"'+(/^\s*[=+\-@]/.test(text)?"'":'')+text.replaceAll('"','""')+'"';
    };
    const lines=[['统计起始','统计截止','会话名','类型','上级路径','会话 ID','上级 ID','原会话','数据来源','自身标准折合积分','本组含下级折合积分（勿叠加）',
      '下级 Agent 已知积分','请求数','可定价请求','自身 Token','未缓存输入','缓存输入','缓存写入','输出','正式答复','分享消息','改动文件','回报文件','生成图片','失败操作',
      '近30分钟复核','近30分钟折合积分','Codex 累计索引（不计入合计）','已排除期初 Token','费率核对日期',
      '长时消耗起始','长时消耗截止','该段积分（已计入自身）','该段请求','该段改动文件','该段回报文件','后续答复或分享时间','下级侧边会话已知积分','所属项目','项目路径']];
    for (const t of index.values()) {
      const d=details(t);
      if (!d) continue;
      const g=subtotal(t),s=d.scope;
      const metrics=known(d)?[s.requests,s.priced,s.tokens,s.fresh,s.cached,s.writes,s.output,s.replies,s.shares,s.edits,s.reports,s.images,s.errors]:Array(13).fill('');
      const numeric=v=>v==null?'':Number(v.toFixed(5));
      const run=d.interval;
      const interval=run?[date(run.first,'full'),date(run.last,'full'),numeric(run.cost),run.requests,run.edits,run.reports,run.followed?date(run.followed,'full'):'']:Array(7).fill('');
      lines.push([date(summary.since,'full'),date(summary.now,'full'),viewName(t),kinds[t.kind],lineage(t),t.id,t.parent,Views.codex(t),
        missing[d.source],hasPrice(d)?numeric(s.cost):'',g.priced?numeric(g.sum):'',g.agentPriced?numeric(g.agent):'',...metrics,
        signals[d.review]||'',known(d)?numeric(amount(d.watch)):'',d.raw,d.base||'',summary.rateDate,...interval,
        g.attachedPriced?numeric(g.attached):'',$('project-name').textContent,Projects.currentPath()]);
    }
    const blob=new Blob(['\uFEFF'+lines.map(row=>row.map(csvValue).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8;'});
    const link=document.createElement('a');
    link.href=URL.createObjectURL(blob);
    const project=($('project-name').textContent||'Codex').replace(/[\\/:*?"<>|]/g,'_').slice(0,70);
    link.download=project+'_用量与成果_'+periods[period]+'_'+date(summary.now,'full').replaceAll(':','-')+'.csv';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),5000);
  }
  function setMode(value) {
    mode=value;
    $('usage-filter').value=mode;
    $('usage-sort').querySelector('[value="interval"]').hidden=mode!=='interval';
    if (mode==='interval') sort='interval';
    else if (sort==='interval') sort='team';
    $('usage-sort').value=sort;
    if ($('usage').open) history.replaceState(null,'',usagePath());
    render();
  }
  function setPeriod(key) {
    if (!Object.hasOwn(periods,key)) return;
    period=key;
    $('periods').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.period===period));
    history.replaceState(null,'',$('usage').open?usagePath():hallPath()+'#'+currentId);
    heat();
    if (summary?.window!==period) {
      signature='';
      $('cost-list').innerHTML=Views.notice('读取'+periods[period]+'用量…');
      $('usage-cards').replaceChildren();
      $('coverage').textContent='计算中…';
    } else render();
    fetchStats(true);
  }
  function open() {
    if (!$('usage').open) $('usage').showModal();
    setPeriod(period);
  }
  function board() {
    const key=JSON.stringify([plans,roots.map(r=>[r.id,r.name,r.zone,r.rank,r.title])]);
    if (key===boardKey) return;
    boardKey=key;
    const row=(name,info,attr,label)=>'<div class="seat-row"><div><span class="clip" title="'+esc(name)+'">'+esc(name)+
      '</span><small class="clip" title="'+esc(info)+'">'+esc(info)+'</small></div><button class="link" '+attr+'>'+label+'</button></div>';
    const existing=roots.filter(t=>t.zone!=='待分组');
    const waiting=roots.filter(t=>t.zone==='待分组').sort((a,b)=>b.created-a.created);
    const arrange=r=>row(r.name,r.zone+' · '+(r.rank+1)+' 号 · '+r.id.slice(-6)+(r.title && r.name!==r.title?' · '+r.title:''),
      'data-arrange="'+r.id+'"',r.zone==='待分组'?'安排':'调整');
    $('pending-count').textContent=waiting.length+' 个';
    $('pending-list').innerHTML=waiting.map(arrange).join('')||Views.notice('目前没有待分组的主会话。');
    $('assigned-list').innerHTML=existing.sort((a,b)=>a.zone.localeCompare(b.zone,'zh-CN')||a.rank-b.rank).map(arrange).join('');
    $('reserved-list').innerHTML=Object.entries(plans).map(([id,p])=>row(p.name,p.zone+' · '+(p.rank+1)+' 号 · 未绑定',
      'data-planned="'+esc(id)+'"','修改')).join('')||Views.notice('还没有预留工位。');
  }
  function planning() {
    board();
    $('seat-planning').showModal();
    history.replaceState(null,'','?view=seats#'+currentId);
  }
  function populate(r) {
    $('seat-name').value=r.name;
    $('seat-label').value=r.label;
    $('seat-zone').value=r.zone;
    $('seat-rank').value=r.rank+1;
  }
  function seat(id='',plan='') {
    const r=id?index.get(id):plan?plans[plan]:{name:'',label:'',zone:'',rank:0};
    if (!r) return;
    $('seat-title').textContent=id?'安排工位 · '+r.name:plan?'修改预留工位':'预留新工位';
    const form=$('seat-form');
    form.dataset.id=id;
    form.dataset.plan=plan;
    const isRoot=!id || r.kind==='root';
    $('seat-root').hidden=!isRoot;
    $('seat-zone').disabled=$('seat-rank').disabled=!isRoot;
    $('seat-zones').innerHTML=[...new Set([...roots,...Object.values(plans)].map(t=>t.zone).concat('待分组'))].map(v=>'<option value="'+esc(v)+'"></option>').join('');
    $('seat-option').hidden=!id || !isRoot || !Object.keys(plans).length;
    $('seat-plan').innerHTML='<option value="">手动安排</option>'+Object.entries(plans).map(([key,p])=>
      '<option value="'+esc(key)+'">'+esc(p.name+' · '+p.zone+' · '+(p.rank+1)+' 号')+'</option>').join('');
    $('seat-plan').onchange=()=>{
      const planned=plans[$('seat-plan').value];
      populate(planned||r);
      $('seat-save').textContent=planned?'绑定并保存':'保存工位';
    };
    populate(r);
    $('seat-source').textContent=id?(r.parent?'跟随 '+lineage(r)+'，':'')+'建议简称「'+r.defaultLabel+'」来自'+r.defaultLabelSource+'。只调整办公室显示，保留 Codex 标题、父子关系和原有分工。':
      '先安排显示位置。新会话接入后，再由你指定它使用哪个预留工位。';
    $('seat-reset').hidden=!id && !plan;
    $('seat-reset').classList.remove('dropping');
    $('seat-reset').textContent=id?'恢复默认':'取消预留';
    $('seat-save').textContent=id?'保存工位':'保存预留';
    $('seat-hint').hidden=!id;
    $('seat-warning').textContent='';
    $('seat-editor').showModal();
  }
  async function saveSeat(remove=false) {
    const {id,plan}=$('seat-form').dataset;
    if (!id && remove && !$('seat-reset').classList.contains('dropping')) {
      $('seat-reset').classList.add('dropping');
      $('seat-reset').textContent='确认取消预留';
      return;
    }
    const values=remove?id?{}:{plan}:{plan:id?$('seat-plan').value:plan,name:$('seat-name').value.trim(),label:$('seat-label').value.trim(),
      zone:$('seat-zone').value.trim(),rank:Number($('seat-rank').value)-1};
    const path=id?'/api/seat/'+id:remove?'/api/release':'/api/reserve';
    if ($('seat-save').disabled) return;
    $('seat-save').disabled=true;
    try {
      await api.request(path,true,values);
      $('seat-editor').close();
      await api.refreshSeat(id);
    } catch {
      $('seat-warning').textContent='未能保存，请检查预留是否可用、分区名、顺序和本机连接。';
    } finally { $('seat-save').disabled=false }
  }

  function boot(actions) {
    api=actions;
    $('periods').innerHTML=Object.entries(periods).map(([key,v])=>'<button data-period="'+key+'" aria-pressed="'+(key===period)+'">'+v+'</button>').join('');
    $('usage-open').onclick=$('hall-usage').onclick=open;
    $('hall-window').innerHTML=Object.entries(periods).map(([key,v])=>'<option value="'+key+'">'+v+'</option>').join('');
    $('hall-window').onchange=e=>setPeriod(e.target.value);
    $('hall-cost').onclick=()=>{
      showHeat=!showHeat;
      history.replaceState(null,'',hallPath()+'#'+currentId);
      heat();
    };
    $('quick-usage').onclick=async ()=>{
      if (!summary || summary.window!==period) await fetchStats(true);
      if (summary?.items[currentId]) inspect(currentId);
      else open();
    };
    $('charge-rank').onclick=()=>{$('charge').close();open()};
    $('seat-open').onclick=()=>seat(currentId);
    $('seating').onclick=$('hall-unplaced').onclick=planning;
    $('seat-planning').addEventListener('close',()=>{
      history.replaceState(null,'',($('hall').open?hallPath():location.pathname)+'#'+currentId);
    });
    $('reserve-new').onclick=()=>seat();
    $('seat-form').onsubmit=e=>{e.preventDefault();saveSeat()};
    $('seat-reset').onclick=()=>saveSeat(true);
    $('usage').addEventListener('close',()=>{
      history.replaceState(null,'',($('hall').open?hallPath():location.pathname)+'#'+currentId);
    });
    $('charge').addEventListener('close',()=>{
      proofs=null;inspection='';++proofVersion;
      if ($('usage').open) history.replaceState(null,'',usagePath());
    });
    $('usage-query').oninput=render;
    $('usage-filter').onchange=e=>setMode(e.target.value);
    $('usage-sort').onchange=e=>{sort=e.target.value;render()};
    $('usage-review').onclick=()=>{$('usage-query').value='';setMode(mode==='review'?'all':'review')};
    $('usage-interval').onclick=()=>{$('usage-query').value='';setMode(mode==='interval'?'all':'interval')};
    $('interval-toggle').onclick=()=>{
      selectedRun=selectedRun?null:summary.items[inspection].interval;
      $('charge-files').hidden=true;
      $('charge-proof').innerHTML=Views.notice('查找对应时段的文件…');
      inspect(inspection,false);
    };
    $('usage-refresh').onclick=()=>fetchStats(true);
    $('usage-csv').onclick=exportReport;
    $('usage-help').onclick=()=>$('method').showModal();
    $('usage-expand').onclick=()=>{
      if ([...children.keys()].every(k=>expanded.has(k))) expanded.clear();
      else for (const k of children.keys()) expanded.add(k);
      render();
    };
    document.addEventListener('click',e=>{
      const b=e.target.closest('button');
      if (!b) return;
      const a=b.dataset;
      if (a.preseat!==undefined) planning();
      if (a.arrange) seat(a.arrange);
      if (a.planned) seat('',a.planned);
      if (a.period) setPeriod(a.period);
      if (a.branch) {
        if (expanded.has(a.branch)) expanded.delete(a.branch);else expanded.add(a.branch);
        render();
      }
      if (a.inspect) inspect(a.inspect);
      if (a.proof && proofs) api.preview(a.proof,proofs);
      if (a.workstation) {
        for (const id of ['charge','usage','hall']) if ($(id).open) $(id).close();
        api.visit(a.workstation);
      }
    });
  }
  function bill(id) {
    const d=summary?.items[id];
    if(!d || summary.window!==period || failure) return '';
    return periods[period]+' · '+(hasPrice(d)?credits(d.scope.cost)+' 分':known(d)?'未折算':missing[d.source]);
  }
  return {boot,sync,heat,hallPath,inspectDesk,bill,period:()=>period};
})();
