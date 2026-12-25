export function parseCliArgs(args, env = process.env) {
  const options = {
    host: "127.0.0.1",
    port: parsePort(env.PORT),
    openBrowser: true,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--no-open") {
      options.openBrowser = false;
    } else if (arg === "--dots-drawing") {
      options.dotsDrawing = true;
    } else if (arg === "--dots-portable-indic" || arg === "--dots-portable-indic-v2") {
      options.dotsDrawing = true;
      const profile = arg === "--dots-portable-indic" ? true : "v2";
      if (options.portableIndic !== undefined && options.portableIndic !== profile) throw new Error("Choose exactly one portable Indic profile.");
      options.portableIndic = profile;
    } else if (arg === "--dots-local-control") {
      options.dotsDrawing = true;
      options.dotsLocalControl = true;
    } else if (arg === "--text-input") {
      options.textInput = true;
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown argument "${arg}".`);
    }
  }

  if (options.textInput && options.dotsDrawing) throw new Error("Text input and Dots drawing modes are mutually exclusive.");
  return options;
}

function parsePort(value) {
  const raw = value || "3210";
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT "${raw}".`);
  }
  return port;
}
