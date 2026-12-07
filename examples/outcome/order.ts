import { createInterface } from "node:readline";
import {
  describe,
  loadConfig,
  marketProblems,
  orderParams,
  orderProblems,
  parseOrder,
  readMarket,
  readSigner,
  sdkVenue,
  submit,
} from "./kit.js";
import { connect } from "./mcp.js";

const args = process.argv.slice(2);
const send = args.includes("--submit");

function confirm(): Promise<boolean> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    prompt.once("close", () => resolve(false));
    prompt.question("Type yes to sign and send this order: ", (answer) => {
      resolve(answer.trim() === "yes");
      prompt.close();
    });
  });
}

try {
  const order = parseOrder(args.filter((arg) => arg !== "--submit"));
  const config = loadConfig();
  const limits = orderProblems(order, config);
  if (limits.length) throw new Error([...limits, "Nothing was signed."].join("\n"));
  const signer = send ? readSigner(process.env) : null;
  if (signer && !process.stdin.isTTY)
    throw new Error("--submit asks you to type yes in a terminal. Run it in one. Nothing was signed.");
  const { call, client } = await connect();
  const market = await readMarket(call, order.outcome).finally(() => client.close());
  const blocked = marketProblems(market);
  if (blocked.length) throw new Error([...blocked, "Nothing was signed."].join("\n"));

  if (!signer) {
    console.log(
      [
        "Order, not signed",
        ...describe(market, order, config),
        `  SDK call    placeOrder(${JSON.stringify(orderParams(order, config))})`,
        "",
        "Nothing was signed. To place it, run the same command with --submit. It checks the live book and your approvals, shows the order again and waits for you to type yes.",
      ].join("\n"),
    );
  } else {
    const venue = await sdkVenue(signer);
    try {
      const result = await submit({ venue, signer, market, order, config, confirm, print: console.log });
      if (result && !result.success)
        throw new Error(
          `Hyperliquid did not take the order: ${result.raw ?? result.error ?? "no reason given"}`,
        );
      if (result)
        console.log(
          `Order sent: ${result.status ?? "accepted"}${result.orderId ? `, order ${result.orderId}` : ""}${result.shares ? `, ${result.shares} shares filled` : ""}. Check it on outcome.xyz or in the Hyperliquid app.`,
        );
    } finally {
      venue.close();
    }
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
