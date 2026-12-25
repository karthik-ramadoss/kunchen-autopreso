import { callLocalMailbox } from "./local-control.js";
try {
  const [directory] = process.argv.slice(2);
  if (!directory || process.argv.length !== 3) throw new Error("Usage: pipe one JSON request to node src/local-drawing-command.js <enrolled-directory>");
  let input="";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    input += chunk;
    if (Buffer.byteLength(input)>65536) throw new Error("Local request too large.");
  }
  const result = await callLocalMailbox(directory, JSON.parse(input));
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
