// Exact-ish triangle-soup minimum distance for regression checks (mm). Finds the minimum distance
// between the two exported triangle soups up to cutoff; returns cutoff when all pairs are farther.
function sub(a,b){return [a[0]-b[0],a[1]-b[1],a[2]-b[2]];}
function dot(a,b){return a[0]*b[0]+a[1]*b[1]+a[2]*b[2];}
function cross(a,b){return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];}
function dot2(v){return v[0]*v[0]+v[1]*v[1]+v[2]*v[2];}
function pointTriDist2(p,a,b,c){
  const ab=sub(b,a), ac=sub(c,a), ap=sub(p,a);
  const d1=dot(ab,ap), d2=dot(ac,ap);
  if(d1<=0&&d2<=0) return dot2(ap);
  const bp=sub(p,b); const d3=dot(ab,bp), d4=dot(ac,bp);
  if(d3>=0&&d4<=d3) return dot2(bp);
  const vc=d1*d4-d3*d2;
  if(vc<=0&&d1>=0&&d3<=0){ const v=d1/(d1-d3); const q=[a[0]+v*ab[0],a[1]+v*ab[1],a[2]+v*ab[2]]; return dot2(sub(p,q)); }
  const cp=sub(p,c); const d5=dot(ab,cp), d6=dot(ac,cp);
  if(d6>=0&&d5<=d6) return dot2(cp);
  const vb=d5*d2-d1*d6;
  if(vb<=0&&d2>=0&&d6<=0){ const w=d2/(d2-d6); const q=[a[0]+w*ac[0],a[1]+w*ac[1],a[2]+w*ac[2]]; return dot2(sub(p,q)); }
  const va=d3*d6-d5*d4;
  if(va<=0&&(d4-d3)>=0&&(d5-d6)>=0){ const w=(d4-d3)/((d4-d3)+(d5-d6)); const q=[b[0]+w*(c[0]-b[0]),b[1]+w*(c[1]-b[1]),b[2]+w*(c[2]-b[2])]; return dot2(sub(p,q)); }
  const denom=1/(va+vb+vc); const v=vb*denom, w=vc*denom; const q=[a[0]+ab[0]*v+ac[0]*w,a[1]+ab[1]*v+ac[1]*w,a[2]+ab[2]*v+ac[2]*w]; return dot2(sub(p,q));
}
function segSegDist2(p1,q1,p2,q2){
  const d1=sub(q1,p1), d2=sub(q2,p2), r=sub(p1,p2); const a=dot(d1,d1), e=dot(d2,d2), f=dot(d2,r); const EPS=1e-18;
  let s,t;
  if(a<=EPS&&e<=EPS) return dot2(r);
  if(a<=EPS){ s=0; t=Math.min(1,Math.max(0,f/e)); }
  else { const c=dot(d1,r);
    if(e<=EPS){ t=0; s=Math.min(1,Math.max(0,-c/a)); }
    else { const b=dot(d1,d2), den=a*e-b*b; s=den>EPS?Math.min(1,Math.max(0,(b*f-c*e)/den)):0; t=(b*s+f)/e;
      if(t<0){ t=0; s=Math.min(1,Math.max(0,-c/a)); } else if(t>1){ t=1; s=Math.min(1,Math.max(0,(b-c)/a)); } } }
  const c1=[p1[0]+d1[0]*s,p1[1]+d1[1]*s,p1[2]+d1[2]*s], c2=[p2[0]+d2[0]*t,p2[1]+d2[1]*t,p2[2]+d2[2]*t]; return dot2(sub(c1,c2));
}
function segTriIntersect(p,q,a,b,c){
  const d=sub(q,p), e1=sub(b,a), e2=sub(c,a); const h=cross(d,e2); const det=dot(e1,h); const EPS=1e-12;
  if(Math.abs(det)<EPS) return false; const f=1/det; const s=sub(p,a); const u=f*dot(s,h); if(u<-1e-9||u>1+1e-9) return false;
  const qv=cross(s,e1); const v=f*dot(d,qv); if(v<-1e-9||u+v>1+1e-9) return false;
  const t=f*dot(e2,qv); return t>1e-9&&t<1-1e-9;
}
function triTriDist2(A,B){
  for(let i=0;i<3;i++){ const j=(i+1)%3; if(segTriIntersect(A[i],A[j],B[0],B[1],B[2])||segTriIntersect(B[i],B[j],A[0],A[1],A[2])) return 0; }
  let m=Infinity;
  for(let i=0;i<3;i++){ m=Math.min(m,pointTriDist2(A[i],B[0],B[1],B[2])); m=Math.min(m,pointTriDist2(B[i],A[0],A[1],A[2])); }
  for(let i=0;i<3;i++){ const j=(i+1)%3; for(let k=0;k<3;k++){ const l=(k+1)%3; m=Math.min(m,segSegDist2(A[i],A[j],B[k],B[l])); } }
  return m;
}
function aabbOf(tris,t){ const a=tris[t*9],b=tris[t*9+1],c=tris[t*9+2],d=tris[t*9+3],e=tris[t*9+4],f=tris[t*9+5],g=tris[t*9+6],h=tris[t*9+7],i=tris[t*9+8];
  return [Math.min(a,d,g),Math.min(b,e,h),Math.min(c,f,i),Math.max(a,d,g),Math.max(b,e,h),Math.max(c,f,i)]; }
export function meshMinDistance(trisA, trisB, cutoff = 0.5, cell = 0.5) {
  const nA = (trisA.length / 9) | 0, nB = (trisB.length / 9) | 0;
  const grid = new Map(); const boxesA = new Float64Array(nA * 6);
  for (let t = 0; t < nA; t++) {
    const bb = aabbOf(trisA, t); for (let k = 0; k < 6; k++) boxesA[t * 6 + k] = bb[k];
    const ix0 = Math.floor(bb[0] / cell), ix1 = Math.floor(bb[3] / cell);
    const iy0 = Math.floor(bb[1] / cell), iy1 = Math.floor(bb[4] / cell);
    const iz0 = Math.floor(bb[2] / cell), iz1 = Math.floor(bb[5] / cell);
    for (let ix = ix0; ix <= ix1; ix++) for (let iy = iy0; iy <= iy1; iy++) for (let iz = iz0; iz <= iz1; iz++) {
      const key = ix + ',' + iy + ',' + iz; let arr = grid.get(key); if (!arr) { arr = []; grid.set(key, arr); } arr.push(t);
    }
  }
  const stamp = new Int32Array(nA); let stampId = 0;
  let best = cutoff * cutoff; let pairs = 0, closePairs = 0;
  for (let tb = 0; tb < nB; tb++) {
    const bb = aabbOf(trisB, tb);
    const bx0 = bb[0], by0 = bb[1], bz0 = bb[2], bx1 = bb[3], by1 = bb[4], bz1 = bb[5];
    const ix0 = Math.floor((bx0 - cutoff) / cell), ix1 = Math.floor((bx1 + cutoff) / cell);
    const iy0 = Math.floor((by0 - cutoff) / cell), iy1 = Math.floor((by1 + cutoff) / cell);
    const iz0 = Math.floor((bz0 - cutoff) / cell), iz1 = Math.floor((bz1 + cutoff) / cell);
    stampId++;
    for (let ix = ix0; ix <= ix1; ix++) for (let iy = iy0; iy <= iy1; iy++) for (let iz = iz0; iz <= iz1; iz++) {
      const arr = grid.get(ix + ',' + iy + ',' + iz); if (!arr) continue;
      for (let q = 0; q < arr.length; q++) {
        const ta = arr[q]; if (stamp[ta] === stampId) continue; stamp[ta] = stampId; pairs++;
        const o = ta * 6;
        const dx = Math.max(0, Math.max(boxesA[o] - bx1, bx0 - boxesA[o + 3]));
        const dy = Math.max(0, Math.max(boxesA[o + 1] - by1, by0 - boxesA[o + 4]));
        const dz = Math.max(0, Math.max(boxesA[o + 2] - bz1, bz0 - boxesA[o + 5]));
        if (dx * dx + dy * dy + dz * dz >= best) continue;
        closePairs++;
        const A = [[trisA[9*ta],trisA[9*ta+1],trisA[9*ta+2]],[trisA[9*ta+3],trisA[9*ta+4],trisA[9*ta+5]],[trisA[9*ta+6],trisA[9*ta+7],trisA[9*ta+8]]];
        const B = [[trisB[9*tb],trisB[9*tb+1],trisB[9*tb+2]],[trisB[9*tb+3],trisB[9*tb+4],trisB[9*tb+5]],[trisB[9*tb+6],trisB[9*tb+7],trisB[9*tb+8]]];
        const d2 = triTriDist2(A, B); if (d2 < best) best = d2;
      }
    }
  }
  return { dist: Math.sqrt(best), capped: best >= cutoff * cutoff, pairs, closePairs };
}