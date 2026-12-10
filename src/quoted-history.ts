/** Source-bound SDK history reading, following TRSS ICQQ getReply's group-seq/private-time selection. */
type Row=Record<string,unknown>;
export interface IcqqQuotedHistoryTarget {getChatHistory?(sequenceOrTime:number,count:number):Promise<unknown[]>}
export interface IcqqQuotedHistoryClient {
 readonly uin:number;
 pickGroup(group:number,strict?:boolean):IcqqQuotedHistoryTarget;
 pickFriend(user:number,strict?:boolean):IcqqQuotedHistoryTarget;
 pickMember?(group:number,user:number,strict?:boolean):IcqqQuotedHistoryTarget;
}
const row=(v:unknown):v is Row=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const id=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
const uint=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=0xffffffff;
const random=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=-0x80000000&&v<=0xffffffff;
/** One SDK read, at most one returned message, strict account/conversation/source match, and no guessed message IDs. */
export function createIcqqQuotedHistory(account:number,client:IcqqQuotedHistoryClient,online:()=>boolean){
 let pending=0;
 return async(raw:unknown,signal:AbortSignal):Promise<Row|undefined>=>{
  const active=()=>!signal.aborted&&client.uin===account&&online();
  if(!active()||pending>=16||!row(raw)||raw.self_id!==undefined&&raw.self_id!==account||!id(raw.user_id)||!row(raw.source))return;
  const source=raw.source;
  if(!id(source.user_id)||!uint(source.seq)||!id(source.time)||source.rand!==undefined&&!random(source.rand))return;
  const group=raw.message_type==='group',privateChat=raw.message_type==='private';
  if(!group&&!privateChat||group&&!id(raw.group_id)||privateChat&&source.user_id!==account&&source.user_id!==raw.user_id)return;
  const temporary=privateChat&&raw.sub_type==='group';
  const temporaryGroup=temporary&&row(raw.sender)&&id(raw.sender.group_id)?raw.sender.group_id:undefined;
  if(temporary&&!temporaryGroup)return;
  let target:IcqqQuotedHistoryTarget;
  try{target=group?client.pickGroup(raw.group_id as number,true):temporaryGroup?client.pickMember!(temporaryGroup,raw.user_id,false):client.pickFriend(raw.user_id,true);}catch{return;}
  const getHistory=target.getChatHistory;if(typeof getHistory!=='function')return;
  const bounded=AbortSignal.any([signal,AbortSignal.timeout(20000)]);let cancel:(()=>void)|undefined;pending++;
  try{
   const result=await Promise.race([Promise.resolve().then(()=>bounded.aborted?undefined:getHistory.call(target,group?source.seq as number:source.time as number,1)),new Promise<undefined>(resolve=>{cancel=()=>resolve(undefined);bounded.addEventListener('abort',cancel,{once:true});if(bounded.aborted)cancel();})]);
   if(!active()||bounded.aborted||!Array.isArray(result)||result.length!==1||!row(result[0]))return;
   const message=result[0];if(message.message_type!==raw.message_type||typeof message.message_id!=='string'||!message.message_id||!Array.isArray(message.message)||message.seq!==source.seq||source.rand!==undefined&&message.rand!==source.rand||message.time!==source.time)return;
   const sender=message.user_id??message.from_id;
   if(sender!==source.user_id)return;
   if(group){if(message.group_id!==raw.group_id)return;}
   else if(!((message.from_id===account&&message.to_id===raw.user_id)||(message.from_id===raw.user_id&&message.to_id===account)))return;
   return {...message,self_id:account,user_id:sender,...(privateChat?{target_id:message.to_id}:{}),...(temporaryGroup?{sub_type:'group',sender:{...(row(message.sender)?message.sender:{}),group_id:temporaryGroup}}:{})};
  }catch{return;}finally{pending--;if(cancel)bounded.removeEventListener('abort',cancel);}
 };
}
