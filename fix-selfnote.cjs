const fs = require('fs')
const p = 'C:/qq-bridge/state/memory/self-notes.json'
const all = JSON.parse(fs.readFileSync(p, 'utf8'))
all['private:2372525666'] = [{ t: Date.now(), text: '我好像越来越会等别人说完再回了' }]
fs.writeFileSync(p, JSON.stringify(all, null, 2), 'utf8')
const back = JSON.parse(fs.readFileSync(p, 'utf8'))
console.log('notes:', back['private:2372525666'].length, 'utf8 chars:', Array.from(back['private:2372525666'][0].text).length)
