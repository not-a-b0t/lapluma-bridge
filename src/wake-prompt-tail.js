// 只渲染唤醒末段；时间、状态和触发消息均由调用方提前计算。
export function renderWakeTailV2(base, key, reason, preSleepMs, triggeredLine) {
  if (reason === 'bootstrap') {
    return `${base}【引导唤醒】你已接入 QQ 会话 ${key}。\n当前是二代仿真模式：你的文本输出不会自动发送到 QQ，所有发言必须通过工具完成。\n请先调用 qq_get_prompt 查看角色、推荐值、可用工具和状态；有待回应的消息先按首回复节奏处理，最后才用 qq_set_wake_config 设置你希望如何被唤醒。`;
  }
  if (reason === 'timeout') {
    return `${base}【唤醒】${key}\n原因：你设置的有限潜水时间已到；在你规定的时间内没有任何一项条件被触发，只是因为时间到了所以你被唤醒。\n你可以查看消息，或继续设置新的唤醒条件。`;
  }
  if (reason === 'replyCheck') {
    return `${base}【回复检查】${key}\n原因：你刚刚发送过消息，现在回来检查是否有人回复。\n已有回复时先看消息，需要短静默就用 qq_wait_for_messages(purpose="reply") 判断对方是否说完；没人回你也不用硬补一句，但先调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成一次收尾前观察：没人说话就收尾；有人说话则看 newMessages，不需要你参与也可以直接收尾（qq_mark_read 或 qq_set_wake_config）。`;
  }
  if (reason === 'proactiveCheck') {
    return `${base}【主动机会】${key}\n原因：群里已经安静了一段时间，这是一次你可以主动冒泡的机会。\n优先主动开个话题、追问上次没聊完的事、分享一个刚想到的想法；一时想不到，可以用 mcp__web-search-safe__web_search 搜一下当前热点/时事/网络热梗，再结合记忆里的群友兴趣挑一个自然角度。内容自然就开口；实在没话说再安静收尾（qq_mark_read 或 qq_set_wake_config）。`;
  }
  if (reason === 'poke') {
    return `${base}【唤醒】${key}\n原因：有人拍了一拍你（只会在被拍到你时唤醒，拍别人不会再叫你）。\n可以自然回应一句，也可以用 qq_send_poke 回一个拍一拍；不想接就安静收尾（qq_mark_read 或 qq_set_wake_config）。除了回应，偶尔也可以主动戳一下正在聊的人/熟人，像真人手贱/提醒/逗一下，但别频繁。`;
  }
  return `${base}【唤醒】${key}\n原因：${reason}${triggeredLine}\n【行动前】开口前先看四件事：群里在聊什么、有没有人找你、对方说完没有、你有没有真想说的话。有人找你或确实能接上，就顺着说；大家自己聊得热闹、没你的事，直接安静潜水。\n【引用】正常直接发消息，不用带引用。只有你要回的对象不是最新那一条，或者连发几句分别对着不同的人和消息时，才在 qq_reply 或 qq_send_message 里带上 replyToMessageId 指向具体那条。\n你可以调用工具查看未读消息、人设、状态，自行决定是否发言；决定潜水前先按上面的【收尾前先观察】等够观察时间。`;
}
