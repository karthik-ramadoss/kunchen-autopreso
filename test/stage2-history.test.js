import assert from "node:assert/strict";
import {test} from "node:test";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
const box={type:"add_box",id:"a",label:"A",x:0,y:0,width:180,height:80};
const get=async(url)=>(await(await fetch(url+"/api/preso/drawing")).json());
test("semantic undo/redo uses new monotonic revisions, exact snapshots and idempotency",async()=>{
  const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});
  const {ws,proof}=await connectManualFixture(url);
  const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
  const batch=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
  try{
    assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
    assert.deepEqual((await get(url)).history,{undo:0,redo:0});
    assert.equal((await batch(0,"empty-undo",[{type:"undo"}])).status,400);
    assert.equal((await batch(0,"draw",[box])).status,200);
    const first=structuredClone(state.elements);
    assert.equal((await batch(1,"move-lock",[{type:"move",id:"a",x:120,y:80},{type:"set_lock",ids:["a"],locked:true}])).status,200);
    const second=structuredClone(state.elements);
    assert.equal((await batch(2,"mixed",[{type:"undo"},{type:"redo"}])).status,400);
    assert.equal((await batch(2,"undo",[{type:"undo"}])).status,200);
    assert.deepEqual(state.elements,first);assert.deepEqual((await get(url)).history,{undo:1,redo:1});assert.equal((await get(url)).revision,3);
    assert.equal((await (await batch(2,"undo",[{type:"undo"}])).json()).duplicate,true);assert.equal((await get(url)).revision,3);
    assert.equal((await batch(2,"stale",[{type:"redo"}])).status,409);
    assert.equal((await batch(3,"wrong-edit",[{type:"move",id:"missing",x:0,y:0}])).status,400);
    assert.deepEqual((await get(url)).history,{undo:1,redo:1});
    assert.equal((await batch(3,"redo",[{type:"redo"}])).status,200);assert.deepEqual(state.elements,second);assert.equal((await get(url)).revision,4);
    assert.equal((await batch(4,"undo-again",[{type:"undo"}])).status,200);
    assert.equal((await batch(5,"branch",[{type:"move",id:"a",x:220,y:20}])).status,200);
    assert.deepEqual((await get(url)).history,{undo:2,redo:0});assert.equal((await batch(6,"redo-branch",[{type:"redo"}])).status,400);
    assert.equal((await get(url)).revision,6);assert.equal(state.elements[0].x,220);
    assert.equal((await post("/api/session/reset",{})).status,200);assert.deepEqual((await get(url)).history,{undo:0,redo:0});assert.equal((await get(url)).revision,0);
  }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});
test("history retention is bounded to 32 accepted edits and preserves atomic empty-history error",async()=>{
  const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});
  const {ws,proof}=await connectManualFixture(url);
  const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
  const batch=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
  try{
    assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
    assert.equal((await batch(0,"add",[box])).status,200);
    for(let i=1;i<=34;i++)assert.equal((await batch(i,"move"+i,[{type:"move",id:"a",x:i,y:0}])).status,200);
    assert.deepEqual((await get(url)).history,{undo:32,redo:0});
    for(let n=0;n<32;n++)assert.equal((await batch(35+n,"undo"+n,[{type:"undo"}])).status,200);
    assert.equal(state.elements[0].x,2);assert.deepEqual((await get(url)).history,{undo:0,redo:32});
    assert.equal((await batch(67,"older",[{type:"undo"}])).status,400);assert.equal((await get(url)).revision,67);
  }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});
