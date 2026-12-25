import assert from "node:assert/strict";
import {test} from "node:test";
import {parseNativeDocument} from "../src/drawing-document.js";
import {applyDotsDrawingBatch,drawingBatchSchema} from "../src/dots-drawing.js";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
import {qualifiedTypedText,matchingWrappedContent} from "../src/fixed-text-layout.js";
import {qualifiedWrapFonts} from "../public/native-fixed-text-layout.js";
import {PINNED_NATIVE_FONTS} from "../public/pinned-native-fonts.js";
const original="The first paragraph should wrap across several lines with a narrow text box.";
const wrapped="The first\nparagraph\nshould wrap\nacross\nseveral lines\nwith a\nnarrow text\nbox.";
const element={id:"fixed",type:"text",x:80,y:320,width:120,height:200,fontSize:20,fontFamily:5,textAlign:"left",verticalAlign:"top",autoResize:false,text:wrapped,originalText:original,angle:0,groupIds:[],frameId:null,locked:false};
const doc=e=>({type:"excalidraw",version:2,elements:[e]});
test("bounded already-wrapped native text imports immutable line layout and moves without silently reflowing",()=>{
 const parsed=parseNativeDocument(doc(element));
 const t=parsed.elements[0];assert.equal(t.text,original);assert.equal(t.wrappedText,wrapped);assert.equal(t.fixedWidth,120);assert.ok(!Object.hasOwn(t,"height"));
 assert.deepEqual(parsed.textMetrics.get("fixed"),{width:120,height:200});
 const moved=applyDotsDrawingBatch([t],[{type:"move",id:"fixed",x:200,y:200}])[0];
 assert.equal(moved.fixedWidth,120);assert.equal(moved.wrappedText,wrapped);assert.equal(moved.text,original);
 assert.throws(()=>applyDotsDrawingBatch([t],[{type:"set_text",id:"fixed",text:"Changed"}]),/fixed-width/i);
 assert.throws(()=>applyDotsDrawingBatch([t],[{type:"resize_text",id:"fixed",fontSize:24}]),/fixed-width/i);
 const group=applyDotsDrawingBatch([t,{type:"text",id:"other",x:10,y:10,text:"Other",fontSize:20}],[{type:"group",groupId:"g",ids:["fixed","other"]}]);
 assert.throws(()=>applyDotsDrawingBatch(group,[{type:"scale_group",groupId:"g",factor:1.5}],new Map([["fixed",{width:120,height:200,prospective:{width:180,height:300}}],["other",{width:40,height:24,prospective:{width:60,height:36}}]])),/fixed-width/i);
 for(const bad of [{...element,width:120.5},{...element,height:900},{...element,text:"Different content"},{...element,originalText:undefined},{...element,verticalAlign:"middle"}])assert.throws(()=>parseNativeDocument(doc(bad)));
});

test("typed fixed-width creation requires a request-correlated native wrap observation and reflow preserves original content",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(path,body)=>fetch(url+path,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const batch=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 const seen=(predicate)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>{ws.off("message",listener);reject(new Error("Expected fixed text wrap observation"));},2000);function listener(raw){const m=JSON.parse(String(raw));if(predicate(m)){clearTimeout(timer);ws.off("message",listener);resolve(m);}}ws.on("message",listener);});
 const report=(m,layouts)=>ws.send(JSON.stringify({type:"drawing-text:measured",generation:m.generation,sessionId:m.sessionId,revision:m.revision,requestId:m.requestId,measureId:m.measureId,metrics:[],layouts}));
 const create={type:"add_text",id:"t",x:0,y:0,text:original,fixedWidth:120,typography:{fontSize:20,fontFamily:5}};
 const dims={id:"t",width:120,height:200,wrappedText:wrapped};
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);const before=await get();
  assert.equal((await batch(0,"raw",[{...create,wrappedText:wrapped}])).status,400);
  let observed=seen(m=>m.type==="drawing-text:measure"),pending=batch(0,"missing",[create]),m=await observed;
  assert.equal(m.layouts[0].id,"t");assert.equal(m.layouts[0].fixedWidth,120);assert.equal(m.layouts[0].text,original);
  report(m,[]);assert.equal((await pending).status,409);assert.deepEqual(await get(),before);
  observed=seen(m=>m.type==="drawing-text:measure");pending=batch(0,"create",[create]);m=await observed;
  const update=seen(m=>m.type==="whiteboard:update"&&m.revision===1);report(m,[dims]);assert.equal((await pending).status,200);
  assert.deepEqual((await update).measuredText,[{id:"t",width:120,height:200}]);
  const created=await get();assert.equal(created.elements[0].wrappedText,wrapped);assert.equal(created.elements[0].fixedWidth,120);
  observed=seen(m=>m.type==="drawing-text:measure");pending=batch(1,"reflow",[{type:"set_text",id:"t",text:"Short line"}]);m=await observed;
  assert.equal(m.layouts[0].text,"Short line");report(m,[{id:"t",width:120,height:25,wrappedText:"Short line"}]);assert.equal((await pending).status,200);
  assert.deepEqual([(await get()).elements[0].text,(await get()).elements[0].wrappedText],["Short line","Short line"]);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("typed fixed wrapping is bounded to verified scripts, spacing and standalone emoji clusters",()=>{
 assert.equal(qualifiedTypedText("مرحبا بك في هذا النص العربي للتجربة"),true);
 assert.equal(qualifiedTypedText("வணக்கம் இந்த தமிழ் உரையை சோதிக்கிறோம்"),true);
 assert.equal(qualifiedTypedText("Hello 😀 family 👨‍👩‍👧‍👦 emojis"),true);
 assert.equal(qualifiedTypedText("Two  spaces\nSecond line"),true);
 assert.equal(qualifiedTypedText("你好世界"),true);
 assert.equal(qualifiedTypedText("\u0393\u0430 \u4e2d\u6587\uff0c\u65e5\u672c \ud55c\uae00"),true);
 assert.equal(qualifiedTypedText("e\u0301"),false);
 assert.equal(qualifiedTypedText("emoji😀joined"),false);
 assert.equal(qualifiedTypedText("First\tsecond"),false);
 assert.equal(matchingWrappedContent("Supercalifragilisticexpialidocious plus anotherword","Supercalif\nragilistice\nxpialidocio\nus plus\nanotherw\nord"),true);
 assert.equal(matchingWrappedContent("Two  spaces","Two\nspaces"),true);
 assert.equal(matchingWrappedContent("Hello 😀 family 👨‍👩‍👧‍👦 emojis","Hello 😀\nfamily 👨‍👩‍👧‍👦\nemojis"),true);
 assert.equal(matchingWrappedContent("Original","OriginaX"),false);
});

test("fixed wrapping holds input when the required actual CJK/Greek shard is not ready",()=>{
 const ready=(faces,check=()=>true)=>Object.assign(faces,{status:"loaded",check});
 const native=[{family:"Excalifont",status:"loaded",unicodeRange:"U+20-7E, U+370-3FF"},{family:"Xiaolai",status:"loaded",unicodeRange:"U+4E2D,U+6587,U+FF0C"}];
 assert.equal(qualifiedWrapFonts(ready(native),"Excalifont",20,"\u4e2d\u6587\uff0c \u0393"),true);
 assert.equal(qualifiedWrapFonts(ready(native),"Excalifont",20,"\u6d4b\u8bd5"),false);
 assert.equal(qualifiedWrapFonts(ready([{family:"Xiaolai",status:"loaded",unicodeRange:"U+0-10FFFF"}]),"Excalifont",20,"\u4e2d"),false);
 assert.equal(qualifiedWrapFonts(ready(native,()=>false),"Excalifont",20,"\u4e2d"),false);
 assert.equal(qualifiedWrapFonts(ready([{family:"Xiaolai",status:"unloaded",unicodeRange:"U+4E2D"}]),"Excalifont",20,"\u4e2d"),false);
});

test("fixed primary fonts need loaded exact native ranges, weights and actual cmap",()=>{
 const ready=faces=>Object.assign(faces,{status:"loaded",check:()=>true});
 const face=(family,unicodeRange,weight="400",status="loaded")=>({family,unicodeRange,weight,status});
 const virgil=face("Virgil","U+0-10FFFF");
 assert.equal(qualifiedWrapFonts(ready([virgil]),"Virgil",20,"Caf\u00e9 \u0393\u03b5\u03b9\u03ac \u041f\u0440\u0438\u0432\u0435\u0442"),true);
 assert.equal(qualifiedWrapFonts(ready([virgil]),"Virgil",20,"\u4e2d\u6587"),false);
 assert.equal(qualifiedWrapFonts(ready([virgil]),"Virgil",20,"\u0221"),false);
 assert.equal(qualifiedWrapFonts(ready([face("Virgil","U+0-10FFFF","400","unloaded")]),"Virgil",20,"Caf\u00e9"),false);
 const latin=PINNED_NATIVE_FONTS.find(r=>r.family==="Nunito"&&r.filename.includes("XRXI3I6Li01BKofiOc5wtlZ2di8HDIkhdTQ3j6zbXWjgeg"));
 assert.ok(latin);
 assert.equal(qualifiedWrapFonts(ready([face("Nunito",latin.unicodeRange,"500")]),"Nunito",20,"Caf\u00e9"),true);
 assert.equal(qualifiedWrapFonts(ready([face("Nunito",latin.unicodeRange,"400")]),"Nunito",20,"Caf\u00e9"),false);
 assert.equal(qualifiedWrapFonts(ready([face("Nunito",latin.unicodeRange,"500")]),"Nunito",20,"\u041f\u0440\u0438\u0432\u0435\u0442"),false);
 assert.equal(qualifiedWrapFonts(ready([face("Nunito","U+0-10FFFF","500")]),"Nunito",20,"Caf\u00e9"),false);
 assert.equal(qualifiedWrapFonts(ready([face("Liberation Sans","U+0-10FFFF")]),"Liberation Sans",20,"Caf\u00e9"),true);
 assert.equal(qualifiedWrapFonts(ready([]),"Helvetica",20,"Caf\u00e9",undefined),false);
});

test("Hindi and Telugu typed fixed-width admission preserves NFC and fails closed at unsafe native grapheme boundaries",()=>{
 const hi="नमस्ते विश्व। क्षेत्र में शिक्षा और प्रगति।",te="నమస్కారం ప్రపంచం. విద్య మరియు అభివృద్ధి.";
 assert.equal(qualifiedTypedText(hi),true);
 assert.equal(qualifiedTypedText(te),true);
 assert.equal(qualifiedTypedText("क्षेत्रक्षेत्रक्षेत्र"),true);
 assert.equal(qualifiedTypedText("క్షేత్రక్షేత్రక్షేత్ర"),true);
 assert.equal(qualifiedTypedText("क्षेत्र A-12"),true);
 assert.equal(qualifiedTypedText("క్షేత్రం A-12"),true);
 for(const invalid of ["क्षेत्र e\u0301","తెలుగు ქართული","\u0c3e","A\u0c3e","क\u0c3e","క్షేత్రం\u200d"])assert.equal(qualifiedTypedText(invalid),false,invalid);
 assert.equal(matchingWrappedContent(hi,"नमस्ते विश्व। क्षेत्र\nमें शिक्षा और\nप्रगति।"),true);
 assert.equal(matchingWrappedContent(te,"నమస్కారం\nప్రపంచం. విద్య\nమరియు\nఅభివృద్ధి."),true);
 assert.equal(matchingWrappedContent(te,"నమస్క\nారం ప్రపంచం. విద్య మరియు అభివృద్ధి."),false);
 assert.equal(matchingWrappedContent("क्षेत्रक्षेत्र","क्\nषेत्रक्षेत्र"),false);
 assert.equal(matchingWrappedContent("క్షేత్రక్షేత్ర","క్షేత్ర\nక్షేత్ర"),true);
 const noFace=Object.assign([],{status:"loaded",check:()=>true});
 assert.equal(qualifiedWrapFonts(noFace,"Excalifont",20,hi,undefined),false);
 assert.equal(qualifiedWrapFonts(noFace,"Excalifont",20,te,undefined),false);
 const safe={...element,fontSize:20,fontFamily:5,width:140,height:75,originalText:hi,text:"नमस्ते विश्व। क्षेत्र\nमें शिक्षा और\nप्रगति।"};
 assert.equal(parseNativeDocument(doc(safe),[],{measuredBySource:new Map([[safe.id,{width:140,height:75}]])}).elements[0].text,hi);
 assert.throws(()=>parseNativeDocument(doc({...safe,originalText:te,text:"నమస్క\nారం ప్రపంచం. విద్య మరియు అభివృద్ధి."})),/matching original content|qualified/i);
});

test("ordinary standalone Indic fixed-width editable imports require current native candidate measurements",()=>{
 const hi="नमस्ते विश्व। क्षेत्र में शिक्षा और प्रगति।";
 const safe={...element,fontSize:20,fontFamily:5,width:140,height:75,originalText:hi,text:"नमस्ते विश्व। क्षेत्र\nमें शिक्षा और\nप्रगति।"};
 const selected=parseNativeDocument(doc(safe),[],{collectTextTargets:true});
 assert.equal(selected.candidateText.length,1);
 assert.equal(selected.candidateText[0].source,safe.id);
 assert.equal(selected.candidateText[0].descriptor.text,hi);
 assert.equal(selected.candidateText[0].descriptor.fixedWidth,140);
 assert.equal(Object.hasOwn(selected.candidateText[0].descriptor,"width"),false);
 assert.throws(()=>parseNativeDocument(doc(safe)),/candidate text dimensions/);
 assert.throws(()=>parseNativeDocument(doc(safe),[],{measuredBySource:new Map([[safe.id,{width:140,height:50}]])}),/candidate text dimensions/);
 assert.equal(parseNativeDocument(doc(safe),[],{measuredBySource:new Map([[safe.id,{width:140,height:75}]])}).elements[0].wrappedText,safe.text);
});
