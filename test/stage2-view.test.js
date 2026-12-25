import assert from "node:assert/strict";
import {test} from "node:test";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const read=async(url)=>(await(await fetch(url+"/api/preso/drawing")).json());
const box={type:"add_box",id:"a",label:"A",x:0,y:0,width:180,height:80};
const view={type:"set_view",ids:["a"],scrollX:10,scrollY:-20,zoom:1.5,theme:"dark",background:"#ddeeff",grid:true};
const observe=(ws)=>new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{ws.off("message",listener);reject(new Error("Expected targeted view request."));},2000);
  function listener(raw){const m=JSON.parse(raw.toString());if(m.type==="drawing-view:apply"){clearTimeout(timer);ws.off("message",listener);resolve(m);}}
  ws.on("message",listener);
});
const ack=(ws,m,extra={})=>ws.send(JSON.stringify({type:"drawing-view:rendered",generation:m.generation,sessionId:m.sessionId,revision:m.revision,requestId:m.requestId,rendered:true,...extra}));
test("view request targets only its current browser and never uses scene acknowledgement or mutates document state",async()=>{
  const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});
  const first=await connectManualFixture(url),second=await connectManualFixture(url);
  const post=(p,body,proof=first.proof,origin=url)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
  const batch=(revision,requestId,operations,proof,origin)=>post("/api/preso/drawing",{revision,requestId,operations},proof,origin);
  try{
    assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
    assert.equal((await batch(0,"initial",[box])).status,200);
    const before=await read(url);
    let remote=0,target=0;
    second.ws.on("message",raw=>{if(JSON.parse(raw.toString()).type==="drawing-view:apply")remote++;});
    first.ws.on("message",raw=>{if(JSON.parse(raw.toString()).type==="drawing-view:apply")target++;});
    const message=observe(first.ws),pending=batch(1,"view",[view]);
    const m=await message;assert.equal(m.requestId,"view");assert.equal(m.revision,1);assert.deepEqual(m.operation,view);
    const inFlightDuplicate=batch(1,"view",[view]);
    assert.equal((await batch(1,"busy",[view])).status,409);
    let finished=false;pending.then(()=>{finished=true;});
    ack(second.ws,m);ack(first.ws,m,{requestId:"wrong"});ack(first.ws,m,{revision:0});
    first.ws.send(JSON.stringify({type:"local-control:rendered",generation:m.generation,sessionId:m.sessionId,revision:1}));
    await sleep(50);assert.equal(finished,false);assert.equal(remote,0);
    ack(first.ws,m);
    const response=await pending;assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true,revision:1,viewOnly:true,rendered:true});
    assert.deepEqual(await(await inFlightDuplicate).json(),{ok:true,revision:1,viewOnly:true,rendered:true,duplicate:true});
    assert.deepEqual(await read(url),before);
    const duplicate=await batch(1,"view",[view]);assert.deepEqual(await duplicate.json(),{ok:true,revision:1,viewOnly:true,rendered:true,duplicate:true});assert.equal(target,1);
    assert.equal((await batch(1,"view",[view],second.proof)).status,409);
    assert.equal((await batch(1,"view",[box])).status,409);
    assert.equal((await batch(1,"initial",[view])).status,409);
    for(const ops of [[{...view,ids:["missing"]}],[{...view,zoom:9}],[{...view,appState:{}}],[{type:"set_view"}],[view,{type:"undo"}],[{type:"fit_view",ids:["missing"]}]])
      assert.equal((await batch(1,"invalid",ops)).status,400);
    assert.equal((await batch(0,"stale",[view])).status,409);
    assert.equal((await batch(1,"foreign",[view],first.proof,"https://example.invalid")).status,403);
    assert.deepEqual(await read(url),before);
  }finally{first.ws.terminate();second.ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});
test("view confirmation is bounded and invalidated by superseding scene or disconnected target; retry never resends",async()=>{
  const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});
  const first=await connectManualFixture(url),second=await connectManualFixture(url);
  const post=(p,body,proof=first.proof)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
  const batch=(revision,requestId,operations,proof)=>post("/api/preso/drawing",{revision,requestId,operations},proof);
  try{
    assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
    assert.equal((await batch(0,"draw",[box])).status,200);
    let observed=observe(first.ws),pending=batch(1,"miss",[view]);await observed;
    const unconfirmed=await(await pending).json();assert.equal(unconfirmed.rendered,false);assert.equal(unconfirmed.viewOnly,true);assert.equal(unconfirmed.revision,1);
    assert.equal((await (await batch(1,"miss",[view])).json()).rendered,false);
    observed=observe(first.ws);pending=batch(1,"race",[view]);const m=await observed;
    assert.equal((await batch(1,"move",[{type:"move",id:"a",x:200,y:0}],second.proof)).status,200);
    ack(first.ws,m);assert.equal((await(await pending).json()).rendered,false);assert.equal((await read(url)).revision,2);
    observed=observe(first.ws);pending=batch(2,"disconnect",[view]);await observed;first.ws.terminate();
    assert.equal((await(await pending).json()).rendered,false);
    assert.equal((await batch(2,"disconnect",[view],second.proof)).status,409);
    assert.deepEqual((await read(url)).history,{undo:2,redo:0});
  }finally{first.ws.terminate();second.ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});
