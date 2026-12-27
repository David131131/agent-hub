import { readFileSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

function moduleURL(name) {
  const js = stripTypeScriptTypes(readFileSync('src/' + name + '.ts', 'utf8'))
  return 'data:text/javascript;base64,' + Buffer.from(js).toString('base64')
}

const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>展馆工单台</title>
<style>
body { margin: 4vh auto; padding: 1rem; max-width: 46rem; color: #1c3534; background: #f4f7f4; font: 16px/1.6 system-ui }
h1 { font-size: 1.6rem } select,button { border: 1px solid #688c85; border-radius: 5px; padding: .4rem; background: white; font: inherit }
ul { padding: 0; list-style: none } li { padding: 1rem; border-bottom: 1px solid #ddd; background: white }
nav { display:flex; flex-wrap:wrap; align-items:center; gap:1rem } button { color: white; background:#095853 }
</style>
<h1>展馆工单台</h1>
<nav>
<select id="zone" aria-label="展区"><option value="all">全部</option><option value="east">东馆</option><option value="west">西馆</option></select>
<label><input id="open" type="checkbox"> 仅未结</label>
<button id="retry">重试</button>
</nav>
<p role="status" id="status"></p><ul id="rows"></ul>
<script type="module">
import { handle } from '${moduleURL('main')}'
import { createBridge } from '${moduleURL('bridge')}'
import { createPanel } from '${moduleURL('panel')}'
const $ = id => document.getElementById(id)
const records = [
  {id:'F3', zone:'east', title:'图册补货', open:true, priority:1},
  {id:'F1', zone:'west', title:'空调巡检', open:false, priority:3},
  {id:'F2', zone:'east', title:'展柜照明', open:true, priority:3},
]
const bridge = createBridge(async (channel,payload) => {
  await new Promise(resolve => setTimeout(resolve, payload?.zone==='east' ? 500 : 50))
  return structuredClone(handle(channel,structuredClone(payload),records))
})
const panel = createPanel(bridge, view => {
  $('status').textContent = view.message || '共 ' + view.rows.length + ' 条'
  $('rows').replaceChildren(...view.rows.map(row => {
    const li = document.createElement('li')
    li.textContent = [row.id, row.zone==='east'?'东馆':'西馆',row.title,row.open?'未结':'已结'].join(' · ')
    return li
  }))
})
const refresh = () => panel.refresh($('zone').value,$('open').checked)
$('zone').onchange = $('open').onchange = $('retry').onclick = refresh
refresh()
</script></html>`
writeFileSync('preview.html',html)
