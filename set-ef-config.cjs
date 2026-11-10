const fs = require('fs')
const p = 'C:/qq-bridge/config.json'
const c = JSON.parse(fs.readFileSync(p, 'utf8'))
c.socialV2.sticker = Object.assign({}, c.socialV2.sticker, { promptMaxStickers: 5 })
c.socialV2.proactive = Object.assign({}, c.socialV2.proactive, { probability: 0.03 })
fs.writeFileSync(p, JSON.stringify(c, null, 2) + '\n', 'utf8')
console.log('sticker.promptMaxStickers=', c.socialV2.sticker.promptMaxStickers, 'proactive.probability=', c.socialV2.proactive.probability)
