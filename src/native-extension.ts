/** TRSS-style local SDK/pick compatibility. Based on Yunzai-ICQQ-Plugin
 * 27e1e430beb8157b81db007347ed278e4d63e920; independently written TS, see SOURCES.md.
 * This object is only for trusted in-process host extensions, never remote action dispatch. */
type Row = Record<string, any>;
export interface IcqqMarkdownOptions {
  readonly mode?: false | "markdown" | "mix";
  readonly button?: false | "direct" | "separate";
  readonly appid?: number;
  /** Existing host file publisher, for local files rendered as Markdown links. */
  readonly fileToUrl?: (file: unknown, element: Readonly<Row>) => Promise<string>;
}
export interface IcqqNativeExtensionOptions {
  readonly signal: AbortSignal;
  readonly online: () => boolean;
  readonly markdown?: IcqqMarkdownOptions;
  /** Test seam; production reads the already-installed private dependency. */
  readonly importModule?: () => Promise<unknown>;
}
const row = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => String(value ?? "");
const markdownText = (value: unknown) => text(value).replace(/https?:\/\/[^\s<>]+/gu, "<$&>");
export async function createIcqqNativeExtension(account: number, sdk: Row, options: IcqqNativeExtensionOptions): Promise<Row> {
  const packageName: string = "@icqqjs/icqq";
  const imported: any = await (options.importModule ?? (() => import(packageName)))();
  const module = imported.default ?? imported;
  const converter = module.Converter?.prototype;
  if (!converter || sdk.uin !== account) throw new Error("icqq-extension-sdk");
  const active = () => { if (options.signal.aborted || sdk.uin !== account || !options.online()) throw new Error("icqq-extension-offline"); };
  const supported = (value: unknown) => row(value) && typeof value.type === "string" && Object.hasOwn(converter, value.type) && !value.type.startsWith("_") && !["constructor","brief","toFragments","anonymize","quote"].includes(value.type) && typeof converter[value.type] === "function";
  const config = options.markdown ?? {};
  async function markdown(pick: Row, input: unknown[], depth: number): Promise<Row[]> {
    let content = ""; const buttons: Row[] = [], other: Row[] = [];
    for (const source of input) {
      active(); const part = row(source) ? source : {type:"text",text:source};
      switch (part.type) {
        case "text": content += markdownText(part.text); break;
        case "markdown": content += text(part.content ?? part.data); break;
        case "at": content += part.qq === "all" ? "[@全体成员](mqqapi://markdown/mention?at_type=everyone)" : `[@${part.name ?? part.text ?? part.qq}](mqqapi://markdown/mention?at_type=1&at_tinyid=${part.qq})`; break;
        case "image": {
          if (typeof module.Image !== "function" || typeof pick.uploadImages !== "function" || typeof module.getGroupImageUrl !== "function") throw new Error("icqq-markdown-image-unavailable");
          const image = new module.Image({file:part.file}); const result = await pick.uploadImages([image]); active();
          if (result?.[0]?.status !== "fulfilled") throw new Error("icqq-markdown-image-upload");
          content += `![图片 #${image.width || 0}px #${image.height || 0}px](${module.getGroupImageUrl(image.md5.toString("hex"))})`; break;
        }
        case "file": {
          const url = /^https?:\/\//u.test(text(part.file)) ? text(part.file) : await config.fileToUrl?.(part.file,part);
          if (!url) throw new Error("icqq-markdown-file-publisher-unavailable"); content += markdownText(`文件：${url}`); break;
        }
        case "button": buttons.push(...buttonRows(part)); break;
        case "node": {
          if (depth >= 8 || !Array.isArray(part.data)) throw new Error("icqq-forward-depth");
          for (const node of part.data) {
            const children = await markdown(pick, Array.isArray(node.message) ? node.message : [node.message], depth+1);
            for (const child of children) other.push({...node,type:"node",message:child.message});
          } break;
        }
        case "raw": if (!supported(part.data)) throw new Error("icqq-unsupported-element"); other.push({type:"node",message:[part.data]}); break;
        default: if (supported(part)) other.push({type:"node",message:[part]}); else content += markdownText(part.text ?? part.type);
      }
    }
    const result: Row[] = content ? [{type:"node",message:[{type:"markdown",content}]}] : [];
    while (buttons.length) {
      const target = result.find(node => node.message[0].type === "markdown" && node.message.length===1);
      const button = {type:"button",content:{appid:config.appid,rows:buttons.splice(0,5)}};
      if (target) target.message.push(button); else result.push({type:"node",message:[{type:"markdown",content:" "},button]});
    }
    return [...result,...other];
  }
  function buttonRows(part: Row): Row[] {
    if (Array.isArray(part.content?.rows)) return part.content.rows;
    if (!Array.isArray(part.data)) return [];
    return part.data.slice(0,25).map((buttons: Row[], r:number) => ({buttons:buttons.slice(0,5).map((b,c) => ({
      render_data:{label:text(b.text),visited_label:text(b.clicked_text ?? b.text),style:(r+c)%2,...b.QQBot?.render_data},
      action:{type:b.link?0:2,permission:b.permission === "admin"?{type:1}:b.permission?{type:0,specify_user_ids:Array.isArray(b.permission)?b.permission.map(String):[String(b.permission)]}:{type:2},
        data:b.link ?? b.input ?? b.callback,enter:!!(b.send ?? b.callback),...b.QQBot?.action},
    }))}));
  }
  async function normal(pick: Row, input: unknown[], depth = 0): Promise<unknown[][]> {
    if (depth>8 || input.length>128) throw new Error("icqq-message-limit");
    const chain: unknown[] = [], separate: unknown[][] = [];
    let quote: unknown;
    for (const source of input) {
      active(); if (!row(source)) {chain.push(source);continue;} let part = source;
      if (part.type === "reply") {quote=part;continue;}
      if (part.type === "file") {await pick.sendFile(part.file,part.name);continue;}
      if (part.type === "raw") {if (!supported(part.data)) throw new Error("icqq-unsupported-element");part=part.data;}
      if (part.type === "long_msg" && input.length !== 1) throw new Error("icqq-long-msg-must-be-alone");
      if (part.type === "node") {
        if (!Array.isArray(part.data) || part.data.length>100) throw new Error("icqq-forward-nodes");
        const nodes: Row[] = [];
        for (const node of part.data) for (const message of await normal(pick,Array.isArray(node.message)?node.message:[node.message],depth+1)) nodes.push({user_id:80000000,nickname:"匿名消息",...node,message});
        active(); chain.push(await pick.makeForwardMsg(nodes)); continue;
      }
      if (part.type === "button" && config.button) {
        const button={type:"button",content:{appid:config.appid,rows:buttonRows(part)}};
        if (config.button === "separate" && config.mode !== "mix") separate.push([button]); else chain.push(button); continue;
      }
      if (!supported(part)) throw new Error("icqq-unsupported-element");
      chain.push(part);
    }
    const result=chain.length?[chain,...separate]:separate;
    if(quote)for(const message of result)message.unshift(quote);
    return result;
  }
  const pickCache=new WeakMap<object,Row>();
  function wrap(pick: Row): Row {
    const cached=pickCache.get(pick);if(cached)return cached;
    const proxy: Row=new Proxy({} as Row, {get(_target,prop){
      active();
      if(prop==="raw")return pick;
      if(prop==="getInfo")return () => {active();return pick.info ?? pick.renew?.() ?? pick.getSimpleInfo?.();};
      if(prop==="sendMsg")return async(input:unknown,...args:unknown[])=>{
        active();const parts=Array.isArray(input)?input:[input];
        const ordinary=config.mode === "markdown"?[]:await normal(pick,parts);
        if(config.mode){const nodes=await markdown(pick,parts,0);ordinary.push([await pick.makeForwardMsg(nodes)]);}
        const receipts:unknown[]=[];for(const message of ordinary){active();receipts.push(await pick.sendMsg(message,...args));}
        // No retry after an uncertain write: network timeouts must not duplicate messages.
        return receipts.length===1?receipts[0]:{data:receipts,message_id:receipts.flatMap((r:any)=>r?.message_id?[r.message_id]:[])};
      };
      if(prop==="sendForwardMsg")return async(nodes:unknown[],...args:unknown[])=>{active();return proxy.sendMsg({type:"node",data:nodes},...args);};
      const value=Reflect.get(pick,prop,pick);
      if(["pickMember","asMember"].includes(String(prop))&&typeof value==="function")return (...args:unknown[])=>{active();return wrap(value.apply(pick,args.map(v=>Number(v)||v)));};
      return typeof value==="function"?(...args:unknown[])=>{active();return Reflect.apply(value,pick,args);}:value;
    }});pickCache.set(pick,proxy);return proxy;
  }
  return new Proxy({}, {get(_target,prop){active();if(prop==="sdk")return sdk;
    const value=Reflect.get(sdk,prop,sdk);
    if(["pickUser","pickFriend","pickGroup","pickMember"].includes(String(prop))&&typeof value==="function")return (...args:unknown[])=>{active();return wrap(Reflect.apply(value,sdk,args.map(v=>Number(v)||v)));};
    return typeof value==="function"?(...args:unknown[])=>{active();return Reflect.apply(value,sdk,args);}:value;
  }});
}
