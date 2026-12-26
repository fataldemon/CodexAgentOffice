'use strict';

// Reporting preferences, actual assignments and handoff prerequisites are different relationships.
const Assignments=(()=>{
  const $=id=>document.getElementById(id);
  const {esc,date,notice}=Views;
  const pace={any:'',parallel:'可并行准备',serial:'共用资源串行'};
  const verdict={review:'收到回报',returned:'退回原组',verified:'复验通过',author:'待项目负责人审定',done:'确认完成'};
  const option=(id,text)=>'<option value="'+esc(id)+'">'+esc(text)+'</option>';
  const needList=t=>t.plan?.needs||[];

  function stages(jobs) {
    const left=new Set(jobs), placed=new Set(), groups=[];
    while(left.size) {
      const next=[...left].filter(({t})=>needList(t).every(id=>placed.has(id)));
      if(!next.length) return null;
      groups.push(next);
      for(const item of next){placed.add(item.t.id);left.delete(item)}
    }
    return groups;
  }

  function create(ctx) {
    const {name,job,jobs,commit,btn,tag,personText}=ctx;
    const person=id=>ctx.people.get(id);
    const defaultPolicy=()=>ctx.catalog.reference?.policy||{lead:'',owners:{}};
    const policy=()=>ctx.doc.policy||defaultPolicy();
    const clone=p=>({lead:p.lead,owners:{...p.owners}});
    const short=id=>person(id)?name(id):'已离开 · '+id.slice(-6);
    const parent=id=>person(id)?.parent||'';
    function normal(id,p) {
      if(id==='author') return '';
      if(id===p.lead) return 'author';
      return parent(id)||p.lead||'';
    }
    function source(id,p=policy()){
      const choice=p.owners[id];
      return choice==='open'?'':choice||normal(id,p);
    }
    function warning(from,to,kind) {
      if(kind!=='assign'||!to||to==='author') return '';
      const expected=source(to);
      if(!expected||from==='author'||expected===from) return '';
      return expected==='author'?'本方案由项目负责人直管。':'本方案通常由「'+short(expected)+'」派给该会话。';
    }
    const receiver=(r,t)=>t?.plan?.reviewer||parent(r.to)||r.from;
    function reviewPath(r,t) {
      const delegate=parent(r.to),review=receiver(r,t);
      const path=[name(r.to)];
      if(delegate&&delegate!==review) path.push(short(delegate));
      if(review&&review!==r.to) path.push(short(review));
      if(t.plan?.signoff&&review!=='author') path.push('项目负责人审定');
      return path.join(' → ');
    }
    function summary(p=policy()){
      const chosen=Object.keys(p.owners).filter(k=>p.owners[k]==='author');
      return [p.lead?'统筹 · '+short(p.lead):'未指定统筹',chosen.length?'项目负责人直管 · '+chosen.map(short).join('、'):''].filter(Boolean).join('　');
    }
    function names(exclude='',keep=''){
      const options=[...ctx.people.values()].filter(v=>v.id!==exclude);
      options.sort((a,b)=>rank(a)-rank(b)||a.name.localeCompare(b.name,'zh-CN'));
      function rank(v) {
        if(v.id==='author') return 0;
        if(v.id===policy().lead) return 1;
        if(ctx.doc.nodes.some(n=>n.id===v.id)) return 2;
        return ['root','plan','agent','attached'].indexOf(v.kind)+3;
      }
      return (keep&&keep!=='open'&&!person(keep)?option(keep,short(keep)):'')+
        options.map(p=>option(p.id,p.id==='author'?p.name:p.name+' · '+p.id.slice(-6))).join('');
    }
    let draft;
    function settings(reset=false){
      draft=clone(reset?defaultPolicy():policy());
      $('wf-lead').innerHTML=option('','按各自上级或单独指定')+names('author',draft.lead);
      $('wf-lead').value=draft.lead;
      $('wf-rule-query').value='';$('wf-rule-filter').value='';
      if(!$('wf-policy-popup').open) $('wf-policy-popup').showModal();
      renderRules();
    }
    function renderRules(){
      const query=$('wf-rule-query').value.trim().toLowerCase(),filter=$('wf-rule-filter').value;
      const people=[...ctx.people.values()].filter(p=>{
        if(p.id==='author') return false;
        const src=source(p.id,draft);
        if(filter==='custom'&&!draft.owners[p.id]) return false;
        if(filter==='author'&&draft.owners[p.id]!=='author') return false;
        if(['agent','attached'].includes(filter)&&p.kind!==filter) return false;
        return !query||[p.name,p.id,src&&short(src),p.title].some(s=>s?.toLowerCase().includes(query));
      });
      const order=id=>draft.owners[id]?0:id===draft.lead?1:ctx.doc.nodes.some(n=>n.id===id)?2:3;
      people.sort((a,b)=>order(a.id)-order(b.id)||a.name.localeCompare(b.name,'zh-CN'));
      $('wf-policy-hint').textContent=summary(draft)+'。项目负责人可以直接交办。子 Agent 默认向原会话回报。'+
        (ctx.catalog.guidance?'原项目约定　'+ctx.catalog.guidance:'');
      $('wf-policy-body').innerHTML='<div class="wf-rule-row wf-rule-head"><span>接收会话 · '+people.length+
        '</span><span>通常由谁派工</span></div>'+people.map(p=>{
          const id=p.id,selected=draft.owners[id]||'',inherited=normal(id,draft);
          const label=selected==='open'?'不限派工人':selected==='author'?'项目负责人直管':selected?short(selected):
            '默认 · '+(inherited?short(inherited):'不限');
          return '<div class="wf-rule-row"><div class="wf-person">'+personText(id)+'</div>'+
            '<select data-receiver="'+id+'" aria-label="谁可以派给'+esc(p.name)+'">'+option(selected,label)+'</select></div>';
        }).join('')+(people.length?'':notice('没有匹配的会话。'));
      $('wf-policy-body').scrollTop=0;
    }
    // Expand one selector on demand instead of constructing a square matrix of options.
    function expandRule(e){
      const el=e.target,id=el.dataset.receiver;
      if(!id||el.options.length>1) return;
      const inherited=normal(id,draft),value=draft.owners[id]||'';
      el.innerHTML=option('','默认 · '+(inherited?short(inherited):'不限'))+option('open','不限派工人')+names(id,value);
      el.value=value;
    }
    $('wf-rule-query').oninput=$('wf-rule-filter').onchange=renderRules;
    $('wf-lead').onchange=e=>{draft.lead=e.target.value;renderRules()};
    $('wf-policy-body').onpointerdown=expandRule;
    $('wf-policy-body').addEventListener('focusin',expandRule);
    $('wf-policy-body').onchange=e=>{
      const id=e.target.dataset.receiver;
      if(!id) return;
      if(e.target.value) draft.owners[id]=e.target.value;
      else delete draft.owners[id];
      $('wf-policy-hint').textContent=summary(draft)+'。仅应用于当前分工方案。';
    };
    $('wf-policy-default').onclick=()=>settings(true);
    $('wf-policy-apply').onclick=()=>{
      $('wf-policy-popup').close();
      commit(()=>{ctx.doc.policy=clone(draft)});
    };

    function prereqCount(){
      const n=$('wf-prereqs').querySelectorAll('input:checked').length;
      $('wf-needs').querySelector('summary').textContent='前置任务 · '+(n?'已选 '+n+' 项':'可多选');
    }
    $('wf-prereqs').onchange=prereqCount;
    function edit(t) {
      const p=t?.plan||{},others=jobs().filter(item=>item.t!==t);
      $('wf-pace').value=p.pace||'any';
      $('wf-signoff').checked=!!p.signoff;
      $('wf-handoff').value=p.handoff||'';
      $('wf-blocker').value=p.blocker||'';
      $('wf-reviewer').innerHTML=option('','默认')+names('',p.reviewer);
      $('wf-reviewer').value=p.reviewer||'';
      $('wf-needs').open=false;
      $('wf-needs').hidden=!others.length;
      $('wf-prereqs').innerHTML=others.map(({r,t:other})=>
        '<label class="wf-check"><input type="checkbox" value="'+other.id+'"'+
        (p.needs?.includes(other.id)?' checked':'')+'>'+esc(name(r.to)+' · '+other.title)+'</label>').join('');
      prereqCount();
    }
    function ends({from,to,type},kind) {
      const toId=parent(to)||from,expected=source(to),hint=warning(from,to,kind);
      const opt=$('wf-reviewer').options[0];
      if(type==='job'&&opt) opt.textContent=toId?'默认 · '+short(toId):'默认 · 发起方';
      $('wf-guidance').hidden=!hint;
      $('wf-guidance').innerHTML=esc(hint)+(hint&&person(expected)?btn('use-sender','改用'+short(expected),expected):'');
    }
    function read(t) {
      const needs=[...$('wf-prereqs').querySelectorAll('input:checked')].map(e=>e.value);
      const plan={needs,pace:$('wf-pace').value,signoff:$('wf-signoff').checked,
        handoff:$('wf-handoff').value.trim(),blocker:$('wf-blocker').value.trim(),
        reviewer:$('wf-reviewer').value,records:t?.plan?.records||[]};
      if(t&&needs.length&&!stages(jobs().map(item=>item.t===t?{t:{...t,plan}}:item))) return null;
      return plan;
    }
    function clean(){
      const ids=new Set(jobs().map(({t})=>t.id));
      for(const {t} of jobs()) if(t.plan) t.plan.needs=needList(t).filter(id=>ids.has(id));
    }
    function handoffText(t){
      return needList(t).map(id=>job(id)).filter(Boolean).map(dep=>name(dep.r.to)+' · '+dep.t.title).join('、');
    }
    function order() {
      const groups=stages(jobs())||[];
      const counts=jobs().filter(({t})=>t.plan?.blocker||t.state==='returned').length;
      const heading='<header><h3>交接顺序</h3><b>本方案已标注 '+counts+' 项卡点或退回</b></header>'+
        '<p class="wf-info-copy">按前置任务分列。独立调查与备料可并行，共用文件、实机或显卡要错开。顺序不表示已完成，也不会启动会话。</p>';
      const content=groups.map((group,i)=>'<div class="wf-phase"><h4><i>'+(i+1)+'</i>'+
        (i?'收到前置交接后':'无前置任务')+' · '+group.length+'</h4><div>'+group.map(({r,t})=>{
          const p=t.plan||{};
          return '<button class="wf-order-card" data-w="pick-task" data-ref="'+t.id+'"><div>'+stateLabel(t)+
           '<span>'+esc(pace[p.pace]||'')+'</span></div><b>'+esc(t.title)+'</b>'+
           '<small>负责　'+esc(name(r.to))+'</small>'+
           (needList(t).length?'<small class="wf-accent">前置　'+esc(handoffText(t))+'</small>':'')+
           '<p>'+esc(p.handoff||t.notes||'未填交接条件')+'</p>'+
           (p.blocker?'<p class="wf-attention">卡点　'+esc(p.blocker)+'</p>':'')+
           (sourceTitle(t)?'<small class="wf-source-title">原文　'+esc(sourceTitle(t))+'</small>':'')+
           '<small>回报　'+esc(reviewPath(r,t))+'</small></button>';
        }).join('')+'</div></div>').join('');
      $('wf-order').innerHTML=heading+(content||notice('在「＋ 任务」中设置前置任务和交接条件。'));
    }
    function stateLabel(t){
      return tag(t.state)+(t.plan?.blocker?'<span class="wf-attention">有卡点</span>':'');
    }
    function sourceEntries(t) { return ctx.doc.basis&&ctx.catalog.entries?.[t.id]||[] }
    function sourceTitle(t) { return sourceEntries(t)[0]?.title||'' }
    function sources(t) {
      return sourceEntries(t).map((e,i)=>'<details class="wf-source-record"'+
        (!i&&e.state?' open':'')+'><summary>原文 · '+esc(e.title)+'</summary><p>'+esc(e.note)+'</p>'+
        e.files.map(a=>btn('source-proof',a.caption,t.id+'/'+i+'/'+a.key)).join('')+'</details>').join('');
    }
    function sourceProof(ref) {
      const [id,index,key]=ref.split('/');
      const files=sourceEntries(job(id).t)[index].files;
      ctx.api.preview(key,files);
    }
    function card(r,t){
      const p=t.plan||{},records=p.records||[];
      const links=needList(t).map(id=>job(id)).filter(Boolean).map(dep=>btn('pick-task',name(dep.r.to)+' · '+dep.t.title,dep.t.id)).join('');
      return '<div class="wf-handoff"><small>回报与验收　'+esc(reviewPath(r,t))+'</small>'+
        (pace[p.pace]?'<small>'+pace[p.pace]+'</small>':'')+
        (links?'<div class="wf-deps"><small>前置任务</small>'+links+'</div>':'')+
        (p.handoff?'<p>'+esc(p.handoff)+'</p>':'')+
        (p.blocker?'<p class="wf-attention">卡点　'+esc(p.blocker)+'</p>':'')+
        sources(t)+'<div class="wf-btns">'+btn('record','＋ 回报 / 验收',t.id)+
        (records.length?'<small>'+records.length+' 条记录</small>':'')+'</div>'+
        records.map((v,i)=>'<div class="wf-review-row"><b>'+verdict[v.state]+'　'+esc(v.version)+'</b>'+
          '<small>'+esc(v.stamp+' · '+v.owner+' → '+v.by)+'</small><p>'+esc(v.note)+'</p>'+
          (v.proof?btn('proof','查看证据 · '+v.proof.caption,t.id+'/'+i):'')+'</div>').join('')+'</div>';
    }
    function copyText(r,t) {
      const p=t.plan||{};
      return ['回报与验收　'+reviewPath(r,t),pace[p.pace]?'资源安排　'+pace[p.pace]:'',
        needList(t).length?'前置任务　'+handoffText(t):'',p.handoff?'交接条件　'+p.handoff:'',
        p.blocker?'当前卡点　'+p.blocker:''].filter(Boolean);
    }
    let reviewId='',proofs=[],epoch=0;
    async function record(id) {
      const {r,t}=job(id),popup=$('wf-review'),token=++epoch;
      reviewId=id;
      proofs=[];
      $('wf-review-route').textContent=t.title+'　·　'+reviewPath(r,t);
      $('wf-verdict').value=t.state==='verified'&&t.plan?.signoff?'author':'review';
      $('wf-version').value=$('wf-reason').value='';
      $('wf-proof').innerHTML=option('','不关联文件');
      $('wf-proof-open').disabled=true;
      popup.showModal();
      if(!ctx.roster.has(r.to)) return;
      $('wf-proof').innerHTML=option('','读取接收方成果…');
      try{
        const data=await ctx.api.request('/api/thread/'+r.to);
        if(epoch!==token||!popup.open) return;
        proofs=Views.buckets(data).all;
        $('wf-proof').innerHTML=option('',proofs.length?'不关联文件 · 可选 '+proofs.length+' 项':'暂无可关联文件')+
          proofs.map(a=>option(a.key,date(a.modified)+'　'+(a.caption===a.name?a.name:a.caption+' · '+a.name))).join('');
      }catch{
        if(epoch===token) $('wf-proof').innerHTML=option('','未能读取文件，可先记录结论');
      }
    }
    $('wf-proof').onchange=()=>{$('wf-proof-open').disabled=!$('wf-proof').value};
    $('wf-proof-open').onclick=()=>ctx.api.preview($('wf-proof').value,proofs);
    $('wf-review-form').onsubmit=e=>{
      e.preventDefault();
      const note=$('wf-reason').value.trim();
      if(!note){$('wf-reason').focus();return}
      const {r,t}=job(reviewId),file=proofs.find(p=>p.key===$('wf-proof').value);
      const state=$('wf-verdict').value;
      const item={state,stamp:date(Date.now()/1000,'full'),version:$('wf-version').value.trim(),note,
        owner:name(r.to),by:short(receiver(r,t))};
      if(file) item.proof={thread:r.to,key:file.key,caption:(file.caption||file.name).slice(0,360),modified:Math.round(file.modified*1000)};
      $('wf-review').close();
      commit(()=>{
        t.plan??={};
        t.plan.records=[item,...(t.plan.records||[])];
        t.state=item.state;
        ctx.focus(t.id);
      });
    };
    async function proof(ref) {
      const [id,index]=ref.split('/'),p=job(id).t.plan.records[index].proof;
      const missing='原证据已不在可查成果里。记录仍保留，原文件可能已移动或不再可读。';
      if(!ctx.roster.has(p.thread)) return ctx.warn(missing);
      try {
        const data=await ctx.api.request('/api/thread/'+p.thread+'?refresh=1');
        const file=data.assets.find(a=>a.key===p.key);
        if(!file) return ctx.warn(missing);
        if(p.modified!==Math.round(file.modified*1000)){
          const result=await ctx.ask('文件已更新','记录时的文件时间为 '+date(p.modified/1000,'full')+'。原路径的内容已有更新，不能据此确认上一版。',[['cancel','取消'],['open','查看当前文件','primary']]);
          if(!result) return;
        }
        ctx.api.preview(p.key,[file]);
      } catch {ctx.warn('暂时无法打开证据，请稍后重试。')}
    }
    return {settings,policy,summary,source,warning,edit,ends,read,card,order,record,proof,clean,
      reviewPath,receiver,copyText,sourceTitle,sourceProof,defaults:()=>clone(defaultPolicy())};
  }
  return {create,stages};
})();
