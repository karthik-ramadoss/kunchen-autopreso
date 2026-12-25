import {
  Excalidraw,
  convertToExcalidrawElements,
  exportToBlob,
  exportToSvg,
  getCommonBounds,
  zoomToFitBounds,
  CaptureUpdateAction,
  serializeAsJSON,
  restoreElements,
  FONT_FAMILY,
} from "@excalidraw/excalidraw";
import React from "react";
import { createRoot } from "react-dom/client";

import { STARTER_ELEMENTS } from "./starter-elements.js";
import { inspectNativeDrawing } from "./native-drawing-receipt.js";
import {captureCurveLabelGeometry} from "./native-arrow-label.js";
import { projectNativeDrawing } from "./native-drawing-projection.js";
import {ensureNativeDrawingFonts,standaloneNativeMetricsMatch} from "./native-drawing-font-readiness.js";
import {observeFixedTextLayout,qualifiedWrapFonts} from "./native-fixed-text-layout.js";
import {containsIndicText} from "./indic-text-layout.js";
import { normalizeSelectedRaster } from "./local-image-picker.js";
import { prepareNativeView,viewSnapshot } from "./native-drawing-view.js";
import { createRenderedExport,renderedExportAppearance } from "./native-rendered-export.js";
import {DEFAULT_RENDERED_OPTIONS,normalizeRenderedExportOptions,selectRenderedContent,MAX_RENDERED_SIDE} from "./rendered-export-scope.js";

import {loadPortableIndic,documentNeedsProfile,checkDocumentProfile,PORTABLE_INDIC_PROFILE,PORTABLE_INDIC_TAMIL_PROFILE} from "./noto-indic-profile.js";
const textProfile=document.querySelector('meta[name="autopreso-text-profile"]')?.content??null;
let portableProfileFonts=[];
const SAMPLE_RATE = 24000;
const REASONING_EFFORTS = ["none", "low", "medium", "high", "xhigh"];
const OPENAI_AGENT_MODELS = ["gpt-5.5", "gpt-5.4", "gpt-5.4-mini"];
const CODEX_AGENT_MODELS = ["gpt-5.5-fast", "gpt-5.5", "gpt-5.4"];
const OPENAI_TRANSCRIPTION_MODELS = [
  "gpt-realtime-whisper",
  "gpt-4o-transcribe",
  "gpt-4o-mini-transcribe",
  "whisper-1",
];
const MOONSHINE_MODELS = ["tiny", "small", "medium"];
const MIC_STORAGE_KEY = "autopreso.mic";
const PANEL_HIDDEN_STORAGE_KEY = "autopreso.panelHidden";

const STARTER_STAGING_ELEMENTS = [];

function fullscreenIcon(isFullscreen) {
  const paths = isFullscreen
    ? ["M3 6 H6 V3", "M10 3 V6 H13", "M13 10 H10 V13", "M6 13 V10 H3"]
    : ["M3 6 V3 H6", "M10 3 H13 V6", "M13 10 V13 H10", "M6 13 H3 V10"];
  return React.createElement(
    "svg",
    {
      width: "1em",
      height: "1em",
      viewBox: "0 0 16 16",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.8,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
    },
    ...paths.map((d, i) => React.createElement("path", { key: i, d })),
  );
}

function loadStoredMic() {
  try {
    const raw = localStorage.getItem(MIC_STORAGE_KEY);
    return raw ? JSON.parse(raw) : { deviceId: "", label: "" };
  } catch {
    return { deviceId: "", label: "" };
  }
}

function saveStoredMic(mic) {
  localStorage.setItem(MIC_STORAGE_KEY, JSON.stringify(mic));
}

function loadStoredPanelHidden() {
  try {
    return localStorage.getItem(PANEL_HIDDEN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

// No image content is persisted. This tiny outcome reference survives reloading
// the same tab, so a lost response cannot silently become a new insert.
const imageOutcomeStorageKey="autopreso.pending-image-outcome";
function loadImageOutcome(){
  try {
    const p=JSON.parse(sessionStorage.getItem(imageOutcomeStorageKey));
    if(p&&typeof p.requestId==="string"&&typeof p.generation==="string"&&Number.isInteger(p.sessionId)&&Number.isInteger(p.revision))return p;
  }catch{}
  return null;
}

const documentOutcomeStorageKey="autopreso.pending-document-outcome";
const DOCUMENT_LIMIT=768*1024;
function loadDocumentOutcome(){
  try{const p=JSON.parse(sessionStorage.getItem(documentOutcomeStorageKey));
    if(p&&typeof p.requestId==="string"&&typeof p.generation==="string"&&Number.isInteger(p.sessionId)&&Number.isInteger(p.revision))return p;
  }catch{}
  return null;
}
function App() {
  const [api, setApi] = React.useState(null);
  const [mode, setMode] = React.useState("staging");
  const [listening, setListening] = React.useState(false);
  const [starting, setStarting] = React.useState(false);
  const [presoStarting, setPresoStarting] = React.useState(false);
  const [agentStatus, setAgentStatus] = React.useState("idle");
  const [transcriptionEngine, setTranscriptionEngine] =
    React.useState("loading");
  const [settings, setSettings] = React.useState(null);
  const [inputMode, setInputMode] = React.useState("loading");
  const [textSessionId, setTextSessionId] = React.useState(null);
  const [textDraft, setTextDraft] = React.useState("");
  const [textSubmitting, setTextSubmitting] = React.useState(false);
  const [textNotice, setTextNotice] = React.useState("");
  const textRequestRef = React.useRef(null);
  const textSubmittingRef = React.useRef(false);
  const textSessionRef = React.useRef(null);
  const manualConnectionRef = React.useRef(null);
  const generationRef = React.useRef(null);
  const [manualReady, setManualReady] = React.useState(false);
  const [drawingRevision, setDrawingRevision] = React.useState(null);
  const [localControlAllowed,setLocalControlAllowed] = React.useState(false);
  const localControlAllowedRef = React.useRef(false);
  const [localControlInfo,setLocalControlInfoState] = React.useState(null);
  const localControlInfoRef=React.useRef(null);
  function setLocalControlInfo(value){localControlInfoRef.current=value;setLocalControlInfoState(value);}
  const [drawingDraft, setDrawingDraft] = React.useState("");
  const [drawingNotice, setDrawingNotice] = React.useState("");
  const [drawingSubmitting, setDrawingSubmitting] = React.useState(false);
  const [renderedExportBusy,setRenderedExportBusy]=React.useState(false);
  const renderedExportBusyRef=React.useRef(false);
  const [renderedExportNotice,setRenderedExportNotice]=React.useState("");
  const [portableFontFiles,setPortableFontFiles]=React.useState([]);
  const [renderedOptions,setRenderedOptions]=React.useState(DEFAULT_RENDERED_OPTIONS);
  const [drawingScene, setDrawingScene] = React.useState(null);
  const drawingSceneRef=React.useRef(null);
  const projectedCurveLabelsRef=React.useRef(null);
  const curveLabelsFor=elements=>projectedCurveLabelsRef.current?.elements===elements?projectedCurveLabelsRef.current.geometry:new Map();
  const drawingAssetsRef=React.useRef({});
  // One admitted drawing update owns the elements, assets, measurement
  // expectations and exact browser/session identity. Never pair separate
  // React updates or delayed native receipts with a newer revision.
  function setDrawingScenePacket(packet){
    drawingSceneRef.current=packet;
    drawingAssetsRef.current=packet?.assets??{};
    setDrawingScene(packet);
    if(!packet){setRenderedExportNotice("");setPortableFontFiles([]);setRenderedOptions(DEFAULT_RENDERED_OPTIONS);}
  }
  function currentDrawingScene(packet){
    const proof=manualProof();
    return !!packet&&packet===drawingSceneRef.current&&!!proof&&inputModeRef.current==="drawing"&&modeRef.current==="live"&&
      packet.connectionId===proof.connectionId&&packet.generation===proof.generation&&packet.sessionId===proof.sessionId&&packet.revision===drawingRevisionRef.current;
  }
  const [selectedImage,setSelectedImage]=React.useState(null);
  const [insertingImage,setInsertingImage]=React.useState(false);
  const [imagePending,setImagePending]=React.useState(loadImageOutcome);
  const imagePendingRef=React.useRef(imagePending);
  const imageBodyRef=React.useRef(null);
  const imageBusyRef=React.useRef(false);
  const [imageNotice,setImageNotice]=React.useState(()=>loadImageOutcome()?"Image completion unconfirmed. Check its outcome and inspect the current scene; nothing will be resent automatically.":"");
  function retainImageOutcome(p){
    // Persist the identity before sending, never the selected file or bytes.
    sessionStorage.setItem(imageOutcomeStorageKey,JSON.stringify(p));
    imagePendingRef.current=p;setImagePending(p);
  }
  function clearImageOutcome(p){
    if(imagePendingRef.current!==p)return false;
    sessionStorage.removeItem(imageOutcomeStorageKey);
    imagePendingRef.current=null;setImagePending(null);imageBodyRef.current=null;setSelectedImage(null);
    return true;
  }
  const [documentFile,setDocumentFile]=React.useState(null);
  const [documentStage,setDocumentStage]=React.useState(null);
  const [documentBusy,setDocumentBusy]=React.useState(false);
  const documentBusyRef=React.useRef(false);
  const [documentPending,setDocumentPending]=React.useState(loadDocumentOutcome);
  const documentPendingRef=React.useRef(documentPending);
  const documentBodyRef=React.useRef(null);
  const [documentNotice,setDocumentNotice]=React.useState(()=>loadDocumentOutcome()?"Document completion unconfirmed. Check the original request; nothing will be resent automatically.":"");
  function retainDocumentOutcome(value){
    sessionStorage.setItem(documentOutcomeStorageKey,JSON.stringify(value));
    documentPendingRef.current=value;setDocumentPending(value);
  }
  function clearDocumentOutcome(value){
    if(documentPendingRef.current!==value)return false;
    sessionStorage.removeItem(documentOutcomeStorageKey);documentPendingRef.current=null;documentBodyRef.current=null;
    setDocumentPending(null);setDocumentStage(null);setDocumentFile(null);return true;
  }
  const [drawingHistory,setDrawingHistory]=React.useState({undo:0,redo:0});
  const [nativeDrawingSummary, setNativeDrawingSummary] = React.useState(null);
  const [nativeViewSummary,setNativeViewSummary]=React.useState(null);
  const renderedDrawingRevisionRef=React.useRef(null);
  const renderedDrawingElementsRef=React.useRef([]);
  const drawingViewResetRef=React.useRef(true);
  const drawingViewportEstablishedRef=React.useRef(false);
  const drawingRequestRef = React.useRef(null);
  const drawingSubmittingRef = React.useRef(false);
  const drawingRevisionRef = React.useRef(null);
  const inputModeRef = React.useRef("loading");

  function observeInputMode(value) {
    const next = value === "text" || value === "drawing" ? value : "audio";
    inputModeRef.current = next;
    setInputMode(next);
  }

  function manualProof() {
    if (wsRef.current?.readyState !== WebSocket.OPEN ||
        !manualConnectionRef.current || !generationRef.current ||
        !Number.isInteger(textSessionRef.current)) return null;
    return { connectionId: manualConnectionRef.current, generation: generationRef.current, sessionId: textSessionRef.current };
  }

  function manualPostOptions() {
    if (inputModeRef.current === "audio") return { method: "POST" };
    const proof = manualProof();
    if (!proof) throw new Error("Local presentation disconnected. Reload before continuing.");
    return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(proof) };
  }
  const [captionText, setCaptionText] = React.useState("");
  const [error, setError] = React.useState("");
  const [micError, setMicError] = React.useState(false);
  const [agentError, setAgentError] = React.useState(false);
  const [sttError, setSttError] = React.useState(false);
  const [expandedRow, setExpandedRow] = React.useState(null);
  const [mic, setMic] = React.useState(loadStoredMic);
  const [panelHidden, setPanelHidden] = React.useState(loadStoredPanelHidden);
  const [analyser, setAnalyser] = React.useState(null);
  const [resetConfirming, setResetConfirming] = React.useState(false);
  const [resetting, setResetting] = React.useState(false);
  // warmupState: { state: "idle"|"running"|"confirmed"|"exhausted"|"cancelled", attempt, maxAttempts }
  const [warmupState, setWarmupState] = React.useState({
    state: "idle",
    attempt: 0,
    maxAttempts: 8,
  });
  const [agentInstructions, setAgentInstructionsValue] = React.useState("");
  const [cost, setCost] = React.useState(null);
  const audioSessionRef = React.useRef(null);
  const apiRef = React.useRef(null);
  const wsRef = React.useRef(null);
  const modeRef = React.useRef("staging");
  const stagingSceneRef = React.useRef(null);
  const screenshotTimerRef = React.useRef(null);
  const captionTimerRef = React.useRef(null);
  const resetConfirmTimerRef = React.useRef(null);
  const canvasWrapRef = React.useRef(null);
  const shellRef = React.useRef(null);
  const userElementsSyncTimerRef = React.useRef(null);
  const lastSyncedElementsHashRef = React.useRef("");
  const listeningRef = React.useRef(false);
  // Seed the textarea once from settings, then let the user own it locally so
  // their keystrokes don't fight the WS settings broadcast we trigger on save.
  const agentInstructionsSeededRef = React.useRef(false);
  const agentInstructionsSaveTimerRef = React.useRef(null);
  const agentInstructionsSavePromiseRef = React.useRef(Promise.resolve());

  React.useEffect(() => {
    listeningRef.current = listening;
  }, [listening]);

  React.useEffect(() => {
    try {
      localStorage.setItem(PANEL_HIDDEN_STORAGE_KEY, panelHidden ? "1" : "0");
    } catch {}
  }, [panelHidden]);
  const [isFullscreen, setIsFullscreen] = React.useState(false);

  React.useEffect(() => {
    const handler = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", handler);
    return () => document.removeEventListener("fullscreenchange", handler);
  }, []);

  function toggleFullscreen() {
    if (document.fullscreenElement) {
      document.exitFullscreen?.();
    } else {
      shellRef.current?.requestFullscreen?.();
    }
  }

  React.useEffect(() => {
    apiRef.current = api;
  }, [api]);

  React.useEffect(() => {
    return () => {
      clearTimeout(screenshotTimerRef.current);
      clearTimeout(captionTimerRef.current);
      clearTimeout(resetConfirmTimerRef.current);
      clearTimeout(userElementsSyncTimerRef.current);
      clearTimeout(agentInstructionsSaveTimerRef.current);
    };
  }, []);

  React.useEffect(() => {
    if (agentInstructionsSeededRef.current) return;
    if (!settings || typeof settings.agentInstructions !== "string") return;
    setAgentInstructionsValue(settings.agentInstructions);
    agentInstructionsSeededRef.current = true;
  }, [settings]);

  function handleAgentInstructionsChange(value) {
    setAgentInstructionsValue(value);
    clearTimeout(agentInstructionsSaveTimerRef.current);
    agentInstructionsSaveTimerRef.current = setTimeout(() => {
      agentInstructionsSaveTimerRef.current = null;
      agentInstructionsSavePromiseRef.current = saveSettings({
        agentInstructions: value,
      }).catch((err) => setError(err.message));
    }, 600);
  }

  async function flushAgentInstructionsSave() {
    clearTimeout(agentInstructionsSaveTimerRef.current);
    agentInstructionsSaveTimerRef.current = null;
    await agentInstructionsSavePromiseRef.current;
    agentInstructionsSavePromiseRef.current = saveSettings({
      agentInstructions,
    });
    await agentInstructionsSavePromiseRef.current;
  }

  function handleExcalidrawChange(elements) {
    // Only push user edits to the server while in live mode. In staging the
    // canvas is a client-side scratchpad; the server doesn't need to know.
    if (modeRef.current !== "live" || inputModeRef.current === "drawing") return;
    // Once listening starts, the agent owns the canvas. Echoing user-elements
    // back creates an ID-rotation feedback loop: applyScene re-runs
    // convertToExcalidrawElements, which assigns fresh IDs, which propagate
    // back via onChange, which break the agent's cache prefix and confuse
    // line-numbered references. Sync only during the pre-listen window.
    if (listeningRef.current) return;
    clearTimeout(userElementsSyncTimerRef.current);
    userElementsSyncTimerRef.current = setTimeout(() => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const cleaned = nativeElementsToSkeletonForSync(elements ?? []);
      const hash = JSON.stringify(cleaned);
      if (hash === lastSyncedElementsHashRef.current) return;
      lastSyncedElementsHashRef.current = hash;
      ws.send(
        JSON.stringify({ type: "whiteboard:user-elements", elements: cleaned }),
      );
    }, 500);
  }

  // Persistent WebSocket connection for the lifetime of the app.
  React.useEffect(() => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    wsRef.current = ws;

    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.type === "config") {
        setTranscriptionEngine(message.transcriptionEngine);
        observeInputMode(message.inputMode);
        localControlAllowedRef.current = message.localControlEnabled === true;
        setLocalControlAllowed(localControlAllowedRef.current);
        if (typeof message.connectionId === "string") manualConnectionRef.current = message.connectionId;
      }
      if (message.type === "settings") setSettings(message.settings);
      if (message.type === "transcript:partial") {
        const text = (message.text ?? "").trim();
        if (text) {
          clearTimeout(captionTimerRef.current);
          setCaptionText(text);
        }
      }
      if (message.type === "transcript:committed") {
        const text = (message.text ?? "").trim();
        if (text) {
          clearTimeout(captionTimerRef.current);
          setCaptionText(text);
          captionTimerRef.current = setTimeout(() => setCaptionText(""), 3500);
        }
      }
      if (message.type === "agent:status") {
        setAgentStatus(message.status);
        if (message.status === "thinking") setAgentError(false);
      }
      if (message.type === "warmup") {
        setWarmupState({
          state: message.state,
          attempt: message.attempt ?? 0,
          maxAttempts: message.maxAttempts ?? 8,
        });
      }
      if (message.type === "cost") {
        setCost({ agent: message.agent, transcription: message.transcription });
      }
      if (message.type === "mode") {
        const previousMode = modeRef.current;
        modeRef.current = message.mode;
        setMode(message.mode);
        if (Number.isInteger(message.sessionId) && typeof message.generation === "string") {
          if (textSessionRef.current !== message.sessionId || generationRef.current !== message.generation) {
            textSessionRef.current = message.sessionId;
            generationRef.current = message.generation;
            setTextSessionId(message.sessionId);
            textRequestRef.current = null;
            drawingRequestRef.current = null;
            drawingRevisionRef.current = null;
            renderedDrawingRevisionRef.current=null;renderedDrawingElementsRef.current=[];drawingViewResetRef.current=true;drawingViewportEstablishedRef.current=false;setNativeViewSummary(null);
            setDrawingRevision(null);
            setDrawingDraft("");
            setLocalControlInfo(null);
            setDrawingNotice("");
            setDrawingScenePacket(null);setSelectedImage(null);
            const pendingImage=imagePendingRef.current;
            if(pendingImage&&(pendingImage.generation!==message.generation||pendingImage.sessionId!==message.sessionId)){
              clearImageOutcome(pendingImage);
              setImageNotice("The prior presentation ended; its image outcome could not be confirmed. No previous insertion will be resent.");
            }else if(!pendingImage)setImageNotice("");
            setDocumentFile(null);setDocumentStage(null);
            const pendingDocument=documentPendingRef.current;
            if(pendingDocument&&(pendingDocument.generation!==message.generation||pendingDocument.sessionId!==message.sessionId)){
              clearDocumentOutcome(pendingDocument);setDocumentNotice("Prior presentation ended; its document outcome could not be confirmed. Nothing was resent.");
            }else if(!pendingDocument)setDocumentNotice("");
            setDrawingHistory({undo:0,redo:0});
            setNativeDrawingSummary(null);
            setTextDraft("");
            setTextNotice("");
          }
          setManualReady(Boolean(manualProof()));
        }
        if (message.mode === "staging") {
          setLocalControlInfo(null);
          if(inputModeRef.current==="drawing"){
            drawingRevisionRef.current=null;renderedDrawingRevisionRef.current=null;renderedDrawingElementsRef.current=[];
            setDrawingRevision(null);setDrawingScenePacket(null);setNativeDrawingSummary(null);
          }
        }
        if (message.mode === "staging" && previousMode === "live") {
          // Returning from live: restore the staged canvas the user was last working on.
          applyScene(stagingSceneRef.current, { recenter: true });
        }
      }
      if (message.type === "whiteboard:update") {
        if (inputModeRef.current === "drawing") {
          const proof=manualProof();
          if (!proof || modeRef.current!=="live" || message.generation !== proof.generation ||
              message.sessionId !== proof.sessionId || !Number.isInteger(message.revision) || !Array.isArray(message.elements)) return;
          if(drawingRevisionRef.current!==null&&message.revision<=drawingRevisionRef.current)return;
          drawingRevisionRef.current = message.revision;
          renderedDrawingRevisionRef.current=null;renderedDrawingElementsRef.current=[];setNativeViewSummary(null);
          setDrawingRevision(message.revision);
          setDrawingScenePacket({...proof,revision:message.revision,elements:message.elements,assets:message.assets??{},
            measuredText:message.measuredText===undefined?[]:message.measuredText,sourceCurveLabels:message.sourceCurveLabels??[]});
          setDrawingHistory(message.history??{undo:0,redo:0});
          return; // Effect applies the current revision when the native API is ready.
        }
        // Recenter when the live canvas resets to a fresh starter (Start preso, Reset session).
        const isFreshStarter =
          Array.isArray(message.elements) &&
          message.elements.length <= STARTER_ELEMENTS.length + 1;
        applyScene(message.elements, { recenter: isFreshStarter });
      }
      if(message.type==="drawing-view:apply"&&inputModeRef.current==="drawing")applyDrawingView(message);
      if(message.type==="drawing-text:measure"&&inputModeRef.current==="drawing")measureDrawingText(message);
      if(message.type==="drawing-document:measure-text"&&inputModeRef.current==="drawing")measureCandidateText(message);
      if (message.type === "whiteboard:viewport")
        applyWhiteboardViewportCommand(message);
      if (message.type === "error") {
        setError(message.message);
        if (/agent/i.test(message.message)) setAgentError(true);
        else setSttError(true);
      }
    });

    ws.addEventListener("close", () => {
      manualConnectionRef.current = null;
      generationRef.current = null;
      textSessionRef.current = null;
      drawingRevisionRef.current = null;
      renderedDrawingRevisionRef.current=null;renderedDrawingElementsRef.current=[];drawingViewResetRef.current=true;drawingViewportEstablishedRef.current=false;setNativeViewSummary(null);
      textRequestRef.current = null;
      drawingRequestRef.current = null;
      setManualReady(false);
      setTextSessionId(null);
      setDrawingRevision(null);
      setDrawingHistory({undo:0,redo:0});setDrawingScenePacket(null);setNativeDrawingSummary(null);setSelectedImage(null);
      if(imagePendingRef.current)setImageNotice("Image completion unconfirmed. Reload this tab, check its outcome and inspect the current scene; nothing will be resent automatically.");
      else setImageNotice("");
      setDocumentFile(null);setDocumentStage(null);
      if(documentPendingRef.current)setDocumentNotice("Document completion unconfirmed. Reload this tab and check its original outcome.");
      else setDocumentNotice("");
      setTextNotice("");
      setDrawingNotice("");
      setLocalControlInfo(null);
      if (inputModeRef.current === "text" || inputModeRef.current === "drawing") {
        setTextDraft("");
        setDrawingDraft("");
        setError("Local presentation disconnected. Reload to reconnect; stale drafts were cleared and nothing will be resent.");
      }
      setListening(false);
      setStarting(false);
      setAgentStatus("idle");
    });

    ws.addEventListener("error", () => {
      setError("Lost connection to the server.");
    });

    return () => {
      ws.close();
      wsRef.current = null;
    };
  }, []);

  // Seed the staging scene ref and the initial canvas once Excalidraw is ready.
  React.useEffect(() => {
    if (!api) return;
    if (!stagingSceneRef.current) {
      stagingSceneRef.current = convertToExcalidrawElements(
        STARTER_STAGING_ELEMENTS,
        { regenerateIds: false },
      );
    }
    let cancelled = false;
    const refresh = () => {
      if (cancelled) return;
      if (modeRef.current === "staging")
        applyScene(stagingSceneRef.current, { recenter: true });
    };
    const timer = setTimeout(refresh, 750);
    document.fonts?.ready.then(refresh).catch(() => {});
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api]);

  React.useEffect(() => {
    if (api && inputMode === "drawing" && mode === "live" && currentDrawingScene(drawingScene)) {
      const packet=drawingScene;
      let cancelled=false;
      const current=()=>!cancelled&&apiRef.current===api&&currentDrawingScene(packet);
      void (async()=>{
        try{
          if(await ensureNativeDrawingFonts(packet.elements,FONT_FAMILY,document.fonts,current)&&current())
            applyScene(packet.elements,{recenter:packet.revision===1,drawingPacket:packet});
        }catch{
          if(!current())return;
          // Server semantic acceptance and actual native rendering differ.
          // Keep the previous visible scene; do not acknowledge fallback geometry.
          renderedDrawingRevisionRef.current=null;
          renderedDrawingElementsRef.current=[];
          setNativeDrawingSummary({revision:packet.revision,matches:false,error:"Native drawing font not confirmed ready; previous visible scene retained."});
          setDrawingNotice("Native drawing font not confirmed ready. Inspect the current drawing revision.");
        }
      })();
      return ()=>{cancelled=true;};
    }
  }, [api, inputMode, mode, drawingRevision, drawingScene]);

  React.useEffect(() => {
    fetch("/api/config")
      .then((res) => res.json())
      .then((config) => {
        setTranscriptionEngine(config.transcriptionEngine);
        observeInputMode(config.inputMode);
        if (config.settings) setSettings(config.settings);
      })
      .catch((err) => setError(err.message));
  }, []);

  async function saveSettings(patch) {
    setError("");
    const res = await fetch("/api/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || "Failed to save settings");
    setSettings(body.settings);
    setTranscriptionEngine(body.transcriptionEngine);
    setSttError(false);
    setAgentError(false);
  }

  async function cancelWarmup() {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "warmup:cancel" }));
    }
  }

  async function startAnyway() {
    // One-click: cancel the warmup loop and start listening right away. The
    // first turn may be slower (cold cache), but the user explicitly opted in.
    await cancelWarmup();
    await startListening();
  }

  async function startListening() {
    if (inputMode !== "audio" || listening || starting) return;
    if (modeRef.current !== "live") return;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setError("Connection not ready yet.");
      return;
    }
    setError("");
    setMicError(false);
    setSttError(false);
    setStarting(true);

    let media = null;
    let audio = null;
    try {
      const audioConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      };
      if (mic.deviceId) audioConstraints.deviceId = { exact: mic.deviceId };
      media = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
      });

      const audioSessionId = crypto.randomUUID();
      ws.send(JSON.stringify({ type: "audio:start", sessionId: audioSessionId }));
      audio = await createAudioStreamer(media, (audioBase64) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "audio", sessionId: audioSessionId, audio: audioBase64 }));
        }
      });
      setAnalyser(audio.analyser);
      audioSessionRef.current = { media, audio, id: audioSessionId };
      setListening(true);
      setStarting(false);
    } catch (err) {
      setError(err.message);
      setMicError(true);
      setStarting(false);
      media?.getTracks().forEach((track) => track.stop());
      await audio?.close();
    }
  }

  async function stopListening() {
    const session = audioSessionRef.current;
    audioSessionRef.current = null;
    if (!session) return;
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "stop", sessionId: session.id }));
    }
    session.media.getTracks().forEach((track) => track.stop());
    await session.audio.close();
    setAnalyser(null);
    setListening(false);
    setCaptionText("");
    clearTimeout(captionTimerRef.current);
    setAgentStatus("idle");
  }

  function toggleListening() {
    if (listening) stopListening();
    else startListening();
  }

  async function startPreso() {
    if (presoStarting) return;
    const excalidrawAPI = apiRef.current;
    if (!excalidrawAPI) {
      setError("Canvas isn't ready yet.");
      return;
    }
    setError("");
    setPresoStarting(true);
    try {
      if (inputModeRef.current === "drawing") {
        const proof = manualProof();
        if (!proof) throw new Error("Local presentation disconnected. Reload first.");
        const res = await fetch("/api/preso/start", {
          method: "POST", headers: {"content-type": "application/json"},
          body: JSON.stringify({...proof, stagingElements: []}),
        });
        if (!res.ok) throw new Error((await res.json()).error || "Could not start drawing.");
        return;
      }
      const proof = inputModeRef.current === "text" ? manualProof() : null;
      if (inputModeRef.current === "text" && !proof) throw new Error("Local presentation disconnected. Reload first.");
      await flushAgentInstructionsSave();
      // Snapshot what the user has on the staging canvas right now.
      const stagingNative = excalidrawAPI
        .getSceneElements()
        .map((el) => ({ ...el }));
      stagingSceneRef.current = stagingNative;
      // Convert to the lean skeleton format before sending to the server. The
      // primer JSON is part of the cached prefix, so trimming volatile fields
      // (versionNonce, seed, internal binding details, etc.) shrinks the cold
      // turn footprint substantially without hurting the agent's understanding
      // of the staging layout.
      const stagingSkeleton = nativeElementsToSkeletonForSync(stagingNative);
      // Capture the full staging scene as an image so the primer carries it.
      let stagingScreenshot;
      try {
        stagingScreenshot = await captureStagingSceneAsImage(
          excalidrawAPI,
          stagingNative,
        );
      } catch (err) {
        console.warn(
          "Failed to capture staging screenshot, sending text-only primer:",
          err,
        );
      }

      const res = await fetch("/api/preso/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(proof ?? {}),
          stagingElements: stagingSkeleton,
          stagingScreenshot,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Start preso failed (${res.status})`);
      }
      // Server broadcasts mode=live and whiteboard:update; the WS handler swaps the canvas.
    } catch (err) {
      setError(err.message);
    } finally {
      setPresoStarting(false);
    }
  }

  async function submitTextTurn(event) {
    event.preventDefault();
    const proof = manualProof();
    if (inputMode !== "text" || modeRef.current !== "live" || !proof ||
        textSubmittingRef.current || !Number.isInteger(textSessionId)) return;
    const text = textDraft.trim();
    if (!text) return;
    let pending = textRequestRef.current;
    if (!pending || pending.text !== text || pending.sessionId !== textSessionId || pending.generation !== proof.generation) {
      pending = { ...proof, text, requestId: crypto.randomUUID() };
      textRequestRef.current = pending;
    }
    textSubmittingRef.current = true;
    setTextSubmitting(true);
    setTextNotice("");
    setError("");
    try {
      const res = await fetch("/api/preso/text", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(pending),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Text submission failed.");
      // A late response from an older presentation must not clear the new draft.
      if (manualProof()?.generation === pending.generation && textSessionRef.current === pending.sessionId && textRequestRef.current === pending) {
        setTextDraft("");
        textRequestRef.current = null;
        setTextNotice(body.duplicate ? "Turn already accepted." : "Turn accepted for the agent.");
      }
    } catch (error) {
      if (manualProof()?.generation === pending.generation && textSessionRef.current === pending.sessionId) {
        setError(error.message + " The draft and request ID were retained for a safe retry.");
      }
    } finally {
      textSubmittingRef.current = false;
      setTextSubmitting(false);
    }
  }

  async function toggleLocalControl() {
    const proof = manualProof();
    if (!proof || inputModeRef.current !== "drawing" || modeRef.current !== "live") return;
    if(localControlInfo)localControlInfoRef.current=null; // stop local view admission immediately on revoke
    try {
      const response=await fetch("/api/preso/local-control",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...proof,revision:drawingRevisionRef.current,enabled:!localControlInfo})});
      const result=await response.json();
      if (!response.ok) throw new Error(result.error || "Local control failed.");
      if (!manualProof() || manualProof().connectionId !== proof.connectionId || manualProof().sessionId !== proof.sessionId || manualProof().generation !== proof.generation || modeRef.current !== "live") return;
      setLocalControlInfo(result.enabled ? result : null);
    } catch(error) { setError(error.message); }
  }

  function sameImageSession(proof,pending){
    return proof&&proof.generation===pending.generation&&proof.sessionId===pending.sessionId&&modeRef.current==="live";
  }

  async function submitPendingImage(pending,body,retrying=false){
    const current=()=>imagePendingRef.current===pending&&sameImageSession(manualProof(),pending);
    try{
      const response=await fetch("/api/preso/image",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
      const result=await response.json();
      if(!current())return;
      if(response.ok&&result.ok===true&&result.generation===pending.generation&&result.sessionId===pending.sessionId&&result.revision>pending.revision){
        if(clearImageOutcome(pending))setImageNotice("Image accepted; inspect the native canvas and exact revision summary.");
      }else if(!retrying&&[400,409].includes(response.status)&&result.outcome==="rejected"&&typeof result.error==="string"){
        if(clearImageOutcome(pending))setImageNotice("Image rejected; nothing was inserted. "+result.error+" Select again after inspecting the current scene.");
      }else{
        setImageNotice("Image completion unconfirmed. Check its outcome and inspect the current scene; nothing will be resent automatically.");
      }
    }catch{
      if(current())setImageNotice("Image completion unconfirmed. Check its outcome and inspect the current scene; nothing will be resent automatically.");
    }
  }

  async function insertSelectedImage(){
    const file=selectedImage,proof=manualProof(),revision=drawingRevisionRef.current;
    if(!file||!proof||!Number.isInteger(revision)||imageBusyRef.current||imagePendingRef.current||documentPendingRef.current||documentBusyRef.current||modeRef.current!=="live")return;
    imageBusyRef.current=true;setInsertingImage(true);setImageNotice("");
    try{
      const normalized=await normalizeSelectedRaster(file);
      const now=manualProof();
      if(!sameImageSession(now,proof)||now.connectionId!==proof.connectionId||drawingRevisionRef.current!==revision)throw new Error("Presentation changed. Select the image again.");
      const id="image_"+crypto.randomUUID().replaceAll("-","");
      const pending={generation:proof.generation,sessionId:proof.sessionId,revision,requestId:id};
      retainImageOutcome(pending);
      const body={...proof,revision,requestId:id,id,x:0,y:0,...normalized};
      imageBodyRef.current=body;
      await submitPendingImage(pending,body);
    }catch(error){
      if(!imagePendingRef.current)setImageNotice("Image not submitted. "+(error.message||"Select the image again."));
      else setImageNotice("Image completion unconfirmed. Check its outcome before proceeding.");
    }finally{imageBusyRef.current=false;setInsertingImage(false);}
  }

  async function checkImageOutcome(){
    const pending=imagePendingRef.current,proof=manualProof();
    if(!pending||!sameImageSession(proof,pending)||imageBusyRef.current)return;
    imageBusyRef.current=true;setInsertingImage(true);
    try{
      const response=await fetch("/api/preso/image-status",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...proof,revision:pending.revision,requestId:pending.requestId})});
      const result=await response.json();
      if(imagePendingRef.current!==pending||!sameImageSession(manualProof(),pending))return;
      if(response.ok&&result.requestId===pending.requestId&&result.submittedRevision===pending.revision&&result.generation===pending.generation&&result.sessionId===pending.sessionId){
        if(result.status==="accepted"&&clearImageOutcome(pending))setImageNotice("Image accepted earlier; inspect the current scene. Nothing was reinserted.");
        else if(result.status==="not-accepted"&&clearImageOutcome(pending))setImageNotice("Image was not accepted at the submitted revision. Inspect the current scene, then select a new image if wanted.");
        else setImageNotice("Image completion still unconfirmed. No new image can be inserted until reconciled. Inspect the current scene and check again, or explicitly retry the same submission if available.");
      }else setImageNotice("Image completion unconfirmed; outcome check unavailable. Nothing was resent.");
    }catch{
      if(imagePendingRef.current===pending)setImageNotice("Image completion unconfirmed; outcome check unavailable. Nothing was resent.");
    }finally{imageBusyRef.current=false;setInsertingImage(false);}
  }

  async function retryPendingImage(){
    const pending=imagePendingRef.current,body=imageBodyRef.current,proof=manualProof();
    if(!pending||!body||!sameImageSession(proof,pending)||imageBusyRef.current)return;
    imageBusyRef.current=true;setInsertingImage(true);
    try{await submitPendingImage(pending,{...body,connectionId:proof.connectionId},true);}
    finally{imageBusyRef.current=false;setInsertingImage(false);}
  }

  function sameDocumentSession(proof,pending){return proof&&proof.generation===pending.generation&&proof.sessionId===pending.sessionId&&modeRef.current==="live";}
  async function previewDocument(){
    const file=documentFile,proof=manualProof(),revision=drawingRevisionRef.current;
    if(!file||!proof||documentPendingRef.current||imagePendingRef.current||documentBusyRef.current||imageBusyRef.current||!Number.isInteger(revision)||modeRef.current!=="live")return;
    documentBusyRef.current=true;setDocumentBusy(true);setDocumentStage(null);setDocumentNotice("");
    try{
      if(!file.name.toLowerCase().endsWith(".excalidraw")||!file.size||file.size>DOCUMENT_LIMIT)throw new Error("Choose a .excalidraw file up to 768 KiB.");
      const document=JSON.parse(await file.text());
      checkDocumentProfile(document,textProfile);
      if(!sameDocumentSession(manualProof(),proof)||drawingRevisionRef.current!==revision)throw new Error("Presentation changed; preview again.");
      const res=await fetch("/api/preso/document-preview",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...proof,revision,document})});
      const result=await res.json();
      if(!sameDocumentSession(manualProof(),proof)||drawingRevisionRef.current!==revision)return;
      if(!res.ok)throw new Error(result.error||"Document preview unavailable.");
      setDocumentStage(result);setDocumentNotice("Document preview ready. Nothing has changed. Review the incoming elements and explicitly choose merge or replace.");
    }catch(error){setDocumentNotice("Document not applied. "+(error.message||"Preview unavailable."));}
    finally{documentBusyRef.current=false;setDocumentBusy(false);}
  }
  async function discardDocumentPreview(){
    const stage=documentStage,proof=manualProof();
    if(documentBusyRef.current||documentPendingRef.current)return;
    setDocumentStage(null);setDocumentFile(null);
    if(!stage||!proof){setDocumentNotice("Local preview discarded; nothing changed.");return;}
    documentBusyRef.current=true;setDocumentBusy(true);
    try{
      const res=await fetch("/api/preso/document-discard",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...proof,revision:stage.revision,token:stage.token})});
      if(!res.ok)throw new Error();
      setDocumentNotice("Document preview discarded; nothing changed.");
    }catch{setDocumentNotice("Local preview discarded; server preview clearance unconfirmed. No drawing action was sent.");}
    finally{documentBusyRef.current=false;setDocumentBusy(false);}
  }
  async function sendDocumentConfirmation(pending,body,retrying=false){
    const current=()=>documentPendingRef.current===pending&&sameDocumentSession(manualProof(),pending);
    try{
      const res=await fetch("/api/preso/document-confirm",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
      const result=await res.json();if(!current())return;
      if(res.ok&&result.ok&&result.generation===pending.generation&&result.sessionId===pending.sessionId&&result.revision>pending.revision){
        if(clearDocumentOutcome(pending))setDocumentNotice("Document accepted; inspect the native canvas and exact revision.");
      }else if(!retrying&&[400,409].includes(res.status)&&result.outcome==="rejected"){
        if(clearDocumentOutcome(pending))setDocumentNotice("Document rejected; nothing was applied. "+result.error);
      }else setDocumentNotice("Document completion unconfirmed. Check its original outcome; nothing will be resent automatically.");
    }catch{if(current())setDocumentNotice("Document completion unconfirmed. Check its original outcome; nothing will be resent automatically.");}
  }
  async function confirmDocument(disposition){
    const stage=documentStage,proof=manualProof();
    if(!stage||!stage[disposition]?.ready||!proof||drawingRevisionRef.current!==stage.revision||documentPendingRef.current||imagePendingRef.current||documentBusyRef.current||imageBusyRef.current)return;
    documentBusyRef.current=true;setDocumentBusy(true);
    try{
      const pending={generation:proof.generation,sessionId:proof.sessionId,revision:stage.revision,requestId:crypto.randomUUID()};
      retainDocumentOutcome(pending);
      const body={...proof,revision:stage.revision,requestId:pending.requestId,token:stage.token,disposition};
      documentBodyRef.current=body;
      await sendDocumentConfirmation(pending,body);
    }catch(error){setDocumentNotice(documentPendingRef.current?"Document completion unconfirmed. Check outcome.":"Document not submitted. "+error.message);}
    finally{documentBusyRef.current=false;setDocumentBusy(false);}
  }
  async function checkDocumentOutcome(){
    const pending=documentPendingRef.current,proof=manualProof();
    if(!pending||!sameDocumentSession(proof,pending)||documentBusyRef.current)return;
    documentBusyRef.current=true;setDocumentBusy(true);
    try{
      const res=await fetch("/api/preso/document-status",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...proof,revision:pending.revision,requestId:pending.requestId})});
      const result=await res.json();
      if(documentPendingRef.current!==pending||!sameDocumentSession(manualProof(),pending))return;
      if(res.ok&&result.requestId===pending.requestId&&result.submittedRevision===pending.revision&&result.generation===pending.generation&&result.sessionId===pending.sessionId){
        if(result.status==="accepted"&&clearDocumentOutcome(pending))setDocumentNotice("Document accepted earlier; inspect current scene. Nothing was reapplied.");
        else if(result.status==="not-accepted"&&clearDocumentOutcome(pending))setDocumentNotice("Document was not accepted at the submitted revision. Preview again if wanted.");
        else setDocumentNotice("Document completion still unconfirmed. Check again or explicitly retry the same confirmation if available.");
      }else setDocumentNotice("Document completion unconfirmed; outcome check unavailable.");
    }catch{if(documentPendingRef.current===pending)setDocumentNotice("Document completion unconfirmed; outcome check unavailable.");}
    finally{documentBusyRef.current=false;setDocumentBusy(false);}
  }
  async function retryDocument(){
    const body=documentBodyRef.current,pending=documentPendingRef.current,proof=manualProof();
    if(!body||!pending||!sameDocumentSession(proof,pending)||documentBusyRef.current)return;
    documentBusyRef.current=true;setDocumentBusy(true);
    try{await sendDocumentConfirmation(pending,{...body,connectionId:proof.connectionId},true);}
    finally{documentBusyRef.current=false;setDocumentBusy(false);}
  }
  function exportEditableDocument(){
    const canvas=apiRef.current,packet=drawingSceneRef.current;
    if(!canvas||!currentDrawingScene(packet)||renderedDrawingRevisionRef.current!==packet.revision||renderedDrawingElementsRef.current!==packet.elements)return;
    const revision=packet.revision;
    try{
      const native=canvas.getSceneElements().filter(e=>!e.isDeleted),allFiles=canvas.getFiles();
      const checked=inspectDrawingPacket(packet,native,allFiles);
      if(!checked.matches){
        renderedDrawingRevisionRef.current=null;renderedDrawingElementsRef.current=[];setNativeDrawingSummary(checked.summary);
        throw new Error("Current native scene or measured text dimensions are not confirmed.");
      }
      const files=Object.fromEntries(native.filter(e=>e.type==="image").map(e=>[e.fileId,allFiles[e.fileId]]));
      let contents=serializeAsJSON(native,{viewBackgroundColor:canvas.getAppState().viewBackgroundColor},files,"local");
      if(textProfile&&documentNeedsProfile(native,textProfile)){const doc=JSON.parse(contents);doc.autoPresoTextProfile=textProfile;contents=JSON.stringify(doc);}
      const blob=new Blob([contents],{type:"application/vnd.excalidraw+json"});
      const localURL=URL.createObjectURL(blob),a=document.createElement("a");
      a.href=localURL;a.download="autopreso-revision-"+revision+".excalidraw";a.click();setTimeout(()=>URL.revokeObjectURL(localURL),1000);
      setDocumentNotice("Editable Excalidraw download requested for revision "+revision+". Check your browser downloads.");
    }catch(error){setDocumentNotice("Document not exported. "+error.message);}
  }

  async function exportRenderedDrawing(format){
    const canvas=apiRef.current,packet=drawingSceneRef.current;
    if(renderedExportBusyRef.current||!canvas||!currentDrawingScene(packet)||renderedDrawingRevisionRef.current!==packet.revision||renderedDrawingElementsRef.current!==packet.elements)return;
    renderedExportBusyRef.current=true;setRenderedExportBusy(true);setRenderedExportNotice("");
    try{
      const native=canvas.getSceneElements().filter(e=>!e.isDeleted),allFiles=canvas.getFiles(),checked=inspectDrawingPacket(packet,native,allFiles);
      if(!checked.matches){
        renderedDrawingRevisionRef.current=null;renderedDrawingElementsRef.current=[];setNativeDrawingSummary(checked.summary);
        throw new Error("Current native scene or measured text dimensions are not confirmed.");
      }
      const options=normalizeRenderedExportOptions(renderedOptions),selectedIds=()=>Object.entries(canvas.getAppState().selectedElementIds??{}).filter(([,value])=>value===true).map(([id])=>id);
      const scope=selectRenderedContent(native,selectedIds(),options.scope),selectionIdentity=JSON.stringify(scope.selection);
      const reachable=(elements,source)=>Object.fromEntries(elements.filter(e=>e.type==="image").map(e=>[e.fileId,source[e.fileId]]));
      const files=reachable(scope.elements,allFiles),appearance=renderedExportAppearance(canvas.getAppState(),options);
      const sceneIdentity=JSON.stringify(native),fileIdentity=JSON.stringify(files),appearanceIdentity=JSON.stringify(appearance);
      const current=()=>{
        if(!currentDrawingScene(packet)||apiRef.current!==canvas||renderedDrawingRevisionRef.current!==packet.revision||renderedDrawingElementsRef.current!==packet.elements)return false;
        try{
          const now=canvas.getSceneElements().filter(e=>!e.isDeleted),nowFiles=canvas.getFiles();
          const latest=selectRenderedContent(now,selectedIds(),options.scope);
          return JSON.stringify(now)===sceneIdentity&&JSON.stringify(latest.selection)===selectionIdentity&&JSON.stringify(reachable(latest.elements,nowFiles))===fileIdentity&&JSON.stringify(renderedExportAppearance(canvas.getAppState(),options))===appearanceIdentity&&inspectDrawingPacket(packet,now,nowFiles).matches;
        }catch{return false;}
      };
      const snapshot=structuredClone(scope.elements),exportingFrame=scope.frameId?snapshot.find(e=>e.id===scope.frameId):null;
      const blob=await createRenderedExport({format,native:snapshot,files:structuredClone(files),appearance,current,portableFontFiles:[...portableFontFiles,...portableProfileFonts.filter(f=>!portableFontFiles.some(x=>x.name===f.name))],padding:options.padding,exportingFrame},{exportToBlob,exportToSvg,getCommonBounds,fontSet:document.fonts,fontFamilies:FONT_FAMILY,fontDocument:document,FontFaceClass:FontFace,serializeSvg:svg=>new XMLSerializer().serializeToString(svg)});
      if(!current())throw new Error("Current drawing or export appearance changed (including the selected objects). Retry the current revision.");
      const localURL=URL.createObjectURL(blob),a=document.createElement("a");
      a.href=localURL;a.download="autopreso-revision-"+packet.revision+(options.scope==="whole"?"":"-"+options.scope)+(options.scale===1?"":"-"+options.scale+"x")+"."+format;
      // Preserve the local Blob until the browser can initiate the download.
      // The browser, not the app, owns destination and completion.
      document.body.append(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(localURL),30000);}
      setRenderedExportNotice("Rendered "+format.toUpperCase()+" download requested for revision "+packet.revision+". Check your browser downloads.");
    }catch(error){
      const now=manualProof();
      if(now?.generation===packet.generation&&now.sessionId===packet.sessionId&&now.connectionId===packet.connectionId)setRenderedExportNotice("Rendered export not downloaded. "+error.message);
    }
    finally{renderedExportBusyRef.current=false;setRenderedExportBusy(false);}
  }

  async function submitDrawingBatch(event) {
    event.preventDefault();
    const proof = manualProof();
    if (!proof || inputModeRef.current !== "drawing" || modeRef.current !== "live" ||
        !Number.isInteger(drawingRevisionRef.current) || drawingSubmittingRef.current) return;
    const draft = drawingDraft.trim();
    if (!draft) return;
    let operations;
    try { operations = JSON.parse(draft); }
    catch { setError("Paste a valid JSON array of drawing operations."); return; }
    if (!Array.isArray(operations)) { setError("The drawing batch must be a JSON array."); return; }
    let pending = drawingRequestRef.current;
    if (!pending || pending.draft !== draft || pending.body.generation !== proof.generation || pending.body.sessionId !== proof.sessionId) {
      pending = {draft, body: {...proof, revision: drawingRevisionRef.current, requestId: crypto.randomUUID(), operations}};
      drawingRequestRef.current = pending;
    }
    drawingSubmittingRef.current = true;
    setDrawingSubmitting(true);
    setDrawingNotice("");
    setError("");
    try {
      const res = await fetch("/api/preso/drawing", {
        method: "POST", headers: {"content-type":"application/json"},
        body: JSON.stringify(pending.body),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Drawing submission failed.");
      if (manualProof()?.generation === pending.body.generation && drawingRequestRef.current === pending) {
        setDrawingDraft("");
        drawingRequestRef.current = null;
        setDrawingNotice(body.viewOnly ? (body.duplicate?"View request already accepted; inspect current view.":body.rendered?"View applied to this browser.":body.warning||"Native browser view not confirmed.") : body.duplicate ? "Batch already accepted." : "Drawing batch applied.");
      }
    } catch (error) {
      if (manualProof()?.generation === pending.body.generation && drawingRequestRef.current === pending) {
        setError(error.message + " Review the current revision and edit the draft for a new request, or retry unchanged after an uncertain send.");
      }
    } finally {
      drawingSubmittingRef.current = false;
      setDrawingSubmitting(false);
    }
  }

  async function backToStaging() {
    setError("");
    if (listening) await stopListening();
    try {
      const res = await fetch("/api/preso/back-to-staging", manualPostOptions());
      if (!res.ok) throw new Error(`Back to staging failed (${res.status})`);
      // Server broadcasts mode=staging; the WS handler restores the staged scene.
    } catch (err) {
      setError(err.message);
    }
  }

  function handleResetClick() {
    if (resetting) return;
    if (!resetConfirming) {
      setResetConfirming(true);
      resetConfirmTimerRef.current = setTimeout(
        () => setResetConfirming(false),
        3000,
      );
      return;
    }
    clearTimeout(resetConfirmTimerRef.current);
    setResetConfirming(false);
    resetSession();
  }

  async function resetSession() {
    setResetting(true);
    setError("");
    try {
      if (modeRef.current === "staging") {
        // Staging board lives on the client - just reload the starter content.
        const fresh = convertToExcalidrawElements(STARTER_STAGING_ELEMENTS, {
          regenerateIds: false,
        });
        stagingSceneRef.current = fresh;
        applyScene(fresh);
      } else {
        if (listening) await stopListening();
        clearTimeout(captionTimerRef.current);
        setCaptionText("");
        const res = await fetch("/api/session/reset", manualPostOptions());
        if (!res.ok) throw new Error(`Reset failed (${res.status})`);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setResetting(false);
    }
  }

  // The same exact native/measurement receipt governs rendering and file
  // export; recheck at export against the current packet and renderer.
  function inspectDrawingPacket(packet,native,files){
    const checked=inspectNativeDrawing(packet.elements,native,packet.revision,packet.assets,files,curveLabelsFor(packet.elements));
    const expected=packet.measuredText;
    const ids=Array.isArray(expected)?expected.map(m=>m?.id):[];
    const measurementsMatch=Array.isArray(expected)&&new Set(ids).size===ids.length&&expected.every(m=>typeof m?.id==="string"&&Number.isFinite(m.width)&&m.width>0&&Number.isFinite(m.height)&&m.height>0&&
      native.some(e=>e.id===m.id&&e.type==="text"&&!e.containerId&&Math.abs(e.width-m.width)<0.01&&Math.abs(e.height-m.height)<0.01));
    // Existing line-layout imports need their native renderer's actual
    // wrapped height confirmed even on later non-measured moves/reconnect.
    const fixedMatch=packet.elements.filter(e=>e.type==="text"&&e.fixedWidth!==undefined).every(e=>{
      const n=native.find(x=>x.id===e.id),[fresh]=projectNativeDrawing([e],convertToExcalidrawElements,restoreElements);
      return n&&fresh&&n.autoResize===false&&fresh.autoResize===false&&n.originalText===e.text&&fresh.originalText===e.text&&
        n.text===e.wrappedText&&fresh.text===e.wrappedText&&Math.abs(n.width-fresh.width)<.01&&Math.abs(n.height-fresh.height)<.01;
    });
    const sourceCurves=packet.sourceCurveLabels??[];
    const sourceCurvesMatch=Array.isArray(sourceCurves)&&new Set(sourceCurves.map(m=>m.id)).size===sourceCurves.length&&sourceCurves.every(m=>{
      const arrow=native.find(e=>e.id===m.id&&e.type==="arrow"),label=native.find(e=>e.id===m.labelId&&e.containerId===m.id);
      return arrow&&label&&arrow.seed===m.seed&&["x","y","width","height"].every(k=>Number.isFinite(m[k])&&Math.abs(m[k]-label[k])<.01);
    });
    const freshMetricsMatch=standaloneNativeMetricsMatch(packet.elements,native,es=>projectNativeDrawing(es,convertToExcalidrawElements,restoreElements));
    const matches=checked.matches&&measurementsMatch&&fixedMatch&&sourceCurvesMatch&&freshMetricsMatch;
    return {matches,summary:{...checked.summary,matches,...(!freshMetricsMatch?{nativeTextMetricsMatched:false}:{}),measuredText:{ids,matches:measurementsMatch},...(packet.elements.some(e=>e.fixedWidth!==undefined)?{fixedTextMatched:fixedMatch}:{}),...(sourceCurves.length?{sourceCurveLabelsMatched:sourceCurvesMatch}:{})}};
  }

  function applyScene(elements, { recenter = false,drawingPacket=null } = {}) {
    const excalidrawAPI = apiRef.current;
    if (!excalidrawAPI || !Array.isArray(elements)) return;
    const looksNative =
      elements.length > 0 &&
      elements[0] &&
      typeof elements[0].versionNonce === "number";
    // CRITICAL: regenerateIds: false. Excalidraw's default is to throw away
    // user-provided ids and assign fresh nanoids. The agent references its
    // elements by stable ids (e.g. "openai-card") in whiteboard_viewport's
    // focus_ids; if we let Excalidraw rewrite them, the frontend's
    // scene.filter(el => focusIds.includes(el.id)) finds nothing and
    // scrollToContent silently fits the full canvas instead.
    const drawingLive=inputModeRef.current==="drawing"&&modeRef.current==="live";
    if(drawingLive&&(looksNative||!currentDrawingScene(drawingPacket)))return;
    let renderable;
    try{
      renderable = drawingLive
        ? projectNativeDrawing(elements,convertToExcalidrawElements,restoreElements)
        : looksNative
        ? elements
        : convertToExcalidrawElements(elements, { regenerateIds: false });
    }catch(error){
      if(!drawingLive)throw error;
      // Preserve the last known visible native scene on a failed candidate
      // projection. It is not a render receipt for the newer server revision.
      renderedDrawingRevisionRef.current=null;
      renderedDrawingElementsRef.current=[];
      setNativeDrawingSummary({revision:drawingPacket.revision,matches:false,error:"Native drawing projection not confirmed; previous visible scene retained."});
      setDrawingNotice("Native drawing projection not confirmed. Inspect the current drawing revision.");
      return;
    }
    if(drawingLive){
      // Freeze scalar native projection before updateScene can mutate it.
      projectedCurveLabelsRef.current={elements,geometry:captureCurveLabelGeometry(elements,renderable)};
      // View preferences stay browser-local across ordinary scene revisions.
      // Preserve only selection IDs still present; never infer an edit target.
      const appState=drawingViewResetRef.current
        ? {viewBackgroundColor:"#fffdf8",theme:"light",gridModeEnabled:false,zoom:{value:1},scrollX:0,scrollY:0,selectedElementIds:{},selectedGroupIds:{}}
        : {selectedElementIds:Object.fromEntries(Object.entries(excalidrawAPI.getAppState().selectedElementIds??{}).filter(([id,value])=>value===true&&renderable.some(e=>e.id===id&&!e.containerId))),selectedGroupIds:{}};
      drawingViewResetRef.current=false;
      const existing=excalidrawAPI.getFiles();
      const assets=Object.values(drawingPacket.assets).filter(a=>existing[a.id]?.dataURL!==a.dataURL).map(({id,mimeType,dataURL,created})=>({id,mimeType,dataURL,created}));
      if(assets.length)excalidrawAPI.addFiles(assets);
      excalidrawAPI.updateScene({elements:renderable,appState,captureUpdate:CaptureUpdateAction.NEVER});
    }else excalidrawAPI.updateScene({elements:renderable,appState:{viewBackgroundColor:"#fffdf8"}});
    if (recenter && renderable.length > 0 && (!drawingLive||!drawingViewportEstablishedRef.current)) {
      // Defer so updateScene's commit is flushed before scrollToContent measures bounds.
      requestAnimationFrame(()=>{
        if(drawingLive){
          if(!currentDrawingScene(drawingPacket)||apiRef.current!==excalidrawAPI||drawingViewportEstablishedRef.current)return;
          drawingViewportEstablishedRef.current=true;
        }
        excalidrawAPI.scrollToContent(undefined,{animate:false});
      });
    }
    if (drawingLive) {
      // Verify the original renderer's native objects and binding metadata
      // after conversion, without taking a screenshot or sending canvas data.
      const revision = drawingPacket.revision;
      requestAnimationFrame(() => {
        if (!currentDrawingScene(drawingPacket)||apiRef.current!==excalidrawAPI) return;
        const native = excalidrawAPI.getSceneElements().filter((element) => !element.isDeleted);
        const {matches,summary}=inspectDrawingPacket(drawingPacket,native,excalidrawAPI.getFiles());
        renderedDrawingRevisionRef.current=matches?revision:null;
        renderedDrawingElementsRef.current=matches?elements:[];
        setNativeDrawingSummary(summary);
        if (localControlAllowedRef.current && currentDrawingScene(drawingPacket) && matches && Number.isInteger(revision)) wsRef.current.send(JSON.stringify({type:"local-control:rendered",generation:drawingPacket.generation,sessionId:drawingPacket.sessionId,revision}));
      });
    } else if(inputModeRef.current!=="drawing") scheduleWhiteboardScreenshot();
  }

  async function measureDrawingText(message){
    const proof=manualProof(),api=apiRef.current;
    const isCurrent=()=>{const p=manualProof();return !!p&&p.connectionId===proof?.connectionId&&p.generation===message.generation&&p.sessionId===message.sessionId&&
      modeRef.current==="live"&&drawingRevisionRef.current===message.revision&&renderedDrawingRevisionRef.current===message.revision&&Date.now()<=message.expiresAt&&
      (!message.enrollmentId||localControlInfoRef.current?.enrollmentId===message.enrollmentId);};
    const report=(metrics,layouts,releases)=>{if(isCurrent())wsRef.current.send(JSON.stringify({type:"drawing-text:measured",generation:message.generation,sessionId:message.sessionId,revision:message.revision,requestId:message.requestId,measureId:message.measureId,metrics,...(layouts?{layouts}:{}),...(releases?.length?{releases}:{})}));};
    if(!api||!isCurrent())return;
    try{
      // Never load a new font or infer metrics in the server. The actual
      // renderer's glyph-specific readiness and public conversion must agree
      // with the currently rendered standalone native text dimensions.
      await document.fonts.ready;
      if(!isCurrent())return;
      const native=api.getSceneElements().filter(e=>!e.isDeleted),semantic=renderedDrawingElementsRef.current,packet=drawingSceneRef.current;
      if(!currentDrawingScene(packet)||apiRef.current!==api||!inspectDrawingPacket(packet,native,api.getFiles()).matches){report(null);return;}
      const prospective=message.prospective??[];
      if(!Array.isArray(prospective)||new Set(prospective.map(m=>m?.id)).size!==prospective.length||
         prospective.some(m=>!message.ids.includes(m?.id)||!Number.isFinite(m.fontSize)||m.fontSize<12||m.fontSize>64||
           !Number.isInteger(m.fontFamily)||typeof m.text!=="string"||!["left","center","right"].includes(m.textAlign)||
           m.cloneId!==undefined&&(typeof m.cloneId!=="string"||m.cloneId===m.id||!Number.isFinite(m.x)||!Number.isFinite(m.y))))throw new Error("Invalid prospective text measurement.");
      const metrics=message.ids.map(id=>{
        const n=native.find(e=>e.id===id&&e.type==="text"&&!e.containerId),s=semantic.find(e=>e.id===id&&e.type==="text");
        if(!n||!s)throw new Error("Missing native standalone text.");
        const family=Object.keys(FONT_FAMILY).find(k=>FONT_FAMILY[k]===n.fontFamily);
        if(!family||!document.fonts.check(`${n.fontSize}px \"${family}\"`,n.text))throw new Error("Native text font not confirmed ready.");
        if(s.fixedWidth!==undefined&&containsIndicText(s.text)&&!qualifiedWrapFonts(document.fonts,family,n.fontSize,s.text))throw new Error("Native Hindi/Telugu font is not confirmed ready.");
        const [fresh]=projectNativeDrawing([s],convertToExcalidrawElements,restoreElements);
        if(!fresh||Math.abs(n.width-fresh.width)>=0.01||Math.abs(n.height-fresh.height)>=0.01)throw new Error("Native dimensions changed since rendering.");
        const target=prospective.find(m=>m.id===id);
        let targetDimensions;
        if(target){
          // Explicit font operations remain integer-only. A content-only edit
          // may retain a previously admitted native-derived fractional size.
          if(!Number.isInteger(target.fontSize)&&target.fontSize!==s.fontSize)throw new Error("Prospective fractional font size must retain the admitted native size.");
          const nextFamily=Object.keys(FONT_FAMILY).find(k=>FONT_FAMILY[k]===target.fontFamily);
          if(!nextFamily||!document.fonts.check(`${target.fontSize}px "${nextFamily}"`,target.text))throw new Error("Prospective native text font not ready.");
          // Pure conversion of the admitted semantic descriptor, not a
          // temporary displayed scene or a server-side width estimate.
          const [candidate]=projectNativeDrawing([{...s,id:target.cloneId??s.id,x:target.x??s.x,y:target.y??s.y,
            text:target.text,fontSize:target.fontSize,fontFamily:target.fontFamily,textAlign:target.textAlign}],convertToExcalidrawElements,restoreElements);
          if(!candidate||candidate.type!=="text"||candidate.id!==(target.cloneId??id)||!Number.isFinite(candidate.width)||!Number.isFinite(candidate.height)||candidate.width<=0||candidate.height<=0||candidate.fontSize!==target.fontSize||candidate.fontFamily!==target.fontFamily||candidate.textAlign!==target.textAlign||candidate.originalText!==target.text)
            throw new Error("Prospective native text dimensions not observed.");
          if(target.cloneId&&(Math.abs(candidate.x-target.x)>.01||Math.abs(candidate.y-target.y)>.01||
             Math.abs((candidate.angle??0)-(s.angle??0))>.001||
             s.fixedWidth!==undefined&&(candidate.autoResize!==false||candidate.text!==s.wrappedText||Math.abs(candidate.width-s.fixedWidth)>.01)))
            throw new Error("Remapped native clone geometry does not agree with the source.");
          targetDimensions={width:candidate.width,height:candidate.height,...(target.cloneId?{cloneId:target.cloneId}:{})};
        }
        return {id:n.id,width:n.width,height:n.height,...(target?{prospective:targetDimensions}:{})};
      });
      const layouts=(message.layouts??[]).map(request=>observeFixedTextLayout(request,convertToExcalidrawElements,restoreElements,document.fonts,FONT_FAMILY));
      const releases=(message.releases??[]).map(request=>{
        // Read the CURRENT verified native bound label, then observe the
        // standalone original text dimensions without modifying the canvas.
        const n=native.find(e=>e.type==="text"&&e.id===request.labelId&&e.containerId===request.containerId),d=request.descriptor;
        if(!n||!d||d.type!=="text"||d.id!==request.id||n.originalText!==d.text||
           n.fontFamily!==d.fontFamily||n.fontSize!==d.fontSize||n.textAlign!==d.textAlign||
           n.strokeColor!==d.strokeColor||n.opacity!==d.opacity||Math.abs((n.angle??0)-(d.angle??0))>.001||
           !Number.isFinite(n.x)||!Number.isFinite(n.y))throw new Error("Current native bound label differs from the admitted text.");
        const family=Object.keys(FONT_FAMILY).find(k=>FONT_FAMILY[k]===d.fontFamily);
        if(!family||!document.fonts.check(`${d.fontSize}px "${family}"`,d.text))throw new Error("Native label font is not ready.");
        const [candidate]=projectNativeDrawing([{...d,x:n.x,y:n.y}],convertToExcalidrawElements,restoreElements);
        if(!candidate||candidate.id!==d.id||candidate.type!=="text"||candidate.containerId||candidate.text!==d.text||
           !Number.isFinite(candidate.width)||!Number.isFinite(candidate.height)||candidate.width<=0||candidate.height<=0)
          throw new Error("Native released text dimensions were not observed.");
        return {id:request.id,containerId:request.containerId,labelId:request.labelId,x:n.x,y:n.y,width:candidate.width,height:candidate.height};
      });
      report(metrics,layouts,releases);
    }catch{report(null);}
  }
  async function measureCandidateText(message){
    const proof=manualProof(),api=apiRef.current;
    const isCurrent=()=>{const p=manualProof();return !!p&&p.connectionId===proof?.connectionId&&p.generation===message.generation&&p.sessionId===message.sessionId&&
      modeRef.current==="live"&&drawingRevisionRef.current===message.revision&&renderedDrawingRevisionRef.current===message.revision&&Date.now()<=message.expiresAt;};
    const report=metrics=>{if(isCurrent())wsRef.current.send(JSON.stringify({type:"drawing-document:text-measured",generation:message.generation,sessionId:message.sessionId,revision:message.revision,requestId:message.requestId,measureId:message.measureId,metrics}));};
    if(!api||!isCurrent())return;
    try{
      await document.fonts.ready;
      if(!isCurrent())return;
      const packet=drawingSceneRef.current;
      if(apiRef.current!==api||!currentDrawingScene(packet)||!inspectDrawingPacket(packet,api.getSceneElements().filter(e=>!e.isDeleted),api.getFiles()).matches){report(null);return;}
      if(!Array.isArray(message.descriptors)||message.descriptors.length>128||new Set(message.descriptors.map(d=>d.id)).size!==message.descriptors.length)throw new Error("Invalid candidate descriptors.");
      const metrics=message.descriptors.map(d=>{
        if(d.type!=="text"||Object.hasOwn(d,"width")||Object.hasOwn(d,"height")||Object.hasOwn(d,"boundElements"))throw new Error("Unsupported candidate text descriptor.");
        const family=Object.keys(FONT_FAMILY).find(k=>FONT_FAMILY[k]===d.fontFamily);
        if(!family||!document.fonts.check(`${d.fontSize}px "${family}"`,d.text))throw new Error("Candidate font not confirmed ready.");
        if(d.fixedWidth!==undefined&&containsIndicText(d.text)){
          const layout=observeFixedTextLayout(d,convertToExcalidrawElements,restoreElements,document.fonts,FONT_FAMILY);
          if(layout.wrappedText!==d.wrappedText)throw new Error("Current native Hindi/Telugu line layout is not confirmed.");
        }
        const [candidate]=projectNativeDrawing([d],convertToExcalidrawElements,restoreElements);
        if(!candidate||candidate.id!==d.id||candidate.type!=="text"||!(candidate.width>0)||!(candidate.height>0)||!Number.isFinite(candidate.width)||!Number.isFinite(candidate.height))throw new Error("Candidate dimensions not observed.");
        if(d.fixedWidth!==undefined&&(candidate.autoResize!==false||Math.abs(candidate.width-d.fixedWidth)>.01||candidate.originalText!==d.text||candidate.text!==d.wrappedText))throw new Error("Candidate fixed-width native layout not observed.");
        return {id:d.id,width:candidate.width,height:candidate.height};
      });
      report(metrics);
    }catch{report(null);}
  }
  function applyDrawingView(message){
    const proof=manualProof(),api=apiRef.current;
    const isCurrent=()=>{const p=manualProof();return !!p&&p.connectionId===proof?.connectionId&&p.generation===message.generation&&p.sessionId===message.sessionId&&
      modeRef.current==="live"&&drawingRevisionRef.current===message.revision&&renderedDrawingRevisionRef.current===message.revision&&Date.now()<=message.expiresAt&&
      (!message.enrollmentId||localControlInfoRef.current?.enrollmentId===message.enrollmentId);};
    const report=(rendered,summary=null)=>{if(!isCurrent())return;setNativeViewSummary({revision:message.revision,requestId:message.requestId,rendered,...summary});
      wsRef.current.send(JSON.stringify({type:"drawing-view:rendered",generation:message.generation,sessionId:message.sessionId,revision:message.revision,requestId:message.requestId,rendered}));};
    if(!api||!isCurrent())return;
    let view;
    try{
      view=prepareNativeView(api,message.operation,{getCommonBounds,zoomToFitBounds,CaptureUpdateAction});
      // Explicit viewport intent, even before the first document edit, owns
      // the local viewport. Do not overwrite it with the delayed default
      // first-draw centering; color/theme/grid/selection alone do not own it.
      if(message.operation.type==="fit_view"||["scrollX","scrollY","zoom"].some(key=>Object.hasOwn(message.operation,key)))drawingViewportEstablishedRef.current=true;
      view.run();
    }
    catch{report(false);return;}
    let frames=0;
    const verify=()=>{
      if(!isCurrent())return;
      const observed=viewSnapshot(api.getAppState());
      const unchanged=inspectNativeDrawing(renderedDrawingElementsRef.current,api.getSceneElements().filter(e=>!e.isDeleted),message.revision,drawingAssetsRef.current,api.getFiles(),curveLabelsFor(renderedDrawingElementsRef.current)).matches;
      if(unchanged&&view.check(observed))report(true,{...observed,...(view.fitIds?{fitIds:view.fitIds,bounds:view.bounds}:{})});
      else if(++frames<8)requestAnimationFrame(verify);
      else report(false,observed);
    };
    requestAnimationFrame(verify);
  }

  function applyWhiteboardViewportCommand(command) {
    const excalidrawAPI = apiRef.current;
    if (!excalidrawAPI) return;

    const action = command.action;
    if (action === "scroll_to_content") {
      const focusIds = Array.isArray(command.focus_ids)
        ? command.focus_ids
        : null;
      let target;
      if (focusIds && focusIds.length > 0) {
        const scene = excalidrawAPI.getSceneElements();
        const matched = scene.filter((el) => focusIds.includes(el.id));
        if (matched.length > 0) target = matched;
      }
      excalidrawAPI.scrollToContent(target, { animate: true });
    }
    if (action === "set_zoom") {
      setWhiteboardZoom(command.zoom);
    }
    if (action === "zoom_in") {
      setWhiteboardZoom(currentWhiteboardZoom() * 1.2);
    }
    if (action === "zoom_out") {
      setWhiteboardZoom(currentWhiteboardZoom() / 1.2);
    }
    if (action === "reset_zoom") {
      setWhiteboardZoom(1);
    }
    scheduleWhiteboardScreenshot();
  }

  function currentWhiteboardZoom() {
    return apiRef.current?.getAppState().zoom?.value ?? 1;
  }

  function setWhiteboardZoom(zoom) {
    const zoomValue = Math.min(3, Math.max(0.1, Number(zoom) || 1));
    apiRef.current?.updateScene({ appState: { zoom: { value: zoomValue } } });
  }

  function scheduleWhiteboardScreenshot() {
    clearTimeout(screenshotTimerRef.current);
    screenshotTimerRef.current = setTimeout(sendWhiteboardScreenshot, 500);
  }

  async function sendWhiteboardScreenshot() {
    if (modeRef.current !== "live" || inputModeRef.current === "drawing") return;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      const dataUrl = await captureCanvasDataUrl();
      if (!dataUrl) return;
      ws.send(
        JSON.stringify({ type: "whiteboard:screenshot", image: dataUrl }),
      );
    } catch (error) {
      console.warn("Failed to export whiteboard screenshot:", error);
    }
  }

  async function captureCanvasDataUrl() {
    const canvas = document.querySelector("canvas.excalidraw__canvas.static");
    if (!canvas) return null;
    const blob = await canvasToBlob(canvas);
    const downscaled = await downscaleBlobByHalf(blob);
    return await blobToDataUrl(downscaled);
  }

  async function captureStagingSceneAsImage(excalidrawAPI, elements) {
    if (!Array.isArray(elements) || elements.length === 0) {
      // Empty staging - no scene to render. Skip the image entirely; the
      // server's primer already drops the image part when this is falsy.
      return null;
    }
    try {
      const appState = excalidrawAPI.getAppState();
      const files = excalidrawAPI.getFiles?.() ?? {};
      const blob = await exportToBlob({
        elements,
        appState: {
          ...appState,
          exportBackground: true,
          viewBackgroundColor: "#fffdf8",
        },
        files,
        mimeType: "image/png",
      });
      const downscaled = await downscaleBlobByHalf(blob);
      return await blobToDataUrl(downscaled);
    } catch (error) {
      console.warn(
        "Failed to export staging scene, falling back to viewport canvas:",
        error,
      );
      return captureCanvasDataUrl();
    }
  }

  const isLive = mode === "live";
  const micState = micError ? "error" : listening ? "active" : "idle";
  const agentState = agentError
    ? "error"
    : agentStatus === "thinking"
      ? "active"
      : "idle";
  const sttState = sttError ? "error" : listening ? "active" : "idle";
  const agentLabel = settings ? agentModelLabel(settings) : "loading...";
  const sttLabel = settings ? sttModelLabel(settings) : transcriptionEngine;
  const micLabel = mic.label || "System default";

  return React.createElement(
    "main",
    {
      className: `shell mode-${mode}${panelHidden ? " panel-hidden" : ""}`,
      ref: shellRef,
    },
    React.createElement(
      "section",
      { className: "canvas-wrap", ref: canvasWrapRef },
      React.createElement(
        "button",
        {
          type: "button",
          className: "panel-toggle",
          onClick: () => setPanelHidden((v) => !v),
          title: panelHidden ? "Show settings panel" : "Hide settings panel",
          "aria-label": panelHidden
            ? "Show settings panel"
            : "Hide settings panel",
          "aria-expanded": !panelHidden,
        },
        React.createElement(
          "span",
          { className: "panel-toggle-icon", "aria-hidden": "true" },
          panelHidden ? "‹" : "›",
        ),
      ),
      React.createElement(Excalidraw, {
        excalidrawAPI: setApi,
        initialData: {
          elements: convertToExcalidrawElements(STARTER_STAGING_ELEMENTS, {
            regenerateIds: false,
          }),
          appState: { viewBackgroundColor: "#fffdf8" },
        },
        onChange: handleExcalidrawChange,
        ...(inputMode === "drawing" ? {viewModeEnabled: true} : {}),
      }),
      React.createElement(
        "div",
        {
          className: `stage-overlay ${(captionText || listening) && isLive ? "visible" : ""}`,
          "aria-hidden": "true",
        },
        captionText
          ? React.createElement(
              "div",
              {
                className: "caption-pill",
                role: "status",
                "aria-live": "polite",
              },
              truncateCaption(captionText),
            )
          : null,
        React.createElement(Waveform, { analyser, active: listening }),
      ),
    ),
    React.createElement(
      "aside",
      { className: "panel" },
      React.createElement(
        "div",
        { className: "brand" },
        React.createElement(
          "div",
          { className: "brand-row" },
          React.createElement("h1", null, "Auto Preso"),
          React.createElement(
            "div",
            {
              className: `mode-toggle mode-toggle-${mode}`,
              role: "group",
              "aria-label": "Mode",
            },
            React.createElement(
              "button",
              {
                type: "button",
                className: `mode-toggle-option ${mode === "staging" ? "active" : ""}`,
                onClick: () => {
                  if (mode !== "staging") backToStaging();
                },
                disabled: presoStarting || inputMode === "loading" || ((inputMode === "text" || inputMode === "drawing") && !manualReady),
                title: "Staging mode",
                "aria-pressed": mode === "staging",
              },
              "Staging",
            ),
            React.createElement(
              "button",
              {
                type: "button",
                className: `mode-toggle-option ${mode === "live" ? "active" : ""}`,
                onClick: () => {
                  if (mode !== "live") startPreso();
                },
                disabled: !api || presoStarting || inputMode === "loading" || ((inputMode === "text" || inputMode === "drawing") && !manualReady),
                title: presoStarting ? "Starting..." : "Preso mode",
                "aria-pressed": mode === "live",
              },
              presoStarting && mode === "staging" ? "..." : "Preso",
            ),
          ),
        ),
        React.createElement(
          "p",
          null,
          mode === "staging"
            ? "Drop keywords, diagrams, or images on the canvas. They will be used as reference during the preso."
            : inputMode === "text"
              ? "Paste an explicit transcript turn. The configured agent updates the whiteboard."
              : "Just talk through your ideas. Let the agent whiteboard for you.",
        ),
      ),
      React.createElement(
        "div",
        { className: "controls" },
        mode === "staging"
          ? React.createElement(
              "button",
              {
                className: "start-preso",
                onClick: startPreso,
                disabled: !api || presoStarting || inputMode === "loading" || ((inputMode === "text" || inputMode === "drawing") && !manualReady),
              },
              presoStarting ? "Starting..." : "Start Preso →",
            )
          : null,
        isLive && inputMode === "drawing"
          ? React.createElement("form", {className:"agent-instructions", onSubmit: submitDrawingBatch},
              React.createElement("label", {className:"agent-instructions-label", htmlFor:"drawing-batch-input"}, "Drawing operations (JSON array)"),
              React.createElement("textarea", {
                id:"drawing-batch-input", className:"agent-instructions-input", rows:7, maxLength:32768,
                value:drawingDraft, disabled:drawingSubmitting,
                onChange:(event)=>setDrawingDraft(event.target.value),
                placeholder:'[{"type":"add_box","id":"a","label":"Example","x":0,"y":0,"width":180,"height":80}]',
              }),
              React.createElement("button", {type:"submit", disabled:!manualReady || drawingSubmitting || !drawingDraft.trim() || !Number.isInteger(drawingRevision)}, drawingSubmitting ? "Applying..." : "Apply drawing batch"),
              React.createElement("p", {className:"agent-instructions-hint", role:"status"}, drawingNotice || "No downstream agent or STT. All live edits use bounded drawing batches."),
              localControlAllowed ? React.createElement("section",null,
                React.createElement("p",null,"Allow same-Windows-user local commands only for this connected presentation. Disable to revoke."),
                React.createElement("button",{type:"button",disabled:!manualReady,onClick:toggleLocalControl},localControlInfo ? "Disable local command control" : "Enable local command control"),
                React.createElement("pre",{id:"local-control-info",style:{whiteSpace:"pre-wrap"}},localControlInfo ? JSON.stringify({directory:localControlInfo.directory,enrollmentId:localControlInfo.enrollmentId,revision:drawingRevision},null,2) : "Local control disabled")
              ) : null,
              React.createElement("section",null,
                React.createElement("label",{htmlFor:"local-image-file"},"Choose local PNG/JPEG"),
                React.createElement("input",{id:"local-image-file",type:"file",accept:"image/png,image/jpeg",disabled:insertingImage||Boolean(imagePending)||Boolean(documentPending)||documentBusy,onChange:e=>{if(!imagePendingRef.current)setSelectedImage(e.target.files?.[0]??null);e.target.value="";}}),
                selectedImage?React.createElement("span",null,"Selected: "+selectedImage.name):null,
                React.createElement("button",{id:"insert-local-image",type:"button",disabled:!selectedImage||!manualReady||insertingImage||Boolean(imagePending)||Boolean(documentPending)||documentBusy,onClick:insertSelectedImage},insertingImage?"Working...":"Insert selected image"),
                imagePending?React.createElement(React.Fragment,null,
                  React.createElement("p",{id:"image-pending-ref"},"Pending "+imagePending.requestId+" at revision "+imagePending.revision),
                  React.createElement("button",{id:"check-image-outcome",type:"button",disabled:!manualReady||insertingImage,onClick:checkImageOutcome},"Check image outcome"),
                  imageBodyRef.current?React.createElement("button",{id:"retry-image-outcome",type:"button",disabled:!manualReady||insertingImage,onClick:retryPendingImage},"Retry same submission"):null):null,
                React.createElement("p",{id:"image-notice",role:"status"},imageNotice)),
              React.createElement("section",null,
                React.createElement("button",{id:"export-editable-document",type:"button",disabled:!manualReady||nativeDrawingSummary?.matches!==true||nativeDrawingSummary?.revision!==drawingRevision||documentBusy||Boolean(documentPending),onClick:exportEditableDocument},"Download editable .excalidraw"),
                React.createElement("label",{htmlFor:"local-document-file"},"Choose local .excalidraw"),
                React.createElement("input",{id:"local-document-file",type:"file",accept:".excalidraw,application/vnd.excalidraw+json",disabled:documentBusy||Boolean(documentPending)||Boolean(imagePending),onChange:e=>{if(!documentPendingRef.current){setDocumentFile(e.target.files?.[0]??null);setDocumentStage(null);}e.target.value="";}}),
                documentFile?React.createElement("span",null,"Selected: "+documentFile.name):null,
                React.createElement("button",{id:"preview-local-document",type:"button",disabled:!documentFile||!manualReady||documentBusy||Boolean(documentPending)||Boolean(imagePending),onClick:previewDocument},"Preview document"),
                documentStage&&!documentPending?React.createElement(React.Fragment,null,
                  React.createElement("pre",{id:"document-preview",style:{whiteSpace:"pre-wrap"}},JSON.stringify(documentStage,null,2)),
                  React.createElement("button",{id:"merge-local-document",type:"button",disabled:documentBusy||Boolean(imagePending)||documentStage.revision!==drawingRevision||!documentStage.merge.ready,onClick:()=>confirmDocument("merge")},"Confirm merge"),
                  React.createElement("button",{id:"replace-local-document",type:"button",disabled:documentBusy||Boolean(imagePending)||documentStage.revision!==drawingRevision||!documentStage.replace.ready,onClick:()=>confirmDocument("replace")},"Confirm replace entire scene (undo available)"),
                  React.createElement("button",{type:"button",disabled:documentBusy,onClick:discardDocumentPreview},"Discard preview")):null,
                documentPending?React.createElement(React.Fragment,null,
                  React.createElement("p",{id:"document-pending-ref"},"Pending "+documentPending.requestId+" at revision "+documentPending.revision),
                  React.createElement("button",{id:"check-document-outcome",type:"button",disabled:!manualReady||documentBusy,onClick:checkDocumentOutcome},"Check document outcome"),
                  documentBodyRef.current?React.createElement("button",{id:"retry-document-outcome",type:"button",disabled:!manualReady||documentBusy,onClick:retryDocument},"Retry same confirmation"):null):null,
                React.createElement("p",{id:"document-notice",role:"status"},documentNotice)),
              React.createElement("section",null,
                React.createElement("label",{htmlFor:"rendered-export-scope"},"Rendered export scope"),
                React.createElement("select",{id:"rendered-export-scope",value:renderedOptions.scope,disabled:renderedExportBusy,onChange:e=>setRenderedOptions(p=>({...p,scope:e.target.value}))},
                  React.createElement("option",{value:"whole"},"Whole drawing"),React.createElement("option",{value:"selected"},"Selected objects"),React.createElement("option",{value:"frame"},"Selected frame's owned contents")),
                React.createElement("label",{htmlFor:"rendered-export-scale"},"Scale"),
                React.createElement("select",{id:"rendered-export-scale",value:renderedOptions.scale,disabled:renderedExportBusy,onChange:e=>setRenderedOptions(p=>({...p,scale:Number(e.target.value)}))},...[1,2,3].map(n=>React.createElement("option",{key:n,value:n},n+"x"))),
                React.createElement("label",{htmlFor:"rendered-export-padding"},"Padding (native pixels)"),
                React.createElement("input",{id:"rendered-export-padding",type:"number",min:0,max:MAX_RENDERED_SIDE/2,step:1,value:renderedOptions.scope==="frame"?0:renderedOptions.padding,disabled:renderedExportBusy||renderedOptions.scope==="frame",onChange:e=>setRenderedOptions(p=>({...p,padding:Number(e.target.value)}))}),
                React.createElement("label",{htmlFor:"rendered-export-background"},"Include background"),
                React.createElement("input",{id:"rendered-export-background",type:"checkbox",checked:renderedOptions.background,disabled:renderedExportBusy,onChange:e=>setRenderedOptions(p=>({...p,background:e.target.checked}))}),
                ...[["enabled","Frames"],["outline","Frame outlines"],["name","Frame names"],["clip","Frame clipping"]].flatMap(([key,title])=>[
                  React.createElement("label",{key:key+"-label",htmlFor:"rendered-export-frame-"+key},title),
                  React.createElement("select",{key,id:"rendered-export-frame-"+key,value:renderedOptions.frame[key]===undefined?"current":String(renderedOptions.frame[key]),disabled:renderedExportBusy||renderedOptions.scope==="frame",onChange:e=>{const v=e.target.value;setRenderedOptions(p=>{const frame={...p.frame};if(v==="current")delete frame[key];else frame[key]=v==="true";return {...p,frame};});}},
                    React.createElement("option",{value:"current"},"Current view"),React.createElement("option",{value:"true"},"On"),React.createElement("option",{value:"false"},"Off"))]),
                renderedOptions.scope==="frame"?React.createElement("p",null,"Select exactly one frame. Export is limited to its owned contents at native frame bounds, without frame title/outline or padding; unrelated overlapping objects are excluded."):null,
                React.createElement("button",{id:"export-rendered-png",type:"button",disabled:!manualReady||nativeDrawingSummary?.matches!==true||nativeDrawingSummary?.revision!==drawingRevision||renderedExportBusy||documentBusy||Boolean(documentPending)||insertingImage||Boolean(imagePending),onClick:()=>exportRenderedDrawing("png")},"Download rendered PNG"),
                React.createElement("button",{id:"export-rendered-svg",type:"button",disabled:!manualReady||nativeDrawingSummary?.matches!==true||nativeDrawingSummary?.revision!==drawingRevision||renderedExportBusy||documentBusy||Boolean(documentPending)||insertingImage||Boolean(imagePending),onClick:()=>exportRenderedDrawing("svg")},"Download portable SVG"),
                textProfile?React.createElement("small",{id:"indic-native-profile"},textProfile===PORTABLE_INDIC_TAMIL_PROFILE?"Portable Indic v2: Hindi, Telugu and Tamil use the same licensed Noto faces for drawing and export.":"Portable Indic: this presentation draws and exports Hindi and Telugu using the same licensed Noto faces."):null,
                React.createElement("label",{htmlFor:"portable-svg-fonts"},"Optional: choose local TTF/OTF or exact pinned native WOFF2 fonts you are authorized to embed to preserve SVG text"),
                React.createElement("input",{id:"portable-svg-fonts",type:"file",accept:".ttf,.otf,.woff2",multiple:true,disabled:renderedExportBusy,onChange:e=>{setPortableFontFiles(Array.from(e.target.files??[]));e.target.value="";}}),
                portableFontFiles.length?React.createElement("span",null,portableFontFiles.map(f=>f.name).join(", ")):null,
                React.createElement("p",{id:"rendered-export-notice",role:"status"},renderedExportNotice)),
              React.createElement("pre", {id:"drawing-scene", style:{whiteSpace:"pre-wrap"}}, JSON.stringify({sessionId:textSessionId,revision:drawingRevision,history:drawingHistory,elements:drawingScene?.elements??[]},null,2)),
              React.createElement("details", null, React.createElement("summary", null, "Rendered native scene"), React.createElement("pre", {id:"native-drawing-summary",style:{whiteSpace:"pre-wrap"}}, JSON.stringify(nativeDrawingSummary,null,2))),
              React.createElement("details", null, React.createElement("summary", null, "Last verified browser view"), React.createElement("pre", {id:"native-view-summary",style:{whiteSpace:"pre-wrap"}}, JSON.stringify(nativeViewSummary,null,2))),
            )
          : null,
        isLive && inputMode === "text"
          ? React.createElement(
              "form",
              { className: "agent-instructions", onSubmit: submitTextTurn },
              React.createElement("label", { className: "agent-instructions-label", htmlFor: "text-turn-input" }, "Transcript turn"),
              React.createElement("textarea", {
                id: "text-turn-input",
                className: "agent-instructions-input",
                rows: 4, maxLength: 8192,
                value: textDraft,
                disabled: textSubmitting,
                onChange: (event) => setTextDraft(event.target.value),
                placeholder: "Paste one Dots transcript turn here.",
              }),
              React.createElement("button", {
                type: "submit",
                disabled: !manualReady || textSubmitting || !textDraft.trim() ||
                  !Number.isInteger(textSessionId) ||
                  agentStatus === "thinking" || warmupState.state === "running",
              }, textSubmitting ? "Submitting..." : "Submit transcript"),
              React.createElement("p", { className: "agent-instructions-hint", role: "status" },
                textNotice || "Microphone and STT are disabled. Only explicitly submitted text is sent to your configured agent."),
              React.createElement("button", {
                type: "button",
                className: "fullscreen-toggle",
                onClick: toggleFullscreen,
                "aria-label": isFullscreen ? "Exit fullscreen" : "Enter fullscreen",
              }, fullscreenIcon(isFullscreen)),
            )
          : null,
        isLive && inputMode === "audio"
          ? React.createElement(
              "div",
              { className: "listen-controls" },
              React.createElement(
                "div",
                { className: "listen-row" },
                React.createElement(
                  "button",
                  {
                    className: `record-toggle ${listening ? "recording" : ""}`,
                    onClick: toggleListening,
                    disabled:
                      starting ||
                      (warmupState.state === "running" && !listening),
                    title:
                      warmupState.state === "running"
                        ? "Waiting for prompt cache to warm up"
                        : warmupState.state === "exhausted"
                          ? "Cache didn't fully prime; first turn may be slower"
                          : undefined,
                  },
                  React.createElement(
                    "span",
                    { className: "record-icon" },
                    listening ? "■" : "●",
                  ),
                  " ",
                  listening
                    ? "Stop"
                    : starting
                      ? "Starting..."
                      : warmupState.state === "running"
                        ? `Warming up... (${warmupState.attempt} / ${warmupState.maxAttempts})`
                        : "Start Talking",
                ),
                React.createElement(
                  "button",
                  {
                    className: "fullscreen-toggle",
                    onClick: toggleFullscreen,
                    title: isFullscreen
                      ? "Exit fullscreen (Esc)"
                      : "Fullscreen for screen sharing",
                    "aria-label": isFullscreen
                      ? "Exit fullscreen"
                      : "Enter fullscreen",
                  },
                  fullscreenIcon(isFullscreen),
                ),
              ),
              warmupState.state === "running" && !listening
                ? React.createElement(
                    "button",
                    {
                      className: "warmup-skip",
                      onClick: startAnyway,
                      title:
                        "Skip warmup and start listening now. The first turn may be slower.",
                    },
                    "Start Anyway →",
                  )
                : null,
              warmupState.state === "exhausted" && !listening
                ? React.createElement(
                    "div",
                    { className: "warmup-warning" },
                    "Cache didn't fully prime. First turn may be slower.",
                  )
                : null,
            )
          : null,
        React.createElement(
          "button",
          {
            className: `reset-session ${resetConfirming ? "confirming" : ""}`,
            onClick: handleResetClick,
            disabled: resetting,
            title:
              mode === "staging"
                ? "Clear the staging area"
                : "Clear the whiteboard and start a new session",
          },
          resetting
            ? "Resetting..."
            : resetConfirming
              ? "Click again to reset"
              : mode === "staging"
                ? "Reset Staging"
                : "Reset Session",
        ),
      ),
      React.createElement(
        "div",
        { className: "status-card" },
        inputMode === "drawing" ? React.createElement("p", {className:"agent-instructions-hint"}, "Native Dots drawing mode. No agent, microphone, or transcription. Live edits use the batch control; native rendered shapes and bindings are retained.") : null,
        (inputMode === "text" || inputMode === "drawing") && !manualReady ? React.createElement("p", {role:"status"}, "Disconnected or waiting for current local session.") : null,
        inputMode === "text" ? React.createElement("p", { className: "agent-instructions-hint" },
          "Text input mode. No microphone or transcription. Start Preso contacts the configured agent and may use model allowance.") : null,
        inputMode === "audio" ? statusRow({
          dotState: micState,
          label: "Mic",
          value: micLabel,
          expanded: expandedRow === "mic",
          onToggle: () => setExpandedRow(expandedRow === "mic" ? null : "mic"),
          editor: React.createElement(MicEditor, {
            currentDeviceId: mic.deviceId,
            onSave: (next) => {
              setMic(next);
              saveStoredMic(next);
              setExpandedRow(null);
            },
            onCancel: () => setExpandedRow(null),
          }),
        }) : null,
        inputMode === "audio" ? statusRow({
          dotState: sttState,
          label: "Voice",
          value: sttLabel,
          expanded: expandedRow === "stt",
          onToggle: () => setExpandedRow(expandedRow === "stt" ? null : "stt"),
          editor: settings
            ? React.createElement(TranscriptionEditor, {
                settings,
                onSave: async (patch) => {
                  await saveSettings(patch);
                  setExpandedRow(null);
                },
                onCancel: () => setExpandedRow(null),
              })
            : null,
        }) : null,
        inputMode !== "drawing" ? statusRow({
          dotState: agentState,
          label: "Agent",
          value: agentLabel,
          expanded: expandedRow === "agent",
          onToggle: () =>
            setExpandedRow(expandedRow === "agent" ? null : "agent"),
          editor: settings
            ? React.createElement(AgentEditor, {
                settings,
                onSave: async (patch) => {
                  await saveSettings(patch);
                  setExpandedRow(null);
                },
                onCancel: () => setExpandedRow(null),
              })
            : null,
        }) : null,
      ),
      isLive && inputMode !== "drawing" && cost ? React.createElement(CostCard, { cost }) : null,
      mode === "staging" && inputMode !== "drawing"
        ? React.createElement(
            "div",
            { className: "agent-instructions" },
            React.createElement(
              "label",
              {
                className: "agent-instructions-label",
                htmlFor: "agent-instructions-input",
              },
              "Agent instructions",
            ),
            React.createElement("textarea", {
              id: "agent-instructions-input",
              className: "agent-instructions-input",
              value: agentInstructions,
              onChange: (e) => handleAgentInstructionsChange(e.target.value),
              placeholder:
                "Optional. Tell the agent your preferences - e.g. 'Use a tight 4-color palette', 'Prefer drawings over text', 'Be funny'.",
              rows: 4,
              spellCheck: true,
            }),
            React.createElement(
              "p",
              { className: "agent-instructions-hint" },
              "Saved automatically. Takes effect on next Start Preso.",
            ),
          )
        : null,
      error ? React.createElement("div", { className: "error" }, error) : null,
    ),
  );
}

const CAPTION_MAX_CHARS = 70;

function truncateCaption(text) {
  if (!text || text.length <= CAPTION_MAX_CHARS) return text;
  const tail = text.slice(-CAPTION_MAX_CHARS);
  const space = tail.indexOf(" ");
  return space >= 0 && space < tail.length - 1 ? tail.slice(space + 1) : tail;
}

function Waveform({ analyser, active }) {
  const canvasRef = React.useRef(null);

  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const dpr = window.devicePixelRatio || 1;

    let raf = 0;
    let resizeObserver;
    let lastWidth = 0;
    let lastHeight = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));
      if (width === lastWidth && height === lastHeight) return;
      lastWidth = width;
      lastHeight = height;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
    };

    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(canvas);
    }
    resize();

    if (!analyser || !active) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return () => {
        if (resizeObserver) resizeObserver.disconnect();
      };
    }

    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.85;
    const data = new Uint8Array(analyser.fftSize);

    const draw = () => {
      analyser.getByteTimeDomainData(data);
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const mid = h / 2;
      const amplitude = mid * 0.85;

      const gradient = ctx.createLinearGradient(0, 0, w, 0);
      gradient.addColorStop(0, "rgba(56, 189, 248, 0)");
      gradient.addColorStop(0.15, "rgba(56, 189, 248, 0.95)");
      gradient.addColorStop(0.5, "rgba(168, 85, 247, 0.95)");
      gradient.addColorStop(0.85, "rgba(56, 189, 248, 0.95)");
      gradient.addColorStop(1, "rgba(56, 189, 248, 0)");

      ctx.shadowColor = "rgba(56, 189, 248, 0.55)";
      ctx.shadowBlur = 22 * dpr;
      ctx.lineWidth = 2.4 * dpr;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = gradient;

      ctx.beginPath();
      const step = w / data.length;
      for (let i = 0; i < data.length; i += 1) {
        const v = (data[i] - 128) / 128;
        const x = i * step;
        const y = mid + v * amplitude;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(raf);
      if (resizeObserver) resizeObserver.disconnect();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [analyser, active]);

  return React.createElement("canvas", {
    ref: canvasRef,
    className: "waveform-canvas",
  });
}

function CostCard({ cost }) {
  const agent = cost.agent ?? {};
  const stt = cost.transcription ?? {};
  const total = (agent.priced ? agent.cost : 0) + (stt.priced ? stt.cost : 0);
  return React.createElement(
    "div",
    { className: "cost-card" },
    React.createElement(
      "div",
      { className: "cost-card-header" },
      React.createElement(
        "span",
        { className: "cost-card-title" },
        "Session cost",
      ),
      React.createElement(
        "span",
        {
          className: "cost-card-total",
          title: "Sum of priced agent + transcription costs",
        },
        formatUsd(total),
      ),
    ),
    React.createElement(CostRow, {
      label: "Agent",
      sub: costSubtitle(agent),
      value: costValue(agent),
      title: agentTokenTooltip(agent),
    }),
    React.createElement(CostRow, {
      label: "Voice",
      sub: costSubtitle(stt),
      value: costValue(stt),
      title: transcriptionTooltip(stt),
    }),
  );
}

function CostRow({ label, sub, value, title }) {
  return React.createElement(
    "div",
    { className: "cost-row", title: title || undefined },
    React.createElement(
      "div",
      { className: "cost-row-left" },
      React.createElement("span", { className: "cost-row-label" }, label),
      sub
        ? React.createElement("span", { className: "cost-row-sub" }, sub)
        : null,
    ),
    React.createElement("span", { className: "cost-row-value" }, value),
  );
}

function costSubtitle(entry) {
  if (!entry?.provider) return "";
  if (entry.provider === "moonshine")
    return `${entry.model ?? ""} (local)`.trim();
  if (entry.provider === "ollama") return `${entry.model ?? ""} (local)`.trim();
  if (entry.provider === "codex")
    return `${entry.model ?? ""} (subscription)`.trim();
  return entry.model ?? "";
}

function costValue(entry) {
  if (!entry?.provider) return "$0.0000";
  if (!entry.priced) {
    if (entry.reason === "local") return "$0.0000";
    // Codex routes through the user's ChatGPT subscription, so there's no
    // per-token dollar cost we can report. Show usage volume instead so the
    // panel still surfaces "is the agent doing work?".
    if (entry.reason === "subscription") return formatTokenCount(entry.tokens);
    return "n/a";
  }
  return formatUsd(entry.cost ?? 0);
}

function formatUsd(value) {
  if (typeof value !== "number" || !isFinite(value)) return "$0.0000";
  if (value === 0) return "$0.0000";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(3)}`;
}

function formatTokenCount(tokens) {
  const total =
    (tokens?.input ?? 0) + (tokens?.output ?? 0) + (tokens?.reasoning ?? 0);
  if (total === 0) return "0 tok";
  if (total < 1000) return `${total} tok`;
  if (total < 1_000_000) {
    const k = total / 1000;
    return `${k < 10 ? k.toFixed(1) : Math.round(k)}k tok`;
  }
  return `${(total / 1_000_000).toFixed(1)}M tok`;
}

function agentTokenTooltip(entry) {
  if (!entry?.tokens) return "";
  const t = entry.tokens;
  const total = (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0);
  if (total === 0) return "";
  return `input ${t.input ?? 0} (cached ${t.cached ?? 0}) + output ${t.output ?? 0}${t.reasoning ? ` + reasoning ${t.reasoning}` : ""} tokens`;
}

function transcriptionTooltip(entry) {
  if (!entry?.seconds) return "";
  const seconds = entry.seconds;
  const minutes = seconds / 60;
  return `${minutes.toFixed(2)} minutes of audio sent`;
}

function statusRow({
  dotState,
  label,
  value,
  expanded = false,
  onToggle,
  editor,
}) {
  const clickable = Boolean(onToggle);
  return React.createElement(
    "div",
    { className: `status-row-wrap ${expanded ? "expanded" : ""}` },
    React.createElement(
      "div",
      {
        className: `status-row ${clickable ? "clickable" : ""} ${expanded ? "open" : ""}`,
        onClick: clickable ? onToggle : undefined,
        role: clickable ? "button" : undefined,
        tabIndex: clickable ? 0 : undefined,
        onKeyDown: clickable
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onToggle();
              }
            }
          : undefined,
      },
      React.createElement("span", {
        className: `dot ${dotState}`,
        "aria-hidden": "true",
      }),
      React.createElement("span", { className: "label" }, label),
      React.createElement(
        "span",
        {
          className: "value",
          title: typeof value === "string" ? value : undefined,
        },
        value,
      ),
      clickable
        ? React.createElement(
            "span",
            { className: "chevron", "aria-hidden": "true" },
            "›",
          )
        : null,
    ),
    expanded && editor
      ? React.createElement("div", { className: "editor" }, editor)
      : null,
  );
}

function agentModelLabel(settings) {
  const provider = settings.agent.provider;
  if (provider === "ollama") return settings.agent.ollama.model || "(unset)";
  if (provider === "codex") return settings.agent.codex.model;
  return settings.agent.openai.model;
}

function sttModelLabel(settings) {
  if (settings.transcription.provider === "moonshine")
    return settings.transcription.moonshine.model;
  return settings.transcription.openai.model;
}

function MicEditor({ currentDeviceId, onSave, onCancel }) {
  const [devices, setDevices] = React.useState([]);
  const [selected, setSelected] = React.useState(currentDeviceId);
  const [needsPermission, setNeedsPermission] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [errorText, setErrorText] = React.useState("");

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        const inputs = list.filter((d) => d.kind === "audioinput");
        if (cancelled) return;
        setDevices(inputs);
        setNeedsPermission(inputs.length > 0 && inputs.every((d) => !d.label));
      } catch (err) {
        if (!cancelled) setErrorText(err.message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function grantPermission() {
    setBusy(true);
    setErrorText("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      const list = await navigator.mediaDevices.enumerateDevices();
      const inputs = list.filter((d) => d.kind === "audioinput");
      setDevices(inputs);
      setNeedsPermission(false);
    } catch (err) {
      setErrorText(err.message);
    } finally {
      setBusy(false);
    }
  }

  function submit() {
    const device = devices.find((d) => d.deviceId === selected);
    onSave({ deviceId: selected || "", label: device?.label || "" });
  }

  return React.createElement(
    "div",
    { className: "editor-grid" },
    needsPermission
      ? React.createElement(
          "div",
          { className: "editor-hint" },
          "Grant microphone access to see device names.",
          React.createElement(
            "button",
            {
              className: "secondary",
              onClick: grantPermission,
              disabled: busy,
              style: { marginLeft: "8px" },
            },
            busy ? "..." : "Grant",
          ),
        )
      : null,
    field(
      "Device",
      React.createElement(
        "select",
        {
          value: selected,
          onChange: (e) => setSelected(e.target.value),
          disabled: busy,
        },
        React.createElement("option", { value: "" }, "System default"),
        devices.map((d) =>
          React.createElement(
            "option",
            { key: d.deviceId, value: d.deviceId },
            d.label || `Device ${d.deviceId.slice(0, 8)}`,
          ),
        ),
      ),
    ),
    errorText
      ? React.createElement("div", { className: "editor-error" }, errorText)
      : null,
    React.createElement(
      "div",
      { className: "editor-actions" },
      React.createElement(
        "button",
        { className: "secondary", onClick: onCancel, disabled: busy },
        "Cancel",
      ),
      React.createElement(
        "button",
        { onClick: submit, disabled: busy },
        "Save",
      ),
    ),
  );
}

function AgentEditor({ settings, onSave, onCancel }) {
  const [provider, setProvider] = React.useState(settings.agent.provider);
  const [openaiModel, setOpenaiModel] = React.useState(
    settings.agent.openai.model,
  );
  const [reasoningEffort, setReasoningEffort] = React.useState(
    settings.agent.openai.reasoningEffort,
  );
  const [openaiBaseURL, setOpenaiBaseURL] = React.useState(
    settings.agent.openai.baseURL,
  );
  const [codexModel, setCodexModel] = React.useState(
    settings.agent.codex.model,
  );
  const [ollamaModel, setOllamaModel] = React.useState(
    settings.agent.ollama.model,
  );
  const [ollamaBaseURL, setOllamaBaseURL] = React.useState(
    settings.agent.ollama.baseURL,
  );
  const [openaiKey, setOpenaiKey] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [errorText, setErrorText] = React.useState("");

  const needsOpenAIKey =
    provider === "openai" && !settings.hasOpenAIKey && !openaiKey;

  async function submit() {
    setBusy(true);
    setErrorText("");
    const patch = { agent: { provider, openai: {}, codex: {}, ollama: {} } };
    if (provider === "openai") {
      patch.agent.openai.model = openaiModel;
      patch.agent.openai.reasoningEffort = reasoningEffort;
      patch.agent.openai.baseURL = openaiBaseURL;
    } else if (provider === "codex") {
      patch.agent.codex.model = codexModel;
    } else {
      patch.agent.ollama.model = ollamaModel;
      patch.agent.ollama.baseURL = ollamaBaseURL;
    }
    if (openaiKey) patch.apiKeys = { openai: openaiKey };
    try {
      await onSave(patch);
    } catch (error) {
      setErrorText(error.message);
      setBusy(false);
    }
  }

  return React.createElement(
    "div",
    { className: "editor-grid" },
    field(
      "Provider",
      React.createElement(
        "select",
        {
          value: provider,
          onChange: (e) => setProvider(e.target.value),
          disabled: busy,
        },
        React.createElement("option", { value: "openai" }, "OpenAI"),
        React.createElement("option", { value: "codex" }, "Codex"),
        React.createElement("option", { value: "ollama" }, "Ollama"),
      ),
    ),
    provider === "openai"
      ? field(
          "Model",
          select(openaiModel, setOpenaiModel, OPENAI_AGENT_MODELS, busy),
        )
      : null,
    provider === "openai"
      ? field(
          "Reasoning",
          select(reasoningEffort, setReasoningEffort, REASONING_EFFORTS, busy),
        )
      : null,
    provider === "codex"
      ? field(
          "Model",
          select(codexModel, setCodexModel, CODEX_AGENT_MODELS, busy),
        )
      : null,
    provider === "ollama"
      ? field(
          "Model",
          React.createElement("input", {
            type: "text",
            value: ollamaModel,
            onChange: (e) => setOllamaModel(e.target.value),
            placeholder: "e.g. llama3.2",
            disabled: busy,
          }),
        )
      : null,
    provider === "ollama"
      ? field(
          "Base URL",
          React.createElement("input", {
            type: "text",
            value: ollamaBaseURL,
            onChange: (e) => setOllamaBaseURL(e.target.value),
            disabled: busy,
          }),
        )
      : null,
    needsOpenAIKey
      ? field(
          "API key",
          React.createElement("input", {
            type: "password",
            value: openaiKey,
            onChange: (e) => setOpenaiKey(e.target.value),
            placeholder: "sk-...",
            disabled: busy,
          }),
        )
      : null,
    provider === "openai" && settings.hasOpenAIKey
      ? field(
          "API key",
          React.createElement("input", {
            type: "password",
            value: openaiKey,
            onChange: (e) => setOpenaiKey(e.target.value),
            placeholder: "configured (enter to replace)",
            disabled: busy,
          }),
        )
      : null,
    provider === "openai"
      ? field(
          "Base URL",
          React.createElement("input", {
            type: "text",
            value: openaiBaseURL,
            onChange: (e) => setOpenaiBaseURL(e.target.value),
            disabled: busy,
          }),
        )
      : null,
    errorText
      ? React.createElement("div", { className: "editor-error" }, errorText)
      : null,
    React.createElement(
      "div",
      { className: "editor-actions" },
      React.createElement(
        "button",
        { className: "secondary", onClick: onCancel, disabled: busy },
        "Cancel",
      ),
      React.createElement(
        "button",
        { onClick: submit, disabled: busy || needsOpenAIKey },
        busy ? "Saving..." : "Save",
      ),
    ),
  );
}

function TranscriptionEditor({ settings, onSave, onCancel }) {
  const [provider, setProvider] = React.useState(
    settings.transcription.provider,
  );
  const [moonshineModel, setMoonshineModel] = React.useState(
    settings.transcription.moonshine.model,
  );
  const [openaiModel, setOpenaiModel] = React.useState(
    settings.transcription.openai.model,
  );
  const [openaiKey, setOpenaiKey] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [errorText, setErrorText] = React.useState("");

  const needsOpenAIKey =
    provider === "openai" && !settings.hasOpenAIKey && !openaiKey;

  async function submit() {
    setBusy(true);
    setErrorText("");
    const patch = { transcription: { provider, moonshine: {}, openai: {} } };
    if (provider === "moonshine")
      patch.transcription.moonshine.model = moonshineModel;
    if (provider === "openai") patch.transcription.openai.model = openaiModel;
    if (openaiKey) patch.apiKeys = { openai: openaiKey };
    try {
      await onSave(patch);
    } catch (error) {
      setErrorText(error.message);
      setBusy(false);
    }
  }

  return React.createElement(
    "div",
    { className: "editor-grid" },
    field(
      "Provider",
      React.createElement(
        "select",
        {
          value: provider,
          onChange: (e) => setProvider(e.target.value),
          disabled: busy,
        },
        React.createElement(
          "option",
          { value: "moonshine" },
          "Moonshine (local)",
        ),
        React.createElement("option", { value: "openai" }, "OpenAI Realtime"),
      ),
    ),
    provider === "moonshine"
      ? field(
          "Model",
          select(moonshineModel, setMoonshineModel, MOONSHINE_MODELS, busy),
        )
      : null,
    provider === "openai"
      ? field(
          "Model",
          select(
            openaiModel,
            setOpenaiModel,
            OPENAI_TRANSCRIPTION_MODELS,
            busy,
          ),
        )
      : null,
    needsOpenAIKey
      ? field(
          "API key",
          React.createElement("input", {
            type: "password",
            value: openaiKey,
            onChange: (e) => setOpenaiKey(e.target.value),
            placeholder: "sk-...",
            disabled: busy,
          }),
        )
      : null,
    provider === "openai" && settings.hasOpenAIKey
      ? field(
          "API key",
          React.createElement("input", {
            type: "password",
            value: openaiKey,
            onChange: (e) => setOpenaiKey(e.target.value),
            placeholder: "configured (enter to replace)",
            disabled: busy,
          }),
        )
      : null,
    errorText
      ? React.createElement("div", { className: "editor-error" }, errorText)
      : null,
    React.createElement(
      "div",
      { className: "editor-actions" },
      React.createElement(
        "button",
        { className: "secondary", onClick: onCancel, disabled: busy },
        "Cancel",
      ),
      React.createElement(
        "button",
        { onClick: submit, disabled: busy || needsOpenAIKey },
        busy ? "Saving..." : "Save",
      ),
    ),
  );
}

function field(label, control) {
  return React.createElement(
    "label",
    { className: "field" },
    React.createElement("span", { className: "field-label" }, label),
    control,
  );
}

function select(value, onChange, options, disabled) {
  return React.createElement(
    "select",
    { value, onChange: (e) => onChange(e.target.value), disabled },
    options.map((option) =>
      React.createElement("option", { key: option, value: option }, option),
    ),
  );
}

async function createAudioStreamer(media, onChunk) {
  const context = new AudioContext();
  const source = context.createMediaStreamSource(media);
  const processor = context.createScriptProcessor(4096, 1, 1);
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.85;
  let carry = new Float32Array(0);

  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    const resampled = resample(input, context.sampleRate, SAMPLE_RATE, carry);
    carry = resampled.carry;
    if (resampled.samples.length > 0) {
      onChunk(pcm16ToBase64(resampled.samples));
    }
  };

  source.connect(analyser);
  source.connect(processor);
  processor.connect(context.destination);

  return {
    analyser,
    close: async () => {
      processor.disconnect();
      source.disconnect();
      analyser.disconnect();
      await context.close();
    },
  };
}

function resample(input, fromRate, toRate, carry) {
  const merged = new Float32Array(carry.length + input.length);
  merged.set(carry);
  merged.set(input, carry.length);

  const ratio = fromRate / toRate;
  const outputLength = Math.floor((merged.length - 1) / ratio);
  const output = new Float32Array(outputLength);

  for (let index = 0; index < outputLength; index += 1) {
    const sourceIndex = index * ratio;
    const left = Math.floor(sourceIndex);
    const right = Math.min(left + 1, merged.length - 1);
    const weight = sourceIndex - left;
    output[index] = merged[left] * (1 - weight) + merged[right] * weight;
  }

  const consumed = Math.floor(outputLength * ratio);
  return { samples: output, carry: merged.slice(consumed) };
}

function pcm16ToBase64(samples) {
  const pcm = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index]));
    pcm[index] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  const bytes = new Uint8Array(pcm.buffer);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary);
}

// Convert Excalidraw native elements back into the simple "skeleton" shape the
// server stores. Critical: when the agent emits {rectangle, label: "X"},
// convertToExcalidrawElements expands that into a rectangle PLUS a separate
// bound text element. If we echo both back to the server verbatim, the server's
// state.elements doubles up - on the next agent turn the rectangle has lost its
// label, the agent re-adds it, Excalidraw creates ANOTHER bound text, and now
// the canvas renders the same label twice. Folding bound text back into the
// shape's label field on the way out keeps state.elements in the canonical form
// the agent expects.
function nativeElementsToSkeletonForSync(nativeElements) {
  const elements = nativeElements.filter((el) => el && !el.isDeleted);
  const byId = new Map(elements.map((el) => [el.id, el]));
  const consumedTextIds = new Set();
  const result = [];

  for (const el of elements) {
    // Bound text whose parent shape is in the scene: skip - it'll be folded
    // into the parent's label below.
    if (el.type === "text" && el.containerId && byId.has(el.containerId)) {
      consumedTextIds.add(el.id);
      continue;
    }

    const boundElements = Array.isArray(el.boundElements)
      ? el.boundElements
      : null;
    const textBinding =
      boundElements && boundElements.find((b) => b?.type === "text");
    const labelText = textBinding && byId.get(textBinding.id);

    if (labelText) {
      consumedTextIds.add(labelText.id);
      result.push({
        ...stripInternalFields(el),
        label: {
          text: labelText.text ?? "",
          fontSize: labelText.fontSize ?? 18,
        },
      });
      continue;
    }

    result.push(stripInternalFields(el));
  }

  return result.filter((el) => !consumedTextIds.has(el.id));
}

function stripInternalFields(el) {
  // Drop Excalidraw fields that change on every render (cache thrash) or that
  // we don't want the agent reasoning about (locking, grouping, etc.).
  const {
    versionNonce,
    version,
    updated,
    seed,
    index,
    link,
    locked,
    customData,
    frameId,
    groupIds,
    boundElements,
    containerId,
    isDeleted,
    ...rest
  } = el;
  return rest;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Canvas screenshot export failed."));
    }, "image/png");
  });
}

// Halve each dimension before sending to the agent. ~4x fewer pixels means
// ~4x fewer image tokens and a smaller WS payload, while shapes and labels
// stay legible enough for the model to do visual sanity checks.
async function downscaleBlobByHalf(blob) {
  try {
    const bitmap = await createImageBitmap(blob);
    const w = Math.max(1, Math.floor(bitmap.width / 2));
    const h = Math.max(1, Math.floor(bitmap.height / 2));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    return await canvasToBlob(canvas);
  } catch (error) {
    console.warn("Image downscale failed, sending original:", error);
    return blob;
  }
}

async function mountApp(){
 const root=document.getElementById("app");
 try{
  if(textProfile!==null){
   portableProfileFonts=await loadPortableIndic(document,textProfile);
  }
  createRoot(root).render(React.createElement(App));
 }catch(err){root.textContent="Presentation not started: "+err.message;}
}
mountApp();
