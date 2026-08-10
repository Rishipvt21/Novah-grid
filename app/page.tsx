"use client";

import { ChangeEvent, DragEvent, useMemo, useRef, useState } from "react";

type PaperSize = "A4" | "A5" | "A6" | "A7";
type StyleMode = "photo" | "polaroid";
type Orientation = "portrait" | "landscape";
type PolaroidShape = "vertical" | "horizontal" | "square" | "custom";
type Photo = { id:string; url:string; file:File; zoom:number; rotation:number; offsetX:number; offsetY:number };

const paperPixels: Record<PaperSize,[number,number]> = { A4:[2480,3508], A5:[1748,2480], A6:[1240,1748], A7:[874,1240] };
const paperPoints: Record<PaperSize,[number,number]> = { A4:[595.28,841.89], A5:[419.53,595.28], A6:[297.64,419.53], A7:[209.76,297.64] };
const presetSizes: Record<Exclude<PolaroidShape,"custom">,[number,number]> = { vertical:[2.5,3.5], horizontal:[3.5,2.5], square:[3,3] };
const printBackground="#f4f1e8";

function bestGrid(count:number,width:number,height:number) {
  if (!count) return { cols:1, rows:1 };
  let best = { cols:1, rows:count, score:-Infinity };
  for (let cols=1; cols<=count; cols++) {
    const rows=Math.ceil(count/cols), empty=cols*rows-count, cellW=width/cols, cellH=height/rows;
    const score=cellW*cellH*count-empty*cellW*cellH*.8-Math.abs(Math.log(cellW/cellH))*.12e6;
    if (score>best.score) best={cols,rows,score};
  }
  return best;
}

function fixedLayout(pageW:number,pageH:number,itemW:number,itemH:number,gap:number,margin:number) {
  const usableW=Math.max(0,pageW-margin*2), usableH=Math.max(0,pageH-margin*2);
  const cols=Math.max(0,Math.floor((usableW+gap)/(itemW+gap)));
  const rows=Math.max(0,Math.floor((usableH+gap)/(itemH+gap)));
  return { cols,rows,perPage:cols*rows, usableW,usableH };
}

function fittedPolaroidLayout(count:number,pageW:number,pageH:number,aspect:number,gap:number,margin:number) {
  const safeCount=Math.max(1,count), usableW=Math.max(0,pageW-margin*2), usableH=Math.max(0,pageH-margin*2);
  let best={ cols:1, rows:safeCount, itemW:usableW, itemH:usableW/aspect, perPage:safeCount, score:-Infinity };
  for (let cols=1; cols<=safeCount; cols++) {
    const rows=Math.ceil(safeCount/cols);
    const maxW=(usableW-gap*(cols-1))/cols, maxH=(usableH-gap*(rows-1))/rows;
    if (maxW<=0||maxH<=0) continue;
    let itemW=maxW, itemH=itemW/aspect;
    if (itemH>maxH) { itemH=maxH; itemW=itemH*aspect; }
    const empty=cols*rows-safeCount;
    const score=itemW*itemH*safeCount-empty*itemW*itemH*.15;
    if (score>best.score) best={ cols,rows,itemW,itemH,perPage:safeCount,score };
  }
  return { ...best, itemW:Math.floor(best.itemW), itemH:Math.floor(best.itemH), usableW, usableH };
}

function loadImage(url:string) {
  return new Promise<HTMLImageElement>((resolve,reject)=>{ const image=new Image(); image.onload=()=>resolve(image); image.onerror=reject; image.src=url; });
}

function drawAdjusted(ctx:CanvasRenderingContext2D,image:HTMLImageElement,photo:Photo,x:number,y:number,w:number,h:number) {
  const quarterTurns=Math.abs(Math.round(photo.rotation/90))%2;
  const sourceW=quarterTurns?image.naturalHeight:image.naturalWidth;
  const sourceH=quarterTurns?image.naturalWidth:image.naturalHeight;
  const cover=Math.max(w/sourceW,h/sourceH);
  const drawW=image.naturalWidth*cover*photo.zoom, drawH=image.naturalHeight*cover*photo.zoom;
  ctx.save(); ctx.beginPath(); ctx.rect(x,y,w,h); ctx.clip();
  ctx.translate(x+w/2+(photo.offsetX/100)*w,y+h/2+(photo.offsetY/100)*h);
  ctx.rotate(photo.rotation*Math.PI/180); ctx.drawImage(image,-drawW/2,-drawH/2,drawW,drawH); ctx.restore();
}

function cropLimit(zoom:number) {
  return Math.max(0,Math.min(65,(zoom-1)*45));
}

function clampedCrop(changes:Partial<Photo>, current:Photo) {
  const zoom=changes.zoom??current.zoom, limit=cropLimit(zoom);
  return {
    ...changes,
    offsetX:Math.max(-limit,Math.min(limit,changes.offsetX??current.offsetX)),
    offsetY:Math.max(-limit,Math.min(limit,changes.offsetY??current.offsetY))
  };
}

function ascii(value:string) { return new TextEncoder().encode(value); }
function concatBytes(parts:Uint8Array[]) { const length=parts.reduce((n,p)=>n+p.length,0), out=new Uint8Array(length); let at=0; parts.forEach((p)=>{out.set(p,at);at+=p.length;}); return out; }
function dataUrlBytes(dataUrl:string) { const binary=atob(dataUrl.split(",")[1]); const out=new Uint8Array(binary.length); for(let i=0;i<binary.length;i++) out[i]=binary.charCodeAt(i); return out; }

function buildRgbPdf(pages:{jpeg:Uint8Array;widthPx:number;heightPx:number;widthPt:number;heightPt:number}[]) {
  const objectCount=2+pages.length*3;
  const objects:(Uint8Array|null)[]=Array(objectCount+1).fill(null);
  objects[1]=ascii("<< /Type /Catalog /Pages 2 0 R >>");
  const kids=pages.map((_,i)=>`${3+i*3} 0 R`).join(" ");
  objects[2]=ascii(`<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>`);
  pages.forEach((page,i)=>{
    const pageObj=3+i*3, imageObj=pageObj+1, contentObj=pageObj+2;
    objects[pageObj]=ascii(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.widthPt.toFixed(2)} ${page.heightPt.toFixed(2)}] /Resources << /XObject << /Im0 ${imageObj} 0 R >> >> /Contents ${contentObj} 0 R >>`);
    objects[imageObj]=concatBytes([ascii(`<< /Type /XObject /Subtype /Image /Width ${page.widthPx} /Height ${page.heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`),page.jpeg,ascii("\nendstream")]);
    const command=`q\n${page.widthPt.toFixed(2)} 0 0 ${page.heightPt.toFixed(2)} 0 0 cm\n/Im0 Do\nQ`;
    objects[contentObj]=ascii(`<< /Length ${ascii(command).length} >>\nstream\n${command}\nendstream`);
  });
  const parts=[ascii("%PDF-1.4\n%âãÏÓ\n")], offsets=Array(objectCount+1).fill(0); let length=parts[0].length;
  for(let i=1;i<=objectCount;i++){ offsets[i]=length; const block=concatBytes([ascii(`${i} 0 obj\n`),objects[i]!,ascii("\nendobj\n")]); parts.push(block); length+=block.length; }
  const xrefAt=length;
  let xref=`xref\n0 ${objectCount+1}\n0000000000 65535 f \n`;
  for(let i=1;i<=objectCount;i++) xref+=`${String(offsets[i]).padStart(10,"0")} 00000 n \n`;
  xref+=`trailer\n<< /Size ${objectCount+1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
  parts.push(ascii(xref)); return concatBytes(parts);
}

export default function Home() {
  const [photos,setPhotos]=useState<Photo[]>([]), [targetCount,setTargetCount]=useState(9);
  const [paper,setPaper]=useState<PaperSize>("A4"), [mode,setMode]=useState<StyleMode>("polaroid"), [orientation,setOrientation]=useState<Orientation>("portrait");
  const [frameColor,setFrameColor]=useState("#ffffff"), [polaroidPadding,setPolaroidPadding]=useState(5), [gap,setGap]=useState(10);
  const [polaroidShape,setPolaroidShape]=useState<PolaroidShape>("vertical"), [customWidthCm,setCustomWidthCm]=useState(6.4), [customHeightCm,setCustomHeightCm]=useState(8.9);
  const [photoShape,setPhotoShape]=useState<PolaroidShape>("vertical"), [customPhotoWidthCm,setCustomPhotoWidthCm]=useState(6.4), [customPhotoHeightCm,setCustomPhotoHeightCm]=useState(8.9);
  const [previewPage,setPreviewPage]=useState(0);
  const [dragging,setDragging]=useState(false), [downloading,setDownloading]=useState(false), [editingId,setEditingId]=useState<string|null>(null);
  const [swapIndex,setSwapIndex]=useState<number|null>(null);
  const inputRef=useRef<HTMLInputElement>(null), dragRef=useRef<{x:number;y:number;offsetX:number;offsetY:number}|null>(null);

  const [baseW,baseH]=paperPixels[paper], [basePtW,basePtH]=paperPoints[paper];
  const pageW=orientation==="portrait"?baseW:baseH, pageH=orientation==="portrait"?baseH:baseW;
  const pagePtW=orientation==="portrait"?basePtW:basePtH, pagePtH=orientation==="portrait"?basePtH:basePtW;
  const ratio=pageW/pageH, previewWidth=720, previewHeight=previewWidth/ratio;
  const [polaroidWidthIn,polaroidHeightIn]=polaroidShape==="custom"?[customWidthCm/2.54,customHeightCm/2.54]:presetSizes[polaroidShape];
  const [photoWidthIn,photoHeightIn]=photoShape==="custom"?[customPhotoWidthCm/2.54,customPhotoHeightCm/2.54]:presetSizes[photoShape];
  const exportGap=Math.round((gap/previewWidth)*pageW), marginPx=0;
  const polaroidAspect=polaroidWidthIn/polaroidHeightIn;
  const photoAspect=photoWidthIn/photoHeightIn;
  const fitted=useMemo(()=>fittedPolaroidLayout(targetCount,pageW,pageH,polaroidAspect,exportGap,marginPx),[targetCount,pageW,pageH,polaroidAspect,exportGap,marginPx]);
  const photoFitted=useMemo(()=>fittedPolaroidLayout(targetCount,pageW,pageH,photoAspect,exportGap,marginPx),[targetCount,pageW,pageH,photoAspect,exportGap,marginPx]);
  const itemW=fitted.itemW, itemH=fitted.itemH;
  const fittedWidthCm=itemW/300*2.54, fittedHeightCm=itemH/300*2.54;
  const photoItemW=photoFitted.itemW, photoItemH=photoFitted.itemH;
  const photoWidthCm=photoItemW/300*2.54, photoHeightCm=photoItemH/300*2.54;
  const fixed=useMemo(()=>fixedLayout(pageW,pageH,itemW,itemH,exportGap,marginPx),[pageW,pageH,itemW,itemH,exportGap,marginPx]);
  const perPage=mode==="polaroid"?fitted.perPage:targetCount;
  const totalPages=perPage>0?Math.max(1,Math.ceil(targetCount/perPage)):1;
  const safePreviewPage=Math.min(previewPage,totalPages-1);
  const invalidFixed=mode==="polaroid"&&fixed.perPage===0;
  const displayCols=mode==="polaroid"?Math.max(1,fitted.cols):Math.max(1,photoFitted.cols);
  const pageStart=mode==="polaroid"?safePreviewPage*Math.max(1,perPage):0;
  const displayedCount=mode==="polaroid"?Math.min(Math.max(1,perPage),Math.max(0,targetCount-pageStart)):targetCount;
  const selectedPhotos=photos.slice(0,targetCount);
  const missingCount=Math.max(0,targetCount-photos.length);
  const missingText=missingCount===1?"Add 1 more photo to the collection":`Add ${missingCount} more photos to the collection`;
  const slots=Array.from({length:displayedCount},(_,i)=>selectedPhotos[pageStart+i]);
  const previewItemW=((mode==="polaroid"?itemW:photoItemW)/pageW)*100;
  const previewItemH=((mode==="polaroid"?itemH:photoItemH)/pageH)*100;

  function changeTarget(next:number){setTargetCount(Math.max(1,Math.min(30,next)));}
  function addFiles(files:FileList|File[]){const accepted=Array.from(files).filter((f)=>f.type.startsWith("image/"));setPhotos((current)=>[...current,...accepted.map((file)=>({id:`${file.name}-${file.lastModified}-${crypto.randomUUID()}`,file,url:URL.createObjectURL(file),zoom:1,rotation:0,offsetX:0,offsetY:0}))]);}
  function onFiles(event:ChangeEvent<HTMLInputElement>){if(event.target.files)addFiles(event.target.files);event.target.value="";}
  function onDrop(event:DragEvent<HTMLDivElement>){event.preventDefault();setDragging(false);addFiles(event.dataTransfer.files);}
  function removePhoto(id:string){setPhotos((current)=>{const p=current.find((x)=>x.id===id);if(p)URL.revokeObjectURL(p.url);return current.filter((x)=>x.id!==id);});}
  function updatePhoto(id:string,changes:Partial<Photo>){setPhotos((current)=>current.map((p)=>p.id===id?{...p,...clampedCrop(changes,p)}:p));}
  function swapPhoto(extraIndex:number){if(swapIndex===null)return;setPhotos((current)=>{if(!current[swapIndex]||!current[extraIndex])return current;const next=[...current];[next[swapIndex],next[extraIndex]]=[next[extraIndex],next[swapIndex]];return next;});setSwapIndex(null);}
  const editingPhoto=photos.find((p)=>p.id===editingId)??null;
  function startReposition(event:React.PointerEvent<HTMLDivElement>){if(!editingPhoto)return;event.currentTarget.setPointerCapture(event.pointerId);dragRef.current={x:event.clientX,y:event.clientY,offsetX:editingPhoto.offsetX,offsetY:editingPhoto.offsetY};}
  function reposition(event:React.PointerEvent<HTMLDivElement>){if(!editingPhoto||!dragRef.current)return;const rect=event.currentTarget.getBoundingClientRect(),limit=cropLimit(editingPhoto.zoom);updatePhoto(editingPhoto.id,{offsetX:Math.max(-limit,Math.min(limit,dragRef.current.offsetX+(event.clientX-dragRef.current.x)/rect.width*100)),offsetY:Math.max(-limit,Math.min(limit,dragRef.current.offsetY+(event.clientY-dragRef.current.y)/rect.height*100))});}

  async function renderPages(){
    const exportPhotos=photos.slice(0,targetCount);
    const images=await Promise.all(exportPhotos.map((p)=>loadImage(p.url))), results:{jpeg:Uint8Array;widthPx:number;heightPx:number;widthPt:number;heightPt:number}[]=[];
    const pageCount=mode==="polaroid"?Math.max(1,Math.ceil(exportPhotos.length/fitted.perPage)):1;
    for(let pageIndex=0;pageIndex<pageCount;pageIndex++){
      const canvas=document.createElement("canvas");canvas.width=pageW;canvas.height=pageH;const ctx=canvas.getContext("2d",{alpha:false});if(!ctx)continue;
      ctx.fillStyle=printBackground;ctx.fillRect(0,0,pageW,pageH);
      if(mode==="polaroid"){
        const pagePhotos=exportPhotos.slice(pageIndex*fitted.perPage,(pageIndex+1)*fitted.perPage);
        const startX=(pageW-(fitted.cols*itemW+exportGap*(fitted.cols-1)))/2,startY=(pageH-(fitted.rows*itemH+exportGap*(fitted.rows-1)))/2;
        pagePhotos.forEach((photo,index)=>{const globalIndex=pageIndex*fitted.perPage+index,col=index%fitted.cols,row=Math.floor(index/fitted.cols);const x=startX+col*(itemW+exportGap),y=startY+row*(itemH+exportGap);ctx.fillStyle=frameColor;ctx.fillRect(x,y,itemW,itemH);const pad=Math.max(2,itemW*polaroidPadding/100),bottom=itemH*.2;drawAdjusted(ctx,images[globalIndex],photo,x+pad,y+pad,itemW-pad*2,itemH-bottom-pad);});
      } else {
        const startX=(pageW-(photoFitted.cols*photoItemW+exportGap*(photoFitted.cols-1)))/2,startY=(pageH-(photoFitted.rows*photoItemH+exportGap*(photoFitted.rows-1)))/2;
        exportPhotos.forEach((photo,index)=>{const col=index%photoFitted.cols,row=Math.floor(index/photoFitted.cols);drawAdjusted(ctx,images[index],photo,startX+col*(photoItemW+exportGap),startY+row*(photoItemH+exportGap),photoItemW,photoItemH);});
      }
      results.push({jpeg:dataUrlBytes(canvas.toDataURL("image/jpeg",.96)),widthPx:pageW,heightPx:pageH,widthPt:pagePtW,heightPt:pagePtH});
    }
    return results;
  }

  async function downloadPdf(){if(missingCount>0||invalidFixed)return;setDownloading(true);try{const pages=await renderPages();const pdf=buildRgbPdf(pages);const url=URL.createObjectURL(new Blob([pdf],{type:"application/pdf"}));const link=document.createElement("a");link.href=url;link.download=`noovah-grid-${paper.toLowerCase()}-300dpi-rgb.pdf`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}finally{setDownloading(false);}}

  return <main>
    <header className="topbar"><a className="brand" href="#top" aria-label="Noovah Grids home"><span className="brandMark"><i/><i/><i/><i/></span><span>NOOVAH <b>GRIDS</b></span></a><p>Private by design · Your photos stay in your browser</p></header>
    <section className="hero" id="top"><div><p className="eyebrow">PRINT-READY PHOTO LAYOUTS</p><h1>Turn your photos into a <em>perfect grid.</em></h1><p className="intro">Choose up to 30 photos. Create fixed-size Polaroids or full-page grids and export a multi-page, 300 DPI RGB PDF.</p></div><div className="heroStamp"><span>300</span><small>DPI PDF</small></div></section>
    <section className="workspace">
      <aside className="controls" aria-label="Grid settings">
        <div className="step"><span>01</span><div><b>Choose photo count</b><small>How many images are in your grid?</small></div></div>
        <div className="countControl"><button onClick={()=>changeTarget(targetCount-1)} aria-label="Remove one photo slot">−</button><strong>{targetCount}</strong><button onClick={()=>changeTarget(targetCount+1)} aria-label="Add one photo slot">+</button></div>
        <input className="range" type="range" min="1" max="30" value={targetCount} onChange={(e)=>changeTarget(Number(e.target.value))} aria-label="Number of photos"/>
        <div className="step"><span>02</span><div><b>Choose a style</b><small>Switch anytime without losing photos.</small></div></div>
        <div className="segmented"><button className={mode==="polaroid"?"active":""} onClick={()=>{setMode("polaroid");setPreviewPage(0);}}><span className="miniPolaroid"/>Polaroid</button><button className={mode==="photo"?"active":""} onClick={()=>{setMode("photo");setPreviewPage(0);}}><span className="miniPhoto"/>Photo only</button></div>
        {mode==="polaroid"&&<div className="polaroidOptions">
          <p className="controlTitle">Polaroid size</p>
          <div className="shapeOptions">{(["vertical","horizontal","square","custom"] as PolaroidShape[]).map((shape)=><button key={shape} className={polaroidShape===shape?"active":""} onClick={()=>setPolaroidShape(shape)}>{shape}</button>)}</div>
          {polaroidShape==="custom"&&<div className="customSize"><label>Width (cm)<input type="number" min="2.5" max="30" step="0.1" value={customWidthCm} onChange={(e)=>setCustomWidthCm(Math.max(2.5,Number(e.target.value)||2.5))}/></label><label>Height (cm)<input type="number" min="2.5" max="30" step="0.1" value={customHeightCm} onChange={(e)=>setCustomHeightCm(Math.max(2.5,Number(e.target.value)||2.5))}/></label></div>}
          <div className="sizeReadout"><b>{fittedWidthCm.toFixed(1)} × {fittedHeightCm.toFixed(1)} cm each</b><span>{invalidFixed?"Too large for this page":`${targetCount} on one ${paper} ${orientation} page · max fit`}</span></div>
        </div>}
        {mode==="photo"&&<div className="polaroidOptions">
          <p className="controlTitle">Photo size</p>
          <div className="shapeOptions">{(["vertical","horizontal","square","custom"] as PolaroidShape[]).map((shape)=><button key={shape} className={photoShape===shape?"active":""} onClick={()=>setPhotoShape(shape)}>{shape}</button>)}</div>
          {photoShape==="custom"&&<div className="customSize"><label>Width (cm)<input type="number" min="2.5" max="30" step="0.1" value={customPhotoWidthCm} onChange={(e)=>setCustomPhotoWidthCm(Math.max(2.5,Number(e.target.value)||2.5))}/></label><label>Height (cm)<input type="number" min="2.5" max="30" step="0.1" value={customPhotoHeightCm} onChange={(e)=>setCustomPhotoHeightCm(Math.max(2.5,Number(e.target.value)||2.5))}/></label></div>}
          <div className="sizeReadout"><b>{photoWidthCm.toFixed(1)} × {photoHeightCm.toFixed(1)} cm each</b><span>{targetCount} on one {paper} {orientation} page · max fit</span></div>
        </div>}
        <div className="step"><span>03</span><div><b>Print settings</b><small>RGB PDF rasterized at true 300 DPI.</small></div></div>
        <label>Paper size<select value={paper} onChange={(e)=>{setPaper(e.target.value as PaperSize);setPreviewPage(0);}}><option>A4</option><option>A5</option><option>A6</option><option>A7</option></select></label>
        <div className="orientation"><button className={orientation==="portrait"?"active":""} onClick={()=>{setOrientation("portrait");setPreviewPage(0);}}>▯ Portrait</button><button className={orientation==="landscape"?"active":""} onClick={()=>{setOrientation("landscape");setPreviewPage(0);}}>▭ Landscape</button></div>
        <label>Item spacing <output>{gap}px</output><input aria-label="Grid spacing" className="range" type="range" min="0" max="24" value={gap} onChange={(e)=>setGap(Number(e.target.value))}/></label>
        {mode==="polaroid"&&<><label>Padding thickness <output>{polaroidPadding}%</output><input aria-label="Polaroid padding thickness" className="range" type="range" min="1" max="12" value={polaroidPadding} onChange={(e)=>setPolaroidPadding(Number(e.target.value))}/></label><label>Frame color<input className="color" type="color" value={frameColor} onChange={(e)=>setFrameColor(e.target.value)}/></label></>}
        {invalidFixed&&<p className="sizeError">This Polaroid size does not fit the selected page. Choose a larger page, rotate it, or reduce the custom size.</p>}
        <button className="download" disabled={missingCount>0||downloading||invalidFixed} onClick={downloadPdf}>{downloading?"Building PDF…":`Download ${paper} · 300 DPI PDF`}<span>↓</span></button>
        <p className="pdfNote">DeviceRGB · physical page size · Polaroids auto-fit one page</p>
      </aside>
      <div className="creator">
        <div className="creatorHead"><div><p className="eyebrow">LIVE PREVIEW</p><h2>Your grid</h2></div><span>{Math.min(photos.length,targetCount)} of {targetCount} selected · {photos.length} in collection</span></div>
        {mode==="polaroid"&&totalPages>1&&<div className="pageNav"><button disabled={safePreviewPage===0} onClick={()=>setPreviewPage(Math.max(0,safePreviewPage-1))}>←</button><span>Page {safePreviewPage+1} of {totalPages}</span><button disabled={safePreviewPage===totalPages-1} onClick={()=>setPreviewPage(Math.min(totalPages-1,safePreviewPage+1))}>→</button></div>}
        <div className={`paper ${orientation} zeroMargin`} style={{aspectRatio:`${ratio}`,"--page-bg":printBackground,"--cols":displayCols,"--gap":`${gap}px`,"--item-w":previewItemW?`${previewItemW}%`:"auto","--item-h":previewItemH?`${previewItemH}%`:"auto"} as React.CSSProperties}>
          <div className="grid fixedGrid">
            {slots.map((photo,index)=>photo?<div className={`cell ${mode}`} key={photo.id} onDoubleClick={()=>setEditingId(photo.id)} title="Double-click to edit" style={mode==="polaroid"?{background:frameColor,"--polaroid-pad":`${polaroidPadding}%`} as React.CSSProperties:undefined}><div className="photoViewport"><img src={photo.url} alt={`Selected photo ${pageStart+index+1}`} style={{transform:`translate(calc(-50% + ${photo.offsetX}%), calc(-50% + ${photo.offsetY}%)) scale(${photo.zoom}) rotate(${photo.rotation}deg)`}}/></div><button className="editPhoto" onClick={()=>setEditingId(photo.id)} aria-label={`Crop and adjust photo ${pageStart+index+1}`}>✦ Edit</button><button className="remove" onClick={()=>removePhoto(photo.id)} aria-label={`Remove photo ${pageStart+index+1}`}>×</button></div>:<button className="empty" key={`slot-${pageStart+index}`} onClick={()=>inputRef.current?.click()}><span>+</span><small>{pageStart+index+1}</small></button>)}
          </div>
        </div>
        {missingCount>0&&<p className="missingPhotos">{missingText}</p>}
        <p className="doubleClickHint">Tip: double-click any photo to crop, zoom, rotate, or reposition it.</p>
        <div className={`dropzone ${dragging?"dragging":""}`} onDragOver={(e)=>{e.preventDefault();setDragging(true);}} onDragLeave={()=>setDragging(false)} onDrop={onDrop} onClick={()=>inputRef.current?.click()} role="button" tabIndex={0} onKeyDown={(e)=>e.key==="Enter"&&inputRef.current?.click()}><input ref={inputRef} type="file" accept="image/*" multiple onChange={onFiles} hidden/><span className="uploadIcon">↑</span><div><b>Add photos to collection</b><small>{photos.length} photo{photos.length===1?"":"s"} in collection · JPG, PNG, WEBP</small></div><button>Add photos</button></div>
        {photos.length>0&&<section className="collectionPanel" aria-label="Photo collection"><div className="collectionHead"><b>Collection</b><span>{swapIndex===null?`${photos.length} photo${photos.length===1?"":"s"} · first ${Math.min(photos.length,targetCount)} used`:`Choose an extra photo to replace Used ${swapIndex+1}`}</span></div><div className="collectionGrid">{photos.map((photo,index)=>{const used=index<targetCount, canPick=swapIndex!==null&&!used;return <div className={`collectionItem ${used?"used":""} ${swapIndex===index?"swapping":""} ${canPick?"pickable":""}`} key={photo.id} onClick={()=>canPick&&swapPhoto(index)}><img src={photo.url} alt={`Collection photo ${index+1}`}/><span>{used?`Used ${index+1}`:"Extra"}</span>{used?<button className="swapPhoto" onClick={(e)=>{e.stopPropagation();setSwapIndex(index);}} aria-label={`Swap used photo ${index+1}`}>Swap</button>:canPick?<button className="choosePhoto" onClick={(e)=>{e.stopPropagation();swapPhoto(index);}} aria-label={`Choose extra photo ${index+1}`}>Choose</button>:null}<button className="removeCollection" onClick={(e)=>{e.stopPropagation();removePhoto(photo.id);if(swapIndex===index)setSwapIndex(null);}} aria-label={`Remove collection photo ${index+1}`}>×</button></div>})}</div>{swapIndex!==null&&<button className="cancelSwap" onClick={()=>setSwapIndex(null)}>Cancel swap</button>}</section>}
      </div>
    </section>
    {editingPhoto&&<div className="editorBackdrop" role="presentation" onMouseDown={(e)=>e.target===e.currentTarget&&setEditingId(null)}><section className="photoEditor" role="dialog" aria-modal="true" aria-label="Edit individual photo"><div className="editorHead"><div><p className="eyebrow">INDIVIDUAL PHOTO</p><h2>Crop & adjust</h2></div><button onClick={()=>setEditingId(null)} aria-label="Close photo editor">×</button></div><div className="editorBody"><div className="editStageWrap"><div className="editStage" style={{aspectRatio:`${Math.max(1,itemW-(itemW*polaroidPadding/100)*2)}/${Math.max(1,itemH*.8-(itemW*polaroidPadding/100))}`}} onPointerDown={startReposition} onPointerMove={reposition} onPointerUp={()=>{dragRef.current=null;}} onPointerCancel={()=>{dragRef.current=null;}}><img draggable="false" src={editingPhoto.url} alt="Photo being edited" style={{transform:`translate(calc(-50% + ${editingPhoto.offsetX}%), calc(-50% + ${editingPhoto.offsetY}%)) scale(${editingPhoto.zoom}) rotate(${editingPhoto.rotation}deg)`}}/><span>Drag photo inside frame</span></div></div><div className="editTools"><label>Zoom <output>{Math.round(editingPhoto.zoom*100)}%</output><input aria-label="Photo zoom" className="range" type="range" min="1" max="3" step=".01" value={editingPhoto.zoom} onChange={(e)=>updatePhoto(editingPhoto.id,{zoom:Number(e.target.value)})}/></label><div className="quickCrop"><button onClick={()=>updatePhoto(editingPhoto.id,{offsetX:0,offsetY:0})}>Center photo</button><button onClick={()=>updatePhoto(editingPhoto.id,{zoom:1.25,offsetX:0,offsetY:0})}>Fill frame</button></div><div className="rotateTools"><button onClick={()=>updatePhoto(editingPhoto.id,{rotation:editingPhoto.rotation-90,offsetX:0,offsetY:0})}>↶ Rotate left</button><button onClick={()=>updatePhoto(editingPhoto.id,{rotation:editingPhoto.rotation+90,offsetX:0,offsetY:0})}>↷ Rotate right</button></div><p>Drag is locked inside the border so no empty area appears.</p><button className="resetEdit" onClick={()=>updatePhoto(editingPhoto.id,{zoom:1,rotation:0,offsetX:0,offsetY:0})}>Reset photo</button></div></div><div className="editorFooter"><small>Changes apply only to this image and its PDF output.</small><button onClick={()=>setEditingId(null)}>Done</button></div></section></div>}
    <footer><span>NOOVAH GRIDS</span><p>Arrange beautifully. Print confidently.</p><small>All processing happens locally in your browser.</small></footer>
  </main>;
}
