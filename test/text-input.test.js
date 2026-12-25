import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCliArgs } from "../src/cli-options.js";
import { startServer } from "../src/server.js";
import { connectManualFixture } from "./manual-input-helpers.js";

test("explicit text input CLI mode, default unchanged", () => {
  assert.equal(parseCliArgs(["--text-input"], {}).textInput, true);
  assert.equal(parseCliArgs([], {}).textInput, undefined);
});

test("text mode rejects a non-loopback listener", async () => {
  await assert.rejects(startServer({ host: "0.0.0.0", port: 0, textInput: true }), /loopback/);
});

test("opt-in text input runs original agent queue once, with no transcription factory or audio", async () => {
  let sttCalls = 0;
  const events = [];
  const { httpServer, url, state } = await startServer({
    host: "127.0.0.1", port: 0, textInput: true,
    agentProvider: { provider: "openai", model: "fixture", apiKey: "fixture", reasoningEffort: "low" },
    createTranscription: () => { sttCalls++; throw new Error("unexpected STT"); },
    generateTextFn: async ({ messages, tools }) => {
      if (messages.some((message) => typeof message.content === "string" && message.content.includes("Speaker turn:") && message.content.includes("Draw two boxes"))) {
        await tools.whiteboard_apply.execute({
          operations: [{ type: "insert_after", line: 0,
            element: { type: "rectangle", id: "fixture-box", x: 0, y: 0, width: 100, height: 50 } }],
        });
      }
      return { text: "DONE", finishReason: "stop", usage: { inputTokens: 2, outputTokens: 1 } };
    },
    streamTextFn: () => ({ consumeStream: async () => {} }),
    warmupMaxAttempts: 1, warmupDelays: [],
    onAgentEvent: (event) => events.push(event),
  });
  const {ws, proof} = await connectManualFixture(url);
  const post = (path, data, origin = url) => fetch(url + path, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({...proof, sessionId: state.session.id, ...data}),
  });
  try {
    assert.equal((await (await fetch(url + "/api/config")).json()).inputMode, "text");
    const text = { sessionId: state.session.id, requestId: "turn-1", text: "Draw two boxes" };
    assert.equal((await post("/api/preso/text", text)).status, 409);
    assert.equal((await post("/api/preso/start", { stagingElements: [] }, "https://example.invalid")).status, 403);
    assert.equal((await post("/api/preso/start", { stagingElements: [] })).status, 200);
    await state.warmupPromise;
    const live = { ...text, sessionId: state.session.id };
    assert.equal((await post("/api/preso/text", { ...live, text: " " })).status, 400);
    assert.equal((await post("/api/preso/text", { ...live, text: "x".repeat(8193) })).status, 400);
    assert.equal((await post("/api/preso/text", live, "https://example.invalid")).status, 403);
    assert.equal((await post("/api/preso/text", live)).status, 202);
    await state.idle();
    assert.equal(state.elements.filter((element) => element.id === "fixture-box").length, 1);
    assert.equal((await post("/api/preso/text", live)).status, 200);
    assert.equal((await post("/api/preso/text", { ...live, text: "Changed content" })).status, 409);
    ws.send(JSON.stringify({type: "audio:start", sessionId: "audio"}));
    ws.send(JSON.stringify({type: "audio", sessionId: "audio", audio: "AAAA"}));
    ws.send(JSON.stringify({type: "stop", sessionId: "audio"}));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(state.session.id, live.sessionId);
    assert.equal(sttCalls, 0);
    assert.deepEqual(events.filter((e) => e.type === "turn:start").map((e) => e.transcript), [live.text]);
    assert.equal((await post("/api/session/reset", {})).status, 200);
    assert.equal((await post("/api/preso/text", live)).status, 409);
  } finally {
    ws?.terminate();
    await new Promise((resolve) => httpServer.close(() => resolve(undefined)));
  }
});

test("ordinary audio mode has no typed transcript route", async () => {
  const { httpServer, url } = await startServer({
    host: "127.0.0.1", port: 0,
    createTranscription: () => ({ ready: async () => {}, sendAudio() {}, stop() {}, close() {} }),
  });
  try {
    const response = await fetch(url + "/api/preso/text", { method: "POST", headers: {"content-type": "application/json"}, body: "{}" });
    assert.equal(response.status, 404);
  } finally {
    await new Promise((resolve) => httpServer.close(() => resolve(undefined)));
  }
});


test("text mode opens unconfigured staging without STT; Start Preso requires explicit agent", async () => {
  const settings = { agent: { provider: "openai", openai: {}, codex: {}, ollama: {} }, apiKeys: {openai: ""} };
  let modelCalls = 0;
  const { httpServer, url } = await startServer({
    host: "127.0.0.1", port: 0, textInput: true, env: {},
    settingsStore: { load: async () => settings, getSanitized: async () => ({agent: settings.agent}) },
    createTranscription: () => { throw new Error("unexpected STT"); },
    generateTextFn: async () => { modelCalls++; throw new Error("unexpected model"); },
  });
  const {ws, proof} = await connectManualFixture(url);
  try {
    assert.equal((await fetch(url + "/")).status, 200);
    const response = await fetch(url + "/api/preso/start", {
      method: "POST", headers: {"content-type": "application/json", origin: url},
      body: JSON.stringify({...proof, stagingElements: []}),
    });
    assert.equal(response.status, 400);
    assert.equal(modelCalls, 0);
  } finally {
    ws.terminate();
    await new Promise((resolve) => httpServer.close(() => resolve(undefined)));
  }
});


test("pending text turn rejects another turn and late retry cannot cross session boundary", {timeout: 5000}, async () => {
  let release = () => {};
  const hold = new Promise((resolve) => { release = () => resolve(undefined); });
  const seen = [];
  const { httpServer, url, state } = await startServer({
    host: "127.0.0.1", port: 0, textInput: true,
    agentProvider: { provider: "openai", model: "fixture", apiKey: "fixture", reasoningEffort: "low" },
    generateTextFn: async ({ messages }) => {
      if (messages.some((message) => typeof message.content === "string" && message.content.includes("Speaker turn:") && message.content.includes("First synthetic turn"))) await hold;
      return { text: "DONE", finishReason: "stop" };
    },
    warmupMaxAttempts: 1, warmupDelays: [],
    onAgentEvent: (event) => { if (event.type === "turn:start") seen.push(event.transcript); },
  });
  const {ws, proof} = await connectManualFixture(url);
  const post = (path, data) => fetch(url + path, {
    method: "POST", headers: { "content-type": "application/json", origin: url },
    body: JSON.stringify({...proof, sessionId: state.session.id, ...data}),
  });
  try {
    assert.equal((await post("/api/preso/start", { stagingElements: [] })).status, 200);
    await state.warmupPromise;
    const first = {sessionId: state.session.id, requestId: "first", text: "First synthetic turn"};
    assert.equal((await post("/api/preso/text", first)).status, 202);
    assert.equal((await post("/api/preso/text", first)).status, 200);
    assert.equal((await post("/api/preso/text", {...first, requestId: "second", text: "Do not queue this"})).status, 409);
    assert.equal((await post("/api/preso/start", { stagingElements: [] })).status, 409);
    assert.equal((await post("/api/preso/back-to-staging", {})).status, 200);
    release();
    await state.idle();
    assert.equal((await post("/api/preso/text", first)).status, 409);
    assert.deepEqual(seen, [first.text]);
  } finally {
    ws.terminate();
    release();
    await new Promise((resolve) => httpServer.close(() => resolve(undefined)));
  }
});
