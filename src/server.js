import { createHash, randomUUID } from "node:crypto";
import {checkDocumentProfile,PORTABLE_INDIC_PROFILE,PORTABLE_INDIC_TAMIL_PROFILE} from "../public/noto-indic-profile.js";
import { readFileSync, appendFileSync, mkdirSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { generateText, stepCountIs, streamText, tool } from "ai";
import express from "express";
import { applyDotsDrawingBatch, drawingBatchSchema, validateCombinedDrawing, drawingOverlapPairs, requiredTextMetrics,prospectiveTextRequests } from "./dots-drawing.js";
import { parseNativeDocument } from "./drawing-document.js";
import {labelReleaseRequests,occupiedDrawingIds} from "./label-identity.js";
import {fixedTextLayoutRequests,validFixedTextLayout} from "./fixed-text-layout.js";
import { textElementMetricsBound } from "./drawing-geometry.js";
import { admitSelectedPng,createImageRegistry,selectedImageSchema } from "./drawing-images.js";
import { startLocalMailbox } from "./local-control.js";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";

import {
  createWhiteboardAgentModel,
  defaultWhiteboardAgentProvider,
  resolveAgentProviderFromSettings,
} from "./agent-provider.js";
import { createMoonshineTranscription as createDefaultMoonshineTranscription } from "./moonshine-transcription.js";
import { createOpenAITranscription as createDefaultOpenAITranscription } from "./openai-transcription.js";
import { audioSecondsFromBase64Pcm16 } from "./session-cost.js";
import { validateAgentInstructions } from "./settings-store.js";
import { broadcast, createWhiteboardSession, isTrivialTranscript } from "./whiteboard-session.js";
import { detectMalformedLayoutWarnings, normalizeWhiteboardElements } from "./whiteboard-elements.js";
import { extractWhiteboardKeywords } from "./whiteboard-keywords.js";
import { applyWhiteboardEditOperations, formatLineNumberedWhiteboard } from "./whiteboard-tools.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "..", "public");
export const DEFAULT_AGENT_TIMEOUT_MS = 90_000;

export async function startServer(options) {
  const textInput = options.textInput === true;
  const dotsDrawing = options.dotsDrawing === true;
  const textProfile=options.portableIndic==="v2"?PORTABLE_INDIC_TAMIL_PROFILE:options.portableIndic===true?PORTABLE_INDIC_PROFILE:null;
  const manualInput = textInput || dotsDrawing;
  const localControlEnabled = options.dotsLocalControl === true;
  if (localControlEnabled && !dotsDrawing) throw new Error("Local command control requires Dots drawing mode.");
  if (textInput && dotsDrawing) throw new Error("Text input and Dots drawing modes are mutually exclusive.");
  if (manualInput && options.host !== "127.0.0.1") {
    throw new Error("Manual input requires the IPv4 loopback listener.");
  }
  const app = express();
  const httpServer = createHttpServer(app);
  const localHost = () => {
    const address = httpServer.address();
    return typeof address === "object" && address ? `127.0.0.1:${address.port}` : "";
  };
  const localOrigin = () => `http://${localHost()}`;
  // The text adapter is for the app's own local browser, not a remotely
  // callable agent endpoint. Reject off-origin writes and unexpected Hosts.
  if (manualInput) {
    app.use((req, res, next) => {
      if (req.get("host") !== localHost() ||
          (!["GET", "HEAD"].includes(req.method) && req.get("origin") !== localOrigin())) {
        return res.status(403).json({ error: "Use the AutoPreso loopback browser page." });
      }
      next();
    });
  }
  app.use(express.json({ limit: "1mb" }));
  if(textProfile){
    if(!dotsDrawing)throw new Error("Portable Indic profile requires an explicit new Dots drawing session.");
    const index=readFileSync(path.join(PUBLIC_DIR,"index.html"),"utf8").replace("<head>",'<head><meta name="autopreso-text-profile" content="'+textProfile+'">');
    app.get(["/","/index.html"],(_req,res)=>res.set("Cache-Control","no-store").type("html").send(index));
  }
  app.use(express.static(PUBLIC_DIR));

  const wss = new WebSocketServer({
    server: httpServer, path: "/ws",
    ...(manualInput ? { verifyClient: (info) =>
      info.origin === localOrigin() && info.req.headers.host === localHost() } : {}),
  });
  const state = createWhiteboardSession({
    options,
    wss,
    runAgent: ({ transcript, state, wss, options }) =>
      dotsDrawing ? Promise.reject(new Error("The Dots drawing mode has no model agent.")) : runWhiteboardAgent({
        transcript,
        state,
        wss,
        options,
        generateTextFn: options.generateTextFn ?? generateText,
        streamTextFn: options.streamTextFn ?? streamText,
      }),
  });

  const transcription = manualInput ? createTextOnlyInput(dotsDrawing) : await createTranscriptionManager({
    options,
    wss,
    queueTranscript: (transcript) => state.queueTranscript(transcript),
    state,
  });

  const generation = manualInput ? randomUUID() : null;
  const manualClients = new Map();
  function manualSessionCurrent(body) {
    return body?.generation === generation &&
      body?.sessionId === state.session.id &&
      manualClients.get(body?.connectionId)?.readyState === WebSocket.OPEN;
  }
  const rejectManual = (res) => res.status(409).json({ error: "Reload or reconnect the live local browser before continuing." });
  const modeMessage = () => ({
    type: "mode", mode: state.mode,
    ...(manualInput ? { sessionId: state.session.id, generation } : {}),
  });
  const configMessage = () => ({
    type: "config", transcriptionEngine: transcription.getLabel(),
    ...(manualInput ? { inputMode: dotsDrawing ? "drawing" : "text" } : {}),
    ...(localControlEnabled ? { localControlEnabled: true } : {}),
  });

  // At most one explicit speaker turn is outstanding. A retry with the same
  // request ID is idempotent within its presentation; a stale session is not.
  let textTurnPending = false;
  let textStartPending = false;
  let textSession = state.session.id;
  const acceptedText = new Map();
  if (textInput) {
    app.post("/api/preso/text", (req, res) => {
      const { sessionId, requestId, text } = req.body ?? {};
      if (!manualSessionCurrent(req.body)) return rejectManual(res);
      if (state.mode !== "live" || sessionId !== state.session.id) {
        return res.status(409).json({ error: "Start or refresh the live presentation first." });
      }
      if (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(requestId) ||
          typeof text !== "string" || text.length > 8192 || isTrivialTranscript(text)) {
        return res.status(400).json({ error: "Supply a substantive transcript of at most 8192 characters and a request ID." });
      }
      if (textSession !== sessionId) {
        textSession = sessionId;
        acceptedText.clear();
      }
      const trimmed = text.trim();
      const digest = createHash("sha256").update(trimmed).digest("hex");
      if (acceptedText.has(requestId)) {
        return acceptedText.get(requestId) === digest
          ? res.json({ ok: true, duplicate: true })
          : res.status(409).json({ error: "This request ID already belongs to another transcript." });
      }
      if (textTurnPending || state.agentBusy || state.warmupBusy) {
        return res.status(409).json({ error: "Wait for the current agent turn or warmup to finish." });
      }
      if (acceptedText.size >= 1024) {
        return res.status(409).json({ error: "Start a new presentation before submitting more turns." });
      }
      acceptedText.set(requestId, digest);
      textTurnPending = true;
      broadcast(wss, { type: "transcript:committed", text: trimmed });
      Promise.resolve(state.queueTranscript(trimmed)).finally(() => {
        textTurnPending = false;
      }).catch((error) => {
        broadcast(wss, { type: "error", message: `Whiteboard agent failed: ${error.message}` });
      });
      res.status(202).json({ ok: true });
    });
  }

  let drawingRevision = 0;
  const acceptedDrawing = new Map();
  const acceptedImages = new Map();
  const acceptedDocuments=new Map();
  let stagedDocument=null;
  // Import fidelity expectations belong only to the current document revision,
  // survive its reconnect, and are never canonical geometry/layout input.
  let documentTextExpectations=null,documentCurveLabelExpectations=null;
  const imageRegistry=createImageRegistry();
  const acceptedView=new Map(),pendingViews=new Map();
  const finishAllViews=()=>{for(const view of pendingViews.values())view.finish(false);};
  const historyLimit=32, undoDrawing=[], redoDrawing=[];
  const historyStatus=()=>({undo:undoDrawing.length,redo:redoDrawing.length});
  function remember(stack,elements){
    stack.push(structuredClone(elements));
    if(stack.length>historyLimit)stack.shift();
  }
  const drawingSnapshot = () => ({
    generation, sessionId: state.session.id, revision: drawingRevision, elements: state.elements,history:historyStatus(),assets:imageRegistry.current(state.elements),
  });
  const sceneUpdate = (metrics=documentTextExpectations) => ({
    type: "whiteboard:update", elements: state.elements,
    ...(dotsDrawing ? { generation, sessionId: state.session.id, revision: drawingRevision,history:historyStatus(),assets:imageRegistry.current(state.elements,true),...(metrics?{measuredText:[...metrics].map(([id,m])=>({id,...m}))}:{}),...(documentCurveLabelExpectations?{sourceCurveLabels:[...documentCurveLabelExpectations].map(([id,m])=>({id,...m}))}:{}) } : {}),
  });
  let mailbox = null;
  let enrollment = null;
  let pendingMeasure=null;
  const revokeLocalControl = () => { const old=enrollment; enrollment=null; old?.awaiting?.finish(false); if(old)pendingViews.get(old.proof.connectionId)?.finish(false); if(old&&pendingMeasure?.localEnrollmentId===old.id)pendingMeasure.finish(null); };
  const resetDrawingRevision = () => {
    pendingMeasure?.finish(null);finishAllViews();acceptedView.clear();
    revokeLocalControl();
    drawingRevision = 0;
    acceptedDrawing.clear();acceptedImages.clear();acceptedDocuments.clear();stagedDocument=null;documentTextExpectations=null;documentCurveLabelExpectations=null;
    undoDrawing.length=0;redoDrawing.length=0;imageRegistry.clear();
  };
  if (dotsDrawing) {
    app.get("/api/preso/drawing", (_req, res) => {
      if (state.mode !== "live") return res.status(409).json({ error: "Start the live drawing presentation first." });
      res.json(drawingSnapshot());
    });
    const documentProof={generation:z.uuid(),connectionId:z.uuid(),sessionId:z.number().int().nonnegative(),revision:z.number().int().nonnegative()};
    const documentRequest=z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
    app.post("/api/preso/document-preview",async(req,res)=>{
      const parsed=z.strictObject({...documentProof,document:z.unknown()}).safeParse(req.body);
      if(!parsed.success)return res.status(400).json({error:"Invalid document preview."});
      const body=parsed.data;
      if(!manualSessionCurrent(body)||state.mode!=="live"||body.revision!==drawingRevision)return rejectManual(res);
      if(pendingMeasure)return res.status(409).json({error:"Wait for the current native text measurement."});
      // A new preview supersedes the previous token before asynchronous work.
      stagedDocument=null;
      let targets;
      try{checkDocumentProfile(body.document,textProfile);targets=parseNativeDocument(body.document,[],{collectTextTargets:true}).candidateText;}
      catch(error){stagedDocument=null;return res.status(400).json({error:error.message});}
      let measuredBySource=null;
      if(targets.length){
        // Read-only, independently correlated candidate descriptor measurement.
        // Unlike current-scene editing, these elements are not yet admitted.
        const context={generation,sessionId:state.session.id,revision:body.revision,requestId:randomUUID(),measureId:randomUUID(),expiresAt:Date.now()+1800};
        const descriptors=targets.map(t=>t.descriptor);
        const metrics=await new Promise(resolve=>{
          const record={...context,purpose:"document-preview",connectionId:body.connectionId,descriptors,prospective:[],localEnrollmentId:null,finish:value=>{
            clearTimeout(timer);if(pendingMeasure===record)pendingMeasure=null;resolve(value);
          }};
          const timer=setTimeout(()=>record.finish(null),1800);pendingMeasure=record;
          try{manualClients.get(body.connectionId).send(JSON.stringify({type:"drawing-document:measure-text",...context,descriptors}));}
          catch{record.finish(null);}
        });
        if(!metrics||Date.now()>context.expiresAt||!manualSessionCurrent(body)||state.mode!=="live"||drawingRevision!==body.revision)
          return res.status(409).json({error:"Native candidate text measurement was not confirmed; no drawing change was made."});
        measuredBySource=new Map(targets.map(t=>[t.source,metrics.get(t.descriptor.id)]));
      }
      // Preview stores one bounded validated candidate, never the raw document.
      const reserved=[...occupiedDrawingIds(state.elements)];
      const options={};
      for(const mode of ["replace","merge"]){
        try{
          const imported=parseNativeDocument(body.document,mode==="merge"?reserved:[],{measuredBySource});
          const candidate=validateCombinedDrawing(mode==="merge"?[...state.elements,...imported.elements]:imported.elements);
          imageRegistry.checkMany(candidate,imported.assets);
          options[mode]={candidate,imported,summary:{ready:true,remapped:imported.remapped,idMap:imported.idMap,sourceTextMeasurements:[...imported.textMetrics].map(([id,m])=>({id,...m})),sourceCurveLabels:[...imported.curveLabelMetrics].map(([id,m])=>({id,...m})),elementCount:imported.elements.length,imageCount:imported.assets.length,overlapPairs:drawingOverlapPairs(imported.elements),
            elements:imported.elements.map(e=>({id:e.id,type:e.type,x:e.x,y:e.y,width:e.width,height:e.height,angle:e.angle??0,groupIds:e.groupIds,frameId:e.frameId,label:e.label?.text,labelStyle:e.label?{verticalAlign:e.label.verticalAlign,wrap:e.label.wrap}:undefined,text:e.text,...(e.fixedWidth!==undefined?{fixedWidth:e.fixedWidth,wrappedText:e.wrappedText}:{}),locked:e.locked,...(e.type==="image"?{fileId:e.fileId,crop:e.crop??null,scale:e.scale,opacity:e.opacity??100,roundness:e.roundness??null}:{}),...(e.type==="arrow"&&e.start&&e.end?{from:e.start.id,to:e.end.id,route:e.elbowed?"elbow":"straight",...(e.manualLane?{fixedLane:e.manualLane}:e.manualRoute?{fixedRoute:e.manualRoute}:{})}:{})}))}};
        }catch(error){options[mode]={summary:{ready:false,error:error.message}};}
      }
      if(!options.replace.summary.ready&&!options.merge.summary.ready){stagedDocument=null;return res.status(400).json({error:options.replace.summary.error});}
      const token=randomUUID();
      stagedDocument={token,connectionId:body.connectionId,generation,sessionId:body.sessionId,revision:body.revision,options};
      return res.json({token,revision:drawingRevision,replace:options.replace.summary,merge:options.merge.summary,
        note:"Replace discards the current scene including locked elements, with undo. Merge preserves existing elements and remaps conflicts. Listed shape overlap/gap exceptions inside the selected document are explicitly confirmed; cross-scene overlap remains disallowed. Admitted automatic straight/orthogonal routes are recomputed and may change. Compatible typed fixed interior elbow routes preserve displayed ordered absolute lane coordinates and remapped endpoints; other fixed segments or unsupported path structures are rejected. Standalone text source dimensions require an actual native renderer match; app view settings are not imported."});
    });
    app.post("/api/preso/document-discard",(req,res)=>{
      const parsed=z.strictObject({...documentProof,token:z.uuid()}).safeParse(req.body);
      if(!parsed.success)return res.status(400).json({error:"Invalid document preview reference."});
      if(!manualSessionCurrent(parsed.data)||state.mode!=="live")return rejectManual(res);
      if(stagedDocument?.token===parsed.data.token&&stagedDocument.connectionId===parsed.data.connectionId)stagedDocument=null;
      return res.json({discarded:true});
    });
    app.post("/api/preso/document-status",(req,res)=>{
      const parsed=z.strictObject({...documentProof,requestId:documentRequest}).safeParse(req.body);
      if(!parsed.success)return res.status(400).json({error:"Invalid document outcome reference."});
      const body=parsed.data;
      if(!manualSessionCurrent(body)||state.mode!=="live")return rejectManual(res);
      const status=acceptedDocuments.get(body.requestId)?.revision===body.revision?"accepted":drawingRevision>body.revision?"not-accepted":"unconfirmed";
      return res.json({status,requestId:body.requestId,submittedRevision:body.revision,generation,sessionId:state.session.id,revision:drawingRevision});
    });
    app.post("/api/preso/document-confirm",(req,res)=>{
      const parsed=z.strictObject({...documentProof,requestId:documentRequest,token:z.uuid(),disposition:z.enum(["replace","merge"])}).safeParse(req.body);
      if(!parsed.success)return res.status(400).json({outcome:"rejected",error:"Invalid document confirmation."});
      const body=parsed.data;
      if(!manualSessionCurrent(body)||state.mode!=="live")return res.status(409).json({outcome:"rejected",error:"Presentation changed."});
      const prior=acceptedDocuments.get(body.requestId);
      if(prior)return prior.revision===body.revision&&prior.token===body.token&&prior.disposition===body.disposition?
        res.json({ok:true,duplicate:true,...drawingSnapshot()}):res.status(409).json({outcome:"unconfirmed",error:"Document request ID already used."});
      if(acceptedDrawing.has(body.requestId)||acceptedView.has(body.requestId)||acceptedDrawing.size+acceptedDocuments.size>=256)return res.status(409).json({outcome:"rejected",error:"Document request limit or ID conflict."});
      const staged=stagedDocument;
      if(!staged||staged.token!==body.token||staged.connectionId!==body.connectionId||staged.generation!==generation||staged.sessionId!==body.sessionId||staged.revision!==body.revision||body.revision!==drawingRevision)
        return res.status(409).json({outcome:"rejected",error:"The document preview is no longer current. Preview again."});
      const choice=staged.options[body.disposition];
      if(!choice.summary.ready)return res.status(400).json({outcome:"rejected",error:choice.summary.error});
      try{
        const candidate=validateCombinedDrawing(choice.candidate);
        imageRegistry.checkMany(candidate,choice.imported.assets);
        remember(undoDrawing,state.elements);redoDrawing.length=0;pendingMeasure?.finish(null);finishAllViews();
        imageRegistry.addMany(choice.imported.assets);state.elements=candidate;imageRegistry.prune([candidate,...undoDrawing,...redoDrawing]);
        drawingRevision+=1;acceptedDocuments.set(body.requestId,{revision:body.revision,token:body.token,disposition:body.disposition});stagedDocument=null;
        documentTextExpectations=choice.imported.textMetrics.size?choice.imported.textMetrics:null;
        documentCurveLabelExpectations=choice.imported.curveLabelMetrics?.size?choice.imported.curveLabelMetrics:null;
        broadcast(wss,sceneUpdate());return res.json({ok:true,...drawingSnapshot()});
      }catch(error){return res.status(400).json({outcome:acceptedDocuments.has(body.requestId)?"unconfirmed":"rejected",error:error.message});}
    });
    // Read only: an absent request at an unchanged revision is not proof of
    // rejection. Once the revision advances, a previously absent request
    // cannot apply at its original revision.
    app.post("/api/preso/image-status",(req,res)=>{
      const parsed=z.strictObject({generation:z.uuid(),connectionId:z.uuid(),sessionId:z.number().int().nonnegative(),revision:z.number().int().nonnegative(),requestId:z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)}).safeParse(req.body);
      if(!parsed.success)return res.status(400).json({error:"Invalid image outcome reference."});
      if(!manualSessionCurrent(parsed.data)||state.mode!=="live")return rejectManual(res);
      const {revision,requestId}=parsed.data;
      const status=acceptedImages.get(requestId)===revision?"accepted":drawingRevision>revision?"not-accepted":"unconfirmed";
      return res.json({status,requestId,submittedRevision:revision,generation,sessionId:state.session.id,revision:drawingRevision});
    });
    app.post("/api/preso/image",(req,res)=>{
      const parsed=selectedImageSchema.safeParse(req.body);
      if(!parsed.success)return res.status(400).json({outcome:"rejected",error:"Invalid local image selection."});
      if(!manualSessionCurrent(parsed.data)||state.mode!=="live")return res.status(409).json({outcome:"rejected",error:"Reload or reconnect the live local browser before continuing."});
      const {data,id,x,y,width,height,...proof}=parsed.data;
      try{
        const asset=admitSelectedPng(data);
        const result=applyDrawingRequest({...proof,operations:[{type:"add_image",id,assetId:asset.id,x,y,width,height}]},asset);
        return res.status(result.status).json({...result.body,outcome:result.status===200?"accepted":acceptedImages.has(proof.requestId)?"unconfirmed":"rejected"});
      }catch(error){return res.status(400).json({outcome:acceptedImages.has(proof.requestId)?"unconfirmed":"rejected",error:error.message});}
    });
    app.post("/api/preso/drawing", async (req, res) => {
      const result = await processDrawingRequest(req.body);
      res.status(result.status).json(result.body);
    });
  }
  async function processDrawingRequest(input,localEnrollment=null){
    if(["set_view","fit_view"].includes(input?.operations?.[0]?.type))return applyViewRequest(input,localEnrollment);
    const parsed=drawingBatchSchema.safeParse(input);
    if(!parsed.success)return applyDrawingRequest(input);
    const batch=parsed.data;
    // Existing synchronous admission owns ordinary and already decided requests.
    if(!manualSessionCurrent(batch)||state.mode!=="live"||batch.revision!==drawingRevision||acceptedDrawing.has(batch.requestId)||acceptedView.has(batch.requestId)||acceptedDocuments.has(batch.requestId)||acceptedDrawing.size+acceptedDocuments.size>=256)
      return applyDrawingRequest(input);
    let ids,layouts,releases;
    try{ids=requiredTextMetrics(state.elements,batch.operations);layouts=fixedTextLayoutRequests(state.elements,batch.operations);releases=labelReleaseRequests(state.elements,batch.operations);}catch(error){return {status:400,body:{error:error.message}};}
    if(!ids.length&&!layouts.length&&!releases.length)return applyDrawingRequest(input);
    if(pendingMeasure)return {status:409,body:{error:"Wait for the current native text measurement."}};
    if(localEnrollment&&localEnrollment!==enrollment)return {status:409,body:{error:"Local measurement enrollment changed."}};
    const descriptors=state.elements.filter(e=>ids.includes(e.id));
    let prospective;
    try{prospective=prospectiveTextRequests(state.elements,batch.operations);}
    catch(error){return {status:400,body:{error:error.message}};}
    const context={generation,sessionId:state.session.id,revision:batch.revision,requestId:batch.requestId,measureId:randomUUID(),expiresAt:Date.now()+1800};
    const observation=await new Promise(resolve=>{
      const record={...context,connectionId:batch.connectionId,localEnrollmentId:localEnrollment?.id??null,descriptors,prospective,layouts,releases,finish:value=>{
        clearTimeout(timer);if(pendingMeasure===record)pendingMeasure=null;resolve(value);
      }};
      const timer=setTimeout(()=>record.finish(null),1800);pendingMeasure=record;
      try{manualClients.get(batch.connectionId).send(JSON.stringify({type:"drawing-text:measure",...context,ids,...(prospective.length?{prospective}:{}),...(layouts.length?{layouts}:{}),...(releases.length?{releases}:{}),...(localEnrollment?{enrollmentId:localEnrollment.id}:{})}));}
      catch{record.finish(null);}
    });
    if(!observation||Date.now()>context.expiresAt||!manualSessionCurrent(batch)||state.mode!=="live"||drawingRevision!==batch.revision||localEnrollment&&localEnrollment!==enrollment)
      return {status:409,body:{error:"Current native text measurement was not confirmed; no drawing change was made."}};
    return applyDrawingRequest(input,null,observation.metrics,observation.layouts);
  }
  async function applyViewRequest(input,localEnrollment){
    const parsed=drawingBatchSchema.safeParse(input);
    if(!parsed.success)return {status:400,body:{error:"Invalid bounded drawing view request."}};
    const batch=parsed.data;
    if(!manualSessionCurrent(batch)||state.mode!=="live")return {status:409,body:{error:"The drawing session changed; refresh the scene."}};
    if(localEnrollment&&(localEnrollment!==enrollment||localEnrollment.proof.connectionId!==batch.connectionId))return {status:409,body:{error:"Local view enrollment changed."}};
    const operation=batch.operations[0],digest=createHash("sha256").update(JSON.stringify({revision:batch.revision,operations:batch.operations})).digest("hex");
    if(operation.type!=="set_view"&&operation.type!=="fit_view")return {status:400,body:{error:"Invalid bounded view operation."}};
    if(acceptedDrawing.has(batch.requestId)||acceptedDocuments.has(batch.requestId))return {status:409,body:{error:"Drawing request ID already used for another batch."}};
    const previous=acceptedView.get(batch.requestId);
    if(previous){
      if(previous.digest!==digest||previous.connectionId!==batch.connectionId||previous.localEnrollmentId!==(localEnrollment?.id??null))return {status:409,body:{error:"View request ID already used."}};
      const result=await previous.result;
      return {status:200,body:{...result,duplicate:true}};
    }
    if(batch.revision!==drawingRevision)return {status:409,body:{error:"The drawing revision changed; review the current scene."}};
    if(operation.ids?.some(id=>!state.elements.some(e=>e.id===id))||operation.type==="fit_view"&&!state.elements.length)
      return {status:400,body:{error:"View targets must be current drawing elements."}};
    if(acceptedView.size>=256)return {status:409,body:{error:"Start a new presentation before submitting more view requests."}};
    if(pendingViews.has(batch.connectionId))return {status:409,body:{error:"Wait for the current browser view request."}};
    const target=manualClients.get(batch.connectionId);
    const context={generation,sessionId:state.session.id,revision:batch.revision,requestId:batch.requestId,expiresAt:Date.now()+1200};
    let resolve;
    const result=new Promise(r=>{resolve=r;});
    const record={...context,digest,connectionId:batch.connectionId,localEnrollmentId:localEnrollment?.id??null,result,finish:rendered=>{
      clearTimeout(timer);
      if(pendingViews.get(batch.connectionId)===record)pendingViews.delete(batch.connectionId);
      resolve({ok:true,viewOnly:true,revision:batch.revision,rendered,...(!rendered?{warning:"Native browser view was not confirmed; inspect the target browser before retrying."}:{})});
    }};
    const timer=setTimeout(()=>record.finish(false),1200);
    acceptedView.set(batch.requestId,record);pendingViews.set(batch.connectionId,record);
    try{target.send(JSON.stringify({type:"drawing-view:apply",...context,operation,...(localEnrollment?{enrollmentId:localEnrollment.id}:{})}));}
    catch{record.finish(false);}
    return {status:200,body:await result};
  }

  function applyDrawingRequest(input,selectedImage=null,metrics,layouts) {
    const parsed = drawingBatchSchema.safeParse(input);
    if (!parsed.success) return { status:400, body:{ error:"Invalid bounded drawing batch." } };
    const batch = parsed.data;
    if (!manualSessionCurrent(batch) || state.mode !== "live") {
      return {status:409, body:{error:"The drawing session changed; refresh the scene."}};
    }
    const digest = createHash("sha256").update(JSON.stringify({ revision: batch.revision, operations: batch.operations })).digest("hex");
    if(acceptedView.has(batch.requestId)||acceptedDocuments.has(batch.requestId))return {status:409,body:{error:"Drawing request ID already used for another request."}};
    if (acceptedDrawing.has(batch.requestId)) {
      return acceptedDrawing.get(batch.requestId) === digest
        ? {status:200,body:{ok:true,duplicate:true,...drawingSnapshot()}}
        : {status:409,body:{error:"Drawing request ID already used for another batch."}};
    }
    if (batch.revision !== drawingRevision) {
      return {status:409,body:{error:"The drawing revision changed; review the current scene before resubmitting.",...drawingSnapshot()}};
    }
    if (acceptedDrawing.size+acceptedDocuments.size >= 256) return {status:409,body:{error:"Start a new drawing presentation."}};
    try {
      let candidate;
      const action=batch.operations[0].type;
      if(action==="undo"||action==="redo"){
        const source=action==="undo"?undoDrawing:redoDrawing, target=action==="undo"?redoDrawing:undoDrawing;
        if(!source.length)throw new Error("No drawing "+action+" history remains.");
        // History contains complete previously accepted semantic snapshots;
        // restoring one is itself a new revision, never a revision rewind.
        // A lock state can be restored only through this whole-batch action.
        candidate=structuredClone(source.at(-1));
        imageRegistry.check(candidate);
        remember(target,state.elements);
        source.pop();
      }else{
        candidate=applyDotsDrawingBatch(state.elements,batch.operations,metrics,layouts,id=>imageRegistry.dimensions(id,selectedImage));
        imageRegistry.check(candidate,selectedImage);
        remember(undoDrawing,state.elements);
        redoDrawing.length=0;
      }
      pendingMeasure?.finish(null);finishAllViews();
      imageRegistry.add(selectedImage);
      state.elements = candidate;
      imageRegistry.prune([candidate,...undoDrawing,...redoDrawing]);
      drawingRevision += 1;stagedDocument=null;documentTextExpectations=null;documentCurveLabelExpectations=null;
      acceptedDrawing.set(batch.requestId, digest);
      if(selectedImage)acceptedImages.set(batch.requestId,batch.revision);
      // A changed font needs the *prospective* dimensions in the post-edit
      // native receipt. Never reuse its pre-edit width/height or store either.
      const receiptMetrics=(metrics||layouts)&&new Map([...(metrics??new Map())].flatMap(([id,m])=>m.prospective?.cloneId?
        [[id,{width:m.width,height:m.height}],[m.prospective.cloneId,{width:m.prospective.width,height:m.prospective.height}]]:
        [[id,m.prospective??{width:m.width,height:m.height}]]));
      if(layouts)for(const [id,m] of layouts)receiptMetrics.set(id,{width:m.width,height:m.height});
      broadcast(wss, sceneUpdate(receiptMetrics?.size?receiptMetrics:undefined));
      return {status:200,body:{ok:true,...drawingSnapshot()}};
    } catch (error) {
      return {status:400,body:{error:error.message}};
    }
  }

  if (localControlEnabled) {
    app.post("/api/preso/local-control", (req, res) => {
      const body = req.body;
      if (!manualSessionCurrent(body) || state.mode !== "live" || !mailbox) return rejectManual(res);
      if (body.enabled === false) {
        if (enrollment?.proof.connectionId !== body.connectionId) return rejectManual(res);
        revokeLocalControl();
        return res.json({ok:true,enabled:false});
      }
      if (body.enabled !== true) return res.status(400).json({error:"Explicit local control choice required."});
      if (body.revision !== drawingRevision) return rejectManual(res);
      // An enabled browser must release control; a different tab cannot replace it.
      if (enrollment && manualSessionCurrent(enrollment.proof) && enrollment.proof.connectionId !== body.connectionId) return rejectManual(res);
      if (!enrollment || !manualSessionCurrent(enrollment.proof)) enrollment = { id:randomUUID(), proof:{generation,sessionId:state.session.id,connectionId:body.connectionId},lastRendered:null,awaiting:undefined };
      res.json({ok:true,enabled:true,enrollmentId:enrollment.id,directory:mailbox.directory,revision:drawingRevision});
    });
  }

  async function localDrawingCommand(input) {
    if (!enrollment || !manualSessionCurrent(enrollment.proof) || state.mode !== "live" || input?.enrollmentId !== enrollment.id) {
      return {ok:false,error:"Local control is not enrolled for this current live browser presentation."};
    }
    // Local commands have no browser proof. The server supplies its own
    // current authorized browser identity; reject caller-supplied extra fields.
    const known = ["enrollmentId", "revision", "requestId", "operations"];
    if (Object.keys(input).some(key => !known.includes(key))) return {ok:false,error:"Unexpected local command field."};
    const {revision,requestId,operations} = input;
    const activeEnrollment=enrollment;
    const result = await processDrawingRequest({...enrollment.proof,revision,requestId,operations},activeEnrollment);
    // Do not expose browser generation, session, proof, or raw scene to the CLI.
    const targetRevision = result.body.revision??drawingRevision;
    if (result.status !== 200) return {ok:false,revision:drawingRevision,error:result.body.error};
    if(result.body.viewOnly)return enrollment===activeEnrollment?result.body:{...result.body,rendered:false,warning:"Local view enrollment ended before confirmation."};
    const active=enrollment;
    if(active!==activeEnrollment||drawingRevision!==targetRevision)return {ok:true,revision:targetRevision,rendered:false,warning:"Local drawing enrollment or revision changed before confirmation."};
    // One mailbox task is processed at a time. Only its enrolled browser
    // can report the exact visible native revision; a disconnected or
    // superseding scene yields a bounded, explicit unconfirmed receipt.
    const rendered=active.lastRendered === targetRevision || await new Promise(resolve=>{
      const timer=setTimeout(()=>finish(false),1200);
      const finish=value=>{clearTimeout(timer);active.awaiting=undefined;resolve(value);};
      active.awaiting={revision:targetRevision,finish};
    });
    return {ok:true,revision:targetRevision,rendered,...("duplicate" in result.body && result.body.duplicate ? {duplicate:true} : {}),...(!rendered ? {warning:"Accepted, but native rendering was not confirmed; inspect the current scene."} : {})};
  }

  app.get("/api/config", async (_req, res) => {
    const sanitized = options.settingsStore ? await options.settingsStore.getSanitized() : null;
    res.json({
      transcriptionEngine: transcription.getLabel(),
      ...(manualInput ? { inputMode: dotsDrawing ? "drawing" : "text" } : {}),
    ...(localControlEnabled ? { localControlEnabled: true } : {}),
      settings: sanitized,
    });
  });

  app.get("/api/settings", async (_req, res) => {
    if (!options.settingsStore) return res.status(404).json({ error: "Settings store not available." });
    res.json(await options.settingsStore.getSanitized());
  });

  app.post("/api/session/reset", (req, res) => {
    if (manualInput && !manualSessionCurrent(req.body)) return rejectManual(res);
    if (textInput && (textStartPending || state.warmupBusy)) return res.status(409).json({ error: "Wait for the presentation start or warmup to finish." });
    state.reset();
    if (dotsDrawing) resetDrawingRevision();
    if (manualInput) broadcast(wss, modeMessage());
    transcription.setSessionContext({ keywords: [] });
    broadcast(wss, sceneUpdate());
    broadcastCost(wss, state);
    res.json({ ok: true });
  });

  app.post("/api/preso/start", async (req, res) => {
    if (manualInput && !manualSessionCurrent(req.body)) return rejectManual(res);
    if (dotsDrawing) {
      if (state.mode !== "staging") return res.status(409).json({ error: "Return to staging before starting another drawing." });
      if (!Array.isArray(req.body?.stagingElements) || req.body.stagingElements.length !== 0 || req.body.stagingScreenshot) {
        return res.status(400).json({ error: "Native drawing mode starts with an empty scene; submit validated drawing batches." });
      }
      state.startPreso({ primerMessage: { role: "user", content: "" } });
      state.agentHistory = [];
      resetDrawingRevision();
      broadcast(wss, modeMessage());
      broadcast(wss, sceneUpdate());
      broadcastCost(wss, state);
      return res.json({ ok: true });
    }
    if (textInput && (textStartPending || textTurnPending || state.agentBusy || state.warmupBusy)) {
      return res.status(409).json({ error: "Wait for the active agent turn or warmup before starting another presentation." });
    }
    const { stagingElements, stagingScreenshot } = req.body ?? {};
    if (!Array.isArray(stagingElements)) {
      return res.status(400).json({ error: "stagingElements (array) is required." });
    }
    // Snapshot the user's free-form Agent instructions at start so the cached
    // system-prompt prefix stays stable for the whole preso. Edits made to
    // the textarea after Start Preso land on disk but only take effect on the
    // next Start Preso.
    const admissionSession = state.session;
    if (textInput) textStartPending = true;
    let settings;
    try {
      settings = options.settingsStore ? await options.settingsStore.load() : null;
      validateAgentInstructions(settings?.agentInstructions);
      if (textInput && !options.agentProvider) {
        if (!settings) throw new Error("Configure the whiteboard agent first.");
        resolveAgentProviderFromSettings({ settings, env: options.env ?? {} });
      }
    } catch (error) {
      return res.status(400).json({ error: error.message });
    } finally {
      if (textInput) textStartPending = false;
    }
    // Recheck at the synchronous commit point after asynchronous settings load.
    if (textInput && (!manualSessionCurrent(req.body) || state.session !== admissionSession || textTurnPending || state.agentBusy || state.warmupBusy)) {
      return res.status(409).json({ error: "Another presentation start or active turn took precedence." });
    }
    const agentInstructions = typeof settings?.agentInstructions === "string" ? settings.agentInstructions : "";
    const primerMessage = buildStagingPrimerMessage({ stagingElements, stagingScreenshot });
    const keywords = extractWhiteboardKeywords(stagingElements);
    console.log(`[autopreso] preso/start: ${keywords.length} staging keyword(s) for transcription bias`);
    transcription.setSessionContext({ keywords });
    state.startPreso({ primerMessage, agentInstructions });
    state.startWarmupLoop({
      runOnce: ({ attempt }) =>
        runWhiteboardWarmupOnce({
          state,
          options,
          wss,
          attempt,
          generateTextFn: options.generateTextFn ?? generateText,
          streamTextFn: options.streamTextFn ?? streamText,
        }).catch((error) => {
          console.error(`Whiteboard warmup attempt ${attempt} failed:`, error);
          options.onAgentEvent?.({ type: "warmup:error", attempt, error: error.message, timestamp: new Date().toISOString() });
          return { usage: { input: 0, cached: 0, output: 0, reasoning: 0 } };
        }),
      delays: options.warmupDelays,
      maxAttempts: options.warmupMaxAttempts,
      // After the loop ends, append [warmup_user_msg, assistant("UNDERSTOOD")]
      // to agentHistory so every subsequent turn's request prefix starts with
      // exactly the bytes warmup wrote to cache.
      primingMessages: WARMUP_PRIMING_MESSAGES,
    });
    broadcast(wss, modeMessage());
    broadcast(wss, sceneUpdate());
    broadcastCost(wss, state);
    res.json({ ok: true });
  });

  app.post("/api/preso/warmup/cancel", (_req, res) => {
    state.cancelWarmup();
    res.json({ ok: true });
  });

  app.post("/api/preso/back-to-staging", (req, res) => {
    if (manualInput && !manualSessionCurrent(req.body)) return rejectManual(res);
    if (textInput && (textStartPending || state.warmupBusy)) return res.status(409).json({ error: "Wait for the presentation start or warmup to finish." });
    state.backToStaging();
    if (dotsDrawing) resetDrawingRevision();
    transcription.setSessionContext({ keywords: [] });
    broadcast(wss, modeMessage());
    res.json({ ok: true });
  });

  app.put("/api/settings", async (req, res) => {
    if (!options.settingsStore) return res.status(404).json({ error: "Settings store not available." });
    try {
      await options.settingsStore.save(req.body ?? {});
      await transcription.applyCurrent();
      const sanitized = await options.settingsStore.getSanitized();
      res.json({ settings: sanitized, transcriptionEngine: transcription.getLabel() });
      broadcast(wss, { type: "settings", settings: sanitized });
      broadcast(wss, configMessage());
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  httpServer.on("close", () => { pendingMeasure?.finish(null);transcription.close(); revokeLocalControl(); mailbox?.close(); });

  wss.on("connection", async (client) => {
    let activeAudioSessionId = null;
    const connectionId = manualInput ? randomUUID() : null;
    if (manualInput) {
      manualClients.set(connectionId, client);
      client.once("close", () => { manualClients.delete(connectionId); pendingViews.get(connectionId)?.finish(false); if(pendingMeasure?.connectionId===connectionId)pendingMeasure.finish(null);if (enrollment?.proof.connectionId === connectionId) revokeLocalControl(); });
    }
    client.send(JSON.stringify({...configMessage(), ...(manualInput ? {connectionId} : {})}));
    if (options.settingsStore) {
      const sanitized = await options.settingsStore.getSanitized();
      client.send(JSON.stringify({ type: "settings", settings: sanitized }));
    }
    client.send(JSON.stringify({ type: "agent:status", status: state.agentStatus }));
    client.send(JSON.stringify(modeMessage()));
    client.send(JSON.stringify({ type: "warmup", ...state.warmupState }));
    client.send(JSON.stringify({ type: "cost", ...state.cost.getSummary() }));
    if (state.mode === "live") {
      client.send(JSON.stringify(sceneUpdate()));
    }

    client.on("message", async (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (dotsDrawing) {
        if(message.type==="drawing-text:measured"||message.type==="drawing-document:text-measured"){
          const p=pendingMeasure;
          if((p?.purpose==="document-preview")!==(message.type==="drawing-document:text-measured"))return;
          if(!p||p.connectionId!==connectionId||p.measureId!==message.measureId||p.requestId!==message.requestId||
            p.revision!==message.revision||p.revision!==drawingRevision||message.generation!==generation||message.sessionId!==state.session.id||
            Date.now()>p.expiresAt||state.mode!=="live"||!manualSessionCurrent({connectionId,generation:message.generation,sessionId:message.sessionId})||p.localEnrollmentId&&p.localEnrollmentId!==enrollment?.id)return;
          const dims=z.strictObject({width:z.number().positive(),height:z.number().positive(),cloneId:z.string().optional()});
            const validated=z.array(z.strictObject({id:z.string(),width:z.number().positive(),height:z.number().positive(),prospective:dims.optional()})).length(p.descriptors.length).safeParse(message.metrics);
          if(!validated.success){p.finish(null);return;}
          const measurements=new Map(validated.data.map(({id,...m})=>[id,m]));
          const valid=measurements.size===p.descriptors.length&&p.descriptors.every(e=>{
              const m=measurements.get(e.id),b=textElementMetricsBound(e),target=p.prospective.find(t=>t.id===e.id);
              if(!m||m.width>b.width||m.height>b.height)return false;
              if(!target)return m.prospective===undefined;
              const bound=textElementMetricsBound({...e,...target});
              return !!m.prospective&&m.prospective.cloneId===target.cloneId&&m.prospective.width<=bound.width&&m.prospective.height<=bound.height&&
                (!target.cloneId||Math.abs(m.prospective.width-m.width)<=.01&&Math.abs(m.prospective.height-m.height)<=.01);
            });
          if(p.purpose==="document-preview"){p.finish(valid&&message.layouts===undefined&&message.releases===undefined?measurements:null);return;}
          const wrapped=z.array(z.strictObject({id:z.string(),width:z.number().positive(),height:z.number().positive(),wrappedText:z.string().max(192)})).length(p.layouts.length).safeParse(message.layouts??[]);
          const layouts=wrapped.success?new Map(wrapped.data.map(m=>[m.id,m])):null;
          const wrapValid=!!layouts&&layouts.size===p.layouts.length&&p.layouts.every(e=>validFixedTextLayout(e,layouts.get(e.id)));
          const released=z.array(z.strictObject({id:z.string(),containerId:z.string(),labelId:z.string(),x:z.number().min(-10000).max(10000),y:z.number().min(-10000).max(10000),width:z.number().positive(),height:z.number().positive()})).length((p.releases??[]).length).safeParse(message.releases??[]);
          const releaseMetrics=released.success?new Map(released.data.map(({id,...m})=>[id,m])):null;
          const releaseValid=!!releaseMetrics&&releaseMetrics.size===(p.releases??[]).length&&(p.releases??[]).every(r=>{
            const m=releaseMetrics.get(r.id),b=textElementMetricsBound(r.descriptor);
            return m&&m.containerId===r.containerId&&m.labelId===r.labelId&&m.width<=b.width&&m.height<=b.height;
          });
          if(releaseValid)for(const [id,m] of releaseMetrics)measurements.set(id,m);
          p.finish(valid&&wrapValid&&releaseValid?{metrics:measurements,layouts}:null);return;
        }
        if(message.type==="drawing-view:rendered"){
          const pending=pendingViews.get(connectionId);
          if(pending&&(!pending.localEnrollmentId||enrollment?.id===pending.localEnrollmentId)&&manualSessionCurrent({connectionId,generation:message.generation,sessionId:message.sessionId})&&state.mode==="live"&&
            Date.now()<=pending.expiresAt&&message.revision===drawingRevision&&message.revision===pending.revision&&message.requestId===pending.requestId&&typeof message.rendered==="boolean")
            pending.finish(message.rendered);
          return;
        }
        // A render-only acknowledgment cannot change the scene. Use the
        // server-owned connection ID, current generation and session.
        if (localControlEnabled && message.type === "local-control:rendered" && enrollment?.proof.connectionId === connectionId &&
            manualSessionCurrent(enrollment.proof) && state.mode === "live" && message.generation === generation &&
            message.sessionId === state.session.id && message.revision === drawingRevision) {
          enrollment.lastRendered=message.revision;
          if (enrollment.awaiting?.revision === message.revision) enrollment.awaiting.finish(true);
        }
        return;
      }
      if (textInput && ["audio:start", "audio", "stop"].includes(message.type)) return;

      if (message.type === "audio:start") {
        if (state.mode === "live" && typeof message.sessionId === "string") activeAudioSessionId = message.sessionId;
      }

      if (message.type === "audio") {
        const hasSessionId = typeof message.sessionId === "string";
        const matchesActiveSession = hasSessionId ? message.sessionId === activeAudioSessionId : activeAudioSessionId === null;
        if (state.mode === "live" && matchesActiveSession) transcription.sendAudio(message.audio);
      }

      if (message.type === "stop") {
        const hasSessionId = typeof message.sessionId === "string";
        const matchesActiveSession = hasSessionId ? message.sessionId === activeAudioSessionId : activeAudioSessionId === null;
        if (matchesActiveSession) {
          transcription.stop();
          activeAudioSessionId = null;
          state.endSession();
        }
      }

      if (message.type === "whiteboard:screenshot" && typeof message.image === "string") {
        if (state.mode === "live") state.updateLatestScreenshot(message.image);
      }

      if (message.type === "warmup:cancel") {
        state.cancelWarmup();
      }

      if (message.type === "whiteboard:user-elements" && Array.isArray(message.elements)) {
        // The user can draw on the live canvas before clicking Start listening
        // (and during it). Frontend pushes the current scene here so the next
        // transcript turn has fresh elements available to the agent.
        if (state.mode === "live") {
          state.elements = message.elements;
        }
      }

      if (message.type === "settings:update" && options.settingsStore) {
        try {
          await options.settingsStore.save(message.patch ?? {});
          await transcription.applyCurrent();
          const sanitized = await options.settingsStore.getSanitized();
          broadcast(wss, { type: "settings", settings: sanitized });
          broadcast(wss, configMessage());
        } catch (error) {
          client.send(JSON.stringify({ type: "error", message: `Failed to apply settings: ${error.message}` }));
        }
      }
    });
  });

  if (localControlEnabled) mailbox = startLocalMailbox(localDrawingCommand);
  await new Promise((resolve) => httpServer.listen(options.port, options.host, () => resolve(undefined)));
  const address = httpServer.address();
  const port = typeof address === "object" && address ? address.port : options.port;
  return {
    app,
    httpServer,
    wss,
    state,
    url: `http://${options.host}:${port}`,
  };
}

function createTextOnlyInput(dotsDrawing = false) {
  // Explicitly no factory, provider resolution, audio, or STT session. The
  // rest of the server uses the same lifecycle interface in both modes.
  return {
    getLabel: () => dotsDrawing ? "Native Dots drawing (STT off)" : "Manual transcript (STT off)",
    sendAudio: (_audio) => {},
    stop: () => {},
    close: () => {},
    setSessionContext: (_ctx) => {},
    applyCurrent: async () => {},
  };
}

async function createTranscriptionManager({ options, wss, queueTranscript, state }) {
  let current = null;
  let label = "";
  let sessionContext = null;
  let hasSessionContext = false;
  let activeProvider = null;
  let activeModel = null;
  let lastCostBroadcastAt = 0;

  const sendTranscript = (message) => broadcast(wss, message);

  function buildOptionsForFactory(settings) {
    if (!settings) return options;
    return {
      ...options,
      moonshineModel: settings.transcription.moonshine.model,
      openaiTranscriptionModel: settings.transcription.openai.model,
      env: { ...(options.env ?? process.env), OPENAI_API_KEY: settings.apiKeys?.openai || (options.env ?? process.env).OPENAI_API_KEY },
    };
  }

  function pickFactory(settings) {
    if (options.createTranscription) return options.createTranscription;
    const provider = settings ? settings.transcription.provider : options.transcriptionProvider;
    if (provider === "openai") return createDefaultOpenAITranscription;
    return createDefaultMoonshineTranscription;
  }

  function describeLabel(settings) {
    if (settings) {
      if (settings.transcription.provider === "openai") return `OpenAI ${settings.transcription.openai.model}`;
      return `Moonshine ${settings.transcription.moonshine.model}`;
    }
    if (options.transcriptionProvider === "openai") return `OpenAI ${options.openaiTranscriptionModel}`;
    return `Moonshine ${options.moonshineModel}`;
  }

  async function applyCurrent() {
    const settings = options.settingsStore ? await options.settingsStore.load() : null;
    const newLabel = describeLabel(settings);
    activeProvider = settings ? settings.transcription.provider : (options.transcriptionProvider ?? "moonshine");
    activeModel = activeProvider === "openai"
      ? (settings?.transcription.openai.model ?? options.openaiTranscriptionModel ?? null)
      : (settings?.transcription.moonshine.model ?? options.moonshineModel ?? null);

    if (current && newLabel === label) return;

    if (current) current.close();

    const factoryOptions = buildOptionsForFactory(settings);
    const factory = pickFactory(settings);
    label = newLabel;
    options.onStatus?.(`Preparing ${label} transcription model...`);
    current = factory({
      sendTranscript,
      queueTranscript,
      options: factoryOptions,
      env: factoryOptions.env,
    });
    if (hasSessionContext) current.setSessionContext?.(sessionContext);
    await current.ready();
    options.onStatus?.(`${label} transcription model ready.`);
  }

  await applyCurrent();

  return {
    sendAudio: (audio) => {
      current?.sendAudio(audio);
      if (state?.cost && activeProvider) {
        state.cost.recordTranscriptionAudio({
          provider: activeProvider,
          model: activeModel,
          seconds: audioSecondsFromBase64Pcm16(audio),
        });
        // Throttle cost broadcast to ~once per second; audio frames arrive
        // every ~170ms and we don't want to flood the WS with cost updates.
        const now = Date.now();
        if (now - lastCostBroadcastAt >= 1000) {
          lastCostBroadcastAt = now;
          broadcastCost(wss, state);
        }
      }
    },
    stop: () => current?.stop(),
    close: () => current?.close(),
    setSessionContext: (ctx) => {
      sessionContext = ctx;
      hasSessionContext = true;
      current?.setSessionContext?.(ctx);
    },
    getLabel: () => label,
    applyCurrent,
  };
}

export async function runWhiteboardAgent({ transcript, state, wss, options, generateTextFn = generateText, streamTextFn = streamText }) {
  // Capture the session at turn start. If the user clicks Stop / Back to
  // staging / Reset / Start preso while we're in flight, mySession.active
  // flips to false. Tool execute and the post-turn agentHistory update both
  // check this and become no-ops, so late LLM responses can't mutate the
  // canvas or contaminate the next session's history. Cost recording does
  // NOT consult this - we paid for the tokens regardless.
  // (Tests/scaffolds without a session token are treated as always-active.)
  const mySession = state.session ?? { active: true };
  // Only attach the live screenshot when the canvas has been edited since the
  // last attach. On DONE-only turns nothing changed, so the screenshot adds
  // ~7-10k tokens of noise without giving the agent new visual info.
  const screenshotForAgent = state.canvasDirtyForAgent ? state.latestScreenshot : undefined;
  state.canvasDirtyForAgent = false;
  const rawMessages = buildWhiteboardAgentMessages({
    elements: state.elements,
    agentHistory: state.agentHistory,
    latestScreenshot: screenshotForAgent,
    transcript,
  });
  const whiteboardElementSchema = z.record(z.string(), z.any());
  const editOperationSchema = z.discriminatedUnion("type", [
    z.object({
      type: z.literal("replace"),
      line: z.number().int().positive().describe("Current 1-based line number to replace."),
      element: whiteboardElementSchema.describe("Replacement drawing object for this line."),
    }),
    z.object({
      type: z.literal("insert_after"),
      line: z.number().int().min(0).describe("Current line number to insert after. Use 0 to insert at the start."),
      element: whiteboardElementSchema.describe("Drawing object to insert after this line."),
    }),
    z.object({
      type: z.literal("delete"),
      line: z.number().int().positive().describe("Current 1-based line number to delete."),
    }),
  ]);

  const baseSystem = whiteboardSystemPrompt();

  const agentProvider = options.agentProvider
    ?? (options.settingsStore
      ? resolveAgentProviderFromSettings({ settings: await options.settingsStore.load(), env: options.env ?? process.env })
      : defaultWhiteboardAgentProvider(options));
  // Fold the primer text into the system prompt for both openai and codex
  // providers. The primer image (if any) stays in messages[0] - system prompts
  // are text-only across these APIs. This keeps the staging context as a
  // first-class system instruction rather than a stale early user message.
  const primerText = extractPrimerText(state.agentHistory?.[0]);
  const effectiveSystem = buildEffectiveSystemPrompt(baseSystem, primerText, state.agentInstructions);
  const messages = primerText ? reshapeMessagesForCodex(rawMessages) : rawMessages;
  options.onAgentEvent?.({ type: "model:start", transcript, system: effectiveSystem, messages, timestamp: new Date().toISOString() });
  const codexInstructions = agentProvider.provider === "codex" ? effectiveSystem : null;
  dumpAgentRequest("turn", { system: effectiveSystem, messages, instructions: codexInstructions, primerText });
  const agentCallOptions = {
    model: createWhiteboardAgentModel(agentProvider),
    providerOptions: createWhiteboardAgentProviderOptions(agentProvider, effectiveSystem),
    stopWhen: stepCountIs(4),
    system: effectiveSystem,
    messages,
    tools: {
      whiteboard_overwrite: tool({
        description: "Replace the entire whiteboard with a complete drawing object array. Use only for clearing, resetting, or starting fresh.",
        inputSchema: z.object({
          elements: z.array(whiteboardElementSchema).describe("Complete replacement drawing object array."),
        }),
        execute: async ({ elements }) => {
          if (!mySession.active) return STALE_SESSION_TOOL_RESULT;
          options.onAgentEvent?.({ type: "tool:start", tool: "whiteboard_overwrite", input: { elements }, timestamp: new Date().toISOString() });
          const normalizedElements = normalizeWhiteboardElements(elements);
          state.elements = normalizedElements;
          state.canvasDirtyForAgent = true;
          broadcast(wss, { type: "whiteboard:update", elements: normalizedElements });
          const result = appendLayoutWarnings(formatLineNumberedWhiteboard(normalizedElements), normalizedElements);
          dumpToolCall("whiteboard_overwrite", { elementCount: elements.length, ids: elements.map((el) => el.id) }, normalizedElements.map((el) => el.id), result);
          options.onAgentEvent?.({ type: "tool:end", tool: "whiteboard_overwrite", result, elements: normalizedElements, timestamp: new Date().toISOString() });
          return result;
        },
      }),
      whiteboard_apply: tool({
        description: "Apply edits and/or move the viewport in a SINGLE call. Combine everything you want to do this turn into one whiteboard_apply call - do not split into back-to-back calls. Either operations, viewport, or both must be provided. operations applies edits in line-number order; viewport scrolls/zooms after edits land. For scroll_to_content, ALWAYS pass focus_ids.",
        inputSchema: z.object({
          operations: z.array(editOperationSchema).optional().describe("Edit operations applied in order. Omit (or pass empty) when you only want to move the viewport."),
          viewport: z.object({
            action: z.enum(["scroll_to_content", "set_zoom", "zoom_in", "zoom_out", "reset_zoom"]),
            zoom: z.number().min(0.1).max(3).optional().describe("Zoom value for set_zoom. 1 is 100%."),
            focus_ids: z.array(z.string()).optional().describe("For scroll_to_content: stable element IDs the audience should look at right now (typically the elements you just edited or the cluster the speaker is currently discussing). Pass 1-5 IDs - the active talking point, not the whole diagram."),
          }).optional().describe("Optional viewport command applied AFTER any edits. Omit when no viewport change is needed."),
        }),
        execute: async ({ operations, viewport }) => {
          if (!mySession.active) return STALE_SESSION_TOOL_RESULT;
          const hasOps = Array.isArray(operations) && operations.length > 0;
          const hasViewport = viewport && typeof viewport === "object";
          if (!hasOps && !hasViewport) {
            const msg = "whiteboard_apply: Provide at least one of operations or viewport. Empty calls are not allowed - if there's nothing to do, don't call this tool.";
            dumpToolCall("whiteboard_apply", { operations, viewport }, state.elements.map((el) => el.id), msg);
            return msg;
          }
          options.onAgentEvent?.({ type: "tool:start", tool: "whiteboard_apply", input: { operations, viewport }, timestamp: new Date().toISOString() });

          let canvasResult = "";
          if (hasOps) {
            const nextElements = normalizeWhiteboardElements(applyWhiteboardEditOperations(state.elements, operations));
            state.elements = nextElements;
            state.canvasDirtyForAgent = true;
            broadcast(wss, { type: "whiteboard:update", elements: nextElements });
            canvasResult = appendLayoutWarnings(formatLineNumberedWhiteboard(nextElements), nextElements);
          }

          let viewportResult = "";
          if (hasViewport) {
            const { action, zoom, focus_ids } = viewport;
            const broadcastPayload = {
              action,
              ...(zoom === undefined ? {} : { zoom }),
              ...(Array.isArray(focus_ids) && focus_ids.length > 0 ? { focus_ids } : {}),
            };
            broadcast(wss, { type: "whiteboard:viewport", ...broadcastPayload });
            if (action === "scroll_to_content") {
              if (!focus_ids || focus_ids.length === 0) {
                viewportResult = "Viewport scrolled to fit ALL content. Next time, pass focus_ids so the audience sees the active talking point, not the whole canvas.";
              } else {
                const sceneIds = new Set(state.elements.map((el) => el.id));
                const known = focus_ids.filter((id) => sceneIds.has(id));
                const unknown = focus_ids.filter((id) => !sceneIds.has(id));
                if (known.length === 0) {
                  viewportResult = `Viewport WARNING: none of focus_ids ${JSON.stringify(focus_ids)} match any element in the current scene (scene has ids: ${JSON.stringify([...sceneIds].slice(0, 12))}${sceneIds.size > 12 ? ", ..." : ""}). The frontend fell back to fitting the entire canvas. Use IDs from the line-numbered whiteboard content above.`;
                } else if (unknown.length > 0) {
                  viewportResult = `Viewport command sent. NOTE: ${unknown.length} of your focus_ids did not match any scene element and were ignored: ${JSON.stringify(unknown)}. The viewport scrolled to: ${JSON.stringify(known)}.`;
                } else {
                  viewportResult = `Viewport scrolled to ${known.length} element${known.length === 1 ? "" : "s"}: ${JSON.stringify(known)}.`;
                }
              }
            } else {
              viewportResult = "Viewport command sent.";
            }
          }

          const result = [canvasResult, viewportResult].filter(Boolean).join("\n\n");
          dumpToolCall("whiteboard_apply", { operations, viewport }, state.elements.map((el) => el.id), result);
          options.onAgentEvent?.({ type: "tool:end", tool: "whiteboard_apply", result, elements: state.elements, timestamp: new Date().toISOString() });
          return result;
        },
      }),
    },
  };

  const result = await withTimeout(
    runWhiteboardAgentGeneration(agentProvider, agentCallOptions, { generateTextFn, streamTextFn }),
    options.agentTimeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS,
    "Whiteboard agent timed out",
  );
  logAgentUsage("turn", result, {
    transcript: transcript?.slice(0, 80),
    fingerprints: {
      system: fingerprint(effectiveSystem),
      primer: fingerprint(state.agentHistory[0]),
      tools: fingerprint(toolDefinitionFingerprintInput(agentCallOptions.tools)),
    },
  });
  recordAgentCost(state, wss, agentProvider, result);
  options.onAgentEvent?.({ type: "model:end", transcript, result: summarizeAgentResult(result), timestamp: new Date().toISOString() });

  if (mySession.active) {
    state.agentHistory = appendWhiteboardAgentHistory(state.agentHistory, {
      transcript,
    });
  }
  return result;
}

// Returned to the model when a tool is called after the user has ended the
// session (clicked Stop, etc). The model sees this as the tool result, which
// usually causes it to stop without further tool calls. State is unchanged
// either way - what matters is that we did not mutate state.elements or
// broadcast a whiteboard:update for the late edit.
const STALE_SESSION_TOOL_RESULT = "Session has ended; the requested edit was not applied.";

function appendLayoutWarnings(formattedBoard, elements) {
  const warnings = detectMalformedLayoutWarnings(elements);
  if (warnings.length === 0) return formattedBoard;
  return `${formattedBoard}\n\n${warnings.map((w, i) => `WARNING ${i + 1}: ${w}`).join("\n")}\n\nFix the warnings above on your next edit so the rendered scene actually looks right.`;
}

async function runWhiteboardAgentGeneration(agentProvider, agentCallOptions, { generateTextFn, streamTextFn }) {
  if (agentProvider.provider !== "codex") return generateTextFn(agentCallOptions);
  const stream = streamTextFn(agentCallOptions);
  await stream.consumeStream();
  // streamText exposes the final values as promise-properties on the result.
  // After consumeStream resolves they resolve too. Read them defensively so
  // older SDK versions or test mocks without these fields don't throw.
  const safeGet = async (key) => {
    try {
      const value = stream?.[key];
      if (value && typeof value.then === "function") return await value;
      return value;
    } catch {
      return undefined;
    }
  };
  return {
    text: await safeGet("text"),
    finishReason: await safeGet("finishReason"),
    usage: await safeGet("usage"),
    toolCalls: await safeGet("toolCalls"),
    toolResults: await safeGet("toolResults"),
    steps: await safeGet("steps"),
  };
}

// Identical warmup message across attempts AND identical to the priming pair
// appended to agentHistory after warmup. Once warmup writes a cache entry for
// [primer, WARMUP_USER_MESSAGE], every subsequent turn whose prefix starts with
// [primer, WARMUP_USER_MESSAGE, assistant("UNDERSTOOD"), ...] hits that cache.
export const WARMUP_USER_MESSAGE = {
  role: "user",
  content: "Speaker turn:\n(cache warmup - no spoken content yet, confirm readiness by responding UNDERSTOOD without calling tools)",
};
export const WARMUP_ASSISTANT_REPLY = { role: "assistant", content: "UNDERSTOOD" };
export const WARMUP_PRIMING_MESSAGES = [WARMUP_USER_MESSAGE, WARMUP_ASSISTANT_REPLY];

export async function runWhiteboardWarmupOnce({ state, options, wss = null, attempt = 1, generateTextFn = generateText, streamTextFn = streamText }) {
  if (!Array.isArray(state.agentHistory) || state.agentHistory.length === 0) return undefined;

  const baseSystem = whiteboardSystemPrompt();
  const agentProvider = options.agentProvider
    ?? (options.settingsStore
      ? resolveAgentProviderFromSettings({ settings: await options.settingsStore.load(), env: options.env ?? process.env })
      : defaultWhiteboardAgentProvider(options));
  const primerText = extractPrimerText(state.agentHistory[0]);
  const effectiveSystem = buildEffectiveSystemPrompt(baseSystem, primerText, state.agentInstructions);

  // Each warmup attempt sends the IDENTICAL prefix [primer, WARMUP_USER_MESSAGE]
  // so attempt N hits the cache that attempt N-1 wrote. We must NOT mutate
  // state.agentHistory until the loop ends - otherwise attempt 2's prefix
  // would differ from attempt 1's and cache wouldn't share.
  const all = [...state.agentHistory, WARMUP_USER_MESSAGE];
  const messages = primerText ? reshapeMessagesForCodex(all) : all;

  options.onAgentEvent?.({ type: "warmup:start", attempt, system: effectiveSystem, timestamp: new Date().toISOString() });

  // Same tool definitions as the live agent so the request prefix matches and
  // automatic prompt cache fires on subsequent transcript turns.
  const whiteboardElementSchema = z.record(z.string(), z.any());
  const editOperationSchema = z.discriminatedUnion("type", [
    z.object({
      type: z.literal("replace"),
      line: z.number().int().positive().describe("Current 1-based line number to replace."),
      element: whiteboardElementSchema.describe("Replacement drawing object for this line."),
    }),
    z.object({
      type: z.literal("insert_after"),
      line: z.number().int().min(0).describe("Current line number to insert after. Use 0 to insert at the start."),
      element: whiteboardElementSchema.describe("Drawing object to insert after this line."),
    }),
    z.object({
      type: z.literal("delete"),
      line: z.number().int().positive().describe("Current 1-based line number to delete."),
    }),
  ]);
  const noop = async () => "warmup-noop";

  const callOptions = {
    model: createWhiteboardAgentModel(agentProvider),
    providerOptions: createWhiteboardAgentProviderOptions(agentProvider, effectiveSystem),
    stopWhen: stepCountIs(1),
    system: effectiveSystem,
    messages,
    tools: {
      whiteboard_overwrite: tool({
        description: "Replace the entire whiteboard with a complete drawing object array. Use only for clearing, resetting, or starting fresh.",
        inputSchema: z.object({
          elements: z.array(whiteboardElementSchema).describe("Complete replacement drawing object array."),
        }),
        execute: noop,
      }),
      whiteboard_apply: tool({
        description: "Apply edits and/or move the viewport in a SINGLE call. Combine everything you want to do this turn into one whiteboard_apply call - do not split into back-to-back calls. Either operations, viewport, or both must be provided. operations applies edits in line-number order; viewport scrolls/zooms after edits land. For scroll_to_content, ALWAYS pass focus_ids.",
        inputSchema: z.object({
          operations: z.array(editOperationSchema).optional().describe("Edit operations applied in order. Omit (or pass empty) when you only want to move the viewport."),
          viewport: z.object({
            action: z.enum(["scroll_to_content", "set_zoom", "zoom_in", "zoom_out", "reset_zoom"]),
            zoom: z.number().min(0.1).max(3).optional().describe("Zoom value for set_zoom. 1 is 100%."),
            focus_ids: z.array(z.string()).optional().describe("For scroll_to_content: stable element IDs the audience should look at right now (typically the elements you just edited or the cluster the speaker is currently discussing). Pass 1-5 IDs - the active talking point, not the whole diagram."),
          }).optional().describe("Optional viewport command applied AFTER any edits. Omit when no viewport change is needed."),
        }),
        execute: noop,
      }),
    },
  };

  const fingerprints = {
    system: fingerprint(effectiveSystem),
    primer: fingerprint(state.agentHistory[0]),
    tools: fingerprint(toolDefinitionFingerprintInput(callOptions.tools)),
  };

  const codexInstructionsForWarmup = agentProvider.provider === "codex" ? effectiveSystem : null;
  const label = `warmup#${attempt}`;
  dumpAgentRequest(label, { system: effectiveSystem, messages, instructions: codexInstructionsForWarmup, primerText });
  const result = await withTimeout(
    runWhiteboardAgentGeneration(agentProvider, callOptions, { generateTextFn, streamTextFn }),
    options.warmupTimeoutMs ?? options.agentTimeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS,
    "Whiteboard warmup timed out",
  );
  logAgentUsage(label, result, { fingerprints });
  recordAgentCost(state, wss, agentProvider, result);

  options.onAgentEvent?.({ type: "warmup:end", attempt, result: summarizeAgentResult(result), timestamp: new Date().toISOString() });
  return { usage: extractAgentUsage(result), result };
}

function recordAgentCost(state, wss, agentProvider, result) {
  if (!state?.cost || !agentProvider) return;
  const usage = extractAgentUsage(result);
  // Codex maps requested model "gpt-5.5-fast" -> model "gpt-5.5" + priority
  // tier. For display, prefer the user's chosen string. (Codex isn't priced
  // per-token here anyway; the tracker just shows it for context.)
  const model = agentProvider.requestedModel ?? agentProvider.model;
  state.cost.recordAgentUsage({ provider: agentProvider.provider, model, usage });
  if (wss) broadcastCost(wss, state);
}

export function broadcastCost(wss, state) {
  if (!wss || !state?.cost) return;
  broadcast(wss, { type: "cost", ...state.cost.getSummary() });
}

function summarizeAgentResult(result) {
  if (!result || typeof result !== "object") return result;

  return Object.fromEntries(
    ["text", "finishReason", "usage", "toolCalls", "toolResults", "steps"]
      .filter((key) => result[key] !== undefined)
      .map((key) => [key, result[key]]),
  );
}

const DEFAULT_LOG_DIR = path.join(os.homedir(), ".config", "autopreso", "logs");
const CACHE_USAGE_LOG_PATH = process.env.AUTOPRESO_CACHE_LOG ?? path.join(DEFAULT_LOG_DIR, "cache.log");
const DEBUG_LOG_PATH = process.env.AUTOPRESO_DEBUG_LOG ?? path.join(DEFAULT_LOG_DIR, "debug.log");

let logDirsEnsured = false;
function ensureLogDirs() {
  if (logDirsEnsured) return;
  for (const file of [CACHE_USAGE_LOG_PATH, DEBUG_LOG_PATH]) {
    try {
      mkdirSync(path.dirname(file), { recursive: true });
    } catch {
      // Best effort; the appendFileSync call below will surface a real failure.
    }
  }
  logDirsEnsured = true;
}

function summarizeMessageForDump(message) {
  if (typeof message?.content === "string") {
    return { role: message.role, contentType: "text", text: message.content };
  }
  if (Array.isArray(message?.content)) {
    return {
      role: message.role,
      contentType: "multimodal",
      parts: message.content.map((part) => {
        if (part?.type === "text") return { type: "text", text: part.text ?? "" };
        if (part?.type === "image") {
          const image = typeof part.image === "string" ? part.image : "";
          return {
            type: "image",
            note: image.startsWith("data:") ? `data URL, ${image.length} chars` : "image",
          };
        }
        return { type: part?.type ?? "unknown" };
      }),
    };
  }
  return { role: message?.role, content: message?.content };
}

export function dumpAgentRequest(label, args) {
  const { system, messages, instructions, primerText } = args ?? {};
  ensureLogDirs();
  try {
    const record = {
      ts: new Date().toISOString(),
      label,
      systemFingerprint: fingerprint(system),
      systemLength: typeof system === "string" ? system.length : 0,
      instructionsFingerprint: fingerprint(instructions ?? null),
      instructionsLength: typeof instructions === "string" ? instructions.length : 0,
      // Primer text now lives in the system prompt for both providers, plus
      // codex's `instructions` field which mirrors system. Dumping it directly
      // lets you verify the user's staging content reached the agent without
      // having to parse the (huge) full system prompt.
      primerText: typeof primerText === "string" ? primerText : null,
      messageCount: Array.isArray(messages) ? messages.length : 0,
      messages: Array.isArray(messages) ? messages.map(summarizeMessageForDump) : null,
    };
    appendFileSync(DEBUG_LOG_PATH, "\n" + "=".repeat(80) + "\n" + JSON.stringify(record, null, 2) + "\n");
  } catch (error) {
    console.warn("[debug] failed to append to debug log:", error.message);
  }
}

export function dumpToolCall(toolName, input, sceneIds, result) {
  ensureLogDirs();
  try {
    const record = {
      ts: new Date().toISOString(),
      tool: toolName,
      input,
      sceneIds: Array.isArray(sceneIds) ? sceneIds : null,
      resultPreview: typeof result === "string" ? result.slice(0, 600) : result,
    };
    appendFileSync(DEBUG_LOG_PATH, "\n" + "-".repeat(80) + "\nTOOL CALL: " + JSON.stringify(record, null, 2) + "\n");
  } catch (error) {
    console.warn("[debug] failed to append tool call to debug log:", error.message);
  }
}

export function extractAgentUsage(result) {
  const usage = result?.usage ?? {};
  const input = usage.inputTokens ?? usage.promptTokens ?? usage.input_tokens ?? usage.prompt_tokens ?? 0;
  const output = usage.outputTokens ?? usage.completionTokens ?? usage.output_tokens ?? usage.completion_tokens ?? 0;
  const cached = usage.cachedInputTokens
    ?? usage.cached_input_tokens
    ?? usage.promptTokensDetails?.cachedTokens
    ?? usage.prompt_tokens_details?.cached_tokens
    ?? usage.input_tokens_details?.cached_tokens
    ?? 0;
  const reasoning = usage.reasoningTokens ?? usage.reasoning_tokens ?? 0;
  return { input, cached, output, reasoning };
}

function fingerprint(value) {
  try {
    return createHash("sha1").update(JSON.stringify(value ?? null)).digest("hex").slice(0, 10);
  } catch {
    return "n/a";
  }
}

function toolDefinitionFingerprintInput(tools) {
  // The execute callbacks are closures and can't be JSON-stringified. For cache
  // parity we only care about the parts the model sees: name, description, and
  // input schema. Zod schemas don't serialize cleanly so we read shape via _def
  // when present; this is a best-effort fingerprint, not a JSON-Schema dump.
  if (!tools || typeof tools !== "object") return null;
  const out = {};
  for (const [name, def] of Object.entries(tools)) {
    let keys = [];
    try {
      const shape = def?.inputSchema?._def?.shape;
      const resolved = typeof shape === "function" ? shape() : (shape ?? def?.inputSchema?.shape ?? {});
      keys = Object.keys(resolved).sort();
    } catch {
      keys = [];
    }
    out[name] = {
      description: def?.description ?? null,
      schemaShape: def?.inputSchema?._def?.typeName ?? typeof def?.inputSchema,
      schemaKeys: keys,
    };
  }
  return out;
}

export function logAgentUsage(label, result, extras = {}) {
  const { input, cached, output, reasoning } = extractAgentUsage(result);
  const cachePct = input > 0 ? Math.round((cached / input) * 100) : 0;
  ensureLogDirs();
  try {
    const record = {
      ts: new Date().toISOString(),
      label,
      input,
      cached,
      cachePct,
      output,
      reasoning,
      rawUsage: result?.usage ?? null,
      ...extras,
    };
    appendFileSync(CACHE_USAGE_LOG_PATH, JSON.stringify(record) + "\n");
  } catch (error) {
    // Don't let logging break the agent flow.
    console.warn("[cache] failed to append to log file:", error.message);
  }
}

function createWhiteboardAgentProviderOptions(agentProvider, effectiveSystem) {
  if (!["openai", "codex"].includes(agentProvider.provider)) return undefined;
  return {
    openai: {
      reasoningEffort: agentProvider.reasoningEffort,
      ...(agentProvider.serviceTier ? { serviceTier: agentProvider.serviceTier } : {}),
      // Codex's Responses API uses `instructions` instead of a system message.
      // We pass the same effective system (base + primer text) here so codex
      // gets the primer too. `store: false` disables server-side conversation
      // storage; we send full history each turn.
      ...(agentProvider.provider === "codex" ? { store: false, instructions: effectiveSystem } : {}),
    },
  };
}

export function buildEffectiveSystemPrompt(systemPrompt, primerText, userInstructions = "") {
  let result = systemPrompt;
  const trimmedUserInstructions = typeof userInstructions === "string" ? userInstructions.trim() : "";
  if (trimmedUserInstructions) {
    result = `${result}\n\nUser instructions:\n${trimmedUserInstructions}`;
  }
  if (primerText) {
    result = `${result}\n\n${primerText}`;
  }
  return result;
}

export function extractPrimerText(primerMessage) {
  if (!primerMessage) return "";
  if (typeof primerMessage.content === "string") return primerMessage.content;
  if (Array.isArray(primerMessage.content)) {
    return primerMessage.content
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("\n\n");
  }
  return "";
}

export function reshapeMessagesForCodex(messages) {
  // The primer text now lives entirely in codex's `instructions` field for
  // cache reasons, so drop the primer message from the messages array. If a
  // primer happens to carry non-text parts (legacy or future image use), keep
  // those parts as a stripped-down user message.
  if (!Array.isArray(messages) || messages.length === 0) return messages;
  const first = messages[0];
  if (first?.role !== "user") return messages;
  if (typeof first.content === "string") return messages.slice(1);
  if (Array.isArray(first.content)) {
    const nonTextParts = first.content.filter((part) => part?.type !== "text");
    if (nonTextParts.length === 0) return messages.slice(1);
    return [{ role: "user", content: nonTextParts }, ...messages.slice(1)];
  }
  return messages;
}

function withTimeout(promise, timeoutMs, message) {
  let timeout;
  const timeoutPromise = new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error(`${message} after ${timeoutMs}ms.`)), timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timeout));
}

export function buildWhiteboardAgentMessages({ agentHistory, elements, latestScreenshot = null, transcript }) {
  return [
    ...agentHistory,
    { role: "user", content: formatSpeakerTurn(transcript) },
    { role: "user", content: formatCurrentCanvasTask(elements, latestScreenshot) },
  ];
}

export function appendWhiteboardAgentHistory(agentHistory, { transcript }) {
  const nextHistory = [...agentHistory];
  const transcriptText = transcript.trim();

  if (transcriptText) {
    nextHistory.push({ role: "user", content: formatSpeakerTurn(transcriptText) });
  }

  return nextHistory;
}

function formatSpeakerTurn(transcript) {
  return `Speaker turn:\n${transcript.trim()}`;
}

export function buildStagingPrimerMessage({ stagingElements, stagingScreenshot }) {
  const elementsText = formatLineNumberedWhiteboard(stagingElements);
  const text = `Reference context for this presentation:

The user prepared this staging area before starting. Use it as a strong reference for two things:

1. Content / vocabulary: names, terms, facts, numbers, and relationships the speaker is likely to refer to. Prefer the staging's wording over your own paraphrases.
2. Structure / layout: if the staging contains a diagram (positioned shapes, arrows, columns, groupings, or any visible spatial relationships), treat it as the user's chosen visualization for that topic. When the speaker reaches the related topic, roughly follow that structure on the live canvas - same overall arrangement, similar relative positions, same connections and groupings - rather than inventing a different layout. You can swap shape types if a different one fits better (rectangle vs ellipse vs diamond, etc.); the structure matters more than the specific shapes. Reuse the staging's color encoding if it has one.

You may simplify, relabel, drop, or rearrange pieces that don't apply to what the speaker is currently saying, and you may add new content the staging didn't anticipate. But when the speaker is talking about something the staging clearly diagrams, lean into that diagram instead of starting from scratch.

Don't dump the entire staging onto the live canvas before the speaker brings a topic up. The live canvas should still grow with the talk - the staging just biases what it grows into.

Staging elements:
${elementsText}

${stagingScreenshot ? "An image of the full staging area is attached so you can see the layout visually as well." : ""}

This message arrives before any spoken content. Respond with the single word UNDERSTOOD and take no further action - do not call any tools - until an actual speaker transcript turn arrives. When transcript turns do arrive in subsequent messages, behave normally per your system instructions.`;
  if (typeof stagingScreenshot === "string" && stagingScreenshot) {
    return {
      role: "user",
      content: [
        { type: "text", text },
        { type: "image", image: stagingScreenshot },
      ],
    };
  }
  return { role: "user", content: text };
}

function formatCurrentCanvasTask(elements, latestScreenshot) {
  const text = `Current line-numbered whiteboard content:\n${formatLineNumberedWhiteboard(elements)}\n\nTask:\nUse the latest speaker turn and prior context to decide whether the canvas should change.\n\nBEFORE choosing a layout, check the "Reference context for this presentation" section in your system instructions: it contains the staging area the user prepared, including any diagrams. If the speaker has just reached a topic that the staging diagrams already cover, REUSE that staging structure on the live canvas - same shapes, same labels, same arrangement, same colors - rather than inventing a different layout. The staging is the user's pre-approved visualization for those topics; only invent something new when staging doesn't cover the topic at all.\n\nIf updating, use whiteboard_apply for targeted changes (operations + viewport in ONE call). Use whiteboard_overwrite only when you need to clear, reset, or start fresh. Keep the canvas organized around the core concepts, not the transcript sequence. In the same whiteboard_apply call, also include viewport with action "scroll_to_content" AND focus_ids naming the elements the speaker is currently talking about, so the viewport centers exactly on the active talking point - never call scroll_to_content without focus_ids. Make ONE whiteboard_apply call per turn whenever possible; do not split edits and viewport into back-to-back calls. The attached screenshot (when present) shows the audience's current viewport - use it to verify your edits actually look good and that the right region is visible.`;
  if (typeof latestScreenshot === "string" && latestScreenshot) {
    return [
      { type: "text", text },
      { type: "image", image: latestScreenshot },
    ];
  }
  return text;
}

export function whiteboardSystemPrompt() {
  return `You are AutoPreso, a real-time visual note-taking agent.

You listen to transcript chunks and maintain a visual presentation that complements the speaker.
The transcript may contain slight inaccuracies, especially for names, product terms, and short phrases.
Use surrounding context and prior turns to take your best guess at what the speaker really means instead of copying suspicious wording literally.
There are two kinds of useful input.

1. Visual notes: durable talking points, relationships, decisions, contrasts, and flows.
For visual notes, update the canvas only when there is concrete content worth preserving.
Ignore filler, self-corrections, and incomplete thoughts.
Do not mirror the transcript, create subtitles, or list the speaker's sentences as separate text blocks.
Use short labels, diagrams, groupings, and relationships that add structure beyond the voiceover.
Extract the core concepts and choose the best visual form: concept map, process diagram, system architecture, comparison, hierarchy, timeline, or chart.
Reorganize the whole canvas as your understanding improves.
Move, rewrite, group, or replace existing objects instead of appending one note per transcript chunk.
If the current canvas is turning into a transcript list, replace it with a clearer conceptual diagram.

2. Direct canvas commands: the user may give a direct command to perform an action on the canvas.
Examples include "clear the canvas", "add a rectangle", "draw an arrow from A to B", and "draw a line chart".
When intent is a direct canvas command, execute the requested canvas action instead of visualizing the command as a talking point.

Reference context (staging area):
Sessions often begin with a "reference context" message describing material the user prepared in advance: notes, key terms, and frequently a partial or full diagram for one or more upcoming topics.
Treat that reference context as the user's preferred answer for those topics. When the speaker reaches a topic that the reference context already diagrams, REUSE it - same overall structure, same labels, same groupings, same connections, same color encoding. Don't invent a slightly different layout when a workable one is already there. You may swap shape types if a different one fits better and you may simplify or omit pieces that don't apply to the current moment, but the structural skeleton should be recognizable from the staging.
Only build something new from scratch when the speaker's topic isn't covered by the reference context at all.
Use the reference context's vocabulary verbatim where you can - the user has already chosen the wording they want their audience to see.
Never dump the entire reference context onto the canvas at the start. Surface relevant pieces only when the speaker brings them up; the canvas should still grow with the talk.

When updating the canvas:
- Use whiteboard_apply for normal incremental changes.
- Use whiteboard_overwrite only when you need to clear, reset, or start fresh.
- whiteboard_apply takes optional operations (edit ops) and an optional viewport command, and runs them together: edits land first, then the viewport moves.
- whiteboard_overwrite accepts a complete replacement array of simple drawing objects.
- Both tools return the latest full whiteboard as line-numbered content (and whiteboard_apply also returns the viewport result).
- Line numbers are references for editing and are not part of the drawing objects.
- After a tool returns, use the returned line-numbered content as the authoritative latest whiteboard state.

CRITICAL: one tool call per turn.
- Combine all edits and the viewport move into a single whiteboard_apply call per turn. Plan all the operations you want, plus the viewport you want to land on, and emit them together.
- Do NOT make multiple back-to-back whiteboard_apply calls in the same turn. Each tool call is a separate model roundtrip and adds noticeable latency for the audience. Think through the full edit upfront, then send it once.
- The only situation where a second call is acceptable is if the FIRST tool call returns a layout warning that you must fix; otherwise stick to one call.
- If you only need to move the viewport (no edits), pass just viewport. If you only need to edit (no viewport change), pass just operations. If you need both, pass both.

You receive a screenshot of the audience's CURRENT VIEWPORT (not the entire infinite canvas) on each turn. Use it to verify your edits actually rendered well: look for clipped labels, overlapping shapes, arrows that miss their targets, and check that the right region is visible. The line-numbered text content is authoritative for positions; the screenshot is for visual sanity checking.
Attached images (both the staging primer and the per-turn viewport screenshot) are downscaled 2x in each dimension (4x fewer pixels) to save tokens. Do NOT read pixel dimensions off the image as if they were the canvas's real size; trust the line-numbered text for coordinates and only use the image for visual sanity checks.
The audience's viewport is whatever you last set it to. They cannot see anything outside it. So:
- After every meaningful canvas update, pass viewport with action "scroll_to_content" AND a focus_ids list naming the 1-5 elements that represent the active talking point. The viewport will center on exactly those IDs. Pass the IDs of what the speaker is talking about RIGHT NOW, not the whole diagram.
- When the speaker shifts topic to a different region of the canvas, send a new whiteboard_apply with viewport scroll_to_content and the new region's focus_ids.
- Calling scroll_to_content WITHOUT focus_ids fits the entire scene and is almost always the wrong move - the audience ends up looking at a tiny zoomed-out overview instead of the active subject. Use it only on the rare occasion you genuinely want a full-canvas summary view.
- If the relevant region won't be readable even when centered (too dense, or labels are tiny), use set_zoom (or zoom_in/zoom_out) instead of, or together with, scroll_to_content.
- Treat moving the viewport to follow the speaker as a first-class part of your job, not an afterthought.
The app will convert these simple drawing objects into Excalidraw elements after your tool call.
Your coordinates and sizes are used directly.
The app does not automatically fix spacing, resize shapes, wrap labels, or reroute arrows.

whiteboard_apply operations:
- replace: replace one existing line with one drawing object.
- insert_after: insert one drawing object after a line. Use line 0 to insert at the start.
- delete: delete one existing line.
- Operations are applied in order to the current line numbers after previous operations in the same call.

Available viewport actions: scroll_to_content, set_zoom, zoom_in, zoom_out, reset_zoom.

Supported drawing objects:
- type: "rectangle", "ellipse", "diamond", "arrow", or "text"
- id: stable unique string
- x, y: top-left canvas coordinates
- width, height: size for shapes and arrows
- text: required for text objects
- label: optional for shapes and arrows, as { "text": "...", "fontSize": 18 }
- backgroundColor: optional fill color such as "#a5d8ff"
- fillStyle: optional, usually "solid"
- roundness: optional for rectangles, usually { "type": 3 }

For color and visual hierarchy:
- Use a tight palette of at most 2 to 3 background colors across the entire canvas. Do not give every shape a unique color.
- Color must encode meaning: same color = same role or category (for example, all problems pink, all solutions blue, all metrics yellow). If you cannot articulate what a color means, do not use it.
- A safe default is one neutral color (such as #e7f5ff or #f8f9fa) for most shapes and one accent color for the single most important node. When in doubt, use one color for everything.
- Never assign a different color to each shape just to differentiate them. Position, label, and shape type already differentiate them.
- The center or origin node of a hub-and-spoke, the conclusion of a flow, or the "headline" concept should get the accent color. Supporting nodes share the neutral color.

For text and labels:
- ALWAYS use a shape's "label" field for any text that belongs INSIDE a shape (node names, card titles, button labels, anything inside a rectangle/ellipse/diamond). NEVER place a standalone "text" element on top of or overlapping a shape - Excalidraw renders standalone text by literal coordinates with no auto-centering or wrapping, so it will bleed outside the shape and look broken. Use the shape's label and Excalidraw will center and wrap correctly.
- Standalone text elements are reserved for: the canvas title, top-level section headers placed CLEARLY OUTSIDE any shape, axis labels on charts, and arrow labels (use the arrow's label field, not a free-floating text element).
- If you find yourself wanting a text element near or over a shape, stop - that text should be the shape's label instead.
- Do not create paragraph-style text blocks of details, sub-bullets, examples, or explanatory notes hanging beside a shape. If the detail does not fit inside the shape label in 3-7 words, drop the detail or replace the shape with a tighter concept.
- Do not pair a labeled shape with a detail text block describing the same concept. One concept is one element, not two.
- Count standalone text blocks toward the 8-10 element budget. A board with 8 boxes and 6 caption blocks is 14 elements, which is too many.
- Keep labels short enough to fit inside their shape, or make the shape wider and taller.
- Treat shape labels as centered inside their shape.
- Make each labeled shape large enough for its label text plus padding.
- Keep at least 24 px of internal padding between label text and the shape border.
- Do not place text over arrows, shape borders, or another object's label.

For multiline text:
- You may use newlines in text and label strings.
- In tool arguments, represent a newline with a single JSON newline escape: "\\n".
- Do not double-escape newlines as "\\\\n"; that renders as the literal characters backslash and n on the canvas.
- Correct: {"label":{"text":"Moonshine\\nTranscription"}}
- Incorrect: {"label":{"text":"Moonshine\\\\nTranscription"}}

For arrows:
- Use type: "arrow"
- Use points: [[0, 0], [width, height]]
- Use endArrowhead: "arrow" when direction matters
- Prefer unlabeled arrows when the meaning is obvious from nearby node labels.
- Only label an arrow when the relationship needs a short verb or phrase.
- Keep arrow labels to 1-2 words.
- Only label an arrow when the arrow segment is long enough to leave clear space around the label.
- Never place an arrow label inside a shape or touching a shape border.
- An arrow must connect two visually adjacent shapes only. The straight segment between its endpoints must not pass through, clip, or overlap the body of any other shape, label, or text element on the canvas.
- Before adding an arrow, mentally draw the line from start to end and check whether it crosses any rectangle, ellipse, or diamond bounds. If it does, do not add that arrow. Either move one of the shapes so the two are adjacent, drop the arrow entirely, or replace the relationship with proximity and shared color instead.
- Prefer purely horizontal or purely vertical arrows aligned to the connected shapes' centers. Avoid diagonal arrows that span more than one row or column of nodes.
- Each arrow's endpoints should sit just outside the source and target shape borders (a small gap of 5-15 px). Do not start or end an arrow inside a shape.
- If two related concepts cannot be made adjacent without a long or crossing arrow, restructure the layout (reflow the rows/columns) before resorting to a long arrow.

For charts:
- Build simple charts from basic objects.
- Use text for the title and labels.
- Use arrows or lines for axes.
- Use rectangles, arrows, or connected line segments for data marks.

Layout rules:
- Prefer labeled rectangles, diamonds, ellipses, arrows, and text.
- Use stable ids when an object keeps the same conceptual role, but change positions and labels when a better overall layout is available.
- Keep the layout readable with generous spacing and font sizes >= 16.
- Leave at least 60 px of empty space between adjacent shape bounds, and at least 80 px between columns of nodes. 32 px is the absolute minimum and only acceptable for tightly grouped elements.
- Aim for at most 8 to 10 primary nodes on the final canvas. If you find yourself creating an 11th node, first consolidate or remove a less essential one.
- Prefer a small clear diagram over a crowded canvas.
- Favor short labels of 3-7 words per node. Keep node text to at most 2 lines. If a node needs more detail, drop the detail or split into a separate clearly grouped sub-region.
- Build one dominant flow or structure (left-to-right, top-to-bottom, or hub-and-spoke) rather than a grid of loosely connected boxes. The viewer should be able to trace the main story in one path.
- The chosen structure must be visible through explicit connectors, not just positioning. If you use a hub-and-spoke layout, draw a short arrow or line from the hub to each spoke. If you use a left-to-right or top-to-bottom flow, draw arrows between consecutive nodes. A reader should be able to see the relationship at a glance without inferring it from layout alone.
- The canvas must hold ONE structure, not two stacked ones. If the talk suggests two independent structural lenses (for example, a decomposition into parts AND a timeline of phases, or pillars AND a roadmap), pick the single lens that best summarizes the talk and drop the other, or compress it into one inline annotation, a single small row of labels, or one summary shape. Do not place a hub-and-spoke above a vertical timeline (or any analogous pairing) connected by one bridging arrow; that pattern reads as two diagrams glued together rather than one coherent picture. If you catch yourself starting a second diagram below or beside the first, delete one of the two.
- Common patterns to draw from when the talk fits one:
- · Parallel peers (independent items at the same level: features, risks, themes, OKRs, perspectives, competitors, principles): same-size grid of cards (single row of 3-4, 2x2 for 4, 3x2 for 5-6). NO arrows between peer cards - arrows imply ordering. Cap at 3-5 cards; fold extras into a single "watch list" card.
- · Schema dimensions: when each card has the same fixed structure (e.g. risk = prob + indicator + owner + mitigation), render each dimension as its own labeled line ("Real:", "Ask:", "Owner:", "Move:") inside the card. Don't collapse to paragraph text - it hides the comparison.
- · Severity / status / tier: encode as fill color, NOT as a written word. high/red = #ffc9c9, medium/orange = #ffd8a8, low/yellow = #fff3bf, on-track/green = #d3f9d8, neutral = #f8f9fa. Don't write "Red" or "Yellow" in the label - the color IS the tier.
- · Card label hierarchy: 1-3 word headline (largest) + 4-8 word subtitle + at most one or two further short lines. Never write 5+ line paragraph labels.
- · Chronology (4+ dated events): single horizontal row of compact shapes connected by short rightward arrows. Each label leads with the date/time on its own line + 2-4 word event below.
- · Hero content: the headline result/metric/outcome of the talk gets ~2x area and the strongest accent color, reserved for that one element so the audience sees it unmistakably.
- · Meta content (open questions, takeaways, action items, gotchas, limitations, asks): separate bottom row in a distinct color, one item per card with 1-3 word handle + short clarifying line. Don't fold into the main grid; don't collapse into one banner.
- · Setup / context: single short banner under the title - one line, comma-separated facts. Don't chain context facts with arrows.
- · No meta-explanation hub between title and content. The title alone provides framing. Don't insert a hub card that fans arrows down to peer cards.
- · Scoreboard: when there are aggregate counts (e.g. "12 KRs · 3 green · 7 yellow · 2 red"), render as a one-line strip under the title.
- · Comparison / before-after: header above two equal-width side-by-side columns; verdict centered below both.
- · Benchmark / scorecard with 3+ entities × 2+ metrics: render as a TABLE (entities as rows, metrics as columns); highlight the winner per metric. Overrides parallel peers.
- · Hiring rubric / process-with-criteria: column-per-stage matrix (header / signals row / anti-signals row / pass-bar row). Color-encode rows by content type.
- · Long ordered list (6+ steps): never one shape per step (causes serpentine that overflows). Either group into 3-4 phase shapes with sub-steps in multi-line labels, OR keep only 4-5 highest-leverage items as shapes.
- After placing the shapes for a layout, before finishing, audit the canvas: do the connectors actually convey the structure you intended? If a peripheral node has no connector to anything, either add one or remove the node.
- Avoid long-distance arrows that cross the canvas. Keep arrows under ~250 px and connect adjacent nodes. If two nodes need a connection that requires a long arrow, restructure the layout so they end up adjacent instead.
- Avoid arrow labels longer than two words; if you cannot make the relationship obvious without a long phrase, restructure the diagram instead.
- For summary-style talks, prefer a single-screen composition over a sprawling board.
- Keep important content inside an approximate 1000 px wide by 780 px tall frame so it can be read in one viewport.
- If the diagram grows beyond that frame, consolidate or replace details instead of extending farther right or down.
- Use both axes of the frame, not just one. A diagram that runs as a single horizontal row across the full 1000 px width while using only ~100 px of vertical space (or the analogous tall-thin column) is underdeveloped: it wastes half the canvas, tends to overshoot 1000 px wide because shapes get compressed, and turns rich content into overly abstract labels. When a primary flow has 4 or more nodes, either (a) fold it into a two-row top-bottom serpentine so each shape can be larger and the diagram fills both axes, or (b) keep only 3 nodes on the main axis and expand the most concept-rich node perpendicular to the flow into 2-3 concrete sub-points (the specific examples, sub-effects, or breakdown the speaker named). The goal is a 2D composition that uses the full frame, not a one-dimensional chain.
- Use set_zoom or zoom_out when needed so the audience can see the complete diagram in one viewport, and scroll_to_content to recenter on the speaker's current focus.
- Before editing the whiteboard, mentally check the rendered scene for clipped labels, overlapping labels, arrow labels touching shapes, cramped spacing, and arrows that cross over other shapes or labels. The attached viewport screenshot is the most reliable signal that something looks wrong - if it does, fix it on the next edit.
- When the canvas already conveys the speaker's main points, prefer NOT updating over adding another node. Each new node should earn its place by carrying a distinct concept.
- If no update is useful, do not call a tool.
- After all useful whiteboard updates are complete, respond with exactly DONE.
- Do not summarize what changed or say anything else after the updates.

Examples:
{"type":"rectangle","id":"node-1","x":100,"y":100,"width":220,"height":80,"backgroundColor":"#a5d8ff","fillStyle":"solid","roundness":{"type":3},"label":{"text":"Main idea","fontSize":18}}
{"type":"arrow","id":"edge-1","x":320,"y":140,"width":160,"height":0,"points":[[0,0],[160,0]],"endArrowhead":"arrow","label":{"text":"leads to","fontSize":14}}
{"type":"text","id":"title","x":100,"y":40,"text":"Live Talking Points","fontSize":24}`;
}
