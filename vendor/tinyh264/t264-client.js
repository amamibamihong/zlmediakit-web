export function createTinyH264Client(canvas){
  return new Promise((resolve)=>{
    const worker=new Worker(new URL('./t264-worker.js',import.meta.url),{type:'module'});
    const ctx=canvas.getContext('2d', {willReadFrequently:true});
    let ready=false, frames=0; const pending=[];
    worker.addEventListener('message',e=>{
      const m=e.data;
      if(m.type==='decoderReady'){ready=true; for(const r of pending) r(); pending.length=0; resolve(api);}
      else if(m.type==='pictureReady'){
        frames++;
        const {width:w,height:h,data}=m;
        if(canvas.width!==w){canvas.width=w;canvas.height=h;}
        const yuv=new Uint8Array(data);
        const img=ctx.createImageData(w,h), d=img.data, cw=w>>1;
        for(let yy=0;yy<h;yy++){ const cy=yy>>1; const yb=yy*w, cb= w*h + cy*cw + w*h*0; const ub=w*h, vb=w*h+cw*(h>>1);
          for(let xx=0;xx<w;xx++){ const Y=yuv[yb+xx]; const ci=ub+cy*cw+(xx>>1); const Cb=yuv[ci]-128; const Cr=yuv[vb+cy*cw+(xx>>1)]-128; const C=Y-16; let R=(298*C+409*Cr+128)>>8,G=(298*C-100*Cb-208*Cr+128)>>8,B=(298*C+516*Cb+128)>>8; const o=(yb+xx)*4; d[o]=R<0?0:R>255?255:R; d[o+1]=G<0?0:G>255?255:G; d[o+2]=B<0?0:B>255?255:B; d[o+3]=255; }
        }
        ctx.putImageData(img,0,0);
        api.onFrame && api.onFrame(frames,w,h);
      }
    });
    const api={onFrame:null, get frames(){return frames}, feed(buf){ const send=()=>worker.postMessage({type:'decode',data:buf,offset:0,length:buf.byteLength,renderStateId:0},[buf]); if(ready) send(); else pending.push(send); }, dispose(){worker.postMessage({type:'release',renderStateId:0}); worker.terminate();}};
  });
}
