import assert from "node:assert/strict";
import {test} from "node:test";
import {parseCliArgs} from "../src/cli-options.js";
import {checkDocumentProfile,documentNeedsProfile,hasTamilElements,PORTABLE_INDIC_PROFILE as v1,PORTABLE_INDIC_TAMIL_PROFILE as v2} from "../public/noto-indic-profile.js";
import {startServer} from "../src/server.js";

const doc=(text,profile,extra={})=>({elements:[{type:"text",text,...extra}],...(profile?{autoPresoTextProfile:profile}:{})});
test("v2 is a separate explicit opt-in and advertises its exact profile in the local app",async()=>{
 assert.equal(parseCliArgs(["--dots-portable-indic"],{}).portableIndic,true);
 assert.equal(parseCliArgs(["--dots-portable-indic-v2","--dots-local-control"],{}).portableIndic,"v2");
 assert.throws(()=>parseCliArgs(["--dots-portable-indic-v2","--dots-portable-indic"],{}),/exactly one/);
 assert.throws(()=>parseCliArgs(["--dots-portable-indic","--dots-portable-indic-v2"],{}),/exactly one/);
 assert.throws(()=>parseCliArgs(["--dots-portable-indic-v2","--text-input"],{}),/mutually exclusive/);
 for(const [option,tag] of [[true,v1],["v2",v2]]){
  const {httpServer,url}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true,portableIndic:option});
  try{const html=await(await fetch(url)).text();assert.ok(html.includes(`name="autopreso-text-profile" content="${tag}"`));}
  finally{await new Promise(r=>httpServer.close(r));}
 }
});
test("profile migration is blocked only where an affected script would change its native face",()=>{
 for(const family of [5,undefined]){
  for(const source of ["முடிவு","Latin क्षेत्र தமிழ் తెలుగు"]){
   for(const [tag,target] of [[v2,v1],[v2,null],[v1,v2],[null,v2]])for(const text of [{text:source},{text:"Latin",originalText:source},{text:source,originalText:"Latin"}]){
    assert.throws(()=>checkDocumentProfile(doc(text.text,tag,{fontFamily:family,...text}),target),/profile differs/);
   }
   assert.equal(documentNeedsProfile(doc(source,v2,{fontFamily:family}).elements,v2),true);
  }
  for(const [tag,target] of [[v1,v2],[v2,v1]])checkDocumentProfile(doc("क्षेत्र తెలుగు",tag,{fontFamily:family}),target);
  for(const [tag,target] of [[v1,null],[null,v1],[v2,null],[null,v2]])assert.throws(()=>checkDocumentProfile(doc("क्षेत्र తెలుగు",tag,{fontFamily:family}),target),/profile differs/);
  for(const [tag,target] of [[v1,null],[null,v1]])checkDocumentProfile(doc("முடிவு",tag,{fontFamily:family}),target);
  assert.equal(documentNeedsProfile(doc("முடிவு",v1,{fontFamily:family}).elements,v1),false);
 }
 assert.equal(hasTamilElements(doc("முடிவு",v2,{fontFamily:2}).elements),false);
 checkDocumentProfile(doc("Latin",v2),null);
 assert.throws(()=>checkDocumentProfile(doc("Latin","unknown"),null),/Unknown/);
});
