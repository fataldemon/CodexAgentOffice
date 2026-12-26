'use strict';

// A conversation between peers is separate from ownership of a task.
// Group multiple exchanges on the same link, preserving each item's original direction.
const Exchanges=(()=>{
  const $=id=>document.getElementById(id);
  const {esc,notice}=Views;
  const {channels,inks}=FlowGraph;
  function network(doc,kind) {return doc.networks?.[kind]||{nodes:[],links:[]}}
  function diagram(doc,channel) {
    const {nodes,links}=network(doc,channel),pairs=new Map();
    for(const e of links) {
      const key=channel==='notify'?[e.from,e.to].sort().join('/'):e.from+'/'+e.to;
      if(!pairs.has(key)) pairs.set(key,{id:e.id,from:e.from,to:e.to,kind:channel,records:[]});
      pairs.get(key).records.push(e);
    }
    return {id:doc.id,name:doc.name+' · '+(channel==='notify'?'双向通报':'资产取件'),nodes,channel,routes:[...pairs.values()]};
  }
  function arrange(doc){
    for(const key of Object.keys(channels)) FlowGraph.arrange(diagram(doc,key));
  }
  function create(ctx) {
    const {name,btn,personText,viewActions,commit,choose,pick,back}=ctx;
    const guide=()=>ctx.catalog.exchange||{};
    const topic=()=>ctx.kind==='asset'?'资产取件':'双向通报';
    const isAsset=()=>ctx.kind==='asset';
    const arrow=()=>isAsset()?' → ':' ↔ ';
    const data=()=>network(ctx.doc,ctx.kind);
    const allAssets=()=>guide().assets||[];
    const albumEntry=code=>allAssets().find(row=>row.code===code);
    const ownerInfo=row=>[row.code,row.title,row.section,row.stage,'维护 · '+row.owner].filter(Boolean).join('　');
    const account=id=>ctx.people.has(id)||data().nodes.some(n=>n.id===id);
    const title=e=>name(e.from)+arrow()+name(e.to);
    const exampleNote='示例只说明可以直接联系谁，不表示已沟通、已领用或已开工。';
    function summary(channel=ctx.kind) {
      return channel==='asset'?'使用组 → 维护组　先查现成件，保留版本和用途。取件不新增任务。':
        '组间双向通报　可直接交换原文、场地限制、动作时机和复测结果。通报不改变派工。';
    }
    function toolbar(current){
      const enabled=!!current;
      $('wf-policy').parentElement.hidden=enabled;
      $('wf-peers').hidden=!enabled;
      $('wf-peer-rules').hidden=!enabled||!guide().rules;
      $('wf-album').hidden=!enabled||!isAsset()||!guide().album;
      if(!enabled) return;
      $('wf-source').hidden=true;
      $('wf-count').textContent=current.nodes.length+' 个节点 · '+data().links.length+' 条'+channels[ctx.kind]+'记录';
      $('wf-new-peer').textContent=isAsset()?'＋ 查找取件':'＋ 双向通报';
      if(!current.nodes.length) $('wf-empty').innerHTML='<h3>'+topic()+'</h3><p>'+summary()+'</p>'+
        btn('peer-new',isAsset()?'添加取件记录':'添加双向通报','','control primary');
    }
    const item=id=>data().links.find(e=>e.id===id);
    const row=e=>'<button class="wf-minirow" data-w="peer-open" data-ref="'+e.id+'"><span><b class="clip">'+esc(e.title)+
      '</b><small class="clip">'+esc(title(e))+'</small></span><small class="wf-pill">'+
      esc(e.example?'示例':e.code?Views.shorten(e.code,10):channels[ctx.kind])+'</small><i>›</i></button>';
    function overview(records){
      return '<div class="wf-notice"><b>'+summary()+'</b><br>'+
        (records.some(r=>r.example)?exampleNote:'不会更换上级、启动会话或改变任务进度。')+'</div>'+
        '<div class="wf-section"><b>'+topic()+' · '+records.length+'</b>'+btn('peer-new','＋ 新增')+'</div>'+
        (records.map(row).join('')||notice('可选择任意两个不同的会话，包含子 Agent、侧边会话和预留工位。'));
    }
    function info(e) {
      const ref=guide().sources?.[e.code],asset=isAsset()?albumEntry(e.code):null;
      return '<article class="wf-task-info wf-communication">'+
        (e.example?'<small class="wf-accent">项目示例 · 未发送</small>':'<small>本机记录</small>')+
        '<h3>'+esc(e.title)+'</h3><small>'+esc([e.code,e.version].filter(Boolean).join(' · '))+'</small>'+
        (asset?'<p class="wf-index-note">'+esc(ownerInfo(asset))+'</p>':'')+
        (e.ask?'<p><small>'+(isAsset()?'用途与所需文件':'通报内容')+'</small>'+esc(e.ask)+'</p>':'')+
        (e.reply?'<p><small>'+(isAsset()?'版本与依赖':'对方反馈或需核对的内容')+'</small>'+esc(e.reply)+'</p>':'')+
        (ref?btn('peer-source','依据 · '+ref.caption,e.id):'')+
        '<div class="wf-btns">'+btn('peer-edit','编辑',e.id)+btn('peer-add-pair','同组再记一条',e.id)+
        btn('peer-delete','移除',e.id,'link wf-warn wf-end')+'</div></article>';
    }
    function inspector(id,projection){
      const records=data().links;
      if(!id||id==='directory') return (id?back('往来清单'):'<div class="wf-tabtitle"><h3>'+topic()+'</h3></div>')+overview(records);
      const person=projection.nodes.find(n=>n.id===id);
      if(person) {
        return back(name(id))+'<div class="wf-node-info"><div class="wf-person">'+personText(id)+'</div>'+viewActions(id)+'</div>'+
          btn('peer-new','从这里添加'+channels[ctx.kind],id,'control')+
          '<div class="wf-section">直接往来</div>'+records.filter(e=>e.from===id||e.to===id).map(row).join('');
      }
      const e=item(id);
      if(!e) return overview(records);
      const group=projection.routes.find(r=>r.records.includes(e)).records;
      const party=(key,label)=>'<div class="wf-party"><small>'+label+'</small>'+ctx.personButton(key)+viewActions(key)+'</div>';
      return back(title(e))+party(e.from,isAsset()?'使用方':'通报方')+party(e.to,isAsset()?'资产维护方':'互通方')+
        [e,...group.filter(o=>o!==e)].map(info).join('');
    }
    function ensure(){
      ctx.doc.networks??={};
      return ctx.doc.networks[ctx.kind]??={nodes:[],links:[]};
    }
    function syncNodes(net){
      const ids=new Set(net.links.flatMap(e=>[e.from,e.to]));
      net.nodes=net.nodes.filter(n=>ids.has(n.id));
      const auto=!net.nodes.length;
      for(const id of ids) if(!net.nodes.some(n=>n.id===id)){
        net.nodes.push({id,name:name(id),...FlowGraph.free(net.nodes)});
      }
      if(auto) FlowGraph.arrange(diagram(ctx.doc,ctx.kind));
    }
    let draft;
    function pair(){
      for(const side of ['from','to']) {
        const id=draft[side],label=side==='from'?$('wf-side-a'):$('wf-side-b');
        $('wf-peer-'+side).innerHTML='<b class="clip">'+esc(id?name(id):'选择'+label.textContent)+'</b><small class="clip">'+
          esc(id?ctx.details(id):'点此选择会话')+'</small>';
      }
      $('wf-peer-error').hidden=true;
      match();
    }
    function match(){
      const asset=isAsset()?albumEntry($('wf-code').value.trim()):null;
      $('wf-index-match').hidden=!asset;
      if(!asset) return;
      $('wf-index-match').textContent=ownerInfo(asset)+
        (!asset.group?'。维护会话待手选。':asset.group!==draft.to?'。目录关联的会话是「'+name(asset.group)+'」。':'。');
    }
    function matches(){
      const q=$('wf-lookup').value.toLowerCase().trim().split(/\s+/).filter(Boolean);
      const records=allAssets().filter(a=>q.every(w=>ownerInfo(a).toLowerCase().includes(w)));
      $('wf-matches').innerHTML='<small>'+records.length+' 件'+(records.length>32?'，显示前 32 件，请缩小搜索范围':'')+' · 选中会带入编号和维护组</small>'+
        records.slice(0,32).map(a=>'<button type="button" data-wf-asset-code="'+esc(a.code)+'"><b>'+esc(a.code+' · '+a.title)+
          '</b><small>'+esc(a.stage+' · '+a.owner+(a.group?'':' · 手选会话'))+'</small></button>').join('');
      $('wf-matches').scrollTop=0;
    }
    $('wf-matches').onclick=e=>{
      const a=albumEntry(e.target.closest('[data-wf-asset-code]')?.dataset.wfAssetCode);
      if(!a)return;
      const same=$('wf-code').value===a.code;
      $('wf-code').value=a.code;
      $('wf-peer-subject').value=a.title;
      if(!same) $('wf-peer-version').value='';
      draft.to=a.group||'';
      $('wf-lookup').value=a.code;
      matches();pair();
      $('wf-peer-version').focus();
    };
    function edit(from='',to='',id=''){
      const e=item(id);
      draft={from:e?.from||from,to:e?.to||to,id};
      $('wf-peer-title').textContent=(e?'编辑':'新增')+topic();
      $('wf-side-a').textContent=isAsset()?'使用方':'通报方';
      $('wf-side-b').textContent=isAsset()?'资产维护方':'互通方';
      $('wf-code-label').textContent=isAsset()?'资产编号':'任务或主题编号';
      $('wf-ask-label').textContent=isAsset()?'取用目的、缺件或所需文件':'通报内容、原文位置或变化';
      $('wf-reply-label').textContent=isAsset()?'实际取用、来源与依赖':'对方反馈、尺寸、时码或矛盾';
      $('wf-index').hidden=!isAsset()||!allAssets().length;
      $('wf-lookup').value=e?.code||'';
      if(!$('wf-index').hidden) matches();
      $('wf-peer-subject').value=e?.title||'';
      $('wf-code').value=e?.code||'';
      $('wf-peer-version').value=e?.version||'';
      $('wf-peer-ask').value=e?.ask||'';
      $('wf-peer-reply').value=e?.reply||'';
      pair();
      $('wf-peer-form').showModal();
      $('wf-peer-form').querySelector('.wf-fields').scrollTop=0;
    }
    function select(side){
      choose('peer',{side,exclude:side==='from'?draft.to:draft.from,
        callback:id=>{draft[side]=id;pair()}});
    }
    $('wf-peer-from').onclick=()=>select('from');
    $('wf-peer-to').onclick=()=>select('to');
    $('wf-peer-swap').onclick=()=>{[draft.from,draft.to]=[draft.to,draft.from];pair()};
    $('wf-code').oninput=match;
    $('wf-lookup').oninput=matches;
    $('wf-lookup').onkeydown=e=>{if(e.key==='Enter')e.preventDefault()};
    $('wf-peer-editor').onsubmit=e=>{
      e.preventDefault();
      const {from,to,id}=draft,title=$('wf-peer-subject').value.trim();
      if(!account(from)||!account(to)||from===to||!title){
        $('wf-peer-error').textContent=!title?'请填写主题。':'请选择两个不同的会话。';
        $('wf-peer-error').hidden=false;
        $('wf-peer-error').scrollIntoView({block:'nearest'});
        return;
      }
      const next={id:id||ctx.uid(),from,to,title,code:$('wf-code').value.trim(),version:$('wf-peer-version').value.trim(),
        ask:$('wf-peer-ask').value.trim(),reply:$('wf-peer-reply').value.trim(),example:false};
      $('wf-peer-form').close();
      commit(()=>{
        const net=ensure();
        if(id) Object.assign(item(id),next);else net.links.unshift(next);
        syncNodes(net);
        ctx.select(next.id);
      },true);
    };
    $('wf-new-peer').onclick=()=>edit(ctx.node(ctx.active)?ctx.active:'');
    $('wf-peer-list').onclick=()=>pick('directory');
    $('wf-album').onclick=async()=>{
      try{await ctx.api.request('/api/reveal/'+guide().album.key,true)}
      catch{ctx.error('图册暂不可定位，请核对项目目录。')}
    };
    $('wf-peer-rules').onclick=()=>ctx.api.preview(guide().rules.key,[guide().rules]);
    async function click(action,id){
      const e=item(id);
      switch(action){
        case 'peer-new':edit(id);break;
        case 'peer-open':pick(id);break;
        case 'peer-edit':edit('','',id);break;
        case 'peer-add-pair':edit(e.from,e.to);break;
        case 'peer-source':{
          const ref=guide().sources?.[e.code];
          if(ref) ctx.api.preview(ref.key,[ref]);
          break;
        }
        case 'peer-delete':
          if(await ctx.drop('移除这条记录？','只移除「'+e.title+'」的本机往来记录。任务、上级关系和资产保持不变。')){
            commit(()=>{
              const net=ensure();
              net.links=net.links.filter(t=>t!==e);
              syncNodes(net);ctx.select('');
            },true);
          }
          break;
      }
    }
    return {toolbar,summary,edit,click,inspector};
  }
  return {diagram,network,arrange,create};
})();
