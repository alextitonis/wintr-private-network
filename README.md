# Wintr Private Network

A BNB Chain vault wallet, its SDK and its trading agent, with their network traffic sent through the [Nym mixnet](https://nym.com).

Entry for the Nym track of the BNB Chain Privacy Hackathon.

## The problem

Every wallet tells its RPC provider two things at once: your IP address, and which accounts you ask about. The provider can
join the two without breaking anything. So can the price API, the explorer, and the wallet's own server.

## What this does

[Wintr](https://www.wintrvault.com) is a vault with two keys: your normal wallet, and a one-time post-quantum key. With the
private network on, every request goes through the Nym mixnet. The RPC provider sees a Nym exit instead of you. So does
Wintr's own server.

It covers three things that make requests:

| Part | What goes through the mixnet | Code |
|---|---|---|
| **Web app** | Chain reads, sending transactions, prices, token lists, Wintr's API | [`app/privateNetwork.ts`](app/privateNetwork.ts) |
| **SDK** (Node) | Everything the SDK asks for, with one option: `privateNetwork: true` | [`sdk/mixnet.js`](sdk/mixnet.js) |
| **Trading agent** (Node and Python) | Chain RPC, market data, scam checks | [`agent/`](agent) |

**It hides who is asking. It doesn't hide what's on chain:** the vault's address and its transactions are public, as with any
wallet.

## Proof

[**NYM-ROUTING-REPORT.md**](NYM-ROUTING-REPORT.md) lists every outbound flow with a reason for each exception, the IP a server
sees with and without the mixnet, the bypass checks, latency, and a vault created and used on BNB Smart Chain testnet with
every request going through the mixnet. The raw data is in [`report/`](report).

## Run it

You need Node 22 or newer. The first check needs no keys:

```bash
cd sdk && npm install
node nym-report.js --runs 5 --out ../report-out
```

It prints the IP a server sees both ways, tries a deliberate bypass, and measures three real requests. To also create and use a
vault, give it a BSC testnet key that holds about 0.02 tBNB:

```bash
BSC_TESTNET_KEY=0x… node nym-report.js --runs 5 --out ../report-out
```

The agent's half needs Python 3.10 or newer as well:

```bash
cd agent && npm install && pip install -r engine/requirements.txt
npm run report
```

## Use it in your own code

```js
import { Keep } from "wintr-vault";

const keep = await Keep.open({ chain: "bsc-testnet", ownerKey, phrase, vault, privateNetwork: true });
await keep.send({ to, amount: "0.01" });      // signed here, sent through the mixnet
```

Any viem app can do the same with one line:

```js
import { mixnetFetch } from "wintr-vault";
const client = createPublicClient({ chain: bscTestnet, transport: http(rpc, { fetchFn: mixnetFetch, timeout: 90_000 }) });
```

## How a leak is stopped

Sending requests through a mixnet is the easy half. The hard half is the one request that quietly goes around it.

- **Web app:** `fetch` is wrapped before anything else on the page runs. Anything not on a short exception list goes through the
  mixnet. Request types a web page can't send that way are refused and shown to the user.
- **Node:** Node reports every request it makes. One that goes straight to a routed host is logged and, for `fetch`, refused
  before it leaves.
- **Python:** the engine can only talk to a small relay on the same machine. Looking up any other name fails, so a library
  that ignores the relay gets an error instead of a connection.

If the mixnet is down, requests fail. They never fall back to a direct connection.

## What's here

```
app/      the web app's private network: routing, bypass guard, and the page that shows every connection
sdk/      the wintr-vault SDK, whole (also on npm)
agent/    the agent's relay, its Python guard, and a script that checks both
report/   the measurements behind the routing report
```

The app and the agent's trading engine live in Wintr's private repository. The files in `app/` are copied from it as they are.

## Status

Wintr runs on test networks. You can try the private network at [wintrvault.com/private](https://www.wintrvault.com/private); the rest of the site opens at launch. The contracts have been independently reviewed; a full audit comes before mainnet. Please don't
use it with real money yet.

MIT licence. Made by Artificial Leap. X: [@wintrvault](https://x.com/wintrvault)
