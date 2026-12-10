// Only admitted user/message events with the exact RPC ID can link a QQ message.
export function createAgentTurnLinks({now=Date.now,ttl=900_000,limit=256}={}) {
 const pending=new Map(), active=new Map();
 const put=(map,k,v)=>{map.delete(k);map.set(k,v);if(map.size>limit)map.delete(map.keys().next().value);};
 const live=x=>x && now()-x.at<ttl;
 return {
  remember(session,id,msg){if(session&&id&&msg)put(pending,id,{session,msg,at:now()});},
  reject(id){pending.delete(id);},
  observe(session,event){
   if(event?.type==='turn/start'){put(active,session,{turn:event.data?.turn,at:now(),messages:new Set()});return [];}
   if(event?.type==='turn/end'){
    const turn=active.get(session);
    if (event.data?.turn == null || event.data.turn === turn?.turn) active.delete(session);
    return [];
   }
   const turn=active.get(session);if(!live(turn))return [];
   if(event?.type==='user/message'&&event.data?.source?.kind==='user'){
    const id=event.data.source.rpcId, item=pending.get(id);
    if(!live(item) || item.session!==session)return [];
    pending.delete(id);
    if(turn.messages.size>=16 || turn.messages.has(item.msg))return [];
    turn.messages.add(item.msg);
    return [item.msg];
   }
   return [...turn.messages];
  }
 };
}
