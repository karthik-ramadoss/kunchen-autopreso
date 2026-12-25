import assert from "node:assert/strict";
import {test} from "node:test";
import {applyDotsDrawingBatch} from "../src/dots-drawing.js";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";

const text=(id,x,y)=>({type:"add_text",id,x,y,text:"Measured caption",typography:{fontSize:20,fontFamily:2}});
const initial=[text("a",0,0),text("b",300,200),text("c",600,500)];
const align={type:"align",ids:["a","b","c"],mode:"right"};
// Synthetic dimensions are contract fixtures only. Native actual dimensions
// are independently exercised in the Chrome browser fixture.
const rows=[{id:"a",width:140,height:24},{id:"b",width:100,height:24},{id:"c",width:80,height:24}];
const metrics=new Map(rows.map(({id,...m})=>[id,m]));
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test("precision text layout uses measured dimensions rather than estimates, and preserves atomic bounds",()=>{
  const source=applyDotsDrawingBatch([],initial),before=structuredClone(source);
  assert.throws(()=>applyDotsDrawingBatch(source,[align]),/native measured/);
  const aligned=applyDotsDrawingBatch(source,[align],metrics);
  assert.deepEqual(aligned.map(e=>e.x),[540,580,600]);
  assert.deepEqual(aligned.map(e=>e.y),[0,200,500]);
  assert.ok(aligned.every(e=>!Object.hasOwn(e,"width")&&!Object.hasOwn(e,"height")));
  const distributed=applyDotsDrawingBatch(source,[{type:"distribute",ids:["a","b","c"],axis:"vertical"}],metrics);
  assert.deepEqual(distributed.map(e=>e.y),[0,250,500]);
  assert.throws(()=>applyDotsDrawingBatch(source,[align],new Map([["a",rows[0]]])),/native measured/);
  assert.throws(()=>applyDotsDrawingBatch(source,[{type:"set_text",id:"a",text:"Different"},align],metrics),/single operation/);
  const locked=applyDotsDrawingBatch(source,[{type:"set_lock",ids:["a"],locked:true}]);
  assert.throws(()=>applyDotsDrawingBatch(locked,[align],metrics),/locked/);
  const framed=applyDotsDrawingBatch(source,[{type:"add_frame",id:"f",name:"Frame",x:-10,y:-10,width:400,height:100,ids:["a"]}]);
  assert.throws(()=>applyDotsDrawingBatch(framed,[align],metrics),/contain/);
  assert.deepEqual(source,before);
});

function observe(ws){return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{ws.off("message",listener);reject(new Error("Expected native measurement request"));},2000);
  function listener(raw){const m=JSON.parse(raw.toString());if(m.type==="drawing-text:measure"){clearTimeout(timer);ws.off("message",listener);resolve(m);}}
  ws.on("message",listener);
});}
const receipt=(ws,m,extra={})=>ws.send(JSON.stringify({type:"drawing-text:measured",generation:m.generation,sessionId:m.sessionId,revision:m.revision,requestId:m.requestId,measureId:m.measureId,metrics:rows,...extra}));

test("measured-text request is correlated to the current browser and is never a caller-supplied drawing field",async()=>{
  const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});
  const first=await connectManualFixture(url),second=await connectManualFixture(url);
  const post=(p,body,proof=first.proof)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
  const batch=(revision,requestId,operations,proof,extra={})=>post("/api/preso/drawing",{revision,requestId,operations,...extra},proof);
  const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
  try{
    assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
    assert.equal((await batch(0,"seed",initial)).status,200);
    const before=await get();
    assert.equal((await batch(1,"raw",[align],first.proof,{metrics:rows})).status,400);
    assert.deepEqual(await get(),before);
    const measurement=observe(first.ws),request=batch(1,"layout",[align]);
    const m=await measurement;assert.deepEqual(m.ids,["a","b","c"]);
    assert.ok(!Object.hasOwn(m,"elements"));
    receipt(second.ws,m);receipt(first.ws,m,{revision:0});receipt(first.ws,m,{measureId:"old"});
    await sleep(50);assert.deepEqual(await get(),before);
    assert.equal((await batch(1,"pending",[align])).status,409);
    receipt(first.ws,m);assert.equal((await request).status,200);
    const accepted=await get();assert.equal(accepted.revision,2);assert.deepEqual(accepted.elements.map(e=>e.x),[540,580,600]);
    assert.equal((await batch(1,"layout",[align])).status,200);assert.deepEqual(await get(),accepted);
    for(const invalid of [null,[rows[0],rows[1],rows[1]],rows.map(r=>({...r,width:100000})),rows.map(r=>({...r,rawScene:{}}))]){
      const seen=observe(first.ws),pending=batch(2,"invalid",[align]);receipt(first.ws,await seen,{metrics:invalid});
      assert.equal((await pending).status,409);assert.deepEqual(await get(),accepted);
    }
    const seen=observe(first.ws),pending=batch(2,"superseded",[align]);const late=await seen;
    assert.equal((await batch(2,"move",[{type:"move",id:"a",x:0,y:0}],second.proof)).status,200);
    assert.equal((await pending).status,409);receipt(first.ws,late);await sleep(50);
    const changed=await get();assert.equal(changed.revision,3);assert.equal(changed.elements[0].x,0);
    const again=observe(first.ws),disconnected=batch(3,"disconnect",[align]);await again;first.ws.terminate();
    assert.equal((await disconnected).status,409);assert.deepEqual(await get(),changed);
    const noResponse=observe(second.ws),expired=batch(3,"no-response",[align],second.proof);const old=await noResponse;
    assert.equal((await expired).status,409);assert.deepEqual(await get(),changed);
    const retrySeen=observe(second.ws),retry=batch(3,"no-response",[align],second.proof),fresh=await retrySeen;
    assert.notEqual(fresh.measureId,old.measureId);receipt(second.ws,old);await sleep(30);assert.deepEqual(await get(),changed);
    receipt(second.ws,fresh);assert.equal((await retry).status,200);assert.equal((await get()).revision,4);
  }finally{first.ws.terminate();second.ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});
