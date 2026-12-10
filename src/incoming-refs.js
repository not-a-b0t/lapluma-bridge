// 仅投影入站消息的引用键。保持空值回退、字符串化、去重与键顺序。
export function incomingRefsV2(event) {
  const messageRef = String(event.message_id ?? event.msg_id ?? event.message_seq ?? '');
  const seqRef = event.message_seq != null ? String(event.message_seq) : '';
  const refsToStore = [...new Set([messageRef, seqRef].filter(Boolean))];
  return { messageRef, refsToStore };
}
