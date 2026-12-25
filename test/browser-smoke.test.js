import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, mkdir, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { WebSocket } from "ws";

import { startServer } from "../src/server.js";
import { DEFAULT_SETTINGS } from "../src/settings-store.js";
import {rendererFixtureStartURL,enablePublicRendererFixture} from "./renderer-asset-fixture.js";

const CHROME_BIN = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CHROME_DEBUG_PORT = 9333;

test("browser renders the app shell", async (t) => {
  if (!existsSync(CHROME_BIN)) {
    t.skip("Chrome is not installed. Set CHROME_BIN to enable this smoke test.");
    return;
  }

  const { httpServer, url } = await startServer({
    host: "127.0.0.1",
    port: 3229,
    moonshineModel: "medium",
    openaiApiKey: "test",
    createTranscription: () => ({
      ready: async () => {},
      sendAudio: () => {},
      stop: () => {},
      close: () => {},
    }),
  });

  t.after(() => {
    httpServer.close();
  });

  const userDataDir = await mkdtemp(path.join(tmpdir(), "autopreso-chrome-"));
  const chrome = spawn(
    CHROME_BIN,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      `--remote-debugging-port=${CHROME_DEBUG_PORT}`,
      `--user-data-dir=${userDataDir}`,
      rendererFixtureStartURL(url),
    ],
    { stdio: "ignore" },
  );

  t.after(async () => {
    if (chrome.exitCode === null) {
      chrome.kill();
      await Promise.race([new Promise((resolve) => chrome.once("exit", resolve)), sleep(2000)]);
    }
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const tab = await waitForChromeTab(rendererFixtureStartURL(url));
  await enablePublicRendererFixture(tab,url,t);
  const text = await waitForRenderedText(tab.webSocketDebuggerUrl, "Start Preso");

  assert.match(text, /Start Preso/);

  const controls = await evaluateInTab(tab.webSocketDebuggerUrl, `Array.from(document.querySelectorAll(".controls button")).map((button) => button.textContent.trim())`);
  // Page starts in staging: Start Preso + Reset staging.
  assert.ok(controls.some((label) => label.includes("Start Preso")), `expected a Start Preso button, got ${JSON.stringify(controls)}`);
  assert.ok(controls.some((label) => label.includes("Reset Staging")), `expected a Reset Staging button, got ${JSON.stringify(controls)}`);
});

test("text-input browser form submits a synthetic turn without microphone or STT", { timeout: 65000 }, async (t) => {
  if (!existsSync(CHROME_BIN)) {
    t.skip("Chrome is not installed. Set CHROME_BIN to enable this smoke test.");
    return;
  }
  let sttCalls = 0;
  const fixtureTurns = [];
  let fixtureSettings = structuredClone(DEFAULT_SETTINGS);
  const { httpServer, wss, url, state } = await startServer({
    host: "127.0.0.1", port: 0, textInput: true,
    settingsStore: {
      load: async () => fixtureSettings,
      save: async (patch) => { fixtureSettings = {...fixtureSettings, ...patch}; },
      getSanitized: async () => {
        const { apiKeys, ...rest } = fixtureSettings;
        return {...rest, hasOpenAIKey: false};
      },
    },
    agentProvider: { provider: "openai", model: "fixture", apiKey: "fixture", reasoningEffort: "low" },
    createTranscription: () => { sttCalls++; throw new Error("unexpected STT"); },
    warmupMaxAttempts: 1, warmupDelays: [],
    generateTextFn: async ({ messages, tools }) => {
      if (messages.some((m) => typeof m.content === "string" && m.content.includes("Speaker turn:") && m.content.includes("Draw a synthetic box"))) {
        await tools.whiteboard_apply.execute({
          operations: [{type: "insert_after", line: 0, element: {type: "rectangle", id: "browser-fixture-box", x: 0, y: 0, width: 100, height: 50}}],
        });
      }
      return { text: "DONE", finishReason: "stop" };
    },
    onAgentEvent: (event) => { if (event.type === "turn:start") fixtureTurns.push(event.transcript); },
  });
  const userDataDir = await mkdtemp(path.join(tmpdir(), "autopreso-text-chrome-"));
  // An isolated, ephemeral browser profile and loopback debug port; no
  // existing browser session, sign-in, or microphone permission is reused.
  const chrome = spawn(CHROME_BIN, [
    "--headless=new", "--disable-gpu", "--remote-debugging-port=0",
    "--remote-debugging-address=127.0.0.1", `--user-data-dir=${userDataDir}`,
    "--no-first-run", "--no-default-browser-check", rendererFixtureStartURL(url),
  ], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  let chromeDiagnostic = "";
  chrome.stderr?.on("data", (chunk) => { chromeDiagnostic = (chromeDiagnostic + String(chunk)).slice(-1000); });
  t.after(async () => {
    if (chrome.exitCode === null) {
      chrome.kill();
      await Promise.race([new Promise((resolve) => chrome.once("exit", resolve)), sleep(2000)]);
    }
    httpServer.close();
    await rm(userDataDir, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  });
  const deadline = Date.now() + 15000;
  let port;
  while (Date.now() < deadline && !port) {
    try {
      port = Number((await readFile(path.join(userDataDir, "DevToolsActivePort"), "utf8")).split("\n")[0]);
    } catch { await sleep(200); }
  }
  assert.ok(port, `ephemeral Chrome debug port; exit=${chrome.exitCode}; ${chromeDiagnostic}`);
  const tab = await waitForChromeTab(rendererFixtureStartURL(url),port);
  await enablePublicRendererFixture(tab,url,t);
  await waitForRenderedText(tab.webSocketDebuggerUrl, "Text input mode");
  await waitForEnabled(tab.webSocketDebuggerUrl, ".start-preso");
  await evaluateInTab(tab.webSocketDebuggerUrl, 'document.querySelector(".start-preso").click()');
  await waitForRenderedText(tab.webSocketDebuggerUrl, "Transcript turn");
  await state.warmupPromise;
  // Exercise the actual textarea and button rather than supplying the API call.
  const micControlsPresent = await evaluateInTab(tab.webSocketDebuggerUrl, '!!document.querySelector(".record-toggle")');
  assert.equal(micControlsPresent, false);
  await evaluateInTab(tab.webSocketDebuggerUrl, `(() => {
    const input = document.querySelector("#text-turn-input");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, "Draw a synthetic box");
    input.dispatchEvent(new Event("input", {bubbles: true}));
  })()`);
  // React state updates on the first action; then commit separately.
  await evaluateInTab(tab.webSocketDebuggerUrl, 'document.querySelector("#text-turn-input").form.requestSubmit()');
  await waitForRenderedText(tab.webSocketDebuggerUrl, "Turn accepted for the agent.");
  await state.idle();
  assert.deepEqual(fixtureTurns, ["Draw a synthetic box"]);
  assert.equal(state.elements.filter((element) => element.id === "browser-fixture-box").length, 1);
  assert.equal(sttCalls, 0);
  for (const client of wss.clients) client.close();
  await waitForRenderedText(tab.webSocketDebuggerUrl, "Local presentation disconnected.");
  assert.equal(await evaluateInTab(tab.webSocketDebuggerUrl, 'document.querySelector("#text-turn-input").form.querySelector("[type=submit]").disabled'), true);
});

for (const scenario of ["form","local","elbow","primitives","geometry","structure","history","view","image","image-transform","group-geometry","document","measured-text","manual-elbow-lane","rendered-export","advanced-elbow-route","structure-vertices","overlap-label","fixed-width-text","nonshape-bindings","style-copy","text-bindings","text-mismatch","arrow-label","fixed-width-endpoint","mixed-units","curved-arrow-label","standalone-text-style","native-font-svg","bind-text-identity","unbind-layer-order","fractional-release-bound","nonshape-elbow","bound-text-duplicate","multilingual-wrap","nonshape-elbow-clone","font-family-wrap"]) {
const verticesMode=scenario==="structure-vertices",localCommand=scenario!=="form", elbowMode=scenario==="elbow", primitiveMode=scenario==="primitives", geometryMode=scenario==="geometry",structureMode=scenario==="structure",historyMode=scenario==="history",viewMode=scenario==="view",imageMode=scenario==="image",imageTransformMode=scenario==="image-transform",groupMode=scenario==="group-geometry",documentMode=scenario==="document",measuredTextMode=scenario==="measured-text",manualLaneMode=scenario==="manual-elbow-lane",nativeFontMode=scenario==="native-font-svg",renderedExportMode=scenario==="rendered-export"||nativeFontMode,advancedElbowMode=scenario==="advanced-elbow-route",overlapLabelMode=scenario==="overlap-label",fixedEndpointMode=scenario==="fixed-width-endpoint",fixedTextMode=scenario==="fixed-width-text"||fixedEndpointMode,nonshapeMode=scenario==="nonshape-bindings",styleCopyMode=scenario==="style-copy",textBindingMode=scenario==="text-bindings",textMismatchMode=scenario==="text-mismatch",arrowLabelMode=scenario==="arrow-label",mixedUnitsMode=scenario==="mixed-units",curvedLabelMode=scenario==="curved-arrow-label",standaloneStyleMode=scenario==="standalone-text-style",bindTextMode=scenario==="bind-text-identity",unbindLayerMode=scenario==="unbind-layer-order",fractionalReleaseMode=scenario==="fractional-release-bound",nonshapeElbowMode=scenario==="nonshape-elbow",boundDuplicateMode=scenario==="bound-text-duplicate",nonshapeElbowCloneMode=scenario==="nonshape-elbow-clone";
test(scenario==="font-family-wrap" ? "native ready font families fixed-width UI and adapter parity" : nonshapeElbowCloneMode ? "native nonshape elbow clone measured group frame across editable roundtrip" : scenario==="multilingual-wrap" ? "native multilingual fixed-width UI and adapter parity" : boundDuplicateMode ? "native bound text clone preserves reciprocal connectors and complete structures" : nonshapeElbowMode ? "native nonshape elbow routes measured geometry fixed lanes and editable roundtrip" : fractionalReleaseMode ? "native fractional released label becomes measured text endpoint and edits content" : unbindLayerMode ? "native unbind preserves overlapping foreground paint order and frame membership" : bindTextMode ? "native standalone text bind and unbind preserve identity and measured placement" : nativeFontMode ? "native pinned font portable SVG actual offline glyphs" : standaloneStyleMode ? "native standalone text style copy measured and fixed wrap lifecycle" : curvedLabelMode ? "native curved arrow label projection, advanced route and nonshape binding roundtrip" : mixedUnitsMode ? "native mixed complete units layout shared transforms and frame closure through local CLI" : fixedEndpointMode ? "native fixed-width text endpoint candidate import and roundtrip" : arrowLabelMode ? "native arrow label midpoint placement and document roundtrip" : textMismatchMode ? "native text endpoint measurement disagreement retains last visible canvas" : textBindingMode ? "native measured standalone text endpoint drawing and public file reopen" : styleCopyMode ? "native explicit style-copy preserves target content and geometry" : nonshapeMode ? "native image and frame straight connector bindings" : fixedTextMode ? "native fixed-width standalone text import and preserved layout" : overlapLabelMode ? "native intentional overlap and bound label placement roundtrip" : imageTransformMode ? "native transformed image pixels and editable roundtrip through local CLI" : verticesMode ? "native path vertices and whole frame group duplicated roundtrip through local CLI" : advancedElbowMode ? "native advanced elbow route waypoint roundtrip" : renderedExportMode ? "native rendered PNG and portable SVG local downloads" : manualLaneMode ? "native fixed elbow lane editing preserves actual path and bindings" : documentMode ? "native editable document export and staged explicit import roundtrip" : measuredTextMode ? "native measured standalone text layout through local CLI" : imageMode ? "owner-selected local raster through picker and native image lifecycle" : groupMode ? "typed native group geometry transforms and group layout through local CLI" : viewMode ? "typed browser-local native view controls through local CLI and visible form" : historyMode ? "typed semantic undo redo restores native scene through local CLI" : structureMode ? "typed native structured frames freehand and groups through local CLI" : geometryMode ? "typed native geometry edits and rotated shape connector resize through local CLI" : primitiveMode ? "typed native shapes text paths style and resize roundtrip through local CLI" : elbowMode ? "native elbow connectors remain bound through local CLI route changes and moves" : localCommand ? "local command control moves the original native browser scene from an enrolled local CLI" : "native Dots mode renders bound editable elements and moves a box through the visible batch form", { timeout: (nativeFontMode||nonshapeElbowMode||boundDuplicateMode||nonshapeElbowCloneMode||scenario==="font-family-wrap") ? 180000 : 85000, skip:localCommand && !["win32","linux"].includes(process.platform) }, async (t) => {
  if (!existsSync(CHROME_BIN)) {
    t.skip("Chrome is not installed. Set CHROME_BIN to enable this smoke test.");
    return;
  }
  let modelCalls=0,sttCalls=0;
  const {httpServer,wss,url,state}=await startServer({
    host:"127.0.0.1",port:0,dotsDrawing:true,dotsLocalControl:localCommand,portableIndic:nativeFontMode&&(process.env.AUTOPRESO_INDIC_SVG_PROFILE==="2"?"v2":process.env.AUTOPRESO_INDIC_SVG_PROFILE==="1"),
    generateTextFn:async()=>{modelCalls++;throw new Error("unexpected model");},
    createTranscription:()=>{sttCalls++;throw new Error("unexpected STT");},
  });
  const profile=await mkdtemp(path.join(tmpdir(),"autopreso-drawing-chrome-"));
  const chrome=spawn(CHROME_BIN,[
    "--headless=new","--disable-gpu","--remote-debugging-port=0","--remote-debugging-address=127.0.0.1",
    `--user-data-dir=${profile}`,"--no-first-run","--no-default-browser-check",rendererFixtureStartURL(url),
  ],{stdio:["ignore","ignore","pipe"],windowsHide:true});
  let diagnostic="";
  chrome.stderr?.on("data",(chunk)=>{diagnostic=(diagnostic+String(chunk)).slice(-1000);});
  t.after(async()=>{
    if(chrome.exitCode===null){chrome.kill();await Promise.race([new Promise(r=>chrome.once("exit",r)),sleep(2000)]);}
    httpServer.close();
    await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  const deadline=Date.now()+15000;
  let port;
  while(Date.now()<deadline&&!port){
    try{port=Number((await readFile(path.join(profile,"DevToolsActivePort"),"utf8")).split("\n")[0]);}
    catch{await sleep(200);}
  }
  assert.ok(port,`ephemeral Chrome debug port; exit=${chrome.exitCode}; ${diagnostic}`);
  const tab=await waitForChromeTab(rendererFixtureStartURL(url),port);
  await enablePublicRendererFixture(tab,url,t);
  const wsUrl=tab.webSocketDebuggerUrl;
  await waitForRenderedText(wsUrl,"Native Dots drawing mode.");
  await waitForEnabled(wsUrl,".start-preso");
  await evaluateInTab(wsUrl,'document.querySelector(".start-preso").click()');
  await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");
  assert.equal(await evaluateInTab(wsUrl,'!!document.querySelector(".record-toggle")'),false);
  let enrollment;
  if (localCommand) {
    await waitForRenderedText(wsUrl,"Enable local command control");
    await evaluateInTab(wsUrl,'[...document.querySelectorAll("button")].find(b=>b.textContent==="Enable local command control").click()');
    await waitForRenderedText(wsUrl,"Disable local command control");
    enrollment=await evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#local-control-info").textContent)');
  }
  let nextRevision=0;
  async function localSubmit(ops,rendered=true) {
    const start=performance.now();
    const input={enrollmentId:enrollment.enrollmentId,revision:nextRevision,requestId:"browser-fixture-"+nextRevision,operations:ops};
    const cli=fileURLToPath(new URL("../src/local-drawing-command.js",import.meta.url));
    const result=await new Promise((resolve,reject)=>{
      const child=spawn(process.execPath,[cli,enrollment.directory],{stdio:["pipe","pipe","pipe"],windowsHide:true});
      let output="",err="";
      child.stdout.on("data",c=>output+=c);child.stderr.on("data",c=>err+=c);
      child.once("error",reject);
      child.once("exit",code=>{if(code)reject(new Error("Local CLI error: "+err+" "+output));else resolve(JSON.parse(output));});
      child.stdin.end(JSON.stringify(input));
    });
    nextRevision++;
    assert.deepEqual(result,{ok:true,revision:nextRevision,rendered,...(!rendered?{warning:"Accepted, but native rendering was not confirmed; inspect the current scene."}:{})});
    await waitForNativeDrawing(wsUrl,nextRevision,verticesMode||geometryMode||structureMode||historyMode||imageMode||imageTransformMode||groupMode||measuredTextMode||documentMode||manualLaneMode||renderedExportMode||advancedElbowMode||overlapLabelMode||fixedTextMode||nonshapeMode||styleCopyMode||textBindingMode||textMismatchMode||arrowLabelMode||mixedUnitsMode||curvedLabelMode||standaloneStyleMode||bindTextMode||unbindLayerMode||fractionalReleaseMode||nonshapeElbowMode||boundDuplicateMode||scenario==="multilingual-wrap"||nonshapeElbowCloneMode||scenario==="font-family-wrap"?null:primitiveMode?3:2,verticesMode||geometryMode||structureMode||historyMode||imageMode||imageTransformMode||groupMode||measuredTextMode||documentMode||manualLaneMode||renderedExportMode||advancedElbowMode||overlapLabelMode||fixedTextMode||nonshapeMode||styleCopyMode||textBindingMode||textMismatchMode||arrowLabelMode||mixedUnitsMode||curvedLabelMode||standaloneStyleMode||bindTextMode||unbindLayerMode||fractionalReleaseMode||nonshapeElbowMode||boundDuplicateMode||scenario==="multilingual-wrap"||nonshapeElbowCloneMode||scenario==="font-family-wrap"?null:1);
    console.log("LOCAL COMMAND to native renderer revision "+nextRevision+" ms="+(performance.now()-start).toFixed(1));
  }
  const submit=async(ops)=>{
    if(localCommand) return localSubmit(ops);
    await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify(ops))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#drawing-batch-input + button");
    await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');
    await waitForRenderedText(wsUrl,"Drawing batch applied.");
  };
  if(textMismatchMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    await submit([{type:"add_text",id:"note",x:120,y:90,text:"Native note",typography:{fontFamily:2,fontSize:20}},{type:"add_shape",kind:"rectangle",id:"box",label:"B",x:500,y:160,width:160,height:100}]);
    const initial=await at(1);
    const canvas='document.querySelector("canvas.excalidraw__canvas.static").toDataURL("image/png")';
    await sleep(500);const pixelsBefore=await evaluateInTab(wsUrl,canvas);
    // Deliberate synthetic disagreement between measured response and actual
    // native browser dimensions. No owner state, other browser or provider.
    await evaluateInTab(wsUrl,`(()=>{const send=WebSocket.prototype.send;WebSocket.prototype.send=function(value){let m;try{m=JSON.parse(value);}catch{}if(m?.type==="drawing-text:measured"&&m.metrics?.some(e=>e.id==="note")){m.metrics=m.metrics.map(e=>e.id==="note"?{...e,width:e.width+5}:e);WebSocket.prototype.send=send;return send.call(this,JSON.stringify(m));}return send.apply(this,arguments);};})()`);
    const input={enrollmentId:enrollment.enrollmentId,revision:1,requestId:"mismatch-test",operations:[{type:"connect",id:"badEdge",from:"note",to:"box"}]};
    const cli=fileURLToPath(new URL("../src/local-drawing-command.js",import.meta.url));
    const result=await new Promise((resolve,reject)=>{const child=spawn(process.execPath,[cli,enrollment.directory],{stdio:["pipe","pipe","pipe"],windowsHide:true});let out="",err="";child.stdout.on("data",c=>out+=c);child.stderr.on("data",c=>err+=c);child.once("error",reject);child.once("exit",code=>code?reject(new Error(err+out)):resolve(JSON.parse(out)));child.stdin.end(JSON.stringify(input));});
    assert.deepEqual(result,{ok:true,revision:2,rendered:false,warning:"Accepted, but native rendering was not confirmed; inspect the current scene."});nextRevision++;
    const actual=await evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#native-drawing-summary").textContent)');
    assert.equal(actual.revision,2);assert.equal(actual.matches,false);assert.match(actual.error,/projection/i);
    assert.equal(await evaluateInTab(wsUrl,canvas),pixelsBefore,"last known native canvas remains visible on mismatched candidate");
    await submit([{type:"undo"}]);assert.deepEqual((await at(3)).order,initial.order);
    console.log("MEASURED TEXT MISMATCH native receipt unconfirmed, previous visible scene retained, explicit undo recovered.");
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(textBindingMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
    await submit([{type:"add_text",id:"note",x:120,y:90,text:"Native note",typography:{fontFamily:2,fontSize:20,textAlign:"center"}},{type:"add_shape",kind:"rectangle",id:"box",label:"B",x:500,y:160,width:160,height:100}]);
    const initial=await at(1),textBefore=initial.texts.find(e=>e.id==="note");
    await submit([{type:"connect",id:"textEdge",from:"note",to:"box",style:{strokeColor:"#123abc",strokeWidth:4}}]);
    async function check(revision){
      const actual=await at(revision),state=await get(),text=actual.texts.find(e=>e.id==="note"),edge=actual.connectors.find(e=>e.id==="textEdge"),canonical=state.elements.find(e=>e.id==="textEdge");
      assert.equal(actual.matches,true);assert.deepEqual(text.boundArrows,["textEdge"]);assert.ok(actual.boxes.find(e=>e.id==="box").boundArrows.includes("textEdge"));
      assert.deepEqual([edge.from,edge.to,edge.elbowed],["note","box",false]);assert.deepEqual(canonical.textEndpointDimensions.note,{width:text.width,height:text.height});
      assert.equal(state.elements.find(e=>e.id==="note").width,undefined);
      return {text,edge,canonical};
    }
    const bound=await check(2);assert.deepEqual([bound.text.x,bound.text.y,bound.text.width,bound.text.height],[textBefore.x,textBefore.y,textBefore.width,textBefore.height]);
    await submit([{type:"move",id:"box",x:580,y:200}]);const moved=await check(3);assert.notDeepEqual(moved.edge.points,bound.edge.points);
    await submit([{type:"move",id:"note",x:160,y:120}]);const textMoved=await check(4);assert.deepEqual([textMoved.text.x,textMoved.text.y],[160,120]);
    await submit([{type:"rotate",id:"note",degrees:15}]);const rotated=await check(5);assert.ok(Math.abs(rotated.text.angle-Math.PI/12)<.001);
    await submit([{type:"undo"}]);assert.deepEqual((await check(6)).edge,textMoved.edge);
    await submit([{type:"redo"}]);assert.deepEqual((await check(7)).edge,rotated.edge);
    await submit([{type:"set_text",id:"note",text:"Changed glyph widths",typography:{fontSize:24,fontFamily:5,textAlign:"right"}}]);
    const changed=await check(8);assert.equal(changed.text.text,"Changed glyph widths");assert.notEqual(changed.text.width,rotated.text.width);
    await submit([{type:"resize_text",id:"note",fontSize:28}]);const resized=await check(9);assert.notEqual(resized.text.width,changed.text.width);
    await submit([{type:"add_shape",kind:"rectangle",id:"peer",x:160,y:360,width:120,height:100},{type:"group",groupId:"textGroup",ids:["note","peer"]},{type:"set_label",id:"textEdge",label:"Measured link",labelStyle:{fontFamily:2,fontSize:16}}]);const grouped=await check(10);assert.equal(grouped.edge.label,"Measured link");
    await submit([{type:"scale_group",groupId:"textGroup",factor:1.25}]);const scaled=await check(11);assert.notEqual(scaled.text.width,resized.text.width);assert.equal(scaled.edge.label,"Measured link");assert.equal(scaled.edge.labelId,"__label_textEdge");
    await submit([{type:"undo"}]);assert.deepEqual((await check(12)).edge,grouped.edge);
    await submit([{type:"set_lock",ids:["textEdge"],locked:true}]);await check(13);
    const before=await get();
    const invalid={type:"set_text",id:"note",text:"Attempt to change locked connector"};
    await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify([invalid]))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');await waitForRenderedText(wsUrl,"Drawing element is locked; explicitly unlock it.");
    assert.deepEqual(await get(),before);await check(13);
    await submit([{type:"set_lock",ids:["textEdge"],locked:false}]);await check(14);
    // Reconnect reconstructs from the accepted derived geometry and requires
    // the current native measured dimensions to agree, not a stale request ID.
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");
    const reopened=await check(14);assert.deepEqual(reopened.edge,grouped.edge);
    let pixels=0;for(let i=0;i<20&&pixels<20;i++){pixels=await evaluateInTab(wsUrl,`(()=>{const c=document.querySelector("canvas.excalidraw__canvas.static");if(!c)return 0;const p=c.getContext("2d").getImageData(0,0,c.width,c.height).data;let n=0;for(let i=0;i<p.length;i+=4)if(Math.abs(p[i]-18)<22&&Math.abs(p[i+1]-58)<22&&Math.abs(p[i+2]-188)<22&&p[i+3]>210)n++;return n;})()`);if(pixels<20)await sleep(100);}assert.ok(pixels>=20);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.textBindingExport=text);return;}return orig.call(this);};})()`);
    await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');
    let source;for(let i=0;i<30&&!source;i++){source=await evaluateInTab(wsUrl,'window.textBindingExport??null');if(!source)await sleep(100);}assert.ok(source);
    const doc=JSON.parse(source),t=doc.elements.find(e=>e.id==="note"),e=doc.elements.find(e=>e.id==="textEdge");
    assert.equal(e.startBinding.elementId,"note");assert.equal(e.endBinding.elementId,"box");assert.ok(t.boundElements.some(b=>b.id==="textEdge"));assert.deepEqual([t.width,t.height],[reopened.text.width,reopened.text.height]);
    await evaluateInTab(wsUrl,`(()=>{import("@excalidraw/excalidraw").then(m=>m.loadFromBlob(new Blob([window.textBindingExport],{type:"application/vnd.excalidraw+json"}),null,null)).then(d=>window.textBindingReopen=d.elements).catch(e=>window.textBindingReopen={error:e.message});})()`);
    let loaded;for(let i=0;i<30&&!loaded;i++){loaded=await evaluateInTab(wsUrl,'window.textBindingReopen??null');if(!loaded)await sleep(100);}assert.ok(loaded&&!loaded.error);
    const le=loaded.find(e=>e.id==="textEdge"),lt=loaded.find(e=>e.id==="note");assert.deepEqual([le.startBinding,le.endBinding],[e.startBinding,e.endBinding]);assert.ok(lt.boundElements.some(b=>b.id==="textEdge"));assert.deepEqual([lt.width,lt.height],[t.width,t.height]);
    const choose=async(text,expected="Document preview ready.")=>{
      await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(text)}],"synthetic-measured-text.excalidraw",{type:"application/vnd.excalidraw+json"});const input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
      await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,expected);
      return expected==="Document preview ready."?evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#document-preview").textContent)'):null;
    };
    const prior=await get(),wrongVisible=structuredClone(doc);wrongVisible.elements.find(e=>e.id==="note").text="Different visible source";
    await choose(JSON.stringify(wrongVisible),"Native auto-size text must match visible and original source text.");assert.deepEqual(await get(),prior);assert.deepEqual((await check(14)).edge,reopened.edge);
    const wrong=structuredClone(doc);wrong.elements.find(e=>e.id==="note").width+=5;
    await choose(JSON.stringify(wrong),"Native candidate text dimensions do not agree with the selected source document.");
    assert.deepEqual(await get(),prior);
    const stage=await choose(source);assert.equal(stage.replace.ready,true);assert.deepEqual(await get(),prior);
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");
    const restored=await check(15);assert.deepEqual(restored.edge,reopened.edge);
    async function nativeExport(){
      await evaluateInTab(wsUrl,'window.textBindingExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');
      let text;for(let i=0;i<30&&!text;i++){text=await evaluateInTab(wsUrl,'window.textBindingExport??null');if(!text)await sleep(100);}assert.ok(text);return text;
    }
    const reexport=await nativeExport(),again=JSON.parse(reexport),againEdge=again.elements.find(e=>e.id==="textEdge"),againText=again.elements.find(e=>e.id==="note");
    for(const key of ["x","y","points","startBinding","endBinding"])assert.deepEqual(againEdge[key],e[key],key);
    for(const key of ["x","y","width","height","angle","text"])assert.deepEqual(againText[key],t[key],key);
    const beforeLabel=doc.elements.find(e=>e.id==="__label_textEdge"),afterLabel=again.elements.find(e=>e.id==="__label_textEdge");assert.equal(beforeLabel.containerId,"textEdge");for(const key of ["x","y","width","height","text","originalText","containerId"])assert.deepEqual(afterLabel[key],beforeLabel[key],key);
    const shifted=structuredClone(doc);for(const item of shifted.elements)item.x+=1100;
    const base=await get(),merge=await choose(JSON.stringify(shifted));assert.equal(merge.merge.ready,true);assert.deepEqual(await get(),base);
    const ids=Object.fromEntries(merge.merge.idMap.elements.map(m=>[m.source,m.id]));assert.notEqual(ids.note,"note");assert.notEqual(ids.textEdge,"textEdge");
    await waitForEnabled(wsUrl,"#merge-local-document");await evaluateInTab(wsUrl,'document.querySelector("#merge-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");
    const merged=await at(16),canonical=await get(),newEdge=merged.connectors.find(e=>e.id===ids.textEdge),newText=merged.texts.find(e=>e.id===ids.note);
    assert.equal(merged.matches,true);assert.deepEqual([newEdge.from,newEdge.to],[ids.note,ids.box]);assert.deepEqual(newText.boundArrows,[ids.textEdge]);assert.equal(newEdge.label,"Measured link");
    assert.deepEqual(canonical.elements.find(e=>e.id===ids.textEdge).textEndpointDimensions,{[ids.note]:{width:newText.width,height:newText.height}});
    assert.deepEqual(canonical.elements.slice(0,base.elements.length),base.elements);
    if(process.env.AUTOPRESO_TEXT_BINDING_FIXTURE_DIR){
      await writeFile(path.join(process.env.AUTOPRESO_TEXT_BINDING_FIXTURE_DIR,"source-text-binding.excalidraw"),source);
      await writeFile(path.join(process.env.AUTOPRESO_TEXT_BINDING_FIXTURE_DIR,"reexport-text-binding.excalidraw"),reexport);
      await writeFile(path.join(process.env.AUTOPRESO_TEXT_BINDING_FIXTURE_DIR,"merged-text-binding.excalidraw"),await nativeExport());
    }
    console.log("MEASURED TEXT BINDING native content/font/size and group scale, locked connector rejection, fresh measured connect/move/rotate, undo redo, reconnect, editable export/reopen, nonmutating candidate native measurement, rejected conflicting visible content and dimensions, explicit replace/reexport and remapped merge, pixels="+pixels);
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(nonshapeElbowCloneMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null),get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
    const by=(scene,id)=>[...scene.images,...scene.boxes,...scene.frames,...scene.texts].find(e=>e.id===id),edge=(scene,id)=>scene.connectors.find(e=>e.id===id);
    const current=()=>at(nextRevision);
    const dx=1800,dy=900;
    const sourceLanes={imageEdge:[{axis:"vertical",coordinate:240}],frameEdge:[{axis:"vertical",coordinate:550},{axis:"horizontal",coordinate:200},{axis:"vertical",coordinate:700}],fixedEdge:[{axis:"vertical",coordinate:1050},{axis:"horizontal",coordinate:490},{axis:"vertical",coordinate:1140}]};
    const movedLanes=(id,x=0,y=0)=>sourceLanes[id].map(l=>({...l,coordinate:l.coordinate+(l.axis==="vertical"?x:y)}));
    const near=(actual,expected,why)=>assert.ok(Math.abs(actual-expected)<.011,why+": "+actual+" != "+expected);
    await submit([{type:"add_text",id:"auto",x:360,y:20,text:"Native endpoint",typography:{fontFamily:2,fontSize:20,textAlign:"center"}},
      {type:"add_frame",id:"panel",name:"Endpoint frame",x:800,y:300,width:180,height:140,ids:[]},
      {type:"add_text",id:"edgeNote",text:"Measured label",x:500,y:450,typography:{fontFamily:2,fontSize:18,strokeColor:"#345688"}},
      {type:"add_box",id:"external",label:"External",x:1550,y:530,width:180,height:140}]);
    await submit([{type:"add_text",id:"fixed",x:1200,y:530,text:"Fixed endpoint preserves wrapped text",fixedWidth:140,typography:{fontFamily:5,fontSize:20}}]);
    await evaluateInTab(wsUrl,`(()=>{const c=document.createElement("canvas");c.width=32;c.height=24;const ctx=c.getContext("2d");ctx.fillStyle="#ff0000";ctx.fillRect(0,0,32,24);const f=new File([Uint8Array.from(atob(c.toDataURL("image/png").split(",")[1]),x=>x.charCodeAt(0))],"synthetic-elbow-clone.png",{type:"image/png"});const input=document.querySelector("#local-image-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#insert-local-image");await evaluateInTab(wsUrl,'document.querySelector("#insert-local-image").click()');await waitForRenderedText(wsUrl,"Image accepted; inspect the native canvas");nextRevision++;
    const photo=(await current()).images[0].id;
    await submit([{type:"move",id:photo,x:20,y:180},{type:"resize",id:photo,width:100,height:100}]);
    const endpointPairs={imageEdge:[photo,"auto"],frameEdge:["auto","panel"],fixedEdge:["panel","fixed"]};
    for(const [id,[from,to]] of Object.entries(endpointPairs))await submit([{type:"connect",id,from,to,route:"elbow",style:{strokeColor:"#123abc",strokeWidth:4}}]);
    for(const edit of [{type:"set_elbow_lane",id:"imageEdge",...sourceLanes.imageEdge[0]},{type:"set_elbow_route",id:"frameEdge",lanes:sourceLanes.frameEdge},{type:"set_elbow_route",id:"fixedEdge",lanes:sourceLanes.fixedEdge}])await submit([edit]);
    for(const edit of [{type:"set_label",id:"imageEdge",label:"Image link"},{type:"bind_text",id:"frameEdge",textId:"edgeNote"},{type:"set_label",id:"fixedEdge",label:"Fixed link"},{type:"connect",id:"outside",from:"fixed",to:"external"}])await submit([edit]);
    await submit([{type:"group",groupId:"g",ids:[photo,"auto"]},{type:"add_frame",id:"source",name:"Source group",x:-60,y:-60,width:800,height:420,ids:[photo,"auto"]}]);
    const original=await current(),canonical=await get(),ids=[photo,"auto","fixed","panel","source","imageEdge","frameEdge","fixedEdge"];
    const op=(prefix,badId=null)=>({type:"duplicate_structure",items:ids.map(id=>({id,newId:id===badId?"external":prefix+id})),groups:[{id:"g",newId:prefix+"g"}],dx,dy});
    const check=(scene,map,source,sourceMap=(id)=>id,x=0,y=0)=>{
      assert.equal(scene.matches,true);
      for(const name of ["auto","fixed"]){
        const before=by(source,sourceMap(name)),after=by(scene,map(name));
        assert.deepEqual([after.width,after.height,after.text,after.originalText,after.autoResize,after.style],[before.width,before.height,before.text,before.originalText,before.autoResize,before.style]);
        near(after.x,before.x+x,name+" x");near(after.y,before.y+y,name+" y");
      }
      assert.equal(by(scene,map(photo)).assetMatched,true);
      assert.deepEqual(scene.structure.find(e=>e.id===map("auto")).frameId,map("source"));
      assert.deepEqual(scene.structure.find(e=>e.id===map(photo)).frameId,map("source"));
      assert.ok(by(scene,map("source")).children.includes(map("imageEdge")));
      assert.equal(scene.structure.find(e=>e.id===map("imageEdge")).frameId,map("source"));
      for(const [id,[a,b]] of Object.entries(endpointPairs)){
        const e=edge(scene,map(id)),s=edge(source,sourceMap(id));
        assert.deepEqual([e.from,e.to,e.elbowed],[map(a),map(b),true]);assert.ok(by(scene,map(a)).boundArrows.includes(e.id));assert.ok(by(scene,map(b)).boundArrows.includes(e.id));
        assert.equal(e.fixedSegments.length,sourceLanes[id].length);assert.equal(e.label,s.label);assert.deepEqual(e.labelStyle,s.labelStyle);
        assert.ok(e.startFixedPoint?.every(Number.isFinite)&&e.endFixedPoint?.every(Number.isFinite));
        const expected=movedLanes(id,x,y),actual=e.fixedRoute??[e.fixedLane];assert.equal(actual.length,expected.length);
        expected.forEach((lane,i)=>{assert.equal(actual[i].axis,lane.axis);near(actual[i].coordinate,lane.coordinate,id+" lane "+i);});
        near(e.x,s.x+x,id+" x");near(e.y,s.y+y,id+" y");
        assert.equal(e.points.length,s.points.length);e.points.forEach((p,i)=>p.forEach((v,j)=>near(v,s.points[i][j],id+" point "+i)));
        for(const k of ["width","height"])near(e.labelLayout[k],s.labelLayout[k],id+" label "+k);
        near(e.labelLayout.x,s.labelLayout.x+x,id+" label x");near(e.labelLayout.y,s.labelLayout.y+y,id+" label y");
      }
    };
    const bad=async(operation,expected)=>{
      const stable=await get();
      await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify([operation]))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
      await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');await waitForRenderedText(wsUrl,expected);assert.deepEqual(await get(),stable);await current();
    };
    await submit([{type:"set_lock",ids:["frameEdge"],locked:true}]);await bad(op("locked_"),"locked");
    await submit([{type:"set_lock",ids:["frameEdge"],locked:false}]);await bad(op("bad_","fixed"),"Duplicate element and group target IDs must be unique and unused");
    const preClone=await get();await submit([op("copy_")]);const cloned=await current(),canonicalCloned=await get(),copy=id=>"copy_"+id;
    assert.deepEqual(canonicalCloned.elements.slice(0,preClone.elements.length),preClone.elements);assert.deepEqual(canonicalCloned.assets,preClone.assets);
    check(cloned,copy,original,undefined,dx,dy);assert.equal(edge(cloned,"frameEdge").labelId,"edgeNote");assert.equal(edge(cloned,"copy_frameEdge").labelId,"__label_copy_frameEdge");
    assert.equal(edge(cloned,"copy_outside"),undefined);assert.equal(edge(cloned,"outside").from,"fixed");
    assert.deepEqual(cloned.structure.find(e=>e.id===copy("auto")).groupIds,["copy_g"]);
    for(const id of ["imageEdge","frameEdge","fixedEdge"]){
      const old=canonical.elements.find(e=>e.id===id),fresh=canonicalCloned.elements.find(e=>e.id===copy(id));
      assert.deepEqual(fresh.textEndpointDimensions,Object.fromEntries(Object.entries(old.textEndpointDimensions??{}).map(([k,v])=>[copy(k),v])));
    }
    assert.deepEqual(new Set(cloned.measuredText.ids),new Set(["auto","fixed","copy_auto","copy_fixed"]));
    await submit([{type:"undo"}]);assert.equal(edge(await current(),copy("frameEdge")),undefined);
    await submit([{type:"redo"}]);check(await current(),copy,original,undefined,dx,dy);
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");check(await current(),copy,original,undefined,dx,dy);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.elbowCloneExport=text);return;}return orig.call(this);};})()`);
    const save=async()=>{await evaluateInTab(wsUrl,'window.elbowCloneExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');let content;for(let i=0;i<30&&!content;i++){content=await evaluateInTab(wsUrl,'window.elbowCloneExport??null');if(!content)await sleep(100);}assert.ok(content);return JSON.parse(content);};
    const native=await save();
    const checkNative=(doc,map)=>{
      for(const [id,[from,to]] of Object.entries(endpointPairs)){
        const e=doc.elements.find(e=>e.id===map(id)),label=doc.elements.find(n=>n.containerId===e.id);assert.ok(label,id+" native label must exist");assert.equal(e.elbowed,true);assert.equal(e.fixedSegments.length,sourceLanes[id].length);assert.deepEqual([e.startBinding.elementId,e.endBinding.elementId],[map(from),map(to)]);
        for(const end of [from,to])assert.ok(doc.elements.find(e=>e.id===map(end)).boundElements.some(b=>b.id===e.id&&b.type==="arrow"));assert.ok(e.boundElements.some(b=>b.id===label.id&&b.type==="text"));
      }
      const image=doc.elements.find(e=>e.id===map(photo));assert.ok(doc.files[image.fileId]);return image.fileId;
    };
    const photoFile=checkNative(native,id=>id);assert.equal(checkNative(native,copy),photoFile);
    for(const id of ["auto","fixed"]){const a=native.elements.find(e=>e.id===id),b=native.elements.find(e=>e.id===copy(id));for(const k of ["width","height","text","originalText","fontFamily","fontSize","textAlign","autoResize"])assert.deepEqual(a[k],b[k],id+" clone "+k);near(b.x,a.x+dx,id+" native clone x");near(b.y,a.y+dy,id+" native clone y");}
    await evaluateInTab(wsUrl,`(()=>{import("@excalidraw/excalidraw").then(m=>m.loadFromBlob(new Blob([window.elbowCloneExport],{type:"application/vnd.excalidraw+json"}),null,null)).then(d=>window.elbowCloneReopen=d).catch(e=>window.elbowCloneReopen={error:e.message});})()`);
    let reopened;for(let i=0;i<30&&!reopened;i++){reopened=await evaluateInTab(wsUrl,'window.elbowCloneReopen??null');if(!reopened)await sleep(100);}assert.ok(reopened&&!reopened.error);checkNative(reopened,copy);
    const choose=async(doc)=>{
      await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(JSON.stringify(doc))}],"synthetic-elbow-clone.excalidraw",{type:"application/vnd.excalidraw+json"});const input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
      await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,"Document preview ready.");return evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#document-preview").textContent)');
    };
    const preview=await choose(native);assert.equal(preview.replace.ready,true);await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const replaced=await current();check(replaced,copy,original,undefined,dx,dy);const again=await save();
    for(const id of Object.keys(endpointPairs).flatMap(i=>[i,copy(i)])){
      const a=native.elements.find(e=>e.id===id),b=again.elements.find(e=>e.id===id),al=native.elements.find(e=>e.containerId===id),bl=again.elements.find(e=>e.containerId===id);
      for(const k of ["x","y","points","startBinding","endBinding","fixedSegments"])assert.deepEqual(a[k],b[k],id+" "+k);
      for(const k of ["id","x","y","width","height","text","originalText","fontFamily","fontSize"])assert.deepEqual(al[k],bl[k],id+" label "+k);
    }
    for(const id of ["auto","fixed","copy_auto","copy_fixed"]){const a=native.elements.find(e=>e.id===id),b=again.elements.find(e=>e.id===id);for(const k of ["x","y","width","height","text","originalText","fontFamily","fontSize","textAlign","autoResize"])assert.deepEqual(a[k],b[k],id+" roundtrip "+k);}
    const shifted=structuredClone(native);for(const e of shifted.elements)e.y+=2400;
    const merge=await choose(shifted);assert.equal(merge.merge.ready,true);const map=Object.fromEntries(merge.merge.idMap.elements.map(e=>[e.source,e.id]));
    await waitForEnabled(wsUrl,"#merge-local-document");await evaluateInTab(wsUrl,'document.querySelector("#merge-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const merged=await current();check(merged,id=>map[id],original,undefined,0,2400);check(merged,id=>map[copy(id)],original,undefined,dx,dy+2400);
    const mergedNative=await save();checkNative(mergedNative,id=>map[id]);checkNative(mergedNative,id=>map[copy(id)]);checkNative(mergedNative,copy);
    if(process.env.AUTOPRESO_NONSHAPE_ELBOW_CLONE_OUTPUT)await writeFile(process.env.AUTOPRESO_NONSHAPE_ELBOW_CLONE_OUTPUT,JSON.stringify({original,canonical,preClone,cloned,canonicalCloned,native,replaced,again,merge,merged,mergedNative},null,2),"utf8");
    console.log("COMBINED CLONE native grouped image, auto/fixed text, frame, one and three lanes, reciprocal label, source/candidate measurements, lock/collision, history/reconnect and native replace/reexport/remap.");
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }




  if(nonshapeElbowMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null),get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
    const label=(id,text)=>({type:"set_label",id,label:text,labelStyle:{fontFamily:2,fontSize:16}}),route=(id,route)=>({type:"route_connector",id,route});
    const check=(scene,id,from,to,segments)=>{assert.equal(scene.matches,true);const e=scene.connectors.find(e=>e.id===id);assert.deepEqual([e.from,e.to,e.elbowed],[from,to,true]);assert.ok(e.startFixedPoint?.every(Number.isFinite)&&e.endFixedPoint?.every(Number.isFinite));assert.equal(e.fixedSegments.length,segments);assert.ok(e.points.every((p,i)=>i===0||Math.abs(p[0]-e.points[i-1][0])<.01||Math.abs(p[1]-e.points[i-1][1])<.01));for(const k of [from,to])assert.ok([...scene.images,...scene.boxes,...scene.frames,...scene.texts].find(x=>x.id===k).boundArrows.includes(id));return e;};
    await submit([{type:"add_shape",kind:"rectangle",id:"node",label:"N",x:360,y:20,width:100,height:100},{type:"add_frame",id:"panel",name:"Panel",x:800,y:300,width:180,height:140,ids:[]},{type:"add_text",id:"note",x:1200,y:530,text:"Native note",typography:{fontFamily:2,fontSize:20}}]);await at(1);
    await evaluateInTab(wsUrl,`(()=>{const c=document.createElement("canvas");c.width=32;c.height=24;const ctx=c.getContext("2d");ctx.fillStyle="#ff0000";ctx.fillRect(0,0,32,24);const f=new File([Uint8Array.from(atob(c.toDataURL("image/png").split(",")[1]),x=>x.charCodeAt(0))],"synthetic-elbow-endpoint.png",{type:"image/png"});const input=document.querySelector("#local-image-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#insert-local-image");await evaluateInTab(wsUrl,'document.querySelector("#insert-local-image").click()');await waitForRenderedText(wsUrl,"Image accepted; inspect the native canvas");nextRevision++;
    const photo=(await at(nextRevision)).images[0].id;
    await submit([{type:"move",id:photo,x:20,y:180},{type:"resize",id:photo,width:100,height:100},{type:"connect",id:"imageEdge",from:photo,to:"node",style:{strokeColor:"#123abc",strokeWidth:4}},label("imageEdge","Image link"),{type:"connect",id:"frameEdge",from:"node",to:"panel",style:{strokeColor:"#123abc",strokeWidth:4}},label("frameEdge","Frame link")]);await at(nextRevision);
    await submit([route("imageEdge","elbow"),route("frameEdge","elbow")]);let scene=await at(nextRevision);check(scene,"imageEdge",photo,"node",0);check(scene,"frameEdge","node","panel",0);
    await submit([{type:"set_elbow_lane",id:"imageEdge",axis:"vertical",coordinate:240},{type:"set_elbow_route",id:"frameEdge",lanes:[{axis:"vertical",coordinate:550},{axis:"horizontal",coordinate:200},{axis:"vertical",coordinate:700}]}]);scene=await at(nextRevision);check(scene,"imageEdge",photo,"node",1);check(scene,"frameEdge","node","panel",3);
    const maximumRoute=Array.from({length:29},(_,i)=>i%2===0?{axis:"vertical",coordinate:480+i*10}:{axis:"horizontal",coordinate:i%4===1?-80:450});
    await submit([{type:"set_elbow_route",id:"frameEdge",lanes:maximumRoute}]);check(await at(nextRevision),"frameEdge","node","panel",29);
    await submit([{type:"set_elbow_route",id:"frameEdge",lanes:[{axis:"vertical",coordinate:550},{axis:"horizontal",coordinate:200},{axis:"vertical",coordinate:700}]}]);check(await at(nextRevision),"frameEdge","node","panel",3);
    await submit([{type:"connect",id:"textEdge",from:"panel",to:"note",route:"elbow",style:{strokeColor:"#123abc",strokeWidth:4}}]);scene=await at(nextRevision);check(scene,"textEdge","panel","note",0);
    await submit([label("textEdge","Measured link")]);await at(nextRevision);await submit([{type:"set_elbow_lane",id:"textEdge",axis:"vertical",coordinate:1100}]);scene=await at(nextRevision);check(scene,"textEdge","panel","note",1);
    await submit([{type:"move",id:photo,x:35,y:170},{type:"resize",id:photo,width:120,height:100},{type:"rotate",id:photo,degrees:10}]);scene=await at(nextRevision);check(scene,"imageEdge",photo,"node",1);
    await submit([{type:"move",id:"panel",x:820,y:320}]);scene=await at(nextRevision);check(scene,"frameEdge","node","panel",3);check(scene,"textEdge","panel","note",1);
    await submit([{type:"rotate",id:"note",degrees:15}]);const rotated=await at(nextRevision);check(rotated,"textEdge","panel","note",1);
    await submit([{type:"set_text",id:"note",text:"Changed measured glyphs",typography:{fontSize:24}}]);scene=await at(nextRevision);const textEdge=check(scene,"textEdge","panel","note",1),note=scene.texts.find(e=>e.id==="note");assert.notEqual(note.width,rotated.texts.find(e=>e.id==="note").width);assert.deepEqual((await get()).elements.find(e=>e.id==="textEdge").textEndpointDimensions,{note:{width:note.width,height:note.height}});
    await submit([{type:"undo"}]);assert.deepEqual(check(await at(nextRevision),"textEdge","panel","note",1).points,rotated.connectors.find(e=>e.id==="textEdge").points);await submit([{type:"redo"}]);assert.deepEqual(check(await at(nextRevision),"textEdge","panel","note",1).points,textEdge.points);
    await submit([{type:"set_text",id:"note",text:"Changed measured glyphs",typography:{fontFamily:5,fontSize:24}}]);check(await at(nextRevision),"textEdge","panel","note",1);
    await submit([{type:"resize_text_width",id:"note",width:130}]);const wrapped=await at(nextRevision);check(wrapped,"textEdge","panel","note",1);assert.equal(wrapped.fixedTextMatched,true);assert.equal(wrapped.texts.find(e=>e.id==="note").width,130);
    await submit([{type:"set_text",id:"note",text:"Longer wrapped text changes the elbow rectangle"}]);const reflow=await at(nextRevision),fixedNote=reflow.texts.find(e=>e.id==="note");check(reflow,"textEdge","panel","note",1);assert.equal(reflow.fixedTextMatched,true);assert.equal(fixedNote.width,130);assert.notEqual(fixedNote.height,wrapped.texts.find(e=>e.id==="note").height);assert.deepEqual((await get()).elements.find(e=>e.id==="textEdge").textEndpointDimensions,{note:{width:fixedNote.width,height:fixedNote.height}});
    await submit([{type:"release_elbow_lane",id:"textEdge"}]);check(await at(nextRevision),"textEdge","panel","note",0);await submit([route("textEdge","straight")]);assert.equal((await at(nextRevision)).connectors.find(e=>e.id==="textEdge").elbowed,false);await submit([route("textEdge","elbow")]);check(await at(nextRevision),"textEdge","panel","note",0);await submit([{type:"set_elbow_lane",id:"textEdge",axis:"vertical",coordinate:1100}]);scene=await at(nextRevision);check(scene,"textEdge","panel","note",1);
    assert.equal(scene.connectors.find(e=>e.id==="imageEdge").labelLayout.originalText,"Image link");assert.equal(scene.connectors.find(e=>e.id==="frameEdge").labelLayout.originalText,"Frame link");assert.equal(scene.connectors.find(e=>e.id==="textEdge").labelLayout.originalText,"Measured link");
    await submit([{type:"set_lock",ids:["textEdge"],locked:true}]);await at(nextRevision);const locked=await get();
    await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify([{type:"move",id:"note",x:1210,y:540}]))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');await waitForRenderedText(wsUrl,"locked");assert.deepEqual(await get(),locked);await submit([{type:"set_lock",ids:["textEdge"],locked:false}]);await at(nextRevision);
    let pixels=0;for(let i=0;i<25&&pixels<20;i++){pixels=await evaluateInTab(wsUrl,`(()=>{const c=document.querySelector("canvas.excalidraw__canvas.static");if(!c)return 0;const p=c.getContext("2d").getImageData(0,0,c.width,c.height).data;let n=0;for(let i=0;i<p.length;i+=4)if(Math.abs(p[i]-18)<22&&Math.abs(p[i+1]-58)<22&&Math.abs(p[i+2]-188)<22&&p[i+3]>210)n++;return n;})()`);if(pixels<20)await sleep(100);}assert.ok(pixels>=20);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.elbowNonshapeExport=text);return;}return orig.call(this);};})()`);
    const nativeExport=async()=>{await evaluateInTab(wsUrl,'window.elbowNonshapeExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');let text;for(let i=0;i<30&&!text;i++){text=await evaluateInTab(wsUrl,'window.elbowNonshapeExport??null');if(!text)await sleep(100);}assert.ok(text);return text;};
    const source=await nativeExport(),doc=JSON.parse(source);await evaluateInTab(wsUrl,`(()=>{import("@excalidraw/excalidraw").then(m=>m.loadFromBlob(new Blob([window.elbowNonshapeExport],{type:"application/vnd.excalidraw+json"}),null,null)).then(d=>window.elbowNonshapeReopen=d.elements).catch(e=>window.elbowNonshapeReopen={error:e.message});})()`);let reopened;for(let i=0;i<30&&!reopened;i++){reopened=await evaluateInTab(wsUrl,'window.elbowNonshapeReopen??null');if(!reopened)await sleep(100);}assert.ok(reopened&&!reopened.error);for(const id of ["imageEdge","frameEdge","textEdge"]){const a=doc.elements.find(e=>e.id===id),b=reopened.find(e=>e.id===id);assert.deepEqual([b.startBinding.elementId,b.endBinding.elementId,b.fixedSegments.length],[a.startBinding.elementId,a.endBinding.elementId,a.fixedSegments.length]);assert.equal(b.elbowed,true);}
    const choose=async(document,expected="Document preview ready.")=>{await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(JSON.stringify(document))}],"synthetic-nonshape-elbow.excalidraw",{type:"application/vnd.excalidraw+json"});const input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,expected);return expected==="Document preview ready."?evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#document-preview").textContent)'):null;};
    await submit([{type:"release_elbow_lane",id:"imageEdge"},{type:"release_elbow_lane",id:"frameEdge"}]);scene=await at(nextRevision);check(scene,"imageEdge",photo,"node",0);check(scene,"frameEdge","node","panel",0);
    await submit([{type:"release_elbow_lane",id:"textEdge"}]);check(await at(nextRevision),"textEdge","panel","note",0);const autoDoc=JSON.parse(await nativeExport()),autoBefore=await get();const autoPreview=await choose(autoDoc);assert.equal(autoPreview.replace.ready,true);assert.deepEqual(await get(),autoBefore);
    const wrong=structuredClone(autoDoc);wrong.elements.find(e=>e.id==="textEdge").startBinding.fixedPoint[0]+=.2;await choose(wrong,"Native fixed point does not match the supported endpoint geometry.");assert.deepEqual(await get(),autoBefore);
    await submit([{type:"undo"}]);await submit([{type:"undo"}]);check(await at(nextRevision),"textEdge","panel","note",1);
    const before=await get(),preview=await choose(doc);assert.equal(preview.replace.ready,true);assert.deepEqual(await get(),before);await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;const replaced=await at(nextRevision);check(replaced,"imageEdge",photo,"node",1);check(replaced,"frameEdge","node","panel",3);check(replaced,"textEdge","panel","note",1);
    const reexported=await nativeExport(),again=JSON.parse(reexported);for(const id of ["imageEdge","frameEdge","textEdge"]){const a=doc.elements.find(e=>e.id===id),b=again.elements.find(e=>e.id===id);for(const k of ["x","y","points","startBinding","endBinding","fixedSegments"])assert.deepEqual(a[k],b[k],id+" "+k);const al=doc.elements.find(e=>e.containerId===id),bl=again.elements.find(e=>e.containerId===id);for(const k of ["x","y","width","height","text","originalText"])assert.deepEqual(al[k],bl[k],id+" label "+k);}
    const shifted=structuredClone(doc);for(const e of shifted.elements){e.x+=3000;e.y+=2000;}const stage=await choose(shifted);assert.equal(stage.merge.ready,true);const map=Object.fromEntries(stage.merge.idMap.elements.map(e=>[e.source,e.id]));assert.notEqual(map.note,"note");await waitForEnabled(wsUrl,"#merge-local-document");await evaluateInTab(wsUrl,'document.querySelector("#merge-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;const merged=await at(nextRevision);check(merged,map.imageEdge,map[photo],map.node,1);check(merged,map.frameEdge,map.node,map.panel,3);check(merged,map.textEdge,map.panel,map.note,1);
    if(process.env.AUTOPRESO_NONSHAPE_ELBOW_FIXTURE_DIR){await writeFile(path.join(process.env.AUTOPRESO_NONSHAPE_ELBOW_FIXTURE_DIR,"source-nonshape-elbow.excalidraw"),source);await writeFile(path.join(process.env.AUTOPRESO_NONSHAPE_ELBOW_FIXTURE_DIR,"reexport-nonshape-elbow.excalidraw"),reexported);await writeFile(path.join(process.env.AUTOPRESO_NONSHAPE_ELBOW_FIXTURE_DIR,"merge-nonshape-elbow.excalidraw"),await nativeExport());await writeFile(path.join(process.env.AUTOPRESO_NONSHAPE_ELBOW_FIXTURE_DIR,"automatic-nonshape-elbow.excalidraw"),JSON.stringify(autoDoc));}
    console.log("NONSHAPE ELBOW native measured image/frame/auto-size and fixed-width text reciprocal bindings, manual 1/3/29 lanes, rotated endpoint changes, logical/visible route, label and native replace/reexport/remap; stroke pixels="+pixels);assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(nonshapeMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    // The actual pinned converter cannot directly construct image/frame
    // endpoint bindings from ID skeletons. Native UI typeChecks allows them;
    // test the failing public conversion route, then the supported adapter.
    await evaluateInTab(wsUrl,`(()=>{import("@excalidraw/excalidraw").then(m=>{const out={};for(const kind of ["image","frame","text"]){try{const t={id:"target",type:kind,x:20,y:20,width:100,height:100,...(kind==="frame"?{name:"F",children:[]}:kind==="text"?{text:"Note",fontSize:20}:{fileId:"synthetic",status:"saved",scale:[1,1]})},b={type:"rectangle",id:"box",x:340,y:20,width:100,height:100};const scene=m.convertToExcalidrawElements([t,b,{type:"arrow",id:"arrow",x:128,y:70,points:[[0,0],[204,0]],start:{id:"target",x:20,y:20},end:{id:"box"}}],{regenerateIds:false});const a=scene.find(e=>e.id==="arrow"),p=scene.find(e=>e.id==="target");out[kind]={start:a?.startBinding?.elementId??null,reciprocal:p?.boundElements?.some(e=>e.id==="arrow")??false,x:p?.x,y:p?.y,width:p?.width,height:p?.height};}catch(err){out[kind]={error:String(err.message)};}}window.nativeBindingProbe=out;})})()`);
    let probe;for(let i=0;i<30&&!probe;i++){probe=await evaluateInTab(wsUrl,'window.nativeBindingProbe??null');if(!probe)await sleep(100);}
    assert.ok(probe);assert.ok(probe.image.error||probe.image.start!=="target");assert.ok(probe.frame.error||probe.frame.start!=="target");
    console.log("PINNED NATIVE DIRECT BINDING PROBE "+JSON.stringify(probe));
    await submit([{type:"add_shape",kind:"rectangle",id:"node",label:"N",x:360,y:20,width:100,height:100},
      {type:"add_frame",id:"panel",name:"Panel",x:700,y:0,width:180,height:140,ids:[]}]);await at(1);
    await evaluateInTab(wsUrl,`(()=>{const c=document.createElement("canvas");c.width=32;c.height=24;const ctx=c.getContext("2d");ctx.fillStyle="#ff0000";ctx.fillRect(0,0,32,24);const f=new File([Uint8Array.from(atob(c.toDataURL("image/png").split(",")[1]),x=>x.charCodeAt(0))],"synthetic-endpoint.png",{type:"image/png"});const input=document.querySelector("#local-image-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#insert-local-image");await evaluateInTab(wsUrl,'document.querySelector("#insert-local-image").click()');await waitForRenderedText(wsUrl,"Image accepted; inspect the native canvas");nextRevision++;
    const withImage=await at(2),photo=withImage.images[0].id;
    await submit([{type:"move",id:photo,x:20,y:20},{type:"resize",id:photo,width:100,height:100},{type:"connect",id:"imageEdge",from:photo,to:"node",style:{strokeColor:"#123abc",strokeWidth:4},heads:{end:"triangle"}},
      {type:"connect",id:"frameEdge",from:"node",to:"panel",style:{strokeColor:"#123abc",strokeWidth:4}},{type:"set_label",id:"imageEdge",label:"Image link"},{type:"set_label",id:"frameEdge",label:"Frame link"}]);
    const first=await at(3),check=scene=>{
      assert.equal(scene.matches,true);
      const im=scene.images.find(e=>e.id===photo),fr=scene.frames.find(e=>e.id==="panel"),box=scene.boxes.find(e=>e.id==="node");
      assert.deepEqual(im.boundArrows,["imageEdge"]);assert.deepEqual(fr.boundArrows,["frameEdge"]);assert.deepEqual(new Set(box.boundArrows),new Set(["imageEdge","frameEdge"]));
      const [a,b]=scene.connectors;assert.deepEqual([a.from,a.to,b.from,b.to],[photo,"node","node","panel"]);assert.equal(a.elbowed,false);assert.equal(b.elbowed,false);assert.equal(a.endArrowhead,"triangle");assert.equal(im.assetMatched,true);assert.equal(a.labelLayout.originalText,"Image link");assert.equal(b.labelLayout.originalText,"Frame link");
      return [a,b];
    };
    const firstEdges=check(first);
    await submit([{type:"move",id:photo,x:40,y:50},{type:"resize",id:photo,width:120,height:100},{type:"move",id:"panel",x:740,y:20},{type:"resize",id:"panel",width:200,height:160}]);
    const moved=await at(4),movedEdges=check(moved);assert.notDeepEqual(movedEdges.map(e=>[e.x,e.y,e.points]),firstEdges.map(e=>[e.x,e.y,e.points]));
    await submit([{type:"undo"}]);check(await at(5));await submit([{type:"redo"}]);check(await at(6));
    let pixels=0;for(let i=0;i<20&&pixels<20;i++){pixels=await evaluateInTab(wsUrl,`(()=>{const c=document.querySelector("canvas.excalidraw__canvas.static");if(!c)return 0;const p=c.getContext("2d").getImageData(0,0,c.width,c.height).data;let n=0;for(let i=0;i<p.length;i+=4)if(Math.abs(p[i]-18)<22&&Math.abs(p[i+1]-58)<22&&Math.abs(p[i+2]-188)<22&&p[i+3]>210)n++;return n;})()`);if(pixels<20)await sleep(100);}assert.ok(pixels>=20);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.nonShapeExport=text);return;}return orig.call(this);};})()`);
    const nativeExport=async()=>{await evaluateInTab(wsUrl,'window.nonShapeExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');let text;for(let i=0;i<30&&!text;i++){text=await evaluateInTab(wsUrl,'window.nonShapeExport??null');if(!text)await sleep(100);}assert.ok(text);return text;};
    const source=await nativeExport(),doc=JSON.parse(source);
    const checkDoc=d=>{for(const [id,a,b] of [["imageEdge",photo,"node"],["frameEdge","node","panel"]]){const e=d.elements.find(e=>e.id===id);assert.deepEqual([e.startBinding.elementId,e.endBinding.elementId],[a,b]);assert.ok(d.elements.find(e=>e.id===a).boundElements.some(x=>x.id===id));assert.ok(d.elements.find(e=>e.id===b).boundElements.some(x=>x.id===id));const label=d.elements.find(e=>e.containerId===id);assert.ok(label&&label.originalText===(id==="imageEdge"?"Image link":"Frame link"));assert.ok(e.boundElements.some(x=>x.id===label.id));}};
    checkDoc(doc);
    await evaluateInTab(wsUrl,`(()=>{import("@excalidraw/excalidraw").then(m=>m.loadFromBlob(new Blob([window.nonShapeExport],{type:"application/vnd.excalidraw+json"}),null,null)).then(d=>window.nativeBindingReopen=d.elements.map(e=>({id:e.id,type:e.type,startBinding:e.startBinding,endBinding:e.endBinding,boundElements:e.boundElements,containerId:e.containerId,originalText:e.originalText}))).catch(e=>window.nativeBindingReopen={error:e.message});})()`);
    let restored;for(let i=0;i<30&&!restored;i++){restored=await evaluateInTab(wsUrl,'window.nativeBindingReopen??null');if(!restored)await sleep(100);}assert.ok(restored&&!restored.error);checkDoc({elements:restored});
    const get=async()=>await(await fetch(url+"/api/preso/drawing")).json(),before=await get();
    await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(source)}],"synthetic-endpoints.excalidraw",{type:"application/vnd.excalidraw+json"});const input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,"Document preview ready.");
    assert.deepEqual(await get(),before);await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const current=await at(7);check(current);const reexport=await nativeExport(),again=JSON.parse(reexport);checkDoc(again);
    for(const id of ["imageEdge","frameEdge"]){const a=doc.elements.find(e=>e.id===id),b=again.elements.find(e=>e.id===id);for(const k of ["x","y","points","startBinding","endBinding"])assert.deepEqual(a[k],b[k],id+" "+k);}
    if(process.env.AUTOPRESO_STRUCTURE_FIXTURE_DIR){await writeFile(path.join(process.env.AUTOPRESO_STRUCTURE_FIXTURE_DIR,"source-nonshape.excalidraw"),source);await writeFile(path.join(process.env.AUTOPRESO_STRUCTURE_FIXTURE_DIR,"reexport-nonshape.excalidraw"),reexport);}
    console.log("NONSHAPE BINDINGS native image/frame reciprocal endpoints, moved/resized, native reopen and roundtrip; rendered pixels="+pixels);
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(verticesMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const shape=(id,x,y)=>({type:"add_shape",id,kind:"rectangle",x,y,width:140,height:90,label:id.slice(0,4)});
    const arrowPath=(id,points)=>({type:"add_line",id,kind:"arrow",points,heads:{start:"circle",end:"triangle"},style:{strokeColor:"#123abc",strokeWidth:3}});
    await submit([shape("a",20,20),shape("b",320,70),arrowPath("path",[[20,180],[80,220],[130,180]]),{type:"connect",id:"edge",from:"a",to:"b",route:"elbow"},{type:"set_elbow_lane",id:"edge",axis:"vertical",coordinate:240},shape("external",800,20),{type:"connect",id:"outside",from:"b",to:"external"}]);
    const original=await at(1);
    await submit([{type:"set_path_points",id:"path",points:[[30,180],[0,220],[140,240],[180,180]]}]);
    const edited=await at(2),line=edited.paths.find(e=>e.id==="path");
    const vertices=e=>e.points.map(p=>[e.x+p[0],e.y+p[1]]);
    const nearVertices=(actual,expected)=>{assert.equal(actual.length,expected.length);actual.forEach((p,i)=>p.forEach((n,j)=>assert.ok(Math.abs(n-expected[i][j])<=.51)));};
    nearVertices(vertices(line),[[30,180],[0,220],[140,240],[180,180]]);
    assert.deepEqual([line.startArrowhead,line.endArrowhead,line.style.strokeColor,line.style.strokeWidth],["circle","triangle","#123abc",3]);
    await submit([{type:"group",groupId:"inner",ids:["a","b"]},{type:"group",groupId:"outer",ids:["a","b","path"]},{type:"add_frame",id:"panel",name:"Panel",x:-10,y:-10,width:520,height:280,ids:["a","b","path"]}]);const grouped=await at(3);
    const clone={type:"duplicate_structure",items:["panel","edge","path","b","a"].map(id=>({id,newId:"copy_"+id})),groups:["inner","outer"].map(id=>({id,newId:"copy_"+id})),dx:40,dy:500};
    await submit([clone]);const duplicated=await at(4);
    const meta=id=>duplicated.structure.find(e=>e.id===id);
    assert.deepEqual(meta("copy_a").groupIds,["copy_inner","copy_outer"]);
    assert.equal(meta("copy_edge").frameId,"copy_panel");
    assert.equal(meta("copy_a").locked,false);
    assert.deepEqual(duplicated.order.slice(grouped.order.length),["copy_a","copy_b","copy_path","copy_edge","copy_panel"]);
    assert.deepEqual(duplicated.labelStructure.find(e=>e.containerId==="copy_a").groupIds,["copy_inner","copy_outer"]);
    assert.deepEqual(new Set(duplicated.frames.find(e=>e.id==="copy_panel").children),new Set(["copy_a","copy_b","copy_path","copy_edge"]));
    const c=duplicated.connectors.find(e=>e.id==="copy_edge");
    assert.deepEqual([c.from,c.to,c.fixedLane],["copy_a","copy_b",{axis:"vertical",coordinate:280}]);
    assert.ok(duplicated.boxes.find(e=>e.id==="copy_a").boundArrows.includes("copy_edge"));
    assert.equal(duplicated.connectors.filter(e=>e.id==="outside").length,1);
    nearVertices(vertices(duplicated.paths.find(e=>e.id==="copy_path")),[[70,680],[40,720],[180,740],[220,680]]);
    await submit([{type:"undo"}]);assert.deepEqual((await at(5)).order,grouped.order);
    await submit([{type:"redo"}]);assert.deepEqual((await at(6)).structure,duplicated.structure);
    const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
    const beforeInvalid=await get();
    const bad={...clone,items:clone.items.map(i=>({...i,newId:"new_"+i.id})).filter(i=>i.id!=="edge"),groups:clone.groups.map(i=>({...i,newId:"new_"+i.id})),dy:1000};
    await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify([bad]))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');
    await waitForRenderedText(wsUrl,"Structure duplication requires every internal connector map.");
    assert.deepEqual(await get(),beforeInvalid);assert.deepEqual((await at(6)).structure,duplicated.structure);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.structureExport=text);return;}return orig.call(this);};})()`);
    const nativeExport=async()=>{
      await evaluateInTab(wsUrl,'window.structureExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');
      let text;for(let i=0;i<30&&!text;i++){text=await evaluateInTab(wsUrl,'window.structureExport??null');if(!text)await sleep(100);}assert.ok(text);return text;
    };
    const exported=await nativeExport(),doc=JSON.parse(exported);
    await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(exported)}],"synthetic-structure.excalidraw",{type:"application/vnd.excalidraw+json"});const input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,"Document preview ready.");
    assert.deepEqual(await get(),beforeInvalid);
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const reopened=await at(7);assert.deepEqual(reopened.structure,duplicated.structure);
    const reexported=JSON.parse(await nativeExport());
    for(const id of ["path","copy_path","copy_edge","copy_a","__label_copy_a","copy_panel"]){const a=doc.elements.find(e=>e.id===id),b=reexported.elements.find(e=>e.id===id);assert.ok(a&&b);for(const key of ["x","y","points","groupIds","frameId","locked","containerId","startBinding","endBinding","fixedSegments"])assert.deepEqual(a[key],b[key],id+" "+key);}
    if(process.env.AUTOPRESO_STRUCTURE_FIXTURE_DIR){await writeFile(path.join(process.env.AUTOPRESO_STRUCTURE_FIXTURE_DIR,"source-structure.excalidraw"),exported);await writeFile(path.join(process.env.AUTOPRESO_STRUCTURE_FIXTURE_DIR,"reexport-structure.excalidraw"),JSON.stringify(reexported));}
    console.log("STRUCTURE VERTICES native original and clone remap, native document roundtrip, undo redo, atomic failure.");
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(fractionalReleaseMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null),get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
    await submit([{type:"add_shape",kind:"rectangle",id:"source",x:0,y:0,width:300,height:180,label:"Note",labelStyle:{fontFamily:2,fontSize:18}},
      {type:"add_shape",kind:"rectangle",id:"target",x:600,y:180,width:160,height:100},{type:"group",groupId:"labelGroup",ids:["source","target"]}]);
    await at(1);await submit([{type:"scale_group",groupId:"labelGroup",factor:1.25}]);const scaled=await at(2);assert.equal(scaled.boxes.find(e=>e.id==="source").labelStyle.fontSize,22.5);
    await submit([{type:"ungroup",groupId:"labelGroup"}]);await at(3);await submit([{type:"unbind_label",id:"source",newId:"note"}]);const released=await at(4);assert.equal(released.texts.find(e=>e.id==="note").style.fontSize,22.5);
    await submit([{type:"connect",id:"edge",from:"note",to:"target"}]);const bound=await at(5),old=bound.texts.find(e=>e.id==="note");assert.equal(old.style.fontSize,22.5);assert.deepEqual(old.boundArrows,["edge"]);
    await submit([{type:"set_text",id:"note",text:"Longer derived text"}]);const edited=await at(6),note=edited.texts.find(e=>e.id==="note"),edge=edited.connectors.find(e=>e.id==="edge");
    assert.equal(note.style.fontSize,22.5);assert.equal(note.text,"Longer derived text");assert.notEqual(note.width,old.width);assert.deepEqual(note.boundArrows,["edge"]);assert.deepEqual([edge.from,edge.to],["note","target"]);assert.deepEqual((await get()).elements.find(e=>e.id==="edge").textEndpointDimensions,{note:{width:note.width,height:note.height}});
    await submit([{type:"undo"}]);assert.deepEqual((await at(7)).texts,bound.texts);await submit([{type:"redo"}]);assert.deepEqual((await at(8)).texts,edited.texts);
    console.log("DERIVED FRACTIONAL TEXT native release22.5, bound connector, content edit actual dimensions "+JSON.stringify({before:old.width,after:note.width,height:note.height,font:note.style.fontSize}));assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(unbindLayerMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    await submit([{type:"add_shape",kind:"rectangle",id:"back",x:0,y:0,width:320,height:200,label:"LAYER",labelStyle:{fontFamily:2,fontSize:24,strokeColor:"#0022cc"},style:{strokeColor:"#808080",backgroundColor:"#eeeeee",fillStyle:"solid",roughness:0}},
      {type:"add_shape",kind:"rectangle",id:"front",x:90,y:50,width:150,height:100,allowOverlap:true,style:{strokeColor:"#ee5500",backgroundColor:"#ee5500",fillStyle:"solid",roughness:0}},
      {type:"add_frame",id:"panel",name:"Panel",x:-60,y:-60,width:460,height:340,ids:["back","front"]}]);
    const before=await at(1);assert.deepEqual(before.order,["back","front","panel"]);assert.equal(before.labelOrder,true);
    async function pixels(visible){
      let receipt;for(let i=0;i<25;i++){
        receipt=await evaluateInTab(wsUrl,`(()=>{const c=document.querySelector("canvas.excalidraw__canvas.static");if(!c)return null;const d=c.getContext("2d").getImageData(0,0,c.width,c.height).data;let orange=0,blue=0;for(let i=0;i<d.length;i+=4){if(d[i]>190&&Math.abs(d[i+1]-85)<25&&d[i+2]<30&&d[i+3]>220)orange++;if(d[i]<30&&Math.abs(d[i+1]-34)<25&&Math.abs(d[i+2]-204)<25&&d[i+3]>220)blue++;}return {orange,blue};})()`);
        if(receipt?.orange>100&&(visible?receipt.blue>10:receipt.blue===0))return receipt;await sleep(100);
      }throw new Error("Unexpected native paint evidence "+JSON.stringify({visible,receipt}));
    }
    const hiddenBound=await pixels(false);
    await submit([{type:"unbind_label",id:"back",newId:"note"}]);const released=await at(2);assert.deepEqual(released.order,["back","note","front","panel"]);assert.deepEqual(released.frames.find(e=>e.id==="panel").children,["back","note","front"]);assert.equal(released.structure.find(e=>e.id==="note").frameId,"panel");const hiddenReleased=await pixels(false);
    await submit([{type:"set_layer",ids:["note"],position:"front"}]);const raised=await at(3);assert.equal(raised.order.at(-1),"note");const foreground=await pixels(true);
    await submit([{type:"undo"}]);assert.deepEqual((await at(4)).order,released.order);const undone=await pixels(false);
    await submit([{type:"undo"}]);const rebound=await at(5);assert.deepEqual(rebound.order,before.order);assert.equal(rebound.labelOrder,true);await pixels(false);
    await submit([{type:"redo"}]);assert.deepEqual((await at(6)).order,released.order);await pixels(false);
    await submit([{type:"redo"}]);assert.equal((await at(7)).order.at(-1),"note");const redone=await pixels(true);
    console.log("UNBIND LABEL PAINT native frame closure and foreground occlusion "+JSON.stringify({hiddenBound,hiddenReleased,foreground,undone,redone}));
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(boundDuplicateMode){
    const at=r=>waitForNativeDrawing(wsUrl,r,null,null);
    const by=(sum,id)=>sum.texts.find(e=>e.id===id),edge=(sum,id)=>sum.connectors.find(e=>e.id===id);
    const cloneMap=(ids,prefix)=>ids.map(id=>({id,newId:prefix+id}));
    await submit([{type:"add_text",id:"auto",x:0,y:0,text:"Native endpoint",typography:{fontSize:20,fontFamily:2,textAlign:"center"}},
      {type:"add_text",id:"edgeNote",x:200,y:250,text:"Measured link",typography:{fontSize:18,fontFamily:2,strokeColor:"#345688"}},
      {type:"add_box",id:"external",x:950,y:0,width:180,height:90,label:"External"}]);
    await submit([{type:"add_text",id:"fixed",x:450,y:0,text:"Fixed endpoint preserves wrapped text",fixedWidth:140,typography:{fontFamily:5,fontSize:20}}]);
    await submit([{type:"connect",id:"internal",from:"auto",to:"fixed"}]);await submit([{type:"bind_text",id:"internal",textId:"edgeNote"}]);
    await submit([{type:"connect",id:"outside",from:"fixed",to:"external"}]);
    const original=await at(5);assert.equal(edge(original,"internal").labelId,"edgeNote");
    const simpleOp={type:"duplicate",items:cloneMap(["auto","fixed","internal"],"simple_"),dx:0,dy:500};
    await submit([simpleOp]);const simple=await at(6);
    const sourceGeometry=(t)=>[t.width,t.height,t.text,t.originalText,t.style,t.autoResize];
    const check=(sum,prefix,frameId=null)=>{
      const a=by(sum,prefix+"auto"),b=by(sum,prefix+"fixed"),e=edge(sum,prefix+"internal");
      assert.deepEqual(sourceGeometry(a),sourceGeometry(by(original,"auto")));assert.deepEqual(sourceGeometry(b),sourceGeometry(by(original,"fixed")));
      assert.deepEqual([e.from,e.to],[a.id,b.id]);assert.equal(e.labelId,"__label_"+e.id);assert.equal(e.label,"Measured link");
      assert.ok(a.boundArrows.includes(e.id)&&b.boundArrows.includes(e.id));
      assert.equal(edge(sum,prefix+"outside"),undefined);
      assert.equal(edge(sum,"outside").from,"fixed");assert.equal(edge(sum,"internal").labelId,"edgeNote");
      if(frameId){assert.deepEqual(new Set(sum.frames.find(f=>f.id===frameId).children),new Set([a.id,b.id,e.id]));assert.equal(sum.structure.find(s=>s.id===e.id).frameId,frameId);}
      return [a,b,e];
    };
    check(simple,"simple_");
    assert.deepEqual(new Set(simple.measuredText.ids),new Set(["auto","fixed","simple_auto","simple_fixed"]));
    await submit([{type:"group",groupId:"g",ids:["auto","fixed"]},{type:"add_frame",id:"frame",name:"Source group",x:-60,y:-60,width:760,height:300,ids:["auto","fixed"]}]);
    const structureOp={type:"duplicate_structure",items:cloneMap(["auto","fixed","internal","frame"],"struct_"),groups:[{id:"g",newId:"struct_g"}],dx:0,dy:1000};
    await submit([structureOp]);const structured=await at(8);check(structured,"simple_");check(structured,"struct_","struct_frame");
    assert.deepEqual(new Set(structured.measuredText.ids),new Set(["auto","fixed","struct_auto","struct_fixed"]));
    assert.deepEqual(structured.structure.find(e=>e.id==="struct_auto").groupIds,["struct_g"]);
    const before=await (await fetch(url+"/api/preso/drawing")).json();
    const bad={...structureOp,items:structureOp.items.map(i=>({...i,newId:i.id==="fixed"?"simple_fixed":"bad_"+i.id})),groups:[{id:"g",newId:"bad_g"}]};
    await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify([bad]))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');await waitForRenderedText(wsUrl,"Duplicate element and group target IDs must be unique and unused");
    assert.deepEqual(await(await fetch(url+"/api/preso/drawing")).json(),before);
    await submit([{type:"undo"}]);assert.equal(edge(await at(9),"struct_internal"),undefined);await submit([{type:"redo"}]);const redone=await at(10);check(redone,"struct_","struct_frame");
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");check(await at(10),"struct_","struct_frame");
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.cloneTextExport=text);return;}return orig.call(this);};})()`);
    const exportNative=async()=>{await evaluateInTab(wsUrl,'window.cloneTextExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');let text;for(let i=0;i<30&&!text;i++){text=await evaluateInTab(wsUrl,'window.cloneTextExport??null');if(!text)await sleep(100);}assert.ok(text);return JSON.parse(text);};
    const source=await exportNative();
    const choose=async(doc)=>{
      await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(JSON.stringify(doc))}],"synthetic-clone-text.excalidraw",{type:"application/vnd.excalidraw+json"});const input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
      await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,"Document preview ready.");return evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#document-preview").textContent)');
    };
    const preview=await choose(source);assert.equal(preview.replace.ready,true);
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const replaced=await at(11);check(replaced,"simple_");check(replaced,"struct_","struct_frame");
    const reexport=await exportNative();
    for(const id of ["internal","simple_internal","struct_internal"]){
      const s=source.elements.find(e=>e.id===id),n=reexport.elements.find(e=>e.id===id),sl=source.elements.find(e=>e.containerId===id),nl=reexport.elements.find(e=>e.containerId===id);
      assert.deepEqual([n.x,n.y,n.points,n.startBinding,n.endBinding],[s.x,s.y,s.points,s.startBinding,s.endBinding]);assert.deepEqual([nl.id,nl.originalText,nl.x,nl.y],[sl.id,sl.originalText,sl.x,sl.y]);
    }
    for(const id of ["auto","fixed","simple_auto","simple_fixed","struct_auto","struct_fixed"]){
      const s=source.elements.find(t=>t.id===id),n=reexport.elements.find(t=>t.id===id);
      for(const k of ["x","y","width","height","text","originalText","fontSize","fontFamily","textAlign","autoResize"])assert.deepEqual(n[k],s[k],id+" "+k);
    }
    // An independent current drawing with deliberate safe-ID collisions:
    // merge must remap both incoming standalone endpoint and original label ID.
    await evaluateInTab(wsUrl,'document.querySelector(".reset-session").click()');await waitForRenderedText(wsUrl,"Click again");
    await evaluateInTab(wsUrl,'document.querySelector(".reset-session").click()');await at(0);nextRevision=0;
    const collision=[{type:"add_box",id:"auto",label:"Existing",x:-1000,y:-600,width:180,height:90},{type:"add_text",id:"edgeNote",text:"Existing note",x:-1000,y:-400}];
    await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify(collision))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');await waitForRenderedText(wsUrl,"Drawing batch applied.");await at(1);nextRevision=1;
    const mergePreview=await choose(source);assert.equal(mergePreview.merge.ready,true);
    const ids=Object.fromEntries(mergePreview.merge.idMap.elements.map(m=>[m.source,m.id])),labels=Object.fromEntries(mergePreview.merge.idMap.labels.map(m=>[m.source,m.id]));
    assert.notEqual(ids.auto,"auto");assert.notEqual(labels.edgeNote,"edgeNote");
    await waitForEnabled(wsUrl,"#merge-local-document");await evaluateInTab(wsUrl,'document.querySelector("#merge-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const merged=await at(2);assert.equal(merged.boxes.find(e=>e.id==="auto").x,-1000);assert.equal(by(merged,"edgeNote").text,"Existing note");
    assert.equal(edge(merged,ids.internal).from,ids.auto);assert.equal(edge(merged,ids.internal).to,ids.fixed);assert.equal(edge(merged,ids.internal).labelId,labels.edgeNote);
    assert.ok(by(merged,ids.auto).boundArrows.includes(ids.internal));
    assert.equal(edge(merged,ids.struct_internal).from,ids.struct_auto);assert.equal(edge(merged,ids.struct_internal).to,ids.struct_fixed);
    const mergedExport=await exportNative(),mergedEdge=mergedExport.elements.find(e=>e.id===ids.internal);
    assert.deepEqual([mergedEdge.startBinding.elementId,mergedEdge.endBinding.elementId],[ids.auto,ids.fixed]);
    assert.equal(mergedExport.elements.find(e=>e.id===labels.edgeNote).containerId,ids.internal);
    const only={type:"duplicate",items:[{id:ids.auto,newId:"extra_note"}],dx:0,dy:2000};
    await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify([only]))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');await waitForRenderedText(wsUrl,"Drawing batch applied.");const separate=await at(3);
    assert.deepEqual(by(separate,"extra_note").boundArrows,[]);assert.deepEqual(sourceGeometry(by(separate,"extra_note")),sourceGeometry(by(merged,ids.auto)));
    assert.ok(by(separate,ids.auto).boundArrows.includes(ids.internal));assert.equal(edge(separate,ids.internal).from,ids.auto);
    if(process.env.AUTOPRESO_BOUND_DUPLICATE_FIXTURE_OUTPUT)await writeFile(process.env.AUTOPRESO_BOUND_DUPLICATE_FIXTURE_OUTPUT,JSON.stringify({original,simple,structured,redone,preview,replaced,source,reexport,mergePreview,merged,mergedExport,separate},null,2),"utf8");
    console.log("BOUND TEXT CLONE native current/candidate dimensions, source and clone IDs, complete frame/group and label, undo/redo/reconnect, editable source replace/merge/reexport exact.");
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(bindTextMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null),box=(sum,id)=>sum.boxes.find(e=>e.id===id),edge=sum=>sum.connectors.find(e=>e.id==="edge");
    const style={fontFamily:2,fontSize:20,strokeColor:"#225588",opacity:73};
    await submit([{type:"add_shape",kind:"rectangle",id:"a",x:0,y:0,width:310,height:190},
      {type:"add_shape",kind:"rectangle",id:"b",x:680,y:170,width:240,height:180},{type:"connect",id:"edge",from:"a",to:"b"},
      {type:"add_text",id:"note",x:0,y:420,text:"Original standalone note",typography:style},
      {type:"add_text",id:"edgeNote",x:500,y:420,text:"Original arrow note",typography:style}]);
    const start=await at(1);assert.equal(start.texts.length,2);
    await submit([{type:"bind_text",id:"a",textId:"note"},{type:"bind_text",id:"edge",textId:"edgeNote"}]);const bound=await at(2);
    assert.equal(bound.texts.length,0);assert.equal(box(bound,"a").labelId,"note");assert.equal(edge(bound).labelId,"edgeNote");
    assert.equal(box(bound,"a").labelStyle.fontFamily,2);assert.equal(edge(bound).labelStyle.strokeColor,style.strokeColor);
    await submit([{type:"set_label",id:"a",label:"Edited standalone note"},{type:"route_connector",id:"edge",route:"elbow"},{type:"set_elbow_lane",id:"edge",axis:"vertical",coordinate:470},{type:"move",id:"b",x:760,y:230}]);
    const changed=await at(3);assert.equal(box(changed,"a").labelId,"note");assert.equal(edge(changed).labelId,"edgeNote");
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.identityExport=text);return;}return orig.call(this);};})()`);
    const exportNative=async()=>{await evaluateInTab(wsUrl,'window.identityExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');let text;for(let i=0;i<30&&!text;i++){text=await evaluateInTab(wsUrl,'window.identityExport??null');if(!text)await sleep(100);}assert.ok(text);return text;};
    const original=JSON.parse(await exportNative());
    for(const [id,parent] of [["note","a"],["edgeNote","edge"]]){
      const n=original.elements.find(e=>e.id===id);assert.equal(n.containerId,parent);assert.ok(original.elements.find(e=>e.id===parent).boundElements.some(b=>b.id===id&&b.type==="text"));
    }
    const choose=async(doc)=>{
      await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(JSON.stringify(doc))}],"synthetic-identity.excalidraw",{type:"application/vnd.excalidraw+json"});const input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
      await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,"Document preview ready.");return evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#document-preview").textContent)');
    };
    const preview=await choose(original);assert.ok(preview.replace.idMap.labels.some(m=>m.source==="note"&&m.id==="note"));assert.ok(preview.replace.idMap.labels.some(m=>m.source==="edgeNote"&&m.id==="edgeNote"));
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const restored=await at(4);assert.equal(box(restored,"a").labelId,"note");assert.equal(edge(restored).labelId,"edgeNote");
    const get=async()=>await(await fetch(url+"/api/preso/drawing")).json(),before=await get();
    await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify([{type:"unbind_label",id:"a",newId:"wrong"}]))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');await waitForRenderedText(wsUrl,"Unbind restores the original standalone text ID");assert.deepEqual(await get(),before);
    await submit([{type:"unbind_label",id:"a"}]);const released=await at(5),n=released.texts.find(e=>e.id==="note");
    assert.equal(box(released,"a").label,null);assert.deepEqual([n.x,n.y],[box(restored,"a").labelLayout.x,box(restored,"a").labelLayout.y]);assert.equal(n.text,"Edited standalone note");assert.equal(n.style.strokeColor,style.strokeColor);
    await submit([{type:"unbind_label",id:"edge"}]);const both=await at(6),m=both.texts.find(e=>e.id==="edgeNote");
    assert.equal(edge(both).label,undefined);assert.deepEqual([m.x,m.y],[edge(restored).labelLayout.x,edge(restored).labelLayout.y]);assert.equal(m.text,"Original arrow note");assert.equal(m.style.fontFamily,2);
    const unboundExport=JSON.parse(await exportNative());
    for(const [id,observed] of [["note",n],["edgeNote",m]]){const t=unboundExport.elements.find(e=>e.id===id);assert.ok(!t.containerId);assert.deepEqual([t.x,t.y,t.text,t.fontFamily],[observed.x,observed.y,observed.text,2]);}
    await evaluateInTab(wsUrl,`(()=>{import("@excalidraw/excalidraw").then(m=>m.loadFromBlob(new Blob([window.identityExport],{type:"application/vnd.excalidraw+json"}),null,null)).then(d=>window.identityReopen=d.elements).catch(e=>window.identityReopen={error:e.message});})()`);
    let nativeReopen;for(let i=0;i<30&&!nativeReopen;i++){nativeReopen=await evaluateInTab(wsUrl,'window.identityReopen??null');if(!nativeReopen)await sleep(100);}assert.ok(nativeReopen&&!nativeReopen.error);
    for(const id of ["note","edgeNote"]){const t=nativeReopen.find(e=>e.id===id),u=unboundExport.elements.find(e=>e.id===id);assert.deepEqual([t.x,t.y,t.text,t.containerId],[u.x,u.y,u.text,u.containerId]);}
    const releasedBefore=await get(),releasedPreview=await choose(unboundExport);assert.equal(releasedPreview.replace.ready,true);assert.deepEqual(await get(),releasedBefore);
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const typedReopened=await at(7);assert.deepEqual(typedReopened.texts,both.texts);
    const releasedReexport=JSON.parse(await exportNative());for(const id of ["note","edgeNote"]){const a=unboundExport.elements.find(e=>e.id===id),b=releasedReexport.elements.find(e=>e.id===id);for(const key of ["x","y","width","height","text","containerId","fontSize","fontFamily"])assert.deepEqual(a[key],b[key],key);}
    await submit([{type:"bind_text",id:"a",textId:"note"},{type:"bind_text",id:"edge",textId:"edgeNote"}]);const rebound=await at(8);assert.equal(box(rebound,"a").labelId,"note");assert.equal(edge(rebound).labelId,"edgeNote");assert.equal(rebound.texts.length,0);
    await submit([{type:"undo"}]);const undone=await at(9);assert.deepEqual(undone.texts,both.texts);
    if(process.env.AUTOPRESO_BIND_TEXT_FIXTURE_OUTPUT)await writeFile(process.env.AUTOPRESO_BIND_TEXT_FIXTURE_OUTPUT,JSON.stringify({start,bound,changed,preview,restored,released,both,rebound,undone,original,unboundExport,nativeReopen,releasedPreview,typedReopened,releasedReexport},null,2),"utf8");
    console.log("BIND TEXT native original identity survives shape/arrow bind, reroute, source import, measured unbind, native and typed released file reopen, rebind and undo.");
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(curvedLabelMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const box=(id,x,y)=>({type:"add_box",id,label:id,x,y,width:180,height:90});
    const curve=(summary)=>summary.paths.find(e=>e.id==="curve");
    const edge=(summary,id)=>summary.connectors.find(e=>e.id===id);
    const set=(id,label)=>({type:"set_label",id,label,labelStyle:{fontFamily:2,fontSize:20,strokeColor:"#2f4f7f"}});
    const route=[{axis:"vertical",coordinate:240},{axis:"horizontal",coordinate:-80},{axis:"vertical",coordinate:520}];
    await submit([box("a",0,0),box("b",1000,300),
      {type:"connect",id:"multi",from:"a",to:"b",route:"elbow"},{type:"set_elbow_route",id:"multi",lanes:route},set("multi","Multilane label"),
      {type:"add_frame",id:"panel",name:"Panel",x:1300,y:100,width:220,height:160,ids:[]},box("node",1820,100),
      {type:"connect",id:"frameEdge",from:"panel",to:"node"},set("frameEdge","Panel link"),
      {type:"add_line",kind:"arrow",id:"curve",points:[[0,650],[100,710],[420,850],[480,620]],style:{roundness:"round",roughness:2,strokeColor:"#345678"}},set("curve","A native curved arrow label")]);
    const first=await at(1);assert.equal(first.matches,true);
    const initial=curve(first),middle=[(initial.points[1][0]+initial.points[2][0])/2+initial.x,(initial.points[1][1]+initial.points[2][1])/2+initial.y];
    const center=e=>[e.labelLayout.x+e.labelLayout.width/2,e.labelLayout.y+e.labelLayout.height/2];
    assert.equal(initial.labelLayout.originalText,"A native curved arrow label");
    assert.ok(Math.hypot(center(initial)[0]-middle[0],center(initial)[1]-middle[1])>.5,"Curved native midpoint must not be replaced with arithmetic midpoint.");
    assert.equal(edge(first,"multi").labelLayout.originalText,"Multilane label");assert.equal(edge(first,"multi").fixedSegments.length,3);
    assert.equal(edge(first,"frameEdge").from,"panel");assert.equal(edge(first,"frameEdge").labelLayout.originalText,"Panel link");
    await submit([{type:"set_path_points",id:"curve",points:[[0,650],[120,740],[420,920],[510,630]]},{type:"move",id:"b",x:1080,y:330},{type:"move",id:"panel",x:1400,y:140}]);
    const changed=await at(2);assert.notDeepEqual(center(curve(changed)),center(initial));
    assert.equal(edge(changed,"multi").fixedSegments.length,3);assert.equal(edge(changed,"frameEdge").from,"panel");
    await submit([{type:"move",id:"curve",x:80,y:690}]);const moved=await at(3);
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");
    const reloaded=await at(3);assert.deepEqual(curve(reloaded).labelLayout,curve(moved).labelLayout);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.curveLabelExport=text);return;}return orig.call(this);};})()`);
    const exportNative=async()=>{await evaluateInTab(wsUrl,'window.curveLabelExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');let text;for(let i=0;i<30&&!text;i++){text=await evaluateInTab(wsUrl,'window.curveLabelExport??null');if(!text)await sleep(100);}assert.ok(text);return text;};
    const original=JSON.parse(await exportNative()),sourceArrow=original.elements.find(e=>e.id==="curve"),sourceLabel=original.elements.find(e=>e.containerId==="curve");
    assert.ok(Number.isInteger(sourceArrow.seed)&&sourceArrow.seed>0);
    const choose=async(doc)=>{
      await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(JSON.stringify(doc))}],"synthetic-curve.excalidraw",{type:"application/vnd.excalidraw+json"});const input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
      await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,"Document preview ready.");return evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#document-preview").textContent)');
    };
    const confirm=async()=>{await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;};
    const selected=await choose(original);assert.equal(selected.replace.ready,true);assert.deepEqual(selected.replace.sourceCurveLabels,[{id:"curve",labelId:"__label_curve",seed:sourceArrow.seed,x:sourceLabel.x,y:sourceLabel.y,width:sourceLabel.width,height:sourceLabel.height}]);await confirm();
    const restored=await at(4);assert.equal(restored.sourceCurveLabelsMatched,true);assert.deepEqual(curve(restored).labelLayout,curve(reloaded).labelLayout);
    const again=JSON.parse(await exportNative()),againArrow=again.elements.find(e=>e.id==="curve"),againLabel=again.elements.find(e=>e.containerId==="curve");
    assert.equal(againArrow.seed,sourceArrow.seed);assert.deepEqual([againLabel.x,againLabel.y,againLabel.width,againLabel.height,againLabel.originalText],[sourceLabel.x,sourceLabel.y,sourceLabel.width,sourceLabel.height,sourceLabel.originalText]);
    assert.equal(edge(restored,"multi").fixedSegments.length,3);assert.equal(edge(restored,"frameEdge").from,"panel");
    for(const id of ["multi","frameEdge"])assert.deepEqual(edge(restored,id).labelLayout,edge(reloaded,id).labelLayout);
    const invalid=structuredClone(original);invalid.elements.find(e=>e.containerId==="curve").x+=40;
    await choose(invalid);await confirm();
    let rejected;for(let i=0;i<30;i++){rejected=await evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#native-drawing-summary")?.textContent||"null")');if(rejected?.revision===5)break;await sleep(100);}
    assert.equal(rejected.revision,5);assert.equal(rejected.matches,false);assert.equal(rejected.sourceCurveLabelsMatched,false);
    assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").disabled'),true);
    await choose(original);await confirm();assert.equal((await at(6)).sourceCurveLabelsMatched,true);
    if(process.env.AUTOPRESO_CURVED_LABEL_FIXTURE_OUTPUT)await writeFile(process.env.AUTOPRESO_CURVED_LABEL_FIXTURE_OUTPUT,JSON.stringify({first,changed,moved,reloaded,selected,restored,rejected,original,again},null,2),"utf8");
    console.log("CURVED LABEL native Bézier placement, stable seed, advanced multi-lane/frame endpoint labels, reimport and mismatch gate verified.");
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(arrowLabelMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const set=(id,label,labelStyle)=>({type:"set_label",id,label,...(labelStyle?{labelStyle}:{})});
    const edge=(summary,id)=>summary.connectors.find(e=>e.id===id),path=(summary,id)=>summary.paths.find(e=>e.id===id);
    const box=(id,x,y)=>({type:"add_box",id,label:id,x,y,width:180,height:90});
    const style={fontSize:20,fontFamily:2,strokeColor:"#2f4f7f",opacity:80};
    const assertLabel=(e,text)=>{
      assert.equal(e.labelLayout.originalText,text);
      assert.equal(e.labelId,"__label_"+e.id);
      assert.equal(e.labelLayout.verticalAlign,"middle");
      const p=e.points,i=Math.floor(p.length/2),mid=p.length%2?p[i]:[(p[i-1][0]+p[i][0])/2,(p[i-1][1]+p[i][1])/2];
      assert.ok(Math.abs(e.labelLayout.x+e.labelLayout.width/2-e.x-mid[0])<1.1);
      assert.ok(Math.abs(e.labelLayout.y+e.labelLayout.height/2-e.y-mid[1])<1.1);
    };
    await submit([box("a",0,0),box("b",520,170),
      {type:"connect",id:"edge",from:"a",to:"b"},set("edge","Review gate",style),
      {type:"add_line",kind:"arrow",id:"p",points:[[0,430],[150,450],[280,430]]},set("p","Native arrow label"),
      {type:"add_line",kind:"arrow",id:"q",points:[[400,430],[500,450],[600,450],[700,480]]},set("q","A longer native label that wraps when needed")]);
    const first=await at(1);assertLabel(edge(first,"edge"),"Review gate");assertLabel(path(first,"p"),"Native arrow label");assertLabel(path(first,"q"),"A longer native label that wraps when needed");
    await submit([{type:"route_connector",id:"edge",route:"elbow"},{type:"set_elbow_lane",id:"edge",axis:"vertical",coordinate:300},{type:"move",id:"b",x:580,y:200},
      {type:"apply_style_from",sourceId:"edge",ids:["p"]}]);
    const changed=await at(2);assertLabel(edge(changed,"edge"),"Review gate");assertLabel(path(changed,"p"),"Native arrow label");
    assert.deepEqual(path(changed,"p").labelStyle,edge(changed,"edge").labelStyle);
    assert.equal(edge(changed,"edge").fixedLane.coordinate,300);
    await submit([{type:"duplicate",items:[{id:"a",newId:"aa"},{id:"b",newId:"bb"},{id:"edge",newId:"ee"}],dx:0,dy:750}]);
    const dup=await at(3);assertLabel(edge(dup,"ee"),"Review gate");assert.equal(edge(dup,"ee").fixedLane.coordinate,300);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.arrowLabelExport=text);return;}return orig.call(this);};})()`);
    const nativeExport=async()=>{
      await evaluateInTab(wsUrl,'window.arrowLabelExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');
      let text;for(let i=0;i<30&&!text;i++){text=await evaluateInTab(wsUrl,'window.arrowLabelExport??null');if(!text)await sleep(100);}assert.ok(text);return text;
    };
    const exported=await nativeExport();const source=JSON.parse(exported);
    if(process.env.AUTOPRESO_ARROW_LABEL_FIXTURE_OUTPUT)await writeFile(process.env.AUTOPRESO_ARROW_LABEL_FIXTURE_OUTPUT+".before.json",exported,"utf8");
    assert.ok(source.elements.filter(e=>e.containerId).every(e=>!Object.hasOwn(e,"wrap")));
    await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(exported)}],"synthetic-arrow-label.excalidraw",{type:"application/vnd.excalidraw+json"});const input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,"Document preview ready.");
    const chosen=await evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#document-preview").textContent)');
    assert.equal(chosen.replace.ready,true);
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const restored=await at(4);
    for(const id of ["edge","ee"])assertLabel(edge(restored,id),"Review gate");
    assertLabel(path(restored,"p"),"Native arrow label");assertLabel(path(restored,"q"),"A longer native label that wraps when needed");
    const again=JSON.parse(await nativeExport()),layout=e=>[e.x,e.y,e.width,e.height,e.text,e.originalText,e.fontSize,e.fontFamily,e.textAlign,e.verticalAlign,e.strokeColor,e.opacity,e.containerId];
    for(const e of source.elements.filter(e=>e.containerId&&["edge","ee","p","q"].includes(e.containerId)))assert.deepEqual(layout(again.elements.find(n=>n.id===e.id)),layout(e));
    await submit([set("edge",null),{type:"release_elbow_lane",id:"ee"}]);const removed=await at(5);assert.equal(edge(removed,"edge").label,undefined);assertLabel(edge(removed,"ee"),"Review gate");
    if(process.env.AUTOPRESO_ARROW_LABEL_FIXTURE_OUTPUT)await writeFile(process.env.AUTOPRESO_ARROW_LABEL_FIXTURE_OUTPUT,JSON.stringify({first,changed,dup,chosen,restored,removed,exported:source,reexported:again},null,2),"utf8");
    console.log("ARROW LABEL native straight/odd/even/fixed elbow midpoint, copy, duplicate, reimport and release/remove verified.");
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(standaloneStyleMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const request=(sourceId,ids)=>({type:"apply_style_from",sourceId,ids});
    const add=(id,x,y,text,typography={})=>({type:"add_text",id,x,y,text,typography});
    const style5={fontSize:30,fontFamily:5,textAlign:"right",strokeColor:"#123456",opacity:63};
    const style2={fontSize:24,fontFamily:2,textAlign:"center",strokeColor:"#432165",opacity:75};
    await submit([add("style5",0,0,"Different source",style5),add("style2",0,165,"Second source",style2),
      add("plain",0,330,"Default source"),add("auto",350,0,"Keep original\nSecond line",{fontSize:16,fontFamily:2,strokeColor:"#654321"}),
      {type:"add_shape",id:"box",kind:"rectangle",x:660,y:350,width:100,height:80}]);
    await at(1);
    const original="One two three four five six seven";
    await submit([{...add("fixed",350,220,original),fixedWidth:150}]);
    await at(2);
    await submit([{type:"rotate",id:"auto",degrees:15}]);
    const before=await at(3),find=(sum,id)=>sum.texts.find(e=>e.id===id),appearance=e=>Object.fromEntries(Object.keys(style5).map(k=>[k,e.style[k]]));
    await submit([request("style5",["auto","fixed"])]);const mixed=await at(4);
    assert.deepEqual(mixed.measuredText,{ids:["auto","fixed"],matches:true});assert.equal(mixed.fixedTextMatched,true);
    for(const id of ["auto","fixed"]){const old=find(before,id),now=find(mixed,id);assert.deepEqual([now.x,now.y,now.angle],[old.x,old.y,old.angle]);assert.deepEqual(appearance(now),style5);}
    assert.equal(find(mixed,"fixed").width,150);assert.notEqual(find(mixed,"fixed").text,find(before,"fixed").text);
    assert.equal(find(mixed,"auto").text,find(before,"auto").text);assert.notEqual(find(mixed,"auto").height,find(before,"auto").height);
    for(const id of ["style5","style2","plain"])assert.deepEqual(find(mixed,id),find(before,id));
    await submit([request("style2",["auto"])]);const family=await at(5);
    assert.deepEqual(appearance(find(family,"auto")),style2);assert.deepEqual(family.measuredText,{ids:["auto"],matches:true});
    await submit([request("plain",["auto","fixed"])]);const defaults=await at(6);
    for(const id of ["auto","fixed"])assert.deepEqual(appearance(find(defaults,id)),appearance(find(defaults,"plain")));
    assert.deepEqual(defaults.measuredText,{ids:["auto","fixed"],matches:true});assert.equal(defaults.fixedTextMatched,true);
    await submit([{type:"undo"}]);assert.deepEqual((await at(7)).texts,family.texts);
    await submit([{type:"redo"}]);const redone=await at(8);assert.deepEqual(redone.texts,defaults.texts);
    // Mixed selection rejection is atomic; no revision or native display change.
    // Separate font-family fixture covers the now-qualified local font reflow.
    const expectReject=async operation=>{await assert.rejects(()=>submit([operation]));assert.deepEqual((await at(8)).texts,redone.texts);};
    await expectReject(request("style5",["auto","box"]));
    await submit([{type:"connect",id:"textEdge",from:"auto",to:"fixed",route:"straight"}]);
    const bound=await at(9);assert.equal(bound.connectors[0].from,"auto");assert.equal(bound.connectors[0].to,"fixed");
    await submit([request("style5",["auto","fixed"])]);const boundStyled=await at(10);
    assert.deepEqual(boundStyled.measuredText,{ids:["auto","fixed"],matches:true});assert.equal(boundStyled.fixedTextMatched,true);
    assert.deepEqual(boundStyled.connectors.map(e=>[e.id,e.from,e.to]),bound.connectors.map(e=>[e.id,e.from,e.to]));
    for(const id of ["auto","fixed"]){assert.deepEqual(find(boundStyled,id).boundArrows,["textEdge"]);assert.deepEqual(appearance(find(boundStyled,id)),style5);}
    assert.notDeepEqual(boundStyled.connectors[0].points,bound.connectors[0].points);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.standaloneStyleExport=text);return;}return orig.call(this);};})()`);
    await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');
    let exported;for(let i=0;i<30&&!exported;i++){exported=await evaluateInTab(wsUrl,'window.standaloneStyleExport??null');if(!exported)await sleep(100);}assert.ok(exported);
    const native=JSON.parse(exported).elements;
    for(const id of ["auto","fixed"]){const e=native.find(e=>e.id===id),summary=find(boundStyled,id);assert.equal(e.originalText,id==="auto"?"Keep original\nSecond line":original);assert.equal(e.autoResize,id==="auto");assert.deepEqual([e.x,e.y,e.width,e.height,e.angle],[summary.x,summary.y,summary.width,summary.height,summary.angle]);for(const [key,value] of Object.entries(appearance(summary)))assert.equal(e[key],value);}
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");
    const reopened=await at(10);assert.deepEqual(reopened.texts,boundStyled.texts);assert.deepEqual(reopened.connectors,boundStyled.connectors);assert.equal(reopened.fixedTextMatched,true);
    if(process.env.AUTOPRESO_STANDALONE_TEXT_STYLE_FIXTURE_OUTPUT)await writeFile(process.env.AUTOPRESO_STANDALONE_TEXT_STYLE_FIXTURE_OUTPUT,JSON.stringify({before,mixed,family,defaults,redone,bound,boundStyled,reopened,exported:JSON.parse(exported)},null,2),"utf8");
    console.log("STANDALONE STYLE COPY actual source typography, mixed auto/fixed target layout and receipts, font family change, native defaults, source/content/angle/anchor, rejected mixed selection atomicity, editable export, undo/redo/reconnect verified.");
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(styleCopyMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const shape=(id,kind,x,extra={})=>({type:"add_shape",id,kind,x,y:0,width:300,height:240,...extra});
    const visual={strokeColor:"#335599",backgroundColor:"#ddecff",fillStyle:"hachure",strokeStyle:"dashed",strokeWidth:4,roughness:0,opacity:72,roundness:"round"};
    await submit([
      shape("src","rectangle",0,{style:visual,label:"Src",labelStyle:{fontSize:21,fontFamily:2,textAlign:"left",strokeColor:"#112233",opacity:80}}),
      shape("a","diamond",430,{label:"Gate",labelStyle:{fontSize:16,verticalAlign:"bottom",wrap:true}}),
      shape("b","ellipse",860),shape("default","rectangle",1300),
      {type:"connect",id:"bound",from:"a",to:"b"},
      {type:"add_line",kind:"arrow",id:"arrow",points:[[0,400],[100,450],[200,410]],style:{strokeColor:"#6789ab",strokeWidth:5,strokeStyle:"dotted",roughness:2,opacity:68,roundness:"round"},heads:{start:"circle",end:null}},
      {type:"add_line",kind:"line",id:"line",points:[[300,400],[500,400]]},
      {type:"add_freehand",id:"ink",points:[[0,600],[30,610],[60,601]],style:{strokeColor:"#345678",strokeWidth:3,roughness:0,opacity:54}},
      {type:"add_freehand",id:"ink2",points:[[300,600],[330,610],[360,601]]}
    ]);
    const before=await at(1);
    await submit([{type:"apply_style_from",sourceId:"src",ids:["a","b"]},{type:"apply_style_from",sourceId:"arrow",ids:["bound","line"]},{type:"apply_style_from",sourceId:"ink",ids:["ink2"]}]);
    const copied=await at(2);assert.equal(copied.matches,true);
    const box=(sum,id)=>sum.boxes.find(e=>e.id===id),path=(sum,id)=>sum.paths.find(e=>e.id===id),ink=(sum,id)=>sum.inks.find(e=>e.id===id);
    const geometry=e=>[e.x,e.y,e.width,e.height,e.angle],appearance=e=>Object.fromEntries(Object.entries(e.style).filter(([k])=>k!=="roundness"));
    const a=box(copied,"a"),b=box(copied,"b"),src=box(copied,"src");
    assert.deepEqual(appearance(a),appearance(src));assert.deepEqual(appearance(b),appearance(src));
    assert.deepEqual(a.style.roundness,{type:2});assert.equal(b.style.roundness,null);
    assert.equal(a.label,"Gate");assert.deepEqual(a.labelStyle,src.labelStyle);assert.equal(a.labelLayout.verticalAlign,"bottom");assert.equal(b.label,null);
    for(const id of ["a","b","src"])assert.deepEqual(geometry(box(copied,id)),geometry(box(before,id)));
    const edge=copied.connectors[0],old=before.connectors[0];assert.deepEqual([edge.from,edge.to,edge.x,edge.y,edge.points],[old.from,old.to,old.x,old.y,old.points]);
    assert.equal(edge.startArrowhead,"circle");assert.equal(edge.endArrowhead,null);
    assert.deepEqual(appearance(path(copied,"line")),appearance(path(copied,"arrow")));
    assert.deepEqual(path(copied,"line").points,path(before,"line").points);
    assert.deepEqual(appearance(ink(copied,"ink2")),appearance(ink(copied,"ink")));
    assert.deepEqual(ink(copied,"ink2").points,ink(before,"ink2").points);
    await submit([{type:"apply_style_from",sourceId:"default",ids:["a"]}]);const reset=await at(3);
    assert.deepEqual(box(reset,"a").style,box(reset,"default").style);assert.deepEqual(box(reset,"a").labelStyle,a.labelStyle);assert.equal(box(reset,"a").label,"Gate");
    await submit([{type:"undo"}]);const undone=await at(4);assert.deepEqual(undone.boxes,copied.boxes);
    await submit([{type:"redo"}]);const redone=await at(5);assert.deepEqual(redone.boxes,reset.boxes);
    if(process.env.AUTOPRESO_STYLE_COPY_FIXTURE_OUTPUT)await writeFile(process.env.AUTOPRESO_STYLE_COPY_FIXTURE_OUTPUT,JSON.stringify({before,copied,reset,undone,redone},null,2),"utf8");
    console.log("STYLE COPY native shape/bound label/arrow/line/ink style matches; source/target content and geometry preserved; undo redo exact.");
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(overlapLabelMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    await submit([
      {type:"add_shape",id:"a",kind:"rectangle",x:0,y:0,width:210,height:230,label:"A wrapped native shape label with more words",labelStyle:{fontSize:18,verticalAlign:"bottom",wrap:true},style:{backgroundColor:"#dbeafe",fillStyle:"solid"}},
      {type:"add_shape",id:"b",kind:"ellipse",x:125,y:80,width:230,height:180,label:"Top",labelStyle:{fontSize:18,textAlign:"left",verticalAlign:"top"},allowOverlap:true},
      {type:"add_shape",id:"c",kind:"diamond",x:500,y:0,width:260,height:220,label:"Foot",labelStyle:{fontSize:18,textAlign:"right",verticalAlign:"bottom"}}
    ]);
    const first=await at(1);assert.equal(first.matches,true);
    assert.deepEqual(first.order,["a","b","c"]);
    assert.ok(first.boxes[0].label.includes("\n"));
    assert.equal(first.boxes[0].labelLayout.originalText,"A wrapped native shape label with more words");
    assert.equal(first.boxes[0].labelLayout.verticalAlign,"bottom");
    assert.equal(first.boxes[1].labelLayout.verticalAlign,"top");
    assert.equal(first.boxes[2].labelLayout.verticalAlign,"bottom");
    await submit([{type:"set_layer",ids:["a"],position:"front"}]);
    assert.deepEqual((await at(2)).order,["b","c","a"]);
    await submit([{type:"move",id:"b",x:140,y:90}]);const moved=await at(3);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.overlapExport=text);return;}return orig.call(this);};})()`);
    const nativeExport=async()=>{
      await evaluateInTab(wsUrl,'window.overlapExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');
      let text;for(let i=0;i<30&&!text;i++){text=await evaluateInTab(wsUrl,'window.overlapExport??null');if(!text)await sleep(100);}assert.ok(text);return text;
    };
    const exported=await nativeExport();
    const source=JSON.parse(exported);
    assert.ok(source.elements.every(e=>!Object.hasOwn(e,"overlapWith")&&!Object.hasOwn(e,"wrap")));
    await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(exported)}],"synthetic-overlap.excalidraw",{type:"application/vnd.excalidraw+json"});const input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,"Document preview ready.");
    const chosen=await evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#document-preview").textContent)');
    assert.equal(chosen.replace.ready,true);assert.equal(chosen.merge.ready,false);assert.deepEqual(chosen.replace.overlapPairs,[["b","a"]]);
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const restored=await at(4);assert.deepEqual(restored.boxes,moved.boxes);assert.deepEqual(restored.order,moved.order);
    const again=JSON.parse(await nativeExport());const fields=e=>[e.x,e.y,e.width,e.height,e.text,e.originalText,e.verticalAlign,e.textAlign];
    for(const e of source.elements.filter(e=>e.containerId))assert.deepEqual(fields(again.elements.find(n=>n.id===e.id)),fields(e));
    if(process.env.AUTOPRESO_OVERLAP_FIXTURE_OUTPUT)await writeFile(process.env.AUTOPRESO_OVERLAP_FIXTURE_OUTPUT,JSON.stringify({first,moved,restored,chosen,exported:source,reexported:again},null,2),"utf8");
    console.log("OVERLAP LABEL native roundtrip: pair confirmed, order retained, wrapped text and top/bottom label coordinates preserved.");
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }

  if(scenario==="multilingual-wrap"||scenario==="font-family-wrap"){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null),get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
    await at(0);
    // UI reference uses the pinned native editable component and its actual
    // font manager. Detached public restoration is a separate comparison.
    const nativeSample=(text,width,fontFamily=5)=>nativeWrapReference(wsUrl,text,width,fontFamily);
    const familyMode=scenario==="font-family-wrap";
    /** @type {{id:string,text:string,width:number,fontFamily?:number}[]} */
    const samples=familyMode?[1,2,3,5,6,7,8,9].map(fontFamily=>({id:"font"+fontFamily,text:[1,2,3,9].includes(fontFamily)?"Caf\u00e9  \u0393\u03b5\u03b9\u03ac \u041f\u0440\u0438\u0432\u0435\u0442 native words":fontFamily===6?"Caf\u00e9  \u041f\u0440\u0438\u0432\u0435\u0442 native words":"Caf\u00e9  native width and wrapped words",width:115,fontFamily})):[
      {id:"zh",text:"\u4e2d\u6587\u6d4b\u8bd5\uff0c\u4e2d\u6587\u3002 Native \u4e2d\u6587",width:100},
      {id:"jp",text:"\u3053\u3093\u306b\u3061\u306f\u3002 \u30ab\u30bf\u30ab\u30ca",width:100},
      {id:"ko",text:"\ud55c\uae00 \ud55c\uae00 \ud55c\uae00 \ud55c\uae00",width:80},
      {id:"other",text:"\u0393\u03b5\u03b9\u03ac \u041f\u0440\u0438\u0432\u0435\u0442 alpha-beta \ud83d\ude0a",width:110},
      {id:"latin",text:"Caf\u00e9  repeat spaces and alpha-beta",width:115},
      {id:"ar",text:"\u0645\u0631\u062d\u0628\u0627 \u0643\u064a\u0641 \u062d\u0627\u0644\u0643 \u0645\u0631\u062d\u0628\u0627",width:110},
      {id:"ta",text:"\u0bb5\u0ba3\u0b95\u0bcd\u0b95\u0bae\u0bcd \u0ba4\u0bae\u0bbf\u0bb4\u0bcd \u0bb5\u0ba3\u0b95\u0bcd\u0b95\u0bae\u0bcd",width:110},
    ];
    let revision=0;
    const noGlyph="\u{20000}";
    const beforeMissing=await get();await assert.rejects(()=>submit([{type:"add_text",id:"missing",x:200,y:100,text:noGlyph,fixedWidth:100,typography:{fontFamily:5,fontSize:20}}]));assert.deepEqual(await get(),beforeMissing);
    function compare(native,ref){
      assert.deepEqual([native.width,native.height,native.text,native.style.fontSize,native.style.fontFamily],[ref.width,ref.height,ref.text,ref.fontSize,ref.fontFamily]);
    }
    for(const sample of samples){
      const ref=await nativeSample(sample.text,sample.width,sample.fontFamily??5);assert.ok(ref.text.includes("\n"));
      await submit([{type:"add_text",id:sample.id,x:200,y:100+revision*250,text:sample.text,fixedWidth:sample.width,typography:{fontFamily:sample.fontFamily??5,fontSize:20}}]);
      const current=await at(++revision);assert.equal(current.fixedTextMatched,true);compare(current.texts.find(e=>e.id===sample.id),ref);
    }
    for(const sample of (familyMode?samples:[samples[0]])){const widened=await nativeSample(sample.text,140,sample.fontFamily??5);await submit([{type:"resize_text_width",id:sample.id,width:140}]);compare((await at(++revision)).texts.find(e=>e.id===sample.id),widened);}
    const before=await get();await assert.rejects(()=>submit([{type:"set_text",id:samples[0].id,text:"e\u0301 noncanonical source"}]));assert.deepEqual(await get(),before);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.multiWrapExport=text);return;}return orig.call(this);};})()`);
    async function exported(){
      await evaluateInTab(wsUrl,'window.multiWrapExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');let data;for(let i=0;i<30&&!data;i++){data=await evaluateInTab(wsUrl,'window.multiWrapExport??null');if(!data)await sleep(100);}assert.ok(data);return data;
    }
    if(familyMode){
       const beforeHidden=await get();await assert.rejects(()=>submit([{type:"add_text",id:"unsupported",x:400,y:100,text:"Unsupported",fixedWidth:120,typography:{fontFamily:4,fontSize:20}}]));assert.deepEqual(await get(),beforeHidden);
       const beforeFallback=await get();await assert.rejects(()=>submit([{type:"set_text",id:"font1",text:"\u4e2d\u6587"}]));assert.deepEqual(await get(),beforeFallback);
       // FontFaceSet.check can report a platform fallback as available.
       // Verify the declared native face for U+0101 directly on Linux, and
       // retain Windows's established check as an additional assertion.
       if(process.platform==="linux"){
         const pending=await evaluateInTab(wsUrl,`(()=>[...document.fonts].filter(f=>f.family.replace(/^"|"$/g,"")==="Nunito"&&f.unicodeRange.split(",").some(part=>{const m=part.trim().match(/^U[+]([0-9A-F]+)(?:-([0-9A-F]+))?$/i);return m&&parseInt(m[1],16)<=0x101&&0x101<=parseInt(m[2]??m[1],16);})).map(f=>({status:f.status,range:f.unicodeRange,weight:f.weight})))()`);
         assert.ok(pending.length>0,"registered native Nunito face actually contains U+0101");
         assert.ok(pending.every(f=>f.status==="unloaded"),"required native Nunito face remains unloaded");
         console.log("NATIVE MISSING FONT FACE",JSON.stringify({expected:"U+0101",faces:pending}));
       }else{
       assert.equal(await evaluateInTab(wsUrl,'document.fonts.check("20px Nunito","\\u0101")'),false);
       }
       await assert.rejects(()=>submit([{type:"set_text",id:"font6",text:"\u0101 native"}]));assert.deepEqual(await get(),beforeFallback);
       await assert.rejects(()=>submit([{type:"set_text",id:"font7",text:"\u0393\u03b5\u03b9\u03ac native"}]));assert.deepEqual(await get(),beforeFallback);
       const sample=samples.find(s=>s.fontFamily===8),originalComic=(await at(revision)).texts.find(e=>e.id==="font8"),ref=await nativeSample(sample.text,140,2);await submit([{type:"apply_style_from",sourceId:"font2",ids:["font8"]}]);compare((await at(++revision)).texts.find(e=>e.id==="font8"),ref);await submit([{type:"undo"}]);assert.deepEqual((await at(++revision)).texts.find(e=>e.id==="font8"),originalComic);
    }
    const first=await exported(),nativeFirst=JSON.parse(first),stable=await get();if(familyMode)assert.deepEqual(nativeFirst.elements.map(e=>e.fontFamily).sort((a,b)=>a-b),[1,2,3,5,6,7,8,9]);
    await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(first)}],"synthetic-multilingual.excalidraw",{type:"application/vnd.excalidraw+json"});const i=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);i.files=dt.files;i.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,"Document preview ready.");assert.deepEqual(await get(),stable);
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");
    revision++;nextRevision++;const reopened=await at(revision);assert.equal(reopened.fixedTextMatched,true);
    const second=await exported(),nativeSecond=JSON.parse(second);for(const e of nativeFirst.elements){const copy=nativeSecond.elements.find(n=>n.id===e.id);for(const field of ["x","y","width","height","text","originalText","fontSize","fontFamily","autoResize"])assert.equal(copy[field],e[field],e.id+" "+field);}
    if(process.env.AUTOPRESO_MULTILINGUAL_WRAP_FIXTURE_DIR){await writeFile(path.join(process.env.AUTOPRESO_MULTILINGUAL_WRAP_FIXTURE_DIR,(familyMode?"font-family-source.excalidraw":"multilingual-source.excalidraw")),first,"utf8");await writeFile(path.join(process.env.AUTOPRESO_MULTILINGUAL_WRAP_FIXTURE_DIR,(familyMode?"font-family-reexport.excalidraw":"multilingual-reexport.excalidraw")),second,"utf8");}
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");const afterReload=await at(revision);assert.equal(afterReload.fixedTextMatched,true);assert.deepEqual(afterReload.texts,reopened.texts);
    console.log("MULTILINGUAL WRAP exact native UI script fixtures, native source/reexport, missing face and noncanonical input unchanged, reconnect checked.");
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }

  if(fixedTextMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
    await at(0);
    // Create the reference using the pinned actual native editable UI in a
    // disposable component, not a manufactured wrapped string or owner file.
    await evaluateInTab(wsUrl,`(async()=>{const lib=await import("@excalidraw/excalidraw"),{default:React}=await import("react"),{createRoot}=await import("react-dom/client");await document.fonts.ready;const host=document.createElement("div");host.style.cssText="position:fixed;inset:0;z-index:99999;background:white";document.body.append(host);const root=createRoot(host);window.syntheticFixedRoot=root;window.syntheticFixedHost=host;root.render(React.createElement(lib.Excalidraw,{excalidrawAPI:api=>window.syntheticFixedAPI=api,initialData:{elements:[],appState:{scrollX:0,scrollY:0,zoom:{value:1}}}}));})()`,true);
    for(let i=0;i<30&&!await evaluateInTab(wsUrl,'!!window.syntheticFixedAPI');i++)await sleep(100);assert.equal(await evaluateInTab(wsUrl,'!!window.syntheticFixedAPI'),true);
    await sleep(250);await evaluateInTab(wsUrl,'window.syntheticFixedAPI.setActiveTool({type:"text"})');
    const drag=await nativeTextDrag(wsUrl,"syntheticFixedHost",120);
    for(let i=0;i<20&&!await evaluateInTab(wsUrl,'document.activeElement?.className==="excalidraw-wysiwyg"');i++)await sleep(100);
    assert.equal(await evaluateInTab(wsUrl,'document.activeElement?.className==="excalidraw-wysiwyg"'),true);
    const original="The first paragraph should wrap across several lines with a narrow text box.";
    await commandInTab(wsUrl,"Input.insertText",{text:original});
    await nativeTextBlur(wsUrl,"syntheticFixedHost",drag,120);await sleep(250);
    const source=await evaluateInTab(wsUrl,`(async()=>{const {serializeAsJSON}=await import("@excalidraw/excalidraw");const api=window.syntheticFixedAPI,doc=serializeAsJSON(api.getSceneElements().filter(e=>!e.isDeleted),{viewBackgroundColor:"#fffdf8"},{},"local");window.syntheticFixedRoot.unmount();window.syntheticFixedHost.remove();return doc;})()`,true);
    const doc=JSON.parse(source),text=doc.elements.find(e=>e.type==="text");
    assert.ok(text&&text.autoResize===false&&text.width===120&&text.text.includes("\n")&&text.originalText===original);
    if(process.env.AUTOPRESO_FIXED_TEXT_SOURCE)await writeFile(process.env.AUTOPRESO_FIXED_TEXT_SOURCE,source,"utf8");
    const before=await get();
    await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(source)}],"synthetic-fixed-text.excalidraw",{type:"application/vnd.excalidraw+json"});const input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,"Document preview ready.");
    const stage=await evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#document-preview").textContent)');assert.deepEqual(await get(),before);
    const id=stage.replace.idMap.elements.find(x=>x.source===text.id).id,preview=stage.replace.elements.find(x=>x.id===id);assert.deepEqual([preview.fixedWidth,preview.wrappedText],[text.width,text.text]);
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const imported=await at(1);assert.equal(imported.matches,true);assert.equal(imported.fixedTextMatched,true);assert.deepEqual(imported.measuredText,{ids:[id],matches:true});
    const current=imported.texts.find(e=>e.id===id);assert.deepEqual([current.x,current.y,current.width,current.height,current.text],[text.x,text.y,text.width,text.height,text.text]);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.fixedTextExport=text);return;}return orig.call(this);};})()`);
    const download=async()=>{
      await evaluateInTab(wsUrl,'window.fixedTextExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');let s;for(let i=0;i<30&&!s;i++){s=await evaluateInTab(wsUrl,'window.fixedTextExport??null');if(!s)await sleep(100);}assert.ok(s);return s;
    };
    const reexported=await download(),out=JSON.parse(reexported).elements.find(e=>e.id===id);
    for(const field of ["x","y","width","height","text","originalText","fontSize","fontFamily","autoResize","textAlign"])assert.equal(out[field],text[field],field);
    if(process.env.AUTOPRESO_FIXED_TEXT_REEXPORT)await writeFile(process.env.AUTOPRESO_FIXED_TEXT_REEXPORT,reexported,"utf8");
    await submit([{type:"move",id,x:200,y:280}]);const moved=await at(2);assert.equal(moved.fixedTextMatched,true);
    const movedText=moved.texts.find(e=>e.id===id);assert.deepEqual([movedText.x,movedText.y,movedText.width,movedText.height,movedText.text],[200,280,text.width,text.height,text.text]);
    await submit([{type:"undo"}]);assert.deepEqual((await at(3)).texts,imported.texts);
    await submit([{type:"redo"}]);assert.deepEqual((await at(4)).texts,moved.texts);
    if(!fixedEndpointMode){
    // Typed adapter creation/reflow, compared to actual native reference
    // UI for ordinary text and independently observed wrap parity samples.
    await submit([{type:"add_text",id:"typed",x:400,y:100,text:original,fixedWidth:120,typography:{fontFamily:5,fontSize:20}}]);
    let typed=await at(5),typedText=typed.texts.find(e=>e.id==="typed");
    assert.deepEqual([typedText.width,typedText.height,typedText.text],[text.width,text.height,text.text]);assert.equal(typed.fixedTextMatched,true);assert.deepEqual(typed.measuredText,{ids:["typed"],matches:true});
    await submit([{type:"set_text",id:"typed",text:"Two  spaces  between several words"}]);typed=await at(6);
    assert.equal(typed.texts.find(e=>e.id==="typed").text,"Two\nspaces\nbetween\nseveral\nwords");
    await submit([{type:"resize_text_width",id:"typed",width:100}]);typed=await at(7);assert.equal(typed.texts.find(e=>e.id==="typed").width,100);
    await submit([{type:"set_text",id:"typed",text:"Supercalifragilisticexpialidocious plus anotherword"}]);typed=await at(8);
    assert.equal(typed.texts.find(e=>e.id==="typed").text,"Supercalif\nragilistice\nxpialidocio\nus plus\nanotherw\nord");
    await submit([{type:"resize_text_width",id:"typed",width:150}]);await at(9);
    await submit([{type:"set_text",id:"typed",text:"First line\nSecond paragraph with some ordinary words"}]);typed=await at(10);
    assert.equal(typed.texts.find(e=>e.id==="typed").text,"First line\nSecond\nparagraph with\nsome ordinary\nwords");
    await submit([{type:"resize_text",id:"typed",fontSize:24}]);const sized=await at(11);
    typedText=sized.texts.find(e=>e.id==="typed");assert.equal(typedText.width,150);assert.equal(typedText.style.fontSize,24);assert.equal(sized.fixedTextMatched,true);assert.deepEqual(sized.measuredText,{ids:["typed"],matches:true});
    await waitForEnabled(wsUrl,"#export-rendered-png");const typedExport=JSON.parse(await download()).elements.find(e=>e.id==="typed");
    assert.equal(typedExport.originalText,"First line\nSecond paragraph with some ordinary words");assert.equal(typedExport.text,typedText.text);assert.equal(typedExport.autoResize,false);assert.equal(typedExport.width,150);assert.equal(typedExport.height,typedText.height);
    await submit([{type:"undo"}]);assert.deepEqual((await at(12)).texts,typed.texts);
    await submit([{type:"redo"}]);const restored=await at(13);assert.deepEqual(restored.texts,sized.texts);
    // Windows retains its established literal fallback line layouts.
    // Linux uses its own independent actual native editable UI for the exact
    // same input and width; host-installed fallback metrics can legitimately
    // differ without changing the native layout or source-text contract.
    const platformWrap=async(current,original,width,windowsLayout)=>{
      const actual=current.texts.find(e=>e.id==="typed");
      assert.equal(actual.width,width);assert.equal(actual.style.fontSize,20);assert.equal(actual.style.fontFamily,5);
      if(process.platform==="linux"){
        const reference=await nativeWrapReference(wsUrl,original,width,5);
        assert.deepEqual([actual.width,actual.height,actual.text,actual.style.fontSize,actual.style.fontFamily],[reference.width,reference.height,reference.text,reference.fontSize,reference.fontFamily]);
        console.log("PLATFORM NATIVE FIXED WRAP",JSON.stringify({original,width,actual:actual.text,native:reference.text,height:reference.height}));
      }else assert.equal(actual.text,windowsLayout);
    };
    await submit([{type:"resize_text",id:"typed",fontSize:20}]);await at(14);
    await submit([{type:"resize_text_width",id:"typed",width:140}]);await at(15);
    await submit([{type:"set_text",id:"typed",text:"مرحبا بك في هذا النص العربي للتجربة"}]);let multi=await at(16);
    await platformWrap(multi,"مرحبا بك في هذا النص العربي للتجربة",140,"مرحبا بك في هذا\nالنص العربي للتجربة");
    await submit([{type:"set_text",id:"typed",text:"வணக்கம் இந்த தமிழ் உரையை சோதிக்கிறோம்"}]);multi=await at(17);
    await platformWrap(multi,"வணக்கம் இந்த தமிழ் உரையை சோதிக்கிறோம்",140,"வணக்கம்\nஇந்த தமிழ்\nஉரையை\nசோதிக்க\nிறோம்");
    await submit([{type:"resize_text_width",id:"typed",width:90}]);await at(18);
    await submit([{type:"set_text",id:"typed",text:"العربيةالعربيةالعربية"}]);multi=await at(19);
    await platformWrap(multi,"العربيةالعربيةالعربية",90,"العربيةال\nعربيةالعر\nبية");
    await submit([{type:"set_text",id:"typed",text:"தமிழ்மொழிதமிழ்மொழிதமிழ்மொழி"}]);multi=await at(20);
    await platformWrap(multi,"தமிழ்மொழிதமிழ்மொழிதமிழ்மொழி",90,"தமிழ்\nமொழ\nிதமிழ\n்மொ\nழிதமி\nழ்ம\nொழி");
    await submit([{type:"resize_text_width",id:"typed",width:110}]);await at(21);
    await submit([{type:"set_text",id:"typed",text:"Hello 😀 family 👨‍👩‍👧‍👦 emojis"}]);const multilingual=await at(22);
    await platformWrap(multilingual,"Hello 😀 family 👨‍👩‍👧‍👦 emojis",110,"Hello 😀\nfamily 👨‍👩‍👧‍👦\nemojis");
    assert.equal(multilingual.fixedTextMatched,true);assert.deepEqual(multilingual.measuredText,{ids:["typed"],matches:true});
    const multilingualExport=JSON.parse(await download()).elements.find(e=>e.id==="typed");assert.equal(multilingualExport.originalText,"Hello 😀 family 👨‍👩‍👧‍👦 emojis");
    assert.equal(multilingualExport.text,multilingual.texts.find(e=>e.id==="typed").text);
    // A group containing fixed and auto-size native text must combine
    // current observations, a candidate fixed wrap, and prospective auto
    // font measurement on the SAME revision before applying all members.
    await submit([{type:"add_box",id:"groupBox",label:"A",x:250,y:100,width:100,height:80},{type:"add_text",id:"peer",text:"Peer",x:550,y:130,typography:{fontFamily:5,fontSize:20}},{type:"group",groupId:"fixedGroup",ids:["groupBox","typed","peer"]},{type:"add_shape",kind:"rectangle",id:"extra",x:1000,y:150,width:160,height:100}]);
    const grouped=await at(23),members=s=>[...s.boxes,...s.texts].filter(e=>["groupBox","typed","peer"].includes(e.id)),old=members(grouped);
    const left=Math.min(...old.map(e=>e.x)),right=Math.max(...old.map(e=>e.x+e.width)),top=Math.min(...old.map(e=>e.y)),bottom=Math.max(...old.map(e=>e.y+e.height)),pivot=[(left+right)/2,(top+bottom)/2],observations=[];
    for(const client of wss.clients){const send=client.send;client.send=function(data,...args){const m=JSON.parse(String(data));if(m.type==="drawing-text:measure"&&m.revision===23){observations.push(m);}return send.call(this,data,...args);};}
    await submit([{type:"scale_group",groupId:"fixedGroup",factor:1.5}]);const scaled=await at(24);assert.equal(scaled.fixedTextMatched,true);
    assert.equal(observations.length,1,"actual same-revision measurement request");const observation=observations[0];assert.deepEqual(observation.ids,["typed","peer"]);assert.deepEqual(observation.prospective,[{id:"peer",fontSize:30,fontFamily:5,text:"Peer",textAlign:"left"}]);assert.deepEqual(observation.layouts,[{id:"typed",text:multilingualExport.originalText,fixedWidth:165,fontSize:30,fontFamily:5}]);
    assert.deepEqual(scaled.measuredText,{ids:["typed","peer"],matches:true});
    const close=(a,b)=>assert.ok(Math.abs(a-b)<.02,`${a} != ${b}`);
    for(const before of old){const after=members(scaled).find(e=>e.id===before.id);close(after.x+after.width/2,pivot[0]+(before.x+before.width/2-pivot[0])*1.5);close(after.y+after.height/2,pivot[1]+(before.y+before.height/2-pivot[1])*1.5);}
    const resized=scaled.texts.find(e=>e.id==="typed");assert.equal(resized.width,165);assert.equal(resized.style.fontSize,30);
    assert.equal(scaled.texts.find(e=>e.id==="peer").style.fontSize,30);assert.equal(scaled.boxes.find(e=>e.id==="groupBox").labelStyle.fontSize,27);
    const scaledExport=await download(),scaledNative=JSON.parse(scaledExport).elements.find(e=>e.id==="typed");assert.deepEqual([scaledNative.originalText,scaledNative.width,scaledNative.height,scaledNative.fontSize,scaledNative.autoResize],[multilingualExport.originalText,165,resized.height,30,false]);
    if(process.env.AUTOPRESO_FIXED_GROUP_EXPORT)await writeFile(process.env.AUTOPRESO_FIXED_GROUP_EXPORT,scaledExport,"utf8");
    await submit([{type:"undo"}]);const undoneGroup=await at(25);assert.deepEqual(members(undoneGroup),old);
    await submit([{type:"redo"}]);const restoredGroup=await at(26);assert.deepEqual(members(restoredGroup),members(scaled));
    await submit([{type:"scale_selection",ids:["groupBox","typed","peer","extra"],factor:2/3}]);const selectedScaled=await at(27);
    assert.equal(selectedScaled.fixedTextMatched,true);assert.deepEqual(selectedScaled.measuredText,{ids:["typed","peer"],matches:true});
    assert.equal(selectedScaled.texts.find(e=>e.id==="typed").width,110);assert.equal(selectedScaled.texts.find(e=>e.id==="typed").style.fontSize,20);assert.equal(selectedScaled.texts.find(e=>e.id==="peer").style.fontSize,20);
    assert.ok(Math.abs(selectedScaled.boxes.find(e=>e.id==="extra").width-160*2/3)<.02);
    await submit([{type:"undo"}]);assert.deepEqual(members(await at(28)),members(scaled));
    await submit([{type:"redo"}]);assert.deepEqual(members(await at(29)),members(selectedScaled));
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");const reopened=await at(29);assert.equal(reopened.fixedTextMatched,true);assert.deepEqual(members(reopened),members(selectedScaled));
    console.log("FIXED WIDTH native UI import, typed multilingual reflow, mixed fixed/auto/native shape group scale and re-export/history/reconnect "+JSON.stringify({width:text.width,height:text.height,typed:typedExport,scaled:scaledNative}));
    }else{
    await submit([{type:"add_shape",kind:"rectangle",id:"target",x:580,y:280,width:160,height:100}]);await at(5);
    await submit([{type:"connect",id:"fixedEdge",from:id,to:"target",style:{strokeColor:"#123abc",strokeWidth:4}}]);
    const checkFixed=async revision=>{
      const actual=await at(revision),state=await get(),native=actual.texts.find(e=>e.id===id),edge=actual.connectors.find(e=>e.id==="fixedEdge");
      const semantic=state.elements.find(e=>e.id===id);
      assert.equal(actual.matches,true);assert.equal(actual.fixedTextMatched,true);assert.deepEqual([native.width,native.text],[semantic.fixedWidth,semantic.wrappedText]);
      assert.deepEqual(native.boundArrows,["fixedEdge"]);assert.deepEqual([edge.from,edge.to,edge.elbowed],[id,"target",false]);
      assert.deepEqual(state.elements.find(e=>e.id==="fixedEdge").textEndpointDimensions,{[id]:{width:native.width,height:native.height}});
      return {native,edge};
    };
    const bound=await checkFixed(6);assert.deepEqual([bound.native.width,bound.native.height,bound.native.text],[text.width,text.height,text.text]);await submit([{type:"move",id,x:230,y:310}]);const movedBound=await checkFixed(7);assert.notDeepEqual(movedBound.edge.points,bound.edge.points);
    await submit([{type:"rotate",id,degrees:15}]);const rotated=await checkFixed(8);assert.ok(Math.abs(rotated.native.angle-Math.PI/12)<.001);
    await submit([{type:"set_text",id,text:"A narrower sentence that takes several lines of native fixed text."}]);const edited=await checkFixed(9);assert.notDeepEqual(edited.native.text,rotated.native.text);
    await submit([{type:"resize_text_width",id,width:160}]);const widened=await checkFixed(10);assert.equal(widened.native.width,160);
    await submit([{type:"resize_text",id,fontSize:24}]);const enlarged=await checkFixed(11);assert.equal(enlarged.native.style.fontSize,24);
    await submit([{type:"add_text",id:"autoPeer",x:100,y:150,text:"Peer",typography:{fontSize:20,fontFamily:5}},{type:"group",groupId:"boundFixedGroup",ids:[id,"autoPeer"]}]);await checkFixed(12);
    await submit([{type:"scale_group",groupId:"boundFixedGroup",factor:1.25}]);const scaledBound=await checkFixed(13);assert.equal(scaledBound.native.width,200);assert.equal(scaledBound.native.style.fontSize,30);
    await submit([{type:"undo"}]);assert.deepEqual((await checkFixed(14)).edge,enlarged.edge);
    const boundSource=await download(),boundDoc=JSON.parse(boundSource),pre=await get();
    await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(boundSource)}],"synthetic-fixed-endpoint.excalidraw",{type:"application/vnd.excalidraw+json"});const input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,"Document preview ready.");
    assert.deepEqual(await get(),pre);await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");
    const restored=await checkFixed(15);assert.deepEqual(restored.edge,enlarged.edge);const boundReexport=await download(),outBound=JSON.parse(boundReexport);
    for(const k of ["x","y","width","height","text","originalText","autoResize","angle","boundElements"])assert.deepEqual(outBound.elements.find(e=>e.id===id)[k],boundDoc.elements.find(e=>e.id===id)[k],k);
    for(const k of ["x","y","points","startBinding","endBinding"])assert.deepEqual(outBound.elements.find(e=>e.id==="fixedEdge")[k],boundDoc.elements.find(e=>e.id==="fixedEdge")[k],k);
    if(process.env.AUTOPRESO_TEXT_BINDING_FIXTURE_DIR){await writeFile(path.join(process.env.AUTOPRESO_TEXT_BINDING_FIXTURE_DIR,"source-fixed-endpoint.excalidraw"),boundSource);await writeFile(path.join(process.env.AUTOPRESO_TEXT_BINDING_FIXTURE_DIR,"reexport-fixed-endpoint.excalidraw"),boundReexport);}
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");const reopened=await checkFixed(15);assert.deepEqual(reopened,restored);
    console.log("FIXED WIDTH native UI source, imported/re-exported exact line layout, measured bound connector connect/move/rotate, nonmutating preview/replace and re-export/reconnect "+JSON.stringify({width:text.width,height:text.height,text:text.text,originalText:text.originalText,fontFamily:text.fontFamily,fontSize:text.fontSize}));
    }
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }

  if(mixedUnitsMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
    const image=(s,id)=>s.images.find(e=>e.id===id),shape=(s,id)=>s.boxes.find(e=>e.id===id),txt=(s,id)=>s.texts.find(e=>e.id===id);
    const meta=(s,id)=>s.structure.find(e=>e.id===id),edge=(s,id)=>s.connectors.find(e=>e.id===id),frame=(s,id)=>s.frames.find(e=>e.id===id);
    const close=(a,b)=>assert.ok(Math.abs(a-b)<0.02,a+" != "+b);
    const box=(id,x,y,w=160,h=100)=>({type:"add_shape",kind:"rectangle",id,x,y,width:w,height:h});
    const xy=e=>[e.x,e.y];
    const reject=async(operations,message)=>{
      const before=await get();
      await evaluateInTab(wsUrl,'(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,'+JSON.stringify(JSON.stringify(operations))+');i.dispatchEvent(new Event("input",{bubbles:true}));})()');
      await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');
      await waitForRenderedText(wsUrl,message);assert.deepEqual(await get(),before);
    };
    await evaluateInTab(wsUrl,'(()=>{const c=document.createElement("canvas");c.width=32;c.height=24;const ctx=c.getContext("2d");ctx.fillStyle="#ff0000";ctx.fillRect(0,0,16,24);ctx.fillStyle="#0000ff";ctx.fillRect(16,0,16,24);const b=c.toDataURL("image/png").split(",")[1],f=new File([Uint8Array.from(atob(b),x=>x.charCodeAt(0))],"synthetic-pair.png",{type:"image/png"}),i=document.querySelector("#local-image-file"),dt=new DataTransfer();dt.items.add(f);i.files=dt.files;i.dispatchEvent(new Event("change",{bubbles:true}));})()');
    await waitForEnabled(wsUrl,"#insert-local-image");await evaluateInTab(wsUrl,'document.querySelector("#insert-local-image").click()');await waitForRenderedText(wsUrl,"Image accepted; inspect the native canvas");nextRevision++;
    const picked=await at(1),photo=picked.images[0].id,fileId=picked.images[0].fileId;
    await submit([{type:"move",id:photo,x:300,y:100},{type:"resize",id:photo,width:160,height:120},
      {...box("a",0,0),label:"A",labelStyle:{fontSize:18,fontFamily:2}},
      box("b",700,350),box("bb",940,450),box("s",1500,900),box("outside",2300,1300),
      {type:"add_freehand",id:"ink",points:[[800,400],[840,420],[870,440]],pressures:[0.2,0.8,0.4]},
      {type:"add_line",id:"path",kind:"line",points:[[770,390],[790,410],[810,390]]},
      {type:"add_line",id:"freeArrow",kind:"arrow",points:[[760,420],[830,440],[870,430]]},
      {type:"add_text",id:"caption",text:"Caption",x:1500,y:1050,typography:{fontFamily:2,fontSize:20,textAlign:"right"}},
      {type:"group",groupId:"inner",ids:["a",photo]},{type:"group",groupId:"gA",ids:["a",photo]},{type:"group",groupId:"gB",ids:["b","bb","ink","path","freeArrow"]},
      {type:"connect",id:"cross",from:photo,to:"s"},{type:"connect",id:"bridge",from:"a",to:"b",route:"elbow"},{type:"connect",id:"external",from:"b",to:"outside"}]);
    const chosen=["a",photo,"b","bb","ink","path","freeArrow","s","cross","bridge"];
    const initial=await at(nextRevision);assert.ok(image(initial,photo).boundArrows.includes("cross"));
    await reject([{type:"align",ids:["a","s"],mode:"left"}],"Select the whole group");
    await reject([{type:"align",ids:["a",photo],mode:"left"}],"distinct rigid layout units");
    await submit([{type:"distribute",ids:chosen,axis:"vertical"}]);
    const spaced=await at(nextRevision);assert.deepEqual(["a","b","bb","s"].map(id=>xy(shape(spaced,id))),[[0,0],[700,460],[940,560],[1500,900]]);
    await submit([{type:"align",ids:chosen,mode:"center_x"}]);
    const aligned=await at(nextRevision);assert.deepEqual(["a","b","bb","s"].map(id=>xy(shape(aligned,id))),[[600,0],[630,460],[870,560],[750,900]]);assert.deepEqual(xy(image(aligned,photo)),[900,100]);
    assert.deepEqual(meta(aligned,photo).groupIds,["inner","gA"]);assert.deepEqual(meta(aligned,"ink").groupIds,["gB"]);
    assert.deepEqual([edge(aligned,"cross").from,edge(aligned,"cross").to],[photo,"s"]);assert.equal(edge(aligned,"bridge").elbowed,true);
    assert.ok(shape(aligned,"outside").boundArrows.includes("external"));
    const all=[...chosen,"caption"];
    const drawable=s=>[...s.boxes.filter(e=>e.id!=="outside"),...s.images,...s.texts,...s.inks,...s.paths];
    const pivot=s=>{
      const points=drawable(s).flatMap(e=>{
        if(e.points)return e.points.map(p=>[e.x+p[0],e.y+p[1]]);
        const [cx,cy]=center(e),c=Math.cos(e.angle??0),sn=Math.sin(e.angle??0);
        return [[-e.width/2,-e.height/2],[-e.width/2,e.height/2],[e.width/2,-e.height/2],[e.width/2,e.height/2]].map(([x,y])=>[cx+x*c-y*sn,cy+x*sn+y*c]);
      });
      return [(Math.min(...points.map(p=>p[0]))+Math.max(...points.map(p=>p[0])))/2,(Math.min(...points.map(p=>p[1]))+Math.max(...points.map(p=>p[1])))/2];
    };
    const center=e=>[e.x+e.width/2,e.y+e.height/2];
    const oldPivot=pivot(aligned);
    await submit([{type:"rotate_selection",ids:all,degrees:90}]);
    const rotated=await at(nextRevision);assert.equal(rotated.measuredText.matches,true);assert.deepEqual(rotated.measuredText.ids,["caption"]);
    for(const [old,now] of [[shape(aligned,"a"),shape(rotated,"a")],[image(aligned,photo),image(rotated,photo)],[txt(aligned,"caption"),txt(rotated,"caption")]]){
      const [x,y]=center(old),[nx,ny]=center(now);close(nx,oldPivot[0]-(y-oldPivot[1]));close(ny,oldPivot[1]+x-oldPivot[0]);close(now.angle,Math.PI/2);
    }
    const rp=pivot(rotated);
    await submit([{type:"scale_selection",ids:all,factor:1.25}]);
    const scaled=await at(nextRevision);assert.equal(scaled.measuredText.matches,true);assert.equal(txt(scaled,"caption").style.fontSize,25);assert.equal(shape(scaled,"a").labelStyle.fontSize,22.5);
    for(const [old,now] of [[shape(rotated,"a"),shape(scaled,"a")],[image(rotated,photo),image(scaled,photo)],[txt(rotated,"caption"),txt(scaled,"caption")]]){
      const [x,y]=center(old),[nx,ny]=center(now);close(nx,rp[0]+(x-rp[0])*1.25);close(ny,rp[1]+(y-rp[1])*1.25);
    }
    assert.equal(image(scaled,photo).fileId,fileId);assert.equal(image(scaled,photo).assetMatched,true);

    // Export actual fractional native positions/vertices and label size,
    // reopen pinned native file, and confirm typed preview/replace/re-export.
    await evaluateInTab(wsUrl,'(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.mixedNativeExport=text);return;}return orig.call(this);};})()');
    const nativeExport=async()=>{
      await evaluateInTab(wsUrl,'window.mixedNativeExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');
      let exported;for(let i=0;i<30&&!exported;i++){exported=await evaluateInTab(wsUrl,'window.mixedNativeExport??null');if(!exported)await sleep(100);}
      assert.ok(exported);return exported;
    };
    const choose=async(exported,expected="Document preview ready.")=>{
      await evaluateInTab(wsUrl,'(()=>{const f=new File(['+JSON.stringify(exported)+'],"synthetic-mixed.excalidraw",{type:"application/vnd.excalidraw+json"}),input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()');
      await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,expected);
      return expected==="Document preview ready."?evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#document-preview").textContent)'):null;
    };
    const compareNative=(source,now)=>{
      for(const k of ["x","y","width","height","angle"])close(source[k],now[k]);
      assert.deepEqual(now.groupIds,source.groupIds);assert.equal(now.frameId,source.frameId);
      for(const k of ["fileId","fontSize","containerId","text","originalText"])if(source[k]!==undefined)assert.equal(now[k],source[k]);
      if(source.points){assert.equal(now.points.length,source.points.length);for(let i=0;i<source.points.length;i++)for(let j=0;j<2;j++)close(source.points[i][j],now.points[i][j]);}
      if(source.startBinding)assert.equal(now.startBinding.elementId,source.startBinding.elementId);
      if(source.endBinding)assert.equal(now.endBinding.elementId,source.endBinding.elementId);
    };
    const exported=await nativeExport(),doc=JSON.parse(exported);assert.equal(doc.type,"excalidraw");assert.equal(Object.keys(doc.files).length,1);
    const fractional=doc.elements.filter(e=>["rectangle","text","freedraw","line","arrow"].includes(e.type)&&[e.x,e.y,e.width,e.height].some(v=>!Number.isInteger(v)));assert.ok(fractional.length>0);assert.equal(doc.elements.find(e=>e.containerId==="a").fontSize,22.5);
    await evaluateInTab(wsUrl,'(()=>{import("@excalidraw/excalidraw").then(m=>m.loadFromBlob(new Blob([window.mixedNativeExport],{type:"application/vnd.excalidraw+json"}),null,null)).then(d=>window.mixedReopened={elements:d.elements,files:Object.keys(d.files??{})}).catch(e=>window.mixedReopened={error:e.message});})()');
    let nativeFile;for(let i=0;i<30&&!nativeFile;i++){nativeFile=await evaluateInTab(wsUrl,'window.mixedReopened??null');if(!nativeFile)await sleep(100);}
    assert.ok(nativeFile&&!nativeFile.error);assert.deepEqual(nativeFile.files,Object.keys(doc.files));
    for(const id of ["a",photo,"caption","ink","path","freeArrow","s"]){const source=doc.elements.find(e=>e.id===id),reopened=nativeFile.elements.find(e=>e.id===id);assert.ok(reopened);
      if(id==="freeArrow"){
        // Pinned loadFromBlob normalizes the first local half-step into the
        // origin. Compare exact visible world vertices, not equivalent local
        // coordinates. Typed re-export below preserves the original inset.
        console.log("NATIVE_REOPEN_ARROW normalized source and native",JSON.stringify({source:[source.x,source.y,source.width,source.height,source.points],reopened:[reopened.x,reopened.y,reopened.width,reopened.height,reopened.points]}));
        assert.deepEqual(reopened.groupIds,source.groupIds);assert.equal(reopened.points.length,source.points.length);
        for(let i=0;i<source.points.length;i++){close(source.x+source.points[i][0],reopened.x+reopened.points[i][0]);close(source.y+source.points[i][1],reopened.y+reopened.points[i][1]);}
      }else compareNative(source,reopened);
    }
    const prior=await get(),shiftedLabelDoc=structuredClone(doc),shiftedLabel=shiftedLabelDoc.elements.find(e=>e.containerId==="a");assert.ok(shiftedLabel.id.startsWith("__label_"));assert.equal(shiftedLabel.text,shiftedLabel.originalText);assert.equal(shiftedLabel.verticalAlign,"middle");shiftedLabel.x+=shiftedLabelDoc.elements.find(e=>e.id==="a").width;
    await choose(JSON.stringify(shiftedLabelDoc),"Native shape label layout is not qualified.");assert.deepEqual(await get(),prior);
    const staged=await choose(exported);assert.equal(staged.replace.ready,true);assert.deepEqual(await get(),prior);
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const replaced=await at(nextRevision);assert.equal(replaced.measuredText.matches,true);
    const reexported=JSON.parse(await nativeExport());for(const source of doc.elements){const now=reexported.elements.find(e=>e.id===source.id);assert.ok(now,source.id);compareNative(source,now);}
    assert.deepEqual(Object.keys(reexported.files),Object.keys(doc.files));
    // A scaled bound label can become standalone via a derived native pose.
    // Observe the actual fractional-font rectangle using the pinned native
    // constructor, not a guessed dimension or a live fractional font input.
    const observedLabel=doc.elements.find(e=>e.containerId==="a");
    await evaluateInTab(wsUrl,'(()=>{import("@excalidraw/excalidraw").then(m=>m.convertToExcalidrawElements([{type:"text",id:"releasedLabel",text:'+JSON.stringify(observedLabel.originalText)+',fontSize:'+JSON.stringify(observedLabel.fontSize)+',fontFamily:'+JSON.stringify(observedLabel.fontFamily)+',textAlign:"left",x:-850.125,y:-650.375}],{regenerateIds:false})).then(e=>window.nativeFractionalFont=e[0]).catch(error=>window.nativeFractionalFont={error:error.message});})()');
    let standalone;for(let i=0;i<30&&!standalone;i++){standalone=await evaluateInTab(wsUrl,'window.nativeFractionalFont??null');if(!standalone)await sleep(100);}
    assert.ok(standalone&&!standalone.error);assert.equal(standalone.fontSize,22.5);assert.equal(standalone.autoResize,true);
    const derivedDoc={...doc,elements:[...doc.elements,standalone]},badDerived=structuredClone(derivedDoc),beforeDerived=await get();badDerived.elements.find(e=>e.id==="releasedLabel").text="Different";
    await choose(JSON.stringify(badDerived),"Native auto-size text must match visible and original source text.");assert.deepEqual(await get(),beforeDerived);
    const fontStage=await choose(JSON.stringify(derivedDoc));assert.equal(fontStage.replace.ready,true);
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const fontScene=await at(nextRevision);assert.equal(txt(fontScene,"releasedLabel").style.fontSize,22.5);assert.equal(fontScene.measuredText.matches,true);
    const derivedReexport=JSON.parse(await nativeExport()).elements.find(e=>e.id==="releasedLabel");compareNative(standalone,derivedReexport);
    await submit([{type:"undo"}]);const fontUndone=await at(nextRevision);assert.deepEqual(fontUndone.order,replaced.order);
    console.log("DERIVED_FRACTIONAL_FONT native auto-size observed 22.5, conflicting visible text rejected, generated label displacement rejected, exact editable re-export",standalone.width,standalone.height);
    // Shift the whole current original to nonoverlapping coordinates, then
    // merge exact source document; colliding IDs and groups must remap.
    await submit([{type:"move_selection",ids:[...all,"outside","external"],dx:-4000,dy:-3500}]);
    const shifted=await get(),mergeStage=await choose(exported);assert.equal(mergeStage.merge.ready,true);assert.deepEqual(await get(),shifted);
    const map=Object.fromEntries(mergeStage.merge.idMap.elements.map(e=>[e.source,e.id]));
    assert.notEqual(map.a,"a");assert.ok(mergeStage.merge.idMap.groups.every(g=>g.source!==g.id));
    await waitForEnabled(wsUrl,"#merge-local-document");await evaluateInTab(wsUrl,'document.querySelector("#merge-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const merged=await at(nextRevision);assert.equal(merged.measuredText.matches,true);assert.equal(image(merged,map[photo]).fileId,fileId);assert.equal(edge(merged,map.cross).from,map[photo]);
    const mergedDoc=JSON.parse(await nativeExport());for(const source of doc.elements.filter(e=>!e.containerId)){const now=mergedDoc.elements.find(e=>e.id===map[source.id]);assert.ok(now,source.id);for(const k of ["x","y","width","height","angle"])close(source[k],now[k]);}
    await submit([{type:"undo"}]);await submit([{type:"undo"}]);const restoredOriginal=await at(nextRevision);assert.deepEqual(restoredOriginal.order,replaced.order);
    console.log("FRACTIONAL_NATIVE_REIMPORT own native source, replace, re-export, remapped merge and undo",fractional.length,"fractional poses");
    await submit([{type:"flip",ids:all,axis:"horizontal"}]);const flipped=await at(nextRevision);assert.deepEqual(image(flipped,photo).scale,[-1,1]);
    await submit([{type:"flip",ids:all,axis:"horizontal"}]);const twice=await at(nextRevision);assert.deepEqual(image(twice,photo).scale,image(scaled,photo).scale);
    for(const e of drawable(scaled)){const f=drawable(twice).find(x=>x.id===e.id);close(f.x,e.x);close(f.y,e.y);}
    await submit([{type:"move_selection",ids:all,dx:50,dy:-40}]);const moved=await at(nextRevision);
    for(const e of drawable(twice)){const f=drawable(moved).find(x=>x.id===e.id);close(f.x,e.x+50);close(f.y,e.y-40);}
    await submit([{type:"set_lock",ids:["external"],locked:true}]);await reject([{type:"delete",ids:all,cascade:true}],"locked");
    await submit([{type:"set_lock",ids:["external"],locked:false},{type:"delete",ids:all,cascade:true}]);const remains=await at(nextRevision);assert.deepEqual(remains.order,["outside"]);assert.deepEqual(remains.connectors,[]);
    await submit([box("inside",0,0),{type:"add_image",id:"frameImage",assetId:fileId,x:220,y:80,width:128,height:96},
      {type:"add_text",id:"frameCaption",text:"Frame note",x:190,y:200,typography:{fontFamily:2,fontSize:18}},
      {type:"group",groupId:"frameGroup",ids:["inside","frameImage"]},
      {type:"add_frame",id:"panel",name:"Panel",x:-40,y:-40,width:520,height:340,ids:["inside","frameImage","frameCaption"]},
      {type:"connect",id:"panelEdge",from:"panel",to:"outside"}]);
    await reject([{type:"align",ids:["panel","outside"],mode:"left"}],"frame containers");
    await submit([{type:"move_selection",ids:["panel","outside","panelEdge"],dx:50,dy:30}]);const movedFrame=await at(nextRevision);
    assert.deepEqual(xy(frame(movedFrame,"panel")),[10,-10]);assert.deepEqual(xy(image(movedFrame,"frameImage")),[270,110]);assert.deepEqual(xy(txt(movedFrame,"frameCaption")),[240,230]);
    await submit([{type:"rotate",id:"outside",degrees:15}]);await submit([{type:"flip",ids:["panel","outside","panelEdge"],axis:"horizontal"}]);const reflected=await at(nextRevision);
    assert.equal(reflected.measuredText.matches,true);assert.deepEqual(reflected.measuredText.ids,["frameCaption"]);assert.deepEqual(frame(reflected,"panel").children,frame(movedFrame,"panel").children);
    assert.equal(frame(reflected,"panel").name,"Panel");assert.deepEqual(image(reflected,"frameImage").scale,[-1,1]);assert.ok(frame(reflected,"panel").boundArrows.includes("panelEdge"));
    await submit([{type:"connect",id:"captionEdge",from:"frameCaption",to:"outside"}]);const boundFrame=await at(nextRevision);assert.equal(edge(boundFrame,"captionEdge").from,"frameCaption");
    const frameExport=await nativeExport(),frameDoc=JSON.parse(frameExport),sourceFrame=frameDoc.elements.find(e=>e.id==="panel");
    assert.ok(!Number.isInteger(sourceFrame.x));const frameStage=await choose(frameExport);assert.equal(frameStage.replace.ready,true);
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const frameReplaced=await at(nextRevision);assert.equal(frameReplaced.measuredText.matches,true);close(frame(frameReplaced,"panel").x,sourceFrame.x);assert.equal(edge(frameReplaced,"captionEdge").from,"frameCaption");assert.ok(!Number.isInteger(txt(frameReplaced,"frameCaption").x));
    const frameReexported=JSON.parse(await nativeExport());for(const source of frameDoc.elements)compareNative(source,frameReexported.elements.find(e=>e.id===source.id));

    await reject([{type:"delete",ids:["panel","outside"]}],"cascade");
    await submit([{type:"delete",ids:["panel","outside"],cascade:true}]);const detached=await at(nextRevision);
    assert.deepEqual(detached.frames,[]);assert.deepEqual(detached.connectors,[]);assert.equal(meta(detached,"inside").frameId,null);assert.deepEqual(meta(detached,"inside").groupIds,["frameGroup"]);
    await submit([{type:"undo"}]);const restored=await at(nextRevision);assert.deepEqual(restored.frames,reflected.frames);assert.deepEqual(restored.images,reflected.images);
    await submit([box("d1",0,2300,200,100),box("d2",50,2600,200,100),box("d3",200,2900,200,100)]);
    await reject([{type:"distribute",ids:["d1","d2","d3"],axis:"horizontal"}],"no free space");
    await submit([{type:"distribute",ids:["d1","d2","d3"],axis:"horizontal",allowOverlap:true}]);const centerSpaced=await at(nextRevision);assert.deepEqual(["d1","d2","d3"].map(id=>shape(centerSpaced,id).x),[0,100,200]);
    console.log("MIXED_UNITS native rigid gaps, measured current/prospective text pivots, reciprocal image/frame bindings, explicit frame children, locks/cascade and undo verified");assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(manualLaneMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const box=(id,x,y)=>({type:"add_box",id,label:id,x,y,width:180,height:80});
    const con=(id,from,to)=>({type:"connect",id,from,to,route:"elbow",style:{strokeColor:"#123abc"},heads:{end:"triangle"}});
    const set=(id,axis,coordinate)=>({type:"set_elbow_lane",id,axis,coordinate});
    const release=id=>({type:"release_elbow_lane",id});
    const edge=(scene,id)=>scene.connectors.find(e=>e.id===id);
    function lane(scene,id,from,to,axis,c){
      assert.equal(scene.matches,true);
      const e=edge(scene,id);assert.equal(e.from,from);assert.equal(e.to,to);assert.equal(e.elbowed,true);
      assert.equal(e.fixedSegments.length,1);assert.equal(e.fixedSegments[0].index,2);
      assert.equal(e.fixedLane.axis,axis);assert.ok(Math.abs(e.fixedLane.coordinate-c)<0.01);
      assert.equal(e.points.length,4);assert.deepEqual(e.points.slice(1,3),[e.fixedSegments[0].start,e.fixedSegments[0].end]);
      assert.ok(e.startFixedPoint?.length===2&&e.endFixedPoint?.length===2);
      for(const p of e.points.slice(1,3))assert.ok(Math.abs((axis==="vertical"?e.x+p[0]:e.y+p[1])-c)<0.01);
      assert.equal(e.style.strokeColor,"#123abc");assert.equal(e.endArrowhead,"triangle");
      assert.ok(scene.boxes.find(b=>b.id===from).boundArrows.includes(id));assert.ok(scene.boxes.find(b=>b.id===to).boundArrows.includes(id));
    }
    await submit([box("a",0,0),box("b",500,200),con("v","a","b"),box("c",1000,0),box("d",1120,500),con("h","c","d")]);
    const auto=await at(1);assert.deepEqual(edge(auto,"v").fixedSegments,[]);assert.deepEqual(edge(auto,"h").fixedSegments,[]);
    await submit([set("v","vertical",300),set("h","horizontal",280)]);
    const fixed=await at(2);lane(fixed,"v","a","b","vertical",300);lane(fixed,"h","c","d","horizontal",280);
    // The actual native renderer must paint the distinctive connector stroke
    // in addition to reporting the exact fixed interior path.
    let strokePixels=0;
    for(let i=0;i<25&&strokePixels<10;i++){
      strokePixels=await evaluateInTab(wsUrl,`(()=>{const c=document.querySelector("canvas.excalidraw__canvas.static");if(!c)return 0;const a=c.getContext("2d").getImageData(0,0,c.width,c.height).data;let n=0;for(let j=0;j<a.length;j+=4){if(Math.abs(a[j]-18)<22&&Math.abs(a[j+1]-58)<22&&Math.abs(a[j+2]-188)<22&&a[j+3]>210)n++;}return n;})()`);
      if(strokePixels<10)await sleep(100);
    }
    assert.ok(strokePixels>=10,"actual native canvas paints the fixed connector stroke");
    console.log("MANUAL ELBOW rendered distinctive stroke pixels="+strokePixels);
    await submit([{type:"move",id:"b",x:560,y:240},{type:"resize",id:"a",width:200,height:100},{type:"move",id:"d",x:1150,y:540}]);
    const moved=await at(3);lane(moved,"v","a","b","vertical",300);lane(moved,"h","c","d","horizontal",280);
    await submit([{type:"rotate",id:"b",degrees:15}]);const rotated=await at(4);lane(rotated,"v","a","b","vertical",300);
    await submit([{type:"duplicate",items:[{id:"a",newId:"aa"},{id:"b",newId:"bb"},{id:"v",newId:"vv"}],dx:100,dy:900}]);
    const duplicated=await at(5);lane(duplicated,"v","a","b","vertical",300);lane(duplicated,"vv","aa","bb","vertical",400);
    // A real visible form submission of an incompatible lane must leave
    // the entire current native and semantic revision unchanged.
    await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify([set("v","horizontal",300)]))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');
    await waitForRenderedText(wsUrl,"Manual elbow lane orientation is incompatible");
    assert.deepEqual((await at(5)).connectors,duplicated.connectors);
    await submit([release("v"),release("h")]);const released=await at(6);assert.deepEqual(edge(released,"v").fixedSegments,[]);assert.deepEqual(edge(released,"h").fixedSegments,[]);assert.equal(edge(released,"v").fixedLane,null);
    await submit([{type:"undo"}]);const undo=await at(7);lane(undo,"v","a","b","vertical",300);lane(undo,"h","c","d","horizontal",280);
    await submit([{type:"redo"}]);assert.deepEqual(edge(await at(8),"v").fixedSegments,[]);
    await submit([{type:"undo"}]);const beforeReload=await at(9);lane(beforeReload,"v","a","b","vertical",300);lane(beforeReload,"vv","aa","bb","vertical",400);
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");
    await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");
    const reloaded=await at(9);assert.deepEqual(reloaded.connectors,beforeReload.connectors);
    // Capture native serialization from the normal local download, then
    // actually stage, confirm, render and re-export the same fixed lanes.
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.fixedLaneExport=text);return;}return orig.call(this);};})()`);
    const nativeExport=async()=>{
      await evaluateInTab(wsUrl,'window.fixedLaneExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');
      let text;for(let i=0;i<30&&!text;i++){text=await evaluateInTab(wsUrl,'window.fixedLaneExport??null');if(!text)await sleep(100);}assert.ok(text);return text;
    };
    const exported=await nativeExport(),doc=JSON.parse(exported),get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
    assert.equal(doc.elements.find(e=>e.id==="v").fixedSegments[0].index,2);
    if(process.env.AUTOPRESO_MANUAL_LANE_FIXTURE_OUTPUT)await writeFile(process.env.AUTOPRESO_MANUAL_LANE_FIXTURE_OUTPUT,exported,"utf8");
    const choose=async(text,expected="Document preview ready.")=>{
      await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(text)}],"synthetic-fixed.excalidraw",{type:"application/vnd.excalidraw+json"});const input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
      await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,expected);
      return expected==="Document preview ready."?evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#document-preview").textContent)'):null;
    };
    const beforeImport=await get(),chosen=await choose(exported);assert.equal(chosen.replace.ready,true);assert.equal(chosen.merge.ready,false);assert.deepEqual(await get(),beforeImport);
    for(const [id,from,to,axis,coordinate] of [["v","a","b","vertical",300],["h","c","d","horizontal",280],["vv","aa","bb","vertical",400]]){
      const preview=chosen.replace.elements.find(e=>e.id===id);assert.deepEqual([preview.from,preview.to,preview.fixedLane],[from,to,{axis,coordinate}]);
    }
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const replaced=await at(10);lane(replaced,"v","a","b","vertical",300);lane(replaced,"h","c","d","horizontal",280);lane(replaced,"vv","aa","bb","vertical",400);
    const reexported=await nativeExport(),reexportDoc=JSON.parse(reexported);
    for(const id of ["v","h","vv"]){
      const source=doc.elements.find(e=>e.id===id),now=reexportDoc.elements.find(e=>e.id===id);
      assert.deepEqual([now.x,now.y,now.points,now.fixedSegments,now.startBinding,now.endBinding],[source.x,source.y,source.points,source.fixedSegments,source.startBinding,source.endBinding]);
    }
    if(process.env.AUTOPRESO_MANUAL_LANE_REEXPORT_OUTPUT)await writeFile(process.env.AUTOPRESO_MANUAL_LANE_REEXPORT_OUTPUT,reexported,"utf8");
    const invalid=JSON.parse(reexported);invalid.elements.find(e=>e.id==="v").fixedSegments.push(structuredClone(invalid.elements.find(e=>e.id==="v").fixedSegments[0]));
    const beforeInvalid=await get();await choose(JSON.stringify(invalid),"Only a compatible ordinary fixed elbow route with an odd count of up to 29 contiguous interior segments is qualified");assert.deepEqual(await get(),beforeInvalid);
    assert.deepEqual((await at(10)).connectors,replaced.connectors);
    // Reset into an independent non-overlapping current shape with colliding
    // source ID, then stage an explicit merge and inspect allocated endpoints.
    await evaluateInTab(wsUrl,'document.querySelector(".reset-session").click()');await waitForRenderedText(wsUrl,"Click again");await evaluateInTab(wsUrl,'document.querySelector(".reset-session").click()');await at(0);nextRevision=0;
    const formBatch=async(ops,revision)=>{
      await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify(ops))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
      await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');await waitForRenderedText(wsUrl,"Drawing batch applied.");return at(revision);
    };
    await formBatch([box("a",-1000,0)],1);const mergeBefore=await get(),mergeStage=await choose(exported);assert.equal(mergeStage.merge.ready,true);assert.deepEqual(await get(),mergeBefore);
    const map=Object.fromEntries(mergeStage.merge.idMap.elements.map(e=>[e.source,e.id]));assert.notEqual(map.a,"a");
    const edgePreview=mergeStage.merge.elements.find(e=>e.id===map.v);assert.deepEqual([edgePreview.from,edgePreview.to,edgePreview.fixedLane],[map.a,map.b,{axis:"vertical",coordinate:300}]);
    await waitForEnabled(wsUrl,"#merge-local-document");await evaluateInTab(wsUrl,'document.querySelector("#merge-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const merged=await at(2);lane(merged,map.v,map.a,map.b,"vertical",300);lane(merged,map.h,map.c,map.d,"horizontal",280);lane(merged,map.vv,map.aa,map.bb,"vertical",400);assert.equal(merged.boxes.find(e=>e.id==="a").x,-1000);
    lane(await formBatch([{type:"move",id:map.b,x:600,y:260}],3),map.v,map.a,map.b,"vertical",300);
    assert.deepEqual(edge(await formBatch([release(map.v)],4),map.v).fixedSegments,[]);
    lane(await formBatch([{type:"undo"}],5),map.v,map.a,map.b,"vertical",300);
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");lane(await at(5),map.v,map.a,map.b,"vertical",300);
    console.log("FIXED LANE DOCUMENT roundtrip native vertical x300, horizontal y280, copied x400; reciprocal merge ID "+map.a+", preserved after edit/release/undo/reload.");
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);
    return;
  }
  if(advancedElbowMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null),get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
    const box=(id,x,y)=>({type:"add_shape",kind:"rectangle",id,x,y,width:180,height:80}),l=(axis,coordinate)=>({axis,coordinate});
    const route=Array.from({length:29},(_,i)=>i%2===0?l("vertical",240+20*i):l("horizontal",i%4===1?-80:450));
    const horizontal=[l("horizontal",1300),l("vertical",1800),l("horizontal",700)];
    const set=(lanes,id="edge")=>({type:"set_elbow_route",id,lanes});
    function check(scene,id,from,to,lanes){
      assert.equal(scene.matches,true);const e=scene.connectors.find(e=>e.id===id);assert.equal(e.from,from);assert.equal(e.to,to);assert.equal(e.elbowed,true);
      assert.equal(e.points.length,lanes.length+3);assert.equal(e.fixedSegments.length,lanes.length);assert.equal(e.fixedRoute.length,lanes.length);
      for(let i=0;i<lanes.length;i++){const lane=lanes[i],segment=e.fixedSegments[i];assert.equal(segment.index,i+2);assert.deepEqual([segment.start,segment.end],[e.points[i+1],e.points[i+2]]);assert.equal(e.fixedRoute[i].axis,lane.axis);assert.ok(Math.abs(e.fixedRoute[i].coordinate-lane.coordinate)<.01);}
      assert.ok(scene.boxes.find(b=>b.id===from).boundArrows.includes(id));assert.ok(scene.boxes.find(b=>b.id===to).boundArrows.includes(id));assert.equal(e.style.strokeColor,"#8e24aa");return e;
    }
    await submit([box("a",0,0),box("b",1000,300),{type:"connect",id:"edge",from:"a",to:"b",route:"elbow",style:{strokeColor:"#8e24aa"},heads:{end:"triangle"}},box("c",2000,1500),box("d",2200,500),{type:"connect",id:"horizontal",from:"c",to:"d",route:"elbow",style:{strokeColor:"#8e24aa"},heads:{end:"triangle"}}]);
    await submit([set(route.slice(0,3)),set(horizontal,"horizontal")]);check(await at(2),"edge","a","b",route.slice(0,3));check(await at(2),"horizontal","c","d",horizontal);
    await submit([set(route.slice(0,5))]);check(await at(3),"edge","a","b",route.slice(0,5));
    await submit([set(route.slice(0,7))]);check(await at(4),"edge","a","b",route.slice(0,7));
    await submit([set(route),{type:"set_label",id:"edge",label:"Route label",labelStyle:{fontFamily:2,fontSize:16}}]);const labeled=check(await at(5),"edge","a","b",route);assert.equal(labeled.label,"Route label");assert.equal(labeled.labelId,"__label_edge");
    await submit([{type:"move",id:"b",x:1080,y:330},{type:"resize",id:"a",width:200,height:100}]);check(await at(6),"edge","a","b",route);
    // Confirm actual native rendering, not merely positive structural ACK.
    let pixels=0;for(let i=0;i<25&&pixels<10;i++){pixels=await evaluateInTab(wsUrl,`(()=>{const c=document.querySelector("canvas.excalidraw__canvas.static");if(!c)return 0;const a=c.getContext("2d").getImageData(0,0,c.width,c.height).data;let n=0;for(let j=0;j<a.length;j+=4)if(Math.abs(a[j]-142)<24&&Math.abs(a[j+1]-36)<24&&Math.abs(a[j+2]-170)<24&&a[j+3]>210)n++;return n;})()`);if(pixels<10)await sleep(100);}
    assert.ok(pixels>=10);console.log("ADVANCED ELBOW native stroke pixels="+pixels);
    const movedRoute=route.map(l=>({...l,coordinate:l.coordinate+(l.axis==="vertical"?100:1000)}));
    await submit([{type:"duplicate",items:[{id:"a",newId:"aa"},{id:"b",newId:"bb"},{id:"edge",newId:"ee"}],dx:100,dy:1000}]);const copied=await at(7);check(copied,"edge","a","b",route);assert.equal(check(copied,"ee","aa","bb",movedRoute).labelId,"__label_ee");check(copied,"horizontal","c","d",horizontal);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){fetch(this.href).then(r=>r.text()).then(text=>window.advancedExport=text);return;}return orig.call(this);};})()`);
    const save=async()=>{await evaluateInTab(wsUrl,'window.advancedExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');let text;for(let i=0;i<30&&!text;i++){text=await evaluateInTab(wsUrl,'window.advancedExport??null');if(!text)await sleep(100);}assert.ok(text);return text;};
    const exported=await save(),doc=JSON.parse(exported);assert.equal(doc.elements.find(e=>e.id==="edge").fixedSegments.length,29);assert.equal(doc.elements.find(e=>e.id==="ee").fixedSegments.length,29);assert.equal(doc.elements.find(e=>e.id==="horizontal").fixedSegments.length,3);
    if(process.env.AUTOPRESO_ADVANCED_ROUTE_DIR)await writeFile(path.join(process.env.AUTOPRESO_ADVANCED_ROUTE_DIR,"source-advanced-routes.excalidraw"),exported,"utf8");
    const choose=async(text,expected="Document preview ready.")=>{await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(text)}],"synthetic-advanced.excalidraw",{type:"application/vnd.excalidraw+json"});const input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,expected);return expected==="Document preview ready."?evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#document-preview").textContent)'):null;};
    const before=await get(),preview=await choose(exported);assert.equal(preview.replace.ready,true);assert.deepEqual(preview.replace.elements.find(e=>e.id==="edge").fixedRoute,route);assert.deepEqual(await get(),before);
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const replaced=await at(8);assert.equal(check(replaced,"edge","a","b",route).label,"Route label");assert.equal(check(replaced,"ee","aa","bb",movedRoute).labelId,"__label_ee");check(replaced,"horizontal","c","d",horizontal);
    const reexported=await save(),again=JSON.parse(reexported);for(const id of ["edge","ee","horizontal"]){const a=doc.elements.find(e=>e.id===id),b=again.elements.find(e=>e.id===id);assert.deepEqual([b.x,b.y,b.points,b.fixedSegments,b.startBinding,b.endBinding],[a.x,a.y,a.points,a.fixedSegments,a.startBinding,a.endBinding]);}
    if(process.env.AUTOPRESO_ADVANCED_ROUTE_DIR)await writeFile(path.join(process.env.AUTOPRESO_ADVANCED_ROUTE_DIR,"reexport-advanced-routes.excalidraw"),reexported,"utf8");
    const invalid=JSON.parse(reexported);invalid.elements.find(e=>e.id==="edge").fixedSegments[2].index=5;const stable=await get();await choose(JSON.stringify(invalid),"Native fixed segment must match");assert.deepEqual(await get(),stable);
    await submit([{type:"release_elbow_lane",id:"edge"}]);assert.deepEqual((await at(9)).connectors.find(e=>e.id==="edge").fixedSegments,[]);await submit([{type:"undo"}]);check(await at(10),"edge","a","b",route);
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");check(await at(10),"edge","a","b",route);
    // Explicit merge into a disjoint pre-existing scene where both endpoints
    // and the connector ID collide. Reset correctly invalidates old CLI enrollment.
    await evaluateInTab(wsUrl,'document.querySelector(".reset-session").click()');await waitForRenderedText(wsUrl,"Click again");await evaluateInTab(wsUrl,'document.querySelector(".reset-session").click()');await at(0);
    await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify([box("a",-2000,0),box("b",-1400,200),{type:"connect",id:"edge",from:"a",to:"b",route:"elbow"}]))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');await waitForRenderedText(wsUrl,"Drawing batch applied.");await at(1);
    const mergeBefore=await get(),stage=await choose(exported);assert.equal(stage.merge.ready,true);assert.deepEqual(await get(),mergeBefore);
    const ids=Object.fromEntries(stage.merge.idMap.elements.map(e=>[e.source,e.id]));for(const id of ["a","b","edge"])assert.notEqual(ids[id],id);
    const remapped=stage.merge.elements.find(e=>e.id===ids.edge);assert.deepEqual([remapped.from,remapped.to,remapped.fixedRoute],[ids.a,ids.b,route]);
    await waitForEnabled(wsUrl,"#merge-local-document");await evaluateInTab(wsUrl,'document.querySelector("#merge-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");const merged=await at(2);check(merged,ids.edge,ids.a,ids.b,route);check(merged,ids.horizontal,ids.c,ids.d,horizontal);assert.equal(merged.boxes.find(e=>e.id==="a").x,-2000);assert.deepEqual(merged.connectors.find(e=>e.id==="edge").fixedSegments,[]);
    console.log("ADVANCED ELBOW 3/5/7/29 fixed interior segments, both ordered axes incl reverse, exact native export/replace/reexport, remapped merge, copied endpoint and release/undo/reload preserved.");assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(renderedExportMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
    const downloads=path.join(profile,"downloads");await mkdir(downloads);
    const browserSocket=(await(await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl;
    const browserClient=new WebSocket(browserSocket),downloadEvents=[];
    t.after(()=>browserClient.close());
    await new Promise((resolve,reject)=>{
      browserClient.once("error",reject);browserClient.on("message",raw=>{const m=JSON.parse(raw.toString());
        if(m.id===1){if(m.error)reject(new Error(m.error.message));else resolve();}
        if(m.method?.startsWith("Browser.download"))downloadEvents.push(m);
      });browserClient.once("open",()=>browserClient.send(JSON.stringify({id:1,method:"Browser.setDownloadBehavior",params:{behavior:"allow",downloadPath:downloads,eventsEnabled:true}})));
    });
    const pageClient=new WebSocket(wsUrl),pagePending=new Map(),resourceRequests=[];let pageId=0;
    t.after(()=>pageClient.close());
    pageClient.on("message",raw=>{const m=JSON.parse(raw.toString()),task=pagePending.get(m.id);if(task){pagePending.delete(m.id);if(m.error)task.reject(new Error(m.error.message));else task.resolve(m.result);}
      if(m.method==="Network.requestWillBeSent")resourceRequests.push({url:m.params.request.url,type:m.params.type});});
    await new Promise((resolve,reject)=>{pageClient.once("open",resolve);pageClient.once("error",reject);});
    const pageCommand=(method,params={})=>new Promise((resolve,reject)=>{const id=++pageId;pagePending.set(id,{resolve,reject});pageClient.send(JSON.stringify({id,method,params}));});
    const pageEval=async expression=>(await pageCommand("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true})).result?.value;
    await pageCommand("Network.enable");
    const click=async(id)=>{await waitForEnabled(wsUrl,"#"+id);await commandInTab(wsUrl,"Runtime.evaluate",{expression:`document.querySelector(${JSON.stringify("#"+id)}).click()`,userGesture:true});};
    const file=async(name)=>{for(let i=0;i<80;i++){
      const notice=await evaluateInTab(wsUrl,'document.querySelector("#rendered-export-notice")?.textContent');
      if(notice?.startsWith("Rendered export not downloaded"))throw new Error(notice);
      try{const bytes=await readFile(path.join(downloads,name));const start=downloadEvents.find(e=>e.method==="Browser.downloadWillBegin"&&e.params?.suggestedFilename===name);const completed=start&&downloadEvents.some(e=>e.method==="Browser.downloadProgress"&&e.params?.guid===start.params.guid&&e.params?.state==="completed");if(bytes.length&&(!nativeFontMode||completed&&bytes.toString("utf8").trimEnd().endsWith("</svg>")))return bytes;}catch{}await sleep(100);
    }throw new Error("Download not received: "+name+"; notice="+await evaluateInTab(wsUrl,'document.querySelector("#rendered-export-notice")?.textContent')+"; fixture files="+JSON.stringify(await readdir(downloads))+"; browser events="+JSON.stringify(downloadEvents.map(e=>({method:e.method,state:e.params?.state,suggestedFilename:e.params?.suggestedFilename}))));};
    const exported=async(id,name)=>{
      assert.equal(await pageEval('document.fonts.ready.then(()=>document.fonts.status)'),"loaded");
      const start=resourceRequests.length;await click(id);const bytes=await file(name);
      const outside=resourceRequests.slice(start).filter(r=>/^https?:/.test(r.url)&&!r.url.startsWith(url+"/"));
      assert.equal(outside.length,0,"rendered export must not request an external resource");return bytes;
    };

    if(nativeFontMode){
      const dir=process.env.AUTOPRESO_NATIVE_FONT_DIR;if(!dir){t.skip("Explicit native WOFF2 fixture directory unavailable.");return;}
      const cases=[{"id":"excalLatin","family":5,"text":"Native Excalifont","names":["Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2"]},{"id":"multiShard","family":5,"text":"Excalifont Γ Ж","names":["Excalifont-Regular-b9dcf9d2e50a1eaf42fc664b50a3fd0d.woff2","Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2","Excalifont-Regular-41b173a47b57366892116a575a43e2b6.woff2"]},{"id":"comic","family":8,"text":"Comic Shanns","names":["ComicShanns-Regular-279a7b317d12eb88de06167bd672b4b4.woff2"]},{"id":"virgil","family":1,"text":"Virgil lettering","names":["Virgil-Regular.woff2"]},{"id":"cascadia","family":3,"text":"Cascadia code","names":["CascadiaCode-Regular.woff2"]},{"id":"nunito","family":6,"text":"Nunito lettering","names":["Nunito-Regular-XRXI3I6Li01BKofiOc5wtlZ2di8HDIkhdTQ3j6zbXWjgeg.woff2"]},{"id":"lilita","family":7,"text":"Lilita title","names":["Lilita-Regular-i7dPIFZ9Zz-WBtRtedDbYEF8RXi4EwQ.woff2"]},{"id":"cjk","family":5,"text":"Native 中文","names":["Xiaolai-Regular-145aa02cdd91946e67dc934e1acffe75.woff2","Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2"]},{"id":"cjkOnly","family":5,"text":"中文","names":["Xiaolai-Regular-145aa02cdd91946e67dc934e1acffe75.woff2"]}];const extraDir=process.env.AUTOPRESO_XIAOLAI_FIXTURE_DIR;if(extraDir)cases.push({id:"liberation",family:9,text:"Liberation Sans",names:["LiberationSans-Regular.woff2"]},...[{"id":"newCjkAll","family":5,"text":"Native \u4e16\u754c\u3053\u3093\u306b\u3061\u306f\u30ab\u30bf\u30ab\u30ca\ud55c\uae00\u4e2d\u6587","names":["Xiaolai-Regular-f8ee5d36068a42b51d0e4a1116cfcec1.woff2","Xiaolai-Regular-cfb211578629b7e8153b37240de6a9d5.woff2","Xiaolai-Regular-59e9ff77b0efaf684bc09274fb6908c9.woff2","Xiaolai-Regular-6ae5b42180ad70b971c91e7eefb8eba2.woff2","Xiaolai-Regular-642b26e2e5f5fb780b51b593dbc8c851.woff2","Xiaolai-Regular-145aa02cdd91946e67dc934e1acffe75.woff2","Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2"]}]);const indicRoot=process.env.AUTOPRESO_INDIC_SVG_FONT_DIR;if(indicRoot)cases.push({id:"indicPortable",family:5,text:"Latin क्षेत्र शिक्षा తెలుగు క్షేత్రం",names:["Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2","NotoSansDevanagari-Regular.ttf","NotoSansTelugu-Regular.ttf"]},{id:"indicTamil",family:5,text:"Latin क्षेत्र शिक्षा తెలుగు క్షేత్రం முடிவு தொடக்கம்",names:["Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2","NotoSansDevanagari-Regular.ttf","NotoSansTelugu-Regular.ttf","NotoSansTamil-Regular.ttf"]});const chosen=process.env.AUTOPRESO_NATIVE_FONT_CASE,selected=chosen?cases.filter(c=>chosen.split(",").includes(c.id)):cases;assert.ok(selected.length);
      const setFonts=async files=>{await pageCommand("DOM.enable");const {root}=await pageCommand("DOM.getDocument");const {nodeId}=await pageCommand("DOM.querySelector",{nodeId:root.nodeId,selector:"#portable-svg-fonts"});await pageCommand("DOM.setFileInputFiles",{nodeId,files});};
      let previous=null;
      for(const row of selected){
        await submit([...(previous?[{type:"delete",ids:[previous]}]:[]),{type:"add_text",id:row.id,text:row.text,x:100,y:100,typography:{fontFamily:row.family,fontSize:36}}]);previous=row.id;
        const before=await at(nextRevision),revision=nextRevision;assert.equal(before.matches,true);
        await pageEval("document.fonts.ready.then(()=>document.fonts.status)");
        const readiness=await pageEval(`(()=>[...document.fonts].filter(f=>f.status==="loaded").map(f=>({family:f.family,unicodeRange:f.unicodeRange,weight:f.weight})))()`);
        console.log("PINNED NATIVE FONT READINESS",row.id,JSON.stringify(readiness));
        const paths=row.names.map(name=>indicRoot&&name.endsWith(".ttf")?path.join(indicRoot,name):extraDir&&existsSync(path.join(extraDir,name))?path.join(extraDir,name):path.join(dir,name));
        let indicScene;
        if(row.id==="indicPortable"||row.id==="indicTamil"){
          const {checkIndicProfile}=await import("./indic-svg-offline-proof.js");
          indicScene=await checkIndicProfile({downloads,revision,profile:process.env.AUTOPRESO_INDIC_SVG_PROFILE==="2"?"noto-indic-v2":process.env.AUTOPRESO_INDIC_SVG_PROFILE==="1",click,pageEval});
          assert.deepEqual(await at(revision),before);
          if(process.env.AUTOPRESO_INDIC_PROFILE_ADMISSION_ONLY==="1")continue;
        }
        if(row.id==="newCjkAll"){const mismatching=path.join(profile,"ordinary-unknown.woff2");const changed=Buffer.from(await readFile(paths[0]));changed[changed.length-1]^=1;await writeFile(mismatching,changed);await setFonts([mismatching,...paths.slice(1)]);await click("export-rendered-svg");await waitForRenderedText(wsUrl,"Only exact pinned native WOFF2 fonts are qualified.");assert.ok(!(await readdir(downloads)).includes(`autopreso-revision-${revision}.svg`));await setFonts(paths.slice(0,4));await click("export-rendered-svg");await waitForRenderedText(wsUrl,"No selected embeddable local font matches");assert.ok(!(await readdir(downloads)).includes(`autopreso-revision-${revision}.svg`));}
        if(row.id==="multiShard"){await setFonts([paths[1]]);await click("export-rendered-svg");await waitForRenderedText(wsUrl,"No selected embeddable local font matches");assert.ok(!(await readdir(downloads)).includes(`autopreso-revision-${revision}.svg`));}
        if(row.id==="indicPortable"||row.id==="indicTamil"){await setFonts(["1","2"].includes(process.env.AUTOPRESO_INDIC_SVG_PROFILE)?[]:paths.filter(f=>!f.endsWith(".woff2")));await click("export-rendered-svg");await waitForRenderedText(wsUrl,"No selected embeddable local font matches");assert.ok(!(await readdir(downloads)).includes(`autopreso-revision-${revision}.svg`));}
        await setFonts(["indicPortable","indicTamil"].includes(row.id)&&["1","2"].includes(process.env.AUTOPRESO_INDIC_SVG_PROFILE)?paths.filter(f=>!f.endsWith(".ttf")):paths);
        const data=await exported("export-rendered-svg",`autopreso-revision-${revision}.svg`),markup=data.toString("utf8");
        const embedded=[...markup.matchAll(/data:font\/(?:woff2|ttf);base64,([A-Za-z0-9+/=]+)/g)].map(m=>createHash("sha256").update(Buffer.from(m[1],"base64")).digest("hex")).sort();
        const expected=(await Promise.all(paths.map(async f=>createHash("sha256").update(await readFile(f)).digest("hex")))).sort();
        console.log("SVG diagnostic",row.id,markup.slice(0,220).replace(/base64,.*/,"base64,[omitted]"),"text",/<text\b/.test(markup),"format markers",[...markup.matchAll(/data:font\/[a-z0-9]+;base64,/g)].map(m=>m[0]),"bytes",data.length);
        assert.deepEqual(embedded,expected);assert.match(markup,/font notice:/);if(row.id==="liberation")assert.match(markup,/special exception/);
        await pageCommand("Network.emulateNetworkConditions",{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
        const proof=await pageEval(`(async()=>{const markup=${JSON.stringify(markup)},verifyEveryFace=${JSON.stringify(row.id==="newCjkAll")},doc=new DOMParser().parseFromString(markup,"image/svg+xml"),n=doc.querySelector("text"),text=n?.textContent,family=n?.getAttribute("font-family"),styles=[...doc.querySelectorAll("style")].filter(s=>s.textContent.includes("@font-face"));
          for(const s of styles)s.remove();const absent=new XMLSerializer().serializeToString(doc),fill=n?.getAttribute("fill");n?.remove();const noText=new XMLSerializer().serializeToString(doc);const pixels=async input=>{const blob=new Blob([input],{type:"image/svg+xml"}),u=URL.createObjectURL(blob);try{const img=new Image();img.src=u;await img.decode();const c=document.createElement("canvas");c.width=img.naturalWidth;c.height=img.naturalHeight;const ctx=c.getContext("2d");ctx.drawImage(img,0,0);if(input===markup||verifyEveryFace&&input.includes("@font-face")){let prev=null,stable=0;for(let n=0;n<30;n++){const a=ctx.getImageData(0,0,c.width,c.height).data;if(a.some((v,j)=>j%4!==3&&v<100)&&prev&&a.every((v,j)=>v===prev[j])){if(++stable>=3)break;}else stable=0;prev=a;await new Promise(r=>setTimeout(r,100));ctx.clearRect(0,0,c.width,c.height);ctx.drawImage(img,0,0);}}return {data:ctx.getImageData(0,0,c.width,c.height).data,width:c.width,height:c.height};}finally{URL.revokeObjectURL(u);}};
          const original=await pixels(markup),fallback=await pixels(absent),blank=await pixels(noText);let diff=0,ink=0,textDiff=0;for(let i=0;i<original.data.length;i+=4){if(original.data[i]<100&&original.data[i+1]<100&&original.data[i+2]<100&&original.data[i+3]>200)ink++;if(original.data.subarray(i,i+4).some((v,j)=>v!==fallback.data[i+j]))diff++;if(original.data.subarray(i,i+4).some((v,j)=>v!==blank.data[i+j]))textDiff++;}
          const perFace={};if(verifyEveryFace){const own=new DOMParser().parseFromString(markup,"image/svg+xml"),style=[...own.querySelectorAll("style")].find(s=>s.textContent.includes("@font-face")),css=style.textContent,rules=[...css.matchAll(/@font-face\\{font-family:([^;]+);[^}]+\\}/g)];for(const rule of rules){style.textContent=css.replace(rule[0],"");const without=await pixels(new XMLSerializer().serializeToString(own));let count=0;for(let i=0;i<original.data.length;i+=4)if(original.data.subarray(i,i+4).some((v,j)=>v!==without.data[i+j]))count++;perFace[rule[1]]=count;}}return {text,family,width:original.width,height:original.height,ink,fill,textAbsentPixelDifference:textDiff,missingFacePixelDifference:diff,perFace,offline:!navigator.onLine};})()`);
        assert.equal(proof.text,row.text);assert.match(proof.family,/AutoPresoPinned/);assert.equal(proof.offline,true);assert.ok(proof.textAbsentPixelDifference>10&&proof.missingFacePixelDifference>10,JSON.stringify(proof));if(row.id==="newCjkAll"){assert.equal(Object.keys(proof.perFace).length,paths.length);assert.ok(Object.values(proof.perFace).every(v=>Number(v)>10),JSON.stringify(proof));}assert.deepEqual(await at(revision),before);
        if(row.id==="indicPortable"||row.id==="indicTamil"){await pageCommand("Network.emulateNetworkConditions",{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});const {checkIndicFile}=await import("./indic-svg-offline-proof.js");await checkIndicFile({port,downloads,revision,expected:row.text,profile:process.env.AUTOPRESO_INDIC_SVG_PROFILE==="2"?"noto-indic-v2":process.env.AUTOPRESO_INDIC_SVG_PROFILE==="1",click,pageCommand,pageEval,scene:indicScene});}
        console.log("PINNED NATIVE FONT SVG offline",row.id,"sha256",createHash("sha256").update(data).digest("hex"),"embedded identities",JSON.stringify(embedded),"proof",JSON.stringify(proof));
        await pageCommand("Network.emulateNetworkConditions",{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
      }
      assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
    }
    await at(0);await click("export-rendered-png");await waitForRenderedText(wsUrl,"Empty drawing");assert.deepEqual(await readdir(downloads),[]);
    await submit([{type:"add_shape",id:"blue",kind:"rectangle",x:200,y:30,width:160,height:100,style:{backgroundColor:"#0000ff",fillStyle:"solid",strokeColor:"#0000ff",roughness:0}},
      {type:"add_shape",id:"green",kind:"ellipse",x:1100,y:200,width:140,height:100,style:{backgroundColor:"#00ff00",fillStyle:"solid",strokeColor:"#00ff00",roughness:0}},
      {type:"connect",id:"edge",from:"blue",to:"green",route:"elbow",style:{strokeColor:"#aa11aa",roughness:0,strokeWidth:2}},{type:"set_elbow_lane",id:"edge",axis:"vertical",coordinate:650}]);
    await evaluateInTab(wsUrl,`(()=>{const c=document.createElement("canvas");c.width=32;c.height=24;const ctx=c.getContext("2d");ctx.fillStyle="#ff0000";ctx.fillRect(0,0,32,24);const data=c.toDataURL("image/png").split(",")[1];const f=new File([Uint8Array.from(atob(data),x=>x.charCodeAt(0))],"synthetic-image.png",{type:"image/png"});const input=document.querySelector("#local-image-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await click("insert-local-image");await waitForRenderedText(wsUrl,"Image accepted; inspect the native canvas");nextRevision++;
    const initial=await at(2);assert.equal(initial.matches,true);assert.equal(initial.images.length,1);assert.equal(initial.connectors[0].fixedSegments.length,1);assert.equal(initial.connectors[0].fixedSegments[0].index,2);assert.equal(initial.connectors[0].fixedLane.axis,"vertical");assert.ok(Math.abs(initial.connectors[0].fixedLane.coordinate-650)<.01);
    const snapshot=await get();
    const verifyView=async op=>{
      const old=await evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#native-view-summary")?.textContent||"null")');
      await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify([op]))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
      await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');
      for(let j=0;j<30;j++){const s=await evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#native-view-summary")?.textContent||"null")');if(s?.rendered&&s.requestId!==old?.requestId)return s;await sleep(100);}throw new Error("Native view receipt unavailable");
    };
    const view=await verifyView({type:"set_view",ids:["blue"],scrollX:-120,scrollY:40,zoom:.5,grid:true,background:"#fefefe",theme:"light"});
    const png=await exported("export-rendered-png","autopreso-revision-2.png");assert.deepEqual([...png.subarray(0,8)],[137,80,78,71,13,10,26,10]);
    assert.ok(png.readUInt32BE(16)>1200);assert.ok(png.readUInt32BE(20)>=300);let chunkOffset=8;
    while(chunkOffset<png.length){const length=png.readUInt32BE(chunkOffset),type=png.toString("ascii",chunkOffset+4,chunkOffset+8);assert.ok(!["tEXt","iTXt","zTXt"].includes(type),"no embedded scene text chunk");chunkOffset+=12+length;}
    assert.equal(chunkOffset,png.length);
    const svg=await exported("export-rendered-svg","autopreso-revision-2.svg");const markup=svg.toString("utf8");
    assert.match(markup,/<svg\b/);assert.match(markup,/data:image\/png;base64,/);assert.doesNotMatch(markup,/https?:\/\/[^\s"']+\.(?:woff2|png|jpg)/i);
    assert.deepEqual(await get(),snapshot);assert.deepEqual((await at(2)),initial);
    const afterView=await verifyView({type:"set_view",grid:true});
    for(const key of ["ids","scrollX","scrollY","zoom","theme","background","grid"])assert.deepEqual(afterView[key],view[key],"unchanged native view "+key);
    await submit([{type:"add_text",id:"caption",text:"PNG retained caption",x:220,y:600,typography:{fontFamily:2,fontSize:32}},{type:"add_text",id:"defaultCaption",text:"Native font",x:650,y:600,typography:{fontFamily:5,fontSize:32}}]);
    await click("export-rendered-svg");await waitForRenderedText(wsUrl,"Portable SVG with text");assert.ok(!(await readdir(downloads)).includes("autopreso-revision-3.svg"));
    const caption=await exported("export-rendered-png","autopreso-revision-3.png");assert.ok(caption.readUInt32BE(20)>600);
    await submit([{type:"add_shape",id:"far",kind:"rectangle",x:8000,y:100,width:160,height:100}]);
    await click("export-rendered-png");await waitForRenderedText(wsUrl,"Natural export bounds");assert.ok(!(await readdir(downloads)).includes("autopreso-revision-4.png"));
    await submit([{type:"undo"}]);
    // Delay the ordinary native canvas encoding result in this disposable
    // fixture, then advance the scene while the old export is outstanding.
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLCanvasElement.prototype.toBlob;HTMLCanvasElement.prototype.toBlob=function(cb,...args){HTMLCanvasElement.prototype.toBlob=orig;return orig.call(this,blob=>{window.releaseRenderExport=()=>cb(blob);},...args);};})()`);
    await click("export-rendered-png");for(let j=0;j<50&&!await evaluateInTab(wsUrl,'typeof window.releaseRenderExport==="function"');j++)await sleep(100);
    assert.equal(await evaluateInTab(wsUrl,'typeof window.releaseRenderExport==="function"'),true);
    await submit([{type:"move",id:"blue",x:220,y:60}]);await evaluateInTab(wsUrl,'window.releaseRenderExport()');await waitForRenderedText(wsUrl,"Current drawing or export appearance changed");
    assert.ok(!(await readdir(downloads)).includes("autopreso-revision-5.png"));
    await submit([{type:"delete",ids:["caption","defaultCaption"]},{type:"add_frame",id:"namedFrame",name:"Frame name",x:100,y:400,width:600,height:200,ids:[]}]);
    await click("export-rendered-svg");await waitForRenderedText(wsUrl,"Portable SVG with text");assert.ok(!(await readdir(downloads)).includes("autopreso-revision-7.svg"));
    const framePng=await exported("export-rendered-png","autopreso-revision-7.png");
    let textSvg;
    if(process.env.AUTOPRESO_PORTABLE_FONT_PATH&&process.env.AUTOPRESO_WRONG_FONT_PATH){
      await submit([{type:"set_image_crop",id:initial.images[0].id,crop:{x:2,y:0,width:30,height:24,naturalWidth:32,naturalHeight:24}},{type:"set_style",id:initial.images[0].id,style:{roundness:"round"}},{type:"set_label",id:"blue",label:"Label",labelStyle:{fontFamily:2,fontSize:16,strokeColor:"#000000"}},
        {type:"add_text",id:"portableCaption",text:"Portable caption\nRight aligned",x:220,y:650,typography:{fontFamily:2,fontSize:26,textAlign:"right"}}]);
      const selected=await at(8);assert.equal(selected.matches,true);
      // Exact authorized local font files, selected via the real input.
      const setFont=async file=>{await pageCommand("DOM.enable");const {root}=await pageCommand("DOM.getDocument");const {nodeId}=await pageCommand("DOM.querySelector",{nodeId:root.nodeId,selector:"#portable-svg-fonts"});await pageCommand("DOM.setFileInputFiles",{nodeId,files:[file]});};
      await setFont(process.env.AUTOPRESO_WRONG_FONT_PATH);await click("export-rendered-svg");await waitForRenderedText(wsUrl,"No selected embeddable local font matches");
      assert.ok(!(await readdir(downloads)).includes("autopreso-revision-8.svg"));
      await setFont(process.env.AUTOPRESO_PORTABLE_FONT_PATH);
      textSvg=await exported("export-rendered-svg","autopreso-revision-8.svg");
      const txt=textSvg.toString("utf8");assert.match(txt,/image-clipPath-/);assert.match(txt,/mask-image-crop-/);assert.match(txt,/@font-face\{font-family:AutoPresoPortable0;src:url\(data:font\/ttf;base64,/);
      const texts=await pageEval(`(()=>{const d=new DOMParser().parseFromString(${JSON.stringify(txt)},"image/svg+xml");return Array.from(d.querySelectorAll("text")).map(e=>({text:e.textContent,family:e.getAttribute("font-family"),anchor:e.getAttribute("text-anchor")}));})()`);
      assert.deepEqual(texts.map(t=>t.text).sort(),["Label","Frame name","Portable caption","Right aligned"].sort());
      assert.ok(texts.every(t=>t.family==="AutoPresoPortable0"));assert.equal(texts.find(t=>t.text==="Right aligned").anchor,"end");
      const embedded=txt.match(/data:font\/ttf;base64,([A-Za-z0-9+/=]+)/)?.[1];assert.ok(embedded);assert.equal(createHash("sha256").update(Buffer.from(embedded,"base64")).digest("hex"),createHash("sha256").update(await readFile(process.env.AUTOPRESO_PORTABLE_FONT_PATH)).digest("hex"));
      console.log("PORTABLE TEXT SVG actual embedded source bytes",Buffer.from(embedded,"base64").length,"native text",JSON.stringify(texts));
      assert.deepEqual(await at(8),selected);
    }
    // Explicit native export options: scope uses the actual verified selection,
    // scale/padding affect both output types, and selection excludes other scene objects.
    const control=async(id,value)=>evaluateInTab(wsUrl,`(()=>{const e=document.getElementById(${JSON.stringify(id)}),v=${JSON.stringify(value)};if(e.type==="checkbox"){if(e.checked!==v)e.click();return;}const proto=e.tagName==="SELECT"?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,"value").set.call(e,String(v));e.dispatchEvent(new Event(e.tagName==="SELECT"?"change":"input",{bubbles:true}));})()`);
    await verifyView({type:"set_view",ids:["green"]});await control("rendered-export-scope","selected");await control("rendered-export-scale",2);await control("rendered-export-padding",20);await control("rendered-export-background",false);
    const chosenRevision=nextRevision,selectedScene=await get();
    const selectedPng=await exported("export-rendered-png",`autopreso-revision-${chosenRevision}-selected-2x.png`),selectedSvg=await exported("export-rendered-svg",`autopreso-revision-${chosenRevision}-selected-2x.svg`);
    assert.equal(selectedPng.readUInt32BE(16),360);assert.equal(selectedPng.readUInt32BE(20),280);assert.match(selectedSvg.toString("utf8"),/viewBox="0 0 180 140"/);assert.match(selectedSvg.toString("utf8"),/width="360"/);assert.deepEqual(await get(),selectedScene);
    let selectedLabelSvg;
    if(textSvg){await verifyView({type:"set_view",ids:["blue"]});await control("rendered-export-scale",1);selectedLabelSvg=await exported("export-rendered-svg",`autopreso-revision-${chosenRevision}-selected.svg`);const actual=await pageEval(`(()=>{const d=new DOMParser().parseFromString(${JSON.stringify(selectedLabelSvg.toString("utf8"))},"image/svg+xml");return Array.from(d.querySelectorAll("text")).map(e=>({text:e.textContent,family:e.getAttribute("font-family")}));})()`);assert.deepEqual(actual,[{text:"Label",family:"AutoPresoPortable0"}]);assert.deepEqual(await get(),selectedScene);}
    await submit([{type:"add_shape",id:"frameOwner",kind:"rectangle",x:160,y:450,width:100,height:80,style:{backgroundColor:"#ffaa00",fillStyle:"solid",strokeColor:"#ffaa00",roughness:0}},
      {type:"add_shape",id:"frameUnrelated",kind:"rectangle",x:450,y:450,width:100,height:80,style:{backgroundColor:"#9900ff",fillStyle:"solid",strokeColor:"#9900ff",roughness:0}},
      {type:"set_frame_members",id:"namedFrame",ids:["frameOwner"]}]);
    const frameRevision=nextRevision;await verifyView({type:"set_view",ids:["namedFrame"]});await control("rendered-export-scope","frame");await control("rendered-export-scale",1);
    assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#rendered-export-padding").disabled&&document.querySelector("#rendered-export-padding").value==="0"'),true);
    const frameOnlyPng=await exported("export-rendered-png",`autopreso-revision-${frameRevision}-frame.png`),frameOnlySvg=await exported("export-rendered-svg",`autopreso-revision-${frameRevision}-frame.svg`);
    assert.deepEqual([frameOnlyPng.readUInt32BE(16),frameOnlyPng.readUInt32BE(20)],[600,200]);assert.match(frameOnlySvg.toString("utf8"),/viewBox="0 0 600 200"/);assert.doesNotMatch(frameOnlySvg.toString("utf8"),/<text\b/);
    await control("rendered-export-scope","selected");await control("rendered-export-frame-name","false");await control("rendered-export-frame-outline","false");await control("rendered-export-frame-clip","true");
    const selectedFrameSvg=await exported("export-rendered-svg",`autopreso-revision-${frameRevision}-selected.svg`);assert.match(selectedFrameSvg.toString("utf8"),/viewBox="0 0 640 240"/);assert.doesNotMatch(selectedFrameSvg.toString("utf8"),/<text\b/);
    // The scene revision can stay unchanged while the verified selection changes.
    await verifyView({type:"set_view",ids:["green"]});await control("rendered-export-scale",3);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLCanvasElement.prototype.toBlob;HTMLCanvasElement.prototype.toBlob=function(cb,...args){HTMLCanvasElement.prototype.toBlob=orig;return orig.call(this,blob=>{window.releaseScopeExport=()=>cb(blob);},...args);};})()`);
    await click("export-rendered-png");for(let j=0;j<50&&!await evaluateInTab(wsUrl,'typeof window.releaseScopeExport==="function"');j++)await sleep(100);
    assert.equal(await evaluateInTab(wsUrl,'typeof window.releaseScopeExport==="function"'),true);await verifyView({type:"set_view",ids:["blue"]});await evaluateInTab(wsUrl,'window.releaseScopeExport()');await waitForRenderedText(wsUrl,"Current drawing or export appearance changed");assert.ok(!(await readdir(downloads)).includes(`autopreso-revision-${frameRevision}-selected-3x.png`));
    await control("rendered-export-scope","whole");await control("rendered-export-padding",100);await click("export-rendered-png");await waitForRenderedText(wsUrl,"Natural export bounds");assert.ok(!(await readdir(downloads)).includes(`autopreso-revision-${frameRevision}-3x.png`));
    // Reopen the actual downloaded bytes without external resources in the
    // disposable browser. Pixel landmarks are independent of scene receipts.
    await pageCommand("Network.emulateNetworkConditions",{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
    assert.equal(await pageEval("navigator.onLine"),false,"actual disposable browser held offline during reopen");
    const closure=await pageEval(`(()=>{const d=new DOMParser().parseFromString(${JSON.stringify(markup)},"image/svg+xml"),root=d.documentElement,nodes=[root,...root.querySelectorAll("*")],ids=new Set(nodes.map(n=>n.id).filter(Boolean));return {tag:root.localName,hasText:!!root.querySelector("text"),metadata:[...root.querySelectorAll("metadata")].every(n=>!n.childNodes.length),closed:nodes.every(n=>[...n.attributes].filter(a=>a.localName==="href").every(a=>a.value.startsWith("data:image/png;base64,")||a.value.startsWith("#")&&ids.has(a.value.slice(1))))};})()`);
    assert.deepEqual(closure,{tag:"svg",hasText:false,metadata:true,closed:true});
    const reopen=async(bytes,mime)=>pageEval(`(async()=>{const blob=new Blob([Uint8Array.from(atob(${JSON.stringify(bytes.toString("base64"))}),x=>x.charCodeAt(0))],{type:${JSON.stringify(mime)}});const u=URL.createObjectURL(blob);try{const i=new Image();i.src=u;await i.decode();const c=document.createElement("canvas");c.width=i.naturalWidth;c.height=i.naturalHeight;const ctx=c.getContext("2d");ctx.drawImage(i,0,0);const a=ctx.getImageData(0,0,c.width,c.height).data;let red=0,blue=0,green=0,darkBottom=0,frameTitle=0,darkInk=0,alphaZero=0,orange=0,purple=0,laneColumns={};for(let j=0;j<a.length;j+=4){if(a[j+3]===0)alphaZero++;if(a[j]<100&&a[j+1]<100&&a[j+2]<100&&a[j+3]>200)darkInk++;if(a[j]>245&&Math.abs(a[j+1]-170)<20&&a[j+2]<30&&a[j+3]>220)orange++;if(Math.abs(a[j]-153)<20&&a[j+1]<30&&a[j+2]>245&&a[j+3]>220)purple++;if(a[j]>220&&a[j+1]<30&&a[j+2]<30)red++;if(a[j]<30&&a[j+1]<30&&a[j+2]>220)blue++;if(a[j]<30&&a[j+1]>220&&a[j+2]<30)green++;const y=Math.floor(j/4/c.width),x=j/4%c.width;if(Math.abs(a[j]-170)<25&&a[j+1]<60&&Math.abs(a[j+2]-170)<25&&a[j+3]>200)laneColumns[x]=(laneColumns[x]||0)+1;if(y>500&&a[j]<100&&a[j+1]<100&&a[j+2]<100&&a[j+3]>200)darkBottom++;if(y>=370&&y<408&&x>=90&&x<350&&a[j]<220&&a[j+1]<220&&a[j+2]<220&&a[j+3]>200)frameTitle++;}return {width:c.width,height:c.height,red,blue,green,darkBottom,frameTitle,darkInk,alphaZero,orange,purple,laneColumn:Math.max(0,...Object.values(laneColumns))};}finally{URL.revokeObjectURL(u);}})()`);
    const raster=await reopen(png,"image/png"),vector=await reopen(svg,"image/svg+xml"),captionRaster=await reopen(caption,"image/png"),frameRaster=await reopen(framePng,"image/png");
    for(const result of [raster,vector,captionRaster,frameRaster])assert.ok(result.red>20&&result.blue>100&&result.green>100,JSON.stringify(result));
    assert.ok(raster.laneColumn>70&&vector.laneColumn>70,"actual downloaded PNG and portable SVG retain the fixed vertical lane after offline reopen");
    assert.ok(captionRaster.darkBottom>20,"actual rasterized caption pixels survive offline reopen");
    assert.ok(frameRaster.frameTitle>8,"native generated frame-title pixels survive offline reopen");
    assert.equal(await pageEval("navigator.onLine"),false,"offline state retained through actual reopen");
    if(textSvg){
      const portable=await reopen(textSvg,"image/svg+xml");assert.ok(portable.darkBottom>20&&portable.frameTitle>8&&portable.red>20&&portable.blue>100&&portable.green>100&&portable.laneColumn>70,JSON.stringify(portable));
      const fontProof=await pageEval(`(async()=>{const markup=${JSON.stringify(textSvg.toString("utf8"))},doc=new DOMParser().parseFromString(markup,"image/svg+xml"),serialize=()=>new XMLSerializer().serializeToString(doc);
        for(const n of doc.querySelectorAll("style"))if(n.textContent.includes("@font-face"))n.remove();const noFace=serialize();
        for(const n of doc.querySelectorAll("text"))n.setAttribute("font-family","Helvetica, Segoe UI Emoji");const nativeFace=serialize();
        const pixels=async text=>{const blob=new Blob([text],{type:"image/svg+xml"}),url=URL.createObjectURL(blob);try{const i=new Image();i.src=url;await i.decode();const c=document.createElement("canvas");c.width=i.naturalWidth;c.height=i.naturalHeight;const ctx=c.getContext("2d");ctx.drawImage(i,0,0);return ctx.getImageData(0,0,c.width,c.height).data;}finally{URL.revokeObjectURL(url);}};
        const original=await pixels(markup),fallback=await pixels(noFace),native=await pixels(nativeFace),difference=(a,b)=>{let count=0;for(let i=0;i<a.length;i+=4)if(a[i]!==b[i]||a[i+1]!==b[i+1]||a[i+2]!==b[i+2]||a[i+3]!==b[i+3])count++;return count;};
        return {fontAbsentPixelDifference:difference(original,fallback),nativeLocalReferencePixelDifference:difference(original,native),offline:!navigator.onLine};})()`);
      assert.ok(fontProof.fontAbsentPixelDifference>100,"offline text rendering actually depends on the embedded face");
      assert.equal(fontProof.nativeLocalReferencePixelDifference,0,"embedded glyph pixels match the actual local native-family reference in this browser");assert.equal(fontProof.offline,true);
      console.log("PORTABLE TEXT SVG offline pixel receipt",JSON.stringify(portable),"font proof",JSON.stringify(fontProof));
    }
    const scopedRaster=await reopen(selectedPng,"image/png"),scopedVector=await reopen(selectedSvg,"image/svg+xml"),frameOnlyRaster=await reopen(frameOnlyPng,"image/png"),frameOnlyVector=await reopen(frameOnlySvg,"image/svg+xml"),frameSelection=await reopen(selectedFrameSvg,"image/svg+xml");
    for(const o of [scopedRaster,scopedVector]){assert.deepEqual([o.width,o.height],[360,280]);assert.ok(o.green>100&&o.alphaZero>100&&o.red===0&&o.blue===0,JSON.stringify(o));}
    for(const o of [frameOnlyRaster,frameOnlyVector]){assert.deepEqual([o.width,o.height],[600,200]);assert.ok(o.orange>100&&o.alphaZero>100&&o.purple===0&&o.red===0&&o.blue===0&&o.green===0,JSON.stringify(o));}
    assert.deepEqual([frameSelection.width,frameSelection.height],[640,240]);assert.ok(frameSelection.orange>100&&frameSelection.alphaZero>100&&frameSelection.purple===0,JSON.stringify(frameSelection));
    if(selectedLabelSvg){const labelOnly=await reopen(selectedLabelSvg,"image/svg+xml");assert.deepEqual([labelOnly.width,labelOnly.height],[200,140]);assert.ok(labelOnly.blue>100&&labelOnly.darkInk>10&&labelOnly.alphaZero>100&&labelOnly.green===0&&labelOnly.red===0,JSON.stringify(labelOnly));console.log("SCOPED selected shape with native bound label offline",JSON.stringify(labelOnly));}
    console.log("SCOPED RENDERED EXPORT offline actual receipts",JSON.stringify({scopedRaster,scopedVector,frameOnlyRaster,frameOnlyVector,frameSelection}));
    assert.equal(downloadEvents.filter(e=>e.method==="Browser.downloadProgress"&&e.params?.state==="completed").length,textSvg?11:9,"actual browser downloads completed");
    if(process.env.AUTOPRESO_RENDERED_LANE_FIXTURE_DIR){await writeFile(path.join(process.env.AUTOPRESO_RENDERED_LANE_FIXTURE_DIR,"synthetic-fixed-lane.png"),png);await writeFile(path.join(process.env.AUTOPRESO_RENDERED_LANE_FIXTURE_DIR,"synthetic-fixed-lane.svg"),svg);}
    console.log("Rendered download offline pixel receipts "+JSON.stringify({raster,vector,captionRaster,frameRaster}));
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(documentMode){
    const stateAt=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
    const formBatch=async(operations,revision)=>{
      await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify(operations))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
      await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');
      await waitForRenderedText(wsUrl,"Drawing batch applied.");return stateAt(revision);
    };
    await submit([{type:"add_box",id:"docA",label:"A",x:100,y:100,width:160,height:100},
      {type:"add_shape",id:"docB",kind:"ellipse",label:"B",x:400,y:250,width:160,height:100},
      {type:"connect",id:"docEdge",from:"docA",to:"docB",route:"elbow",style:{strokeColor:"#123abc"}},
      {type:"add_text",id:"docText",text:"Native note",x:100,y:400},
      {type:"add_text",id:"docCenter",text:"Short\nWider centered line",x:740,y:450,typography:{fontFamily:2,textAlign:"center",fontSize:22}},
      {type:"add_text",id:"docRight",text:"Long right line\nShort",x:740,y:650,typography:{fontFamily:2,textAlign:"right",fontSize:24}},
      {type:"add_line",id:"docLine",points:[[100,500],[150,550],[220,550]]},
      {type:"add_freehand",id:"docInk",points:[[100,650],[140,670],[180,650]],pressures:[0.2,0.7,0.4]},
      {type:"group",groupId:"docGroup",ids:["docA","docB"]},
      {type:"add_frame",id:"docFrame",name:"Panel",x:50,y:50,width:600,height:650,ids:["docA","docB","docText","docLine","docInk"]},
      {type:"set_lock",ids:["docText"],locked:true},
      {type:"add_shape",id:"docRotated",kind:"rectangle",x:1600,y:1000,width:400,height:100},
      {type:"rotate",id:"docRotated",degrees:90},
      {type:"add_shape",id:"docShort",kind:"rectangle",x:1600,y:1000,width:100,height:100},
      {type:"set_layer",ids:["docShort"],position:"back"},
      {type:"add_shape",id:"docBoundary",kind:"rectangle",x:9400,y:1200,width:400,height:100},
      {type:"rotate",id:"docBoundary",degrees:90},{type:"move",id:"docBoundary",x:9700,y:1200}]);
    await evaluateInTab(wsUrl,`(()=>{const c=document.createElement("canvas");c.width=32;c.height=24;const ctx=c.getContext("2d");ctx.fillStyle="#ff0000";ctx.fillRect(0,0,32,24);const data=c.toDataURL("image/png").split(",")[1];const f=new File([Uint8Array.from(atob(data),x=>x.charCodeAt(0))],"synthetic-image.png",{type:"image/png"});const input=document.querySelector("#local-image-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#insert-local-image");await evaluateInTab(wsUrl,'document.querySelector("#insert-local-image").click()');await waitForRenderedText(wsUrl,"Image accepted; inspect the native canvas");
    const before=await stateAt(2),beforeScene=await get();assert.equal(before.images.length,1);
    const textBefore=id=>before.texts.find(e=>e.id===id);
    assert.deepEqual([textBefore("docCenter").x,textBefore("docCenter").y,textBefore("docCenter").style.textAlign],[740,450,"center"]);
    assert.deepEqual([textBefore("docRight").x,textBefore("docRight").y,textBefore("docRight").style.textAlign],[740,650,"right"]);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){window.syntheticExportName=this.download;fetch(this.href).then(r=>r.text()).then(text=>window.syntheticExport=text);return;}return orig.call(this);};})()`);
    await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');
    let exported;for(let i=0;i<30&&!exported;i++){exported=await evaluateInTab(wsUrl,'window.syntheticExport??null');if(!exported)await sleep(100);}
    assert.ok(exported,"actual native serialization captured from download Blob");
    const data=JSON.parse(exported);assert.equal(data.type,"excalidraw");assert.equal(data.version,2);assert.equal(Object.keys(data.files).length,1);assert.ok(data.elements.some(e=>e.type==="image"));assert.ok(data.elements.find(e=>e.id==="docEdge").startBinding);
    if(process.env.AUTOPRESO_DOCUMENT_FIXTURE_OUTPUT)await writeFile(process.env.AUTOPRESO_DOCUMENT_FIXTURE_OUTPUT,exported,"utf8");
    // Independently reopen the exact local Blob with the pinned native file
    // parser, without changing the current presentation.
    await evaluateInTab(wsUrl,`(()=>{import("@excalidraw/excalidraw").then(m=>m.loadFromBlob(new Blob([window.syntheticExport],{type:"application/vnd.excalidraw+json"}),null,null)).then(d=>window.nativeReopened={elements:d.elements.map(e=>({id:e.id,type:e.type,fileId:e.fileId,start:e.startBinding?.elementId,end:e.endBinding?.elementId})),files:Object.keys(d.files??{})}).catch(e=>window.nativeReopened={error:e.message});})()`);
    let nativeFile;for(let i=0;i<30&&!nativeFile;i++){nativeFile=await evaluateInTab(wsUrl,'window.nativeReopened??null');if(!nativeFile)await sleep(100);}
    assert.ok(nativeFile&&!nativeFile.error,JSON.stringify(nativeFile));assert.equal(nativeFile.elements.length,data.elements.length);
    assert.deepEqual(nativeFile.files,Object.keys(data.files));assert.equal(nativeFile.elements.find(e=>e.id==="docEdge").start,"docA");
    const chooseDoc=async text=>{
      await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(text)}],"synthetic.excalidraw",{type:"application/vnd.excalidraw+json"});const input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
      await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');
      await waitForRenderedText(wsUrl,"Document preview ready.");
      return evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#document-preview").textContent)');
    };
    const staged=await chooseDoc(exported);assert.equal(staged.replace.ready,true);assert.equal(staged.merge.ready,false);assert.equal(staged.replace.elementCount,before.order.length);assert.deepEqual(await get(),beforeScene);
    for(const id of ["docCenter","docRight"]){const source=staged.replace.sourceTextMeasurements.find(m=>m.id===id),native=textBefore(id);assert.deepEqual([source.width,source.height],[native.width,native.height]);}
    assert.ok(staged.replace.idMap.elements.some(e=>e.source==="docShort"&&e.id==="docShort"));
    assert.deepEqual(staged.replace.idMap.groups,[{source:"docGroup",id:"docGroup"}]);
    assert.ok(staged.replace.idMap.labels.some(e=>e.source==="__label_docA"&&e.id==="__label_docA"));
    assert.equal(staged.replace.idMap.assets.length,1);assert.equal(staged.replace.elements.find(e=>e.id==="docRotated").angle,Math.PI/2);
    const connectorPreview=staged.replace.elements.find(e=>e.id==="docEdge");assert.deepEqual([connectorPreview.from,connectorPreview.to,connectorPreview.route],["docA","docB","elbow"]);
    await evaluateInTab(wsUrl,`(()=>{const orig=window.fetch;window.documentAttempts=[];window.fetch=async(u,o)=>{if(u==="/api/preso/document-confirm"){window.documentAttempts.push(o.body);if(window.documentAttempts.length===1)throw new Error("Synthetic no delivery");}return orig(u,o);};})()`);
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document completion unconfirmed.");
    await waitForEnabled(wsUrl,"#check-document-outcome");await evaluateInTab(wsUrl,'document.querySelector("#check-document-outcome").click()');await waitForRenderedText(wsUrl,"Document completion still unconfirmed.");
    assert.equal((await get()).revision,2);assert.equal(await evaluateInTab(wsUrl,'window.documentAttempts.length'),1);
    await waitForEnabled(wsUrl,"#retry-document-outcome");await evaluateInTab(wsUrl,'document.querySelector("#retry-document-outcome").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");
    assert.equal(await evaluateInTab(wsUrl,'window.documentAttempts.length===2&&window.documentAttempts[0]===window.documentAttempts[1]'),true);
    const reopened=await stateAt(3);assert.deepEqual(reopened.order,before.order);assert.deepEqual(reopened.structure,before.structure);
    assert.deepEqual(reopened.images,before.images);assert.equal(reopened.connectors[0].from,"docA");assert.equal(reopened.connectors[0].to,"docB");
    assert.deepEqual(reopened.inks[0].pressures,before.inks[0].pressures);
    assert.equal(reopened.measuredText.matches,true);
    for(const id of ["docCenter","docRight"]){
      const b=textBefore(id),a=reopened.texts.find(e=>e.id===id);
      assert.deepEqual([a.x,a.y,a.width,a.height,a.angle,a.text,a.style.textAlign,a.style.fontFamily,a.style.fontSize],[b.x,b.y,b.width,b.height,b.angle,b.text,b.style.textAlign,b.style.fontFamily,b.style.fontSize]);
    }
    // Re-export the actual newly imported renderer and verify native text
    // coordinates and measured sizes, not merely semantic alignment labels.
    await evaluateInTab(wsUrl,'window.syntheticExport=null');await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');
    let reexported;for(let i=0;i<30&&!reexported;i++){reexported=await evaluateInTab(wsUrl,'window.syntheticExport??null');if(!reexported)await sleep(100);}
    assert.ok(reexported);
    const reopenedDoc=JSON.parse(reexported);
    for(const id of ["docCenter","docRight"]){
      const a=reopenedDoc.elements.find(e=>e.id===id),b=data.elements.find(e=>e.id===id);
      for(const field of ["x","y","width","height","text","textAlign","fontFamily","fontSize"])assert.equal(a[field],b[field],id+" native "+field);
    }
    if(process.env.AUTOPRESO_DOCUMENT_REEXPORT_OUTPUT)await writeFile(process.env.AUTOPRESO_DOCUMENT_REEXPORT_OUTPUT,reexported,"utf8");
    for(const id of ["docRotated","docShort","docBoundary"]){
      const b=before.boxes.find(e=>e.id===id),a=reopened.boxes.find(e=>e.id===id);
      assert.deepEqual([a.x,a.y,a.width,a.height,a.angle],[b.x,b.y,b.width,b.height,b.angle]);
    }
    // Explicit undo and redo restore whole document state and image references.
    await formBatch([{type:"undo"}],4);assert.deepEqual((await get()).elements,beforeScene.elements);
    await formBatch([{type:"redo"}],5);assert.deepEqual((await stateAt(5)).images,before.images);
    // Reset then merge actual exported document with one conflicting but
    // geometrically separate ID. Lose confirmation response and reconcile.
    await evaluateInTab(wsUrl,'document.querySelector(".reset-session").click()');await waitForRenderedText(wsUrl,"Click again");await evaluateInTab(wsUrl,'document.querySelector(".reset-session").click()');await stateAt(0);
    await formBatch([{type:"add_box",id:"docA",label:"Existing",x:1200,y:100,width:160,height:100}],1);
    const mergeStage=await chooseDoc(exported);assert.equal(mergeStage.merge.ready,true);assert.ok(mergeStage.merge.remapped>=1);
    const remappedA=mergeStage.merge.idMap.elements.find(e=>e.source==="docA").id;
    assert.notEqual(remappedA,"docA");
    assert.ok(mergeStage.merge.idMap.labels.some(e=>e.source==="__label_docA"&&e.id==="__label_"+remappedA));
    const mergeEdge=mergeStage.merge.elements.find(e=>e.id==="docEdge");
    assert.deepEqual([mergeEdge.from,mergeEdge.to,mergeEdge.route],[remappedA,"docB","elbow"]);
    await evaluateInTab(wsUrl,`(()=>{const orig=window.fetch;window.fetch=async(u,o)=>{if(u==="/api/preso/document-confirm"){window.fetch=orig;await orig(u,o);throw new Error("Synthetic confirmation response lost");}return orig(u,o);};})()`);
    await waitForEnabled(wsUrl,"#merge-local-document");await evaluateInTab(wsUrl,'document.querySelector("#merge-local-document").click()');await waitForRenderedText(wsUrl,"Document completion unconfirmed.");
    const pending=await evaluateInTab(wsUrl,'document.querySelector("#document-pending-ref").textContent');
    assert.equal((await get()).revision,2);assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#local-document-file").disabled'),true);
    await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");
    assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#document-pending-ref").textContent'),pending);
    await waitForEnabled(wsUrl,"#check-document-outcome");await evaluateInTab(wsUrl,'document.querySelector("#check-document-outcome").click()');await waitForRenderedText(wsUrl,"Document accepted earlier; inspect current scene.");
    const merged=await stateAt(2);assert.equal(merged.order.length,before.order.length+1);assert.equal(merged.images.length,1);assert.equal(merged.images[0].assetMatched,true);
    assert.notEqual(merged.connectors[0].from,"docA");assert.equal(merged.connectors[0].to,"docB");
    for(const id of ["docCenter","docRight"]){const a=merged.texts.find(e=>e.id===id),b=textBefore(id);assert.deepEqual([a.x,a.y,a.width,a.height,a.style.textAlign],[b.x,b.y,b.width,b.height,b.style.textAlign]);}
    // A plausible but different synthetic source width cannot produce an
    // export-positive receipt. Confirm is semantic acceptance, not fidelity.
    const wrong=JSON.parse(exported);wrong.elements.find(e=>e.id==="docCenter").width+=3;
    const mismatchStage=await chooseDoc(JSON.stringify(wrong));assert.equal(mismatchStage.replace.ready,true);
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");
    const mismatch=await stateAt(3);assert.equal(mismatch.matches,false);assert.equal(mismatch.measuredText.matches,false);
    assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").disabled'),true);
    assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#export-rendered-png").disabled&&document.querySelector("#export-rendered-svg").disabled'),true);
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");
    await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");
    const sameRevision=await stateAt(3);assert.equal(sameRevision.matches,false);assert.deepEqual(sameRevision.measuredText,mismatch.measuredText);
    assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").disabled'),true);
    assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#export-rendered-png").disabled&&document.querySelector("#export-rendered-svg").disabled'),true);
    const restored=await formBatch([{type:"undo"}],4);assert.equal(restored.matches,true);
    await waitForEnabled(wsUrl,"#export-editable-document");
    await waitForEnabled(wsUrl,"#export-rendered-png");await waitForEnabled(wsUrl,"#export-rendered-svg");
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);
    return;
  }
  if(measuredTextMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const text=(scene,id)=>scene.texts.find(e=>e.id===id);
    await submit([{type:"add_text",id:"center",text:"Short\nA wider line",x:40,y:60,typography:{fontFamily:2,textAlign:"center",fontSize:26}},
      {type:"add_text",id:"right",text:"Longer right caption",x:350,y:200,typography:{fontFamily:2,textAlign:"right",fontSize:20}},
      {type:"add_text",id:"left",text:"I",x:650,y:350,typography:{fontFamily:5,textAlign:"left",fontSize:22}}]);
    const first=await at(1);
    // Exact pinned native Latin Excalifont I advance = 545/1000 em.
    assert.ok(Math.abs(text(first,"left").width-11.99)<.01,"initial Excalifont glyph must already have its settled native width");
    // Browser-owned native Excalifont readiness must remain true even when
    // an independently registered decorative app display face fails to load.
    const readiness=await evaluateInTab(wsUrl,`(async()=>{const ui=new FontFace("AutoPreso Display","url(data:font/woff2;base64,AA==)");document.fonts.add(ui);try{await ui.load();}catch{}await document.fonts.ready;const sheets=[...document.styleSheets].filter(s=>s.href?.endsWith("/style.css")),appFace=sheets.flatMap(s=>[...s.cssRules]).find(r=>r.constructor.name==="CSSFontFaceRule");const result={ui:ui.status,appFamily:appFace?.style.fontFamily?.replace(/^['"]|['"]$/g,""),native:document.fonts.check("22px Excalifont","I"),actualNativeLatin:[...document.fonts].some(f=>f.family.replace(/^['"]|['"]$/g,"")==="Excalifont"&&f.status==="loaded"&&f.unicodeRange.includes("U+20-7E"))};document.fonts.delete(ui);return result;})()`,true);
    assert.deepEqual(readiness,{ui:"error",appFamily:"AutoPreso Display",native:true,actualNativeLatin:true});
    assert.deepEqual([text(first,"center").x,text(first,"center").y,text(first,"center").style.textAlign],[40,60,"center"]);
    assert.deepEqual([text(first,"right").x,text(first,"right").y,text(first,"right").style.textAlign],[350,200,"right"]);
    const close=(a,b)=>assert.ok(Math.abs(a-b)<0.02,`${a} != ${b}`);
    await submit([{type:"align",ids:["center","right","left"],mode:"right"}]);
    const aligned=await at(2),rightEdge=t=>t.x+t.width;
    for(const id of ["center","right","left"]){close(rightEdge(text(aligned,id)),rightEdge(text(first,"left")));close(text(aligned,id).width,text(first,id).width);}
    await submit([{type:"distribute",ids:["center","right","left"],axis:"vertical"}]);
    const distributed=await at(3),columns=distributed.texts.slice().sort((a,b)=>a.y-b.y);
    close(columns[1].y-columns[0].y-columns[0].height,columns[2].y-columns[1].y-columns[1].height);
    await submit([{type:"group",groupId:"captions",ids:["center","right","left"]}]);
    const grouped=await at(4);
    const c=grouped.texts.map(t=>[t.x+t.width/2,t.y+t.height/2]);
    const cx=(Math.min(...grouped.texts.map(t=>t.x))+Math.max(...grouped.texts.map(t=>t.x+t.width)))/2;
    const cy=(Math.min(...grouped.texts.map(t=>t.y))+Math.max(...grouped.texts.map(t=>t.y+t.height)))/2;
    await submit([{type:"rotate_group",groupId:"captions",degrees:90}]);
    const rotated=await at(5);
    rotated.texts.forEach((t,i)=>{close(t.x+t.width/2,cx-(c[i][1]-cy));close(t.y+t.height/2,cy+(c[i][0]-cx));close(t.angle,Math.PI/2);});
    await submit([{type:"flip_group",groupId:"captions",axis:"horizontal"}]);
    const flipped=await at(6);
    flipped.texts.forEach((t,i)=>{close(t.x+t.width/2,2*cx-(rotated.texts[i].x+rotated.texts[i].width/2));close(t.angle,3*Math.PI/2);assert.equal(t.text,rotated.texts[i].text);});
    await submit([{type:"undo"}]);assert.deepEqual((await at(7)).texts,rotated.texts);
    await submit([{type:"redo"}]);assert.deepEqual((await at(8)).texts,flipped.texts);
    await submit([{type:"add_box",id:"b1",label:"A",x:100,y:900,width:160,height:100},{type:"add_text",id:"t1",text:"Native mixed group",x:300,y:900,typography:{fontFamily:2,fontSize:20}},
      {type:"add_box",id:"b2",label:"B",x:500,y:1800,width:160,height:100},{type:"add_text",id:"t2",text:"A short label",x:700,y:1800,typography:{fontFamily:2,fontSize:20}},
      {type:"group",groupId:"g1",ids:["b1","t1"]},{type:"group",groupId:"g2",ids:["b2","t2"]}]);
    const mixed=await at(9);
    await submit([{type:"align_groups",groupIds:["captions","g1","g2"],mode:"right"}]);
    const groupedAligned=await at(10),byGroup=(s,id)=>[...s.boxes,...s.texts].filter(e=>s.structure.find(x=>x.id===e.id)?.groupIds.includes(id));
    const bounds=es=>{const boxes=es.map(e=>{const angle=e.angle??0,c=Math.abs(Math.cos(angle)),s=Math.abs(Math.sin(angle)),rx=(e.width*c+e.height*s)/2,ry=(e.width*s+e.height*c)/2;return {left:e.x+e.width/2-rx,right:e.x+e.width/2+rx,top:e.y+e.height/2-ry,bottom:e.y+e.height/2+ry};});return {left:Math.min(...boxes.map(b=>b.left)),right:Math.max(...boxes.map(b=>b.right)),top:Math.min(...boxes.map(b=>b.top)),bottom:Math.max(...boxes.map(b=>b.bottom))};};
    const groups=["captions","g1","g2"];
    for(const id of groups)close(bounds(byGroup(groupedAligned,id)).right,Math.max(...groups.map(g=>bounds(byGroup(mixed,g)).right)));
    await submit([{type:"distribute_groups",groupIds:groups,axis:"vertical"}]);
    const final=await at(11),spaced=groups.map(g=>bounds(byGroup(final,g))).sort((a,b)=>a.top-b.top);
    close(spaced[1].top-spaced[0].bottom,spaced[2].top-spaced[1].bottom);
    // Isolated synthetic transport fixture: the server's ordinary revision
    // update intentionally reports one wrong expected width. The native scene
    // still renders, but a positive render receipt must not be returned.
    let injected=false,duplicateUpdate;
    for(const client of wss.clients){const send=client.send;client.send=function(data,...args){
      const m=JSON.parse(String(data));if(m.type==="whiteboard:update"&&m.revision===12&&m.measuredText?.length){m.measuredText[0].width+=10;injected=true;duplicateUpdate={...m};delete duplicateUpdate.measuredText;return send.call(this,JSON.stringify(m),...args);}return send.call(this,data,...args);
    };}
    await localSubmit([{type:"align_groups",groupIds:groups,mode:"left"}],false);
    const mismatched=await at(12);assert.equal(injected,true);assert.equal(mismatched.matches,false);assert.equal(mismatched.measuredText.matches,false);assert.equal(mismatched.measuredText.ids.length,5);
    assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#export-rendered-png").disabled&&document.querySelector("#export-rendered-svg").disabled'),true);
    for(const client of wss.clients)client.send(JSON.stringify(duplicateUpdate));await sleep(150);
    assert.deepEqual((await at(12)).measuredText,mismatched.measuredText,"duplicate same-revision update cannot erase a failed measured receipt");
    assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").disabled'),true);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;window.measuredDownloads=0;HTMLAnchorElement.prototype.click=function(){if(this.download?.endsWith(".excalidraw")){window.measuredDownloads++;return;}return orig.call(this);};document.querySelector("#export-editable-document").click();})()`);
    assert.equal(await evaluateInTab(wsUrl,'window.measuredDownloads'),0);
    assert.deepEqual(aligned.measuredText,{ids:["center","right","left"],matches:true});
    assert.deepEqual(grouped.measuredText,{ids:[],matches:true});
    await submit([{type:"undo"}]);const undone=await at(13);assert.deepEqual(undone.texts,final.texts);assert.deepEqual(undone.measuredText,{ids:[],matches:true});
    await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');assert.equal(await evaluateInTab(wsUrl,'window.measuredDownloads'),1);
    await submit([{type:"align_groups",groupIds:groups,mode:"left"}]);const last=await at(14);assert.equal(last.measuredText.matches,true);assert.equal(last.measuredText.ids.length,5);
    // Actual prospective native conversion must supply the new text
    // dimensions, and the rendered output must retain scaled centers.
    const checkScale=(prior,after,id,factor)=>{
      const originals=byGroup(prior,id),updated=byGroup(after,id),b=bounds(originals),pivot=[(b.left+b.right)/2,(b.top+b.bottom)/2];
      for(const e of originals){
        const t=updated.find(x=>x.id===e.id);assert.ok(t);
        close(t.x+t.width/2,pivot[0]+(e.x+e.width/2-pivot[0])*factor);
        close(t.y+t.height/2,pivot[1]+(e.y+e.height/2-pivot[1])*factor);close(t.angle,e.angle);
        if(e.text!==undefined){assert.equal(t.text,e.text);assert.equal(t.style.textAlign,e.style.textAlign);assert.equal(t.style.fontSize,e.style.fontSize*factor);}
        else{close(t.width,e.width*factor);close(t.height,e.height*factor);}
      }
      assert.equal(after.measuredText.matches,true);
    };
    await submit([{type:"scale_group",groupId:"captions",factor:1.5}]);const scaled=await at(15);
    checkScale(last,scaled,"captions",1.5);assert.deepEqual(scaled.measuredText.ids,["center","right","left"]);
    await submit([{type:"scale_group",groupId:"g1",factor:1.25}]);const mixedScaled=await at(16);
    checkScale(scaled,mixedScaled,"g1",1.25);assert.deepEqual(mixedScaled.measuredText.ids,["t1"]);
    await waitForEnabled(wsUrl,"#export-editable-document");await evaluateInTab(wsUrl,'document.querySelector("#export-editable-document").click()');
    assert.equal(await evaluateInTab(wsUrl,'window.measuredDownloads'),2);
    await submit([{type:"undo"}]);assert.deepEqual((await at(17)).texts,scaled.texts);
    await submit([{type:"redo"}]);const restored=await at(18);assert.deepEqual(restored.texts,mixedScaled.texts);
    console.log("PROSPECTIVE SCALE native caption and mixed group centers, fonts, receipt, export and history verified");
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");
    await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");const reopened=await at(18);assert.deepEqual(reopened.texts,restored.texts);assert.deepEqual(reopened.measuredText,{ids:[],matches:true});
    await evaluateInTab(wsUrl,'document.querySelector(".reset-session").click()');await waitForRenderedText(wsUrl,"Click again");await evaluateInTab(wsUrl,'document.querySelector(".reset-session").click()');const reset=await at(0);assert.deepEqual(reset.texts,[]);assert.deepEqual(reset.measuredText,{ids:[],matches:true});
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }

  if(imageTransformMode){
    const at=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
    await evaluateInTab(wsUrl,`(()=>{const c=document.createElement("canvas");c.width=48;c.height=32;const ctx=c.getContext("2d");for(const [x,y,color] of [[0,0,"#ff0000"],[24,0,"#00ff00"],[0,16,"#0000ff"],[24,16,"#ffff00"]]){ctx.fillStyle=color;ctx.fillRect(x,y,24,16);}const data=c.toDataURL("image/png").split(",")[1],f=new File([Uint8Array.from(atob(data),x=>x.charCodeAt(0))],"synthetic-quadrants.png",{type:"image/png"}),input=document.querySelector("#local-image-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#insert-local-image");await evaluateInTab(wsUrl,'document.querySelector("#insert-local-image").click()');
    await waitForRenderedText(wsUrl,"Image accepted; inspect the native canvas");nextRevision++;
    const first=await at(1);const id=first.images[0].id,fileId=first.images[0].fileId;
    await submit([{type:"move",id,x:100,y:100},{type:"resize",id,width:240,height:160}]);
    await evaluateInTab(wsUrl,`(()=>{const orig=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(/\\.(?:png|svg|excalidraw)$/.test(this.download)){const href=this.href;fetch(href).then(r=>r.blob()).then(async b=>{if(this.download.endsWith(".excalidraw")){window.imageTransformCapture={text:await b.text()};return;}const u=URL.createObjectURL(b);try{const img=new Image();img.src=u;await img.decode();const c=document.createElement("canvas");c.width=img.naturalWidth;c.height=img.naturalHeight;const ctx=c.getContext("2d");ctx.drawImage(img,0,0);const pix=(x,y)=>Array.from(ctx.getImageData(Math.floor(x),Math.floor(y),1,1).data);const colors=[[255,0,0],[0,255,0],[0,0,255],[255,255,0]],sums=colors.map(()=>[0,0,0]),pixels=ctx.getImageData(0,0,c.width,c.height).data;for(let j=0;j<pixels.length;j+=4){for(let k=0;k<colors.length;k++){if(colors[k].every((v,i)=>Math.abs(pixels[j+i]-v)<10)&&pixels[j+3]>245){const q=j/4;sums[k][0]++;sums[k][1]+=q%c.width;sums[k][2]+=Math.floor(q/c.width);break;}}}const landmarks=sums.map(([n,x,y])=>({n,x:n?x/n:null,y:n?y/n:null}));window.imageTransformCapture={landmarks,width:c.width,height:c.height,corners:[pix(c.width/4,c.height/4),pix(c.width*3/4,c.height/4),pix(c.width/4,c.height*3/4),pix(c.width*3/4,c.height*3/4)],edge:pix(11,11),edgeSamples:[[10,10],[12,12],[14,14],[16,16],[20,20],[168,11],[11,128]].map(([x,y])=>pix(x,y))};}finally{URL.revokeObjectURL(u);}}).catch(e=>window.imageTransformCapture={error:e.message});return;}return orig.call(this);};})()`);
    const capture=async button=>{
      await evaluateInTab(wsUrl,'window.imageTransformCapture=null');await waitForEnabled(wsUrl,"#"+button);await evaluateInTab(wsUrl,`document.querySelector("#"+${JSON.stringify(button)}).click()`);
      let result;for(let i=0;i<70&&!result;i++){result=await evaluateInTab(wsUrl,'window.imageTransformCapture??null');if(!result)await sleep(100);}
      assert.ok(result&&!result.error,JSON.stringify(result??await evaluateInTab(wsUrl,'document.querySelector("#rendered-export-notice")?.textContent')));return result;
    };
    const rgb=(actual,expected)=>assert.ok(expected.every((v,i)=>Math.abs(actual[i]-v)<12),JSON.stringify(actual)+" != "+JSON.stringify(expected));
    const quadrants=(actual,expected)=>actual.corners.forEach((rgba,i)=>rgb(rgba,expected[i]));
    const red=[255,0,0],green=[0,255,0],blue=[0,0,255],yellow=[255,255,0];
    const plain=await capture("export-rendered-png");assert.deepEqual([plain.width,plain.height],[260,180]);quadrants(plain,[red,green,blue,yellow]);
    await submit([{type:"rotate",id,degrees:90}]);const rotated=await at(3);assert.ok(Math.abs(rotated.images[0].angle-Math.PI/2)<.01);
    const afterRotation=await capture("export-rendered-png");assert.deepEqual([afterRotation.width,afterRotation.height],[180,260]);quadrants(afterRotation,[blue,red,yellow,green]);
    await submit([{type:"flip",ids:[id],axis:"horizontal"}]);const flipped=await at(4);assert.deepEqual(flipped.images[0].scale,[-1,1]);quadrants(await capture("export-rendered-png"),[red,blue,green,yellow]);
    const crop={x:24,y:0,width:24,height:32,naturalWidth:48,naturalHeight:32};
    await submit([{type:"set_image_crop",id,crop},{type:"set_style",id,style:{opacity:50,roundness:"round"}}]);const cropped=await at(5);
    assert.deepEqual(cropped.images[0].crop,crop);assert.deepEqual(cropped.images[0].style.roundness,{type:3});assert.equal(cropped.images[0].style.opacity,50);
    const png=await capture("export-rendered-png"),svg=await capture("export-rendered-svg");
    assert.deepEqual([png.width,png.height],[180,140]);assert.deepEqual([svg.width,svg.height],[180,140]);
    const paleGreen=[128,255,128],paleYellow=[255,255,128];quadrants(png,[paleGreen,paleYellow,paleGreen,paleYellow]);quadrants(svg,[paleGreen,paleYellow,paleGreen,paleYellow]);console.log("Rounded native crop pixels",JSON.stringify({png,svg}));rgb(png.edge,[255,253,248]);rgb(svg.edge,[255,253,248]);rgb(png.edgeSamples[4],paleGreen);rgb(svg.edgeSamples[4],paleGreen);
    await submit([{type:"duplicate",items:[{id,newId:"copy"}],dx:300,dy:0},{type:"group",groupId:"photoGroup",ids:[id,"copy"]},{type:"rotate_group",groupId:"photoGroup",degrees:90},{type:"flip_group",groupId:"photoGroup",axis:"vertical"},{type:"scale_group",groupId:"photoGroup",factor:0.75}]);
    const grouped=await at(6);assert.equal(grouped.images.length,2);assert.ok(grouped.images.every(e=>e.fileId===fileId&&e.assetMatched));assert.ok(grouped.structure.filter(e=>e.id===id||e.id==="copy").every(e=>e.groupIds[0]==="photoGroup"));
    const exported=(await capture("export-editable-document")).text,data=JSON.parse(exported);assert.equal(Object.keys(data.files).length,1);assert.ok(data.elements.every(e=>e.crop?.naturalWidth===48&&e.opacity===50));
    const before=await get();
    await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(exported)}],"synthetic-transformed.excalidraw",{type:"application/vnd.excalidraw+json"}),input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,"Document preview ready.");
    const preview=await evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#document-preview").textContent)');assert.equal(preview.replace.ready,true);assert.equal(preview.replace.imageCount,1);assert.deepEqual(preview.replace.elements.map(e=>[e.fileId,e.crop,e.scale,e.opacity,e.roundness]),grouped.images.map(e=>[e.fileId,e.crop,e.scale,e.style.opacity,e.style.roundness]));
    assert.deepEqual(await get(),before);await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const reopened=await at(7);assert.deepEqual(reopened.images,grouped.images);assert.deepEqual(reopened.structure,grouped.structure);
    await submit([{type:"ungroup",groupId:"photoGroup"},{type:"align",ids:[id,"copy"],mode:"left"},{type:"set_image_crop",id:"copy",crop:null}]);const aligned=await at(8);assert.equal(aligned.images[1].crop,null);assert.equal(aligned.images[0].fileId,aligned.images[1].fileId);
    await submit([{type:"undo"}]);assert.deepEqual((await at(9)).images,reopened.images);
    // Integrated structural copy of a group containing already-admitted,
    // transformed images. Nested group and frame IDs are explicitly mapped.
    await submit([{type:"add_shape",kind:"rectangle",id:"photoBox",x:1000,y:100,width:160,height:100},{type:"group",groupId:"photoOuter",ids:[id,"copy","photoBox"]},{type:"add_frame",id:"photoPanel",name:"Photos",x:-500,y:-500,width:2500,height:1800,ids:[id,"copy","photoBox"]},{type:"connect",id:"photoEdge",from:id,to:"photoBox"},{type:"set_label",id:"photoEdge",label:"Image link",labelStyle:{fontFamily:2,fontSize:16}}]);const structured=await at(10);const structuredState=await get();
    await submit([{type:"duplicate_structure",items:[{id,newId:"structPhoto"},{id:"copy",newId:"structCopy"},{id:"photoBox",newId:"structBox"},{id:"photoEdge",newId:"structEdge"},{id:"photoPanel",newId:"structPanel"}],groups:[{id:"photoGroup",newId:"structGroup"},{id:"photoOuter",newId:"structOuter"}],dx:0,dy:2200}]);const cloned=await at(11);assert.equal(cloned.images.length,4);assert.ok(cloned.images.every(e=>e.fileId===fileId&&e.assetMatched));assert.equal(Object.keys((await get()).assets).length,1);
    for(const [from,to] of [[id,"structPhoto"],["copy","structCopy"]]){const a=structured.images.find(e=>e.id===from),b=cloned.images.find(e=>e.id===to);assert.deepEqual([b.crop,b.scale,b.angle,b.style,b.fileId],[a.crop,a.scale,a.angle,a.style,a.fileId]);const structure=cloned.structure.find(e=>e.id===to);assert.deepEqual(structure.groupIds,["structGroup","structOuter"]);assert.equal(structure.frameId,"structPanel");}
    const structEdge=cloned.connectors.find(e=>e.id==="structEdge");assert.deepEqual([structEdge.from,structEdge.to],["structPhoto","structBox"]);assert.equal(structEdge.label,"Image link");assert.equal(structEdge.labelId,"__label_structEdge");assert.ok(cloned.images.find(e=>e.id==="structPhoto").boundArrows.includes("structEdge"));assert.ok(cloned.boxes.find(e=>e.id==="structBox").boundArrows.includes("structEdge"));
    const nativeCloned=(await capture("export-editable-document")).text;assert.equal(Object.keys(JSON.parse(nativeCloned).files).length,1);
    await submit([{type:"undo"}]);assert.deepEqual((await at(12)).images,structured.images);assert.deepEqual((await get()).elements,structuredState.elements);
    await submit([{type:"redo"}]);assert.deepEqual((await at(13)).images,cloned.images);assert.equal(Object.keys((await get()).assets).length,1);
    console.log("INTEGRATED IMAGE_STRUCTURE 4 native images, one admitted asset; copied crop/scale/style, complete frame/group mappings, undo/redo and native export preserved.");
    await submit([{type:"undo"}]);await at(14);await submit([{type:"undo"}]);assert.deepEqual((await at(15)).images,reopened.images);
    // Independent source-anchored crop after the older centered crop and
    // grouped editable roundtrip. Two reference marks keep export bounds
    // fixed, so retained source-color centroids must stay in world position.
    await submit([{type:"delete",ids:[id,"copy"]},{type:"add_image",id:"anchorPhoto",assetId:fileId,x:100,y:100,width:240,height:192},
      {type:"add_shape",id:"anchorNear",kind:"rectangle",x:0,y:0,width:64,height:64,style:{backgroundColor:"#555555",fillStyle:"solid"}},
      {type:"add_shape",id:"anchorFar",kind:"rectangle",x:640,y:440,width:64,height:64,style:{backgroundColor:"#555555",fillStyle:"solid"}}]);
    await submit([{type:"resize_image",id:"anchorPhoto",axis:"width",size:300,aspect:"current"}]);const proportional=await at(nextRevision);
    const img=s=>s.images.find(e=>e.id==="anchorPhoto");
    assert.deepEqual([img(proportional).width,img(proportional).height],[300,240]);
    await submit([{type:"resize_image",id:"anchorPhoto",axis:"height",size:160,aspect:"source"},{type:"rotate",id:"anchorPhoto",degrees:90},{type:"flip",ids:["anchorPhoto"],axis:"horizontal"}]);
    const sourceAspect=await at(nextRevision);assert.deepEqual([img(sourceAspect).x,img(sourceAspect).y,img(sourceAspect).width,img(sourceAspect).height],[100,100,240,160]);
    const anchorBefore=await capture("export-rendered-png");
    await submit([{type:"set_image_crop",id:"anchorPhoto",crop,placement:"source"}]);const anchorCut=await at(nextRevision);
    assert.deepEqual([img(anchorCut).x,img(anchorCut).y,img(anchorCut).width,img(anchorCut).height],[160,160,120,160]);assert.equal(img(anchorCut).fileId,fileId);
    const anchorPng=await capture("export-rendered-png"),anchorSvg=await capture("export-rendered-svg");
    const samePosition=(a,b)=>{assert.ok(a.n>100&&b.n>100);assert.ok(Math.abs(a.x-b.x)<1.1&&Math.abs(a.y-b.y)<1.1,JSON.stringify([a,b]));};
    for(const output of [anchorPng,anchorSvg]){
      assert.deepEqual([output.width,output.height],[anchorBefore.width,anchorBefore.height]);assert.equal(output.landmarks[0].n,0);assert.equal(output.landmarks[2].n,0);
      for(const i of [1,3])samePosition(anchorBefore.landmarks[i],output.landmarks[i]);
    }
    await submit([{type:"set_image_crop",id:"anchorPhoto",crop:null,placement:"source"}]);const anchorRestored=await at(nextRevision);assert.deepEqual(anchorRestored.images,sourceAspect.images);
    const anchorRestoredPixels=await capture("export-rendered-png");for(const i of [0,1,2,3])samePosition(anchorBefore.landmarks[i],anchorRestoredPixels.landmarks[i]);
    console.log("IMAGE_SOURCE_ANCHOR fixed-world pixel centroid receipts",JSON.stringify({before:anchorBefore.landmarks,png:anchorPng.landmarks,svg:anchorSvg.landmarks,restored:anchorRestoredPixels.landmarks,bounds:[anchorBefore.width,anchorBefore.height]}));
    // Distinct adaptive caps on an actual cropped, rotated, reflected
    // raster. Both PNG and offline SVG must clip the same source pixels.
    const anchorId="anchorPhoto";
    await submit([{type:"delete",ids:["anchorNear","anchorFar"]},{type:"set_image_crop",id:anchorId,crop},{type:"set_style",id:anchorId,style:{roundness:{radius:0}}}]);
    const smallImage=await at(nextRevision);assert.deepEqual(img(smallImage).style.roundness,{type:3,value:0});
    const smallPng=await capture("export-rendered-png"),smallSvg=await capture("export-rendered-svg");
    const zeroImageDocument=(await capture("export-editable-document")).text;
    assert.deepEqual(JSON.parse(zeroImageDocument).elements[0].roundness,{type:3,value:0});
    await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(zeroImageDocument)}],"synthetic-zero-image.excalidraw",{type:"application/vnd.excalidraw+json"}),input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,"Document preview ready.");
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    assert.deepEqual((await at(nextRevision)).images,smallImage.images);
    assert.deepEqual(JSON.parse((await capture("export-editable-document")).text).elements[0].roundness,{type:3,value:0});
    await submit([{type:"set_style",id:anchorId,style:{roundness:{radius:24.5}}}]);const largeImage=await at(nextRevision);
    assert.deepEqual(img(largeImage).style.roundness,{type:3,value:24.5});
    const largePng=await capture("export-rendered-png"),largeSvg=await capture("export-rendered-svg");
    const colorCount=o=>o.landmarks.reduce((n,c)=>n+c.n,0);
    for(const [small,large] of [[smallPng,largePng],[smallSvg,largeSvg]]){
      assert.deepEqual([small.width,small.height],[large.width,large.height]);
      assert.ok(colorCount(small)-colorCount(large)>100,JSON.stringify({small,large}));
      assert.ok(small.edgeSamples[1][2]<20,JSON.stringify(small.edgeSamples));
      rgb(large.edgeSamples[1],[255,253,248]);
    }
    assert.ok(Math.abs(colorCount(largePng)-colorCount(largeSvg))<100);
    const boxStyle={roundness:{radius:24},backgroundColor:"#ff0000",strokeColor:"#ff0000",roughness:0};
    await submit([{type:"add_shape",id:"radiusBox",kind:"rectangle",x:800,y:0,width:160,height:160,style:boxStyle},{type:"add_shape",id:"radiusCopy",kind:"rectangle",x:1100,y:0,width:160,height:160},{type:"apply_style_from",sourceId:"radiusBox",ids:["radiusCopy"]},{type:"duplicate",items:[{id:"radiusBox",newId:"radiusDup"}],dx:0,dy:250}]);
    const copyReceipt=await at(nextRevision);for(const id of ["radiusBox","radiusCopy","radiusDup"])assert.deepEqual(copyReceipt.boxes.find(e=>e.id===id).style.roundness,{type:3,value:24});
    await submit([{type:"delete",ids:["radiusDup"]},{type:"set_style",id:"radiusCopy",style:{roundness:{radius:0}}}]);const custom=await at(nextRevision);
    assert.deepEqual(custom.boxes.find(e=>e.id==="radiusBox").style.roundness,{type:3,value:24});assert.deepEqual(custom.boxes.find(e=>e.id==="radiusCopy").style.roundness,{type:3,value:0});
    const radiusDocument=(await capture("export-editable-document")).text,radiusRaw=JSON.parse(radiusDocument);
    const observed=id=>radiusRaw.elements.find(e=>e.id===id);
    assert.deepEqual(observed(anchorId).roundness,{type:3,value:24.5});assert.deepEqual(observed("radiusBox").roundness,{type:3,value:24});assert.deepEqual(observed("radiusCopy").roundness,{type:3,value:0});
    await evaluateInTab(wsUrl,`(()=>{const f=new File([${JSON.stringify(radiusDocument)}],"synthetic-radius.excalidraw",{type:"application/vnd.excalidraw+json"}),input=document.querySelector("#local-document-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await waitForEnabled(wsUrl,"#preview-local-document");await evaluateInTab(wsUrl,'document.querySelector("#preview-local-document").click()');await waitForRenderedText(wsUrl,"Document preview ready.");
    await waitForEnabled(wsUrl,"#replace-local-document");await evaluateInTab(wsUrl,'document.querySelector("#replace-local-document").click()');await waitForRenderedText(wsUrl,"Document accepted; inspect the native canvas");nextRevision++;
    const radiusRoundtrip=await at(nextRevision);
    assert.deepEqual(radiusRoundtrip.images,custom.images);assert.deepEqual(radiusRoundtrip.boxes,custom.boxes);
    const reexport=JSON.parse((await capture("export-editable-document")).text);
    for(const id of [anchorId,"radiusBox","radiusCopy"])assert.deepEqual(reexport.elements.find(e=>e.id===id).roundness,observed(id).roundness);
    await submit([{type:"delete",ids:[anchorId,"radiusCopy"]}]);
    const bigCustom=await capture("export-rendered-png"),bigCustomSvg=await capture("export-rendered-svg");
    await submit([{type:"set_style",id:"radiusBox",style:{roundness:"round"}}]);
    const bigDefault=await capture("export-rendered-png"),bigDefaultSvg=await capture("export-rendered-svg");
    for(const [a,b] of [[bigCustom,bigDefault],[bigCustomSvg,bigDefaultSvg]])assert.ok(colorCount(a)>colorCount(b),JSON.stringify([a,b]));
    await submit([{type:"set_style",id:"radiusBox",style:{roundness:{radius:24}}},{type:"resize",id:"radiusBox",width:64,height:64}]);const cutoff=await at(nextRevision);
    assert.deepEqual(cutoff.boxes[0].style.roundness,{type:3,value:24});
    const smallCutoff=await capture("export-rendered-png"),smallCutoffSvg=await capture("export-rendered-svg");
    await submit([{type:"set_style",id:"radiusBox",style:{roundness:{radius:16}}}]);
    assert.equal(colorCount(await capture("export-rendered-png")),colorCount(smallCutoff));
    assert.equal(colorCount(await capture("export-rendered-svg")),colorCount(smallCutoffSvg));
    await submit([{type:"undo"}]);assert.deepEqual((await at(nextRevision)).boxes[0].style.roundness,{type:3,value:24});
    await submit([{type:"resize",id:"radiusBox",width:160,height:160}]);assert.deepEqual((await at(nextRevision)).boxes[0].style.roundness,{type:3,value:24});
    assert.equal(colorCount(await capture("export-rendered-png")),colorCount(bigCustom));
    await submit([{type:"set_style",id:"radiusBox",style:{roundness:{radius:0}}}]);assert.deepEqual((await at(nextRevision)).boxes[0].style.roundness,{type:3,value:0});
    const zeroPng=await capture("export-rendered-png"),zeroSvg=await capture("export-rendered-svg");
    await submit([{type:"set_style",id:"radiusBox",style:{roundness:"sharp"}}]);assert.equal((await at(nextRevision)).boxes[0].style.roundness,null);
    const sharpPng=await capture("export-rendered-png"),sharpSvg=await capture("export-rendered-svg");
    for(const [a,b,custom] of [[zeroPng,sharpPng,bigCustom],[zeroSvg,sharpSvg,bigCustomSvg]]){
      assert.ok(Math.abs(colorCount(a)-colorCount(b))<100);assert.ok(colorCount(a)>colorCount(custom));
    }
    await submit([{type:"undo"}]);assert.deepEqual((await at(nextRevision)).boxes[0].style.roundness,{type:3,value:0});
    await submit([{type:"redo"}]);assert.equal((await at(nextRevision)).boxes[0].style.roundness,null);
    console.log("CUSTOM_ADAPTIVE_RADIUS native cropped image PNG/SVG pixel counts and rectangle cutoff/default/zero/sharp/editable roundtrip",JSON.stringify({smallImage:[colorCount(smallPng),colorCount(smallSvg)],largeImage:[colorCount(largePng),colorCount(largeSvg)],largeCustom:[colorCount(bigCustom),colorCount(bigCustomSvg)],largeDefault:[colorCount(bigDefault),colorCount(bigDefaultSvg)],cutoff:[colorCount(smallCutoff),colorCount(smallCutoffSvg)],zero:[colorCount(zeroPng),colorCount(zeroSvg)],sharp:[colorCount(sharpPng),colorCount(sharpSvg)]}));
    console.log("IMAGE_TRANSFORM rendered quadrant receipts",JSON.stringify({plain,afterRotation,png,svg,assetCount:Object.keys(data.files).length,restoredCount:reopened.images.length}));assert.equal(modelCalls,0);assert.equal(sttCalls,0);return;
  }
  if(imageMode){
    const stateAt=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
    const select=async(type,color)=>{
      await evaluateInTab(wsUrl,`(()=>{const c=document.createElement("canvas");c.width=32;c.height=24;const ctx=c.getContext("2d");ctx.fillStyle=${JSON.stringify(color)};ctx.fillRect(0,0,32,24);const data=c.toDataURL(${JSON.stringify(type)}).split(",")[1];const f=new File([Uint8Array.from(atob(data),x=>x.charCodeAt(0))],"synthetic-image",{type:${JSON.stringify(type)}});const input=document.querySelector("#local-image-file"),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
      await waitForEnabled(wsUrl,"#insert-local-image");
      await evaluateInTab(wsUrl,'document.querySelector("#insert-local-image").click()');
    };
    const pick=async(type,color)=>{
      await select(type,color);
      await waitForRenderedText(wsUrl,"Image accepted; inspect the native canvas");
      nextRevision++;
      const native=await stateAt(nextRevision);assert.equal(native.matches,true);return native;
    };
    const hasRedPixels=async()=>{
      for(let i=0;i<30;i++){
        const count=await evaluateInTab(wsUrl,`(()=>{const c=document.querySelector("canvas.excalidraw__canvas.static");if(!c)return 0;const a=c.getContext("2d").getImageData(0,0,c.width,c.height).data;let n=0;for(let j=0;j<a.length;j+=4){if(a[j+3]===0)alphaZero++;if(a[j]<100&&a[j+1]<100&&a[j+2]<100&&a[j+3]>200)darkInk++;if(a[j]>245&&Math.abs(a[j+1]-170)<20&&a[j+2]<30&&a[j+3]>220)orange++;if(Math.abs(a[j]-153)<20&&a[j+1]<30&&a[j+2]>245&&a[j+3]>220)purple++;if(a[j]>220&&a[j+1]<35&&a[j+2]<35&&a[j+3]>220)n++;}return n;})()`);
        if(count>20)return true;await sleep(100);
      }return false;
    };
    const first=await pick("image/png","#ff0000");assert.equal(first.images.length,1);assert.equal(first.images[0].assetMatched,true);assert.equal(await hasRedPixels(),true,"actual native rendered raster pixels");
    const id=first.images[0].id,fileId=first.images[0].fileId,asset=(await get()).assets[fileId];assert.equal(asset.mimeType,"image/png");assert.equal(asset.width,32);assert.equal(asset.height,24);
    await submit([{type:"move",id,x:200,y:100},{type:"resize",id,width:240,height:180}]);const moved=await stateAt(2);assert.deepEqual([moved.images[0].x,moved.images[0].y,moved.images[0].width,moved.images[0].height],[200,100,240,180]);
    await submit([{type:"delete",ids:[id]}]);assert.deepEqual((await stateAt(3)).images,[]);assert.deepEqual((await get()).assets,{});
    await submit([{type:"undo"}]);const restored=await stateAt(4);assert.deepEqual(restored.images,moved.images);assert.deepEqual((await get()).assets[fileId],asset);
    await submit([{type:"redo"}]);assert.deepEqual((await stateAt(5)).images,[]);
    await submit([{type:"undo"}]);assert.deepEqual((await stateAt(6)).images,moved.images);
    const jpeg=await pick("image/jpeg","#00ff00");assert.equal(jpeg.images.length,2);assert.ok(jpeg.images.every(e=>e.assetMatched));assert.equal((await get()).assets[jpeg.images[1].fileId].mimeType,"image/png");
    assert.deepEqual((await get()).history,{undo:3,redo:0});
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");
    await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");
    const reloaded=await stateAt(7);assert.deepEqual(reloaded.images,jpeg.images);assert.equal(await hasRedPixels(),true);
    await evaluateInTab(wsUrl,'document.querySelector(".reset-session").click()');await waitForRenderedText(wsUrl,"Click again");await evaluateInTab(wsUrl,'document.querySelector(".reset-session").click()');
    assert.deepEqual((await stateAt(0)).images,[]);assert.deepEqual((await get()).assets,{});assert.deepEqual((await get()).history,{undo:0,redo:0});
    // Exercise ordinary synthetic transport outcomes via the actual visible form.
    await evaluateInTab(wsUrl,`(()=>{const original=window.fetch;window.fetch=async(u,o)=>{if(u==="/api/preso/image"){window.fetch=original;const b=JSON.parse(o.body);b.data="aGVsbG8=";return original(u,{...o,body:JSON.stringify(b)});}return original(u,o);};})()`);
    await select("image/png","#ff0000");
    await waitForRenderedText(wsUrl,"Image rejected; nothing was inserted.");
    assert.equal((await get()).revision,0);
    assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#local-image-file").disabled'),false);
    await evaluateInTab(wsUrl,`(()=>{const original=window.fetch;window.fetch=async(u,o)=>{if(u==="/api/preso/image"){window.fetch=original;await original(u,o);throw new Error("Synthetic response lost");}return original(u,o);};})()`);
    await select("image/png","#ff0000");
    await waitForRenderedText(wsUrl,"Image completion unconfirmed.");
    assert.equal((await get()).revision,1);
    const pending=await evaluateInTab(wsUrl,'document.querySelector("#image-pending-ref").textContent');
    assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#local-image-file").disabled'),true);
    await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");
    assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#image-pending-ref").textContent'),pending);
    assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#retry-image-outcome")'),null);
    await waitForEnabled(wsUrl,"#check-image-outcome");await evaluateInTab(wsUrl,'document.querySelector("#check-image-outcome").click()');
    await waitForRenderedText(wsUrl,"Image accepted earlier; inspect the current scene.");
    assert.equal((await get()).revision,1);
    assert.equal((await stateAt(1)).images.length,1);
    // An ambiguous failure before delivery remains unknown at the same revision;
    // intentional retry must use the exact original ID and body.
    await evaluateInTab(wsUrl,`(()=>{const original=window.fetch;window.imageAttempts=[];window.fetch=async(u,o)=>{if(u==="/api/preso/image"){window.imageAttempts.push(o.body);if(window.imageAttempts.length===1)throw new Error("Synthetic transport failure");}return original(u,o);};})()`);
    await select("image/jpeg","#00ff00");
    await waitForRenderedText(wsUrl,"Image completion unconfirmed.");
    await waitForEnabled(wsUrl,"#check-image-outcome");await evaluateInTab(wsUrl,'document.querySelector("#check-image-outcome").click()');
    await waitForRenderedText(wsUrl,"Image completion still unconfirmed.");
    assert.equal(await evaluateInTab(wsUrl,'window.imageAttempts.length'),1);
    assert.equal((await get()).revision,1);
    assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#insert-local-image").disabled'),true);
    await waitForEnabled(wsUrl,"#retry-image-outcome");await evaluateInTab(wsUrl,'document.querySelector("#retry-image-outcome").click()');
    await waitForRenderedText(wsUrl,"Image accepted; inspect the native canvas");
    assert.equal(await evaluateInTab(wsUrl,'window.imageAttempts.length===2 && window.imageAttempts[0]===window.imageAttempts[1]'),true);
    const recovered=await stateAt(2);assert.equal(recovered.images.length,2);
    // In the same real native renderer, preserve admitted images while
    // exercising ordinary image structure and separate group transforms.
    const photo=recovered.images[0].id,other=recovered.images[1].id;
    const formBatch=async(operations,revision)=>{
      await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify(operations))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
      await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');
      await waitForRenderedText(wsUrl,"Drawing batch applied.");return stateAt(revision);
    };
    const structured=await formBatch([{type:"add_box",id:"ga",label:"A",x:600,y:300,width:160,height:100},{type:"add_box",id:"gb",label:"B",x:900,y:300,width:160,height:100},
      {type:"group",groupId:"onlyShapes",ids:["ga","gb"]},{type:"add_frame",id:"imagePanel",name:"Images",x:-20,y:-20,width:300,height:300,ids:[photo]},
      {type:"set_layer",ids:[photo],position:"front"},{type:"set_lock",ids:[photo],locked:true}],3);
    const structure=(scene,id)=>scene.structure.find(e=>e.id===id);
    assert.equal(structure(structured,photo).frameId,"imagePanel");assert.equal(structure(structured,photo).locked,true);
    assert.equal(structure(structured,other).frameId,null);assert.equal(structured.order.at(-1),photo);
    const transformed=await formBatch([{type:"rotate_group",groupId:"onlyShapes",degrees:90}],4);
    assert.deepEqual(transformed.images,structured.images);
    assert.deepEqual(structure(transformed,"ga").groupIds,["onlyShapes"]);assert.ok(Math.abs(transformed.boxes.find(e=>e.id==="ga").angle-Math.PI/2)<0.01);
    const movedFrame=await formBatch([{type:"set_lock",ids:[photo],locked:false},{type:"move",id:"imagePanel",x:30,y:30}],5);
    const movedPhoto=movedFrame.images.find(e=>e.id===photo),oldPhoto=structured.images.find(e=>e.id===photo);
    assert.deepEqual([movedPhoto.x,movedPhoto.y],[oldPhoto.x+50,oldPhoto.y+50]);assert.equal(movedPhoto.assetMatched,true);
    const released=await formBatch([{type:"delete",ids:["imagePanel"]}],6);assert.equal(structure(released,photo).frameId,null);
    const restoredStructure=await formBatch([{type:"undo"}],7);assert.deepEqual(restoredStructure.images,movedFrame.images);assert.equal(structure(restoredStructure,photo).frameId,"imagePanel");
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);
    return;
  }
  if(groupMode){
    const stateAt=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const box=(id,x,y)=>({type:"add_box",id,label:id,x,y,width:160,height:100});
    const close=(a,b)=>assert.ok(Math.abs(a-b)<0.01,a+" != "+b);
    const shape=(s,id)=>s.boxes.find(e=>e.id===id),meta=(s,id)=>s.structure.find(e=>e.id===id);
    const assertBridge=s=>assertNativeElbow({...s,connectors:[s.connectors.find(e=>e.id==="bridge")]});
    const formView=async(op)=>{
      const previous=await evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#native-view-summary").textContent)');
      await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify([op]))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
      await waitForEnabled(wsUrl,"#drawing-batch-input + button");await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');
      await waitForRenderedText(wsUrl,"View applied to this browser.");
      let summary;
      for(let i=0;i<20;i++){summary=await evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#native-view-summary").textContent)');if(summary?.rendered&&summary.requestId!==previous?.requestId)break;await sleep(50);}
      assert.equal(summary?.rendered,true);assert.notEqual(summary.requestId,previous?.requestId);return summary;
    };
    await submit([{type:"add_shape",id:"first",kind:"ellipse",label:"A",x:0,y:0,width:160,height:100},
      {type:"add_shape",id:"second",kind:"diamond",label:"B",x:400,y:150,width:160,height:100},box("outside",1600,200),
      {type:"add_freehand",id:"ink",points:[[0,250],[40,290],[80,250]],pressures:[0.2,0.8,0.4]},
      {type:"connect",id:"bridge",from:"first",to:"second",route:"elbow",style:{strokeColor:"#123abc"},heads:{end:"triangle"}},
      {type:"connect",id:"cross",from:"second",to:"outside"},
      {type:"group",groupId:"pair",ids:["first","second"]},{type:"group",groupId:"outer",ids:["first","second","ink"]},
      {type:"add_frame",id:"panel",name:"Panel",x:-400,y:-400,width:1400,height:1400,ids:["first","second","ink"]},
      box("c",1000,1500),box("d",1200,1500),box("e",1400,2800),box("f",1600,2800),
      {type:"group",groupId:"g2",ids:["c","d"]},{type:"group",groupId:"g3",ids:["e","f"]}]);
    const initial=await stateAt(1);assertBridge(initial);assert.equal(meta(initial,"cross").frameId,null);
    assert.deepEqual((await formView({type:"set_view",ids:["first"]})).ids,["first"]);
    await submit([{type:"rotate_group",groupId:"outer",degrees:90}]);
    const rotated=await stateAt(2);assertBridge(rotated);
    assert.deepEqual([shape(rotated,"first").x,shape(rotated,"first").y,shape(rotated,"second").x,shape(rotated,"second").y],[295,-105,145,295]);
    close(shape(rotated,"first").angle,Math.PI/2);close(shape(rotated,"first").labelAngle,Math.PI/2);
    assert.deepEqual(meta(rotated,"first").groupIds,["pair","outer"]);assert.equal(meta(rotated,"bridge").frameId,"panel");
    await submit([{type:"scale_group",groupId:"outer",factor:1.5}]);
    const scaled=await stateAt(3);assertBridge(scaled);
    assert.deepEqual([shape(scaled,"first").width,shape(scaled,"first").height,shape(scaled,"first").labelStyle.fontSize],[240,150,27]);
    assert.deepEqual([scaled.inks[0].width,scaled.inks[0].height],[60,120]);assert.deepEqual(scaled.inks[0].pressures,[0.2,0.8,0.4]);
    await submit([{type:"flip_group",groupId:"outer",axis:"horizontal"}]);
    const reflected=await stateAt(4);assertBridge(reflected);
    close(shape(reflected,"first").angle,Math.PI*1.5);assert.equal(shape(reflected,"first").label,"A");
    assert.equal(reflected.connectors.find(e=>e.id==="bridge").style.strokeColor,"#123abc");
    assert.equal(reflected.connectors.find(e=>e.id==="bridge").endArrowhead,"triangle");
    assert.equal(meta(reflected,"cross").frameId,null);assert.notDeepEqual(reflected.connectors.find(e=>e.id==="cross").points,initial.connectors.find(e=>e.id==="cross").points);
    await submit([{type:"align_groups",groupIds:["outer","g2","g3"],mode:"left"},{type:"distribute_groups",groupIds:["outer","g2","g3"],axis:"vertical"}]);
    const aligned=await stateAt(5);assertBridge(aligned);
    close(shape(aligned,"c").x,shape(aligned,"e").x);close(shape(aligned,"d").x-shape(aligned,"c").x,200);
    const groupTop=Math.min(...["first","second"].map(id=>{const b=shape(aligned,id);return b.y+b.height/2-b.width/2;}),aligned.inks[0].y+Math.min(...aligned.inks[0].points.map(p=>p[1])));
    const groupBottom=Math.max(...["first","second"].map(id=>{const b=shape(aligned,id);return b.y+b.height/2+b.width/2;}),aligned.inks[0].y+Math.max(...aligned.inks[0].points.map(p=>p[1])));
    const groupLeft=Math.min(...["first","second"].map(id=>{const b=shape(aligned,id);return b.x+b.width/2-b.height/2;}),aligned.inks[0].x+Math.min(...aligned.inks[0].points.map(p=>p[0])));
    close(shape(aligned,"c").x,groupLeft);close(shape(aligned,"e").x,groupLeft);
    close(shape(aligned,"c").y-groupBottom,shape(aligned,"e").y-(shape(aligned,"c").y+100));
    assert.ok(groupTop<groupBottom);assert.equal(meta(aligned,"first").frameId,"panel");
    await submit([{type:"move_group",groupId:"outer",dx:50,dy:20}]);
    const moved=await stateAt(6);assertBridge(moved);close(shape(moved,"first").x,shape(aligned,"first").x+50);
    assert.deepEqual((await formView({type:"set_view",grid:true})).ids,["first"]);
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");
    await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");
    assert.deepEqual((await stateAt(6)).boxes,moved.boxes);
    return;
  }
  if(viewMode){
    const stateAt=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const info=()=>evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#drawing-scene").textContent)');
    const actual=()=>evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#native-view-summary").textContent)');
    const formSubmit=async(operations,viewOnly=true)=>{
      const previous=(await actual())?.requestId;
      await evaluateInTab(wsUrl,`(()=>{const i=document.querySelector("#drawing-batch-input");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(i,${JSON.stringify(JSON.stringify(operations))});i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
      await waitForEnabled(wsUrl,"#drawing-batch-input + button");
      await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.requestSubmit()');
      await waitForRenderedText(wsUrl,viewOnly?"View applied to this browser.":"Drawing batch applied.");
      if(!viewOnly)return;
      let summary;
      for(let i=0;i<20;i++){summary=await actual();if(summary?.rendered&&summary.requestId!==previous)break;await sleep(50);}
      assert.equal(summary?.rendered,true);assert.notEqual(summary.requestId,previous);return summary;
    };
    let viewRequest=0;
    const viewSubmit=async(op)=>{
      const requestId="browser-view-"+(++viewRequest),start=performance.now();
      const input={enrollmentId:enrollment.enrollmentId,revision:nextRevision,requestId,operations:[op]};
      const cli=fileURLToPath(new URL("../src/local-drawing-command.js",import.meta.url));
      const result=await new Promise((resolve,reject)=>{
        const child=spawn(process.execPath,[cli,enrollment.directory],{stdio:["pipe","pipe","pipe"],windowsHide:true});
        let output="",err="";child.stdout.on("data",c=>output+=c);child.stderr.on("data",c=>err+=c);
        child.once("error",reject);child.once("exit",code=>code?reject(new Error(err+output)):resolve(JSON.parse(output)));
        child.stdin.end(JSON.stringify(input));
      });
      assert.deepEqual(result,{ok:true,revision:nextRevision,viewOnly:true,rendered:true});
      let summary;
      for(let i=0;i<20;i++){summary=await actual();if(summary?.requestId===requestId&&summary.rendered===true)break;await sleep(50);}
      assert.equal(summary?.requestId,requestId);assert.equal(summary.rendered,true);
      console.log("LOCAL VIEW COMMAND to native browser receipt "+requestId+" ms="+(performance.now()-start).toFixed(1));
      return summary;
    };
    const box=(id,x,y)=>({type:"add_box",id,label:id,x,y,width:180,height:80});
    await stateAt(0);
    const emptyBefore=await info();
    const preDraw=await viewSubmit({type:"set_view",scrollX:-120,scrollY:50,zoom:0.75});
    assert.deepEqual([preDraw.scrollX,preDraw.scrollY,preDraw.zoom],[-120,50,0.75]);
    assert.deepEqual(await info(),emptyBefore);
    await submit([box("first",0,0),box("second",400,180),{type:"connect",id:"bridge",from:"first",to:"second",route:"elbow"}]);
    const original=await stateAt(1);assertNativeElbow(original);const before=await info();
    const retainedPreDraw=await viewSubmit({type:"set_view",grid:true});
    assert.deepEqual([retainedPreDraw.scrollX,retainedPreDraw.scrollY,retainedPreDraw.zoom],[-120,50,0.75]);
    assert.deepEqual(await info(),before);
    const view=await viewSubmit({type:"set_view",ids:["first"],scrollX:80,scrollY:-10,zoom:0.8,theme:"dark",background:"#ddeeff",grid:true});
    assert.deepEqual([view.ids,view.scrollX,view.scrollY,view.zoom,view.theme,view.background,view.grid,view.viewOnly],[["first"],80,-10,0.8,"dark","#ddeeff",true,true]);
    assert.deepEqual(await info(),before);
    const fit=await viewSubmit({type:"fit_view",ids:["second"]});
    assert.deepEqual(fit.fitIds,["second"]);assert.ok(fit.zoom>=0.1&&fit.zoom<=3);
    assert.ok((fit.bounds[0]+fit.scrollX)*fit.zoom>=-1&&(fit.bounds[2]+fit.scrollX)*fit.zoom<=fit.width+1);
    const all=await viewSubmit({type:"fit_view"});assert.deepEqual(all.fitIds,["first","second","bridge"]);assert.deepEqual(await info(),before);
    await submit([{type:"move",id:"second",x:500,y:180}]);
    const changed=await stateAt(2);assertNativeElbow(changed);
    const retained=await viewSubmit({type:"set_view",grid:true});
    assert.deepEqual([retained.theme,retained.background,retained.grid,retained.ids],["dark","#ddeeff",true,["first"]]);
    assert.deepEqual((await info()).history,{undo:2,redo:0});
    const visible=[{type:"set_view",ids:[],theme:"light",grid:false,background:"#fffdf8",zoom:1,scrollX:0,scrollY:0}];
    const clear=await formSubmit(visible);assert.deepEqual([clear.ids,clear.theme,clear.grid,clear.background,clear.zoom],[[],"light",false,"#fffdf8",1]);
    assert.equal((await info()).revision,2);
    assert.deepEqual((await stateAt(2)).boxes,changed.boxes);
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");
    await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");
    assert.deepEqual((await stateAt(2)).boxes,changed.boxes);assert.equal(await actual(),null);
    assert.deepEqual((await info()).history,{undo:2,redo:0});
    const reloaded=await formSubmit([{type:"set_view",grid:true}]);
    assert.deepEqual([reloaded.scrollX,reloaded.scrollY,reloaded.zoom,reloaded.theme,reloaded.background],[0,0,1,"light","#fffdf8"]);
    const preReset=await formSubmit([{type:"set_view",scrollX:31,scrollY:42,zoom:2,theme:"dark"}]);
    assert.deepEqual([preReset.scrollX,preReset.scrollY,preReset.zoom,preReset.theme],[31,42,2,"dark"]);
    await evaluateInTab(wsUrl,'document.querySelector(".reset-session").click()');
    await waitForRenderedText(wsUrl,"Click again");
    await evaluateInTab(wsUrl,'document.querySelector(".reset-session").click()');
    const reset=await stateAt(0);assert.deepEqual(reset.order,[]);assert.deepEqual((await info()).history,{undo:0,redo:0});
    const defaultView=await formSubmit([{type:"set_view",grid:true}]);
    assert.deepEqual([defaultView.scrollX,defaultView.scrollY,defaultView.zoom,defaultView.theme,defaultView.background],[0,0,1,"light","#fffdf8"]);
    await formSubmit([box("first",800,600)],false);
    assert.equal((await stateAt(1)).boxes[0].x,800);
    const centered=await formSubmit([{type:"set_view",grid:true}]);
    // Native default scrollToContent centers the actual first box without
    // changing zoom. A non-viewport preference before drawing is not a veto.
    assert.ok(Math.abs(890+centered.scrollX-centered.width/2)<2);
    assert.ok(Math.abs(640+centered.scrollY-centered.height/2)<2);
    assert.equal(centered.zoom,1);assert.deepEqual((await info()).history,{undo:1,redo:0});
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);
    return;
  }
  if(historyMode){
    const stateAt=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const info=()=>evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#drawing-scene").textContent)');
    const box=(id,x,y)=>({type:"add_box",id,label:id,x,y,width:180,height:80});
    await submit([box("first",0,0),box("second",400,180),{type:"connect",id:"bridge",from:"first",to:"second",route:"elbow"},{type:"group",groupId:"pair",ids:["first","second"]}]);
    const first=await stateAt(1);assertNativeElbow(first);assert.deepEqual((await info()).history,{undo:1,redo:0});
    await submit([{type:"move_group",groupId:"pair",dx:100,dy:200},{type:"set_lock",ids:["first"],locked:true}]);
    const moved=await stateAt(2);assertNativeElbow(moved);assert.equal(moved.boxes[0].x,100);assert.equal(moved.labelStructure[0].locked,true);
    await submit([{type:"undo"}]);
    const undo=await stateAt(3);assertNativeElbow(undo);assert.deepEqual(undo.boxes,first.boxes);assert.deepEqual(undo.structure,first.structure);assert.deepEqual((await info()).history,{undo:1,redo:1});
    await submit([{type:"redo"}]);
    const redo=await stateAt(4);assert.deepEqual(redo.boxes,moved.boxes);assert.deepEqual(redo.structure,moved.structure);assert.deepEqual((await info()).history,{undo:2,redo:0});
    await submit([{type:"undo"}]);
    assert.deepEqual((await stateAt(5)).boxes,first.boxes);
    await submit([{type:"move_group",groupId:"pair",dx:300,dy:0}]);
    const branch=await stateAt(6);assert.equal(branch.boxes[0].x,300);assert.deepEqual((await info()).history,{undo:2,redo:0});
    await submit([{type:"undo"}]);assert.deepEqual((await stateAt(7)).boxes,first.boxes);
    await submit([{type:"undo"}]);
    const empty=await stateAt(8);assert.deepEqual(empty.order,[]);assert.equal(empty.matches,true);assert.deepEqual((await info()).history,{undo:0,redo:2});
    await submit([{type:"redo"}]);assert.deepEqual((await stateAt(9)).boxes,first.boxes);
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");
    await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");
    assert.deepEqual((await stateAt(9)).boxes,first.boxes);assert.deepEqual((await info()).history,{undo:1,redo:1});
    assert.equal(modelCalls,0);assert.equal(sttCalls,0);
    return;
  }
  if(structureMode){
    const stateAt=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const shape=(id,x,y)=>({type:"add_shape",kind:"rectangle",id,label:id,x,y,width:160,height:100});
    await submit([shape("first",40,40),shape("second",400,100),shape("outside",1000,100),
      {type:"connect",id:"bridge",from:"first",to:"second",route:"elbow"},
      {type:"connect",id:"cross",from:"second",to:"outside"},
      {type:"add_freehand",id:"ink",points:[[40,260],[70,290],[120,260]],pressures:[0.2,0.8,0.4],style:{strokeColor:"#123abc",strokeWidth:3}},
      {type:"add_text",id:"caption",x:210,y:300,text:"Note"},
      {type:"group",groupId:"pair",ids:["first","second"]},{type:"group",groupId:"outer",ids:["first","second","ink","caption"]},
      {type:"add_frame",id:"panel",name:"Panel",x:0,y:0,width:700,height:400,ids:["first","second","ink","caption"]}]);
    const initial=await stateAt(1);
    const meta=(s,id)=>s.structure.find(e=>e.id===id);
    assert.equal(initial.matches,true);assert.equal(initial.indicesValid,true);assert.equal(initial.labelOrder,true);
    assert.deepEqual(meta(initial,"first").groupIds,["pair","outer"]);
    assert.deepEqual(initial.labelStructure.find(e=>e.containerId==="first").groupIds,["pair","outer"]);
    assert.equal(meta(initial,"cross").frameId,null);assert.equal(meta(initial,"bridge").frameId,"panel");
    assert.deepEqual(new Set(initial.frames[0].children),new Set(["first","second","ink","caption","bridge"]));
    assert.deepEqual([initial.frames[0].x,initial.frames[0].y],[0,0]);
    assert.deepEqual(initial.inks[0].points,[[0,0],[30,30],[80,0]]);
    assert.deepEqual(initial.inks[0].pressures,[0.2,0.8,0.4]);
    assert.equal(initial.inks[0].simulatePressure,false);
    await submit([{type:"set_text",id:"caption",text:"Short",typography:{fontSize:20,strokeColor:"#123abc"}},{type:"move",id:"panel",x:100,y:100},{type:"set_lock",ids:["panel"],locked:true}]);
    const moved=await stateAt(2);assert.equal(moved.matches,true);
    assert.equal(meta(moved,"panel").locked,true);
    assert.equal(moved.boxes.find(e=>e.id==="first").x,140);
    assert.equal(moved.inks[0].x,140);assert.equal(meta(moved,"cross").frameId,null);
    assert.deepEqual([moved.texts[0].text,moved.texts[0].style.fontSize,moved.texts[0].style.strokeColor],["Short",20,"#123abc"]);
    assert.deepEqual(meta(moved,"caption").groupIds,["outer"]);assert.equal(meta(moved,"caption").frameId,"panel");
    assertNativeElbow({...moved,connectors:[moved.connectors.find(e=>e.id==="bridge")]});
    await submit([{type:"set_lock",ids:["panel"],locked:false},{type:"ungroup",groupId:"outer"},{type:"ungroup",groupId:"pair"},{type:"set_layer",ids:["ink"],position:"front"},{type:"set_lock",ids:["first"],locked:true}]);
    const layered=await stateAt(3);assert.equal(layered.matches,true);assert.equal(layered.order.at(-1),"ink");
    assert.deepEqual(meta(layered,"first").groupIds,[]);assert.equal(meta(layered,"first").locked,true);
    assert.equal(layered.labelStructure.find(e=>e.containerId==="first").locked,true);
    await submit([{type:"set_lock",ids:["first"],locked:false},{type:"rename_frame",id:"panel",name:"Revised"},{type:"set_frame_members",id:"panel",ids:["first","second"]},{type:"resize",id:"ink",width:160,height:60}]);
    const member=await stateAt(4);assert.equal(member.matches,true);assert.equal(meta(member,"ink").frameId,null);
    assert.equal(member.frames[0].name,"Revised");assert.deepEqual(member.inks[0].points,[[0,0],[60,60],[160,0]]);
    await submit([{type:"delete",ids:["panel"]},{type:"set_layer",ids:["ink"],position:"back"},
      {type:"add_freehand",id:"simulated",points:[[900,500],[950,520],[980,500]]},
      {type:"add_frame",id:"empty",name:"Empty",x:0,y:600,width:200,height:120,ids:[]}]);
    const final=await stateAt(5);assert.deepEqual(final.frames.map(f=>f.id),["empty"]);assert.ok(final.structure.every(e=>e.frameId===null));
    assert.deepEqual([final.frames[0].x,final.frames[0].y,final.frames[0].width,final.frames[0].height],[0,600,200,120]);
    assert.equal(final.inks.find(e=>e.id==="simulated").simulatePressure,true);
    assert.equal(final.order[0],"ink");assert.equal(final.matches,true);assert.equal(modelCalls,0);assert.equal(sttCalls,0);
    for(const client of wss.clients)client.close();await waitForRenderedText(wsUrl,"Local presentation disconnected.");
    await evaluateInTab(wsUrl,'location.reload()');await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");
    assert.deepEqual((await stateAt(5)).order,final.order);
    return;
  }
  if(geometryMode){
    const stateAt=revision=>waitForNativeDrawing(wsUrl,revision,null,null);
    const near=(a,b)=>assert.ok(Math.abs(a-b)<0.01,a+" != "+b);
    await submit([
      {type:"add_shape",kind:"ellipse",id:"first",label:"A",x:0,y:0,width:160,height:100},
      {type:"add_shape",kind:"diamond",id:"second",label:"B",x:420,y:190,width:160,height:100},
      {type:"connect",id:"bridge",from:"first",to:"second",style:{strokeColor:"#123abc"},heads:{end:"triangle"}},
      {type:"add_line",kind:"arrow",id:"path",points:[[0,500],[100,550]],heads:{end:"bar"}},
      {type:"add_text",id:"caption",x:400,y:500,text:"Readable text"},
    ]);
    const initial=await stateAt(1);
    assert.equal(initial.matches,true);assert.equal(initial.connectors[0].elbowed,false);
    const beforePath=structuredClone(initial.connectors[0].points);
    await submit([{type:"rotate",id:"first",degrees:45},{type:"resize",id:"second",width:200,height:130},
      {type:"rotate",id:"path",degrees:90},{type:"resize",id:"path",width:100,height:200},{type:"resize_text",id:"caption",fontSize:30},{type:"rotate",id:"caption",degrees:20}]);
    const moved=await stateAt(2);
    assert.equal(moved.matches,true);
    const first=moved.boxes.find(b=>b.id==="first"), second=moved.boxes.find(b=>b.id==="second");
    near(first.angle,Math.PI/4);near(first.labelAngle,Math.PI/4);
    assert.deepEqual([second.width,second.height],[200,130]);assert.notDeepEqual(moved.connectors[0].points,beforePath);
    assert.deepEqual([moved.connectors[0].from,moved.connectors[0].to,moved.connectors[0].endArrowhead],["first","second","triangle"]);
    assert.ok(first.boundArrows.includes("bridge")&&second.boundArrows.includes("bridge"));
    const path=moved.paths[0];
    near(path.width,100);near(path.height,200);near(moved.texts[0].angle,20*Math.PI/180);assert.equal(moved.texts[0].style.fontSize,30);
    await submit([{type:"flip",ids:["path"],axis:"horizontal"},{type:"route_connector",id:"bridge",route:"elbow"}]);
    const elbow=await stateAt(3);assertNativeElbow(elbow);assert.equal(elbow.matches,true);
    assert.notDeepEqual(elbow.paths[0].points,path.points);
    await submit([{type:"flip",ids:["first"],axis:"horizontal"},{type:"rotate",id:"second",degrees:-30}]);
    const reflected=await stateAt(4);assertNativeElbow(reflected);
    near(reflected.boxes.find(b=>b.id==="first").angle,Math.PI*7/4);
    near(reflected.boxes.find(b=>b.id==="second").angle,Math.PI*11/6);
    assert.notDeepEqual(reflected.connectors[0].points,elbow.connectors[0].points);
    await submit([{type:"duplicate",items:[{id:"first",newId:"first2"},{id:"second",newId:"second2"},{id:"bridge",newId:"bridge2"}],dx:0,dy:500}]);
    const doubled=await stateAt(5);
    assert.equal(doubled.boxes.length,4);assert.equal(doubled.connectors.length,2);
    assert.deepEqual([doubled.connectors.find(e=>e.id==="bridge2").from,doubled.connectors.find(e=>e.id==="bridge2").to],["first2","second2"]);
    assert.equal(doubled.boxes.find(e=>e.id==="first2").labelId,"__label_first2");
    await submit([{type:"align",ids:["first","first2","second2"],mode:"left"},{type:"distribute",ids:["first","first2","second2"],axis:"vertical"}]);
    const aligned=await stateAt(6);
    assert.equal(aligned.matches,true);assert.equal(aligned.connectors.length,2);
    const left=b=>b.type==="ellipse"?b.x+b.width/2-Math.hypot((b.width/2)*Math.cos(b.angle),(b.height/2)*Math.sin(b.angle)):b.type==="diamond"?b.x+b.width/2-Math.max(Math.abs((b.width/2)*Math.cos(b.angle)),Math.abs((b.height/2)*Math.sin(b.angle))):b.x;
    near(left(aligned.boxes.find(b=>b.id==="first")),left(aligned.boxes.find(b=>b.id==="second2")));
    await submit([{type:"delete",ids:["first2"],cascade:true},{type:"delete",ids:["second2"]}]);
    const final=await stateAt(7);assert.equal(final.matches,true);assert.equal(final.boxes.length,2);assert.equal(final.connectors.length,1);assert.equal(state.elements.length,5);
    assertNativeElbow(final);assert.equal(modelCalls,0);assert.equal(sttCalls,0);
    for(const client of wss.clients)client.close();
    await waitForRenderedText(wsUrl,"Local presentation disconnected.");
    await evaluateInTab(wsUrl,'location.reload()');
    await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");
    const restored=await stateAt(7);assert.equal(restored.matches,true);assertNativeElbow(restored);
    return;
  }
  if(primitiveMode) await submit([
    {type:"add_shape",kind:"ellipse",id:"first",x:0,y:0,width:220,height:120,label:"Start",labelStyle:{fontSize:16,fontFamily:2},style:{strokeColor:"#334455",backgroundColor:"#ffddee",fillStyle:"solid",strokeStyle:"dashed",strokeWidth:2,roughness:0,opacity:80}},
    {type:"add_shape",kind:"diamond",id:"second",x:420,y:180,width:220,height:120,label:"Gate",labelStyle:{fontSize:16}},
    {type:"add_shape",kind:"rectangle",id:"note",x:800,y:0,width:180,height:100,style:{roundness:"round",backgroundColor:"#dceeff"}},
    {type:"connect",id:"bridge",from:"first",to:"second",route:"elbow",heads:{end:"triangle"},style:{strokeColor:"#724abc"}},
    {type:"add_text",id:"caption",x:0,y:400,text:"Standalone",typography:{fontFamily:2,fontSize:20,strokeColor:"#101010"}},
    {type:"add_line",kind:"line",id:"poly",points:[[300,500],[350,540],[400,510]],style:{strokeStyle:"dotted"}},
    {type:"add_line",kind:"arrow",id:"patharrow",points:[[500,500],[600,550]],heads:{start:"circle",end:"triangle"}},
  ]); else await submit([
    {type:"add_box",id:"first",label:"First box",x:0,y:0,width:180,height:80},
    {type:"add_box",id:"second",label:"Second box",x:320,y:elbowMode?160:0,width:180,height:80},
    {type:"connect",id:"bridge",from:"first",to:"second",...(elbowMode?{route:"elbow"}:{})},
  ]);
  const before=await waitForNativeDrawing(wsUrl,1,primitiveMode?3:2);
  if(elbowMode) assertNativeElbow(before);
  assert.deepEqual(before.boxes.map(b=>[b.id,b.label]),primitiveMode?[["first","Start"],["second","Gate"],["note",null]]:[["first","First box"],["second","Second box"]]);
  if(primitiveMode){
    assertNativeElbow(before);
    assert.equal(before.matches,true);
    const first=before.boxes.find(b=>b.id==="first"), second=before.boxes.find(b=>b.id==="second"), note=before.boxes.find(b=>b.id==="note");
    assert.deepEqual([first.type,first.width,first.height,first.labelId,first.labelStyle.fontFamily],["ellipse",220,120,"__label_first",2]);
    assert.equal(first.style.backgroundColor,"#ffddee"); assert.equal(first.style.strokeStyle,"dashed");
    assert.equal(second.type,"diamond");assert.equal(note.type,"rectangle");assert.equal(note.style.roundness.type,3);
    assert.equal(before.texts[0].text,"Standalone");
    assert.equal(before.texts[0].style.fontFamily,2);
    assert.deepEqual(before.paths.find(p=>p.id==="poly").points,[[0,0],[50,40],[100,10]]);
    assert.equal(before.paths.find(p=>p.id==="patharrow").endArrowhead,"triangle");
    assert.equal(before.connectors[0].endArrowhead,"triangle");
  }
  assert.equal(before.connectors.length,1);
  assert.deepEqual([before.connectors[0].id,before.connectors[0].from,before.connectors[0].to],["bridge","first","second"]);
  if(primitiveMode)await submit([{type:"resize",id:"first",width:260,height:150},{type:"move",id:"second",x:500,y:350},{type:"set_label",id:"first",label:"Updated",labelStyle:{fontSize:14}},{type:"set_label",id:"note",label:"Note",labelStyle:{fontSize:16}},{type:"set_text",id:"caption",text:"Updated caption",typography:{fontFamily:3}},{type:"move",id:"poly",x:350,y:550},{type:"set_style",id:"poly",style:{strokeWidth:4,opacity:60}},{type:"set_arrowheads",id:"bridge",heads:{start:"circle",end:"bar"}}]);
  else await submit([{type:"move",id:"second",x:400,y:160}]);
  const after=await waitForNativeDrawing(wsUrl,2,primitiveMode?3:2);
  assert.equal(after.boxes.length,primitiveMode?3:2);
  assert.equal(after.boxes.find(b=>b.id==="second").x,primitiveMode?500:400);
  assert.equal(after.boxes.find(b=>b.id==="second").y,primitiveMode?350:160);
  assert.equal(after.connectors.length,1);
  assert.deepEqual([after.connectors[0].id,after.connectors[0].from,after.connectors[0].to],["bridge","first","second"]);
  assert.notDeepEqual(after.connectors[0].points,before.connectors[0].points);
  if(primitiveMode){
    assertNativeElbow(after);
    assert.equal(after.matches,true);
    const first=after.boxes.find(b=>b.id==="first"), note=after.boxes.find(b=>b.id==="note");
    assert.deepEqual([first.type,first.width,first.height,first.label,first.labelId,first.labelStyle.fontSize],["ellipse",260,150,"Updated","__label_first",14]);
    assert.equal(note.label,"Note");assert.equal(note.labelId,"__label_note");
    assert.equal(after.texts[0].text,"Updated caption"); assert.equal(after.texts[0].style.fontFamily,3);
    const poly=after.paths.find(p=>p.id==="poly");
    assert.deepEqual([poly.x,poly.y,poly.style.strokeWidth,poly.style.opacity],[350,550,4,60]);
    assert.equal(after.connectors[0].startArrowhead,"circle"); assert.equal(after.connectors[0].endArrowhead,"bar");
    assert.equal(after.connectors[0].style.strokeColor,"#724abc");
    assert.equal(after.paths.length,2); assert.equal(after.texts.length,1);
  }
  let finalRevision=2;
  if(primitiveMode){
    await submit([{type:"set_label",id:"note",label:null}]);
    const unlabeled=await waitForNativeDrawing(wsUrl,3,3);assert.equal(unlabeled.matches,true);
    assert.equal(unlabeled.boxes.find(b=>b.id==="note").label,null);finalRevision=3;
  }
  if(elbowMode){
    assertNativeElbow(after);
    await submit([{type:"move",id:"first",x:0,y:-180}]);
    const moved=await waitForNativeDrawing(wsUrl,3);
    assertNativeElbow(moved);
    assert.equal(moved.boxes.find(b=>b.id==="first").y,-180);
    assert.notDeepEqual(moved.connectors[0].points,after.connectors[0].points);
    await submit([{type:"route_connector",id:"bridge",route:"straight"}]);
    const straight=await waitForNativeDrawing(wsUrl,4);
    assert.equal(straight.connectors[0].elbowed,false);
    assert.deepEqual([straight.connectors[0].from,straight.connectors[0].to],["first","second"]);
    await submit([{type:"route_connector",id:"bridge",route:"elbow"}]);
    const converted=await waitForNativeDrawing(wsUrl,5);
    assertNativeElbow(converted);
    await submit([{type:"move",id:"second",x:-90,y:300}]);
    const vertical=await waitForNativeDrawing(wsUrl,6);
    assertNativeElbow(vertical);
    assert.equal(vertical.boxes.find(b=>b.id==="second").y,300);
    await submit([{type:"move",id:"second",x:0,y:300}]);
    const aligned=await waitForNativeDrawing(wsUrl,7);
    assertNativeElbow(aligned,false);
    finalRevision=7;
  }
  assert.equal(state.elements.length,primitiveMode?7:3);
  assert.equal(modelCalls,0);
  assert.equal(sttCalls,0);
  for(const client of wss.clients)client.close();
  await waitForRenderedText(wsUrl,"Local presentation disconnected.");
  assert.equal(await evaluateInTab(wsUrl,'document.querySelector("#drawing-batch-input").form.querySelector("[type=submit]").disabled'),true);
  // Explicit reload obtains a new connection and observes the same current scene.
  await evaluateInTab(wsUrl,'location.reload()');
  await waitForRenderedText(wsUrl,"Drawing operations (JSON array)");
  const restored=await waitForNativeDrawing(wsUrl,finalRevision,primitiveMode?3:2);
  if(elbowMode) assertNativeElbow(restored,false);
  if(primitiveMode){assertNativeElbow(restored);assert.equal(restored.matches,true);assert.equal(restored.texts[0].text,"Updated caption");assert.equal(restored.boxes.find(b=>b.id==="note").label,null);}
  assert.equal(restored.connectors[0].from,"first");
  assert.equal(restored.connectors[0].to,"second");
  assert.equal(restored.boxes.length,primitiveMode?3:2);
});
}

function assertNativeElbow(summary,bent=true) {
  const arrow=summary.connectors[0];
  assert.equal(arrow.elbowed,true);
  assert.deepEqual([arrow.id,arrow.from,arrow.to],["bridge","first","second"]);
  assert.ok(arrow.points.length>=(bent?3:2));
  for(const binding of [arrow.startFixedPoint,arrow.endFixedPoint]) {
    assert.ok(Array.isArray(binding)&&binding.length===2&&binding.every(Number.isFinite));
  }
  for(const box of summary.boxes.filter(b=>b.id==="first"||b.id==="second")) assert.ok(box.boundArrows.includes("bridge"),"reciprocal native binding");
  let horizontal=false,vertical=false;
  for(let i=1;i<arrow.points.length;i++){
    const [x,y]=arrow.points[i], [px,py]=arrow.points[i-1];
    assert.ok(Math.abs(x-px)<0.01 || Math.abs(y-py)<0.01,"native elbow segments must be axis-aligned");
    if(Math.abs(x-px)>0.01) horizontal=true;
    if(Math.abs(y-py)>0.01) vertical=true;
  }
  if(bent) assert.ok(horizontal&&vertical,"offset native elbow actually bends");
}

async function waitForEnabled(wsUrl, selector) {
  const deadline=Date.now()+10000;
  while(Date.now()<deadline) {
    if(await evaluateInTab(wsUrl,`(()=>{const b=document.querySelector(${JSON.stringify(selector)});return !!b&&!b.disabled;})()`)) return;
    await sleep(100);
  }
  throw new Error("Expected enabled control: "+selector);
}
async function waitForNativeDrawing(wsUrl, revision,boxCount=2,connectorCount=1) {
  const deadline=Date.now()+12000;
  while(Date.now()<deadline) {
    const summary=await evaluateInTab(wsUrl,'JSON.parse(document.querySelector("#native-drawing-summary")?.textContent || "null")');
    if(summary?.revision===revision && (boxCount===null||summary.boxes.length===boxCount) && (connectorCount===null||summary.connectors.length===connectorCount)) return summary;
    await sleep(150);
  }
  throw new Error("Native drawing revision did not render: "+revision);
}

async function waitForChromeTab(url, debugPort = CHROME_DEBUG_PORT) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const tabs = await fetch(`http://127.0.0.1:${debugPort}/json`).then((res) => res.json());
      const tab = tabs.find((item) => item.url === url || item.url === `${url}/`);
      if (tab) return tab;
    } catch {
      // Chrome can take a moment to start its debugging endpoint.
    }
    await sleep(250);
  }
  throw new Error("Timed out waiting for Chrome debug tab.");
}

function waitForRenderedText(webSocketDebuggerUrl, expectedText) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();

    const timeout = setTimeout(() => {
      ws.close();
      reject(new Error(`Timed out waiting for ${expectedText}.`));
    }, 20000);

    const request = (method, params = {}) => {
      const requestId = ++id;
      ws.send(JSON.stringify({ id: requestId, method, params }));
      return new Promise((requestResolve, requestReject) => {
        pending.set(requestId, { resolve: requestResolve, reject: requestReject });
      });
    };

    ws.on("open", async () => {
      try {
        await request("Runtime.enable");
        const deadline = Date.now() + 15000;
        let lastText = "";

        while (Date.now() < deadline) {
          const response = await request("Runtime.evaluate", {
            expression: "document.body.innerText",
            returnByValue: true,
          });
          lastText = response.result?.result?.value ?? "";
          if (lastText.includes(expectedText)) {
            clearTimeout(timeout);
            ws.close();
            resolve(lastText);
            return;
          }
          await sleep(250);
        }

        throw new Error(`Text did not render: ${lastText}`);
      } catch (error) {
        clearTimeout(timeout);
        ws.close();
        reject(error);
      }
    });

    ws.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      const deferred = pending.get(message.id);
      if (deferred) {
        pending.delete(message.id);
        if (message.error) deferred.reject(new Error(message.error.message));
        else deferred.resolve(message);
      }
    });

    ws.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

async function nativeWrapReference(wsUrl,text,width,fontFamily=5){
  await evaluateInTab(wsUrl,"(async()=>{const lib=await import('@excalidraw/excalidraw'),{default:React}=await import('react'),{createRoot}=await import('react-dom/client');await document.fonts.ready;const host=document.createElement('div');host.style.cssText='position:fixed;inset:0;z-index:99999;background:white';document.body.append(host);const root=createRoot(host);window.wrapReferenceRoot=root;window.wrapReferenceHost=host;window.wrapReferenceAPI=null;root.render(React.createElement(lib.Excalidraw,{excalidrawAPI:api=>window.wrapReferenceAPI=api,initialData:{elements:[],appState:{scrollX:0,scrollY:0,zoom:{value:1}}}}));})()",true);
  for(let i=0;i<30&&!await evaluateInTab(wsUrl,'!!window.wrapReferenceAPI');i++)await sleep(100);
  assert.ok(await evaluateInTab(wsUrl,'!!window.wrapReferenceAPI'));
  // For the independent native UI oracle, the actual pinned CJK face must
  // finish loading before the text gesture; otherwise the line-break snapshot
  // can be from a transient system fallback even if readiness is true later.
  if(fontFamily===5&&/[\u2E80-\u9FFF\uAC00-\uD7AF]/u.test(text)){
    const ready=await evaluateInTab(wsUrl,'(async()=>{const f=await document.fonts.load("20px Xiaolai",'+JSON.stringify(text)+');await document.fonts.ready;return f.filter(x=>x.status==="loaded").length;})()',true);
    assert.ok(ready>0,"native CJK reference requires the actual ready Xiaolai face before authoring");
  }
  await sleep(250);if(fontFamily!==5){const face=await evaluateInTab(wsUrl,'(async()=>{const {FONT_FAMILY}=await import("@excalidraw/excalidraw"),family=Object.keys(FONT_FAMILY).find(k=>FONT_FAMILY[k]==='+fontFamily+');await document.fonts.load("20px "+JSON.stringify(family),'+JSON.stringify(text)+');await document.fonts.ready;return {family,faces:[...document.fonts].filter(f=>f.family.replace(/^"|"$/g,"")===family).map(f=>({status:f.status,range:f.unicodeRange,weight:f.weight}))};})()',true);console.log("NATIVE READY FONT",JSON.stringify(face));}await evaluateInTab(wsUrl,'window.wrapReferenceAPI.updateScene({appState:{currentItemFontFamily:'+fontFamily+'}});window.wrapReferenceAPI.setActiveTool({type:"text"})');
  const drag=await nativeTextDrag(wsUrl,"wrapReferenceHost",width);
  for(let i=0;i<20&&!await evaluateInTab(wsUrl,'document.activeElement?.className==="excalidraw-wysiwyg"');i++)await sleep(100);
  assert.equal(await evaluateInTab(wsUrl,'document.activeElement?.className==="excalidraw-wysiwyg"'),true);
  await commandInTab(wsUrl,"Input.insertText",{text});
  await nativeTextBlur(wsUrl,"wrapReferenceHost",drag,width);
  await evaluateInTab(wsUrl,'document.fonts.ready.then(()=>document.fonts.status)',true);await sleep(350);
  const result=await evaluateInTab(wsUrl,'(async()=>{const lib=await import("@excalidraw/excalidraw");const n=window.wrapReferenceAPI.getSceneElements().find(e=>e.type==="text"&&!e.isDeleted);if(!n)return null;const [auto]=lib.convertToExcalidrawElements([{type:"text",id:"oracle",x:0,y:0,text:n.originalText,fontSize:n.fontSize,fontFamily:n.fontFamily}],{regenerateIds:false});const [probe]=lib.restoreElements([{...auto,width:n.width,autoResize:false,text:n.originalText,originalText:n.originalText}],null,{refreshDimensions:true});const compact=e=>({width:e.width,height:e.height,text:e.text,originalText:e.originalText,fontSize:e.fontSize,fontFamily:e.fontFamily,autoResize:e.autoResize});const oracle=lib.convertToExcalidrawElements([{type:"rectangle",id:"wrapOracle",x:0,y:0,width:n.width+10,height:1000,label:{text:n.originalText,fontSize:n.fontSize,fontFamily:n.fontFamily}}],{regenerateIds:false}).find(e=>e.containerId==="wrapOracle");const faces=[...document.fonts].filter(f=>f.status==="loaded"&&f.family==="Xiaolai").map(f=>f.unicodeRange);window.wrapReferenceRoot.unmount();window.wrapReferenceHost.remove();return {reference:compact(n),probe:compact(probe),oracle:compact(oracle),faceCount:faces.length,primary:document.fonts.check("20px "+JSON.stringify(Object.keys(lib.FONT_FAMILY).find(k=>lib.FONT_FAMILY[k]===n.fontFamily)),n.originalText),fallback:document.fonts.check("20px Xiaolai",n.originalText)};})()',true);
  assert.ok(result);assert.equal(result.reference.originalText,text);assert.equal(result.reference.width,width);assert.equal(result.reference.autoResize,false);assert.equal(result.reference.fontFamily,fontFamily);assert.equal(result.reference.fontSize,20);
  console.log("NATIVE WRAP REFERENCE",JSON.stringify(result));return result.reference;
}

async function nativeTextDrag(wsUrl,hostGlobal,width) {
  // The isolated native component's responsive UI can cover fixed coordinates
  // on a smaller viewport. Use actual interactive-canvas hit targets without
  // changing the native pointer gesture or its exact requested text width.
  const points=await evaluateInTab(wsUrl,`(()=>{const host=window[${JSON.stringify(hostGlobal)}],canvas=host.querySelector("canvas.interactive"),r=canvas.getBoundingClientRect(),width=${width};const on=(x,y)=>document.elementFromPoint(x,y)===canvas;
    const candidates=[[80,200],[r.left+Math.round(r.width*.4),r.top+Math.round(r.height*.42)],[r.left+Math.round(r.width*.35),r.top+Math.round(r.height*.55)]];
    for(const [x,y] of candidates){if(Array.from({length:7},(_,step)=>on(x+width*step/6,y)).every(Boolean))return {x,y};}return null;})()`);
  assert.ok(points,"native text drag must hit actual interactive canvas at every step");
  console.log("NATIVE TEXT UI CANVAS DRAG",JSON.stringify({width,...points}));
  await commandInTab(wsUrl,"Input.dispatchMouseEvent",{type:"mousePressed",x:points.x,y:points.y,button:"left",buttons:1,clickCount:1});
  for(let step=1;step<=6;step++)await commandInTab(wsUrl,"Input.dispatchMouseEvent",{type:"mouseMoved",x:points.x+width*step/6,y:points.y,button:"left",buttons:1});
  await commandInTab(wsUrl,"Input.dispatchMouseEvent",{type:"mouseReleased",x:points.x+width,y:points.y,button:"left",buttons:0,clickCount:1});
  return points;
}
async function nativeTextBlur(wsUrl,hostGlobal,drag,width) {
  const point=await evaluateInTab(wsUrl,`(()=>{const canvas=window[${JSON.stringify(hostGlobal)}].querySelector("canvas.interactive"),r=canvas.getBoundingClientRect(),drag=${JSON.stringify(drag)},width=${width};
    return [[550,360],[r.left+Math.round(r.width*.85),r.top+Math.round(r.height*.65)],[r.left+Math.round(r.width*.85),r.top+Math.round(r.height*.4)]].map(([x,y])=>({x,y})).find(({x,y})=>Math.abs(x-(drag.x+width/2))>width/2+20&&document.elementFromPoint(x,y)===canvas)??null;})()`);
  assert.ok(point,"native text commit must click actual canvas beyond the edited width");
  await commandInTab(wsUrl,"Input.dispatchMouseEvent",{type:"mousePressed",...point,button:"left",buttons:1,clickCount:1});
  await commandInTab(wsUrl,"Input.dispatchMouseEvent",{type:"mouseReleased",...point,button:"left",buttons:0,clickCount:1});
}

async function commandInTab(webSocketDebuggerUrl, method, params={}) {
  const ws = new WebSocket(webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();

  const request = (method, params = {}) => {
    const requestId = ++id;
    ws.send(JSON.stringify({ id: requestId, method, params }));
    return new Promise((resolve, reject) => {
      pending.set(requestId, { resolve, reject });
    });
  };

  ws.on("message", (raw) => {
    const message = JSON.parse(raw.toString());
    const deferred = pending.get(message.id);
    if (!deferred) return;
    pending.delete(message.id);
    if (message.error) deferred.reject(new Error(message.error.message));
    else deferred.resolve(message);
  });

  try {
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    const response = await request(method,params);
    return response.result;
  } finally {
    ws.close();
  }
}

async function evaluateInTab(webSocketDebuggerUrl,expression,awaitPromise=false){const response=await commandInTab(webSocketDebuggerUrl,"Runtime.evaluate",{expression,returnByValue:true,awaitPromise});return response?.result?.value;}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
