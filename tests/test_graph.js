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
