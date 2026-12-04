#!/usr/bin/env node
/** Capture the REAL video drop with the composer scrolled to the transcript (the part worth showing). */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const OUT = process.argv[2] || '/tmp/transcript'
const FILE = process.argv[3] || 'fixtures/talking.mp4'
const PORT = 9342, profile = mkdtempSync(join(tmpdir(), 'dsh-t-'))
const chrome = spawn('google-chrome', ['--headless=new','--no-sandbox','--disable-gpu','--hide-scrollbars',
  '--force-device-scale-factor=2', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--window-size=1440,900','about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function ws(){for(let i=0;i<100;i++){try{const l=await(await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();const p=l.find(t=>t.type==='page');if(p)return p.webSocketDebuggerUrl}catch{}await sleep(250)}throw new Error('no target')}
let n=1; const W=new Map()
function client(s){s.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&W.has(m.id)){const{ok,fail}=W.get(m.id);W.delete(m.id);m.error?fail(new Error(JSON.stringify(m.error))):ok(m.result)}});return(method,params={})=>new Promise((ok,fail)=>{const id=n++;W.set(id,{ok,fail});s.send(JSON.stringify({id,method,params}))})}
const ev=async(send,e)=>{const{result,exceptionDetails}=await send('Runtime.evaluate',{expression:e,returnByValue:true});if(exceptionDetails)throw new Error(JSON.stringify(exceptionDetails).slice(0,160));return result.value}
try{
  const s=new WebSocket(await ws());await new Promise((ok,fail)=>{s.addEventListener('open',ok);s.addEventListener('error',fail)})
  const send=client(s);await send('Page.enable');await send('Runtime.enable')
  await send('Page.navigate',{url:'http://127.0.0.1:3080/'});await sleep(4500)
  // new session
  const ns=await ev(send,`(()=>{const b=[...document.querySelectorAll('button')].filter(e=>(e.innerText||'').trim()==='New Session'&&e.getBoundingClientRect().y>60)[0];if(!b)return null;const r=b.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`)
  for(const t of ['mouseMoved','mousePressed','mouseReleased']){await send('Input.dispatchMouseEvent',{type:t,x:ns.x,y:ns.y,button:t==='mouseMoved'?undefined:'left',clickCount:1});await sleep(90)}
  await sleep(2500)
  const pos=await ev(send,`(()=>{const t=document.querySelector('textarea');const r=t?t.getBoundingClientRect():{x:700,y:600,width:200,height:40};return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`)
  const data={items:[{mimeType:'video/mp4',data:'',title:FILE.split('/').pop()}],files:[FILE],dragOperationsMask:1}
  for(const type of ['dragEnter','dragOver']){await send('Input.dispatchDragEvent',{type,x:pos.x,y:pos.y,dragOperationsMask:1,data});await sleep(200)}
  await send('Input.dispatchDragEvent',{type:'drop',x:pos.x,y:pos.y,dragOperationsMask:1,data})
  console.log('[t] dropped', FILE)
  for (let i=0;i<24;i++){await sleep(2000)
    const st=await ev(send,`(()=>{const b=document.body.innerText||'';return{has:/\\(?\\[?\\d+\\.\\d+\\s*[–-]/.test(b)||b.includes('realTimeFactor'),len:(document.querySelector('textarea')?.value||'').length}})()`)
    if(st.has){console.log('[t] transcript present after ~'+(i*2+2)+'s, draft',st.len,'chars');break}}
  // scroll the draft so the transcript is visible
  await ev(send,`(()=>{const t=document.querySelector('textarea');if(!t)return null
    const box=t.closest('[class*="card"],[class*="input"],form,div');let el=t
    for(let i=0;i<6&&el;i++){el.scrollTop=el.scrollHeight;el=el.parentElement}
    t.scrollTop=t.scrollHeight;t.selectionStart=t.value.length;t.selectionEnd=t.value.length
    return {h:t.scrollHeight,top:t.scrollTop}})()`)
  await sleep(1200)
  const {data:png}=await send('Page.captureScreenshot',{format:'png'})
  const p=join(OUT,'video-transcript-scrolled.png');writeFileSync(p,Buffer.from(png,'base64'));console.log('[t] shot →',p)
}catch(e){console.log('[t] FAILED',e.message)}finally{chrome.kill('SIGTERM')}
