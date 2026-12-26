'use strict';

// Classifications can seed a new draft. They cannot edit the reference plan or run work.
const CodexReview=(()=>{
  const kinds={assign:'交办',subtask:'子任务线索',notify:'通报',asset:'取件',report:'回报',uncertain:'待核'};
  const phases={recent:'近期安排',history:'历史记录',uncertain:'时效待核'};
  const sources={user:'用户要求',mail:'会话来信',final:'公开答复',message:'进度消息',plan:'原分工'};
  const originLabel=r=>sources[r.proof.kind]+(r.retained?' · 本次未覆盖的旧依据':'');
  const editable=r=>['assign','subtask','notify','asset'].includes(r.kind);
  // Only suggest direct sources for the current selection. Do not recursively select a whole team.
  function counterparts(chosen,roster,reference=[]){
    const extra=new Set();
    const add=id=>{if(roster.has(id)&&!chosen.has(id))extra.add(id)};
    for(const id of chosen){
      const row=roster.get(id);
      if(!row)continue;
      if(row.kind==='agent')add(row.parent);
      for(const note of row.inbox||[])add(note.sender);
    }
    for(const r of reference)if(r.kind==='assign'&&chosen.has(r.to))add(r.from);
    return extra;
  }
  function draft(selected,people,uid,policy={lead:'',owners:{}}){
    const plan={id:uid(),revision:0,name:'Codex 梳理 · 分工草稿',basis:false,nodes:[],routes:[],
      networks:{notify:{nodes:[],links:[]},asset:{nodes:[],links:[]}},policy};
    const known=id=>people.has(id)||id==='author';
    const ensure=(graph,id)=>{
      if(!graph.nodes.some(n=>n.id===id))
        graph.nodes.push({id,name:id==='author'?'项目负责人':people.get(id).name,x:0,y:0});
    };
    const seen=new Set();
    for(const r of selected){
      if(!editable(r)||!known(r.from)||!known(r.to)||r.from===r.to)continue;
      const peer=plan.networks[r.kind], graph=peer||plan;
      const key=[r.from,r.to,r.kind,r.proof.ts,r.title].join('|');
      if(seen.has(key))continue;
      seen.add(key);
      ensure(graph,r.from);ensure(graph,r.to);
      const proof=(r.proof.ts?Views.date(r.proof.ts,'full')+' · ':'')+originLabel(r);
      const detail='【'+phases[r.phase]+' · '+kinds[r.kind]+'】'+r.note+'\n依据　'+proof+'（请回原会话核对）';
      if(peer){
        peer.links.push({id:uid(),from:r.from,to:r.to,title:r.title,example:false,code:'',version:'',ask:detail,reply:''});
        continue;
      }
      let route=plan.routes.find(v=>v.from===r.from&&v.to===r.to);
      if(!route){
        route={id:uid(),from:r.from,to:r.to,kind:'assign',tasks:[]};
        plan.routes.push(route);
      }
      const job={id:uid(),title:r.title,notes:detail,accept:'',priority:'normal',state:'recorded'};
      if(r.proof.ts && r.kind==='assign')job.origin=Intake.origin(r.from,r.to,r.proof.ts);
      route.tasks.push(job);
    }
    return plan;
  }

  function create(ctx){
    const $=id=>document.getElementById(id);
    const {esc,date,link,notice}=Views;
    const modal=$('codex-review'),box=$('cr-body'),query=$('cr-query'),kind=$('cr-kind'),phase=$('cr-phase');
    const controls=$('cr-tools'),actions=$('cr-actions'),hint=$('cr-hint'),button=$('wf-analysis');
    const get=()=>ctx.api.request('/api/analysis');
    const post=(action,params={})=>ctx.api.request('/api/analysis',true,{action,...params},Views.prefix,65000);
    const btn=(act,label,style='link')=>'<button type="button" class="'+style+'" data-cr="'+act+'">'+label+'</button>';
    const options=o=>Object.entries(o).map(([k,v])=>'<option value="'+esc(k)+'">'+esc(v)+'</option>').join('');
    const name=k=>k==='author'?'项目负责人':ctx.roster.get(k)?.label||'会话已移出';
    const conflict=r=>['assign','subtask'].includes(r.kind)?ctx.warning(r):'';
    const pair=r=>esc(name(r.from))+' → '+esc(name(r.to));
    const summary=(n,text)=>'<span><b>'+n+'</b> '+text+'</span>';
    const label=l=>'<span class="cr-pill">'+esc(l)+'</span>';
    const tags=p=>'<div class="cr-tags">'+p.tags.map(label).join('')+'</div>';
    let state,records={},links=[],people=[],chosen=new Set(),checked=new Set(),visible=[],snapshot;
    let pane='people',timer,serial=0,locked=false,expanded=new Set();
    const running=()=>['running','cancelling'].includes(state?.job?.state);
    const changed=r=>!records[r.id]||r.updated>records[r.id].updated;
    const matches=(...text)=>!query.value.trim()||text.join(' ').toLowerCase().includes(query.value.trim().toLowerCase());
    const title=r=>r.title||r.name||r.id;
    function warn(s=''){
      $('cr-alert').textContent=s;
      $('cr-alert').hidden=!s;
    }
    function update(result){
      state=result;
      records=result.records;
      people=Intake.model(ctx.roster).people;
      links=Object.values(records).flatMap(p=>p.relations).sort((a,b)=>
        ['recent','uncertain','history'].indexOf(a.phase)-['recent','uncertain','history'].indexOf(b.phase)||
        (b.proof.kind==='plan')-(a.proof.kind==='plan')||b.proof.ts-a.proof.ts);
      checked.clear();
      const n=people.filter(r=>records[r.id]?.duty).length;
      const missing=people.filter(r=>records[r.id]&&!records[r.id].duty).length;
      const stats=summary(n,'已梳理')+summary(missing,'缺少正文')+summary(people.length-n-missing,'未分析')+
        summary(links.filter(r=>r.kind==='assign').length,'交办记录')+
        summary(links.filter(r=>r.kind==='subtask').length,'子任务线索')+
        summary(links.filter(r=>['notify','asset','report','uncertain'].includes(r.kind)).length,'其他往来');
      const latest=Math.max(0,...Object.values(records).map(p=>p.at));
      $('cr-stats').innerHTML=stats+'<small>'+(latest?'最近分析　'+date(latest,'full'):'按需分析 · 未调用 Codex')+'</small>';
      $('cr-project').textContent=$('wf-project').textContent+' · '+people.length+' 个工位';
      if(running())button.textContent='梳理中 '+result.job.step+'/'+result.job.total;
      else button.innerHTML='<span aria-hidden="true">✧</span> Codex 梳理';
    }
    function evidence(e){
      return '<div class="cr-source"><small>'+esc(sources[e.kind])+(e.sender?' · 来自 '+esc(name(e.sender)):'')+
        (e.ts?'　'+date(e.ts,'full'):'')+'</small><p>'+esc(e.text)+'</p></div>';
    }
    const toggle=(key,n)=>'<button class="link cr-more" data-fold="'+key+'" aria-expanded="'+expanded.has(key)+'">'+
        (expanded.has(key)?'收起依据':'依据 '+n+' ▾')+'</button>';
    function role(r){
      const p=records[r.id],key=r.id;
      const by=r.parent?Views.kinds[r.kind]+' · '+name(r.parent):r.zone;
      const detail=p?.duty?tags(p)+'<p>'+esc(p.duty)+'</p>':'<span class="cr-muted">'+esc(title(r))+'</span>';
      const different=p?.label&&r.label!==p.label;
      return '<article class="cr-row"><div class="cr-person">'+Studio.avatar(r)+'<div><b>'+esc(r.label)+'</b><small>'+
        esc(by)+'</small>'+(different?'<small>建议 · '+esc(p.label)+'</small>':'')+'</div></div>'+
        '<div class="cr-remit">'+detail+'</div><div class="cr-recent">'+
        (p?.duty?esc(p.recent):p?'无可读正文，职责待确认。':'新工位尚未分析。')+
        (p&&changed(r)?'<small class="cr-stale">分析后有新活动</small>':'')+'</div>'+
        '<div class="cr-view">'+(p?.evidence.length?toggle(key,p.evidence.length):'')+
        link(r,'原会话 ↗','link')+'</div>'+
        (expanded.has(key)&&p?'<div class="cr-proofs"><small>'+esc(title(r))+' · '+esc(r.labelSource)+' · '+date(p.at,'full')+
         '</small>'+p.evidence.map(evidence).join('')+'</div>':'')+'</article>';
    }
    function route(r,i){
      const key='r'+i;
      return '<article class="cr-row cr-link"><div class="cr-relation">'+
        (editable(r)?'<input type="checkbox" aria-label="选择'+esc(r.title)+'" data-link="'+i+'" '+(checked.has(i)?'checked':'')+'>':'')+
        '<div><b>'+pair(r)+'</b><small>'+esc(kinds[r.kind])+' · '+esc(phases[r.phase])+'</small></div></div>'+
        '<div><b>'+esc(r.title)+'</b><p>'+esc(r.note)+'</p>'+
        (r.retained?'<small class="cr-stale">本次摘录未覆盖旧依据，已保留供核对。</small>':'')+
        (conflict(r)?'<small class="cr-stale">'+esc(conflict(r))+' 此项仅可逐条勾选。</small>':'')+'</div><div class="cr-view">'+
        toggle(key,1)+(ctx.roster.has(r.to)?link(ctx.roster.get(r.to),'原会话 ↗','link'):'')+'</div>'+
        (expanded.has(key)?'<div class="cr-proofs">'+evidence(r.proof)+'</div>':'')+'</article>';
    }
    function seat(r){
      const p=records[r.id];
      return '<label class="cr-select"><input type="checkbox" data-seat="'+r.id+'" '+(chosen.has(r.id)?'checked':'')+'>'+
        '<span><b>'+esc(r.label)+'</b><small>'+esc(Views.kinds[r.kind]+(r.parent?' · '+name(r.parent):' · '+r.zone))+'</small></span>'+
        '<span class="clip" title="'+esc(title(r))+'">'+esc(title(r))+'</span>'+
        '<small>'+(!p?'尚未分析':changed(r)?'有新活动':p.duty?'已梳理':'缺少正文')+'</small></label>';
    }
    function selection(){
      if(pane==='links'){
        hint.textContent='已选 '+checked.size+' 条。只新建草稿，通报和取件各自入图，交办仅标「已登记」。';
        actions.querySelector('[data-cr="draft"]').disabled=!checked.size;
      }else if(pane==='scope'){
        const extra=counterparts(chosen,ctx.roster,ctx.reference()),more=controls.querySelector('[data-cr="related"]');
        more.disabled=!extra.size;
        more.textContent='补选关联方'+(extra.size?' ('+extra.size+')':'');
        more.title=extra.size?'补选 '+[...extra].map(name).join('、'):'已包含已知的直接关联方';
        hint.textContent='已选 '+chosen.size+' / '+people.length+' 个工位。预览只读取本机，不消耗模型额度。';
        actions.querySelector('[data-cr="preview"]').disabled=!chosen.size;
      }else{
        hint.textContent=visible.length+' 个工位 · 点「依据」核对原文。手改名、标题标签和项目名册优先。';
      }
    }
    function list(reset=true){
      const y=box.scrollTop;
      let html='';
      if(pane==='links'){
        visible=links.map((v,i)=>i).filter(i=>{
          const r=links[i];
          return (!kind.value||r.kind===kind.value)&&(!phase.value||r.phase===phase.value)&&
            matches(r.note,r.title,name(r.from),name(r.to),r.proof.text);
        });
        html=visible.map(i=>route(links[i],i)).join('');
      }else{
        visible=people.filter(r=>{
          const p=records[r.id];
          return (!kind.value||r.kind===kind.value||
            (kind.value==='new'&&!p)||(kind.value==='changed'&&changed(r))||(kind.value==='empty'&&p&&!p.duty))&&
            matches(r.label,r.name,r.title,r.zone,r.id,p?.tags.join(' '),p?.label,p?.duty,p?.recent);
        });
        html=visible.map(r=>pane==='scope'?seat(r):role(r)).join('');
      }
      let empty='当前条件没有匹配项。';
      if(pane==='links'&&!links.length) empty='还没有可核对的分工。可在「分析范围」选择相关会话一起分析。';
      if(!people.length)empty='此项目还没有会话。新会话出现后可在这里分析。';
      const headings=pane==='people'?'<div class="cr-heading"><span>工位与分组</span><span>标签与职责</span><span>最近进展</span><span>来源</span></div>':
        pane==='links'?'<div class="cr-context">当前方案　'+esc(ctx.policyText())+'　·　仅勾选需要整理的记录，生成草稿后可编辑。</div>':
        '<div class="cr-context">「补选关联方」可加入子 Agent 的父会话、已知来信方和原分工的交办方。只更新勾选项，未选发送方的既有分工保留。</div>';
      box.innerHTML=headings+(html||notice(empty));
      box.scrollTop=reset?0:y;
      selection();
    }

    function address(){
      const url=new URL(location.href);
      if(modal.open)url.searchParams.set('analysis',['preview','run'].includes(pane)?'scope':pane);
      else url.searchParams.delete('analysis');
      history.replaceState(null,'',url);
    }
    function excerpts(n){
      const {seats}=JSON.parse(n.text.slice(n.text.lastIndexOf('\n')+1));
      const labels=new Map(Object.entries(n.seats).map(([id,key])=>[key,name(id)]));
      const titles=seats.map(s=>'<details class="cr-sample"><summary>'+esc(labels.get(s.id))+
        '　<small>'+esc(s.id)+' · '+s.samples.length+' 条</small></summary>'+
        '<small>'+esc(s.title||'无标题')+'</small>'+s.samples.map(e=>'<div class="cr-source"><small>'+
        esc(e.source)+(e.sender?' · 来自 '+esc(labels.get(e.sender)):'')+'　'+esc(e.at)+'</small><p>'+
        esc(e.text)+'</p></div>').join('')+'</details>').join('');
      return titles?'<details class="cr-samples"><summary>按会话检查摘录 · '+seats.length+' 个会话</summary>'+
        titles+'</details>':'';
    }
    function switchTo(next){
      warn();expanded.clear();
      pane=running()?'run':next;
      address();
      for(const b of $('cr-tabs').children){
        b.disabled=running();
        b.setAttribute('aria-pressed',b.dataset.pane===(['preview','run'].includes(pane)?'scope':pane));
      }
      $('cr-toolbar').hidden=['preview','run'].includes(pane);
      box.scrollTop=0;
      if(pane==='run'){
        const j=state.job;
        box.innerHTML='<div class="cr-callout"><h3>Codex 正在梳理 · 第 '+j.step+' / '+j.total+' 批</h3>'+
          '<progress max="'+j.total+'" value="'+(j.step-1)+'"></progress>'+
          '<p>分析完成后会更新本机摘要。可以先关闭窗口，不影响进行中的工作。</p></div>';
        actions.innerHTML=j.state==='cancelling'?'':btn('cancel','停止本次分析','control');
        hint.textContent=j.state==='cancelling'?'正在停止本次分析…':'不会向项目会话发送消息。停止后已产生的用量仍会计入。';
        return;
      }
      if(pane==='preview'){
        const n=snapshot, missed=n.missing.map(k=>name(k));
        const volume=n.text.length.toLocaleString('zh-CN');
        box.innerHTML='<div class="cr-preview"><h3>核对将交给 Codex 的材料</h3>'+
          '<div class="cr-totals">'+summary(n.people,'有正文')+summary(missed.length,'跳过')+summary(volume,'材料字符')+summary(n.calls,'批调用')+'</div>'+
          '<p>抽取初期和近期的公开要求、答复、进展、原分工，以及所选会话之间的来信。会话以临时编号代替。分批时会重复说明和相关工位标题。</p>'+
          (missed.length?'<p>缺少正文　'+esc(missed.join('、'))+'</p>':'')+
          '<div class="cr-caution"><b>开始分析会将材料交给 Codex 服务，并使用你的账户额度。</b>'+
          '<p>已过滤常见密钥与路径，仍可能包含私密信息。请核对下方全文。仅更新选中工位的本机建议，之前未选的工位保留。不会派工或改写原会话。</p></div>'+
          (state.cli?'<p class="cr-muted">本机 CLI　'+esc(state.cli)+'</p>':'<p>未找到原生 Codex CLI。可复制材料，在受信任的 Codex 对话中分析后粘贴 JSON。</p>')+
          excerpts(n)+
          '<details><summary>查看提示词和材料全文</summary><textarea id="cr-text" aria-label="分析材料全文" readonly>'+esc(n.text)+'</textarea></details>'+
          '<details id="cr-manual" '+(n.people?'':'hidden')+'><summary>用现有 Codex 对话分析并导入</summary>'+
          '<p>复制上面的材料，发给你选定的 Codex 对话。将完整 JSON 粘贴到下方，勿关闭本机服务或创建另一份预览。</p>'+
          '<textarea id="cr-result" aria-label="粘贴分析结果" placeholder="粘贴当前材料对应的 JSON"></textarea>'+
          btn('import','核对并导入','control')+'</details></div>';
        actions.innerHTML=btn('back','返回选择')+(n.people?btn('copy','复制材料','control')+
          (state.cli?btn('run','确认用量，开始分析','control primary'):''):'');
        hint.textContent=n.people?'只有点击确认后才会调用本机 Codex。':'没有可分析的正文，未调用 Codex。';
        return;
      }
      query.value='';
      query.placeholder=pane==='links'?'搜索双方、任务或依据':'搜索标签、职责或会话';
      kind.innerHTML=options(pane==='links'?{'':'所有往来',...kinds}:
        {'':'所有工位',...Views.kinds,new:'尚未分析',changed:'未分析或有新活动',empty:'缺少正文'});
      phase.hidden=pane!=='links';
      phase.innerHTML=options({'':'全部时间',...phases});
      if(pane==='links'){
        controls.innerHTML=btn('recent','选中近期交办')+btn('check','选中筛选结果')+btn('none','清空');
        actions.innerHTML=btn('draft','生成独立草稿','control primary');
      }else if(pane==='scope'){
        controls.innerHTML=btn('check','选中筛选结果')+btn('changed','只选新增和有变化的')+btn('related','补选关联方')+btn('none','清空');
        actions.innerHTML=(snapshot?btn('reuse','上次预览'):'')+btn('preview','预览分析材料','control primary');
      }else{
        controls.innerHTML=Object.keys(records).length?
          '<label class="cr-setting"><input type="checkbox" id="cr-enable" '+(state.labels?'checked':'')+'> 使用建议简称</label>':'';
        actions.innerHTML=(Object.keys(records).length?btn('clear','清除结果')+btn('export','导出摘要','control'):'')+
          btn('scope','选择会话分析','control primary');
      }
      list();
      if(state.job.state==='failed')warn(state.job.error);
      if(state.job.state==='cancelled')warn('本次分析已停止，原有结果保持不变。');
    }
    async function task(action){
      if(locked)return;
      const token=serial;
      locked=true;
      warn();
      try{await action(token)}
      catch(err){if(modal.open&&token===serial)warn(err.status?err.message:'请求未能完成。请重新打开查看状态，原方案不受影响。')}
      finally{if(token===serial)locked=false}
    }
    function watch(){
      clearTimeout(timer);
      if(!running()||!modal.open)return;
      const token=serial;
      timer=setTimeout(async()=>{
        if(locked){watch();return}
        await task(async()=>{
          const result=await get();
          if(!modal.open||serial!==token)return;
          if(result.job.state==='done'){
            snapshot=null;
            await ctx.api.refresh();
          }
          if(!modal.open||serial!==token)return;
          update(result);
          switchTo(running()?'run':result.job.state==='done'?'people':'scope');
        });
        if(token===serial)watch();
      },2200);
    }
    async function open(next=''){
      if(modal.open||ctx.busy)return;
      modal.showModal();
      $('cr-toolbar').hidden=true;
      controls.replaceChildren();actions.replaceChildren();
      $('cr-stats').textContent='读取本机梳理结果…';
      hint.textContent='';box.replaceChildren();warn();
      await task(async token=>{
        const result=await get();
        if(!modal.open||serial!==token)return;
        if(state?.revision!==result.revision)snapshot=null;
        update(result);
        chosen=new Set(people.filter(changed).map(r=>r.id));
        switchTo(['scope','people','links'].includes(next)?next:Object.keys(records).length?'people':'scope');
        watch();
      });
    }
    function download(){
      const lines=[['工位','类型','梳理简称','标签','职责','最近进展','分析时间','会话链接']];
      for(const r of people){
        const d=records[r.id];
        lines.push([r.label,Views.kinds[r.kind],d?.label,d?.tags.join('、'),d?.duty||(d?'缺少正文':'尚未分析'),
          d?.recent,d?date(d.at,'full'):'',Views.codex(r)]);
      }
      lines.push([],['来源','接收方','往来类别','时效','事项','说明','依据类型','依据时间']);
      for(const r of links)lines.push([name(r.from),name(r.to),kinds[r.kind],phases[r.phase],r.title,r.note,
        originLabel(r),r.proof.ts?date(r.proof.ts,'full'):'']);
      const cell=x=>'"'+String(x??'').replace(/^(\s*[=+\-@])/,"'$1").replace(/"/g,'""')+'"';
      const blob=new Blob(['\ufeff'+lines.map(line=>line.map(cell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
      const a=document.createElement('a');
      a.href=URL.createObjectURL(blob);a.download='会话职责与分工_'+new Date().toISOString().slice(0,10)+'.csv';
      a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
    }

    async function change(act,data,token){
      const result=await post(act,data);
      if(serial!==token||!modal.open)return;
      if(!['running','cancelling'].includes(result.job.state)){
        if(act!=='cancel')snapshot=null;
        await ctx.api.refresh();
      }
      if(serial===token&&modal.open){
        update(result);
        switchTo(running()?'run':act==='cancel'?'scope':'people');
        watch();
      }
    }
    async function click(act,token){
      if(act==='scope'||act==='back'){switchTo('scope');return}
      if(act==='export'){download();return}
      if(act==='reuse'){switchTo('preview');return}
      if(act==='preview'){
        hint.textContent='正在本机读取公开记录，尚未调用模型…';
        const result=await post('preview',{ids:people.filter(r=>chosen.has(r.id)).map(r=>r.id)});
        if(serial!==token||!modal.open)return;
        snapshot=result;state.job={};switchTo('preview');return;
      }
      if(act==='copy'){
        const field=$('cr-text');
        try{
          await navigator.clipboard.writeText(field.value);
          if(serial!==token||!modal.open)return;
          hint.textContent='已复制。回到这里粘贴 Codex 返回的 JSON。';
          $('cr-manual').open=true;$('cr-result').focus();
        }catch{
          field.parentElement.open=true;field.select();hint.textContent='材料已选中，请按 Ctrl+C 复制。';
        }
        return;
      }
      if(act==='run')return change('run',{packet:snapshot.packet,confirmUsage:true,cli:state.cli},token);
      if(act==='import'){
        const text=$('cr-result').value.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,'');
        return change('import',{packet:snapshot.packet,text},token);
      }
      if(act==='cancel')return change('cancel',{},token);
      if(act==='clear'){
        hint.textContent='清除本项目的梳理结果和依据摘录？手改名、分工方案与原会话会保留。';
        actions.innerHTML=btn('keep','保留结果')+btn('forget','确认清除','control');
        return;
      }
      if(act==='forget')return change('clear',{revision:state.revision},token);
      if(act==='keep'){switchTo('people');return}
      if(act==='draft'){
        const selected=[...checked].map(i=>links[i]);
        if(selected.some(r=>!ctx.roster.has(r.to)||(r.from!=='author'&&!ctx.roster.has(r.from)))){
          warn('有会话已移出项目，请重新打开梳理结果。');return;
        }
        if(!await ctx.guard()||!modal.open||token!==serial)return;
        const doc=draft(selected,ctx.roster,ctx.uid,ctx.policy());
        modal.close();
        ctx.previewPlan(doc,doc.routes.length?'graph':doc.networks.notify.links.length?'notify':'asset');
        return;
      }
      if(act==='none'){if(pane==='scope')chosen.clear();else checked.clear()}
      if(act==='changed')chosen=new Set(people.filter(changed).map(r=>r.id));
      if(act==='related')counterparts(chosen,ctx.roster,ctx.reference()).forEach(id=>chosen.add(id));
      if(act==='check'||act==='recent'){
        if(pane==='scope')visible.forEach(r=>chosen.add(r.id));
        else for(const i of visible){
          const r=links[i];
          if(editable(r)&&!conflict(r)&&(act!=='recent'||(r.phase==='recent'&&r.kind==='assign')))checked.add(i);
        }
      }
      list(false);
    }
    button.hidden=false;
    button.onclick=()=>open();
    query.oninput=kind.onchange=phase.onchange=()=>list();
    modal.onclose=()=>{
      serial++;locked=false;clearTimeout(timer);address();
      button.innerHTML='<span aria-hidden="true">✧</span> Codex 梳理';
      box.replaceChildren();
    };
    modal.onclick=e=>{
      const el=e.target.closest('button');
      if(!el||el.disabled||locked||!state)return;
      const {pane:next,cr,fold}=el.dataset;
      if(next)switchTo(next);
      if(cr)task(t=>click(cr,t));
      if(fold){
        if(expanded.has(fold))expanded.delete(fold);else expanded.add(fold);
        list(false);
        box.querySelector('[data-fold="'+fold+'"]')?.focus({preventScroll:true});
      }
    };
    modal.onchange=e=>{
      const el=e.target,{seat,link:key}=el.dataset;
      if(el.id==='cr-enable'){
        el.disabled=true;
        task(t=>change('labels',{revision:state.revision,enabled:el.checked},t)).finally(()=>{
          el.checked=state.labels;el.disabled=false;
        });
      }
      if(seat||key!==undefined){
        const set=seat?chosen:checked,k=seat||Number(key);
        if(el.checked)set.add(k);else set.delete(k);
        selection();
      }
    };
    return {open};
  }
  return {create,draft,counterparts};
})();
