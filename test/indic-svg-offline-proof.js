// Native export vs the actual self-contained disk file, not a DOM-only layout proxy.
import {nativeOfflineReference} from "./indic-svg-cold-source.js";
import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
import {readFile,writeFile,mkdir} from "node:fs/promises";
import path from "node:path";
import {WebSocket} from "ws";
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export async function checkIndicProfile({downloads,revision,profile,click,pageEval}){
 await click("export-editable-document");const sourceFile=path.join(downloads,"autopreso-revision-"+revision+".excalidraw");
 let scene;for(let i=0;i<100&&!scene;i++){try{scene=JSON.parse(await readFile(sourceFile,"utf8"));}catch{await sleep(80);}}
 assert.ok(scene);const profileTag=typeof profile==="string"?profile:profile?"noto-indic-v1":null;assert.equal(scene.autoPresoTextProfile??null,profileTag);
 const hasTamil=scene.elements.some(e=>e.type==="text"&&/[\u0b80-\u0bff]/u.test(e.originalText??e.text??""));
 const preview=async(doc,wanted)=>{
  await pageEval(`(()=>{const f=new File([${JSON.stringify(JSON.stringify(doc))}],"indic-profile.excalidraw",{type:"application/vnd.excalidraw+json"}),dt=new DataTransfer();dt.items.add(f);const i=document.querySelector("#local-document-file");i.files=dt.files;i.dispatchEvent(new Event("change",{bubbles:true}));})()`);
  await click("preview-local-document");
  let notice;for(let i=0;i<80;i++){notice=await pageEval('document.querySelector("#document-notice").textContent');if(notice.includes(wanted))return;if(notice.includes("Document preview ready")||notice.includes("Document not applied"))break;await sleep(80);}
  assert.fail("Expected "+wanted+"; got "+notice);
 };
 // Effective omitted family 5 and original/visible text must retain profile
 // provenance in both directions. Check genuine native scene from the disk,
 // with every mutation isolated in its own input file.
 const flip=d=>{if(profileTag==="noto-indic-v2"&&hasTamil)d.autoPresoTextProfile="noto-indic-v1";else if(profileTag)delete d.autoPresoTextProfile;else d.autoPresoTextProfile="noto-indic-v1";return d};
 const textElement=d=>d.elements.find(e=>e.type==="text");
 const requests=[
  ["explicit mismatch",flip(structuredClone(scene)),"Indic text profile differs",false],
  ["omitted family mismatch",flip(structuredClone(scene)),"Indic text profile differs",false],
  ["omitted family and original mismatch",flip(structuredClone(scene)),"Indic text profile differs",false],
  ["visible Indic with conflicting original mismatch",flip(structuredClone(scene)),"Indic text profile differs",false],
  ["unknown tag",{...structuredClone(scene),autoPresoTextProfile:"unknown-v9"},"Unknown AutoPreso text profile",false],
  ["compatible omitted family",structuredClone(scene),"Document preview ready",true],
  ["compatible omitted family and original",structuredClone(scene),"Document preview ready",true],
  ["compatible explicit",scene,"Document preview ready",true],
 ];
 delete textElement(requests[1][1]).fontFamily;
 delete textElement(requests[2][1]).fontFamily;delete textElement(requests[2][1]).originalText;
 delete textElement(requests[3][1]).fontFamily;textElement(requests[3][1]).originalText="Latin only";
 delete textElement(requests[5][1]).fontFamily;
 delete textElement(requests[6][1]).fontFamily;delete textElement(requests[6][1]).originalText;
 if(profileTag==="noto-indic-v2"&&hasTamil){const native=structuredClone(scene);delete native.autoPresoTextProfile;requests.splice(0,0,["native Tamil profile mismatch",native,"Indic text profile differs",false]);}
 if(profileTag&&!hasTamil){const compatible=structuredClone(scene);compatible.autoPresoTextProfile=profileTag==="noto-indic-v2"?"noto-indic-v1":"noto-indic-v2";requests.splice(requests.length-1,0,["same-face portable cross-profile",compatible,"Document preview ready",true]);}
 const bound=structuredClone(scene),label=textElement(bound);
 const box={id:"profileBox",type:"rectangle",x:50,y:50,width:hasTamil?1000:Math.max(600,Math.ceil(label.width+60)),height:hasTamil?360:180,angle:0,groupIds:[],frameId:null,locked:false,boundElements:[{id:label.id,type:"text"}]};
 Object.assign(label,{containerId:box.id,x:box.x+(box.width-label.width)/2,y:box.y+(box.height-label.height)/2,textAlign:"center",verticalAlign:"middle",groupIds:[],frameId:null,locked:false});
 delete label.fontFamily;bound.elements.unshift(box);
 requests.splice(requests.length-1,0,
  ["omitted bound family mismatch",flip(structuredClone(bound)),"Indic text profile differs",false],
  ["compatible omitted bound family",bound,"Document preview ready",true]);
 for(const [name,doc,wanted,ready] of requests){
  try{await preview(doc,wanted);assert.equal(await pageEval('!!document.querySelector("#document-preview")'),ready);
   if(ready)assert.equal(await pageEval('JSON.parse(document.querySelector("#document-preview").textContent).replace.ready'),true);
   console.log("INDIC_PROFILE_ADMISSION",name,ready?"compatible":"rejected");
  }catch(error){throw Error(name+": "+error.message);}
 }
 return scene;
}
export async function checkIndicFile({port,downloads,revision,expected,profile,click,pageEval,pageCommand,scene}){
 if(!scene)scene=await checkIndicProfile({downloads,revision,profile,click,pageEval});
 const svgFile=path.join(downloads,"autopreso-revision-"+revision+".svg");
 // Public upstream SVG export from the independently downloaded native scene.
 const oracle=await pageEval(`(async()=>{const {exportToSvg}=await import("@excalidraw/excalidraw"),scene=${JSON.stringify(scene)};
 const svg=await exportToSvg({elements:scene.elements,files:scene.files??{},appState:{exportBackground:true,viewBackgroundColor:scene.appState.viewBackgroundColor,exportEmbedScene:false,exportScale:1},exportPadding:10,renderEmbeddables:false,skipInliningFonts:true});
 const host=document.createElement("div");host.id="indic-reference-capture";Object.assign(host.style,{position:"fixed",zIndex:"2147483647",background:"white",top:"0px",left:"0px",lineHeight:"0",margin:"0",padding:"0"});svg.style.display="block";host.append(svg);document.body.append(host);await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))); const b=svg.getBoundingClientRect();return {nativeMarkup:new XMLSerializer().serializeToString(svg),width:b.width,height:b.height,text:svg.querySelector("text")?.textContent,nativeFamily:svg.querySelector("text")?.getAttribute("font-family")};})()`);
 assert.equal(oracle.text,expected);assert.match(oracle.nativeFamily,/Excalifont/);
 const clip={x:0,y:0,width:Math.ceil(oracle.width),height:Math.ceil(oracle.height),scale:1};
 const native=(await pageCommand("Page.captureScreenshot",{format:"png",clip})).data;
 const candidateMarkup=await readFile(svgFile,"utf8");
 await pageEval(`(async()=>{const h=document.querySelector("#indic-reference-capture"),el=new DOMParser().parseFromString(${JSON.stringify(candidateMarkup)},"image/svg+xml").documentElement;el.style.display="block";h.replaceChildren(document.importNode(el,true));await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));})()`);
 const overlayCandidate=(await pageCommand("Page.captureScreenshot",{format:"png",clip})).data;
 await pageEval('document.querySelector("#indic-reference-capture").remove()');
 const coldSourceURL=await nativeOfflineReference(oracle.nativeMarkup,svgFile);delete oracle.nativeMarkup;
 const target=await(await fetch("http://127.0.0.1:"+port+"/json/new?about:blank",{method:"PUT"})).json();
 const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((ok,no)=>{ws.once("open",ok);ws.once("error",no);});
 let seq=0;const pending=new Map(),network=[];ws.on("message",raw=>{const m=JSON.parse(raw.toString());if(m.method==="Network.requestWillBeSent")network.push(m.params.request.url);const cb=pending.get(m.id);if(cb){pending.delete(m.id);if(m.error)cb.reject(Error(m.error.message));else cb.resolve(m.result);}});
 const cmd=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
 const ev=async expression=>{const result=await cmd("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});assert.ok(!result.exceptionDetails,JSON.stringify(result.exceptionDetails));return result.result?.value;};
 try{
  await cmd("Network.enable");await cmd("Network.setCacheDisabled",{cacheDisabled:true});await cmd("Network.emulateNetworkConditions",{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  await cmd("DOM.enable");await cmd("CSS.enable");await cmd("Page.enable");await cmd("Page.navigate",{url:pathToFileURL(svgFile).href});
  let result;for(let i=0;i<80&&!result;i++){try{result=await ev('(async()=>{if(!document.querySelector("svg text")||location.protocol!=="file:")return null;await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const s=document.documentElement,b=s.getBoundingClientRect();return {offline:!navigator.onLine,text:s.querySelector("text")?.textContent,width:b.width,height:b.height};})()');}catch{}if(!result)await sleep(80);}
  assert.ok(result?.offline);assert.equal(result.text,expected);assert.equal(result.width,oracle.width);assert.equal(result.height,oracle.height);
  const {root}=await cmd("DOM.getDocument");const {nodeId}=await cmd("DOM.querySelector",{nodeId:root.nodeId,selector:"svg text"});const {fonts}=await cmd("CSS.getPlatformFontsForNode",{nodeId});
  const nonempty=fonts.filter(f=>f.glyphCount>0);assert.ok(nonempty.every(f=>f.isCustomFont===true),JSON.stringify(nonempty));for(const key of ["Excalifont","Devanagari","Telugu",...(/[\u0b80-\u0bff]/u.test(expected)?["Tamil"]:[])])assert.ok(nonempty.some(f=>(f.postScriptName||f.familyName).includes(key)),JSON.stringify(nonempty));
  const cold=(await cmd("Page.captureScreenshot",{format:"png",clip})).data;
  await cmd("Page.navigate",{url:coldSourceURL});
  let coldSourceReady=false;for(let i=0;i<80&&!coldSourceReady;i++){try{coldSourceReady=await ev('(async()=>{if(!location.href.endsWith("native-reference.svg")||!document.querySelector("svg text"))return false;await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return true})()');}catch{}if(!coldSourceReady)await sleep(80);}
  assert.ok(coldSourceReady);const sourceNodes=await cmd("DOM.getDocument"),sourceText=await cmd("DOM.querySelector",{nodeId:sourceNodes.root.nodeId,selector:"svg text"}),sourceFonts=(await cmd("CSS.getPlatformFontsForNode",{nodeId:sourceText.nodeId})).fonts;
  assert.deepEqual(nonempty.map(f=>[f.postScriptName,f.glyphCount,f.isCustomFont]).sort(),sourceFonts.filter(f=>f.glyphCount).map(f=>[f.postScriptName,f.glyphCount,f.isCustomFont]).sort());
  const coldSource=(await cmd("Page.captureScreenshot",{format:"png",clip})).data;
  const compare=async(first,second)=>await pageEval(`(async()=>{const pix=async b=>{const im=new Image();im.src="data:image/png;base64,"+b;await im.decode();const c=document.createElement("canvas");c.width=im.width;c.height=im.height;const x=c.getContext("2d");x.drawImage(im,0,0);return x.getImageData(0,0,c.width,c.height).data;};const a=await pix(${JSON.stringify(first)}),b=await pix(${JSON.stringify(second)});let diff=0,ink=0,max=0;for(let i=0;i<a.length;i+=4){const d=Math.max(...[0,1,2,3].map(j=>Math.abs(a[i+j]-b[i+j])));max=Math.max(max,d);if(d)diff++;if(a[i]<120)ink++;}return {diff,ink,max};})()`);
  const diff=await compare(native,cold),sameInline=await compare(native,overlayCandidate),sameFile=await compare(coldSource,cold),sameInputDifferentSurface=await compare(overlayCandidate,cold);
  const diagnostic={crossSurface:diff,sameInline,sameFile,sameInputDifferentSurface,sourceFonts};
  console.log("INDIC_MATCHED_SURFACES",JSON.stringify(diagnostic));
  const remote=network.filter(u=>/^https?:/i.test(u));assert.deepEqual(remote,[]);
  const folder=process.env.AUTOPRESO_INDIC_SVG_EVIDENCE;
  if(folder){await mkdir(folder,{recursive:true});await Promise.all([writeFile(path.join(folder,"native-cold.png"),Buffer.from(coldSource,"base64")),writeFile(path.join(folder,"candidate-inline.png"),Buffer.from(overlayCandidate,"base64")),writeFile(path.join(folder,"matched-surfaces.json"),JSON.stringify(diagnostic,null,2)),writeFile(path.join(folder,"portable.svg"),await readFile(svgFile)),writeFile(path.join(folder,"native.png"),Buffer.from(native,"base64")),writeFile(path.join(folder,"offline.png"),Buffer.from(cold,"base64")),writeFile(path.join(folder,"document.excalidraw"),JSON.stringify(scene)),writeFile(path.join(folder,"offline.json"),JSON.stringify({oracle,result,nonempty,diff,remote},null,2))]);}
  assert.ok(sameInline.ink>100&&sameInline.diff===0&&sameFile.ink>100&&sameFile.diff===0,"Native vs portable comparison on matched surfaces "+JSON.stringify(diagnostic));console.log("INDIC_DIRECT_FILE",JSON.stringify({oracle,result,nonempty,diff,remote}));
 }finally{ws.close();await fetch("http://127.0.0.1:"+port+"/json/close/"+target.id);}
}
