const allowed = {
  inbound: ['group','private'], wake: ['triggered','paused','no_trigger','closing','farewell','error'],
  route: ['fast','agent','tool','silent','merged','already_answered','blocked','error'],
  agent: ['admitted','tool_ok','tool_failed','send_tool_ok','send_tool_failed'],
  tool: ['handled','not_handled','quota'], send: ['confirmed','uncertain','skipped','rejected','failed'],
};
export function createTurnDiagnostics(now = Date.now, limit = 64) {
  const refs = new WeakMap(), ordinary=[], selected=[];
  const normalCap=Math.max(0,Math.floor(limit/2)), selectedCap=Math.max(1,limit-normalCap);
  let id=0;
  function add(arr,row,cap){arr.unshift(row);if(arr.length>cap)arr.pop();}
  function select(row){
    if(row.selected)return;
    row.selected=true;
    const n=ordinary.indexOf(row);if(n>=0)ordinary.splice(n,1);
    add(selected,row,selectedCap);
  }
  function note(message, stage, result) {
    const row=refs.get(message);
    if(!row||!Object.hasOwn(allowed,stage)||!allowed[stage].includes(result)||row.steps.length>=16)return;
    row.steps.push({stage,result,at:now()});
    if((stage==='wake'&&['triggered','closing','farewell','error'].includes(result))||['route','agent','tool','send'].includes(stage))select(row);
  }
  return { begin(message,kind){
    if(!message||typeof message!=='object'||!allowed.inbound.includes(kind)||refs.has(message))return;
    const row={id:++id,kind,steps:[],selected:false};refs.set(message,row);add(ordinary,row,normalCap);note(message,'inbound',kind);
  }, note, recent(){return structuredClone([...selected,...ordinary].sort((a,b)=>b.id-a.id).map(({selected,...r})=>r));} };
}
