import React, { useEffect, useRef, useState } from 'react'
import { Modal } from './ui'

type Owner = 'item' | 'tag' | 'order' | 'repair' | 'loan'
export function PhotoThumb({ ownerType, ownerId }: { ownerType: Owner; ownerId: number }) {
  const [src, setSrc] = useState('')
  useEffect(() => { let active = true; setSrc(''); window.api.photo.list({ownerType, ownerId}).then(rows => { if (active) setSrc(rows[0]?.thumb || '') }).catch(() => {}); return () => { active = false } }, [ownerType, ownerId])
  return src ? <img src={src} alt="Photo" style={{width: 42, height: 42, objectFit:'cover', borderRadius:4}} /> : null
}
export function PhotoStrip({ ownerType, ownerId }: { ownerType: Owner; ownerId: number }) {
  const [rows, setRows] = useState<{id:number;thumb:string}[]>([]), [view, setView] = useState(''), [camera, setCamera] = useState(false), [error, setError] = useState('')
  const reload = () => window.api.photo.list({ownerType, ownerId}).then(setRows).catch(e => setError(e.message))
  useEffect(() => { setRows([]); reload() }, [ownerType, ownerId])
  const action = async (fn: () => Promise<unknown>) => { try { setError(''); await fn(); await reload() } catch(e) { setError((e as Error).message) } }
  return <div style={{margin:'12px 0'}}><div className="card-title">Photos</div><div className="row wrap" style={{gap:8, marginTop:8}}>
    {rows.map(r => <div key={r.id} style={{display:'flex', flexDirection:'column', gap:4, alignItems:'center'}}><button className="btn" aria-label="View photo" style={{height:'auto', padding:2}} onClick={() => action(async () => setView(await window.api.photo.get({id:r.id})))}><img src={r.thumb} alt="Photo" style={{width:80,height:80,objectFit:'cover'}} /></button><button className="btn btn-sm" onClick={() => { if (window.confirm('Remove this photo?')) action(() => window.api.photo.remove({id:r.id})) }}>Remove</button></div>)}
    {rows.length < 6 && <><button className="btn" onClick={() => action(() => window.api.photo.add({ownerType,ownerId,source:'file'}))}>Add from file</button><button className="btn" onClick={() => setCamera(true)}>Use camera</button></>}
  </div>{error && <div role="alert" className="note">{error}</div>}
  {view && <Modal title="Photo" onClose={() => setView('')}><img src={view} alt="Full size" style={{maxWidth:'100%',maxHeight:'70vh'}} /></Modal>}
  {camera && <Camera onClose={() => setCamera(false)} onCapture={url => { setCamera(false); action(() => window.api.photo.add({ownerType,ownerId,source:'camera',dataUrl:url})) }} />}</div>
}
function Camera({onClose,onCapture}: {onClose:()=>void; onCapture:(url:string)=>void}) {
  const video = useRef<HTMLVideoElement>(null), [error,setError] = useState(''), [ready,setReady] = useState(false)
  useEffect(() => { let stream: MediaStream | undefined, cancelled = false; navigator.mediaDevices.getUserMedia({video:true,audio:false}).then(s => { if (cancelled) { s.getTracks().forEach(t => t.stop()); return } stream=s; if (video.current) video.current.srcObject=s; setReady(true) }).catch(e => setError(e.message)); return () => {cancelled=true; stream?.getTracks().forEach(t => t.stop())} }, [])
  return <Modal title="Take a photo" onClose={onClose}><video ref={video} autoPlay playsInline muted style={{width:'100%',maxHeight:'55vh'}} />{error && <div role="alert">{error}</div>}<button className="btn btn-primary" disabled={!ready} onClick={() => { const v=video.current; if (!v || !v.videoWidth) return; const c=document.createElement('canvas'); c.width=v.videoWidth; c.height=v.videoHeight; c.getContext('2d')?.drawImage(v,0,0); onCapture(c.toDataURL('image/jpeg',0.9)) }}>Capture</button></Modal>
}
