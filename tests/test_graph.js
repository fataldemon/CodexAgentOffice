'use strict';

// Standalone tests for the geometry and dependency logic. No DOM, browser or packages.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const load=(file,global)=>vm.runInNewContext(
  fs.readFileSync(path.join(__dirname,'..','codex_agent_office','static',file+'.js'),'utf8')+'\n'+global,
  {Views:{esc:String}}
);
const G=load('graph','FlowGraph'), A=load('assignments','Assignments');
const X=vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','codex_agent_office','static','exchanges.js'),'utf8')+
  '\nExchanges',{Views:{esc:String},FlowGraph:G});
const doc=(ids,pairs)=>({nodes:ids.split('').map(id=>({id})),
  routes:pairs.map(([from,to],i)=>({id:String(i),from,to,kind:'assign',tasks:[]}))});

test('one coordinator with seven teams and feedback keeps its two-sided layout',()=>{
  const d=doc('abcdefgh',['ab','ac','ad','ae','af','ag','ah','ba']);
  G.arrange(d);
  assert.equal(d.nodes[0].x,0);
  assert.equal(d.nodes.filter(n=>n.x<0).length,3);
  assert.equal(d.nodes.filter(n=>n.x>0).length,4);
  const edges=G.connections(d);
  assert.ok(Math.abs(edges[0].y-edges.at(-1).y)>24);
  assert.equal(new Set(d.nodes.map(n=>n.x+'/'+n.y)).size,8);
});
test('a return path bends around the middle session and is included in fit',()=>{
  const d=doc('abc',['ab','bc','ca']);
  G.arrange(d);
  const e=G.connections(d),last=e.at(-1),middle=d.nodes[1];
  assert.ok(last.y<middle.y-12||last.y>middle.y+G.H+12);
  assert.ok(G.bounds(d,e).height>G.H);
  assert.equal(Math.abs(last.angle),Math.PI);
  assert.ok(!last.path.includes('NaN'));
});
test('a peer replying in the other direction keeps the same hub and card positions',()=>{
  const d=doc('abcdef',['ab','ac','ad','ae','af','ed','fe']);
  d.channel='notify';
  G.arrange(d);
  const positions=JSON.stringify(d.nodes);
  [d.routes[0].from,d.routes[0].to]=[d.routes[0].to,d.routes[0].from];
  G.arrange(d);
  assert.equal(JSON.stringify(d.nodes),positions);
  assert.ok(d.nodes[4].y-d.nodes[3].y>=G.H+60);
});
test('vertical neighbors keep arrowheads between cards and use separate return lanes',()=>{
  const a={x:1,y:0},b={x:1,y:130};
  const f=G.wire(a,b,true),r=G.wire(b,a,true);
  assert.ok(f.v>G.H && f.v<b.y && r.v>G.H && r.v<b.y);
  assert.ok(Math.abs(f.x-r.x)>68);
  assert.equal(f.angle,Math.PI/2);
  assert.equal(r.angle,-Math.PI/2);
});
test('isolated and disconnected groups remain independently selectable',()=>{
  const d=doc('abcdefghijkl',['ab','bc','ca','ef','gh','hg']);
  G.arrange(d);
  for(const a of d.nodes) for (const b of d.nodes) {
    if(a!==b) assert.ok(Math.abs(a.x-b.x)>G.W||Math.abs(a.y-b.y)>G.H);
  }
  assert.ok(G.bounds(d,G.connections(d)).height>0);
});
test('two-way notices share a line, asset directions stay distinct and assignments are untouched',()=>{
  const d=doc('ab',['ab']),prior=JSON.stringify(d);
  const net=()=>({nodes:[{id:'b'},{id:'c'}],links:[{id:'1',from:'b',to:'c'},{id:'2',from:'c',to:'b'}]});
  d.networks={notify:net(),asset:net()};
  X.arrange(d);
  const n=X.diagram(d,'notify'),a=X.diagram(d,'asset');
  assert.equal(n.routes.length,1);
  assert.equal(n.routes[0].records.length,2);
  assert.equal(a.routes.length,2);
  assert.equal(G.connections(n)[0].label,'通报 · 2');
  assert.equal(G.connections(a)[0].label,'取件 · 1');
  assert.equal(JSON.stringify({nodes:d.nodes,routes:d.routes}),prior);
});
test('material providers can prepare together before the only integration team and next handoff',()=>{
  const task=(id,needs=[])=>({t:{id,plan:{needs}}});
  const tasks=[task('world',['impl']),task('ui'),task('story'),task('impl',['ui','story'])];
  assert.equal(A.stages(tasks).map(g=>g.map(i=>i.t.id).join('+')).join('>'),'ui+story>impl>world');
  tasks[1].t.plan.needs=['world'];
  assert.equal(A.stages(tasks),null);
});

const I=vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','codex_agent_office','static','intake.js'),'utf8')+
  '\nIntake',{Views:{esc:String},FlowGraph:G});
const sample=()=>new Map([
  ['A',{id:'A',kind:'root',name:'Lead',zone:'Desk',lastUserRequest:{text:'check rollout',ts:10}}],
  ['B',{id:'B',kind:'root',name:'Search',zone:'Desk',inbox:[
    {sender:'A',text:'newest',ts:32},{sender:'A',text:'older',ts:25},{sender:'X',text:'outside',ts:44}]}],
  ['C',{id:'C',kind:'agent',parent:'B',name:'test',zone:'Desk'}],
  ['D',{id:'D',kind:'attached',parent:'C',name:'trace',zone:'Desk'}],
  ['E',{id:'E',kind:'root',name:'Owner',zone:'Desk'}]
]);
test('observed channels, separate scopes and chronological requests do not create assignments',()=>{
  const model=I.model(sample());
  assert.equal(model.inbox.map(m=>m.text).join(','),'newest,older');
  assert.equal(model.edges.map(e=>e.kind).sort().join(','),'mail,side,spawn');
  assert.equal(I.diagram(model,'roots').nodes.length,3);
  assert.equal(I.diagram(model,'roots').mailCount,2);
  assert.equal(I.diagram(model,'roots').routes.length,1);
  assert.match(I.diagram(model,'roots').name,/仅主会话/);
  const team=I.diagram(model,'B');
  assert.equal(team.mailCount,0);
  assert.equal(team.nodes.length,3);
  assert.equal(team.routes.length,2);
  assert.equal(G.connections(I.diagram(model)).find(l=>l.r.kind==='mail').label,'来信 · 2');
  assert.ok(model.edges.every(e=>!e.tasks.length));
});
test('no guessed lead or side-thread assignments; explicitly chosen parent and lead respect manual ownership',()=>{
  const roster=sample(),plan={...doc('',[]),policy:{owners:{E:'author'}}};
  const fresh=I.proposal(plan,roster,[...roster.keys()]);
  assert.equal(fresh.nodes.length,5);
  assert.equal(fresh.routes.length,0);
  const graph=I.proposal(plan,roster,[...roster.keys()],'A',true);
  assert.equal(graph.routes.map(r=>r.from+r.to).join(','),'AB,BC');
  assert.equal(graph.routes.reduce((n,r)=>n+r.tasks.length,0),0);
  assert.equal(plan.nodes.length,0);
  const prior=doc('ABC',[['A','B'],['A','C']]);
  assert.equal(I.proposal(prior,roster,['B','C'],'A',true).routes.length,0);
});
test('only the selected request is marked as recorded, even after a rename or a move',()=>{
  const plan=doc('AB',[['A','B']]),data=I.model(sample()),first=I.candidates(plan,data);
  assert.equal(first.length,3);
  assert.equal(first[0].text,'newest');
  assert.equal(first[2].from,'author');
  assert.equal(first.filter(m=>m.reason).length,0);
  plan.routes[0].tasks.push({origin:first[0].origin,title:'amended'});
  const second=I.candidates(plan,data);
  assert.equal(second[0].reason,'已登记');
  assert.equal(second[1].reason,'');
  plan.policy={owners:{B:'author'}};
  assert.equal(I.candidates(plan,data)[1].reason,'已有指定派工方');
});
test('live layout packs disconnected teams and cycles without crossing node boxes',()=>{
  for(const size of [0,1,7,10,20,64,150]){
    const nodes=Array.from({length:size},(_,i)=>({id:String(i)})),routes=[];
    for(let i=1;i<size;i++){
      if(i%6) routes.push({from:String(Math.floor((i-1)/3)),to:String(i),tasks:[],kind:'spawn'});
      if(i%7===0) routes.push({from:String(i),to:'0',tasks:[],kind:'mail'});
    }
    const live={channel:'live',nodes,routes};
    G.arrange(live);
    for(const n of nodes){
      assert.ok(Number.isInteger(n.x)&&Number.isInteger(n.y));
      for(const m of nodes) if(m!==n) assert.ok(Math.abs(n.x-m.x)>G.W||Math.abs(n.y-m.y)>G.H);
    }
    const box=G.bounds(live,G.connections(live));
    assert.ok(box.width>0&&box.height>0);
  }
});

const Review=vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','codex_agent_office','static','analysis.js'),'utf8')+
  '\nCodexReview',{Views:{date:()=> 'mock date'},Intake:I});
const desks=new Map(['one','two','three'].map(id=>[id,{name:id}]));
test('supplementary scope suggests direct sources once, without selecting them or crossing projects',()=>{
  const selected=new Set(['three','side']);
  const roster=new Map([
    ['one',{inbox:[{sender:'indirect'}]}],['indirect',{}],['two',{}],['source',{}],
    ['three',{kind:'agent',parent:'one',inbox:[{sender:'two'},{sender:'two'},{sender:'outside'}]}],
    ['side',{kind:'attached',parent:'indirect'}]
  ]);
  const extra=Review.counterparts(selected,roster,[{kind:'assign',from:'source',to:'three'}]);
  assert.deepEqual([...extra],['one','two','source']);
  assert.deepEqual([...selected],['three','side']);
});
let serial=0;
const uid=()=>String(++serial);
const suggestion=(kind,from='one',to='two',title='核对订单')=>({
  from,to,title,note:'只记录来信',kind,phase:'recent',proof:{kind:'mail',ts:1712345000}
});
test('semantic results need explicit inclusion and cannot mark acceptance or appoint a lead',()=>{
  const doc=Review.draft([suggestion('assign'),suggestion('assign'),suggestion('report'),
    suggestion('uncertain'),suggestion('assign','unknown'),suggestion('assign','two'),
    suggestion('subtask','two','three')],desks,uid);
  assert.equal(doc.nodes.length,3);
  assert.equal(doc.routes.length,2);
  assert.equal(doc.routes[0].tasks.length,1);
  assert.equal(doc.routes[0].tasks[0].origin,I.origin('one','two',1712345000));
  assert.ok(doc.routes.every(r=>r.tasks.every(t=>t.state==='recorded'&&!t.accept)));
  assert.equal(doc.policy.lead,'');
});
test('asset and notification imports stay out of the main graph and preserve direction',()=>{
  const p={lead:'one',owners:{two:'author'}};
  const doc=Review.draft([suggestion('asset','three','two'),suggestion('notify','two','one')],desks,uid,p);
  assert.equal(doc.nodes.length,0);
  assert.equal(doc.routes.length,0);
  assert.equal(doc.networks.asset.links[0].from,'three');
  assert.equal(doc.networks.asset.links[0].to,'two');
  assert.equal(doc.networks.notify.links[0].from,'two');
  assert.equal(doc.policy.owners.two,'author');
  assert.equal(doc.policy.lead,'one');
});
test('two different direct requests share a route without merging their tasks',()=>{
  const doc=Review.draft([suggestion('assign','author'),suggestion('assign','author','two','补开收据')],desks,uid);
  assert.equal(doc.routes.length,1);
  assert.equal(doc.routes[0].tasks.length,2);
  assert.equal(doc.nodes[0].name,'项目负责人');
  assert.ok(doc.routes[0].tasks[0].notes.includes('近期安排'));
});
test('a manually included older link carries its review caveat to the draft',()=>{
  const link={...suggestion('assign'),phase:'uncertain',retained:true};
  const task=Review.draft([link],desks,uid).routes[0].tasks[0];
  assert.equal(task.state,'recorded');
  assert.match(task.notes,/时效待核/);
  assert.match(task.notes,/本次未覆盖的旧依据/);
});
