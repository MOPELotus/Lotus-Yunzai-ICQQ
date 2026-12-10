import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { IcqqSdkClient, IcqqSdkFactory, IcqqSdkLease, IcqqScope } from "./gateway.ts";

type Handler = (...args: unknown[]) => void;
export interface NativeIcqqClient {
  readonly uin: number;
  isOnline(): boolean;
  on(event: string, handler: Handler): unknown;
  removeListener?(event: string, handler: Handler): unknown;
  login(account: number, password?: string): Promise<void> | void;
  terminate(): void;
  submitSlider?(ticket: string, randstr?: string, sid?: string): Promise<void>;
  sendSmsCode?(): Promise<void>;
  submitSmsCode?(code: string): Promise<void>;
  qrcodeLogin?(): Promise<void>;
  pickFriend: IcqqSdkClient["pickFriend"];
  pickGroup: IcqqSdkClient["pickGroup"];
}
export function subscribeIcqq(client: NativeIcqqClient, event: string, handler: Handler): () => void {
  const subscription = client.on(event, handler);
  if (typeof subscription === "function") return () => { subscription(); };
  if (typeof client.removeListener === "function") return () => { client.removeListener!(event, handler); };
  // SDK 1.13.8 uses callable disposers; never call off(event), which removes other listeners.
  throw new IcqqSdkError("sdk-unavailable");
}
export interface IcqqModule {
  createClient(config: Record<string, unknown>): NativeIcqqClient;
}
export interface IcqqLoginActions {
  submitSlider(ticket: string, randstr?: string, sid?: string): Promise<void>;
  sendSmsCode(): Promise<void>;
  submitSmsCode(code: string): Promise<void>;
  confirmQrCode(): Promise<void>;
  resumeAuth?(): Promise<void>;
  cancelLogin?(): Promise<void>;
}
export interface IcqqLoginChallenge {
  readonly kind: "qrcode" | "slider" | "device" | "auth";
  readonly attemptId?: string;
  readonly device?: Readonly<Record<string, string>>;
  readonly image?: Uint8Array;
  readonly url?: string;
  readonly phone?: string;
}
export interface IcqqSdkOptions {
  /** Private root; each instance/account receives a separate state directory. */
  readonly dataDirectory: string;
  readonly platform?: number;
  readonly version?: string;
  readonly password?: string;
  readonly signEndpoint?: string;
  readonly loginTimeoutMs?: number;
  /** Trusted local UI callback only; challenge URLs/images must not enter public logs. */
  readonly onLoginChallenge?: (challenge: IcqqLoginChallenge, actions: IcqqLoginActions, signal: AbortSignal) => void | Promise<void>;
  readonly diagnose?: (code: "account-offline" | "login-action-required") => void;
  /** Test seam; production uses the independently authorized fixed dependency. */
  readonly importModule?: () => Promise<unknown>;
}

export class IcqqSdkError extends Error {
  constructor(readonly code: "configuration" | "sdk-unavailable" | "login-failed" | "login-timeout" | "login-action-required" | "aborted" | "account-mismatch") {
    super(`icqq:${code}`);
    this.name = "IcqqSdkError";
  }
}

/** No import, network, login or credential discovery occurs before an enabled endpoint starts. */
export interface IcqqNativeSdkLease extends IcqqSdkLease {
  /** Only supplied after verified same-account login; caller must check client.isOnline before use. */
  readonly native: NativeIcqqClient;
  readonly offlineSignal: AbortSignal;
}
export type IcqqNativeSdkFactory = (scope: IcqqScope, signal: AbortSignal) => Promise<IcqqNativeSdkLease>;

export function createIcqqSdkFactory(options: IcqqSdkOptions): IcqqSdkFactory {
  return createIcqqNativeSdkFactory(options);
}

export function createIcqqNativeSdkFactory(options: IcqqSdkOptions): IcqqNativeSdkFactory {
  const timeoutMs = options.loginTimeoutMs ?? 60_000;
  if (!isAbsolute(options.dataDirectory) || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000 ||
      (options.platform !== undefined && (!Number.isInteger(options.platform) || options.platform < 1 || options.platform > 7))) {
    throw new IcqqSdkError("configuration");
  }
  if (options.signEndpoint !== undefined) {
    const url = URL.parse(options.signEndpoint);
    if (!url || !["http:", "https:"].includes(url.protocol)) throw new IcqqSdkError("configuration");
  }
  return async (scope, signal): Promise<IcqqNativeSdkLease> => {
    signal.throwIfAborted();
    const account = Number(scope.account);
    if (scope.adapter !== "icqq" || scope.platform !== undefined || !Number.isSafeInteger(account) || account <= 0 ||
        String(account) !== scope.account || !scope.instance || /[\r\n\0]/u.test(scope.instance)) throw new IcqqSdkError("configuration");
    let mod: unknown;
    const packageName: string = "@icqqjs/icqq";
    try { mod = await (options.importModule ?? (() => import(packageName)))(); }
    catch { throw new IcqqSdkError("sdk-unavailable"); }
    signal.throwIfAborted();
    const api = mod as Partial<IcqqModule>;
    if (typeof api?.createClient !== "function") throw new IcqqSdkError("sdk-unavailable");
    const dataDirectory = join(options.dataDirectory, Buffer.from(scope.instance).toString("hex"), scope.account);
    await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
    signal.throwIfAborted();
    let native: NativeIcqqClient;
    try {
      native = api.createClient({ data_dir: dataDirectory, log_level: "off", reconn_interval: 0,
        ...(options.platform === undefined ? {} : { platform: options.platform }),
        ...(options.version === undefined ? {} : { ver: options.version }),
        ...(options.signEndpoint === undefined ? {} : { sign_api_addr: options.signEndpoint }) });
    } catch { throw new IcqqSdkError("sdk-unavailable"); }
    const attemptId = randomUUID();
    let closed = false, disconnected = false;
    let challengeController: AbortController | undefined;
    const offlineController = new AbortController();
    const diagnose = (code: "account-offline" | "login-action-required") => { try { options.diagnose?.(code); } catch {} };
    const offline: Handler = () => { disconnected = true; offlineController.abort(); diagnose("account-offline"); };
    const offlineEvents = ["system.offline", "system.offline.network", "system.offline.kickoff"];
    const offlineDisposers: (() => void)[] = [];
    const close = () => {
      if (closed) return;
      closed = true;
      challengeController?.abort("icqq-login-closed");
      offlineController.abort();
      signal.removeEventListener("abort", close);
      for (const dispose of offlineDisposers.splice(0)) dispose();
      // Local connection termination, not logout/token revocation on the remote account.
      native.terminate();
    };
    try {
      for (const event of offlineEvents) offlineDisposers.push(subscribeIcqq(native, event, offline));
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const handlers = new Map<string, Handler>();
        let lastQrPayload: unknown;
        const disposers: (() => void)[] = [];
        const finish = (error?: IcqqSdkError) => {
          if (settled) return;
          if (!error && (native.uin !== account || !native.isOnline() || disconnected)) error = new IcqqSdkError("account-mismatch");
          settled = true;
          challengeController?.abort(error ? error.code === "aborted" ? "icqq-login-cancelled" : "icqq-login-failed" : "icqq-login-complete");
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
          for (const dispose of disposers.splice(0)) dispose();
          error ? reject(error) : resolve();
        };
        const abort = () => finish(new IcqqSdkError("aborted"));
        const timer = setTimeout(() => finish(new IcqqSdkError("login-timeout")), timeoutMs);
        handlers.set("system.online", () => finish());
        handlers.set("system.login.error", () => finish(new IcqqSdkError("login-failed")));
        let generation = 0;
        for (const kind of ["slider", "device", "qrcode", "auth"] as const) {
          handlers.set(`system.login.${kind}`, payload => {
            diagnose("login-action-required");
            const callback = options.onLoginChallenge;
            if (!callback) return finish(new IcqqSdkError("login-action-required"));
            lastQrPayload = kind === "qrcode" ? payload : undefined;
            const current = ++generation;
            challengeController?.abort("icqq-login-replaced");
            challengeController = new AbortController();
            const challengeSignal = AbortSignal.any([signal, challengeController.signal]);
            const data = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : {};
            const device: Record<string, string> = {};
            if (kind === "auth" && data.device && typeof data.device === "object" && !Array.isArray(data.device)) {
              for (const key of ["guid", "qimei", "qimei36", "subappid", "platform", "brand", "model", "bssid", "devInfo", "sysVersion"]) {
                const field = Object.getOwnPropertyDescriptor(data.device, key);
                if (field && "value" in field && typeof field.value === "string" && field.value.length <= 4096 && !/[\u0000-\u001f\u007f]/u.test(field.value)) device[key] = field.value;
              }
            }
            const challenge: IcqqLoginChallenge = { kind, attemptId, ...(Object.keys(device).length && { device: Object.freeze(device) }),
              ...(typeof data.url === "string" ? { url: data.url } : {}),
              ...(typeof data.phone === "string" ? { phone: data.phone } : {}),
              ...(data.image instanceof Uint8Array ? { image: new Uint8Array(data.image) } : {}) };
            const invoke = async (method: "submitSlider" | "sendSmsCode" | "submitSmsCode" | "qrcodeLogin", args: string[]) => {
              if (closed || settled || signal.aborted || current !== generation) throw new IcqqSdkError("aborted");
              if ((method === "submitSlider" && kind !== "slider") ||
                  ((method === "sendSmsCode" || method === "submitSmsCode") && kind !== "device") ||
                  (method === "qrcodeLogin" && kind !== "qrcode")) throw new IcqqSdkError("configuration");
              const call = native[method];
              if (typeof call !== "function") throw new IcqqSdkError("sdk-unavailable");
              await (call as (...values: string[]) => Promise<void>).apply(native, args);
            };
            const actions: IcqqLoginActions = {
              submitSlider: (ticket, randstr, sid) => invoke("submitSlider", [ticket, randstr ?? "", sid ?? ""]),
              sendSmsCode: () => invoke("sendSmsCode", []),
              submitSmsCode: code => invoke("submitSmsCode", [code]),
              confirmQrCode: () => invoke("qrcodeLogin", []),
              async resumeAuth() {
                if (closed || settled || signal.aborted || current !== generation) throw new IcqqSdkError("aborted");
                if (kind !== "auth") throw new IcqqSdkError("configuration");
                await native.login(account, options.password);
                if (!settled && native.isOnline()) finish();
              },
              async cancelLogin() {
                if (closed || settled || signal.aborted || current !== generation) throw new IcqqSdkError("aborted");
                finish(new IcqqSdkError("aborted"));
              },
            };
            void Promise.resolve().then(() => {
              if (!settled && !closed && !signal.aborted && generation === current) return callback(challenge, actions, challengeSignal);
            }).catch(() => {
              if (!settled && generation === current && !challengeSignal.aborted) finish(new IcqqSdkError("login-failed"));
            });
          });
        }
        // SDK 1.13.8 reports an explicit early QR confirmation as 48/53 without issuing
        // a new challenge. Re-arm the UI generation; the user must click again.
        handlers.set("internal.error.qrcode", code => {
          if (!settled && !closed && !signal.aborted && (code === 48 || code === 53) && lastQrPayload !== undefined) handlers.get("system.login.qrcode")?.(lastQrPayload);
        });
        for (const event of offlineEvents) handlers.set(event, () => finish(new IcqqSdkError("login-failed")));
        try {
          for (const [event, handler] of handlers) disposers.push(subscribeIcqq(native, event, handler));
          signal.addEventListener("abort", abort, { once: true });
          if (signal.aborted) return abort();
          void Promise.resolve(native.login(account, options.password)).then(() => {
            if (closed) { native.terminate(); return; }
            if (native.isOnline()) finish();
          }, () => {
            if (closed) { native.terminate(); return; }
            finish(new IcqqSdkError("login-failed"));
          }).catch(() => finish(new IcqqSdkError("login-failed")));
        } catch { finish(new IcqqSdkError("login-failed")); }
      });
      if (signal.aborted) throw new IcqqSdkError("aborted");
      if (native.uin !== account || !native.isOnline() || disconnected) throw new IcqqSdkError("account-mismatch");
      const client: IcqqSdkClient = {
        get uin() { return native.uin; },
        isOnline: () => !closed && !disconnected && native.uin === account && native.isOnline(),
        on: (event, handler) => {
          const guarded: Handler = frame => { if (!closed && !disconnected && !signal.aborted) handler(frame); };
          return subscribeIcqq(native, event, guarded);
        },
        pickFriend: (id, strict) => native.pickFriend(id, strict),
        pickGroup: (id, strict) => native.pickGroup(id, strict),
      };
      signal.addEventListener("abort", close, { once: true });
      if (signal.aborted) { close(); throw new IcqqSdkError("aborted"); }
      return { client, native, offlineSignal: offlineController.signal, close };
    } catch (error) {
      try { close(); } catch {}
      throw error;
    }
  };
}
