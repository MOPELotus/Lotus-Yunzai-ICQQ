import {expect,test} from 'bun:test';
import {createIcqqQuotedHistory} from './quoted-history.ts';
const source={user_id:22,seq:10,rand:-20,time:100};
const group={message_type:'group',user_id:33,group_id:44,message_id:'current',source};
const old={message_type:'group',user_id:22,group_id:44,message_id:'provider-old',seq:10,rand:-20,time:100,message:[{type:'image',file:'opaque'}]};
test('quoted history selects the actual TRSS group sequence/private time mode once and strictly validates provenance',async()=>{
 for(const kind of ['group','private']as const){let calls=0;const target={getChatHistory:async(selector:number,count:number)=>{calls++;expect(selector).toBe(kind==='group'?10:100);expect(count).toBe(1);return[kind==='group'?old:{...old,message_type:'private',group_id:undefined,from_id:22,to_id:11}];}};
 const read=createIcqqQuotedHistory(11,{uin:11,pickGroup:()=>target,pickFriend:()=>target},()=>true);
 const result=await read(kind==='group'?group:{...group,message_type:'private',group_id:undefined,user_id:22,sub_type:'friend'},new AbortController().signal);expect(result?.message_id).toBe('provider-old');expect(calls).toBe(1);
 }
});
test('wrong group, sender, sequence, random, time, private recipient and account are refused without guessed IDs',async()=>{
 for(const patch of [{group_id:45},{user_id:23},{seq:11},{rand:21},{time:101},{message_type:'private'}]){let calls=0;const target={getChatHistory:async()=>{calls++;return[{...old,...patch}];}};const read=createIcqqQuotedHistory(11,{uin:11,pickGroup:()=>target,pickFriend:()=>target},()=>true);expect(await read(group,new AbortController().signal)).toBeUndefined();expect(calls).toBe(1);}
 for(const patch of [{from_id:22,to_id:99},{from_id:99,to_id:11}]){const target={getChatHistory:async()=>[{...old,message_type:'private',group_id:undefined,...patch}]};const read=createIcqqQuotedHistory(11,{uin:11,pickGroup:()=>target,pickFriend:()=>target},()=>true);expect(await read({...group,message_type:'private',group_id:undefined,user_id:22},new AbortController().signal)).toBeUndefined();}
 let calls=0;const target={getChatHistory:async()=>{calls++;return[old];}},read=createIcqqQuotedHistory(11,{uin:11,pickGroup:()=>target,pickFriend:()=>target},()=>true);
 expect(await read({...group,self_id:99},new AbortController().signal)).toBeUndefined();expect(await read({...group,source:{...source,rand:"bad"}},new AbortController().signal)).toBeUndefined();expect(calls).toBe(0);
 const control=new AbortController(),pending=createIcqqQuotedHistory(11,{uin:11,pickGroup:()=>({getChatHistory:()=>new Promise(()=>{})}),pickFriend:()=>target},()=>true)(group,control.signal);control.abort();expect(await pending).toBeUndefined();
});
test('SDK quote deadline is twenty seconds and cancellation settles without a second SDK read',async()=>{
 const {spyOn}=await import('bun:test');const stop=new AbortController();let calls=0;
 const timer=spyOn(AbortSignal,'timeout').mockImplementation(ms=>{expect(ms).toBe(20000);queueMicrotask(()=>stop.abort());return stop.signal;});
 try{const target={getChatHistory:()=>{calls++;return new Promise<unknown[]>(()=>{});}},read=createIcqqQuotedHistory(11,{uin:11,pickGroup:()=>target,pickFriend:()=>target},()=>true);
 expect(await read(group,new AbortController().signal)).toBeUndefined();expect(calls).toBeLessThanOrEqual(1);
 }finally{timer.mockRestore();}
});

test('source without random still validates exact SDK sender/sequence/time, matching optional quote metadata',async()=>{const target={getChatHistory:async()=>[old]},read=createIcqqQuotedHistory(11,{uin:11,pickGroup:()=>target,pickFriend:()=>target},()=>true);expect((await read({...group,source:{user_id:22,seq:10,time:100}},new AbortController().signal))?.message_id).toBe('provider-old');});
