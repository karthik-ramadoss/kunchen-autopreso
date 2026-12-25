import assert from "node:assert/strict";
import {test} from "node:test";
import {parseNativeDocument} from "../src/drawing-document.js";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
const nativeText=(extra={})=>({type:"text",id:"note",x:20.125,y:20.375,width:100,height:30,angle:0,fontSize:22.5,fontFamily:2,text:"Native note",originalText:"Native note",autoResize:true,textAlign:"left",verticalAlign:"top",groupIds:[],frameId:null,locked:false,boundElements:[],...extra});
const doc=(elements)=>({type:"excalidraw",version:2,elements,files:{}});
test("auto-size native text retains exact visible and original content with fractional final pose",()=>{
 const current=parseNativeDocument(doc([nativeText()]));const note=current.elements[0];assert.equal(note.text,"Native note");assert.equal(note.fontSize,22.5);assert.deepEqual([note.x,note.y],[20.125,20.375]);
 const noOriginal=nativeText();delete noOriginal.originalText;assert.equal(parseNativeDocument(doc([noOriginal])).elements[0].text,"Native note");
 for(const extra of [{text:"Native vote"},{text:"Native note ",originalText:"Native note "},{text:" Native note",originalText:" Native note"},{text:"Native\r\nnote",originalText:"Native\r\nnote"},{originalText:null},{text:undefined},{text:"Native note",autoResize:"false"}])assert.throws(()=>parseNativeDocument(doc([nativeText(extra)])),/Native.*text/);
 const fixed=nativeText({text:"Native\nnote",originalText:"Native note",autoResize:false,width:120,height:50,fontSize:20});assert.equal(parseNativeDocument(doc([fixed])).elements[0].wrappedText,"Native\nnote");
});
test("known conflicting visible native source is rejected before staged candidate measurement or scene mutation",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(path,body)=>fetch(url+path,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();let measures=0;ws.on("message",raw=>{if(JSON.parse(String(raw)).type==="drawing-document:measure-text")measures++;});
 try{assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);assert.equal((await post("/api/preso/drawing",{revision:0,requestId:"seed",operations:[{type:"add_box",id:"keep",x:500,y:500,width:150,height:100,label:"Keep"}]})).status,200);const before=await get();
  const bad=nativeText({text:"Native vote",boundElements:[{type:"arrow",id:"edge"}]});const target={type:"rectangle",id:"target",x:300.25,y:20.125,width:100.5,height:100,angle:0,boundElements:[{type:"arrow",id:"edge"}]};const edge={type:"arrow",id:"edge",x:128,y:35,width:160,height:20,angle:0,points:[[0,0],[160,20]],startArrowhead:null,endArrowhead:"arrow",elbowed:false,startBinding:{elementId:"note",focus:0,gap:8},endBinding:{elementId:"target",focus:0,gap:8}};
  const result=await post("/api/preso/document-preview",{revision:1,document:doc([bad,target,edge])});assert.equal(result.status,400);assert.match((await result.json()).error,/Native auto-size text/);assert.equal(measures,0);assert.deepEqual(await get(),before);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("generated native shape label must retain its actual centered geometry regardless of ID or wrap",()=>{
 const a={type:"rectangle",id:"box",x:0,y:0,width:300,height:180,angle:0,groupIds:[],frameId:null,locked:false,boundElements:[{type:"text",id:"__label_box"}]};
 const label={type:"text",id:"__label_box",containerId:"box",x:120,y:75,width:60,height:30,angle:0,groupIds:[],frameId:null,locked:false,text:"Title",originalText:"Title",fontSize:20,fontFamily:2,textAlign:"center",verticalAlign:"middle",autoResize:true};
 assert.equal(parseNativeDocument(doc([a,label])).elements[0].label.id,"__label_box");
 assert.throws(()=>parseNativeDocument(doc([a,{...label,x:420}])),/Native shape label layout/);
 assert.throws(()=>parseNativeDocument(doc([a,{...label,text:"Title ",originalText:"Title "}])),/Native label text/);
 assert.throws(()=>parseNativeDocument(doc([{type:"frame",id:"panel",x:0,y:0,width:400,height:300,name:" Panel "}])),/Native frame name/);
});
