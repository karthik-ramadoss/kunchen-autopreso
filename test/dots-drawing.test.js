import assert from "node:assert/strict";
import { test } from "node:test";
import { connectManualFixture } from "./manual-input-helpers.js";
import { parseCliArgs } from "../src/cli-options.js";
import { startServer } from "../src/server.js";

test("explicit drawing mode CLI excludes text mode", () => {
  assert.equal(parseCliArgs(["--dots-drawing"], {}).dotsDrawing, true);
  assert.throws(() => parseCliArgs(["--dots-drawing", "--text-input"], {}), /mutually exclusive/);
});

const add = (id, label, x, y) => ({type:"add_box",id,label,x,y,width:180,height:80});
const operations = [
  add("box-a", "First box", 0, 0),
  add("box-b", "Second box", 320, 0),
  {type:"connect",id:"edge-ab",from:"box-a",to:"box-b"},
];

test("native Dots mode only accepts validated same-origin revisioned drawing batches", async () => {
  let agent = 0, stt = 0;
  const {httpServer,url,state} = await startServer({
    host:"127.0.0.1",port:0,dotsDrawing:true,
    generateTextFn: async () => {agent++; throw new Error("unexpected agent");},
    createTranscription: () => {stt++; throw new Error("unexpected STT");},
  });
  const {ws, proof}=await connectManualFixture(url);
  const post=(path,data,origin=url)=>fetch(url+path,{method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify({...proof,sessionId:state.session.id,...data})});
  try {
    assert.equal((await (await fetch(url+"/api/config")).json()).inputMode,"drawing");
    assert.equal((await post("/api/preso/drawing",{sessionId:0,revision:0,requestId:"a",operations})).status,409);
    assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
    const batch={sessionId:state.session.id,revision:0,requestId:"a",operations};
    assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,409);
    assert.equal((await post("/api/preso/drawing",batch,"https://example.invalid")).status,403);
    assert.equal((await post("/api/preso/drawing",{...batch,operations:[...operations,{type:"raw",elements:[]}]})).status,400);
    assert.equal(state.elements.length,0);
    let response=await post("/api/preso/drawing",batch);
    assert.equal(response.status,200);
    assert.equal((await response.json()).revision,1);
    assert.equal(state.elements.length,3);
    assert.deepEqual(state.elements.find(e=>e.id==="edge-ab").start,{id:"box-a"});
    assert.deepEqual(state.elements.find(e=>e.id==="edge-ab").end,{id:"box-b"});
    assert.equal((await post("/api/preso/drawing",batch)).status,200);
    assert.equal(state.elements.length,3);
    assert.equal((await post("/api/preso/drawing",{...batch,requestId:"b"})).status,409);
    const move={sessionId:state.session.id,revision:1,requestId:"b",operations:[{type:"move",id:"box-b",x:400,y:160}]};
    const oldPoints=structuredClone(state.elements.find(e=>e.id==="edge-ab").points);
    response=await post("/api/preso/drawing",move);
    assert.equal(response.status,200);
    assert.equal((await response.json()).revision,2);
    assert.equal(state.elements.find(e=>e.id==="box-b").y,160);
    assert.notDeepEqual(state.elements.find(e=>e.id==="edge-ab").points,oldPoints);
    assert.deepEqual(state.elements.find(e=>e.id==="edge-ab").end,{id:"box-b"});
    assert.equal((await post("/api/preso/drawing",{...move,revision:2,requestId:"invalid",operations:[{type:"move",id:"edge-ab",x:0,y:0}]})).status,400);
    ws.send(JSON.stringify({type:"whiteboard:user-elements",elements:[]}));
    ws.send(JSON.stringify({type:"audio:start",sessionId:"audio"}));
    ws.send(JSON.stringify({type:"audio",sessionId:"audio",audio:"AAAA"}));
    await new Promise(r=>setTimeout(r,50));
    assert.equal(state.elements.length,3);
    assert.equal(agent,0);
    assert.equal(stt,0);
    assert.equal((await post("/api/session/reset",{})).status,200);
    assert.equal((await post("/api/preso/drawing",move)).status,409);
  } finally {
    ws?.terminate();
    await new Promise(resolve=>httpServer.close(()=>resolve(undefined)));
  }
});

test("two concurrent text starts admit exactly one across settings await", {timeout:5000}, async () => {
  let release=()=>{};
  const loadBarrier=new Promise(resolve=>{release=()=>resolve(undefined);});
  let loads=0;
  const {httpServer,url,state}=await startServer({
    host:"127.0.0.1",port:0,textInput:true,
    agentProvider:{provider:"openai",model:"fixture",apiKey:"fixture",reasoningEffort:"low"},
    settingsStore:{load:async()=>{loads++;if(loads<=2)await loadBarrier;return {};},getSanitized:async()=>({})},
    generateTextFn:async()=>({text:"DONE",finishReason:"stop"}),
    warmupMaxAttempts:1,warmupDelays:[],
  });
  const {ws,proof}=await connectManualFixture(url);
  const post=(title)=>fetch(url+"/api/preso/start",{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,stagingElements:[{id:title,type:"text",text:title}]})});
  try {
    const first=post("first");
    for(let i=0;i<100&&loads<1;i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(loads,1);
    const second=await post("second");
    assert.equal(second.status,409);
    const reset=await fetch(url+"/api/session/reset",{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify(proof)});
    assert.equal(reset.status,409);
    release();
    const results=[await first,second];
    assert.deepEqual(results.map(x=>x.status).sort(),[200,409]);
    assert.equal(state.session.id,1);
    await state.warmupPromise;
  }finally{
    ws.terminate();
    release();
    await new Promise(resolve=>httpServer.close(()=>resolve(undefined)));
  }
});

test("text warmup fences reset and back-to-staging until the same session finishes", {timeout:5000}, async () => {
  let release=()=>{};
  const hold=new Promise(r=>{release=()=>r(undefined);});
  const {httpServer,url,state}=await startServer({
    host:"127.0.0.1",port:0,textInput:true,
    agentProvider:{provider:"openai",model:"fixture",apiKey:"fixture",reasoningEffort:"low"},
    generateTextFn:async()=>{await hold;return {text:"UNDERSTOOD",finishReason:"stop"};},
    warmupMaxAttempts:1,warmupDelays:[],
  });
  const {ws,proof}=await connectManualFixture(url);
  const post=(path,body={})=>fetch(url+path,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
  try {
    assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
    const original=state.session;
    assert.equal(state.warmupBusy,true);
    assert.equal((await post("/api/session/reset")).status,409);
    assert.equal((await post("/api/preso/back-to-staging")).status,409);
    assert.equal(state.session,original);
    release();
    await state.warmupPromise;
    assert.equal((await post("/api/session/reset")).status,200);
    assert.notEqual(state.session,original);
    assert.deepEqual(state.agentHistory,[]);
  } finally {
    release();
    ws.terminate();
    await new Promise(resolve=>httpServer.close(()=>resolve(undefined)));
  }
});

test("disconnect invalidates manual write authority for both modes and generation prevents restart replay", {timeout:6000}, async () => {
  for (const mode of ["textInput","dotsDrawing"]) {
    const opts = {host:"127.0.0.1",port:0,[mode]:true,
      agentProvider:{provider:"openai",model:"fixture",apiKey:"fixture",reasoningEffort:"low"},
      generateTextFn:async()=>({text:"DONE",finishReason:"stop"}),warmupMaxAttempts:1,warmupDelays:[]};
    const first=await startServer(opts);
    const a=await connectManualFixture(first.url);
    const endpoint=mode==="textInput"?"/api/preso/text":"/api/preso/drawing";
    const json=(server,path,body)=>fetch(server.url+path,{method:"POST",headers:{"content-type":"application/json",origin:server.url},body:JSON.stringify(body)});
    let old;
    try {
      assert.equal((await json(first,"/api/preso/start",{...a.proof,stagingElements:[]})).status,200);
      await first.state.warmupPromise;
      old={...a.proof,sessionId:first.state.session.id,requestId:"same",...(mode==="textInput"?{text:"Synthetic speaker turn"}:{revision:0,operations:[add("x","Box",0,0)]})};
      const closed = new Promise(resolve=>a.ws.once("close",resolve));
      a.ws.close();
      await closed;
      assert.equal((await json(first,endpoint,old)).status,409);
      const b=await connectManualFixture(first.url);
      assert.equal((await json(first,endpoint,old)).status,409);
      b.ws.terminate();
    } finally {
      a.ws.terminate();
      await new Promise(resolve=>first.httpServer.close(()=>resolve(undefined)));
    }
    const second=await startServer(opts);
    const c=await connectManualFixture(second.url);
    try {
      assert.equal((await json(second,"/api/preso/start",{...c.proof,stagingElements:[]})).status,200);
      await second.state.warmupPromise;
      assert.notEqual(c.proof.generation,old.generation);
      assert.equal(second.state.session.id,old.sessionId);
      assert.equal((await json(second,endpoint,{...old,connectionId:c.proof.connectionId})).status,409);
    } finally {
      c.ws.terminate();
      await new Promise(resolve=>second.httpServer.close(()=>resolve(undefined)));
    }
  }
});
