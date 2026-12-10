import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createIcqqSdkFactory, createIcqqNativeSdkFactory, type NativeIcqqClient } from "./sdk.ts";
const scope = { adapter: "icqq" as const, instance: "test", account: "12345" };
async function fixture(mode: "online" | "challenge" | "pending" | "mismatch" = "online") {
  const directory = await mkdtemp(join(tmpdir(), "lotus-icqq-sdk-"));
  const bus = new EventEmitter();
  let online = false, terminated = 0, imports = 0;
  const configs: Record<string, unknown>[] = [], logins: unknown[][] = [];
  const native = Object.assign(bus, {
    uin: 0, isOnline: () => online,
    login: (account: number, password?: string) => {
      logins.push([account, password]); native.uin = mode === "mismatch" ? 67890 : account;
      if (mode === "online" || mode === "mismatch") { online = true; bus.emit("system.online"); }
      else if (mode === "challenge") bus.emit("system.login.slider", { token: "secret" });
    },
    terminate: () => { online = false; terminated++; },
    pickFriend: () => ({ sendMsg: async () => ({}) }), pickGroup: () => ({ sendMsg: async () => ({}) }),
  });
  const factory = createIcqqNativeSdkFactory({ dataDirectory: directory, password: "private-password",
    importModule: async () => { imports++; return { createClient: (config: Record<string, unknown>) => {
      configs.push(config); return native as NativeIcqqClient;
    } }; }, loginTimeoutMs: 50 });
  return { factory, native, bus, configs, logins, counts: () => ({ terminated, imports }), cleanup: () => rm(directory, { recursive: true, force: true }) };
}
test("fixed SDK uses config-only constructor and explicit account login; listeners dispose", async () => {
  const f = await fixture();
  try {
    expect(f.counts().imports).toBe(0);
    const lease = await f.factory(scope, new AbortController().signal);
    expect(f.logins).toEqual([[12345, "private-password"]]);
    expect(f.configs[0]).toMatchObject({ reconn_interval: 0, log_level: "off" });
    expect(String(f.configs[0]?.data_dir)).toEndWith("/74657374/12345");
    let received = 0;
    const dispose = lease.client.on("message", () => received++);
    f.bus.emit("message", {}); dispose(); f.bus.emit("message", {});
    expect(received).toBe(1); await lease.close(); await lease.close();
    expect(f.counts()).toEqual({ terminated: 1, imports: 1 }); expect(f.bus.eventNames()).toEqual([]);
  } finally { await f.cleanup(); }
});
test("challenge stops without exposing payload or submitting verification", async () => {
  const f = await fixture("challenge");
  try {
    await expect(f.factory(scope, new AbortController().signal)).rejects.toThrow("icqq:login-action-required");
    expect(f.counts().terminated).toBe(1); expect(f.bus.eventNames()).toEqual([]);
  } finally { await f.cleanup(); }
});
test("abort during login releases connection and listeners", async () => {
  const f = await fixture("pending"), controller = new AbortController();
  try {
    const promise = f.factory(scope, controller.signal);
    await new Promise(resolve => setTimeout(resolve, 5)); controller.abort();
    await expect(promise).rejects.toThrow("icqq:aborted");
    expect(f.counts().terminated).toBe(1); expect(f.bus.eventNames()).toEqual([]);
  } finally { await f.cleanup(); }
});
test("unanswered login times out and mismatched online account is rejected", async () => {
  for (const [mode, code] of [["pending", "login-timeout"], ["mismatch", "account-mismatch"]] as const) {
    const f = await fixture(mode);
    try {
      await expect(f.factory(scope, new AbortController().signal)).rejects.toThrow(`icqq:${code}`);
      expect(f.counts().terminated).toBe(1); expect(f.bus.eventNames()).toEqual([]);
    } finally { await f.cleanup(); }
  }
});
test("disconnect invalidates lease even if underlying SDK later reconnects", async () => {
  const f = await fixture();
  try {
    const lease = await f.factory(scope, new AbortController().signal);
    let received = 0; const dispose = lease.client.on("message", () => received++);
    expect(lease.client.isOnline()).toBe(true); expect(lease.offlineSignal.aborted).toBe(false);
    f.bus.emit("system.offline.network", { message: "private details" });
    expect(lease.client.isOnline()).toBe(false); expect(lease.offlineSignal.aborted).toBe(true);
    f.bus.emit("system.online"); f.bus.emit("message", {}); expect(received).toBe(0);
    dispose(); await lease.close();
  } finally { await f.cleanup(); }
});
test("already aborted endpoint never imports private dependency", async () => {
  const f = await fixture(), c = new AbortController(); c.abort();
  try {
    await expect(f.factory(scope, c.signal)).rejects.toBeDefined(); expect(f.counts().imports).toBe(0);
  } finally { await f.cleanup(); }
});

test("interactive slider can complete via explicit callback and stale actions reject", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lotus-icqq-challenge-"));
  const bus = new EventEmitter();
  const native = Object.assign(bus, {
    uin: 0, online: false, isOnline() { return this.online; },
    login(account: number) { this.uin = account; bus.emit("system.login.slider", { url: "https://verify.example/private" }); },
    async submitSlider(ticket: string) { expect(ticket).toBe("provided-ticket"); this.online = true; bus.emit("system.online"); },
    terminate() { this.online = false; }, pickFriend: () => ({ sendMsg: async () => ({}) }), pickGroup: () => ({ sendMsg: async () => ({}) }),
  });
  let action: import("./sdk.ts").IcqqLoginActions | undefined;
  let challengeSignal: AbortSignal | undefined;
  const controller = new AbortController();
  try {
    const factory = createIcqqSdkFactory({ dataDirectory: directory,
      importModule: async () => ({ createClient: () => native }),
      onLoginChallenge: async (challenge, actions, signal) => {
        challengeSignal = signal;
        expect(signal.aborted).toBe(false);
        expect(challenge).toMatchObject({ kind: "slider", url: "https://verify.example/private" });
        expect(challenge.attemptId).toMatch(/^[a-f0-9-]{36}$/u);
        action = actions; await actions.submitSlider("provided-ticket");
      } });
    const lease = await factory(scope, controller.signal);
    expect(lease.client.isOnline()).toBe(true); expect(challengeSignal?.aborted).toBe(true);
    expect(challengeSignal?.reason).toBe("icqq-login-complete");
    await expect(action!.submitSlider("stale-ticket")).rejects.toThrow("icqq:aborted");
    await lease.close(); expect(native.eventNames()).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

// Explicit opt-in: imports the authorized local dependency and substitutes its login method.
// Does not open a QQ session, send a login packet or need account credentials.
test.skipIf(process.env.ICQQ_OFFLINE_SDK_TEST !== "1")("installed 1.13.8 client constructor and emitter API match the bridge without login", async () => {
  const module = await import("@icqqjs/icqq");
  const metadata = await import("@icqqjs/icqq/package.json");
  expect(metadata.version).toBe("1.13.8");
  const directory = await mkdtemp(join(tmpdir(), "lotus-icqq-private-api-"));
  let created: NativeIcqqClient | undefined;
  let online = false;
  try {
    const factory = createIcqqNativeSdkFactory({ dataDirectory: directory,
      importModule: async () => ({ createClient(config: Record<string, unknown>) {
        const client = module.createClient(config);
        expect(client.isOnline()).toBe(false);
        expect(typeof client.submitSlider).toBe("function"); expect(typeof client.sendSmsCode).toBe("function");
        expect(typeof client.submitSmsCode).toBe("function"); expect(typeof client.qrcodeLogin).toBe("function");
        for (const method of ["getFriendList", "getGroupList", "getGroupInfo", "getGroupMemberInfo", "getGroupMemberList",
          "deleteMsg", "setGroupWholeBan", "setGroupAdmin", "setGroupCard", "setGroupKick", "setGroupBan"] as const) {
          expect(typeof client[method]).toBe("function");
        }
        expect(client.getFriendList()).toBeInstanceOf(Map); expect(client.getGroupList()).toBeInstanceOf(Map);
        const friend = client.pickFriend(12346, false), group = client.pickGroup(12347, false);
        expect(typeof friend.sendMsg).toBe("function"); expect(typeof group.sendMsg).toBe("function");
        expect(typeof friend.makeForwardMsg).toBe("function"); expect(typeof group.makeForwardMsg).toBe("function");
        Object.defineProperty(client, "login", { value: async (account: number) => {
          Object.defineProperty(client, "uin", { value: account, configurable: true });
          online = true; client.emit("system.online", undefined);
        } });
        Object.defineProperty(client, "isOnline", { value: () => online });
        Object.defineProperty(client, "terminate", { value: () => { online = false; } });
        created = client as unknown as NativeIcqqClient;
        return created;
      } }) });
    const lease = await factory(scope, new AbortController().signal);
    expect(lease.client.uin).toBe(12345); expect(lease.client.isOnline()).toBe(true);
    let received = 0, preserved = 0;
    const preserve = lease.native.on("message", () => preserved++);
    const dispose = lease.client.on("message", () => received++);
    (created as unknown as EventEmitter).emit("message", { raw_message: "simulated" });
    expect(received).toBe(1); dispose();
    (created as unknown as EventEmitter).emit("message", { raw_message: "after dispose" });
    expect(received).toBe(1); expect(preserved).toBe(2);
    if (typeof preserve === "function") preserve();
    expect(lease.offlineSignal.aborted).toBe(false);
    (created as unknown as EventEmitter).emit("system.offline.network", {});
    expect(lease.offlineSignal.aborted).toBe(true);
    expect(lease.client.isOnline()).toBe(false);
    await lease.close(); expect(lease.client.isOnline()).toBe(false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("QR, device SMS and identity challenges expose only explicit matching actions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lotus-icqq-actions-"));
  try {
    for (const kind of ["qrcode", "device", "auth"] as const) {
      const bus = new EventEmitter(); let online = false, stopped = false;
      let sdkActions = 0;
      const native = Object.assign(bus, {
        uin: 12345, isOnline: () => online,
        login: () => bus.emit(`system.login.${kind}`, { image: Buffer.of(1, 2), url: "https://example.invalid/private", device: { secret: "must-not-forward" } }),
        terminate: () => { stopped = true; online = false; },
        qrcodeLogin: async () => { sdkActions++; online = true; bus.emit("system.online"); },
        sendSmsCode: async () => { sdkActions++; },
        submitSmsCode: async () => { sdkActions++; online = true; bus.emit("system.online"); },
        pickFriend: () => ({ sendMsg: async () => ({}) }), pickGroup: () => ({ sendMsg: async () => ({}) }),
      });
      const factory = createIcqqSdkFactory({ dataDirectory: directory, importModule: async () => ({ createClient: () => native }),
        onLoginChallenge: async (challenge, actions) => {
          expect(challenge.kind).toBe(kind); expect("device" in challenge).toBe(false);
          expect(sdkActions).toBe(0);
          await expect(actions.submitSlider("wrong-kind")).rejects.toThrow("icqq:configuration");
          if (kind === "qrcode") await actions.confirmQrCode();
          else if (kind === "device") { await actions.sendSmsCode(); await actions.submitSmsCode("user-provided"); }
          else { online = true; bus.emit("system.online"); }
        } });
      const lease = await factory(scope, new AbortController().signal); expect(lease.client.isOnline()).toBe(true);
      await lease.close(); expect(stopped).toBe(true); expect(bus.eventNames()).toEqual([]);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("replaced, cancelled and timed out challenges never report successful completion", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lotus-icqq-reasons-"));
  try {
    for (const mode of ["cancel", "timeout"] as const) {
      const bus = new EventEmitter();
      const signals: AbortSignal[] = [];
      const controller = new AbortController();
      const native = Object.assign(bus, {
        uin: 12345, isOnline: () => false,
        login: () => bus.emit("system.login.qrcode", { image: Buffer.of(1) }),
        terminate: () => {}, pickFriend: () => ({ sendMsg: async () => ({}) }), pickGroup: () => ({ sendMsg: async () => ({}) }),
      });
      const factory = createIcqqSdkFactory({ dataDirectory: directory, loginTimeoutMs: 20,
        importModule: async () => ({ createClient: () => native }),
        onLoginChallenge: (challenge, _actions, signal) => {
          signals.push(signal);
          if (challenge.kind === "qrcode") bus.emit("system.login.device", { url: "https://example.invalid/verification" });
          else if (mode === "cancel") controller.abort("user-cancelled");
        } });
      await expect(factory(scope, controller.signal)).rejects.toThrow(mode === "cancel" ? "icqq:aborted" : "icqq:login-timeout");
      expect(signals).toHaveLength(2);
      expect(signals[0]?.reason).toBe("icqq-login-replaced");
      expect(signals[1]?.aborted).toBe(true);
      expect(signals[1]?.reason).not.toBe("icqq-login-complete");
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("remote auth retains bounded device fields, shares attempt ID across stages, and resumes only explicitly", async () => {
 const directory=await mkdtemp(join(tmpdir(),"lotus-icqq-remote-auth-"));const bus=new EventEmitter();let online=false,logins=0;const stages:string[]=[];
 const native=Object.assign(bus,{uin:12345,isOnline:()=>online,login(){logins++;if(logins===1)bus.emit("system.login.qrcode",{image:Buffer.of(1)});else{online=true;bus.emit("system.online");}},terminate(){online=false;},
 qrcodeLogin:async()=>{bus.emit("system.login.auth",{url:"https://accounts.qq.com/login/attack",device:{guid:"fixture-guid",qimei36:"fixture-qimei",subappid:"1",secret:"not-a-device-field",model:"bad\nmodel"}});},
 pickFriend:()=>({sendMsg:async()=>({})}),pickGroup:()=>({sendMsg:async()=>({})})});
 let attempt="";const factory=createIcqqNativeSdkFactory({dataDirectory:directory,importModule:async()=>({createClient:()=>native}),onLoginChallenge:async(challenge,actions)=>{
  stages.push(challenge.kind);if(!attempt)attempt=challenge.attemptId!;expect(challenge.attemptId).toBe(attempt);
  if(challenge.kind==="qrcode"){expect(logins).toBe(1);await actions.confirmQrCode();}
  else {expect(challenge.device).toEqual({guid:"fixture-guid",qimei36:"fixture-qimei",subappid:"1"});expect(logins).toBe(1);await actions.resumeAuth!();}
 }});
 try{const lease=await factory(scope,new AbortController().signal);expect(stages).toEqual(["qrcode","auth"]);expect(logins).toBe(2);await lease.close();}finally{await rm(directory,{recursive:true,force:true});}
});

test("explicit challenge cancel ends the login attempt and terminates locally without logout",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"lotus-icqq-remote-cancel-"));const bus=new EventEmitter();let terminations=0;let cancelledSignal:AbortSignal|undefined;
 const native=Object.assign(bus,{uin:12345,isOnline:()=>false,login(){bus.emit("system.login.device",{phone:"***0000"});},terminate(){terminations++;},pickFriend:()=>({sendMsg:async()=>({})}),pickGroup:()=>({sendMsg:async()=>({})})});
 const factory=createIcqqNativeSdkFactory({dataDirectory:directory,importModule:async()=>({createClient:()=>native}),onLoginChallenge:async(_c,actions,signal)=>{cancelledSignal=signal;await actions.cancelLogin!();}});
 try{await expect(factory(scope,new AbortController().signal)).rejects.toThrow("icqq:aborted");expect(terminations).toBe(1);expect(cancelledSignal?.reason).toBe("icqq-login-cancelled");expect(bus.eventNames()).toEqual([]);}finally{await rm(directory,{recursive:true,force:true});}
});
test("an early QR confirmation re-arms only a fresh UI generation without automatically retrying login",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"lotus-icqq-qr-wait-")),bus=new EventEmitter();let online=false,confirmations=0;const signals:AbortSignal[]=[];
 const native=Object.assign(bus,{uin:12345,isOnline:()=>online,login(){bus.emit("system.login.qrcode",{image:Buffer.of(1)});},qrcodeLogin:async()=>{confirmations++;if(confirmations===1)bus.emit("internal.error.qrcode",48,"not scanned");else{online=true;bus.emit("system.online");}},terminate(){},pickFriend:()=>({sendMsg:async()=>({})}),pickGroup:()=>({sendMsg:async()=>({})})});
 const factory=createIcqqNativeSdkFactory({dataDirectory:directory,importModule:async()=>({createClient:()=>native}),onLoginChallenge:async(_challenge,actions,signal)=>{
  signals.push(signal);expect(confirmations).toBe(signals.length-1);await actions.confirmQrCode();
 }});
 try{const lease=await factory(scope,new AbortController().signal);expect(confirmations).toBe(2);expect(signals).toHaveLength(2);expect(signals[0]?.reason).toBe("icqq-login-replaced");expect(signals[1]?.reason).toBe("icqq-login-complete");await lease.close();}finally{await rm(directory,{recursive:true,force:true});}
});
