import {expect,test} from 'bun:test';
import {createIcqqNativeExtension} from './native-extension.ts';
function fixture(markdown?: Parameters<typeof createIcqqNativeExtension>[2]['markdown']){
 const sent:any[]=[],forwards:any[]=[],files:any[]=[];let online=true;
 const target={ info:{nickname:'test'},ping(){return this.info.nickname;},sendFile:async(...args:any[])=>{files.push(args);},
  makeForwardMsg:async(nodes:any[])=>{forwards.push(nodes);return{type:'json',data:{nodes}};},sendMsg:async(parts:any[],...args:any[])=>{sent.push({parts,args});return{message_id:'receipt-'+sent.length};}};
 const sdk={uin:50001,pickFriend:()=>target,pickGroup:()=>target,pickUser:()=>target,getForwardMsg:(id:string)=>id};
 const controller=new AbortController();return{sdk,target,sent,forwards,files,controller,setOffline:()=>{online=false;},
  create:()=>createIcqqNativeExtension(50001,sdk,{signal:controller.signal,online:()=>online,markdown})};
}
test('actual installed Converter bounds trusted raw types; dynamic SDK/pick methods retain receiver',async()=>{
 const f=fixture(),bot=await f.create();expect(bot.getForwardMsg('real-resid')).toBe('real-resid');const pick=bot.pickGroup('5');expect(pick.ping()).toBe('test');expect(pick.raw).toBe(f.target);expect(pick.getInfo()).toEqual({nickname:'test'});
 await pick.sendMsg({type:'raw',data:{type:'long_msg',resid:'resid'}});expect(f.sent[0].parts).toEqual([{type:'long_msg',resid:'resid'}]);
 await expect(pick.sendMsg({type:'raw',data:{type:'constructor'}})).rejects.toThrow('unsupported');
 await expect(pick.sendMsg([{type:'long_msg',resid:'x'},'text'])).rejects.toThrow('alone');
 f.setOffline();expect(()=>pick.ping()).toThrow('offline');
});
test('nested forward nodes recursively compile and send once; failures never replay',async()=>{
 const f=fixture(),bot=await f.create();await bot.pickFriend(5).sendForwardMsg([{user_id:8,nickname:'A',message:[{type:'node',data:[{message:'nested'}]}]}]);
 expect(f.forwards).toHaveLength(2);expect(f.forwards[0][0].message).toEqual(['nested']);expect(f.sent).toHaveLength(1);
 f.target.sendMsg=async()=>{throw new Error('timeout');};await expect(bot.pickFriend(5).sendMsg('hi')).rejects.toThrow('timeout');expect(f.sent).toHaveLength(1);
});
test('normal default preserved; direct/separate buttons and markdown/mix use distinct routes',async()=>{
 const input=[{type:'text',text:'hello https://example.com'},{type:'at',qq:'all'},{type:'button',data:[[{text:'Go',input:'test',send:true}]]}];
 for(const mode of ['markdown','mix'] as const){const f=fixture({mode,button:'direct',appid:123}),bot=await f.create();await bot.pickGroup(5).sendMsg(input);
 expect(f.sent).toHaveLength(mode==='mix'?2:1);const nodes=f.forwards[0];expect(nodes[0].message[0].content).toContain('<https://example.com>');expect(nodes[0].message[0].content).toContain('at_type=everyone');expect(nodes[0].message[1].content.appid).toBe(123);}
 const f=fixture({button:'separate',appid:123}),bot=await f.create();await bot.pickGroup(5).sendMsg(input);expect(f.sent).toHaveLength(2);expect(f.sent[0].parts.map((p:any)=>p.type)).toEqual(['text','at']);expect(f.sent[1].parts[0].type).toBe('button');
});
