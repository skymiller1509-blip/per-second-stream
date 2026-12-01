import {
  createPublicClient,
  createWalletClient,
  custom,
  formatUnits,
  http,
  parseUnits,
  type Address,
  type Chain,
} from "viem";
import { ERC20_ABI, STREAM_ABI } from "./stream-abi";
import "./style.css";
import * as sfx from "./sounds";

// ---- Aevum testnet, verified against the official starter kit docs ----
// Chain 44005, RPC https://rpc-test.qday.info (HTTPS only, no WebSocket),
// explorer https://explorer-test.qday.info, gas token tQDAY (18 decimals).
export const AEVUM: Chain = {
  id: 44005,
  name: "Aevum Testnet",
  nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc-test.qday.info"] } },
  blockExplorers: {
    default: { name: "Aevum Explorer", url: "https://explorer-test.qday.info" },
  },
};

export const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483" as Address;
const TUSD8_DECIMALS = 6;

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const input = (id: string) => document.getElementById(id) as HTMLInputElement;

const publicClient = createPublicClient({ chain: AEVUM, transport: http() });

let account: Address | null = null;
let streamAddress: Address | null = null;

function loadStreamAddress() {
  const saved =
    localStorage.getItem("streamAddress") ||
    import.meta.env.VITE_STREAM_ADDRESS ||
    "0xbc6dD8c5c9E2a36A55c716339aBfF404b68F4D97";
  if (/^0x[0-9a-fA-F]{40}$/.test(saved)) {
    streamAddress = saved as Address;
    input("contract-address").value = saved;
    $("contract-status").textContent = "Saved.";
  } else {
    $("contract-status").textContent =
      "No contract set yet — paste the deployed Stream address.";
  }
}

function fmtTusd8(amount: bigint): string {
  return formatUnits(amount, TUSD8_DECIMALS);
}

function short(addr: string): string {
  return addr.slice(0, 6) + "…" + addr.slice(-4);
}

async function refreshBalances() {
  if (!account) return;
  const [tusd8, gas] = await Promise.all([
    publicClient.readContract({
      address: TUSD8,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [account],
    }),
    publicClient.getBalance({ address: account }),
  ]);
  $("balances").textContent =
    `tUSD8: ${fmtTusd8(tusd8)} · tQDAY (gas): ${formatUnits(gas, 18)}`;
}

type StreamRow = {
  id: bigint;
  employer: Address;
  freelancer: Address;
  ratePerSecond: bigint;
  startTime: bigint;
  duration: bigint;
  deposited: bigint;
  withdrawn: bigint;
  cancelled: boolean;
};

async function loadStreams(): Promise<StreamRow[]> {
  if (!streamAddress || !account) return [];
  const next = await publicClient.readContract({
    address: streamAddress,
    abi: STREAM_ABI,
    functionName: "nextStreamId",
  });
  const rows: StreamRow[] = [];
  for (let i = 0n; i < next; i++) {
    const s = (await publicClient.readContract({
      address: streamAddress,
      abi: STREAM_ABI,
      functionName: "streams",
      args: [i],
    })) as readonly [Address, Address, bigint, bigint, bigint, bigint, bigint, boolean];
    const [employer, freelancer, ratePerSecond, startTime, duration, deposited, withdrawn, cancelled] = s;
    // Compare addresses case-insensitively: the chain returns checksummed
    // mixed-case addresses while the wallet can return lowercase, and a
    // strict === then hides every stream from its own owner.
    if (
      employer.toLowerCase() === account.toLowerCase() ||
      freelancer.toLowerCase() === account.toLowerCase()
    ) {
      rows.push({ id: i, employer, freelancer, ratePerSecond, startTime, duration, deposited, withdrawn, cancelled });
    }
  }
  return rows;
}

async function renderStreams() {
  const box = $("streams");
  if (!streamAddress) {
    box.innerHTML = "<p class='muted'>Set the Stream contract address first.</p>";
    return;
  }
  if (!account) {
    box.innerHTML = "<p class='muted'>Connect your wallet to see your streams.</p>";
    return;
  }
  const rows = await loadStreams();
  if (rows.length === 0) {
    box.innerHTML = "<p class='muted'>No streams yet. Start one above.</p>";
    return;
  }
  // Build the new cards off-screen first, then swap them in once, so the
  // list never blinks empty while the chain reads are still running.
  const frag = document.createDocumentFragment();
  for (const r of rows) {
    const accrued = await publicClient.readContract({
      address: streamAddress,
      abi: STREAM_ABI,
      functionName: "accrued",
      args: [r.id],
    });
    const prev = lastAccrued.get(r.id);
    const ticked = prev !== undefined && accrued > prev && !r.cancelled;
    if (ticked) sfx.tick();
    lastAccrued.set(r.id, accrued);
    const now = BigInt(Math.floor(Date.now() / 1000));
    const elapsed = now > r.startTime ? now - r.startTime : 0n;
    const capped = elapsed > r.duration ? r.duration : elapsed;
    const progress = Number((capped * 100n) / r.duration);
    const isFreelancer = r.freelancer.toLowerCase() === account.toLowerCase();
    const isEmployer = r.employer.toLowerCase() === account.toLowerCase();

    const card = document.createElement("div");
    card.className = "card";
    const liveBadge = r.cancelled
      ? "· cancelled"
      : capped < r.duration
        ? ' <span class="live-badge">● LIVE</span>'
        : " · finished";
    card.innerHTML = `
      <div><strong>Stream #${r.id}</strong>${liveBadge}</div>
      <div>Freelancer: ${short(r.freelancer)} ${isFreelancer ? "(you)" : ""}</div>
      <div>Employer: ${short(r.employer)} ${isEmployer ? "(you)" : ""}</div>
      <div>Rate: ${fmtTusd8(r.ratePerSecond)} tUSD8 / second</div>
      <div>Deposited: ${fmtTusd8(r.deposited)} tUSD8 · Withdrawn: ${fmtTusd8(r.withdrawn)} tUSD8</div>
      <div>Elapsed: ${capped.toString()}s of ${r.duration.toString()}s (${progress}%)</div>
      <div class="bar"><div class="fill" style="width:${progress}%"></div></div>
      <div class="accrued${ticked ? " pop" : ""}">Accrued now: <strong>${fmtTusd8(accrued)} tUSD8</strong></div>
    `;
    if (isFreelancer && !r.cancelled && accrued > 0n) {
      const b = document.createElement("button");
      b.textContent = `Withdraw ${fmtTusd8(accrued)} tUSD8`;
      b.onclick = () => doWithdraw(r.id);
      card.appendChild(b);
    }
    if (isEmployer && !r.cancelled) {
      const b = document.createElement("button");
      b.textContent = "Cancel stream (refund unaccrued)";
      b.onclick = () => doCancel(r.id);
      card.appendChild(b);
    }
    frag.appendChild(card);
  }
  box.innerHTML = "";
  box.appendChild(frag);
}

// ---- Multi-wallet provider discovery (v4) ----
// Eddie's laptop Chrome has BOTH MetaMask and OKX Wallet installed. Both
// inject window.ethereum and whichever injects last wins it, so reading
// only window.ethereum can land on the wrong wallet: MetaMask was never
// authorised for this site, so eth_accounts returns [] and the page sat
// silently disconnected through refresh, tab close and a fresh URL.
// Discover every provider instead and use whichever one actually
// returns an authorised account.
const VERSION = "v4 · multi-wallet reconnect";
// The OKX account Eddie films with (holds the faucet tUSD8). If several
// wallets return an authorised account, prefer the one holding this one,
// so the page never silently connects her MetaMask account instead.
const OKX_FILMING_ADDRESS = "0x170d24bd72c774807ede3716ccd43e8e98914fe2";
const AEVUM_CHAIN_ID_HEX = "0xabe5";

type Eip1193Provider = {
  request: (args: {
    method: string;
    params?: unknown[] | Record<string, unknown>;
  }) => Promise<unknown>;
  isMetaMask?: boolean;
  isOkxWallet?: boolean;
  providers?: Eip1193Provider[];
};

type FoundProvider = { provider: Eip1193Provider; label: string; source: string };

function labelProvider(p: Eip1193Provider, rdns?: string): string {
  if (p.isOkxWallet || rdns === "com.okx.wallet") return "OKX Wallet";
  if (p.isMetaMask || rdns === "io.metamask") return "MetaMask";
  if (rdns) return rdns;
  return "Browser wallet";
}

function providerRank(label: string): number {
  if (label === "OKX Wallet") return 0;
  if (label === "MetaMask") return 1;
  return 2;
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      window.setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms),
    ),
  ]);
}

async function discoverProviders(): Promise<FoundProvider[]> {
  const found: FoundProvider[] = [];
  const seen = new Set<unknown>();
  const add = (p: unknown, label: string, source: string) => {
    if (!p || typeof p !== "object") return;
    const prov = p as Eip1193Provider;
    if (typeof prov.request !== "function") return;
    if (seen.has(prov)) return;
    seen.add(prov);
    found.push({ provider: prov, label, source });
  };
  const w = window as unknown as {
    ethereum?: Eip1193Provider;
    okxwallet?: Eip1193Provider;
  };
  if (w.ethereum?.providers) {
    for (const p of w.ethereum.providers) add(p, labelProvider(p), "window.ethereum.providers");
  }
  if (w.ethereum) add(w.ethereum, labelProvider(w.ethereum), "window.ethereum");
  if (w.okxwallet) add(w.okxwallet, labelProvider(w.okxwallet, "com.okx.wallet"), "window.okxwallet");
  // EIP-6963: wallets announce themselves when asked. Listen first, then
  // ask, then wait briefly — some wallets only announce after the request.
  const announced: Array<{ provider: Eip1193Provider; name: string; rdns: string }> = [];
  const onAnnounce = (e: Event) => {
    const detail = (e as CustomEvent).detail as
      | { provider?: Eip1193Provider; info?: { name?: string; rdns?: string } }
      | undefined;
    if (detail?.provider) {
      announced.push({
        provider: detail.provider,
        name: detail.info?.name ?? "",
        rdns: detail.info?.rdns ?? "",
      });
    }
  };
  window.addEventListener("eip6963:announceProvider", onAnnounce as EventListener);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  await new Promise((r) => window.setTimeout(r, 700));
  window.removeEventListener("eip6963:announceProvider", onAnnounce as EventListener);
  for (const a of announced) {
    add(a.provider, a.name || labelProvider(a.provider, a.rdns), `EIP-6963 (${a.rdns || "?"})`);
  }
  return found;
}

async function probeAccounts(p: Eip1193Provider): Promise<{ accounts: string[]; error?: string }> {
  try {
    const res = await withTimeout(p.request({ method: "eth_accounts" }), 3000, "eth_accounts");
    const accounts = Array.isArray(res)
      ? res.filter((a): a is string => typeof a === "string")
      : [];
    return { accounts };
  } catch (e) {
    return { accounts: [], error: (e as Error).message };
  }
}

let activeProvider: Eip1193Provider | null = null;

type AuthorisedPick = { provider: Eip1193Provider; label: string; account: string };

async function findAuthorisedProvider(): Promise<{
  found: FoundProvider[];
  picked: AuthorisedPick | null;
  diag: string;
}> {
  let found: FoundProvider[] = [];
  try {
    found = await discoverProviders();
  } catch (e) {
    return { found, picked: null, diag: `Wallet discovery failed: ${(e as Error).message}` };
  }
  if (found.length === 0) {
    return {
      found,
      picked: null,
      diag: "No wallet answered in this browser (checked window.ethereum, window.okxwallet and EIP-6963). Open this page in Chrome with OKX Wallet installed and unlocked.",
    };
  }
  const lines: string[] = [];
  let picked: AuthorisedPick | null = null;
  for (const f of found) {
    const { accounts, error } = await probeAccounts(f.provider);
    if (accounts.length > 0) {
      lines.push(
        `${f.label}: authorised as ${short(accounts[0])}${accounts.length > 1 ? ` (+${accounts.length - 1} more)` : ""}`,
      );
      if (!picked) picked = { provider: f.provider, label: f.label, account: accounts[0] };
      const filming = accounts.find((a) => a.toLowerCase() === OKX_FILMING_ADDRESS);
      if (filming) picked = { provider: f.provider, label: f.label, account: filming };
    } else {
      lines.push(
        `${f.label}: no authorised account${error ? ` (${error})` : " — this site is not authorised there"}`,
      );
    }
  }
  return { found, picked, diag: `Found ${found.length} wallet${found.length > 1 ? "s" : ""}: ${lines.join(" · ")}` };
}

// Use the already-connected provider, or discover one. Throws a plain
// diagnostic (never a silent failure) when nothing is authorised.
async function ensureConnectedProvider(): Promise<Eip1193Provider> {
  if (activeProvider) return activeProvider;
  const res = await findAuthorisedProvider();
  if (res.picked) {
    activeProvider = res.picked.provider;
    account = res.picked.account as Address;
    $("wallet-info").textContent = `Connected: ${short(account)} (${res.picked.label})`;
    $("wallet-diag").textContent = res.diag;
    return activeProvider;
  }
  throw new Error(res.diag);
}

// viem refuses to even show the wallet popup when the wallet sits on the
// wrong chain (ChainMismatchError), so an Approve press can die before it
// ever reaches the wallet. Switch to Aevum testnet first.
async function ensureAevumChain(p: Eip1193Provider): Promise<void> {
  const chainId = (await withTimeout(p.request({ method: "eth_chainId" }), 3000, "eth_chainId")) as string;
  if (typeof chainId === "string" && chainId.toLowerCase() === AEVUM_CHAIN_ID_HEX) return;
  try {
    await withTimeout(
      p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: AEVUM_CHAIN_ID_HEX }] }),
      20000,
      "wallet_switchEthereumChain",
    );
  } catch (e) {
    const code = (e as { code?: number }).code;
    if (code === 4902) {
      await withTimeout(
        p.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: AEVUM_CHAIN_ID_HEX,
              chainName: "Aevum Testnet",
              nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
              rpcUrls: ["https://rpc-test.qday.info"],
              blockExplorerUrls: ["https://explorer-test.qday.info"],
            },
          ],
        }),
        20000,
        "wallet_addEthereumChain",
      );
    } else {
      throw e;
    }
  }
  const after = (await withTimeout(p.request({ method: "eth_chainId" }), 3000, "eth_chainId")) as string;
  if (typeof after !== "string" || after.toLowerCase() !== AEVUM_CHAIN_ID_HEX) {
    throw new Error(
      `Wallet is on chain ${after}, not Aevum testnet (44005). Switch it to Aevum testnet in the wallet and try again.`,
    );
  }
}

function walletClient() {
  const eth = activeProvider ?? (window as unknown as { ethereum?: unknown }).ethereum;
  if (!eth) {
    throw new Error(
      "No wallet found in this browser. Open this page in Chrome with OKX Wallet (or MetaMask) installed and unlocked.",
    );
  }
  return createWalletClient({ chain: AEVUM, transport: custom(eth as never) });
}

async function doWithdraw(id: bigint) {
  if (!streamAddress || !account) return;
  try {
    $("streams-status").textContent = "Checking wallet…";
    const provider = await ensureConnectedProvider();
    await ensureAevumChain(provider);
    const client = walletClient();
    const hash = await client.writeContract({
      address: streamAddress,
      abi: STREAM_ABI,
      functionName: "withdraw",
      args: [id],
      account,
      chain: AEVUM,
      type: "legacy", // Aevum uses legacy (type 0) transactions
    });
    $("streams-status").textContent = "Withdraw sent — waiting for the chain…";
    await publicClient.waitForTransactionReceipt({ hash });
    sfx.jingle();
    $("streams-status").textContent = "";
    await renderStreams();
    await refreshBalances();
  } catch (e) {
    // Before this fix a failed withdraw threw an unhandled rejection and
    // the page did nothing visible at all. Show the real reason instead.
    $("streams-status").textContent = `Withdraw did not go through: ${(e as Error).message}`;
  }
}

async function doCancel(id: bigint) {
  if (!streamAddress || !account) return;
  try {
    $("streams-status").textContent = "Checking wallet…";
    const provider = await ensureConnectedProvider();
    await ensureAevumChain(provider);
    const client = walletClient();
    const hash = await client.writeContract({
      address: streamAddress,
      abi: STREAM_ABI,
      functionName: "cancel",
      args: [id],
      account,
      chain: AEVUM,
      type: "legacy",
    });
    $("streams-status").textContent = "Cancel sent — waiting for the chain…";
    await publicClient.waitForTransactionReceipt({ hash });
    sfx.jingle();
    $("streams-status").textContent = "";
    await renderStreams();
    await refreshBalances();
  } catch (e) {
    $("streams-status").textContent = `Cancel did not go through: ${(e as Error).message}`;
  }
}

function updateDepositPreview() {
  const rate = input("rate").value;
  const hours = input("duration-hours").value;
  if (!rate || !hours) {
    $("deposit-preview").textContent = "";
    return;
  }
  try {
    const deposit = parseUnits(rate, TUSD8_DECIMALS) * BigInt(Math.round(Number(hours) * 3600));
    $("deposit-preview").textContent = `Total locked in the stream: ${fmtTusd8(deposit)} tUSD8.`;
  } catch {
    $("deposit-preview").textContent = "";
  }
}

$("save-contract").onclick = () => {
  const v = input("contract-address").value.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) {
    $("contract-status").textContent = "That is not a valid address.";
    return;
  }
  localStorage.setItem("streamAddress", v);
  streamAddress = v as Address;
  $("contract-status").textContent = "Saved.";
  renderStreams();
};

$("add-network").onclick = async () => {
  try {
    $("wallet-info").textContent = "Looking for your wallet…";
    const found = await discoverProviders();
    if (found.length === 0) {
      $("wallet-info").textContent =
        "No wallet found in this browser. Open this page in Chrome with OKX Wallet (or MetaMask) installed and unlocked.";
      return;
    }
    // Prefer OKX Wallet — that is the wallet the demo films with.
    const ordered = [...found].sort((a, b) => providerRank(a.label) - providerRank(b.label));
    const provider = ordered[0].provider;
    $("wallet-info").textContent = `Adding Aevum testnet to ${ordered[0].label} — check for a popup…`;
    await ensureAevumChain(provider);
    $("wallet-info").textContent = `Aevum testnet is set in ${ordered[0].label}. Now press Connect wallet.`;
  } catch (e) {
    // Before this fix a failed add-network rejected with no handler at all.
    $("wallet-info").textContent = `Could not add Aevum testnet: ${(e as Error).message}`;
  }
};

$("connect").onclick = async () => {
  $("wallet-info").textContent = "Looking for wallets in this browser…";
  $("wallet-diag").textContent = "";
  try {
    const found = await discoverProviders();
    if (found.length === 0) {
      $("wallet-info").textContent =
        "No wallet found in this browser. Open this page in Chrome with OKX Wallet (or MetaMask) installed and unlocked.";
      $("wallet-diag").textContent =
        "Checked window.ethereum, window.okxwallet and EIP-6963 — nothing answered.";
      return;
    }
    // Try OKX Wallet first, then MetaMask, then the rest. Stop as soon as
    // one returns an account; stop entirely if she closes a popup (4001)
    // instead of popping up a different wallet behind her back.
    const ordered = [...found].sort((a, b) => providerRank(a.label) - providerRank(b.label));
    const errors: string[] = [];
    for (const f of ordered) {
      try {
        $("wallet-info").textContent = `Asking ${f.label} to connect — check for a popup…`;
        const res = await withTimeout(
          f.provider.request({ method: "eth_requestAccounts" }),
          60000,
          `Connect ${f.label}`,
        );
        const accounts = Array.isArray(res)
          ? res.filter((a): a is string => typeof a === "string")
          : [];
        if (accounts.length > 0) {
          activeProvider = f.provider;
          account = accounts[0] as Address;
          $("wallet-info").textContent = `Connected: ${short(account)} (${f.label})`;
          $("wallet-diag").textContent = `Using ${f.label}.`;
          try {
            await refreshBalances();
            await renderStreams();
          } catch {
            // Chain reads failed — the wallet is still connected; the
            // list retries every second.
          }
          return;
        }
        errors.push(`${f.label}: returned no account`);
      } catch (e) {
        const code = (e as { code?: number }).code;
        if (code === 4001) {
          $("wallet-info").textContent = "You closed the wallet window. Press Connect wallet again and pick your OKX wallet.";
          $("wallet-diag").textContent = errors.join(" · ");
          return;
        }
        errors.push(`${f.label}: ${(e as Error).message}`);
      }
    }
    $("wallet-info").textContent = "Could not connect to any wallet.";
    $("wallet-diag").textContent = errors.join(" · ");
  } catch (e) {
    $("wallet-info").textContent = `Could not connect: ${(e as Error).message}`;
  }
};

$("approve").onclick = async () => {
  if (!streamAddress) {
    $("create-status").textContent = "Save the Stream contract address first.";
    return;
  }
  if (!account) {
    $("create-status").textContent = "Press Connect wallet first.";
    return;
  }
  if (!input("rate").value || !input("duration-hours").value) {
    $("create-status").textContent = "Type the rate and duration first.";
    return;
  }
  try {
    const rate = parseUnits(input("rate").value, TUSD8_DECIMALS);
    const duration = BigInt(Math.round(Number(input("duration-hours").value) * 3600));
    const deposit = rate * duration;
    if (deposit <= 0n || duration <= 0n) {
      $("create-status").textContent = "That duration is too short — the deposit is 0. Tap 30 seconds and try again.";
      return;
    }
    // If the approval already landed but the page missed it, do not ask
    // the wallet again: go straight to Start stream.
    $("create-status").textContent = "Checking wallet and network…";
    const provider = await ensureConnectedProvider();
    $("create-status").textContent = "Making sure your wallet is on Aevum testnet — check for a popup…";
    await ensureAevumChain(provider);
    const allowed = await publicClient.readContract({
      address: TUSD8,
      abi: ERC20_ABI,
      functionName: "allowance",
      args: [account, streamAddress],
    });
    if (allowed >= deposit) {
      $("create-status").textContent = `Already approved ${fmtTusd8(deposit)} tUSD8. Now press "Start stream".`;
      sfx.chime();
      return;
    }
    $("create-status").textContent = "Sending approval…";
    const client = walletClient();
    const hash = await client.writeContract({
      address: TUSD8,
      abi: ERC20_ABI,
      functionName: "approve",
      args: [streamAddress, deposit],
      account,
      chain: AEVUM,
      type: "legacy",
    });
    await publicClient.waitForTransactionReceipt({ hash });
    sfx.chime();
    $("create-status").textContent = `Approved ${fmtTusd8(deposit)} tUSD8. Now press "Start stream".`;
  } catch (e) {
    // Before this fix a rejected or failed approval left the page stuck on
    // "Sending approval…" with no error shown. Show the reason instead.
    $("create-status").textContent = `Approval did not go through: ${(e as Error).message}. Press "1. Approve tUSD8" again.`;
  }
};

$("create").onclick = async () => {
  if (!streamAddress) {
    $("create-status").textContent = "Save the Stream contract address first.";
    return;
  }
  if (!account) {
    $("create-status").textContent = "Press Connect wallet first.";
    return;
  }
  const freelancer = input("freelancer").value.trim() as Address;
  if (!/^0x[0-9a-fA-F]{40}$/.test(freelancer)) {
    $("create-status").textContent = "Freelancer address is not valid.";
    return;
  }
  if (!input("rate").value || !input("duration-hours").value) {
    $("create-status").textContent = "Type the rate and duration first.";
    return;
  }
  const rate = parseUnits(input("rate").value, TUSD8_DECIMALS);
  const duration = BigInt(Math.round(Number(input("duration-hours").value) * 3600));
  const deposit = rate * duration;
  if (deposit <= 0n || duration <= 0n) {
    $("create-status").textContent = "That duration is too short — the deposit is 0. Tap 30 seconds and try again.";
    return;
  }
  try {
    $("create-status").textContent = "Checking wallet and network…";
    const provider = await ensureConnectedProvider();
    $("create-status").textContent = "Making sure your wallet is on Aevum testnet — check for a popup…";
    await ensureAevumChain(provider);
    $("create-status").textContent = "Starting stream…";
    const client = walletClient();
    const hash = await client.writeContract({
      address: streamAddress,
      abi: STREAM_ABI,
      functionName: "createStream",
      args: [freelancer, rate, duration],
      account,
      chain: AEVUM,
      type: "legacy",
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    $("create-status").textContent = `Stream started! Pay is falling like snow. Tx: ${receipt.transactionHash}`;
    sfx.chime();
    burstConfetti();
    await renderStreams();
    await refreshBalances();
  } catch (e) {
    sfx.error();
    $("create-status").textContent = `Failed: ${(e as Error).message}`;
  }
};

$("refresh").onclick = () => renderStreams();
input("rate").oninput = updateDepositPreview;
input("duration-hours").oninput = updateDepositPreview;

// Duration presets: tapping one fills the duration field, so nobody has
// to type a fiddly decimal like 0.0083 for 30 seconds.
function setDuration(hours: string) {
  input("duration-hours").value = hours;
  updateDepositPreview();
}
$("preset-30s").onclick = () => setDuration("0.0083");
$("preset-90s").onclick = () => setDuration("0.025");
$("preset-5m").onclick = () => setDuration("0.0833");

// ---- Christmas: snowfall, sound toggle, unlock audio on first tap ----
const lastAccrued = new Map<bigint, bigint>();
function makeSnow() {
  const box = document.getElementById("snow");
  if (!box) return;
  const flakes = ["❄", "❅", "❆"];
  for (let i = 0; i < 60; i++) {
    const f = document.createElement("span");
    f.className = "flake";
    f.textContent = flakes[i % flakes.length];
    f.style.left = `${Math.random() * 100}%`;
    f.style.fontSize = `${10 + Math.random() * 16}px`;
    f.style.animationDuration = `${7 + Math.random() * 9}s, ${2 + Math.random() * 2}s`;
    f.style.animationDelay = `${-Math.random() * 16}s, 0s`;
    box.appendChild(f);
  }
}
function refreshSoundToggle() {
  $("sound-toggle").textContent = sfx.isEnabled() ? "🔊 Sound on" : "🔇 Sound off";
}
function burstConfetti() {
  const box = document.getElementById("confetti");
  if (!box) return;
  const colors = ["#c0392b", "#d4af37", "#14532d", "#ffffff", "#7db8e8"];
  for (let i = 0; i < 50; i++) {
    const p = document.createElement("span");
    p.className = "confetti-piece";
    p.style.left = `${Math.random() * 100}%`;
    p.style.background = colors[i % colors.length];
    p.style.animationDuration = `${1.6 + Math.random() * 1.6}s`;
    p.style.animationDelay = `${Math.random() * 0.4}s`;
    box.appendChild(p);
  }
  window.setTimeout(() => {
    box.innerHTML = "";
  }, 4000);
}
$("sound-toggle").onclick = () => {
  sfx.unlock();
  sfx.setEnabled(!sfx.isEnabled());
  refreshSoundToggle();
  if (sfx.isEnabled()) sfx.pop();
};
document.addEventListener("pointerdown", () => sfx.unlock(), { once: true });
document.addEventListener("click", (e) => {
  if ((e.target as HTMLElement).closest("button")) sfx.pop();
});
makeSnow();
refreshSoundToggle();

loadStreamAddress();
updateDepositPreview();
const versionEl = document.getElementById("version");
if (versionEl) versionEl.textContent = VERSION;
// Reconnect silently on refresh: probe EVERY wallet in the browser and
// use whichever one already authorised this site. If none did, say so on
// the page (with what was found) instead of silently staying disconnected.
(async () => {
  try {
    const res = await findAuthorisedProvider();
    if (res.picked) {
      activeProvider = res.picked.provider;
      account = res.picked.account as Address;
      $("wallet-info").textContent = `Connected: ${short(account)} (${res.picked.label})`;
      $("wallet-diag").textContent = res.diag;
      try {
        await refreshBalances();
        await renderStreams();
      } catch {
        // Chain reads failed — the wallet is still connected; the list
        // retries every second.
      }
    } else {
      $("wallet-info").textContent = "Not connected yet — press Connect wallet.";
      $("wallet-diag").textContent = res.diag;
    }
  } catch (e) {
    $("wallet-info").textContent = "Not connected yet — press Connect wallet.";
    $("wallet-diag").textContent = `Wallet check failed: ${(e as Error).message}`;
  }
})();
// Balances tick live: re-read the chain every second.
setInterval(() => {
  if (account && streamAddress) {
    renderStreams().catch(() => undefined);
    refreshBalances().catch(() => undefined);
  }
}, 1000);
