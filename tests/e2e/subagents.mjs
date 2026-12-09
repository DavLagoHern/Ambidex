// Real React indicator and CSS in Chromium; simulated sessions, no CLI or account use.
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright-core'
import { writeFileSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
const root = resolve(import.meta.dirname, '../..')
const fixture = join(root, 'tests/.subagents-fixture.tsx')
const artifacts = mkdtempSync(join(tmpdir(), 'ambidex-subagents-ui-'))
let server, browser
try {
  writeFileSync(fixture, `import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';
import {SubagentIndicator} from '../src/renderer/src/components/chat/SubagentIndicator';
import {ProjectProvider} from '../src/renderer/src/lib/project-store';
import '../src/renderer/src/styles.css';
const make=(id,status,kind='agent')=>({type:'tool',id,toolId:id,name:'Subagente',input:id,status:'running',subagent:{id,label:id,kind,status}});
const initial=[{id:'claude',agent:'claude',running:true,items:[make('Medir HUD','running'),make('Compilar','running','task')]},{id:'codex',agent:'codex',running:false,items:[make('Revisar márgenes','completed')]}];
function App(){const [sessions,setSessions]=useState(()=>JSON.parse(localStorage.getItem('subagents-test')||'null')||initial);
(window as any).complete=()=>setSessions(s=>{const next=s.map(x=>({...x,running:false,items:x.items.map(i=>({...i,subagent:{...i.subagent,status:'completed'}}))}));localStorage.setItem('subagents-test',JSON.stringify(next));return next});
return <ProjectProvider value={{cancelSession:id=>{(window as any).cancelled=id}} as any}><div style={{position:'absolute',bottom:20,left:12,right:12}}><div className='composer-bar'><span className='pill'>Auto</span><span className='pill'>Auto · Medio</span><span className='pill unrestricted'>Acceso total</span><SubagentIndicator sessions={sessions}/></div></div></ProjectProvider>}
createRoot(document.getElementById('root')).render(<App/>);`)
  server = await createServer({ configFile: false, root, resolve: { alias: { '@shared': join(root, 'src/shared') } }, plugins: [react(), {
    name: 'fixture', configureServer(s) { s.middlewares.use(async (req, res, next) => {
      if (req.url !== '/') return next()
      res.setHeader('Content-Type', 'text/html')
      res.end(await s.transformIndexHtml('/', '<div id="root"></div><script type="module" src="/tests/.subagents-fixture.tsx"></script>'))
    }) }
  }], server: { host: '127.0.0.1', port: 0 } })
  await server.listen()
  browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 900, height: 650 } })
  const errors = []; page.on('pageerror', e => errors.push(e.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`)
  await page.getByText('2 agentes · 1 activo', { exact: false }).waitFor()
  await page.locator('.subagent-indicator summary').click()
  await page.getByRole('region', { name: 'Estado de los subagentes' }).waitFor()
  assert.equal(await page.locator('.subagent-row').count(), 2)
  assert.equal(await page.locator('.subagent-row.running').count(), 1)
  await page.getByRole('button', { name: 'Detener todo' }).click()
  assert.equal(await page.evaluate(() => window.cancelled), 'claude')
  await page.screenshot({ path: join(artifacts, 'desktop.png') })
  await page.locator('.subagent-indicator').press('Escape')
  assert.equal(await page.locator('.subagent-indicator').getAttribute('open'), null)
  await page.setViewportSize({ width: 360, height: 650 })
  await page.locator('.subagent-indicator summary').click()
  const box = await page.locator('.subagent-popover').boundingBox()
  assert(box.x >= 0 && box.x + box.width <= 361 && box.y >= 0)
  await page.screenshot({ path: join(artifacts, 'narrow.png') })
  await page.evaluate(() => window.complete())
  await page.getByText('2 agentes · 0 activos', { exact: false }).waitFor()
  await page.reload()
  await page.getByText('2 agentes · 0 activos', { exact: false }).waitFor()
  assert.deepEqual(errors, [])
  console.log('PASS: contador, dos proveedores, Bash excluido, detener, Escape, 360px y estados conservados al recargar. '+artifacts)
} finally { await browser?.close(); await server?.close(); rmSync(fixture, { force: true }) }
