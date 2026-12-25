import assert from "node:assert/strict";
import {test} from "node:test";
import { spawn } from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {connectManualFixture} from "./manual-input-helpers.js";
import {startServer} from "../src/server.js";
import {parseCliArgs} from "../src/cli-options.js";
import {callLocalMailbox} from "../src/local-control.js";

const cli=fileURLToPath(new URL("../src/local-drawing-command.js",import.meta.url));
async function command(directory,payload) {
  return new Promise((resolve,reject)=>{
    const proc=spawn(process.execPath,[cli,directory],{stdio:["pipe","pipe","pipe"],windowsHide:true});
    let output="",error="";
    proc.stdout.on("data",c=>output+=c);
    proc.stderr.on("data",c=>error+=c);
    proc.once("error",reject);
    proc.once("exit",code=>{
      try { resolve({code,body:JSON.parse(output)}); }
      catch {reject(new Error(error||"Malformed local CLI result"));}
    });
    proc.stdin.end(JSON.stringify(payload));
  });
}
test("local command opt-in is distinct and excludes text mode",()=>{
  assert.equal(parseCliArgs(["--dots-local-control"],{}).dotsLocalControl,true);
  assert.equal(parseCliArgs(["--dots-local-control"],{}).dotsDrawing,true);
  assert.equal(parseCliArgs(["--dots-drawing"],{}).dotsLocalControl,undefined);
  assert.throws(()=>parseCliArgs(["--dots-local-control","--text-input"],{}),/mutually exclusive/);
});
test("owner-only local CLI draws through current live browser enrollment and respects revoke and revision",{skip:!["win32","linux"].includes(process.platform),timeout:20000},async()=>{
  let model=0,stt=0;
  const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true,dotsLocalControl:true,generateTextFn:async()=>{model++;throw new Error("unexpected model");},createTranscription:()=>{stt++;throw new Error("unexpected STT");}});
  const {ws,proof}=await connectManualFixture(url);
  const post=(route,data,otherProof=proof,origin=url)=>fetch(url+route,{method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify({...otherProof,sessionId:state.session.id,...data})});
  let acknowledge=true;
  // Contract-only synthetic browser reports an observed scene message.
  // The separate real browser fixture checks actual native render objects.
  ws.on("message",raw=>{
    const message=JSON.parse(raw.toString());
    if(acknowledge && message.type==="whiteboard:update") ws.send(JSON.stringify({type:"local-control:rendered",generation:message.generation,sessionId:message.sessionId,revision:message.revision}));
    if(acknowledge && message.type==="drawing-view:apply") ws.send(JSON.stringify({type:"drawing-view:rendered",generation:message.generation,sessionId:message.sessionId,revision:message.revision,requestId:message.requestId,rendered:true}));
  });
  let directory, other;
  try {
    assert.equal((await post("/api/preso/local-control",{revision:0,enabled:true})).status,409);
    assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
    assert.equal((await post("/api/preso/local-control",{revision:0,enabled:true},proof,"https://example.invalid")).status,403);
    const response=await post("/api/preso/local-control",{revision:0,enabled:true});
    assert.equal(response.status,200);
    const enrollment=await response.json(); directory=enrollment.directory;
    const operations=[{type:"add_box",id:"first",label:"First",x:0,y:0,width:180,height:80},{type:"add_box",id:"second",label:"Second",x:320,y:0,width:180,height:80},{type:"connect",id:"link",from:"first",to:"second"}];
    const payload={enrollmentId:enrollment.enrollmentId,revision:0,requestId:"make",operations};
    assert.equal((await callLocalMailbox(directory,{...payload,enrollmentId:"wrong"})).ok,false);
    assert.equal((await callLocalMailbox(directory,{...payload,connectionId:"untrusted"})).ok,false);
    const start=performance.now();
    const reply=await command(directory,payload);
    assert.equal(reply.code,0);
    assert.deepEqual(reply.body,{ok:true,revision:1,rendered:true});
    console.log("CLI first notification ms="+(performance.now()-start).toFixed(1));
    assert.equal(state.elements.length,3);
    const duplicate=await command(directory,payload);
    assert.deepEqual(duplicate.body,{ok:true,revision:1,rendered:true,duplicate:true});
    assert.equal((await callLocalMailbox(directory,{...payload,requestId:"stale"})).ok,false);
    assert.equal((await callLocalMailbox(directory,{...payload,revision:1,requestId:"raw",operations:[{type:"raw",elements:[]}]})).ok,false);
    other=await connectManualFixture(url);
    assert.equal((await post("/api/preso/local-control",{revision:1,enabled:true},other.proof)).status,409);
    const move={enrollmentId:enrollment.enrollmentId,revision:1,requestId:"move",operations:[{type:"move",id:"second",x:400,y:160}]};
    assert.deepEqual((await command(directory,move)).body,{ok:true,revision:2,rendered:true});
    assert.equal(state.elements.find(e=>e.id==="second").x,400);
    assert.deepEqual(state.elements.find(e=>e.id==="link").end,{id:"second"});
    const nativeView={enrollmentId:enrollment.enrollmentId,revision:2,requestId:"view",operations:[{type:"set_view",zoom:1.5}]};
    const beforeView=structuredClone(state.elements);
    assert.deepEqual((await command(directory,nativeView)).body,{ok:true,revision:2,viewOnly:true,rendered:true});
    assert.deepEqual((await command(directory,nativeView)).body,{ok:true,revision:2,viewOnly:true,rendered:true,duplicate:true});
    assert.deepEqual(state.elements,beforeView);
    acknowledge=false;
    const unconfirmed=await command(directory,{...move,revision:2,requestId:"unconfirmed",operations:[{type:"move",id:"second",x:420,y:160}]});
    assert.equal(unconfirmed.body.ok,true);
    assert.equal(unconfirmed.body.rendered,false);
    assert.equal(unconfirmed.body.revision,3);
    assert.equal(state.elements.find(e=>e.id==="second").x,420);
    // Revocation cannot be blocked merely because the browser observed an older revision.
    const waitView=new Promise(resolve=>{const onView=raw=>{const m=JSON.parse(raw.toString());if(m.type==="drawing-view:apply"){ws.off("message",onView);resolve(m);}};ws.on("message",onView);});
    const pendingView=callLocalMailbox(directory,{...nativeView,revision:3,requestId:"revoking-view"});
    const message=await waitView;assert.equal(message.enrollmentId,enrollment.enrollmentId);
    assert.equal((await post("/api/preso/local-control",{revision:1,enabled:false})).status,200);
    assert.equal((await pendingView).rendered,false);
    assert.equal((await callLocalMailbox(directory,{...move,revision:2,requestId:"revoked"})).ok,false);
    const renewed=await (await post("/api/preso/local-control",{revision:3,enabled:true})).json();
    assert.notEqual(renewed.enrollmentId,enrollment.enrollmentId);
    assert.equal((await callLocalMailbox(directory,{...nativeView,enrollmentId:renewed.enrollmentId})).ok,false);
    ws.terminate();
    await new Promise(r=>setTimeout(r,80));
    assert.equal((await callLocalMailbox(directory,{...move,enrollmentId:renewed.enrollmentId,revision:2,requestId:"closed"})).ok,false);
    assert.equal(state.elements.length,3);
    assert.equal(model,0); assert.equal(stt,0);
  } finally {
    ws?.terminate(); other?.ws?.terminate();
    await new Promise(resolve=>httpServer.close(resolve));
    if(directory) assert.equal(existsSync(directory),false,"empty task-owned mailbox removed");
  }
});
