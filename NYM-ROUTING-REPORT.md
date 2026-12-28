# Routing report

Wintr's web app, SDK and trading agent, with their traffic sent through the Nym mixnet. Measured on December 28, 2026 on BNB Smart
Chain testnet (chain 97). Raw data: [`report/sdk.json`](report/sdk.json),
[`report/agent.json`](report/agent.json), [`report/app.json`](report/app.json).

| Question | Answer |
|---|---|
| Does a server see a different IP? | Yes, in the app, the SDK and the agent |
| Is a direct request caught? | Yes, and refused, in the browser, in Node and in Python |
| Does it work end to end on BNB Chain? | Yes: a vault was created, funded and used, from the SDK and from the app |
| What does it cost? | A typical request takes 0.5 to 2 seconds instead of about 0.1 |

## 1. Every outbound flow

### Web app

| Flow | Route | Reason, if clearnet |
|---|---|---|
| BNB Chain RPC: reads | mixnet | |
| BNB Chain RPC: sending signed transactions | mixnet | |
| Wintr's API: token list, prices, swap quotes, scam checks, alerts, names | mixnet | |
| Explorer and file storage reads | mixnet | |
| Page analytics | not sent | Switched off while the private network is on |
| The site's own pages and scripts | clearnet | The browser loads the site before any of its code can run |
| The chat assistant | clearnet | Its sign-in is a cookie, which the mixnet doesn't carry |
| WalletConnect's relay | clearnet | A WebSocket to a third party, only opened if you connect that way |
| A browser extension wallet's own requests | clearnet | They leave from the extension, outside the page's reach. The wallet made in the app has no such gap |
| Nym's directory and entry gateway | clearnet | Needed to join the mixnet |

### SDK (Node)

| Flow | Route | Reason, if clearnet |
|---|---|---|
| BNB Chain RPC: reads and sending signed transactions | mixnet | |
| Wintr's API: token list, swap quotes, queued sends, file records | mixnet | |
| Arweave gateways: reading files | mixnet | |
| Uploading files to Arweave | refused | The upload library makes its own connections, so the SDK refuses it while the private network is on |
| Nym's directory and entry gateway | clearnet | Needed to join the mixnet |

### Trading agent (Node and Python)

| Flow | Host | Route | One request took |
|---|---|---|---|
| Chain RPC: BSC testnet block number | `bsc-testnet.publicnode.com` | mixnet | 7.3 s |
| Market data: a BNB Chain token's pools | `api.dexscreener.com` | mixnet | 7.5 s |
| Market data: BNB Chain's top pools | `api.geckoterminal.com` | mixnet | 9.0 s |
| Scam check of a BNB Chain token | `www.wintrvault.com` | mixnet | 10.4 s |
| Followed wallets: BNB Chain RPC | `bsc-rpc.publicnode.com` | mixnet | 8.3 s |
| Perps prices | `api.hyperliquid.xyz` | mixnet | 10.6 s |
| Stock token list | `api.robinhood.com` | mixnet | 15.5 s |
| Lending rates (clearnet exception) | `yields.llama.fi` | clearnet, listed | 1.1 s |

Two more, outside the agent's own requests:

- **Lending rates** come from one public 3 MB file, the same for everyone. It stalls in the mixnet and names no wallet, so it is a
  listed exception.
- **The agent's database** is reached directly. It is Wintr's own and holds no user's IP.

Plugins that use the internet don't run with the private network on, because their sandbox makes its own connections.

## 2. The IP a server sees

An echo service (`api.ipify.org`) was asked for our IP both ways. Our own IP is masked here.

| | Without | Through the mixnet |
|---|---|---|
| Web app | 94.x.x.x | 31.14.238.220 |
| SDK | 94.x.x.x | 37.221.208.97 (a second echo service agreed) |
| Trading agent | 94.x.x.x | 185.100.86.113 |

## 3. Catching a bypass

Each guard was tested by making a direct request on purpose.

| Where | How it works | Result |
|---|---|---|
| Browser | `fetch` is wrapped before anything else runs. A request type that can't be routed (`XMLHttpRequest`, `sendBeacon`) is refused and shown on the page | refused |
| Node | Node's diagnostics channels report every HTTP request. One sent straight to a routed host is logged. A direct `fetch` is refused before it leaves | logged and refused |
| Python | Any name other than this machine, the database or a listed exception can't be looked up | refused |

Outside those deliberate tests, the guards saw **0** leaks in the agent's run and **0** in the SDK's.

**Limits.** In Node, a direct request made with the older `http` module is detected but not stopped. In the browser, a request made
inside someone else's frame or an extension is out of reach.

## 4. Latency

20 runs each, in milliseconds, median / 90th percentile. Joining the mixnet took 3.1 s here and is done once per
page or process. In a browser it took 5 to 33 s, and usually about 6.

| Flow (SDK) | Without | Through the mixnet | Failed (without / through) |
|---|---|---|---|
| eth_blockNumber | 84 / 152 | 551 / 2290 | 0 / 0 |
| eth_getBalance + eth_getCode | 93 / 115 | 2109 / 2952 | 0 / 0 |
| Wintr API: token list (BSC testnet) | 110 / 348 | 654 / 3359 | 0 / 0 |

## 5. End to end on BNB Smart Chain testnet

### From the SDK, every request through the mixnet

Vault: [0xc04534…7944](https://testnet.bscscan.com/address/0xc045348690c93a4a44a400b6cd99B1Ad13F97944)

| Step | Time | Transaction |
|---|---|---|
| Fund a new owner wallet (send tBNB) | 3.6 s | [0xe441df5c…](https://testnet.bscscan.com/tx/0xe441df5ca2cdda066d8dfc3026ceacaa690eab3182decec09e8cb26ea5356395) |
| Create a vault (delay 0) | 6.3 s | [0xad50ab39…](https://testnet.bscscan.com/tx/0xad50ab393bce7709b043d440534ff606c018938e8d747ec7b9044c49b78aeea6) |
| Fund the vault | 3.4 s | [0x567221d5…](https://testnet.bscscan.com/tx/0x567221d55db6dc2766db4f4fa8e58e18d452cb7674d4c048613693bc2af60508) |
| Two-key send from the vault (sign with a one-time key, submit, receipt) | 19.8 s | [0x1a11a493…](https://testnet.bscscan.com/tx/0x1a11a493f04ad914dc39ccdd0238519110f3b26adefd69997f437f48bd40b75b) |
| Read the vault state | 10.2 s |  |
| The second key alone freezes the vault | 18.9 s | [0x83ae7e9c…](https://testnet.bscscan.com/tx/0x83ae7e9c9a36e7707aa3ecf2cc0d9ce854de4498d2dcab990d5b7ba6b98d2dfe) |

### From the web app

A new browser with the private network on. This is the run in the demo video. Vault: [0x20349A…f6cD](https://testnet.bscscan.com/address/0x20349AFdC6DBdC0B3Cd6C0D1A28f67737b67f6cD)

| Step | Time |
|---|---|
| Join the mixnet | 6 s |
| Create the vault | 12 s |
| Prepare the send, until it asks for the second key | 8 s |
| Sign with both keys, send, and see it confirmed | 6 s |

By then the page had sent 105 RPC requests through the mixnet, with a median of 674 ms. None failed.
An earlier run, with other checks sharing the connection, was several times slower.

**One gap in this run:** the site was served from the test computer, which a Nym exit can't reach. So the page's 31 requests to
its own server, for pages and for Wintr's API, went there directly. The next section covers that server
through the mixnet, and so does the SDK's run above.

The test coins for the wallet and the vault were sent to them from outside the app.

### On the published site

The page is open at [wintrvault.com/private](https://www.wintrvault.com/private), so anyone can turn it on and run the checks. Our
run there, also on December 28:

| Check | Result |
|---|---|
| Join the mixnet | 8 s |
| IP a server saw | 185.100.86.124, a Nym exit, instead of ours |
| Direct request made on purpose | refused |
| BNB Chain testnet requests, median of 5 | 0.7 to 0.9 s, against 0.1 s direct |
| Wintr's own API through the mixnet, median of 5 | 0.8 s |

The rest of the site is behind a password until launch.

## What we don't claim

- This is network privacy. Addresses, amounts and transactions on chain stay public.
- The mixnet hides your IP. If you sign in or give an email for alerts, that still identifies you.
- The vault run in the app was made on a local copy of the site, not the published one.

## Run it yourself

The [README](README.md#run-it) has the commands. The web app shows the same checks live on its Private network page.
