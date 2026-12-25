import { WebSocket } from "ws";

export async function connectManualFixture(url) {
  const ws = new WebSocket(url.replace("http:", "ws:") + "/ws", {origin:url});
  const proof = await new Promise((resolve, reject) => {
    let connectionId, generation, sessionId;
    const timer = setTimeout(() => {ws.terminate(); reject(new Error("manual session metadata missing"));}, 2000);
    ws.on("message", (data) => {
      const message = JSON.parse(data.toString());
      if (message.type === "config") connectionId = message.connectionId;
      if (message.type === "mode") {
        generation = message.generation;
        sessionId = message.sessionId;
        if (connectionId && generation) {
          clearTimeout(timer);
          resolve({connectionId, generation, sessionId});
        }
      }
    });
    ws.once("error", (error) => {clearTimeout(timer); reject(error);});
  });
  return {ws, proof};
}
