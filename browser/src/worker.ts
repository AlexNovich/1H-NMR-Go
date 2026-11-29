import { discover, type Source } from "./io/index.ts";
import { autoPhase, baseline, phase, processFid } from "./science/processing.ts";

let source: Source | undefined;
const port = self as unknown as {
  onmessage: (event: MessageEvent) => void;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

port.onmessage = async ({ data: request }) => {
  const { id, action, args } = request;
  try {
    let result;
    switch (action) {
      case "discover": source = await discover(args[0]); result = source.choices; break;
      case "processed": result = await source!.processed(args[0]); break;
      case "loadFid": result = await (await discover(args[0])).fid(args[1]); break;
      case "fid": result = await source!.fid(args[0]); break;
      case "processFid": result = await processFid(args[0], args[1], args[2], args[3]); break;
      case "phase": result = await phase(args[0], args[1], args[2], args[3], args[4]); break;
      case "autoPhase": result = await autoPhase(args[0], args[1]); break;
      case "baseline": result = await baseline(args[0], args[1], args[2], args[3], args[4], args[5]); break;
      default: throw new Error("Unknown worker operation.");
    }
    const transfer: Transferable[] = [];
    if (result && typeof result === "object") {
      for (const array of Object.values(result)) {
        if (array instanceof Float64Array && !transfer.includes(array.buffer)) transfer.push(array.buffer);
      }
    }
    port.postMessage({ id, result }, transfer);
  } catch (error) {
    port.postMessage({ id, error: error instanceof Error ? error.message : "The operation failed." });
  }
};
