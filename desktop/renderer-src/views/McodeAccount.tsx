import React, { useEffect, useRef, useState } from "react";
import type { DashBearBridge } from "../types.js";

type Api = DashBearBridge["mcodeAccount"];
type Account = Awaited<ReturnType<Api["status"]>>;
type Challenge = Parameters<Parameters<Api["onChallenge"]>[0]>[0];

function AuthorizationPage({ challenge }: { challenge?: Challenge }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!challenge || !host.current) return;
    const guest = document.createElement("webview");
    guest.setAttribute("partition", challenge.partition);
    guest.setAttribute("src", "about:blank#" + challenge.lease);
    guest.setAttribute("aria-label", "MiniMax 官方授权页");
    host.current.appendChild(guest);
    return () => guest.remove();
  }, [challenge]);
  return <div className="wb-auth-page" ref={host}>
    {!challenge && <span role="status">正在连接 MiniMax…</span>}
  </div>;
}

// Start only on an explicit click. Lifecycle effects never initiate a login.
export function useMcodeAccount(enabled = true) {
  const api = enabled ? window.dashbear.mcodeAccount : undefined;
  const [account, setAccount] = useState<Account>();
  const [region, setRegion] = useState<Account["region"]>("cn");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [challenge, setChallenge] = useState<Challenge>();
  const [scan, rescan] = useState(0);
  const request = useRef("");
  const cancel = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!api) return;
    let live = true;
    void api.status().then(info => {
      if (live) { setAccount(info); setRegion(info.region); }
    }).catch(() => { if (live) setNotice("无法读取独立账号，请检查 MiniMax Code 数据目录。"); });
    const off = api.onChallenge(next => { if (next.id === request.current) setChallenge(next); });
    return () => {
      live = false;
      off();
      const id = request.current;
      request.current = "";
      if (id) void api.cancel(id).catch(() => {});
    };
  }, [api, scan]);
  useEffect(() => { if (pending) cancel.current?.focus(); }, [pending]);

  async function login() {
    if (!api || request.current) return;
    const id = crypto.randomUUID();
    request.current = id;
    setNotice("");
    setPending(true);
    try {
      const result = await api.login(id, region);
      if (request.current !== id) return;
      if (result === "signedIn") {
        setAccount({ region, status: "signedIn", selected: account?.selected });
        window.dispatchEvent(new Event("dashbear:mcode-signed-in"));
      } else if (result === "timeout") setNotice("授权超时，请重新登录。");
      else if (result === "failed") setNotice("未完成授权，请检查网络、账号地区或更新 MiniMax Code 后重试。");
      else setNotice("已取消登录");
    } catch {
      if (request.current === id) setNotice("无法启动登录，请检查 MiniMax Code 是否可用。");
    } finally {
      if (request.current === id) {
        request.current = "";
        setPending(false);
        setChallenge(undefined);
        requestAnimationFrame(() => trigger.current?.focus());
      }
    }
  }
  const signedIn = account?.status === "signedIn";
  const status = signedIn ? (account.region === "cn" ? "国内站已登录" : "国际站已登录")
    : account?.status === "expired" ? "登录已失效" : "未登录";
  return {
    selected: account?.selected,
    refresh: () => rescan(n => n + 1),
    controls: api && <div className="wb-mcode-account">
      <small role="status">DashBear 独立账号 · {account ? status : notice || "正在检查"}{account && notice && " · " + notice}</small>
      <select aria-label="MiniMax 账号地区" value={region} disabled={pending}
        onChange={e => setRegion(e.target.value === "en" ? "en" : "cn")}>
        <option value="cn">国内站</option>
        <option value="en">国际站</option>
      </select>
      <button type="button" className={signedIn ? "db-btn" : "db-btn primary"} ref={trigger}
        disabled={pending || !account} onClick={() => void login()}>
        {signedIn ? account.region === region ? "重新验证" : "切换并登录" : "登录 MiniMax"}
      </button>
    </div>,
    panel: api && pending && <div className="wb wb-auth-panel">
      <div className="wb-row">
        <button type="button" className="db-btn" ref={cancel}
          onClick={() => void api.cancel(request.current).catch(() => {})}>取消登录</button>
        <h2>登录 MiniMax · {region === "cn" ? "国内站" : "国际站"}</h2>
      </div>
      <p className="wb-muted" role="status">
        仅用于 DashBear，日常客户端的登录保持不变。
        {challenge && <>请核对本次设备码 <strong>{challenge.code}</strong>，勿转发。</>}
      </p>
      <AuthorizationPage challenge={challenge} />
    </div>,
  };
}
